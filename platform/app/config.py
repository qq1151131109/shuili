"""平台配置。所有值可通过环境变量覆盖，便于单县私有化与市级多租户部署。"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

# .env 中的占位值（与 scripts/check_external_config.py 判定一致）按未配置处理，
# 避免模板残留让语音、GB28181、LLM 看起来"已接入"。
_ENV_PLACEHOLDERS = ("replace", "example", "change-me", "please", "your-", "xxx", "...", "<", ">")


def _load_env_file() -> None:
    """加载 platform/.env；真实环境变量优先，占位值跳过。

    PLATFORM_ENV_FILE 可指定其他路径；显式设为空串则完全禁用（测试用）。
    """
    override = os.environ.get("PLATFORM_ENV_FILE")
    if override is not None:
        if not override.strip():
            return
        path = Path(override)
    else:
        path = Path(__file__).resolve().parent.parent / ".env"
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("'\"")
        if not key or key in os.environ or not value:
            continue
        if any(marker in value.lower() for marker in _ENV_PLACEHOLDERS):
            continue
        os.environ[key] = value


_load_env_file()


def _bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def platform_now() -> datetime:
    """平台统一使用配置时区的 naive 时间（默认 Asia/Shanghai）。

    说明：SL651 观测时间、报表日期、巡检时间都按同一时区存储，避免设备本地时间
    与服务端 UTC 混用。跨时区部署时通过 TIMEZONE 环境变量切换。
    """
    tz = ZoneInfo(settings.timezone)
    return datetime.now(tz).replace(tzinfo=None)


def to_platform_naive(value: datetime | None) -> datetime | None:
    """把带时区的输入（如浏览器 toISOString() 的 UTC）转换为平台本地 naive 时间。"""
    if value is None:
        return None
    if value.tzinfo is None:
        return value
    return value.astimezone(ZoneInfo(settings.timezone)).replace(tzinfo=None)


@dataclass(frozen=True)
class Settings:
    app_name: str = os.getenv("APP_NAME", "水库管理平台")
    app_version: str = os.getenv("APP_VERSION", "0.3.0")
    database_url: str = os.getenv("DATABASE_URL", "sqlite:///./platform.db")
    jwt_secret: str = os.getenv("JWT_SECRET", "dev-only-change-me-please-override-32chars")
    # 访问令牌只放内存；刷新令牌走 HttpOnly Cookie。默认 60 分钟 / 7 天。
    jwt_expire_minutes: int = _int("JWT_EXPIRE_MINUTES", 60)
    refresh_token_days: int = _int("REFRESH_TOKEN_DAYS", 7)
    seed_demo: bool = _bool("SEED_DEMO", True)
    # 生产默认关闭 /docs、/redoc、/openapi.json；本地演示默认开启
    enable_api_docs: bool = _bool("ENABLE_API_DOCS", _bool("SEED_DEMO", True))
    # 数字孪生 iframe 允许来源，逗号分隔；部署时按实际三维地址配置
    twin_frame_origins: str = os.getenv("TWIN_FRAME_ORIGINS", "http://127.0.0.1:8100")
    use_alembic: bool = _bool("USE_ALEMBIC", False)
    timezone: str = os.getenv("TIMEZONE", "Asia/Shanghai")
    admin_password: str = os.getenv("ADMIN_PASSWORD", "admin123")
    manager_password: str = os.getenv("MANAGER_PASSWORD", "manager123")
    inspector_password: str = os.getenv("INSPECTOR_PASSWORD", "inspector123")
    bootstrap_admin_username: str = os.getenv("BOOTSTRAP_ADMIN_USERNAME", "admin")
    bootstrap_site_code: str = os.getenv("BOOTSTRAP_SITE_CODE", "")
    bootstrap_site_name: str = os.getenv("BOOTSTRAP_SITE_NAME", "")
    # 设备侧上报使用 API Key；生产环境必须改掉
    ingest_api_key: str = os.getenv("INGEST_API_KEY", "dev-ingest-key")
    # 一库一钥：JSON 映射 {"水库编码或ID": "密钥"}；按库密钥只能写入指定水库
    ingest_site_keys: str = os.getenv("INGEST_SITE_KEYS", "")
    sl651_tcp_host: str = os.getenv("SL651_TCP_HOST", "0.0.0.0")
    sl651_tcp_port: int = _int("SL651_TCP_PORT", 9500)
    upload_dir: str = os.getenv("UPLOAD_DIR", "./uploads")
    max_upload_mb: int = _int("MAX_UPLOAD_MB", 10)
    # 视频水尺识别服务（独立 gauge 进程）；不可达时只返回未启动，不伪造读数
    # 视频平台（WVP/ZLMediaKit）：未配置时只登记通道，不返回伪造播放地址
    gb28181_wvp_url: str = os.getenv("GB28181_WVP_URL", "")
    gb28181_wvp_username: str = os.getenv("GB28181_WVP_USERNAME", "")
    gb28181_wvp_password: str = os.getenv("GB28181_WVP_PASSWORD", "")
    gauge_service_url: str = os.getenv("GAUGE_SERVICE_URL", "http://127.0.0.1:8765")
    gauge_service_timeout_seconds: float = float(os.getenv("GAUGE_SERVICE_TIMEOUT_SECONDS", "60"))
    alarm_webhook_url: str = os.getenv("ALARM_WEBHOOK_URL", "")
    alarm_webhook_type: str = os.getenv("ALARM_WEBHOOK_TYPE", "wecom")
    # 免费气象预报联调源：演示库默认启用 Open-Meteo，生产默认关闭。
    # Open-Meteo 免费层面向非商业用途，商用必须替换为气象部门或授权服务。
    weather_provider: str = os.getenv("WEATHER_PROVIDER", "open-meteo" if _bool("SEED_DEMO", True) else "none")
    weather_api_base: str = os.getenv("WEATHER_API_BASE", "https://api.open-meteo.com/v1/forecast")
    weather_timeout_seconds: float = float(os.getenv("WEATHER_TIMEOUT_SECONDS", "15"))
    weather_cache_minutes: int = _int("WEATHER_CACHE_MINUTES", 30)
    # 自动预报任务：演示库默认开启；生产无授权气象源时保持关闭
    forecast_job_enabled: bool = _bool("FORECAST_JOB_ENABLED", _bool("SEED_DEMO", True))
    forecast_job_interval_minutes: int = _int("FORECAST_JOB_INTERVAL_MINUTES", 30)
    forecast_job_initial_delay_seconds: int = _int("FORECAST_JOB_INITIAL_DELAY_SECONDS", 20)
    forecast_run_min_interval_minutes: int = _int("FORECAST_RUN_MIN_INTERVAL_MINUTES", 15)
    # 演示库心跳：按采样间隔补齐演示站点观测，避免演示 20 分钟后全部判离线。
    # 生产库（SEED_DEMO=0）默认为 0，不启动。
    demo_heartbeat_minutes: int = _int("DEMO_HEARTBEAT_MINUTES", 5 if _bool("SEED_DEMO", True) else 0)
    # 周期养护：计划到期自动生成养护工单；生产也默认开启（只生成工单，不发通知）
    maintenance_job_enabled: bool = _bool("MAINTENANCE_JOB_ENABLED", True)
    maintenance_job_interval_minutes: int = _int("MAINTENANCE_JOB_INTERVAL_MINUTES", 60)
    weather_auto_fetch: bool = _bool("WEATHER_AUTO_FETCH", True)
    forecast_auto_warning: bool = _bool("FORECAST_AUTO_WARNING", True)
    # 通用语音网关：未配置时只记录“未配置”，不伪造拨打成功
    voice_provider: str = os.getenv("VOICE_PROVIDER", "")
    voice_webhook_url: str = os.getenv("VOICE_WEBHOOK_URL", "")
    voice_api_key: str = os.getenv("VOICE_API_KEY", "")
    voice_caller_id: str = os.getenv("VOICE_CALLER_ID", "")
    voice_receivers: str = os.getenv("VOICE_RECEIVERS", "")
    voice_template_id: str = os.getenv("VOICE_TEMPLATE_ID", "")
    voice_timeout_seconds: int = _int("VOICE_TIMEOUT_SECONDS", 6)
    alarm_notify_min_level: int = _int("ALARM_NOTIFY_MIN_LEVEL", 2)
    alarm_notify_timeout_seconds: int = _int("ALARM_NOTIFY_TIMEOUT_SECONDS", 5)
    # 未确认预警升级叫应：0 表示关闭；规则上可单独覆盖
    alarm_escalate_minutes: int = _int("ALARM_ESCALATE_MINUTES", 0)
    alarm_escalate_max: int = _int("ALARM_ESCALATE_MAX", 2)
    alarm_escalate_interval_seconds: int = _int("ALARM_ESCALATE_INTERVAL_SECONDS", 60)
    # 只对“当前数据”评估预警；补传更早历史数据默认不改变报警状态
    alarm_eval_max_age_hours: int = _int("ALARM_EVAL_MAX_AGE_HOURS", 48)
    # Prometheus 指标；设置 METRICS_TOKEN 后需 Bearer 或 ?token= 访问
    metrics_token: str = os.getenv("METRICS_TOKEN", "")
    access_log_json: bool = _bool("ACCESS_LOG_JSON", False)
    # 附件下载 Cookie：HTTPS 部署时设为 1
    cookie_secure: bool = _bool("COOKIE_SECURE", False)
    llm_base_url: str = os.getenv("LLM_BASE_URL", "")
    llm_api_key: str = os.getenv("LLM_API_KEY", "")
    llm_model: str = os.getenv("LLM_MODEL", "")
    llm_timeout_seconds: int = _int("LLM_TIMEOUT_SECONDS", 20)
    # 短信叫应：provider=generic 走 HTTP 网关；provider=aliyun 走阿里云短信
    sms_provider: str = os.getenv("SMS_PROVIDER", "")  # generic / aliyun
    sms_webhook_url: str = os.getenv("SMS_WEBHOOK_URL", "")
    sms_api_key: str = os.getenv("SMS_API_KEY", "")
    sms_receivers: str = os.getenv("SMS_RECEIVERS", "")  # 逗号分隔；为空时取水库责任人电话
    sms_sign_name: str = os.getenv("SMS_SIGN_NAME", "")
    sms_template_code: str = os.getenv("SMS_TEMPLATE_CODE", "")
    sms_template_param: str = os.getenv("SMS_TEMPLATE_PARAM", "content")
    aliyun_sms_access_key_id: str = os.getenv("ALIYUN_SMS_ACCESS_KEY_ID", "")
    aliyun_sms_access_key_secret: str = os.getenv("ALIYUN_SMS_ACCESS_KEY_SECRET", "")
    aliyun_sms_region: str = os.getenv("ALIYUN_SMS_REGION", "cn-hangzhou")
    sms_timeout_seconds: int = _int("SMS_TIMEOUT_SECONDS", 6)
    # 省市平台上报
    province_report_url: str = os.getenv("PROVINCE_REPORT_URL", "")
    province_report_key: str = os.getenv("PROVINCE_REPORT_KEY", "")
    province_report_enabled: bool = _bool("PROVINCE_REPORT_ENABLED", False)
    province_report_timeout_seconds: int = _int("PROVINCE_REPORT_TIMEOUT_SECONDS", 8)
    province_report_interval_minutes: int = _int("PROVINCE_REPORT_INTERVAL_MINUTES", 60)
    login_max_attempts: int = _int("LOGIN_MAX_ATTEMPTS", 5)
    login_lock_minutes: int = _int("LOGIN_LOCK_MINUTES", 15)
    password_min_length: int = _int("PASSWORD_MIN_LENGTH", 10)
    cors_origins: str = os.getenv("CORS_ORIGINS", "*")


settings = Settings()
