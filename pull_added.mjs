// Reads the films added on the site from the synced (encrypted) watch-list data in Supabase
// and writes them to site-added.csv, which fetch_availability.py looks up with everything else.
//
// Run by refresh.sh with WATCHLIST_PASSWORD set (from Keychain). The key is derived the same
// way the site does it: PBKDF2 of the password with the salt in the current index.html.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pbkdf2Sync, createDecipheriv } from "node:crypto";

const password = process.env.WATCHLIST_PASSWORD;
if (!password) { console.error("pull_added: no password given; skipping."); process.exit(0); }
if (!existsSync("sync-config.json") || !existsSync("index.html")) { console.log("pull_added: sync not set up; skipping."); process.exit(0); }

const cfg = JSON.parse(readFileSync("sync-config.json", "utf8"));
const page = readFileSync("index.html", "utf8");
const salt = Buffer.from(page.match(/\bSALT = "([^"]+)"/)[1], "base64");
const key = pbkdf2Sync(password, salt, 600000, 32, "sha256");

let rows;
try {
  const res = await fetch(`${cfg.url.replace(/\/$/, "")}/rest/v1/watch_state?id=eq.watched&select=data`, { headers: { apikey: cfg.key } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  rows = await res.json();
} catch (e) {
  console.error(`pull_added: couldn't reach the sync database (${e.message}); keeping the last site-added.csv.`);
  process.exit(0);
}
if (!rows[0]?.data) { console.log("pull_added: nothing synced yet."); process.exit(0); }

let marks;
try {
  const [iv, ct] = rows[0].data.split(".").map(s => Buffer.from(s, "base64"));
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(ct.subarray(-16));
  marks = JSON.parse(Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).toString("utf8"));
} catch {
  console.error("pull_added: couldn't unlock the synced data (password changed?); keeping the last site-added.csv.");
  process.exit(0);
}

const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
const added = Object.entries(marks)
  .filter(([k, m]) => k.startsWith("+") && m.add && !m.removed)
  .map(([k, m]) => [m.add.title, m.add.year ?? "", m.add.list, m.add.date ?? "", k]);
writeFileSync("site-added.csv", ["Name,Year,List,Added,Key", ...added.map(r => r.map(csvCell).join(","))].join("\n") + "\n");
console.log(`pull_added: ${added.length} film(s) added on the site.`);
