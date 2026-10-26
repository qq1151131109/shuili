"""数据问答助手：优先用平台数据做确定性回答；配置 LLM 后可扩展为自然语言问答。

不把未接入的能力说成已实现。LLM 仅作为表达层，事实上下文来自平台数据库。
"""

from __future__ import annotations

from datetime import timedelta

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..models import (
    Alarm,
    DikeSegment,
    EmergencyResource,
    Hazard,
    InspectionTask,
    MaintenanceOrder,
    Measurement,
    RiskSource,
    Site,
    Station,
)
from . import rag

LEVEL_LABELS = {1: "红色/特别严重", 2: "橙色/严重", 3: "黄色/较重", 4: "蓝色/一般"}


def _latest(db: Session, site_id: int, metric: str):
    return db.execute(
        select(Measurement, Station)
        .join(Station, Station.id == Measurement.station_id)
        .where(
            Measurement.site_id == site_id,
            Measurement.metric == metric,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()


def _context(db: Session, site: Site, question: str = "") -> dict:
    water = _latest(db, site.id, "water_level")
    rain = _latest(db, site.id, "rainfall")
    stations = db.scalars(select(Station).where(Station.site_id == site.id)).all()
    alarms = db.scalars(
        select(Alarm).where(Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"]))
    ).all()
    tasks = db.scalars(select(InspectionTask).where(InspectionTask.site_id == site.id)).all()
    hazards = db.scalars(select(Hazard).where(Hazard.site_id == site.id, Hazard.status != "closed")).all()
    risks = db.scalars(
        select(RiskSource).where(RiskSource.site_id == site.id, RiskSource.status != "closed")
    ).all()
    resources = db.scalars(
        select(EmergencyResource).where(EmergencyResource.site_id == site.id)
    ).all()
    dikes = db.scalars(select(DikeSegment).where(DikeSegment.site_id == site.id)).all()
    orders = db.scalars(select(MaintenanceOrder).where(MaintenanceOrder.site_id == site.id)).all()
    knowledge = rag.search(db, question, site_id=site.id, limit=4) if question else []
    return {
        "site": site,
        "water": water,
        "rain": rain,
        "stations": stations,
        "online": sum(1 for station in stations if station.status == "online"),
        "alarms": alarms,
        "tasks": tasks,
        "hazards": hazards,
        "risks": risks,
        "resources": resources,
        "dikes": dikes,
        "orders": orders,
        "inspection_open": sum(1 for task in tasks if task.status in {"pending", "in_progress"}),
        "inspection_overdue": sum(1 for task in tasks if task.status == "overdue"),
        "knowledge": knowledge,
    }


def _strong_knowledge(ctx: dict) -> list[dict]:
    items = ctx.get("knowledge") or []
    if not items:
        return []
    floor = max(1.0, items[0]["score"] * 0.35)
    return [item for item in items if item["score"] >= floor and item["matched_terms"] >= 1][:3]


def _knowledge_answer(ctx: dict) -> str:
    items = _strong_knowledge(ctx)
    if not items:
        return "知识库中没有足够相关的资料，建议补充制度/预案文本或咨询主管部门。"
    top = items[0]
    lines = [f"根据知识库《{top['title']}》：{top['content']}"]
    if len(items) > 1 and items[1]["matched_terms"] >= 2:
        second = items[1]
        lines.append(f"另见《{second['title']}》：{second['content']}")
    lines.append("以上为知识库原文摘录，具体执行以正式文件和现场判断为准。")
    return "\n".join(lines)


def _local_answer(ctx: dict, question: str) -> str:
    site: Site = ctx["site"]
    q = question or ""
    if ctx["knowledge"] and any(
        keyword in q
        for keyword in ("怎么", "如何", "规定", "规范", "要求", "标准", "流程", "职责", "依据", "预案", "制度", "处置")
    ):
        return _knowledge_answer(ctx)
    if any(keyword in q for keyword in ("水位", "水情", "库水")):
        if ctx["water"] is None:
            return f"{site.name} 暂无水位观测数据。"
        measurement, station = ctx["water"]
        limit = site.flood_limit_level
        extra = f"；汛限水位 {limit} m" if limit is not None else ""
        return f"{site.name} 最新水位 {measurement.value:.2f} m（{station.name}，{measurement.ts:%Y-%m-%d %H:%M}）{extra}。"
    if any(keyword in q for keyword in ("雨量", "降雨", "下雨")):
        if ctx["rain"] is None:
            return f"{site.name} 暂无雨量观测数据。"
        measurement, station = ctx["rain"]
        return f"{site.name} 最新雨量 {measurement.value:.1f} mm（{station.name}，{measurement.ts:%Y-%m-%d %H:%M}）。"
    if any(keyword in q for keyword in ("预警", "报警", "叫应", "红灯")):
        if not ctx["alarms"]:
            return f"{site.name} 当前没有未闭环预警。"
        lines = [
            f"{LEVEL_LABELS.get(alarm.level, str(alarm.level))}：{alarm.message}（{alarm.triggered_at:%m-%d %H:%M}）"
            for alarm in ctx["alarms"][:5]
        ]
        channels = []
        if settings.alarm_webhook_url:
            channels.append("Webhook")
        if settings.sms_provider:
            channels.append("短信")
        notify = f"已配置叫应通道：{'、'.join(channels)}" if channels else "未配置叫应通道，目前只在站内提示"
        return f"{site.name} 当前 {len(ctx['alarms'])} 条未闭环预警：\n" + "\n".join(lines) + f"\n{notify}。"
    if any(keyword in q for keyword in ("巡检", "巡查", "任务")):
        return (
            f"{site.name} 巡检待办 {ctx['inspection_open']} 个，逾期 {ctx['inspection_overdue']} 个；"
            f"累计任务 {len(ctx['tasks'])} 个。可在「巡检」页查看路线、记录和隐患。"
        )
    if any(keyword in q for keyword in ("隐患", "风险", "裂缝", "渗水", "危险源")):
        if not ctx["hazards"] and not ctx["risks"]:
            return f"{site.name} 当前没有未闭环隐患或危险源。"
        lines = [f"{hazard.title}（{hazard.severity}，{hazard.status}）" for hazard in ctx["hazards"][:4]]
        lines += [
            f"{risk.name}（{risk.risk_level}，{risk.status}）" for risk in ctx["risks"][:4]
        ]
        return (
            f"{site.name} 当前 {len(ctx['hazards'])} 项未闭环隐患、{len(ctx['risks'])} 项危险源：\n"
            + "\n".join(lines)
        )
    if any(keyword in q for keyword in ("堤防", "堤段")):
        if not ctx["dikes"]:
            return f"{site.name} 堤防分段台账尚未建立。"
        high = [segment for segment in ctx["dikes"] if segment.risk_level in {"high", "major"}]
        return (
            f"{site.name} 堤防共 {len(ctx['dikes'])} 段，总长 "
            f"{sum(segment.length_km for segment in ctx['dikes']):.2f} km；较大以上风险 {len(high)} 段。"
        )
    if any(keyword in q for keyword in ("管护", "维修", "保洁", "割草", "工单")):
        overdue = [order for order in ctx["orders"] if order.status == "overdue"]
        return f"{site.name} 管护工单 {len(ctx['orders'])} 个，逾期 {len(overdue)} 个。"
    if any(keyword in q for keyword in ("测站", "在线", "设备")):
        return f"{site.name} 共 {len(ctx['stations'])} 个测站，在线 {ctx['online']} 个。"
    if any(keyword in q for keyword in ("矩阵", "四全", "四制", "四预", "四管", "六项机制")):
        return (
            f"{site.name} 运行管理矩阵已在「运行管理矩阵」页按四全/四制/四预/四管与六项机制展示；"
            f"六项机制已接入危险源 {len(ctx['risks'])} 项、应急资源 {len(ctx['resources'])} 项，"
            "预报/预演为简化模型并已标注非调度依据，详见差距清单。"
        )
    if ctx["knowledge"]:
        return _knowledge_answer(ctx)
    if any(keyword in q for keyword in ("制度", "预案", "培训")):
        return "制度、预案电子文本可在「知识库」登记，运行管理矩阵页会同步显示覆盖情况。"
    return (
        f"我可以回答 {site.name} 的水位、雨量、预警、巡检、隐患、堤防、管护、测站和矩阵进度，"
        "也可以检索已登记的制度/预案/规范。当前未配置大模型，回答基于平台数据库与知识库；"
        "配置 LLM_BASE_URL/LLM_API_KEY 后可扩展自然语言问答。"
    )


def _llm_answer(ctx: dict, question: str) -> tuple[str, str]:
    if not (settings.llm_base_url and settings.llm_api_key and settings.llm_model):
        return "", ""
    site: Site = ctx["site"]
    context_lines = [
        f"水库：{site.name}（{site.code}），汛限水位 {site.flood_limit_level} m，坝顶高程 {site.crest_elevation} m。",
        f"测站 {len(ctx['stations'])} 个，在线 {ctx['online']} 个。",
        f"未闭环预警 {len(ctx['alarms'])} 条；巡检待办 {ctx['inspection_open']} 个，逾期 {ctx['inspection_overdue']} 个；未闭环隐患 {len(ctx['hazards'])} 项。",
    ]
    if ctx["water"]:
        measurement, station = ctx["water"]
        context_lines.append(f"最新水位 {measurement.value:.2f} m（{station.name}，{measurement.ts}）。")
    if ctx["rain"]:
        measurement, station = ctx["rain"]
        context_lines.append(f"最新雨量 {measurement.value:.1f} mm（{station.name}，{measurement.ts}）。")
    if ctx["knowledge"]:
        context_lines.append("知识库检索结果：\n" + rag.build_context(ctx["knowledge"], limit=3))
    system = (
        "你是水库运行安全平台助手。只根据给定平台数据和知识库原文回答，不要编造未接入能力；"
        "引用知识库时注明文档标题；涉及调度决策时提醒需人工复核。回答简洁，使用中文。"
    )
    try:
        response = httpx.post(
            f"{settings.llm_base_url.rstrip('/')}/chat/completions",
            headers={"Authorization": f"Bearer {settings.llm_api_key}"},
            json={
                "model": settings.llm_model,
                "temperature": 0.2,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": "平台数据：\n" + "\n".join(context_lines) + f"\n\n问题：{question}"},
                ],
            },
            timeout=max(3, settings.llm_timeout_seconds),
        )
        if response.status_code != 200:
            return "", f"大模型返回 {response.status_code}"
        data = response.json()
        return data["choices"][0]["message"]["content"].strip(), ""
    except Exception as exc:
        return "", str(exc)[:200]


def answer_question(db: Session, site: Site, question: str) -> dict:
    ctx = _context(db, site, question)
    local = _local_answer(ctx, question)
    llm_text, llm_error = _llm_answer(ctx, question)
    sources = [
        {
            "id": item["id"],
            "title": item["title"],
            "category": item["category"],
            "score": item["score"],
            "source": item["source"],
        }
        for item in _strong_knowledge(ctx)
    ]
    if llm_text:
        return {"mode": "llm", "answer": llm_text, "local_answer": local, "error": "", "sources": sources}
    return {"mode": "local", "answer": local, "local_answer": local, "error": llm_error, "sources": sources}
