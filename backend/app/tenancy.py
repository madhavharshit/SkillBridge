"""One organization per request/worker session. Unowned legacy data stays private."""
from sqlalchemy import event, inspect, select, text
from sqlalchemy.orm import with_loader_criteria

from .db import Base, SessionLocal
from .models import (Source, Procedure, TrainingProgress, ReviewEvent,
                     ProcedureQuiz, QuizAttempt, TrainingCertificate)


def upgrade(engine):
    Base.metadata.create_all(engine)
    additions = [
        ("sources", "org_id", "INTEGER REFERENCES organizations(id)"),
        ("procedures", "org_id", "INTEGER REFERENCES organizations(id)"),
        ("procedures", "ar_config_json", "TEXT DEFAULT '{}'"),
        ("training_progress", "member_id", "INTEGER REFERENCES members(id)"),
        ("training_progress", "checkpoint", "TEXT"),
        ("training_progress", "procedure_revision", "VARCHAR(64)"),
        ("training_progress", "quiz_id", "INTEGER REFERENCES procedure_quizzes(id) ON DELETE SET NULL"),
        ("training_progress", "attempt_id", "INTEGER REFERENCES quiz_attempts(id) ON DELETE SET NULL"),
        ("training_progress", "client_save_id", "VARCHAR(64)"),
        ("training_progress", "missed_concepts_json", "TEXT DEFAULT '[]'"),
    ]
    with engine.begin() as conn:
        if engine.dialect.name == "postgresql":
            conn.execute(text("ALTER TABLE video_sop_draft_versions ALTER COLUMN run_id DROP NOT NULL"))
        for table, column, ddl in additions:
            if column not in {c["name"] for c in inspect(conn).get_columns(table)}:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))
                if column.endswith("_id"):
                    conn.execute(text(f"CREATE INDEX ix_{table}_{column} ON {table} ({column})"))


# All video and evidence tables have a source_id, including legacy question records.
children = tuple(m.class_ for m in Base.registry.mappers
                 if "source_id" in m.columns and m.class_ is not Procedure)


@event.listens_for(SessionLocal, "do_orm_execute")
def isolate(query):
    org = query.session.info.get("org_id")
    if org is None or not (query.is_select or query.is_delete or query.is_update):
        return
    sources = Source.__table__.c
    procedures = Procedure.__table__.c
    source_ids = select(sources.id).where(sources.org_id == org).correlate(None)
    procedure_ids = select(procedures.id).where(procedures.org_id == org).correlate(None)
    query.statement = query.statement.options(
        *(with_loader_criteria(cls, cls.org_id == org, include_aliases=True)
          for cls in (Source, Procedure, ReviewEvent, ProcedureQuiz, QuizAttempt, TrainingCertificate)),
        *(with_loader_criteria(cls, cls.source_id.in_(source_ids), include_aliases=True)
          for cls in children),
        with_loader_criteria(TrainingProgress, TrainingProgress.procedure_id.in_(procedure_ids)),
    )


@event.listens_for(SessionLocal, "before_flush")
def set_owner(db, *_):
    org = db.info.get("org_id")
    if org is not None:
        for row in db.new:
            if isinstance(row, (Source, Procedure, ReviewEvent, ProcedureQuiz, QuizAttempt, TrainingCertificate)):
                row.org_id = org
