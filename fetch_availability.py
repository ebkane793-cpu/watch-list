"""Look up US streaming/rental availability for every film in the Letterboxd CSV\nand reminders-movie-lists.csv (copied from the Reminders "Movie Lists" folder)
via JustWatch's public GraphQL endpoint, and write data.json and embed it in watchlist.html (lock it with: node lock_site.mjs).

Run:  python3 fetch_availability.py
"""
import csv, glob, json, os, re, sys, time, unicodedata, urllib.request
from datetime import datetime, timezone
from difflib import SequenceMatcher

API = "https://apis.justwatch.com/graphql"
QUERY = """
query($q:String!){
  popularTitles(country:US, first:20, filter:{searchQuery:$q}){
    edges{ node{
      objectType
      content(country:US, language:"en"){ title originalReleaseYear originalReleaseDate runtime fullPath posterUrl genres{ translation(language:"en") } }
      offers(country:US, platform:WEB){
        monetizationType retailPrice(language:"en") retailPriceValue standardWebURL availableTo
        package{ clearName }
      }
    }}
  }
}"""

KIND = {"FLATRATE": "stream", "FREE": "free", "ADS": "free", "RENT": "rent", "BUY": "buy"}


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def search(q):
    body = json.dumps({"query": QUERY, "variables": {"q": q}}).encode()
    req = urllib.request.Request(API, body, {"Content-Type": "application/json", "User-Agent": "watchlist-script"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return [e["node"] for e in json.load(r)["data"]["popularTitles"]["edges"]]
        except Exception:
            time.sleep(2 * (attempt + 1))
    return None


# Force a specific JustWatch page for a film when search picks the wrong one: {(title, year): "/us/movie/slug"}
OVERRIDES = {}

# Correct details JustWatch has wrong: {(title, year): {field: value}}
FIXES = {
    ("BPM (Beats per Minute)", 2017): {"runtime": 143},  # JustWatch lists 6 min; the film runs 2h 23m
}


def best_match(nodes, title, year):
    nodes = [n for n in nodes if n["objectType"] == "MOVIE"]
    if (title, year) in OVERRIDES:
        return next((n for n in nodes if n["content"]["fullPath"] == OVERRIDES[(title, year)]), None)
    best, best_score = None, 0
    for n in nodes:
        c = n["content"]
        y = c.get("originalReleaseYear") or 0
        if abs(y - year) > 1:
            continue
        sim = SequenceMatcher(None, norm(title), norm(c["title"])).ratio()
        if norm(title) in norm(c["title"]) or norm(c["title"]) in norm(title):
            sim = max(sim, 0.85)
        score = sim + (0.2 if y == year else 0) + (0.05 if n["objectType"] == "MOVIE" else 0)
        if sim >= 0.6 and score > best_score:
            best, best_score = n, score
    if best:
        return best
    # Same title, release year off by 2 (festival vs. release dates)
    for n in nodes:
        if norm(n["content"]["title"]) == norm(title) and abs((n["content"].get("originalReleaseYear") or 0) - year) <= 2:
            return n
    # Listed under its original-language title: accept a top-3 film from the same year
    for n in nodes[:3]:
        if abs((n["content"].get("originalReleaseYear") or 0) - year) <= 1:
            return n
    return None


def summarize(offers):
    out = {}
    for o in offers:
        kind = KIND.get(o["monetizationType"])
        if not kind:
            continue
        name = o["package"]["clearName"]
        bucket = out.setdefault(kind, {})
        cur = bucket.get(name)
        price = o.get("retailPriceValue")
        # Leave date: only when every version on that service has one (e.g. SD and HD), the latest of them
        leaves = o.get("availableTo")
        if cur is None or (price is not None and (cur["priceValue"] is None or price < cur["priceValue"])):
            keep = cur["leaves"] if cur else "start"
            bucket[name] = cur = {"service": name, "url": o["standardWebURL"],
                                  "price": o.get("retailPrice"), "priceValue": price, "leaves": keep}
        if cur["leaves"] == "start":
            cur["leaves"] = leaves
        elif cur["leaves"] is not None:
            cur["leaves"] = max(cur["leaves"], leaves) if leaves else None
    return {k: sorted(v.values(), key=lambda x: (x["priceValue"] or 0, x["service"])) for k, v in out.items()}


# Same service-name cleanup as the page's brand(), so "Netflix with Ads" isn't counted as new
def brand(name):
    n = re.sub(r"\s+(Amazon|Apple TV|Roku Premium)\s+Channel$", "", name.strip(), flags=re.I)
    n = re.sub(r"\s*(Standard|Basic)?\s*with Ads$", "", n, flags=re.I).strip()
    for pat, rep in ((r"^Paramount(\+| Plus)( Essential| Premium)?$", "Paramount+"), (r"^MGM(\+| Plus)$", "MGM+"),
                     (r"^AMC(\+| Plus)$", "AMC+"), (r"^Discovery ?\+$", "Discovery+"),
                     (r"^Broadway ?HD$", "BroadwayHD"), (r"^Peacock Premium( Plus)?$", "Peacock")):
        n = re.sub(pat, rep, n, flags=re.I)
    return n


def track_changes(prev_films, films, today):
    """What changed since the last refresh: new services, services that dropped it, cheaper rentals.
    Each change keeps its date and is carried for 7 days, so a second run in a week doesn't wipe it."""
    prev = {(norm(f["title"]), f.get("year")): f for f in prev_films}
    fresh = lambda c: (today - datetime.fromisoformat(c["d"]).date()).days <= 7
    def services(f):
        return {brand(o["service"]) for k in ("stream", "free") for o in (f.get("offers") or {}).get(k, [])}
    def cheapest(f):
        vals = [o["priceValue"] for o in (f.get("offers") or {}).get("rent", []) if o.get("priceValue") is not None]
        return min(vals) if vals else None
    for rec in films:
        rec.pop("changes", None)
        p = prev.get((norm(rec["title"]), rec.get("year")))
        if not p:
            continue  # new to the lists, not newly available
        old = p.get("changes") or {}
        if rec.get("lookupFailed") or p.get("lookupFailed") or not rec.get("matched"):
            if old:
                rec["changes"] = old  # couldn't compare this time; keep last week's notes
            continue
        now_s, was_s, d = services(rec), services(p), today.isoformat()
        added, gone = now_s - was_s, was_s - now_s
        new_on = [{"s": s, "d": d} for s in sorted(added)] + \
                 [c for c in old.get("newOn", []) if fresh(c) and c["s"] in now_s and c["s"] not in added]
        left = [{"s": s, "d": d} for s in sorted(gone)] + \
               [c for c in old.get("left", []) if fresh(c) and c["s"] not in now_s and c["s"] not in gone]
        ch = {}
        if new_on: ch["newOn"] = new_on
        if left: ch["left"] = left
        now_p, was_p = cheapest(rec), cheapest(p)
        if now_p is not None and was_p is not None and now_p < was_p - 0.005:
            price = next(o["price"] for o in rec["offers"]["rent"] if o.get("priceValue") == now_p)
            ch["rentDrop"] = {"from": was_p, "to": now_p, "price": price, "d": d}
        elif old.get("rentDrop") and fresh(old["rentDrop"]) and now_p is not None and now_p <= old["rentDrop"]["to"]:
            ch["rentDrop"] = old["rentDrop"]
        if ch:
            rec["changes"] = ch


def load_films():
    """Letterboxd watchlist + Reminders "Movie Lists" folder, merged on title + year."""
    films, index = [], {}

    def add(title, year, list_name, **extra):
        key = (norm(title), year)
        if key not in index:
            index[key] = {"title": title, "year": year, "lists": [], **extra}
            films.append(index[key])
        rec = index[key]
        for k, v in extra.items():
            rec.setdefault(k, v)
        if list_name not in rec["lists"]:
            rec["lists"].append(list_name)

    OWN = (json.load(open("letterboxd.json")) if os.path.exists("letterboxd.json") else {}).get("own")  # Letterboxd username
    first_seen = json.load(open("letterboxd-first-seen.json")) if os.path.exists("letterboxd-first-seen.json") else {}
    export = list(csv.DictReader(open(sorted(glob.glob("watchlist-*.csv"))[-1], encoding="utf-8")))
    export_date = {(norm(f["Name"]), f["Year"]): f["Date"] for f in export}
    synced = f"letterboxd-{OWN}-watchlist.csv"
    if OWN and os.path.exists(synced):
        # The weekly sync is the up-to-date watchlist; the one-off export only supplies "date added"
        current = list(csv.DictReader(open(synced, encoding="utf-8")))
        for f in current:
            add(f["Name"], int(f["Year"]) if f["Year"] else None, "My Letterboxd watchlist",
                added=export_date.get((norm(f["Name"]), f["Year"])) or first_seen.get(f["Letterboxd URI"]),
                letterboxd=f["Letterboxd URI"])
        # Films that left the watchlist because you logged them stay on the page (marked watched)
        watched_path = f"letterboxd-{OWN}-watched.csv"
        watched = {(norm(f["Name"]), f["Year"]) for f in csv.DictReader(open(watched_path, encoding="utf-8"))} \
            if os.path.exists(watched_path) else set()
        on_now = {(norm(f["Name"]), f["Year"]) for f in current}
        for f in export:
            k = (norm(f["Name"]), f["Year"])
            if k not in on_now and k in watched:
                add(f["Name"], int(f["Year"]), "My Letterboxd watchlist", added=f["Date"], letterboxd=f["Letterboxd URI"])
    else:
        for f in export:
            add(f["Name"], int(f["Year"]), "My Letterboxd watchlist", added=f["Date"], letterboxd=f["Letterboxd URI"])
    # Other people's public Letterboxd watchlists: letterboxd-<user>-watchlist.csv
    for path in sorted(glob.glob("letterboxd-*-watchlist.csv")):
        user = path[len("letterboxd-"):-len("-watchlist.csv")]
        if user == OWN:
            continue
        for f in csv.DictReader(open(path, encoding="utf-8")):
            add(f["Name"], int(f["Year"]), f"{user}'s watchlist", letterboxd=f["Letterboxd URI"])
    for f in csv.DictReader(open("reminders-movie-lists.csv", encoding="utf-8")):
        name = f["List"] + (f" › {f['Section']}" if f["Section"] else "")
        extra = {"reminder": f["As written in Reminders"]}
        add(f["Name"], int(f["Year"]) if f["Year"] else None, name, **extra)
    # Films added on the site (written by pull_added.mjs during the weekly refresh)
    if os.path.exists("site-added.csv"):
        for f in csv.DictReader(open("site-added.csv", encoding="utf-8")):
            add(f["Name"], int(f["Year"]) if f["Year"] else None, f["List"],
                added=f["Added"] or None, siteAdded=True, addedAs=f["Key"])
    return films


def main():
    films = load_films()
    results = []
    misses_in_a_row = 0
    for i, rec in enumerate(films, 1):
        title, year = rec["title"], rec["year"]
        if year is None and rec.get("siteAdded"):
            # Added on the site without a year: take the most popular film with exactly that title
            nodes = search(title)
            m = next((n for n in nodes or [] if n["objectType"] == "MOVIE" and norm(n["content"]["title"]) == norm(title)), None)
            year = rec["year"] = m["content"].get("originalReleaseYear") if m else None
        if year is None:  # no year in Reminders and the title is ambiguous
            rec.update(matched=False, note=("No film found with that exact title; remove it and add it again with the year"
                                            if rec.get("siteAdded") else
                                            "Several films share this title; add a year in Reminders to look it up"))
            print(f"{i:3}/{len(films)} ?? {title} (no year)")
            results.append(rec)
            continue
        nodes = search(title)
        # JustWatch blocking or down: stop early instead of retrying every film for hours.
        # Nothing is written, so the current page stays as it is.
        misses_in_a_row = misses_in_a_row + 1 if nodes is None else 0
        if misses_in_a_row >= 5:
            sys.exit("JustWatch isn't answering (5 lookups failed in a row). Nothing was changed; try again later.")
        m = best_match(nodes or [], title, year)
        if not m and ":" in title:  # retry with the part before a colon
            m = best_match(search(title.split(":")[0]) or [], title, year)
        rec.update(matched=bool(m), lookupFailed=nodes is None)
        if m:
            c = m["content"]
            rec["justwatch"] = "https://www.justwatch.com" + c["fullPath"]
            rec["runtime"] = c.get("runtime") or None
            rec["releaseDate"] = c.get("originalReleaseDate")
            rec["genres"] = [g["translation"] for g in c.get("genres") or []]
            rec.update(FIXES.get((title, year), {}))
            if c.get("posterUrl"):
                rec["poster"] = "https://images.justwatch.com" + c["posterUrl"].replace("{profile}", "s166").replace("{format}", "webp")
            rec["offers"] = summarize(m["offers"])
        print(f"{i:3}/{len(films)} {'OK ' if m else '-- '} {title} ({year})")
        results.append(rec)
        time.sleep(0.4)
    try:
        prev = json.load(open("data.json", encoding="utf-8"))
        track_changes(prev.get("films", []), results, datetime.now().date())
    except (OSError, ValueError):
        pass
    payload = {"region": "US", "source": "JustWatch",
               "checked": datetime.now(timezone.utc).isoformat(timespec="minutes"), "films": results}
    json.dump(payload, open("data.json", "w"), indent=1)
    # Embed the data in watchlist.html (the unlocked page; run lock_site.mjs to make index.html)
    html = open("watchlist.html", encoding="utf-8").read()
    start, end = "/*DATA-START*/", "/*DATA-END*/"
    i, j = html.index(start) + len(start), html.index(end)
    blob = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    open("watchlist.html", "w", encoding="utf-8").write(html[:i] + "window.WATCHLIST = " + blob + ";" + html[j:])


if __name__ == "__main__":
    main()
