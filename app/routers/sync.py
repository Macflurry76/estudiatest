import json
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.auth import require_authenticated_user
from app.database import db_cursor, get_all_settings

router = APIRouter(prefix="/api/sync", tags=["sync"])


class OfflineQuestionUpdate(BaseModel):
    client_event_id: str = Field(..., min_length=4, max_length=120)
    question_id: int
    is_flagged: Optional[bool] = None
    user_note: Optional[str] = None


class OfflineAnswerItem(BaseModel):
    question_id: int
    queue_position: int = 0
    selected_key: Optional[str] = None
    is_correct: bool
    is_blank: bool = False
    is_repeat: bool = False
    repeat_count: int = 0
    answered_at: Optional[str] = None


class OfflineCompletedSession(BaseModel):
    client_event_id: str = Field(..., min_length=4, max_length=120)
    subject_id: int
    title: str
    mode: str = "topic"
    topic_ids: List[int] = Field(default_factory=list)
    config: Dict[str, Any] = Field(default_factory=dict)
    total_initial: int = 0
    correct_count: int = 0
    wrong_count: int = 0
    blank_count: int = 0
    repeated_correct_count: int = 0
    elapsed_seconds: int = 0
    started_at: Optional[str] = None
    completed_at: Optional[str] = None
    answers: List[OfflineAnswerItem] = Field(default_factory=list)


class SyncPushPayload(BaseModel):
    question_updates: List[OfflineQuestionUpdate] = Field(default_factory=list)
    completed_sessions: List[OfflineCompletedSession] = Field(default_factory=list)


def _build_snapshot(username: str) -> Dict[str, Any]:
    raw_settings = get_all_settings()
    safe_study_settings = {
        "default_repeat_wrong": raw_settings.get("default_repeat_wrong", "true").lower() == "true",
        "default_repeat_delay": int(raw_settings.get("default_repeat_delay", "3")),
        "default_repeat_until_correct": raw_settings.get("default_repeat_until_correct", "true").lower() == "true",
        "default_penalty": float(raw_settings.get("default_penalty", "0")),
        "default_shuffle_options": raw_settings.get("default_shuffle_options", "false").lower() == "true",
        "theme": raw_settings.get("theme", "light"),
    }

    with db_cursor() as cur:
        cur.execute("SELECT id, name, description, color, created_at FROM subjects ORDER BY created_at DESC, id DESC")
        subjects = [dict(r) for r in cur.fetchall()]

        cur.execute("SELECT id, subject_id, name, description, sort_order, created_at FROM topics ORDER BY sort_order ASC, id ASC")
        topics = [dict(r) for r in cur.fetchall()]

        cur.execute(
            """
            SELECT id, topic_id, filename, doc_type, extracted_chars, created_at
            FROM documents
            ORDER BY created_at ASC, id ASC
            """
        )
        documents = [dict(r) for r in cur.fetchall()]

        cur.execute(
            """
            SELECT id, topic_id, source_doc_id, question_text, options_json, correct_key, explanation,
                   user_note, is_flagged, times_answered, times_correct, times_wrong,
                   consecutive_correct, last_result, last_answered_at, created_at
            FROM questions
            ORDER BY id ASC
            """
        )
        questions = []
        for r in cur.fetchall():
            questions.append(
                {
                    "id": r["id"],
                    "topic_id": r["topic_id"],
                    "source_doc_id": r["source_doc_id"],
                    "question_text": r["question_text"],
                    "options": json.loads(r["options_json"]),
                    "correct_key": r["correct_key"],
                    "explanation": r["explanation"],
                    "user_note": r["user_note"],
                    "is_flagged": bool(r["is_flagged"]),
                    "times_answered": r["times_answered"],
                    "times_correct": r["times_correct"],
                    "times_wrong": r["times_wrong"],
                    "consecutive_correct": r["consecutive_correct"],
                    "last_result": r["last_result"],
                    "last_answered_at": r["last_answered_at"],
                    "created_at": r["created_at"],
                }
            )

    return {
        "synced_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "username": username,
        "settings": safe_study_settings,
        "subjects": subjects,
        "topics": topics,
        "documents": documents,
        "questions": questions,
    }


@router.get("/snapshot")
def get_offline_snapshot(request: Request) -> Dict[str, Any]:
    user = require_authenticated_user(request)
    return _build_snapshot(user["username"])


@router.post("/push")
def push_offline_changes(payload: SyncPushPayload, request: Request) -> Dict[str, Any]:
    user = require_authenticated_user(request)
    applied_updates = 0
    applied_sessions = 0
    skipped_duplicates = 0

    with db_cursor() as cur:
        # 1. Apply question updates (flags / personal notes) idempotently
        for upd in payload.question_updates:
            cur.execute("SELECT 1 FROM sync_events WHERE client_event_id = ?", (upd.client_event_id,))
            if cur.fetchone():
                skipped_duplicates += 1
                continue

            cur.execute("SELECT id, is_flagged, user_note FROM questions WHERE id = ?", (upd.question_id,))
            q_row = cur.fetchone()
            if q_row:
                new_flag = (1 if upd.is_flagged else 0) if upd.is_flagged is not None else q_row["is_flagged"]
                new_note = upd.user_note.strip() if upd.user_note is not None else q_row["user_note"]
                cur.execute(
                    "UPDATE questions SET is_flagged = ?, user_note = ? WHERE id = ?",
                    (new_flag, new_note, upd.question_id),
                )
                applied_updates += 1

            cur.execute(
                "INSERT INTO sync_events (client_event_id, event_type) VALUES (?, 'question_update')",
                (upd.client_event_id,),
            )

        # 2. Apply completed offline sessions idempotently
        for sess in payload.completed_sessions:
            cur.execute("SELECT 1 FROM sync_events WHERE client_event_id = ?", (sess.client_event_id,))
            if cur.fetchone():
                skipped_duplicates += 1
                continue

            cur.execute("SELECT id FROM subjects WHERE id = ?", (sess.subject_id,))
            if not cur.fetchone():
                # Subject was deleted on server; mark event processed so it doesn't stall sync
                cur.execute(
                    "INSERT INTO sync_events (client_event_id, event_type) VALUES (?, 'session_skipped')",
                    (sess.client_event_id,),
                )
                continue

            queue_stub = [
                {"question_id": a.question_id, "is_repeat": a.is_repeat, "repeat_count": a.repeat_count}
                for a in sess.answers
            ]
            now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            started = sess.started_at or now_str
            completed = sess.completed_at or now_str

            cur.execute(
                """
                INSERT INTO study_sessions
                (subject_id, title, mode, topic_ids_json, config_json, queue_json, current_index,
                 status, total_initial, correct_count, wrong_count, blank_count, repeated_correct_count,
                 elapsed_seconds, started_at, completed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sess.subject_id,
                    sess.title[:200],
                    sess.mode,
                    json.dumps(sess.topic_ids),
                    json.dumps(sess.config, ensure_ascii=False),
                    json.dumps(queue_stub),
                    len(queue_stub),
                    max(sess.total_initial, len([a for a in sess.answers if not a.is_repeat])),
                    sess.correct_count,
                    sess.wrong_count,
                    sess.blank_count,
                    sess.repeated_correct_count,
                    sess.elapsed_seconds,
                    started,
                    completed,
                ),
            )
            session_id = cur.lastrowid

            for ans in sess.answers:
                cur.execute("SELECT id FROM questions WHERE id = ?", (ans.question_id,))
                if not cur.fetchone():
                    continue
                cur.execute(
                    """
                    INSERT INTO session_answers
                    (session_id, question_id, queue_position, selected_key, is_correct, is_blank, is_repeat, repeat_count, answered_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        session_id,
                        ans.question_id,
                        ans.queue_position,
                        ans.selected_key,
                        1 if ans.is_correct else 0,
                        1 if ans.is_blank else 0,
                        1 if ans.is_repeat else 0,
                        ans.repeat_count,
                        ans.answered_at or completed,
                    ),
                )
                if not ans.is_blank:
                    if ans.is_correct:
                        cur.execute(
                            """
                            UPDATE questions
                            SET times_answered = times_answered + 1,
                                times_correct = times_correct + 1,
                                consecutive_correct = consecutive_correct + 1,
                                last_result = 'correct',
                                last_answered_at = ?
                            WHERE id = ?
                            """,
                            (ans.answered_at or completed, ans.question_id),
                        )
                    else:
                        cur.execute(
                            """
                            UPDATE questions
                            SET times_answered = times_answered + 1,
                                times_wrong = times_wrong + 1,
                                consecutive_correct = 0,
                                last_result = 'wrong',
                                last_answered_at = ?
                            WHERE id = ?
                            """,
                            (ans.answered_at or completed, ans.question_id),
                        )

            cur.execute(
                "INSERT INTO sync_events (client_event_id, event_type) VALUES (?, 'completed_session')",
                (sess.client_event_id,),
            )
            applied_sessions += 1

    return {
        "applied_sessions": applied_sessions,
        "applied_updates": applied_updates,
        "skipped_duplicates": skipped_duplicates,
        "snapshot": _build_snapshot(user["username"]),
    }
