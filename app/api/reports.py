from __future__ import annotations

from typing import Literal
from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field
from app.services import task_report

from app.services.report_service import ReportExportRequest, report_service

router = APIRouter(prefix="/api", tags=["reports"])


@router.post("/reports/export")
def export_report(req: ReportExportRequest) -> dict:
    return report_service.export(req)


class ReviewNote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    comment: str = Field(default="", max_length=2000)


class Decision(ReviewNote):
    decision: Literal["approve", "reject"]


@router.get("/tasks/{task_id}/report")
def get_task_report(task_id: str):
    return task_report.for_task(task_id)


@router.post("/tasks/{task_id}/report")
def submit_task_report(task_id: str, note: ReviewNote):
    return task_report.submit(task_id, note.comment)


@router.post("/reports/{report_id}/decision")
def review_task_report(report_id: str, body: Decision):
    return task_report.decide(report_id, body.decision, body.comment)


@router.get("/reports/archive")
def archived_reports():
    return task_report.archives()


@router.get("/reports/{report_id}/download")
def download_report(report_id: str, format: Literal["docx", "json"] = "docx"):
    evidence = format == "json"
    media = "application/json" if evidence else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    return Response(task_report.document(report_id, evidence), media_type=media,
                    headers={"Content-Disposition": f'attachment; filename="{report_id}.{format}"', "Cache-Control": "no-store"})
