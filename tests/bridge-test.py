import json
import os
import sqlite3
import subprocess
import sys
import threading
import time
import tempfile
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4

base = Path(__file__).resolve().parent
package = base.parent / "collector"
temporary = tempfile.TemporaryDirectory(prefix="tokensight-test-")
trial = Path(temporary.name)
journal = trial / "sessions" / "one"
journal.mkdir(parents=True)
database = trial / "events.db"
environment = {**os.environ, "TOKENSIGHT_KEY": "fixture-" + uuid4().hex}
calls = []


class Model(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        calls.append(body)
        if len(calls) == 1:
            self.send_response(503)
            self.end_headers()
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({
            "choices": [{"message": {"content": '{"label":"brief"}'}}]
        }).encode())

    def log_message(self, *_args):
        pass


model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
threading.Thread(target=model.serve_forever, daemon=True).start()
command = [
    sys.executable, "-B", str(package / "receptor.py"), "--database", str(database),
    "--model", "fixture-local-model", "--model-url",
    f"http://127.0.0.1:{model.server_port}/v1/chat/completions",
]
report = [sys.executable, "-B", str(package / "receptor.py"), "--database", str(database), "--status"]
event = {
    "schema_version": 1, "event_id": str(uuid4()), "session_id": str(uuid4()),
    "turn_id": str(uuid4()), "tab_id": str(uuid4()), "event": "turn_finished",
    "provider": "chatgpt", "browser": "chrome", "channel": "web", "adapter_version": "chatgpt-dom-1",
    "kind": "prompt", "started_at": "2026-11-30T12:00:00.000Z",
    "finished_at": "2026-11-30T12:00:02.000Z", "input_bytes": 18,
    "output_bytes": 256, "visible_context_messages": 0, "visible_context_bytes": 0,
    "model": None, "max_output_tokens": None, "input_tokens": None, "output_tokens": None,
    "usage_source": "visible_text_bytes", "status": "completed", "reason": "visible_completion_signal",
    "duration_ms": 2000, "first_output_ms": 500,
}
(journal / "eventos.jsonl").write_text(json.dumps(event) + "\n", encoding="utf-8")
node_delivery = """
import { Delivery } from './entrega.mjs';
const sender = new Delivery(process.argv[1], process.env.TOKENSIGHT_KEY);
await sender.flushBriefly();
"""


def send():
    subprocess.run(["node", "--input-type=module", "-e", node_delivery, str(trial / "sessions")],
                   cwd=package, env=environment, check=True, timeout=10)


def start():
    child = subprocess.Popen(command, env=environment, stdout=subprocess.PIPE, text=True)
    assert "ativo" in child.stdout.readline()
    return child


def wait_job(state):
    stop = time.monotonic() + 15
    while time.monotonic() < stop:
        status = json.loads(subprocess.check_output(report))
        if status["jobs"].get(state) == 1:
            return status
        time.sleep(.3)
    raise AssertionError(f"expected {state}, got {status}")


sender = None
try:
    send()
    assert not (journal / "enviados.txt").exists(), "acked despite the unavailable notebook"
    sender = start()
    send()
    assert (journal / "enviados.txt").read_text().strip() == event["event_id"]
    assert wait_job("retry")["events"] == 1
    sender.terminate()
    sender.wait(5)
    sender = start()
    (journal / "enviados.txt").unlink()
    send()
    status = wait_job("done")
    assert status["events"] == 1 and status["analyses"] == 1
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT attempts FROM jobs").fetchone() == (2,)
        assert db.execute("SELECT label FROM analyses").fetchone() == ("brief",)
    assert len(calls) == 2
    assert "turn_id" not in calls[1]["messages"][1]["content"]
    print("Validados: fila local sem receptor, replay, deduplicação, falha 503, reinício, nova tentativa e análise separada.")
finally:
    if sender:
        sender.terminate()
        sender.wait(5)
    model.shutdown()
    model.server_close()
    temporary.cleanup()
