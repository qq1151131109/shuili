from __future__ import annotations

import threading
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.config import platform_now
from app.db import SessionLocal
from app.models import (
    AuditLog,
    Hazard,
    InspectionPoint,
    InspectionRecord,
    InspectionRoute,
    InspectionTask,
    Site,
    User,
)
from app.security import create_access_token


@pytest.fixture
def inspection_scope(client):
    """使用独立水库和账号，避免大批任务影响共享测试库中的既有用例。"""
    tag = uuid4().hex[:10]
    with SessionLocal() as db:
        sites = [Site(code=f"IW-{tag}-{i}", name=f"巡检回归水库{i}") for i in range(2)]
        db.add_all(sites)
        db.flush()
        points = [
            InspectionPoint(site_id=site.id, code="P1", name="坝顶", qr_token=f"IW-{tag}-{i}")
            for i, site in enumerate(sites)
        ]
        db.add_all(points)
        db.flush()
        routes = [
            InspectionRoute(site_id=site.id, name="日常巡检路线", point_ids=[point.id])
            for site, point in zip(sites, points)
        ]
        db.add_all(routes)
        users = {
            role: User(
                username=f"iw-{role}-{tag}", password_hash="unused", role=role,
                site_ids=[sites[0].id],
            )
            for role in ("manager", "inspector", "viewer")
        }
        users["empty"] = User(
            username=f"iw-empty-{tag}", password_hash="unused", role="manager", site_ids=[],
        )
        db.add_all(users.values())
        db.commit()
        return SimpleNamespace(
            sites=[site.id for site in sites],
            routes=[route.id for route in routes],
            points=[point.id for point in points],
            username=users["manager"].username,
            headers={
                role: {"Authorization": f"Bearer {create_access_token(user)}"}
                for role, user in users.items()
            },
        )


def add_task(scope, index=0, **overrides):
    with SessionLocal() as db:
        values = dict(site_id=scope.sites[index], route_id=scope.routes[index])
        values.update(overrides)
        task = InspectionTask(**values)
        db.add(task)
        db.commit()
        return task.id


def add_hazard(scope, index=0, **overrides):
    with SessionLocal() as db:
        values = dict(site_id=scope.sites[index], title="坝坡渗水")
        values.update(overrides)
        hazard = Hazard(**values)
        db.add(hazard)
        db.commit()
        return hazard.id


def task_ids(client, scope, **params):
    response = client.get(
        "/api/inspection/tasks", params=params, headers=scope.headers["manager"],
    )
    assert response.status_code == 200, response.text
    assert isinstance(response.json(), list)
    return [row["id"] for row in response.json()]


def test_active_cursor_over_100_and_deep_link(client, inspection_scope):
    scope = inspection_scope
    now = platform_now()
    with SessionLocal() as db:
        active = [
            InspectionTask(
                site_id=scope.sites[0], route_id=scope.routes[0],
                status=("pending", "in_progress", "overdue")[i % 3],
                # created_at 故意与 ID 逆序，验证游标始终按 ID 排序。
                created_at=now - timedelta(minutes=i),
                due_at=now - timedelta(days=2) if i % 3 == 0 else None,
            )
            for i in range(125)
        ]
        db.add_all(active)
        db.flush()
        expected = sorted([task.id for task in active], reverse=True)
        # 新完成任务占满未经筛选的首页，旧 active 必须仍能全部翻出。
        db.add_all([
            InspectionTask(
                site_id=scope.sites[0], route_id=scope.routes[0], status="done",
                created_at=now + timedelta(minutes=i), due_at=now - timedelta(days=1),
            )
            for i in range(150)
        ])
        db.commit()

    legacy = task_ids(client, scope)
    assert len(legacy) == 100
    assert not set(legacy) & set(expected)
    assert legacy == sorted(legacy, reverse=True)

    params = {"status": "active"}
    rows = []
    page_lengths = []
    for _ in range(4):
        response = client.get(
            "/api/inspection/tasks", params=params, headers=scope.headers["manager"],
        )
        assert response.status_code == 200, response.text
        page = response.json()
        if not page:
            break
        page_lengths.append(len(page))
        rows.extend(page)
        params["before_id"] = page[-1]["id"]
    else:
        pytest.fail("任务游标没有结束")
    assert page_lengths == [100, 25]
    assert [row["id"] for row in rows] == expected
    assert len({row["id"] for row in rows}) == 125
    assert task_ids(client, scope, status="pending,in_progress,overdue", limit=500) == expected

    detail = client.get(
        f"/api/inspection/tasks/{expected[-1]}", headers=scope.headers["viewer"],
    )
    assert detail.status_code == 200, detail.text
    assert detail.json() == rows[-1]
    assert detail.json()["status"] == "overdue"
    assert client.get(
        "/api/inspection/tasks/999999999", headers=scope.headers["viewer"],
    ).status_code == 404


def test_overdue_is_calculated_before_filtering_and_limit(client, inspection_scope, monkeypatch):
    scope = inspection_scope
    now = platform_now().replace(microsecond=0)
    monkeypatch.setattr("app.api.inspections.platform_now", lambda: now)
    old = now - timedelta(days=1)
    future = now + timedelta(days=1)
    pending_overdue = add_task(scope, status="pending", due_at=old)
    progress_overdue = add_task(scope, status="in_progress", due_at=old)
    marked_overdue = add_task(scope, status="overdue", due_at=old)
    done = add_task(scope, status="done", due_at=old)
    pending = add_task(scope, status="pending", due_at=future)
    progress = add_task(scope, status="in_progress", due_at=None)
    boundary = add_task(scope, status="pending", due_at=now)

    assert task_ids(client, scope, status="overdue", limit=2) == [marked_overdue, progress_overdue]
    assert task_ids(client, scope, status="overdue", before_id=progress_overdue, limit=2) == [pending_overdue]
    assert task_ids(client, scope, status="pending") == [boundary, pending]
    assert task_ids(client, scope, status="in_progress") == [progress]
    assert task_ids(client, scope, status="done") == [done]
    assert task_ids(client, scope, status="overdue,done") == [done, marked_overdue, progress_overdue, pending_overdue]
    repeated = client.get(
        "/api/inspection/tasks", params=[("status", "pending"), ("status", "in_progress")],
        headers=scope.headers["manager"],
    )
    assert repeated.status_code == 200, repeated.text
    assert [row["id"] for row in repeated.json()] == [boundary, progress, pending]

    # 独立详情无需先访问列表，也必须返回动态状态；done 永不变为 overdue。
    deep_link = add_task(scope, status="in_progress", due_at=old)
    for task_id, expected in ((deep_link, "overdue"), (done, "done"), (boundary, "pending")):
        response = client.get(f"/api/inspection/tasks/{task_id}", headers=scope.headers["viewer"])
        assert response.status_code == 200, response.text
        assert response.json()["status"] == expected


def test_mine_combines_with_status_scope_and_cursor(client, inspection_scope):
    scope = inspection_scope
    mine = add_task(scope, assignee=scope.username)
    mine_done = add_task(scope, assignee=scope.username, status="done")
    add_task(scope, assignee=f"{scope.username}-other")
    add_task(scope, assignee="")
    add_task(scope, index=1, assignee=scope.username)
    assert task_ids(client, scope, mine=True) == [mine_done, mine]
    assert task_ids(client, scope, mine=True, status="active") == [mine]
    assert task_ids(client, scope, mine=True, before_id=mine_done) == [mine]
    assert len(task_ids(client, scope, mine=False)) == 4


def test_task_permissions_and_records_route(client, inspection_scope, admin_headers):
    scope = inspection_scope
    mine = add_task(scope)
    other = add_task(scope, index=1)
    for role in ("manager", "inspector", "viewer"):
        headers = scope.headers[role]
        for path in (
            f"/api/inspection/tasks/{other}",
            f"/api/inspection/tasks/{other}/records",
            f"/api/inspection/tasks?site_id={scope.sites[1]}",
        ):
            assert client.get(path, headers=headers).status_code == 403
        assert client.get(f"/api/inspection/tasks/{mine}", headers=headers).status_code == 200
    assert task_ids(client, scope) == [mine]
    assert client.get("/api/inspection/tasks", headers=scope.headers["empty"]).json() == []
    assert client.get(f"/api/inspection/tasks/{mine}", headers=scope.headers["empty"]).status_code == 403
    assert client.get(f"/api/inspection/tasks/{other}", headers=admin_headers).status_code == 200
    assert client.get(f"/api/inspection/tasks/{mine}").status_code == 401
    assert client.get("/api/inspection/tasks").status_code == 401

    records_path = f"/api/inspection/tasks/{mine}/records"
    assert client.get(records_path, headers=scope.headers["viewer"]).json() == []
    record = client.post(
        records_path,
        json={"point_id": scope.points[0], "note": "坝顶检查正常", "client_uuid": uuid4().hex},
        headers=scope.headers["inspector"],
    )
    assert record.status_code == 201, record.text
    assert client.get(records_path, headers=scope.headers["viewer"]).json() == [record.json()]
    assert client.get(f"/api/inspection/tasks/{mine}", headers=scope.headers["viewer"]).json()["status"] == "done"


@pytest.mark.parametrize("status", ["pending", "in_progress", "overdue"])
def test_overdue_records_accept_legacy_queue_without_start(client, inspection_scope, status):
    scope = inspection_scope
    task_id = add_task(scope, status=status, due_at=platform_now() - timedelta(days=1))
    assert client.get(
        f"/api/inspection/tasks/{task_id}", headers=scope.headers["inspector"],
    ).json()["status"] == "overdue"
    path = f"/api/inspection/tasks/{task_id}/records"
    payload = {
        "point_id": scope.points[0], "status": "abnormal", "note": "",
        "client_uuid": uuid4().hex, "create_hazard": True,
    }
    first = client.post(path, json=payload, headers=scope.headers["inspector"])
    assert first.status_code == 201, first.text
    repeated = client.post(path, json=payload, headers=scope.headers["inspector"])
    assert repeated.status_code == 200, repeated.text
    assert repeated.json() == first.json()
    assert client.get(path, headers=scope.headers["viewer"]).json() == [first.json()]
    with SessionLocal() as db:
        assert db.get(InspectionTask, task_id).status == "done"
        hazards = db.scalars(select(Hazard).where(Hazard.task_id == task_id)).all()
        assert len(hazards) == 1
        assert hazards[0].description == "巡检发现异常"


def test_concurrent_same_client_uuid_keeps_exactly_one_record(client, inspection_scope):
    """两个离线终端同时同步同一条记录：预检会同时放行，靠唯一索引兜底成幂等。

    顺序重复（先 201 后 200）上面已覆盖；这里用线程栅栏制造真实的并发窗口，
    断言无论交错如何，服务端只落一条、且每个终端都拿到同一条记录的幂等响应。
    """
    scope = inspection_scope
    task_id = add_task(scope)
    path = f"/api/inspection/tasks/{task_id}/records"
    shared_uuid = uuid4().hex
    payload = {
        "point_id": scope.points[0], "status": "normal", "note": "并发重复提交",
        "client_uuid": shared_uuid,
    }
    workers = 4
    barrier = threading.Barrier(workers)
    results: list = [None] * workers

    def submit(index: int) -> None:
        barrier.wait(timeout=10)
        results[index] = client.post(path, json=payload, headers=scope.headers["inspector"])

    threads = [threading.Thread(target=submit, args=(index,)) for index in range(workers)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    assert all(result is not None for result in results), results

    statuses = sorted(result.status_code for result in results)
    assert statuses == [200, 200, 200, 201], [(r.status_code, r.text[:120]) for r in results if r]
    record_ids = {result.json()["id"] for result in results}
    assert len(record_ids) == 1, record_ids

    with SessionLocal() as db:
        rows = db.scalars(
            select(InspectionRecord).where(InspectionRecord.client_uuid == shared_uuid)
        ).all()
        assert len(rows) == 1
        assert db.get(InspectionTask, task_id).status == "done"


@pytest.mark.parametrize("params", [
    {"status": "unknown"}, {"status": "pending,unknown"},
    {"mine": "invalid"}, {"before_id": 0}, {"before_id": "invalid"},
    {"limit": 0}, {"limit": 501},
])
def test_task_filter_validation(client, inspection_scope, params):
    response = client.get(
        "/api/inspection/tasks", params=params, headers=inspection_scope.headers["manager"],
    )
    assert response.status_code == 422, response.text


@pytest.mark.parametrize("payload", [
    {}, {"note": None}, {"note": ""}, {"note": " \t\r\n\u3000 "}, {"note": "说" * 2001},
])
def test_hazard_close_rejects_empty_or_long_note(client, inspection_scope, payload):
    scope = inspection_scope
    hazard_id = add_hazard(scope)
    response = client.post(
        f"/api/inspection/hazards/{hazard_id}/close", json=payload, headers=scope.headers["manager"],
    )
    assert response.status_code == 422, response.text
    with SessionLocal() as db:
        hazard = db.get(Hazard, hazard_id)
        assert (hazard.status, hazard.close_note, hazard.closed_at) == ("open", "", None)


@pytest.mark.parametrize("note,status", [("已", "open"), ("整改完成", "rectifying"), ("说" * 2000, "open")])
def test_hazard_close_trims_preserves_evidence_and_audits(client, inspection_scope, note, status):
    scope = inspection_scope
    hazard_id = add_hazard(scope, status=status)
    patch = client.patch(
        f"/api/inspection/hazards/{hazard_id}",
        json={"rectification": "已按设计要求处理并复测"},
        headers=scope.headers["manager"],
    )
    assert patch.status_code == 200, patch.text
    path = f"/api/inspection/hazards/{hazard_id}/close"
    first = client.post(path, json={"note": f" \t{note}\n\u3000"}, headers=scope.headers["manager"])
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "closed"
    assert first.json()["close_note"] == note
    assert first.json()["closed_at"] is not None
    for repeated_note in (note, "覆盖已有说明"):
        repeated = client.post(path, json={"note": repeated_note}, headers=scope.headers["manager"])
        assert repeated.status_code == 409, repeated.text
    with SessionLocal() as db:
        hazard = db.get(Hazard, hazard_id)
        assert hazard.close_note == note
        assert hazard.closed_at.isoformat() == first.json()["closed_at"]
        logs = db.scalars(select(AuditLog).where(AuditLog.path == path).order_by(AuditLog.id)).all()
        assert [log.status_code for log in logs] == [200, 409, 409]
        assert all(log.username == scope.username and log.method == "POST" for log in logs)


def test_hazard_close_permissions_and_legacy_closed(client, inspection_scope):
    scope = inspection_scope
    mine = add_hazard(scope)
    other = add_hazard(scope, index=1)
    for role in ("inspector", "viewer", "empty"):
        assert client.post(
            f"/api/inspection/hazards/{mine}/close", json={"note": "已整改"}, headers=scope.headers[role],
        ).status_code == 403
    assert client.post(
        f"/api/inspection/hazards/{other}/close", json={"note": "已整改"}, headers=scope.headers["manager"],
    ).status_code == 403
    assert client.post(
        "/api/inspection/hazards/999999999/close", json={"note": "已整改"}, headers=scope.headers["manager"],
    ).status_code == 404
    legacy_time = platform_now() - timedelta(days=10)
    closed = add_hazard(scope, status="closed", close_note="历史验收说明", closed_at=legacy_time)
    assert client.post(
        f"/api/inspection/hazards/{closed}/close", json={"note": "替换历史说明"}, headers=scope.headers["manager"],
    ).status_code == 409
    with SessionLocal() as db:
        assert db.get(Hazard, closed).close_note == "历史验收说明"
        assert db.get(Hazard, closed).closed_at == legacy_time
        assert db.get(Hazard, mine).status == db.get(Hazard, other).status == "open"
