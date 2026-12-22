"""HTTP integration tests. Configure a disposable database before importing app modules."""
import os
import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from fastapi.testclient import TestClient

_TEMP = tempfile.TemporaryDirectory(prefix="skillbridge-accounts-")
os.environ["DATABASE_URL"] = f"sqlite:///{_TEMP.name}/test.db"
os.environ["STORAGE_DIR"] = f"{_TEMP.name}/storage"

from app.access import _attempts
from app.claim_legacy import claim
from app.db import SessionLocal, engine
from app.knowledge import knowledge_index
from app.main import app
from app.models import Invite, LoginSession, Source, Procedure
from app.tenancy import upgrade


class OrganizationTests(unittest.TestCase):
    def client(self):
        client = TestClient(app, headers={"X-SkillBridge": "web"})
        self.addCleanup(client.close)
        return client

    def setUp(self):
        self.assertTrue(engine.url.database.endswith("/test.db") and engine.dialect.name == "sqlite")
        _attempts.clear()
        knowledge_index.snapshots.clear()
        self.admin = self.client()
        self.slug = secrets.token_hex(8)
        self.credentials = dict(organization=self.slug, username="owner", password=secrets.token_urlsafe())
        self.created = self.admin.post("/api/auth/register", json=dict(name="Team", **self.credentials))
        self.assertEqual(self.created.status_code, 200)

    def invite(self, name, role="trainee"):
        code = self.admin.post("/api/organization/invites", json=dict(username=name, role=role)).json()["code"]
        return dict(self.credentials, username=name, invite=code)

    def join(self, name, role="trainee"):
        client = self.client()
        data = self.invite(name, role)
        response = client.post("/api/auth/register", json=dict(data, role="admin"))
        self.assertEqual(response.json()["role"], role)
        self.assertEqual(client.post("/api/auth/register", json=data).status_code, 400)
        return client, response.json()["id"]

    def test_uploads_are_bounded_and_invalid_content_is_cleaned_up(self):
        from app.config import UPLOAD_DIR
        before = set(UPLOAD_DIR.iterdir())
        guest = self.client()
        self.assertEqual(guest.post("/api/documents/upload").status_code, 401)
        learner, _ = self.join("reader")
        self.assertEqual(learner.post("/api/videos/upload").status_code, 403)
        for kind, name, data in [
            ("documents", "manual.pdf", b"not pdf"),
            ("documents", "manual.pdf", b"%PDF-1.7 broken"),
            ("videos", "demo.mp4", b"not media"),
            ("videos", "bad.mp3", b""),
            ("videos", "list.m3u8", b"playlist"),
        ]:
            result = self.admin.post(f"/api/{kind}/upload", files={"file": (name, data)})
            self.assertEqual(result.status_code, 400)
        self.assertEqual(self.admin.get("/api/sources").json(), [])
        self.assertEqual(set(UPLOAD_DIR.iterdir()), before)
        self.assertEqual(self.admin.get("/api/ready").json()["status"], "ready")
        with patch("app.main.TemporaryFile", side_effect=OSError("internal path")):
            resp = self.admin.get("/api/ready")
            self.assertEqual(resp.status_code, 503)
            self.assertNotIn("internal path", resp.text)

    def test_throttle_and_closed_signup(self):
        with patch.dict(os.environ, ALLOW_ORG_SIGNUP="0"):
            self.assertFalse(self.admin.get("/api/auth/options").json()["organization_signup"])
        with patch("app.access.matches", return_value=False):
            for _ in range(9):
                self.assertEqual(self.admin.post("/api/auth/login", json=self.credentials).status_code, 401)
            self.assertEqual(self.admin.post("/api/auth/login", json=self.credentials).status_code, 429)

    def test_sessions_and_passwords(self):
        guest = self.client()
        self.assertIn("HttpOnly", self.created.headers["set-cookie"])
        self.assertNotIn("token", self.created.json())
        for path in ("procedures", "sources", "training/progress", "training/procedures", "reviews", "organization"):
            self.assertEqual(guest.get("/api/" + path).status_code, 401)
        self.assertEqual(self.admin.get("/api/auth/me", headers={"X-Member": "-1"}).status_code, 401)
        bad = guest.post("/api/auth/login", json=dict(self.credentials, password="private"))
        self.assertEqual(bad.status_code, 422)
        self.assertNotIn("private", bad.text)
        self.assertEqual(guest.post("/api/auth/login", json=dict(self.credentials, password=secrets.token_urlsafe())).status_code, 401)
        self.assertEqual(guest.post("/api/auth/login", json=self.credentials, headers={"X-SkillBridge": ""}).status_code, 403)
        mobile = guest.post("/api/auth/login", json=self.credentials, headers={"X-SkillBridge": "mobile"})
        self.assertNotIn("set-cookie", mobile.headers)
        guest.headers["Authorization"] = "Bearer " + mobile.json()["token"]
        self.assertEqual(guest.get("/api/auth/me").json(), self.created.json())
        password = secrets.token_urlsafe()
        self.assertEqual(self.admin.post("/api/auth/password", json=dict(
            current=self.credentials["password"], password=password)).status_code, 200)
        self.assertEqual(guest.get("/api/auth/me").status_code, 401)
        self.assertEqual(self.admin.post("/api/auth/login", json=self.credentials).status_code, 401)
        credentials = dict(self.credentials, password=password)
        self.assertEqual(self.admin.post("/api/auth/login", json=credentials).status_code, 200)
        self.assertEqual(self.admin.post("/api/auth/logout").status_code, 200)
        self.assertEqual(self.admin.get("/api/auth/me").status_code, 401)
        self.admin.post("/api/auth/login", json=credentials)
        with SessionLocal() as db:
            db.query(LoginSession).filter_by(member_id=self.created.json()["id"]).update({"expires": 0})
            db.commit()
        self.assertEqual(self.admin.get("/api/auth/me").status_code, 401)

    def test_team_invites_and_revocation(self):
        team = "/api/organization"
        guest = self.client()
        self.assertEqual(self.admin.patch(team, json={"name": "Plant"}).json()["name"], "Plant")
        data = self.invite("operator")
        self.assertEqual(guest.post("/api/auth/register", json=dict(data, username="other")).status_code, 400)
        invite_id = self.admin.get(team).json()["invites"][0]["id"]
        self.admin.delete(f"{team}/invites/{invite_id}")
        self.assertEqual(guest.post("/api/auth/register", json=data).status_code, 400)
        data = self.invite("operator")
        with SessionLocal() as db:
            db.query(Invite).filter_by(username="operator").update({"expires": 0})
            db.commit()
        self.assertEqual(guest.post("/api/auth/register", json=data).status_code, 400)
        with patch.dict(os.environ, ALLOW_ORG_SIGNUP="0"):
            self.assertEqual(guest.post("/api/auth/register", json=self.credentials).status_code, 403)
            operator, uid = self.join("operator")
        self.assertEqual(operator.get(team).status_code, 403)
        self.assertEqual(operator.get("/api/sources").status_code, 403)
        self.assertEqual(operator.post("/api/procedures/1/review", json={"action": "approve"}).status_code, 403)
        path = team + "/members/"
        update = dict(active=True, role="expert")
        self.assertEqual(self.admin.patch(path + str(self.created.json()["id"]), json=update).status_code, 409)
        self.assertEqual(self.admin.patch(path + str(uid), json=update).status_code, 200)
        self.assertEqual(operator.get("/api/auth/me").status_code, 401)
        login = dict(self.credentials, username="operator")
        self.assertEqual(operator.post("/api/auth/login", json=login).json()["role"], "expert")
        self.assertEqual(operator.get("/api/sources").status_code, 200)
        self.assertEqual(operator.get(team).status_code, 403)
        self.admin.patch(path + str(uid), json=dict(update, active=False))
        self.assertEqual(operator.get("/api/sources").status_code, 401)
        self.assertEqual(operator.post("/api/auth/login", json=login).status_code, 401)

    def test_file_filter_page_selection_and_role_scoped_references(self):
        other = self.client()
        other.post("/api/auth/register", json=dict(self.credentials, organization=secrets.token_hex(8), name="Other"))
        trainee, _ = self.join("trainee")
        pdf = Path(__file__).resolve().parents[2] / "docs/demo/demo-work-instruction.pdf"
        with patch("app.knowledge.get_embedder") as embed:
            embed.return_value.encode.side_effect = lambda texts, **kw: np.ones((len(texts), 3), dtype="float32")
            ids = [self.admin.post("/api/documents/upload",
                   files={"file": ("demo.pdf", pdf.read_bytes())}).json()["source"]["id"] for _ in range(2)]
            sid = ids[-1]
            body = dict(question="What code is printed?", source_type="document", source_id=sid)
            with patch("app.ai.ollama", side_effect=[
                    '{"status":"answered","answer":"The code is SB-01.","citations":[1]}',
                    '{"verdict":"supported"}']):
                answer = self.admin.post("/api/ask", json=body).json()
            self.assertTrue(answer["grounded"])
            self.assertEqual({item["source_id"] for item in answer["sources"]}, {sid})
            self.assertEqual(answer["citations"], [answer["sources"][0]["chunk_id"]])
            link = f"/api/sources/{sid}/passages"
            query = dict(reference=answer["sources"][0]["reference"])
            self.assertIn("SB-01", self.admin.get(link, params=query).text)
            self.assertEqual(other.get(link, params=query).status_code, 404)
            self.assertEqual(trainee.get(link, params=query).status_code, 403)
            self.assertEqual(other.post("/api/ask", json=body).status_code, 404)
            for overrides, code in [({"source_type": "video"}, 404), ({"source_type": "unknown"}, 422),
                                    ({"question": "   "}, 422)]:
                self.assertEqual(self.admin.post("/api/ask", json={**body, **overrides}).status_code, code)
            path = f"/api/procedures/draft/{sid}"
            with patch("app.main.draft_procedure", side_effect=RuntimeError("should not draft")) as draft:
                for params in [{"first_page": 1}, {"first_page": 2, "last_page": 1},
                               {"first_page": 9, "last_page": 9}]:
                    self.assertEqual(self.admin.post(path, params=params).status_code, 422)
                draft.assert_not_called()
            with patch("app.ai.ollama", return_value=None):
                self.assertEqual(self.admin.post(path).status_code, 502)
            self.assertEqual(self.admin.get("/api/procedures").json(), [])

    def test_pdf_review_resume_and_isolation(self):
        other = self.client()
        other.post("/api/auth/register", json=dict(self.credentials, organization=secrets.token_hex(8), name="Other"))
        expert, uid = self.join("reviewer", "expert")
        learner, _ = self.join("learner")
        pdf = Path(__file__).resolve().parents[2] / "docs/demo/demo-work-instruction.pdf"
        with patch("app.knowledge.get_embedder") as embed, patch("app.main.grounded_answer") as answer:
            embed.return_value.encode.side_effect = lambda texts, **kw: np.ones((len(texts), 3), dtype="float32")
            answer.side_effect = lambda question, chunks, sources, **kw: sources
            ids = [c.post("/api/documents/upload", files={"file": ("demo.pdf", pdf.read_bytes())}).json()["source"]["id"]
                   for c in (expert, other)]
            for client, sid in zip((self.admin, other), ids):
                for kind in (None, "document"):
                    refs = client.post("/api/ask", json=dict(question="What is checked?", source_type=kind)).json()
                    self.assertEqual({ref["source_id"] for ref in refs}, {sid})
        path = f"/api/procedures/draft/{ids[0]}"
        self.assertEqual(other.post(path).status_code, 404)
        self.assertEqual(other.get(f"/api/sources/{ids[0]}/evidence-timeline").status_code, 404)
        self.assertEqual(other.patch(f"/api/organization/members/{uid}", json=dict(active=False, role="admin")).status_code, 404)
        with patch("app.main.draft_procedure", return_value=dict(title="Check", steps=[dict(instruction="Inspect the card.")])):
            draft = expert.post(path).json()
        pid = draft["id"]
        path = f"/api/procedures/{pid}"
        library = "/api/training/procedures"
        saves = "/api/training/progress"
        self.assertEqual(learner.get(library).json(), [])
        self.assertEqual(other.get(path).status_code, 404)
        self.assertEqual(other.post(path + "/review", json={"action": "approve"}).status_code, 404)
        reviewed = expert.post(path + "/review", json={"action": "approve"}).json()
        self.assertEqual(reviewed["status"], "approved")
        self.assertEqual(other.get(library).json(), [])
        self.assertEqual(other.get("/api/reviews").json(), [])
        event = self.admin.get("/api/reviews").json()[0]
        self.assertEqual((event["reviewer"], event["action"], event["procedure"]["title"]), ("reviewer", "approve", "Check"))
        data = dict(procedure_id=pid, trainee_name="owner", completed_steps=1, reviewed_indices=[0],
                    expected_updated_at=reviewed["updated_at"])
        self.assertEqual(other.post(saves, json=data).status_code, 404)
        self.assertEqual(learner.post(saves, json=dict(data, reviewed_indices=[1])).status_code, 422)
        self.assertEqual(learner.post(saves, json=dict(data, quiz_score=100)).status_code, 422)
        self.assertEqual(learner.post(saves, json=data).json()["trainee_name"], "learner")
        self.assertEqual(learner.get(library).json()[0]["checkpoint"]["reviewed"], [0])
        self.assertIsNone(expert.get(library).json()[0]["checkpoint"])
        self.assertEqual(other.get(saves).json(), [])
        self.assertEqual(expert.get(saves + "?mine=true").json(), [])
        expert.post(saves, json=data)
        self.assertEqual(len(self.admin.get(saves).json()), 2)
        self.assertEqual(len(learner.get(saves + "?mine=false").json()), 1)
        expert.put(path, json=dict(title="Revised", steps=reviewed["steps"]))
        expert.post(path + "/review", json={"action": "approve"})
        self.assertIsNone(learner.get(library).json()[0]["checkpoint"])
        self.assertEqual(self.admin.get("/api/reviews").json()[-1]["procedure"]["title"], "Check")

    def test_legacy_records_stay_private_until_operator_assignment(self):
        upgrade(engine)
        with SessionLocal() as db:
            source = Source(filename="private.mp4", source_type="video", file_path="unused")
            proc = Procedure(title="Private")
            db.add_all([source, proc])
            db.commit()
            revision = proc.updated_at
            claim(db, self.slug)
            db.rollback()
            self.assertEqual(self.admin.get("/api/sources").json(), [])
            self.assertEqual(self.admin.get("/api/procedures").json(), [])
            claim(db, self.slug)
            db.commit()
            self.assertEqual(proc.updated_at, revision)
            self.assertIn(source.id, [s["id"] for s in self.admin.get("/api/sources").json()])

    def test_staff_capture_and_review_a_decision_without_creating_a_procedure(self):
        from app.models import (Member, KnowledgeChunk, VideoFrame, VideoCandidate,
                                VideoPipelineRun, VideoActionWindow)
        from app.video_sop import assemble_transcript_sop_evidence
        expert, expert_id = self.join("specialist", "expert")
        trainee, _ = self.join("worker")
        outsider = self.client()
        outsider.post("/api/auth/register", json=dict(self.credentials, name="Other", organization=secrets.token_hex(6)))
        with SessionLocal() as db:
            org = db.info["org_id"] = db.get(Member, expert_id).org_id
            a, b = [Source(filename="same.mp4", source_type="video", file_path="/unused") for _ in range(2)]
            db.add_all([a, b])
            db.flush()
            segment = KnowledgeChunk(source_id=a.id, source_ref="same.mp4 · 00:02",
                                     start_seconds=2, end_seconds=5, text="Check the label.")
            run = VideoPipelineRun(source_id=a.id, input_sha256="a"*64, config_sha256="b"*64,
                                   strategy_version="test")
            frame = VideoFrame(source_id=a.id, frame_number=1, frame_path="/unused", timestamp_seconds=2.75)
            db.add_all([run, frame, segment])
            db.flush()
            window = VideoActionWindow(source_id=a.id, run_id=run.id, timestamp_start=1, timestamp_end=4)
            db.add_all([window, VideoCandidate(source_id=a.id, run_id=run.id, frame_id=frame.id, timestamp_seconds=2.7)])
            db.commit()
            sid, other, rid, fid, wid, cid = a.id, b.id, run.id, frame.id, window.id, segment.id
            before = assemble_transcript_sop_evidence(db, a)["evidence_sha256"]

        base = f"/api/sources/{sid}/decision-notes"
        fields = dict(observed_cue="印刷が薄い", decision="確認します")
        body = dict(fields, kind="frame", evidence_id=fid, run_id=rid)
        for client, expected in [(trainee, 403), (self.client(), 401), (outsider, 404)]:
            self.assertEqual(client.get(base).status_code, expected)
            self.assertEqual(client.post(base, json=body).status_code, expected)
        self.assertEqual(expert.post(base, json=dict(body, decision="  ")).status_code, 422)
        self.assertEqual(expert.post(base, json=dict(body, timestamp_seconds=1)).status_code, 422)
        foreign = f"/api/sources/{other}/decision-notes"
        self.assertEqual(expert.post(foreign, json=body).status_code, 409)
        speech = dict(fields, kind="transcript", evidence_id=cid)
        self.assertEqual(expert.post(foreign, json=speech).status_code, 422)
        self.assertEqual(expert.post(base, json=speech).json()["timestamp_seconds"], 2)
        self.assertEqual(expert.post(base, json=dict(body, kind="window", evidence_id=wid)).json()["timestamp_seconds"], 1)
        saved = expert.post(base, json=body)
        self.assertEqual(saved.status_code, 201)
        note = saved.json()
        self.assertEqual(note["timestamp_seconds"], 2.75)
        self.assertEqual(note["history"][0]["member_id"], expert_id)
        self.assertEqual(note["history"][0]["run_id"], rid)
        path = base + "/" + str(note["id"])
        review = dict(operation="review", version=1)
        self.assertEqual(outsider.put(path, json=review).status_code, 404)
        self.assertEqual(self.admin.put(path, json=review).json()["status"], "expert_reviewed")
        self.assertEqual(expert.put(path, json=review).status_code, 409)
        self.assertEqual(expert.put("/api/decision-knowledge/" + str(note["id"]), json=fields).status_code, 409)
        revised = expert.put(path, json=dict(operation="edit", version=2, text=dict(fields, decision="再確認"))).json()
        self.assertEqual(revised["history"][-1]["previous"]["decision"], fields["decision"])
        self.assertEqual(revised["status"], "expert_unverified")
        with SessionLocal() as db:
            db.info["org_id"] = org
            db.add(VideoPipelineRun(source_id=sid, input_sha256="a"*64, config_sha256="b"*64,
                                    strategy_version="test"))
            db.commit()
            self.assertEqual(before, assemble_transcript_sop_evidence(db, db.get(Source, sid))["evidence_sha256"])
        self.assertEqual(expert.post(base, json=body).status_code, 409)
        self.assertEqual(len(expert.get(base).json()), 3)
        self.assertEqual(expert.get(foreign).json(), [])
        self.assertEqual(self.admin.get("/api/procedures").json(), [])
        self.assertEqual(trainee.get("/api/training/procedures").json(), [])

    def test_silent_video_playback_ranges_and_playhead_bounds(self):
        import subprocess
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "clip.mp4"
            subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                            "color=c=blue:s=120x90:r=5:d=2", "-c:v", "mpeg4", str(path)], check=True)
            with patch("app.main.transcribe_video") as transcribe:
                upload = self.admin.post("/api/videos/upload", files={"file": (path.name, path.read_bytes())}).json()
            transcribe.assert_not_called()
            self.assertEqual(upload["transcription"]["status"], "no_audio")
            sid = upload["source"]["id"]
            base = f"/api/sources/{sid}"
            data = self.admin.get(base + "/recording", headers={"Range": "bytes=2-11"})
            self.assertEqual(data.status_code, 206)
            self.assertEqual(data.content, path.read_bytes()[2:12])
            self.assertEqual(data.headers["content-type"], "video/mp4")
            self.assertIn("no-store", data.headers["cache-control"])
            self.assertEqual(self.client().get(base + "/recording").status_code, 401)
            self.assertEqual(self.join("learner")[0].get(base + "/recording").status_code, 403)
            note = dict(kind="recording", timestamp_seconds=0.8, observed_cue="Blue screen", decision="Skip")
            self.assertEqual(self.admin.post(base + "/decision-notes", json=note).status_code, 201)
            for stamp in (-1, 12):
                self.assertEqual(self.admin.post(base + "/decision-notes",
                                 json=dict(note, timestamp_seconds=stamp)).status_code, 422)
            self.assertEqual(self.admin.post(f"/api/procedures/draft/{sid}").status_code, 422)
