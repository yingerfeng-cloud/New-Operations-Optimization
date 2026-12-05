"""Run against a live isolated OptiForge instance. Creates new acceptance models."""
import argparse
import json
import time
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


def run(client, kind, *, package_smoke=False):
    records = []
    def publish(payload):
        model_id = check_response(client.post("/api/models", json=payload))["id"]
        check_response(client.post(f"/api/models/{model_id}/test", json={"parameters": payload["parameters"]}))
        check_response(client.post(f"/api/models/{model_id}/publish", json={}))
        return model_id

    def execute(label, model_id, expected_status, *, expected=None, decisions=None, code=None, via_invoke=False, **options):
        endpoint = f"/api/models/{model_id}/invoke" if via_invoke else "/api/tasks"
        if via_invoke:
            invocation = check_response(client.post(endpoint, json={"options": {"mode": "sync", **options}}))
            assert invocation["status"] == expected_status, invocation.get("error")
            t = check_response(client.get("/api/tasks/" + invocation["task_id"]))
            r = invocation["result"]
        else:
            t = check_response(client.post(endpoint, json={"model_id": model_id, "async_run": False, **options}))
            r = check_response(client.get("/api/tasks/" + t["id"] + "/result"))
        error = r.get("solver_route_error", {})
        evidence = r.get("solution_evidence", {})
        record = {"case": label, "endpoint": endpoint, "model": model_id, "task": t["id"], "task_status": t["status"],
                  "type": r.get("problem_type") or error.get("problem_type") or t["trace"].get("problem_type"),
                  "solver": r.get("solver_name") or error.get("selected_solver"), "interface": r.get("solver_interface"),
                  "termination": r.get("termination_condition"), "solver_status": r.get("solver_status"),
                  "error": error.get("error_code"), "message": error.get("message"), "objective": r.get("objective_value"),
                  "values": r.get("variable_values"), "residual": evidence.get("max_constraint_violation"),
                  "integrality": max((v["integrality_violation"] for v in evidence.get("variable_checks", [])), default=None),
                  "gap": r.get("mip_gap"), "bound": r.get("best_bound"),
                  "commit": t["trace"]["execution_environment"]["platform_commit"]}
        if via_invoke:
            record["invocation_id"] = invocation["invocation_id"]
        records.append(record)
        assert t["status"] == expected_status, (record, t.get("error"))
        if code:
            assert error.get("error_code") == code, record
        if expected is not None:
            assert record["type"] == kind and record["solver_status"] == "optimal", record
            assert abs(record["objective"] - expected) < 2e-6 and record["residual"] <= 1e-6, record
            for name, value in decisions.items():
                assert abs(record["values"][name][name] - value) < 2e-4, record
            if kind == "MIQP" and "mip_gap" in options:
                record["requested_gap"] = r["solution_evidence"]["settings"]["mip_gap"]
                record["effective_gap"] = r["execution_environment"]["identity"]["effective_settings"]["limits/gap"]
                assert record["requested_gap"] == record["effective_gap"] == options["mip_gap"], record
        if package_smoke:
            identity = r["execution_environment"]["identity"]
            record.update(solver_version=r["solver_version"], solve_seconds=r["solve_time"],
                          reformulated=r["equivalent_reformulation"], original_objective=evidence["objective"],
                          variable_checks=evidence["variable_checks"], constraints=evidence["constraints"],
                          runtime={key: identity[key] for key in ("system", "machine", "python", "packages")})

    if package_smoke:
        if kind == "QP":
            variables = [("power", "Reals", 4), ("reserve", "Reals", 4)]
            formula, constraint = "(power + reserve - 4)**2 + (reserve - 1)**2", "power + reserve <= 4"
            decisions, cost, solver, interface = {"power": 3, "reserve": 1}, 0, "HiGHS", "pyomo.highs"
        else:
            variables = [("power", "Reals", 3), ("online", "Binary", 1)]
            formula, constraint = "(power - 1.3)**2 + 0.05*online", "power <= 1 + online"
            decisions, cost, solver, interface = {"power": 1.3, "online": 1}, .05, "SCIP", "PySCIPOpt"
        model_id = publish(package(kind, "minimize", formula, variables, constraint))
        options = {"mip_gap": 0} if kind == "MIQP" else {}
        execute(f"packaged {kind}", model_id, "SUCCESS", expected=cost, decisions=decisions, **options)
        if kind == "MIQP":
            execute("packaged MIQP via model service", model_id, "SUCCESS", expected=cost,
                    decisions=decisions, via_invoke=True, **options)
        for record in records:
            assert (record["solver"], record["interface"], record["termination"]) == (solver, interface, "optimal"), record
            assert set(record["values"]) == set(decisions) and record["integrality"] <= 1e-6, record
            assert record["reformulated"] == (kind == "MIQP"), record
            assert abs(record["original_objective"]["value"] - cost) < 2e-6, record
            assert all(row["violation"] <= 1e-6 for row in record["variable_checks"]), record
        return records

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
    elif kind == "MIQP":
        integer = [("power", "Integers", 3)]
        model = publish(package(kind, "minimize", "curvature * (power - 1.3)**2", integer, "power <= cap", {"curvature": 1, "cap": 3}))
        execute("general integer", model, "SUCCESS", expected=.09, decisions={"power": 1}, mip_gap=0)
        execute("integer curvature reversal", model, "FAILED", code="QUADRATIC_MODEL_INVALID", parameters={"curvature": -1})
        execute("integer infeasible", model, "INFEASIBLE", parameters={"cap": -1})
        execute("incompatible HiGHS", model, "FAILED", code="SOLVER_UNSUPPORTED_PROBLEM_TYPE", solver="HiGHS")
        mixed = [("power", "Reals", 3), ("online", "Binary", 1)]
        m = publish(package(kind, "maximize", "7 - (power - 1.3)**2 - .05 * online", mixed,
                            "power <= 1 + online"))
        execute("concave mixed maximization", m, "SUCCESS", expected=6.95, decisions={"power": 1.3, "online": 1}, mip_gap=0)
        m = publish(package(kind, "minimize", "(power - 1.3)**2 + .05 * online", mixed, "power <= 1 + online"))
        execute("mixed minimum", m, "SUCCESS", expected=.05, decisions={"power": 1.3, "online": 1}, mip_gap=0)
        execute("mixed minimum via model service", m, "SUCCESS", expected=.05, decisions={"power": 1.3, "online": 1},
                mip_gap=0, via_invoke=True)
        rejected = check_response(client.post("/api/formulas/compile", json={"formula": "power**2 <= 4",
            "formula_type": "constraint", "symbols": {"variables": [{"code": "power", "dimension": []}]}}))
        assert not rejected["success"] and rejected["compiled_fragment"] is None, rejected
        records.append({"case": "quadratic constraint", "task": None, "task_status": "REJECTED_AT_COMPILE",
                        "objective": None, "error": rejected["diagnostics"]})
        mislabeled = package("QP", "minimize", "(power-1.3)**2", integer, "power <= 3")
        draft_id = check_response(client.post("/api/models", json=mislabeled))["id"]
        trial = check_response(client.post(f"/api/models/{draft_id}/test-jobs", json={"parameters": {}}))
        for _ in range(100):
            task = check_response(client.get("/api/tasks/" + trial["id"]))
            if task["status"] == "FAILED":
                break
            time.sleep(.1)
        r = check_response(client.get("/api/tasks/" + task["id"] + "/result"))
        error = r["solver_route_error"]
        assert task["status"] == "FAILED" and error["error_code"] == "PROBLEM_TYPE_MISMATCH", r
        records.append({"case": "integer model labeled QP", "model": draft_id, "task": task["id"],
                        "task_status": task["status"], "type": error["problem_type"], "objective": None,
                        "error": error["error_code"], "message": error["message"]})
    return records


def missing_scip(client):
    status = check_response(client.get("/api/solvers/status"))
    assert not status["scip"]["available"] and status["highs"]["available"]
    model = package("MIQP", "minimize", "(power - 1.3)**2", [("power", "Integers", 3)], "power <= 3")
    model_id = check_response(client.post("/api/models", json=model))["id"]
    trial = check_response(client.post(f"/api/models/{model_id}/test-jobs", json={"parameters": {}}))
    for _ in range(100):
        task = check_response(client.get("/api/tasks/" + trial["id"]))
        if task["status"] == "FAILED":
            break
        time.sleep(.1)
    assert task["status"] == "FAILED", task["status"]
    result = check_response(client.get("/api/tasks/" + trial["id"] + "/result"))
    error = result["solver_route_error"]
    assert error["error_code"] == "SOLVER_UNAVAILABLE" and error["recommended_solver"] is None
    assert "requirements-scip.txt" in error["message"]
    return [{"case": "missing SCIP", "task": trial["id"], "task_status": task["status"], "objective": None,
             "error": error["error_code"], "route": error, "capability": status["scip"],
             "commit": task["trace"]["execution_environment"]["platform_commit"]}]


def existing_jobs(client):
    records = []
    for model, threads in [("economic_dispatch", n) for n in (None, 1, 2, None)] + [("unit_commitment_day_ahead", None)]:
        settings = {} if threads is None else {"thread_num": threads}
        task = check_response(client.post("/api/tasks", json={"model_code": model, "async_run": False, **settings}))
        assert task["status"] == "SUCCESS", (model, task.get("error"))
        r = check_response(client.get("/api/tasks/" + task["id"] + "/result"))
        if model == "economic_dispatch":
            assert abs(r["objective_value"] - 160300) <= .01
        else:
            assert r["problem_type"] == "MILP"
            assert max(item["integrality_violation"] for item in r["solution_evidence"]["variable_checks"]) <= 1e-6
        records.append({"case": model, "threads": threads, "task": task["id"], "task_status": task["status"],
                        "type": r["problem_type"], "solver": r["solver_name"], "termination": r["termination_condition"],
                        "objective": r["objective_value"], "residual": r["solution_evidence"]["max_constraint_violation"],
                        "commit": r["execution_environment"]["platform_commit"], "error": None})
    return records


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", choices=["qp", "miqp", "missing-scip", "existing", "package"], default="qp")
    parser.add_argument("--url", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with httpx.Client(base_url=args.url, timeout=90, trust_env=False) as client:
        if args.phase == "missing-scip":
            records = missing_scip(client)
        elif args.phase == "existing":
            records = existing_jobs(client)
        elif args.phase == "package":
            records = run(client, "QP", package_smoke=True) + run(client, "MIQP", package_smoke=True)
        else:
            records = run(client, args.phase.upper())
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for r in records:
        print(r["case"], r["task"], r["task_status"], r["objective"], r["error"])
