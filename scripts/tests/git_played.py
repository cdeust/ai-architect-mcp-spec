"""git with a server on this machine, over HTTP or TLS, that refuses, closes, resets or cuts what it is asked."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import socket
import ssl
import struct
import subprocess
import tempfile
import threading
import unittest


def quiet():
    """The environment, with git as it is on a machine without settings, and without a proxy to the server here."""
    kept = {key: it for key, it in os.environ.items() if not key.startswith(("GIT_", "GITHUB_"))}
    kept |= {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    kept |= {"NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
    return kept | {f"GIT_{who}_{what}": "a" for who in ("AUTHOR", "COMMITTER") for what in ("NAME", "EMAIL")}


def git(*arguments):
    done = subprocess.run(["git", *arguments], env=quiet(), capture_output=True, text=True, check=True)
    return done.stdout.strip()


class Failing(BaseHTTPRequestHandler):
    """git over HTTP, but for the GET that lists the refs, or the POST that takes the objects, whichever `at` names:
    there the server does what `how` says, a status or an end."""

    protocol_version = "HTTP/1.1"
    folder, at, how = "", "", ""

    def log_message(self, *_):
        pass

    def end(self):
        """No answer, or no more of it."""
        if self.how == "reset":
            # A socket closed so sends RST. source: socket(7), SO_LINGER, with a time of 0
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            self.connection.close()
        else:
            self.connection.shutdown(socket.SHUT_RDWR)
        self.close_connection = True

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except OSError:
            self.close_connection = True

    def serve(self):
        sent = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        fails = self.command == self.at
        if fails and self.how == "silent":
            # Nothing comes until git gives up, and closes its side.
            self.rfile.read(1)
        if fails and self.how in ("empty", "reset", "silent"):
            return self.end()
        if fails and self.how.isdigit():
            self.send_response(int(self.how))
            if self.how == "401":
                # source: RFC 9110, section 15.5.2: it says how to authenticate
                self.send_header("WWW-Authenticate", 'Basic realm="GitHub"')
            self.send_header("Content-Length", "0")
            return self.end_headers()
        path, _, query = self.path.partition("?")
        env = {**quiet(), "GIT_PROJECT_ROOT": self.folder, "GIT_HTTP_EXPORT_ALL": "1", "REMOTE_USER": "x"}
        env |= {"PATH_INFO": path, "QUERY_STRING": query, "REQUEST_METHOD": self.command}
        env |= {"CONTENT_TYPE": self.headers.get("Content-Type", ""), "CONTENT_LENGTH": str(len(sent))}
        env |= {"GIT_PROTOCOL": self.headers.get("Git-Protocol", "")}
        env |= {"HTTP_CONTENT_ENCODING": self.headers.get("Content-Encoding", "")}
        answer = subprocess.run(["git", "http-backend"], input=sent, env=env, capture_output=True).stdout
        head, _, body = answer.partition(b"\r\n\r\n")
        rows = dict(line.split(": ", 1) for line in head.decode().split("\r\n"))
        self.send_response(int(rows.pop("Status", "200").split()[0]))
        for name, value in {**rows, "Content-Length": len(body)}.items():
            self.send_header(name, str(value))
        self.end_headers()
        self.wfile.write(body[: len(body) // 2] if fails else body)
        if fails:
            self.wfile.flush()
            self.end()

    do_GET = do_POST = serve


class OverTls(ThreadingHTTPServer):
    """The same over TLS, or a server that closes the connection in the handshake: `hello` says whether before the first
    bytes of the client are read, or after."""

    daemon_threads = True
    hello = ""

    def __init__(self, address, handler, certificate, key):
        super().__init__(address, handler)
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(certificate, key)

    def get_request(self):
        taken, address = self.socket.accept()
        if self.hello:
            if self.hello == "after":
                taken.recv(65536)
            taken.shutdown(socket.SHUT_RDWR)
        # The thread of the connection does the handshake, at its first read.
        return self.context.wrap_socket(taken, server_side=True, do_handshake_on_connect=False), address


def certificate(folder):
    """A certificate for this machine that no authority signed, with its key: a client has to be given it."""
    paths = folder / "certificate", folder / "key"
    command = ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1"]
    command += ["-addext", "subjectAltName=IP:127.0.0.1", "-out", str(paths[0]), "-keyout", str(paths[1])]
    subprocess.run(command, capture_output=True, check=True)
    return paths


class WithAServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        cls.work = cls.folder / "work"
        git("init", "--quiet", "--initial-branch=main", str(cls.work))
        # Enough of what no compression makes small, for an answer that is cut in the middle of its objects.
        (cls.work / "file").write_bytes(os.urandom(200_000))
        git("-C", str(cls.work), "add", "file")
        git("-C", str(cls.work), "commit", "--quiet", "--message", "a commit")
        cls.commit = git("-C", str(cls.work), "rev-parse", "HEAD")
        git("clone", "--quiet", "--bare", str(cls.work), str(cls.folder / "o/r.git"))
        git("-C", str(cls.folder / "o/r.git"), "config", "http.receivepack", "true")
        cls.handler = type("Here", (Failing,), {"folder": str(cls.folder)})
        cls.server = cls.listen(ThreadingHTTPServer(("127.0.0.1", 0), cls.handler))

    @classmethod
    def listen(cls, server):
        """Its address, once it serves until the end of these tests."""
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def fails(self, at="", how=""):
        self.handler.at, self.handler.how = at, how

    def bare(self):
        folder = tempfile.mkdtemp(dir=self.folder)
        git("init", "--quiet", "--bare", folder)
        return folder
