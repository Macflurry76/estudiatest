import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.structs import (
    AuthenticatorAttachment,
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.auth import (
    check_rate_limit,
    clear_failed_logins,
    consume_webauthn_challenge,
    create_auth_session,
    get_authenticated_user,
    get_client_ip,
    get_rp_id_and_origin,
    has_any_user,
    hash_password,
    is_https_request,
    record_failed_login,
    require_authenticated_user,
    revoke_session_cookie,
    store_webauthn_challenge,
    verify_password,
)
from app.database import db_cursor

router = APIRouter(prefix="/api/auth", tags=["auth"])


class SetupPayload(BaseModel):
    username: str = Field(..., min_length=2, max_length=60)
    password: str = Field(..., min_length=8, max_length=128)


class LoginPayload(BaseModel):
    username: str = Field(..., min_length=1, max_length=60)
    password: str = Field(..., min_length=1, max_length=128)


class ChangePasswordPayload(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)


class WebAuthnRegisterVerifyPayload(BaseModel):
    challenge_id: str
    credential: Dict[str, Any]
    device_name: str = Field(default="Dispositivo biométrico", max_length=80)


class WebAuthnLoginVerifyPayload(BaseModel):
    challenge_id: str
    credential: Dict[str, Any]


@router.get("/status")
def auth_status(request: Request) -> Dict[str, Any]:
    setup_required = not has_any_user()
    user = get_authenticated_user(request)
    with db_cursor() as cur:
        cur.execute("SELECT COUNT(*) AS cnt FROM webauthn_credentials")
        passkeys_count = cur.fetchone()["cnt"]
    rp_id, origin = get_rp_id_and_origin(request)
    return {
        "setup_required": setup_required,
        "authenticated": user is not None,
        "username": user["username"] if user else None,
        "has_passkeys": passkeys_count > 0,
        "passkeys_count": passkeys_count,
        "is_https": is_https_request(request),
        "rp_id": rp_id,
        "origin": origin,
    }


@router.post("/setup", status_code=201)
def setup_initial_account(payload: SetupPayload, request: Request, response: Response) -> Dict[str, Any]:
    if has_any_user():
        raise HTTPException(status_code=409, detail="La cuenta de acceso ya está configurada.")

    username = payload.username.strip()
    if len(username) < 2:
        raise HTTPException(status_code=400, detail="El usuario debe tener al menos 2 caracteres.")

    pw_hash = hash_password(payload.password)
    with db_cursor() as cur:
        cur.execute(
            "INSERT INTO users (username, password_hash) VALUES (?, ?)",
            (username, pw_hash),
        )
        user_id = cur.lastrowid

    create_auth_session(user_id, request, response)
    return {"authenticated": True, "username": username}


@router.post("/login")
def login(payload: LoginPayload, request: Request, response: Response) -> Dict[str, Any]:
    ip = get_client_ip(request)
    check_rate_limit(ip)

    if not has_any_user():
        raise HTTPException(status_code=400, detail="Primero debes crear la contraseña de acceso inicial.")

    with db_cursor() as cur:
        cur.execute("SELECT id, username, password_hash FROM users WHERE LOWER(username) = LOWER(?)", (payload.username.strip(),))
        user = cur.fetchone()

    if not user or not verify_password(payload.password, user["password_hash"]):
        record_failed_login(ip)
        raise HTTPException(status_code=401, detail="Usuario o contraseña incorrectos.")

    clear_failed_logins(ip)
    create_auth_session(user["id"], request, response)
    return {"authenticated": True, "username": user["username"]}


@router.post("/logout")
def logout(request: Request, response: Response) -> Dict[str, Any]:
    revoke_session_cookie(request, response)
    return {"authenticated": False}


@router.post("/logout-all")
def logout_all(request: Request, response: Response) -> Dict[str, Any]:
    user = require_authenticated_user(request)
    with db_cursor() as cur:
        cur.execute("DELETE FROM auth_sessions WHERE user_id = ?", (user["id"],))
    response.delete_cookie(key="estudiatest_session", path="/")
    return {"revoked_all": True}


@router.post("/change-password")
def change_password(payload: ChangePasswordPayload, request: Request, response: Response) -> Dict[str, Any]:
    user = require_authenticated_user(request)
    with db_cursor() as cur:
        cur.execute("SELECT id, password_hash FROM users WHERE id = ?", (user["id"],))
        row = cur.fetchone()
        if not row or not verify_password(payload.current_password, row["password_hash"]):
            raise HTTPException(status_code=400, detail="La contraseña actual no es correcta.")

        cur.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(payload.new_password), user["id"]))
        # Revoke all existing sessions and issue a fresh one for this device
        cur.execute("DELETE FROM auth_sessions WHERE user_id = ?", (user["id"],))

    create_auth_session(user["id"], request, response)
    return {"changed": True}


# ---------------------------------------------------------------------------
# WebAuthn / Passkeys (Face ID, Touch ID, Huella Android, Windows Hello)
# ---------------------------------------------------------------------------

@router.get("/webauthn/credentials")
def list_webauthn_credentials(request: Request) -> List[Dict[str, Any]]:
    user = require_authenticated_user(request)
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT id, device_name, created_at, last_used_at
            FROM webauthn_credentials
            WHERE user_id = ?
            ORDER BY created_at DESC
            """,
            (user["id"],),
        )
        return [dict(r) for r in cur.fetchall()]


@router.delete("/webauthn/credentials/{cred_id}")
def delete_webauthn_credential(cred_id: int, request: Request) -> Dict[str, Any]:
    user = require_authenticated_user(request)
    with db_cursor() as cur:
        cur.execute(
            "DELETE FROM webauthn_credentials WHERE id = ? AND user_id = ?",
            (cred_id, user["id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Dispositivo biométrico no encontrado.")
    return {"deleted": True, "id": cred_id}


@router.post("/webauthn/register/options")
def webauthn_register_options(request: Request) -> Dict[str, Any]:
    user = require_authenticated_user(request)
    rp_id, _ = get_rp_id_and_origin(request)

    with db_cursor() as cur:
        cur.execute("SELECT credential_id FROM webauthn_credentials WHERE user_id = ?", (user["id"],))
        existing = [
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(r["credential_id"]))
            for r in cur.fetchall()
        ]

    options = generate_registration_options(
        rp_id=rp_id,
        rp_name="EstudiaTest",
        user_id=str(user["id"]).encode("utf-8"),
        user_name=user["username"],
        user_display_name=user["username"],
        exclude_credentials=existing,
        authenticator_selection=AuthenticatorSelectionCriteria(
            authenticator_attachment=AuthenticatorAttachment.PLATFORM,
            resident_key=ResidentKeyRequirement.PREFERRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
    )
    challenge_id = store_webauthn_challenge(options.challenge, user_id=user["id"])
    return {
        "challenge_id": challenge_id,
        "options": json.loads(options_to_json(options)),
    }


@router.post("/webauthn/register/verify")
def webauthn_register_verify(payload: WebAuthnRegisterVerifyPayload, request: Request) -> Dict[str, Any]:
    user = require_authenticated_user(request)
    challenge, challenge_user_id = consume_webauthn_challenge(payload.challenge_id)
    if challenge_user_id != user["id"]:
        raise HTTPException(status_code=400, detail="Reto biométrico inválido para este usuario.")

    rp_id, origin = get_rp_id_and_origin(request)
    try:
        verification = verify_registration_response(
            credential=payload.credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            require_user_verification=True,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"No se pudo verificar el registro biométrico: {str(exc)[:180]}")

    cred_id_b64 = bytes_to_base64url(verification.credential_id)
    pub_key_b64 = bytes_to_base64url(verification.credential_public_key)
    device_name = payload.device_name.strip() or "Dispositivo biométrico"

    with db_cursor() as cur:
        cur.execute(
            """
            INSERT INTO webauthn_credentials (user_id, credential_id, public_key, sign_count, device_name)
            VALUES (?, ?, ?, ?, ?)
            """,
            (user["id"], cred_id_b64, pub_key_b64, verification.sign_count, device_name),
        )
        new_id = cur.lastrowid

    return {"registered": True, "id": new_id, "device_name": device_name}


@router.post("/webauthn/login/options")
def webauthn_login_options(request: Request) -> Dict[str, Any]:
    ip = get_client_ip(request)
    check_rate_limit(ip)
    rp_id, _ = get_rp_id_and_origin(request)

    with db_cursor() as cur:
        cur.execute("SELECT credential_id FROM webauthn_credentials")
        creds = [
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(r["credential_id"]))
            for r in cur.fetchall()
        ]

    if not creds:
        raise HTTPException(status_code=400, detail="No hay ningún dispositivo Face ID / huella registrado todavía.")

    options = generate_authentication_options(
        rp_id=rp_id,
        allow_credentials=creds,
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    challenge_id = store_webauthn_challenge(options.challenge, user_id=None)
    return {
        "challenge_id": challenge_id,
        "options": json.loads(options_to_json(options)),
    }


@router.post("/webauthn/login/verify")
def webauthn_login_verify(payload: WebAuthnLoginVerifyPayload, request: Request, response: Response) -> Dict[str, Any]:
    ip = get_client_ip(request)
    check_rate_limit(ip)

    challenge, _ = consume_webauthn_challenge(payload.challenge_id)
    rp_id, origin = get_rp_id_and_origin(request)

    raw_id = payload.credential.get("id") or payload.credential.get("rawId")
    if not raw_id:
        record_failed_login(ip)
        raise HTTPException(status_code=400, detail="Credencial biométrica incompleta.")

    with db_cursor() as cur:
        cur.execute(
            """
            SELECT wc.*, u.username
            FROM webauthn_credentials wc
            JOIN users u ON u.id = wc.user_id
            WHERE wc.credential_id = ?
            """,
            (raw_id,),
        )
        cred_row = cur.fetchone()

    if not cred_row:
        record_failed_login(ip)
        raise HTTPException(status_code=401, detail="Este dispositivo no está autorizado.")

    try:
        verification = verify_authentication_response(
            credential=payload.credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            credential_public_key=base64url_to_bytes(cred_row["public_key"]),
            credential_current_sign_count=cred_row["sign_count"],
            require_user_verification=True,
        )
    except Exception as exc:
        record_failed_login(ip)
        raise HTTPException(status_code=401, detail=f"Verificación biométrica rechazada: {str(exc)[:180]}")

    with db_cursor() as cur:
        cur.execute(
            """
            UPDATE webauthn_credentials
            SET sign_count = ?, last_used_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (verification.new_sign_count, cred_row["id"]),
        )

    clear_failed_logins(ip)
    create_auth_session(cred_row["user_id"], request, response)
    return {"authenticated": True, "username": cred_row["username"]}
