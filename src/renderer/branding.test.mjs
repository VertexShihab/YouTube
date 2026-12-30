// Node tests for the RVX Theme settings (branding.js, splash-anim.js,
// splash-data.js and the Theme settings page markup in yt-settings.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
globalThis.document = {
  documentElement: {
    dataset: {},
    classList: { add: () => {}, remove: () => {}, contains: () => false },
    style: { setProperty: () => {}, removeProperty: () => {} },
    setAttribute: () => {},
    removeAttribute: () => {},
  },
  body: { classList: { toggle: () => {}, contains: () => false } },
};

const branding = await import("./branding.js");
const anim = await import("./splash-anim.js");
const data = await import("./splash-data.js");
const settings = await import("./yt-settings.js");

const here = path.dirname(fileURLToPath(import.meta.url));

test("branding defaults: Revancify Red icon + its AVD splash", () => {
  const d = branding.getBranding();
  assert.equal(d.icon, "revancify_red");
  assert.equal(d.nameId, "youtube");
  assert.equal(d.header, true);
  assert.equal(d.systemSplash, true);
  assert.equal(d.splashSize, 100);
  assert.equal(branding.appName(d), "YouTube");
});

test("sanitizeBranding drops junk, clamps size and trims custom names", () => {
  const s = branding.sanitizeBranding({
    icon: "not-an-icon",
    nameId: "nope",
    customName: "  My\u0000 Tube  ",
    header: false,
    systemSplash: false,
    splashSize: 9999,
    darkBg: "red",
    lightBg: "#AABBCC",
  });
  assert.equal(s.icon, "revancify_red");
  assert.equal(s.nameId, "youtube");
  assert.equal(s.customName, "My Tube");
  assert.equal(s.header, false);
  assert.equal(s.systemSplash, false);
  assert.equal(s.splashSize, 200);
  assert.equal(s.darkBg, "");
  assert.equal(s.lightBg, "#aabbcc");
  assert.equal(branding.sanitizeBranding({ splashSize: 1 }).splashSize, 25);
  assert.equal(branding.sanitizeBranding({ splashSize: "abc" }).splashSize, 100);
  assert.equal(branding.sanitizeBranding(null).icon, "revancify_red");
});

test("appName: presets and custom fallback", () => {
  assert.equal(branding.appName({ nameId: "revanced_extended" }), "ReVanced Extended");
  assert.equal(branding.appName({ nameId: "rvx" }), "RVX");
  assert.equal(branding.appName({ nameId: "youtube_rvx" }), "YouTube RVX");
  assert.equal(branding.appName({ nameId: "custom", customName: "MyTube" }), "MyTube");
  assert.equal(branding.appName({ nameId: "custom", customName: "   " }), "YouTube");
});

test("header wordmark exists only for RVX wordmark icons, dark/light variants", () => {
  assert.equal(branding.appHeaderSrc("mmt", "dark"), "assets/branding/headers/mmt-dark.png");
  assert.equal(branding.appHeaderSrc("mmt", "light"), "assets/branding/headers/mmt-light.png");
  assert.equal(branding.appHeaderSrc("original", "dark"), "");
  assert.equal(branding.appHeaderSrc("youtube", "dark"), "");
  assert.equal(branding.HEADER_ICON_IDS.length, 21);
});

test("icon list matches the RVX picker (23 entries, Stock first)", () => {
  assert.equal(branding.BRAND_ICONS.length, 23);
  assert.equal(branding.BRAND_ICONS[0].id, "original");
  assert.equal(branding.BRAND_ICONS[0].label, "Stock");
  assert.equal(branding.BRAND_ICONS.at(-1).id, "youtube_black");
  assert.ok(branding.BRAND_ICONS.some((i) => i.id === "squid_game" && i.label === "Squid Game"));
  assert.ok(branding.BRAND_ICONS.some((i) => i.id === "revancify_red" && i.label === "Revancify Red"));
});

test("every icon / header / static splash asset referenced exists on disk", () => {
  for (const ic of branding.BRAND_ICONS) {
    assert.ok(existsSync(path.join(here, "assets", "branding", "icons", ic.id + ".png")), "icon " + ic.id);
  }
  for (const id of branding.HEADER_ICON_IDS) {
    for (const v of ["dark", "light"]) {
      assert.ok(existsSync(path.join(here, "assets", "branding", "headers", `${id}-${v}.png`)), `header ${id} ${v}`);
    }
  }
  for (const id of branding.STATIC_SPLASH_ICONS) {
    assert.ok(existsSync(path.join(here, "assets", "branding", "splash", id + ".png")), "splash " + id);
  }
  for (const id of branding.AVD_SPLASH_ICONS) {
    assert.ok(data.SPLASH.icons[id], "avd splash data " + id);
  }
  assert.ok(data.SPLASH.icons.squid_game_light, "squid_game light variant");
  for (const id of [...branding.AVD_SPLASH_ICONS, ...branding.STATIC_SPLASH_ICONS]) {
    assert.ok(branding.BRAND_ICON_IDS.includes(id), "splash icon in picker: " + id);
  }
});

test("splash data: every animator targets a real node and morphs match structure", () => {
  for (const [icon, d] of Object.entries(data.SPLASH.icons)) {
    assert.ok(d.w > 0 && d.h > 0, icon + " viewport");
    const names = new Set();
    (function walk(nodes) {
      for (const n of nodes) {
        if (n.n) names.add(n.n);
        if (n.c) walk(n.c);
      }
    })(d.tree);
    assert.ok(d.anims.length > 0, icon + " anims");
    for (const a of d.anims) {
      const [target, prop, from, to, start, dur, interpId] = a;
      assert.ok(names.has(target), `${icon}: missing target ${target}`);
      assert.ok(Number.isFinite(start) && start >= 0, `${icon}: start`);
      assert.ok(Number.isFinite(dur) && dur >= 0, `${icon}: dur`);
      assert.ok(interpId === 0 || data.INTERPS[interpId] !== undefined, `${icon}: interp ${interpId}`);
      if (prop === "pathData") {
        const sig = (s) => (String(s).match(/[a-zA-Z]/g) || []).join("");
        const cnt = (s) => (String(s).match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).length;
        assert.equal(sig(from), sig(to), `${icon}: morph commands ${target}`);
        assert.equal(cnt(from), cnt(to), `${icon}: morph numbers ${target}`);
      }
      if (prop === "translateXY") assert.match(String(a[2]), /^M/);
    }
  }
});

test("morphPath interpolates numbers and falls back on structure mismatch", () => {
  assert.equal(anim.morphPath("M 0 0 L 10 20", "M 10 20 L 30 40", 0.5), "M5 10L20 30");
  assert.equal(anim.morphPath("M 0 0 L 10 20", "M 10 20 L 30 40", 0), "M 0 0 L 10 20");
  assert.equal(anim.morphPath("M 0 0 L 10 20", "M 10 20 L 30 40", 1), "M 10 20 L 30 40");
  assert.equal(anim.morphPath("M 0 0 L 10 20", "M 0 0 C 1 1 2 2 3 3", 0.2), "M 0 0 L 10 20");
  assert.equal(anim.morphPath("M 0 0 L 10 20", "M 0 0 C 1 1 2 2 3 3", 0.8), "M 0 0 C 1 1 2 2 3 3");
});

test("mixColor, evalPathPoint and interpolators", () => {
  assert.equal(anim.mixColor("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(anim.mixColor("#ff0000", "#0000ff", 0), "#ff0000");
  assert.equal(anim.mixColor("#ff0000", "#0000ff", 1), "#0000ff");
  const p0 = anim.evalPathPoint("M 216,216 C 216.5,216.5 219,219 219,219", 0);
  const p1 = anim.evalPathPoint("M 216,216 C 216.5,216.5 219,219 219,219", 1);
  assert.ok(Math.abs(p0.x - 216) < 0.01 && Math.abs(p0.y - 216) < 0.01);
  assert.ok(Math.abs(p1.x - 219) < 0.01 && Math.abs(p1.y - 219) < 0.01);
  const mid = anim.evalPathPoint("M 0,0 C 0,0 10,10 10,10", 0.5);
  assert.ok(mid.x > 1 && mid.x < 9 && Math.abs(mid.x - mid.y) < 0.01);
  const lin = anim.resolveInterp("linear");
  assert.equal(lin(0.25), 0.25);
  const dec = anim.resolveInterp("dec");
  assert.ok(Math.abs(dec(0.5) - 0.75) < 1e-9);
  const over = anim.resolveInterp("over");
  assert.ok(over(1) === 1 && over(0) === 0 && over(0.5) > 1);
  const accdec = anim.resolveInterp("accdec");
  assert.ok(Math.abs(accdec(0.5) - 0.5) < 1e-9);
  const bez = anim.resolveInterp([0, 0, 0.2, 1]);
  assert.ok(bez(0) === 0 && bez(1) === 1 && bez(0.5) > 0.5);
});

test("Theme settings page: icon picker, name chips, splash controls, search entries", () => {
  const html = settings.renderBrandingPage();
  for (const ic of branding.BRAND_ICONS) {
    assert.ok(html.includes(`data-brand-icon-pick="${ic.id}"`), "picker missing " + ic.id);
    assert.ok(html.includes(`assets/branding/icons/${ic.id}.png`), "icon img missing " + ic.id);
  }
  for (const n of branding.APP_NAMES) assert.ok(html.includes(`data-brand-name="${n.id}"`), "name chip " + n.id);
  // Appearance segment lives only on the Appearance page now.
  assert.ok(!html.includes("data-theme-choice"), "no duplicate appearance segment");
  assert.ok(html.includes('class="brd-name-option'), "app name dedicated boxes");
  assert.ok(html.includes("data-splash-step"), "splash slider steppers");
  assert.ok(html.includes("stg-slider-min"), "splash slider min/max");
  assert.ok(html.includes('id="yt-setting-system-splash" checked'), "system splash default on");
  assert.ok(html.includes('id="yt-setting-brand-header" checked'), "header default on");
  assert.ok(html.includes('id="yt-setting-splash-size"'));
  assert.ok(html.includes("min=\"25\" max=\"200\""));
  assert.ok(html.includes('id="yt-brand-preview-splash"'));
  assert.ok(html.includes('id="yt-brand-dark-bg"'));
  assert.ok(html.includes('id="yt-brand-light-bg"'));
  assert.ok(!html.includes("undefined"));
  const labels = settings.SETTINGS_INDEX.map((r) => `${r.page}:${r.label}`);
  for (const label of ["App icon", "App name", "Show RVX header wordmark", "Use as system splash", "Splash animation size", "Dark theme color", "Light theme color"]) {
    assert.ok(labels.includes("branding:" + label), "search entry " + label);
  }
});

test("index.html wires branding.js, splash.js and styles-branding.css", () => {
  const html = readFileSync(path.join(here, "index.html"), "utf8");
  assert.ok(html.includes('src="branding.js"'));
  assert.ok(html.includes('src="splash.js"'));
  assert.ok(html.includes('href="styles-branding.css"'));
  assert.ok(html.includes('class="brand-wordmark"'));
  assert.ok(html.includes('class="p-tb-wordmark"'));
  // branding.js loads after themes.js so its custom background wins on theme flips.
  assert.ok(html.indexOf('src="themes.js"') < html.indexOf('src="branding.js"'));
});
