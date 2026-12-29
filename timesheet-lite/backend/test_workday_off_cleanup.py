import unittest
from datetime import date

from sqlmodel import SQLModel, Session, create_engine, select

from app.api.workdays import (
    WorkDayExceptionCreate,
    delete_workday,
    get_affected_timesheets,
    update_workday,
)
from app.models import (
    ActivityLog,
    CostCenter,
    Project,
    Role,
    Timesheet,
    User,
    WorkDaySetting,
    WorkDayType,
)


class TestWorkdayOffCleanup(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        SQLModel.metadata.create_all(self.engine)

        with Session(self.engine) as session:
            default_setting = WorkDaySetting(name="Default", is_default=True)
            custom_setting = WorkDaySetting(name="Custom", is_default=False)
            session.add(default_setting)
            session.add(custom_setting)
            session.commit()
            session.refresh(default_setting)
            session.refresh(custom_setting)

            self.default_setting_id = default_setting.id
            self.custom_setting_id = custom_setting.id

            cc_default = CostCenter(name="CC-Default", workday_setting_id=None)
            cc_custom = CostCenter(name="CC-Custom", workday_setting_id=custom_setting.id)
            session.add(cc_default)
            session.add(cc_custom)

            project = Project(name="Core")
            session.add(project)
            session.commit()
            session.refresh(project)
            self.project_id = project.id

            admin = User(username="admin", password_hash="x", role=Role.ADMIN)
            user_no_cc = User(username="u_none", password_hash="x", role=Role.EMPLOYEE, cost_center=None)
            user_default_cc = User(username="u_def", password_hash="x", role=Role.EMPLOYEE, cost_center="CC-Default")
            user_custom_cc = User(username="u_cust", password_hash="x", role=Role.EMPLOYEE, cost_center="CC-Custom")
            session.add_all([admin, user_no_cc, user_default_cc, user_custom_cc])
            session.commit()
            for u in (admin, user_no_cc, user_default_cc, user_custom_cc):
                session.refresh(u)

            self.admin = admin
            self.user_no_cc_id = user_no_cc.id
            self.user_default_cc_id = user_default_cc.id
            self.user_custom_cc_id = user_custom_cc.id

            target_day = date(2026, 12, 29)  # Tuesday
            other_day = date(2026, 12, 30)
            session.add_all([
                Timesheet(user_id=self.user_no_cc_id, project_id=self.project_id, date=target_day, hours=8.0),
                Timesheet(user_id=self.user_default_cc_id, project_id=self.project_id, date=target_day, hours=6.0),
                Timesheet(user_id=self.user_custom_cc_id, project_id=self.project_id, date=target_day, hours=8.0),
                Timesheet(user_id=self.user_no_cc_id, project_id=self.project_id, date=other_day, hours=8.0),
            ])
            session.commit()

    def test_set_default_setting_day_off_deletes_only_default_users_timesheets(self):
        target_day = date(2026, 12, 29)
        with Session(self.engine) as session:
            update_workday(
                data=WorkDayExceptionCreate(
                    setting_id=self.default_setting_id,
                    date=target_day,
                    day_type=WorkDayType.OFF,
                    remark="Company Holiday",
                ),
                session=session,
                current_user=self.admin,
            )

            remaining = session.exec(select(Timesheet)).all()
            remaining_pairs = {(t.user_id, t.date) for t in remaining}
            self.assertEqual(
                remaining_pairs,
                {
                    (self.user_custom_cc_id, target_day),
                    (self.user_no_cc_id, date(2026, 12, 30)),
                },
            )
            logs = session.exec(select(ActivityLog).where(ActivityLog.action == "DELETE_OFF_DAY_TIMESHEETS")).all()
            self.assertEqual(len(logs), 1)
            self.assertIn("u_none (8.0h)", logs[0].details)
            self.assertIn("u_def (6.0h)", logs[0].details)

    def test_get_affected_timesheets_aggregates_hours_and_scopes_by_setting(self):
        target_day = date(2026, 12, 29)
        with Session(self.engine) as session:
            # Add a second entry for u_none on the same day to verify aggregation
            other_project = Project(name="Ops")
            session.add(other_project)
            session.commit()
            session.refresh(other_project)
            session.add(
                Timesheet(user_id=self.user_no_cc_id, project_id=other_project.id, date=target_day, hours=2.0)
            )
            session.commit()

            affected = get_affected_timesheets(
                setting_id=self.default_setting_id,
                date_str="2026-12-29",
                session=session,
                current_user=self.admin,
            )
            self.assertEqual(
                [(a.username, a.hours) for a in affected],
                [("u_def", 6.0), ("u_none", 10.0)],
            )

    def test_set_custom_setting_day_off_deletes_only_custom_users_timesheets(self):
        target_day = date(2026, 12, 29)
        with Session(self.engine) as session:
            update_workday(
                data=WorkDayExceptionCreate(
                    setting_id=self.custom_setting_id,
                    date=target_day,
                    day_type=WorkDayType.OFF,
                ),
                session=session,
                current_user=self.admin,
            )

            remaining = session.exec(select(Timesheet).where(Timesheet.date == target_day)).all()
            self.assertEqual(
                {t.user_id for t in remaining},
                {self.user_no_cc_id, self.user_default_cc_id},
            )

    def test_reset_weekend_workday_to_default_off_deletes_timesheets(self):
        saturday = date(2026, 12, 26)
        with Session(self.engine) as session:
            update_workday(
                data=WorkDayExceptionCreate(
                    setting_id=self.custom_setting_id,
                    date=saturday,
                    day_type=WorkDayType.WORK,
                ),
                session=session,
                current_user=self.admin,
            )
            session.add(
                Timesheet(user_id=self.user_custom_cc_id, project_id=self.project_id, date=saturday, hours=4.0)
            )
            session.commit()

            delete_workday(
                setting_id=self.custom_setting_id,
                date_str="2026-12-26",
                session=session,
                current_user=self.admin,
            )
            remaining = session.exec(select(Timesheet).where(Timesheet.date == saturday)).all()
            self.assertEqual(remaining, [])


if __name__ == "__main__":
    unittest.main()
