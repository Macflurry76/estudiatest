import json
import math
import random
import re
from typing import Any, Dict, List, Optional, Tuple

import httpx


# ---------------------------------------------------------------------------
# AI-Powered Syllabus -> Test Generator (Gemini / OpenAI / Ollama)
# ---------------------------------------------------------------------------

async def generate_questions_from_syllabus(
    syllabus_text: str,
    num_questions: int,
    difficulty: str,
    settings: Dict[str, str],
    topic_name: str = "",
) -> Dict[str, Any]:
    """
    Generate multiple-choice test questions from syllabus text.
    Uses configured AI provider (Gemini, OpenAI, or Ollama) when available,
    or falls back to a local Spanish heuristic generator when no AI is configured.
    """
    provider = (settings.get("ai_provider") or "none").strip().lower()
    api_key = (settings.get("ai_api_key") or "").strip()
    model = (settings.get("ai_model") or "").strip()
    base_url = (settings.get("ai_base_url") or "http://host.docker.internal:11434").strip().rstrip("/")

    num_questions = max(1, min(int(num_questions), 100))
    clean_text = re.sub(r"\s+\n", "\n", syllabus_text or "").strip()

    if len(clean_text) < 80:
        return {
            "questions": [],
            "engine": "none",
            "warnings": ["El temario extraído tiene muy poco texto (menos de 80 caracteres). Comprueba que el PDF no sea una imagen escaneada sin OCR."],
            "notes": [],
        }

    use_ai = (
        (provider == "gemini" and bool(api_key))
        or (provider == "openai" and bool(api_key))
        or (provider == "ollama" and bool(base_url))
    )

    if use_ai:
        try:
            ai_questions = await _generate_with_ai(
                text=clean_text,
                num_questions=num_questions,
                difficulty=difficulty,
                provider=provider,
                api_key=api_key,
                model=model,
                base_url=base_url,
                topic_name=topic_name,
            )
            if ai_questions:
                return {
                    "questions": ai_questions,
                    "engine": f"ai:{provider}",
                    "warnings": [],
                    "notes": [
                        f"Se generaron {len(ai_questions)} preguntas mediante IA ({provider.upper()}) a partir del temario."
                    ],
                }
        except Exception as exc:
            # Fall back to local generator and report the AI error clearly
            local_qs, local_notes = generate_local_questions(clean_text, num_questions)
            return {
                "questions": local_qs,
                "engine": "local_fallback",
                "warnings": [
                    f"No se pudo conectar con la IA ({provider}: {str(exc)[:180]}). "
                    "Se ha usado el generador local sin IA como respaldo."
                ],
                "notes": local_notes,
            }

    local_qs, local_notes = generate_local_questions(clean_text, num_questions)
    warnings = [
        "Generado en Modo Local (sin IA). Para preguntas de tipo oposición más elaboradas, "
        "puedes configurar gratis Gemini, OpenAI o un servidor Ollama local en Ajustes."
    ]
    return {
        "questions": local_qs,
        "engine": "local",
        "warnings": warnings,
        "notes": local_notes,
    }


async def ai_parse_complex_test(
    test_text: str,
    solutions_text: str,
    settings: Dict[str, str],
) -> Dict[str, Any]:
    """Optional AI-assisted parser for messy/non-standard PDF test files."""
    provider = (settings.get("ai_provider") or "none").strip().lower()
    api_key = (settings.get("ai_api_key") or "").strip()
    model = (settings.get("ai_model") or "").strip()
    base_url = (settings.get("ai_base_url") or "http://host.docker.internal:11434").strip().rstrip("/")

    if provider == "none" or (provider in ("gemini", "openai") and not api_key):
        raise ValueError("Debes configurar un proveedor de IA en Ajustes para usar el parseo asistido por IA.")

    chunks = _chunk_text(test_text, max_chars=9000)
    sol_excerpt = (solutions_text or "")[:12000]
    all_questions: List[Dict[str, Any]] = []

    for idx, chunk in enumerate(chunks[:8]):
        prompt = (
            "Eres un extractor experto de exámenes tipo test en español.\n"
            "Extrae TODAS las preguntas tipo test del siguiente fragmento y empareja su respuesta correcta "
            "usando la plantilla de soluciones si se proporciona.\n"
            "Devuelve EXCLUSIVAMENTE un JSON válido con este formato exacto (sin markdown ni texto adicional):\n"
            '{"questions": [{"number": 1, "question_text": "...", "options": [{"key": "A", "text": "..."}, '
            '{"key": "B", "text": "..."}, {"key": "C", "text": "..."}, {"key": "D", "text": "..."}], '
            '"correct_key": "A", "explanation": "..."}]}\n\n'
            f"FRAGMENTO DEL TEST ({idx + 1}/{len(chunks)}):\n{chunk}\n\n"
            + (f"SOLUCIONES PROPORCIONADAS:\n{sol_excerpt}\n" if sol_excerpt else "")
        )
        raw_json = await _call_llm(provider, api_key, model, base_url, prompt)
        parsed = _extract_questions_from_llm_json(raw_json)
        all_questions.extend(parsed)

    deduped = _deduplicate_questions(all_questions)
    return {
        "questions": deduped,
        "stats": {
            "total_detected": len(deduped),
            "matched_solutions": sum(1 for q in deduped if q.get("has_verified_solution")),
            "missing_solutions": sum(1 for q in deduped if not q.get("has_verified_solution")),
            "solutions_found_in_key": len(deduped),
        },
        "notes": [f"Preguntas extraídas con asistencia de IA ({provider.upper()})."],
        "warnings": [],
    }


async def _generate_with_ai(
    text: str,
    num_questions: int,
    difficulty: str,
    provider: str,
    api_key: str,
    model: str,
    base_url: str,
    topic_name: str,
) -> List[Dict[str, Any]]:
    chunks = _chunk_text(text, max_chars=9000)
    # Limit to at most 8 representative chunks spread across the entire syllabus
    if len(chunks) > 8:
        step = len(chunks) / 8
        chunks = [chunks[int(i * step)] for i in range(8)]

    per_chunk = max(2, math.ceil(num_questions / len(chunks)))
    diff_desc = {
        "basica": "nivel básico, centrada en definiciones principales y conceptos clave",
        "media": "nivel medio universitario, combinando definiciones, relaciones y casos prácticos",
        "alta": "nivel alto de oposición española, con distractores plausibles, matices legales/técnicos y precisión conceptual",
    }.get(difficulty, "nivel medio-alto, con distractores plausibles")

    collected: List[Dict[str, Any]] = []
    for idx, chunk in enumerate(chunks):
        remaining = num_questions - len(collected)
        if remaining <= 0:
            break
        ask_n = min(per_chunk, remaining + 2)
        prompt = (
            "Eres un profesor experto creando preguntas tipo test en español para estudiar un temario.\n"
            f"Tema: {topic_name or 'Temario subido'}\n"
            f"Dificultad: {diff_desc}.\n"
            f"Genera exactamente {ask_n} preguntas tipo test basadas ÚNICAMENTE en el siguiente fragmento del temario.\n"
            "Requisitos:\n"
            "- Cada pregunta debe tener exactamente 4 opciones (A, B, C, D) y una única respuesta correcta.\n"
            "- Los distractores deben ser verosímiles y de longitud similar a la respuesta correcta.\n"
            "- Incluye una breve explicación (1-2 frases) que justifique por qué es la correcta según el temario.\n"
            "- No inventes datos que no estén en el texto.\n"
            "- Responde EXCLUSIVAMENTE con un JSON válido (sin bloque markdown ni texto extra):\n"
            '{"questions": [{"question_text": "...", "options": [{"key": "A", "text": "..."}, '
            '{"key": "B", "text": "..."}, {"key": "C", "text": "..."}, {"key": "D", "text": "..."}], '
            '"correct_key": "B", "explanation": "..."}]}\n\n'
            f"TEMARIO (bloque {idx + 1}/{len(chunks)}):\n{chunk}"
        )
        raw_response = await _call_llm(provider, api_key, model, base_url, prompt)
        qs = _extract_questions_from_llm_json(raw_response)
        collected.extend(qs)

    deduped = _deduplicate_questions(collected)
    return deduped[:num_questions]


async def _call_llm(
    provider: str,
    api_key: str,
    model: str,
    base_url: str,
    prompt: str,
) -> str:
    timeout = httpx.Timeout(120.0, connect=15.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        if provider == "gemini":
            mdl = model or "gemini-2.5-flash"
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{mdl}:generateContent?key={api_key}"
            payload = {
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {
                    "temperature": 0.4,
                    "responseMimeType": "application/json",
                },
            }
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()
            return data["candidates"][0]["content"]["parts"][0]["text"]

        if provider == "openai":
            mdl = model or "gpt-4o-mini"
            endpoint = (base_url if base_url and "11434" not in base_url else "https://api.openai.com/v1") + "/chat/completions"
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
            payload = {
                "model": mdl,
                "temperature": 0.4,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": "Responde únicamente con JSON válido."},
                    {"role": "user", "content": prompt},
                ],
            }
            resp = await client.post(endpoint, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            return data["choices"][0]["message"]["content"]

        if provider == "ollama":
            mdl = model or "llama3.1"
            url = f"{base_url}/api/generate"
            payload = {
                "model": mdl,
                "prompt": prompt,
                "stream": False,
                "format": "json",
                "options": {"temperature": 0.4},
            }
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()
            return data.get("response", "")

    raise ValueError(f"Proveedor de IA no soportado: {provider}")


def _extract_questions_from_llm_json(raw_text: str) -> List[Dict[str, Any]]:
    cleaned = raw_text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*```$", "", cleaned)

    # Locate JSON object or array
    start_obj = cleaned.find("{")
    start_arr = cleaned.find("[")
    if start_arr != -1 and (start_obj == -1 or start_arr < start_obj):
        cleaned = cleaned[start_arr : cleaned.rfind("]") + 1]
    elif start_obj != -1:
        cleaned = cleaned[start_obj : cleaned.rfind("}") + 1]

    data = json.loads(cleaned)
    items = data if isinstance(data, list) else data.get("questions", [])
    valid: List[Dict[str, Any]] = []

    for idx, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            continue
        q_text = str(item.get("question_text") or item.get("question") or "").strip()
        raw_opts = item.get("options") or []
        options: List[Dict[str, str]] = []
        if isinstance(raw_opts, dict):
            for k, v in raw_opts.items():
                options.append({"key": str(k).upper()[:1], "text": str(v).strip()})
        elif isinstance(raw_opts, list):
            for oi, opt in enumerate(raw_opts):
                if isinstance(opt, dict):
                    k = str(opt.get("key") or chr(65 + oi)).upper()[:1]
                    t = str(opt.get("text") or "").strip()
                else:
                    k = chr(65 + oi)
                    t = str(opt).strip()
                if t:
                    options.append({"key": k, "text": t})

        correct_key = str(item.get("correct_key") or item.get("answer") or "A").strip().upper()[:1]
        opt_keys = [o["key"] for o in options]
        if not q_text or len(options) < 2:
            continue
        if correct_key not in opt_keys:
            correct_key = opt_keys[0]

        valid.append(
            {
                "number": int(item.get("number") or idx),
                "question_text": q_text,
                "options": options,
                "correct_key": correct_key,
                "has_verified_solution": True,
                "explanation": str(item.get("explanation") or "").strip(),
            }
        )
    return valid


def _chunk_text(text: str, max_chars: int = 9000) -> List[str]:
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", text) if p.strip()]
    chunks: List[str] = []
    buf: List[str] = []
    buf_len = 0

    for p in paragraphs:
        if len(p) > max_chars:
            if buf:
                chunks.append("\n\n".join(buf))
                buf, buf_len = [], 0
            for i in range(0, len(p), max_chars):
                chunks.append(p[i : i + max_chars])
            continue
        if buf_len + len(p) + 2 > max_chars and buf:
            chunks.append("\n\n".join(buf))
            buf, buf_len = [p], len(p)
        else:
            buf.append(p)
            buf_len += len(p) + 2
    if buf:
        chunks.append("\n\n".join(buf))
    return chunks or [text[:max_chars]]


def _deduplicate_questions(questions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    seen = set()
    out = []
    for i, q in enumerate(questions, start=1):
        norm = re.sub(r"\W+", "", q["question_text"].lower())[:90]
        if norm and norm not in seen:
            seen.add(norm)
            q["number"] = len(out) + 1
            out.append(q)
    return out


# ---------------------------------------------------------------------------
# Local Offline Spanish Heuristic Generator (works 100% without API keys)
# ---------------------------------------------------------------------------

SPANISH_STOPWORDS = {
    "de", "la", "que", "el", "en", "y", "a", "los", "del", "se", "las", "por", "un", "para",
    "con", "no", "una", "su", "al", "lo", "como", "más", "pero", "sus", "le", "ya", "o", "este",
    "sí", "porque", "esta", "entre", "cuando", "muy", "sin", "sobre", "también", "me", "hasta",
    "hay", "donde", "quien", "desde", "todo", "nos", "durante", "todos", "uno", "les", "ni",
    "contra", "otros", "ese", "eso", "ante", "ellos", "e", "esto", "mí", "antes", "algunos",
    "qué", "unos", "yo", "otro", "otras", "otra", "él", "tanto", "esa", "estos", "mucho",
    "quienes", "nada", "muchos", "cual", "poco", "ella", "estar", "estas", "algunas", "algo",
    "nosotros", "ser", "son", "fue", "es", "puede", "pueden", "debe", "deben", "tiene", "tienen",
    "mediante", "según", "así", "cada", "cuyo", "cuya", "cuyos", "cuyas", "dicha", "dicho",
}

DEF_PATTERNS = [
    re.compile(
        r"^(?:El|La|Los|Las|Un|Una)?\s*([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ0-9\-\s]{2,55}?)\s+"
        r"(?:es|son|consiste en|se define como|constituye|representa|designa|comprende)\s+([^.;]{25,220})[.;]?"
    ),
    re.compile(
        r"^Se\s+(?:entiende|conoce|denomina|define)\s+(?:por|como)\s+([A-Za-zÁÉÍÓÚÑáéíóúñ0-9\-\s]{3,55}?)\s+"
        r"(?:a|al|la|el|como)?\s*([^.;]{25,220})[.;]?",
        re.IGNORECASE,
    ),
    re.compile(
        r"^([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ0-9\-\s]{2,45})\s*:\s*([^.;]{25,220})[.;]?"
    ),
]


def generate_local_questions(text: str, num_questions: int) -> Tuple[List[Dict[str, Any]], List[str]]:
    """
    Generate study questions offline from a Spanish syllabus PDF/TXT using:
    1) Definition matching (term -> definition)
    2) Numeric / article / deadline questions
    3) Key concept cloze questions with distractors drawn from the same syllabus
    """
    rng = random.Random(42 + len(text))
    raw_sentences = re.split(r"(?<=[.!?])\s+|\n+", text)
    sentences = [
        re.sub(r"\s+", " ", s).strip()
        for s in raw_sentences
        if 45 <= len(s.strip()) <= 340 and len(s.strip().split()) >= 7
    ]

    definitions: List[Tuple[str, str, str]] = []  # (term, definition, source_sentence)
    for s in sentences:
        for pat in DEF_PATTERNS:
            m = pat.match(s)
            if m:
                term = m.group(1).strip(" :-–—")
                defn = m.group(2).strip(" :-–—.")
                if 3 <= len(term) <= 55 and 20 <= len(defn) <= 230 and len(term.split()) <= 7:
                    definitions.append((term, defn, s))
                    break

    # Extract domain vocabulary terms (multi-word capitalized phrases or long significant words)
    term_pool = _extract_term_pool(text, [d[0] for d in definitions])
    number_pool = list(set(re.findall(r"\b\d+(?:[.,]\d+)?(?:\s*(?:%|días|meses|años|horas|artículo|art\.|puntos))?\b", text)))

    generated: List[Dict[str, Any]] = []
    used_sentences = set()

    # 1. Definition questions
    rng.shuffle(definitions)
    all_terms = list({d[0] for d in definitions} | set(term_pool))
    for term, defn, src in definitions:
        if len(generated) >= num_questions:
            break
        distractors = [t for t in all_terms if t.lower() != term.lower() and term.lower() not in t.lower()]
        if len(distractors) < 3:
            continue
        chosen_dist = rng.sample(distractors, 3)
        opts_texts = [term] + chosen_dist
        rng.shuffle(opts_texts)
        options = [{"key": chr(65 + i), "text": txt} for i, txt in enumerate(opts_texts)]
        correct_key = next(o["key"] for o in options if o["text"] == term)
        generated.append(
            {
                "number": len(generated) + 1,
                "question_text": f"Según el temario, ¿qué concepto se corresponde con la siguiente descripción?: «{defn}»",
                "options": options,
                "correct_key": correct_key,
                "has_verified_solution": True,
                "explanation": f"Referencia del temario: {src}",
            }
        )
        used_sentences.add(src)

    # 2. Numeric / percentage / deadline / article questions
    num_re = re.compile(r"\b(\d+(?:[.,]\d+)?(?:\s*(?:%|días|meses|años|horas))?)\b")
    candidate_num_sents = [s for s in sentences if s not in used_sentences and num_re.search(s)]
    rng.shuffle(candidate_num_sents)

    for s in candidate_num_sents:
        if len(generated) >= num_questions:
            break
        m = num_re.search(s)
        if not m:
            continue
        val = m.group(1)
        # Skip single small list numbers at start of sentence
        if m.start() < 4:
            continue
        dist_vals = _make_numeric_distractors(val, number_pool, rng)
        if len(dist_vals) < 3:
            continue
        blanked = s[: m.start()] + "______" + s[m.end() :]
        opts_texts = [val] + dist_vals[:3]
        rng.shuffle(opts_texts)
        options = [{"key": chr(65 + i), "text": txt} for i, txt in enumerate(opts_texts)]
        correct_key = next(o["key"] for o in options if o["text"] == val)
        generated.append(
            {
                "number": len(generated) + 1,
                "question_text": f"Completa el dato correcto según el temario:\n«{blanked}»",
                "options": options,
                "correct_key": correct_key,
                "has_verified_solution": True,
                "explanation": f"Texto original: {s}",
            }
        )
        used_sentences.add(s)

    # 3. Key-term cloze questions from remaining informative sentences
    remaining_sents = [s for s in sentences if s not in used_sentences]
    rng.shuffle(remaining_sents)

    for s in remaining_sents:
        if len(generated) >= num_questions:
            break
        words = re.findall(r"\b[A-Za-zÁÉÍÓÚÑáéíóúñ]{6,}\b", s)
        candidates = [w for w in words if w.lower() not in SPANISH_STOPWORDS]
        if not candidates:
            continue
        # Prefer the longest informative word in the sentence
        target = max(candidates, key=len)
        distractors = [
            t for t in term_pool
            if t.lower() != target.lower() and abs(len(t) - len(target)) <= 8 and target.lower() not in t.lower()
        ]
        if len(distractors) < 3:
            distractors = [t for t in term_pool if t.lower() != target.lower()]
        if len(distractors) < 3:
            continue

        chosen_dist = rng.sample(distractors, 3)
        blanked = re.sub(rf"\b{re.escape(target)}\b", "______", s, count=1)
        opts_texts = [target] + chosen_dist
        rng.shuffle(opts_texts)
        options = [{"key": chr(65 + i), "text": txt} for i, txt in enumerate(opts_texts)]
        correct_key = next(o["key"] for o in options if o["text"] == target)
        generated.append(
            {
                "number": len(generated) + 1,
                "question_text": f"¿Qué término completa correctamente la siguiente afirmación del temario?\n«{blanked}»",
                "options": options,
                "correct_key": correct_key,
                "has_verified_solution": True,
                "explanation": f"Texto original: {s}",
            }
        )
        used_sentences.add(s)

    notes = [
        f"Se analizaron {len(sentences)} oraciones del temario y se generaron {len(generated)} preguntas en modo local."
    ]
    return generated[:num_questions], notes


def _extract_term_pool(text: str, priority_terms: List[str]) -> List[str]:
    words = re.findall(r"\b[A-Za-zÁÉÍÓÚÑáéíóúñ]{6,}\b", text)
    freq: Dict[str, int] = {}
    canonical: Dict[str, str] = {}
    for w in words:
        lw = w.lower()
        if lw in SPANISH_STOPWORDS:
            continue
        freq[lw] = freq.get(lw, 0) + 1
        if lw not in canonical:
            canonical[lw] = w

    sorted_terms = [canonical[lw] for lw, _ in sorted(freq.items(), key=lambda x: x[1], reverse=True)[:180]]
    combined = list(dict.fromkeys(priority_terms + sorted_terms))
    return combined


def _make_numeric_distractors(val: str, pool: List[str], rng: random.Random) -> List[str]:
    m = re.match(r"^(\d+(?:[.,]\d+)?)(.*)$", val.strip())
    if not m:
        return []
    raw_num = m.group(1)
    unit = m.group(2)
    is_int = "." not in raw_num and "," not in raw_num
    try:
        num = float(raw_num.replace(",", "."))
    except ValueError:
        return []

    distractors = set()
    # Try plausible nearby numbers
    if is_int:
        n_int = int(num)
        if 1800 <= n_int <= 2035:  # Year
            offsets = [-10, -5, -2, -1, 1, 2, 4, 8]
        elif n_int <= 10:
            offsets = [-3, -2, -1, 1, 2, 3, 4, 5]
        else:
            step = max(1, int(round(n_int * 0.25)))
            offsets = [-2 * step, -step, step, 2 * step, 3 * step]
        rng.shuffle(offsets)
        for off in offsets:
            cand = n_int + off
            if cand > 0 and cand != n_int:
                distractors.add(f"{cand}{unit}")
            if len(distractors) >= 3:
                break
    else:
        for mult in (0.5, 0.75, 1.25, 1.5, 2.0):
            cand = round(num * mult, 2)
            if cand > 0 and cand != num:
                fmt = str(cand).replace(".", ",") if "," in raw_num else str(cand)
                distractors.add(f"{fmt}{unit}")
            if len(distractors) >= 3:
                break

    if len(distractors) < 3:
        for p in pool:
            if p != val and p not in distractors:
                distractors.add(p)
            if len(distractors) >= 3:
                break

    return list(distractors)[:3]
