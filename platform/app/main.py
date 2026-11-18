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

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .db import get_db
from .models import Alarm, Station

from .api import (
    alarms,
    assessment,
    assistant,
    audit,
    auth,
    core,
    dam_safety,
    dambreak,
    derived as derived_api,
    dike,
    dispatch,
    duty,
    emergency,
    forecast,
    gis,
    ingest,
    inspections,
    intrusion,
    knowledge,
    management,
    manual,
    matrix,
    operations,
    quality,
    reporting,
    reports,
    risk,
    safety,
    stations,
    supervision,
    supply,
    system,
    termite,
    twin,
    video_gauge,
)
from .config import platform_now, settings
from .db import SessionLocal, init_db
from .security import decode_token, ensure_site_access, user_from_scoped_token, user_from_token
from .seed import seed_if_empty
from .services.ingest import mark_stale_stations
from .services.audit import AuditMiddleware
from .services import alarm_engine, demo_heartbeat, forecast_jobs, leases, maintenance_plan, observability, station_status
from .services import reporting as reporting_service


WORKER_ID = uuid.uuid4().hex


def _run_province_report(db) -> None:
    reporting_service.auto_report(db)


def _run_alarm_escalation(db) -> None:
    alarm_engine.escalate_unacked(db)
    mark_stale_stations(db)
    db.commit()


def _run_forecast_jobs(db) -> None:
    forecast_jobs.run_all_sites(db)


async def _province_report_loop() -> None:
    while True:
        try:
            with SessionLocal() as db:
                if leases.acquire(db, "province_report", WORKER_ID, ttl_seconds=600):
                    # 上报含同步网络外呼，放线程池执行，避免阻塞事件循环。
                    await asyncio.to_thread(_run_province_report, db)
        except Exception:
            logger.exception("省市平台定时上报失败")
        await asyncio.sleep(max(60, settings.province_report_interval_minutes * 60))


async def _alarm_escalation_loop() -> None:
    while True:
        try:
            with SessionLocal() as db:
                if leases.acquire(db, "alarm_escalation", WORKER_ID, ttl_seconds=300):
                    # 升级叫应会同步发通知，放线程池执行，避免阻塞事件循环。
                    await asyncio.to_thread(_run_alarm_escalation, db)
        except Exception:
            logger.exception("预警升级叫应失败")
        await asyncio.sleep(max(15, settings.alarm_escalate_interval_seconds))


async def _forecast_loop() -> None:
    await asyncio.sleep(max(5, settings.forecast_job_initial_delay_seconds))
    while True:
        try:
            with SessionLocal() as db:
                if leases.acquire(
                    db,
                    "forecast_job",
                    WORKER_ID,
                    ttl_seconds=max(120, settings.forecast_job_interval_minutes * 60),
                ):
                    # 拉取天气与触发通知都是同步网络 IO，放线程池执行，避免阻塞事件循环。
                    await asyncio.to_thread(_run_forecast_jobs, db)
        except Exception:
            logger.exception("自动预报任务失败")
        await asyncio.sleep(max(60, settings.forecast_job_interval_minutes * 60))


async def _demo_heartbeat_loop() -> None:
    """演示库心跳：按采样间隔补齐演示站点观测，保持在线率与最新读数稳定。"""
    await asyncio.sleep(5)

    def _tick() -> int:
        with SessionLocal() as db:
            return demo_heartbeat.tick(db)

    while True:
        try:
            await asyncio.to_thread(_tick)
        except Exception:
            logger.exception("演示数据心跳失败")
        await asyncio.sleep(max(60, settings.demo_heartbeat_minutes * 60))


async def _maintenance_due_loop() -> None:
    """周期养护：到期计划生成养护工单。只生成工单，不代替现场作业与验收。"""
    await asyncio.sleep(15)

    def _tick() -> int:
        with SessionLocal() as db:
            created = maintenance_plan.generate_due(db)
            # 即使本次没有新建（已生成过该周期），到期时间的推进也要提交
            db.commit()
            return created

    while True:
        try:
            with SessionLocal() as db:
                if leases.acquire(
                    db,
                    "maintenance_due",
                    WORKER_ID,
                    ttl_seconds=max(300, settings.maintenance_job_interval_minutes * 60),
                ):
                    await asyncio.to_thread(_tick)
        except Exception:
            logger.exception("周期养护工单生成失败")
        await asyncio.sleep(max(300, settings.maintenance_job_interval_minutes * 60))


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
        from .services.agent.skills import sync_builtin_skills

        try:
            sync_builtin_skills(db)
        except Exception:
            logger.exception("内置技能包登记失败")
    report_task = None
    # 演示默认会启用境外免费气象源（Open-Meteo），它只授权非商业用途。
    # 商用交付必须换成气象部门/授权服务，或设 WEATHER_PROVIDER=none 关掉；
    # 这里明确打一行日志，避免带着第三方数据静默上线。
    if (settings.weather_provider or "none").strip().lower() == "open-meteo":
        logger.warning(
            "气象源为 Open-Meteo（境外免费源，仅授权非商业用途）；商用交付前必须替换为气象部门或授权服务，"
            "或设置 WEATHER_PROVIDER=none 关闭"
        )
    if settings.province_report_enabled and settings.province_report_url:
        report_task = asyncio.create_task(_province_report_loop())
    escalation_task = asyncio.create_task(_alarm_escalation_loop())
    forecast_task = asyncio.create_task(_forecast_loop()) if settings.forecast_job_enabled else None
    heartbeat_task = (
        asyncio.create_task(_demo_heartbeat_loop()) if settings.demo_heartbeat_minutes > 0 else None
    )
    maintenance_task = (
        asyncio.create_task(_maintenance_due_loop()) if settings.maintenance_job_enabled else None
    )
    yield
    for task in (report_task, escalation_task, forecast_task, heartbeat_task, maintenance_task):
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
    # 关闭 Agent 共享的 LLM HTTP 客户端，避免连接池滞留
    from .services.agent.runtime import close_http_client

    with suppress(Exception):
        await close_http_client()


def _check_production_secrets() -> None:
    """生产模式拒绝明显默认凭据，避免“带着演示密码上线”。"""
    if settings.seed_demo:
        return
    weak: list[str] = []
    if settings.jwt_secret.startswith("dev-only") or len(settings.jwt_secret) < 32:
        weak.append("JWT_SECRET")
    if settings.ingest_api_key in {"", "dev-ingest-key", "please-change-device-ingest-key"}:
        weak.append("INGEST_API_KEY")
    if settings.admin_password in {"admin123", "please-change-admin-password"}:
        weak.append("ADMIN_PASSWORD")
    if settings.cors_origins.strip() == "*":
        weak.append("CORS_ORIGINS")
    if weak:
        raise RuntimeError(
            "生产模式（SEED_DEMO=0）检测到默认或过短密钥："
            + "、".join(weak)
            + "。请在 .env 中更换后重启。"
        )


def create_app() -> FastAPI:
    _check_production_secrets()
    observability.configure_access_log(settings.access_log_json)
    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description="水库管理平台：雨水情、安全监测、预警、巡检、报表。",
        docs_url="/docs" if settings.enable_api_docs else None,
        redoc_url="/redoc" if settings.enable_api_docs else None,
        openapi_url="/openapi.json" if settings.enable_api_docs else None,
        lifespan=lifespan,
    )
    twin_origins = " ".join(
        origin.strip() for origin in settings.twin_frame_origins.split(",") if origin.strip()
    )
    static_dir = Path(__file__).parent / "static"
    twin_index = static_dir / "twin" / "index.html"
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
        response.headers.setdefault(
            "Content-Security-Policy",
            # 3DGS 用本地 Spark 渲染器：它把排序放到 Blob Worker、用 WebAssembly 加速，
            # 所以 script-src 需要 wasm-unsafe-eval、worker-src 需要 blob:。
            # 这里没有放开 unsafe-eval，也没有引入任何远程源；离线包仍可自洽运行。
            "default-src 'self'; img-src 'self' data: blob:; "
            "style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; "
            "worker-src 'self' blob:; "
            f"connect-src 'self'; frame-src 'self' {twin_origins}; "
            "object-src 'none'; base-uri 'self'; form-action 'self'",
        )
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.middleware("http")
    async def metrics_and_access_log(request, call_next):
        authorization = request.headers.get("Authorization", "")
        if authorization.lower().startswith("bearer "):
            try:
                claims = decode_token(authorization[7:].strip())
            except Exception:
                claims = {}
            if claims.get("scope") == "twin" and not request.url.path.startswith("/api/twin/"):
                return JSONResponse(
                    status_code=403,
                    content={"detail": "孪生令牌仅限快照接口"},
                )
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
        dispatch.router,
        duty.router,
        emergency.router,
        supply.router,
        quality.router,
        stations.router,
        knowledge.router,
        forecast.router,
        reporting.router,
        video_gauge.router,
        system.router,
        gis.router,
        safety.router,
        assessment.router,
        supervision.router,
        dam_safety.router,
        termite.router,
        intrusion.router,
        dambreak.router,
        derived_api.router,
        manual.router,
    ):
        app.include_router(router)

    @app.get("/api/health", tags=["meta"])
    def health(db: Session = Depends(get_db)) -> JSONResponse:
        database_ok = True
        try:
            db.execute(text("SELECT 1"))
        except Exception:
            database_ok = False
        observability.set_gauge("ros_database_up", 1 if database_ok else 0)
        return JSONResponse(
            status_code=200 if database_ok else 503,
            content={
                "status": "ok" if database_ok else "degraded",
                "database": "ok" if database_ok else "unavailable",
                "app": settings.app_name,
                "version": settings.app_version,
            },
        )

    def _metrics_allowed(token: str | None, authorization: str | None) -> bool:
        if not settings.metrics_token:
            # 演示环境方便运维直接抓取；生产环境未配置令牌时默认拒绝。
            return settings.seed_demo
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
                online_stations = station_status.online_counts(
                    list(db.scalars(select(Station)).all())
                )[0]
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
            "demo_data": settings.seed_demo,
            "twin_app": twin_index.is_file(),
            "twin_app_url": "/twin-app/" if twin_index.is_file() else None,
            "cesium_preview": (static_dir / "cesium-preview" / "index.html").is_file(),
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
                "secure_uploads",
                "tenant_scope",
                "service_leases",
                "twin_scoped_token",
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
                "agent_ask_data",
                "agent_skills",
                "agent_mcp_extensions",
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

    upload_dir = Path(settings.upload_dir).resolve()
    upload_dir.mkdir(parents=True, exist_ok=True)

    @app.get("/uploads/{path:path}", include_in_schema=False)
    def serve_upload(path: str, request: Request, db: Session = Depends(get_db)):
        # 显式 Bearer 优先于附件 Cookie：同一浏览器里可能有其他会话的 Cookie，
        # API 客户端带 Bearer 时不能被它覆盖。
        authorization = request.headers.get("Authorization", "")
        cookie_token = request.cookies.get("ros_upload")
        if authorization.lower().startswith("bearer "):
            user = user_from_token(authorization[7:].strip(), db, path=request.url.path)
        elif cookie_token:
            user = user_from_scoped_token(cookie_token, db, "upload")
        else:
            raise HTTPException(status_code=401, detail="未登录")
        candidate = (upload_dir / path).resolve()
        if not candidate.is_relative_to(upload_dir):
            raise HTTPException(status_code=404, detail="附件不存在")
        parts = Path(path).parts
        if (
            len(parts) >= 2
            and parts[0] in {"inspections", "certificates", "video-gauge", "knowledge", "management", "supply", "dispatch"}
            and parts[1] == "global"
            and parts[0] == "knowledge"
        ):
            # 全局制度/规范对所有登录用户可见，与知识库列表口径一致
            pass
        elif len(parts) >= 2 and parts[0] in {"inspections", "certificates", "video-gauge", "knowledge", "management", "supply", "dispatch"}:
            try:
                site_id = int(parts[1])
            except ValueError as exc:
                raise HTTPException(status_code=404, detail="附件不存在") from exc
            ensure_site_access(user, site_id)
        elif user.role != "admin":
            raise HTTPException(status_code=403, detail="无权访问该附件")
        if not candidate.is_file():
            raise HTTPException(status_code=404, detail="附件不存在")
        return FileResponse(
            candidate,
            headers={"Cache-Control": "private, max-age=60"},
        )

    if static_dir.exists():
        console_index = static_dir / "console" / "index.html"

        @app.middleware("http")
        async def static_cache_control(request: Request, call_next):
            response = await call_next(request)
            path = request.url.path
            if path in {
                "/",
                "/index.html",
                "/console/",
                "/console/index.html",
                "/sw.js",
                "/manifest.webmanifest",
                "/twin-app",
                "/twin-app/",
                "/twin-app/index.html",
            }:
                response.headers["Cache-Control"] = "no-cache, must-revalidate"
            elif path.startswith("/console/assets/") or path.startswith("/twin-app/assets/"):
                response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
            return response

        @app.get("/", include_in_schema=False)
        @app.get("/index.html", include_in_schema=False)
        def console_home() -> FileResponse:
            if not console_index.is_file():
                raise HTTPException(503, "控制台尚未构建，请先运行 make build")
            return FileResponse(console_index)

        @app.get("/favicon.ico", include_in_schema=False)
        def favicon() -> FileResponse:
            icon = static_dir / "icons" / "icon-192.png"
            if not icon.is_file():
                raise HTTPException(404, "图标不存在")
            return FileResponse(icon)

        twin_dir = twin_index.parent

        @app.get("/twin-app", include_in_schema=False)
        @app.get("/twin-app/", include_in_schema=False)
        def twin_home() -> FileResponse:
            if not twin_index.is_file():
                raise HTTPException(503, "三维场景尚未构建，请先运行 make twin")
            return FileResponse(twin_index)

        @app.get("/twin-app/{path:path}", include_in_schema=False)
        def twin_asset(path: str) -> FileResponse:
            candidate = (twin_dir / path).resolve()
            if not candidate.is_relative_to(twin_dir) or not candidate.is_file():
                raise HTTPException(404, "三维资源不存在")
            return FileResponse(candidate)

        app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="static")

    return app


app = create_app()
