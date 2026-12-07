"""Store TokenSight browser events and process new records with a local model."""

import argparse
import hmac
import http.client
import json
import os
import re
import sqlite3
import threading
import time
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

MAX_BODY = 4096
BASE = "schema_version session_id event_id event".split()
TURN = (
    "turn_id tab_id provider browser channel adapter_version kind started_at "
    "input_bytes visible_context_messages visible_context_bytes model "
    "max_output_tokens input_tokens output_tokens usage_source"
).split()
FIELDS = {
    "session_started": "started_at browser adapter_version".split(),
    "heartbeat": "at duration_ms started completed incomplete".split(),
    "session_finished": (
        "browser adapter_version started_at finished_at duration_ms setup_ms "
        "collection_ms stop_reason turns"
    ).split(),
    "turn_started": TURN,
    "turn_finished": TURN + "status reason finished_at duration_ms first_output_ms output_bytes".split(),
}
REASONS = {
    "visible_completion_signal", "page_changed", "turn_changed", "user_stopped_generation",
    "completion_timeout", "tab_closed", "session_ended",
}
LABELS = {"brief", "moderate", "extended", "inconclusive"}
ADAPTERS = {
    provider + "-dom-1": provider
    for provider in ("chatgpt", "claude", "gemini", "copilot", "perplexity", "grok", "deepseek")
}


def validate(event):
    if type(event) is not dict or event.get("event") not in FIELDS:
        raise ValueError("unknown event")
    kind = event["event"]
    if set(event) != set(BASE + FIELDS[kind]):
        raise ValueError("invalid fields")
    if type(event["schema_version"]) is not int or event["schema_version"] != 1:
        raise ValueError("unsupported schema")
    for key in ("session_id", "event_id", "turn_id", "tab_id"):
        if key in event:
            UUID(event[key])
    for key in ("started_at", "finished_at", "at"):
        if key in event and (not isinstance(event[key], str) or not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", event[key]
        )):
            raise ValueError("invalid timestamp")
    for key in ("duration_ms", "setup_ms", "collection_ms", "first_output_ms", "input_bytes",
                "output_bytes", "visible_context_messages", "visible_context_bytes",
                "started", "completed", "incomplete"):
        if key in event and not (event[key] is None and key in {
            "collection_ms", "first_output_ms", "output_bytes"
        }) and (type(event[key]) is not int or not 0 <= event[key] <= 10**12):
            raise ValueError("invalid measurement")
    if "turns" in event and (
        not isinstance(event["turns"], dict)
        or set(event["turns"]) != {"started", "completed", "incomplete"}
        or any(type(value) is not int or value < 0 for value in event["turns"].values())
    ):
        raise ValueError("invalid totals")
    if "browser" in event and event["browser"] not in ("chrome", "msedge"):
        raise ValueError("invalid browser")
    if "adapter_version" in event and event["adapter_version"] not in ADAPTERS:
        raise ValueError("unsupported adapter")
    if kind.startswith("turn_"):
        if (event["provider"], event["channel"], event["usage_source"]) != (
            ADAPTERS[event["adapter_version"]], "web", "visible_text_bytes"
        ) or event["kind"] not in ("prompt", "regeneration"):
            raise ValueError("invalid turn source")
        if any(event[key] is not None for key in ("max_output_tokens", "input_tokens", "output_tokens")):
            raise ValueError("API counts are unavailable on the web")
        model = event["model"]
        if model is not None and (not isinstance(model, str) or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", model)):
            raise ValueError("invalid model label")
    if kind == "turn_finished" and (
        event["status"] not in ("completed", "incomplete") or event["reason"] not in REASONS
    ):
        raise ValueError("invalid completion")
    if kind == "session_finished" and event["stop_reason"] not in (
        "ctrl_c", "terminated", "browser_closed", "collector_error"
    ):
        raise ValueError("invalid stop reason")


class Store:
    def __init__(self, path):
        self.path = path
        self.wakeup = threading.Event()
        with closing(self.connect()) as db, db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS events (
                    event_id TEXT PRIMARY KEY, received_at TEXT NOT NULL, payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS jobs (
                    event_id TEXT PRIMARY KEY REFERENCES events(event_id),
                    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
                    ready_at REAL NOT NULL DEFAULT 0, error_code TEXT
                );
                CREATE INDEX IF NOT EXISTS jobs_ready ON jobs(state, ready_at);
                CREATE TABLE IF NOT EXISTS analyses (
                    event_id TEXT PRIMARY KEY REFERENCES events(event_id), model TEXT NOT NULL,
                    processed_at TEXT NOT NULL, label TEXT NOT NULL
                );
            """)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def save(self, event):
        payload = json.dumps(event, sort_keys=True, separators=(",", ":"))
        with closing(self.connect()) as db, db:
            result = db.execute("INSERT OR IGNORE INTO events VALUES (?, ?, ?)",
                                (event["event_id"], timestamp(), payload))
            if not result.rowcount:
                saved = db.execute("SELECT payload FROM events WHERE event_id=?", (event["event_id"],)).fetchone()
                if saved["payload"] != payload:
                    return 409
                return 200
            if event["event"] in ("turn_finished", "session_finished"):
                db.execute("INSERT INTO jobs(event_id) VALUES (?)", (event["event_id"],))
        self.wakeup.set()
        return 201

    def claim(self):
        now = time.time()
        with closing(self.connect()) as db, db:
            job = db.execute("""
                UPDATE jobs SET state='processing', attempts=attempts+1, ready_at=?
                WHERE event_id=(
                    SELECT event_id FROM jobs WHERE state IN ('pending', 'retry', 'processing')
                    AND ready_at <= ? ORDER BY ready_at, rowid LIMIT 1
                ) RETURNING event_id, attempts
            """, (now + 90, now)).fetchone()
            if job is None:
                return None
            data = db.execute("SELECT payload FROM events WHERE event_id=?", (job["event_id"],)).fetchone()
            return job["event_id"], job["attempts"], json.loads(data["payload"])

    def success(self, event_id, attempt, model, label):
        with closing(self.connect()) as db, db:
            result = db.execute(
                "UPDATE jobs SET state='done', error_code=NULL WHERE event_id=? AND attempts=?",
                (event_id, attempt),
            )
            if result.rowcount:
                db.execute("INSERT OR IGNORE INTO analyses VALUES (?, ?, ?, ?)",
                           (event_id, model, timestamp(), label))

    def retry(self, event_id, attempt, error_code):
        delay = min(300, 2 ** min(attempt + 1, 9))
        with closing(self.connect()) as db, db:
            db.execute(
                "UPDATE jobs SET state='retry', ready_at=?, error_code=? WHERE event_id=? AND attempts=?",
                (time.time() + delay, error_code, event_id, attempt),
            )


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def analyze(url, model, event):
    # The input contains measurements only. Keep model output constrained to a fixed label.
    fields = ("event", "provider", "status", "input_bytes", "output_bytes", "visible_context_messages",
              "visible_context_bytes", "duration_ms",
              "first_output_ms", "collection_ms", "turns")
    metrics = {key: event[key] for key in fields if key in event}
    scope = (
        "Use output_bytes for a turn: brief under 512, moderate 512 to 4095, extended at least 4096. "
        "Use collection_ms for a session: brief under 120000, moderate through 1799999, extended above. "
        "If the metric is absent or the turn is incomplete, use inconclusive."
    )
    request = {
        "model": model, "temperature": 0, "max_tokens": 128,
        "chat_template_kwargs": {"enable_thinking": False},
        "messages": [
            {"role": "system", "content": (
                "Classify the measurement. Reply with a JSON object with only the key label. " + scope
            )},
            {"role": "user", "content": json.dumps(metrics, separators=(",", ":"))},
        ],
    }
    connection = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=30)
    try:
        connection.request("POST", url.path, body=json.dumps(request),
                           headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("model_http_error")
        document = json.loads(response.read(65537))
        content = json.loads(document["choices"][0]["message"]["content"])
        label = content["label"]
        if set(content) != {"label"} or label not in LABELS:
            raise ValueError("invalid_model_output")
        return label
    finally:
        connection.close()


def process_queue(store, url, model):
    while True:
        store.wakeup.clear()
        job = store.claim()
        if job is None:
            store.wakeup.wait(1)
            continue
        event_id, attempt, event = job
        try:
            label = analyze(url, model, event)
        except (OSError, ValueError, TypeError, KeyError, IndexError, http.client.HTTPException) as error:
            store.retry(event_id, attempt, type(error).__name__)
        else:
            store.success(event_id, attempt, model, label)


def handler_for(store, token):
    class Receiver(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != "/v1/events":
                self.reply(404)
                return
            authorization = self.headers.get("Authorization", "").encode()
            if not hmac.compare_digest(authorization, b"Bearer " + token):
                self.reply(401)
                return
            self.connection.settimeout(5)
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= MAX_BODY:
                    self.reply(413)
                    return
                event = json.loads(self.rfile.read(size))
                validate(event)
            except (ValueError, TypeError, AttributeError, OSError):
                self.reply(400)
                return
            try:
                status = store.save(event)
            except sqlite3.Error:
                status = 503
            self.reply(status)

        def reply(self, status):
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *_args):
            pass

    return Receiver


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--bind", choices=("127.0.0.1", "0.0.0.0"), default="127.0.0.1")
    parser.add_argument("--model-url")
    parser.add_argument("--model")
    parser.add_argument("--key-file", type=Path)
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()
    if args.status:
        if not args.database.is_file():
            parser.error("banco ainda não criado")
        with closing(sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            report = {
                "events": db.execute("SELECT COUNT(*) FROM events").fetchone()[0],
                "latest_event_at": db.execute("SELECT MAX(received_at) FROM events").fetchone()[0],
                "jobs": dict(db.execute("SELECT state, COUNT(*) FROM jobs GROUP BY state")),
                "analyses": db.execute("SELECT COUNT(*) FROM analyses").fetchone()[0],
            }
        print(json.dumps(report, indent=2))
        return
    if not args.model_url or not args.model:
        parser.error("informe --model-url e --model ao iniciar o receptor")
    token = (args.key_file.read_text(encoding="utf-8").strip() if args.key_file
             else os.environ.get("TOKENSIGHT_KEY", "")).encode()
    if len(token) < 24:
        parser.error("defina TOKENSIGHT_KEY com pelo menos 24 caracteres")
    url = urlsplit(args.model_url)
    if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "llama-cpp")
            or url.username or url.password or url.path != "/v1/chat/completions" or url.query or url.fragment):
        parser.error("use um endpoint HTTP interno do llama.cpp terminado em /v1/chat/completions")
    os.umask(0o077)
    args.database.parent.mkdir(parents=True, exist_ok=True)
    store = Store(args.database)
    server = ThreadingHTTPServer((args.bind, 8765), handler_for(store, token))
    def run_worker():
        try:
            process_queue(store, url, args.model)
        except Exception as error:
            print("Processador encerrado: " + type(error).__name__, flush=True)
            os._exit(1)  # A supervisor restarts the service. SQLite keeps the leased job.

    threading.Thread(target=run_worker, daemon=True).start()
    print("Receptor TokenSight ativo. Banco: " + str(args.database), flush=True)
    with server:
        server.serve_forever()


if __name__ == "__main__":
    main()
