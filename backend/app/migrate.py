"""Run once before the API. The runtime role cannot alter the schema or rewrite review events."""
from sqlalchemy import create_engine, text
from psycopg import sql
from .production import database_url
from .tenancy import upgrade


def migrate():
    owner, app = database_url(owner=True), database_url()
    if owner.password == app.password:
        raise RuntimeError("Use separate owner and application credentials.")
    engine = create_engine(owner, hide_parameters=True)
    upgrade(engine)
    with engine.begin() as conn:
        with conn.connection.driver_connection.cursor() as cursor:
            cursor.execute("SELECT 1 FROM pg_roles WHERE rolname='skillbridge_app'")
            if not cursor.fetchone():
                cursor.execute("CREATE ROLE skillbridge_app LOGIN")
            cursor.execute(sql.SQL("ALTER ROLE skillbridge_app WITH PASSWORD {}").format(sql.Literal(app.password)))
        for statement in (
            "REVOKE CREATE ON SCHEMA public FROM PUBLIC",
            "REVOKE TEMPORARY ON DATABASE skillbridge FROM PUBLIC",
            "GRANT USAGE ON SCHEMA public TO skillbridge_app",
            "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO skillbridge_app",
            "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO skillbridge_app",
            "REVOKE UPDATE, DELETE ON review_events FROM skillbridge_app",
        ):
            conn.execute(text(statement))
    engine.dispose()


if __name__ == "__main__":
    migrate()
