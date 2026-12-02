from __future__ import annotations

from typing import Any

import pyomo.environ as pyo

from app.problem_type_diagnosis import normalize_problem_type
from app.schemas.result import SolverRunResult
from app.solvers.base import SolverProgressCallback, UnavailableSolverAdapter
from app.solvers.highs_adapter import HiGHSAdapter, highs_qp_available
from app.solvers.quadratic import QuadraticModelError, checked_objective
from app.solvers.nlp_adapter import NLPSolverAdapter


PROBLEM_SOLVER_ROUTE = {
    "LP": "HiGHS",
    "MILP": "HiGHS",
    "QP": "HiGHS",
    "MIQP": None,
    "NLP": "Ipopt",
    "MINLP_RESERVED": None,
}


class SolverRouteError(RuntimeError):
    def __init__(self, payload: dict[str, Any]) -> None:
        self.payload = payload
        super().__init__(str(payload))


class ScipAdapter(UnavailableSolverAdapter):
    def __init__(self) -> None:
        super().__init__("SCIP", [], "Production MINLP solving is not supported. Choose a linearization strategy or simplify the model.")


class SolverRouter:
    def __init__(self) -> None:
        self.adapters = {
            "highs": HiGHSAdapter(),
            "ipopt": NLPSolverAdapter(),
            "scip": ScipAdapter(),
        }

    def route(self, problem_type: str | None, requested_solver: str | None = None) -> dict[str, Any]:
        normalized_type = normalize_problem_type(problem_type)
        if normalized_type == "MINLP_RESERVED" and not requested_solver:
            return {
                "ok": False,
                "status": "minlp_reserved",
                "problem_type": normalized_type,
                "recommended_solver": None,
                "selected_solver": None,
                "supported_problem_types": [],
                "available": False,
                "error_code": "MINLP_RESERVED_UNSUPPORTED",
                "message": "当前模型被识别为 MINLP，平台当前未开放生产级 MINLP 求解。请改用线性化策略，或移除整数变量后使用 NLP。",
            }
        if normalized_type == "MIQP":
            return {"ok": False, "status": "solver_unsupported_problem_type", "problem_type": normalized_type,
                "recommended_solver": None, "selected_solver": requested_solver, "available": False,
                "supported_problem_types": [], "error_code": "SOLVER_UNSUPPORTED_PROBLEM_TYPE",
                "message": f"平台当前未开放原生 {normalized_type} 求解；类型识别或 PWL 转换不代表原生求解能力。"}
        recommended = PROBLEM_SOLVER_ROUTE.get(normalized_type)
        if not recommended and not requested_solver:
            return {
                "ok": False,
                "status": "unsupported_problem_type",
                "problem_type": normalized_type,
                "recommended_solver": None,
                "selected_solver": None,
                "error_code": "PROBLEM_TYPE_UNKNOWN",
                "message": f"Unsupported or unknown problem type: {normalized_type}",
            }
        solver_name = requested_solver or recommended
        key = self._key(solver_name)
        adapter = self.adapters.get(key)
        if adapter is None:
            return {
                "ok": False,
                "status": "solver_unavailable",
                "problem_type": normalized_type,
                "recommended_solver": recommended,
                "selected_solver": solver_name,
                "error_code": "SOLVER_UNKNOWN",
                "message": f"Unknown solver: {solver_name}",
            }
        supported = normalized_type in getattr(adapter, "supported_problem_types", [])
        if normalized_type == "QP" and str(solver_name).lower() == "appsi_highs":
            supported = False
        available = highs_qp_available() if key == "highs" and normalized_type == "QP" else bool(adapter.available())
        if normalized_type == "QP" and not highs_qp_available():
            recommended = None
        return {
            "ok": supported and available,
            "status": "ok" if supported and available else "solver_unavailable" if supported else "solver_unsupported_problem_type",
            "problem_type": normalized_type,
            "recommended_solver": recommended,
            "selected_solver": getattr(adapter, "name", solver_name),
            "supported_problem_types": getattr(adapter, "supported_problem_types", []),
            "available": available,
            "error_code": None if supported and available else "SOLVER_UNSUPPORTED_PROBLEM_TYPE" if not supported else "SOLVER_UNAVAILABLE",
            "message": None if supported and available else self._message(adapter, normalized_type, solver_name, supported, available),
        }

    def solve(
        self,
        model: Any,
        *,
        problem_type: str | None,
        requested_solver: str | None = None,
        mip_gap: float = 0.001,
        time_limit_seconds: int = 300,
        threads: int | None = None,
        nlp_tolerance: float | None = None,
        max_iter: int | None = None,
        acceptable_tol: float | None = None,
        progress_callback: SolverProgressCallback | None = None,
    ) -> SolverRunResult:
        declared = normalize_problem_type(problem_type or self.infer_problem_type_from_model(model))
        route = self.route(declared, requested_solver)
        if route["ok"] or declared in {"QP", "MIQP"}:
            actual_type = self.infer_problem_type_from_model(model)
            if declared != actual_type and {declared, actual_type}.intersection({"QP", "MIQP"}):
                raise SolverRouteError({"ok": False, "status": "problem_type_mismatch", "error_code": "PROBLEM_TYPE_MISMATCH",
                    "problem_type": actual_type, "declared_problem_type": declared,
                    "message": f"声明为 {declared}，参数绑定后的结构为 {actual_type}。"})
        if not route["ok"]:
            raise SolverRouteError(route)
        if route["problem_type"] == "QP":
            try:
                objective, _ = checked_objective(model, "QP")
                incompatible = [key for key, value in {"nlp_tolerance": nlp_tolerance, "max_iter": max_iter,
                                "acceptable_tol": acceptable_tol}.items() if value is not None]
                if incompatible:
                    raise QuadraticModelError("不兼容的 solver_config 参数：" + ", ".join(incompatible))
            except (ValueError, ArithmeticError) as exc:
                raise SolverRouteError({**route, "ok": False, "status": "invalid_quadratic_model",
                    "error_code": "QUADRATIC_MODEL_INVALID", "message": str(exc)}) from exc
            return self.adapters["highs"].solve_qp(model, objective, time_limit_seconds=time_limit_seconds, threads=threads)
        self._assert_highs_can_accept_model(model, route)
        adapter = self.adapters[self._key(str(route["selected_solver"]))]
        solve_options: dict[str, Any] = {
            "mip_gap": mip_gap,
            "time_limit_seconds": time_limit_seconds,
            "threads": threads,
            "progress_callback": progress_callback,
        }
        if self._key(str(route["selected_solver"])) == "ipopt":
            solve_options.update(
                {
                    "nlp_tolerance": nlp_tolerance,
                    "max_iter": max_iter,
                    "acceptable_tol": acceptable_tol,
                }
            )
        return adapter.solve(
            model,
            **solve_options,
        )

    def infer_problem_type_from_model(self, model: Any, default: str = "LP") -> str:
        has_integer = any(var.is_integer() or var.is_binary() for component in model.component_objects(pyo.Var, active=True) for var in component.values())
        nonlinear_constraint = any(
            constraint.active and (constraint.body.polynomial_degree() is None or constraint.body.polynomial_degree() > 1)
            for component in model.component_objects(pyo.Constraint, active=True)
            for constraint in component.values()
        )
        objective_degrees = [
            item.expr.polynomial_degree()
            for objective in model.component_objects(pyo.Objective, active=True)
            for item in objective.values()
        ]
        nonlinear_objective = any(degree is None or degree > 2 for degree in objective_degrees)
        if nonlinear_constraint or nonlinear_objective:
            return "MINLP_RESERVED" if has_integer else "NLP"
        if any(degree == 2 for degree in objective_degrees):
            return "MIQP" if has_integer else "QP"
        return "MILP" if has_integer else default

    def _key(self, solver_name: str | None) -> str:
        value = str(solver_name or "").lower()
        if value in {"highs", "appsi_highs"}:
            return "highs"
        if value in {"ipopt"}:
            return "ipopt"
        if value in {"scip", "bonmin", "scip/bonmin"}:
            return "scip"
        return value

    def _message(self, adapter: Any, problem_type: str, solver_name: str, supported: bool, available: bool) -> str:
        if not supported:
            return f"{solver_name} does not support {problem_type}; supported types: {getattr(adapter, 'supported_problem_types', [])}"
        return f"{solver_name} is not available; no fallback solver was used"

    def _assert_highs_can_accept_model(self, model: Any, route: dict[str, Any]) -> None:
        if self._key(str(route.get("selected_solver"))) != "highs":
            return
        problem_type = normalize_problem_type(route.get("problem_type"))
        nonlinear_constraints = []
        for component in model.component_objects(pyo.Constraint, active=True):
            for index, constraint in component.items():
                if not constraint.active:
                    continue
                degree = constraint.body.polynomial_degree()
                if degree is None or degree > 1:
                    nonlinear_constraints.append({"constraint": f"{component.name}[{index}]", "degree": degree})
                    if len(nonlinear_constraints) >= 5:
                        break
            if len(nonlinear_constraints) >= 5:
                break
        if nonlinear_constraints:
            raise SolverRouteError(
                {
                    "ok": False,
                    "status": "nonlinear_not_linearized",
                    "problem_type": problem_type,
                    "selected_solver": route.get("selected_solver"),
                    "recommended_solver": "NLP/MINLP reserved",
                    "error_code": "NONLINEAR_NOT_LINEARIZED",
                    "message": "HiGHS cannot solve nonlinear constraints directly. Convert bilinear/function terms with McCormick or PWL before solving.",
                    "nonlinear_constraints": nonlinear_constraints,
                }
            )
        objectives = []
        for objective in model.component_objects(pyo.Objective, active=True):
            for index, item in objective.items():
                degree = item.expr.polynomial_degree()
                objectives.append({"objective": f"{objective.name}[{index}]", "degree": degree})
                if degree is None or (problem_type in {"LP", "MILP"} and degree > 1) or degree > 2:
                    raise SolverRouteError(
                        {
                            "ok": False,
                            "status": "nonlinear_not_linearized",
                            "problem_type": problem_type,
                            "selected_solver": route.get("selected_solver"),
                            "recommended_solver": None,
                            "error_code": "NONLINEAR_NOT_LINEARIZED",
                            "message": "HiGHS route rejected an objective that is not compatible with the requested problem type.",
                            "objectives": objectives,
                        }
                    )

    def _model_has_nonlinearity(self, model: Any) -> bool:
        for component in model.component_objects(pyo.Constraint, active=True):
            for constraint in component.values():
                if not constraint.active:
                    continue
                degree = constraint.body.polynomial_degree()
                if degree is None or degree > 1:
                    return True
        for objective in model.component_objects(pyo.Objective, active=True):
            for item in objective.values():
                degree = item.expr.polynomial_degree()
                if degree is None or degree > 1:
                    return True
        return False


solver_router = SolverRouter()
