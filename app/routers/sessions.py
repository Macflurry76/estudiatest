import json
import random
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query

from app.database import db_cursor, row_to_question
from app.models import (
    SessionAnswerRequest,
    SessionCreateRequest,
    SessionUpdateProgressRequest,
)

router = APIRouter(prefix="/api/sessions", tags=["sessions"])

MAX_REPEATS_PER_QUESTION = 6


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _select_questions(
    rows: List[Any],
    count: int,
    strategy: str,
    allow_cycle: bool,
) -> List[Any]:
    pool = list(rows)
    if not pool:
        return []

    if strategy == "sequential":
        selected = pool[:count]
    elif strategy == "random":
        random.shuffle(pool)
        selected = pool[:count]
    elif strategy == "mistakes_first":
        random.shuffle(pool)
        pool.sort(
            key=lambda r: (
                0 if (r["last_result"] == "wrong" or (r["times_wrong"] > 0 and r["consecutive_correct"] == 0)) else 1,
                -r["times_wrong"],
                r["times_answered"],
            )
        )
        selected = pool[:count]
    elif strategy == "unseen_first":
        random.shuffle(pool)
        pool.sort(key=lambda r: (r["times_answered"], -r["times_wrong"]))
        selected = pool[:count]
    else:
        # "smart": weighted priority combining failed questions, unseen questions, and low mastery
        scored = []
        for r in pool:
            if r["last_result"] == "wrong":
                priority = 4.0 + min(r["times_wrong"], 5) * 0.5
            elif r["times_answered"] == 0:
                priority = 3.2
            elif r["consecutive_correct"] == 0 and r["times_wrong"] > 0:
                priority = 3.5
            elif r["consecutive_correct"] == 1:
                priority = 2.0
            else:
                priority = max(0.5, 1.5 - r["consecutive_correct"] * 0.2)
            # Add controlled randomness so sessions don't feel identical
            scored.append((priority + random.uniform(0, 1.6), r))
        scored.sort(key=lambda x: x[0], reverse=True)
        selected = [r for _, r in scored[:count]]
        random.shuffle(selected)

    if allow_cycle and len(selected) < count and len(pool) > 0:
        while len(selected) < count:
            extra = list(pool)
            random.shuffle(extra)
            needed = count - len(selected)
            selected.extend(extra[:needed])

    return selected


def _build_option_order(options_json: str, shuffle_options: bool) -> List[str]:
    opts = json.loads(options_json)
    keys = [o["key"] for o in opts]
    if shuffle_options:
        random.shuffle(keys)
    return keys


def _format_question_for_session(q_row: Any, queue_item: Dict[str, Any]) -> Dict[str, Any]:
    q = row_to_question(q_row)
    opt_map = {o["key"]: o for o in q["options"]}
    order = queue_item.get("option_order") or [o["key"] for o in q["options"]]
    ordered_opts = []
    for idx, orig_key in enumerate(order):
        if orig_key in opt_map:
            ordered_opts.append(
                {
                    "key": orig_key,
                    "display_key": chr(65 + idx),
                    "text": opt_map[orig_key]["text"],
                }
            )
    # Include any options not listed in order just in case
    seen = {o["key"] for o in ordered_opts}
    for o in q["options"]:
        if o["key"] not in seen:
            ordered_opts.append(
                {
                    "key": o["key"],
                    "display_key": chr(65 + len(ordered_opts)),
                    "text": o["text"],
                }
            )

    return {
        "id": q["id"],
        "topic_id": q["topic_id"],
        "topic_name": q["topic_name"],
        "question_text": q["question_text"],
        "options": ordered_opts,
        "user_note": q["user_note"],
        "is_flagged": q["is_flagged"],
        "times_answered": q["times_answered"],
        "times_correct": q["times_correct"],
        "times_wrong": q["times_wrong"],
        "last_result": q["last_result"],
        "is_repeat": bool(queue_item.get("is_repeat", False)),
        "repeat_count": int(queue_item.get("repeat_count", 0)),
        "repeat_origin": queue_item.get("repeat_origin", "initial"),
        "previously_failed_history": bool(q["times_wrong"] > 0 and not queue_item.get("is_repeat", False)),
    }


@router.get("")
def list_sessions(
    subject_id: Optional[int] = Query(default=None),
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
) -> List[Dict[str, Any]]:
    clauses = []
    params: List[Any] = []
    if subject_id is not None:
        clauses.append("ss.subject_id = ?")
        params.append(subject_id)
    if status:
        clauses.append("ss.status = ?")
        params.append(status)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(limit)

    with db_cursor() as cur:
        cur.execute(
            f"""
            SELECT ss.*, s.name AS subject_name, s.color AS subject_color
            FROM study_sessions ss
            JOIN subjects s ON s.id = ss.subject_id
            {where_sql}
            ORDER BY CASE WHEN ss.status = 'in_progress' THEN 0 ELSE 1 END, ss.started_at DESC
            LIMIT ?
            """,
            params,
        )
        rows = cur.fetchall()

    out = []
    for r in rows:
        queue = json.loads(r["queue_json"])
        out.append(
            {
                "id": r["id"],
                "subject_id": r["subject_id"],
                "subject_name": r["subject_name"],
                "subject_color": r["subject_color"],
                "title": r["title"],
                "mode": r["mode"],
                "status": r["status"],
                "total_initial": r["total_initial"],
                "queue_length": len(queue),
                "current_index": r["current_index"],
                "correct_count": r["correct_count"],
                "wrong_count": r["wrong_count"],
                "blank_count": r["blank_count"],
                "repeated_correct_count": r["repeated_correct_count"],
                "elapsed_seconds": r["elapsed_seconds"],
                "started_at": r["started_at"],
                "completed_at": r["completed_at"],
            }
        )
    return out


@router.post("", status_code=201)
def create_session(payload: SessionCreateRequest) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT id, name FROM subjects WHERE id = ?", (payload.subject_id,))
        subject = cur.fetchone()
        if not subject:
            raise HTTPException(status_code=404, detail="Asignatura no encontrada")

        topic_ids = list(dict.fromkeys(payload.topic_ids))
        if payload.mode == "mixed" or not topic_ids:
            cur.execute("SELECT id, name FROM topics WHERE subject_id = ? ORDER BY sort_order ASC, id ASC", (payload.subject_id,))
            topics = cur.fetchall()
            topic_ids = [t["id"] for t in topics]
            topic_names = [t["name"] for t in topics]
        else:
            placeholders = ",".join("?" for _ in topic_ids)
            cur.execute(
                f"SELECT id, name FROM topics WHERE subject_id = ? AND id IN ({placeholders}) ORDER BY sort_order ASC, id ASC",
                [payload.subject_id] + topic_ids,
            )
            topics = cur.fetchall()
            topic_ids = [t["id"] for t in topics]
            topic_names = [t["name"] for t in topics]

        if not topic_ids:
            raise HTTPException(status_code=400, detail="No hay temas disponibles en esta asignatura.")

        doc_ids = list(dict.fromkeys(payload.doc_ids))
        doc_names: List[str] = []
        if doc_ids:
            doc_ph = ",".join("?" for _ in doc_ids)
            cur.execute(
                f"""
                SELECT d.id, d.filename, d.topic_id
                FROM documents d
                JOIN topics t ON t.id = d.topic_id
                WHERE t.subject_id = ? AND d.id IN ({doc_ph})
                ORDER BY d.created_at ASC, d.id ASC
                """,
                [payload.subject_id] + doc_ids,
            )
            doc_rows = cur.fetchall()
            doc_ids = [d["id"] for d in doc_rows]
            doc_names = [d["filename"] for d in doc_rows]
            if not doc_ids:
                raise HTTPException(status_code=400, detail="No se encontraron los documentos PDF seleccionados.")

        placeholders = ",".join("?" for _ in topic_ids)
        where_clauses = [f"q.topic_id IN ({placeholders})"]
        query_params: List[Any] = list(topic_ids)

        if doc_ids:
            doc_ph = ",".join("?" for _ in doc_ids)
            where_clauses.append(f"q.source_doc_id IN ({doc_ph})")
            query_params.extend(doc_ids)

        if payload.mode == "mistakes":
            where_clauses.append("q.times_wrong > 0 AND (q.last_result = 'wrong' OR q.consecutive_correct = 0)")
        elif payload.mode == "flagged":
            where_clauses.append("q.is_flagged = 1")
        elif payload.mode == "unseen":
            where_clauses.append("q.times_answered = 0")

        where_sql = " AND ".join(where_clauses)
        cur.execute(
            f"""
            SELECT q.*, t.name AS topic_name
            FROM questions q
            JOIN topics t ON t.id = q.topic_id
            WHERE {where_sql}
            ORDER BY q.id ASC
            """,
            query_params,
        )
        available_rows = cur.fetchall()

        if not available_rows:
            mode_msg = {
                "mistakes": "No tienes preguntas falladas pendientes en esta selección. ¡Buen trabajo!",
                "flagged": "No hay preguntas marcadas como dudosas en esta selección.",
                "unseen": "Ya has respondido todas las preguntas disponibles en esta selección.",
            }.get(payload.mode, "No hay preguntas cargadas en la selección elegida.")
            raise HTTPException(status_code=400, detail=mode_msg)

        selected = _select_questions(
            available_rows,
            count=payload.question_count,
            strategy=payload.selection_strategy,
            allow_cycle=payload.allow_cycle_if_fewer,
        )

        queue = [
            {
                "question_id": r["id"],
                "is_repeat": False,
                "repeat_count": 0,
                "repeat_origin": "initial",
                "option_order": _build_option_order(r["options_json"], payload.shuffle_options),
            }
            for r in selected
        ]

        scope_label = (
            doc_names[0]
            if len(doc_names) == 1
            else (f"{len(doc_names)} PDFs" if len(doc_names) > 1 else (topic_names[0] if len(topic_names) == 1 else subject["name"]))
        )

        if payload.title and payload.title.strip():
            title = payload.title.strip()
        elif payload.mode == "mixed":
            title = f"Mezcla total · {subject['name']}"
        elif payload.mode == "mistakes":
            title = f"Repaso de fallos · {scope_label}"
        elif payload.mode == "flagged":
            title = f"Preguntas dudosas · {scope_label}"
        elif payload.mode == "unseen":
            title = f"Preguntas nuevas · {scope_label}"
        elif doc_names:
            title = doc_names[0] if len(doc_names) == 1 else f"Mezcla ({len(doc_names)} PDFs) · {subject['name']}"
        elif len(topic_names) == 1:
            title = topic_names[0]
        else:
            title = f"Mezcla ({len(topic_names)} temas) · {subject['name']}"

        config = {
            "requested_count": payload.question_count,
            "available_count": len(available_rows),
            "doc_ids": doc_ids,
            "selection_strategy": payload.selection_strategy,
            "repeat_wrong": payload.repeat_wrong,
            "repeat_delay": payload.repeat_delay,
            "repeat_until_correct": payload.repeat_until_correct,
            "penalty": payload.penalty,
            "shuffle_options": payload.shuffle_options,
            "exam_mode": payload.exam_mode,
            "timer_minutes": payload.timer_minutes,
        }

        cur.execute(
            """
            INSERT INTO study_sessions
            (subject_id, title, mode, topic_ids_json, config_json, queue_json, current_index, status, total_initial)
            VALUES (?, ?, ?, ?, ?, ?, 0, 'in_progress', ?)
            """,
            (
                payload.subject_id,
                title,
                payload.mode,
                json.dumps(topic_ids),
                json.dumps(config, ensure_ascii=False),
                json.dumps(queue, ensure_ascii=False),
                len(queue),
            ),
        )
        session_id = cur.lastrowid

    return get_session_state(session_id)


@router.get("/{session_id}")
def get_session_state(session_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT ss.*, s.name AS subject_name, s.color AS subject_color
            FROM study_sessions ss
            JOIN subjects s ON s.id = ss.subject_id
            WHERE ss.id = ?
            """,
            (session_id,),
        )
        ss = cur.fetchone()
        if not ss:
            raise HTTPException(status_code=404, detail="Sesión de test no encontrada")

        queue = json.loads(ss["queue_json"])
        config = json.loads(ss["config_json"])
        current_idx = ss["current_index"]

        current_question = None
        if ss["status"] == "in_progress" and current_idx < len(queue):
            item = queue[current_idx]
            cur.execute(
                """
                SELECT q.*, t.name AS topic_name
                FROM questions q
                JOIN topics t ON t.id = q.topic_id
                WHERE q.id = ?
                """,
                (item["question_id"],),
            )
            q_row = cur.fetchone()
            if q_row:
                current_question = _format_question_for_session(q_row, item)

        pending_repeats = sum(
            1 for idx in range(current_idx, len(queue)) if queue[idx].get("is_repeat")
        )

    return {
        "id": ss["id"],
        "subject_id": ss["subject_id"],
        "subject_name": ss["subject_name"],
        "subject_color": ss["subject_color"],
        "title": ss["title"],
        "mode": ss["mode"],
        "status": ss["status"],
        "config": config,
        "total_initial": ss["total_initial"],
        "queue_length": len(queue),
        "current_index": current_idx,
        "remaining_count": max(0, len(queue) - current_idx),
        "pending_repeats": pending_repeats,
        "correct_count": ss["correct_count"],
        "wrong_count": ss["wrong_count"],
        "blank_count": ss["blank_count"],
        "repeated_correct_count": ss["repeated_correct_count"],
        "elapsed_seconds": ss["elapsed_seconds"],
        "started_at": ss["started_at"],
        "completed_at": ss["completed_at"],
        "current_question": current_question,
    }


@router.post("/{session_id}/answer")
def submit_answer(session_id: int, payload: SessionAnswerRequest) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM study_sessions WHERE id = ?", (session_id,))
        ss = cur.fetchone()
        if not ss:
            raise HTTPException(status_code=404, detail="Sesión de test no encontrada")
        if ss["status"] != "in_progress":
            raise HTTPException(status_code=400, detail="Esta sesión ya está finalizada.")

        queue = json.loads(ss["queue_json"])
        config = json.loads(ss["config_json"])
        current_idx = ss["current_index"]

        if current_idx >= len(queue):
            raise HTTPException(status_code=400, detail="No quedan preguntas pendientes en la sesión.")

        item = queue[current_idx]
        q_id = item["question_id"]
        is_repeat = bool(item.get("is_repeat", False))
        repeat_count = int(item.get("repeat_count", 0))

        cur.execute(
            """
            SELECT q.*, t.name AS topic_name
            FROM questions q
            JOIN topics t ON t.id = q.topic_id
            WHERE q.id = ?
            """,
            (q_id,),
        )
        q_row = cur.fetchone()
        if not q_row:
            raise HTTPException(status_code=404, detail="La pregunta fue eliminada.")

        options = json.loads(q_row["options_json"])
        correct_key = q_row["correct_key"].upper()
        selected_key = payload.selected_key.strip().upper() if payload.selected_key else None
        is_blank = selected_key is None
        is_correct = (not is_blank) and (selected_key == correct_key)

        # Update question historical stats
        if not is_blank:
            if is_correct:
                cur.execute(
                    """
                    UPDATE questions
                    SET times_answered = times_answered + 1,
                        times_correct = times_correct + 1,
                        consecutive_correct = consecutive_correct + 1,
                        last_result = 'correct',
                        last_answered_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    """,
                    (q_id,),
                )
            else:
                cur.execute(
                    """
                    UPDATE questions
                    SET times_answered = times_answered + 1,
                        times_wrong = times_wrong + 1,
                        consecutive_correct = 0,
                        last_result = 'wrong',
                        last_answered_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    """,
                    (q_id,),
                )

        # Insert session answer record
        cur.execute(
            """
            INSERT INTO session_answers
            (session_id, question_id, queue_position, selected_key, is_correct, is_blank, is_repeat, repeat_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                session_id,
                q_id,
                current_idx,
                selected_key,
                1 if is_correct else 0,
                1 if is_blank else 0,
                1 if is_repeat else 0,
                repeat_count,
            ),
        )

        # Reincidencia: schedule missed (or blank) question later in the same session
        will_repeat = False
        repeat_in_steps: Optional[int] = None
        exam_mode = bool(config.get("exam_mode", False))
        should_repeat = (
            not is_correct
            and not exam_mode
            and bool(config.get("repeat_wrong", True))
            and (
                (bool(config.get("repeat_until_correct", True)) and repeat_count < MAX_REPEATS_PER_QUESTION)
                or repeat_count == 0
            )
        )

        next_idx = current_idx + 1
        if should_repeat:
            delay = max(1, int(config.get("repeat_delay", 3)))
            insert_pos = min(len(queue), next_idx + delay)
            new_order = _build_option_order(
                q_row["options_json"], bool(config.get("shuffle_options", False))
            )
            queue.insert(
                insert_pos,
                {
                    "question_id": q_id,
                    "is_repeat": True,
                    "repeat_count": repeat_count + 1,
                    "repeat_origin": "session_wrong",
                    "option_order": new_order,
                },
            )
            will_repeat = True
            repeat_in_steps = insert_pos - next_idx

        # Update session counters
        correct_count = ss["correct_count"] + (1 if (is_correct and not is_repeat) else 0)
        wrong_count = ss["wrong_count"] + (1 if (not is_correct and not is_blank and not is_repeat) else 0)
        blank_count = ss["blank_count"] + (1 if (is_blank and not is_repeat) else 0)
        repeated_correct_count = ss["repeated_correct_count"] + (1 if (is_correct and is_repeat) else 0)
        elapsed_seconds = payload.elapsed_seconds if payload.elapsed_seconds is not None else ss["elapsed_seconds"]

        is_completed = next_idx >= len(queue)
        new_status = "completed" if is_completed else "in_progress"
        completed_at = _now_iso() if is_completed else None

        cur.execute(
            """
            UPDATE study_sessions
            SET queue_json = ?,
                current_index = ?,
                status = ?,
                correct_count = ?,
                wrong_count = ?,
                blank_count = ?,
                repeated_correct_count = ?,
                elapsed_seconds = ?,
                completed_at = COALESCE(?, completed_at)
            WHERE id = ?
            """,
            (
                json.dumps(queue, ensure_ascii=False),
                next_idx,
                new_status,
                correct_count,
                wrong_count,
                blank_count,
                repeated_correct_count,
                elapsed_seconds,
                completed_at,
                session_id,
            ),
        )

    correct_opt = next((o for o in options if o["key"].upper() == correct_key), None)
    return {
        "session_id": session_id,
        "question_id": q_id,
        "selected_key": selected_key,
        "is_blank": is_blank,
        "is_correct": is_correct,
        "is_repeat": is_repeat,
        "repeat_count": repeat_count,
        "correct_key": None if exam_mode else correct_key,
        "correct_option_text": None if exam_mode else (correct_opt["text"] if correct_opt else ""),
        "explanation": None if exam_mode else q_row["explanation"],
        "user_note": q_row["user_note"],
        "is_flagged": bool(q_row["is_flagged"]),
        "will_repeat": will_repeat,
        "repeat_in_steps": repeat_in_steps,
        "session_completed": is_completed,
        "queue_length": len(queue),
        "next_index": next_idx,
        "stats": {
            "correct_count": correct_count,
            "wrong_count": wrong_count,
            "blank_count": blank_count,
            "repeated_correct_count": repeated_correct_count,
        },
    }


@router.post("/{session_id}/finish")
def finish_session(session_id: int, payload: Optional[SessionUpdateProgressRequest] = None) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM study_sessions WHERE id = ?", (session_id,))
        ss = cur.fetchone()
        if not ss:
            raise HTTPException(status_code=404, detail="Sesión no encontrada")

        elapsed = payload.elapsed_seconds if (payload and payload.elapsed_seconds is not None) else ss["elapsed_seconds"]
        cur.execute(
            """
            UPDATE study_sessions
            SET status = 'completed', elapsed_seconds = ?, completed_at = COALESCE(completed_at, ?)
            WHERE id = ?
            """,
            (elapsed, _now_iso(), session_id),
        )
    return get_session_summary(session_id)


@router.get("/{session_id}/summary")
def get_session_summary(session_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT ss.*, s.name AS subject_name, s.color AS subject_color
            FROM study_sessions ss
            JOIN subjects s ON s.id = ss.subject_id
            WHERE ss.id = ?
            """,
            (session_id,),
        )
        ss = cur.fetchone()
        if not ss:
            raise HTTPException(status_code=404, detail="Sesión no encontrada")

        cur.execute(
            """
            SELECT sa.*, q.question_text, q.options_json, q.correct_key, q.explanation,
                   q.user_note, q.is_flagged, q.topic_id, t.name AS topic_name
            FROM session_answers sa
            JOIN questions q ON q.id = sa.question_id
            JOIN topics t ON t.id = q.topic_id
            WHERE sa.session_id = ?
            ORDER BY sa.queue_position ASC, sa.id ASC
            """,
            (session_id,),
        )
        answer_rows = cur.fetchall()

    config = json.loads(ss["config_json"])
    penalty = float(config.get("penalty", 0.0))

    # Separate first-pass metrics vs repetition recovery
    first_pass = [a for a in answer_rows if not a["is_repeat"]]
    repeat_pass = [a for a in answer_rows if a["is_repeat"]]

    fp_total = len(first_pass)
    fp_correct = sum(1 for a in first_pass if a["is_correct"])
    fp_wrong = sum(1 for a in first_pass if (not a["is_correct"] and not a["is_blank"]))
    fp_blank = sum(1 for a in first_pass if a["is_blank"])

    raw_score_10 = round((fp_correct / fp_total) * 10, 2) if fp_total > 0 else 0.0
    net_points = max(0.0, fp_correct - fp_wrong * penalty)
    penalized_score_10 = round((net_points / fp_total) * 10, 2) if fp_total > 0 else 0.0
    accuracy_pct = round((fp_correct / fp_total) * 100, 1) if fp_total > 0 else 0.0

    # Topic breakdown (first-pass)
    topic_map: Dict[int, Dict[str, Any]] = {}
    for a in first_pass:
        tid = a["topic_id"]
        if tid not in topic_map:
            topic_map[tid] = {
                "topic_id": tid,
                "topic_name": a["topic_name"],
                "total": 0,
                "correct": 0,
                "wrong": 0,
                "blank": 0,
            }
        topic_map[tid]["total"] += 1
        if a["is_correct"]:
            topic_map[tid]["correct"] += 1
        elif a["is_blank"]:
            topic_map[tid]["blank"] += 1
        else:
            topic_map[tid]["wrong"] += 1

    topic_breakdown = []
    for t in topic_map.values():
        t["accuracy_pct"] = round((t["correct"] / t["total"]) * 100, 1) if t["total"] > 0 else 0.0
        topic_breakdown.append(t)

    # Group detailed history per unique question
    review_items = []
    failed_question_ids = []
    seen_failed = set()

    for a in answer_rows:
        if not a["is_correct"] and a["question_id"] not in seen_failed:
            seen_failed.add(a["question_id"])
            failed_question_ids.append(a["question_id"])

        review_items.append(
            {
                "answer_id": a["id"],
                "question_id": a["question_id"],
                "topic_id": a["topic_id"],
                "topic_name": a["topic_name"],
                "queue_position": a["queue_position"],
                "question_text": a["question_text"],
                "options": json.loads(a["options_json"]),
                "correct_key": a["correct_key"],
                "selected_key": a["selected_key"],
                "is_correct": bool(a["is_correct"]),
                "is_blank": bool(a["is_blank"]),
                "is_repeat": bool(a["is_repeat"]),
                "repeat_count": a["repeat_count"],
                "explanation": a["explanation"],
                "user_note": a["user_note"],
                "is_flagged": bool(a["is_flagged"]),
            }
        )

    return {
        "id": ss["id"],
        "subject_id": ss["subject_id"],
        "subject_name": ss["subject_name"],
        "subject_color": ss["subject_color"],
        "title": ss["title"],
        "mode": ss["mode"],
        "status": ss["status"],
        "config": config,
        "topic_ids": json.loads(ss["topic_ids_json"]),
        "elapsed_seconds": ss["elapsed_seconds"],
        "started_at": ss["started_at"],
        "completed_at": ss["completed_at"],
        "metrics": {
            "total_initial": ss["total_initial"],
            "answered_initial": fp_total,
            "correct": fp_correct,
            "wrong": fp_wrong,
            "blank": fp_blank,
            "repeat_attempts": len(repeat_pass),
            "repeat_recovered": sum(1 for a in repeat_pass if a["is_correct"]),
            "accuracy_pct": accuracy_pct,
            "raw_score_10": raw_score_10,
            "penalized_score_10": penalized_score_10,
            "penalty": penalty,
        },
        "topic_breakdown": topic_breakdown,
        "failed_question_ids": failed_question_ids,
        "review": review_items,
    }


@router.delete("/{session_id}")
def delete_session(session_id: int) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("DELETE FROM study_sessions WHERE id = ?", (session_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Sesión no encontrada")
    return {"deleted": True, "id": session_id}
