"""Read open-gym hours from the Gymnasium poster on each rec center page.

Reserved programs such as youth basketball stay on the class calendar.
This file is the drop-in gymnasium column.
"""

from datetime import datetime, timezone
from pathlib import Path
import re
import sys
import time

sys.path.insert(0, str(Path(__file__).parent))

from pool_poster import (
    CANVA_RE,
    date_ranges,
    fetch_html,
    parse_revised,
    poster_from_html,
)

DIRECTORY = (
    "https://www.denvergov.org/Government/Agencies-Departments-Offices/"
    "Agencies-Departments-Offices-Directory/Parks-Recreation/"
    "Recreation-Centers-Pools-Activities/Recreation-Centers"
)
DATA_DIR = Path(__file__).parent.parent / "data"
OUT_PATH = DATA_DIR / "gym_schedules.json"
DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
TIME_RE = re.compile(
    r"(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m?\.?)?\s*[-–—]\s*"
    r"(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m?\.?)?",
    re.I,
)


def gym_name(url):
    slug = url.rstrip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"-Recreation-Center$", "", slug)
    return slug.replace("-", " ")


def center_urls(html):
    found = []
    seen = set()
    for href in re.findall(r'href="(' + re.escape(DIRECTORY) + r'/[^"#?]+)"', html):
        href = href.split("?")[0].rstrip("/")
        if href in seen or href == DIRECTORY:
            continue
        seen.add(href)
        found.append(href)
    return found


def gymnasium_link(html):
    for match in re.finditer(r"<h([45])[^>]*>(.*?)</h\1>", html, re.I | re.S):
        title = re.sub(r"<[^>]+>", " ", match.group(2))
        title = re.sub(r"\s+", " ", title).strip()
        if "gymnasium" not in title.lower():
            continue
        nxt = re.search(r"<h[45]\b", html[match.end():], re.I)
        end = match.end() + nxt.start() if nxt else match.end() + 25000
        chunk = html[match.end():end]
        found = CANVA_RE.search(chunk)
        if found:
            return {"schedule_id": found.group(1), "token": found.group(2)}
    return None


def _meridiem(token):
    if not token:
        return None
    token = token.lower().replace(".", "")
    if token.startswith("a"):
        return "am"
    if token.startswith("p"):
        return "pm"
    return None


def _clock(hour, minute, meridiem):
    return f"{int(hour)}:{int(minute):02d}{meridiem}"


def parse_time_range(text):
    match = TIME_RE.search(text or "")
    if not match:
        return None
    start_hour, start_min, start_mer, end_hour, end_min, end_mer = match.groups()
    start_min = start_min or "00"
    end_min = end_min or "00"
    start_mer = _meridiem(start_mer)
    end_mer = _meridiem(end_mer)
    if start_mer and not end_mer:
        end_mer = "pm" if start_mer == "am" and int(end_hour) < int(start_hour) else start_mer
    elif end_mer and not start_mer:
        if int(start_hour) == 12:
            start_mer = end_mer
        elif end_mer == "pm" and int(start_hour) > int(end_hour):
            start_mer = "am"
        else:
            start_mer = end_mer
    if not start_mer or not end_mer:
        return None
    return _clock(start_hour, start_min, start_mer), _clock(end_hour, end_min, end_mer)


def labeled_time(text):
    """A cell is a bare time, or an activity with its own time, such as 'Open Gym 9:30AM-5:00PM'."""
    times = parse_time_range(text)
    if not times:
        return None
    label_text = TIME_RE.sub(" ", text)
    label_text = re.sub(r"\s+", " ", label_text).strip(" .-|")
    if not re.search(r"[A-Za-z]", label_text):
        return ("time", times)
    label = activity(label_text)
    if not label:
        if re.search(r"closed", label_text, re.I):
            return ("skip",)
        return None
    return ("block", times, label)


def nice_name(raw):
    text = raw.lstrip("*").strip().replace("’", "'").replace("‘", "'")
    text = text.replace("⅞", "7/8").replace("½", "1/2").replace("¼", "1/4").replace("¾", "3/4")
    text = re.sub(r"\([^)]*\)", "", text)
    text = re.sub(r"\s+", " ", text).strip(" .,-")
    words = []
    for word in text.split():
        bare = word.strip(".,*")
        key = bare.lower().replace("'", "")
        if key == "cws":
            words.append("CWS")
        elif key in {"womens", "womens"}:
            words.append("Women's")
        elif key == "mens":
            words.append("Men's")
        elif bare.lower() in {"women's", "men's"}:
            words.append(bare[:1].upper() + bare[1:])
        elif key == "bball":
            words.append("Basketball")
        elif key == "gym":
            words.append("Gym")
        else:
            words.append(bare[:1].upper() + bare[1:].lower() if bare else bare)
    name = " ".join(words)
    name = re.sub(r"(?i)^drop[- ]in\b", "Drop-in", name)
    if re.fullmatch(
        r"(?:mon|tues|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)[a-z.]*"
        r"(?:\s*[-–]\s*(?:mon|tues|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)[a-z.]*)?",
        name,
        re.I,
    ):
        return ""
    return name


def activity(cell):
    raw = (cell or "").strip()
    if not raw or raw == "·":
        return None
    if "hours of operation" in raw.lower():
        return None
    if re.fullmatch(r"\*?closed|gym closed", raw, re.I):
        return None
    notes = []
    if "*" in raw or "registration required" in raw.lower():
        notes.append("Registration required.")
    for paren in re.findall(r"\(([^)]*)", raw):
        paren = re.sub(r"\s+", " ", paren).strip(" )")
        if paren:
            notes.append(paren[:1].upper() + paren[1:])
    name = nice_name(raw)
    if not name or name.lower() in {"closed", "gym closed"}:
        return None
    block = {"name": name}
    if notes:
        block["note"] = " ".join(notes)
    return block


def days_from_grids(grids):
    columns = [[] for _ in range(7)]
    pending = [None] * 7
    for grid in grids:
        for row in grid:
            joined = " ".join(row).lower()
            if "hours of operation" in joined:
                continue
            tokens = [cell.strip().upper()[:3] for cell in row if cell.strip() and cell.strip() != "·"]
            if sum(1 for token in tokens if token in {"MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"}) >= 5:
                pending = [None] * 7
                continue
            for index in range(min(7, len(row))):
                for piece in [part.strip() for part in row[index].split("|")]:
                    if not piece or piece == "·":
                        continue
                    labeled = labeled_time(piece)
                    if labeled and labeled[0] == "skip":
                        continue
                    if labeled and labeled[0] == "block":
                        _, times, label = labeled
                        block = {"name": label["name"], "start": times[0], "end": times[1]}
                        if label.get("note"):
                            block["note"] = label["note"]
                        columns[index].append(block)
                        pending[index] = None
                        continue
                    if labeled and labeled[0] == "time":
                        pending[index] = labeled[1]
                        continue
                    label = activity(piece)
                    if not label or not pending[index]:
                        continue
                    block = {
                        "name": label["name"],
                        "start": pending[index][0],
                        "end": pending[index][1],
                    }
                    if label.get("note"):
                        block["note"] = label["note"]
                    columns[index].append(block)
                    pending[index] = None
    days = {}
    for index, name in enumerate(DAY_NAMES):
        carved = carve_open_gym(unique_blocks(columns[index]))
        if carved:
            days[name] = carved
    return days


def to_minutes(clock):
    match = re.match(r"(\d+):(\d+)(am|pm)", clock)
    hours = int(match.group(1)) % 12
    if match.group(3) == "pm":
        hours += 12
    return hours * 60 + int(match.group(2))


def from_minutes(minutes):
    hours, minute = divmod(minutes, 60)
    suffix = "am" if hours < 12 else "pm"
    hour = hours % 12 or 12
    return f"{hour}:{minute:02d}{suffix}"


def unique_blocks(blocks):
    seen = set()
    unique = []
    for block in blocks:
        key = (block["name"].lower(), block["start"], block["end"])
        if key in seen:
            continue
        seen.add(key)
        unique.append(block)
    return unique


def is_open_gym(name):
    return bool(re.fullmatch(r"open\s*gym", name.strip(), re.I))


def carve_open_gym(blocks):
    """Keep drop-in gym time from covering a reserved block in the same column."""
    reserved = [block for block in blocks if not is_open_gym(block["name"])]
    pieces = list(reserved)
    for block in blocks:
        if not is_open_gym(block["name"]):
            continue
        spans = [(to_minutes(block["start"]), to_minutes(block["end"]))]
        for other in reserved:
            start = to_minutes(other["start"])
            end = to_minutes(other["end"])
            remaining = []
            for span_start, span_end in spans:
                if end <= span_start or start >= span_end:
                    remaining.append((span_start, span_end))
                    continue
                if start > span_start:
                    remaining.append((span_start, start))
                if end < span_end:
                    remaining.append((end, span_end))
            spans = [(span_start, span_end) for span_start, span_end in remaining if span_end - span_start >= 15]
        for span_start, span_end in spans:
            pieces.append({**block, "start": from_minutes(span_start), "end": from_minutes(span_end)})
    pieces.sort(key=lambda block: to_minutes(block["start"]))
    return pieces


def season_label(titles):
    blob = " ".join(titles)
    match = re.search(r"(fall|winter|spring|summer)\s+20\d{2}", blob, re.I)
    if match:
        return match.group(0).title()
    return "Gymnasium"


def seasons_from_pages(pages):
    seasons = []
    for page in pages:
        days = days_from_grids(page.get("grids") or [])
        if not days:
            continue
        titles = page.get("titles") or []
        revised = parse_revised(titles)
        windows = date_ranges(" ".join(titles), revised)
        season = {
            "label": season_label(titles),
            "days": days,
        }
        if windows:
            start, end = windows[-1]
            season["valid_from"] = start.isoformat()
            season["valid_through"] = end.isoformat()
        elif revised:
            season["valid_from"] = revised
        else:
            season["valid_from"] = "2020-01-01"
        seasons.append(season)
    return seasons


def scrape_center(url):
    html = fetch_html(url)
    link = gymnasium_link(html)
    if not link:
        return None
    poster_html = fetch_html(
        f"https://www.canva.com/design/{link['schedule_id']}/{link['token']}/view?embed"
    )
    pages = poster_from_html(poster_html, link["schedule_id"]) or []
    seasons = seasons_from_pages(pages)
    if not seasons:
        return None
    return {
        "gym": gym_name(url),
        "url": url,
        "schedule_id": link["schedule_id"],
        "canva_token": link["token"],
        "seasons": seasons,
    }


def scrape():
    pages = center_urls(fetch_html(DIRECTORY))
    print(f"Reading {len(pages)} rec center pages")
    centers = []
    for url in pages:
        name = gym_name(url)
        try:
            center = scrape_center(url)
        except Exception as exc:
            print(f"  {name}: failed ({exc})")
            continue
        if not center:
            print(f"  {name}: no gymnasium poster")
            continue
        season = center["seasons"][0]
        monday = season["days"].get("Monday") or []
        sample = ", ".join(f"{block['name']} {block['start']}-{block['end']}" for block in monday[:4])
        window = f"{season.get('valid_from', '?')} to {season.get('valid_through', 'open')}"
        print(f"  {name}: {season['label']} {window} | Mon {sample}")
        centers.append(center)
        time.sleep(0.1)
    payload = {
        "generated": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "centers": centers,
    }
    with OUT_PATH.open("w", encoding="utf-8") as handle:
        json_dump(payload, handle)
    print(f"Saved {len(centers)} gymnasium schedules")


def json_dump(payload, handle):
    import json
    json.dump(payload, handle, indent=2, ensure_ascii=False)
    handle.write("\n")


if __name__ == "__main__":
    scrape()
