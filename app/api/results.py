from __future__ import annotations

from fastapi import APIRouter

from app.services.result_service import result_service
from app.services.market_calendar import SettlementInput, reconcile_positions

router = APIRouter(prefix="/api", tags=["results"])


@router.get("/tasks/{task_id}/result")
def get_task_result(task_id: str) -> dict:
    return result_service.get_result(task_id)


@router.post("/market/reconcile")
def reconcile_market(data: SettlementInput) -> dict:
    return reconcile_positions(data)


@router.get("/results")
def list_results() -> list[dict]:
    return result_service.list_results()
