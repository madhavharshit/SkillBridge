"""Repeatable quality checks, with no model download, local credentials or real uploads."""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.ai import grounded_answer, draft_procedure, EvidenceMismatchError, LocalModelError
from app.db import Base
from app.evidence import identifiers, unsupported_details, parameters
from app.knowledge import KnowledgeIndex
from app.models import KnowledgeChunk, Source
from app.source_evidence import load_source_excerpts
from app.translation import translate_procedure


class AnswerTests(unittest.TestCase):
    def ask(self, outputs, texts=("Check the label on AX-27.", "Do not use a damaged label."),
            question="What should I check?", language="en"):
        with patch("app.ai.ollama", side_effect=outputs) as model:
            rows = [SimpleNamespace(text=t) for t in texts]
            refs = [dict(chunk_id=90+i, excerpt=t) for i, t in enumerate(texts)]
            result = grounded_answer(question, rows, refs, language)
            self.assertEqual(result["sources"], refs)
            self.assertEqual(model.call_count, len(outputs))
            return result

    def response(self, citations, text="Check the label."):
        return json.dumps(dict(status="answered", citations=citations, answer=text))

    def test_cross_language_citations_are_resolved_by_server(self):
        result = self.ask([self.response([2, 2], "傷んだラベルは使わないでください。"), '{"verdict":"supported"}'],
                          language="ja")
        self.assertTrue(result["grounded"])
        self.assertEqual(result["citations"], [91])

    def test_wrong_language_or_invalid_citation_retried_once(self):
        for bad in [self.response([False]), self.response([0]), self.response([3]), self.response(["1"]),
                    self.response([]), self.response([1], "確認してください。"), "{}", "not-json"]:
            with self.subTest(raw=bad):
                self.assertEqual(self.ask([bad, bad])["status"], "invalid")
        self.assertTrue(self.ask(["{}", self.response([1]), '{"verdict":"supported"}'])["grounded"])

    def test_missing_parameters_and_codes(self):
        for question in ["指定の温度は？", "必要なトルクは？", "Pressure limit?", "Check AX-28?"]:
            self.assertFalse(self.ask([], question=question)["grounded"])
        self.assertEqual(parameters("設定電圧は？"), parameters("Voltage?"))
        self.assertEqual(identifiers("品番ＡＸ－２７を確認"), {"ax-27"})

    def test_model_error_refusal_and_contradictions(self):
        self.assertEqual(self.ask([], texts=())["status"], "empty")
        for outputs, status in [
            ([None], "unavailable"), ([self.response([1]), None], "unavailable"),
            ([self.response([1]), '{"verdict":"conflict"}'], "conflict"),
            ([self.response([1]), '{"verdict":"unsupported"}'], "insufficient"),
            ([self.response([1]), "{}"], "invalid"),
            (['{"status":"insufficient"}'], "insufficient"),
        ]:
            result = self.ask(outputs)
            self.assertEqual(result["status"], status)
            self.assertFalse(result["grounded"])
            self.assertEqual(result["citations"], [])

    def test_uncited_measurements_and_codes_fail_before_verification(self):
        self.assertTrue(unsupported_details("Heat to 40 °C", "Heat to 40 °F"))
        self.assertTrue(unsupported_details("Set 30 mm", "Set 3 mm"))
        self.assertFalse(unsupported_details("Set ３ mm", "Set 3mm"))
        for claim in ["Set 15 N·m.", "Use AX-29.", "Change to 9 mm."]:
            self.assertEqual(self.ask([self.response([1], claim)], texts=("Check label.", claim))["status"],
                             "insufficient")


class RetrievalTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        self.db = Session(engine)
        self.addCleanup(engine.dispose)
        self.addCleanup(self.db.close)
        self.index = KnowledgeIndex()

    def add(self, kind, rows):
        src = Source(filename="same", source_type=kind, file_path="unused")
        self.db.add(src)
        self.db.flush()
        for ref, text, vector in rows:
            self.db.add(KnowledgeChunk(source_id=src.id, source_ref=ref, text=text, embedding_json=vector))
        self.db.commit()
        return src.id

    @patch("app.knowledge.get_embedder")
    def test_hybrid_ranking_and_scope(self, embed):
        embed.return_value.encode.return_value = np.array([[1., 0.]])
        sid = self.add("video", [("sample · 00:01", "品番 AX-27 の検査", "[0,1]"),
                                  ("visual frame · 00:03", "AX-27", "[1,0]")])
        doc = self.add("document", [("page 1", "AX-26 inspection", "[1,0]"),
                                     ("page 2", "other", "[1,0,0]"),
                                     ("page 3", "damaged vector", "not json")])
        self.assertEqual(self.index.search(self.db, "Inspect AX-27", top_k=1)[0].source_id, sid)
        results = self.index.search(self.db, "inspection", source_id=doc)
        self.assertEqual([c.source_id for c in results], [doc])
        self.assertFalse(self.index.search(self.db, "inspection", source_type="document", source_id=sid))
        self.assertEqual(len(self.index.search(self.db, "AX-27", source_type="video")), 1)
        self.assertEqual(self.index.search(self.db, "damaged vector")[0].source_ref, "page 3")

    def test_late_pages_not_silently_lost(self):
        sid = self.add("document", [(f"manual · page {i}", f"Check component {i}.", "[]") for i in range(1, 43)])
        self.assertEqual(len(load_source_excerpts(self.db, sid)), 42)
        self.assertEqual(load_source_excerpts(self.db, sid, 42, 42)[0]["text"], "Check component 42.")
        with self.assertRaisesRegex(ValueError, "page range"):
            load_source_excerpts(self.db, sid, max_chars=100)


class ProcedureTests(unittest.TestCase):
    @patch("app.ai.ollama")
    def test_unsupported_specification_blocked_even_with_real_reference(self, model):
        for step in ["Set the dial to 15 mm.", "Inspect AX-72."]:
            model.return_value = json.dumps(dict(title="Inspect the dial", description="Inspect the dial.",
                tools=[], warnings=[], steps=[dict(instruction=step, source_ref="p1")],
                insufficient_evidence=False, evidence_quality="sufficient", reason=""))
            with self.assertRaises(EvidenceMismatchError):
                draft_procedure("manual", [dict(text="Inspect the dial.", source_ref="p1", evidence_type="source_supported"),
                    dict(text=step, source_ref="p2", evidence_type="source_supported")], document_source=True)

    def test_translation_preserves_provenance_and_rejects_substitutions(self):
        item = dict(title="Inspect the part", description="Inspect AX-27.", tools=[], warnings=[],
                    steps=[dict(instruction="Inspect AX-27.", source_ref="lesson · 00:03", timestamp="00:03")])
        result = dict(title="部品の検査", description="AX-27を確認します。", steps_0="AX-27を確認します。")
        bad = json.dumps(dict(result, steps_0="AX-28を確認します。"))
        model = Mock(side_effect=[bad, bad])
        with self.assertRaises(ValueError):
            translate_procedure(item, "ja", model)
        self.assertEqual(model.call_count, 2)
        self.assertEqual(item["title"], "Inspect the part")
        translate_procedure(item, "ja", Mock(return_value=json.dumps(result)))
        self.assertEqual(item["steps"][0], dict(instruction=result["steps_0"], source_ref="lesson · 00:03", timestamp="00:03"))

    @patch("app.ai.ollama")
    def test_repeated_transcript_dump_is_never_accepted(self, model):
        item = dict(text="Inspect the pad. Record the result.", source_ref="clip · 00:01",
                    timestamp="00:01", evidence_type="source_supported")
        step = dict(instruction=item["text"], source_ref=item["source_ref"])
        model.return_value = json.dumps(dict(title="Inspect the pad", description="Inspect the pad.",
            tools=[], warnings=[], evidence_quality="sufficient", insufficient_evidence=False,
            reason="", steps=[step, step]))
        with self.assertRaisesRegex(LocalModelError, "repeated"):
            draft_procedure("clip", [item], transcript_only=True)
        self.assertEqual(model.call_count, 2)

    @patch("app.ai.ollama")
    def test_translated_instructions_are_checked_against_original_page(self, model):
        item = dict(text="Inspect the pad.", source_ref="manual.pdf · page 8",
                    evidence_type="source_supported")
        model.side_effect = [
            json.dumps(dict(title="Inspect the pad", description="Inspect the pad.",
                tools=["manual.pdf"], warnings=[], evidence_quality="sufficient", insufficient_evidence=False,
                reason="", steps=[dict(instruction=item["text"], source_ref=item["source_ref"])])),
            '{"supported":true,"reason":"Direct instruction"}',
            json.dumps(dict(title="パッド点検", description="パッドを点検します。", steps_0="パッドを外します。")),
            '{"supported":false,"reason":"Removal is unsupported"}',
        ]
        with self.assertRaises(EvidenceMismatchError):
            draft_procedure("manual.pdf", [item], output_language="ja", document_source=True,
                            force_consistency_check=True)
        check = model.call_args.args[0]
        self.assertIn(item["text"], check)
        self.assertIn("パッドを外します", check)
        self.assertIn('"tools": []', check)
