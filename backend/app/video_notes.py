"""Staff-only playback and timestamped human judgment, separate from SOP evidence."""
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.orm import Session

from .access import staff
from .config import UPLOAD_DIR
from .models import (DecisionKnowledge, KnowledgeChunk, Source, VideoActionWindow,
                     VideoCandidate, VideoFrame, VideoPipelineRun)

router = APIRouter(prefix="/api/sources/{source_id}")
MEDIA_TYPES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
               ".mkv": "video/x-matroska", ".webm": "video/webm", ".wav": "audio/wav",
               ".mp3": "audio/mpeg", ".m4a": "audio/mp4"}


def video(db, source_id):
    source = db.get(Source, source_id)
    if not source or source.source_type != "video":
        raise HTTPException(404, "Video source not found.")
    return source


def recording_path(source):
    path = Path(source.file_path).resolve()
    if (not path.is_relative_to(UPLOAD_DIR.resolve()) or path.suffix.lower() not in MEDIA_TYPES
            or not path.is_file()):
        raise HTTPException(404, "Original recording unavailable.")
    return path


@router.get("/recording")
def recording(source_id: int, db: Session = Depends(staff)):
    path = recording_path(video(db, source_id))
    return FileResponse(path, media_type=MEDIA_TYPES[path.suffix.lower()],
                        headers={"X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-site"})


class NoteText(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, str_max_length=1500, extra="forbid")
    context: str = ""
    observed_cue: str = Field(min_length=1)
    interpretation: str = ""
    decision: str = Field(min_length=1)
    action: str = ""
    outcome: str = ""
    exceptions: str = ""
    limits: str = ""


class NewNote(NoteText):
    kind: Literal["frame", "window", "transcript", "recording"]
    evidence_id: int | None = Field(default=None, gt=0)
    run_id: int | None = Field(default=None, gt=0)
    timestamp_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_anchor(self):
        if ((self.kind in ("frame", "window")) != (self.run_id is not None)
                or (self.kind == "recording") != (self.timestamp_seconds is not None)
                or (self.kind == "recording") == (self.evidence_id is not None)):
            raise ValueError("Choose one recording position, transcript segment, frame or window.")
        return self


class Revision(BaseModel):
    version: int = Field(ge=1)
    operation: Literal["edit", "review"]
    text: NoteText | None = None


def anchor(db, source, body):
    if body.kind == "recording":
        path = recording_path(source)
        try:
            probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                                    "-of", "csv=p=0", str(path)], timeout=15, capture_output=True, check=True)
            duration = float(probe.stdout)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            raise HTTPException(422, "Could not verify the recording duration.") from exc
        if body.timestamp_seconds > duration:
            raise HTTPException(422, "Time is outside the recording.")
        return body.timestamp_seconds
    if body.kind == "transcript":
        row = db.query(KnowledgeChunk).filter_by(id=body.evidence_id, source_id=source.id).first()
        if row and row.start_seconds is not None and not row.source_ref.lower().startswith("visual frame ·"):
            return row.start_seconds
    else:
        latest = db.query(VideoPipelineRun).filter_by(source_id=source.id).order_by(VideoPipelineRun.id.desc()).first()
        if not latest or latest.id != body.run_id:
            raise HTTPException(409, "Analysis changed. Refresh the timeline and select the moment again.")
        if body.kind == "window":
            window = db.query(VideoActionWindow).filter_by(
                id=body.evidence_id, source_id=source.id, run_id=latest.id).first()
            if window:
                return window.timestamp_start
        else:
            frame = (db.query(VideoFrame).join(VideoCandidate, VideoCandidate.frame_id == VideoFrame.id)
                     .filter(VideoFrame.id == body.evidence_id, VideoFrame.source_id == source.id,
                             VideoCandidate.source_id == source.id, VideoCandidate.run_id == latest.id).first())
            if frame:
                return frame.timestamp_seconds
    raise HTTPException(422, "This moment does not belong to the selected recording.")


def note_text(row):
    return {key: getattr(row, key) for key in NoteText.model_fields}


def note_out(row):
    history = json.loads(row.provenance_json)
    return dict(id=row.id, source_id=row.source_id, timestamp_seconds=row.timestamp_seconds,
                status=row.verification_status, version=len(history), history=history, **note_text(row))


def event(db, operation):
    actor = db.info["member"]
    return dict(operation=operation, member_id=actor.id, username=actor.username,
                at=datetime.now(timezone.utc).isoformat())


def is_note(row):
    history = json.loads(row.provenance_json)
    return bool(isinstance(history, list) and history and isinstance(history[0], dict)
                and history[0].get("operation") == "capture")


@router.get("/decision-notes")
def list_notes(source_id: int, db: Session = Depends(staff)):
    video(db, source_id)
    rows = (db.query(DecisionKnowledge).filter_by(source_id=source_id)
            .order_by(DecisionKnowledge.timestamp_seconds, DecisionKnowledge.id))
    return [note_out(row) for row in rows if is_note(row)]


@router.post("/decision-notes", status_code=201)
def capture(source_id: int, body: NewNote, db: Session = Depends(staff)):
    stamp = anchor(db, video(db, source_id), body)
    origin = dict(event(db, "capture"), kind=body.kind, run_id=body.run_id, evidence_id=body.evidence_id)
    row = DecisionKnowledge(source_id=source_id, timestamp_seconds=stamp,
                            provenance_json=json.dumps([origin]), verification_status="expert_unverified",
                            **body.model_dump(include=set(NoteText.model_fields)))
    db.add(row)
    db.commit()
    return note_out(row)


@router.put("/decision-notes/{note_id}")
def revise(source_id: int, note_id: int, body: Revision, db: Session = Depends(staff)):
    video(db, source_id)
    row = db.query(DecisionKnowledge).filter_by(id=note_id, source_id=source_id).with_for_update().first()
    if not row or not is_note(row):
        raise HTTPException(404, "Decision note not found.")
    history = json.loads(row.provenance_json)
    if len(history) != body.version:
        raise HTTPException(409, "The note has changed. Refresh the notes before continuing.")
    change = event(db, body.operation)
    if body.operation == "edit":
        if not body.text:
            raise HTTPException(422, "Supply the revised note.")
        change["previous"] = note_text(row)
        for field, value in body.text.model_dump().items():
            setattr(row, field, value)
        row.verification_status = "expert_unverified"
    else:
        if body.text or row.verification_status == "expert_reviewed":
            raise HTTPException(409, "Review the current unverified note without edits.")
        row.verification_status = "expert_reviewed"
    row.provenance_json = json.dumps([*history, change], ensure_ascii=False)
    db.commit()
    return note_out(row)
