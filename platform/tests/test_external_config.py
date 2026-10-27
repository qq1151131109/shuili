from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_external_config.py"


def run_checker(tmp_path: Path, content: str) -> subprocess.CompletedProcess[str]:
    env_file = tmp_path / ".env.external"
    env_file.write_text(content, encoding="utf-8")
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--env-file", str(env_file), "--json"],
        capture_output=True,
        text=True,
        env={"PATH": os.environ.get("PATH", "")},
        timeout=30,
    )


COMPLETE = """
VOICE_PROVIDER=generic
VOICE_WEBHOOK_URL=https://voice.internal/api/call
VOICE_API_KEY=very-secret-token
VOICE_CALLER_ID=0571-12345678
VOICE_RECEIVERS=13800000000
GB28181_WVP_URL=http://wvp.internal:18080
GB28181_WVP_USERNAME=readonly
GB28181_WVP_PASSWORD=very-secret-password
GB28181_SIP_ID=34020000002000000001
GB28181_SIP_DOMAIN=3402000000
GB28181_DEVICE_ID=34020000001320000001
GB28181_CHANNEL_ID=34020000001320000001
FALSE_ALARM_WINDOW_START=2026-11-01
FALSE_ALARM_WINDOW_END=2026-11-30
FALSE_ALARM_OWNER=值班组
SOAK_WINDOW_START=2026-11-01T00:00:00+08:00
SOAK_WINDOW_END=2026-11-04T00:00:00+08:00
SOAK_OWNER=运维组
"""


def test_complete_external_config_is_ready_without_printing_secrets(tmp_path: Path) -> None:
    result = run_checker(tmp_path, COMPLETE)
    assert result.returncode == 0, result.stdout + result.stderr
    payload = json.loads(result.stdout)
    assert payload["ready"] is True
    assert not payload["missing"]
    assert "very-secret-token" not in result.stdout
    assert "very-secret-password" not in result.stdout


def test_missing_external_config_reports_required_keys(tmp_path: Path) -> None:
    result = run_checker(tmp_path, "VOICE_PROVIDER=generic\n")
    assert result.returncode == 2
    payload = json.loads(result.stdout)
    assert payload["ready"] is False
    assert "VOICE_WEBHOOK_URL" in payload["missing"]
    assert "GB28181_WVP_URL" in payload["missing"]
    assert "SOAK_WINDOW_START" in payload["missing"]


def test_placeholder_external_config_is_not_ready(tmp_path: Path) -> None:
    result = run_checker(tmp_path, COMPLETE.replace("very-secret-token", "replace-with-secret"))
    assert result.returncode == 3
    payload = json.loads(result.stdout)
    assert payload["ready"] is False
    assert "VOICE_API_KEY" in payload["placeholders"]
