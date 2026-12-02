from datetime import datetime, timedelta
from hashlib import sha256
from io import BytesIO
import errno
import json
import os
from pathlib import Path
import secrets
from zipfile import ZipFile

from docx import Document
import pytest

from app.storage.memory_store import STORE
from scripts.runtime_backup import backup, restore

DAY = "2026-12-02"
ZONE = "Asia/Shanghai"
START = datetime.fromisoformat(DAY + "T00:00:00+08:00")


def starts(count, minutes):
    return [(START + timedelta(minutes=i * minutes)).isoformat() for i in range(count)]


def valid(response):
    assert response.is_success, response.text[:1200]
    return response.json()


@pytest.fixture
def identities(monkeypatch, tmp_path):
    roles = ("operator", "reviewer", "auditor", "admin")
    tokens = {role: secrets.token_urlsafe(32) for role in roles}
    path = tmp_path / "principals.json"
    path.write_text(json.dumps({"principals": [
        {"id": role + "-acceptance", "role": role, "token_sha256": sha256(token.encode()).hexdigest()}
        for role, token in tokens.items()
    ]}))
    monkeypatch.setenv("OPTIFORGE_IDENTITIES_FILE", str(path))
    return {role: {"Authorization": "Bearer " + token} for role, token in tokens.items()}


def test_fixed_calendar_inputs_result_and_signed_archive(client, identities, tmp_path, monkeypatch):
    op, rev, audit = (identities[role] for role in ("operator", "reviewer", "auditor"))
    runtime = {"delivery_date": DAY, "timezone": ZONE, "interval_starts": starts(96, 15)}
    call = {"model_code": "contract_spot_exposure_v1", "async_run": False, "runtime_parameters": runtime}
    assert client.get("/api/models").status_code == 401
    assert client.get("/api/llm/config", headers=op).status_code == 403
    assert client.post("/api/tasks", headers=audit, json=call).status_code == 403
    before = set(STORE.tasks)
    for replacement in (starts(95, 15), [starts(96, 15)[0]] * 96, starts(97, 15)[1:]):
        bad = {**call, "runtime_parameters": {**runtime, "interval_starts": replacement}}
        assert client.post("/api/tasks", headers=op, json=bad).status_code == 422
    for bad in ({**call, "parameters": {"delivery_date": "2026-12-03"}},
                {**call, "runtime_parameters": {**runtime, "timezone": "Bad/Unknown"}}):
        assert client.post("/api/tasks", headers=op, json=bad).status_code == 422
    assert set(STORE.tasks) == before
    task = valid(client.post("/api/tasks", headers=op, json=call))
    assert task["status"] == "SUCCESS"
    path = "/api/tasks/" + task["id"]
    result = valid(client.get(path + "/result", headers=audit))
    axis = result["time_axis"]
    assert axis["interval_starts"] == runtime["interval_starts"] and axis["end"] == "2026-12-03T00:00:00+08:00"
    assert task["runtime_parameters"]["time_axis"] == axis
    report = valid(client.post(path + "/report", headers=op, json={"comment": "逐点核量"}))
    rid = report["id"]
    decision = "/api/reports/" + rid + "/decision"
    assert client.post(decision, headers=op, json={"decision": "approve"}).status_code == 403
    assert client.post(decision, headers=rev, json={"decision": "reject"}).status_code == 422
    assert valid(client.post(decision, headers=rev, json={"decision": "reject", "comment": "请补充口径"}))["status"] == "rejected"
    replaced = valid(client.post(path + "/report", headers=op, json={"comment": "已补充逐点对账"}))
    assert replaced["revision"] == 2 and replaced["id"] != rid
    endpoint = "/api/reports/" + replaced["id"]
    signed = valid(client.post(endpoint + "/decision", headers=rev, json={"decision": "approve", "comment": "已核对"}))
    assert signed["status"] == "approved" and signed["events"][-1]["actor"] == "reviewer-acceptance"
    assert client.post(endpoint + "/decision", headers=rev, json={"decision": "reject", "comment": "late"}).status_code == 409
    file = client.get(endpoint + "/download", headers=audit)
    assert file.status_code == 200 and sha256(file.content).hexdigest() == signed["artifact_sha256"]
    doc = Document(BytesIO(file.content))
    cells = [c.text for table in doc.tables for row in table.rows for c in row.cells]
    assert task["id"] in cells and "reviewer-acceptance" in cells and "元" in cells
    evidence = client.get(endpoint + "/download?format=json", headers=audit)
    assert sha256(evidence.content).hexdigest() == signed["digest"]
    assert evidence.json()["time_axis"] == axis and evidence.json()["solver"]["objective_value"] == result["objective_value"]
    assert [r["id"] for r in valid(client.get("/api/reports/archive", headers=audit))] == [replaced["id"]]
    output = tmp_path / "safe.zip"
    backup(STORE.persistence_path, output)
    restored = tmp_path / "recovered"
    restore(output, restored)
    restored_store = restored / "runtime_store.json"
    assert json.loads(restored_store.read_bytes())["tasks"][task["id"]]["status"] == "SUCCESS"
    monkeypatch.setattr(STORE, "_persistence_path", restored_store)
    assert client.get(endpoint + "/download", headers=audit).content == file.content


def test_named_admin_cannot_approve_own_report(client, identities):
    admin = identities["admin"]
    task = valid(client.post("/api/tasks", headers=admin, json={"model_code": "economic_dispatch", "async_run": False}))
    report = valid(client.post("/api/tasks/" + task["id"] + "/report", headers=admin, json={}))
    assert report["can_review"] is False
    response = client.post("/api/reports/" + report["id"] + "/decision", headers=admin, json={"decision": "approve"})
    assert response.status_code == 403


def test_hourly_positions_and_quarter_hour_value(client):
    quarters, hours = starts(8, 15), starts(2, 60)
    rows = [{"start": t, "load_mwh": load, "price_yuan_per_mwh": price}
            for t, load, price in zip(quarters, [1,2,3,4,20,30,35,35], [100,200,300,400,0,0,0,0])]
    locked = [{"start": t, "contract_mwh": 100} for t in hours]
    data = {"delivery_date": DAY, "timezone": ZONE, "hours": 2, "intervals": rows, "locked_positions": locked}
    assert valid(client.post("/api/market/reconcile", json=data))["load_value_yuan"] == 3000
    for row in rows[:4]:
        row["load_mwh"] = 20
    output = valid(client.post("/api/market/reconcile", json=data))
    assert [(r["locked_contract_mwh"], r["surplus_mwh"], r["shortage_mwh"]) for r in output["hourly"]] == [(100,20,0),(100,0,20)]
    assert output["source"]["locked_positions"] == locked
    assert client.post("/api/tasks", json={"model_code":"contract_spot_exposure_v1","runtime_parameters":{"locked_positions":locked}}).status_code == 422


def test_write_failure_readiness_and_single_writer(client, monkeypatch, tmp_path):
    from app.services.storage_health import hold_writer
    monkeypatch.setenv("OPTIFORGE_STRICT_STORAGE", "1")
    with hold_writer(tmp_path / "exclusive.json"):
        with pytest.raises(RuntimeError):
            hold_writer(tmp_path / "exclusive.json")
    STORE.save_runtime()
    saved = STORE.persistence_path.read_bytes()
    original = os.replace
    def no_space(src, dst):
        if Path(dst) == STORE.persistence_path:
            raise OSError(errno.ENOSPC, "acceptance disposable full volume")
        return original(src, dst)
    monkeypatch.setattr(STORE, "persistence_failed", False)
    monkeypatch.setattr(os, "replace", no_space)
    response = client.post("/api/tasks", json={"model_code": "economic_dispatch", "async_run": False})
    assert response.status_code == client.get("/health/ready").status_code == 503
    assert client.get("/api/tasks").status_code == 503
    assert STORE.persistence_path.read_bytes() == saved


def test_restoration_rejects_corruption_and_existing_target(tmp_path):
    store = tmp_path / "runtime_store.json"
    store.write_text('{"tasks": {}, "models": {}}')
    good = tmp_path / "backup.zip"
    backup(store, good)
    with pytest.raises(FileExistsError):
        restore(good, tmp_path)
    bad = tmp_path / "invalid.zip"
    with ZipFile(good) as source, ZipFile(bad, "w") as target:
        target.writestr("manifest.json", source.read("manifest.json"))
        target.writestr("runtime.json", b"{}")
    with pytest.raises(ValueError):
        restore(bad, tmp_path / "bad")
    assert not (tmp_path / "bad").exists()


def test_compiler_binds_dimension_named_iterators(client):
    request = {"formula": "power[unit,time] >= 1", "formula_type": "constraint", "symbols": {
        "sets": {"unit": {"values": ["A","B","C"]}, "time": {"values": [0,1,2,3]}},
        "variables": [{"code": "power", "dimension": ["unit","time"]}]}}
    result = valid(client.post("/api/formulas/expand", json=request))
    assert result["status"] == "compile_valid"
    assert result["estimated_expansion"]["constraint_count"] == 12
    assert result["scope"] == [{"alias": k, "set": k} for k in ("unit","time")]
