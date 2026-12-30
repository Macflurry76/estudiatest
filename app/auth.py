import hashlib
import hmac
import os
import secrets
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from fastapi import HTTPException, Request, Response

from app.database import db_cursor

SESSION_COOKIE_NAME = "estudiatest_session"
SESSION_TTL_DAYS = int(os.environ.get("SESSION_TTL_DAYS", "30"))
PBKDF2_ITERATIONS = 600_000

# In-memory brute-force rate limiter: ip -> list of failed unix timestamps
_FAILED_LOGINS: Dict[str, List[float]] = defaultdict(list)
RATE_LIMIT_MAX_ATTEMPTS = 6
RATE_LIMIT_WINDOW_SECONDS = 15 * 60

# In-memory short-lived WebAuthn challenges: challenge_id -> (challenge_bytes, expires_ts, user_id_or_none)
_WEBAUTHN_CHALLENGES: Dict[str, Tuple[bytes, float, Optional[int]]] = {}


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, iters_s, salt_hex, hash_hex = stored_hash.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iters = int(iters_s)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def get_client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "").strip()
    if xff:
        return xff.split(",")[0].strip()[:64]
    xri = request.headers.get("x-real-ip", "").strip()
    if xri:
        return xri[:64]
    return (request.client.host if request.client else "unknown")[:64]


def is_https_request(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if proto == "https":
        return True
    return request.url.scheme == "https"


def get_rp_id_and_origin(request: Request) -> Tuple[str, str]:
    """
    Determine WebAuthn Relying Party ID (domain) and expected Origin from env vars
    or reverse-proxy/request headers (supports Synology Reverse Proxy, Tailscale, localhost).
    """
    env_rp = os.environ.get("WEBAUTHN_RP_ID", "").strip()
    env_origin = os.environ.get("WEBAUTHN_ORIGIN", "").strip().rstrip("/")
    if env_rp and env_origin:
        return env_rp, env_origin

    origin_hdr = request.headers.get("origin", "").strip().rstrip("/")
    if origin_hdr:
        parsed = urlparse(origin_hdr)
        if parsed.hostname:
            return env_rp or parsed.hostname, env_origin or f"{parsed.scheme}://{parsed.netloc}"

    scheme = "https" if is_https_request(request) else "http"
    host_hdr = (
        request.headers.get("x-forwarded-host", "").split(",")[0].strip()
        or request.headers.get("host", "").strip()
        or request.url.netloc
    )
    hostname = host_hdr.split(":")[0]
    return env_rp or hostname, env_origin or f"{scheme}://{host_hdr}"


def check_rate_limit(ip: str) -> None:
    now = time.time()
    recent = [ts for ts in _FAILED_LOGINS.get(ip, []) if now - ts < RATE_LIMIT_WINDOW_SECONDS]
    _FAILED_LOGINS[ip] = recent
    if len(recent) >= RATE_LIMIT_MAX_ATTEMPTS:
        oldest = min(recent)
        wait_min = max(1, int((RATE_LIMIT_WINDOW_SECONDS - (now - oldest) + 59) // 60))
        raise HTTPException(
            status_code=429,
            detail=f"Demasiados intentos fallidos desde esta IP. Espera {wait_min} minuto(s) e inténtalo de nuevo.",
        )


def record_failed_login(ip: str) -> None:
    _FAILED_LOGINS[ip].append(time.time())


def clear_failed_logins(ip: str) -> None:
    _FAILED_LOGINS.pop(ip, None)


def store_webauthn_challenge(challenge: bytes, user_id: Optional[int] = None) -> str:
    now = time.time()
    # Purge expired challenges
    expired = [cid for cid, (_, exp, _) in _WEBAUTHN_CHALLENGES.items() if exp < now]
    for cid in expired:
        _WEBAUTHN_CHALLENGES.pop(cid, None)
    cid = secrets.token_urlsafe(24)
    _WEBAUTHN_CHALLENGES[cid] = (challenge, now + 300, user_id)
    return cid


def consume_webauthn_challenge(challenge_id: str) -> Tuple[bytes, Optional[int]]:
    entry = _WEBAUTHN_CHALLENGES.pop(challenge_id, None)
    if not entry:
        raise HTTPException(status_code=400, detail="El reto biométrico ha expirado o no es válido. Inténtalo de nuevo.")
    challenge, exp, user_id = entry
    if time.time() > exp:
        raise HTTPException(status_code=400, detail="El reto biométrico ha expirado. Inténtalo de nuevo.")
    return challenge, user_id


def bootstrap_admin_from_env() -> None:
    """Optionally create initial admin user from Portainer env vars if no user exists yet."""
    env_pass = os.environ.get("ADMIN_PASSWORD", "").strip()
    env_user = os.environ.get("ADMIN_USERNAME", "admin").strip() or "admin"
    if not env_pass:
        return
    with db_cursor() as cur:
        cur.execute("SELECT COUNT(*) AS cnt FROM users")
        if cur.fetchone()["cnt"] == 0:
            cur.execute(
                "INSERT INTO users (username, password_hash) VALUES (?, ?)",
                (env_user, hash_password(env_pass)),
            )


def has_any_user() -> bool:
    with db_cursor() as cur:
        cur.execute("SELECT COUNT(*) AS cnt FROM users")
        return cur.fetchone()["cnt"] > 0


def create_auth_session(user_id: int, request: Request, response: Response) -> str:
    raw_token = secrets.token_urlsafe(36)
    token_hash = _hash_token(raw_token)
    expires_at = (datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)).strftime("%Y-%m-%d %H:%M:%S")
    ua = (request.headers.get("user-agent") or "")[:200]
    ip = get_client_ip(request)

    with db_cursor() as cur:
        # Clean up expired sessions opportunistically
        cur.execute("DELETE FROM auth_sessions WHERE expires_at < CURRENT_TIMESTAMP")
        cur.execute(
            """
            INSERT INTO auth_sessions (token_hash, user_id, user_agent, ip_address, expires_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (token_hash, user_id, ua, ip, expires_at),
        )

    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        max_age=SESSION_TTL_DAYS * 86400,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        path="/",
    )
    return raw_token


def get_authenticated_user(request: Request) -> Optional[Dict[str, Any]]:
    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    if not raw_token:
        return None
    token_hash = _hash_token(raw_token)
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT u.id, u.username, u.created_at, s.expires_at
            FROM auth_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ? AND s.expires_at > CURRENT_TIMESTAMP
            """,
            (token_hash,),
        )
        row = cur.fetchone()
    return dict(row) if row else None


def require_authenticated_user(request: Request) -> Dict[str, Any]:
    user = get_authenticated_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Sesión no iniciada o expirada.")
    return user


def revoke_session_cookie(request: Request, response: Response) -> None:
    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    if raw_token:
        with db_cursor() as cur:
            cur.execute("DELETE FROM auth_sessions WHERE token_hash = ?", (_hash_token(raw_token),))
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
