// Keeps the private files the refresh needs (your lists, the unlocked page, sync settings)
// in state.enc, encrypted with the site password, so the cloud refresh can use them from the
// public repo without anyone else being able to read them.
//
//   WATCHLIST_PASSWORD=... node state.mjs pack     local files -> state.enc
//   WATCHLIST_PASSWORD=... node state.mjs unpack   state.enc -> local files
//
// unpack never overwrites a local file you've changed since the last pack/unpack: it stops
// and names the file instead. .state-hashes.json (local only) records what was last synced.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { pbkdf2Sync, randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";

const mode = process.argv[2];
const password = process.env.WATCHLIST_PASSWORD;
if (!["pack", "unpack"].includes(mode) || !password) {
  console.error("Usage: WATCHLIST_PASSWORD=... node state.mjs pack|unpack"); process.exit(2);
}
const ITERATIONS = 600000;
const HASHES = ".state-hashes.json";
const PRIVATE = name =>
  ["data.json", "watchlist.html", "letterboxd.json", "letterboxd-first-seen.json",
   "reminders-movie-lists.csv", "site-added.csv", "sync-config.json"].includes(name) ||
  /^watchlist-.*\.csv$/.test(name) || /^letterboxd-.*-(watchlist|watched)\.csv$/.test(name);
const sha = buf => createHash("sha256").update(buf).digest("hex");
const b64 = b => b.toString("base64");
const recorded = existsSync(HASHES) ? JSON.parse(readFileSync(HASHES, "utf8")) : {};

// The key comes from the password and the page's salt, exactly as the page itself does it.
function pageKey() {
  const page = readFileSync("index.html", "utf8");
  const get = n => page.match(new RegExp(`\\b${n} = "([^"]+)"`))?.[1];
  const salt = Buffer.from(get("SALT"), "base64"), raw = Buffer.from(get("DATA"), "base64");
  const key = pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");
  try {
    const dc = createDecipheriv("aes-256-gcm", key, Buffer.from(get("IV"), "base64"));
    dc.setAuthTag(raw.subarray(-16)); dc.update(raw.subarray(0, -16)); dc.final();
  } catch { console.error("state: the password doesn't match the site password. Nothing was changed."); process.exit(1); }
  return { key, salt };
}

if (mode === "pack") {
  const { key, salt } = pageKey();
  const files = {}, hashes = {};
  for (const name of readdirSync(".").filter(PRIVATE).sort()) {
    const buf = readFileSync(name); files[name] = b64(buf); hashes[name] = sha(buf);
  }
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(JSON.stringify({ files }), "utf8"), c.final(), c.getAuthTag()]);
  writeFileSync("state.enc", JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), data: b64(data) }) + "\n");
  writeFileSync(HASHES, JSON.stringify(hashes, null, 1));
  console.log(`state: packed ${Object.keys(files).length} private files into state.enc.`);
} else {
  const s = JSON.parse(readFileSync("state.enc", "utf8"));
  const key = pbkdf2Sync(password, Buffer.from(s.salt, "base64"), ITERATIONS, 32, "sha256");
  const raw = Buffer.from(s.data, "base64");
  let files;
  try {
    const dc = createDecipheriv("aes-256-gcm", key, Buffer.from(s.iv, "base64"));
    dc.setAuthTag(raw.subarray(-16));
    files = JSON.parse(Buffer.concat([dc.update(raw.subarray(0, -16)), dc.final()]).toString("utf8")).files;
  } catch { console.error("state: couldn't unlock state.enc (wrong password?). Nothing was changed."); process.exit(1); }
  // Refuse to overwrite local edits that were never packed
  const blocked = Object.entries(files).filter(([name, content]) => {
    if (!existsSync(name)) return false;
    const local = sha(readFileSync(name));
    return local !== sha(Buffer.from(content, "base64")) && local !== recorded[name];
  }).map(([name]) => name);
  if (blocked.length) {
    console.error(`state: these local files have changes that aren't in state.enc, so nothing was changed: ${blocked.join(", ")}`);
    process.exit(1);
  }
  const hashes = {};
  for (const [name, content] of Object.entries(files)) {
    const buf = Buffer.from(content, "base64"); writeFileSync(name, buf); hashes[name] = sha(buf);
  }
  writeFileSync(HASHES, JSON.stringify(hashes, null, 1));
  console.log(`state: unpacked ${Object.keys(files).length} private files.`);
}
