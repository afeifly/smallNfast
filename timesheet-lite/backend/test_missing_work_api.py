import unittest
from datetime import date

from fastapi import HTTPException
from sqlmodel import SQLModel, Session, create_engine

from app.api.reports import compute_user_missing_work, get_missing_work
from app.models import (
    CostCenter,
    Project,
    Role,
    Timesheet,
    User,
    WorkDay,
    WorkDaySetting,
    WorkDayType,
)


class TestMissingWorkAPI(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        SQLModel.metadata.create_all(self.engine)

        with Session(self.engine) as session:
            default_setting = WorkDaySetting(name="Default", is_default=True)
            sz_setting = WorkDaySetting(name="SZ", is_default=False)
            session.add(default_setting)
            session.add(sz_setting)
            session.commit()
            session.refresh(default_setting)
            session.refresh(sz_setting)

            cc = CostCenter(name="R&D-SZ", workday_setting_id=sz_setting.id)
            session.add(cc)

            project = Project(name="Core")
            session.add(project)

            admin = User(username="admin", password_hash="x", role=Role.ADMIN)
            emp = User(
                username="emp1",
                password_hash="x",
                role=Role.EMPLOYEE,
                cost_center="R&D-SZ",
                start_date=date(2026, 1, 5),
            )
            tl = User(
                username="tl1",
                password_hash="x",
                role=Role.TEAM_LEADER,
                cost_center="R&D-SZ",
                start_date=date(2026, 1, 5),
            )
            session.add(admin)
            session.add(emp)
            session.add(tl)
            session.commit()
            session.refresh(project)
            session.refresh(admin)
            session.refresh(emp)
            session.refresh(tl)

            # Mark 2026-01-06 as OFF in SZ profile
            session.add(
                WorkDay(
                    setting_id=sz_setting.id,
                    date=date(2026, 1, 6),
                    day_type=WorkDayType.OFF,
                )
            )
            # Employee logged 8h unapproved on Jan 7; TL logged 8h unapproved on Jan 5
            session.add(
                Timesheet(
                    user_id=emp.id,
                    project_id=project.id,
                    date=date(2026, 1, 7),
                    hours=8.0,
                    verify=False,
                )
            )
            session.add(
                Timesheet(
                    user_id=tl.id,
                    project_id=project.id,
                    date=date(2026, 1, 5),
                    hours=8.0,
                    verify=False,
                )
            )
            session.commit()

            self.admin_id = admin.id
            self.emp_id = emp.id
            self.tl_id = tl.id

    def test_admin_rejected(self):
        with Session(self.engine) as session:
            admin = session.get(User, self.admin_id)
            with self.assertRaises(HTTPException) as ctx:
                get_missing_work(year=2026, session=session, current_user=admin)
            self.assertEqual(ctx.exception.status_code, 403)

    def test_employee_and_team_leader_treated_identically(self):
        ref_today = date(2026, 1, 7)
        with Session(self.engine) as session:
            emp = session.get(User, self.emp_id)
            tl = session.get(User, self.tl_id)

            emp_report = compute_user_missing_work(session, emp, 2026, today=ref_today)
            tl_report = compute_user_missing_work(session, tl, 2026, today=ref_today)

            # Jan 5 (work), Jan 6 (OFF), Jan 7 (work) -> 16h total incomplete for both
            self.assertEqual(emp_report["summary"]["total_incomplete_hours"], 16.0)
            self.assertEqual(emp_report["summary"]["missing_hours"], 8.0)
            self.assertEqual(emp_report["summary"]["unapproved_hours"], 8.0)

            self.assertEqual(tl_report["summary"]["total_incomplete_hours"], 16.0)
            self.assertEqual(tl_report["summary"]["missing_hours"], 8.0)
            self.assertEqual(tl_report["summary"]["unapproved_hours"], 8.0)


if __name__ == "__main__":
    unittest.main()
