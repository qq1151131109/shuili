"""指标元数据：同一测站可能上报多个物理量，单位与中文名按指标区分。"""

from __future__ import annotations

METRIC_UNITS = {
    "water_level": "m",
    "water_level_up": "m",
    "water_level_down": "m",
    "rainfall": "mm",
    "rainfall_1h": "mm",
    "rainfall_24h": "mm",
    "rainfall_5min": "mm",
    "rainfall_total": "mm",
    "pore_pressure": "kPa",
    "displacement": "mm",
    "displacement_e": "mm",
    "displacement_n": "mm",
    "displacement_u": "mm",
    "flow": "m³/s",
    "outflow_total": "m³/s",
    "seepage_flow": "L/s",
    "weir_head": "m",
    "battery_voltage": "V",
    "gate": "%",
    "gate_load": "kN",
    "gate_state": "-",
    "gate_limit": "-",
    "power_status": "-",
    "soil_moisture": "%",
    "evaporation": "mm",
    "groundwater": "m",
    "video": "-",
}

METRIC_LABELS = {
    "water_level": "水位",
    "water_level_up": "坝上水位",
    "water_level_down": "下游水位",
    "rainfall": "雨量",
    "rainfall_1h": "1小时雨量",
    "rainfall_24h": "24小时雨量",
    "rainfall_5min": "5分钟雨量",
    "rainfall_total": "累计雨量",
    "pore_pressure": "渗压",
    "displacement": "位移",
    "displacement_e": "东向位移",
    "displacement_n": "北向位移",
    "displacement_u": "垂向位移",
    "flow": "流量",
    "outflow_total": "总出库流量",
    "seepage_flow": "坝后渗流量",
    "weir_head": "量水堰水位",
    "battery_voltage": "电池电压",
    "gate": "闸门开度",
    "gate_load": "启闭机荷重",
    "gate_state": "闸门启闭状态",
    "gate_limit": "闸门限位",
    "power_status": "备用电源状态",
    "soil_moisture": "墒情",
    "evaporation": "蒸发量",
    "groundwater": "地下水位",
    "video": "视频",
}


def unit_for(metric: str, fallback: str = "") -> str:
    return METRIC_UNITS.get(metric, fallback)


def label_for(metric: str) -> str:
    return METRIC_LABELS.get(metric, metric)
