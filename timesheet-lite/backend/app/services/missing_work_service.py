# -*- coding: utf-8 -*-
"""Pure domain calculation helpers for missing and unapproved timesheet work."""

from datetime import date, timedelta
from typing import Dict, Iterable, List, Optional, Tuple


WORK_DAY_HOURS = 8.0
HALF_OFF_DAY_HOURS = 4.0
OFF_DAY_HOURS = 0.0


def resolve_expected_hours(target_date: date, workday_map: Dict[date, str]) -> float:
    """Return expected work hours (8.0, 4.0, or 0.0) for a given calendar date."""
    day_type = workday_map.get(target_date)
    if day_type is None:
        return WORK_DAY_HOURS if target_date.weekday() < 5 else OFF_DAY_HOURS

    normalized = str(day_type).lower()
    if normalized == "off":
        return OFF_DAY_HOURS
    if normalized == "half_off":
        return HALF_OFF_DAY_HOURS
    return WORK_DAY_HOURS


def clamp_year_date_range(
    target_year: int,
    today: date,
    user_start_date: Optional[date] = None,
    user_end_date: Optional[date] = None,
) -> Tuple[date, date]:
    """Compute effective inclusive [start_date, end_date] within target_year."""
    year_start = date(target_year, 1, 1)
    year_end = date(target_year, 12, 31)

    if target_year > today.year:
        return date(target_year, 1, 2), date(target_year, 1, 1)
    if target_year == today.year:
        year_end = min(year_end, today)

    eff_start = max(year_start, user_start_date) if user_start_date else year_start
    eff_end = min(year_end, user_end_date) if user_end_date else year_end
    return eff_start, eff_end


def build_available_years(
    today: date,
    user_start_date: Optional[date] = None,
    earliest_timesheet_date: Optional[date] = None,
) -> List[int]:
    """Return descending list of selectable years up to today.year."""
    candidates = [today.year]
    if user_start_date:
        candidates.append(user_start_date.year)
    if earliest_timesheet_date:
        candidates.append(earliest_timesheet_date.year)

    min_year = min(candidates)
    if user_start_date is None and min_year == today.year:
        min_year = today.year - 1

    return list(range(today.year, min_year - 1, -1))


def aggregate_daily_timesheets(
    entries: Iterable[Tuple[date, float, bool]],
) -> Dict[date, Tuple[float, float]]:
    """Aggregate (date, hours, verify) rows into {date: (logged_hours, unapproved_hours)}."""
    daily_totals: Dict[date, List[float]] = {}
    for entry_date, hours, verified in entries:
        if hours is None or hours <= 0:
            continue
        bucket = daily_totals.setdefault(entry_date, [0.0, 0.0])
        bucket[0] += float(hours)
        if not verified:
            bucket[1] += float(hours)

    return {
        d: (round(vals[0], 2), round(vals[1], 2))
        for d, vals in daily_totals.items()
    }


def calculate_missing_work_report(
    target_year: int,
    today: date,
    workday_map: Dict[date, str],
    daily_logs: Dict[date, Tuple[float, float]],
    user_start_date: Optional[date] = None,
    user_end_date: Optional[date] = None,
    available_years: Optional[List[int]] = None,
) -> Dict[str, object]:
    """Build yearly summary and merged consecutive missing/unapproved work periods."""
    eff_start, eff_end = clamp_year_date_range(
        target_year=target_year,
        today=today,
        user_start_date=user_start_date,
        user_end_date=user_end_date,
    )

    if available_years is None:
        available_years = build_available_years(today=today, user_start_date=user_start_date)

    periods: List[Dict[str, object]] = []
    current_period: Optional[Dict[str, object]] = None

    total_missing_hours = 0.0
    total_unapproved_hours = 0.0
    missing_days = 0
    unapproved_days = 0

    def flush_current() -> None:
        nonlocal current_period
        if current_period is not None:
            current_period["expected_hours"] = round(current_period["expected_hours"], 2)
            current_period["logged_hours"] = round(current_period["logged_hours"], 2)
            current_period["missing_hours"] = round(current_period["missing_hours"], 2)
            current_period["unapproved_hours"] = round(current_period["unapproved_hours"], 2)
            periods.append(current_period)
            current_period = None

    current_date = eff_start
    while current_date <= eff_end:
        expected_hours = resolve_expected_hours(current_date, workday_map)
        if expected_hours <= 0:
            # Bridge across OFF days (weekends/holidays) without counting them as missing.
            current_date += timedelta(days=1)
            continue

        logged_hours, unapproved_hours = daily_logs.get(current_date, (0.0, 0.0))
        day_missing = max(0.0, round(expected_hours - logged_hours, 2))

        if logged_hours <= 0:
            day_status = "no_log"
            day_unapproved = 0.0
            missing_days += 1
        elif logged_hours < expected_hours:
            day_status = "partial"
            day_unapproved = unapproved_hours
            missing_days += 1
            if day_unapproved > 0:
                unapproved_days += 1
        elif unapproved_hours > 0:
            day_status = "unapproved"
            day_missing = 0.0
            day_unapproved = unapproved_hours
            unapproved_days += 1
        else:
            day_status = None
            day_missing = 0.0
            day_unapproved = 0.0

        if day_status is None:
            flush_current()
        else:
            total_missing_hours += day_missing
            total_unapproved_hours += day_unapproved
            date_iso = current_date.isoformat()

            if current_period is not None and current_period["status"] == day_status:
                current_period["end_date"] = date_iso
                current_period["work_days"] += 1
                current_period["expected_hours"] += expected_hours
                current_period["logged_hours"] += logged_hours
                current_period["missing_hours"] += day_missing
                current_period["unapproved_hours"] += day_unapproved
            else:
                flush_current()
                current_period = {
                    "start_date": date_iso,
                    "end_date": date_iso,
                    "status": day_status,
                    "work_days": 1,
                    "expected_hours": expected_hours,
                    "logged_hours": logged_hours,
                    "missing_hours": day_missing,
                    "unapproved_hours": day_unapproved,
                }

        current_date += timedelta(days=1)

    flush_current()

    missing_rounded = round(total_missing_hours, 2)
    unapproved_rounded = round(total_unapproved_hours, 2)

    return {
        "year": target_year,
        "available_years": available_years,
        "date_range": {
            "start_date": eff_start.isoformat() if eff_start <= eff_end else None,
            "end_date": eff_end.isoformat() if eff_start <= eff_end else None,
        },
        "summary": {
            "missing_hours": missing_rounded,
            "unapproved_hours": unapproved_rounded,
            "total_incomplete_hours": round(missing_rounded + unapproved_rounded, 2),
            "missing_days": missing_days,
            "unapproved_days": unapproved_days,
        },
        "periods": periods,
    }
