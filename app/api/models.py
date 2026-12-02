from __future__ import annotations

from copy import deepcopy
from typing import Any

from fastapi import APIRouter

from app.schemas.model import AssetPackage, AssetView, ModelPackage, ModelView, FunctionUpdateRequest, DependencySelectionRequest
from app.services.invocation_service import invocation_service
from app.services.model_service import model_service

router = APIRouter(prefix="/api", tags=["models"])


def _model_package_from_payload(payload: dict[str, Any] | ModelPackage) -> ModelPackage:
    if isinstance(payload, ModelPackage):
        return payload
    data = deepcopy(payload)
    if "scene" not in data:
        data["scene"] = data.get("scenario") or data.get("description") or data.get("name") or "custom_model"
    if "name" not in data:
        data["name"] = data.get("display_name") or data.get("code") or data.get("model_code") or "custom_model"
    if "template_id" not in data:
        data["template_id"] = data.get("code") or data.get("model_code")
    if isinstance(data.get("constraints"), list):
        data.setdefault("draft_constraints", data["constraints"])
        data["constraints"] = {}
    if isinstance(data.get("parameters"), list):
        data.setdefault("parameter_schema", {"parameters": data["parameters"]})
        data["parameters"] = deepcopy(data.get("sample_runtime_parameters") or {})
    looks_like_template_detail = any(key in payload for key in ("code", "model_code", "component_spec", "sets", "variables", "objectives"))
    if "semantic_spec" not in data and looks_like_template_detail:
        semantic = deepcopy(payload)
        if isinstance(semantic.get("constraints"), list):
            semantic["draft_constraints"] = semantic["constraints"]
        data["semantic_spec"] = semantic
    if "objective" not in data and isinstance(data.get("objectives"), list) and data["objectives"]:
        data["objective"] = data["objectives"][0].get("code") or "objective"
    return ModelPackage(**data)


@router.post("/models", response_model=ModelView)
def create_model(model: dict[str, Any]) -> ModelView:
    if model.get("component_dependencies"):
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail={"code": "COMPONENT_MANIFEST_SERVER_OWNED", "message": "组件清单由服务端合法绑定时生成，不能由客户端提供。"})
    return model_service.create_model(_model_package_from_payload(model))


@router.get("/models", response_model=list[ModelView])
def list_models() -> list[ModelView]:
    return model_service.list_models()


@router.get("/models/{model_id}", response_model=ModelView)
def get_model(model_id: str) -> ModelView:
    return model_service.get_editor_model(model_id)


@router.put("/models/{model_id}", response_model=ModelView)
def update_model(model_id: str, model: dict[str, Any]) -> ModelView:
    payload = deepcopy(model)
    expected_hash = payload.pop("expected_content_hash", None)
    if "component_dependencies" in payload and payload["component_dependencies"] != model_service.get_model(model_id).component_dependencies:
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail={"code": "COMPONENT_MANIFEST_SERVER_OWNED", "message": "不能修改服务端组件快照；请使用受控更新并重新测试。"})
    return model_service.update_model(model_id, _model_package_from_payload(payload), expected_content_hash=expected_hash)


@router.post("/models/{model_id}/publish", response_model=ModelView)
def publish_model(model_id: str) -> ModelView:
    return model_service.publish_model(model_id)


@router.post("/models/{model_id}/test", response_model=ModelView)
def test_model(model_id: str, test_case: dict) -> ModelView:
    return model_service.run_model_test_case(model_id, test_case)


@router.post("/models/{model_id}/test-jobs")
def start_model_test(model_id: str, test_case: dict) -> dict:
    return model_service.start_model_test(model_id, test_case).view().model_dump()


@router.post("/models/{model_id}/offline", response_model=ModelView)
def offline_model(model_id: str) -> ModelView:
    return model_service.offline_model(model_id)


@router.post("/models/{model_id}/return-to-draft", response_model=ModelView)
def return_model_to_draft(model_id: str, body: dict | None = None) -> ModelView:
    return model_service.return_model_to_draft(model_id, expected_content_hash=(body or {}).get("expected_content_hash"))


@router.delete("/models/{model_id}")
def delete_model(model_id: str) -> dict[str, str]:
    return model_service.delete_model(model_id)


@router.post("/models/{model_id}/copy", response_model=ModelView)
def copy_model(model_id: str) -> ModelView:
    return model_service.copy_model(model_id)


@router.get("/models/{model_id}/versions", response_model=list[ModelView])
def list_model_versions(model_id: str) -> list[ModelView]:
    return model_service.list_model_versions(model_id)


@router.post("/models/{model_id}/versions", response_model=ModelView)
def create_model_version(model_id: str, overrides: dict[str, Any] | None = None) -> ModelView:
    return model_service.create_model_version(model_id, overrides)


@router.get("/models/{model_id}/schema")
def model_schema(model_id: str) -> dict:
    return invocation_service.model_schema(model_id)


@router.get("/models/{model_id}/asset-detail")
def model_asset_detail(model_id: str) -> dict:
    return model_service.asset_detail(model_id)


@router.post("/assets", response_model=AssetView)
def create_asset(asset: AssetPackage) -> AssetView:
    return model_service.create_asset(asset)


@router.get("/assets", response_model=list[AssetView])
def list_assets() -> list[AssetView]:
    return model_service.list_assets()


@router.get("/models/{model_id}/function-updates")
def function_updates(model_id: str):
    from app.services.function_update_service import model_function_updates
    return model_function_updates(model_id)


@router.post("/models/{model_id}/function-updates/test")
def test_function_updates(model_id: str, body: FunctionUpdateRequest):
    from app.services.function_update_service import test_candidate
    return test_candidate(model_id, body.revisions, body.idempotency_key)


@router.put("/models/{model_id}/function-dependencies", response_model=ModelView)
def select_function_revisions(model_id: str, body: DependencySelectionRequest):
    from app.services.function_update_service import select_candidate_revisions
    return select_candidate_revisions(model_id, body.revisions)


@router.post("/models/{model_id}/function-updates/apply", response_model=ModelView)
def apply_function_updates(model_id: str):
    from app.services.function_update_service import apply_candidate
    return apply_candidate(model_id)


@router.get("/models/{model_id}/component-updates")
def component_updates(model_id: str):
    from app.services.component_update_service import model_component_updates
    return model_component_updates(model_id)


from app.schemas.model import ComponentUpdateRequest, ComponentSelectionRequest


@router.post("/models/{model_id}/component-updates/test")
def test_component_updates(model_id: str, body: ComponentUpdateRequest):
    from app.services.component_update_service import test_candidate
    return test_candidate(model_id, body.selections, body.idempotency_key)


@router.put("/models/{model_id}/component-dependencies", response_model=ModelView)
def select_component_revisions(model_id: str, body: ComponentSelectionRequest):
    from app.services.component_update_service import select_candidate_components
    return select_candidate_components(model_id, body.selections)


@router.post("/models/{model_id}/component-updates/apply", response_model=ModelView)
def apply_component_updates(model_id: str):
    from app.services.function_update_service import apply_candidate
    return apply_candidate(model_id)


@router.get("/models/{model_id}/update-comparison")
def update_comparison(model_id: str):
    from app.services.update_comparison import model_update_comparison
    return model_update_comparison(model_id)
