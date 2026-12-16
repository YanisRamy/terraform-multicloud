"""Demo web application, identical on the three clouds. It counts visits in PostgreSQL."""

import html
import json
import os
import socket
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CLOUD = os.environ.get("CLOUD", "local")


def database_password():
    """Read the password where the cloud keeps it. Nothing is cached: a rotation needs no restart."""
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


def count_visit():
    import psycopg2

    connection = psycopg2.connect(
        host=os.environ["DB_HOST"],
        dbname=os.environ["DB_NAME"],
        user=os.environ["DB_USER"],
        password=database_password(),
        sslmode="require",
        connect_timeout=5,
    )
    try:
        with connection, connection.cursor() as cursor:
            # Two servers may start together: the lock stops them from creating the table at the same time.
            cursor.execute("SELECT pg_advisory_xact_lock(1)")
            cursor.execute("CREATE TABLE IF NOT EXISTS visits (id bigserial PRIMARY KEY, at timestamptz DEFAULT now())")
            cursor.execute("INSERT INTO visits DEFAULT VALUES")
            cursor.execute("SELECT count(*) FROM visits")
            return cursor.fetchone()[0]
    finally:
        connection.close()


def status():
    result = {"cloud": CLOUD, "server": socket.gethostname()}
    try:
        return 200, {**result, "database": "ok", "visits": count_visit()}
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


if __name__ == "__main__":
    ThreadingHTTPServer(("", 8080), Handler).serve_forever()
