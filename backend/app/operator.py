"""Local administrative entry point. Never pass passwords on the command line."""
import argparse
import getpass
import sys

from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError

from .access import Registration, password_hash, revoke
from .db import SessionLocal
from .models import Member, Organization


def apply(db, action, account):
    org = db.query(Organization).filter_by(slug=account.organization).with_for_update().first()
    if action == "create":
        if org or not account.name.strip():
            raise ValueError("Choose a new organization key and supply --name.")
        org = Organization(slug=account.organization, name=account.name.strip())
        db.add(org)
        db.flush()
        user = Member(org_id=org.id, username=account.username, role="admin")
        db.add(user)
    elif action == "reset":
        user = org and db.query(Member).filter_by(
            org_id=org.id, username=account.username).with_for_update().first()
        if not user:
            raise ValueError("Unknown organization or username.")
        revoke(db, user)
    else:
        raise ValueError("Unknown action.")
    user.password_hash = password_hash(account.password.get_secret_value())
    db.commit()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["create", "reset"])
    parser.add_argument("organization")
    parser.add_argument("username")
    parser.add_argument("--name", default="")
    parser.add_argument("--password-stdin", action="store_true")
    args = parser.parse_args()
    if args.password_stdin:
        password = sys.stdin.readline().rstrip("\r\n")
    else:
        if not sys.stdin.isatty():
            parser.error("Use a terminal or --password-stdin.")
        password = getpass.getpass("New password: ")
        if password != getpass.getpass("Confirm password: "):
            parser.error("Passwords differ.")
    try:
        account = Registration(organization=args.organization, username=args.username,
                               name=args.name, password=password)
        with SessionLocal() as db:
            apply(db, args.action, account)
    except ValidationError:
        parser.error("Invalid organization key, username, display name or password length (12–256).")
    except IntegrityError:
        parser.error("Account or organization already exists.")
    except ValueError as exc:
        parser.error(str(exc))
    print("Organization created." if args.action == "create" else "Password changed and sessions revoked.")


if __name__ == "__main__":
    main()
