"""Compare single-station daily task evidence with an independently supplied baseline CSV."""
import argparse
import csv
from datetime import date
import hashlib
import json
import math
from pathlib import Path
import sys


def number(value):
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("输入包含非有限数值")
    return result


def compare_day(path, baseline, tolerance):
    raw = path.read_bytes()
    report = json.loads(raw)
    inputs, axis = report["inputs"], report["time_axis"]
    day = date.fromisoformat(axis["delivery_date"]).isoformat()
    if (report["model_definition"].get("template_code") or report["model_code"]) != "storage_dispatch":
        raise ValueError(f"{day} 并非单站储能充放电模型")
    if report["solver"]["status"] != "SUCCESS" or len(inputs["storage"]) != 1:
        raise ValueError(f"{day} 缺少成功的单站求解记录")
    if day != inputs["delivery_date"] or axis["mode"] != "dated" or axis["timezone"] != inputs["timezone"]:
        raise ValueError(f"{day} 输入与报告时间轴不符")
    station = inputs["storage"][0]
    horizon, step = axis["horizon"], number(inputs["delta_t"])
    if horizon != inputs["horizon"] or len(axis["interval_starts"]) != horizon or step <= 0 or not math.isclose(60 * step, number(axis["interval_minutes"])):
        raise ValueError(f"{day} 时段数或步长不一致")
    def setting(key):
        value = inputs[key]
        return number(value[station] if isinstance(value, dict) else value)
    previous = setting("initial_soc")
    lower, upper = setting("soc_min"), setting("storage_capacity")
    charge_max, discharge_max = setting("charge_power_max"), setting("discharge_power_max")
    eta_c, eta_d = setting("charge_efficiency"), setting("discharge_efficiency")
    if not (0 < eta_c <= 1 and 0 < eta_d <= 1 and 0 <= lower <= previous <= upper and min(charge_max, discharge_max) >= 0):
        raise ValueError(f"{day} 初始荷电量、效率或功率界限不合法")
    prices = inputs["electricity_price"]
    times = inputs.get("time") or list(range(horizon))
    if len(prices) != horizon or len(times) != horizon:
        raise ValueError(f"{day} 电价必须覆盖所有时段")
    totals = {"charge_mwh": 0.0, "discharge_mwh": 0.0, "recalculated_yuan": 0.0}
    bad = []
    for i, label in enumerate(times):
        def value(key):
            return number(report["variables"][key][f"{key}[{station},{i}]"])
        charge, discharge, soc = value("storage_charge"), value("storage_discharge"), value("storage_soc")
        price = number(prices[str(label)] if isinstance(prices, dict) else prices[i])
        expected = previous + step * (charge * eta_c - discharge / eta_d)
        residual = max(0.0, -charge, charge - charge_max, -discharge, discharge - discharge_max,
                       min(charge, discharge), lower - soc, soc - upper, abs(soc - expected))
        if residual > 1e-6:
            bad.append(axis["interval_starts"][i])
        totals["charge_mwh"] += step * charge
        totals["discharge_mwh"] += step * discharge
        totals["recalculated_yuan"] += price * step * (discharge - charge)
        previous = soc
    objective = number(report["solver"]["objective_value"])
    delta = totals["recalculated_yuan"] - baseline
    return {"delivery_date": day, "timezone": axis["timezone"], "station": station, "task_id": report["task_id"],
            "model_id": report["model_id"], "version": report["version"], "intervals": horizon,
            **{k: round(v, 8) for k, v in totals.items()}, "reported_yuan": round(objective, 8),
            "baseline_yuan": baseline, "difference_yuan": round(delta, 8), "violated_intervals": len(bad),
            "violation_starts": " | ".join(bad), "evidence_sha256": hashlib.sha256(raw).hexdigest(),
            "passed": not bad and abs(objective - totals["recalculated_yuan"]) <= 1e-6 and abs(delta) <= tolerance + 1e-8}


def compare(baseline_path, evidence_dir, tolerance):
    tolerance = number(tolerance)
    if tolerance < 0:
        raise ValueError("允许差额须非负")
    baselines = {}
    with baseline_path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            day = date.fromisoformat(row["delivery_date"]).isoformat()
            if day in baselines:
                raise ValueError(f"基准日期重复 {day}")
            baselines[day] = number(row["baseline_profit_yuan"])
    if not baselines:
        raise ValueError("缺少基准数据")
    results = {}
    for path in sorted(evidence_dir.glob("*.json")):
        day = json.loads(path.read_bytes())["time_axis"]["delivery_date"]
        if day not in baselines or day in results:
            raise ValueError(f"{path.name} 日期重复或没有对应基准")
        results[day] = compare_day(path, baselines[day], tolerance)
    missing = sorted(baselines.keys() - results.keys())
    if missing:
        raise ValueError("缺少任务证据 " + ", ".join(missing))
    if len({(r["station"], r["timezone"]) for r in results.values()}) != 1:
        raise ValueError("单站对照需要相同的站点和时区")
    return [results[d] for d in sorted(results)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path, help="CSV with delivery_date,baseline_profit_yuan")
    parser.add_argument("evidence", type=Path, help="Directory containing exported task evidence JSON")
    parser.add_argument("--tolerance-yuan", required=True, type=float)
    args = parser.parse_args()
    try:
        rows = compare(args.baseline, args.evidence, args.tolerance_yuan)
    except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
        parser.exit(2, f"核对失败 {exc}\n")
    writer = csv.DictWriter(sys.stdout, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
    return int(any(not row["passed"] for row in rows))


if __name__ == "__main__":
    raise SystemExit(main())
