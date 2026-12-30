import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Optional

DATA_DIR = Path(os.environ.get("DATA_DIR", "/app/data"))
if not DATA_DIR.exists():
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
    except PermissionError:
        DATA_DIR = Path(__file__).resolve().parent.parent / "data"
        DATA_DIR.mkdir(parents=True, exist_ok=True)

UPLOADS_DIR = DATA_DIR / "uploads"
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = DATA_DIR / "estudiatest.db"

DEFAULT_SETTINGS: Dict[str, str] = {
    "ai_provider": os.environ.get("AI_PROVIDER", "none"),  # none | gemini | openai | ollama
    "ai_api_key": os.environ.get("AI_API_KEY", ""),
    "ai_model": os.environ.get("AI_MODEL", ""),
    "ai_base_url": os.environ.get("AI_BASE_URL", "http://host.docker.internal:11434"),
    "default_repeat_wrong": "true",
    "default_repeat_delay": "3",
    "default_repeat_until_correct": "true",
    "default_penalty": "0",
    "default_shuffle_options": "false",
    "theme": "light",
}


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


@contextmanager
def db_cursor():
    conn = get_connection()
    try:
        cur = conn.cursor()
        yield cur
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with db_cursor() as cur:
        cur.executescript(
            """
            CREATE TABLE IF NOT EXISTS subjects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '#1E4D7B',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS topics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
                filename TEXT NOT NULL,
                stored_path TEXT NOT NULL,
                doc_type TEXT NOT NULL,
                extracted_chars INTEGER NOT NULL DEFAULT 0,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS questions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
                question_text TEXT NOT NULL,
                options_json TEXT NOT NULL,
                correct_key TEXT NOT NULL,
                explanation TEXT NOT NULL DEFAULT '',
                user_note TEXT NOT NULL DEFAULT '',
                is_flagged INTEGER NOT NULL DEFAULT 0,
                source_doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
                times_answered INTEGER NOT NULL DEFAULT 0,
                times_correct INTEGER NOT NULL DEFAULT 0,
                times_wrong INTEGER NOT NULL DEFAULT 0,
                consecutive_correct INTEGER NOT NULL DEFAULT 0,
                last_result TEXT DEFAULT NULL,
                last_answered_at TIMESTAMP DEFAULT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS study_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                mode TEXT NOT NULL,
                topic_ids_json TEXT NOT NULL,
                config_json TEXT NOT NULL,
                queue_json TEXT NOT NULL,
                current_index INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'in_progress',
                total_initial INTEGER NOT NULL,
                correct_count INTEGER NOT NULL DEFAULT 0,
                wrong_count INTEGER NOT NULL DEFAULT 0,
                blank_count INTEGER NOT NULL DEFAULT 0,
                repeated_correct_count INTEGER NOT NULL DEFAULT 0,
                elapsed_seconds INTEGER NOT NULL DEFAULT 0,
                started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                completed_at TIMESTAMP DEFAULT NULL
            );

            CREATE TABLE IF NOT EXISTS session_answers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
                question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
                queue_position INTEGER NOT NULL,
                selected_key TEXT DEFAULT NULL,
                is_correct INTEGER NOT NULL,
                is_blank INTEGER NOT NULL DEFAULT 0,
                is_repeat INTEGER NOT NULL DEFAULT 0,
                repeat_count INTEGER NOT NULL DEFAULT 0,
                answered_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS auth_sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                user_agent TEXT NOT NULL DEFAULT '',
                ip_address TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP NOT NULL
            );

            CREATE TABLE IF NOT EXISTS webauthn_credentials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                credential_id TEXT UNIQUE NOT NULL,
                public_key TEXT NOT NULL,
                sign_count INTEGER NOT NULL DEFAULT 0,
                device_name TEXT NOT NULL DEFAULT 'Dispositivo biométrico',
                transports TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_used_at TIMESTAMP DEFAULT NULL
            );

            CREATE TABLE IF NOT EXISTS sync_events (
                client_event_id TEXT PRIMARY KEY,
                event_type TEXT NOT NULL,
                processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_topics_subject ON topics(subject_id);
            CREATE INDEX IF NOT EXISTS idx_questions_topic ON questions(topic_id);
            CREATE INDEX IF NOT EXISTS idx_questions_stats ON questions(topic_id, times_wrong, last_result);
            CREATE INDEX IF NOT EXISTS idx_sessions_subject ON study_sessions(subject_id, status);
            CREATE INDEX IF NOT EXISTS idx_session_answers_session ON session_answers(session_id);
            CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id, expires_at);
            CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials(user_id);
            """
        )

        for key, value in DEFAULT_SETTINGS.items():
            cur.execute(
                "INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)",
                (key, value),
            )


def get_all_settings() -> Dict[str, str]:
    with db_cursor() as cur:
        cur.execute("SELECT key, value FROM app_settings")
        rows = {row["key"]: row["value"] for row in cur.fetchall()}
    merged = dict(DEFAULT_SETTINGS)
    merged.update(rows)
    return merged


def get_setting(key: str, default: Optional[str] = None) -> str:
    with db_cursor() as cur:
        cur.execute("SELECT value FROM app_settings WHERE key = ?", (key,))
        row = cur.fetchone()
    if row is not None:
        return row["value"]
    return DEFAULT_SETTINGS.get(key, default or "")


def update_settings(updates: Dict[str, Any]) -> Dict[str, str]:
    with db_cursor() as cur:
        for key, value in updates.items():
            if value is None:
                continue
            cur.execute(
                """
                INSERT INTO app_settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (key, str(value)),
            )
    return get_all_settings()


def row_to_question(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "topic_id": row["topic_id"],
        "topic_name": row["topic_name"] if "topic_name" in row.keys() else None,
        "question_text": row["question_text"],
        "options": json.loads(row["options_json"]),
        "correct_key": row["correct_key"],
        "explanation": row["explanation"],
        "user_note": row["user_note"],
        "is_flagged": bool(row["is_flagged"]),
        "source_doc_id": row["source_doc_id"],
        "source_doc_name": row["source_doc_name"] if "source_doc_name" in row.keys() else None,
        "times_answered": row["times_answered"],
        "times_correct": row["times_correct"],
        "times_wrong": row["times_wrong"],
        "consecutive_correct": row["consecutive_correct"],
        "last_result": row["last_result"],
        "last_answered_at": row["last_answered_at"],
        "created_at": row["created_at"],
    }
