"""Exact convex MIQP via a continuous epigraph (hypograph for maximization)."""
import math
import time
from functools import lru_cache

import pyomo.environ as pyo
from pyomo.repn import generate_standard_repn

from app.schemas.result import SolverRunResult
from app.solvers.base import extract_variables
from app.solvers.quadratic import QuadraticModelError

SCIP_INSTALL_HINT = "SCIP 不可用，请安装 requirements-scip.txt 中与当前平台兼容的 PySCIPOpt wheel。"
FEASIBILITY_TOLERANCE = 1e-6


@lru_cache(maxsize=1)
def scip_version():
    try:
        from pyscipopt import Model

        probe = Model()
        return f"{probe.getMajorVersion()}.{probe.getMinorVersion()}.{probe.getTechVersion()}"
    except (ImportError, OSError, RuntimeError, AttributeError):
        return None


def termination_status(reason, has_solution):
    if reason == "optimal":
        return "optimal" if has_solution else "failed"
    if reason in {"infeasible", "unbounded"}:
        return reason
    if reason == "inforunbd":
        return "failed"
    if has_solution:
        return "feasible"
    return "timeout" if reason == "timelimit" else "failed"


class ScipAdapter:
    name = "SCIP"
    supported_problem_types = ["MIQP"]

    def available(self):
        return scip_version() is not None

    def solve_quadratic(self, model, objective, repn, *, mip_gap, time_limit_seconds, threads=None):
        from pyscipopt import Model, quicksum

        started = time.monotonic()
        scip = Model()
        scip.hideOutput()
        scip.setRealParam("limits/time", float(time_limit_seconds))
        scip.setRealParam("limits/gap", float(mip_gap))
        scip.setRealParam("numerics/feastol", 1e-9)
        if threads is not None:
            scip.setIntParam("parallel/maxnthreads", int(threads))
            scip.setIntParam("lp/threads", int(threads))

        def finite(number):
            value = float(number)
            if not math.isfinite(value) or scip.isInfinity(abs(value)):
                raise QuadraticModelError(f"模型数值 {value} 超出 SCIP 的有限范围")
            return value

        variables = list(model.component_data_objects(pyo.Var, active=True))
        native = {}
        for i, var in enumerate(variables):
            if not (var.is_binary() or var.is_integer() or var.is_continuous()):
                raise QuadraticModelError(f"不支持变量域 {var.name}: {var.domain}")
            lb, ub = (var.value, var.value) if var.fixed else var.bounds
            native[id(var)] = scip.addVar(name=f"v{i}", vtype="B" if var.is_binary() else "I" if var.is_integer() else "C",
                lb=finite(lb) if lb is not None else None, ub=finite(ub) if ub is not None else None)

        def affine(row):
            return quicksum(finite(c) * native[id(v)] for c, v in zip(row.linear_coefs, row.linear_vars)) + finite(row.constant)

        for row in model.component_data_objects(pyo.Constraint, active=True):
            representation = generate_standard_repn(row.body)
            if not representation.is_linear():
                raise QuadraticModelError(f"约束 {row.name} 必须为线性")
            body = affine(representation)
            if row.equality:
                scip.addCons(body == finite(row.lower))
            else:
                if row.has_lb():
                    scip.addCons(body >= finite(row.lower))
                if row.has_ub():
                    scip.addCons(body <= finite(row.upper))

        cost = affine(repn) + quicksum(finite(c) * native[id(a)] * native[id(b)]
                                      for c, (a, b) in zip(repn.quadratic_coefs, repn.quadratic_vars))
        t = scip.addVar(name="original_objective_bound", vtype="C", lb=None, ub=None)
        minimize = objective.is_minimizing()
        scip.addCons(t >= cost if minimize else t <= cost)
        scip.setObjective(t, "minimize" if minimize else "maximize")
        scip.optimize()
        reason = str(scip.getStatus())
        sol = scip.getBestSol() if scip.getNSols() else None
        status = termination_status(reason, sol is not None)
        bound = float(scip.getDualbound())
        bound = bound if math.isfinite(bound) and not scip.isInfinity(abs(bound)) else None
        gap = None
        objective_value = None
        violations = {}
        values = {}
        if status in {"optimal", "feasible"}:
            for var in variables:
                var.set_value(finite(scip.getSolVal(sol, native[id(var)])), skip_validation=True)
            # Only original Pyomo variables and rows are read for business results.
            objective_value = finite(pyo.value(objective))
            violations = original_residuals(model, variables)
            if max(violations.values()) > FEASIBILITY_TOLERANCE:
                raise QuadraticModelError(f"SCIP 返回解未通过原模型可行性复核：{violations}")
            values = extract_variables(model)
            if bound is not None:
                reported = float(scip.getGap())
                if math.isfinite(reported) and not scip.isInfinity(abs(reported)):
                    gap = reported
        return SolverRunResult(status=status, solver_name=self.name, solver_type="MIQP", solver_interface="PySCIPOpt",
            solver_version=scip_version(), solver_available=True, equivalent_reformulation=True, best_bound=bound,
            mip_gap=gap, variable_values=values, objective_value=objective_value, constraint_violation_summary=violations,
            termination_condition=reason, raw_termination_condition=reason, solve_time=time.monotonic() - started,
            solver_log=f"SCIP {scip_version()}: {reason}", message="有可行解，未证明最优" if status == "feasible" else "")


def original_residuals(model, variables):
    constraint = bounds = integrality = 0.0
    for row in model.component_data_objects(pyo.Constraint, active=True):
        body = float(pyo.value(row.body))
        if not math.isfinite(body):
            raise QuadraticModelError(f"原约束 {row.name} 残差不是有限数")
        if row.has_lb():
            constraint = max(constraint, pyo.value(row.lower) - body)
        if row.has_ub():
            constraint = max(constraint, body - pyo.value(row.upper))
    for var in variables:
        value = var.value
        if var.lb is not None:
            bounds = max(bounds, var.lb - value)
        if var.ub is not None:
            bounds = max(bounds, value - var.ub)
        if var.is_integer() or var.is_binary():
            integrality = max(integrality, abs(value - round(value)))
    return {"max_violation": constraint, "max_bound_violation": bounds, "max_integrality_violation": integrality}
