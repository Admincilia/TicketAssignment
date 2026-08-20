"""
FastAPI backend for the Ticket Assignment Chrome extension.

Reads the same config.ini as the desktop app and exposes REST endpoints
for the selector panel: list locations, get state, assign ticket, rotate queue.

Run with:
    uvicorn api:app --host 0.0.0.0 --port 8700

All queue logic mirrors name_selector.py exactly so behaviour is identical
whether a user clicks "Assign Ticket" in the desktop app or in the overlay.
"""

import os
import sys
import configparser
from collections import deque
from datetime import date, datetime, time as dt_time

# Import db.py and models.py from ../src without copying them
_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(_HERE, "..", "src"))

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from db import Database, DatabaseError, STATUS_TYPES
from models import StatusDuration  # noqa: F401 (imported by db)

app = FastAPI(title="Ticket Assignment API", version="1.0.0")

# Chrome extensions call from chrome-extension:// origins, so allow all.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

STATUS_KEYS = tuple(f"{s}_status" for s in STATUS_TYPES)
DAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

STATUS_DISPLAY = {
    "out_of_office_status": "Out of Office",
    "vacation_status": "Vacation",
    "training_status": "Out of Queue",
    "sick_leave_status": "Sick Leave",
    "half_day_status": "Half Day",
}


def _config_path():
    if sys.platform == "win32":
        base = os.environ.get("APPDATA", os.path.expanduser("~"))
        return os.path.join(base, "Ticket Assignment", "config.ini")
    if sys.platform == "darwin":
        return os.path.expanduser("~/Library/Application Support/Ticket Assignment/config.ini")
    return os.path.expanduser("~/.config/Ticket Assignment/config.ini")


def _get_db():
    config = configparser.ConfigParser()
    path = _config_path()
    if not config.read(path):
        raise HTTPException(
            status_code=503,
            detail=f"config.ini not found at {path}. Run the desktop app first to set up the database connection.",
        )
    try:
        return Database.from_config(config)
    except DatabaseError as e:
        raise HTTPException(status_code=503, detail=str(e))


# ------------------------------------------------------------------
# Queue logic (mirrors name_selector.py; no Tkinter dependency)
# ------------------------------------------------------------------

def _half_day_boundary(schedules, name, weekday_name):
    fallback = dt_time(13, 0)
    ranges = schedules.get(name, {}).get(weekday_name, [])
    starts, ends = [], []
    for tr in ranges:
        try:
            s, e = tr.split("-", 1)
            starts.append(datetime.strptime(s.strip(), "%H:%M").time())
            ends.append(datetime.strptime(e.strip(), "%H:%M").time())
        except ValueError:
            continue
    if not starts or not ends:
        return fallback
    day_start = datetime.combine(date.today(), min(starts))
    day_end = datetime.combine(date.today(), max(ends))
    return fallback if day_end <= day_start else (day_start + (day_end - day_start) / 2).time()


def _status_currently_blocks(schedules, name, duration, today=None, now=None):
    now = now or datetime.now()
    today = today or now.date()
    in_range = (not duration.end_date or duration.end_date >= today) and duration.start_date <= today
    if not in_range:
        return False
    if getattr(duration, "half_day", False) and duration.start_date == now.date():
        period = getattr(duration, "half_day_period", None)
        if not period:
            return True
        boundary = _half_day_boundary(schedules, name, now.strftime("%A"))
        return now.time() >= boundary if period == "afternoon" else now.time() < boundary
    return True


def _available_names(loc):
    today = date.today()
    schedules = loc.get("schedules", {})
    return [
        name for name in loc["names"]
        if all(
            name not in loc[sk] or not _status_currently_blocks(schedules, name, loc[sk][name], today=today)
            for sk in STATUS_KEYS
        )
    ]


def _status_label(status_key, duration):
    label = STATUS_DISPLAY.get(status_key, status_key)
    if status_key in ("vacation_status", "sick_leave_status") and getattr(duration, "half_day", False):
        period = getattr(duration, "half_day_period", None)
        suffix = f" - {period.capitalize()}" if period else ""
        label = f"{label} (Half Day{suffix})"
    return label


# ------------------------------------------------------------------
# Endpoints
# ------------------------------------------------------------------

@app.get("/locations")
def list_locations():
    db = _get_db()
    try:
        return {"locations": list(db.load_all().keys())}
    except DatabaseError as e:
        raise HTTPException(503, str(e))


@app.get("/locations/{location}/state")
def get_state(location: str):
    db = _get_db()
    try:
        all_data = db.load_all()
    except DatabaseError as e:
        raise HTTPException(503, str(e))

    if location not in all_data:
        raise HTTPException(404, f"Location '{location}' not found")

    loc = all_data[location]
    names = list(loc["names"])
    current = names[0] if names else None
    available = _available_names(loc)
    today = date.today()
    now_day = datetime.now().strftime("%A")

    current_statuses, upcoming_statuses = [], []
    for name in sorted(names):
        for sk in STATUS_KEYS:
            if name in loc[sk]:
                dur = loc[sk][name]
                lbl = _status_label(sk, dur)
                if _status_currently_blocks(loc.get("schedules", {}), name, dur, today=today):
                    entry = {"name": name, "status": lbl}
                    if dur.end_date:
                        entry["until"] = str(dur.end_date)
                    current_statuses.append(entry)
                elif dur.start_date > today:
                    upcoming_statuses.append({
                        "name": name, "status": lbl,
                        "from": str(dur.start_date),
                        "to": str(dur.end_date) if dur.end_date else "ongoing",
                    })

    schedule_today = []
    if current:
        schedule_today = loc.get("schedules", {}).get(current, {}).get(now_day, [])

    return {
        "location": location,
        "current": current,
        "queue": names,
        "available": available,
        "schedule_today": schedule_today,
        "current_statuses": current_statuses,
        "upcoming_statuses": upcoming_statuses,
    }


@app.post("/locations/{location}/assign")
def assign_ticket(location: str):
    """Tally a ticket to the current person and advance to the next available."""
    db = _get_db()
    try:
        all_data = db.load_all()
    except DatabaseError as e:
        raise HTTPException(503, str(e))

    if location not in all_data:
        raise HTTPException(404, f"Location '{location}' not found")

    loc = all_data[location]
    names = list(loc["names"])
    if not names:
        raise HTTPException(400, "No names in this location")

    available = _available_names(loc)
    if not available:
        raise HTTPException(400, "All team members are currently unavailable")

    current = names[0]

    if current in available:
        loc["name_counts"][current] = loc["name_counts"].get(current, 0) + 1
        now_day = datetime.now().strftime("%A")
        if current not in loc["daily_counts"]:
            loc["daily_counts"][current] = {d: 0 for d in DAY_NAMES}
        loc["daily_counts"][current][now_day] = loc["daily_counts"][current].get(now_day, 0) + 1

    cur_idx = names.index(current)
    next_name = next(
        (names[(cur_idx + i + 1) % len(names)] for i in range(len(names))
         if names[(cur_idx + i + 1) % len(names)] in available),
        None,
    )

    if next_name:
        q = deque(names)
        while q and q[0] != next_name:
            q.rotate(-1)
        loc["names"] = list(q)

    try:
        db.save_location(location, loc)
    except DatabaseError as e:
        raise HTTPException(503, str(e))

    return {"assigned_to": current, "next": next_name, "location": location}


@app.post("/locations/{location}/rotate")
def rotate(location: str, direction: str = Query("next", pattern="^(next|prev)$")):
    """Navigate the queue without tallying. direction = 'next' or 'prev'."""
    db = _get_db()
    try:
        all_data = db.load_all()
    except DatabaseError as e:
        raise HTTPException(503, str(e))

    if location not in all_data:
        raise HTTPException(404, f"Location '{location}' not found")

    loc = all_data[location]
    names = list(loc["names"])
    if not names:
        raise HTTPException(400, "No names in this location")

    today = date.today()
    schedules = loc.get("schedules", {})
    rot = -1 if direction == "next" else 1
    q = deque(names)

    for _ in range(len(q)):
        q.rotate(rot)
        candidate = q[0]
        if all(
            candidate not in loc[sk]
            or not _status_currently_blocks(schedules, candidate, loc[sk][candidate], today=today)
            for sk in STATUS_KEYS
        ):
            loc["names"] = list(q)
            try:
                db.save_location(location, loc)
            except DatabaseError as e:
                raise HTTPException(503, str(e))
            return {"current": candidate, "location": location}

    # No available person found — return unchanged
    return {"current": names[0], "location": location}
