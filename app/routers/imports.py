import json
import re
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.database import UPLOADS_DIR, db_cursor, get_all_settings
from app.models import BulkImportRequest
from app.pdf_parser import extract_text_and_tables, parse_test_document
from app.quiz_generator import ai_parse_complex_test, generate_questions_from_syllabus

router = APIRouter(prefix="/api/imports", tags=["imports"])

MAX_UPLOAD_BYTES = 40 * 1024 * 1024  # 40 MB
ALLOWED_EXTENSIONS = {".pdf", ".txt", ".md"}


def _validate_uploaded_file(file_bytes: bytes, filename: str) -> None:
    if len(file_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el límite máximo permitido (40 MB).")
    ext = Path(filename or "").suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Formato de archivo no permitido ({ext or 'sin extensión'}). Solo se admiten PDF, TXT y MD.",
        )
    if ext == ".pdf":
        header = file_bytes[:1024].lstrip()
        if not header.startswith(b"%PDF-"):
            raise HTTPException(
                status_code=400,
                detail="El archivo subido no tiene una cabecera PDF válida.",
            )


def _save_upload(topic_id: int, file_bytes: bytes, filename: str, doc_type: str, extracted_chars: int) -> int:
    safe_name = re.sub(r"[^A-Za-z0-9._\-]+", "_", Path(filename or "archivo.pdf").name)
    unique_name = f"t{topic_id}_{uuid.uuid4().hex[:8]}_{safe_name}"
    dest = UPLOADS_DIR / unique_name
    dest.write_bytes(file_bytes)

    with db_cursor() as cur:
        cur.execute(
            """
            INSERT INTO documents (topic_id, filename, stored_path, doc_type, extracted_chars)
            VALUES (?, ?, ?, ?, ?)
            """,
            (topic_id, filename or safe_name, str(dest), doc_type, extracted_chars),
        )
        return cur.lastrowid


@router.post("/parse-test")
async def parse_test_upload(
    topic_id: int = Form(...),
    test_file: Optional[UploadFile] = File(default=None),
    solutions_file: Optional[UploadFile] = File(default=None),
    test_text: str = Form(default=""),
    solutions_text: str = Form(default=""),
    use_ai: bool = Form(default=False),
) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT id, name FROM topics WHERE id = ?", (topic_id,))
        topic = cur.fetchone()
        if not topic:
            raise HTTPException(status_code=404, detail="Tema no encontrado")

    extracted_test_text = (test_text or "").strip()
    extracted_sol_text = (solutions_text or "").strip()
    solutions_tables: List[List[List[str]]] = []
    source_doc_id: Optional[int] = None

    if test_file and test_file.filename:
        raw_bytes = await test_file.read()
        _validate_uploaded_file(raw_bytes, test_file.filename)
        file_text, _ = extract_text_and_tables(raw_bytes, test_file.filename)
        extracted_test_text = (file_text + "\n" + extracted_test_text).strip()
        source_doc_id = _save_upload(topic_id, raw_bytes, test_file.filename, "test", len(file_text))

    if solutions_file and solutions_file.filename:
        sol_bytes = await solutions_file.read()
        _validate_uploaded_file(sol_bytes, solutions_file.filename)
        sol_text, sol_tables = extract_text_and_tables(sol_bytes, solutions_file.filename)
        extracted_sol_text = (sol_text + "\n" + extracted_sol_text).strip()
        solutions_tables = sol_tables
        _save_upload(topic_id, sol_bytes, solutions_file.filename, "solutions", len(sol_text))

    if not extracted_test_text:
        raise HTTPException(
            status_code=400,
            detail="Debes subir un archivo (PDF/TXT) o pegar el texto de las preguntas del test.",
        )

    if use_ai:
        settings = get_all_settings()
        try:
            parsed = await ai_parse_complex_test(extracted_test_text, extracted_sol_text, settings)
        except Exception as exc:
            # Fall back to deterministic parser and surface error clearly
            parsed = parse_test_document(
                extracted_test_text,
                solutions_text=extracted_sol_text or None,
                solutions_tables=solutions_tables or None,
            )
            parsed["warnings"].insert(
                0,
                f"No se pudo usar la IA ({str(exc)[:180]}). Se aplicó el analizador local estándar.",
            )
    else:
        parsed = parse_test_document(
            extracted_test_text,
            solutions_text=extracted_sol_text or None,
            solutions_tables=solutions_tables or None,
        )

    parsed["source_doc_id"] = source_doc_id
    parsed["extracted_chars"] = len(extracted_test_text)
    parsed["solutions_chars"] = len(extracted_sol_text)
    return parsed


@router.post("/generate-from-syllabus")
async def generate_from_syllabus(
    topic_id: int = Form(...),
    syllabus_file: Optional[UploadFile] = File(default=None),
    syllabus_text: str = Form(default=""),
    num_questions: int = Form(default=20),
    difficulty: str = Form(default="media"),
) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT id, name FROM topics WHERE id = ?", (topic_id,))
        topic = cur.fetchone()
        if not topic:
            raise HTTPException(status_code=404, detail="Tema no encontrado")

    combined_text = (syllabus_text or "").strip()
    source_doc_id: Optional[int] = None

    if syllabus_file and syllabus_file.filename:
        raw_bytes = await syllabus_file.read()
        _validate_uploaded_file(raw_bytes, syllabus_file.filename)
        file_text, _ = extract_text_and_tables(raw_bytes, syllabus_file.filename)
        combined_text = (file_text + "\n" + combined_text).strip()
        source_doc_id = _save_upload(topic_id, raw_bytes, syllabus_file.filename, "syllabus", len(file_text))

    if not combined_text:
        raise HTTPException(
            status_code=400,
            detail="Debes subir un archivo del temario (PDF/TXT/MD) o pegar el texto del tema.",
        )

    settings = get_all_settings()
    result = await generate_questions_from_syllabus(
        syllabus_text=combined_text,
        num_questions=num_questions,
        difficulty=difficulty,
        settings=settings,
        topic_name=topic["name"],
    )
    result["source_doc_id"] = source_doc_id
    result["extracted_chars"] = len(combined_text)
    result["stats"] = {
        "total_detected": len(result["questions"]),
        "matched_solutions": len(result["questions"]),
        "missing_solutions": 0,
    }
    return result


@router.post("/commit", status_code=201)
def commit_imported_questions(payload: BulkImportRequest) -> Dict[str, Any]:
    with db_cursor() as cur:
        cur.execute("SELECT id FROM topics WHERE id = ?", (payload.topic_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Tema no encontrado")

        existing_norms = set()
        if payload.skip_duplicates:
            cur.execute("SELECT question_text FROM questions WHERE topic_id = ?", (payload.topic_id,))
            for r in cur.fetchall():
                existing_norms.add(re.sub(r"\W+", "", r["question_text"].lower())[:120])

        inserted = 0
        skipped = 0
        for q in payload.questions:
            q_text = q.question_text.strip()
            norm = re.sub(r"\W+", "", q_text.lower())[:120]
            if payload.skip_duplicates and norm in existing_norms:
                skipped += 1
                continue

            opts = [{"key": o.key.strip().upper(), "text": o.text.strip()} for o in q.options if o.text.strip()]
            if len(opts) < 2:
                skipped += 1
                continue

            valid_keys = [o["key"] for o in opts]
            correct_key = q.correct_key.strip().upper()
            if correct_key not in valid_keys:
                correct_key = valid_keys[0]

            cur.execute(
                """
                INSERT INTO questions
                (topic_id, question_text, options_json, correct_key, explanation, user_note, is_flagged, source_doc_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.topic_id,
                    q_text,
                    json.dumps(opts, ensure_ascii=False),
                    correct_key,
                    q.explanation.strip(),
                    q.user_note.strip(),
                    1 if q.is_flagged else 0,
                    payload.source_doc_id,
                ),
            )
            existing_norms.add(norm)
            inserted += 1

    return {
        "topic_id": payload.topic_id,
        "inserted": inserted,
        "skipped": skipped,
    }
