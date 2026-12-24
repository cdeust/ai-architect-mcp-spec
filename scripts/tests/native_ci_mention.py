"""Exercise the pinned Claude CLI and MCP broker with a loopback model and a dummy key."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from threading import Thread
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
EXPECTED = {"mcp__candidate_files__" + name for name in (
    "list_directory", "search_files", "read_text_file", "edit_file",
    "write_file", "create_directory", "move_file",
)}

# What prepare.py asks for, read back from the requests the pinned CLI sends: a CLI that does
# not know the model, or drops the effort, fails here and not in a paid run.
REQUESTED = ("claude-sonnet-5-6", "medium")


def stream(block):
    tool = block["type"] == "tool_use"
    message = {"id": "msg_fixture", "type": "message", "role": "assistant",
               "model": REQUESTED[0], "content": [], "stop_reason": None,
               "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}}
    start = {**block, "input": {}} if tool else {"type": "text", "text": ""}
    delta = ({"type": "input_json_delta", "partial_json": json.dumps(block["input"])}
             if tool else {"type": "text_delta", "text": block["text"]})
    events = [
        ("message_start", {"message": message}),
        ("content_block_start", {"index": 0, "content_block": start}),
        ("content_block_delta", {"index": 0, "delta": delta}),
        ("content_block_stop", {"index": 0}),
        ("message_delta", {"delta": {"stop_reason": "tool_use" if tool else "end_turn",
                                    "stop_sequence": None}, "usage": {"output_tokens": 1}}),
        ("message_stop", {}),
    ]
    return "".join(f"event: {name}\ndata: {json.dumps(dict(type=name, **data))}\n\n"
                   for name, data in events).encode()


def run_session(control, tmp, reply):
    """prepare.py as the workflow runs it, in this folder, with a loopback model that replies so to each request."""
    prepare = runpy.run_path(str(ROOT / "scripts/ci-mention/prepare.py"))["main"]
    original = subprocess.run
    (tmp / "candidate").mkdir()
    (tmp / "proposal").mkdir()
    (tmp / "owner-thread.json").write_text("[]")  # written by request.py resolve
    event = tmp / "event.json"
    event.write_text(json.dumps({"issue": {"title": "fixture", "body": "Write the fixture."}}))

    class Model(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path.split("?")[0] != "/v1/messages":
                self.send_error(404)
                return
            status, kind, body = reply(data)
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("x-should-retry", "false")
            self.end_headers()
            self.wfile.write(body)

    with ThreadingHTTPServer(("127.0.0.1", 0), Model) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def invoke(command, **options):
            env = options["env"]
            env.pop("CLAUDE_CODE_OAUTH_TOKEN")
            env.update(ANTHROPIC_API_KEY="local-fixture-only",
                       ANTHROPIC_BASE_URL=f"http://127.0.0.1:{server.server_port}",
                       HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1",
                       NO_PROXY="127.0.0.1", DISABLE_AUTOUPDATER="1", API_TIMEOUT_MS="5000")
            return original(command, **options, timeout=60)

        try:
            with mock.patch.dict(os.environ, GITHUB_WORKSPACE=str(tmp), RUNNER_TEMP=str(tmp),
                                 GITHUB_EVENT_PATH=str(event), CLAUDE_CODE_OAUTH_TOKEN="fixture"), \
                 mock.patch.dict(prepare.__globals__, CONTROL=control, HERE=control / "scripts/ci-mention"), \
                 mock.patch("subprocess.run", side_effect=invoke):
                prepare()
        finally:
            server.shutdown()
            thread.join()


def exercise(control):
    catalogs = []
    requested = []
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        edited = tmp / "candidate/edit.txt"

        def reply(data):
            catalogs.append({item["name"] for item in data.get("tools", [])})
            requested.append((data["model"], data.get("output_config", {}).get("effort")))
            block = ({"type": "tool_use", "id": "toolu_fixture",
                      "name": "mcp__candidate_files__write_file",
                      "input": {"path": str(edited), "content": "fixture edit"}}
                     if len(catalogs) == 1 else {"type": "text", "text": "Fixture complete."})
            return 200, "text/event-stream", stream(block)

        run_session(control, tmp, reply)
        if len(catalogs) != 2 or any(catalog != EXPECTED for catalog in catalogs):
            raise AssertionError(f"Unexpected model tool catalogs: {catalogs}")
        if set(requested) != {REQUESTED}:
            raise AssertionError(f"Unexpected model or effort on the wire: {requested}")
        answer = (tmp / "proposal/answer.md").read_text()
        if edited.read_text() != "fixture edit" or answer != "Fixture complete.\n":
            raise AssertionError("The model's file operation or its final response did not complete")
        print(f"{len(EXPECTED)} file tools, a successful candidate edit and a final reply.")


def exercise_a_refusal(control):
    """A session that a limit of the account ended leaves its trace: job-retry.yml runs its job again for that word."""
    error = {"type": "error", "error": {"type": "rate_limit_error", "message": "fixture"}}
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        try:
            run_session(control, tmp, lambda _: (429, "application/json", json.dumps(error).encode()))
        except subprocess.CalledProcessError:
            pass
        else:
            raise AssertionError("A refused session did not fail")
        command = [sys.executable, "-I", str(ROOT / "scripts/ci_session_failure.py")]
        said = subprocess.run(command, env={**os.environ, "RUNNER_TEMP": directory}, text=True, check=True,
                              capture_output=True).stdout
        if said != "::notice title=Claude session failure::RATE_LIMIT\n::notice title=Claude session status::429\n":
            raise AssertionError(f"The refused session said {said!r}")
        if list((tmp / "proposal").iterdir()):
            raise AssertionError("A refused session left an answer")
        print("A refused session, and its word.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--control", type=Path, default=ROOT,
                        help="Directory containing the two installed, lockfile-pinned tool packages.")
    given = parser.parse_args().control
    exercise(given)
    exercise_a_refusal(given)
