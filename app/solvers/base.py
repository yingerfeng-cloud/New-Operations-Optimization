from __future__ import annotations

from collections.abc import Callable
from typing import Any, Protocol

from app.schemas.result import SolverRunResult


SolverProgressCallback = Callable[[dict[str, Any]], None]


def extract_variables(model: Any) -> dict[str, Any]:
    import pyomo.environ as pyo

    values: dict[str, Any] = {}
    business_labels = getattr(model, "_business_variable_labels", {}) or {}
    for component in model.component_objects(pyo.Var, active=True):
        name = component.getname()
        if name in business_labels:
            meta = business_labels[name]
            base = str(meta.get("base") or name)
            key = ",".join(meta.get("keys") or []) or str(meta.get("label") or name)
            for index in component:
                value = pyo.value(component[index], exception=False)
                values.setdefault(base, {})[key] = None if value is None else round(float(value), 6)
            continue
        data: dict[str, float] = {}
        for index in component:
            label = _variable_label(name, index)
            value = pyo.value(component[index], exception=False)
            data[label] = None if value is None else round(float(value), 6)
        values[name] = data
    return values


def _variable_label(name: str, index: Any) -> str:
    if index is None:
        return name
    if isinstance(index, tuple):
        return f"{name}[{','.join(map(str, index))}]"
    return f"{name}[{index}]"


class SolverAdapter(Protocol):
    name: str
    supported_problem_types: list[str]

    def available(self) -> bool:
        ...

    def solve(
        self,
        model: Any,
        *,
        mip_gap: float = 0.001,
        time_limit_seconds: int = 300,
        threads: int | None = None,
        progress_callback: SolverProgressCallback | None = None,
    ) -> SolverRunResult:
        ...


class UnavailableSolverAdapter:
    def __init__(self, name: str, supported_problem_types: list[str], install_hint: str) -> None:
        self.name = name
        self.supported_problem_types = supported_problem_types
        self.install_hint = install_hint

    def available(self) -> bool:
        return False

    def solve(
        self,
        model: Any,
        *,
        mip_gap: float = 0.001,
        time_limit_seconds: int = 300,
        threads: int | None = None,
        progress_callback: SolverProgressCallback | None = None,
    ) -> SolverRunResult:
        raise RuntimeError(f"{self.name} solver is not available. {self.install_hint}")
