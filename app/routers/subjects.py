import json
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, HTTPException

from app.database import db_cursor
from app.models import SubjectCreate, SubjectImportPayload, SubjectUpdate

router = APIRouter(prefix="/api/subjects", tags=["subjects"])


@router.get("")
def list_subjects() -> List[Dict[str, Any]]:
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT
                s.id,
                s.name,
                s.description,
                s.color,
                s.created_at,
                (SELECT COUNT(*) FROM topics t WHERE t.subject_id = s.id) AS topics_count,
                (SELECT COUNT(*) FROM questions q JOIN topics t ON q.topic_id = t.id WHERE t.subject_id = s.id) AS questions_count,
                (SELECT COUNT(*) FROM questions q JOIN topics t ON q.topic_id = t.id WHERE t.subject_id = s.id AND q.times_answered > 0) AS answered_count,
                (SELECT COUNT(*) FROM questions q JOIN topics t ON q.topic_id = t.id WHERE t.subject_id = s.id AND q.times_wrong > 0 AND (q.last_result = 'wrong' OR q.consecutive_correct = 0)) AS failed_count,
                (SELECT COALESCE(SUM(q.times_correct), 0) FROM questions q JOIN topics t ON q.topic_id = t.id WHERE t.subject_id = s.id) AS total_correct,
                (SELECT COALESCE(SUM(q.times_answered), 0) FROM questions q JOIN topics t ON q.topic_id = t.id WHERE t.subject_id = s.id) AS total_attempts,
                (SELECT COUNT(*) FROM study_sessions ss WHERE ss.subject_id = s.id AND ss.status = 'in_progress') AS active_sessions_count
            FROM subjects s
            ORDER BY s.created_at DESC, s.id DESC
            """
        )
        rows = cur.fetchall()

    result = []
    for r in rows:
        total_attempts = r["total_attempts"] or 0
        accuracy = round((r["total_correct"] / total_attempts) * 100, 1) if total_attempts > 0 else None
        result.append(
            {
                "id": r["id"],
                "name": r["name"],
                "description": r["description"],
                "color": r["color"],
                "created_at": r["created_at"],
                "topics_count": r["topics_count"],
                "questions_count": r["questions_count"],
                "answered_count": r["answered_count"],
                "failed_count": r["failed_count"],
                "accuracy_pct": accuracy,
                "active_sessions_count": r["active_sessions_count"],
            }
        )
    return result


@router.post("", status_code=201)
def create_subject(payload: SubjectCreate) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute(
            "INSERT INTO subjects (name, description, color) VALUES (?, ?, ?)",
            (payload.name.strip(), payload.description.strip(), payload.color.strip() or "#1E4D7B"),
        )
        subject_id = cur.lastrowid
        cur.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,))
        row = cur.fetchone()
    return dict(row)


@router.get("/{subject_id}")
def get_subject_detail(subject_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,))
        subject = cur.fetchone()
        if not subject:
            raise HTTPException(status_code=404, detail="Asignatura no encontrada")

        cur.execute(
            """
            SELECT
                t.id,
                t.subject_id,
                t.name,
                t.description,
                t.sort_order,
                t.created_at,
                COUNT(q.id) AS questions_count,
                SUM(CASE WHEN q.times_answered > 0 THEN 1 ELSE 0 END) AS answered_count,
                SUM(CASE WHEN q.times_answered = 0 THEN 1 ELSE 0 END) AS unseen_count,
                SUM(CASE WHEN q.times_wrong > 0 AND (q.last_result = 'wrong' OR q.consecutive_correct = 0) THEN 1 ELSE 0 END) AS failed_count,
                SUM(CASE WHEN q.is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_count,
                SUM(CASE WHEN q.consecutive_correct >= 2 THEN 1 ELSE 0 END) AS mastered_count,
                COALESCE(SUM(q.times_correct), 0) AS total_correct,
                COALESCE(SUM(q.times_answered), 0) AS total_attempts
            FROM topics t
            LEFT JOIN questions q ON q.topic_id = t.id
            WHERE t.subject_id = ?
            GROUP BY t.id
            ORDER BY t.sort_order ASC, t.id ASC
            """,
            (subject_id,),
        )
        topic_rows = cur.fetchall()

        cur.execute(
            """
            SELECT
                d.id,
                d.topic_id,
                d.filename,
                d.doc_type,
                d.created_at,
                COUNT(q.id) AS questions_count,
                SUM(CASE WHEN q.times_answered > 0 THEN 1 ELSE 0 END) AS answered_count,
                SUM(CASE WHEN q.times_answered = 0 THEN 1 ELSE 0 END) AS unseen_count,
                SUM(CASE WHEN q.times_wrong > 0 AND (q.last_result = 'wrong' OR q.consecutive_correct = 0) THEN 1 ELSE 0 END) AS failed_count,
                SUM(CASE WHEN q.is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_count,
                SUM(CASE WHEN q.consecutive_correct >= 2 THEN 1 ELSE 0 END) AS mastered_count,
                COALESCE(SUM(q.times_correct), 0) AS total_correct,
                COALESCE(SUM(q.times_answered), 0) AS total_attempts
            FROM documents d
            JOIN topics t ON t.id = d.topic_id
            LEFT JOIN questions q ON q.source_doc_id = d.id
            WHERE t.subject_id = ? AND d.doc_type IN ('test', 'syllabus')
            GROUP BY d.id
            HAVING COUNT(q.id) > 0
            ORDER BY d.created_at ASC, d.id ASC
            """,
            (subject_id,),
        )
        doc_rows = cur.fetchall()

        cur.execute(
            """
            SELECT id, title, mode, status, total_initial, current_index,
                   correct_count, wrong_count, blank_count, repeated_correct_count,
                   elapsed_seconds, started_at, completed_at, queue_json
            FROM study_sessions
            WHERE subject_id = ?
            ORDER BY started_at DESC
            LIMIT 12
            """,
            (subject_id,),
        )
        session_rows = cur.fetchall()

    docs_by_topic: Dict[int, List[Dict[str, Any]]] = {}
    for d in doc_rows:
        d_q = d["questions_count"] or 0
        d_att = d["total_attempts"] or 0
        d_corr = d["total_correct"] or 0
        docs_by_topic.setdefault(d["topic_id"], []).append(
            {
                "id": d["id"],
                "topic_id": d["topic_id"],
                "filename": d["filename"],
                "doc_type": d["doc_type"],
                "created_at": d["created_at"],
                "questions_count": d_q,
                "answered_count": d["answered_count"] or 0,
                "unseen_count": d["unseen_count"] or 0,
                "failed_count": d["failed_count"] or 0,
                "flagged_count": d["flagged_count"] or 0,
                "mastered_count": d["mastered_count"] or 0,
                "accuracy_pct": round((d_corr / d_att) * 100, 1) if d_att > 0 else None,
                "mastery_pct": round(((d["mastered_count"] or 0) / d_q) * 100, 1) if d_q > 0 else 0.0,
            }
        )

    topics = []
    total_q = 0
    total_failed = 0
    total_flagged = 0
    total_unseen = 0
    total_correct_attempts = 0
    total_all_attempts = 0

    for t in topic_rows:
        q_cnt = t["questions_count"] or 0
        attempts = t["total_attempts"] or 0
        correct = t["total_correct"] or 0
        accuracy = round((correct / attempts) * 100, 1) if attempts > 0 else None
        mastery = round(((t["mastered_count"] or 0) / q_cnt) * 100, 1) if q_cnt > 0 else 0.0

        total_q += q_cnt
        total_failed += t["failed_count"] or 0
        total_flagged += t["flagged_count"] or 0
        total_unseen += t["unseen_count"] or 0
        total_correct_attempts += correct
        total_all_attempts += attempts

        topics.append(
            {
                "id": t["id"],
                "subject_id": t["subject_id"],
                "name": t["name"],
                "description": t["description"],
                "sort_order": t["sort_order"],
                "created_at": t["created_at"],
                "questions_count": q_cnt,
                "answered_count": t["answered_count"] or 0,
                "unseen_count": t["unseen_count"] or 0,
                "failed_count": t["failed_count"] or 0,
                "flagged_count": t["flagged_count"] or 0,
                "mastered_count": t["mastered_count"] or 0,
                "accuracy_pct": accuracy,
                "mastery_pct": mastery,
                "documents": docs_by_topic.get(t["id"], []),
            }
        )

    sessions = []
    for s in session_rows:
        queue = json.loads(s["queue_json"])
        sessions.append(
            {
                "id": s["id"],
                "title": s["title"],
                "mode": s["mode"],
                "status": s["status"],
                "total_initial": s["total_initial"],
                "queue_length": len(queue),
                "current_index": s["current_index"],
                "correct_count": s["correct_count"],
                "wrong_count": s["wrong_count"],
                "blank_count": s["blank_count"],
                "repeated_correct_count": s["repeated_correct_count"],
                "elapsed_seconds": s["elapsed_seconds"],
                "started_at": s["started_at"],
                "completed_at": s["completed_at"],
            }
        )

    return {
        "id": subject["id"],
        "name": subject["name"],
        "description": subject["description"],
        "color": subject["color"],
        "created_at": subject["created_at"],
        "stats": {
            "topics_count": len(topics),
            "questions_count": total_q,
            "failed_count": total_failed,
            "flagged_count": total_flagged,
            "unseen_count": total_unseen,
            "accuracy_pct": round((total_correct_attempts / total_all_attempts) * 100, 1)
            if total_all_attempts > 0
            else None,
        },
        "topics": topics,
        "sessions": sessions,
    }


@router.put("/{subject_id}")
def update_subject(subject_id: int, payload: SubjectUpdate) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,))
        existing = cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Asignatura no encontrada")

        name = payload.name.strip() if payload.name is not None else existing["name"]
        desc = payload.description.strip() if payload.description is not None else existing["description"]
        color = payload.color.strip() if payload.color is not None else existing["color"]

        cur.execute(
            "UPDATE subjects SET name = ?, description = ?, color = ? WHERE id = ?",
            (name, desc, color, subject_id),
        )
        cur.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,))
        row = cur.fetchone()
    return dict(row)


@router.delete("/{subject_id}")
def delete_subject(subject_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("DELETE FROM subjects WHERE id = ?", (subject_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Asignatura no encontrada")
    return {"deleted": True, "id": subject_id}


@router.post("/{subject_id}/reset-stats")
def reset_subject_stats(subject_id: int, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    mode = (payload or {}).get("mode", "errors_only")
    with db_cursor() as cur:
        cur.execute("SELECT id FROM subjects WHERE id = ?", (subject_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Asignatura no encontrada")

        if mode == "errors_only":
            cur.execute(
                """
                UPDATE questions
                SET times_wrong = 0,
                    times_answered = times_correct,
                    last_result = CASE
                        WHEN last_result = 'wrong' THEN (CASE WHEN times_correct > 0 THEN 'correct' ELSE NULL END)
                        ELSE last_result
                    END
                WHERE topic_id IN (SELECT id FROM topics WHERE subject_id = ?)
                """,
                (subject_id,),
            )
        elif mode == "flags_only":
            cur.execute(
                """
                UPDATE questions
                SET is_flagged = 0
                WHERE topic_id IN (SELECT id FROM topics WHERE subject_id = ?)
                """,
                (subject_id,),
            )
        else:
            cur.execute(
                """
                UPDATE questions
                SET times_answered = 0,
                    times_correct = 0,
                    times_wrong = 0,
                    consecutive_correct = 0,
                    last_result = NULL,
                    last_answered_at = NULL
                WHERE topic_id IN (SELECT id FROM topics WHERE subject_id = ?)
                """,
                (subject_id,),
            )
        updated = cur.rowcount
    return {"reset": True, "mode": mode, "updated_questions": updated}


@router.get("/{subject_id}/export")
def export_subject(subject_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,))
        subject = cur.fetchone()
        if not subject:
            raise HTTPException(status_code=404, detail="Asignatura no encontrada")

        cur.execute(
            "SELECT * FROM topics WHERE subject_id = ? ORDER BY sort_order ASC, id ASC",
            (subject_id,),
        )
        topics_rows = cur.fetchall()
        topics_out = []
        for t in topics_rows:
            cur.execute("SELECT * FROM questions WHERE topic_id = ? ORDER BY id ASC", (t["id"],))
            qs = cur.fetchall()
            topics_out.append(
                {
                    "name": t["name"],
                    "description": t["description"],
                    "sort_order": t["sort_order"],
                    "questions": [
                        {
                            "question_text": q["question_text"],
                            "options": json.loads(q["options_json"]),
                            "correct_key": q["correct_key"],
                            "explanation": q["explanation"],
                            "user_note": q["user_note"],
                            "is_flagged": bool(q["is_flagged"]),
                        }
                        for q in qs
                    ],
                }
            )

    return {
        "format": "estudiatest-v1",
        "name": subject["name"],
        "description": subject["description"],
        "color": subject["color"],
        "topics": topics_out,
    }


@router.post("/import", status_code=201)
def import_subject(payload: SubjectImportPayload) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute(
            "INSERT INTO subjects (name, description, color) VALUES (?, ?, ?)",
            (payload.name.strip(), payload.description.strip(), payload.color.strip() or "#1E4D7B"),
        )
        subject_id = cur.lastrowid
        imported_topics = 0
        imported_questions = 0

        for idx, t in enumerate(payload.topics):
            t_name = str(t.get("name") or f"Tema {idx + 1}").strip()
            t_desc = str(t.get("description") or "").strip()
            t_order = int(t.get("sort_order") if t.get("sort_order") is not None else idx)
            cur.execute(
                "INSERT INTO topics (subject_id, name, description, sort_order) VALUES (?, ?, ?, ?)",
                (subject_id, t_name, t_desc, t_order),
            )
            topic_id = cur.lastrowid
            imported_topics += 1

            for q in t.get("questions") or []:
                q_text = str(q.get("question_text") or "").strip()
                options = q.get("options") or []
                correct_key = str(q.get("correct_key") or "A").strip().upper()
                if not q_text or len(options) < 2:
                    continue
                cur.execute(
                    """
                    INSERT INTO questions
                    (topic_id, question_text, options_json, correct_key, explanation, user_note, is_flagged)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        topic_id,
                        q_text,
                        json.dumps(options, ensure_ascii=False),
                        correct_key,
                        str(q.get("explanation") or "").strip(),
                        str(q.get("user_note") or "").strip(),
                        1 if q.get("is_flagged") else 0,
                    ),
                )
                imported_questions += 1

    return {
        "id": subject_id,
        "name": payload.name,
        "imported_topics": imported_topics,
        "imported_questions": imported_questions,
    }
