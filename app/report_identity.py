"""Named bearer identities provisioned by the deployment, independently of UI views."""
import hashlib
import json
import re
import secrets
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException


@dataclass(frozen=True)
class Identity:
    name: str
    role: str

    @property
    def named(self):
        return self.role in {"operator", "reviewer", "auditor", "admin"}


current_identity = ContextVar("optiforge_identity", default=Identity("本地试用", "local"))


def authenticate_named(header: str, filename: str) -> Identity:
    try:
        rows = json.loads(Path(filename).read_text(encoding="utf-8"))["principals"]
        names, hashes = set(), set()
        if not isinstance(rows, list) or not rows:
            raise ValueError
        for row in rows:
            name, role, digest = row["id"], row["role"], row["token_sha256"]
            if not isinstance(name, str) or name.strip() != name or not name or name in {"共享令牌", "本地试用"} or len(name) > 100 or not Identity(name, role).named:
                raise ValueError
            if not re.fullmatch(r"[0-9a-f]{64}", digest) or name in names or digest in hashes:
                raise ValueError
            names.add(name)
            hashes.add(digest)
    except (OSError, TypeError, ValueError, KeyError):
        raise HTTPException(503, "身份配置不可用") from None
    prefix, _, token = header.partition(" ")
    digest = hashlib.sha256(token.encode()).hexdigest()
    if prefix.lower() == "bearer" and token:
        for row in rows:
            if secrets.compare_digest(row["token_sha256"], digest):
                return Identity(row["id"], row["role"])
    raise HTTPException(401, "请使用获授权的个人凭据")


def authorize_named(actor: Identity, method: str, path: str):
    if method in {"GET", "HEAD"}:
        if path.startswith("/api/llm/config") and actor.role != "admin":
            raise HTTPException(403, "需要管理员权限")
        return
    decision = re.fullmatch(r"/api/(?:reports/[^/]+/decision|agent/v3/approvals/[^/]+/resolve)", path)
    if decision:
        if actor.role not in {"reviewer", "admin"}:
            raise HTTPException(403, "此操作需要独立复核人")
        return
    if actor.role == "admin":
        return
    if actor.role != "operator" or method == "DELETE":
        raise HTTPException(403, "当前身份没有写入权限")
    if path.startswith(("/api/llm", "/api/system-config", "/api/agent/skills")) or path.endswith(("/publish", "/unpublish", "/offline", "/apply")):
        raise HTTPException(403, "配置、发布和资产审批需要管理员权限")


def reviewable(actor: Identity, originators: set[str]):
    if not actor.named or actor.role not in {"reviewer", "admin"}:
        raise HTTPException(403, "须使用独立复核人的个人身份")
    if actor.name in originators:
        raise HTTPException(403, "提交人不能复核自己的申请")
