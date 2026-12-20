import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.production import database_url, public_host


class SettingsTests(unittest.TestCase):
    def test_required_https_settings(self):
        with patch.dict(os.environ, {"SB_HOST": "app.example.org:8443", "COOKIE_SECURE": "1",
                                    "ALLOW_ORG_SIGNUP": "0"}, clear=True):
            self.assertEqual(public_host(), "app.example.org:8443")
            for name, value in [("SB_HOST", ""), ("SB_HOST", "http://test"), ("SB_HOST", "app.invalid:99999"),
                                ("COOKIE_SECURE", "0"), ("ALLOW_ORG_SIGNUP", "1"),
                                ("CORS_ORIGINS", "*"), ("DATABASE_URL", "sqlite://")]:
                with self.subTest(name=name), patch.dict(os.environ, {name: value}):
                    with self.assertRaises((ValueError, RuntimeError)):
                        public_host()

    def test_reject_short_secrets_and_hide_password_in_url(self):
        with tempfile.TemporaryDirectory() as root:
            secret = Path(root) / "secret"
            with patch.dict(os.environ, DB_PASSWORD_FILE=str(secret)):
                secret.write_text("short")
                with self.assertRaises(RuntimeError):
                    database_url()
                secret.write_text("x" * 40)
                self.assertEqual(database_url().username, "skillbridge_app")
                self.assertNotIn(secret.read_text(), str(database_url()))
