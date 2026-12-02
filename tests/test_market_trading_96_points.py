from __future__ import annotations

from copy import deepcopy

import pytest

from app.builders.pyomo_builder import PyomoModelBuilder
from app.explain.result_formatter import SolveResultFormatter
from app.services.template_service import template_library
from app.solvers.highs_adapter import HiGHSAdapter
from app.templates.power_templates import get_template


_SOLVE_CACHE: dict[str, tuple[dict, dict, dict]] = {}


def _solve_template(code: str):
    if code in _SOLVE_CACHE:
        return deepcopy(_SOLVE_CACHE[code])
    template = get_template(code)
    params = deepcopy(template["sample_runtime_parameters"])
    model, context = PyomoModelBuilder().build(template, params)
    result = HiGHSAdapter().solve(model, time_limit_seconds=60)
    assert result.status == "optimal", result
    formatted = SolveResultFormatter().format(code, result, context)
    _SOLVE_CACHE[code] = (template, params, formatted)
    return deepcopy(_SOLVE_CACHE[code])


def test_market_trading_default_samples_are_96_point_day_ahead() -> None:
    for code in ["contract_spot_exposure_v1", "retail_da_spot_bidding_v1"]:
        template = get_template(code)
        sample = template["sample_runtime_parameters"]

        assert sample["horizon"] == 96
        assert sample["delta_t"] == 0.25
        assert sample["time"] == list(range(96))
        assert len(sample["time_labels"]) == 96
        assert sample["time_labels"][0] == "00:00"
        assert sample["time_labels"][-1] == "23:45"

        time_set = next(item for item in template["sets"] if item["code"] == "time")
        assert time_set["time_granularity"] == 15
        assert template_library._template_time_granularity(template) == "15min"

    retail_sample = get_template("retail_da_spot_bidding_v1")["sample_runtime_parameters"]
    assert retail_sample["time_volume"] == list(range(97))


@pytest.mark.parametrize("code", ["contract_spot_exposure_v1", "retail_da_spot_bidding_v1"])
def test_market_task_rejects_conflicting_time_inputs_before_creating_a_task(client, code) -> None:
    from app.storage.memory_store import STORE

    before = set(STORE.tasks)
    for field, bad in (("delta_t", 1), ("interval_minutes", 60), ("time_step_seconds", 3600), ("time_labels", ["00:00"] * 96)):
        response = client.post("/api/tasks", json={"model_code": code, "runtime_parameters": {field: bad}})
        assert response.status_code == 422, response.text
        assert response.json()["detail"]["errors"][0]["field"] == field
    for payload in (
        {"interval_minutes": 60, "runtime_parameters": {"interval_minutes": 15}},
        {"parameters": {"delta_t": 1}, "runtime_parameters": {"delta_t": 0.25}},
    ):
        response = client.post("/api/tasks", json={"model_code": code, **payload})
        assert response.status_code == 422, response.text
    assert set(STORE.tasks) == before


def test_legacy_market_version_and_frozen_task_use_their_original_time_set(client) -> None:
    from app.services.model_service import model_service
    from app.storage.memory_store import STORE

    model = model_service.resolve_model(model_code="contract_spot_exposure_v1")
    def remove_duration(config):
        for key in ("delta_t", "interval_minutes", "label_set", "label_format", "label_generation"):
            config.pop(key, None)

    remove_duration(model.ui_metadata["time_dimension"])
    remove_duration(model.semantic_spec["ui_metadata"]["time_dimension"])
    for suffix in ("", "/schema", "/asset-detail"):
        config = client.get(f"/api/models/{model.id}{suffix}").json()["ui_metadata"]["time_dimension"]
        assert config["interval_minutes"] == 15
        assert config["label_set"] == "time_labels"
    assert "interval_minutes" not in model.ui_metadata["time_dimension"]
    bad = client.post("/api/tasks", json={"model_id": model.id, "parameters": {"delta_t": 1}})
    assert bad.status_code == 422, bad.text

    response = client.post("/api/tasks", json={"model_id": model.id, "async_run": False})
    assert response.status_code == 200, response.text
    task = STORE.tasks[response.json()["id"]]
    assert task.status == "SUCCESS", task.error
    original_result = client.get(f"/api/tasks/{task.id}/result").json()
    frozen = task.request.payload
    remove_duration(frozen["semantic_spec"]["ui_metadata"]["time_dimension"])
    frozen.pop("interval_minutes")
    frozen["delta_t"] = 1
    existing_tasks = set(STORE.tasks)
    replay = client.post(f"/api/tasks/{task.id}/replay")
    assert replay.status_code == 422, replay.text
    assert replay.json()["detail"]["errors"][0]["field"] == "delta_t"
    assert set(STORE.tasks) == existing_tasks
    assert client.get(f"/api/tasks/{task.id}/result").json() == original_result

    task.status = "INTERRUPTED"
    attempt = task.attempt_id
    retry = client.post(f"/api/tasks/{task.id}/retry")
    assert retry.status_code == 422, retry.text
    assert STORE.tasks[task.id].attempt_id == attempt
    assert STORE.tasks[task.id].status == "INTERRUPTED"


def test_contract_task_snapshot_labels_and_hand_calculated_cost_agree(client) -> None:
    sample = {
        "load_forecast": [2.5] * 96, "contract_total": 180, "contract_price": 360,
        "spot_price_forecast": [100] * 24 + [500] * 72,
        "max_exposure_ratio": [1] * 96, "deviation_penalty": [0] * 96,
    }
    response = client.post("/api/tasks", json={"model_code": "contract_spot_exposure_v1", "parameters": sample, "async_run": False})
    assert response.status_code == 200, response.text
    task = response.json()
    assert task["status"] == "SUCCESS", task.get("error")
    stored = client.get(f"/api/tasks/{task['id']}").json()
    assert stored["horizon"] == 96
    assert stored["interval_minutes"] == 15
    assert stored["runtime_parameters"]["delta_t"] == 0.25
    result = client.get(f"/api/tasks/{task['id']}/result").json()
    labels = [f"{i // 4:02d}:{i % 4 * 15:02d}" for i in range(96)]
    assert stored["runtime_parameters"]["time_labels"] == result["chart"]["labels"] == labels
    assert result["objective_value"] == pytest.approx(180 * 360 + 60 * 100)


def test_contract_spot_constraint_check_is_derived_from_metrics() -> None:
    _template, _params, formatted = _solve_template("contract_spot_exposure_v1")
    output = formatted["business_output"]
    checks = output["constraint_check"]

    assert "contract_total_gap" in checks
    assert "max_spot_exposure_violation" in checks
    assert isinstance(checks["contract_total_gap"], (int, float))
    assert isinstance(checks["max_spot_exposure_violation"], (int, float))
    assert checks["contract_total_satisfied"] == (checks["contract_total_gap"] <= 1e-5)
    assert checks["spot_exposure_within_limit"] == (checks["max_spot_exposure_violation"] <= 1e-5)


def test_market_trading_chart_labels_use_quarter_hour_time_labels() -> None:
    for code, curve_key in [
        ("contract_spot_exposure_v1", "contract_use_curve"),
        ("retail_da_spot_bidding_v1", "spot_buy_curve"),
    ]:
        _template, _params, formatted = _solve_template(code)

        assert formatted["chart"]["labels"][0] == "00:00"
        assert formatted["chart"]["labels"][-1] == "23:45"
        assert formatted["business_output"][curve_key][0]["time_label"] == "00:00"
        assert formatted["business_output"][curve_key][-1]["time_label"] == "23:45"


def test_retail_da_default_terminal_soc_and_no_load_cut() -> None:
    template, params, formatted = _solve_template("retail_da_spot_bidding_v1")
    output = formatted["business_output"]
    checks = output["constraint_check"]

    assert template["problem_type"] == "MILP"
    assert output["total_load_cut"] <= 1e-5
    assert formatted["metrics"]["terminal_soc_gap"] <= 1e-5
    assert checks["terminal_soc_satisfied"] is True
    assert checks["load_shift_energy_balanced"] is True
    assert checks["charge_discharge_exclusive"] is True
    assert checks["soc_within_bounds"] is True
    assert formatted["metrics"]["soc_min_actual"] > params["storage_soc_min"] + 1e-5


def test_retail_da_constraint_check_is_derived_from_result_metrics() -> None:
    _template, _params, formatted = _solve_template("retail_da_spot_bidding_v1")
    checks = formatted["business_output"]["constraint_check"]

    for key in [
        "shift_balance_gap",
        "soc_min_actual",
        "soc_max_actual",
        "charge_discharge_conflict_count",
        "terminal_soc_gap",
    ]:
        assert key in checks
        assert isinstance(checks[key], (int, float))
    assert checks["terminal_soc_satisfied"] == (checks["terminal_soc_gap"] <= 1e-5)


def test_component_builder_reports_chinese_error_for_parameter_length_mismatch() -> None:
    template = get_template("retail_da_spot_bidding_v1")
    params = deepcopy(template["sample_runtime_parameters"])
    params["spot_price_forecast"] = params["spot_price_forecast"][:-1]

    with pytest.raises(RuntimeError, match="参数 spot_price_forecast 长度不一致"):
        PyomoModelBuilder().build(template, params)
