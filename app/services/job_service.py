from __future__ import annotations

import os
import uuid
import hashlib
import json
from copy import deepcopy

from fastapi import HTTPException

from app.jobs.job_runner import job_runner
from app.schemas.solve import SolveRequest, TaskRecord, TaskView
from app.semantic.semantic_mapper import map_business_parameters
from app.semantic.semantic_validator import RuntimeParameterValidator
from app.services.model_service import DIRECT_CALLABLE_STATUSES, model_service
from app.services.model_set_reference_validator import validate_set_references
from app.services.template_service import template_library
from app.services.time_dimension_service import normalize_runtime_time_dimension, resolve_time_dimension_config, validate_fixed_time_inputs
from app.storage.memory_store import STORE
from app.utils import now_text


class JobService:
    def create_task(self, req: SolveRequest, *, testing_model=None) -> TaskRecord:
        with STORE.lock:
            fingerprint_data = req.model_dump(mode="json", exclude={"idempotency_key"})
            if testing_model is not None:
                fingerprint_data["tested_content_hash"] = model_service._content_hash(testing_model)
            fingerprint = hashlib.sha256(json.dumps(fingerprint_data, sort_keys=True).encode()).hexdigest()
            if req.idempotency_key:
                previous = next((task for task in STORE.tasks.values() if task.request.idempotency_key == req.idempotency_key), None)
                if previous:
                    context = previous.trace.get("model_test") or {}
                    if testing_model is not None and model_service._content_hash(testing_model) in {context.get("source_content_hash"), context.get("tested_content_hash")}:
                        fingerprint_data["tested_content_hash"] = context.get("submitted_content_hash") or context.get("source_content_hash")
                        fingerprint = hashlib.sha256(json.dumps(fingerprint_data, sort_keys=True).encode()).hexdigest()
                    if previous.trace.get("request_fingerprint") != fingerprint:
                        raise HTTPException(status_code=409, detail={"code": "IDEMPOTENCY_KEY_REUSED", "message": "同一提交标识不能用于不同参数，请先查看原任务。"})
                    return previous
            req.payload.pop("_model_test", None)
            self._prepare_request(req, testing_model=testing_model)
            from app.services.market_calendar import apply_task_calendar
            apply_task_calendar(req)
            if testing_model is not None:
                original = model_service.get_model(testing_model.id)
                req.payload["_model_test"] = {"source_hash": model_service._content_hash(original), "dependencies": deepcopy(testing_model.function_dependencies), "component_dependencies": deepcopy(testing_model.component_dependencies), "prepared_model": testing_model.model_dump(mode="json")}
            task_id = f"OPT-{uuid.uuid4().hex[:10].upper()}"
            record = TaskRecord(id=task_id, request=req, max_retries=max(0, req.max_retries))
            from app.report_identity import current_identity
            record.trace["submitted_by"] = current_identity.get().name
            record.trace["request_fingerprint"] = fingerprint
            if testing_model is not None:
                record.trace["model_test"] = {"model_id": testing_model.id, "tested_content_hash": model_service._content_hash(testing_model),
                    "submitted_content_hash": model_service._content_hash(testing_model),
                    "source_content_hash": req.payload["_model_test"]["source_hash"], "submission_key": req.idempotency_key}
            STORE.tasks[task_id] = record
            STORE.save_runtime()
        if os.getenv("OPTIFORGE_SYNC_JOBS") == "true" or req.async_run is False:
            job_runner.run(task_id)
        else:
            job_runner.start(task_id)
        return record

    def list_tasks(self) -> list[TaskView]:
        with STORE.lock:
            return [task.view() for task in sorted(STORE.tasks.values(), key=lambda item: item.created_at, reverse=True)]

    def get_task(self, task_id: str) -> TaskRecord:
        with STORE.lock:
            task = STORE.tasks.get(task_id)
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        return task

    def cancel_task(self, task_id: str) -> TaskView:
        with STORE.lock:
            task = self.get_task(task_id)
            if task.status not in {"PENDING", "QUEUED", "RUNNING", "VALIDATING", "BUILDING_MODEL", "SOLVING", "FORMATTING_RESULT"}:
                raise HTTPException(status_code=409, detail=f"Cannot cancel task in status {task.status}")
            task.status = "CANCELLED"
            task.progress = 100
            task.finished_at = now_text()
            task.error = "Task cancelled by user"
            STORE.save_runtime()
        return task.view()

    def retry_task(self, task_id: str) -> TaskView:
        with STORE.lock:
            task = deepcopy(self.get_task(task_id))
            if task.status not in {"FAILED", "TIMEOUT", "CANCELLED", "INTERRUPTED"}:
                raise HTTPException(status_code=409, detail=f"Cannot retry task in status {task.status}")
            self._validate_historical_dependencies(task)
            from app.jobs.attempt_history import archive_attempt
            archive_attempt(task)
            task.trace["retry_boundary"] = {"mode": "current_kernel", "source_identity_hash": (task.trace.get("execution_environment") or {}).get("identity_hash", "unknown"),
                "message": "失败重试复用冻结依赖和请求，由当前执行内核计算；各次实际环境单独留存。"}
            task.attempt_id = uuid.uuid4().hex
            task.error = None
            task.result = None
            task.objective_value = None
            task.cost = 0.0
            task.gap = "-"
            task.risk = "low"
            task.progress = 5
            task.status = "PENDING"
            task.retry_count += 1
            task.started_at = None
            task.finished_at = None
            task.duration_seconds = None
            task.trace.pop("stage_timings", None)
            task.trace.pop("solver_progress", None)
            for key in ("validation_seconds", "model_build_seconds", "solve_seconds", "format_seconds"):
                task.trace.pop(key, None)
            STORE.tasks[task_id] = task
            STORE.results.pop(task_id, None)
            STORE.save_runtime()
        if os.getenv("OPTIFORGE_SYNC_JOBS") == "true" or task.request.async_run is False:
            job_runner.run(task_id)
        else:
            job_runner.start(task_id)
        return task.view()

    @staticmethod
    def _validate_historical_dependencies(task: TaskRecord) -> None:
        from app.schemas.model import ModelPackage
        from app.services.function_dependencies import dependency_snapshots
        payload = task.request.payload
        if not any(payload.get(key) for key in ("semantic_spec", "component_spec", "generic_spec")):
            raise HTTPException(status_code=409, detail={"code": "TASK_HISTORY_UNREPLAYABLE", "message": "任务未保留当时的模型定义，原结果保留；请明确建立当前模型后重新计算。"})
        context = payload.get("_result_context") or {}
        config = resolve_time_dimension_config(model=None, semantic_spec=payload.get("semantic_spec"),
            component_spec=payload.get("component_spec"), generic_spec=payload.get("generic_spec"), runtime_parameters={})
        validate_fixed_time_inputs(config, payload)
        if payload.get("delivery_date") or payload.get("interval_starts"):
            from app.services.market_calendar import apply_task_calendar
            apply_task_calendar(task.request.model_copy(deep=True))
        model = ModelPackage(name=task.request.model, scene=task.request.scene,
            semantic_spec=payload.get("semantic_spec") or {}, component_spec=payload.get("component_spec") or {},
            parameters={"function_asset_bindings": payload.get("function_asset_bindings") or {}},
            function_dependencies=context.get("function_dependencies") or {}, component_dependencies=context.get("component_dependencies") or {})
        from app.services.component_dependencies import validate_manifest, component_refs
        validate_manifest(model.component_dependencies, component_refs(model))
        actual_components = payload.get("_component_dependencies") or {}
        if model.component_dependencies and not actual_components:
            raise HTTPException(status_code=409, detail={"code": "TASK_HISTORY_UNREPLAYABLE", "message": "历史任务缺少组件执行快照。"})
        validate_manifest(actual_components, component_refs(model))
        if model.component_dependencies != (payload.get("_component_dependencies") or {}):
            raise HTTPException(status_code=409, detail={"code": "TASK_HISTORY_UNREPLAYABLE", "message": "历史任务的组件清单不完整或不一致。"})
        expected = dependency_snapshots(model, require_pinned=True)
        actual = payload.get("_function_asset_snapshots") or {}
        from app.services.function_asset_service import function_asset_hash
        if expected.keys() != actual.keys() or any(function_asset_hash(actual[key]) != function_asset_hash(value) for key, value in expected.items()):
            raise HTTPException(status_code=409, detail={"code": "TASK_HISTORY_UNREPLAYABLE", "message": "任务缺少完整且一致的历史函数快照，保留原结果；请明确选择函数修订后重新计算。"})

    def replay_task(self, task_id: str, mode: str = "current_kernel") -> TaskView:
        """A new task from server-held prepared inputs, without re-resolving a model."""
        with STORE.lock:
            original = self.get_task(task_id)
            self._validate_historical_dependencies(original)
            request = original.request.model_copy(deep=True, update={"idempotency_key": None})
            request.payload.pop("_model_test", None)
            from app.services.execution_environment import replay_boundary
            boundary = replay_boundary(original.trace.get("execution_environment"), request, mode)
            record = TaskRecord(id=f"OPT-{uuid.uuid4().hex[:10].upper()}", request=request, max_retries=original.max_retries)
            record.trace.update(history_action="replay", source_task_id=task_id, source_attempt_id=original.attempt_id, replay_boundary=boundary)
            STORE.tasks[record.id] = record
            STORE.save_runtime()
        if os.getenv("OPTIFORGE_SYNC_JOBS") == "true" or request.async_run is False:
            job_runner.run(record.id)
        else:
            job_runner.start(record.id)
        return self.get_task(record.id).view()

    def recalculate_task(self, task_id: str, revisions: dict[str, int], idempotency_key: str) -> TaskView:
        """Explicit adoption creates a candidate and a new task, never a retry."""
        from app.services.function_update_service import prepare_candidate
        original = self.get_task(task_id)
        if not original.request.model_id:
            raise HTTPException(status_code=409, detail="旧任务没有具体模型版本，请先选定模型。")
        candidate = prepare_candidate(original.request.model_id, revisions, idempotency_key)
        task = model_service.start_model_test(candidate.id, {"parameters": deepcopy(original.request.parameters),
            "idempotency_key": f"recalculate:{candidate.id}:{task_id}"})
        with STORE.lock:
            task.trace.update(history_action="recalculate", source_task_id=task_id, selected_revisions=deepcopy(revisions))
            STORE.save_runtime()
        return task.view()

    def delete_task(self, task_id: str) -> None:
        with STORE.lock:
            task = self.get_task(task_id)
            if task.status in {"PENDING", "QUEUED", "RUNNING", "VALIDATING", "BUILDING_MODEL", "SOLVING", "FORMATTING_RESULT"}:
                raise HTTPException(status_code=409, detail="Running tasks must be cancelled before their records can be deleted")
            STORE.tasks.pop(task_id, None)
            STORE.results.pop(task_id, None)
            STORE.save_runtime()

    def _prepare_request(self, req: SolveRequest, *, testing_model=None) -> None:
        supplied_parameters = (req.parameters, req.runtime_parameters, req.payload)
        from app.services.market_calendar import validate_calendar_sources
        validate_calendar_sources(*supplied_parameters)
        user_parameter_keys = set(req.parameters or {})
        user_runtime_keys = set(req.runtime_parameters or {})
        user_payload_keys = set(req.payload or {})
        explicit_keys = user_parameter_keys | user_runtime_keys | user_payload_keys
        if req.interval_minutes is not None:
            explicit_keys.add("interval_minutes")
        explicit_horizon = self._explicit_horizon(req, explicit_keys)
        if req.solver_config:
            from app.solvers.run_settings import validate_run_settings
            req.solver_config = validate_run_settings(req.solver_config)
            if req.solver_config.get("time_limit") is not None:
                req.time_limit_seconds = float(req.solver_config["time_limit"])
            if req.solver_config.get("mip_gap") is not None:
                req.mip_gap = float(req.solver_config["mip_gap"])
            if req.solver_config.get("thread_num") is not None:
                req.thread_num = int(req.solver_config["thread_num"])
        if req.runtime_parameters:
            req.parameters = {**req.parameters, **req.runtime_parameters}
        if req.model_code and not req.model_id:
            try:
                resolved = model_service.resolve_model(model_code=req.model_code)
                req.model_id = resolved.id
                req.payload = {
                    **req.payload,
                    "resolved_model_id": resolved.id,
                    "resolved_model_code": req.model_code,
                }
                warning = model_service.model_code_resolution_warning(req.model_code, resolved)
                if warning:
                    req.payload["resolution_warning"] = warning
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                if model_service.find_models_by_code(req.model_code):
                    raise HTTPException(
                        status_code=409,
                        detail={
                            "code": "MODEL_NOT_PUBLISHED",
                            "message": "该 model_code 当前没有已发布版本；试运行仅允许显式传入 model_id 调试。",
                            "model_code": req.model_code,
                        },
                    )
                template = deepcopy(template_library.get_template(req.model_code))
                component_spec = deepcopy(template.get("component_spec") or {})
                generic_spec = deepcopy(template.get("generic_spec") or {})
                runtime_parameters = {**template.get("sample_runtime_parameters", {}), **req.parameters, **req.payload}
                self._validate_set_references(template, component_spec, generic_spec)
                if explicit_horizon is not None:
                    runtime_parameters["horizon"] = explicit_horizon
                if req.interval_minutes is not None:
                    runtime_parameters["interval_minutes"] = req.interval_minutes
                time_dimension = resolve_time_dimension_config(
                    model=None,
                    semantic_spec=template,
                    component_spec=component_spec,
                    generic_spec=generic_spec,
                    runtime_parameters=runtime_parameters,
                )
                validate_fixed_time_inputs(time_dimension, *supplied_parameters)
                runtime_parameters, component_spec, generic_spec, normalized_time_dimension = normalize_runtime_time_dimension(
                    semantic_spec=template,
                    component_spec=component_spec,
                    generic_spec=generic_spec,
                    runtime_parameters=runtime_parameters,
                    explicit_horizon=explicit_horizon,
                    explicitly_provided_keys=explicit_keys,
                    time_dimension=time_dimension,
                )
                template.setdefault("ui_metadata", {})["time_dimension"] = normalized_time_dimension
                if component_spec:
                    template["component_spec"] = component_spec
                    runtime_parameters["component_spec"] = component_spec
                if generic_spec:
                    runtime_parameters["generic_spec"] = self._instantiate_generic_spec(generic_spec, runtime_parameters)
                runtime_parameters["semantic_spec"] = template
                errors = RuntimeParameterValidator().validate(template, runtime_parameters)
                if errors:
                    raise HTTPException(status_code=422, detail=errors)
                req.scene = template.get("scenario", req.scene)
                req.model = template.get("name", req.model)
                req.payload = {
                    **runtime_parameters,
                    "resolved_model_code": req.model_code,
                }
                return
        if not req.model_id:
            if req.model_code:
                req.payload = {**req.parameters, **req.payload, "model_code": req.model_code}
                return
            raise HTTPException(status_code=422, detail="model_id or model_code is required for semantic optimization")

        model = testing_model or model_service.get_model(req.model_id)
        if testing_model is None and model.status not in DIRECT_CALLABLE_STATUSES:
            raise HTTPException(status_code=409, detail=f"Model is not callable in status: {model.status}")
        req.scene = model.scene
        req.model = model.name
        model_code = (model.semantic_spec or {}).get("model_code") or model.template_id or req.model_code
        req.payload = {
            **req.payload,
            "resolved_model_id": model.id,
            "resolved_model_code": model_code,
        }
        semantic_spec = deepcopy(model.semantic_spec or {})
        semantic_spec["build_mode"] = model.build_mode
        if model.model_problem_type in {"QP", "MIQP"}:
            semantic_spec["model_problem_type"] = model.model_problem_type
            semantic_spec["solver"] = model.solver
        if model.build_mode in {"template_based", "domain_builder"}:
            template_code = model_service._template_code(model)
            if template_code:
                semantic_spec["template_code"] = template_code
        component_spec = deepcopy(model.component_spec or semantic_spec.get("component_spec") or {})
        generic_spec = deepcopy(model.generic_spec or semantic_spec.get("generic_spec") or {})
        self._validate_set_references(semantic_spec, component_spec, generic_spec)
        runtime_parameters = map_business_parameters(semantic_spec, req.parameters)
        merged = {**self._default_parameters_from_model(model), **deepcopy(runtime_parameters), **deepcopy(req.payload)}
        from app.services.function_dependencies import dependency_snapshots
        merged["_function_asset_snapshots"] = dependency_snapshots(model, require_pinned=bool(model.published_at))
        from app.services.component_dependencies import validate_manifest, component_refs
        refs = component_refs(model)
        if refs:
            validate_manifest(model.component_dependencies, refs)
            merged["_component_dependencies"] = deepcopy(model.component_dependencies)
        else:
            merged.pop("_component_dependencies", None)
        if explicit_horizon is not None:
            merged["horizon"] = explicit_horizon
        if req.interval_minutes is not None:
            merged["interval_minutes"] = req.interval_minutes
        if req.objective_config:
            merged["objective_config"] = req.objective_config
        if req.constraint_config:
            merged["constraint_config"] = req.constraint_config
        time_dimension = resolve_time_dimension_config(
            model=model,
            semantic_spec=semantic_spec,
            component_spec=component_spec,
            generic_spec=generic_spec,
            runtime_parameters=merged,
        )
        validate_fixed_time_inputs(time_dimension, *supplied_parameters)
        merged, component_spec, generic_spec, normalized_time_dimension = normalize_runtime_time_dimension(
            semantic_spec=semantic_spec,
            component_spec=component_spec,
            generic_spec=generic_spec,
            runtime_parameters=merged,
            explicit_horizon=explicit_horizon,
            explicitly_provided_keys=explicit_keys,
            time_dimension=time_dimension,
        )
        semantic_spec.setdefault("ui_metadata", {})["time_dimension"] = normalized_time_dimension
        if component_spec:
            component_spec.setdefault("ui_metadata", {})["time_dimension"] = normalized_time_dimension
            semantic_spec["component_spec"] = component_spec
            merged["component_spec"] = component_spec
        if generic_spec:
            generic_spec.setdefault("ui_metadata", {})["time_dimension"] = normalized_time_dimension
            semantic_spec["generic_spec"] = generic_spec
        if generic_spec:
            consistency_errors = RuntimeParameterValidator().validate_semantic_and_generic(semantic_spec, generic_spec)
            if consistency_errors:
                raise HTTPException(status_code=422, detail=consistency_errors)
            merged["generic_spec"] = self._instantiate_generic_spec(generic_spec, merged)
        if semantic_spec:
            merged["semantic_spec"] = semantic_spec
        errors = RuntimeParameterValidator().validate(semantic_spec, merged)
        if errors:
            raise HTTPException(status_code=422, detail=errors)
        declared_parameter_keys = [
            str(item.get("math_param") or item.get("code") or item.get("key"))
            for item in semantic_spec.get("parameters") or []
            if item.get("math_param") or item.get("code") or item.get("key")
        ]
        merged["_explanation_parameters"] = {
            key: deepcopy(merged[key])
            for key in declared_parameter_keys
            if key in merged
        }
        merged["_result_context"] = {
            "id": model.id,
            "name": model.name,
            "scene": model.scene,
            "version": model.version,
            "content_hash": model.content_hash,
            "function_dependencies": deepcopy(model.function_dependencies),
            "component_dependencies": deepcopy(model.component_dependencies),
            "objective": model.objective,
            "tags": list(model.tags or []),
            "semantic_spec": deepcopy(semantic_spec),
            "component_spec": deepcopy(component_spec),
            "generic_spec": deepcopy(generic_spec),
            "objective_config": deepcopy(model.objective_config or {}),
            "input_contract": deepcopy(model.input_contract or {}),
            "output_contract": deepcopy(model.output_contract or {}),
            "ui_metadata": {**deepcopy(model.ui_metadata or {}), "time_dimension": normalized_time_dimension},
        }
        req.payload = merged

    @staticmethod
    def _validate_set_references(semantic_spec: dict, component_spec: dict, generic_spec: dict) -> None:
        errors = validate_set_references(
            semantic_spec=semantic_spec,
            component_spec=component_spec,
            generic_spec=generic_spec,
        )
        if errors:
            raise HTTPException(
                status_code=422,
                detail={"message": "模型存在无效集合引用，无法运行。", "errors": errors},
            )

    def _default_parameters_from_model(self, model: object) -> dict:
        semantic = deepcopy(getattr(model, "semantic_spec", None) or {})
        draft = deepcopy(getattr(model, "model_draft", None) or {})
        draft_parameters = draft.get("runtime_parameters") if isinstance(draft, dict) else {}
        from app.parameter_input_contract import declared_parameter_defaults
        return {
            **declared_parameter_defaults(semantic),
            **(semantic.get("sample_runtime_parameters") or {}),
            **(draft_parameters or {}),
            **(deepcopy(getattr(model, "parameters", None) or {})),
        }

    def _instantiate_generic_spec(self, template: dict, runtime_payload: dict) -> dict:
        spec = {**template}
        from app.model_dimensions import extract_dimensions
        spec["parameter_dimensions"] = {
            **(spec.get("parameter_dimensions") or {}),
            **{
                str(item.get("math_param") or item.get("code") or item.get("key")): extract_dimensions(item)
                for item in (runtime_payload.get("semantic_spec") or {}).get("parameters") or []
            },
        }
        params = dict(spec.get("parameters", {}))
        params.update({key: value for key, value in runtime_payload.items() if key not in {"generic_spec", "semantic_spec"}})
        spec["parameters"] = params
        return spec

    def _explicit_horizon(self, req: SolveRequest, explicit_keys: set[str]) -> int | None:
        values: list[tuple[str, int]] = []
        if req.horizon is not None:
            values.append(("horizon", int(req.horizon)))
        for source_name, source in (
            ("runtime_parameters.horizon", req.runtime_parameters or {}),
            ("parameters.horizon", req.parameters or {}),
            ("payload.horizon", req.payload or {}),
        ):
            if "horizon" not in source:
                continue
            try:
                values.append((source_name, int(source["horizon"])))
            except (TypeError, ValueError):
                raise HTTPException(
                    status_code=422,
                    detail={
                        "message": "提交的调度时段 horizon 必须是整数。",
                        "errors": [{"field": source_name, "error": "invalid_horizon", "expected": "整数", "actual": source["horizon"]}],
                    },
                )
        if len({item[1] for item in values}) > 1:
            top = next((value for field, value in values if field == "horizon"), values[0][1])
            actual_field, actual = next((field, value) for field, value in values if value != top)
            raise HTTPException(
                status_code=422,
                detail={
                    "message": f"提交的调度时段不一致：顶层 horizon={top}，但 {actual_field}={actual}。",
                    "errors": [{"field": "horizon", "error": "inconsistent_horizon", "expected": top, "actual": actual}],
                },
            )
        if values:
            explicit_keys.add("horizon")
            return values[0][1]
        return None


job_service = JobService()
