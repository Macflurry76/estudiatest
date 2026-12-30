from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.auth import bootstrap_admin_from_env, get_authenticated_user, is_https_request
from app.database import DATA_DIR, DB_PATH, init_db
from app.routers import auth, imports, sessions, settings, subjects, sync, topics

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

PUBLIC_API_PATHS = {
    "/api/health",
    "/api/auth/status",
    "/api/auth/setup",
    "/api/auth/login",
    "/api/auth/logout",
    "/api/auth/webauthn/login/options",
    "/api/auth/webauthn/login/verify",
}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    bootstrap_admin_from_env()
    yield


app = FastAPI(
    title="EstudiaTest",
    description="Aplicación autoalojada para estudiar tests por asignaturas y temas con repetición inteligente de fallos.",
    version="1.2.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)


@app.middleware("http")
async def security_and_auth_middleware(request: Request, call_next):
    path = request.url.path

    # Protect all API endpoints except explicit public health/auth routes
    if path.startswith("/api/") and path not in PUBLIC_API_PATHS:
        if get_authenticated_user(request) is None:
            return JSONResponse(
                status_code=401,
                content={"detail": "Acceso denegado. Inicia sesión para continuar."},
            )

    response = await call_next(request)

    # Hardened HTTP security headers
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self'; "
        "worker-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob:; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self'; "
        "form-action 'self'"
    )
    if is_https_request(request):
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"

    # Prevent iOS/iPadOS Safari from serving stale HTML/JS/CSS from heuristic HTTP cache
    if not path.startswith("/api/") and (
        path in ("/", "/index.html", "/sw.js", "/manifest.json")
        or path.startswith("/js/")
        or path.startswith("/css/")
    ):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"

    return response


app.include_router(auth.router)
app.include_router(subjects.router)
app.include_router(topics.router)
app.include_router(imports.router)
app.include_router(sessions.router)
app.include_router(settings.router)
app.include_router(sync.router)


@app.get("/api/health")
def healthcheck():
    return {
        "status": "ok",
        "app": "EstudiaTest",
        "db_ready": DB_PATH.exists(),
    }


if FRONTEND_DIR.exists():
    app.mount("/css", StaticFiles(directory=str(FRONTEND_DIR / "css")), name="css")
    app.mount("/js", StaticFiles(directory=str(FRONTEND_DIR / "js")), name="js")

    @app.get("/sw.js")
    def serve_service_worker():
        return FileResponse(
            str(FRONTEND_DIR / "sw.js"),
            media_type="application/javascript",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate", "Service-Worker-Allowed": "/"},
        )

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": "Not found"})
        # Prevent path traversal strictly inside FRONTEND_DIR
        if full_path:
            target = (FRONTEND_DIR / full_path).resolve()
            if str(target).startswith(str(FRONTEND_DIR.resolve())) and target.is_file():
                return FileResponse(str(target))
        return FileResponse(str(FRONTEND_DIR / "index.html"))
