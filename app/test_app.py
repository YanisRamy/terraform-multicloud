import json
import os
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

import app


class AppTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def get(self, path):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.server.server_port}{path}") as response:
                return response.status, response.read().decode()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, error.read().decode()

    def test_status_counts_the_visit(self):
        with mock.patch.object(app, "count_visit", return_value=7):
            code, body = self.get("/status")
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["visits"], 7)

    def test_database_failure_gives_503_without_details(self):
        with mock.patch.object(app, "count_visit", side_effect=RuntimeError("password=secret")):
            code, body = self.get("/status")
        self.assertEqual(code, 503)
        self.assertNotIn("secret", body)

    def test_health_does_not_depend_on_the_database(self):
        with mock.patch.object(app, "count_visit", side_effect=RuntimeError):
            self.assertEqual(self.get("/health"), (200, "ok"))

    def test_page_escapes_values(self):
        self.assertNotIn("<script>", app.render({"cloud": "<script>", "server": "<script>"}))

    def test_unknown_path(self):
        self.assertEqual(self.get("/admin")[0], 404)

    def test_azure_password_uses_the_managed_identity(self):
        env = {"PASSWORD_SOURCE": "azure", "SECRET_ID": "https://vault/secrets/db"}
        with mock.patch.dict(os.environ, env), mock.patch.object(
            app, "get_json", side_effect=[{"access_token": "t"}, {"value": "pw"}]
        ) as get_json:
            self.assertEqual(app.database_password(), "pw")
        self.assertEqual(get_json.call_args.args[1], {"Authorization": "Bearer t"})



class FakeConnection:
    def __init__(self, database):
        self.database, self.closed, self.autocommit = database, False, False

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql):
        if self.database.broken:
            raise RuntimeError("connection lost")
        self.database.statements.append(sql)

    def fetchone(self):
        self.database.next_id += 1
        return (self.database.next_id,)

    def close(self):
        self.closed = True


class FakeDatabase:
    def __init__(self):
        self.statements, self.next_id, self.broken, self.connections = [], 0, False, []

    def connect(self, password):
        connection = FakeConnection(self)
        self.connections.append((password, connection))
        return connection


class DatabaseTest(unittest.TestCase):
    def setUp(self):
        self.fake = FakeDatabase()
        self.passwords = iter(["first", "second"])
        patcher = mock.patch.object(app, "database_password", side_effect=lambda: next(self.passwords))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.db = app.Database(self.fake.connect)

    def test_reuses_the_connection_and_the_password(self):
        self.assertEqual([self.db.count_visit() for _ in range(5)], [1, 2, 3, 4, 5])
        self.assertEqual(len(self.fake.connections), 1)
        self.assertEqual(self.fake.statements.count("CREATE TABLE IF NOT EXISTS visits (id bigserial PRIMARY KEY, at timestamptz DEFAULT now())"), 1)

    def test_a_broken_connection_is_replaced_with_a_fresh_password(self):
        self.db.count_visit()
        self.fake.broken = True
        with self.assertRaises(RuntimeError):
            self.db.count_visit()
        self.assertTrue(self.fake.connections[0][1].closed)
        self.fake.broken = False
        self.db.count_visit()
        self.assertEqual([password for password, _ in self.fake.connections], ["first", "second"])

    def test_a_full_server_refuses_at_once(self):
        with mock.patch.object(app, "WAIT_FOR_CONNECTION", 0.05):
            for _ in range(app.CONNECTIONS):
                self.db._slots.acquire()
            with self.assertRaises(app.Busy):
                self.db.count_visit()

    def test_a_busy_server_answers_503(self):
        with mock.patch.object(app, "count_visit", side_effect=app.Busy):
            code, result = app.status()
        self.assertEqual((code, result["database"]), (503, "busy"))


if __name__ == "__main__":
    unittest.main()
