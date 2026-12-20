// UI audit: every route at five widths (+ a reduced-motion pass). Checks errors, sideways overflow,
// overlapping controls, accessible names, tap targets, text contrast, keyboard focus rings, layout shift,
// dead buttons (never ones marked data-cost / data-audit=skip), and the palette/sheet/drawer flows.
//
// usage (from the repo root, with the server running):
//   node scripts/ui_audit.mjs http://127.0.0.1:8000 [--routes=home,ledger] [--vp=1440,390] [--shots] [--no-click] [--no-rm]
// needs playwright-core (a frontend dev dependency) and a local Chrome or Chromium
// (CHROME_PATH=... to point at one). Screenshots and the JSON report go to $AUDIT_OUT (default ./ui-audit).
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "..", "frontend", "package.json"));
const { chromium } = require("playwright-core");
const CHROME =
  process.env.CHROME_PATH ||
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].find((p) => fs.existsSync(p));

const args = process.argv.slice(2);
const BASE = args.find((a) => !a.startsWith("--")) || "http://127.0.0.1:8000";
const opt = (k, d) => {
  const a = args.find((x) => x.startsWith(`--${k}=`));
  return a ? a.split("=")[1] : d;
};
const flag = (k) => args.includes(`--${k}`);
const OUT = process.env.AUDIT_OUT || path.join(process.cwd(), "ui-audit");
fs.mkdirSync(OUT, { recursive: true });

const ROUTES = {
  home: "/",
  library: "/library",
  ledger: "/scoreboard",
  forward: "/forward",
  speed: "/speed",
  system: "/system",
  approved: "/trial/90a092a84a11",
  claim: "/trial/836524580d7d",
  safety: "/trial/4285ac72fcec",
  notfound: "/no-such-page",
};
const VPS = { 1440: [1440, 900], 1024: [1024, 768], 768: [768, 1024], 390: [390, 844], 320: [320, 640] };
const routes = opt("routes", Object.keys(ROUTES).join(",")).split(",");
const vps = opt("vp", "1440,1024,768,390,320").split(",");
const SKIP_TEXT = /doctor|enrol|race|put .* on trial|run (it|a|live)|start|save pdf|print/i;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const failures = [];
const notes = [];
const fail = (where, what) => failures.push(`${where}: ${what}`);

async function settle(page, ms = 1400) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}

// ------------------------------------------------------------------ in-page checks
const CHECKS = () => {
  const W = document.documentElement.clientWidth;
  const out = { overflow: [], overlap: [], names: [], small: [], contrast: [], sw: document.documentElement.scrollWidth, W };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };
  const inScroller = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const o = getComputedStyle(a).overflowX;
      if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true;
    }
    return false;
  };
  const tag = (el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).trim().split(/\s+/).slice(0, 2).join(".")}`;
  // 1. overflow
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width && r.right > W + 1 && !inScroller(el) && getComputedStyle(el).position !== "fixed") out.overflow.push(`${tag(el)} +${Math.round(r.right - W)}`);
    if (out.overflow.length > 6) break;
  }
  // 2. overlaps between interactive elements
  const sel = 'a[href], button, input, select, textarea, [role="button"], [role="tab"], [role="radio"], [role="option"]';
  const ctrls = [...document.querySelectorAll(sel)].filter((el) => visible(el) && !el.closest(".tip, .uipop, .pal-root, .drawer-root, .sr-only, [aria-hidden=true]"));
  const rects = ctrls.map((el) => el.getBoundingClientRect());
  for (let i = 0; i < ctrls.length; i++) {
    for (let j = i + 1; j < ctrls.length; j++) {
      const a = rects[i], b = rects[j];
      const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ix > 2 && iy > 2 && !ctrls[i].contains(ctrls[j]) && !ctrls[j].contains(ctrls[i])) {
        const oa = Number(getComputedStyle(ctrls[i]).opacity), ob = Number(getComputedStyle(ctrls[j]).opacity);
        if (oa > 0.05 && ob > 0.05) out.overlap.push(`${tag(ctrls[i])} × ${tag(ctrls[j])}`);
      }
      if (out.overlap.length > 6) break;
    }
  }
  // 3. accessible names
  const nameOf = (el) => {
    const l = el.getAttribute("aria-label");
    if (l && l.trim()) return l;
    const lb = el.getAttribute("aria-labelledby");
    if (lb) return lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ").trim();
    if (el.labels && el.labels.length) return [...el.labels].map((x) => x.textContent).join(" ").trim();
    const t = (el.innerText || el.textContent || "").trim();
    if (t) return t;
    if (el.title) return el.title;
    const img = el.querySelector("img[alt], svg[aria-label]");
    return img ? img.getAttribute("alt") || img.getAttribute("aria-label") : "";
  };
  for (const el of ctrls) if (!nameOf(el)) out.names.push(tag(el));
  // 4. tap targets (phones): at least 24 px, inline links in running text excepted
  if (W <= 430) {
    for (const el of ctrls) {
      const r = el.getBoundingClientRect();
      const inline = el.tagName === "A" && el.closest("p, li, dd, td") && getComputedStyle(el).display === "inline";
      // a field inside its own framed label: the label is the target
      const framed = el.tagName === "INPUT" && el.closest("label") && el.closest("label").getBoundingClientRect().height >= 24;
      if (!inline && !framed && (r.width < 24 || r.height < 24)) out.small.push(`${tag(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
  }
  // 5. contrast (text against its effective background)
  const parse = (c) => {
    const m = c && c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  // the page's ground under every translucent layer (theme.css --ink), and the dossier's paper
  const INK = { r: 10, g: 9, b: 19, a: 1 };
  const PAPER = { r: 246, g: 242, b: 234, a: 1 };
  // every background the text could sit on: a gradient fans out into one candidate per colour stop, so text
  // on a gradient (a lit button, a glass card) is scored against its worst stop instead of being skipped
  const bgOf = (el) => {
    const stack = [];
    let unknown = false;
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      const img = cs.backgroundImage;
      const c = parse(cs.backgroundColor);
      if (img && img !== "none" && !img.startsWith("url(")) {
        const stops = (img.match(/rgba?\([^)]+\)/g) || []).map(parse).filter(Boolean);
        if (!stops.length) {
          unknown = true;
          break;
        }
        stack.push({ stops, under: c && c.a > 0 ? c : null });
        if (stops.every((st) => st.a >= 1) || (c && c.a >= 1)) break;
        continue;
      }
      if (c && c.a > 0) {
        stack.push({ c });
        if (c.a >= 1) break;
      }
      // a .paper sheet whose paper is painted by a pseudo-element: the text sits on paper
      if (e.classList && e.classList.contains("paper")) {
        stack.push({ c: PAPER });
        break;
      }
    }
    let cands = [el.closest(".paper") ? PAPER : INK];
    for (let i = stack.length - 1; i >= 0; i--) {
      const lv = stack[i];
      if (lv.c) cands = cands.map((b) => blend(lv.c, b));
      else {
        const next = [];
        for (const b of cands) {
          const b2 = lv.under ? blend(lv.under, b) : b;
          for (const st of lv.stops) next.push(blend(st, b2));
        }
        cands = next.length > 24 ? next.filter((_, k) => k % Math.ceil(next.length / 24) === 0) : next;
      }
    }
    return { cands, unknown };
  };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    if (!n.textContent.trim()) continue;
    const el = n.parentElement;
    if (!el || seen.has(el) || !visible(el)) continue;
    seen.add(el);
    if (el.closest(".tip, .uipop, .pal-root, .drawer-root, .sr-only, [aria-hidden=true], svg, .stamp, .ink-stamp, button:disabled, .hx-plot")) continue;
    const cs = getComputedStyle(el);
    if (Number(cs.opacity) < 0.95) continue;
    // gradient-filled text has no single colour to score
    if (cs.backgroundClip === "text" || cs.webkitBackgroundClip === "text") continue;
    const fg0 = parse(cs.color);
    if (!fg0 || fg0.a === 0) continue;
    const { cands, unknown } = bgOf(el);
    if (unknown) continue;
    let ratio = Infinity;
    for (const bg of cands) {
      const fg = blend(fg0, bg);
      const L1 = lum(fg), L2 = lum(bg);
      ratio = Math.min(ratio, (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05));
    }
    const size = parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) out.contrast.push(`${tag(el)} "${n.textContent.trim().slice(0, 28)}" ${ratio.toFixed(2)}`);
    if (out.contrast.length > 12) break;
  }
  return out;
};

async function focusCheck(page) {
  const bad = [];
  await page.evaluate(() => document.activeElement?.blur?.());
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      let ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== "none");
      // a field whose frame shows the focus (label.srch:focus-within) counts
      if (!ring && el.parentElement) {
        const ps = getComputedStyle(el.parentElement);
        ring = (ps.boxShadow && ps.boxShadow !== "none") || (ps.outlineStyle !== "none" && parseFloat(ps.outlineWidth) > 0);
      }
      return { ring, t: `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}` };
    });
    if (r && !r.ring) bad.push(r.t);
  }
  return [...new Set(bad)].slice(0, 6);
}

async function deadButtons(page, where) {
  const count = await page.evaluate(() => {
    const els = [...document.querySelectorAll("button")].filter((b) => {
      const r = b.getBoundingClientRect();
      const chosen = b.getAttribute("aria-checked") === "true" || b.getAttribute("aria-selected") === "true";
      return r.width && r.height && !b.disabled && !chosen && !b.closest("[data-cost], [data-audit=skip], .pal-root, .drawer-root, .uipop, .tip");
    });
    els.forEach((b, i) => b.setAttribute("data-audit-i", String(i)));
    return els.length;
  });
  const dead = [];
  const limit = Math.min(count, 45);
  for (let i = 0; i < limit; i++) {
    const h = await page.$(`[data-audit-i="${i}"]`);
    if (!h) continue;
    const text = ((await h.evaluate((b) => b.getAttribute("aria-label") || b.innerText || b.title || "")) || "").trim().slice(0, 40);
    if (SKIP_TEXT.test(text) || (await h.evaluate((b) => !!b.closest("[data-cost]")))) continue;
    const before = await page.evaluate(() => ({ u: location.href, n: [...document.body.innerHTML].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7), f: document.activeElement?.outerHTML?.slice(0, 80), o: document.querySelectorAll(".uipop, .pop, .pal, .drawer, .kbsheet, .tip").length, x: document.querySelectorAll("[aria-expanded=true], [aria-pressed=true], [aria-checked=true], [aria-selected=true]").length }));
    try {
      await h.scrollIntoViewIfNeeded({ timeout: 1000 });
      await h.click({ timeout: 1500 });
    } catch {
      continue;
    }
    await page.waitForTimeout(380);
    // a click must never freeze the page (a render loop would): the page has to answer within 3 s
    const alive = await Promise.race([page.evaluate(() => 1).then(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]);
    if (!alive) {
      fail(where, `page froze after clicking "${text}"`);
      return;
    }
    const after = await page.evaluate(() => ({ u: location.href, n: [...document.body.innerHTML].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7), f: document.activeElement?.outerHTML?.slice(0, 80), o: document.querySelectorAll(".uipop, .pop, .pal, .drawer, .kbsheet, .tip").length, x: document.querySelectorAll("[aria-expanded=true], [aria-pressed=true], [aria-checked=true], [aria-selected=true]").length }));
    const changed = before.u !== after.u || before.n !== after.n || before.o !== after.o || before.x !== after.x;
    if (!changed) dead.push(text || `button #${i}`);
    // put things back: close layers, return to the page
    await page.keyboard.press("Escape").catch(() => {});
    if (after.u !== before.u) {
      await page.goto(before.u, { waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        const els = [...document.querySelectorAll("button")].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width && r.height && !b.disabled && !b.closest("[data-cost], [data-audit=skip], .pal-root, .drawer-root, .uipop, .tip");
        });
        els.forEach((b, j) => b.setAttribute("data-audit-i", String(j)));
      });
    }
  }
  if (dead.length) fail(where, `dead buttons: ${dead.join(" | ")}`);
}

async function overlayFlows(page, where) {
  // ⌘K / Ctrl+K opens the palette, Esc closes it
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  await page.waitForTimeout(300);
  if (!(await page.$(".pal"))) fail(where, "⌘K did not open the palette");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  if (await page.$(".pal")) fail(where, "Esc did not close the palette");
  await page.keyboard.press("?");
  await page.waitForTimeout(300);
  if (!(await page.$(".kbsheet"))) fail(where, "? did not open the shortcut sheet");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
}

async function listFlows(page, where) {
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("j");
  await page.waitForTimeout(250);
  const sel1 = await page.$("[data-selected]");
  if (!sel1) {
    fail(where, "j did not select a row");
    return;
  }
  await page.keyboard.press("j");
  await page.waitForTimeout(200);
  await page.keyboard.press(" ");
  await page.waitForTimeout(500);
  if (!(await page.$(".drawer"))) fail(where, "Space did not open the peek drawer");
  else {
    await page.keyboard.press("j");
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(900);
    const lingering = await page.evaluate(() => {
      const d = document.querySelector(".drawer-root");
      return !!d && getComputedStyle(d).pointerEvents !== "none";
    });
    if (lingering) fail(where, "Esc did not close the drawer");
  }
}

for (const name of routes) {
  const path = ROUTES[name];
  if (!path) continue;
  for (const vp of vps) {
    for (const rm of flag("no-rm") || vp !== "1440" ? [false] : [false, true]) {
      const [w, h] = VPS[vp];
      const where = `${name}@${vp}${rm ? "/rm" : ""}`;
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: rm ? "reduce" : "no-preference", deviceScaleFactor: 1 });
      await ctx.addInitScript(() => {
        window.__cls = 0;
        try {
          new PerformanceObserver((l) => {
            for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
          }).observe({ type: "layout-shift", buffered: true });
        } catch {}
      });
      const page = await ctx.newPage();
      const errs = [];
      page.on("pageerror", (e) => errs.push(String(e).slice(0, 160)));
      page.on("console", (m) => m.type() === "error" && !/favicon|Failed to load resource: the server responded with a status of 404/.test(m.text()) && errs.push(m.text().slice(0, 160)));
      const resp = await page.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => ({ status: () => String(e).slice(0, 60) }));
      await settle(page);
      const status = typeof resp?.status === "function" ? resp.status() : "?";
      if (name !== "notfound" && status !== 200) fail(where, `HTTP ${status}`);
      const r = await page.evaluate(CHECKS);
      const cls = await page.evaluate(() => window.__cls);
      if (r.sw > r.W + 1) fail(where, `page is ${r.sw - r.W}px too wide`);
      if (r.overflow.length) fail(where, `overflow: ${r.overflow.slice(0, 4).join(", ")}`);
      if (r.overlap.length) fail(where, `overlapping controls: ${r.overlap.slice(0, 4).join(" ; ")}`);
      if (r.names.length) fail(where, `unnamed controls: ${r.names.slice(0, 5).join(", ")}`);
      if (r.small.length) fail(where, `tap targets under 24px: ${r.small.slice(0, 5).join(", ")} (${r.small.length})`);
      if (r.contrast.length) fail(where, `low contrast: ${r.contrast.slice(0, 5).join(" ; ")}${r.contrast.length > 5 ? ` (+${r.contrast.length - 5})` : ""}`);
      if (cls > 0.05) fail(where, `layout shift CLS ${cls.toFixed(3)}`);
      if (flag("shots")) await page.screenshot({ path: `${OUT}/${name}-${vp}${rm ? "-rm" : ""}.png`, fullPage: true });
      if (vp === "1440" && !rm) {
        const nofocus = await focusCheck(page);
        if (nofocus.length) fail(where, `no visible focus ring: ${nofocus.join(", ")}`);
        await page.goto(BASE + path, { waitUntil: "networkidle" }).catch(() => {});
        await page.waitForTimeout(800);
        await overlayFlows(page, where);
        if (["ledger", "library", "forward"].includes(name)) await listFlows(page, where);
        if (!flag("no-click")) {
          await page.goto(BASE + path, { waitUntil: "networkidle" }).catch(() => {});
          await page.waitForTimeout(800);
          await deadButtons(page, where);
        }
      }
      if (errs.length) fail(where, `console/page errors: ${[...new Set(errs)].slice(0, 3).join(" | ")}`);
      notes.push(`${where} ok-checked (cls ${cls.toFixed(3)})`);
      await ctx.close();
    }
  }
}
await browser.close();
const out = opt("json", `${OUT}/last.json`);
fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), base: BASE, failures, notes }, null, 1));
if (failures.length) {
  console.log(`AUDIT: ${failures.length} failure(s)`);
  for (const f of failures) console.log(" - " + f);
} else console.log(`AUDIT: all clear (${notes.length} route×viewport passes)`);
