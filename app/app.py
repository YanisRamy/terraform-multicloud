"""Demo web application, identical on the three clouds. It counts visits in PostgreSQL."""

import html
import json
import os
import socket
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CLOUD = os.environ.get("CLOUD", "local")
CONNECTIONS = 8  # per server: enough for this load, and far below the limits of the smallest databases
WAIT_FOR_CONNECTION = 2  # seconds. A full server refuses at once, instead of piling up requests


def database_password():
    """Read the password where the cloud keeps it."""
    source = os.environ.get("PASSWORD_SOURCE", "env")

    if source == "aws":
        import boto3

        client = boto3.client("secretsmanager", region_name=os.environ["AWS_REGION"])
        secret = client.get_secret_value(SecretId=os.environ["SECRET_ID"])
        return json.loads(secret["SecretString"])["password"]

    if source == "azure":
        # The managed identity of the VM gives a token for Key Vault.
        token = get_json(
            "http://169.254.169.254/metadata/identity/oauth2/token"
            "?api-version=2018-02-01&resource=https://vault.azure.net",
            {"Metadata": "true"},
        )["access_token"]
        return get_json(os.environ["SECRET_ID"] + "?api-version=7.4", {"Authorization": f"Bearer {token}"})["value"]

    return os.environ["DB_PASSWORD"]


def get_json(url, headers):
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=5) as response:
        return json.load(response)


class Busy(Exception):
    """Every connection is in use."""


class Database:
    """Reuses connections. Opening one costs a TLS handshake, an authentication and, before, a call to read the password:
    doing it for each request made the first version collapse at 30 requests per second."""

    def __init__(self, connect):
        self._connect = connect  # (password) => new connection
        self._password = None
        self._idle = []
        self._lock = threading.Lock()
        self._slots = threading.BoundedSemaphore(CONNECTIONS)
        self._ready = False

    def _open(self):
        with self._lock:
            if self._password is None:
                self._password = database_password()
            password = self._password
        connection = self._connect(password)
        connection.autocommit = True
        if not self._ready:
            with connection.cursor() as cursor:
                # Two servers may start together: the lock stops them from creating the table at the same time.
                cursor.execute("SELECT pg_advisory_lock(1)")
                cursor.execute("CREATE TABLE IF NOT EXISTS visits (id bigserial PRIMARY KEY, at timestamptz DEFAULT now())")
                cursor.execute("SELECT pg_advisory_unlock(1)")
            self._ready = True
        return connection

    def count_visit(self):
        if not self._slots.acquire(timeout=WAIT_FOR_CONNECTION):
            raise Busy()
        connection = None
        try:
            with self._lock:
                connection = self._idle.pop() if self._idle else None
            if connection is None:
                connection = self._open()
            with connection.cursor() as cursor:
                # One statement: no lock, no transaction to keep open. The visit number comes from the sequence.
                cursor.execute("INSERT INTO visits DEFAULT VALUES RETURNING id")
                visits = cursor.fetchone()[0]
            with self._lock:
                self._idle.append(connection)
            return visits
        except Exception:
            if connection is not None:
                connection.close()
            with self._lock:
                # Maybe the password changed (RDS rotates it): read it again for the next connection.
                self._password = None
            raise
        finally:
            self._slots.release()


def connect(password):
    import psycopg2

    return psycopg2.connect(
        host=os.environ["DB_HOST"],
        dbname=os.environ["DB_NAME"],
        user=os.environ["DB_USER"],
        password=password,
        sslmode="require",
        connect_timeout=5,
    )


database = Database(connect)


def count_visit():
    return database.count_visit()


def status():
    result = {"cloud": CLOUD, "server": socket.gethostname()}
    try:
        return 200, {**result, "database": "ok", "visits": count_visit()}
    except Busy:
        return 503, {**result, "database": "busy"}
    except Exception as error:  # the page must show the failure, whatever it is
        print(f"database error: {error!r}", flush=True)  # details stay in the log
        return 503, {**result, "database": "unreachable"}


PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>{cloud}</title><style>
body{{font:18px system-ui;background:#101828;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0}}
main{{background:#1d2939;border-radius:16px;padding:40px 56px}}h1{{margin:0 0 24px;font-size:40px}}
dl{{display:grid;grid-template-columns:auto auto;gap:12px 32px;margin:0}}dt{{color:#98a2b3}}dd{{margin:0}}
</style></head><body><main><h1>{cloud}</h1><dl>{rows}</dl></main></body></html>"""


def render(result):
    rows = "".join(f"<dt>{html.escape(k)}</dt><dd>{html.escape(str(v))}</dd>" for k, v in result.items() if k != "cloud")
    return PAGE.format(cloud=html.escape(result["cloud"]), rows=rows)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            # Does not query the database: a database failure must not remove every server from the load balancer.
            self.reply(200, "text/plain", "ok")
        elif self.path == "/status":
            code, result = status()
            self.reply(code, "application/json", json.dumps(result))
        elif self.path == "/":
            code, result = status()
            self.reply(code, "text/html; charset=utf-8", render(result))
        else:
            self.reply(404, "text/plain", "not found")

    def reply(self, code, content_type, body):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass  # one line per request would fill the disk under load


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128


if __name__ == "__main__":
    Server(("", 8080), Handler).serve_forever()
