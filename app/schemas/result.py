from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class SolverRunResult(BaseModel):
    status: str
    objective_value: float | None = None
    objective: float | None = None
    solve_time: float = 0.0
    mip_gap: float | None = None
    variable_values: dict[str, Any] = Field(default_factory=dict)
    variables: dict[str, Any] = Field(default_factory=dict)
    solver_log: str = ""
    raw_termination_condition: str = ""
    solver_type: str | None = None
    solver_name: str | None = None
    solver_interface: str | None = None
    solver_version: str | None = None
    equivalent_reformulation: bool = False
    best_bound: float | None = None
    local_optimum_warning: bool = False
    termination_condition: str | None = None
    constraint_violation_summary: dict[str, Any] = Field(default_factory=dict)
    solver_available: bool | None = None
    solver_message: str = ""
    message: str = ""


class SolveResult(BaseModel):
    job_id: str | None = None
    model_id: str | None = None
    status: str
    objective_value: float | None = None
    solve_time: float = 0.0
    variable_values: dict[str, Any] = Field(default_factory=dict)
    solver_log: str = ""
    metrics: dict[str, Any] = Field(default_factory=dict)
    series: list[dict[str, Any]] = Field(default_factory=list)
    chart: dict[str, Any] = Field(default_factory=dict)
    diagnosis: list[dict[str, Any]] = Field(default_factory=list)
    business_output: dict[str, Any] = Field(default_factory=dict)
    business_explanation: dict[str, Any] | str = Field(default_factory=dict)
    result_views: list[dict[str, Any]] = Field(default_factory=list)
    result_capabilities: list[str] = Field(default_factory=list)
    result_metadata: dict[str, Any] = Field(default_factory=dict)
