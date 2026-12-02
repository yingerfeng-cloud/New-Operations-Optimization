"""Run against a live isolated OptiForge instance. Creates new acceptance models."""
import argparse
import json
from pathlib import Path
from uuid import uuid4

import httpx


def check_response(response):
    assert response.is_success, (response.status_code, response.text[:2500])
    return response.json()


def package(kind, sense, formula, variables, constraint, parameters=None):
    parameters = parameters or {}
    code = "quadratic_check_" + uuid4().hex[:12]
    semantic = {"model_code": code, "sets": [],
        "parameters": [{"code": k, "dimension": [], "default": v, "source_type": "runtime"} for k, v in parameters.items()],
        "variables": [{"code": name, "name": name, "domain": domain, "dimension": []} for name, domain, _ in variables]}
    return {"name": code, "scene": "二次规划复验", "template_id": code, "build_mode": "generic_linear",
            "problem_type": kind, "model_problem_type": kind, "solver": "SCIP" if kind == "MIQP" else "HiGHS",
            "parameters": parameters, "semantic_spec": semantic, "generic_spec": {"sets": {}, "parameters": parameters,
            "variables": [{"name": name, "indices": [], "domain": domain, "lb": 0, "ub": upper}
                          for name, domain, upper in variables], "sense": sense,
            "constraints": [{"name": "limit", "dsl_formula": constraint}],
            "objective": {"sense": sense, "terms": [{"dsl_formula": formula}]}}}


def run(client, kind):
    records = []
    def publish(payload):
        model_id = check_response(client.post("/api/models", json=payload))["id"]
        check_response(client.post(f"/api/models/{model_id}/test", json={"parameters": payload["parameters"]}))
        check_response(client.post(f"/api/models/{model_id}/publish", json={}))
        return model_id

    def execute(label, model_id, expected_status, *, expected=None, decisions=None, code=None, **options):
        t = check_response(client.post("/api/tasks", json={"model_id": model_id, "async_run": False, **options}))
        r = check_response(client.get("/api/tasks/" + t["id"] + "/result"))
        error = r.get("solver_route_error", {})
        evidence = r.get("solution_evidence", {})
        record = {"case": label, "model": model_id, "task": t["id"], "task_status": t["status"],
                  "type": r.get("problem_type") or error.get("problem_type") or t["trace"].get("problem_type"),
                  "solver": r.get("solver_name") or error.get("selected_solver"), "interface": r.get("solver_interface"),
                  "termination": r.get("termination_condition"), "solver_status": r.get("solver_status"),
                  "error": error.get("error_code"), "message": error.get("message"), "objective": r.get("objective_value"),
                  "values": r.get("variable_values"), "residual": evidence.get("max_constraint_violation"),
                  "integrality": max((v["integrality_violation"] for v in evidence.get("variable_checks", [])), default=None),
                  "gap": r.get("mip_gap"), "bound": r.get("best_bound"),
                  "commit": t["trace"]["execution_environment"]["platform_commit"]}
        records.append(record)
        assert t["status"] == expected_status, (record, t.get("error"))
        if code:
            assert error.get("error_code") == code, record
        if expected is not None:
            assert record["type"] == kind and record["solver_status"] == "optimal", record
            assert abs(record["objective"] - expected) < 2e-6 and record["residual"] <= 1e-6, record
            for name, value in decisions.items():
                assert abs(record["values"][name][name] - value) < 2e-4, record

    power = [("power", "Reals", 3)]
    if kind == "QP":
        for sense, formula, expected in [("minimize", "7 + curvature * (power - 1.3)**2", 7.09),
                                         ("maximize", "7 - curvature * (power - 1.3)**2", 6.91)]:
            m = publish(package(kind, sense, formula, power, "power <= cap", {"curvature": 1, "cap": 1}))
            execute(sense, m, "SUCCESS", expected=expected, decisions={"power": 1})
            execute(sense + " curvature reversal", m, "FAILED", code="QUADRATIC_MODEL_INVALID", parameters={"curvature": -1})
        execute("infeasible", m, "INFEASIBLE", parameters={"cap": -1})
        execute("incompatible explicit solver", m, "FAILED", code="SOLVER_UNSUPPORTED_PROBLEM_TYPE", solver="appsi_highs")
        execute("incompatible option", m, "FAILED", code="SOLVER_OPTION_INCOMPATIBLE", solver_config={"max_iter": 4})
    return records


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with httpx.Client(base_url=args.url, timeout=90, trust_env=False) as client:
        records = run(client, "QP")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n")
    for r in records:
        print(r["case"], r["task"], r["task_status"], r["objective"], r["error"])
