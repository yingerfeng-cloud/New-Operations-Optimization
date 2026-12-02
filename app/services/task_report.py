"""Controlled result reports backed by frozen task inputs and independent sign-off."""
from __future__ import annotations

import hashlib
import io
import json
import sqlite3
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException

from app.report_identity import current_identity, reviewable
from app.storage.memory_store import STORE


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def checksum(value):
    return hashlib.sha256(value).hexdigest()


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def database():
    path = STORE.persistence_path.with_name(STORE.persistence_path.stem + ".reports.sqlite3")
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=15)
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE IF NOT EXISTS reports (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL, attempt TEXT NOT NULL, revision INTEGER NOT NULL,
            author TEXT NOT NULL, status TEXT NOT NULL, digest TEXT NOT NULL, evidence BLOB NOT NULL,
            artifact BLOB, artifact_sha256 TEXT, UNIQUE(task_id, attempt, revision));
        CREATE TABLE IF NOT EXISTS report_events (
            seq INTEGER PRIMARY KEY, report_id TEXT NOT NULL, action TEXT NOT NULL,
            actor TEXT NOT NULL, timestamp TEXT NOT NULL, comment TEXT NOT NULL);
    """)
    return db


COST_CODES = {"economic_dispatch", "unit_commitment_day_ahead", "storage_dispatch", "renewable_storage_dispatch", "chp_dispatch",
              "contract_spot_exposure_v1", "retail_da_spot_bidding_v1"}
MONEY = {"total_cost", "profit", "total_contract_cost", "total_spot_expected_cost", "total_risk_penalty", "total_expected_cost",
         "total_operating_cost", "contract_cost", "spot_purchase_cost", "storage_cycle_cost_total", "flex_load_cost", "cut_load_cost",
         "deviation_risk_cost", "terminal_soc_penalty_cost", "arbitrage_profit"}
ENERGY = {"total_contract_energy", "total_spot_exposure", "contract_total_gap", "max_spot_exposure_violation",
          "total_spot_buy_energy", "total_load_cut", "deviation_short_total", "deviation_long_total"}
LABELS = {"objective_value": "目标函数值", "profit": "收益", "total_cost": "总成本", "total_contract_cost": "合约成本",
          "total_spot_expected_cost": "现货预期成本", "total_expected_cost": "预期总成本", "total_spot_exposure": "现货暴露电量",
          "total_contract_energy": "合约电量", "total_risk_penalty": "风险惩罚", "risk": "风险等级", "gap": "求解间隙"}


def metric_rows(result, code):
    declared = {r["key"]: r for r in (result.get("solution_evidence") or {}).get("metrics", []) if r.get("key")}
    rows = []
    for key, value in (result.get("metrics") or {}).items():
        definition = declared.get(key, {})
        unit = definition.get("unit")
        if not unit or unit == "未声明":
            if key in MONEY or (key == "objective_value" and code in COST_CODES):
                unit = "元"
            elif key in ENERGY:
                unit = "MWh"
            elif key == "gap":
                unit = "%"
            elif key == "risk":
                unit = "等级"
            elif key == "objective_value":
                unit = ((result.get("evidence_package") or {}).get("model") or {}).get("objective", {}).get("unit") or "模型目标单位"
            else:
                unit = "未声明"
        label = definition.get("name") or key
        rows.append({"key": key, "name": LABELS.get(key, label), "value": value, "unit": unit, "source": f"result.metrics.{key}"})
    return rows


def evidence_for(task):
    if task.status != "SUCCESS" or not task.result:
        raise HTTPException(409, "成功完成的任务才能生成结果报告")
    p, result = task.request.payload, task.result
    ctx = p.get("_result_context") or {}
    sem = p.get("semantic_spec") or {}
    code = sem.get("template_code") or sem.get("model_code") or task.request.model_code or result.get("model_code")
    view = task.view()
    definition = {key: ctx.get(key, p.get(key)) for key in ("semantic_spec", "generic_spec", "component_spec", "objective_config", "input_contract", "output_contract")}
    recorded_hash = ctx.get("content_hash")
    return {"schema_version": 1, "task_id": task.id, "attempt_id": task.attempt_id,
            "submitted_by": task.trace.get("submitted_by"), "name": task.request.model, "scene": task.request.scene,
            "model_id": task.request.model_id, "model_code": result.get("model_code") or code,
            "version": ctx.get("version"), "model_hash": recorded_hash or checksum(encoded(definition)),
            "model_hash_source": "published_content_hash" if recorded_hash else "frozen_definition_sha256", "frozen_definition": definition, "finished_at": task.finished_at,
            "time_axis": p.get("time_axis") or {"mode": "relative", "horizon": p.get("horizon"), "interval_minutes": p.get("interval_minutes"), "convention": "[start, end)"},
            "time_labels": p.get("time_labels") or (result.get("chart") or {}).get("labels") or [],
            "inputs": view.runtime_parameters, "model_definition": sem,
            "solver": {k: result.get(k) for k in ("status", "solver", "problem_type", "termination_condition", "objective_value", "local_optimum_warning", "constraint_violation_summary")},
            "metrics": metric_rows(result, code), "business_output": result.get("business_output"), "variables": result.get("variable_values"),
            "function_dependencies": ctx.get("function_dependencies"), "component_dependencies": ctx.get("component_dependencies"),
            "execution_environment": result.get("execution_environment"), "solution_evidence": result.get("solution_evidence")}


def make_doc(e, report_id, digest, events, status):
    from docx import Document
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt, RGBColor
    doc = Document()
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21), Cm(29.7)
    section.left_margin = section.right_margin = Cm(2.1)
    section.top_margin = section.bottom_margin = Cm(1.7)
    styles = doc.styles
    for style in ("Normal", "Title", "Heading 1", "Heading 2"):
        s = styles[style]
        s.font.name = "Arial Unicode MS"
        s.font.color.rgb = RGBColor.from_string("172635")
        s.element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), "Arial Unicode MS")
    styles["Normal"].font.size = Pt(10)
    styles["Normal"].paragraph_format.space_after = Pt(3)
    styles["Normal"].paragraph_format.line_spacing = 1.0
    styles["Title"].font.size = Pt(24)
    styles["Heading 1"].font.size = Pt(14)
    styles["Heading 1"].paragraph_format.space_before = Pt(7)
    styles["Heading 1"].paragraph_format.space_after = Pt(3)
    doc.add_paragraph("优化任务结果报告", "Title")
    solver, axis = e["solver"], e["time_axis"]
    status_name = {"pending": "待复核", "approved": "已签署归档", "rejected": "已退回"}[status]
    doc.add_paragraph(f"{e['name']}  ·  {status_name}")
    objective = next((m for m in e["metrics"] if m["key"] == "objective_value"), {})
    term = solver.get("termination_condition") or "未记录"
    def display(value):
        if isinstance(value, float):
            rounded = f"{value:,.6f}".rstrip('0').rstrip('.')
            return '0' if rounded == '-0' else rounded
        return value

    conclusion = {"optimal": "最优", "locallyOptimal": "局部最优", "feasible": "可行"}.get(term, term)
    doc.add_paragraph(f"目标值 {display(solver.get('objective_value'))} {objective.get('unit', '')}。求解器 {solver.get('solver')}，终止状态 {conclusion}（{term}）。")
    if solver.get("local_optimum_warning"):
        doc.add_paragraph("该非线性模型的结果可能是局部最优。")
    def table(headers, rows):
        t = doc.add_table(rows=0, cols=len(headers))
        t.style = "Light Shading Accent 1"
        for values in [headers, *rows]:
            row = t.add_row()
            row._tr.get_or_add_trPr().append(OxmlElement('w:cantSplit'))
            if values is headers:
                row._tr.get_or_add_trPr().append(OxmlElement('w:tblHeader'))
            cells = row.cells
            for cell, v in zip(cells, values):
                cell.text = str(display(v)) if v is not None else "未记录"
                for run in cell.paragraphs[0].runs:
                    run.font.name = 'Arial Unicode MS'
                    run._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), 'Arial Unicode MS')
        return t
    doc.add_heading("任务与模型", 1)
    table(("项目", "快照值"), [("任务编号", e["task_id"]), ("执行批次", e["attempt_id"]), ("模型版本", e["version"]),
        ("完成时间", e["finished_at"]), ("模型定义 SHA256" if e.get("model_hash_source") == "frozen_definition_sha256" else "模型内容 SHA256", e["model_hash"]), ("报告编号", report_id),
        ("复算数据 SHA256", digest)])
    doc.add_heading("量价核对", 1)
    table(("指标", "数值", "单位", "数据来源"), [(r["name"], str(r["value"]).removesuffix('%') if r['unit'] == '%' else r["value"], r["unit"], r["source"]) for r in e["metrics"]])
    checks = solver.get("constraint_violation_summary") or {}
    doc.add_paragraph(f"已检查约束 {checks.get('checked_count', '未记录')} 项，超过容差 {checks.get('violated_count', '未记录')} 项。")
    doc.add_heading("复核记录", 1)
    table(("操作", "人员", "时间 UTC", "意见"), [(x["action"], x["actor"], x["timestamp"], x["comment"]) for x in events])
    plan = (e.get("business_output") or {}).get("charge_discharge_plan") or []
    single_station = len((e.get("inputs") or {}).get("storage") or []) == 1
    if plan and single_station:
        doc.add_page_break()
    doc.add_heading("输入与时间轴", 1)
    timing = f"{axis.get('horizon') or '未记录'} 点，每点 {axis.get('interval_minutes') or '未记录'} 分钟"
    doc.add_paragraph(f"{timing}。时间区间采用左闭右开。")
    if axis.get("mode") == "dated":
        doc.add_paragraph(f"业务日期 {axis['delivery_date']}，时区 {axis['timezone']}。起点 {axis['start']}，终点 {axis['end']}。")
    else:
        doc.add_paragraph("输入未绑定业务日期，按相对时段展示。")
    labels = axis.get("interval_starts") or e.get("time_labels") or []
    if plan and single_station:
        doc.add_heading("储能逐时段核对", 1)
        inputs, variables = e["inputs"], e.get("variables") or {}
        if inputs.get("delta_t") and all(variables.get(k) for k in ("storage_charge", "storage_discharge", "storage_soc")):
            step = inputs["delta_t"]
            charged = step * sum(variables["storage_charge"].values())
            discharged = step * sum(variables["storage_discharge"].values())
            station = inputs["storage"][0]
            ending = variables["storage_soc"].get(f"storage_soc[{station},{len(plan)-1}]")
            if ending is not None:
                doc.add_paragraph(f"站点 {station}：总充电 {display(charged)} MWh，总放电 {display(discharged)} MWh，期末荷电量 {display(ending)} MWh。")
        def interval_label(i, fallback):
            if axis.get("mode") != "dated" or i >= len(labels):
                return fallback
            start = str(labels[i])
            if start[:10] == axis.get("delivery_date") and start[-6:] == str(axis.get("start"))[-6:]:
                return start[11:16]
            return start
        table(("时段起点", "电价 元/MWh", "充电 MW", "放电 MW", "荷电量 MWh"), [
            (interval_label(i, row["time"]),
             row.get("price"), row.get("charge"), row.get("discharge"), row.get("soc")) for i, row in enumerate(plan[:24])])
        doc.add_paragraph(f"表中列出前 {min(len(plan), 24)} 个时段。电价来自任务输入，功率与荷电量来自本次求解变量。归档 JSON 含全部 {len(plan)} 个时段的原始精度。")
    elif labels:
        if axis.get("mode") == "dated":
            # The date, zone and exclusive end above define every displayed local clock.
            labels = [datetime.fromisoformat(label).strftime("%H:%M") for label in labels]
        for i in range(0, len(labels), 12):
            doc.add_paragraph("   ".join(map(str, labels[i:i+12])))
    doc.add_paragraph(f"结果中心可下载该报告的复算数据，含实际输入、模型定义、逐点输出和约束检查。来源为任务 {e['task_id']} 的冻结记录。")
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def event(db, rid, action, comment):
    db.execute("INSERT INTO report_events(report_id,action,actor,timestamp,comment) VALUES(?,?,?,?,?)",
               (rid, action, current_identity.get().name, now(), comment))


def find(db, rid):
    row = db.execute("SELECT * FROM reports WHERE id=?", (rid,)).fetchone()
    if row is None:
        raise HTTPException(404, "找不到报告")
    return row


def events(db, rid):
    return [dict(row) for row in db.execute("SELECT action,actor,timestamp,comment FROM report_events WHERE report_id=? ORDER BY seq", (rid,))]


def summary(db, row):
    actor = current_identity.get()
    e = json.loads(row["evidence"])
    return {**{k:row[k] for k in ("id", "task_id", "attempt", "revision", "author", "status", "digest", "artifact_sha256")},
            "can_resubmit": actor.named and actor.role in {"operator", "admin"} and row["status"] == "pending" and row["author"] in {"共享令牌", "本地试用"},
            "events": events(db, row["id"]), "can_review": row["status"] == "pending" and actor.role in {"reviewer","admin"}
            and row["author"] not in {"共享令牌", "本地试用"} and actor.name not in {row["author"], e.get("submitted_by")}}


def submit(task_id, comment):
    from app.services.job_service import job_service
    with STORE.lock:
        e = evidence_for(job_service.get_task(task_id))
    data = encoded(e)
    actor = current_identity.get()
    with closing(database()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        last = db.execute("SELECT * FROM reports WHERE task_id=? AND attempt=? ORDER BY revision DESC LIMIT 1", (task_id, e["attempt_id"])).fetchone()
        if last and last["status"] == "pending" and actor.named and last["author"] in {"共享令牌", "本地试用"}:
            db.execute("UPDATE reports SET status='rejected' WHERE id=?", (last["id"],))
            event(db, last["id"], "替换试用草稿", "改由实名提交人复核")
        elif last and last["status"] != "rejected":
            return summary(db, last)
        rid = "RPT-" + uuid.uuid4().hex
        revision = 1 if last is None else last["revision"] + 1
        db.execute("INSERT INTO reports(id,task_id,attempt,revision,author,status,digest,evidence) VALUES(?,?,?,?,?,'pending',?,?)",
                   (rid, task_id, e["attempt_id"], revision, actor.name, checksum(data), data))
        event(db, rid, "提交", comment)
        return summary(db, find(db, rid))


def decide(rid, decision, comment):
    actor = current_identity.get()
    with closing(database()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = find(db, rid)
        e = json.loads(row["evidence"])
        reviewable(actor, {row["author"], e.get("submitted_by")})
        if row["author"] in {"共享令牌", "本地试用"}:
            raise HTTPException(409, "请先由实名提交人重新提交试用草稿")
        if row["status"] != "pending":
            raise HTTPException(409, "该版本已经完成复核")
        if decision == "reject" and not comment.strip():
            raise HTTPException(422, "退回时请说明原因")
        status = "approved" if decision == "approve" else "rejected"
        event(db, rid, "签署" if status == "approved" else "退回", comment)
        blob = make_doc(e, rid, row["digest"], events(db, rid), status) if status == "approved" else None
        db.execute("UPDATE reports SET status=?, artifact=?, artifact_sha256=? WHERE id=?", (status, blob, checksum(blob) if blob else None, rid))
        return summary(db, find(db, rid))


def document(rid, evidence=False):
    with closing(database()) as db:
        row = find(db, rid)
        if checksum(row["evidence"]) != row["digest"]:
            raise HTTPException(409, "报告输入快照校验失败")
        if evidence:
            return bytes(row["evidence"])
        if row["artifact"] is not None:
            if checksum(row["artifact"]) != row["artifact_sha256"]:
                raise HTTPException(409, "归档文件校验失败")
            return bytes(row["artifact"])
        return make_doc(json.loads(row["evidence"]), rid, row["digest"], events(db, rid), row["status"])


def for_task(task_id):
    from app.services.job_service import job_service
    attempt = job_service.get_task(task_id).attempt_id
    with closing(database()) as db:
        row = db.execute("SELECT * FROM reports WHERE task_id=? AND attempt=? ORDER BY revision DESC LIMIT 1", (task_id, attempt)).fetchone()
        return summary(db, row) if row else None


def archives():
    with closing(database()) as db:
        return [dict(r) for r in db.execute("SELECT id,task_id,revision,author,status,artifact_sha256 FROM reports WHERE status='approved' ORDER BY rowid DESC")]
