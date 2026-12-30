// Node tests for yt-profile.js profile-picture rendering: the
// picture as uploaded (animated GIF / JPG / PNG) on the Profile
// page, with the served URL as fallback and the initial disc last.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const profile = await import("./yt-profile.js");

const SERVED = "https://yt3.googleusercontent.com/ytc/AIdro_abc=s176-c-k-c0x00ffffff-no-rj";
const PRESERVED = "https://yt3.googleusercontent.com/ytc/AIdro_abc=s176-c-no";

test("profile hero and switch rows keep format/animation, served URL as fallback", () => {
  const html = profile.renderProfilePage(
    {
      name: "Ada",
      handle: "@ada",
      photo: SERVED,
      channels: [
        { name: "Ada", handle: "@ada", hasChannel: true, pageId: null, selected: true, photo: SERVED },
        { name: "Brand", handle: "@brand", hasChannel: true, pageId: "P1", selected: false, photo: "https://lh3.googleusercontent.com/a/ACg8oc_xyz=s96-c" },
      ],
    },
    {},
  );
  // Hero: plain img at the format-preserving URL (no -k/-rj, so
  // an animated GIF keeps its frames; no canvas/poster/background).
  assert.ok(html.includes(`<img class="yt-profile-photo" src="${PRESERVED}"`), "hero src preserved");
  assert.ok(html.includes(`data-ava-fallback="${SERVED}"`), "served URL is the fallback");
  assert.ok(!html.includes("background-image"), "not a background-image");
  assert.ok(!html.includes("<canvas"), "not a canvas first-frame");
  // Switch-channel row for the same account is cleaned the same way.
  assert.ok(html.includes(`<img class="yt-chan-ava" src="${PRESERVED}"`), "switch row src preserved");
  // An already-animated Google account photo URL is left exactly
  // as served, with no fallback needed.
  assert.ok(html.includes('src="https://lh3.googleusercontent.com/a/ACg8oc_xyz=s96-c"'));
});

test("direct GIF/JPG/PNG photo URLs pass through untouched", () => {
  for (const photo of ["https://example.com/me.gif", "https://example.com/me.jpg", "https://example.com/me.png"]) {
    const html = profile.renderProfilePage({ name: "Ada", photo, channels: [] }, {});
    assert.ok(html.includes(`src="${photo}"`), photo);
    assert.ok(!html.includes("data-ava-fallback"), "no fallback when nothing was rewritten");
  }
});

test("avatar fallback: served URL once, then the initial disc", () => {
  const listeners = {};
  const img = {
    dataset: { avaName: "Ada", avaHero: "1", avaFallback: SERVED },
    complete: false,
    naturalWidth: 0,
    src: PRESERVED,
    getAttribute(name) { return name === "src" ? this.src : null; },
    addEventListener(type, fn) { listeners[type] = fn; },
    replacedWith: null,
    replaceWith(node) { this.replacedWith = node; },
  };
  const root = { querySelectorAll: () => [img] };
  globalThis.document = {
    createElement: () => {
      const holder = { firstElementChild: { disc: true } };
      Object.defineProperty(holder, "innerHTML", { set() {}, get() { return ""; } });
      return holder;
    },
  };
  profile.wireProfileAvatarFallback(root);
  assert.equal(img.dataset.avaWired, "1");
  listeners.error(); // cleaned URL failed -> served URL, still an img
  assert.equal(img.src, SERVED);
  assert.equal(img.replacedWith, null);
  listeners.error(); // served URL failed too -> initial disc
  assert.deepEqual(img.replacedWith, { disc: true });
});

test("profile counts are sanitised to non-negative integers", () => {
  const html = profile.renderProfilePage(
    { name: "Ada" },
    { history: -3, liked: 2.9, playlists: "x", watchLater: 5 },
  );
  assert.ok(html.includes(">0<"), "negative count clamps to 0");
  assert.ok(html.includes(">2<"), "fractional count floors");
  assert.ok(!html.includes(">-3<") && !html.includes(">2.9<"));
});

test("profile stats render alone for in-place count updates", () => {
  assert.equal(profile.renderProfileStats({}), "");
  const html = profile.renderProfileStats({ history: 3, liked: 2 });
  assert.ok(html.includes('class="yt-profile-stats"'));
  assert.ok(html.includes(">3<") && html.includes(">2<"));
  assert.ok(!html.includes("Watch later"), "unknown counts stay out");
  // Full page carries the same strip exactly once.
  const page = profile.renderProfilePage({ name: "Ada" }, { history: 3 });
  assert.equal((page.match(/yt-profile-stats/g) || []).length, 1);
});
