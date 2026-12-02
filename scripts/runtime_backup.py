"""Back up the live single-writer store and restore into a fresh data directory."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import zipfile
from contextlib import closing

def validate_runtime(raw):
    data = json.loads(raw)
    if not isinstance(data, dict) or not isinstance(data.get("tasks"), dict) or not isinstance(data.get("models"), dict):
        raise ValueError("运行快照缺少任务或模型")
    return data


def backup(store: Path, output: Path):
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        work = Path(tmp)
        report = store.with_name(store.stem + ".reports.sqlite3")
        members = {}
        if report.exists():
            with closing(sqlite3.connect(report.as_uri() + "?mode=ro", uri=True)) as source, closing(sqlite3.connect(work / "reports.db")) as target:
                source.backup(target)
                if target.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise ValueError("报告归档完整性检查失败")
            members["reports.db"] = (work / "reports.db").read_bytes()
        members["runtime.json"] = store.read_bytes()
        validate_runtime(members["runtime.json"])
        manifest = {name: hashlib.sha256(blob).hexdigest() for name, blob in members.items()}
        with zipfile.ZipFile(work / "backup.zip", "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, blob in members.items():
                archive.writestr(name, blob)
            archive.writestr("manifest.json", json.dumps(manifest))
        os.chmod(work / "backup.zip", 0o600)
        with (work / "backup.zip").open("rb") as f:
            os.fsync(f.fileno())
        os.link(work / "backup.zip", output)


def restore(archive_path: Path, dest: Path):
    if dest.exists():
        raise FileExistsError("恢复目录须为新目录")
    dest.parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(dir=dest.parent))
    try:
        with zipfile.ZipFile(archive_path) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            if set(manifest) not in ({"runtime.json"}, {"runtime.json", "reports.db"}):
                raise ValueError("备份清单不完整")
            for key, digest in manifest.items():
                content = archive.read(key)
                if hashlib.sha256(content).hexdigest() != digest:
                    raise ValueError(f"备份成员 {key} 校验失败")
                if key == "runtime.json":
                    validate_runtime(content)
                target = work / ("runtime_store.json" if key == "runtime.json" else "runtime_store.reports.sqlite3")
                target.write_bytes(content)
                target.chmod(0o600)
        work.rename(dest)
    finally:
        if work.exists():
            shutil.rmtree(work)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    b = sub.add_parser("backup"); b.add_argument("store", type=Path); b.add_argument("output", type=Path)
    r = sub.add_parser("restore"); r.add_argument("archive", type=Path); r.add_argument("directory", type=Path)
    args = parser.parse_args()
    if args.action == "backup":
        backup(args.store.resolve(), args.output.resolve())
    else:
        restore(args.archive.resolve(), args.directory.resolve())
