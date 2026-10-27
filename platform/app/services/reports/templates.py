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

<h2>六、预警与巡检</h2>
<table><tr><th>时间</th><th>级别</th><th>内容</th><th>状态</th></tr>
{% for a in alarms %}
<tr><td>{{ a.triggered_at }}</td><td>{{ a.level }} 级</td><td>{{ a.message }}</td><td>{{ a.status }}</td></tr>
{% else %}
<tr><td colspan="4">本期无预警</td></tr>
{% endfor %}
</table>
<p class="note">巡检任务：{{ inspection_total }} 个，已完成 {{ inspection_done }} 个，逾期 {{ inspection_overdue }} 个。</p>

<h2>七、附录</h2>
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

<h2>八、结论与建议</h2>
{% if not has_measurements %}
<p>本期无有效观测数据，无法判断监测数据是否平稳；请核查测站通信、供电与数据接入后再行整编。</p>
{% else %}
<p>本期监测数据总体{{ '平稳' if alarm_count == 0 else '存在异常，建议结合现场巡检复核' }}。{{ '未发现超出预警阈值的观测值。' if alarm_count == 0 else '已触发预警 ' ~ alarm_count ~ ' 条，请按预案处置并跟踪复核。' }}</p>
{% endif %}
<p>本期平均数据完整率 {{ (quality_average * 100) | round(1) }}%；未闭环隐患 {{ hazard_count }} 项，重大危险源 {{ risk_major }} 项。建议对完整率偏低测站核查通信与供电，对未闭环隐患和重大危险源落实管控责任人及复核时限。</p>
<p class="note">本报告由平台自动生成，数据来源于接入测站。整编分析结论需人工复核，不作为调度决策唯一依据。</p>

<h2>九、签署与盖章</h2>
<div class="sign">
  <div><b>编制人</b><br><br>日期：____年__月__日</div>
  <div><b>校核人</b><br><br>日期：____年__月__日</div>
  <div><b>审查人</b><br><br>日期：____年__月__日</div>
  <div><b>批准人</b><br><br>日期：____年__月__日</div>
</div>
<div class="stamp">编制单位（盖章）：{{ site.manager or '____________' }}<br>报告日期：{{ year }} 年 {{ month }} 月 __ 日</div>
</body></html>"""
)
