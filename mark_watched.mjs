// Marks films you've logged on Letterboxd as watched on the site (run by refresh.sh after the lookup).
// It edits the encrypted sync data: reads it, adds marks, encrypts it again and saves it.
// A film you've already marked or unmarked by hand on the site is left alone.
import { readFileSync, existsSync } from "node:fs";
import { pbkdf2Sync, createDecipheriv, createCipheriv, randomBytes } from "node:crypto";

const OWN = existsSync("letterboxd.json") ? JSON.parse(readFileSync("letterboxd.json", "utf8")).own : null;
if (!OWN) { console.log("mark_watched: no letterboxd.json; skipping."); process.exit(0); }
const password = process.env.WATCHLIST_PASSWORD;
const watchedCsv = `letterboxd-${OWN}-watched.csv`;
for (const f of ["sync-config.json", "index.html", "data.json", watchedCsv])
  if (!existsSync(f)) { console.log(`mark_watched: ${f} missing; skipping.`); process.exit(0); }
if (!password) { console.log("mark_watched: no password given; skipping."); process.exit(0); }

const norm = s => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
const slug = u => (u || "").match(/\/film\/([^/]+)\//)?.[1];

// Tiny CSV reader (handles quoted cells)
function readCsv(path) {
  const rows = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean)) {
    const cells = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { cells.push(cur); cur = ""; } else cur += ch;
    }
    cells.push(cur); rows.push(cells);
  }
  const [head, ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const watched = readCsv(watchedCsv);
const bySlug = new Set(watched.map(w => slug(w["Letterboxd URI"])).filter(Boolean));
const byTitle = watched.map(w => [norm(w.Name), Number(w.Year) || null]);
const films = JSON.parse(readFileSync("data.json", "utf8")).films;
const isLogged = f => (slug(f.letterboxd) && bySlug.has(slug(f.letterboxd))) ||
  byTitle.some(([t, y]) => t === norm(f.title) && (!y || !f.year || Math.abs(y - f.year) <= 1));
const logged = films.filter(isLogged);

const cfg = JSON.parse(readFileSync("sync-config.json", "utf8"));
const salt = Buffer.from(readFileSync("index.html", "utf8").match(/\bSALT = "([^"]+)"/)[1], "base64");
const key = pbkdf2Sync(password, salt, 600000, 32, "sha256");
const endpoint = `${cfg.url.replace(/\/$/, "")}/rest/v1/watch_state`;
const headers = { apikey: cfg.key, "Content-Type": "application/json" };

let marks = {};
try {
  const res = await fetch(`${endpoint}?id=eq.watched&select=data`, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  if (rows[0]?.data) {
    const [iv, ct] = rows[0].data.split(".").map(s => Buffer.from(s, "base64"));
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(ct.subarray(-16));
    marks = JSON.parse(Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).toString("utf8"));
  }
} catch (e) {
  // Can't read it (offline, or still encrypted under an older lock): don't risk overwriting anything
  console.log(`mark_watched: couldn't read the sync data (${e.message || "can't unlock"}); skipping this week.`);
  process.exit(0);
}

const added = [];
for (const f of logged) {
  const id = `${f.title}|${f.year ?? ""}`;
  if (marks[id]) continue; // already marked, or moved back to the watch list by hand
  marks[id] = { w: true, t: Date.now(), src: "letterboxd" };
  added.push(f.title);
}
if (!added.length) { console.log(`mark_watched: nothing new (${logged.length} logged films on the page).`); process.exit(0); }

const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
const ct = Buffer.concat([c.update(JSON.stringify(marks), "utf8"), c.final(), c.getAuthTag()]);
const res = await fetch(endpoint, {
  method: "POST", headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
  body: JSON.stringify({ id: "watched", data: iv.toString("base64") + "." + ct.toString("base64"), updated_at: new Date().toISOString() }),
});
console.log(res.ok ? `mark_watched: marked ${added.length} watched from Letterboxd: ${added.join(", ")}`
                   : `mark_watched: couldn't save (HTTP ${res.status}).`);
