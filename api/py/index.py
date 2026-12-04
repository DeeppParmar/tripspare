import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[2]
PY_DIR = ROOT_DIR / "py"
if str(PY_DIR) not in sys.path:
    sys.path.insert(0, str(PY_DIR))

from app.main import app as fastapi_app  # noqa: E402


class PrefixStripperASGI:
    """Strips /api/py prefix when invoked via Vercel rewrite so FastAPI routes match identically."""

    def __init__(self, inner_app):
        self.inner_app = inner_app

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            path = scope.get("path", "")
            if path.startswith("/api/py"):
                new_scope = dict(scope)
                stripped = path[len("/api/py") :] or "/"
                new_scope["path"] = stripped
                new_scope["raw_path"] = stripped.encode("utf-8")
                await self.inner_app(new_scope, receive, send)
                return
        await self.inner_app(scope, receive, send)


app = PrefixStripperASGI(fastapi_app)
