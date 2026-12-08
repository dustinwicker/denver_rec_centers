"""Pull Denver rec-center schedules from ActiveNet.

GroupEx no longer publishes the class list. Each recreation center page embeds
an ActiveNet calendar, and those calendars are what this script saves.
"""

from datetime import datetime, timedelta, timezone
from html import unescape
from pathlib import Path
import json
import re
import subprocess
import tempfile
import time

BASE = "https://anc.apm.activecommunities.com/denver"
CALENDARS_PAGE = BASE + "/calendars?onlineSiteId=0&locale=en-US"
USER_AGENT = "Mozilla/5.0 (compatible; DenverRecCalendar/1.0)"

try:
    DATA_DIR = Path(__file__).parent.parent / "data"
except NameError:
    DATA_DIR = Path("/Users/dustinwicker/projects/denver_rec_centers/data")

SKIP_NAME = ("outdoor pool", "community media")


def current_week_file(weeks, today):
    match = None
    for week in weeks:
        if week["week_start"] <= today <= week["week_end"]:
            if match is None or week["week_start"] > match["week_start"]:
                match = week
    return match["file"] if match else None


def short_center_name(center_name, calendar_name):
    name = (center_name or calendar_name or "").replace(" Recreation Center", "").strip()
    if name in ("5090", "5090 Broadway"):
        return "5090 Broadway"
    if name in ("Twentieth St.", "Twentieth St", "Twentieth Street"):
        return "Twentieth Street"
    return name


def plain_text(value):
    if not value:
        return ""
    text = re.sub(r"<[^>]+>", " ", value)
    return re.sub(r"\s+", " ", unescape(text)).strip()


def clock(value):
    parsed = datetime.strptime(value, "%Y-%m-%d %H:%M:%S")
    hour = parsed.hour % 12 or 12
    suffix = "am" if parsed.hour < 12 else "pm"
    return f"{hour}:{parsed.minute:02d}{suffix}"


def class_parts(title):
    category = ""
    name = title or "Event"
    if ":" in name:
        category, name = name.split(":", 1)
    if " @ " in name:
        name = name.split(" @ ", 1)[0]
    return name.strip() or "Event", category.strip()


def studio_name(event, center_name):
    rooms = []
    for facility in event.get("facilities") or []:
        label = facility.get("facility_name") or ""
        if ":" in label:
            label = label.split(":", 1)[1]
        label = label.strip()
        if label and label not in rooms:
            rooms.append(label)
    return ", ".join(rooms)


def instructor_name(event):
    names = []
    for person in event.get("instructors") or []:
        if isinstance(person, str):
            names.append(person)
        elif isinstance(person, dict):
            label = person.get("name") or person.get("full_name") or ""
            if not label:
                label = " ".join(
                    part for part in (person.get("first_name"), person.get("last_name")) if part
                )
            if label:
                names.append(label)
    return ", ".join(names)


class ActiveNet:
    def __init__(self):
        self.cookies = tempfile.NamedTemporaryFile(prefix="activenet-", suffix=".cookies")
        page = self._request(CALENDARS_PAGE)
        match = re.search(r'__csrfToken = "([^"]+)"', page)
        if not match:
            raise RuntimeError("ActiveNet did not return a session token")
        self.csrf = match.group(1)

    def _request(self, url, payload=None):
        command = [
            "curl", "-fsS", "--max-time", "60",
            "-A", USER_AGENT,
            "-c", self.cookies.name,
            "-b", self.cookies.name,
        ]
        if payload is not None:
            command.extend([
                "-H", "Content-Type: application/json",
                "-H", f"X-CSRF-Token: {self.csrf}",
                "-d", json.dumps(payload),
            ])
        command.append(url)
        return subprocess.check_output(command, text=True)

    def get_json(self, path):
        return json.loads(self._request(BASE + path))

    def post_json(self, path, payload):
        return json.loads(self._request(BASE + path, payload))


def rec_center_calendars(client):
    payload = client.get_json("/rest/onlinecalendar/calendars")
    calendars = payload.get("body", {}).get("calendars") or []
    chosen = []
    for calendar in calendars:
        name = calendar.get("name") or ""
        if any(skip in name.lower() for skip in SKIP_NAME):
            continue
        if calendar.get("retired") or calendar.get("hide_on_internet"):
            continue
        chosen.append(calendar)
    return chosen


def fetch_center(client, calendar):
    filters = client.post_json(
        "/rest/onlinecalendar/filters",
        {"calendar_id": calendar["calendar_id"]},
    )
    body = filters.get("body") or {}
    centers = body.get("center") or []
    if not centers:
        print(f"  no center for {calendar['name']}")
        return None
    period = body.get("calendar_period") or {}
    center = centers[0]
    events_payload = client.post_json(
        "/rest/onlinecalendar/multicenter/events",
        {
            "calendar_id": calendar["calendar_id"],
            "center_ids": [center["id"]],
            "display_all": 0,
            "search_start_time": "01/01/2026 12:00 AM",
            "search_end_time": "12/31/2027 11:59 PM",
            "facility_ids": [],
        },
    )
    groups = (events_payload.get("body") or {}).get("center_events") or []
    events = []
    for group in groups:
        events.extend(group.get("events") or [])
    return {
        "calendar_id": calendar["calendar_id"],
        "calendar_name": calendar["name"],
        "center_id": center["id"],
        "center_name": center["name"],
        "gym": short_center_name(center["name"], calendar["name"]),
        "start": period.get("start_date"),
        "end": period.get("end_date"),
        "events": events,
    }


def to_event(raw, gym):
    class_name, category = class_parts(raw.get("title") or "")
    price = raw.get("price") or {}
    detail_url = raw.get("activity_detail_url") or ""
    return {
        "start_time": clock(raw["start_time"]),
        "end_time": clock(raw["end_time"]),
        "class_name": class_name,
        "studio": studio_name(raw, gym),
        "instructor": instructor_name(raw),
        "location": gym,
        "category": category,
        "cancelled": False,
        "requires_signup": not bool(price.get("free")) and bool(detail_url),
        "class_full": False,
        "join_waitlist": False,
        "detail_url": detail_url,
        "description": plain_text(raw.get("description")),
    }


def empty_day(day):
    return {
        "day_name": day.strftime("%A"),
        "date": day.isoformat(),
        "display_date": f"{day.strftime('%A')}, {day.strftime('%B')} {day.day}, {day.year}",
        "events": [],
    }


def sunday_on_or_before(day):
    return day - timedelta(days=(day.weekday() + 1) % 7)


def build_days(centers):
    dated = []
    for center in centers:
        if center["start"]:
            dated.append(datetime.fromisoformat(center["start"]).date())
        if center["end"]:
            dated.append(datetime.fromisoformat(center["end"]).date())
        for raw in center["events"]:
            dated.append(datetime.strptime(raw["start_time"], "%Y-%m-%d %H:%M:%S").date())
    if not dated:
        raise RuntimeError("ActiveNet returned no schedule dates")

    start = sunday_on_or_before(min(dated))
    end = max(dated)
    # Finish the last week on Saturday.
    end = end + timedelta(days=(5 - end.weekday()) % 7)

    days = {}
    cursor = start
    while cursor <= end:
        days[cursor.isoformat()] = empty_day(cursor)
        cursor += timedelta(days=1)

    seen = set()
    for center in centers:
        for raw in center["events"]:
            when = datetime.strptime(raw["start_time"], "%Y-%m-%d %H:%M:%S")
            key = when.date().isoformat()
            if key not in days:
                continue
            event = to_event(raw, center["gym"])
            identity = (
                event["location"],
                event["class_name"],
                event["start_time"],
                event["end_time"],
                event["studio"],
                key,
            )
            if identity in seen:
                continue
            seen.add(identity)
            days[key]["events"].append(event)
    return days, start, end


def save_weeks(days, start, end):
    weeks = []
    cursor = start
    while cursor <= end:
        week_end = cursor + timedelta(days=6)
        week_days = []
        day = cursor
        while day <= week_end:
            week_days.append(days[day.isoformat()])
            day += timedelta(days=1)
        info = save_week_files(week_days, cursor, week_end)
        weeks.append(info)
        cursor = week_end + timedelta(days=1)
    update_master(weeks)
    return weeks


def save_week_files(week_days, week_start, week_end):
    for day_data in week_days:
        filename = DATA_DIR / f"denver_{day_data['date'].replace('-', '_')}.json"
        with open(filename, "w", encoding="utf-8") as handle:
            json.dump(day_data, handle, indent=2)

    manifest = {
        "week_start": week_start.isoformat(),
        "week_end": week_end.isoformat(),
        "display_range": f"{week_start.strftime('%B')} {week_start.day} - {week_end.strftime('%B')} {week_end.day}, {week_end.year}",
        "last_scraped": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": "activenet",
        "days": [],
    }
    for day_data in week_days:
        manifest["days"].append({
            "date": day_data["date"],
            "day_name": day_data["day_name"],
            "display_date": day_data["display_date"],
            "event_count": len(day_data["events"]),
            "file": f"denver_{day_data['date'].replace('-', '_')}.json",
        })
    filename = f"manifest_{week_start.strftime('%Y_%m_%d')}_to_{week_end.strftime('%Y_%m_%d')}.json"
    with open(DATA_DIR / filename, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, indent=2)
    print(f"Saved {filename} ({sum(day['event_count'] for day in manifest['days'])} events)")
    return {
        "file": filename,
        "week_start": week_start.isoformat(),
        "week_end": week_end.isoformat(),
        "display_range": manifest["display_range"],
        "day_count": len(manifest["days"]),
        "event_count": sum(day["event_count"] for day in manifest["days"]),
    }


def update_master(weeks):
    master_file = DATA_DIR / "master_manifest.json"
    if master_file.exists():
        with open(master_file, encoding="utf-8") as handle:
            master = json.load(handle)
    else:
        master = {"weeks": []}
    by_file = {week["file"]: week for week in master.get("weeks") or []}
    for week in weeks:
        by_file[week["file"]] = week
    master["weeks"] = sorted(by_file.values(), key=lambda week: week["week_start"])
    today = datetime.now().date().isoformat()
    master["current_week"] = current_week_file(master["weeks"], today)
    master["generated"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    master["source"] = "activenet"
    with open(master_file, "w", encoding="utf-8") as handle:
        json.dump(master, handle, indent=2)
    if master["current_week"]:
        current = DATA_DIR / master["current_week"]
        if current.exists():
            with open(current, encoding="utf-8") as handle:
                week_data = json.load(handle)
            with open(DATA_DIR / "week_manifest.json", "w", encoding="utf-8") as handle:
                json.dump(week_data, handle, indent=2)
    print(f"Current week: {master['current_week']}")


def scrape():
    client = ActiveNet()
    calendars = rec_center_calendars(client)
    print(f"Reading {len(calendars)} rec-center calendars")
    centers = []
    for calendar in calendars:
        print(f"  {calendar['name']}")
        center = fetch_center(client, calendar)
        if center:
            print(f"    {center['gym']}: {len(center['events'])} sessions, {center['start']} to {center['end']}")
            centers.append(center)
        time.sleep(0.15)
    days, start, end = build_days(centers)
    save_weeks(days, start, end)
    total = sum(len(day["events"]) for day in days.values())
    print(f"Saved {total} class sessions from {start.isoformat()} through {end.isoformat()}")


if __name__ == "__main__":
    scrape()
