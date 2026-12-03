from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from app.utils import now_text


TaskStatus = Literal[
    "PENDING",
    "QUEUED",
    "RUNNING",
    "VALIDATING",
    "BUILDING_MODEL",
    "SOLVING",
    "FORMATTING_RESULT",
    "SUCCESS",
    "FAILED",
    "INFEASIBLE",
    "TIMEOUT",
    "CANCELLED",
    "INTERRUPTED",
]


class SolverOptions(BaseModel):
    solver: str = "auto"
    mip_gap: float = 0.001
    time_limit_seconds: float = Field(default=300, gt=0, le=86400)
    thread_num: int | None = None
    presolve: bool = True
    solver_config: dict[str, Any] = Field(default_factory=dict)


class SolveRequest(SolverOptions):
    model_config = ConfigDict(protected_namespaces=())

    scene: str = "power optimization"
    model: str = "unit commitment day-ahead"
    model_code: str | None = None
    model_id: str | None = None
    horizon: int | None = None
    interval_minutes: int | None = None
    mode: str = "business_semantic"
    async_run: bool = True
    idempotency_key: str | None = None
    max_retries: int = 0
    objective_config: dict[str, Any] = Field(default_factory=dict)
    constraint_config: dict[str, Any] = Field(default_factory=dict)
    runtime_parameters: dict[str, Any] = Field(default_factory=dict)
    parameters: dict[str, Any] = Field(default_factory=dict)
    payload: dict[str, Any] = Field(default_factory=dict)


class TaskView(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    id: str
    attempt_id: str = ""
    model_id: str | None = None
    resolved_model_id: str | None = None
    resolved_model_code: str | None = None
    resolution_warning: str | None = None
    scene: str
    model: str
    solver: str
    status: TaskStatus
    progress: int
    gap: str
    cost: float
    objective_value: float | None = None
    risk: str
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    duration_seconds: float | None = None
    retry_count: int = 0
    error: str | None = None
    recent_logs: list[str] = Field(default_factory=list)
    trace: dict[str, Any] = Field(default_factory=dict)
    runtime_parameters: dict[str, Any] = Field(default_factory=dict)
    model_version: str | None = None
    model_content_hash: str | None = None
    horizon: int | None = None
    interval_minutes: float | None = None
    attempt_history: list[dict[str, Any]] = Field(default_factory=list)
    problem_type: str | None = None
    solver_available: bool | None = None
    termination_condition: str | None = None
    constraint_violation_summary: dict[str, Any] = Field(default_factory=dict)
    local_optimum_warning: bool | None = None


@dataclass
class TaskRecord:
    id: str
    request: SolveRequest
    attempt_id: str = field(default_factory=lambda: uuid4().hex)
    status: TaskStatus = "PENDING"
    progress: int = 5
    gap: str = "-"
    cost: float = 0.0
    objective_value: float | None = None
    risk: str = "low"
    created_at: str = field(default_factory=now_text)
    started_at: str | None = None
    finished_at: str | None = None
    duration_seconds: float | None = None
    retry_count: int = 0
    max_retries: int = 0
    attempt_history: list[dict[str, Any]] = field(default_factory=list)
    result: dict[str, Any] | None = None
    error: str | None = None
    trace: dict[str, Any] = field(default_factory=dict)
    logs: list[str] = field(default_factory=list)
    run_metrics: dict[str, Any] = field(default_factory=dict)

    def resolved_objective_value(self) -> float | None:
        value = self.objective_value
        if value is None and isinstance(self.result, dict):
            value = self.result.get("objective_value")
            if value is None and isinstance(self.result.get("metrics"), dict):
                value = self.result["metrics"].get("objective_value")
        if value is None:
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    def view(self) -> TaskView:
        from app.services.result_diagnostics import result_diagnostics

        diagnostics = result_diagnostics(self.result or {})
        objective_value = self.resolved_objective_value()
        payload = self.request.payload or {}
        semantic = payload.get("semantic_spec") or {}
        keys = {str(item.get("math_param") or item.get("code") or item.get("key")) for item in semantic.get("parameters") or []}
        keys.update(self.request.parameters)
        keys.update(self.request.runtime_parameters)
        keys.update({"horizon", "delta_t", "interval_minutes", "time_step_seconds", "delivery_date", "timezone", "interval_starts", "time_axis"})
        context = payload.get("_result_context") or {}
        return TaskView(
            id=self.id,
            attempt_id=self.attempt_id,
            model_id=self.request.model_id,
            resolved_model_id=self.request.model_id,
            resolved_model_code=(self.request.payload or {}).get("resolved_model_code") or self.request.model_code,
            resolution_warning=(self.request.payload or {}).get("resolution_warning"),
            scene=self.request.scene,
            model=self.request.model,
            solver=self.request.solver,
            status=self.status,
            progress=self.progress,
            gap=self.gap,
            cost=round(float(self.cost), 2),
            objective_value=round(objective_value, 2) if objective_value is not None else None,
            risk=self.risk,
            created_at=self.created_at,
            started_at=self.started_at,
            finished_at=self.finished_at,
            duration_seconds=self.duration_seconds,
            retry_count=self.retry_count,
            error=self.error,
            recent_logs=self.logs[-5:],
            trace=dict(self.trace),
            runtime_parameters={key: payload.get(key, self.request.parameters.get(key, self.request.runtime_parameters.get(key))) for key in sorted(keys) if key in payload or key in self.request.parameters or key in self.request.runtime_parameters},
            model_version=context.get("version"), model_content_hash=context.get("content_hash"),
            horizon=payload.get("horizon"), interval_minutes=payload.get("interval_minutes"),
            attempt_history=list(self.attempt_history),
            **diagnostics,
        )


class TaskRecordState(BaseModel):
    id: str
    request: SolveRequest
    attempt_id: str = Field(default_factory=lambda: uuid4().hex)
    status: TaskStatus = "PENDING"
    progress: int = 5
    gap: str = "-"
    cost: float = 0.0
    objective_value: float | None = None
    risk: str = "low"
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    duration_seconds: float | None = None
    retry_count: int = 0
    max_retries: int = 0
    attempt_history: list[dict[str, Any]] = Field(default_factory=list)
    result: dict[str, Any] | None = None
    error: str | None = None
    trace: dict[str, Any] = Field(default_factory=dict)
    logs: list[str] = Field(default_factory=list)
    run_metrics: dict[str, Any] = Field(default_factory=dict)

    @classmethod
    def from_record(cls, record: TaskRecord) -> "TaskRecordState":
        return cls(**{name: getattr(record, name) for name in cls.model_fields})

    def to_record(self) -> TaskRecord:
        data = self.model_dump()
        data["request"] = self.request
        return TaskRecord(**data)
