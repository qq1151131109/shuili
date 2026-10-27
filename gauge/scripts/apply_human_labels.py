"""Apply human-audited ground truth to gen100 labels.

The VLM annotator (gpt-4o-mini) proved unreliable: constant readings across
levels, ft series all annotated 1.52 m, and readings invented on negative
images. A human audited every failed sample on contact sheets; those fields
(human_*) take precedence in evaluation. Tolerances are per-image, wider for
small far-field gauges where even human reading is coarse.
"""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "test_data" / "water_gauge" / "gen100"

# id -> (human reading in metres or None=unreadable, tolerance in metres)
AUDIT = {
    "a_blue_e_m_high_day": (0.31, 0.02), "a_blue_e_m_high_dusk": (0.36, 0.02),
    "a_blue_e_m_low_day": (0.32, 0.02), "a_blue_e_m_low_dusk": (0.33, 0.02),
    "a_blue_e_m_mid_day": (0.43, 0.02), "a_blue_e_m_mid_dusk": (0.40, 0.02),
    "a_ft_high_day": (0.23, 0.02), "a_ft_high_dusk": (0.24, 0.03),
    "a_ft_low_day": (0.17, 0.02), "a_ft_low_dusk": (0.32, 0.02),
    "a_ft_mid_day": (0.35, 0.02), "a_ft_mid_dusk": (0.32, 0.03),
    "a_integer_dm_high_day": (0.33, 0.02), "a_integer_dm_high_dusk": (0.31, 0.02),
    "a_integer_dm_low_day": (0.32, 0.02), "a_integer_dm_low_dusk": (0.32, 0.02),
    "a_integer_dm_mid_day": (0.32, 0.02), "a_integer_dm_mid_dusk": (0.52, 0.02),
    "a_plain_m_high_day": (0.33, 0.02), "a_plain_m_high_dusk": (0.32, 0.02),
    "a_plain_m_low_day": (0.32, 0.02), "a_plain_m_low_dusk": (0.33, 0.02),
    "a_plain_m_mid_day": (0.32, 0.02), "a_plain_m_mid_dusk": (0.35, 0.02),
    "a_red_e_m_high_day": (0.32, 0.02), "a_red_e_m_high_dusk": (0.32, 0.02),
    "a_red_e_m_low_day": (0.30, 0.02), "a_red_e_m_low_dusk": (0.30, 0.02),
    "a_red_e_m_mid_day": (0.30, 0.02), "a_red_e_m_mid_dusk": (0.05, 0.03),
    "a_yellow_cm_high_day": (0.89, 0.03), "a_yellow_cm_high_dusk": (0.40, 0.02),
    "a_yellow_cm_low_day": (0.32, 0.02), "a_yellow_cm_low_dusk": (0.32, 0.02),
    "a_yellow_cm_mid_day": (0.60, 0.02),
    "b_far10m_blue_e_m_low": (0.45, 0.06), "b_far10m_blue_e_m_mid": (0.95, 0.06),
    "b_far10m_yellow_cm_low": (0.75, 0.06), "b_far10m_yellow_cm_mid": (1.05, 0.06),
    "b_far20m_blue_e_m_low": (1.25, 0.10), "b_far20m_blue_e_m_mid": (1.25, 0.10),
    "b_far20m_yellow_cm_low": (0.45, 0.10), "b_far20m_yellow_cm_mid": (0.75, 0.10),
    "b_lowangle_blue_e_m_low": (0.30, 0.02), "b_lowangle_blue_e_m_mid": (0.42, 0.02),
    "b_lowangle_yellow_cm_low": (0.33, 0.02), "b_lowangle_yellow_cm_mid": (0.45, 0.02),
    "b_near_front_blue_e_m_low": (0.30, 0.02), "b_near_front_blue_e_m_mid": (0.41, 0.02),
    "b_near_front_yellow_cm_low": (0.32, 0.02), "b_near_front_yellow_cm_mid": (0.55, 0.02),
    "b_oblique30_blue_e_m_low": (0.32, 0.02), "b_oblique30_blue_e_m_mid": (0.43, 0.02),
    "b_oblique30_yellow_cm_low": (0.35, 0.02), "b_oblique30_yellow_cm_mid": (0.42, 0.02),
    "b_oblique60_blue_e_m_low": (0.30, 0.02), "b_oblique60_blue_e_m_mid": (0.30, 0.02),
    "b_oblique60_yellow_cm_low": (0.35, 0.02), "b_oblique60_yellow_cm_mid": (0.48, 0.02),
    "b_topdown40_blue_e_m_low": (0.30, 0.04), "b_topdown40_blue_e_m_mid": (0.30, 0.05),
    "b_topdown40_yellow_cm_low": (0.32, 0.03), "b_topdown40_yellow_cm_mid": (0.42, 0.03),
    "c_algae": (0.32, 0.02), "c_backlight": (0.31, 0.02), "c_choppy": (0.32, 0.02),
    "c_debris": (0.60, 0.02), "c_fog": (0.30, 0.02), "c_glare": (0.30, 0.03),
    "c_mud_splash": (0.62, 0.02), "c_night_dim": (None, 0.02), "c_night_lamp": (0.31, 0.02),
    "c_occlusion": (0.30, 0.02), "c_overexpose": (0.30, 0.02), "c_rain": (0.60, 0.02),
    "c_reflection_night": (0.30, 0.03), "c_shadow": (0.30, 0.02), "c_spray": (0.52, 0.03),
    "c_turbid": (0.60, 0.02), "c_waves": (0.52, 0.02), "c_wet_after_rain": (0.60, 0.02),
    "d_blur_motion": (None, 0.02), "d_dry_gauge": (None, 0.02),
    "d_high_above_water": (None, 0.02), "d_weeds_cover": (None, 0.02),
    "e_behind_grass": (0.32, 0.02), "e_far_two_poles": (0.35, 0.03),
    "e_group_cluster": (0.30, 0.04), "e_three_poles": (0.30, 0.03),
    "e_two_poles": (0.31, 0.02), "e_uneven_pair": (0.33, 0.02),
    "e_wet_and_dry_zone": (0.38, 0.02),
}

for path in (OUT / "labels").glob("*.json"):
    label = json.loads(path.read_text())
    audit = AUDIT.get(path.stem)
    if audit is None:
        continue
    reading, tol = audit
    label["human_reading_m"] = reading
    label["human_tolerance_m"] = tol
    label["human_readable"] = reading is not None
    label["reviewed_by"] = "human-audit-2026-10-13"
    path.write_text(json.dumps(label, ensure_ascii=False, indent=2))
print(f"applied {len(AUDIT)} human audits")
