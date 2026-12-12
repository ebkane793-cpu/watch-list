// Encrypts watchlist.html with a password and writes index.html: a login screen
// that decrypts the page in the browser. Nothing readable is left in index.html.
//
// Run:  node lock_site.mjs        (asks for the password; it is never saved)
//       The weekly refresh (refresh.sh) passes it in WATCHLIST_PASSWORD from the Mac's Keychain.
//
// Encryption: AES-256-GCM, key from PBKDF2-SHA256 (600,000 rounds, random salt).
// Decryption uses the browser's built-in Web Crypto, so no libraries are needed.
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv } from "node:crypto";
import readline from "node:readline";

const ITERATIONS = 600000;

function askHidden(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, answer => { rl.close(); process.stdout.write("\n"); resolve(answer); });
  });
}

let password = process.env.WATCHLIST_PASSWORD; // set by refresh.sh (from Keychain) or tests
if (!password) {
  password = await askHidden("New site password: ");
  const again = await askHidden("Type it again: ");
  if (password !== again) { console.error("Passwords didn't match. Nothing was changed."); process.exit(1); }
  if (password.length < 8) { console.error("Use at least 8 characters. Nothing was changed."); process.exit(1); }
}

import { existsSync } from "node:fs";
let html = readFileSync("watchlist.html", "utf8");
// Watched-mark sync settings (Supabase URL + publishable key) live in sync-config.json,
// which stays off GitHub; they're sealed inside the encrypted page.
if (existsSync("sync-config.json")) {
  const cfg = JSON.parse(readFileSync("sync-config.json", "utf8"));
  html = html.replace("/*SYNC-CONFIG*/null", "/*SYNC-CONFIG*/" + JSON.stringify({ url: cfg.url, key: cfg.key }));
  console.log("Watched-mark sync: on");
} else console.log("Watched-mark sync: off (no sync-config.json) — marks stay on each device");
// Keep the previous salt when the password hasn't changed. The derived key then stays the
// same, so "Remember me" logins and the encrypted watched-mark sync keep working after an
// update. (A fresh random IV is still used every time, which is what AES-GCM needs.)
function previousSalt() {
  if (!existsSync("index.html")) return null;
  const old = readFileSync("index.html", "utf8");
  const get = n => old.match(new RegExp(`\\b${n} = "([^"]+)"`))?.[1];
  const [s, i, d] = ["SALT", "IV", "DATA"].map(get);
  if (!s || !i || !d) return null;
  try {
    const salt = Buffer.from(s, "base64"), raw = Buffer.from(d, "base64");
    const k = pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");
    const dc = createDecipheriv("aes-256-gcm", k, Buffer.from(i, "base64"));
    dc.setAuthTag(raw.subarray(-16));
    dc.update(raw.subarray(0, -16)); dc.final(); // throws if the password doesn't match
    return salt;
  } catch { return null; }
}
const kept = previousSalt();
if (!kept && process.env.WATCHLIST_REQUIRE_SAME) {
  console.error("The saved password doesn't match the current site password. Nothing was changed.");
  process.exit(1);
}
const salt = kept || randomBytes(16), iv = randomBytes(12);
console.log(kept ? "Same password as before: saved logins and sync keep working." : "New password: devices will ask for it once.");
const key = pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");
const cipher = createCipheriv("aes-256-gcm", key, iv);
const data = Buffer.concat([cipher.update(html, "utf8"), cipher.final(), cipher.getAuthTag()]); // tag last, as Web Crypto expects
const b64 = b => b.toString("base64");

const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Watch List Video</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icons/favicon-32.png" sizes="32x32">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<meta name="theme-color" content="#0b2a6f">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Watch List">
<style>
  :root { --navy: #0b2a6f; --navy-deep: #061a47; --yellow: #ffd31a; --red: #c8102e; --sign: "Arial Black", "Helvetica Neue", Impact, sans-serif; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px;
    font: 15px/1.4 Verdana, Tahoma, "Segoe UI", sans-serif; color: #111;
    background-color: var(--navy-deep);
    background-image:
      radial-gradient(circle at 25% 25%, rgba(255,211,26,.12) 2px, transparent 3px),
      radial-gradient(circle at 75% 75%, rgba(200,16,46,.14) 2px, transparent 3px);
    background-size: 32px 32px;
  }
  .card {
    width: min(400px, 100%); background: var(--navy); border: 4px solid var(--yellow);
    box-shadow: 8px 8px 0 var(--red); padding: 32px 24px; display: flex; flex-direction: column; gap: 16px;
  }
  .marquee {
    align-self: flex-start; background: var(--yellow); color: var(--navy); font-family: var(--sign);
    font-size: 28px; line-height: 1; padding: 12px 16px; border: 3px solid var(--navy-deep);
    transform: skew(-6deg); box-shadow: 4px 4px 0 var(--red); text-transform: uppercase;
  }
  .marquee span { display: inline-block; transform: skew(6deg); }
  h1 { margin: 8px 0 0; color: #fff; font: bold 18px Verdana, Tahoma, sans-serif; }
  form { display: flex; flex-direction: column; gap: 16px; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  label { color: var(--yellow); font-family: var(--sign); font-size: 12px; text-transform: uppercase; letter-spacing: .5px; }
  input[type=password] {
    font: 16px Verdana, Tahoma, sans-serif; min-height: 44px; padding: 8px; border: 2px inset #8a92a3; border-radius: 0; width: 100%;
  }
  input[aria-invalid=true] { border: 3px solid var(--red); }
  .remember { display: flex; align-items: center; gap: 8px; min-height: 44px; color: #fff; font: 15px Verdana, Tahoma, sans-serif; text-transform: none; letter-spacing: 0; cursor: pointer; }
  .remember input { width: 20px; height: 20px; accent-color: var(--yellow); }
  button {
    min-height: 44px; cursor: pointer; font-family: var(--sign); font-size: 15px; text-transform: uppercase;
    background: var(--yellow); color: var(--navy); border: 3px solid var(--navy-deep); border-radius: 0; box-shadow: 4px 4px 0 var(--red);
  }
  button:disabled { opacity: .7; cursor: wait; }
  .card[hidden] { display: none; }
  input:focus-visible, button:focus-visible { outline: 3px solid var(--red); outline-offset: 2px; }
  .error { margin: 0; min-height: 1.4em; color: #fff; background: var(--red); padding: 0 8px; font-weight: bold; }
  .error:empty { background: none; padding: 0; }
  .hint { margin: 0; color: #c9d1e2; font-size: 13px; }
</style>
</head>
<body>
<main class="card">
  <div class="marquee"><span>Watch List Video</span></div>
  <h1>Members only</h1>
  <form id="login">
    <div class="field">
      <label for="pw">Password</label>
      <input id="pw" type="password" autocomplete="current-password" required autofocus aria-describedby="err">
    </div>
    <label class="remember"><input type="checkbox" id="remember"> Remember me on this device</label>
    <button type="submit" id="go">Unlock</button>
    <p class="error" id="err" role="alert"></p>
  </form>
  <p class="hint">Leave "Remember me" off on shared computers.</p>
</main>
<script>
// Offline support + home-screen app (only on the real https site)
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
(() => {
  const SALT = "${b64(salt)}", IV = "${b64(iv)}", ITER = ${ITERATIONS};
  const DATA = "${b64(data)}";
  const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const store = { get() { try { return JSON.parse(localStorage.getItem("watchlist-key")); } catch { return null; } },
                  set(v) { try { localStorage.setItem("watchlist-key", JSON.stringify(v)); } catch {} },
                  clear() { try { localStorage.removeItem("watchlist-key"); } catch {} } };

  async function deriveKey(pw) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: bytes(SALT), iterations: ITER, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
  }
  async function open(key) {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(IV) }, key, bytes(DATA));
    const html = new TextDecoder().decode(plain);
    // Hand the key to the unlocked page for this tab only, so it can encrypt watched-mark sync
    try { sessionStorage.setItem("watchlist-session-key", btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", key))))); } catch {}
    // Swap pages only once the login page has finished loading. If this runs while the
    // browser is still reading the page, it ignores document.open() and appends instead.
    await loaded;
    await new Promise(r => setTimeout(r, 0));
    document.open(); document.write(html); document.close();
  }

  // Remembered on this device? Only valid for this exact lock (same salt).
  const loaded = new Promise(r => document.readyState === "complete" ? r() : addEventListener("load", r, { once: true }));
  const saved = store.get();
  if (saved && saved.salt === SALT) {
    document.querySelector(".card").hidden = true; // don't flash the form while unlocking
    crypto.subtle.importKey("raw", bytes(saved.key), "AES-GCM", true, ["decrypt"]).then(open)
      .catch(() => { store.clear(); document.querySelector(".card").hidden = false; });
  } else if (saved) store.clear();

  const form = document.getElementById("login"), pw = document.getElementById("pw"),
        err = document.getElementById("err"), go = document.getElementById("go");
  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (!window.crypto?.subtle) {
      err.textContent = "This browser can't unlock the page here. Open it from the https:// link instead.";
      return;
    }
    err.textContent = ""; pw.removeAttribute("aria-invalid"); go.disabled = true; go.textContent = "Checking…";
    try {
      const key = await deriveKey(pw.value);
      if (document.getElementById("remember").checked) {
        const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
        store.set({ salt: SALT, key: btoa(String.fromCharCode(...raw)) });
      }
      await open(key);
    } catch {
      store.clear();
      err.textContent = "That password didn't work. Try again.";
      pw.setAttribute("aria-invalid", "true"); pw.select();
      go.disabled = false; go.textContent = "Unlock";
    }
  });
})();
</script>
</body>
</html>
`;
writeFileSync("index.html", page);
console.log(`Locked: index.html written (${(page.length / 1024).toFixed(0)} KB). Publish it with: git add index.html && git commit -m "Update" && git push`);
