"""Calendar boundaries and settlement using the original metered intervals."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from math import isfinite
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

UTC = timezone.utc


def invalid(field: str, message: str):
    raise HTTPException(422, detail={"message": message, "errors": [{"field": field, "error": message}]})


def calendar_axis(payload: dict, horizon: int, minutes: float) -> dict:
    if not isfinite(minutes) or minutes <= 0 or horizon <= 0:
        invalid("interval_minutes", "时间轴需要正数时长和点数")
    axis = {"horizon": horizon, "interval_minutes": minutes, "convention": "[start, end)"}
    day = payload.get("delivery_date")
    supplied = payload.get("interval_starts")
    if day is None:
        if supplied is not None or payload.get("timezone"):
            invalid("delivery_date", "带时区或时间戳的输入须提供业务日期")
        return {**axis, "mode": "relative"}
    try:
        local_day = date.fromisoformat(str(day))
        if local_day.isoformat() != day:
            raise ValueError
    except (TypeError, ValueError):
        invalid("delivery_date", "业务日期使用 YYYY-MM-DD 格式")
    name = payload.get("timezone", "Asia/Shanghai")
    try:
        zone = ZoneInfo(name)
    except (TypeError, ValueError, ZoneInfoNotFoundError):
        invalid("timezone", "请选择有效的 IANA 时区")
    start = datetime.combine(local_day, time.min, zone).astimezone(UTC)
    delta = timedelta(minutes=minutes)
    end = start + horizon * delta
    if minutes * horizon == 1440 and end.astimezone(zone).replace(tzinfo=None) != datetime.combine(local_day + timedelta(days=1), time.min):
        invalid("delivery_date", "该日期含夏令时切换，固定 24 小时模型不能覆盖这个当地自然日")
    starts = [(start + i * delta).astimezone(zone).isoformat() for i in range(horizon)]
    if supplied is not None:
        if not isinstance(supplied, list) or len(supplied) != horizon:
            invalid("interval_starts", f"需要 {horizon} 个按顺序排列的时段起点")
        for index, value in enumerate(supplied):
            if instant(value, "interval_starts") != start + index * delta:
                invalid("interval_starts", f"第 {index + 1} 点有缺失、重复、错序或越界，应为 {starts[index]}")
    return {**axis, "mode": "dated", "delivery_date": day, "timezone": name, "start": starts[0],
            "end": end.astimezone(zone).isoformat(), "interval_starts": starts}


def instant(value, field):
    try:
        point = datetime.fromisoformat(value)
        if point.utcoffset() is None:
            raise ValueError
        return point.astimezone(UTC)
    except (TypeError, ValueError):
        invalid(field, "时间戳须包含日期和 UTC 偏移")


def apply_task_calendar(request):
    payload = request.payload
    payload.pop("time_axis", None)
    config = ((payload.get("semantic_spec") or {}).get("ui_metadata") or {}).get("time_dimension") or {}
    if "locked_positions" in payload:
        invalid("locked_positions", "已生效的持仓请在结果中心的逐小时持仓对账中核对，不能作为可分配合约运行")
    horizon = payload.get("horizon")
    minutes = payload.get("interval_minutes")
    if minutes is None and payload.get("delta_t") is not None:
        try:
            minutes = float(payload["delta_t"]) * 60
        except (TypeError, ValueError):
            invalid("delta_t", "每个时段的小时数须为有效数字")
    keys = ("delivery_date", "timezone", "interval_starts")
    if not horizon or minutes is None or config.get("policy") == "not_applicable":
        if any(key in payload for key in keys):
            invalid("delivery_date", "该模型没有可用的固定物理步长")
        return
    try:
        count, duration = int(horizon), float(minutes)
        if isinstance(horizon, bool) or count != float(horizon) or count > 100000:
            raise ValueError
    except (ValueError, TypeError, OverflowError):
        invalid("horizon", "时间轴的点数或步长无效")
    payload["time_axis"] = calendar_axis(payload, count, duration)


def validate_calendar_sources(*sources):
    for key in ("delivery_date", "timezone", "interval_starts"):
        values = [source[key] for source in sources if key in source]
        if values and any(value != values[0] for value in values[1:]):
            invalid(key, f"不同输入位置的 {key} 不一致")


class IntervalMeter(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    start: str
    load_mwh: float = Field(ge=0)
    price_yuan_per_mwh: float


class LockedHour(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    start: str
    contract_mwh: float = Field(ge=0)


class SettlementInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    delivery_date: str
    timezone: str
    hours: int = Field(default=24, ge=1, le=25)
    intervals: list[IntervalMeter] = Field(min_length=4, max_length=100)
    locked_positions: list[LockedHour] = Field(min_length=1, max_length=25)


def reconcile_positions(data: SettlementInput) -> dict:
    calendar = {"delivery_date": data.delivery_date, "timezone": data.timezone}
    axis = calendar_axis({**calendar, "interval_starts": [row.start for row in data.intervals]}, data.hours * 4, 15)
    calendar_axis({**calendar, "interval_starts": [row.start for row in data.locked_positions]}, data.hours, 60)
    hourly = []
    for i, contract in enumerate(data.locked_positions):
        rows = data.intervals[i * 4:i * 4 + 4]
        load = sum(row.load_mwh for row in rows)
        exposure = load - contract.contract_mwh
        hourly.append({"start": contract.start, "load_mwh": load, "locked_contract_mwh": contract.contract_mwh,
                       "surplus_mwh": max(-exposure, 0), "shortage_mwh": max(exposure, 0),
                       "load_value_yuan": sum(row.load_mwh * row.price_yuan_per_mwh for row in rows)})
    return {"time_axis": axis, "hourly": hourly, "load_value_yuan": sum(r["load_value_yuan"] for r in hourly),
            "total_shortage_mwh": sum(r["shortage_mwh"] for r in hourly),
            "total_surplus_mwh": sum(r["surplus_mwh"] for r in hourly), "source": data.model_dump()}
