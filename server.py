"""Job Application Tracker server using Python stdlib + SQLite (local) or PostgreSQL (Render/Neon)."""

import csv
import hashlib
import hmac
import io
import json
import mimetypes
import os
import sqlite3
import time
from datetime import datetime, date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DB_PATH = Path(os.environ.get("DB_PATH", str(BASE_DIR / "job_tracker.db")))
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "").strip()
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8000"))

USE_PG = bool(DATABASE_URL)
if USE_PG:
    import psycopg
    from psycopg.rows import dict_row

VALID_STATUSES = [
    "Saved",
    "Applied",
    "Screening",
    "Interview",
    "Offer",
    "Rejected",
    "Withdrawn",
    "Ghosted",
]


def get_conn():
    if USE_PG:
        return psycopg.connect(DATABASE_URL, row_factory=dict_row)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def q(sql: str) -> str:
    """Convert SQLite '?' placeholders to PostgreSQL '%s' when using Postgres."""
    return sql.replace("?", "%s") if USE_PG else sql


def exec_insert(conn, sql: str, params=()) -> int:
    """Execute an INSERT and return the new row id for both SQLite and Postgres."""
    if USE_PG:
        with conn.cursor() as cur:
            cur.execute(q(sql) + " RETURNING id", params)
            row = cur.fetchone()
            return row["id"]
    cur = conn.execute(sql, params)
    return cur.lastrowid


def query_all(conn, sql: str, params=()) -> list[dict]:
    if USE_PG:
        with conn.cursor() as cur:
            cur.execute(q(sql), params)
            return [dict(r) for r in cur.fetchall()]
    return [dict(r) for r in conn.execute(sql, params).fetchall()]


def query_one(conn, sql: str, params=()) -> dict | None:
    if USE_PG:
        with conn.cursor() as cur:
            cur.execute(q(sql), params)
            row = cur.fetchone()
            return dict(row) if row else None
    row = conn.execute(sql, params).fetchone()
    return dict(row) if row else None


def exec_sql(conn, sql: str, params=()) -> None:
    if USE_PG:
        with conn.cursor() as cur:
            cur.execute(q(sql), params)
    else:
        conn.execute(sql, params)


def init_db() -> None:
    id_col = "SERIAL PRIMARY KEY" if USE_PG else "INTEGER PRIMARY KEY AUTOINCREMENT"
    statements = [
        f"""
        CREATE TABLE IF NOT EXISTS applications (
            id {id_col},
            company TEXT NOT NULL,
            role TEXT NOT NULL,
            url TEXT DEFAULT '',
            location TEXT DEFAULT '',
            work_mode TEXT DEFAULT 'Remote',
            salary_range TEXT DEFAULT '',
            base_salary INTEGER DEFAULT 0,
            bonus INTEGER DEFAULT 0,
            equity INTEGER DEFAULT 0,
            pto_days INTEGER DEFAULT 0,
            source TEXT DEFAULT 'LinkedIn',
            priority TEXT DEFAULT 'Medium',
            status TEXT DEFAULT 'Applied',
            date_applied TEXT DEFAULT '',
            next_followup TEXT DEFAULT '',
            resume_version TEXT DEFAULT '',
            cover_letter TEXT DEFAULT '',
            skills TEXT DEFAULT '',
            job_description TEXT DEFAULT '',
            contact_name TEXT DEFAULT '',
            contact_email TEXT DEFAULT '',
            contact_linkedin TEXT DEFAULT '',
            is_referral INTEGER DEFAULT 0,
            notes TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """,
        f"""
        CREATE TABLE IF NOT EXISTS interview_rounds (
            id {id_col},
            application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
            round_type TEXT NOT NULL,
            round_date TEXT DEFAULT '',
            interviewer TEXT DEFAULT '',
            notes TEXT DEFAULT ''
        )
        """,
        f"""
        CREATE TABLE IF NOT EXISTS activity_logs (
            id {id_col},
            application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
            message TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """,
    ]

    with get_conn() as conn:
        for stmt in statements:
            exec_sql(conn, stmt)
        exec_sql(
            conn,
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING",
            ("weekly_goal", "10"),
        )
        row = query_one(conn, "SELECT COUNT(*) AS cnt FROM applications")
        if row and row["cnt"] == 0:
            seed_sample_data(conn)
        conn.commit()


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def make_token() -> str:
    ts = str(int(time.time()))
    sig = hmac.new(ADMIN_PASSWORD.encode(), ts.encode(), hashlib.sha256).hexdigest()
    return f"{ts}.{sig}"


def verify_token(token: str) -> bool:
    if not ADMIN_PASSWORD:
        return True
    if not token or "." not in token:
        return False
    ts, sig = token.split(".", 1)
    expected = hmac.new(ADMIN_PASSWORD.encode(), ts.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def seed_sample_data(conn) -> None:
    today = date.today().isoformat()
    samples = [
        {
            "company": "Stripe",
            "role": "Backend Software Engineer",
            "url": "https://stripe.com/jobs",
            "location": "San Francisco, CA",
            "work_mode": "Hybrid",
            "salary_range": "$165k - $195k",
            "base_salary": 180000,
            "bonus": 15000,
            "equity": 40000,
            "pto_days": 20,
            "source": "Company Site",
            "priority": "High",
            "status": "Interview",
            "date_applied": today,
            "next_followup": today,
            "resume_version": "Resume_Backend_v3.pdf",
            "cover_letter": "CL_Stripe_Backend.pdf",
            "skills": "Python, Go, PostgreSQL, Distributed Systems",
            "job_description": "Build reliable payment APIs and distributed ledger services.",
            "contact_name": "Alex Rivera",
            "contact_email": "alex.r@example.com",
            "contact_linkedin": "https://linkedin.com/in/alexrivera",
            "is_referral": 1,
            "notes": "Focus on idempotency and API design.",
            "rounds": [
                ("Recruiter Screen", today, "Alex Rivera", "Discussed team fit & comp."),
                ("Technical Phone", today, "Samira Patel", "API rate limiter coding exercise."),
            ],
        },
        {
            "company": "Linear",
            "role": "Full Stack Engineer",
            "url": "https://linear.app/careers",
            "location": "Remote",
            "work_mode": "Remote",
            "salary_range": "$160k - $185k",
            "base_salary": 175000,
            "bonus": 0,
            "equity": 35000,
            "pto_days": 25,
            "source": "Referral",
            "priority": "High",
            "status": "Offer",
            "date_applied": today,
            "next_followup": "",
            "resume_version": "Resume_FullStack_v2.pdf",
            "cover_letter": "",
            "skills": "TypeScript, React, GraphQL, Node.js",
            "job_description": "Craft fast, keyboard-first project management workflows.",
            "contact_name": "Jordan Kim",
            "contact_email": "jordan@example.com",
            "contact_linkedin": "",
            "is_referral": 1,
            "notes": "Offer received! Review equity vesting schedule.",
            "rounds": [
                ("Initial Chat", today, "Jordan Kim", "Strong culture alignment."),
                ("Take-Home & Review", today, "Engineering Team", "Built local-first sync demo."),
            ],
        },
        {
            "company": "Vercel",
            "role": "Frontend Infrastructure Engineer",
            "url": "https://vercel.com/careers",
            "location": "Remote",
            "work_mode": "Remote",
            "salary_range": "$155k - $180k",
            "base_salary": 0,
            "bonus": 0,
            "equity": 0,
            "pto_days": 20,
            "source": "LinkedIn",
            "priority": "Medium",
            "status": "Applied",
            "date_applied": today,
            "next_followup": today,
            "resume_version": "Resume_Frontend_v4.pdf",
            "cover_letter": "",
            "skills": "Next.js, TypeScript, Edge, Rust",
            "job_description": "Improve build pipelines and developer experience.",
            "contact_name": "",
            "contact_email": "",
            "contact_linkedin": "",
            "is_referral": 0,
            "notes": "Submitted via LinkedIn Easy Apply + company portal.",
            "rounds": [],
        },
        {
            "company": "Datadog",
            "role": "Site Reliability Engineer",
            "url": "https://careers.datadoghq.com",
            "location": "New York, NY",
            "work_mode": "On-site",
            "salary_range": "$150k - $175k",
            "base_salary": 0,
            "bonus": 0,
            "equity": 0,
            "pto_days": 18,
            "source": "Indeed",
            "priority": "Low",
            "status": "Saved",
            "date_applied": "",
            "next_followup": "",
            "resume_version": "",
            "cover_letter": "",
            "skills": "Kubernetes, AWS, Terraform, Python",
            "job_description": "Manage multi-region observability clusters.",
            "contact_name": "",
            "contact_email": "",
            "contact_linkedin": "",
            "is_referral": 0,
            "notes": "Tailor resume to highlight Kubernetes experience before applying.",
            "rounds": [],
        },
    ]

    ts = now_iso()
    for item in samples:
        rounds = item.pop("rounds", [])
        cols = list(item.keys()) + ["created_at", "updated_at"]
        vals = list(item.values()) + [ts, ts]
        placeholders = ",".join(["?"] * len(cols))
        app_id = exec_insert(
            conn,
            f"INSERT INTO applications ({','.join(cols)}) VALUES ({placeholders})",
            vals,
        )
        exec_sql(
            conn,
            "INSERT INTO activity_logs (application_id, message, created_at) VALUES (?, ?, ?)",
            (app_id, f"Created application ({item['status']})", ts),
        )
        for r_type, r_date, r_interviewer, r_notes in rounds:
            exec_sql(
                conn,
                """INSERT INTO interview_rounds
                   (application_id, round_type, round_date, interviewer, notes)
                   VALUES (?, ?, ?, ?, ?)""",
                (app_id, r_type, r_date, r_interviewer, r_notes),
            )


def fetch_all_applications(conn) -> list[dict]:
    apps = query_all(
        conn, "SELECT * FROM applications ORDER BY updated_at DESC, id DESC"
    )
    rounds_map: dict[int, list[dict]] = {}
    for row in query_all(
        conn, "SELECT * FROM interview_rounds ORDER BY round_date ASC, id ASC"
    ):
        rounds_map.setdefault(row["application_id"], []).append(row)

    logs_map: dict[int, list[dict]] = {}
    for row in query_all(conn, "SELECT * FROM activity_logs ORDER BY id DESC"):
        logs_map.setdefault(row["application_id"], []).append(row)

    for app in apps:
        app["rounds"] = rounds_map.get(app["id"], [])
        app["logs"] = logs_map.get(app["id"], [])
    return apps


def fetch_single_application(conn, app_id: int) -> dict | None:
    app = query_one(conn, "SELECT * FROM applications WHERE id = ?", (app_id,))
    if not app:
        return None
    app["rounds"] = query_all(
        conn,
        "SELECT * FROM interview_rounds WHERE application_id = ? ORDER BY round_date ASC, id ASC",
        (app_id,),
    )
    app["logs"] = query_all(
        conn,
        "SELECT * FROM activity_logs WHERE application_id = ? ORDER BY id DESC",
        (app_id,),
    )
    return app


APP_FIELDS = [
    "company",
    "role",
    "url",
    "location",
    "work_mode",
    "salary_range",
    "base_salary",
    "bonus",
    "equity",
    "pto_days",
    "source",
    "priority",
    "status",
    "date_applied",
    "next_followup",
    "resume_version",
    "cover_letter",
    "skills",
    "job_description",
    "contact_name",
    "contact_email",
    "contact_linkedin",
    "is_referral",
    "notes",
]


class JobTrackerHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        pass

    def _is_authorized(self) -> bool:
        if not ADMIN_PASSWORD:
            return True
        token = self.headers.get("X-Admin-Token", "")
        return verify_token(token)

    def _require_admin(self) -> bool:
        if not self._is_authorized():
            self._send_json({"error": "Admin login required to make changes"}, 401)
            return False
        return True

    def _send_json(self, data, status: int = 200) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def _serve_static(self, rel_path: str) -> None:
        if rel_path == "/" or rel_path == "":
            rel_path = "/index.html"
        safe_path = (STATIC_DIR / rel_path.lstrip("/")).resolve()
        if not str(safe_path).startswith(str(STATIC_DIR.resolve())) or not safe_path.is_file():
            self.send_error(404, "Not Found")
            return
        mime, _ = mimetypes.guess_type(str(safe_path))
        data = safe_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/auth/status":
            self._send_json(
                {
                    "protected": bool(ADMIN_PASSWORD),
                    "is_admin": self._is_authorized(),
                    "db_backend": "PostgreSQL" if USE_PG else "SQLite",
                }
            )
            return

        if path == "/api/applications":
            with get_conn() as conn:
                self._send_json(fetch_all_applications(conn))
            return

        if path == "/api/settings":
            with get_conn() as conn:
                rows = query_all(conn, "SELECT key, value FROM settings")
                self._send_json({r["key"]: r["value"] for r in rows})
            return

        if path == "/api/export/csv":
            with get_conn() as conn:
                apps = fetch_all_applications(conn)
            buf = io.StringIO()
            writer = csv.writer(buf)
            headers = ["id"] + APP_FIELDS + ["created_at", "updated_at"]
            writer.writerow(headers)
            for app in apps:
                writer.writerow([app.get(h, "") for h in headers])
            data = buf.getvalue().encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="job_applications.csv"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/export/json":
            with get_conn() as conn:
                apps = fetch_all_applications(conn)
            data = json.dumps({"applications": apps}, indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="job_applications_backup.json"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            payload = self._read_json()
        except json.JSONDecodeError:
            self._send_json({"error": "Invalid JSON"}, 400)
            return

        if path == "/api/auth/login":
            pw = str(payload.get("password", ""))
            if not ADMIN_PASSWORD or hmac.compare_digest(pw, ADMIN_PASSWORD):
                self._send_json({"token": make_token() if ADMIN_PASSWORD else ""})
            else:
                self._send_json({"error": "Incorrect password"}, 401)
            return

        if not self._require_admin():
            return

        if path == "/api/applications":
            company = str(payload.get("company", "")).strip()
            role = str(payload.get("role", "")).strip()
            if not company or not role:
                self._send_json({"error": "Company and Role are required"}, 400)
                return

            ts = now_iso()
            data = {f: payload.get(f, "") for f in APP_FIELDS}
            for int_field in ("base_salary", "bonus", "equity", "pto_days", "is_referral"):
                try:
                    data[int_field] = int(data[int_field] or 0)
                except (ValueError, TypeError):
                    data[int_field] = 0
            if data["status"] not in VALID_STATUSES:
                data["status"] = "Applied"

            cols = list(data.keys()) + ["created_at", "updated_at"]
            vals = list(data.values()) + [ts, ts]
            placeholders = ",".join(["?"] * len(cols))
            with get_conn() as conn:
                app_id = exec_insert(
                    conn,
                    f"INSERT INTO applications ({','.join(cols)}) VALUES ({placeholders})",
                    vals,
                )
                exec_sql(
                    conn,
                    "INSERT INTO activity_logs (application_id, message, created_at) VALUES (?, ?, ?)",
                    (app_id, f"Application added with status '{data['status']}'", ts),
                )
                conn.commit()
                created = fetch_single_application(conn, app_id)
            self._send_json(created, 201)
            return

        if path.startswith("/api/applications/") and path.endswith("/rounds"):
            try:
                app_id = int(path.split("/")[3])
            except (IndexError, ValueError):
                self._send_json({"error": "Invalid application ID"}, 400)
                return
            round_type = str(payload.get("round_type", "")).strip()
            if not round_type:
                self._send_json({"error": "round_type is required"}, 400)
                return
            ts = now_iso()
            with get_conn() as conn:
                exec_sql(
                    conn,
                    """INSERT INTO interview_rounds
                       (application_id, round_type, round_date, interviewer, notes)
                       VALUES (?, ?, ?, ?, ?)""",
                    (
                        app_id,
                        round_type,
                        payload.get("round_date", ""),
                        payload.get("interviewer", ""),
                        payload.get("notes", ""),
                    ),
                )
                exec_sql(
                    conn,
                    "INSERT INTO activity_logs (application_id, message, created_at) VALUES (?, ?, ?)",
                    (app_id, f"Added interview round: {round_type}", ts),
                )
                exec_sql(
                    conn, "UPDATE applications SET updated_at = ? WHERE id = ?", (ts, app_id)
                )
                conn.commit()
                updated = fetch_single_application(conn, app_id)
            self._send_json(updated, 201)
            return

        if path.startswith("/api/applications/") and path.endswith("/notes"):
            try:
                app_id = int(path.split("/")[3])
            except (IndexError, ValueError):
                self._send_json({"error": "Invalid application ID"}, 400)
                return
            msg = str(payload.get("message", "")).strip()
            if not msg:
                self._send_json({"error": "Message is required"}, 400)
                return
            ts = now_iso()
            with get_conn() as conn:
                exec_sql(
                    conn,
                    "INSERT INTO activity_logs (application_id, message, created_at) VALUES (?, ?, ?)",
                    (app_id, msg, ts),
                )
                exec_sql(
                    conn, "UPDATE applications SET updated_at = ? WHERE id = ?", (ts, app_id)
                )
                conn.commit()
                updated = fetch_single_application(conn, app_id)
            self._send_json(updated, 201)
            return

        if path == "/api/import/json":
            items = payload.get("applications", [])
            if not isinstance(items, list):
                self._send_json({"error": "Invalid backup format"}, 400)
                return
            ts = now_iso()
            imported = 0
            with get_conn() as conn:
                for item in items:
                    company = str(item.get("company", "")).strip()
                    role = str(item.get("role", "")).strip()
                    if not company or not role:
                        continue
                    data = {f: item.get(f, "") for f in APP_FIELDS}
                    for int_field in ("base_salary", "bonus", "equity", "pto_days", "is_referral"):
                        try:
                            data[int_field] = int(data[int_field] or 0)
                        except (ValueError, TypeError):
                            data[int_field] = 0
                    cols = list(data.keys()) + ["created_at", "updated_at"]
                    vals = list(data.values()) + [
                        item.get("created_at") or ts,
                        item.get("updated_at") or ts,
                    ]
                    placeholders = ",".join(["?"] * len(cols))
                    app_id = exec_insert(
                        conn,
                        f"INSERT INTO applications ({','.join(cols)}) VALUES ({placeholders})",
                        vals,
                    )
                    for r in item.get("rounds", []):
                        exec_sql(
                            conn,
                            """INSERT INTO interview_rounds
                               (application_id, round_type, round_date, interviewer, notes)
                               VALUES (?, ?, ?, ?, ?)""",
                            (
                                app_id,
                                r.get("round_type", "Interview"),
                                r.get("round_date", ""),
                                r.get("interviewer", ""),
                                r.get("notes", ""),
                            ),
                        )
                    exec_sql(
                        conn,
                        "INSERT INTO activity_logs (application_id, message, created_at) VALUES (?, ?, ?)",
                        (app_id, "Imported from JSON backup", ts),
                    )
                    imported += 1
                conn.commit()
            self._send_json({"imported": imported})
            return

        self._send_json({"error": "Not Found"}, 404)

    def do_PUT(self) -> None:
        if not self._require_admin():
            return

        parsed = urlparse(self.path)
        path = parsed.path

        try:
            payload = self._read_json()
        except json.JSONDecodeError:
            self._send_json({"error": "Invalid JSON"}, 400)
            return

        if path == "/api/settings":
            with get_conn() as conn:
                for k, v in payload.items():
                    exec_sql(
                        conn,
                        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                        (str(k), str(v)),
                    )
                conn.commit()
                rows = query_all(conn, "SELECT key, value FROM settings")
                self._send_json({r["key"]: r["value"] for r in rows})
            return

        if path.startswith("/api/applications/"):
            try:
                app_id = int(path.split("/")[3])
            except (IndexError, ValueError):
                self._send_json({"error": "Invalid application ID"}, 400)
                return

            with get_conn() as conn:
                existing = query_one(
                    conn, "SELECT * FROM applications WHERE id = ?", (app_id,)
                )
                if not existing:
                    self._send_json({"error": "Not Found"}, 404)
                    return

                updates = {}
                for f in APP_FIELDS:
                    if f in payload:
                        val = payload[f]
                        if f in ("base_salary", "bonus", "equity", "pto_days", "is_referral"):
                            try:
                                val = int(val or 0)
                            except (ValueError, TypeError):
                                val = 0
                        updates[f] = val

                if not updates:
                    self._send_json(fetch_single_application(conn, app_id))
                    return

                ts = now_iso()
                updates["updated_at"] = ts
                set_clause = ", ".join([f"{k} = ?" for k in updates.keys()])
                exec_sql(
                    conn,
                    f"UPDATE applications SET {set_clause} WHERE id = ?",
                    list(updates.values()) + [app_id],
                )

                if "status" in updates and updates["status"] != existing["status"]:
                    exec_sql(
                        conn,
                        "INSERT INTO activity_logs (application_id, message, created_at) VALUES (?, ?, ?)",
                        (
                            app_id,
                            f"Status changed: {existing['status']} → {updates['status']}",
                            ts,
                        ),
                    )
                conn.commit()
                updated = fetch_single_application(conn, app_id)
            self._send_json(updated)
            return

        self._send_json({"error": "Not Found"}, 404)

    def do_DELETE(self) -> None:
        if not self._require_admin():
            return

        parsed = urlparse(self.path)
        path = parsed.path

        if path.startswith("/api/applications/"):
            try:
                app_id = int(path.split("/")[3])
            except (IndexError, ValueError):
                self._send_json({"error": "Invalid application ID"}, 400)
                return
            with get_conn() as conn:
                exec_sql(conn, "DELETE FROM applications WHERE id = ?", (app_id,))
                conn.commit()
            self._send_json({"deleted": app_id})
            return

        if path.startswith("/api/rounds/"):
            try:
                round_id = int(path.split("/")[3])
            except (IndexError, ValueError):
                self._send_json({"error": "Invalid round ID"}, 400)
                return
            with get_conn() as conn:
                exec_sql(conn, "DELETE FROM interview_rounds WHERE id = ?", (round_id,))
                conn.commit()
            self._send_json({"deleted": round_id})
            return

        self._send_json({"error": "Not Found"}, 404)


def run() -> None:
    init_db()
    backend = "PostgreSQL (DATABASE_URL)" if USE_PG else f"SQLite ({DB_PATH})"
    server = ThreadingHTTPServer((HOST, PORT), JobTrackerHandler)
    print(f"Job Tracker running at http://{HOST}:{PORT} | DB: {backend}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    run()
