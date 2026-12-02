import pyomo.environ as pyo
import pytest

from app.solvers.scip_adapter import scip_version
from app.solvers.solver_router import solver_router
from scripts.verify_quadratic_api import package

requires_scip = pytest.mark.skipif(scip_version() is None, reason="optional SCIP runtime unavailable")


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
def test_actual_scip_time_limit_through_job_and_result(client, monkeypatch, incumbent):
    import pyscipopt

    data = package("MIQP", "minimize", "(power - 1.3)**2 + .05 * online",
                   [("power", "Reals", 3), ("online", "Binary", 1)], "power <= 1 + online")
    def post(path, body):
        resp = client.post(path, json=body)
        assert resp.is_success, resp.text
        return resp.json()
    model_id = post("/api/models", data)["id"]
    post(f"/api/models/{model_id}/test", {"parameters": {}})
    post(f"/api/models/{model_id}/publish", {})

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
    task = post("/api/tasks", {"model_id": model_id, "async_run": False})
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
