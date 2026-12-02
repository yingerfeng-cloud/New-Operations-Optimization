"""Validate the bound Pyomo objective in its original variable coordinates."""
import math

import numpy as np
import pyomo.environ as pyo
from pyomo.repn import generate_standard_repn

MAX_QUADRATIC_VARIABLES = 1024
CURVATURE_TOLERANCE = 1e-10


class QuadraticModelError(ValueError):
    pass


def checked_objective(model, problem_type):
    objectives = list(model.component_data_objects(pyo.Objective, active=True))
    if len(objectives) != 1:
        raise QuadraticModelError("需要恰好一个活动目标")
    integer = any(v.is_integer() or v.is_binary() for v in model.component_data_objects(pyo.Var, active=True))
    if integer != (problem_type == "MIQP"):
        raise QuadraticModelError(f"变量整数性与 {problem_type} 不一致")
    for row in model.component_data_objects(pyo.Constraint, active=True):
        if row.body.polynomial_degree() not in (0, 1):
            raise QuadraticModelError(f"约束 {row.name} 必须为线性")
    objective = objectives[0]
    repn = generate_standard_repn(objective.expr, quadratic=True)
    if not repn.is_quadratic() or repn.nonlinear_expr is not None:
        raise QuadraticModelError(f"目标 {objective.name} 的展开结果不是二次多项式")
    if not all(math.isfinite(v) for v in (repn.constant, *repn.linear_coefs, *repn.quadratic_coefs)):
        raise QuadraticModelError("目标包含非有限系数")
    variables = {id(v) for pair in repn.quadratic_vars for v in pair}
    if len(variables) > MAX_QUADRATIC_VARIABLES:
        raise QuadraticModelError(f"二次项涉及 {len(variables)} 个变量，曲率校验上限为 {MAX_QUADRATIC_VARIABLES}")
    positions = {key: i for i, key in enumerate(sorted(variables))}
    hessian = np.zeros((len(positions), len(positions)))
    sign = 1 if objective.is_minimizing() else -1
    # For x' H x / 2, a*x_i² adds 2a on the diagonal; b*x_i*x_j adds b twice.
    for (a, b), coef in zip(repn.quadratic_vars, repn.quadratic_coefs):
        i, j = positions[id(a)], positions[id(b)]
        hessian[i, j] += sign * coef
        hessian[j, i] += sign * coef
    if not np.isfinite(hessian).all():
        raise QuadraticModelError("Hessian 包含非有限系数")
    try:
        smallest = float(np.linalg.eigvalsh(hessian)[0])
    except np.linalg.LinAlgError as exc:
        raise QuadraticModelError("Hessian 特征值未收敛") from exc
    uncertainty = np.finfo(float).eps * len(positions) * np.linalg.norm(hessian, ord=np.inf)
    if (not math.isfinite(smallest) or min(hessian.diagonal()) < 0
            or smallest < -CURVATURE_TOLERANCE or smallest - uncertainty < -CURVATURE_TOLERANCE):
        raise QuadraticModelError(f"无法确认目标方向要求的半正定曲率，方向归一化后最小特征值 {smallest:.9g}")
    return objective, repn
