from __future__ import annotations

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.config import settings
from app.db import Base
from app.models import Site, User
from app.seed import _bootstrap_production
from app.security import verify_password


def test_health_reports_database_and_security_headers(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["database"] == "ok"
    assert body["version"] == "0.3.0"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "SAMEORIGIN"


def test_production_bootstrap_creates_admin_and_optional_site():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    originals = {
        name: getattr(settings, name)
        for name in (
            "bootstrap_admin_username",
            "bootstrap_site_code",
            "bootstrap_site_name",
            "admin_password",
        )
    }
    try:
        object.__setattr__(settings, "bootstrap_admin_username", "prodadmin")
        object.__setattr__(settings, "bootstrap_site_code", "PROD001")
        object.__setattr__(settings, "bootstrap_site_name", "生产测试水库")
        object.__setattr__(settings, "admin_password", "ProdPass12345")
        with Session(engine) as db:
            _bootstrap_production(db)
            users = db.scalars(select(User)).all()
            sites = db.scalars(select(Site)).all()
        assert len(users) == 1
        assert users[0].username == "prodadmin"
        assert users[0].role == "admin"
        assert verify_password("ProdPass12345", users[0].password_hash)
        assert len(sites) == 1
        assert sites[0].code == "PROD001"
        assert sites[0].name == "生产测试水库"
    finally:
        for name, value in originals.items():
            object.__setattr__(settings, name, value)
