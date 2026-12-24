"""
Unit tests for how the font build downloads (no network, no fontTools): python3 -I this_file.py.
fonts-build.test.ts runs them in the test suite.
"""

import importlib.util
import os
import pickle
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

sys.dont_write_bytecode = True
BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "scripts", "fonts", "build.py")
spec = importlib.util.spec_from_file_location("fonts_build", BUILD)
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


class Host(BaseHTTPRequestHandler):
    """Gives the answers of `answers` in turn, then the file."""

    answers = []
    asked = 0

    def do_GET(self):
        Host.asked += 1
        status, headers = Host.answers.pop(0) if Host.answers else (200, {})
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(b"a font" if status == 200 else b"no")

    def log_message(self, *_):
        pass


class Download(unittest.TestCase):
    def setUp(self):
        self.server = HTTPServer(("127.0.0.1", 0), Host)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/font.ttf"
        self.waits = []
        self.sleep = mock.patch("time.sleep", self.waits.append)
        self.sleep.start()

    def tearDown(self):
        self.sleep.stop()
        self.server.shutdown()
        self.server.server_close()

    def answer(self, *answers):
        Host.answers, Host.asked = list(answers), 0

    def test_a_busy_host_is_asked_again(self):
        self.answer((429, {}), (503, {}))
        self.assertEqual(b.fetch(self.url), b"a font")
        self.assertEqual(self.waits, [2, 4])

    def test_waits_what_the_host_asks_up_to_a_minute(self):
        self.answer((429, {"Retry-After": "7"}), (429, {"Retry-After": "3600"}))
        self.assertEqual(b.fetch(self.url), b"a font")
        self.assertEqual(self.waits, [7, 60])

    def test_a_missing_file_fails_at_once(self):
        self.answer((404, {}))
        with self.assertRaisesRegex(SystemExit, "font.ttf: HTTP 404"):
            b.fetch(self.url)
        self.assertEqual((Host.asked, self.waits), (1, []))

    def test_gives_up_after_five_with_an_error_a_worker_can_hand_back(self):
        self.answer(*[(429, {})] * 9)
        with self.assertRaises(SystemExit) as failed:
            b.fetch(self.url)
        self.assertEqual(Host.asked, 5)
        self.assertIn("HTTP 429", str(pickle.loads(pickle.dumps(failed.exception))))

    def test_a_dropped_connection_is_tried_again(self):
        self.answer()
        real, calls = b.urllib.request.urlopen, []

        def flaky(*args, **kwargs):
            calls.append(1)
            if len(calls) == 1:
                raise ConnectionResetError("reset")
            return real(*args, **kwargs)

        with mock.patch.object(b.urllib.request, "urlopen", flaky):
            self.assertEqual(b.fetch(self.url), b"a font")
        self.assertEqual(self.waits, [2])


if __name__ == "__main__":
    unittest.main()
