import time

import pyomo.environ as pyo
import pytest

from app.solvers.scip_adapter import scip_version
from app.solvers.solver_router import solver_router
from scripts.verify_quadratic_api import package
from tests.test_helpers import test_and_publish_model as publish_model

requires_scip = pytest.mark.skipif(scip_version() is None, reason="optional SCIP runtime unavailable")


@pytest.fixture
def published_miqp(client):
    payload = package("MIQP", "minimize", "(power - 1.3)**2 + .05 * online",
                      [("power", "Reals", 3), ("online", "Binary", 1)], "power <= 1 + online")
    model_id = client.post("/api/models", json=payload).raise_for_status().json()["id"]
    publish_model(client, model_id, {})
    return model_id


@requires_scip
@pytest.mark.parametrize(("task_options", "invoke_body", "expected_gap"), [
    pytest.param({}, {}, .001, id="omitted"),
    pytest.param({"mip_gap": 0, "time_limit_seconds": 12.5, "thread_num": 1},
                 {"mip_gap": .1, "options": {"mip_gap": 0, "time_limit_seconds": 12.5, "thread_num": 1}}, 0, id="options-zero"),
    pytest.param({"mip_gap": 0}, {"mip_gap": 0}, 0, id="top-level-zero"),
    pytest.param({"solver_config": {"mip_gap": .02}},
                 {"options": {"mode": "async", "solver_config": {"mip_gap": .02}}}, .02, id="async-nonzero"),
    pytest.param({"mip_gap": .1, "solver_config": {"mip_gap": 0, "thread_num": 1}},
                 {"solver_config": {"mip_gap": 0}, "options": {"mip_gap": .1, "solver_config": {"thread_num": 1}}},
                 0, id="solver-config-overrides-scalar"),
])
def test_invoke_and_task_use_same_native_miqp_options(client, published_miqp, monkeypatch, task_options, invoke_body, expected_gap):
    import pyscipopt

    native_options = []

    class ObservedScip(pyscipopt.Model):
        def optimize(self):
            native_options.append(tuple(self.getParam(key) for key in ("limits/gap", "limits/time", "parallel/maxnthreads")))
            return super().optimize()

    monkeypatch.setattr(pyscipopt, "Model", ObservedScip)
    monkeypatch.setenv("OPTIFORGE_SYNC_JOBS", "false")
    task = client.post("/api/tasks", json={"model_id": published_miqp, "async_run": False, **task_options}).raise_for_status().json()
    formal = client.get(f"/api/tasks/{task['id']}/result").raise_for_status().json()
    invocation = client.post(f"/api/models/{published_miqp}/invoke", json=invoke_body).raise_for_status().json()
    if invoke_body.get("options", {}).get("mode") == "async":
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            invocation_record = client.get(f"/api/invocations/{invocation['invocation_id']}").raise_for_status().json()
            if invocation_record.get("response"):
                invocation = invocation_record["response"]
                break
            time.sleep(.05)
    invoked = invocation["result"]
    assert len(native_options) == 2
    assert native_options[0] == native_options[1]
    assert native_options[0][0] == expected_gap
    assert native_options[0][1] == task_options.get("time_limit_seconds", 300)
    if "thread_num" in task_options or "thread_num" in task_options.get("solver_config", {}):
        assert native_options[0][2] == 1
    for result in (formal, invoked):
        assert result["solver_name"] == "SCIP" and result["model_id"] == published_miqp
        assert result["solution_evidence"]["settings"]["mip_gap"] == expected_gap
        assert result["execution_environment"]["identity"]["effective_settings"]["limits/gap"] == expected_gap
        assert result["variable_values"]["online"]["online"] == 1
        assert result["variable_values"]["power"]["power"] == pytest.approx(1.3, abs=2e-5)
        assert result["objective_value"] == pytest.approx(.05, abs=1e-7)
    assert invoked["termination_condition"] == formal["termination_condition"]
    assert invoked["solver_status"] == formal["solver_status"]
    assert invoked["best_bound"] == pytest.approx(formal["best_bound"])
    assert invoked["mip_gap"] == pytest.approx(formal["mip_gap"])
    if expected_gap == 0:
        assert invoked["solver_status"] == invoked["termination_condition"] == "optimal"
        assert invoked["mip_gap"] == 0


@requires_scip
def test_invoke_and_task_reject_invalid_gap(client, published_miqp):
    options = {"solver_config": {"mip_gap": -1}}
    task = client.post("/api/tasks", json={"model_id": published_miqp, **options})
    invoked = client.post(f"/api/models/{published_miqp}/invoke", json={"options": options}).raise_for_status().json()
    assert task.status_code == 422
    assert invoked["status"] == "FAILED" and invoked["task_id"] is None
    assert invoked["error"]["http_status"] == 422
    assert invoked["error"]["details"] == task.json()["detail"]


def test_optional_scip_status_matches_route(client):
    status = client.get("/api/solvers/status").json()["scip"]
    route = solver_router.route("MIQP")
    assert route["ok"] == status["available"]
    assert route["recommended_solver"] == ("SCIP" if status["available"] else None)
    assert status["supported_problem_types"] == ["MIQP"]
    if not status["available"]:
        assert "requirements-scip.txt" in route["message"]
    assert not solver_router.route("MINLP_RESERVED", "SCIP")["ok"]
    assert not solver_router.route("MIQP", "HiGHS")["ok"]
    assert solver_router.route("MILP")["ok"]


@requires_scip
@pytest.mark.parametrize("sense,sign", [(pyo.minimize, 1), (pyo.maximize, -1)])
def test_cross_terms_and_negative_objective_are_preserved(sense, sign):
    model = pyo.ConcreteModel()
    model.a = pyo.Var(domain=pyo.Integers, bounds=(-3, 3))
    model.b = pyo.Var(bounds=(-4, 4))
    model.objective = pyo.Objective(expr=sign*((model.a + model.b - 1)**2 + (model.b + 1)**2) - 9, sense=sense)
    r = solver_router.solve(model, problem_type="MIQP", mip_gap=0)
    assert r.status == "optimal" and r.equivalent_reformulation
    assert r.objective_value == pytest.approx(-9, abs=1e-6)
    assert r.best_bound == pytest.approx(-9, abs=1e-6)
    assert model.a.value == pytest.approx(2) and model.b.value == pytest.approx(-1, abs=2e-5)
    assert set(r.variable_values) == {"a", "b"}


@requires_scip
@pytest.mark.parametrize("incumbent", [False, True])
def test_actual_scip_time_limit_through_job_and_result(client, published_miqp, monkeypatch, incumbent):
    import pyscipopt

    class TimeLimited(pyscipopt.Model):
        def optimize(self):
            if incumbent:
                # Seed a real feasible incumbent, then give the native solver no search time.
                sol = self.createSol()
                for var in self.getVars():
                    self.setSolVal(sol, var, 1.69 if var.name == "original_objective_bound" else 0)
                assert self.addSol(sol)
            self.setRealParam("limits/time", 0.0)
            super().optimize()

    monkeypatch.setattr(pyscipopt, "Model", TimeLimited)
    task = client.post("/api/tasks", json={"model_id": published_miqp, "async_run": False}).raise_for_status().json()
    result = client.get("/api/tasks/" + task["id"] + "/result").json()
    assert task["status"] == ("SUCCESS" if incumbent else "TIMEOUT"), result
    assert result["solver_status"] == ("feasible" if incumbent else "timeout")
    assert result["termination_condition"] == "timelimit" and result["best_bound"] is None
    assert result["mip_gap"] is None
    if incumbent:
        assert result["metrics"]["gap"] == "—" and task["gap"] == "—"
        assert result["objective_value"] == pytest.approx(1.69)
    else:
        assert result["objective_value"] is None and not result.get("variable_values")


@requires_scip
def test_component_builder_passes_quadratic_formula_and_integer_domain_to_scip():
    from app.builders.component_model_builder import ComponentModelBuilder

    fields = [{"code": "power", "indices": [], "domain": "Reals", "lb": 0, "ub": 3},
              {"code": "online", "indices": [], "domain": "Binary"}]
    definition = {"component_id": "commitment_cap", "variables": fields,
                  "constraints": [{"constraint_id": "cap", "dsl_formula": "power <= 1 + online",
                                   "solve_participation": "solve_active"}]}
    spec = {"model_code": "quadratic_commitment_cost", "required_solver_capabilities": ["MIQP"],
            "sets": [], "parameters": [], "variables": fields,
            "components": [{"type": "commitment_cap", "definition": definition}],
            "objective": {"sense": "minimize", "terms": [{"term_id": "fuel", "weight_key": "fuel",
                          "dsl_formula": "(power - 1.3)**2 + 0.05*online",
                          "supported_by_backend": True, "solve_participation": "solve_active"}]}}
    model, _ = ComponentModelBuilder().build(spec, {"solver": "SCIP"})
    assert solver_router.infer_problem_type_from_model(model) == "MIQP"
    result = solver_router.solve(model, problem_type="MIQP", mip_gap=0)
    assert result.status == "optimal" and result.objective_value == pytest.approx(.05)
    assert pyo.value(model.online) == 1 and pyo.value(model.power) == pytest.approx(1.3, abs=2e-5)
