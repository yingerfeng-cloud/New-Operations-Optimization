from __future__ import annotations

import os
import secrets
from typing import Callable

from fastapi import HTTPException, Request
from app.report_identity import Identity, authenticate_named, authorize_named, current_identity
from fastapi.responses import JSONResponse


def platform_api_token() -> str:
    return os.getenv("OPTIMIZATION_PLATFORM_API_TOKEN", "").strip()


async def platform_token_middleware(request: Request, call_next: Callable):
    token = platform_api_token()
    path = request.url.path
    # The public UI shell lets a browser collect the token. All data APIs and
    # generated reports remain protected, across every supported entry point.
    if request.method == "OPTIONS" or path in {"/health", "/api/health"} or not (path.startswith("/api/") or path.startswith("/reports")):
        return await call_next(request)
    auth = request.headers.get("Authorization", "")
    filename = os.getenv("OPTIFORGE_IDENTITIES_FILE")
    if filename:
        try:
            actor = authenticate_named(auth, filename)
            authorize_named(actor, request.method, path.rstrip("/"))
        except HTTPException as exc:
            return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
    elif token:
        if not secrets.compare_digest(auth.encode(), f"Bearer {token}".encode()):
            return JSONResponse(status_code=401, content={"detail": "Invalid or missing optimization platform API token"})
        actor = Identity("共享令牌", "shared")
    else:
        actor = Identity("本地试用", "local")
    marker = current_identity.set(actor)
    try:
        return await call_next(request)
    finally:
        current_identity.reset(marker)
