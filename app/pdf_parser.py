import io
import re
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

import pdfplumber
from pypdf import PdfReader


def extract_text_and_tables(file_bytes: bytes, filename: str) -> Tuple[str, List[List[List[str]]]]:
    """Extract clean text and tables from PDF, TXT, or MD files."""
    lower = (filename or "").lower()
    if lower.endswith(".pdf"):
        return _extract_from_pdf(file_bytes)

    # Plain text / markdown fallback with UTF-8 / latin-1 decoding
    for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            text = file_bytes.decode(encoding)
            return _normalize_newlines(text), []
        except UnicodeDecodeError:
            continue
    return _normalize_newlines(file_bytes.decode("utf-8", errors="ignore")), []


def _extract_from_pdf(file_bytes: bytes) -> Tuple[str, List[List[List[str]]]]:
    pages_text: List[str] = []
    tables: List[List[List[str]]] = []

    try:
        with pdfplumber.open(io.BytesIO(file_bytes)) as pdf:
            for page in pdf.pages:
                txt = page.extract_text(layout=False, x_tolerance=2, y_tolerance=3) or ""
                pages_text.append(txt)
                try:
                    page_tables = page.extract_tables() or []
                    for tbl in page_tables:
                        cleaned = [
                            [(cell or "").strip() for cell in row]
                            for row in tbl
                            if row and any((cell or "").strip() for cell in row)
                        ]
                        if cleaned:
                            tables.append(cleaned)
                except Exception:
                    pass
    except Exception:
        pages_text = []

    combined = "\n".join(pages_text).strip()
    if len(combined) < 30:
        # Fallback to pypdf
        try:
            reader = PdfReader(io.BytesIO(file_bytes))
            fallback_pages = [page.extract_text() or "" for page in reader.pages]
            fallback_text = "\n".join(fallback_pages).strip()
            if len(fallback_text) > len(combined):
                pages_text = fallback_pages
        except Exception:
            pass

    cleaned_text = _strip_repeated_headers_footers(pages_text)
    return _normalize_newlines(cleaned_text), tables


def _strip_repeated_headers_footers(pages: List[str]) -> str:
    if len(pages) < 3:
        return "\n".join(pages)

    first_lines: Counter = Counter()
    last_lines: Counter = Counter()
    split_pages: List[List[str]] = []

    for page in pages:
        lines = [ln.strip() for ln in page.splitlines() if ln.strip()]
        split_pages.append(lines)
        if lines:
            first_lines[lines[0]] += 1
            last_lines[lines[-1]] += 1

    threshold = max(3, int(len(pages) * 0.5))
    repeated_headers = {line for line, cnt in first_lines.items() if cnt >= threshold and len(line) < 120}
    repeated_footers = {line for line, cnt in last_lines.items() if cnt >= threshold and len(line) < 120}

    page_num_re = re.compile(
        r"^(?:p[aá]g(?:ina)?\.?\s*\d+(?:\s*(?:de|/)\s*\d+)?|[-–—]?\s*\d+\s*[-–—]?|\d+\s*/\s*\d+)$",
        re.IGNORECASE,
    )

    cleaned_pages: List[str] = []
    for lines in split_pages:
        filtered = []
        for idx, line in enumerate(lines):
            if idx == 0 and line in repeated_headers:
                continue
            if idx == len(lines) - 1 and line in repeated_footers:
                continue
            if page_num_re.match(line):
                continue
            filtered.append(line)
        cleaned_pages.append("\n".join(filtered))

    return "\n".join(cleaned_pages)


def _normalize_newlines(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace("\u00a0", " ").replace("\t", " ")
    text = re.sub(r"[ \f\v]+\n", "\n", text)
    return text.strip()


# ---------------------------------------------------------------------------
# Answer Key Parser (separate file OR embedded answer section)
# ---------------------------------------------------------------------------

def parse_answer_key(
    text: str,
    tables: Optional[List[List[List[str]]]] = None,
    expected_count: int = 0,
) -> Tuple[Dict[int, Dict[str, str]], List[str]]:
    """
    Parse an answer key from text and/or PDF tables.
    Returns:
      - mapping: {question_number: {"correct_key": "A", "explanation": "..."}}
      - notes: list of diagnostic messages
    """
    notes: List[str] = []
    answers: Dict[int, Dict[str, str]] = {}

    # 1. Extract from structured PDF tables if available (common in oposiciones templates)
    if tables:
        table_answers = _parse_answers_from_tables(tables)
        if table_answers:
            answers.update(table_answers)
            notes.append(f"Detectadas {len(table_answers)} soluciones en tablas del PDF.")

    # 2. Line-by-line & multi-column pair extraction
    text_answers = _parse_answers_from_text(text)
    for q_num, info in text_answers.items():
        if q_num not in answers:
            answers[q_num] = info
        elif not answers[q_num].get("explanation") and info.get("explanation"):
            answers[q_num]["explanation"] = info["explanation"]

    # 3. Fallback: ordered list of bare letters (e.g., "A\nC\nB\nD" or "A, C, B, D")
    if len(answers) < 2 and text.strip():
        bare = _parse_bare_letter_sequence(text)
        if bare and (expected_count == 0 or abs(len(bare) - expected_count) <= max(3, int(expected_count * 0.25))):
            for idx, letter in enumerate(bare, start=1):
                answers[idx] = {"correct_key": letter, "explanation": ""}
            notes.append(f"Detectada secuencia ordenada de {len(bare)} letras de solución.")

    return answers, notes


def _parse_answers_from_tables(tables: List[List[List[str]]]) -> Dict[int, Dict[str, str]]:
    found: Dict[int, Dict[str, str]] = {}
    num_re = re.compile(r"^(?:p(?:regunta)?\.?\s*)?(\d{1,4})[.\-):]?$", re.IGNORECASE)
    letter_re = re.compile(r"^[\(\[]?([A-F])[\)\].:-]?$", re.IGNORECASE)
    pair_re = re.compile(r"^(?:p\.?\s*)?(\d{1,4})\s*[:.\-\)\s]+\s*([A-F])(?:\s*[\)\].:-])?$", re.IGNORECASE)

    for tbl in tables:
        # Case A: Vertical or paired columns in each row: [1, A, 26, B] or [1, A, "Explanation..."]
        for row in tbl:
            cells = [c.strip() for c in row]
            i = 0
            while i < len(cells):
                cell = cells[i]
                mp = pair_re.match(cell)
                if mp:
                    q_num = int(mp.group(1))
                    key = mp.group(2).upper()
                    found[q_num] = {"correct_key": key, "explanation": ""}
                    i += 1
                    continue
                mn = num_re.match(cell)
                if mn and i + 1 < len(cells):
                    ml = letter_re.match(cells[i + 1])
                    if ml:
                        q_num = int(mn.group(1))
                        key = ml.group(1).upper()
                        expl = ""
                        if i + 2 < len(cells) and len(cells[i + 2]) > 8 and not num_re.match(cells[i + 2]):
                            expl = cells[i + 2]
                            i += 3
                        else:
                            i += 2
                        found[q_num] = {"correct_key": key, "explanation": expl}
                        continue
                i += 1

        # Case B: Horizontal rows where row r has numbers [1, 2, 3...] and row r+1 has letters [A, C, B...]
        for r in range(len(tbl) - 1):
            row_nums = tbl[r]
            row_lets = tbl[r + 1]
            if len(row_nums) == len(row_lets):
                matches = []
                for c_num, c_let in zip(row_nums, row_lets):
                    mn = num_re.match(c_num.strip())
                    ml = letter_re.match(c_let.strip())
                    if mn and ml:
                        matches.append((int(mn.group(1)), ml.group(1).upper()))
                if len(matches) >= 3:
                    for q_num, key in matches:
                        found.setdefault(q_num, {"correct_key": key, "explanation": ""})

    return found


def _parse_answers_from_text(text: str) -> Dict[int, Dict[str, str]]:
    found: Dict[int, Dict[str, str]] = {}
    lines = text.splitlines()

    # Pattern for single line with explanation:
    # "1. B - Porque el art. 14..." or "Pregunta 12: C) Justificación..."
    single_expl_re = re.compile(
        r"^\s*(?:pregunta|preg\.?|p\.?|n[º°]?\.?|respuesta)?\s*(\d{1,4})\s*"
        r"(?:[.\-):]|º|°)?\s*(?:respuesta\s*[:\-]?\s*|soluci[oó]n\s*[:\-]?\s*|correcta\s*[:\-]?\s*)?"
        r"[\(\[]?\s*([A-F])\s*[\)\].:-]?"
        r"(?:\s*(?:[-–—:.\)]|\s)\s*(.+))?$",
        re.IGNORECASE,
    )

    # Pattern for multi-column lines: "1. A   2. C   3. B   4. D" or "1-A 2-B 3-C" or "1A 2B 3C"
    multi_pair_re = re.compile(
        r"(?:^|[\s,;|])(?:p(?:reg\.?)?\s*)?(\d{1,4})\s*(?:[.\-):=>]+|\s+)?\s*([A-F])(?=[\s,;|.\)]|$)",
        re.IGNORECASE,
    )

    # Detect continuation lines of an explanation
    last_q_num: Optional[int] = None

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            last_q_num = None
            continue

        # Check if the line contains MULTIPLE pairs (e.g. grid layout)
        multi_matches = list(multi_pair_re.finditer(line))
        # Filter out false positives like "10 Años" or "2024 A" by verifying clean separators
        clean_multi = []
        for m in multi_matches:
            num = int(m.group(1))
            if 1 <= num <= 2000:
                clean_multi.append((num, m.group(2).upper()))

        if len(clean_multi) >= 2:
            # Make sure line is mostly pairs and not prose containing numbers
            residual = multi_pair_re.sub("", line)
            residual_words = re.findall(r"[a-zA-ZáéíóúñÁÉÍÓÚÑ]{3,}", residual)
            if len(residual_words) <= 2:
                for num, letter in clean_multi:
                    found[num] = {"correct_key": letter, "explanation": ""}
                last_q_num = None
                continue

        # Check single question answer line
        ms = single_expl_re.match(line)
        if ms:
            num = int(ms.group(1))
            letter = ms.group(2).upper()
            expl = (ms.group(3) or "").strip()
            # Avoid matching lines that are actually full test question statements like "1. A efectos de la ley..."
            if expl and len(expl) > 4 and re.match(r"^[a-záéíóúñ]", expl):
                # If the "letter" is 'A' or 'E' and followed immediately by lowercase Spanish word without separator like "1. A partir de..."
                sep_check = re.match(
                    r"^\s*(?:pregunta|preg\.?|p\.?|n[º°]?\.?|respuesta)?\s*\d{1,4}\s*[.\-):]+\s*[AE]\s+[a-záéíóúñ]",
                    line,
                )
                if sep_check:
                    continue
            if 1 <= num <= 2000:
                found[num] = {"correct_key": letter, "explanation": expl}
                last_q_num = num if expl else None
                continue

        # Continuation of an explanation from previous line
        if last_q_num is not None and not re.match(r"^\d{1,4}[.\-):]", line):
            if len(found[last_q_num]["explanation"]) < 800:
                found[last_q_num]["explanation"] = (found[last_q_num]["explanation"] + " " + line).strip()

    return found


def _parse_bare_letter_sequence(text: str) -> List[str]:
    tokens = re.findall(r"[A-Za-z0-9]+", text)
    if not tokens:
        return []
    letters = [t.upper() for t in tokens if len(t) == 1 and t.upper() in "ABCDEF"]
    if len(letters) >= 3 and len(letters) / len(tokens) >= 0.75:
        return letters
    return []


# ---------------------------------------------------------------------------
# Test Questions Parser
# ---------------------------------------------------------------------------

ANSWER_SECTION_HEADER_RE = re.compile(
    r"^\s*(?:soluciones|plantilla\s+de\s+respuestas?|clave\s+de\s+respuestas?|hoja\s+de\s+respuestas?|"
    r"respuestas\s+correctas|solucionario|correcci[oó]n)\s*:?\s*$",
    re.IGNORECASE,
)

QUESTION_START_RE = re.compile(
    r"^\s*(?:(?:pregunta|cuesti[oó]n|test)\s*(?:n[º°]?\.?\s*)?)?(\d{1,4})\s*(?:\.-|[.\-):]|º\.|°\.)\s*(.*)$",
    re.IGNORECASE,
)

OPTION_LINE_RE = re.compile(
    r"^\s*(\*|✓|✔|\[x\]|\(x\))?\s*(?:[\(\[]?\s*([a-fA-F])\s*[\)\]]|([a-fA-F])\s*(?:\.-|[.\):\-]))\s+(.+)$"
)

INLINE_ANSWER_RE = re.compile(
    r"^\s*(?:respuesta(?:\s+correcta)?|soluci[oó]n|correcta|clave)\s*[:\-=]\s*[\(\[]?([A-Fa-f])[\)\].:-]?(?:\s*[-–—:.]?\s*(.*))?$",
    re.IGNORECASE,
)

INLINE_EXPLANATION_RE = re.compile(
    r"^\s*(?:explicaci[oó]n|justificaci[oó]n|fundamento|comentario|referencia)\s*[:\-]\s*(.+)$",
    re.IGNORECASE,
)


def parse_test_document(
    test_text: str,
    solutions_text: Optional[str] = None,
    solutions_tables: Optional[List[List[List[str]]]] = None,
) -> Dict[str, Any]:
    """
    Parse a test document (and optional separate solutions document) into structured questions.
    """
    warnings: List[str] = []
    notes: List[str] = []

    # Check if the test document itself contains an embedded answer key section at the end
    embedded_solutions_text = ""
    main_test_text = test_text
    lines = test_text.splitlines()
    for idx, line in enumerate(lines):
        if idx > len(lines) * 0.35 and ANSWER_SECTION_HEADER_RE.match(line):
            main_test_text = "\n".join(lines[:idx]).strip()
            embedded_solutions_text = "\n".join(lines[idx + 1 :]).strip()
            notes.append("Se detectó una sección de soluciones integrada al final del documento.")
            break

    raw_questions = _extract_questions_block(main_test_text)

    if not raw_questions:
        warnings.append(
            "No se detectaron preguntas con formato estándar (ej. '1. Pregunta... a) ... b) ...'). "
            "Si el PDF tiene un formato complejo o escaneado, puedes usar IA en los ajustes o revisar el texto."
        )

    # Parse separate solutions first (takes precedence), then embedded solutions
    solution_map: Dict[int, Dict[str, str]] = {}
    if embedded_solutions_text:
        emb_map, emb_notes = parse_answer_key(embedded_solutions_text, expected_count=len(raw_questions))
        solution_map.update(emb_map)
        notes.extend(emb_notes)

    if solutions_text or solutions_tables:
        sep_map, sep_notes = parse_answer_key(
            solutions_text or "",
            tables=solutions_tables,
            expected_count=len(raw_questions),
        )
        solution_map.update(sep_map)
        notes.extend(sep_notes)

    # Merge parsed questions with solution_map
    parsed_questions: List[Dict[str, Any]] = []
    matched_solutions = 0
    missing_solutions = 0

    for seq_idx, rq in enumerate(raw_questions, start=1):
        q_num = rq["number"]
        correct_key = rq.get("correct_key") or ""
        explanation = rq.get("explanation") or ""

        sol_entry = solution_map.get(q_num)
        if sol_entry is None and q_num != seq_idx and seq_idx in solution_map and len(solution_map) == len(raw_questions):
            sol_entry = solution_map.get(seq_idx)

        if sol_entry:
            if sol_entry.get("correct_key"):
                correct_key = sol_entry["correct_key"].upper()
            if sol_entry.get("explanation") and not explanation:
                explanation = sol_entry["explanation"]

        option_keys = [opt["key"] for opt in rq["options"]]
        if correct_key and correct_key in option_keys:
            matched_solutions += 1
        else:
            missing_solutions += 1
            if correct_key and correct_key not in option_keys:
                warnings.append(
                    f"Pregunta {q_num}: la solución '{correct_key}' no coincide con las opciones detectadas ({', '.join(option_keys)})."
                )
                correct_key = ""

        parsed_questions.append(
            {
                "number": q_num,
                "question_text": rq["question_text"],
                "options": rq["options"],
                "correct_key": correct_key or (option_keys[0] if option_keys else "A"),
                "has_verified_solution": bool(correct_key),
                "explanation": explanation,
            }
        )

    if missing_solutions > 0 and parsed_questions:
        warnings.append(
            f"{missing_solutions} de {len(parsed_questions)} preguntas no tienen solución emparejada automáticamente. "
            "Revísalas en la vista previa antes de guardar."
        )

    return {
        "questions": parsed_questions,
        "stats": {
            "total_detected": len(parsed_questions),
            "matched_solutions": matched_solutions,
            "missing_solutions": missing_solutions,
            "solutions_found_in_key": len(solution_map),
        },
        "notes": notes,
        "warnings": warnings,
    }


def _extract_questions_block(text: str) -> List[Dict[str, Any]]:
    lines = text.splitlines()
    questions: List[Dict[str, Any]] = []

    current_q: Optional[Dict[str, Any]] = None
    current_opt_idx: Optional[int] = None
    in_explanation = False

    def finalize_current():
        nonlocal current_q, current_opt_idx, in_explanation
        if current_q:
            current_q["question_text"] = _clean_spaces(current_q["question_text"])
            cleaned_opts = []
            seen_keys = set()
            for opt in current_q["options"]:
                key = opt["key"].upper()
                txt = _clean_spaces(opt["text"])
                # Check if option text ends with marker like (*) or [correcta]
                if re.search(r"(?:\(\*\)|\[correcta\]|\(correcta\)|✓|✔)$", txt, re.IGNORECASE):
                    txt = re.sub(r"\s*(?:\(\*\)|\[correcta\]|\(correcta\)|✓|✔)$", "", txt, flags=re.IGNORECASE).strip()
                    current_q["correct_key"] = key
                if txt and key not in seen_keys:
                    seen_keys.add(key)
                    cleaned_opts.append({"key": key, "text": txt})
            current_q["options"] = cleaned_opts
            current_q["explanation"] = _clean_spaces(current_q["explanation"])
            if current_q["question_text"] and len(cleaned_opts) >= 2:
                questions.append(current_q)
        current_q = None
        current_opt_idx = None
        in_explanation = False

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue

        # 1. Check inline answer line ("Respuesta correcta: B")
        if current_q and current_q["options"]:
            ma = INLINE_ANSWER_RE.match(line)
            if ma:
                current_q["correct_key"] = ma.group(1).upper()
                extra = (ma.group(2) or "").strip()
                if extra:
                    current_q["explanation"] = (current_q["explanation"] + " " + extra).strip()
                current_opt_idx = None
                in_explanation = True
                continue

            me = INLINE_EXPLANATION_RE.match(line)
            if me:
                current_q["explanation"] = (current_q["explanation"] + " " + me.group(1)).strip()
                current_opt_idx = None
                in_explanation = True
                continue

        # 2. Check if this line starts a new question
        mq = QUESTION_START_RE.match(line)
        if mq:
            q_num = int(mq.group(1))
            rest = mq.group(2).strip()
            # Heuristic: avoid mistaking numbered list items INSIDE a question text (like "1. ... 2. ...")
            # unless we haven't started a question yet OR current question already has options OR numbers increment nicely.
            is_likely_new_q = False
            if current_q is None:
                is_likely_new_q = True
            elif len(current_q["options"]) >= 2:
                is_likely_new_q = True
            elif current_q["number"] + 1 == q_num and len(current_q["options"]) >= 1:
                is_likely_new_q = True

            # Extra guard: ignore bare years like "1978." at line start
            if q_num > 1500 and current_q is not None and len(current_q["options"]) < 2:
                is_likely_new_q = False

            if is_likely_new_q:
                finalize_current()
                current_q = {
                    "number": q_num,
                    "question_text": rest,
                    "options": [],
                    "correct_key": "",
                    "explanation": "",
                }
                # Handle case where options appear on the exact same line as question
                _split_inline_options_into_question(current_q)
                continue

        # 3. Check if this line starts one (or multiple inline) option(s)
        if current_q is not None:
            inline_opts = _extract_options_from_line(line)
            if inline_opts:
                for marker, key, opt_text in inline_opts:
                    # Validate option sequence so stray "a." inside prose doesn't falsely split
                    expected_next = chr(ord("A") + len(current_q["options"]))
                    key_u = key.upper()
                    if key_u == expected_next or (len(current_q["options"]) == 0 and key_u == "A") or (
                        len(current_q["options"]) > 0 and ord(key_u) == ord(current_q["options"][-1]["key"]) + 1
                    ):
                        current_q["options"].append({"key": key_u, "text": opt_text})
                        if marker:
                            current_q["correct_key"] = key_u
                        current_opt_idx = len(current_q["options"]) - 1
                        in_explanation = False
                    else:
                        # Append as continuation text instead
                        if current_opt_idx is not None:
                            current_q["options"][current_opt_idx]["text"] += " " + line
                        else:
                            current_q["question_text"] += " " + line
                        break
                continue

            # 4. Continuation of explanation, current option, or question stem
            if in_explanation:
                current_q["explanation"] += " " + line
            elif current_opt_idx is not None:
                current_q["options"][current_opt_idx]["text"] += " " + line
            else:
                current_q["question_text"] += " " + line

    finalize_current()
    return questions


def _extract_options_from_line(line: str) -> List[Tuple[str, str, str]]:
    """
    Match either a single option line like 'a) Texto' or multiple inline options like
    'a) Uno   b) Dos   c) Tres   d) Cuatro'.
    """
    m_first = OPTION_LINE_RE.match(line)
    if not m_first:
        return []

    # Check for multiple inline options separated by spaces (e.g., "a) 10  b) 20  c) 30  d) 40")
    pattern = re.compile(
        r"(?:^|\s{2,})(\*|✓|✔|\[x\]|\(x\))?\s*(?:[\(\[]?([a-fA-F])[\)\]]|([a-fA-F])(?:\.-|[.\)]))(?=\s+)"
    )
    matches = list(pattern.finditer(line))
    if len(matches) >= 2:
        results: List[Tuple[str, str, str]] = []
        for idx, m in enumerate(matches):
            marker = (m.group(1) or "").strip()
            letter = (m.group(2) or m.group(3)).upper()
            start = m.end()
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(line)
            opt_text = line[start:end].strip()
            if opt_text:
                results.append((marker, letter, opt_text))
        if len(results) >= 2:
            return results

    marker = (m_first.group(1) or "").strip()
    letter = (m_first.group(2) or m_first.group(3)).upper()
    text = m_first.group(4).strip()
    return [(marker, letter, text)]


def _split_inline_options_into_question(q: Dict[str, Any]) -> None:
    """Handle rare format where question stem and options are on one single line."""
    stem = q["question_text"]
    m = re.search(r"\s+a\)\s+", stem)
    if m and re.search(r"\s+b\)\s+", stem[m.start() :]):
        opts_part = stem[m.start() :].strip()
        opts = _extract_options_from_line(opts_part)
        if len(opts) >= 2:
            q["question_text"] = stem[: m.start()].strip()
            for marker, key, txt in opts:
                q["options"].append({"key": key.upper(), "text": txt})
                if marker:
                    q["correct_key"] = key.upper()


def _clean_spaces(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()
