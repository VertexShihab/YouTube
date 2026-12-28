// Node simulation tests for the mobile shell logic that broke
// on the phone (video 4): Premium header migration, preview/mock
// detection, and the sign-in cookie handover outcomes.
// Run: node --test src/renderer/mobile/app.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(here, f), "utf8");

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    map,
  };
}

function element() {
  const classes = new Set();
  return {
    innerHTML: "", textContent: "", style: {}, dataset: {},
    scrollTop: 0, value: "",
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    addEventListener() {}, removeEventListener() {},
    querySelector: () => element(),
    querySelectorAll: () => [],
    insertAdjacentHTML() {}, appendChild() {}, remove() {},
    focus() {}, click() {}, setAttribute() {},
  };
}

// Loads settings/icons/mock/app with DOM stubs. `api` becomes
// window.youtube; readyState "loading" keeps init() deferred so
// only top-level wiring (migration, sign-in handlers) runs.
function loadShell({ storage, api, android = true, tauri = true, search = "" } = {}) {
  const elements = new Map();
  const document = {
    readyState: "loading",
    title: "",
    documentElement: element(),
    body: element(),
    addEventListener() {},
    dispatchEvent() { return true; },
    querySelector: (s) => {
      if (!elements.has(s)) elements.set(s, element());
      return elements.get(s);
    },
    querySelectorAll: () => [],
    createElement: () => element(),
  };
  document.documentElement.style = { setProperty() {}, removeProperty() {} };
  const window = {
    __YOUTUBE_ANDROID__: android || undefined,
    __TAURI__: tauri ? { core: { invoke: async () => ({}) } } : undefined,
    youtube: api || {},
    addEventListener() {},
    scrollTo() {},
  };
  const sandbox = {
    window, document, console,
    localStorage: storage,
    location: { search },
    navigator: {},
    URLSearchParams,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    matchMedia: () => ({ matches: false }),
    setTimeout, clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of ["icons.js", "settings.js", "mock.js", "app.js"]) {
    vm.runInContext(read(f), sandbox, { filename: f });
  }
  return { window, document, elements, storage };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

test("preview is mock only in a plain browser, never in the app", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const { isPreview } = window.VX.mobileLogic;
  const core = { core: { invoke() {} } };
  // In-app with bridge: real feed.
  assert.equal(isPreview({ __TAURI__: core, __YOUTUBE_ANDROID__: true }, ""), false);
  // In-app, bridge missing: error state, NOT mock.
  assert.equal(isPreview({ __YOUTUBE_ANDROID__: true }, ""), false);
  // Plain browser: mock preview.
  assert.equal(isPreview({}, ""), true);
  // Core present but invoke missing counts as no bridge.
  assert.equal(isPreview({ __TAURI__: { core: {} } }, ""), true);
  // Explicit ?preview=1 forces mock for screenshots.
  assert.equal(isPreview({ __TAURI__: core }, "?preview=1"), true);
});

test("stored Premium header migrates to Regular once, then user choice sticks", () => {
  const storage = fakeStorage({
    "vertex.settings.v1": JSON.stringify({ headerLogo: "Premium" }),
  });
  let shell = loadShell({ storage });
  assert.equal(shell.window.VX.settings.get("headerLogo"), "Regular");
  // User re-picks Premium after the migration: it must stick.
  shell.window.VX.settings.set("headerLogo", "Premium");
  shell = loadShell({ storage });
  assert.equal(shell.window.VX.settings.get("headerLogo"), "Premium");
});

test("fresh install defaults to the Regular YouTube header", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  assert.equal(window.VX.settings.get("headerLogo"), "Regular");
});

test("cookie facts report names only, never values", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const facts = window.VX.mobileLogic.cookieFacts(
    "SID=secret1; SAPISID=secret2; LOGIN_INFO=secret3; __Secure-3PAPISID=secret4");
  assert.deepEqual(
    { count: facts.count, loginInfo: facts.loginInfo, sapisid: facts.sapisid, secure3p: facts.secure3p },
    { count: 4, loginInfo: true, sapisid: true, secure3p: true });
  const summary = window.VX.mobileLogic.diagSummary(
    { at: Date.now(), stage: "failed", message: "nope", cookies: facts });
  assert.ok(!summary.includes("secret"), summary);
  assert.ok(summary.includes("LOGIN_INFO yes"), summary);
});

test("identity requires an actual account, not just a saved session", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const { hasIdentity } = window.VX.mobileLogic;
  assert.equal(hasIdentity({ signedIn: true }), false);
  assert.equal(hasIdentity({ signedIn: true, channels: [] }), false);
  assert.equal(hasIdentity({ signedIn: false }), false);
  assert.equal(hasIdentity(null), false);
  assert.equal(hasIdentity({ name: "Shihab" }), true);
  assert.equal(hasIdentity({ channels: [{ name: "Vertex" }] }), true);
});

function fakeApi(overrides = {}) {
  return Object.assign({
    loginCookie: async () => ({ signedIn: true }),
    account: async () => ({ signedIn: true, name: "Shihab", handle: "@vertexshihab", channels: [] }),
    status: async () => ({ signedIn: true }),
    home: async () => ({ shelves: [{ title: "", videos: [{ id: "v1", title: "Real video", channelName: "Chan", durationSecs: 61 }] }], chips: [], continuation: null }),
    history: async () => [],
    library: async () => null,
    downloadList: async () => [],
  }, overrides);
}

test("sign-in handover success: verified identity, diag says signed in", async () => {
  const storage = fakeStorage();
  const { window } = loadShell({ storage, api: fakeApi() });
  window.__vertexSignInCookie("SID=a; SAPISID=b; LOGIN_INFO=c");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "signed in");
  assert.ok(diag.message.includes("Shihab"), diag.message);
  assert.equal(diag.cookies.loginInfo, true);
  assert.ok(!JSON.stringify(diag).includes("SAPISID=b"));
});

test("sign-in handover rejection: dialog + persisted reason, no cookie values", async () => {
  const storage = fakeStorage();
  const api = fakeApi({
    loginCookie: async () => {
      throw new Error("sign_in_required: Google sign-in finished but YouTube returned no account for the session (cookies received: SID, SAPISID; LOGIN_INFO missing)");
    },
  });
  const { window, elements } = loadShell({ storage, api });
  window.__vertexSignInCookie("SID=secretA; SAPISID=secretB");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "failed");
  assert.ok(diag.message.includes("LOGIN_INFO missing"), diag.message);
  assert.ok(!JSON.stringify(diag).includes("secret"), JSON.stringify(diag));
  // Failure dialog is up with the reason, not just a toast.
  assert.equal(elements.get("#dialog-wrap").classList.contains("on"), true);
  assert.ok(elements.get("#dialog-body").innerHTML.includes("Sign-in failed"));
});

test("saved session with no identity is reported, not claimed as signed in", async () => {
  const storage = fakeStorage();
  const api = fakeApi({
    account: async () => ({ signedIn: true, name: null, handle: null, channels: [] }),
  });
  const { window, elements } = loadShell({ storage, api });
  window.__vertexSignInCookie("SID=a; SAPISID=b");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "failed");
  assert.ok(diag.message.includes("no account"), diag.message);
  assert.ok(elements.get("#dialog-body").innerHTML.includes("did not complete"));
});

test("cancelled sign-in records the stage", async () => {
  const storage = fakeStorage();
  const { window } = loadShell({ storage, api: fakeApi() });
  window.__vertexSignInCookie(null);
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "cancelled");
});

test("native sign-in error surfaces with its reason", async () => {
  const storage = fakeStorage();
  const { window, elements } = loadShell({ storage, api: fakeApi() });
  window.__vertexSignInError("Sign-in timed out after 5 minutes on consent.google.com.");
  await tick();
  const diag = JSON.parse(storage.getItem("vertex.signin-diag.v1"));
  assert.equal(diag.stage, "failed");
  assert.ok(diag.message.includes("timed out"), diag.message);
  assert.equal(elements.get("#dialog-wrap").classList.contains("on"), true);
});

test("in-app update: only a confirmed newer APK opens the popup", () => {
  const { window } = loadShell({ storage: fakeStorage() });
  const { updateDecision, updateFilename } = window.VX.mobileLogic;
  assert.equal(updateDecision({ update_available: true, download_url: "https://github.com/VertexShihab/YouTube/releases/download/v1.3.23/YouTube_1.3.23_arm64.apk", latest: "1.3.23" }), "show");
  assert.equal(updateDecision({ update_available: false, latest: "1.3.22" }), "current");
  assert.equal(updateDecision({ error: "offline", update_available: true, download_url: "x.apk" }), "silent");
  assert.equal(updateDecision(null), "silent");
  assert.equal(updateFilename({ download_url: "https://x/YouTube_1.3.23_arm64.apk", latest: "1.3.23" }), "YouTube_1.3.23_arm64.apk");
  assert.equal(updateFilename({ download_url: "https://x/setup.exe", latest: "1.3.23" }), "YouTube_1.3.23_arm64.apk");
});
