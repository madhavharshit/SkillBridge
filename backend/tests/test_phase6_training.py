"""Phase 6 integration tests: procedure quizzes, server grading, certificates, AR config, and isolation."""
import json
import os
import secrets
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

_TEMP = tempfile.TemporaryDirectory(prefix="skillbridge-phase6-")
os.environ["DATABASE_URL"] = f"sqlite:///{_TEMP.name}/test.db"
os.environ["STORAGE_DIR"] = f"{_TEMP.name}/storage"

from app.access import _attempts
from app.db import SessionLocal, engine
from app.knowledge import knowledge_index
from app.main import app
from app.models import Member, Procedure
from app.tenancy import upgrade


class Phase6TrainingTests(unittest.TestCase):
    def client(self, header="web"):
        client = TestClient(app, headers={"X-SkillBridge": header})
        self.addCleanup(client.close)
        return client

    def setUp(self):
        self.assertTrue(engine.url.database.endswith("/test.db") and engine.dialect.name == "sqlite")
        upgrade(engine)
        _attempts.clear()
        knowledge_index.snapshots.clear()
        self.admin = self.client()
        self.slug = secrets.token_hex(8)
        self.credentials = dict(organization=self.slug, username="owner", password=secrets.token_urlsafe())
        resp = self.admin.post("/api/auth/register", json=dict(name="North Plant", **self.credentials))
        self.assertEqual(resp.status_code, 200)
        self.admin_id = resp.json()["id"]

    def join(self, username, role="trainee", header="web"):
        code = self.admin.post("/api/organization/invites", json=dict(username=username, role=role)).json()["code"]
        client = self.client(header=header)
        resp = client.post(
            "/api/auth/register",
            json=dict(self.credentials, username=username, invite=code),
        )
        self.assertEqual(resp.status_code, 200)
        if header == "mobile":
            client.headers["Authorization"] = "Bearer " + resp.json()["token"]
        return client, resp.json()["id"]

    def create_procedure(self, title="Drill Press Check", steps=None, approve=True):
        steps = steps or [
            {"instruction": "Confirm emergency stop button is disengaged and area is clear.", "source_ref": "manual.pdf · page 1"},
            {"instruction": "Set spindle speed to 800 rpm and verify guard interlock.", "source_ref": "manual.pdf · page 2"},
        ]
        with SessionLocal() as db:
            org_id = db.get(Member, self.admin_id).org_id
            db.info["org_id"] = org_id
            proc = Procedure(
                title=title,
                description="Standard pre-operation drill press check.",
                tools_json=json.dumps(["Safety glasses", "Chuck key"]),
                warnings_json=json.dumps(["Wear eye protection at all times."]),
                steps_json=json.dumps(steps),
                status="draft",
            )
            db.add(proc)
            db.commit()
            db.refresh(proc)
            pid = proc.id
        if approve:
            approved = self.admin.post(f"/api/procedures/{pid}/review", json={"action": "approve"})
            self.assertEqual(approved.status_code, 200)
            return approved.json()
        return self.admin.get(f"/api/procedures/{pid}").json()

    def sample_quiz_payload(self, revision=None, pass_score=80):
        return {
            "expected_updated_at": revision,
            "pass_score": pass_score,
            "language": "en",
            "questions": [
                {
                    "id": "q1",
                    "prompt": "What must be checked before starting the drill press?",
                    "options": [
                        {"id": "a", "text": "Emergency stop is disengaged and area is clear"},
                        {"id": "b", "text": "Remove the safety guard"},
                        {"id": "c", "text": "Skip the pre-check"},
                    ],
                    "correct_option_id": "a",
                    "explanation": "Step 1 requires checking the emergency stop and clearing the area.",
                    "concept": "Pre-start safety check",
                    "step_index": 0,
                    "source_ref": "manual.pdf · page 1",
                },
                {
                    "id": "q2",
                    "prompt": "What spindle speed is specified in Step 2?",
                    "options": [
                        {"id": "a", "text": "400 rpm"},
                        {"id": "b", "text": "800 rpm"},
                        {"id": "c", "text": "2400 rpm"},
                    ],
                    "correct_option_id": "b",
                    "explanation": "Step 2 specifies 800 rpm and guard interlock verification.",
                    "concept": "Spindle speed setting",
                    "step_index": 1,
                    "source_ref": "manual.pdf · page 2",
                },
            ],
        }

    def test_procedure_quiz_authoring_server_grading_practice_and_anti_tamper(self):
        expert, _ = self.join("expert1", role="expert")
        trainee_web, _ = self.join("worker1", role="trainee", header="web")
        # Same user on mobile to test cross-device resume
        trainee_mob = self.client(header="mobile")
        mob_login = trainee_mob.post(
            "/api/auth/login",
            json=dict(self.credentials, username="worker1"),
        )
        self.assertEqual(mob_login.status_code, 200)
        trainee_mob.headers["Authorization"] = "Bearer " + mob_login.json()["token"]

        proc = self.create_procedure(approve=True)
        pid = proc["id"]
        rev = proc["updated_at"]

        # Trainees cannot author or inspect staff quiz endpoints.
        self.assertEqual(trainee_web.get(f"/api/procedures/{pid}/quiz").status_code, 403)
        self.assertEqual(trainee_web.put(f"/api/procedures/{pid}/quiz", json=self.sample_quiz_payload(rev)).status_code, 403)

        # Invalid step_index rejected.
        bad_payload = self.sample_quiz_payload(rev)
        bad_payload["questions"][0]["step_index"] = 99
        self.assertEqual(expert.put(f"/api/procedures/{pid}/quiz", json=bad_payload).status_code, 422)

        # Save draft quiz and verify it is NOT yet active for learners.
        saved_draft = expert.put(f"/api/procedures/{pid}/quiz", json=self.sample_quiz_payload(rev, pass_score=100))
        self.assertEqual(saved_draft.status_code, 200)
        self.assertEqual(saved_draft.json()["status"], "draft")
        lib_before = trainee_web.get("/api/training/procedures").json()
        self.assertEqual(lib_before[0]["assessment"]["mode"], "legacy")

        # Approve quiz and confirm audit log records approve_quiz.
        approved_quiz = expert.post(f"/api/procedures/{pid}/quiz/approve", json={"expected_updated_at": rev})
        self.assertEqual(approved_quiz.status_code, 200)
        self.assertEqual(approved_quiz.json()["status"], "approved")
        quiz_id = approved_quiz.json()["id"]
        reviews = self.admin.get("/api/reviews").json()
        self.assertTrue(any(r["action"] == "approve_quiz" and r["procedure_id"] == pid for r in reviews))

        # Learner payload MUST strip correct_option_id completely.
        lib = trainee_web.get("/api/training/procedures").json()
        assessment = lib[0]["assessment"]
        self.assertEqual(assessment["mode"], "procedure")
        self.assertEqual(assessment["quiz_id"], quiz_id)
        self.assertEqual(assessment["pass_score"], 100)
        for q in assessment["questions"]:
            self.assertNotIn("correct_option_id", q)

        # Submit one right, one wrong -> score 50%, failed, missed concept points to step_index 1.
        wrong = trainee_web.post(
            f"/api/training/procedures/{pid}/quiz/submit",
            json={"expected_updated_at": rev, "answers": {"q1": "a", "q2": "c"}},
        )
        self.assertEqual(wrong.status_code, 200)
        wdata = wrong.json()
        self.assertEqual(wdata["score"], 50)
        self.assertFalse(wdata["passed"])
        self.assertEqual(len(wdata["missed_concepts"]), 1)
        self.assertEqual(wdata["missed_concepts"][0]["step_index"], 1)
        self.assertEqual(wdata["recommended_steps"], [1])
        for r in wdata["results"]:
            self.assertNotIn("correct_option_id", r)

        # Tampered score (claiming 100 on a 50% attempt) MUST be rejected with 422.
        tampered = trainee_web.post(
            "/api/training/progress",
            json={
                "procedure_id": pid,
                "expected_updated_at": rev,
                "reviewed_indices": [0, 1],
                "step_index": 1,
                "completed_steps": 2,
                "total_steps": 2,
                "attempt_id": wdata["attempt_id"],
                "quiz_score": 100,
                "completed": True,
            },
        )
        self.assertEqual(tampered.status_code, 422)

        # Save partial progress on web with client_save_id -> idempotent retry returns same ID.
        save_key = "save-web-001"
        partial_body = {
            "procedure_id": pid,
            "expected_updated_at": rev,
            "reviewed_indices": [0],
            "step_index": 1,
            "completed_steps": 1,
            "total_steps": 2,
            "attempt_id": wdata["attempt_id"],
            "completed": False,
            "client_save_id": save_key,
        }
        first_save = trainee_web.post("/api/training/progress", json=partial_body)
        self.assertEqual(first_save.status_code, 200)
        self.assertFalse(first_save.json()["replayed"])
        self.assertEqual(first_save.json()["quiz_score"], 50)
        self.assertIsNone(first_save.json()["certificate"])

        replay_save = trainee_web.post("/api/training/progress", json=partial_body)
        self.assertEqual(replay_save.status_code, 200)
        self.assertTrue(replay_save.json()["replayed"])
        self.assertEqual(replay_save.json()["id"], first_save.json()["id"])

        # Cross-device resume: mobile sees web checkpoint (step 1, reviewed [0], quiz_answers).
        mob_lib = trainee_mob.get("/api/training/procedures").json()
        cp = mob_lib[0]["checkpoint"]
        self.assertEqual(cp["step"], 1)
        self.assertEqual(cp["reviewed"], [0])
        self.assertEqual(cp["quiz_answers"], {"q1": "a", "q2": "c"})

        # Retake and pass on mobile, then complete training -> certificate issued!
        passed = trainee_mob.post(
            f"/api/training/procedures/{pid}/quiz/submit",
            json={"expected_updated_at": rev, "answers": {"q1": "a", "q2": "b"}},
        )
        self.assertEqual(passed.status_code, 200)
        pdata = passed.json()
        self.assertEqual(pdata["score"], 100)
        self.assertTrue(pdata["passed"])
        self.assertEqual(pdata["missed_concepts"], [])

        completed = trainee_mob.post(
            "/api/training/progress",
            json={
                "procedure_id": pid,
                "expected_updated_at": rev,
                "reviewed_indices": [0, 1],
                "step_index": 1,
                "completed_steps": 2,
                "total_steps": 2,
                "attempt_id": pdata["attempt_id"],
                "completed": True,
                "client_save_id": "save-mob-002",
            },
        )
        self.assertEqual(completed.status_code, 200)
        cdata = completed.json()
        self.assertTrue(cdata["completed"])
        self.assertEqual(cdata["quiz_score"], 100)
        self.assertIsNotNone(cdata["certificate"])
        cert = cdata["certificate"]
        self.assertTrue(cert["certificate_code"].startswith("SB-CERT-"))
        self.assertEqual(cert["effective_status"], "active")
        self.assertTrue(cert["revision_current"])
        self.assertIn("does not certify physical performance", cert["disclaimer"])

    def test_ai_quiz_draft_validation_and_human_review_gate(self):
        proc = self.create_procedure(approve=False)
        pid = proc["id"]
        rev = proc["updated_at"]

        # Fabricated measurement (999 bar) must be rejected by deterministic unsupported_details check.
        fabricated = json.dumps({
            "questions": [{
                "prompt": "What pressure must be applied?",
                "options": ["999 bar", "10 bar", "0 bar"],
                "correct_index": 0,
                "explanation": "Set 999 bar.",
                "concept": "Pressure",
                "step_number": 1,
            }]
        })
        with patch("app.training.ollama", return_value=fabricated):
            bad = self.admin.post(f"/api/procedures/{pid}/quiz/draft", json={"expected_updated_at": rev, "language": "en", "question_count": 1})
            self.assertEqual(bad.status_code, 422)

        # Grounded Japanese AI draft succeeds, stays draft (ai_generated=True), and binds upon SOP approval.
        grounded_ja = json.dumps({
            "questions": [{
                "prompt": "ステップ2で指定されている回転数はいくつですか？",
                "options": ["800 rpm", "400 rpm", "1200 rpm"],
                "correct_index": 0,
                "explanation": "ステップ2で800 rpmを確認します。",
                "concept": "回転数の設定",
                "step_number": 2,
            }]
        })
        with patch("app.training.ollama", return_value=grounded_ja):
            drafted = self.admin.post(f"/api/procedures/{pid}/quiz/draft", json={"expected_updated_at": rev, "language": "ja", "question_count": 1})
        self.assertEqual(drafted.status_code, 200)
        self.assertEqual(drafted.json()["status"], "draft")
        self.assertTrue(drafted.json()["ai_generated"])
        self.assertEqual(drafted.json()["language"], "ja")

        # Staff explicitly approves the quiz while SOP is still draft, then approves the SOP.
        self.assertEqual(self.admin.post(f"/api/procedures/{pid}/quiz/approve", json={"expected_updated_at": rev}).status_code, 200)
        approved_proc = self.admin.post(f"/api/procedures/{pid}/review", json={"action": "approve", "expected_updated_at": rev}).json()
        self.assertEqual(approved_proc["status"], "approved")

        # The pre-approved quiz is now bound to the published SOP revision!
        learner, _ = self.join("ja-learner")
        lib = learner.get("/api/training/procedures").json()
        self.assertEqual(lib[0]["assessment"]["mode"], "procedure")
        self.assertEqual(lib[0]["assessment"]["language"], "ja")

    def test_revision_supersession_certificates_revocation_and_org_isolation(self):
        expert, _ = self.join("rev-expert", role="expert")
        learner1, _ = self.join("learner1", role="trainee")
        learner2, _ = self.join("learner2", role="trainee")

        # Second organization
        other_admin = self.client()
        other_slug = secrets.token_hex(8)
        other_admin.post("/api/auth/register", json=dict(organization=other_slug, name="Other Plant", username="boss", password=secrets.token_urlsafe()))

        proc = self.create_procedure(approve=True)
        pid = proc["id"]
        rev1 = proc["updated_at"]

        # Complete on legacy quiz -> issues certificate for rev1.
        comp1 = learner1.post(
            "/api/training/progress",
            json={
                "procedure_id": pid,
                "expected_updated_at": rev1,
                "reviewed_indices": [0, 1],
                "step_index": 1,
                "completed_steps": 2,
                "total_steps": 2,
                "answer": "escalate",
                "quiz_score": 100,
                "completed": True,
            },
        )
        self.assertEqual(comp1.status_code, 200)
        code1 = comp1.json()["certificate"]["certificate_code"]

        # Privacy & isolation: anonymous 401, other org 404, learner2 404, learner1 & expert 200.
        self.assertEqual(self.client().get(f"/api/training/certificates/{code1}").status_code, 401)
        self.assertEqual(other_admin.get(f"/api/training/certificates/{code1}").status_code, 404)
        self.assertEqual(other_admin.get("/api/training/certificates").json(), [])
        self.assertEqual(learner2.get(f"/api/training/certificates/{code1}").status_code, 404)
        self.assertEqual(learner1.get(f"/api/training/certificates/{code1}").status_code, 200)
        self.assertEqual(expert.get(f"/api/training/certificates/{code1}").status_code, 200)

        # Edit and re-approve SOP -> rev1 certificate becomes superseded & retraining is flagged!
        edited = expert.put(
            f"/api/procedures/{pid}",
            json={
                "expected_updated_at": rev1,
                "title": "Drill Press Check Rev 2",
                "description": proc["description"],
                "tools": proc["tools"],
                "warnings": proc["warnings"],
                "steps": proc["steps"],
                "ar_config": {
                    "target_name": "Station B Guard",
                    "target_file": "DrillMachine.mind",
                    "placement_hint": "Scan upper guard panel",
                    "fallback_note": "Use step card if dark",
                },
            },
        )
        self.assertEqual(edited.status_code, 200)
        self.assertEqual(edited.json()["ar_config"]["target_name"], "Station B Guard")
        rev2_proc = expert.post(f"/api/procedures/{pid}/review", json={"action": "approve", "expected_updated_at": edited.json()["updated_at"]}).json()
        self.assertEqual(rev2_proc["status"], "approved")

        # Stale rev1 submission fails with 409.
        stale = learner1.post(
            f"/api/training/procedures/{pid}/quiz/submit",
            json={"expected_updated_at": rev1, "answers": {"legacy_escalation": "escalate"}},
        )
        self.assertEqual(stale.status_code, 409)

        # Certificate 1 now shows superseded & needs retraining on dashboard and library.
        cert1_after = learner1.get(f"/api/training/certificates/{code1}").json()
        self.assertFalse(cert1_after["revision_current"])
        self.assertEqual(cert1_after["effective_status"], "superseded")
        lib_after = learner1.get("/api/training/procedures").json()
        self.assertTrue(lib_after[0]["completion"]["needs_retraining"])
        self.assertFalse(lib_after[0]["completion"]["completed_current_revision"])
        self.assertEqual(lib_after[0]["ar_config"]["target_name"], "Station B Guard")

        dash_staff = self.admin.get("/api/training/dashboard").json()
        self.assertEqual(dash_staff["scope"], "organization")
        self.assertEqual(dash_staff["retraining_needed"], 1)
        dash_learner = learner1.get("/api/training/dashboard").json()
        self.assertEqual(dash_learner["scope"], "personal")
        self.assertEqual(dash_learner["retraining_needed"], 1)

        # Revocation: only admin allowed; expert/trainee 403; double-revoke 409.
        self.assertEqual(expert.post(f"/api/training/certificates/{code1}/revoke", json={"reason": "Audit error"}).status_code, 403)
        self.assertEqual(learner1.post(f"/api/training/certificates/{code1}/revoke", json={"reason": "Self"}).status_code, 403)
        revoked = self.admin.post(f"/api/training/certificates/{code1}/revoke", json={"reason": "Issued under incorrect roster"})
        self.assertEqual(revoked.status_code, 200)
        self.assertEqual(revoked.json()["effective_status"], "revoked")
        self.assertEqual(revoked.json()["revoked_by"], "owner")
        self.assertEqual(self.admin.post(f"/api/training/certificates/{code1}/revoke", json={"reason": "Again"}).status_code, 409)

    def test_ar_config_rejects_path_traversal(self):
        proc = self.create_procedure(approve=False)
        bad = self.admin.put(
            f"/api/procedures/{proc['id']}",
            json={
                "expected_updated_at": proc["updated_at"],
                "title": proc["title"],
                "steps": proc["steps"],
                "ar_config": {"target_file": "../etc/passwd.mind"},
            },
        )
        self.assertEqual(bad.status_code, 422)
        targets = self.admin.get("/api/ar/targets").json()
        self.assertEqual(targets["default"], "DrillMachine.mind")
        self.assertTrue(any(t["file"] == "DrillMachine.mind" for t in targets["targets"]))


if __name__ == "__main__":
    unittest.main()
