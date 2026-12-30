import json
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, HTTPException, Query

from app.database import db_cursor, row_to_question
from app.models import QuestionCreate, QuestionUpdate, TopicCreate, TopicUpdate

router = APIRouter(tags=["topics"])


@router.post("/api/subjects/{subject_id}/topics", status_code=201)
def create_topic(subject_id: int, payload: TopicCreate) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT id FROM subjects WHERE id = ?", (subject_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Asignatura no encontrada")

        if payload.sort_order is None:
            cur.execute("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_ord FROM topics WHERE subject_id = ?", (subject_id,))
            sort_order = cur.fetchone()["next_ord"]
        else:
            sort_order = payload.sort_order

        cur.execute(
            "INSERT INTO topics (subject_id, name, description, sort_order) VALUES (?, ?, ?, ?)",
            (subject_id, payload.name.strip(), payload.description.strip(), sort_order),
        )
        topic_id = cur.lastrowid
        cur.execute("SELECT * FROM topics WHERE id = ?", (topic_id,))
        row = cur.fetchone()
    return dict(row)


@router.get("/api/topics/{topic_id}")
def get_topic(topic_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT t.*, s.name AS subject_name, s.color AS subject_color
            FROM topics t
            JOIN subjects s ON s.id = t.subject_id
            WHERE t.id = ?
            """,
            (topic_id,),
        )
        topic = cur.fetchone()
        if not topic:
            raise HTTPException(status_code=404, detail="Tema no encontrado")

        cur.execute(
            """
            SELECT
                COUNT(*) AS questions_count,
                SUM(CASE WHEN times_answered > 0 THEN 1 ELSE 0 END) AS answered_count,
                SUM(CASE WHEN times_answered = 0 THEN 1 ELSE 0 END) AS unseen_count,
                SUM(CASE WHEN times_wrong > 0 AND (last_result = 'wrong' OR consecutive_correct = 0) THEN 1 ELSE 0 END) AS failed_count,
                SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS flagged_count,
                SUM(CASE WHEN consecutive_correct >= 2 THEN 1 ELSE 0 END) AS mastered_count,
                COALESCE(SUM(times_correct), 0) AS total_correct,
                COALESCE(SUM(times_answered), 0) AS total_attempts
            FROM questions
            WHERE topic_id = ?
            """,
            (topic_id,),
        )
        st = cur.fetchone()

        cur.execute(
            """
            SELECT
                d.id,
                d.topic_id,
                d.filename,
                d.doc_type,
                d.extracted_chars,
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
            LEFT JOIN questions q ON q.source_doc_id = d.id
            WHERE d.topic_id = ?
            GROUP BY d.id
            ORDER BY d.created_at ASC, d.id ASC
            """,
            (topic_id,),
        )
        raw_docs = cur.fetchall()

        cur.execute(
            "SELECT COUNT(*) AS cnt FROM questions WHERE topic_id = ? AND source_doc_id IS NULL",
            (topic_id,),
        )
        manual_questions_count = cur.fetchone()["cnt"]

    docs = []
    for d in raw_docs:
        d_q = d["questions_count"] or 0
        d_att = d["total_attempts"] or 0
        d_corr = d["total_correct"] or 0
        docs.append(
            {
                "id": d["id"],
                "topic_id": d["topic_id"],
                "filename": d["filename"],
                "doc_type": d["doc_type"],
                "extracted_chars": d["extracted_chars"],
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

    attempts = st["total_attempts"] or 0
    q_cnt = st["questions_count"] or 0
    return {
        "id": topic["id"],
        "subject_id": topic["subject_id"],
        "subject_name": topic["subject_name"],
        "subject_color": topic["subject_color"],
        "name": topic["name"],
        "description": topic["description"],
        "sort_order": topic["sort_order"],
        "created_at": topic["created_at"],
        "manual_questions_count": manual_questions_count,
        "stats": {
            "questions_count": q_cnt,
            "answered_count": st["answered_count"] or 0,
            "unseen_count": st["unseen_count"] or 0,
            "failed_count": st["failed_count"] or 0,
            "flagged_count": st["flagged_count"] or 0,
            "mastered_count": st["mastered_count"] or 0,
            "accuracy_pct": round(((st["total_correct"] or 0) / attempts) * 100, 1) if attempts > 0 else None,
            "mastery_pct": round(((st["mastered_count"] or 0) / q_cnt) * 100, 1) if q_cnt > 0 else 0.0,
        },
        "documents": docs,
    }


@router.put("/api/topics/{topic_id}")
def update_topic(topic_id: int, payload: TopicUpdate) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM topics WHERE id = ?", (topic_id,))
        existing = cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Tema no encontrado")

        name = payload.name.strip() if payload.name is not None else existing["name"]
        desc = payload.description.strip() if payload.description is not None else existing["description"]
        sort_order = payload.sort_order if payload.sort_order is not None else existing["sort_order"]

        cur.execute(
            "UPDATE topics SET name = ?, description = ?, sort_order = ? WHERE id = ?",
            (name, desc, sort_order, topic_id),
        )
        cur.execute("SELECT * FROM topics WHERE id = ?", (topic_id,))
        row = cur.fetchone()
    return dict(row)


@router.delete("/api/topics/{topic_id}")
def delete_topic(topic_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("DELETE FROM topics WHERE id = ?", (topic_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Tema no encontrado")
    return {"deleted": True, "id": topic_id}


@router.get("/api/topics/{topic_id}/questions")
def list_topic_questions(
    topic_id: int,
    search: Optional[str] = Query(default=None),
    filter_by: str = Query(default="all"),
    doc_id: Optional[str] = Query(default=None),
) -> List[Dict[str, Any]]:
    clauses = ["q.topic_id = ?"]
    params: List[Any] = [topic_id]

    if doc_id == "manual":
        clauses.append("q.source_doc_id IS NULL")
    elif doc_id and doc_id.isdigit():
        clauses.append("q.source_doc_id = ?")
        params.append(int(doc_id))

    if filter_by == "failed":
        clauses.append("q.times_wrong > 0 AND (q.last_result = 'wrong' OR q.consecutive_correct = 0)")
    elif filter_by == "flagged":
        clauses.append("q.is_flagged = 1")
    elif filter_by == "unseen":
        clauses.append("q.times_answered = 0")
    elif filter_by == "mastered":
        clauses.append("q.consecutive_correct >= 2")

    if search and search.strip():
        like = f"%{search.strip()}%"
        clauses.append("(q.question_text LIKE ? OR q.options_json LIKE ? OR q.explanation LIKE ? OR q.user_note LIKE ?)")
        params.extend([like, like, like, like])

    where_sql = " AND ".join(clauses)
    with db_cursor() as cur:
        cur.execute(
            f"""
            SELECT q.*, t.name AS topic_name, d.filename AS source_doc_name
            FROM questions q
            JOIN topics t ON t.id = q.topic_id
            LEFT JOIN documents d ON d.id = q.source_doc_id
            WHERE {where_sql}
            ORDER BY q.id ASC
            """,
            params,
        )
        rows = cur.fetchall()
    return [row_to_question(r) for r in rows]


@router.post("/api/topics/{topic_id}/questions", status_code=201)
def create_question(topic_id: int, payload: QuestionCreate) -> Dict[str, Any]:
    opts = [{"key": o.key.strip().upper(), "text": o.text.strip()} for o in payload.options]
    keys = [o["key"] for o in opts]
    correct_key = payload.correct_key.strip().upper()
    if correct_key not in keys:
        raise HTTPException(status_code=400, detail=f"La respuesta correcta '{correct_key}' debe coincidir con una de las opciones ({', '.join(keys)}).")

    with db_cursor() as cur:
        cur.execute("SELECT id FROM topics WHERE id = ?", (topic_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Tema no encontrado")

        cur.execute(
            """
            INSERT INTO questions
            (topic_id, question_text, options_json, correct_key, explanation, user_note, is_flagged)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                topic_id,
                payload.question_text.strip(),
                json.dumps(opts, ensure_ascii=False),
                correct_key,
                payload.explanation.strip(),
                payload.user_note.strip(),
                1 if payload.is_flagged else 0,
            ),
        )
        q_id = cur.lastrowid
        cur.execute("SELECT q.*, t.name AS topic_name FROM questions q JOIN topics t ON t.id = q.topic_id WHERE q.id = ?", (q_id,))
        row = cur.fetchone()
    return row_to_question(row)


@router.put("/api/questions/{question_id}")
def update_question(question_id: int, payload: QuestionUpdate) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM questions WHERE id = ?", (question_id,))
        existing = cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Pregunta no encontrada")

        q_text = payload.question_text.strip() if payload.question_text is not None else existing["question_text"]
        opts = (
            [{"key": o.key.strip().upper(), "text": o.text.strip()} for o in payload.options]
            if payload.options is not None
            else json.loads(existing["options_json"])
        )
        correct_key = payload.correct_key.strip().upper() if payload.correct_key is not None else existing["correct_key"]
        if correct_key not in [o["key"] for o in opts]:
            raise HTTPException(status_code=400, detail="La respuesta correcta no coincide con ninguna opción.")

        explanation = payload.explanation.strip() if payload.explanation is not None else existing["explanation"]
        user_note = payload.user_note.strip() if payload.user_note is not None else existing["user_note"]
        is_flagged = (1 if payload.is_flagged else 0) if payload.is_flagged is not None else existing["is_flagged"]
        topic_id = payload.topic_id if payload.topic_id is not None else existing["topic_id"]

        cur.execute(
            """
            UPDATE questions
            SET topic_id = ?, question_text = ?, options_json = ?, correct_key = ?,
                explanation = ?, user_note = ?, is_flagged = ?
            WHERE id = ?
            """,
            (
                topic_id,
                q_text,
                json.dumps(opts, ensure_ascii=False),
                correct_key,
                explanation,
                user_note,
                is_flagged,
                question_id,
            ),
        )
        cur.execute("SELECT q.*, t.name AS topic_name FROM questions q JOIN topics t ON t.id = q.topic_id WHERE q.id = ?", (question_id,))
        row = cur.fetchone()
    return row_to_question(row)


@router.delete("/api/questions/{question_id}")
def delete_question(question_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("DELETE FROM questions WHERE id = ?", (question_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Pregunta no encontrada")
    return {"deleted": True, "id": question_id}


@router.post("/api/topics/{topic_id}/reset-stats")
def reset_topic_stats(topic_id: int, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    mode = (payload or {}).get("mode", "all_stats")
    with db_cursor() as cur:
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
                WHERE topic_id = ?
                """,
                (topic_id,),
            )
        elif mode == "flags_only":
            cur.execute("UPDATE questions SET is_flagged = 0 WHERE topic_id = ?", (topic_id,))
        else:
            cur.execute(
                """
                UPDATE questions
                SET times_answered = 0, times_correct = 0, times_wrong = 0,
                    consecutive_correct = 0, last_result = NULL, last_answered_at = NULL
                WHERE topic_id = ?
                """,
                (topic_id,),
            )
        updated = cur.rowcount
    return {"reset": True, "mode": mode, "updated_questions": updated}


@router.post("/api/questions/{question_id}/clear-error")
def clear_question_error(question_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT id FROM questions WHERE id = ?", (question_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Pregunta no encontrada")
        cur.execute(
            """
            UPDATE questions
            SET times_wrong = 0,
                times_answered = times_correct,
                last_result = CASE
                    WHEN last_result = 'wrong' THEN (CASE WHEN times_correct > 0 THEN 'correct' ELSE NULL END)
                    ELSE last_result
                END
            WHERE id = ?
            """,
            (question_id,),
        )
    return {"cleared": True, "id": question_id}


@router.post("/api/documents/{doc_id}/reset-stats")
def reset_document_stats(doc_id: int, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    mode = (payload or {}).get("mode", "errors_only")
    with db_cursor() as cur:
        cur.execute("SELECT id FROM documents WHERE id = ?", (doc_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Documento no encontrado")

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
                WHERE source_doc_id = ?
                """,
                (doc_id,),
            )
        elif mode == "flags_only":
            cur.execute("UPDATE questions SET is_flagged = 0 WHERE source_doc_id = ?", (doc_id,))
        else:
            cur.execute(
                """
                UPDATE questions
                SET times_answered = 0, times_correct = 0, times_wrong = 0,
                    consecutive_correct = 0, last_result = NULL, last_answered_at = NULL
                WHERE source_doc_id = ?
                """,
                (doc_id,),
            )
        updated = cur.rowcount
    return {"reset": True, "mode": mode, "updated_questions": updated}
