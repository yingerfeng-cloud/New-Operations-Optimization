import pyomo.environ as pyo
import pytest

from app.builders.generic_linear_builder import GenericLinearBuilder
from app.generic_formula_compiler import compile_generic_formula_spec
from app.solvers.solver_router import SolverRouteError, solver_router


def test_two_aliases_of_one_set_and_original_offset():
    spec = {"sets": {"unit": ["a", "b"]}, "parameters": {}, "sense": "minimize",
            "variables": [{"name": "power", "indices": ["unit"], "lb": 0, "ub": 4}],
            "objective": {"sense": "minimize", "terms": [{"dsl_formula":
                "sum((power[i]-power[j])**2 for i in unit for j in unit) + (power['a']-2)**2 + 11"}]}}
    # Fix the second coordinate to distinguish independent axes from a repeated index.
    m, _ = GenericLinearBuilder().build(compile_generic_formula_spec(spec))
    m.var_power_b.fix(0)
    r = solver_router.solve(m, problem_type="QP")
    assert r.variable_values["power"]["a"] == pytest.approx(2 / 3, abs=2e-6)
    assert r.objective_value == pytest.approx(11 + 8 / 3)


def test_indefinite_cross_term_rejected_despite_positive_diagonal():
    m = pyo.ConcreteModel()
    m.a = pyo.Var(bounds=(-1, 1))
    m.b = pyo.Var(bounds=(-1, 1))
    m.objective = pyo.Objective(expr=m.a**2 + 3*m.a*m.b + m.b**2)
    with pytest.raises(SolverRouteError, match="QUADRATIC_MODEL_INVALID"):
        solver_router.solve(m, problem_type="QP")


def test_quadratic_constraints_and_mislabeled_integer_are_refused():
    m = pyo.ConcreteModel()
    m.p = pyo.Var(domain=pyo.Integers, bounds=(0, 3))
    m.objective = pyo.Objective(expr=(m.p-1.3)**2)
    with pytest.raises(SolverRouteError, match="PROBLEM_TYPE_MISMATCH"):
        solver_router.solve(m, problem_type="QP")
    m.c = pyo.Constraint(expr=m.p**2 <= 4)
    assert solver_router.infer_problem_type_from_model(m) == "MINLP_RESERVED"
    with pytest.raises(SolverRouteError, match="PROBLEM_TYPE_MISMATCH"):
        solver_router.solve(m, problem_type="MIQP")


def test_highs_frontends_can_alternate_thread_counts():
    m = pyo.ConcreteModel()
    m.p = pyo.Var(bounds=(0, 3))
    m.objective = pyo.Objective(expr=m.p)
    for threads in (None, 1, 2, None):
        m.objective.expr = (m.p - 1.3)**2
        assert solver_router.solve(m, problem_type="QP", threads=threads).objective_value == pytest.approx(0, abs=1e-10)
        m.objective.expr = m.p + 1
        assert solver_router.solve(m, problem_type="LP", threads=threads).objective_value == 1


def test_unavailable_highs_qp_is_not_recommended(monkeypatch):
    monkeypatch.setattr("app.solvers.solver_router.highs_qp_available", lambda: False)
    route = solver_router.route("QP")
    assert not route["ok"] and route["recommended_solver"] is None
    assert route["error_code"] == "SOLVER_UNAVAILABLE"
    assert solver_router.route("LP")["ok"]
