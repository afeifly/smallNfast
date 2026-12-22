from typing import List, Optional
from datetime import date, timedelta
from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select, func
from app.database import get_session
from app.models import Timesheet, User, Project, Role, WorkDay
from app.api.deps import get_current_admin_user, get_current_user
from app.api.timesheets import get_workday_setting_id_for_user
from app.services.missing_work_service import (
    aggregate_daily_timesheets,
    build_available_years,
    calculate_missing_work_report,
    clamp_year_date_range,
)

router = APIRouter()

@router.get("/weekly")
def get_weekly_report(
    start_date: date,
    end_date: date,
    include_inactive: bool = False,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):
    # Get all users (exclude admins since they cannot log work)
    users = session.exec(
        select(User)
        .where(User.is_deleted == False)
        .where(User.role != Role.ADMIN)
    ).all()
    
    # Get all projects
    projects = session.exec(select(Project).where(Project.is_deleted == False)).all()
    projects_by_id = {p.id: p for p in projects}
    
    # Get all VERIFIED timesheets for the date range
    timesheets = session.exec(
        select(Timesheet)
        .where(Timesheet.date >= start_date)
        .where(Timesheet.date <= end_date)
        .where(Timesheet.verify == True)
    ).all()
    
    # Build report data: users as rows, projects as columns
    report_data = []
    active_project_ids = set()

    for user in users:
        user_timesheets = [t for t in timesheets if t.user_id == user.id]
        project_hours = {}
        total_hours = 0

        for timesheet in user_timesheets:
            project = projects_by_id.get(timesheet.project_id)
            if project:
                project_name = project.name
                project_hours[project_name] = project_hours.get(project_name, 0) + timesheet.hours
                total_hours += timesheet.hours

        left_before_period = user.end_date is not None and user.end_date < start_date
        joined_after_period = user.start_date is not None and user.start_date > end_date
        left_in_period = user.end_date is not None and start_date <= user.end_date <= end_date

        # Exclude inactive/not-yet-joined employees unless requested or they have verified hours in this period
        if not include_inactive and (left_before_period or joined_after_period) and total_hours == 0:
            continue

        for timesheet in user_timesheets:
            if timesheet.hours > 0:
                active_project_ids.add(timesheet.project_id)

        user_row = {
            "user_id": user.id,
            "username": user.username,
            "full_name": user.full_name or "",
            "cost_center": user.cost_center or "",
            "remark": user.remark or "",
            "start_date": user.start_date.isoformat() if user.start_date else "",
            "end_date": user.end_date.isoformat() if user.end_date else "",
            "left_in_period": left_in_period,
            "is_inactive": left_before_period,
            "projects": project_hours,
            "total_hours": total_hours
        }
        report_data.append(user_row)
    
    # Get list of projects with details, sorted: custom projects first, default last
    # Hide projects closed before this period if they have 0 hours (unless include_inactive is True)
    sorted_projects = sorted(projects, key=lambda p: (p.is_default, p.name))
    project_details = []
    for p in sorted_projects:
        closed_before_period = p.actual_closed_date is not None and p.actual_closed_date < start_date
        if not include_inactive and closed_before_period and p.id not in active_project_ids:
            continue

        project_details.append({
            "name": p.name,
            "full_name": p.full_name or "",
            "chinese_name": p.chinese_name or "",
            "id": p.id,
            "custom_id": p.custom_id,
            "start_date": p.start_date.isoformat() if p.start_date else "",
            "plan_closed_date": p.plan_closed_date.isoformat() if p.plan_closed_date else "",
            "actual_closed_date": p.actual_closed_date.isoformat() if p.actual_closed_date else "",
            "is_default": p.is_default
        })
    
    return {
        "users": report_data,
        "projects": project_details
    }


@router.get("/stats")
def get_dashboard_stats(
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_admin_user)
):
    today = date.today()
    total_users = session.exec(
        select(func.count(User.id))
        .where(User.is_deleted == False)
        .where((User.end_date == None) | (User.end_date >= today))
    ).one()
    total_projects = session.exec(select(func.count(Project.id)).where(Project.is_deleted == False).where(Project.is_default == False)).one()
    
    # Recent activity?
    # We can add more stats here.
    
    return {
        "total_users": total_users,
        "total_projects": total_projects
    }

@router.get("/user_stats")
def get_user_stats(
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user)
):
    # Get all VERIFIED timesheets for the current user
    timesheets = session.exec(
        select(Timesheet)
        .where(Timesheet.user_id == current_user.id)
        .where(Timesheet.verify == True)
    ).all()
    
    total_hours = sum(t.hours for t in timesheets)
    
    # Calculate hours per project
    project_hours = {}
    for t in timesheets:
        if t.project_id not in project_hours:
            project_hours[t.project_id] = 0
        project_hours[t.project_id] += t.hours
        
    # Get project details - include ALL projects for the chart
    all_projects_data = []
    custom_projects_count = 0
    
    for pid, hours in project_hours.items():
        project = session.get(Project, pid)
        if project:
            percentage = (hours / total_hours * 100) if total_hours > 0 else 0
            all_projects_data.append({
                "name": project.name,
                "full_name": project.full_name,
                "hours": hours,
                "percentage": round(percentage, 1),
                "is_default": project.is_default
            })
            # Count only custom projects
            if not project.is_default:
                custom_projects_count += 1
            
    # Sort by hours desc
    all_projects_data.sort(key=lambda x: x["hours"], reverse=True)
    
    return {
        "total_hours": total_hours,
        "projects_count": custom_projects_count,  # Only custom projects
        "projects": all_projects_data  # All projects for chart
    }


def compute_user_missing_work(
    session: Session,
    user: User,
    target_year: int,
    today: Optional[date] = None,
):
    """Query user's workdays and timesheets for target_year and compute missing/unapproved periods."""
    ref_today = today or date.today()
    if target_year < 2000 or target_year > ref_today.year + 1:
        raise HTTPException(status_code=400, detail="Invalid year")

    earliest_ts_date = session.exec(
        select(func.min(Timesheet.date)).where(Timesheet.user_id == user.id)
    ).one()

    available_years = build_available_years(
        today=ref_today,
        user_start_date=user.start_date,
        earliest_timesheet_date=earliest_ts_date,
    )

    eff_start, eff_end = clamp_year_date_range(
        target_year=target_year,
        today=ref_today,
        user_start_date=user.start_date,
        user_end_date=user.end_date,
    )

    workday_map = {}
    daily_logs = {}
    if eff_start <= eff_end:
        setting_id = get_workday_setting_id_for_user(session, user.id)
        workdays = session.exec(
            select(WorkDay)
            .where(WorkDay.setting_id == setting_id)
            .where(WorkDay.date >= eff_start)
            .where(WorkDay.date <= eff_end)
        ).all()
        workday_map = {
            wd.date: (wd.day_type.value if hasattr(wd.day_type, "value") else wd.day_type)
            for wd in workdays
        }

        timesheets = session.exec(
            select(Timesheet)
            .where(Timesheet.user_id == user.id)
            .where(Timesheet.date >= eff_start)
            .where(Timesheet.date <= eff_end)
        ).all()
        daily_logs = aggregate_daily_timesheets(
            (ts.date, ts.hours, ts.verify) for ts in timesheets
        )

    return calculate_missing_work_report(
        target_year=target_year,
        today=ref_today,
        workday_map=workday_map,
        daily_logs=daily_logs,
        user_start_date=user.start_date,
        user_end_date=user.end_date,
        available_years=available_years,
    )


@router.get("/missing_work")
def get_missing_work(
    year: Optional[int] = None,
    session: Session = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    if current_user.role == Role.ADMIN:
        raise HTTPException(status_code=403, detail="Admins cannot log work")

    target_year = year if year is not None else date.today().year
    return compute_user_missing_work(session=session, user=current_user, target_year=target_year)
