import re
from pathlib import Path, PureWindowsPath
from urllib.parse import unquote

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from .http import HumanResponse
from .storage import guarded_path


def unsafe_path(path: str) -> bool:
    return bool(re.search(r'[\\:<>"|?*\x00-\x1f]', path)) or any(
        part.startswith(".") or part.endswith((".", " ")) or PureWindowsPath(part).is_reserved()
        for part in path.split("/") if part
    )


def install_spa(server: FastAPI, dist: Path, data_root: Path, profiles_root: Path) -> None:
    protected = [data_root / name for name in ("workspace", ".ai_internal", ".teamsync_auth", ".teamsync_profiles")]
    protected = {*protected, *(path.resolve() for path in protected), profiles_root}

    def public_path(root: Path, parts: list[str]) -> Path:
        target = guarded_path(root, parts)
        if any(target.is_relative_to(path) for path in protected):
            raise HTTPException(403, "File path is outside the public frontend.")
        return target

    try:
        absolute = dist.absolute()
        if any(part.casefold().startswith((".teamsync_", ".ai_internal", ".git"))
               for part in absolute.parts[1:]):
            return
        root = guarded_path(Path(absolute.anchor), list(absolute.parts[1:]))
        index = public_path(root, ["index.html"])
        if not index.is_file():
            return
    except (HTTPException, OSError, ValueError, RuntimeError):
        return

    def frontend_file(parts: list[str]) -> FileResponse:
        target = public_path(root, parts)
        entry = target if target.is_file() else public_path(root, ["index.html"])
        return FileResponse(entry)

    @server.middleware("http")
    async def spa(request: Request, call_next):
        path = request.scope["path"]
        if request.method != "GET" or path == "/api" or path.startswith("/api/"):
            return await call_next(request)
        raw = request.scope.get("raw_path", b"").decode("ascii", errors="replace")
        # Inspect every decoding of the raw URL, while resolving only the ASGI path.
        candidate = raw or path
        while True:
            if unsafe_path(candidate):
                return HumanResponse({"detail": "File path is outside the public frontend."}, status_code=403)
            decoded = unquote(candidate)
            if decoded == candidate:
                break
            candidate = decoded
        if unsafe_path(path):
            return HumanResponse({"detail": "File path is outside the public frontend."}, status_code=403)
        response = await call_next(request)
        if response.status_code != 404:
            return response
        try:
            return await run_in_threadpool(frontend_file, [part for part in path.split("/") if part])
        except (HTTPException, OSError, ValueError, RuntimeError):
            return HumanResponse({"detail": "File path is outside the public frontend."}, status_code=403)
