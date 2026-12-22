import unittest
from datetime import date

from app.services.missing_work_service import (
    aggregate_daily_timesheets,
    build_available_years,
    calculate_missing_work_report,
    clamp_year_date_range,
    resolve_expected_hours,
)


class TestMissingWorkService(unittest.TestCase):
    def test_resolve_expected_hours_defaults_and_exceptions(self):
        # 2026-01-05 is Monday, 2026-01-10 is Saturday
        mon = date(2026, 1, 5)
        sat = date(2026, 1, 10)
        tue = date(2026, 1, 6)
        wed = date(2026, 1, 7)

        workday_map = {
            tue: "off",
            wed: "half_off",
            sat: "work",
        }

        self.assertEqual(resolve_expected_hours(mon, workday_map), 8.0)
        self.assertEqual(resolve_expected_hours(tue, workday_map), 0.0)
        self.assertEqual(resolve_expected_hours(wed, workday_map), 4.0)
        self.assertEqual(resolve_expected_hours(sat, workday_map), 8.0)

    def test_clamp_year_date_range_current_past_and_future(self):
        today = date(2026, 3, 15)

        # Current year stops at today and respects start_date
        s, e = clamp_year_date_range(2026, today, user_start_date=date(2026, 2, 1))
        self.assertEqual((s, e), (date(2026, 2, 1), date(2026, 3, 15)))

        # Past year uses full year clamped by end_date
        s_past, e_past = clamp_year_date_range(2025, today, user_end_date=date(2025, 11, 20))
        self.assertEqual((s_past, e_past), (date(2025, 1, 1), date(2025, 11, 20)))

        # Future year returns empty range (start > end)
        s_fut, e_fut = clamp_year_date_range(2027, today)
        self.assertGreater(s_fut, e_fut)

    def test_merges_across_weekends_and_splits_by_status(self):
        # 2026-01-05 (Mon) .. 2026-01-16 (Fri): 10 workdays across Jan 10-11 weekend -> no_log
        # 2026-01-19 (Mon) .. 2026-01-20 (Tue): logged 8h & verified -> approved (excluded)
        # 2026-01-21 (Wed) .. 2026-01-26 (Mon): 4 workdays across Jan 24-25 weekend -> unapproved
        # 2026-01-27 (Tue): half_off (4h expected), logged 2h unapproved -> partial
        today = date(2026, 1, 27)
        workday_map = {
            date(2026, 1, 27): "half_off",
        }
        entries = [
            # Approved Jan 19 & 20
            (date(2026, 1, 19), 8.0, True),
            (date(2026, 1, 20), 8.0, True),
            # Unapproved Jan 21, 22, 23, 26 (split across multiple projects on Jan 22)
            (date(2026, 1, 21), 8.0, False),
            (date(2026, 1, 22), 5.0, False),
            (date(2026, 1, 22), 3.0, False),
            (date(2026, 1, 23), 8.0, False),
            (date(2026, 1, 26), 8.0, False),
            # Partial on Jan 27 (half_off = 4h expected, 2h logged unapproved)
            (date(2026, 1, 27), 2.0, False),
            # Stray 0h row on Jan 05 should still count as no_log
            (date(2026, 1, 5), 0.0, False),
        ]

        daily_logs = aggregate_daily_timesheets(entries)
        report = calculate_missing_work_report(
            target_year=2026,
            today=today,
            workday_map=workday_map,
            daily_logs=daily_logs,
            user_start_date=date(2026, 1, 5),
        )

        self.assertEqual(report["year"], 2026)
        self.assertEqual(len(report["periods"]), 3)

        p1, p2, p3 = report["periods"]
        self.assertEqual(p1["status"], "no_log")
        self.assertEqual(p1["start_date"], "2026-01-05")
        self.assertEqual(p1["end_date"], "2026-01-16")
        self.assertEqual(p1["work_days"], 10)
        self.assertEqual(p1["missing_hours"], 80.0)
        self.assertEqual(p1["unapproved_hours"], 0.0)

        self.assertEqual(p2["status"], "unapproved")
        self.assertEqual(p2["start_date"], "2026-01-21")
        self.assertEqual(p2["end_date"], "2026-01-26")
        self.assertEqual(p2["work_days"], 4)
        self.assertEqual(p2["missing_hours"], 0.0)
        self.assertEqual(p2["unapproved_hours"], 32.0)

        self.assertEqual(p3["status"], "partial")
        self.assertEqual(p3["start_date"], "2026-01-27")
        self.assertEqual(p3["end_date"], "2026-01-27")
        self.assertEqual(p3["work_days"], 1)
        self.assertEqual(p3["missing_hours"], 2.0)
        self.assertEqual(p3["unapproved_hours"], 2.0)

        summary = report["summary"]
        self.assertEqual(summary["missing_hours"], 82.0)
        self.assertEqual(summary["unapproved_hours"], 34.0)
        self.assertEqual(summary["total_incomplete_hours"], 116.0)
        self.assertEqual(summary["missing_days"], 11)
        self.assertEqual(summary["unapproved_days"], 5)

    def test_available_years_respects_start_date_and_earliest_timesheet(self):
        today = date(2026, 12, 22)
        self.assertEqual(
            build_available_years(today, user_start_date=date(2024, 6, 1)),
            [2026, 2025, 2024],
        )
        self.assertEqual(
            build_available_years(today, user_start_date=date(2026, 3, 1)),
            [2026],
        )
        self.assertEqual(
            build_available_years(today, user_start_date=None, earliest_timesheet_date=None),
            [2026, 2025],
        )


if __name__ == "__main__":
    unittest.main()
