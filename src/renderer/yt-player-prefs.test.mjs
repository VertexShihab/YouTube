// Player prefs in Settings (features 3 + 10): normalization, the
// preferred-audio pick, preview style, rendered section, and the
// mirror between this module's option lists and the player popup's.
import test from "node:test";
import assert from "node:assert/strict";
import {
  PREF_SPEEDS, PREF_ASPECTS, PREF_SUB_SIZES, PREF_SUB_COLORS,
  PREF_SUB_EDGES, PREF_SUB_BGS, normalizePlayerPrefs, readPlayerPrefs,
  savePlayerPrefs, preferredAudioLanguage, pickPreferredAudioTrack,
  subtitlePreviewStyle, renderPlayerPrefsSection,
} from "./yt-player-prefs.js";
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const { SPEEDS, ASPECTS, SUB_SIZES, SUB_COLORS, SUB_EDGES, SUB_BGS } =
  await import("./yt-chrome.js");

const memStore = (init = {}) => {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    dump: () => Object.fromEntries(m),
  };
};

test("option lists mirror the player popup's own lists", () => {
  assert.deepEqual(PREF_SPEEDS, SPEEDS);
  assert.deepEqual(PREF_ASPECTS, ASPECTS.map(([v, t]) => [v, t]));
  assert.deepEqual(PREF_SUB_SIZES.map(([v, t]) => [v, t]), SUB_SIZES.map(([v, t]) => [v, t]));
  assert.deepEqual(PREF_SUB_COLORS, SUB_COLORS);
  assert.deepEqual(PREF_SUB_EDGES, SUB_EDGES);
  assert.deepEqual(PREF_SUB_BGS, SUB_BGS);
});

test("normalize: defaults, valid values kept, junk falls back", () => {
  assert.deepEqual(normalizePlayerPrefs(null), {
    speed: 1, aspect: "fit",
    subStyle: { size: "m", color: "white", edge: "shadow", bg: "soft" },
    subPos: 84, audioPref: "original",
  });
  const p = normalizePlayerPrefs({
    speed: 1.5, aspect: "crop", subPos: 72, audioPref: "HI",
    subStyle: { size: "xl", color: "yellow", edge: "outline", bg: "off" },
  });
  assert.equal(p.speed, 1.5);
  assert.equal(p.aspect, "crop");
  assert.equal(p.subPos, 72);
  assert.equal(p.audioPref, "hi");
  assert.deepEqual(p.subStyle, { size: "xl", color: "yellow", edge: "outline", bg: "off" });

  const junk = normalizePlayerPrefs({
    speed: "junk", aspect: "wide", subPos: "high", audioPref: "'; DROP",
    subStyle: { size: "huge", color: "red", edge: "glow", bg: "blur" },
  });
  assert.deepEqual(junk, normalizePlayerPrefs(null));
  // Custom speed: any 0.1-8 value kept, above 8 clamps to 8.
  assert.equal(normalizePlayerPrefs({ speed: 3.5 }).speed, 3.5);
  assert.equal(normalizePlayerPrefs({ speed: 9 }).speed, 8);
  assert.equal(normalizePlayerPrefs({ subPos: 500 }).subPos, 92);
  assert.equal(normalizePlayerPrefs({ subPos: 0 }).subPos, 8);
});

test("save merges into youtube.player.prefs and preserves other keys", () => {
  const store = memStore({
    "youtube.player.prefs": JSON.stringify({ volume: 0.4, muted: true, subStyle: { size: "l", color: "cyan" } }),
  });
  const prefs = savePlayerPrefs({ speed: 1.25, subStyle: { color: "yellow" } }, store);
  assert.equal(prefs.speed, 1.25);
  assert.equal(prefs.subStyle.size, "l"); // untouched style key kept
  assert.equal(prefs.subStyle.color, "yellow");
  const raw = JSON.parse(store.dump()["youtube.player.prefs"]);
  assert.equal(raw.volume, 0.4);
  assert.equal(raw.muted, true);
  assert.equal(readPlayerPrefs(store).speed, 1.25);
});

test("preferredAudioLanguage: original means no override", () => {
  assert.equal(preferredAudioLanguage({ audioPref: "original" }), null);
  assert.equal(preferredAudioLanguage({}), null);
  assert.equal(preferredAudioLanguage({ audioPref: "bn" }), "bn");
});

test("pickPreferredAudioTrack: language, region variant, original fallback", () => {
  const tracks = [
    { id: "en-orig", language: "en", isOriginal: true },
    { id: "hi-dub", language: "hi-IN", isAutoDubbed: true },
    { id: "es-dub", language: "es", isAutoDubbed: true },
  ];
  assert.equal(pickPreferredAudioTrack(tracks, "original").id, "en-orig");
  assert.equal(pickPreferredAudioTrack(tracks, "hi").id, "hi-dub");
  assert.equal(pickPreferredAudioTrack(tracks, "bn").id, "en-orig"); // not offered: original
  assert.equal(pickPreferredAudioTrack([], "hi"), null);
  assert.equal(pickPreferredAudioTrack(null, "hi"), null);
  // No Original flag anywhere: first non-dub wins over a dub.
  const unflagged = [
    { id: "dub", language: "hi", isAutoDubbed: true },
    { id: "plain", language: "en" },
  ];
  assert.equal(pickPreferredAudioTrack(unflagged, "original").id, "plain");
});

test("subtitlePreviewStyle carries size, colour, backdrop, edge, position", () => {
  const css = subtitlePreviewStyle({
    subPos: 72,
    subStyle: { size: "xl", color: "yellow", edge: "outline", bg: "solid" },
  });
  assert.match(css, /font-size:28px/);
  assert.match(css, /color:#ffe14d/);
  assert.match(css, /background-color:#000/);
  assert.match(css, /text-shadow:-0\.055em/);
  assert.match(css, /bottom:28%/);
});

test("rendered section shows stored picks and the preview cue", () => {
  const html = renderPlayerPrefsSection({
    speed: 1.5, aspect: "21:9", audioPref: "hi", subPos: 80,
    subStyle: { size: "l", color: "cyan", edge: "off", bg: "off" },
  });
  assert.match(html, /<h3>Player<\/h3>/);
  assert.match(html, /id="yt-pp-speed"[^>]*>[\s\S]*?<option value="1\.5" selected>1\.5x<\/option>/);
  assert.match(html, /<option value="21:9" selected>21:9<\/option>/);
  assert.match(html, /<option value="original">Always original<\/option>/);
  assert.match(html, /<option value="hi" selected>Hindi<\/option>/);
  assert.match(html, /<option value="l" selected>L<\/option>/);
  assert.match(html, /id="yt-pp-cue" style="[^"]*color:#7ee8ff/);
  assert.match(html, /Subtitle preview/);
  assert.match(html, /id="yt-pp-speed-custom"[^>]*max="8"/);
});

test("rendered section keeps an unlisted stored language selectable", () => {
  const html = renderPlayerPrefsSection({ audioPref: "sw" });
  assert.match(html, /<option value="sw" selected>sw<\/option>/);
});

test("subtitle position labels state the direction honestly", () => {
  const html = renderPlayerPrefsSection({ subPos: 64 });
  assert.match(html, /<option value="64" selected>64% \(higher\)<\/option>/);
  assert.match(html, /<option value="92">92% \(lower\)<\/option>/);
  assert.match(html, /lower percentages move the line up/);
  assert.doesNotMatch(html, /Higher moves the line up/);
});
