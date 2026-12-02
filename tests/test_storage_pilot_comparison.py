import csv
from copy import deepcopy
import json

import pytest

from scripts.compare_storage_pilot import compare


def test_pilot_compares_baseline_and_detects_missing_and_invalid_days(tmp_path):
    baseline = tmp_path / "baseline.csv"
    evidence = tmp_path / "evidence"
    evidence.mkdir()
    full_day = "2026-12-02"
    source = {"model_code": "storage_dispatch", "model_definition": {"template_code": "storage_dispatch"},
              "task_id": "QA", "model_id": "B1", "version": "v1",
              "time_axis": {"mode": "dated", "horizon": 2, "interval_minutes": 60, "delivery_date": full_day,
                            "timezone": "Asia/Shanghai", "interval_starts": [full_day+"T00:00:00+08:00", full_day+"T01:00:00+08:00"]},
              "inputs": {"storage": ["B1"], "delivery_date": full_day, "timezone": "Asia/Shanghai", "horizon": 2,
                         "delta_t": 1, "electricity_price": [50, 200], "initial_soc": 0, "soc_min": 0,
                         "storage_capacity": 3, "charge_power_max": 3, "discharge_power_max": 3,
                         "charge_efficiency": 1, "discharge_efficiency": 1},
              "variables": {name: {f"{name}[B1,{i}]": v for i, v in enumerate(values)} for name, values in
                            {"storage_charge": [2, 0], "storage_discharge": [0, 2], "storage_soc": [2, 0]}.items()},
              "solver": {"status": "SUCCESS", "objective_value": 300}}
    target = evidence / "result.json"
    target.write_text(json.dumps(source))
    baseline.write_text("delivery_date,baseline_profit_yuan\n2026-12-02,300\n")
    row, = compare(baseline, evidence, 0.01)
    assert row["passed"] and row["charge_mwh"] == 2 and row["recalculated_yuan"] == 300
    changed = deepcopy(source)
    changed["variables"]["storage_soc"]["storage_soc[B1,0]"] = 3
    target.write_text(json.dumps(changed))
    row, = compare(baseline, evidence, 0.01)
    assert not row["passed"] and row["violated_intervals"] == 2
    target.write_text(json.dumps(source))
    baseline.write_text("delivery_date,baseline_profit_yuan\n2026-12-02,295\n")
    row, = compare(baseline, evidence, 0.01)
    assert not row["passed"] and row["difference_yuan"] == 5
    with baseline.open("a") as handle:
        csv.writer(handle).writerow(["2026-12-03", 300])
    with pytest.raises(ValueError, match="缺少任务证据"):
        compare(baseline, evidence, 0.01)
