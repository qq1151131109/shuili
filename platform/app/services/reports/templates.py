"""整编报告 HTML 模板，独立于生成逻辑，便于审阅和替换。"""

from jinja2 import Environment

INTEGRITY_TEMPLATE = Environment(autoescape=True).from_string(
    """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>{{ site.name }} 监测资料整编报告（{{ year }}年{{ month }}月）</title>
<style>
  body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:32px;color:#1f2937;}
  h1{font-size:22px;text-align:center;margin-bottom:4px}
  h2{font-size:16px;margin-top:28px;border-left:4px solid #1f4e78;padding-left:8px}
  .meta{text-align:center;color:#6b7280;margin-bottom:24px}
  table{border-collapse:collapse;width:100%;margin-top:8px;font-size:13px}
  th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:center}
  th{background:#1f4e78;color:#fff}
  .note{color:#6b7280;font-size:12px;margin-top:8px}
  .kpi{display:flex;gap:12px;margin-top:8px}
  .kpi div{flex:1;border:1px solid #e5e7eb;border-radius:6px;padding:10px}
  .kpi b{display:block;font-size:20px;color:#1f4e78}
  .chart{width:100%;max-width:760px;border:1px solid #e5e7eb;border-radius:6px;margin:8px 0}
  .sign{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
  .sign div{border:1px solid #d1d5db;padding:14px;min-height:72px}
  .stamp{margin-top:18px;text-align:right;color:#6b7280}
</style></head><body>
<h1>{{ site.name }} 监测资料整编报告</h1>
<div class="meta">{{ year }} 年 {{ month }} 月 · 生成时间 {{ generated_at }}</div>

<h2>一、工程基本情况</h2>
<table>
<tr><th>水库编码</th><td>{{ site.code }}</td><th>所在地区</th><td>{{ site.region }}</td></tr>
<tr><th>工程规模</th><td>{{ site.reservoir_type }}</td><th>坝型</th><td>{{ site.dam_type }}</td></tr>
<tr><th>总库容（万m³）</th><td>{{ site.total_capacity or '-' }}</td><th>最大坝高（m）</th><td>{{ site.dam_height or '-' }}</td></tr>
<tr><th>汛限水位</th><td>{{ site.flood_limit_level or '-' }}</td><th>设计洪水位</th><td>{{ site.design_flood_level or '-' }}</td></tr>
<tr><th>安全类别</th><td>{{ site.safety_category or '-' }}</td><th>管理单位</th><td>{{ site.manager or '-' }}</td></tr>
</table>

<h2>二、监测概况</h2>
<div class="kpi">
  <div><b>{{ station_count }}</b>测站数量</div>
  <div><b>{{ measurement_count }}</b>本期观测数</div>
  <div><b>{{ alarm_count }}</b>本期预警</div>
  <div><b>{{ hazard_count }}</b>未闭环隐患</div>
  <div><b>{{ (quality_average * 100) | round(1) }}%</b>平均完整率</div>
</div>

<h2>三、测站统计</h2>
<table><tr><th>测站</th><th>监测项目</th><th>单位</th><th>最小</th><th>最大</th><th>平均</th><th>样本</th></tr>
{% for row in station_stats %}
<tr><td>{{ row.name }}</td><td>{{ row.metric }}</td><td>{{ row.unit }}</td><td>{{ row.min }}</td><td>{{ row.max }}</td><td>{{ row.avg }}</td><td>{{ row.count }}</td></tr>
{% endfor %}
</table>

<h2>四、测点考证表</h2>
<table><tr><th>测站</th><th>编码</th><th>项目</th><th>单位</th><th>厂商/型号</th><th>量程</th><th>精度</th><th>安装日期</th><th>采样间隔</th></tr>
{% for station in stations %}
<tr><td>{{ station.name }}</td><td>{{ station.code }}</td><td>{{ station.metric }}</td><td>{{ station.unit }}</td><td>{{ station.manufacturer }} {{ station.model }}</td><td>{{ station.range_min if station.range_min is not none else '-' }}~{{ station.range_max if station.range_max is not none else '-' }}</td><td>{{ station.accuracy or '-' }}</td><td>{{ station.install_date or '-' }}</td><td>{{ station.expected_interval_minutes }} 分钟</td></tr>
{% endfor %}
</table>
<p class="note">考证信息来自平台测站台账；现场埋设参数与仪器检定证书需在归档时补入。</p>

<h2>五、监测过程线</h2>
{% for chart in charts %}
<p><b>{{ chart.name }}</b>（{{ chart.kind }}，{{ chart.unit }}）</p>
<img class="chart" src="data:image/png;base64,{{ chart.b64 }}" alt="{{ chart.name }} 过程线">
{% else %}
<p class="note">本期无可用过程线数据。</p>
{% endfor %}

<h2>六、安全监测</h2>
{% if safety_sections %}
<table><tr><th>断面</th><th>断面编码</th><th>坝轴线桩号(m)</th><th>坝顶高程(m)</th><th>断面测点</th><th>设计浸润线折点</th></tr>
{% for row in safety_sections %}
<tr><td>{{ row.name }}</td><td>{{ row.code }}</td><td>{{ row.chainage if row.chainage is not none else '-' }}</td><td>{{ row.crest if row.crest is not none else '-' }}</td><td>{{ row.station_count }}</td><td>{{ row.design_points }}</td></tr>
{% endfor %}
</table>
<h3>6.1 渗压测点本期特征值</h3>
<table><tr><th>断面</th><th>测点</th><th>沿断面位置(m)</th><th>测点高程(m)</th><th>最小(kPa)</th><th>最大(kPa)</th><th>平均(kPa)</th><th>样本</th><th>本期预警</th></tr>
{% for row in safety_station_rows %}
<tr><td>{{ row.section }}</td><td>{{ row.name }}</td><td>{{ row.offset if row.offset is not none else '-' }}</td><td>{{ row.elevation if row.elevation is not none else '-' }}</td><td>{{ row.min }}</td><td>{{ row.max }}</td><td>{{ row.avg }}</td><td>{{ row.count }}</td><td>{{ row.alarms }}</td></tr>
{% else %}
<tr><td colspan="9">本期没有归属断面的渗压测点</td></tr>
{% endfor %}
</table>
<h3>6.2 月末浸润线快照</h3>
<table><tr><th>断面</th><th>测点</th><th>位置(m)</th><th>高程(m)</th><th>渗压(kPa)</th><th>压力水头(m)</th><th>测压管水位(m)</th><th>设计(m)</th><th>差值(m)</th></tr>
{% for row in safety_phreatic_rows %}
<tr><td>{{ row.section }}</td><td>{{ row.name }}</td><td>{{ row.offset_m }}</td><td>{{ row.elevation }}</td><td>{{ row.pressure_kpa }}</td><td>{{ row.head_m }}</td><td>{{ row.water_elevation }}</td><td>{{ row.design_elevation if row.design_elevation is not none else '-' }}</td><td>{{ row.delta_m if row.delta_m is not none else '-' }}</td></tr>
{% else %}
<tr><td colspan="9">月末没有可用浸润线测点</td></tr>
{% endfor %}
</table>
<h3>6.3 渗压—库水位相关摘要</h3>
<table><tr><th>断面</th><th>测点</th><th>小时样本</th><th>相关系数 r</th><th>回归斜率(kPa/m)</th><th>说明</th></tr>
{% for row in safety_correlation_rows %}
<tr><td>{{ row.section }}</td><td>{{ row.name }}</td><td>{{ row.samples if row.samples is not none else '-' }}</td><td>{{ row.r if row.r is not none else '-' }}</td><td>{{ row.slope if row.slope is not none else '-' }}</td><td>{{ '可用' if row.available else (row.reason or '样本不足') }}</td></tr>
{% endfor %}
</table>
<p class="note">{{ safety_note }}</p>
{% else %}
<p class="note">{{ safety_note }}</p>
{% endif %}

<h2>七、预警与巡检</h2>
<table><tr><th>时间</th><th>级别</th><th>内容</th><th>状态</th></tr>
{% for a in alarms %}
<tr><td>{{ a.triggered_at }}</td><td>{{ a.level }} 级</td><td>{{ a.message }}</td><td>{{ a.status }}</td></tr>
{% else %}
<tr><td colspan="4">本期无预警</td></tr>
{% endfor %}
</table>
<p class="note">巡检任务：{{ inspection_total }} 个，已完成 {{ inspection_done }} 个，逾期 {{ inspection_overdue }} 个。</p>

<h2>八、附录</h2>
<h3>附录 A 数据质量统计</h3>
<table><tr><th>测站</th><th>项目</th><th>采样间隔</th><th>应有样本</th><th>实际样本</th><th>缺失</th><th>完整率</th></tr>
{% for row in quality_rows %}
<tr><td>{{ row.name }}</td><td>{{ row.metric }}</td><td>{{ row.interval }} 分钟</td><td>{{ row.expected }}</td><td>{{ row.actual }}</td><td>{{ row.missing }}</td><td>{{ (row.completeness * 100) | round(1) }}%</td></tr>
{% endfor %}
</table>

<h3>附录 B 危险源与隐患清单</h3>
<table><tr><th>编号</th><th>名称</th><th>类别</th><th>等级</th><th>状态</th><th>责任人</th></tr>
{% for risk in risks %}
<tr><td>{{ risk.code }}</td><td>{{ risk.name }}</td><td>{{ risk.category }}</td><td>{{ risk_level_labels.get(risk.risk_level, risk.risk_level) }}</td><td>{{ status_labels.get(risk.status, risk.status) }}</td><td>{{ risk.responsible }}</td></tr>
{% else %}
<tr><td colspan="6">未登记危险源</td></tr>
{% endfor %}
</table>
<table style="margin-top:8px"><tr><th>隐患</th><th>等级</th><th>状态</th><th>发现时间</th></tr>
{% for hazard in hazards %}
<tr><td>{{ hazard.title }}</td><td>{{ hazard.severity }}</td><td>{{ hazard.status }}</td><td>{{ hazard.created_at }}</td></tr>
{% else %}
<tr><td colspan="4">无隐患记录</td></tr>
{% endfor %}
</table>

<h3>附录 C 堤防分段台账</h3>
<table><tr><th>编码</th><th>名称</th><th>桩号</th><th>长度(km)</th><th>级别</th><th>风险</th><th>责任人</th></tr>
{% for dike in dikes %}
<tr><td>{{ dike.code }}</td><td>{{ dike.name }}</td><td>{{ dike.start_station }}~{{ dike.end_station }}</td><td>{{ dike.length_km }}</td><td>{{ dike.grade }}</td><td>{{ risk_level_labels.get(dike.risk_level, dike.risk_level) }}</td><td>{{ dike.responsible }}</td></tr>
{% else %}
<tr><td colspan="7">未建立堤防分段台账</td></tr>
{% endfor %}
</table>
<p class="note">堤防总长 {{ dike_length }} km；重大危险源 {{ risk_major }} 项。</p>

<h3>附录 D 异常值处理记录</h3>
<table><tr><th>时间</th><th>测站</th><th>指标</th><th>数值</th><th>质量标记</th><th>说明</th></tr>
{% for item in quality_issue_rows %}
<tr><td>{{ item.ts }}</td><td>{{ item.station_name }}</td><td>{{ item.metric }}</td><td>{{ item.value }}</td><td>{{ item.quality }}</td><td>{{ item.note or '-' }}</td></tr>
{% else %}
<tr><td colspan="6">本期无人工或自动标记的异常值</td></tr>
{% endfor %}
</table>
<p class="note">本期可疑值 {{ quality_suspect }} 条、剔除值 {{ quality_bad }} 条；统计与过程线仅使用质量标记为 ok 的数据。</p>

<h2>九、结论与建议</h2>
{% if not has_measurements %}
<p>本期无有效观测数据，无法判断监测数据是否平稳；请核查测站通信、供电与数据接入后再行整编。</p>
{% else %}
<p>本期监测数据总体{{ '平稳' if alarm_count == 0 else '存在异常，建议结合现场巡检复核' }}。{{ '未发现超出预警阈值的观测值。' if alarm_count == 0 else '已触发预警 ' ~ alarm_count ~ ' 条，请按预案处置并跟踪复核。' }}</p>
{% endif %}
<p>本期平均数据完整率 {{ (quality_average * 100) | round(1) }}%；未闭环隐患 {{ hazard_count }} 项，重大危险源 {{ risk_major }} 项。建议对完整率偏低测站核查通信与供电，对未闭环隐患和重大危险源落实管控责任人及复核时限。</p>
<p class="note">本报告由平台自动生成，数据来源于接入测站。整编分析结论需人工复核，不作为调度决策唯一依据。</p>

<h2>十、签署与盖章</h2>
<div class="sign">
  <div><b>编制人</b><br><br>日期：____年__月__日</div>
  <div><b>校核人</b><br><br>日期：____年__月__日</div>
  <div><b>审查人</b><br><br>日期：____年__月__日</div>
  <div><b>批准人</b><br><br>日期：____年__月__日</div>
</div>
<div class="stamp">编制单位（盖章）：{{ site.manager or '____________' }}<br>报告日期：{{ year }} 年 {{ month }} 月 __ 日</div>
</body></html>"""
)


HYDROLOGY_TEMPLATE = Environment(autoescape=True).from_string(
    """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>{{ site.name }} 水情月报（{{ year }}年{{ month }}月）</title>
<style>
  body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:32px;color:#1f2937;}
  h1{font-size:22px;text-align:center;margin-bottom:4px}
  h2{font-size:16px;margin-top:26px;border-left:4px solid #1f4e78;padding-left:8px}
  .meta{text-align:center;color:#6b7280;margin-bottom:20px}
  table{border-collapse:collapse;width:100%;margin-top:8px;font-size:13px}
  th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:center}
  th{background:#1f4e78;color:#fff}
  .note{color:#6b7280;font-size:12px;margin-top:8px}
  .warn{color:#b45309;font-size:12px;margin-top:8px}
  .kpi{display:flex;gap:12px;margin-top:10px;flex-wrap:wrap}
  .kpi div{flex:1;min-width:170px;border:1px solid #e5e7eb;border-radius:6px;padding:10px}
  .kpi b{display:block;font-size:20px;color:#1f4e78}
  .chart{width:100%;max-width:760px;border:1px solid #e5e7eb;border-radius:6px;margin:8px 0}
  .sign{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
  .sign div{border:1px solid #d1d5db;padding:14px;min-height:72px}
  .stamp{margin-top:18px;text-align:right;color:#6b7280}
</style></head><body>
<h1>{{ site.name }} 水情月报</h1>
<div class="meta">{{ year }} 年 {{ month }} 月 · 生成时间 {{ generated_at }}</div>

<h2>一、雨情</h2>
{% if rain_rows %}
<table><tr><th>雨量站</th><th>月雨量（mm）</th><th>最大日雨量（mm）</th><th>最大日雨量日期</th><th>雨日（≥0.1mm）</th><th>有效样本</th></tr>
{% for row in rain_rows %}
<tr><td>{{ row.name }}</td><td>{{ row.total_mm }}</td><td>{{ row.max_daily_mm }}</td><td>{{ row.max_day }}</td><td>{{ row.rain_days }}</td><td>{{ row.samples }}</td></tr>
{% endfor %}
</table>
<div class="kpi">
  <div><b>{{ areal_total_mm if areal_total_mm is not none else '—' }}</b>月面雨量（mm，算术平均）</div>
  <div><b>{{ max_daily_mm if max_daily_mm is not none else '—' }}</b>单站最大日雨量（mm）</div>
</div>
<p class="note">月面雨量为各雨量站月累计雨量的算术平均；站点稀疏时只反映趋势，不是专业面雨量分析成果。</p>
{% else %}
<p class="note">本月无有效雨量观测，无法统计雨情。</p>
{% endif %}

<h2>二、水情</h2>
{% if water_rows %}
<table><tr><th>水位站</th><th>月最低（m）</th><th>月最高（m）</th><th>月平均（m）</th><th>月末水位（m）</th><th>样本</th></tr>
{% for row in water_rows %}
<tr><td>{{ row.name }}</td><td>{{ row.min }}</td><td>{{ row.max }}</td><td>{{ row.avg }}</td><td>{{ row.last }}</td><td>{{ row.count }}</td></tr>
{% endfor %}
</table>
<div class="kpi">
  <div><b>{{ current_storage_wan_m3 if current_storage_wan_m3 is not none else '—' }}</b>月末蓄水量（万m³）</div>
  <div><b>{{ storage_pct if storage_pct is not none else '—' }}{{ '%' if storage_pct is not none else '' }}</b>占总库容</div>
  <div><b>{{ '已率定' if capacity_curve and capacity_curve.calibrated else ('未率定' if capacity_curve else '未录入') }}</b>库容曲线状态</div>
</div>
{% if current_storage_wan_m3 is not none and not (capacity_curve and capacity_curve.calibrated) %}
<p class="warn">蓄水量由未率定库容曲线换算，存在系统偏差，只作趋势参考。</p>
{% endif %}
{% else %}
<p class="note">本月无有效水位观测。</p>
{% endif %}

<h2>三、预报与误差</h2>
{% if accuracy %}
<div class="kpi">
  <div><b>{{ accuracy.runs }}</b>本月参与检验的预报次数</div>
  <div><b>{{ accuracy.mae_m }}</b>平均绝对误差 MAE（m）</div>
  <div><b>{{ accuracy.rmse_m }}</b>均方根误差 RMSE（m）</div>
  <div><b>{{ accuracy.bias_m }}</b>平均偏差 Bias（m）</div>
  <div><b>{{ accuracy.samples }}</b>对比样本</div>
</div>
{% else %}
<p class="note">本月没有已到期可检验的预报留痕，误差统计从下次记录预报后开始积累。</p>
{% endif %}
{% if run_rows %}
<table><tr><th>发布时间</th><th>预见期</th><th>雨量来源</th><th>预见期雨量（mm）</th><th>起报水位（m）</th><th>预报峰值（m）</th><th>峰值时间</th></tr>
{% for run in run_rows %}
<tr><td>{{ run.issued_at }}</td><td>{{ run.hours }} h</td><td>{{ run.rain_source }}{{ '（演示）' if run.rain_is_demo else '' }}</td><td>{{ run.total_rain_mm }}</td><td>{{ run.current_level }}</td><td>{{ run.peak_level if run.peak_level is not none else '—' }}</td><td>{{ run.peak_ts }}</td></tr>
{% endfor %}
</table>
<p class="note">仅列本月最近 {{ run_rows | length }} 次预报留痕，共 {{ run_count }} 次；{{ accuracy_note }}</p>
{% else %}
<p class="note">本月没有预报留痕。</p>
{% endif %}
<p class="warn">{{ disclaimer }}</p>

<h2>四、纳雨能力</h2>
{% if rain_capacity and rain_capacity.available %}
<div class="kpi">
  <div><b>{{ rain_capacity.capacity_mm if rain_capacity.capacity_mm is not none else '—' }}</b>剩余纳雨能力（mm）</div>
  <div><b>{{ rain_capacity.remaining_storage_wan_m3 }}</b>剩余调蓄库容（万m³）</div>
  <div><b>{{ rain_capacity.runoff_coeff if rain_capacity.runoff_coeff is not none else '—' }}</b>采用径流系数</div>
</div>
<p class="note">{{ rain_capacity.reason or '按库容曲线、集雨面积和径流系数估算，未计入前期土壤含水量与降雨时空分布。' }}</p>
{% else %}
<p class="note">{{ rain_capacity.reason if rain_capacity else '缺少当前水位或汛限水位，无法估算纳雨能力。' }}</p>
{% endif %}

<h2>五、预警</h2>
<p>本月触发预警 {{ alarm_counts.total }} 条，其中一级 {{ alarm_counts.level1 }} 条、预报预警 {{ alarm_counts.forecast }} 条，期末未闭环 {{ alarm_counts.open }} 条。</p>
{% if alarms %}
<table><tr><th>时间</th><th>级别</th><th>内容</th><th>状态</th></tr>
{% for alarm in alarms %}
<tr><td>{{ alarm.triggered_at.strftime('%m-%d %H:%M') }}</td><td>{{ alarm.level }} 级</td><td>{{ alarm.message }}</td><td>{{ alarm.status }}</td></tr>
{% endfor %}
</table>
{% else %}
<p class="note">本月无预警。</p>
{% endif %}

<h2>六、附图</h2>
{% for chart in charts %}
<p><b>{{ chart.title }}</b></p>
<img class="chart" src="data:image/png;base64,{{ chart.b64 }}" alt="{{ chart.title }}">
{% else %}
<p class="note">本月无可绘制的过程线。</p>
{% endfor %}

<h2>七、声明与签署</h2>
<p class="warn">{{ disclaimer }}</p>
<div class="sign">
  <div><b>编制人</b><br><br>日期：____年__月__日</div>
  <div><b>校核人</b><br><br>日期：____年__月__日</div>
</div>
<div class="stamp">编制单位（盖章）：{{ site.manager or '____________' }}<br>报告日期：{{ year }} 年 {{ month }} 月 __ 日</div>
</body></html>"""
)


BRIEFING_TEMPLATE = Environment(autoescape=True).from_string(
    """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>{{ site.name }} 值班一页纸</title>
<style>
  @page{size:A4;margin:6mm}
  body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;padding:4px;color:#1f2937;background:#f5f7f9;font-size:10px}
  .sheet{max-width:210mm;margin:0 auto;background:#fff;padding:4px 10px;border:1px solid #dbe3ea;border-radius:4px}
  h1{font-size:18px;text-align:center;margin:0 0 2px}
  .meta{text-align:center;color:#6b7280;margin-bottom:8px}
  h2{font-size:12.5px;margin:5px 0 3px;border-left:4px solid #1f4e78;padding-left:8px}
  table{border-collapse:collapse;width:100%;font-size:10px}
  th,td{border:1px solid #d1d5db;padding:1px 4px;text-align:center}
  th{background:#1f4e78;color:#fff;font-weight:600}
  .kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:3px}
  .kpi div{border:1px solid #e5e7eb;border-radius:4px;padding:3px}
  .kpi span{display:block;color:#6b7280}
  .kpi b{display:block;font-size:13px;color:#1f4e78;margin-top:1px}
  .conclusion{border:1px solid #bcd5e6;background:#f2f8fc;border-radius:4px;padding:6px;line-height:1.45}
  .warn{color:#b45309}
  .note{color:#6b7280;font-size:9px;line-height:1.3}
  .sign{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:6px}
  .sign div{border:1px solid #d1d5db;padding:3px;min-height:28px}
  @media print{body{background:#fff;padding:0}.sheet{border:none;max-width:none;padding:0}}
</style></head><body><div class="sheet">
<h1>{{ site.name }} 值班一页纸</h1>
<div class="meta">{{ site.code }} · {{ site.region or '—' }} · 简报时段 {{ period_label }} · 生成时间 {{ generated_at }}</div>

<h2>一、当前水情</h2>
<div class="kpi">
  <div><span>库水位</span><b>{{ current_level if current_level is not none else '—' }} m</b></div>
  <div><span>距汛限</span><b>{{ flood_gap_text }}</b></div>
  <div><span>蓄水量</span><b>{{ current_storage_wan_m3 if current_storage_wan_m3 is not none else '—' }} 万m³</b></div>
  <div><span>水位趋势</span><b>{{ trend_text }}</b></div>
</div>
<p class="note">水位观测时间 {{ water_ts or '—' }}；蓄水量由{{ '已率定' if capacity_curve and capacity_curve.calibrated else '未率定' }}库容曲线换算。</p>

<h2>二、雨情</h2>
<table><tr><th>时段</th><th>面雨量（mm）</th><th>说明</th></tr>
<tr><td>近 1 小时</td><td>{{ observed_totals['1h'] if observed_totals else '—' }}</td><td rowspan="3">实况面雨量按{{ areal_method }}估算</td></tr>
<tr><td>近 3 小时</td><td>{{ observed_totals['3h'] if observed_totals else '—' }}</td></tr>
<tr><td>近 24 小时</td><td>{{ observed_totals['24h'] if observed_totals else '—' }}</td></tr>
<tr><td>未来 1 小时（预报）</td><td>{{ forecast_totals['1h'] if forecast_totals else '—' }}</td><td rowspan="3">预报雨量来源：{{ rain_source_label or '暂无有效预报' }}</td></tr>
<tr><td>未来 3 小时（预报）</td><td>{{ forecast_totals['3h'] if forecast_totals else '—' }}</td></tr>
<tr><td>未来 24 小时（预报）</td><td>{{ forecast_totals['24h'] if forecast_totals else '—' }}</td></tr>
</table>
{% if rain_forecast_note %}<p class="note">{{ rain_forecast_note }}</p>{% endif %}

<h2>三、预报结论</h2>
{% if forecast %}
<div class="kpi">
  <div><span>预计最高水位</span><b>{{ forecast.peak_level }} m</b></div>
  <div><span>峰值时间</span><b>{{ forecast.peak_ts }}</b></div>
  <div><span>预见期</span><b>{{ forecast.hours }} h</b></div>
  <div><span>预见期雨量</span><b>{{ forecast.rain_total_mm }} mm</b></div>
</div>
<p class="note">模型：{{ forecast.model_label or forecast.model }}；起报水位 {{ forecast.current_level }} m；{{ forecast.flood_text }}</p>
{% else %}
<p class="note">{{ forecast_reason or '当前没有可用的预报成果。' }}</p>
{% endif %}

<h2>四、纳雨能力</h2>
<p>{{ capacity_text }}</p>

<h2>五、值班与叫应</h2>
{% if duty.today %}
<div class="kpi">
  <div><span>带班领导</span><b>{{ duty.today.leader or '未填' }}</b></div>
  <div><span>联系电话</span><b>{{ duty.today.leader_phone or '—' }}</b></div>
  <div><span>近 7 天叫应率</span><b>{{ duty.callout_rate_text }}</b></div>
  <div><span>未应答</span><b>{{ duty.unanswered|length }} 条</b></div>
</div>
<p class="note">值班人员：{{ duty.today.members or '未填' }}；班次：{{ shift_type_labels.get(duty.today.shift_type, duty.today.shift_type) }}；状态：{{ shift_status_labels.get(duty.today.status, duty.today.status) }}。</p>
{% else %}
<p class="warn">今日未安排值班，请补登值班表和交接班记录。</p>
{% endif %}
<p class="note">近 7 天通知 {{ duty.callout_notified }} 人，人工登记应答 {{ duty.callout_answered }} 人；通知发送成功不计为应答。</p>
{% if duty.unanswered %}<p class="warn">未应答：{% for item in duty.unanswered %}{{ item.person_name }}{% if not loop.last %}、{% endif %}{% endfor %}。</p>{% endif %}

<h2>六、调度与应急</h2>
{% if dispatch.plan %}
<p>生效调度计划：{{ dispatch.plan.plan_year }} 年{{ dispatch.plan_type_label }}；汛限 {{ dispatch.plan.flood_limit_level if dispatch.plan.flood_limit_level is not none else '—' }} m，正常蓄水位 {{ dispatch.plan.normal_level if dispatch.plan.normal_level is not none else '—' }} m，最大下泄 {{ dispatch.plan.max_discharge if dispatch.plan.max_discharge is not none else '—' }} m³/s。</p>
{% else %}<p class="warn">未登记生效调度计划。</p>{% endif %}
<p>执行中/待回令指令 {{ dispatch.open_orders|length }} 条；待批准或待执行操作票 {{ dispatch.pending_tickets }} 张{% if dispatch.last_operation %}；最近执行：{{ dispatch.last_operation.gate_name }} {{ dispatch.last_operation.before_opening_pct if dispatch.last_operation.before_opening_pct is not none else '—' }}% → {{ dispatch.last_operation.after_opening_pct if dispatch.last_operation.after_opening_pct is not none else '—' }}%（{{ dispatch.last_operation.executed_at.strftime('%m-%d %H:%M') if dispatch.last_operation.executed_at else '—' }}）{% endif %}。</p>
{% if dispatch.open_orders %}
<p>待回令/执行中指令：{% for order in dispatch.open_orders %}{{ order.order_no }} {{ order.title }}（{{ dispatch_status_labels.get(order.status, order.status) }}）{% if not loop.last %}；{% endif %}{% endfor %}。</p>
{% endif %}
<p>应急响应中 {{ emergency.active_count }} 起{% if emergency.active %}：{% for item in emergency.active %}{{ item.title }}（{{ level_labels.get(item.level, item.level) }}，{{ item.command_lead or '未填指挥' }}）{% if not loop.last %}；{% endif %}{% endfor %}{% endif %}。</p>
<p class="note">预案 {{ emergency.plan_count }} 份（原件 {{ emergency.plan_files }}），演练 {{ emergency.drill_count }} 次（原件 {{ emergency.drill_files }}）。{% if emergency.gaps %}{{ emergency.gaps|join('；') }}。{% endif %}</p>

<h2>七、预警与工程状态</h2>
<p>未闭环预警 {{ alarm_counts.open }} 条（一级 {{ alarm_counts.level1 }} 条，预报预警 {{ alarm_counts.forecast }} 条）；测站在线 {{ station_online }}/{{ station_total }}；巡检待办 {{ inspection.open }} 个（逾期 {{ inspection.overdue }} 个），未闭环隐患 {{ inspection.hazards_open }} 项{% if gate_text %}；{{ gate_text }}{% endif %}。</p>
{% if alarms %}
<table><tr><th>时间</th><th>级别</th><th>内容</th><th>状态</th></tr>
{% for alarm in alarms %}
<tr><td>{{ alarm.triggered_at.strftime('%m-%d %H:%M') }}</td><td>{{ alarm.level }} 级</td><td>{{ alarm.message }}</td><td>{{ alarm_status_labels.get(alarm.status, alarm.status) }}</td></tr>
{% endfor %}
</table>
{% endif %}

<h2>八、值班结论</h2>
<div class="conclusion">{{ conclusion }}</div>
<p class="warn">{{ disclaimer }}</p>

<h2>九、签批</h2>
<div class="sign">
  <div><b>值班人</b><br><br>日期：____年__月__日</div>
  <div><b>审核人</b><br><br>日期：____年__月__日</div>
  <div><b>带班领导</b><br><br>日期：____年__月__日</div>
</div>
<p class="note">本值班一页纸由平台根据已接入测站、预报留痕、值班叫应、调度与应急记录自动生成，供值班会商参考；对外发布须按《水文条例》由有权机构统一发布。</p>
</div></body></html>"""
)
