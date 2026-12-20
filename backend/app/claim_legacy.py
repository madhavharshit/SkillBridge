"""Host-only migration. No HTTP signup can claim an existing library."""
import argparse
from sqlalchemy import update
from .db import SessionLocal, engine
from .config import PRODUCTION
from .models import Organization, Source, Procedure
from .tenancy import upgrade


def claim(db, slug):
    org = db.query(Organization).filter_by(slug=slug).one_or_none()
    if not org:
        raise ValueError("Unknown organization key")
    for cls in (Source, Procedure):
        # Preserve the recorded revision (SQLAlchemy normally advances updated_at).
        fields = {"org_id": org.id}
        if cls is Procedure:
            fields["updated_at"] = Procedure.updated_at
        result = db.execute(update(cls).where(cls.org_id.is_(None)).values(**fields))
        print(cls.__tablename__, result.rowcount)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("organization_key")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not PRODUCTION:
        upgrade(engine)
    with SessionLocal() as session:
        claim(session, args.organization_key)
        if args.apply:
            session.commit()
        else:
            session.rollback()
            print("Preview only. Verify the destination, then repeat with --apply.")
