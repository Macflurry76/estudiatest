import io
import os
import tempfile

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

TMP_DIR = tempfile.mkdtemp(prefix="estudiatest_test_")
os.environ["DATA_DIR"] = TMP_DIR

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402


def make_pdf_bytes(lines):
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    y = 800
    c.setFont("Helvetica", 10)
    for line in lines:
        if y < 60:
            c.showPage()
            c.setFont("Helvetica", 10)
            y = 800
        c.drawString(45, y, line)
        y -= 15
    c.save()
    return buf.getvalue()


def run_tests():
    with TestClient(app) as client:
        # 1. Health check & security headers
        r = client.get("/api/health")
        assert r.status_code == 200 and r.json()["status"] == "ok", r.text
        assert r.headers.get("x-frame-options") == "DENY"
        assert r.headers.get("x-content-type-options") == "nosniff"
        assert "default-src 'self'" in (r.headers.get("content-security-policy") or "")
        print("[OK] Health check & hardened HTTP security headers")

        # 2. Unauthenticated access MUST be blocked (401)
        r_unauth = client.get("/api/subjects")
        assert r_unauth.status_code == 401, r_unauth.text
        r_unauth_settings = client.get("/api/settings")
        assert r_unauth_settings.status_code == 401, r_unauth_settings.text
        print("[OK] Protected API routes block unauthenticated requests (401)")

        # 3. Auth status -> setup required -> setup initial account -> block 2nd setup
        st0 = client.get("/api/auth/status").json()
        assert st0["setup_required"] is True and st0["authenticated"] is False

        r_setup = client.post("/api/auth/setup", json={"username": "admin", "password": "MiPasswordSegura123!"})
        assert r_setup.status_code == 201 and r_setup.json()["authenticated"] is True, r_setup.text

        r_setup2 = client.post("/api/auth/setup", json={"username": "atacante", "password": "OtroPassword123!"})
        assert r_setup2.status_code == 409, r_setup2.text
        print("[OK] Initial account setup works and locks out repeat setup (409)")

        # 4. WebAuthn registration options (Face ID / Touch ID / Huella)
        r_wa = client.post("/api/auth/webauthn/register/options")
        assert r_wa.status_code == 200, r_wa.text
        wa_data = r_wa.json()
        assert "challenge_id" in wa_data and "options" in wa_data
        assert wa_data["options"]["rp"]["name"] == "EstudiaTest"
        print("[OK] WebAuthn (Face ID / Touch ID / Huella) registration challenge generated")

        # 5. Logout + brute-force rate-limit check on a separate client IP
        client.post("/api/auth/logout")
        assert client.get("/api/subjects").status_code == 401

        for attempt in range(6):
            r_bad = client.post(
                "/api/auth/login",
                json={"username": "admin", "password": "wrong-password"},
                headers={"X-Forwarded-For": "203.0.113.55"},
            )
            assert r_bad.status_code == 401, r_bad.text
        r_locked = client.post(
            "/api/auth/login",
            json={"username": "admin", "password": "MiPasswordSegura123!"},
            headers={"X-Forwarded-For": "203.0.113.55"},
        )
        assert r_locked.status_code == 429, f"Expected 429 rate limit, got {r_locked.status_code}"
        print("[OK] Brute-force rate limiter triggers 429 after 6 failed attempts")

        # Log back in cleanly from normal IP
        r_login = client.post(
            "/api/auth/login",
            json={"username": "admin", "password": "MiPasswordSegura123!"},
            headers={"X-Forwarded-For": "192.168.1.20"},
        )
        assert r_login.status_code == 200 and r_login.json()["authenticated"] is True
        print("[OK] Authenticated login with HttpOnly cookie")

        # 6. Create Subject & 2 Topics
        subj = client.post(
            "/api/subjects",
            json={"name": "Derecho Constitucional", "description": "Oposicion Estado 2026", "color": "#1D4E78"},
        ).json()
        t1 = client.post(f"/api/subjects/{subj['id']}/topics", json={"name": "Tema 1: La Constitucion"}).json()
        t2 = client.post(f"/api/subjects/{subj['id']}/topics", json={"name": "Tema 2: Procedimiento Administrativo"}).json()

        # 7. Upload security validation: reject bad extension & fake PDF magic bytes
        r_bad_ext = client.post(
            "/api/imports/parse-test",
            data={"topic_id": str(t1["id"])},
            files={"test_file": ("malicioso.html", b"<script>alert(1)</script>", "text/html")},
        )
        assert r_bad_ext.status_code == 400, r_bad_ext.text

        r_fake_pdf = client.post(
            "/api/imports/parse-test",
            data={"topic_id": str(t1["id"])},
            files={"test_file": ("falso.pdf", b"NOT A REAL PDF FILE", "application/pdf")},
        )
        assert r_fake_pdf.status_code == 400, r_fake_pdf.text
        print("[OK] Upload validation blocks disallowed extensions and fake PDF headers")

        # 8. Upload real Test PDF + Separate Solutions PDF to Topic 1
        test_pdf = make_pdf_bytes([
            "TEST TEMA 1 - CONSTITUCION ESPANOLA",
            "1. En que fecha fue aprobada por las Cortes la Constitucion Espanola?",
            "a) 6 de diciembre de 1978",
            "b) 31 de octubre de 1978",
            "c) 27 de diciembre de 1978",
            "d) 29 de diciembre de 1978",
            "",
            "2. Cual de los siguientes NO es un valor superior del ordenamiento juridico?",
            "a) La libertad",
            "b) La justicia",
            "c) La solidaridad",
            "d) El pluralismo politico",
            "",
            "3. Donde reside la soberania nacional segun el articulo 1.2?",
            "a) En las Cortes Generales",
            "b) En el Gobierno",
            "c) En el pueblo espanol",
            "d) En la Corona",
            "",
            "4. Cual es la forma politica del Estado espanol?",
            "a) Monarquia parlamentaria",
            "b) Republica federal",
            "c) Monarquia constitucional absoluta",
            "d) Estado confederal",
        ])

        sol_pdf = make_pdf_bytes([
            "PLANTILLA DE SOLUCIONES - TEMA 1",
            "1. B - Aprobada por las Cortes el 31 de octubre.",
            "2. C - Art. 1.1 CE.",
            "3. C - Articulo 1.2 de la CE.",
            "4. A - Articulo 1.3 de la CE.",
        ])

        r_parse = client.post(
            "/api/imports/parse-test",
            data={"topic_id": str(t1["id"]), "use_ai": "false"},
            files={
                "test_file": ("test_tema1.pdf", test_pdf, "application/pdf"),
                "solutions_file": ("soluciones_tema1.pdf", sol_pdf, "application/pdf"),
            },
        )
        assert r_parse.status_code == 200 and r_parse.json()["stats"]["matched_solutions"] == 4
        parsed = r_parse.json()

        r_commit = client.post(
            "/api/imports/commit",
            json={
                "topic_id": t1["id"],
                "source_doc_id": parsed["source_doc_id"],
                "questions": [
                    {
                        "question_text": q["question_text"],
                        "options": q["options"],
                        "correct_key": q["correct_key"],
                        "explanation": q["explanation"],
                    }
                    for q in parsed["questions"]
                ],
            },
        )
        assert r_commit.status_code == 201 and r_commit.json()["inserted"] == 4
        print("[OK] Real PDF test + separate solutions parsed and committed (4/4)")

        # 9. Session repetition flow
        sess = client.post(
            "/api/sessions",
            json={
                "subject_id": subj["id"],
                "mode": "topic",
                "topic_ids": [t1["id"]],
                "question_count": 4,
                "selection_strategy": "sequential",
                "repeat_wrong": True,
                "repeat_delay": 2,
            },
        ).json()
        sid = sess["id"]
        q1_id = sess["current_question"]["id"]

        ans1 = client.post(f"/api/sessions/{sid}/answer", json={"selected_key": "A"}).json()
        assert ans1["is_correct"] is False and ans1["correct_key"] == "B" and ans1["will_repeat"] is True
        client.post(f"/api/sessions/{sid}/answer", json={"selected_key": "C"})
        client.post(f"/api/sessions/{sid}/answer", json={"selected_key": "C"})

        st_rep = client.get(f"/api/sessions/{sid}").json()
        assert st_rep["current_question"]["id"] == q1_id and st_rep["current_question"]["is_repeat"] is True
        print("[OK] Failure repetition and repeated-question warning verified")

        print("\nALL SECURITY & E2E TESTS PASSED SUCCESSFULLY!")


if __name__ == "__main__":
    run_tests()
