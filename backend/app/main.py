from pathlib import Path
from datetime import datetime, timezone
import json, re
import logging
from typing import Literal
from fastapi import Form

from fastapi import FastAPI, Depends, UploadFile, File, HTTPException
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from .uploads import receive
from langchain_text_splitters import RecursiveCharacterTextSplitter
from .db import engine, SessionLocal
from .access import router, staff, signed_in
from .tenancy import upgrade
from .models import ReviewEvent
from fastapi import Request
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from .models import (Source, KnowledgeChunk, Procedure, TrainingProgress, VideoAnalysis, VideoFrame,
                     VideoSequence, DiscoveryQuestion, DecisionKnowledge, VideoPipelineRun,
                     VideoCandidate, VideoActionWindow, VideoExpertQuestion, SOPComparison,
                     SOPImprovementProposal, VideoSOPDraftVersion)
from .schemas import (AskRequest, ProcedureUpdate, ReviewRequest, ProgressRequest,
                      DiscoveryAnswerRequest, DecisionKnowledgeRequest, DecisionKnowledgeUpdate,
                      VideoExpertAnswerRequest)
from .config import UPLOAD_DIR, CORS_ORIGINS, WHISPER_MODEL
from tempfile import TemporaryFile
from .knowledge import knowledge_index
from .ai import (grounded_answer, draft_procedure, ollama, LocalModelError,
                 PROCEDURE_RESPONSE_SCHEMA)
from .video_sop import (assemble_transcript_sop_evidence, VideoSOPEvidenceError,
                        TRANSCRIPT_ONLY_PROMPT_VERSION as VIDEO_SOP_PROMPT_VERSION)
from .transcription import transcribe_video
from .source_evidence import load_source_excerpts
from .video_jobs import start_video_analysis
from .video_notes import router as video_notes, is_note
from .training import (
    router as training_router,
    parse_ar_config,
    normalize_ar_config,
    get_active_quiz,
    quiz_for_learner,
    grade_quiz_submission,
    issue_certificate,
    certificate_out,
    learner_completion_summary,
    sync_quiz_on_procedure_edit,
    sync_quiz_on_procedure_approve,
    revision_key,
    LEGACY_QUESTION_ID,
)
from .models import QuizAttempt, TrainingCertificate
from .config import STORAGE_DIR, VISION_MODEL, OLLAMA_MODEL
from . import config as app_config

logger = logging.getLogger(__name__)

# In production only the one-shot migration service has schema privileges.
if not app_config.PRODUCTION:
    upgrade(engine)
app = FastAPI(title="SkillBridge AR API", version="0.4.0",
              openapi_url=None if app_config.PRODUCTION else "/openapi.json")
app.include_router(router)
app.include_router(video_notes)
app.include_router(training_router)


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    # Never echo raw input (including passwords and invitation codes).
    return JSONResponse(status_code=422, content={"detail": [
        {"loc": e["loc"], "msg": e["msg"]} for e in exc.errors()
    ]})


@app.middleware("http")
async def api_boundary(request: Request, call_next):
    if app_config.PRODUCTION and request.url.path not in {"/api/ready", "/api/health"}:
        if request.headers.get("host") != app_config.PUBLIC_HOST or request.headers.get("x-forwarded-proto") != "https":
            return JSONResponse({"detail": "Use the configured HTTPS address."}, status_code=400)
        if request.headers.get("origin") not in (None, "https://" + app_config.PUBLIC_HOST):
            return JSONResponse({"detail": "Untrusted request origin."}, status_code=403)
    # Require a non-simple header even for forms/login. Browser cross-origin
    # writers must pass the explicit CORS allowlist before sending cookies.
    if request.method not in {"GET", "HEAD", "OPTIONS"} and request.headers.get("X-SkillBridge") not in {"web", "mobile"}:
        return JSONResponse({"detail": "Send the X-SkillBridge client header."}, status_code=403)
    # FastAPI normally parses multipart data before running dependencies.
    # Check upload credentials before the multipart parser allocates disk.
    try:
        if request.method == "POST" and request.url.path.rstrip("/") in {
            "/api/videos/upload", "/api/documents/upload"
        }:
            from starlette.concurrency import run_in_threadpool
            def authorize_upload():
                with SessionLocal() as db:
                    staff(signed_in(request, db))
            try:
                await run_in_threadpool(authorize_upload)
            except HTTPException as exc:
                return JSONResponse({"detail": exc.detail}, status_code=exc.status_code,
                                    headers={"Cache-Control": "private, no-store"})
        response = await call_next(request)
    except Exception as exc:
        if not app_config.PRODUCTION:
            raise
        logger.error("Request failed id=%s type=%s", request.headers.get("x-request-id"), type(exc).__name__)
        return JSONResponse({"detail": "Service error. Contact the operator with the request ID."},
                            status_code=500, headers={"Cache-Control": "no-store"})
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
    return response


app.add_middleware(CORSMiddleware, allow_origins=[o for o in CORS_ORIGINS if o != "*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
splitter = RecursiveCharacterTextSplitter(chunk_size=800, chunk_overlap=120, separators=["\n\n", "\n", ". ", " ", ""])

@app.on_event("startup")
def load_index():
    with SessionLocal() as db:
        # Jobs run in-process; mark interrupted jobs honestly after a restart.
        for job in db.query(VideoAnalysis).filter(VideoAnalysis.status.in_(
                ["pending", "running", "extracting_frames", "analysing_frames", "aligning_evidence", "indexing"])).all():
            job.status, job.error = "failed", "Analysis was interrupted when the API process stopped. Retry to resume using saved frames."
        for run in db.query(VideoPipelineRun).filter_by(status="running").all():
            run.status = "failed"
            run.error = "Analysis was interrupted when the API process stopped. Retry to resume using saved stages."
        db.commit()

def source_out(s): return {"id":s.id,"source_type":s.source_type,"filename":s.filename,"created_at":s.created_at.isoformat() if s.created_at else None}
def procedure_out(p):
    return {"id":p.id,"title":p.title,"description":p.description,"tools":json.loads(p.tools_json or "[]"),"warnings":json.loads(p.warnings_json or "[]"),"steps":json.loads(p.steps_json or "[]"),"ar_config":parse_ar_config(getattr(p, "ar_config_json", None)),"source_id":p.source_id,"status":p.status,"rejection_note":p.rejection_note,"created_at":p.created_at.isoformat() if p.created_at else None,"updated_at":p.updated_at.isoformat() if p.updated_at else None}
def make_chunks(db, source, entries):
    rows=[]
    for item in entries:
        row=KnowledgeChunk(source_id=source.id,text=item["text"],source_ref=item["source_ref"],start_seconds=item.get("start_seconds"),end_seconds=item.get("end_seconds"),embedding_json="[]")
        db.add(row); rows.append(row)
    db.commit()
    for row in rows: db.refresh(row)
    knowledge_index.add_chunks(db, rows)
    return len(rows)

@app.get("/api/health")
def health(): return {"status":"ok","service":"SkillBridge AR API"}

@app.get("/api/ready")
def ready():
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT id FROM organizations LIMIT 1"))
        with TemporaryFile(dir=UPLOAD_DIR) as probe:
            probe.write(b"ok")
    except Exception:
        return JSONResponse({"status": "unavailable"}, status_code=503)
    return {"status": "ready"}


@app.post("/api/documents/upload")
def upload_document(file: UploadFile=File(...), db: Session=Depends(staff)):
    filename, path, entries = receive(file, splitter)
    source=Source(source_type="document",filename=filename,file_path=str(path)); db.add(source); db.commit(); db.refresh(source)
    count=make_chunks(db, source, entries)
    return {"source":source_out(source),"chunks_created":count,"message":"Document processed and indexed."}

@app.post("/api/videos/upload")
def upload_video(file: UploadFile=File(...), db: Session=Depends(staff),
                 language: Literal["auto", "ja", "en"] = Form("auto")):
    filename, path, has_audio = receive(file)
    source=Source(source_type="video",filename=filename,file_path=str(path)); db.add(source); db.commit(); db.refresh(source)
    if not has_audio:
        return {"source": source_out(source), "chunks_created": 0, "transcript": [],
                "transcription": {"status": "no_audio", "requested_language": language,
                    "detected_language": None, "language_probability": None, "segment_count": 0,
                    "transcript_characters": 0, "usable_text": False, "accuracy_verified": False,
                    "warning": "No audio track. Visual inspection and decision notes are available."},
                "message": "Video stored without an audio track."}
    try:
        transcription, info = transcribe_video(str(path), language, filename)
        detected_language = info.language
        language_probability = float(info.language_probability)
    except Exception as e:
        logger.error("Transcription failed: source_id=%s language=%s model=%s type=%s", source.id, language, WHISPER_MODEL, type(e).__name__)
        return {"source": source_out(source), "chunks_created": 0, "transcript": [],
                "transcription": {"status": "failed", "requested_language": language,
                    "detected_language": None, "language_probability": None, "segment_count": 0,
                    "transcript_characters": 0, "usable_text": False, "accuracy_verified": False,
                    "warning": "Transcription failed; the original video was retained. Re-upload with the intended language or continue with visual-only analysis.",
                    "error": "No usable speech or transcription service unavailable."},
                "message": "Video stored, but transcription failed. Visual-only analysis remains available."}
    count=make_chunks(db, source, transcription)
    transcript_length = sum(len(item["text"]) for item in transcription)
    language_warning = None
    if language != "auto" and detected_language != language:
        language_warning = f"Requested {language}, but Whisper detected {detected_language}. Review transcript language and accuracy before drafting."
    elif language_probability < 0.55:
        language_warning = "Whisper language confidence is low. Review the transcript before drafting."
    logger.info("Video transcription complete: source_id=%s requested_language=%s detected_language=%s language_probability=%.3f segments=%s transcript_characters=%s usable_text=%s chunks=%s",
                source.id, language, detected_language, language_probability, len(transcription), transcript_length, bool(transcript_length), count)
    return {"source":source_out(source),"chunks_created":count,"transcript":transcription,
            "transcription":{"status":"completed" if transcript_length else "empty","requested_language":language,"detected_language":detected_language,
                             "language_probability":language_probability,"segment_count":len(transcription),
                             "transcript_characters":transcript_length,"usable_text":bool(transcript_length),
                             "accuracy_verified":False,"warning":language_warning},
            "message":("Audio transcribed and timestamped." if not language_warning else "Audio transcribed and timestamped; transcript review recommended.") if transcript_length else "Video stored; Whisper returned no transcript text. Visual-only analysis remains available."}

@app.get("/api/sources")
def list_sources(db: Session=Depends(staff)):
    sources = db.query(Source).order_by(Source.created_at.desc()).all()
    statuses = {job.source_id: job.status for job in db.query(VideoAnalysis).all()}
    return [{**source_out(s), "video_analysis_status": statuses.get(s.id, "not_started") if s.source_type == "video" else None} for s in sources]

@app.post("/api/sources/{source_id}/video-analysis")
def begin_video_analysis(source_id: int, force: bool = False, db: Session=Depends(staff)):
    source = db.query(Source).filter_by(id=source_id, source_type="video").with_for_update().first()
    if not source: raise HTTPException(404, "Video source not found.")
    job = db.query(VideoAnalysis).filter_by(source_id=source_id).one_or_none()
    if job and job.status in {"pending", "running", "extracting_frames", "analysing_frames", "aligning_evidence", "indexing"}:
        return {"source_id": source_id, "status": job.status, "progress": job.progress, "message": "Analysis is already running."}
    if not job:
        job = VideoAnalysis(source_id=source_id, status="pending", model_name=VISION_MODEL)
        db.add(job)
    job.status, job.progress, job.error = "pending", 0, ""
    db.commit()
    if not start_video_analysis(source_id, force=force):
        return {"source_id": source_id, "status": "running", "progress": job.progress, "message": "Analysis is already running."}
    return {"source_id": source_id, "status": "running", "progress": job.progress, "message": "Local video analysis started; completed stages will be reused on retry."}

@app.get("/api/sources/{source_id}/video-analysis")
def get_video_analysis(source_id: int, db: Session=Depends(staff)):
    if not db.query(Source).filter_by(id=source_id, source_type="video").first():
        raise HTTPException(404, "Video source not found.")
    job = db.query(VideoAnalysis).filter_by(source_id=source_id).one_or_none()
    if not job: return {"source_id": source_id, "status": "not_started", "progress": 0, "error": ""}
    run = db.query(VideoPipelineRun).filter_by(source_id=source_id).order_by(VideoPipelineRun.id.desc()).first()
    sheet_dir = STORAGE_DIR / "frames" / str(source_id) / "runs" / str(run.id) / "contact-sheets" if run else None
    contact_sheets = ([{"number": int(path.stem.rsplit("-", 1)[-1]),
                        "url": f"/api/sources/{source_id}/video-analysis/{run.id}/contact-sheets/{path.stem.rsplit('-', 1)[-1]}"}
                       for path in sorted(sheet_dir.glob("sheet-*.jpg"))] if sheet_dir and sheet_dir.is_dir() else [])
    return {"source_id": source_id, "status": job.status, "progress": job.progress, "error": job.error,
            "model": job.model_name, "run_id": run.id if run else None,
            "stage": "queued" if job.status == "pending" else run.stage if run else "not_started",
            "metrics": json.loads(run.metrics_json or "{}") if run else {},
            "warnings": json.loads(run.warnings_json or "[]") if run else [],
            "metadata": json.loads(run.metadata_json or "{}") if run else {},
            "run_error": run.error if run else "", "contact_sheets": contact_sheets}

@app.get("/api/sources/{source_id}/evidence-timeline")
def evidence_timeline(source_id: int, db: Session=Depends(staff)):
    source = db.get(Source, source_id)
    if not source or source.source_type != "video": raise HTTPException(404, "Video source not found.")
    chunks = db.query(KnowledgeChunk).filter_by(source_id=source_id).order_by(KnowledgeChunk.start_seconds, KnowledgeChunk.id).all()
    chunks = [chunk for chunk in chunks if not (chunk.source_ref or "").startswith("visual frame ·")]
    run = db.query(VideoPipelineRun).filter_by(source_id=source_id).order_by(VideoPipelineRun.id.desc()).first()
    candidates = db.query(VideoCandidate).filter_by(run_id=run.id, source_id=source_id).order_by(VideoCandidate.timestamp_seconds).all() if run else []
    if run:
        frame_ids = {candidate.frame_id for candidate in candidates if candidate.frame_id is not None}
        frames = db.query(VideoFrame).filter(VideoFrame.id.in_(frame_ids), VideoFrame.source_id == source_id).order_by(VideoFrame.timestamp_seconds).all() if frame_ids else []
    else:
        frames = db.query(VideoFrame).filter_by(source_id=source_id).order_by(VideoFrame.timestamp_seconds).all()
    # Legacy sequences have no run key. Keep them explicitly unassigned.
    sequences = db.query(VideoSequence).filter_by(source_id=source_id).order_by(VideoSequence.timestamp_start).all()
    candidate_by_frame = {candidate.frame_id: candidate for candidate in sorted(
        candidates, key=lambda item: (item.selected_for_detail, item.is_contact_sample))
        if candidate.frame_id is not None}
    entries = []
    for frame in frames:
        ts = frame.timestamp_seconds
        related_audio = [c for c in chunks if c.start_seconds is not None and c.end_seconds is not None and c.start_seconds <= ts <= c.end_seconds]
        candidate = candidate_by_frame.get(frame.id)
        entries.append({"source_id": source_id, "run_id": run.id if run else None, "timestamp_start": ts, "timestamp_end": ts,
                        "audio_text": " ".join(c.text for c in related_audio),
                        "visual": json.loads(frame.analysis_json or "{}") if frame.analysis_status == "completed" else None,
                        "frame_status": frame.analysis_status, "frame_id": frame.id,
                        "frame_url": f"/api/sources/{source_id}/frames/{frame.id}",
                        "candidate": ({"score": candidate.score, "score_components": json.loads(candidate.score_components_json or "{}"),
                                      "reasons": json.loads(candidate.reasons_json or "[]"), "selection_reason": candidate.selection_reason,
                                      "is_contact_sample": candidate.is_contact_sample, "selected_for_detail": candidate.selected_for_detail,
                                      "screening_status": candidate.screening_status} if candidate else None),
                        "evidence_types": ["visual"] + (["audio"] if related_audio else [])})
    if run:
        windows = db.query(VideoActionWindow).filter_by(run_id=run.id, source_id=source_id).order_by(VideoActionWindow.timestamp_start).all()
        for window in windows:
            summary = json.loads(window.summary or "{}") if window.summary else {}
            entries.append({"kind": "action_window", "source_id": source_id, "window_id": window.id,
                            "run_id": run.id, "frame_ids": [fid for fid in json.loads(window.frame_ids_json) if fid in candidate_by_frame],
                            "timestamp_start": window.timestamp_start, "timestamp_end": window.timestamp_end,
                            "transcript_segments": json.loads(window.transcript_json or "[]"),
                            "summary": summary, "comparison": json.loads(window.comparison_json or "{}"),
                            "candidate_ids": json.loads(window.candidate_ids_json or "[]"),
                            "selection_reason": window.selection_reason, "status": window.status,
                            "evidence_types": ["candidate_window"]})
    for sequence in sequences:
        entries.append({"source_id": source_id, "timestamp_start": sequence.timestamp_start, "timestamp_end": sequence.timestamp_end,
                        "run_id": None, "legacy": True, "sequence": json.loads(sequence.evidence_json), "evidence_types": ["visual_sequence"]})
    for chunk in chunks:
        if chunk.start_seconds is not None:
            entries.append({"source_id": source_id, "timestamp_start": chunk.start_seconds, "timestamp_end": chunk.end_seconds or chunk.start_seconds,
                            "chunk_id": chunk.id, "audio_text": chunk.text, "reference": chunk.source_ref, "evidence_types": ["audio"]})
    return sorted(entries, key=lambda item: (item["timestamp_start"], item["timestamp_end"]))

@app.get("/api/sources/{source_id}/frames/{frame_id}")
def get_video_frame(source_id: int, frame_id: int, db: Session=Depends(staff)):
    frame = db.query(VideoFrame).filter_by(id=frame_id, source_id=source_id).one_or_none()
    if not frame: raise HTTPException(404, "Frame not found.")
    path = Path(frame.frame_path).resolve()
    if not path.is_relative_to((STORAGE_DIR / "frames" / str(source_id)).resolve()) or not path.is_file(): raise HTTPException(404, "Frame file unavailable.")
    return FileResponse(path, media_type="image/jpeg")

@app.get("/api/sources/{source_id}/video-analysis/{run_id}/contact-sheets/{sheet_number}")
def get_contact_sheet(source_id: int, run_id: int, sheet_number: int, db: Session=Depends(staff)):
    run = db.query(VideoPipelineRun).filter_by(id=run_id, source_id=source_id).one_or_none()
    if not run or sheet_number < 1: raise HTTPException(404, "Contact sheet not found.")
    path = (STORAGE_DIR / "frames" / str(source_id) / "runs" / str(run_id) / "contact-sheets" / f"sheet-{sheet_number:02d}.jpg").resolve()
    root = (STORAGE_DIR / "frames" / str(source_id) / "runs" / str(run_id) / "contact-sheets").resolve()
    if not path.is_relative_to(root) or not path.is_file(): raise HTTPException(404, "Contact sheet not found.")
    return FileResponse(path, media_type="image/jpeg")

@app.get("/api/sources/{source_id}/knowledge-discovery")
def knowledge_discovery(source_id: int, db: Session=Depends(staff)):
    questions = db.query(DiscoveryQuestion).filter_by(source_id=source_id).order_by(DiscoveryQuestion.timestamp_seconds, DiscoveryQuestion.id).all()
    knowledge = db.query(DecisionKnowledge).filter_by(source_id=source_id).order_by(DecisionKnowledge.timestamp_seconds).all()
    run = db.query(VideoPipelineRun).filter_by(source_id=source_id).order_by(VideoPipelineRun.id.desc()).first()
    windows = db.query(VideoActionWindow).filter_by(run_id=run.id, source_id=source_id).order_by(VideoActionWindow.timestamp_start).all() if run else []
    comparisons = {item.window_id: item for item in db.query(SOPComparison).filter_by(run_id=run.id).all()} if run else {}
    video_questions = db.query(VideoExpertQuestion).filter_by(run_id=run.id).order_by(VideoExpertQuestion.timestamp_seconds, VideoExpertQuestion.id).all() if run else []
    proposals = db.query(SOPImprovementProposal).filter_by(source_id=source_id).order_by(SOPImprovementProposal.created_at.desc()).all()
    video_sop_versions = (db.query(VideoSOPDraftVersion).filter_by(source_id=source_id)
        .order_by(VideoSOPDraftVersion.version.desc(), VideoSOPDraftVersion.id.desc()).all())
    video_sop_drafts = []
    for version in video_sop_versions:
        procedure = db.get(Procedure, version.procedure_id)
        if not procedure:
            continue
        video_sop_drafts.append({"version": version.version, "run_id": version.run_id,
            "procedure": procedure_out(procedure), "evidence_sha256": version.evidence_sha256,
            "evidence_manifest": json.loads(version.evidence_manifest_json or "[]"),
            "warnings": json.loads(version.warnings_json or "[]"), "review_status": version.review_status,
            "created_at": version.created_at.isoformat() if version.created_at else None})
    return {"questions": [{"id": q.id, "frame_id": q.frame_id, "timestamp_seconds": q.timestamp_seconds, "dimension": q.dimension, "question": q.question, "answer": q.answer, "status": q.answer_status, "correction": q.correction} for q in questions],
            "video_questions": [{"id": q.id, "window_id": q.window_id, "frame_id": q.frame_id,
                                 "timestamp_seconds": q.timestamp_seconds, "category": q.category, "question": q.question,
                                 "rationale": q.rationale, "evidence": json.loads(q.evidence_json or "[]"),
                                 "answer": q.answer, "status": q.answer_status, "dismissal_reason": q.dismissal_reason,
                                 "proposal_id": next((p.id for p in proposals if json.loads(p.evidence_json or "{}").get("question_id") == q.id), None)} for q in video_questions],
            "action_windows": [{"id": w.id, "timestamp_start": w.timestamp_start, "timestamp_end": w.timestamp_end,
                                "summary": json.loads(w.summary or "{}") if w.summary else {},
                                "transcript_segments": json.loads(w.transcript_json or "[]"),
                                "selection_reason": w.selection_reason, "status": w.status,
                                "comparison": ({"relationship": comparisons[w.id].relationship,
                                                "explanation": comparisons[w.id].explanation,
                                                "references": json.loads(comparisons[w.id].references_json or "[]")} if w.id in comparisons else {})} for w in windows],
            "proposals": [{"id": p.id, "window_id": p.window_id, "procedure_id": p.procedure_id,
                           "title": p.title, "proposed_text": p.proposed_text, "rationale": p.rationale,
                           "evidence": json.loads(p.evidence_json or "[]"), "verification_notes": p.verification_notes,
                           "status": p.status, "reviewer_note": p.reviewer_note,
                           "legacy_question_level": bool(json.loads(p.evidence_json or "{}").get("question_id"))} for p in proposals],
            "video_sop_drafts": video_sop_drafts,
            "decision_knowledge": [{"id": k.id, "timestamp_seconds": k.timestamp_seconds, "context": k.context, "observed_cue": k.observed_cue, "interpretation": k.interpretation, "decision": k.decision, "action": k.action, "outcome": k.outcome, "exceptions": k.exceptions, "limits": k.limits, "verification_status": k.verification_status} for k in knowledge]}


@app.get("/api/sources/{source_id}/video-sop-drafts")
def video_sop_drafts(source_id: int, db: Session=Depends(staff)):
    """Return source-level draft versions without loading interview/question records."""
    source = db.get(Source, source_id)
    if not source or source.source_type != "video":
        raise HTTPException(404, "Video source not found.")
    versions = (db.query(VideoSOPDraftVersion).filter_by(source_id=source_id)
                .order_by(VideoSOPDraftVersion.version.desc(), VideoSOPDraftVersion.id.desc()).all())
    drafts = []
    for version in versions:
        procedure = db.get(Procedure, version.procedure_id)
        if not procedure:
            continue
        drafts.append({"version": version.version, "run_id": version.run_id,
            "procedure": procedure_out(procedure), "evidence_sha256": version.evidence_sha256,
            "evidence_manifest": json.loads(version.evidence_manifest_json or "[]"),
            "warnings": json.loads(version.warnings_json or "[]"), "review_status": version.review_status,
            "created_at": version.created_at.isoformat() if version.created_at else None})
    return {"video_sop_drafts": drafts}


def _time_label(seconds: float) -> str:
    whole = max(0, int(seconds))
    return f"{whole // 60:02d}:{whole % 60:02d}"


def _video_sop_response(procedure, version, evidence, reused: bool):
    result = procedure_out(procedure)
    result["generation"] = {
        "kind": "full_video_sop", "version": version.version, "run_id": version.run_id,
        "evidence_sha256": version.evidence_sha256, "review_status": version.review_status,
        "reused_existing_draft": reused, "evidence_counts": evidence["counts"],
        "coverage_warnings": json.loads(version.warnings_json or "[]"),
        "evidence_manifest": json.loads(version.evidence_manifest_json or "[]"),
        "generation_mode": "quoted_transcript_fallback" if any(
            item.get("kind") == "draft_generation_fallback" for item in json.loads(version.evidence_manifest_json or "[]")
        ) else "local_model",
        "prompt_version": version.prompt_version,
    }
    return result


def _create_video_sop_draft(source: Source, language: str, db: Session):
    try:
        evidence = assemble_transcript_sop_evidence(db, source, output_language=language)
    except VideoSOPEvidenceError as exc:
        logger.info("Full-video SOP refused: source_id=%s status=%s reason_category=%s",
                    source.id, exc.status_code, "transcript_evidence_unavailable")
        raise HTTPException(exc.status_code, str(exc)) from exc

    # Keep the persisted run association null: analysis records are not inputs or
    # prerequisites for this transcript-only generation workflow.
    evidence["run_id"] = None
    logger.info("Transcript-only video SOP evidence assembled: source_id=%s counts=%s",
                source.id, evidence["counts"])
    existing = (db.query(VideoSOPDraftVersion).filter_by(
        source_id=source.id, evidence_sha256=evidence["evidence_sha256"])
        .order_by(VideoSOPDraftVersion.version.desc()).first())
    if existing:
        procedure = db.get(Procedure, existing.procedure_id)
        if procedure:
            logger.info("Full-video SOP idempotent reuse: source_id=%s run_id=%s procedure_id=%s version=%s status=%s",
                        source.id, evidence["run_id"], procedure.id, existing.version, procedure.status)
            return _video_sop_response(procedure, existing, evidence, reused=True)

    version = (db.query(VideoSOPDraftVersion).filter_by(source_id=source.id)
               .order_by(VideoSOPDraftVersion.version.desc()).first())
    next_version = (version.version + 1) if version else 1
    try:
        data = draft_procedure(
            "uploaded video transcript", evidence["action_evidence"], output_language=language,
            context_excerpts=[], transcript_only=True,
            force_consistency_check=True, output_schema=PROCEDURE_RESPONSE_SCHEMA,
            require_full_video_coverage=True, fallback_title=source.filename, diagnostic_source_id=source.id,
        )
    except LocalModelError as exc:
        logger.warning("Full-video SOP model output failed validation: source_id=%s run_id=%s model=%s error_type=%s",
                       source.id, evidence["run_id"], OLLAMA_MODEL, type(exc).__name__)
        raise HTTPException(502, str(exc)) from exc
    except ValueError as exc:
        inventory = ", ".join(
            f"{key.replace('_', ' ')}={value}" for key, value in evidence["counts"].items())
        unresolved = [warning for warning in evidence["warnings"]
                      if "unresolved" in warning.lower() or "partially complete" in warning.lower()]
        detail = (f"{exc} Evidence inventory: {inventory}. No draft was saved. "
                  "This is a source-evidence/generation refusal; the stored video analysis was retained.")
        if unresolved:
            detail += " Review the identified coverage gaps before retrying: " + " ".join(unresolved)
        else:
            detail += " Review or correct the stored transcript, then retry. Video analysis is not used by SOP generation and does not need to be rerun."
        logger.info("Full-video SOP generation refused: source_id=%s run_id=%s run_status=%s error_type=%s counts=%s unresolved_warnings=%s",
                    source.id, evidence["run_id"], evidence["run_status"], type(exc).__name__,
                    evidence["counts"], len(unresolved))
        raise HTTPException(422, detail) from exc
    except Exception as exc:
        logger.exception("Full-video SOP model error: source_id=%s run_id=%s model=%s",
                         source.id, evidence["run_id"], OLLAMA_MODEL)
        raise HTTPException(502, "The local procedure model could not complete the full-video draft. Check Ollama/model availability and retry; no draft was saved.") from exc

    if not isinstance(data.get("title"), str) or not data["title"].strip():
        logger.error("Full-video SOP title contract failed after model validation: source_id=%s run_id=%s", source.id, evidence["run_id"])
        raise HTTPException(502, "The local procedure model did not provide a usable title. No draft was saved; retry after checking Ollama output.")
    if data.get("title_fallback_used"):
        logger.info("Full-video SOP using normalized source-name title fallback: source_id=%s run_id=%s",
                    source.id, evidence["run_id"])

    warnings = list(data.get("warnings", []))
    if data.get("evidence_quality") == "limited":
        limited_note = "LIMITED DRAFT: " + (data.get("validation_explanation") or "Only some actions are supported; fill the evidence gaps during expert review.")
        if not any(str(warning).startswith("LIMITED DRAFT:") for warning in warnings):
            warnings.append(limited_note)
    try:
        procedure = Procedure(
            title=data["title"],
            description=data.get("description") or "Full-video draft generated from the assembled timestamped evidence; expert verification required.",
            tools_json=json.dumps(data.get("tools", []), ensure_ascii=False),
            warnings_json=json.dumps(warnings, ensure_ascii=False),
            steps_json=json.dumps(data.get("steps", []), ensure_ascii=False),
            source_id=source.id, status="draft",
        )
        db.add(procedure)
        db.flush()
        record = VideoSOPDraftVersion(
            source_id=source.id, run_id=evidence["run_id"], procedure_id=procedure.id,
            version=next_version, evidence_sha256=evidence["evidence_sha256"],
            evidence_manifest_json=json.dumps(evidence["manifest"], ensure_ascii=False),
            warnings_json=json.dumps(evidence["warnings"], ensure_ascii=False),
            model_name=OLLAMA_MODEL, prompt_version=VIDEO_SOP_PROMPT_VERSION, review_status="draft",
        )
        db.add(record)
        db.commit()
        db.refresh(procedure)
        db.refresh(record)
    except IntegrityError as exc:
        db.rollback()
        concurrent = (db.query(VideoSOPDraftVersion).filter_by(
            source_id=source.id, evidence_sha256=evidence["evidence_sha256"])
            .order_by(VideoSOPDraftVersion.version.desc()).first())
        if concurrent:
            existing_procedure = db.get(Procedure, concurrent.procedure_id)
            if existing_procedure:
                logger.info("Full-video SOP concurrent idempotency reuse: source_id=%s run_id=%s procedure_id=%s version=%s",
                            source.id, evidence["run_id"], existing_procedure.id, concurrent.version)
                return _video_sop_response(existing_procedure, concurrent, evidence, reused=True)
        logger.exception("Full-video SOP version persistence conflict: source_id=%s run_id=%s version=%s",
                         source.id, evidence["run_id"], next_version)
        raise HTTPException(409, "Video evidence changed while the draft was being saved. Refresh the source workspace and retry.") from exc
    except Exception as exc:
        db.rollback()
        logger.exception("Full-video SOP persistence failed: source_id=%s run_id=%s version=%s",
                         source.id, evidence["run_id"], next_version)
        raise HTTPException(500, "The full-video draft was generated but could not be saved. No success was reported; retry after checking the database.") from exc
    logger.info("Full-video SOP draft persisted: source_id=%s run_id=%s procedure_id=%s version=%s model=%s prompt_version=%s evidence_sha256=%s",
                source.id, evidence["run_id"], procedure.id, record.version, OLLAMA_MODEL,
                VIDEO_SOP_PROMPT_VERSION, record.evidence_sha256)
    return _video_sop_response(procedure, record, evidence, reused=False)


@app.post("/api/sources/{source_id}/video-expert-questions")
def generate_video_expert_questions(source_id: int, db: Session=Depends(staff)):
    source = db.get(Source, source_id)
    if not source or source.source_type != "video": raise HTTPException(404, "Video source not found.")
    run = db.query(VideoPipelineRun).filter_by(source_id=source_id).order_by(VideoPipelineRun.id.desc()).first()
    if not run or run.status not in {"completed", "partially_completed"}:
        raise HTTPException(422, "Complete video analysis before generating timestamp-linked expert questions.")
    existing = db.query(VideoExpertQuestion).filter_by(run_id=run.id).count()
    if existing:
        return knowledge_discovery(source_id, db)
    windows = db.query(VideoActionWindow).filter_by(run_id=run.id, source_id=source_id).order_by(VideoActionWindow.timestamp_start).all()
    def question_priority(window):
        summary = json.loads(window.summary or "{}") if window.summary else {}
        comparison = json.loads(window.comparison_json or "{}")
        transcript = json.loads(window.transcript_json or "[]")
        return (len(summary.get("uncertainties", [])) +
                (2 if comparison.get("relationship") in {"ambiguous", "human_comparison_required"} else 0) +
                (1 if any(str(item.get("text", "")).strip() for item in transcript) else 0),
                -window.timestamp_start)
    created = 0
    for window in sorted(windows, key=question_priority, reverse=True):
        transcript = json.loads(window.transcript_json or "[]")
        transcript_text = " ".join(str(item.get("text", "")).strip() for item in transcript if item.get("text", "").strip())[:360]
        summary = json.loads(window.summary or "{}") if window.summary else {}
        frame_ids_in_window = json.loads(window.frame_ids_json or "[]")
        window_frames = (db.query(VideoFrame).filter(VideoFrame.source_id == source_id,
            VideoFrame.id.in_(frame_ids_in_window), VideoFrame.analysis_status == "completed")
            .order_by(VideoFrame.timestamp_seconds).all() if frame_ids_in_window else [])
        frame_observations = [{"frame_id": frame.id, "timestamp_seconds": frame.timestamp_seconds,
            "description": json.loads(frame.analysis_json or "{}").get("description", "")} for frame in window_frames
            if json.loads(frame.analysis_json or "{}").get("description", "").strip()]
        visual_text = " ".join([str(summary.get("sequence_summary", "")),
                                 " ".join(str(item) for item in summary.get("visible_changes", [])),
                                 " ".join(item["description"] for item in frame_observations)]).strip()[:360]
        if not transcript_text and not visual_text:
            continue
        timestamp = (window.timestamp_start + window.timestamp_end) / 2
        japanese = bool(re.search(r"[\u3040-\u30ff\u3400-\u9fff]", transcript_text))
        if transcript_text:
            if japanese:
                question = f"{_time_label(timestamp)}付近の文字起こしは「{transcript_text}」です。この説明は実作業のどの判断や動作を指していますか。次に進む前に学習者が確認すべき手がかりは何ですか。"
            else:
                question = f"The transcript near {_time_label(timestamp)} says “{transcript_text}”. What work action or decision does this refer to, and what cue should a learner verify before proceeding?"
            rationale = "Generated from the timestamp-aligned transcript. The transcript may contain recognition errors and must be checked against the recording."
        else:
            if japanese:
                question = f"{_time_label(timestamp)}付近には未検証の視覚観察があります。「{visual_text}」。この場面が作業上の意味を持つ場合、何を示していますか。学習者が確認すべき手がかりは何ですか。"
            else:
                question = f"Unverified visual observations near {_time_label(timestamp)} say “{visual_text}”. If this moment is relevant to the work, what does it show, and what cue should a learner verify?"
            rationale = "Generated from unverified AI visual observations, which may be incomplete or describe irrelevant footage."
        candidate_ids = json.loads(window.candidate_ids_json or "[]")
        candidates = db.query(VideoCandidate).filter(VideoCandidate.id.in_(candidate_ids)).all() if candidate_ids else []
        frame_ids = sorted({candidate.frame_id for candidate in candidates if candidate.frame_id is not None})
        evidence = {"source_id": source_id, "window_id": window.id,
                    "timestamp_start": window.timestamp_start, "timestamp_end": window.timestamp_end,
                    "transcript_segments": transcript, "visual_summary": summary,
                    "visual_frame_observations": frame_observations,
                    "visual_summary_is_unverified": bool(visual_text), "frame_ids": frame_ids,
                    "selection_reason": window.selection_reason}
        db.add(VideoExpertQuestion(run_id=run.id, source_id=source_id, window_id=window.id,
            frame_id=frame_ids[0] if frame_ids else None, timestamp_seconds=timestamp,
            category="interpretation", question=question, rationale=rationale,
            evidence_json=json.dumps(evidence, ensure_ascii=False), answer_status="pending"))
        created += 1
        if created >= app_config.VIDEO_EXPERT_QUESTION_LIMIT:
            break
    db.commit()
    if not created:
        raise HTTPException(422, "The analysis has no transcript or visual summaries suitable for grounded expert questions.")
    return knowledge_discovery(source_id, db)


@app.put("/api/video-expert-questions/{question_id}")
def save_video_expert_answer(question_id: int, body: VideoExpertAnswerRequest, db: Session=Depends(staff)):
    question = db.get(VideoExpertQuestion, question_id)
    if not question: raise HTTPException(404, "Video expert question not found.")
    if body.status == "answered" and not body.answer.strip():
        raise HTTPException(422, "Enter the expert's answer before marking this question answered.")
    new_answer = body.answer.strip() if body.status == "answered" else ""
    question.answer = new_answer
    question.answer_status = body.status
    question.dismissal_reason = body.dismissal_reason.strip() if body.status == "dismissed" else ""
    question.answered_at = datetime.now(timezone.utc) if body.status == "answered" else None
    db.commit()
    return {"id": question.id, "status": question.answer_status, "answered_at": question.answered_at.isoformat() if question.answered_at else None}


@app.post("/api/video-expert-questions/{question_id}/proposal")
def create_sop_proposal(question_id: int, db: Session=Depends(staff)):
    question = db.get(VideoExpertQuestion, question_id)
    if not question: raise HTTPException(404, "Video expert question not found.")
    raise HTTPException(410, "Expert answers are stored as timestamp-linked source knowledge. Generate one full SOP draft from the video source instead.")


@app.post("/api/sop-improvement-proposals/{proposal_id}/submit")
def submit_sop_proposal(proposal_id: int, db: Session=Depends(staff)):
    proposal = db.get(SOPImprovementProposal, proposal_id)
    if not proposal: raise HTTPException(404, "SOP proposal not found.")
    if proposal.procedure_id:
        procedure = db.get(Procedure, proposal.procedure_id)
        if procedure:
            return {"proposal_id": proposal.id, "status": proposal.status, "procedure": procedure_out(procedure)}
    if proposal.status != "draft":
        raise HTTPException(409, "This proposal is no longer ready to submit. Review its current status and expert evidence first.")
    if not proposal.proposed_text.strip(): raise HTTPException(422, "The proposal contains no text to review.")
    source = db.get(Source, proposal.source_id)
    if not source: raise HTTPException(404, "Proposal source was not found.")
    evidence = json.loads(proposal.evidence_json or "{}")
    if evidence.get("question_id"):
        raise HTTPException(410, "Legacy question-level answer proposals can no longer create individual procedures. Use the full-video SOP draft for this source.")
    timestamp = _time_label(float(evidence.get("timestamp_seconds", 0)))
    source_ref = f"{source.filename} · expert answer at {timestamp}"
    step = {"instruction": proposal.proposed_text, "timestamp": timestamp,
            "source_ref": source_ref, "evidence_type": "expert_confirmed"}
    procedure = Procedure(title=proposal.title, description=proposal.rationale,
        tools_json="[]", warnings_json=json.dumps([proposal.verification_notes]),
        steps_json=json.dumps([step], ensure_ascii=False), source_id=source.id, status="draft")
    db.add(procedure); db.flush()
    proposal.procedure_id, proposal.status = procedure.id, "submitted_for_review"
    db.commit(); db.refresh(procedure)
    return {"proposal_id": proposal.id, "status": proposal.status, "procedure": procedure_out(procedure)}

@app.post("/api/sources/{source_id}/knowledge-discovery/questions")
def generate_discovery_questions(source_id: int, db: Session=Depends(staff)):
    source = db.get(Source, source_id)
    if not source or source.source_type != "video": raise HTTPException(404, "Video source not found.")
    existing = db.query(DiscoveryQuestion).filter_by(source_id=source_id).count()
    if existing: return knowledge_discovery(source_id, db)
    frames = db.query(VideoFrame).filter_by(source_id=source_id, analysis_status="completed").order_by(VideoFrame.timestamp_seconds).all()
    if not frames: raise HTTPException(422, "No completed visual observations are available yet.")
    transcript = [chunk for chunk in db.query(KnowledgeChunk).filter(KnowledgeChunk.source_id == source_id, KnowledgeChunk.start_seconds.is_not(None)).all() if not (chunk.source_ref or "").startswith("visual frame ·")]
    candidates = []
    for frame in frames:
        evidence = json.loads(frame.analysis_json or "{}")
        uncertainties = evidence.get("uncertainties", [])
        actions = evidence.get("observable_actions", [])
        if uncertainties or actions:
            ts = frame.timestamp_seconds
            audio = [chunk.text for chunk in transcript if chunk.start_seconds <= ts + 2 and (chunk.end_seconds or chunk.start_seconds) >= ts]
            candidates.append({"frame_id": frame.id, "timestamp": ts, "description": evidence.get("description", ""), "actions": actions, "uncertainties": uncertainties, "transcript": audio})
    candidates = candidates[:8]
    if not candidates: raise HTTPException(422, "No candidate moments with actions or stated uncertainties were found.")
    prompt = ("Generate concise, contextual interview questions for a qualified technician using only these observed video notes. "
              "Do not assume a fault, hazard, diagnosis, intent, or hidden mental state. Ask about what they noticed, interpretation, decision, next action, outcome, exceptions, limits, or coaching. "
              "Return JSON array of objects with timestamp, dimension, question. Use English.\n" + json.dumps(candidates, ensure_ascii=False))
    raw = ollama(prompt, json_mode=True)
    try: questions = json.loads(raw or "")
    except (ValueError, TypeError): raise HTTPException(503, "Local text model could not generate structured expert questions.")
    if not isinstance(questions, list): raise HTTPException(502, "Local model returned an invalid question list.")
    valid_dimensions = {"perception", "interpretation", "decision", "action", "outcome", "exceptions", "limits", "coaching"}
    for item in questions[:24]:
        if not isinstance(item, dict) or not isinstance(item.get("question"), str): continue
        stamp = float(item.get("timestamp", 0))
        matched = min(candidates, key=lambda c: abs(c["timestamp"] - stamp))
        db.add(DiscoveryQuestion(source_id=source_id, frame_id=matched["frame_id"], timestamp_seconds=matched["timestamp"],
                                 dimension=item.get("dimension") if item.get("dimension") in valid_dimensions else "interpretation", question=item["question"][:500]))
    db.commit()
    return knowledge_discovery(source_id, db)

@app.put("/api/knowledge-discovery/questions/{question_id}")
def save_discovery_answer(question_id: int, body: DiscoveryAnswerRequest, db: Session=Depends(staff)):
    question = db.get(DiscoveryQuestion, question_id)
    if not question: raise HTTPException(404, "Expert question not found.")
    question.answer, question.answer_status, question.correction = body.answer, body.status, body.correction
    db.commit()
    return {"id": question.id, "status": question.answer_status, "answer": question.answer, "correction": question.correction}

@app.post("/api/sources/{source_id}/knowledge-discovery/synthesize")
def synthesize_decision_knowledge(source_id: int, body: DecisionKnowledgeRequest, db: Session=Depends(staff)):
    questions = db.query(DiscoveryQuestion).filter(DiscoveryQuestion.source_id == source_id, DiscoveryQuestion.id.in_(body.question_ids), DiscoveryQuestion.answer_status == "answered").all()
    if not questions: raise HTTPException(422, "Save at least one answered expert question before synthesis.")
    answers = {q.dimension: q.answer for q in questions if q.answer.strip()}
    frame = db.get(VideoFrame, questions[0].frame_id) if questions[0].frame_id else None
    provenance = [{"question_id": q.id, "timestamp_seconds": q.timestamp_seconds, "frame_id": q.frame_id, "answer_status": q.answer_status} for q in questions]
    item = DecisionKnowledge(source_id=source_id, timestamp_seconds=questions[0].timestamp_seconds,
        context=body.context, observed_cue=body.observed_cue or (json.loads(frame.analysis_json).get("description", "") if frame else ""),
        interpretation=body.interpretation or answers.get("interpretation", ""), decision=body.decision or answers.get("decision", ""),
        action=body.action or answers.get("action", ""), outcome=body.outcome or answers.get("outcome", ""),
        exceptions=body.exceptions or answers.get("exceptions", ""), limits=body.limits or answers.get("limits", ""),
        provenance_json=json.dumps(provenance), verification_status="expert_confirmed")
    db.add(item); db.commit(); db.refresh(item)
    return {"id": item.id, "source_id": source_id, "timestamp_seconds": item.timestamp_seconds, "context": item.context,
            "observed_cue": item.observed_cue, "interpretation": item.interpretation, "decision": item.decision,
            "action": item.action, "outcome": item.outcome, "exceptions": item.exceptions, "limits": item.limits,
            "verification_status": item.verification_status, "provenance": json.loads(item.provenance_json)}

@app.put("/api/decision-knowledge/{knowledge_id}")
def update_decision_knowledge(knowledge_id: int, body: DecisionKnowledgeUpdate, db: Session=Depends(staff)):
    item = db.get(DecisionKnowledge, knowledge_id)
    if not item: raise HTTPException(404, "Decision knowledge record not found.")
    if is_note(item):
        raise HTTPException(409, "Use the versioned decision note editor.")
    for field in ("context", "observed_cue", "interpretation", "decision", "action", "outcome", "exceptions", "limits"):
        setattr(item, field, getattr(body, field))
    item.verification_status = "expert_reviewed"
    db.commit()
    return {"id": item.id, "source_id": item.source_id, "verification_status": item.verification_status,
            "provenance": json.loads(item.provenance_json)}

@app.post("/api/ask")
def ask(body: AskRequest, db: Session=Depends(staff)):
    if body.source_id is not None:
        selected = db.get(Source, body.source_id)
        if selected is None or (body.source_type and selected.source_type != body.source_type):
            raise HTTPException(404, "No matching source in this workspace.")
    found = knowledge_index.search(db, body.question, top_k=5, source_type=body.source_type,
                                   source_id=body.source_id)
    chunks, sources = [], []
    for ch in found:
        src = db.get(Source, ch.source_id)
        if (not src or (body.source_id and src.id != body.source_id)
                or (body.source_type and src.source_type != body.source_type)
                or ch.source_ref.lower().startswith("visual frame ·")):
            continue
        chunks.append(ch)
        sources.append({"chunk_id": ch.id, "source_id": src.id, "filename": src.filename,
                        "source_type": src.source_type, "reference": ch.source_ref,
                        "timestamp_start": ch.start_seconds, "timestamp_end": ch.end_seconds,
                        "excerpt": ch.text})
    return grounded_answer(body.question, chunks, sources, response_language=body.response_language)


@app.get("/api/sources/{source_id}/passages")
def source_passages(source_id: int, reference: str, db: Session = Depends(staff)):
    if not db.get(Source, source_id):
        raise HTTPException(404, "Source not found.")
    rows = (db.query(KnowledgeChunk).filter_by(source_id=source_id, source_ref=reference)
            .order_by(KnowledgeChunk.id))
    return [{"chunk_id": row.id, "text": row.text, "reference": row.source_ref,
             "start": row.start_seconds, "end": row.end_seconds}
            for row in rows if not row.source_ref.lower().startswith("visual frame ·")]


@app.post("/api/procedures/draft/{source_id}")
def create_draft(
    source_id: int,
    language: Literal["en", "ja"] = "en",
    db: Session = Depends(staff),
    first_page: int | None = None,
    last_page: int | None = None,
):
    source=db.get(Source,source_id)
    if not source: raise HTTPException(404,"Source not found.")
    logger.info("SOP draft requested: source_id=%s source_type=%s language=%s", source.id, source.source_type, language)
    selected_pages = first_page is not None or last_page is not None
    if selected_pages and (source.source_type != "document" or not first_page or not last_page
                           or not 1 <= first_page <= last_page):
        raise HTTPException(422, "Choose a valid first and last PDF page.")
    if source.source_type == "video":
        return _create_video_sop_draft(source, language, db)
    try:
        excerpts = load_source_excerpts(db, source_id, first_page, last_page)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if not excerpts:
        raise HTTPException(422, "No readable text in the selected PDF pages. Check the page range and text extraction.")
    if any(excerpt["source_id"] != source.id for excerpt in excerpts):
        logger.error("Source isolation failure while drafting: selected_source_id=%s", source.id)
        raise HTTPException(500,"Source evidence could not be isolated safely. No SOP was created.")
    try:
        data = draft_procedure(source.filename, excerpts, output_language=language, document_source=True,
                               diagnostic_source_id=source.id, force_consistency_check=True)
    except LocalModelError as exc:
        raise HTTPException(502, str(exc)) from exc
    except ValueError as exc:
        logger.warning("SOP draft refused: source_id=%s type=%s", source.id, type(exc).__name__)
        raise HTTPException(422, str(exc)) from exc
    if selected_pages:
        scope = (f"対象範囲は{first_page}～{last_page}ページです。前後の手順と注意事項を確認してください。" if language == "ja"
                 else f"Draft scope covers pages {first_page}–{last_page}. Check prerequisites and warnings outside this range.")
        data["warnings"] = [*data.get("warnings", []), scope]
    if data.get("evidence_quality") == "limited":
        limited_note = "LIMITED DRAFT: " + (data.get("validation_explanation") or "Only some actions are supported; expert review must fill evidence gaps.")
        data["warnings"] = [*data.get("warnings", []), limited_note]
        logger.info("Limited SOP draft created: source_id=%s", source.id)
    p=Procedure(title=data.get("title",f"Draft — {source.filename}"),description=data.get("description","AI draft; expert review required."),tools_json=json.dumps(data.get("tools",[])),warnings_json=json.dumps(data.get("warnings",[])),steps_json=json.dumps(data.get("steps",[])),source_id=source.id,status="draft")
    db.add(p); db.commit(); db.refresh(p)
    return procedure_out(p)

@app.get("/api/procedures")
def list_procedures(status:str|None=None, db: Session=Depends(staff)):
    q=db.query(Procedure)
    if status: q=q.filter(Procedure.status==status)
    return [procedure_out(p) for p in q.order_by(Procedure.updated_at.desc()).all()]

@app.get("/api/procedures/{procedure_id}")
def get_procedure(procedure_id:int, db: Session=Depends(staff)):
    p=db.get(Procedure,procedure_id)
    if not p: raise HTTPException(404,"Procedure not found.")
    return procedure_out(p)

def _current_procedure(db, procedure_id, expected_updated_at, *, training=False):
    # Keep the revision check and write together, including during concurrent review.
    procedure = db.get(Procedure, procedure_id, with_for_update=True, populate_existing=True)
    if training and (not procedure or procedure.status != "approved"):
        raise HTTPException(404, "Approved procedure not found. Refresh the training library.")
    if not procedure:
        raise HTTPException(404, "Procedure not found.")
    if expected_updated_at is not None and expected_updated_at != procedure.updated_at:
        raise HTTPException(409, "This procedure has changed. Refresh and reopen it before continuing.")
    return procedure


def _training_step_count(procedure):
    try:
        steps = json.loads(procedure.steps_json or "[]")
    except json.JSONDecodeError as exc:
        raise HTTPException(422, "The saved instructions could not be read. Ask a reviewer to check them.") from exc
    if not procedure.title.strip() or not isinstance(steps, list) or not steps or any(
        not isinstance(step, dict) or not isinstance(step.get("instruction"), str)
        or not step["instruction"].strip() for step in steps
    ):
        raise HTTPException(422, "Training requires a title and at least one step. Fill in every instruction.")
    return len(steps)


@app.put("/api/procedures/{procedure_id}")
def update_procedure(procedure_id:int, body:ProcedureUpdate, db: Session=Depends(staff)):
    p = _current_procedure(db, procedure_id, body.expected_updated_at)
    old_revision = revision_key(p.updated_at)
    if p.status=="approved":
        p.status="draft" # changing an approved SOP forces a new review
        for draft_version in db.query(VideoSOPDraftVersion).filter_by(procedure_id=p.id).all():
            draft_version.review_status = "draft"
    p.title=body.title; p.description=body.description; p.tools_json=json.dumps(body.tools); p.warnings_json=json.dumps(body.warnings); p.steps_json=json.dumps([s.model_dump() for s in body.steps])
    if body.ar_config is not None:
        p.ar_config_json = json.dumps(normalize_ar_config(body.ar_config), ensure_ascii=False)
    p.updated_at=datetime.now(timezone.utc)
    sync_quiz_on_procedure_edit(db, p, old_revision, db.info["member"].id if "member" in db.info else None)
    for proposal in db.query(SOPImprovementProposal).filter_by(procedure_id=p.id).all():
        proposal.status = "draft"
    record_review(db, p, "edit")
    db.commit(); db.refresh(p)
    return procedure_out(p)


def record_review(db, procedure, action):
    if "member" in db.info:
        db.add(ReviewEvent(member_id=db.info["member"].id, procedure_id=procedure.id,
                           action=action, snapshot=json.dumps(procedure_out(procedure))))


@app.post("/api/procedures/{procedure_id}/review")
def review_procedure(procedure_id:int, body:ReviewRequest, db: Session=Depends(staff)):
    p = _current_procedure(db, procedure_id, body.expected_updated_at)
    old_revision = revision_key(p.updated_at)
    action=body.action.lower().strip()
    if action not in {"approve","reject"}: raise HTTPException(400,"action must be approve or reject")
    if action == "approve":
        _training_step_count(p)
    p.status="approved" if action=="approve" else "rejected"; p.rejection_note=body.note if action=="reject" else ""; p.updated_at=datetime.now(timezone.utc)
    if action == "approve":
        sync_quiz_on_procedure_approve(db, p, old_revision)
    for proposal in db.query(SOPImprovementProposal).filter_by(procedure_id=p.id).all():
        proposal.status = "approved" if action == "approve" else "rejected"
        proposal.reviewer_note = body.note if action == "reject" else ""
    for draft_version in db.query(VideoSOPDraftVersion).filter_by(procedure_id=p.id).all():
        draft_version.review_status = "approved" if action == "approve" else "rejected"
    record_review(db, p, action)
    db.commit(); db.refresh(p)
    return procedure_out(p)

@app.get("/api/training/procedures")
def published_procedures(db: Session=Depends(signed_in)):
    member = db.info["member"]
    procedures = db.query(Procedure).filter_by(status="approved").order_by(Procedure.updated_at.desc()).all()
    # Return only this learner's latest save, independently of the history limit.
    from sqlalchemy import func
    latest = db.query(func.max(TrainingProgress.id)).filter(
        TrainingProgress.member_id == member.id).group_by(TrainingProgress.procedure_id)
    saves = {r.procedure_id: r for r in db.query(TrainingProgress).filter(TrainingProgress.id.in_(latest))}
    results = []
    for procedure in procedures:
        row = saves.get(procedure.id)
        checkpoint = json.loads(row.checkpoint) if row and row.checkpoint and not row.completed else None
        if checkpoint and revision_key(checkpoint.get("revision")) != revision_key(procedure.updated_at):
            checkpoint = None
        active_quiz = get_active_quiz(db, procedure)
        if checkpoint and checkpoint.get("quiz_id") not in (None, active_quiz.id if active_quiz else None):
            # If the approved quiz changed on the same revision, keep step progress but reset stale quiz state.
            checkpoint = {**checkpoint, "quiz_answers": {}, "attempt_id": None, "quiz_id": active_quiz.id if active_quiz else None}
        results.append({
            **procedure_out(procedure),
            "checkpoint": checkpoint,
            "assessment": quiz_for_learner(procedure, active_quiz),
            "completion": learner_completion_summary(db, member, procedure),
        })
    return results

@app.post("/api/training/progress")
def save_progress(body: ProgressRequest, db: Session = Depends(signed_in)):
    member = db.info["member"]
    # Idempotency for transport retries / duplicate taps without suppressing intentional new saves.
    if body.client_save_id:
        existing = (
            db.query(TrainingProgress)
            .filter_by(member_id=member.id, client_save_id=body.client_save_id)
            .first()
        )
        if existing:
            cert = db.query(TrainingCertificate).filter_by(progress_id=existing.id).first()
            proc = db.get(Procedure, existing.procedure_id)
            return {
                "id": existing.id, "procedure_id": existing.procedure_id, "trainee_name": existing.trainee_name,
                "completed_steps": existing.completed_steps, "total_steps": existing.total_steps,
                "quiz_score": existing.quiz_score, "completed": existing.completed,
                "procedure_revision": existing.procedure_revision, "quiz_id": existing.quiz_id,
                "attempt_id": existing.attempt_id, "missed_concepts": json.loads(existing.missed_concepts_json or "[]"),
                "replayed": True,
                "certificate": certificate_out(cert, proc) if cert else None,
            }

    procedure = _current_procedure(db, body.procedure_id, body.expected_updated_at, training=True)
    total = _training_step_count(procedure)
    revision = revision_key(procedure.updated_at)
    if body.total_steps is not None and body.total_steps != total:
        raise HTTPException(409, "The step count has changed. Refresh and reopen the approved procedure.")
    if body.completed_steps > total:
        raise HTTPException(422, "Reviewed steps cannot exceed the approved step count.")

    active_quiz = get_active_quiz(db, procedure)
    submitted_score = body.quiz_score
    attempt_row = None
    missed_concepts = []
    quiz_answers_for_checkpoint = {}

    if active_quiz is not None:
        pass_score = active_quiz.pass_score
        if body.attempt_id is not None:
            attempt_row = (
                db.query(QuizAttempt)
                .filter_by(
                    id=body.attempt_id,
                    member_id=member.id,
                    procedure_id=procedure.id,
                    procedure_revision=revision,
                    quiz_id=active_quiz.id,
                )
                .first()
            )
            if not attempt_row:
                raise HTTPException(422, "Submitted quiz attempt does not match the current approved assessment revision.")
            server_score = attempt_row.score
            passed = attempt_row.passed
            missed_concepts = json.loads(attempt_row.missed_concepts_json or "[]")
            quiz_answers_for_checkpoint = json.loads(attempt_row.answers_json or "{}")
        elif body.quiz_answers:
            graded = grade_quiz_submission(db, member, procedure, body.quiz_answers, quiz=active_quiz, persist=True)
            attempt_row = db.get(QuizAttempt, graded["attempt_id"])
            server_score = graded["score"]
            passed = graded["passed"]
            missed_concepts = graded["missed_concepts"]
            quiz_answers_for_checkpoint = body.quiz_answers
        else:
            server_score = 0
            passed = False

        if submitted_score is not None and submitted_score != server_score:
            raise HTTPException(422, "The quiz score does not match the server-verified assessment result.")
        if body.reviewed_indices is None and (body.completed or server_score):
            raise HTTPException(422, "Submit reviewed steps and the checked assessment to record a score.")
        if body.completed and (body.completed_steps != total or not passed):
            raise HTTPException(422, f"Review every step and achieve at least {pass_score}% on the assessment to complete training.")
    else:
        # Legacy single-question escalation assessment (backwards compatible with Phases 1–5).
        pass_score = 100
        if body.attempt_id is not None:
            attempt_row = (
                db.query(QuizAttempt)
                .filter_by(
                    id=body.attempt_id,
                    member_id=member.id,
                    procedure_id=procedure.id,
                    procedure_revision=revision,
                    quiz_id=None,
                )
                .first()
            )
            if not attempt_row:
                raise HTTPException(422, "Submitted quiz attempt does not match the current approved revision.")
            server_score = attempt_row.score
            passed = attempt_row.passed
            missed_concepts = json.loads(attempt_row.missed_concepts_json or "[]")
            quiz_answers_for_checkpoint = json.loads(attempt_row.answers_json or "{}")
            legacy_answer = quiz_answers_for_checkpoint.get(LEGACY_QUESTION_ID) or body.answer
        elif body.quiz_answers:
            graded = grade_quiz_submission(db, member, procedure, body.quiz_answers, quiz=None, persist=True)
            attempt_row = db.get(QuizAttempt, graded["attempt_id"])
            server_score = graded["score"]
            passed = graded["passed"]
            missed_concepts = graded["missed_concepts"]
            quiz_answers_for_checkpoint = body.quiz_answers
            legacy_answer = body.quiz_answers.get(LEGACY_QUESTION_ID) or body.answer
        else:
            legacy_answer = body.answer
            server_score = 100 if legacy_answer == "escalate" else 0
            passed = legacy_answer == "escalate"
            if legacy_answer:
                quiz_answers_for_checkpoint = {LEGACY_QUESTION_ID: legacy_answer}

        expected_score = server_score
        if submitted_score is not None and submitted_score != expected_score:
            raise HTTPException(422, "The knowledge check does not match the submitted answer.")
        if body.reviewed_indices is None and (body.completed or (submitted_score or 0) or server_score):
            raise HTTPException(422, "Submit reviewed steps and the checked answer to record a score.")
        if body.completed and (body.completed_steps != total or not passed):
            raise HTTPException(422, "Review every step and pass the knowledge check to finish training.")

    checkpoint = None
    if body.reviewed_indices is not None:
        indices = set(body.reviewed_indices)
        if (len(indices) != len(body.reviewed_indices) or len(indices) != body.completed_steps
                or any(i < 0 or i >= total for i in indices) or not 0 <= body.step_index < total):
            raise HTTPException(422, "Invalid training checkpoint.")
        checkpoint_data = dict(
            revision=revision,
            reviewed=sorted(indices),
            step=body.step_index,
            answer=body.answer if active_quiz is None else None,
            quiz_id=active_quiz.id if active_quiz else None,
            attempt_id=attempt_row.id if attempt_row else None,
            quiz_answers=quiz_answers_for_checkpoint,
            missed_concepts=missed_concepts,
        )
        checkpoint = json.dumps(checkpoint_data, ensure_ascii=False)

    row = TrainingProgress(
        procedure_id=procedure.id,
        member_id=member.id,
        trainee_name=member.username,
        checkpoint=checkpoint,
        procedure_revision=revision,
        quiz_id=active_quiz.id if active_quiz else None,
        attempt_id=attempt_row.id if attempt_row else None,
        client_save_id=body.client_save_id,
        missed_concepts_json=json.dumps(missed_concepts, ensure_ascii=False),
        completed_steps=body.completed_steps,
        total_steps=total,
        quiz_score=server_score,
        completed=body.completed,
    )
    db.add(row)
    db.flush()
    cert = None
    if body.completed:
        cert = issue_certificate(db, member, procedure, row, active_quiz, pass_score)
    db.commit()
    db.refresh(row)
    if cert:
        db.refresh(cert)
    return {
        "id": row.id, "procedure_id": row.procedure_id, "trainee_name": row.trainee_name,
        "completed_steps": row.completed_steps, "total_steps": row.total_steps,
        "quiz_score": row.quiz_score, "completed": row.completed,
        "procedure_revision": row.procedure_revision, "quiz_id": row.quiz_id,
        "attempt_id": row.attempt_id, "missed_concepts": missed_concepts,
        "replayed": False,
        "certificate": certificate_out(cert, procedure) if cert else None,
    }

@app.get("/api/training/progress")
def get_progress(db:Session=Depends(signed_in), mine: bool = False):
    member = db.info["member"]
    query = db.query(TrainingProgress)
    if mine or member.role == "trainee":
        query = query.filter_by(member_id=member.id)
    rows = query.order_by(TrainingProgress.created_at.desc(), TrainingProgress.id.desc()).limit(100).all()
    progress_ids = [r.id for r in rows]
    certs = (
        {c.progress_id: c.certificate_code for c in db.query(TrainingCertificate).filter(TrainingCertificate.progress_id.in_(progress_ids)).all()}
        if progress_ids
        else {}
    )
    return [
        {
            "id": r.id, "procedure_id": r.procedure_id, "trainee_name": r.trainee_name,
            "completed_steps": r.completed_steps, "total_steps": r.total_steps,
            "quiz_score": r.quiz_score, "completed": r.completed,
            "procedure_revision": r.procedure_revision,
            "quiz_id": r.quiz_id,
            "attempt_id": r.attempt_id,
            "missed_concepts": json.loads(r.missed_concepts_json or "[]"),
            "certificate_code": certs.get(r.id),
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
    ]
