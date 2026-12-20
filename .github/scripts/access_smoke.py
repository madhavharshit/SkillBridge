"""Exercise the browser cookie and mobile bearer contracts on a fresh CI stack."""
import json
import secrets
from http.cookiejar import CookieJar
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener

browser = build_opener(HTTPCookieProcessor(CookieJar()))
mobile = build_opener()
base = "http://localhost:8080/api"


def call(client, route, payload=None, status=200, token=None):
    headers = {"X-SkillBridge": "web" if client is browser else "mobile", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(payload).encode() if payload is not None else None
    try:
        response = client.open(Request(base + route, data, headers), timeout=10)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == status, (route, response.status)
        return json.load(response)


call(browser, "/sources", status=401)
org = secrets.token_hex(8)
admin = call(browser, "/auth/register", dict(organization=org, name="CI", username="admin", password=secrets.token_urlsafe()))
assert admin["role"] == "admin" and "token" not in admin
assert call(browser, "/sources") == []
invite = call(browser, "/organization/invites", dict(username="learner", role="trainee"))
credentials = dict(organization=org, username="learner", password=secrets.token_urlsafe())
joined = call(mobile, "/auth/register", dict(credentials, invite=invite["code"]))
assert joined["role"] == "trainee"
call(mobile, "/auth/logout", {}, token=joined["token"])
token = call(mobile, "/auth/login", credentials)["token"]
assert call(mobile, "/training/procedures", token=token) == []
call(mobile, "/organization", token=token, status=403)
call(mobile, "/sources", token=token, status=403)
call(mobile, "/auth/logout", {}, token=token)
call(mobile, "/auth/me", token=token, status=401)
call(browser, "/auth/logout", {})
call(browser, "/auth/me", status=401)
