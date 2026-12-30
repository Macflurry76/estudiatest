from typing import Any, Dict
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException

from app.database import get_all_settings, update_settings
from app.models import SettingsUpdateRequest
from app.quiz_generator import _call_llm

router = APIRouter(prefix="/api/settings", tags=["settings"])

BLOCKED_AI_HOSTS = {"169.254.169.254", "metadata.google.internal", "100.100.100.200"}


def _validate_ai_base_url(url: str) -> str:
    cleaned = url.strip()
    if not cleaned:
        return ""
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(status_code=400, detail="La URL base de IA debe empezar por http:// o https://.")
    if parsed.hostname.lower() in BLOCKED_AI_HOSTS:
        raise HTTPException(status_code=400, detail="URL base no permitida por seguridad.")
    return cleaned.rstrip("/")


def _safe_settings(raw: Dict[str, str]) -> Dict[str, Any]:
    api_key = raw.get("ai_api_key", "")
    masked = ""
    if api_key:
        masked = api_key[:4] + "••••••••" + api_key[-4:] if len(api_key) > 10 else "••••••••"
    return {
        "ai_provider": raw.get("ai_provider", "none"),
        "ai_has_api_key": bool(api_key),
        "ai_api_key_masked": masked,
        "ai_model": raw.get("ai_model", ""),
        "ai_base_url": raw.get("ai_base_url", "http://host.docker.internal:11434"),
        "default_repeat_wrong": raw.get("default_repeat_wrong", "true").lower() == "true",
        "default_repeat_delay": int(raw.get("default_repeat_delay", "3")),
        "default_repeat_until_correct": raw.get("default_repeat_until_correct", "true").lower() == "true",
        "default_penalty": float(raw.get("default_penalty", "0")),
        "default_shuffle_options": raw.get("default_shuffle_options", "false").lower() == "true",
        "theme": raw.get("theme", "light"),
    }


@router.get("")
def get_settings_endpoint() -> Dict[str, Any]:
    return _safe_settings(get_all_settings())


@router.put("")
def update_settings_endpoint(payload: SettingsUpdateRequest) -> Dict[str, Any]:
    updates: Dict[str, Any] = {}
    if payload.ai_provider is not None:
        updates["ai_provider"] = payload.ai_provider.strip().lower()
    if payload.ai_api_key is not None:
        # Allow empty string to clear key; ignore masked placeholder
        if "••••" not in payload.ai_api_key:
            updates["ai_api_key"] = payload.ai_api_key.strip()
    if payload.ai_model is not None:
        updates["ai_model"] = payload.ai_model.strip()
    if payload.ai_base_url is not None:
        updates["ai_base_url"] = _validate_ai_base_url(payload.ai_base_url)
    if payload.default_repeat_wrong is not None:
        updates["default_repeat_wrong"] = "true" if payload.default_repeat_wrong else "false"
    if payload.default_repeat_delay is not None:
        updates["default_repeat_delay"] = str(payload.default_repeat_delay)
    if payload.default_repeat_until_correct is not None:
        updates["default_repeat_until_correct"] = "true" if payload.default_repeat_until_correct else "false"
    if payload.default_penalty is not None:
        updates["default_penalty"] = str(payload.default_penalty)
    if payload.default_shuffle_options is not None:
        updates["default_shuffle_options"] = "true" if payload.default_shuffle_options else "false"
    if payload.theme is not None:
        updates["theme"] = payload.theme

    raw = update_settings(updates)
    return _safe_settings(raw)


@router.post("/test-ai")
async def test_ai_connection() -> Dict[str, Any]:
    raw = get_all_settings()
    provider = raw.get("ai_provider", "none")
    api_key = raw.get("ai_api_key", "")
    model = raw.get("ai_model", "")
    base_url = raw.get("ai_base_url", "http://host.docker.internal:11434").rstrip("/")

    if provider == "none":
        return {"ok": False, "message": "No hay ningún proveedor de IA seleccionado (Modo Local activo)."}
    if provider in ("gemini", "openai") and not api_key:
        return {"ok": False, "message": f"Falta introducir la API Key para {provider.upper()}."}

    try:
        resp = await _call_llm(
            provider=provider,
            api_key=api_key,
            model=model,
            base_url=base_url,
            prompt='Devuelve exactamente este JSON: {"status": "ok"}',
        )
        return {
            "ok": True,
            "message": f"Conexión correcta con {provider.upper()}. Respuesta recibida.",
            "preview": resp[:120],
        }
    except Exception as exc:
        return {
            "ok": False,
            "message": f"Error al conectar con {provider.upper()}: {str(exc)[:220]}",
        }
