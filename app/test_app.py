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


if __name__ == "__main__":
    unittest.main()
