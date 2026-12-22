from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

class AskRequest(BaseModel):
    question: str = Field(min_length=3, max_length=1000)
    source_type: Literal["video", "document"] | None = None
    source_id: int | None = Field(default=None, gt=0)
    response_language: Literal["en", "ja"] = "en"

    @field_validator("question", mode="before")
    @classmethod
    def trim_question(cls, value):
        return value.strip() if isinstance(value, str) else value


class ProcedureStep(BaseModel):
    instruction: str
    timestamp: str | None = None
    source_ref: str | None = None
    evidence_type: Literal["source_supported", "visual_observation", "expert_confirmed", "approved_sop_reference", "ai_inferred", "verification_required"] = "verification_required"

class ProcedureRevision(BaseModel):
    # Older clients do not send a revision. Current clients echo updated_at unchanged.
    expected_updated_at: datetime | None = None

class ProcedureUpdate(ProcedureRevision):
    title: str
    description: str = ""
    tools: list[str] = []
    warnings: list[str] = []
    steps: list[ProcedureStep] = []
    ar_config: dict | None = None

class ReviewRequest(ProcedureRevision):
    action: str
    note: str = ""

class ProgressRequest(ProcedureRevision):
    procedure_id: int
    trainee_name: str = Field(default="Demo Trainee", min_length=1, max_length=120)
    completed_steps: int = Field(default=0, ge=0)
    total_steps: int | None = Field(default=None, ge=1)
    quiz_score: int | None = Field(default=None, ge=0, le=100)
    completed: bool = False
    reviewed_indices: list[int] | None = None
    step_index: int = 0
    answer: Literal["escalate", "guess", "skip"] | None = None
    quiz_answers: dict[str, str] | None = None
    attempt_id: int | None = Field(default=None, gt=0)
    client_save_id: str | None = Field(default=None, min_length=4, max_length=64)

    @field_validator("trainee_name", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value

class DiscoveryAnswerRequest(BaseModel):
    answer: str = ""
    status: Literal["answered", "uncertain", "not_applicable", "unanswered"] = "answered"
    correction: str = ""

class DecisionKnowledgeRequest(BaseModel):
    question_ids: list[int]
    context: str = ""
    observed_cue: str = ""
    interpretation: str = ""
    decision: str = ""
    action: str = ""
    outcome: str = ""
    exceptions: str = ""
    limits: str = ""

class DecisionKnowledgeUpdate(BaseModel):
    context: str = ""
    observed_cue: str = ""
    interpretation: str = ""
    decision: str = ""
    action: str = ""
    outcome: str = ""
    exceptions: str = ""
    limits: str = ""

class VideoExpertAnswerRequest(BaseModel):
    answer: str = Field(default="", max_length=12000)
    status: Literal["pending", "answered", "dismissed"] = "answered"
    dismissal_reason: str = Field(default="", max_length=2000)
