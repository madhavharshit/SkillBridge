"""Strict production settings for the isolated Compose deployment."""
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from sqlalchemy import URL


def public_host():
    host = os.environ.get("SB_HOST", "")
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?", host):
        raise RuntimeError("Set SB_HOST to the HTTPS hostname, with optional port.")
    if urlsplit("https://" + host).port == 0:
        raise RuntimeError("Invalid public port.")
    if os.getenv("COOKIE_SECURE") != "1" or os.getenv("ALLOW_ORG_SIGNUP") != "0":
        raise RuntimeError("Production requires secure cookies and closed organization signup.")
    if os.getenv("CORS_ORIGINS") or os.getenv("DATABASE_URL"):
        raise RuntimeError("Production uses same-origin access and file-based database credentials.")
    return host


def database_url(owner=False):
    key = "DB_OWNER_PASSWORD_FILE" if owner else "DB_PASSWORD_FILE"
    password = Path(os.environ[key]).read_text().strip()
    if len(password) < 32 or any(c.isspace() for c in password):
        raise RuntimeError("Use a unique random database secret with at least 32 characters.")
    return URL.create("postgresql+psycopg", username="postgres" if owner else "skillbridge_app",
                      password=password, host="db", database="skillbridge")
