"""整编报告 Word 输出。"""

from __future__ import annotations

from io import BytesIO

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Inches, Pt
from sqlalchemy.orm import Session

from ...models import Site
from .common import _daily_values
from .integrity import _integrity_context

def integrity_report_docx(db: Session, site: Site, year: int, month: int) -> BytesIO:
    ctx = _integrity_context(db, site, year, month)
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "宋体"
    normal.font.size = Pt(10.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")

    title = document.add_heading(f"{site.name} 监测资料整编报告", level=0)
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = document.add_paragraph(f"{year} 年 {month} 月 · 生成时间 {ctx['generated_at']}")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.core_properties.title = f"{site.name} 监测资料整编报告 {year}-{month:02d}"
    document.core_properties.author = "水库管理平台"

    document.add_heading("一、工程基本情况", level=1)
    table = document.add_table(rows=0, cols=4)
    table.style = "Table Grid"
    rows = [
        ("水库编码", site.code, "所在地区", site.region or "-"),
        ("工程规模", site.reservoir_type or "-", "坝型", site.dam_type or "-"),
        ("总库容（万m³）", site.total_capacity if site.total_capacity is not None else "-", "最大坝高（m）", site.dam_height if site.dam_height is not None else "-"),
        ("汛限水位", site.flood_limit_level if site.flood_limit_level is not None else "-", "设计洪水位", site.design_flood_level if site.design_flood_level is not None else "-"),
        ("安全类别", site.safety_category or "-", "管理单位", site.manager or "-"),
    ]
    for label_a, value_a, label_b, value_b in rows:
        cells = table.add_row().cells
        cells[0].text = str(label_a)
        cells[1].text = str(value_a)
        cells[2].text = str(label_b)
        cells[3].text = str(value_b)

    document.add_heading("二、监测概况", level=1)
    document.add_paragraph(
        f"本期共 {ctx['station_count']} 个测站、{ctx['measurement_count']} 条观测记录；"
        f"触发预警 {ctx['alarm_count']} 条，未闭环隐患 {ctx['hazard_count']} 项。"
    )

    document.add_heading("三、测站统计", level=1)
    stats_table = document.add_table(rows=1, cols=7)
    stats_table.style = "Table Grid"
    headers = ["测站", "监测项目", "单位", "最小", "最大", "平均", "样本"]
    for index, header in enumerate(headers):
        stats_table.rows[0].cells[index].text = header
    for row in ctx["station_stats"]:
        cells = stats_table.add_row().cells
        for index, key in enumerate(("name", "metric", "unit", "min", "max", "avg", "count")):
            cells[index].text = str(row[key])

    document.add_heading("四、测点考证表", level=1)
    verify_table = document.add_table(rows=1, cols=9)
    verify_table.style = "Table Grid"
    verify_headers = ["测站", "编码", "项目", "单位", "厂商/型号", "量程", "精度", "安装日期", "采样间隔"]
    for index, header in enumerate(verify_headers):
        verify_table.rows[0].cells[index].text = header
    for station in ctx["stations"]:
        cells = verify_table.add_row().cells
        range_text = (
            f"{station.range_min}~{station.range_max}"
            if station.range_min is not None and station.range_max is not None
            else "-"
        )
        values = [
            station.name,
            station.code,
            station.metric,
            station.unit or "-",
            f"{station.manufacturer or '-'} {station.model or ''}".strip(),
            range_text,
            station.accuracy or "-",
            station.install_date.isoformat() if station.install_date else "-",
            f"{station.expected_interval_minutes} 分钟",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    verify_note = document.add_paragraph("考证信息来自平台测站台账；现场埋设参数与仪器检定证书需在归档时补入。")
    verify_note.runs[0].font.size = Pt(9)

    document.add_heading("五、水位与雨量月报", level=1)
    water_stations = [s for s in ctx["stations"] if s.metric in {"water_level", "water_level_up", "water_level_down"}]
    for station in water_stations:
        document.add_heading(f"{station.name} 水位月报", level=2)
        grouped = _daily_values(db, station.id, station.metric, ctx["start"], ctx["end"])
        if not grouped:
            document.add_paragraph("本月无数据。")
            continue
        table = document.add_table(rows=1, cols=6)
        table.style = "Table Grid"
        for index, header in enumerate(["日期", "最低", "最高", "平均", "日末", "样本"]):
            table.rows[0].cells[index].text = header
        for day in sorted(grouped):
            values = grouped[day]
            cells = table.add_row().cells
            cells[0].text = day.isoformat()
            cells[1].text = f"{min(values):.3f}"
            cells[2].text = f"{max(values):.3f}"
            cells[3].text = f"{sum(values) / len(values):.3f}"
            cells[4].text = f"{values[-1]:.3f}"
            cells[5].text = str(len(values))

    rain_stations = [s for s in ctx["stations"] if s.metric.startswith("rainfall")]
    for station in rain_stations:
        document.add_heading(f"{station.name} 雨量月报", level=2)
        grouped = _daily_values(db, station.id, station.metric, ctx["start"], ctx["end"])
        if not grouped:
            document.add_paragraph("本月无数据。")
            continue
        table = document.add_table(rows=1, cols=3)
        table.style = "Table Grid"
        for index, header in enumerate(["日期", "日雨量（mm）", "样本"]):
            table.rows[0].cells[index].text = header
        total = 0.0
        for day in sorted(grouped):
            values = grouped[day]
            daily = values[-1] if station.metric.endswith("total") else sum(values)
            total += daily
            cells = table.add_row().cells
            cells[0].text = day.isoformat()
            cells[1].text = f"{daily:.2f}"
            cells[2].text = str(len(values))
        document.add_paragraph(f"月合计：{total:.2f} mm")

    document.add_heading("六、监测过程线", level=1)
    if ctx["charts"]:
        for chart in ctx["charts"]:
            caption = document.add_paragraph(
                f"{chart['name']}（{chart['kind']}，单位：{chart['unit'] or '-'}）"
            )
            caption.runs[0].bold = True
            document.add_picture(BytesIO(chart["png"]), width=Inches(6.2))
    else:
        document.add_paragraph("本期无可用过程线数据。")

    document.add_heading("七、安全监测", level=1)
    if ctx["safety_sections"]:
        section_table = document.add_table(rows=1, cols=6)
        section_table.style = "Table Grid"
        for index, header in enumerate(["断面", "断面编码", "坝轴线桩号(m)", "坝顶高程(m)", "断面测点", "设计浸润线折点"]):
            section_table.rows[0].cells[index].text = header
        for row in ctx["safety_sections"]:
            cells = section_table.add_row().cells
            values = [
                row["name"], row["code"],
                row["chainage"] if row["chainage"] is not None else "-",
                row["crest"] if row["crest"] is not None else "-",
                row["station_count"], row["design_points"],
            ]
            for index, value in enumerate(values):
                cells[index].text = str(value)

        document.add_heading("7.1 渗压测点本期特征值", level=2)
        station_table = document.add_table(rows=1, cols=9)
        station_table.style = "Table Grid"
        for index, header in enumerate(["断面", "测点", "沿断面位置(m)", "测点高程(m)", "最小(kPa)", "最大(kPa)", "平均(kPa)", "样本", "本期预警"]):
            station_table.rows[0].cells[index].text = header
        for row in ctx["safety_station_rows"]:
            cells = station_table.add_row().cells
            values = [
                row["section"], row["name"],
                row["offset"] if row["offset"] is not None else "-",
                row["elevation"] if row["elevation"] is not None else "-",
                row["min"], row["max"], row["avg"], row["count"], row["alarms"],
            ]
            for index, value in enumerate(values):
                cells[index].text = str(value)
        if not ctx["safety_station_rows"]:
            document.add_paragraph("本期没有归属断面的渗压测点。")

        document.add_heading("7.2 月末浸润线快照", level=2)
        phreatic_table = document.add_table(rows=1, cols=9)
        phreatic_table.style = "Table Grid"
        for index, header in enumerate(["断面", "测点", "位置(m)", "高程(m)", "渗压(kPa)", "压力水头(m)", "测压管水位(m)", "设计(m)", "差值(m)"]):
            phreatic_table.rows[0].cells[index].text = header
        for row in ctx["safety_phreatic_rows"]:
            cells = phreatic_table.add_row().cells
            values = [
                row["section"], row["name"], row["offset_m"], row["elevation"], row["pressure_kpa"],
                row["head_m"], row["water_elevation"],
                row["design_elevation"] if row["design_elevation"] is not None else "-",
                row["delta_m"] if row["delta_m"] is not None else "-",
            ]
            for index, value in enumerate(values):
                cells[index].text = str(value)
        if not ctx["safety_phreatic_rows"]:
            document.add_paragraph("月末没有可用浸润线测点。")

        document.add_heading("7.3 渗压—库水位相关摘要", level=2)
        correlation_table = document.add_table(rows=1, cols=6)
        correlation_table.style = "Table Grid"
        for index, header in enumerate(["断面", "测点", "小时样本", "相关系数 r", "回归斜率(kPa/m)", "说明"]):
            correlation_table.rows[0].cells[index].text = header
        for row in ctx["safety_correlation_rows"]:
            cells = correlation_table.add_row().cells
            values = [
                row["section"], row["name"],
                row["samples"] if row["samples"] is not None else "-",
                row["r"] if row["r"] is not None else "-",
                row["slope"] if row["slope"] is not None else "-",
                "可用" if row["available"] else (row["reason"] or "样本不足"),
            ]
            for index, value in enumerate(values):
                cells[index].text = str(value)
    safety_note = document.add_paragraph(ctx["safety_note"])
    safety_note.runs[0].font.size = Pt(9)

    document.add_heading("八、预警与巡检", level=1)
    if ctx["alarms"]:
        alarm_table = document.add_table(rows=1, cols=4)
        alarm_table.style = "Table Grid"
        for index, header in enumerate(["时间", "级别", "内容", "状态"]):
            alarm_table.rows[0].cells[index].text = header
        for alarm in ctx["alarms"]:
            cells = alarm_table.add_row().cells
            cells[0].text = alarm.triggered_at.strftime("%Y-%m-%d %H:%M")
            cells[1].text = f"{alarm.level} 级"
            cells[2].text = alarm.message
            cells[3].text = alarm.status
    else:
        document.add_paragraph("本期无预警。")
    document.add_paragraph(
        f"巡检任务 {ctx['inspection_total']} 个，已完成 {ctx['inspection_done']} 个，"
        f"逾期 {ctx['inspection_overdue']} 个。"
    )

    document.add_heading("九、结论与建议", level=1)
    if not ctx["has_measurements"]:
        document.add_paragraph("本期无有效观测数据，无法判断监测数据是否平稳；请核查测站通信、供电与数据接入后再行整编。")
    elif ctx["alarm_count"] == 0:
        document.add_paragraph("本期监测数据总体平稳，未发现超出预警阈值的观测值。")
    else:
        document.add_paragraph(
            f"本期触发预警 {ctx['alarm_count']} 条，建议结合现场巡检复核，按预案处置并跟踪销号。"
        )
    document.add_paragraph(
        f"本期平均数据完整率 {ctx['quality_average'] * 100:.1f}%；未闭环隐患 {ctx['hazard_count']} 项，"
        f"重大危险源 {ctx['risk_major']} 项。建议对完整率偏低测站核查通信与供电，"
        "对未闭环隐患和重大危险源落实管控责任人及复核时限。"
    )

    document.add_heading("十、附录", level=1)
    document.add_heading("附录 A 数据质量统计", level=2)
    quality_table = document.add_table(rows=1, cols=7)
    quality_table.style = "Table Grid"
    for index, header in enumerate(["测站", "项目", "采样间隔", "应有样本", "实际样本", "缺失", "完整率"]):
        quality_table.rows[0].cells[index].text = header
    for row in ctx["quality_rows"]:
        cells = quality_table.add_row().cells
        values = [
            row["name"], row["metric"], f"{row['interval']} 分钟", row["expected"],
            row["actual"], row["missing"], f"{row['completeness'] * 100:.1f}%",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)

    document.add_heading("附录 B 危险源与隐患清单", level=2)
    risk_table = document.add_table(rows=1, cols=6)
    risk_table.style = "Table Grid"
    for index, header in enumerate(["编号", "名称", "类别", "等级", "状态", "责任人"]):
        risk_table.rows[0].cells[index].text = header
    for risk in ctx["risks"]:
        cells = risk_table.add_row().cells
        values = [
            risk.code,
            risk.name,
            risk.category,
            ctx["risk_level_labels"].get(risk.risk_level, risk.risk_level),
            ctx["status_labels"].get(risk.status, risk.status),
            risk.responsible or "-",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    if ctx["hazards"]:
        hazard_table = document.add_table(rows=1, cols=4)
        hazard_table.style = "Table Grid"
        for index, header in enumerate(["隐患", "等级", "状态", "发现时间"]):
            hazard_table.rows[0].cells[index].text = header
        for hazard in ctx["hazards"]:
            cells = hazard_table.add_row().cells
            values = [hazard.title, hazard.severity, hazard.status, hazard.created_at.strftime("%Y-%m-%d")]
            for index, value in enumerate(values):
                cells[index].text = str(value)
    else:
        document.add_paragraph("无隐患记录。")

    document.add_heading("附录 C 堤防分段台账", level=2)
    dike_table = document.add_table(rows=1, cols=7)
    dike_table.style = "Table Grid"
    for index, header in enumerate(["编码", "名称", "桩号", "长度(km)", "级别", "风险", "责任人"]):
        dike_table.rows[0].cells[index].text = header
    for dike in ctx["dikes"]:
        cells = dike_table.add_row().cells
        values = [
            dike.code,
            dike.name,
            f"{dike.start_station}~{dike.end_station}",
            dike.length_km,
            dike.grade,
            ctx["risk_level_labels"].get(dike.risk_level, dike.risk_level),
            dike.responsible or "-",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    document.add_paragraph(f"堤防总长 {ctx['dike_length']} km；重大危险源 {ctx['risk_major']} 项。")

    document.add_heading("附录 D 异常值处理记录", level=2)
    quality_table = document.add_table(rows=1, cols=6)
    quality_table.style = "Table Grid"
    for index, header in enumerate(["时间", "测站", "指标", "数值", "质量标记", "说明"]):
        quality_table.rows[0].cells[index].text = header
    for item in ctx["quality_issue_rows"]:
        cells = quality_table.add_row().cells
        values = [item["ts"], item["station_name"], item["metric"], item["value"], item["quality"], item["note"] or "-"]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    document.add_paragraph(
        f"本期可疑值 {ctx['quality_suspect']} 条、剔除值 {ctx['quality_bad']} 条；"
        "统计与过程线仅使用质量标记为 ok 的数据。"
    )

    document.add_page_break()
    document.add_heading("十一、签署与盖章", level=1)
    sign_table = document.add_table(rows=4, cols=4)
    sign_table.style = "Table Grid"
    sign_rows = [
        ("编制人", "", "日期", ""),
        ("校核人", "", "日期", ""),
        ("审查人", "", "日期", ""),
        ("批准人", "", "日期", ""),
    ]
    for row_index, (label_a, value_a, label_b, value_b) in enumerate(sign_rows):
        cells = sign_table.rows[row_index].cells
        cells[0].text = label_a
        cells[1].text = value_a
        cells[2].text = label_b
        cells[3].text = value_b

    stamp = document.add_paragraph(f"编制单位（盖章）：{site.manager or '________________'}")
    stamp.paragraph_format.space_before = Pt(30)
    document.add_paragraph(f"报告日期：{year} 年 {month} 月 ____ 日")

    note = document.add_paragraph(
        "本报告按 SL/T 551-2024 主要表式生成，含测点考证表、监测过程线、数据质量统计、"
        "危险源与隐患清单、堤防台账及签署页。数据来源于接入测站；整编分析结论需人工复核，"
        "不作为调度决策唯一依据。正式归档时需补齐仪器检定证书、现场考证书与单位盖章。"
    )
    note.runs[0].font.size = Pt(9)

    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer


def hydrology_report_docx(db: Session, site: Site, year: int, month: int) -> BytesIO:
    """水情月报 Word：雨情、水情、预报误差、纳雨能力与预警。"""
    import base64

    from .hydrology import _hydrology_context

    ctx = _hydrology_context(db, site, year, month)
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "宋体"
    normal.font.size = Pt(10.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")

    title = document.add_heading(f"{site.name} 水情月报", level=0)
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = document.add_paragraph(f"{year} 年 {month} 月 · 生成时间 {ctx['generated_at']}")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.core_properties.title = f"{site.name} 水情月报 {year}-{month:02d}"
    document.core_properties.author = "水库管理平台"

    document.add_heading("一、雨情", level=1)
    if ctx["rain_rows"]:
        table = document.add_table(rows=1, cols=6)
        table.style = "Table Grid"
        for index, header in enumerate(["雨量站", "月雨量(mm)", "最大日雨量(mm)", "最大日雨量日期", "雨日", "有效样本"]):
            table.rows[0].cells[index].text = header
        for row in ctx["rain_rows"]:
            cells = table.add_row().cells
            for index, key in enumerate(("name", "total_mm", "max_daily_mm", "max_day", "rain_days", "samples")):
                cells[index].text = str(row[key])
        document.add_paragraph(
            f"月面雨量（算术平均）：{ctx['areal_total_mm'] if ctx['areal_total_mm'] is not None else '-'} mm；"
            f"单站最大日雨量：{ctx['max_daily_mm'] if ctx['max_daily_mm'] is not None else '-'} mm。"
        )
    else:
        document.add_paragraph("本月无有效雨量观测。")

    document.add_heading("二、水情", level=1)
    if ctx["water_rows"]:
        table = document.add_table(rows=1, cols=6)
        table.style = "Table Grid"
        for index, header in enumerate(["水位站", "月最低(m)", "月最高(m)", "月平均(m)", "月末水位(m)", "样本"]):
            table.rows[0].cells[index].text = header
        for row in ctx["water_rows"]:
            cells = table.add_row().cells
            for index, key in enumerate(("name", "min", "max", "avg", "last", "count")):
                cells[index].text = str(row[key])
        curve = ctx["capacity_curve"]
        curve_text = "已率定" if curve and curve.calibrated else ("未率定" if curve else "未录入")
        document.add_paragraph(
            f"月末蓄水量：{ctx['current_storage_wan_m3'] if ctx['current_storage_wan_m3'] is not None else '-'} 万m³，"
            f"占总库容 {ctx['storage_pct'] if ctx['storage_pct'] is not None else '-'}%；库容曲线状态：{curve_text}。"
        )
    else:
        document.add_paragraph("本月无有效水位观测。")

    document.add_heading("三、预报与误差", level=1)
    if ctx["accuracy"]:
        accuracy = ctx["accuracy"]
        document.add_paragraph(
            f"本月参与检验的预报 {accuracy['runs']} 次；MAE {accuracy['mae_m']} m，"
            f"RMSE {accuracy['rmse_m']} m，Bias {accuracy['bias_m']} m，对比样本 {accuracy['samples']} 个。"
        )
    else:
        document.add_paragraph("本月没有已到期可检验的预报留痕。")
    if ctx["run_rows"]:
        table = document.add_table(rows=1, cols=7)
        table.style = "Table Grid"
        for index, header in enumerate(["发布时间", "预见期", "雨量来源", "预见期雨量(mm)", "起报水位(m)", "预报峰值(m)", "峰值时间"]):
            table.rows[0].cells[index].text = header
        for row in ctx["run_rows"]:
            cells = table.add_row().cells
            values = [
                row["issued_at"], f"{row['hours']} h", row["rain_source"] + ("（演示）" if row["rain_is_demo"] else ""),
                row["total_rain_mm"], row["current_level"],
                row["peak_level"] if row["peak_level"] is not None else "-", row["peak_ts"],
            ]
            for index, value in enumerate(values):
                cells[index].text = str(value)
    else:
        document.add_paragraph("本月没有预报留痕。")
    document.add_paragraph(ctx["disclaimer"])

    document.add_heading("四、纳雨能力", level=1)
    rain_capacity = ctx["rain_capacity"]
    if rain_capacity and rain_capacity.get("available"):
        document.add_paragraph(
            f"剩余纳雨能力：{rain_capacity.get('capacity_mm') if rain_capacity.get('capacity_mm') is not None else '-'} mm；"
            f"剩余调蓄库容：{rain_capacity.get('remaining_storage_wan_m3')} 万m³；"
            f"径流系数：{rain_capacity.get('runoff_coeff') if rain_capacity.get('runoff_coeff') is not None else '-'}。"
        )
        if rain_capacity.get("reason"):
            document.add_paragraph(rain_capacity["reason"])
    else:
        document.add_paragraph(rain_capacity.get("reason") if rain_capacity else "缺少当前水位或汛限水位，无法估算纳雨能力。")

    document.add_heading("五、预警", level=1)
    counts = ctx["alarm_counts"]
    document.add_paragraph(
        f"本月触发预警 {counts['total']} 条，其中一级 {counts['level1']} 条、预报预警 {counts['forecast']} 条，"
        f"期末未闭环 {counts['open']} 条。"
    )
    if ctx["alarms"]:
        table = document.add_table(rows=1, cols=4)
        table.style = "Table Grid"
        for index, header in enumerate(["时间", "级别", "内容", "状态"]):
            table.rows[0].cells[index].text = header
        for alarm in ctx["alarms"]:
            cells = table.add_row().cells
            cells[0].text = alarm.triggered_at.strftime("%Y-%m-%d %H:%M")
            cells[1].text = f"{alarm.level} 级"
            cells[2].text = alarm.message
            cells[3].text = alarm.status

    document.add_heading("六、附图", level=1)
    if ctx["charts"]:
        for chart in ctx["charts"]:
            caption = document.add_paragraph(chart["title"])
            caption.runs[0].bold = True
            document.add_picture(BytesIO(base64.b64decode(chart["b64"])), width=Inches(6.2))
    else:
        document.add_paragraph("本月无可绘制的过程线。")

    document.add_page_break()
    document.add_heading("七、声明与签署", level=1)
    document.add_paragraph(ctx["disclaimer"])
    sign_table = document.add_table(rows=2, cols=4)
    sign_table.style = "Table Grid"
    for row_index, (label_a, label_b) in enumerate((("编制人", "日期"), ("校核人", "日期"))):
        cells = sign_table.rows[row_index].cells
        cells[0].text = label_a
        cells[2].text = label_b
    stamp = document.add_paragraph(f"编制单位（盖章）：{site.manager or '________________'}")
    stamp.paragraph_format.space_before = Pt(30)
    document.add_paragraph(f"报告日期：{year} 年 {month} 月 ____ 日")

    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer
