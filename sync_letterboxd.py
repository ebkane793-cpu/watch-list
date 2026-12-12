"""Weekly Letterboxd sync (run by refresh.sh before the listing lookup).

Reads public Letterboxd pages and writes:
  letterboxd-<OWN>-watchlist.csv   your watchlist (replaces the one-off export for which films are on it)
  letterboxd-<OWN>-watched.csv     films you've logged as watched (used to auto-mark them watched).
                                   Built up over time from your RSS feed and the first page of your
                                   films (Letterboxd blocks scripts from the later pages); it only grows.
  letterboxd-<user>-watchlist.csv  for each user in OTHERS
  letterboxd-first-seen.json       the date each film first appeared, for "Date added" sorting

If a page can't be read, or comes back far shorter than last time, the old file is kept.
"""
import csv, html, json, os, re, sys, time, urllib.request
from datetime import date

# Usernames live in letterboxd.json (kept off GitHub): {"own": "...", "others": ["..."]}
_cfg = json.load(open("letterboxd.json")) if os.path.exists("letterboxd.json") else {}
OWN = _cfg.get("own")
OTHERS = _cfg.get("others", [])
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
ITEM = re.compile(r'data-item-full-display-name="([^"]*)"[^>]*?data-target-link="([^"]*)"|data-target-link="([^"]*)"[^>]*?data-item-full-display-name="([^"]*)"')


def scrape(user, kind, max_pages=60):
    """All films on letterboxd.com/<user>/<kind>/ (kind: watchlist or films). None if it fails."""
    films, seen = [], set()
    for page in range(1, max_pages + 1):
        url = f"https://letterboxd.com/{user}/{kind}/" + (f"page/{page}/" if page > 1 else "")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            body = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")
        except Exception as e:
            print(f"letterboxd: couldn't read {url} ({e})")
            return None
        found = 0
        for m in ITEM.finditer(body):
            name, link = (m.group(1), m.group(2)) if m.group(1) is not None else (m.group(4), m.group(3))
            name = html.unescape(name)
            if link in seen:
                continue
            seen.add(link); found += 1
            y = re.search(r"\s\((\d{4})\)$", name)
            films.append({"Name": name[:y.start()] if y else name, "Year": y.group(1) if y else "",
                          "Letterboxd URI": "https://letterboxd.com" + link})
        if not found:
            break
        time.sleep(1)
    return films


def save(path, films):
    old = 0
    if os.path.exists(path):
        old = sum(1 for _ in csv.DictReader(open(path, encoding="utf-8")))
    if films is None:
        print(f"letterboxd: kept the last {path}")
        return False
    if old and len(films) < old * 0.5:
        print(f"letterboxd: {path} came back with {len(films)} films (was {old}); kept the last one")
        return False
    with open(path, "w", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["Name", "Year", "Letterboxd URI"])
        w.writeheader(); w.writerows(films)
    print(f"letterboxd: {path}: {len(films)} films (was {old})")
    return True


def rss_watched(user):
    """Recent diary entries from letterboxd.com/<user>/rss/."""
    try:
        req = urllib.request.Request(f"https://letterboxd.com/{user}/rss/", headers={"User-Agent": UA})
        body = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")
    except Exception as e:
        print(f"letterboxd: couldn't read the RSS feed ({e})")
        return []
    out = []
    for item in re.findall(r"<item>(.*?)</item>", body, re.S):
        t = re.search(r"<letterboxd:filmTitle>(.*?)</letterboxd:filmTitle>", item)
        y = re.search(r"<letterboxd:filmYear>(\d{4})", item)
        link = re.search(r"<link>https://letterboxd.com/[^/]+/film/([^/<]+)/", item)
        if t:
            out.append({"Name": html.unescape(t.group(1)), "Year": y.group(1) if y else "",
                        "Letterboxd URI": f"https://letterboxd.com/film/{link.group(1)}/" if link else ""})
    return out


def save_watched(path, films):
    """Add newly seen watched films to the file; never removes any."""
    rows, keys = [], set()
    if os.path.exists(path):
        rows = list(csv.DictReader(open(path, encoding="utf-8")))
        keys = {(r["Name"], r["Year"]) for r in rows}
    new = [f for f in films if (f["Name"], f["Year"]) not in keys and not keys.add((f["Name"], f["Year"]))]
    with open(path, "w", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["Name", "Year", "Letterboxd URI"])
        w.writeheader(); w.writerows(rows + new)
    print(f"letterboxd: {path}: {len(rows) + len(new)} films ({len(new)} new)")


def main():
    if not OWN:
        print("letterboxd: no letterboxd.json; skipping.")
        return 0
    first_seen = {}
    if os.path.exists("letterboxd-first-seen.json"):
        first_seen = json.load(open("letterboxd-first-seen.json"))
    today = date.today().isoformat()
    for user in [OWN] + OTHERS:
        films = scrape(user, "watchlist")
        if save(f"letterboxd-{user}-watchlist.csv", films):
            for f in films:
                first_seen.setdefault(f["Letterboxd URI"], today)
    save_watched(f"letterboxd-{OWN}-watched.csv", (scrape(OWN, "films", max_pages=1) or []) + rss_watched(OWN))
    json.dump(first_seen, open("letterboxd-first-seen.json", "w"), indent=0)


if __name__ == "__main__":
    sys.exit(main())
