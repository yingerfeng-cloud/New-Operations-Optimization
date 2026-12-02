from __future__ import annotations

import uuid
import json
from copy import deepcopy
from pathlib import Path

import pytest
import pyomo.environ as pyo

from fastapi.testclient import TestClient

from app.main import app
from app.model_components.formula_components import validate_component_definition
from app.problem_type_diagnosis import (
    infer_problem_type,
    infer_problem_type_from_component_spec,
    infer_problem_type_from_draft,
    infer_problem_type_from_generic_spec,
    normalize_problem_type,
    validate_problem_type_override,
)
from app.solvers.solver_router import solver_router


client = TestClient(app)


@pytest.mark.parametrize("fixture", json.loads((Path(__file__).parent / "fixtures/problem_type_cases.json").read_text()), ids=lambda fixture: fixture["id"])
def test_shared_problem_type_cases(fixture: dict) -> None:
    for solver in ["HiGHS", "Ipopt", "unknown"]:
        draft = {
            "basic_info": {"builder_mode": fixture.get("mode", "component_based"), "solver": solver},
            "semantic": {"variables": fixture["variables"]},
            "formulas": fixture["formulas"] + fixture.get("extra_formulas", []),
            "components": fixture.get("components", []),
            "advanced": fixture.get("advanced", {}),
            "runtime_parameters": fixture.get("runtime_parameters", {}),
        }
        diagnosis = infer_problem_type_from_draft(deepcopy(draft), solver)
        assert diagnosis["inferred_problem_type"] == fixture["expected"], (fixture["id"], solver, diagnosis)
        if solver == 'HiGHS' and fixture['expected'] in {'LP', 'MILP'}:
            assert diagnosis['publish_valid'], (fixture['id'], diagnosis)


@pytest.mark.parametrize('integer', [False, True])
@pytest.mark.parametrize('structure', ['linear', 'quadratic_objective', 'quadratic_constraint', 'general_nonlinear'])
def test_diagnosis_matches_final_pyomo_structure(integer: bool, structure: str) -> None:
    model = pyo.ConcreteModel()
    model.x = pyo.Var(domain=pyo.Integers if integer else pyo.Reals, bounds=(1, 10))
    model.y = pyo.Var(bounds=(1, 10))
    objectives = {'linear': model.x + model.y, 'quadratic_objective': model.x * model.y, 'quadratic_constraint': model.x, 'general_nonlinear': pyo.log(model.x)}
    model.objective = pyo.Objective(expr=objectives[structure])
    model.constraint = pyo.Constraint(expr=model.x**2 <= 10 if structure == 'quadratic_constraint' else model.x + model.y <= 10)
    expressions = {'linear': 'x + y', 'quadratic_objective': 'x * y', 'quadratic_constraint': 'x', 'general_nonlinear': 'log(x)'}
    diagnosis = infer_problem_type(
        variables=[{'code': 'x', 'variableType': 'integer' if integer else 'continuous'}, {'code': 'y'}],
        constraints=[{'expression': 'x^2 <= 10' if structure == 'quadratic_constraint' else 'x + y <= 10'}],
        objective_terms=[{'expression': expressions[structure]}],
    )
    assert diagnosis['inferred_problem_type'] == solver_router.infer_problem_type_from_model(model)


def test_mip_normalizes_to_milp() -> None:
    assert normalize_problem_type("MIP") == "MILP"


def test_linear_continuous_infers_lp() -> None:
    diagnosis = infer_problem_type(
        variables=[{"name": "x", "domain": "NonNegativeReals"}],
        constraints=[{"expression": "x[t] <= limit[t]"}],
        objective_terms=[{"expression": "sum(x[t] for t in time)"}],
        solver_name="HiGHS",
    )
    assert diagnosis["inferred_problem_type"] == "LP"
    assert diagnosis["publish_valid"] is True


def test_solver_compatibility_uses_actual_type_instead_of_an_invalid_override() -> None:
    diagnosis = infer_problem_type(variables=[{'name': 'x'}], constraints=[{'expression': 'sin(x) <= 1'}], objective_terms=[], solver_name='HiGHS', requested_problem_type='LP')
    assert diagnosis['inferred_problem_type'] == 'NLP'
    assert diagnosis['requested_problem_type'] == 'LP'
    assert diagnosis['solver_supported'] is False
    errors, _ = validate_problem_type_override(diagnosis)
    assert any('实际问题类型 NLP' in row['error'] for row in errors)


def test_compiled_linear_terms_determine_generic_type_without_display_formulas() -> None:
    for domain, expected in [('Reals', 'LP'), ('Binary', 'MILP')]:
        diagnosis = infer_problem_type_from_generic_spec({
            'variables': [{'name': 'x', 'domain': domain}],
            'constraints': [{'terms': [{'var': 'x'}], 'sense': '<=', 'rhs': 10, 'formula': '仅供展示的说明文字'}],
            'objective': {'terms': [{'var': 'x', 'coef': 1}]},
        }, solver_name='HiGHS')
        assert diagnosis['inferred_problem_type'] == expected
        assert diagnosis['publish_valid'] is True


def test_binary_linear_infers_milp_and_rejects_lp_override() -> None:
    diagnosis = infer_problem_type(
        variables=[{"name": "commit", "domain": "Binary"}],
        constraints=[{"expression": "commit[t] <= 1"}],
        objective_terms=[{"expression": "sum(commit[t] for t in time)"}],
        solver_name="HiGHS",
        requested_problem_type="LP",
    )
    errors, warnings = validate_problem_type_override(diagnosis)
    assert diagnosis["inferred_problem_type"] == "MILP"
    assert errors
    assert not warnings


def test_lp_model_may_be_overridden_to_milp_with_warning() -> None:
    diagnosis = infer_problem_type(
        variables=[{"name": "x", "domain": "Reals"}],
        constraints=[{"expression": "x[t] <= limit[t]"}],
        objective_terms=[{"expression": "sum(x[t] for t in time)"}],
        solver_name="HiGHS",
        requested_problem_type="MILP",
    )
    errors, warnings = validate_problem_type_override(diagnosis)
    assert diagnosis["inferred_problem_type"] == "LP"
    assert not errors
    assert warnings


def test_quadratic_and_nonlinear_rules() -> None:
    qp = infer_problem_type(
        variables=[{"name": "x", "domain": "Reals"}],
        constraints=[],
        objective_terms=[{"expression": "x[t] ** 2"}],
        solver_name="HiGHS",
    )
    minlp = infer_problem_type(
        variables=[{"name": "y", "domain": "Binary"}],
        constraints=[{"expression": "sin(y[t]) <= 1"}],
        objective_terms=[],
        solver_name="HiGHS",
    )
    assert qp["inferred_problem_type"] == "QP"
    assert minlp["inferred_problem_type"] == "MINLP_RESERVED"
    assert minlp["solver_supported"] is False


def test_parameter_variable_products_remain_linear() -> None:
    diagnosis = infer_problem_type(
        variables=[
            {"name": "storage_power_capacity", "domain": "NonNegativeReals"},
            {"name": "p_grid", "domain": "NonNegativeReals"},
            {"name": "p_pv_curtail", "domain": "NonNegativeReals"},
        ],
        constraints=[],
        objective_terms=[
            {"expression": "capex_power * storage_power_capacity"},
            {"expression": "price[t] * p_grid[t]"},
            {"expression": "curtailment_penalty * p_pv_curtail[t]"},
        ],
        solver_name="HiGHS",
        requested_problem_type="LP",
    )

    assert diagnosis["expression_class"] == "linear"
    assert diagnosis["inferred_problem_type"] == "LP"
    assert diagnosis["publish_valid"] is True


def _binary_component(component_id: str) -> dict:
    return {
        "component_id": component_id,
        "name": "Binary charge component",
        "domain": "通用",
        "category": "基础组件",
        "version": "1.0.0",
        "status": "published",
        "enabled": True,
        "sets": [{"code": "time"}],
        "parameters": [{"code": "limit", "dimension": ["time"], "default": [10, 10, 10]}],
        "variables": [{"code": "is_charging", "name": "充电状态", "dimension": ["time"], "type": "binary"}],
        "constraints": [
            {
                "constraint_id": "charging_limit",
                "name": "充电状态上限",
                "indices": [{"set": "time", "alias": "t"}],
                "expression": "is_charging[t] <= limit[t]",
                "business_meaning": "限制充电状态。",
            }
        ],
        "objective_terms": [],
    }


def test_problem_type_infers_milp_from_library_component_binary_variable() -> None:
    component_id = f"binary_component_{uuid.uuid4().hex[:8]}"
    assert client.post("/api/components/catalog", json=_binary_component(component_id)).status_code == 200
    draft = {
        "basic_info": {"problem_type": "MILP", "solver": "HiGHS"},
        "semantic": {"variables": []},
        "components": [{"type": component_id}],
        "objective": {"terms": []},
    }

    diagnosis = infer_problem_type_from_draft(draft, "HiGHS")

    assert diagnosis["inferred_problem_type"] == "MILP"
    assert diagnosis["integer_variable_details"][0]["variable_name"] == "is_charging"


def test_problem_type_diagnosis_resolves_component_definition_from_registry() -> None:
    component_id = f"binary_registry_{uuid.uuid4().hex[:8]}"
    assert client.post("/api/components/catalog", json=_binary_component(component_id)).status_code == 200

    diagnosis = infer_problem_type_from_component_spec(
        {"components": [{"type": component_id}], "model_problem_type": "MILP"},
        solver_name="HiGHS",
    )

    assert diagnosis["inferred_problem_type"] == "MILP"
    assert diagnosis["integer_variable_details"][0]["component_id"] == component_id


def test_problem_type_diagnosis_reason_mentions_component_binary_variable() -> None:
    component_id = f"binary_reason_{uuid.uuid4().hex[:8]}"
    assert client.post("/api/components/catalog", json=_binary_component(component_id)).status_code == 200

    diagnosis = infer_problem_type_from_draft(
        {"basic_info": {"problem_type": "MILP"}, "semantic": {"variables": []}, "components": [{"type": component_id}]},
        "HiGHS",
    )

    reason_text = " ".join(diagnosis["reasons"])
    assert "Binary charge component" in reason_text
    assert "is_charging" in reason_text
    assert "binary" in reason_text
    assert "MILP" in reason_text


def test_publish_rejects_lp_override_when_library_component_has_binary_variable() -> None:
    component_id = f"binary_publish_{uuid.uuid4().hex[:8]}"
    created_component = client.post("/api/components/catalog", json={**_binary_component(component_id), "status": "draft"})
    assert created_component.status_code == 200, created_component.text
    published_component = client.post(f"/api/components/{component_id}/publish")
    assert published_component.status_code == 200, published_component.text

    model_id = f"MODEL-BINARY-LP-{uuid.uuid4().hex[:8].upper()}"
    draft = {
        "basic_info": {"name": "binary lp", "model_code": model_id.lower(), "problem_type": "LP", "builder_mode": "component_based", "solver": "HiGHS"},
        "semantic": {"sets": [{"code": "time", "values": [0, 1, 2]}], "variables": []},
        "components": [{"type": component_id}],
        "constraints": [],
        "objective": {"sense": "minimize", "terms": [{"term_id": "display", "weight_key": "display", "solve_participation": "display_only", "enabled": True}]},
        "advanced": {"component_spec": {"model_code": model_id.lower(), "build_mode": "component_based", "required_solver_capabilities": ["LP"]}},
    }
    created_model = client.post(
        "/api/models",
        json={
            "id": model_id,
            "name": "binary lp",
            "scene": "通用",
            "status": "developing",
            "build_mode": "component_based",
            "model_draft": draft,
            "parameters": {"horizon": 3, "time": [0, 1, 2], "limit": [10, 10, 10]},
        },
    )
    assert created_model.status_code == 200, created_model.text

    published = client.post(f"/api/models/{model_id}/publish")

    assert published.status_code == 422, published.text
    assert "当前模型包含二进制变量 is_charging，系统推荐 MILP，不能发布为 LP" in published.text


def test_copied_native_template_checks_active_formulas_and_recovers_old_editor_diagnosis() -> None:
    from app.storage.memory_store import STORE

    clone = client.post("/api/templates/chp_dispatch/clone")
    assert clone.status_code == 200, clone.text
    model_id = clone.json()["id"]
    model = STORE.models[model_id]
    model.model_draft["problem_type_diagnosis"].pop("native_builder")
    editor = client.get(f"/api/models/{model_id}").json()
    diagnosis = editor["model_draft"]["problem_type_diagnosis"]
    assert diagnosis["native_builder"] == {"template_code": "chp_dispatch", "problem_type": "LP"}
    assert diagnosis["publish_valid"]
    assert "native_builder" not in model.model_draft["problem_type_diagnosis"]

    formula = {"formula_id": "broken_limit", "kind": "constraint", "name": "出力限制", "dsl_formula": "p + )"}
    draft = editor["model_draft"]
    draft["formulas"] = [{**formula, "solve_participation": "preview_only"}]
    assert infer_problem_type_from_draft(draft)["publish_valid"]
    draft["formulas"] = [{**formula, "solve_participation": "solve_active"}]
    updated = client.put(f"/api/models/{model_id}", json=editor)
    assert updated.status_code == 200, updated.text
    result = client.post(f"/api/models/{model_id}/publish")
    assert result.status_code == 422, result.text
    assert "p + )" in result.text


def test_indexed_parameter_default_list_compiles_as_pyomo_param() -> None:
    component = _binary_component(f"indexed_default_{uuid.uuid4().hex[:8]}")
    component["variables"] = [{"code": "x", "name": "x", "dimension": ["time"], "type": "continuous"}]
    component["constraints"][0]["expression"] = "x[t] <= limit[t]"

    result = validate_component_definition(component)

    assert result["valid"] is True, result
