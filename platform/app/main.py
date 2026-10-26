"""应用入口。

运行：
    cd platform && uvicorn app.main:app --reload --port 8796

生产：
    DATABASE_URL=postgresql+psycopg://... JWT_SECRET=... INGEST_API_KEY=... \
        uvicorn app.main:app --host 0.0.0.0 --port 8796
"""

from __future__ import annotations

import asyncio
import hmac
import logging
import mimetypes
import time
import uuid
from contextlib import asynccontextmanager, suppress
from pathlib import Path

mimetypes.add_type("application/manifest+json", ".webmanifest")

logger = logging.getLogger(__name__)

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .db import get_db
from .models import Alarm, Station

from .api import (
    alarms,
    assistant,
    audit,
    auth,
    core,
    dike,
    forecast,
    ingest,
    inspections,
    knowledge,
    management,
    matrix,
    operations,
    quality,
    reporting,
    reports,
    risk,
    stations,
    twin,
)
from .config import platform_now, settings
from .db import SessionLocal, init_db
from .seed import seed_if_empty
from .services.audit import AuditMiddleware
from .services import alarm_engine, observability
from .services import reporting as reporting_service


async def _province_report_loop() -> None:
    while True:
        try:
            with SessionLocal() as db:
                reporting_service.auto_report(db)
        except Exception:
            logger.exception("省市平台定时上报失败")
        await asyncio.sleep(max(60, settings.province_report_interval_minutes * 60))


async def _alarm_escalation_loop() -> None:
    while True:
        try:
            with SessionLocal() as db:
                alarm_engine.escalate_unacked(db)
                db.commit()
        except Exception:
            logger.exception("预警升级叫应失败")
        await asyncio.sleep(max(15, settings.alarm_escalate_interval_seconds))


@asynccontextmanager
async def lifespan(app: FastAPI):
    if settings.use_alembic:
        from alembic import command
        from alembic.config import Config

        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        command.upgrade(config, "head")
    else:
        init_db()
    with SessionLocal() as db:
        seed_if_empty(db)
    report_task = None
    if settings.province_report_enabled and settings.province_report_url:
        report_task = asyncio.create_task(_province_report_loop())
    escalation_task = asyncio.create_task(_alarm_escalation_loop())
    yield
    for task in (report_task, escalation_task):
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


def create_app() -> FastAPI:
    observability.configure_access_log(settings.access_log_json)
    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description="水库运行安全平台：雨水情、安全监测、预警、巡检、报表。",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[o.strip() for o in settings.cors_origins.split(",")] if settings.cors_origins != "*" else ["*"],
        allow_credentials=settings.cors_origins != "*",
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(AuditMiddleware)

    @app.middleware("http")
    async def security_headers(request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(self), geolocation=(self), microphone=()")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.middleware("http")
    async def metrics_and_access_log(request, call_next):
        request_id = request.headers.get("X-Request-ID") or uuid.uuid4().hex
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            elapsed = time.perf_counter() - started
            observability.observe_http(
                request.method,
                getattr(request.scope.get("route"), "path", None) or "unmatched",
                500,
                elapsed,
            )
            raise
        elapsed = time.perf_counter() - started
        route = getattr(request.scope.get("route"), "path", None) or "unmatched"
        observability.observe_http(request.method, route, response.status_code, elapsed)
        response.headers["X-Request-ID"] = request_id
        response.headers["X-Process-Time-Ms"] = f"{elapsed * 1000:.1f}"
        if settings.access_log_json:
            observability.access_log(
                {
                    "ts": platform_now().isoformat(timespec="milliseconds"),
                    "request_id": request_id,
                    "method": request.method,
                    "path": request.url.path,
                    "status": response.status_code,
                    "duration_ms": round(elapsed * 1000, 1),
                    "client": request.client.host if request.client else "",
                }
            )
        return response

    for router in (
        auth.router,
        core.router,
        ingest.router,
        alarms.router,
        inspections.router,
        reports.router,
        twin.router,
        matrix.router,
        assistant.router,
        management.router,
        audit.router,
        dike.router,
        risk.router,
        operations.router,
        quality.router,
        stations.router,
        knowledge.router,
        forecast.router,
        reporting.router,
    ):
        app.include_router(router)

    @app.get("/api/health", tags=["meta"])
    def health(db: Session = Depends(get_db)) -> dict:
        database_ok = True
        try:
            db.execute(text("SELECT 1"))
        except Exception:
            database_ok = False
        observability.set_gauge("ros_database_up", 1 if database_ok else 0)
        return {
            "status": "ok" if database_ok else "degraded",
            "database": "ok" if database_ok else "unavailable",
            "app": settings.app_name,
            "version": settings.app_version,
        }

    def _metrics_allowed(token: str | None, authorization: str | None) -> bool:
        if not settings.metrics_token:
            return True
        provided = token or ""
        if not provided and authorization and authorization.lower().startswith("bearer "):
            provided = authorization[7:].strip()
        return hmac.compare_digest(provided, settings.metrics_token)

    @app.get("/metrics", include_in_schema=False)
    @app.get("/api/metrics", include_in_schema=False)
    def metrics(
        token: str | None = None,
        authorization: str | None = Header(default=None),
    ) -> PlainTextResponse:
        if not _metrics_allowed(token, authorization):
            raise HTTPException(status_code=403, detail="指标访问令牌不正确")
        try:
            with SessionLocal() as db:
                open_alarms = db.scalar(
                    select(func.count())
                    .select_from(Alarm)
                    .where(Alarm.status.in_(["open", "acked"]))
                ) or 0
                online_stations = db.scalar(
                    select(func.count())
                    .select_from(Station)
                    .where(Station.status == "online")
                ) or 0
            observability.set_gauge("ros_database_up", 1)
        except Exception:
            open_alarms = online_stations = 0
            observability.set_gauge("ros_database_up", 0)
        observability.set_gauge("ros_open_alarms", open_alarms)
        observability.set_gauge("ros_stations_online", online_stations)
        return PlainTextResponse(
            observability.render_prometheus(),
            media_type="text/plain; version=0.0.4",
        )

    @app.get("/api/meta", tags=["meta"])
    def meta() -> dict:
        return {
            "app": settings.app_name,
            "version": settings.app_version,
            "implemented": [
                "auth_rbac",
                "audit_log",
                "sites",
                "stations",
                "measurements",
                "sl651_ingest",
                "bulk_ingest",
                "alarm_engine",
                "alarm_advanced_models",
                "alarm_escalation",
                "observability_metrics",
                "load_test_toolkit",
                "sms_notification",
                "inspection",
                "inspection_offline_idempotency",
                "station_batch_import",
                "station_instruments",
                "data_quality",
                "platform_checks",
                "gis_layer_search",
                "reports",
                "dashboard",
                "gis_one_map",
                "matrix_topics",
                "six_mechanisms",
                "dike_topic",
                "asset_maintenance",
                "safety_appraisal",
                "discharge_curve",
                "forecast_rehearsal",
                "knowledge_rag",
                "province_reporting",
                "security_hardening",
            ],
            "pending": [
                "gb28181_video",
                "rtu_field_integration",
                "iotdb_timeseries",
                "security_assessment",
                "xinchuang_adaptation",
                "ha_monitoring",
                "professional_flood_model",
            ],
        }

    upload_dir = Path(settings.upload_dir)
    upload_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/uploads", StaticFiles(directory=str(upload_dir)), name="uploads")

    static_dir = Path(__file__).parent / "static"
    if static_dir.exists():
        app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="static")

    return app


app = create_app()
