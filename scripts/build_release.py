"""Build a versioned source and compiled UI installation package without local state."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
ROOT_FILES = {"requirements.txt", "requirements-scip.txt", "Dockerfile", "docker-compose.yml", ".dockerignore", "server.py", "solver_adapter.py", "start.sh", "stop.sh", "README.md", "pytest.ini", "OPERATION_MANUAL.md", "PRD.md", "package.ps1", ".env.example"}


def distribute(path: str):
    parts = Path(path).parts
    if any(x in parts for x in (".git", "node_modules", "__pycache__")) or path.endswith((".pyc", ".local.json")):
        return False
    return (path in ROOT_FILES or path.startswith(("app/", "agent_skills/", "explanation_profiles/", "scripts/", "tests/", "config/", "data/examples/", "frontend/src/", "frontend/public/"))
            or path.startswith("frontend/") and len(parts)==2 and Path(path).suffix in {".ts", ".json", ".html"}
            or path in {"docs/deployment.md","docs/nlp-solver.md","docs/user-manual.md","docs/llm-local-config.md","docs/release-checklist.md"})


def build(output):
    candidates = subprocess.check_output(["git","ls-files","-co","--exclude-standard","-z"], cwd=ROOT).decode().split("\0")
    paths = {ROOT/name for name in candidates if name and distribute(name) and (ROOT/name).is_file()}
    if not (ROOT/"frontend/dist/index.html").is_file():
        raise ValueError("请先运行前端生产构建")
    paths.update(path for path in (ROOT/"frontend/dist").rglob("*") if path.is_file())
    output.parent.mkdir(parents=True,exist_ok=True)
    manifest = []
    with tempfile.NamedTemporaryFile(dir=output.parent) as tmp:
        with tarfile.open(fileobj=tmp,mode="w:gz") as archive:
            for item in sorted(paths):
                name = item.relative_to(ROOT).as_posix()
                data = item.read_bytes()
                info = tarfile.TarInfo("optiforge/"+name)
                info.mode = 0o755 if os.access(item,os.X_OK) else 0o644
                info.size = len(data)
                archive.addfile(info,io.BytesIO(data))
                manifest.append(hashlib.sha256(data).hexdigest()+"  "+name)
            commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
            dirty = bool(subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=normal"], cwd=ROOT))
            revision = (json.dumps({"commit": commit, "working_tree_modified": dirty}, sort_keys=True) + "\n").encode()
            revision_info = tarfile.TarInfo("optiforge/REVISION.json")
            revision_info.size = len(revision)
            archive.addfile(revision_info, io.BytesIO(revision))
            manifest.append(hashlib.sha256(revision).hexdigest() + "  REVISION.json")
            data = ("\n".join(manifest)+"\n").encode()
            info=tarfile.TarInfo("optiforge/SHA256SUMS"); info.size=len(data)
            archive.addfile(info,io.BytesIO(data))
        tmp.flush()
        os.link(tmp.name,output)
    return len(manifest)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    dest=parser.parse_args().output
    print(f"{build(dest)} files: {dest}")
