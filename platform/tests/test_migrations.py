from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
from pathlib import Path

PLATFORM_DIR = Path(__file__).resolve().parents[1]


def test_alembic_upgrade_head_creates_schema(tmp_path):
    db_path = tmp_path / "migrate.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite:///{db_path}"}
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=PLATFORM_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    with sqlite3.connect(db_path) as connection:
        tables = {
            row[0]
            for row in connection.execute("select name from sqlite_master where type='table'")
        }
    assert "alembic_version" in tables
    assert {
        "sites",
        "stations",
        "measurements",
        "alarm_rules",
        "alarms",
        "ingest_batches",
        "inspection_points",
        "inspection_tasks",
        "inspection_records",
        "hazards",
        "users",
        "audit_logs",
        "notification_logs",
        "management_records",
        "dike_segments",
        "risk_sources",
        "emergency_resources",
        "disposal_records",
        "assets",
        "asset_events",
        "maintenance_orders",
        "safety_appraisals",
        "knowledge_docs",
        "province_push_logs",
        "discharge_curves",
        "spare_parts",
        "service_contracts",
        "station_instruments",
        "platform_check_plans",
        "platform_check_runs",
        "service_leases",
        "video_channels",
        "gauge_calibrations",
        "gauge_readings",
        "capacity_curves",
        "forecast_runs",
        "gate_operations",
        "dispatch_plans",
        "dispatch_orders",
        "duty_shifts",
        "callout_records",
        "emergency_events",
        "supply_plans",
        "release_records",
        "ecological_flow_settings",
        "assessment_indicators",
        "assessment_manual_scores",
        "assessment_runs",
        "supervision_tasks",
        "supervision_issues",
        "dam_defect_records",
        "decommission_requests",
        "termite_points",
        "termite_checks",
        "intrusion_events",
        "dam_break_targets",
    } <= tables
    columns = {
        row[1]
        for row in connection.execute("pragma table_info(inspection_records)")
    }
    assert "client_uuid" in columns
    site_columns = {
        row[1]
        for row in connection.execute("pragma table_info(sites)")
    }
    assert {"dead_level", "catchment_area_km2", "surface_area_km2"} <= site_columns
    user_columns = {row[1] for row in connection.execute("pragma table_info(users)")}
    assert {"failed_attempts", "locked_until", "password_changed_at"} <= user_columns
    measurement_columns = {
        row[1] for row in connection.execute("pragma table_info(measurements)")
    }
    assert {"quality_note", "quality_updated_by", "quality_updated_at"} <= measurement_columns
    order_columns = {
        row[1] for row in connection.execute("pragma table_info(maintenance_orders)")
    }
    assert "responded_at" in order_columns
    asset_columns = {row[1] for row in connection.execute("pragma table_info(assets)")}
    assert {"monthly_fee", "sim_number", "fee_expires_on", "doc_url", "manual_url"} <= asset_columns
    station_columns = {row[1] for row in connection.execute("pragma table_info(stations)")}
    assert {"address", "datum", "management_unit", "observer", "ledger_updated_at"} <= station_columns
    rule_columns = {row[1] for row in connection.execute("pragma table_info(alarm_rules)")}
    assert {
        "rule_type",
        "window_minutes",
        "trend_points",
        "lead_minutes",
        "rate_operator",
        "rate_threshold",
        "suppress_lower",
        "escalate_minutes",
    } <= rule_columns
    alarm_columns = {row[1] for row in connection.execute("pragma table_info(alarms)")}
    assert {
        "trigger_kind",
        "baseline_value",
        "trend_slope",
        "projected_value",
        "projected_at",
        "escalated_at",
        "escalation_count",
    } <= alarm_columns
    channel_columns = {
        row[1] for row in connection.execute("pragma table_info(video_channels)")
    }
    assert "preview_video_path" in channel_columns
    reading_columns = {row[1] for row in connection.execute("pragma table_info(gauge_readings)")}
    assert "measurement_id" in reading_columns
    operation_columns = {row[1] for row in connection.execute("pragma table_info(gate_operations)")}
    assert {"operation_type", "target_opening_pct", "after_opening_pct", "status", "approver", "dispatch_order_id"} <= operation_columns
    knowledge_columns = {row[1] for row in connection.execute("pragma table_info(knowledge_docs)")}
    assert {"file_url", "file_name"} <= knowledge_columns
    management_columns = {row[1] for row in connection.execute("pragma table_info(management_records)")}
    assert "file_name" in management_columns
    measurement_indexes = {
        row[1] for row in connection.execute("pragma index_list(measurements)")
    }
    assert "uq_measurement_station_metric_ts" in measurement_indexes
    curve_columns = {row[1] for row in connection.execute("pragma table_info(discharge_curves)")}
    assert {"gate_station_id", "opening_reference_pct"} <= curve_columns
    hazard_columns = {row[1] for row in connection.execute("pragma table_info(hazards)")}
    assert {
        "responsible", "due_at", "rectification", "maintenance_order_id",
        "evidence_url", "evidence_name", "closed_by",
    } <= hazard_columns
    assert "closed_by" in {row[1] for row in connection.execute("pragma table_info(alarms)")}
    callout_columns = {row[1] for row in connection.execute("pragma table_info(callout_records)")}
    assert "answer_method" in callout_columns
    plan_columns = {row[1] for row in connection.execute("pragma table_info(dispatch_plans)")}
    assert {"file_url", "file_name"} <= plan_columns
    run_columns = {row[1] for row in connection.execute("pragma table_info(forecast_runs)")}
    assert {"adjustments", "adjust_note", "adjusted_by", "adjusted_at"} <= run_columns
    release_columns = {row[1] for row in connection.execute("pragma table_info(release_records)")}
    assert {"measure_method", "evidence_url", "evidence_name"} <= release_columns
    eco_columns = {row[1] for row in connection.execute("pragma table_info(ecological_flow_settings)")}
    assert {"approval_no", "approved_on", "file_url", "file_name"} <= eco_columns
    termite_columns = {row[1] for row in connection.execute("pragma table_info(termite_points)")}
    assert "device_status" in termite_columns
    assert "status" not in termite_columns
    indicator_columns = {row[1] for row in connection.execute("pragma table_info(assessment_indicators)")}
    assert {"site_id", "code", "weight", "method", "source_key", "enabled"} <= indicator_columns
    run_columns = {row[1] for row in connection.execute("pragma table_info(assessment_runs)")}
    assert {"total_score", "grade", "included_weight", "detail"} <= run_columns
    defect_columns = {row[1] for row in connection.execute("pragma table_info(dam_defect_records)")}
    assert {"level", "defect_types", "authority", "restriction", "status"} <= defect_columns
    intrusion_columns = {row[1] for row in connection.execute("pragma table_info(intrusion_events)")}
    assert {"channel_id", "event_type", "confidence", "source", "handled_at"} <= intrusion_columns
