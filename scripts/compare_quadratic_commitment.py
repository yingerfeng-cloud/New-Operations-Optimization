"""Compare the existing commitment constraints and segment-binary PWL compiler."""
import argparse
import importlib.metadata
import json
from pathlib import Path
import platform
from time import monotonic

import pyomo.environ as pyo

from app.builders.unit_commitment_builder import build_unit_commitment_model
from app.services.pwl_modeling_service import pwl_modeling_service
from app.solvers.scip_adapter import original_residuals, scip_version
from app.solvers.solver_router import solver_router


def compare():
    data = {"unit": ["A", "B"], "time": [0, 1, 2, 3], "delta_t": 1, "load_forecast": [42, 64, 78, 54],
            "renewable_forecast": [0]*4, "reserve_ratio": .15, "unit_min_output": {"A": 10, "B": 6},
            "unit_max_output": {"A": 60, "B": 55}, "fuel_cost": {"A": 8, "B": 5},
            "startup_cost": {"A": 50, "B": 35}, "initial_unit_status": {"A": 1, "B": 0},
            "initial_unit_output": {"A": 28, "B": 0}, "ramp_up_limit": {"A": 40, "B": 32},
            "ramp_down_limit": {"A": 40, "B": 32}}
    quadratic = {"A": .09, "B": .21}
    rows = []
    for kind in ("MILP", "MIQP"):
        model, _ = build_unit_commitment_model(data)
        nonlinear_cost = sum(quadratic[u] * model.unit_output[u, t]**2 for u in model.U for t in model.T)
        original_cost = model.objective.expr + nonlinear_cost
        if kind == "MIQP":
            model.objective.set_value(original_cost)
        else:
            model.quadratic_fuel = pyo.Var(model.U, model.T)
            for u in model.U:
                xs = [data["unit_max_output"][u]*i/4 for i in range(5)]
                pwl_modeling_service.add_piecewise_1d(model, base_name=f"fuel_{u}", index_sets=[model.T], index_count=1,
                    points=[[x, quadratic[u]*x*x] for x in xs], x_expr=lambda idx, u=u: model.unit_output[u,idx[0]],
                    y_expr=lambda idx, u=u: model.quadratic_fuel[u,idx[0]])
            model.objective.set_value(model.objective.expr + sum(model.quadratic_fuel.values()))
        start = monotonic()
        result = solver_router.solve(model, problem_type=kind, time_limit_seconds=10, mip_gap=0, threads=1)
        elapsed = monotonic() - start
        row = {"type": kind, "solver": result.solver_name, "termination": result.termination_condition,
               "status": result.status, "reported_objective": result.objective_value, "bound": result.best_bound,
               "reported_gap": result.mip_gap, "adapter_seconds": result.solve_time, "wall_seconds": elapsed}
        if result.status in {"feasible", "optimal"}:
            row.update(original_cost=float(pyo.value(original_cost)), unit_output=result.variable_values["unit_output"],
                       unit_on=result.variable_values["unit_on"], startup=result.variable_values["unit_startup"],
                       residuals=original_residuals(model, model.component_data_objects(pyo.Var, active=True)))
            assert max(row["residuals"].values()) <= 1e-6, row
        rows.append(row)
    return {"platform": platform.platform(), "python": platform.python_version(),
            "packages": {pkg: importlib.metadata.version(pkg) for pkg in ("pyomo", "highspy", "pyscipopt")},
            "scip": scip_version(), "seconds_limit": 10, "threads": 1, "requested_gap": 0,
            "pwl_segments_per_unit": 4, "data": data, "quadratic_fuel_coefficients": quadratic, "runs": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    results = compare()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(results, indent=2) + "\n")
    for row in results["runs"]:
        print(row["type"], row["status"], row.get("original_cost"), row["reported_gap"], row["wall_seconds"])
