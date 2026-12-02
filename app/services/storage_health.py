"""Single-writer guarantees and readiness for the file-backed deployment."""
import errno
import os
import sqlite3
from pathlib import Path

from fastapi.responses import JSONResponse


def hold_writer(store_path: Path):
    if os.getenv("OPTIFORGE_STRICT_STORAGE") != "1":
        return None
    store_path.parent.mkdir(parents=True, exist_ok=True)
    lock = store_path.with_suffix(store_path.suffix + ".lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock.close()
        raise RuntimeError("同一数据卷已有写入实例，无法启动第二个写入进程") from None
    return lock


def install_storage_health(app):
    from app.storage.memory_store import STORE

    def readiness():
        ok = not STORE.persistence_failed
        return JSONResponse({"ok": ok, "storage": "ready" if ok else "write_failed",
                             "single_writer": STORE.writer_lock is not None}, status_code=200 if ok else 503)
    app.get("/health/ready")(readiness)

    @app.middleware("http")
    async def protect_storage(request, call_next):
        if os.getenv("OPTIFORGE_STRICT_STORAGE") != "1":
            return await call_next(request)
        if STORE.persistence_failed and request.url.path.startswith(("/api/", "/reports")):
            return readiness()
        try:
            return await call_next(request)
        except sqlite3.OperationalError as exc:
            if (getattr(exc, "sqlite_errorcode", 0) or 0) & 0xff in {sqlite3.SQLITE_FULL, sqlite3.SQLITE_READONLY, sqlite3.SQLITE_IOERR}:
                STORE.persistence_failed = True
                return readiness()
            raise
        except OSError as exc:
            if STORE.persistence_failed or exc.errno in {errno.ENOSPC, errno.EROFS, errno.EIO}:
                STORE.persistence_failed = True
                return readiness()
            raise
