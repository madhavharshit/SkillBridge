"""Run only against an isolated local TLS stack created by CI."""
import json
import os
import secrets
import ssl
import subprocess
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPCookieProcessor, HTTPSHandler, Request

host = os.environ["SB_HOST"]
assert host.startswith("localhost:") and host.split(":")[1].isdigit()
base = "https://" + host
ctx = ssl.create_default_context(cafile=str(Path(os.environ["SB_SECRETS"]) / "fullchain.pem"))
web = build_opener(HTTPSHandler(context=ctx), HTTPCookieProcessor(CookieJar()))
mobile = build_opener(HTTPSHandler(context=ctx))
dc = ["docker", "compose", "-f", "compose.production.yml", "exec", "-T", "api"]
org = "ci-" + secrets.token_hex(6)


def operator(action):
    password = secrets.token_urlsafe()
    subprocess.run([*dc, "python", "-m", "app.operator", action, org, "owner",
                    "--name", "CI", "--password-stdin"], input=(password + "\n").encode(), check=True)
    return dict(organization=org, username="owner", password=password)


def call(path, payload=None, status=200, client=web, **headers):
    defaults = {"X-SkillBridge": "web" if client is web else "mobile", "Content-Type": "application/json"}
    if client is web:
        defaults["Origin"] = base
    data = json.dumps(payload).encode() if payload is not None else None
    req = Request(base + path, data, {**defaults, **headers})
    try:
        response = client.open(req, timeout=15)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == status, (path, response.status)
        assert response.headers["Strict-Transport-Security"]
        assert response.headers["X-Content-Type-Options"] == "nosniff"
        assert response.headers["Referrer-Policy"] == "no-referrer"
        assert response.headers["X-Request-ID"]
        if path.startswith("/api/") and status == 200:
            assert "no-store" in response.headers["Cache-Control"]
        if path == "/api/auth/login" and status == 200 and client is web:
            cookie = response.headers["Set-Cookie"].lower()
            assert all(flag in cookie for flag in ("httponly", "secure", "samesite=strict"))
        if path in ("/", "/ar/"):
            assert "frame-ancestors 'none'" in response.headers["Content-Security-Policy"]
            assert b"SkillBridge" in response.read()
        elif status == 200:
            return json.load(response)


for route in ("/", "/ar/", "/api/ready"):
    call(route)
for route in ("/docs", "/openapi.json", "/.env"):
    call(route, status=404)
assert call("/api/auth/options")["organization_signup"] is False
call("/api/sources", status=401)
call("/api/sources", status=400, Host="wrong.invalid")
credentials = operator("create")
call("/api/auth/register", dict(credentials, name="Other", organization="other"), 403)
call("/api/auth/login", credentials, 403, Origin="https://invalid.example")
call("/api/auth/login", credentials, 403, **{"X-SkillBridge": ""})
assert "token" not in call("/api/auth/login", credentials)
assert call("/api/auth/me")["role"] == "admin"
assert call("/api/sources") == []
invite = call("/api/organization/invites", dict(username="student", role="trainee"))
account = dict(organization=org, username="student", password=secrets.token_urlsafe(), invite=invite["code"])
session = call("/api/auth/register", account, client=mobile)
bearer = {"Authorization": "Bearer " + session["token"]}
assert call("/api/training/procedures", client=mobile, **bearer) == []
call("/api/sources", status=403, client=mobile, **bearer)
call("/api/auth/logout", {}, client=mobile, **bearer)
call("/api/auth/me", status=401, client=mobile, **bearer)
new = operator("reset")
call("/api/auth/me", status=401)
call("/api/auth/login", credentials, 401)
assert call("/api/auth/login", new)["role"] == "admin"
call("/api/auth/logout", {})
call("/api/auth/me", status=401)
subprocess.run([*dc, "python", "-c", """
import os
from app.db import engine
assert os.getuid() != 0 and not os.path.exists('/run/secrets/db_password')
with engine.connect() as db:
    row = db.exec_driver_sql('''SELECT current_user, rolsuper,
        has_schema_privilege('public', 'CREATE'),
        has_table_privilege('review_events', 'DELETE'),
        has_table_privilege('review_events', 'UPDATE')
        FROM pg_roles WHERE rolname=current_user''').one()
    assert tuple(row) == ('skillbridge_app', False, False, False, False)
"""], check=True)
print("HTTPS, role boundaries, recovery, sign-out and database privileges passed.")
