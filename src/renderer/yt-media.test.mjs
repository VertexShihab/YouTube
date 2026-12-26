// Node tests for yt-media.js (features 2 + 19): media keys /
// Windows media overlay state and keep-screen-on, driven through
// fake navigator/document/video/native so every transition is
// counted, not eyeballed.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MEDIA_PREF_KEYS, createMediaController, mediaKeyAction,
  mediaKeysEnabled, keepScreenOnEnabled, setMediaKeysEnabled,
  setKeepScreenOnEnabled, playbackStateFor, positionStateFor,
} from "./yt-media.js";

class FakeTarget {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  emit(type, event = {}) {
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
  }
  count(type) { return this.listeners.get(type)?.size || 0; }
}

function harness({ nativeLive = false, prefs = {} } = {}) {
  const store = new Map(Object.entries(prefs));
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  const video = Object.assign(new FakeTarget(), {
    paused: true, ended: false, duration: 600, currentTime: 42, playbackRate: 1.25,
  });
  const calls = [];
  const handlers = {
    play: () => { calls.push("play"); video.paused = false; video.emit("play"); },
    pause: () => { calls.push("pause"); video.paused = true; video.emit("pause"); },
    stop: () => calls.push("stop"),
    prev: () => calls.push("prev"),
    next: () => calls.push("next"),
    seekBy: (s) => calls.push(`seekBy:${s}`),
    seekTo: (s) => calls.push(`seekTo:${s}`),
  };
  const mediaSession = {
    metadata: undefined, playbackState: "none", handlers: {}, positions: [],
    setActionHandler(a, fn) { this.handlers[a] = fn; },
    setPositionState(p) { this.positions.push(p ?? null); },
  };
  let wakeRequests = 0, wakeReleases = 0;
  const navigator = {
    mediaSession,
    wakeLock: {
      request: async (type) => {
        assert.equal(type, "screen");
        wakeRequests++;
        const sentinel = Object.assign(new FakeTarget(), {
          release: async () => { wakeReleases++; sentinel.emit("release"); },
        });
        return sentinel;
      },
    },
  };
  const document = Object.assign(new FakeTarget(), { visibilityState: "visible" });
  const window = new FakeTarget();
  const nativeUpdates = [], nativeKeepAwake = [];
  let nativeKeyCb = null;
  const native = {
    update: async (p) => { nativeUpdates.push(p); return nativeLive; },
    keepAwake: async (on) => { nativeKeepAwake.push(on); return true; },
    onKey: (cb) => { nativeKeyCb = cb; return () => {}; },
  };
  let clock = 0;
  const ctl = createMediaController({
    navigator, document, window, storage, native,
    MediaMetadata: class { constructor(init) { Object.assign(this, init); } },
    now: () => clock,
  });
  return {
    ctl, video, handlers, calls, mediaSession, document, window, storage, store,
    nativeUpdates, nativeKeepAwake,
    fireNativeKey: (p) => nativeKeyCb?.(p),
    tick: (ms) => { clock += ms; },
    wake: () => ({ wakeRequests, wakeReleases }),
    bind: () => ctl.bind({
      details: { title: "Song", channelName: "Channel" },
      thumb: "https://i.ytimg.com/vi/x/hq.jpg", video, handlers,
    }),
  };
}
const flush = () => new Promise((r) => setImmediate(r));

test("pure helpers: key map, playback/position state, prefs", () => {
  assert.equal(mediaKeyAction("MediaPlayPause"), "toggle");
  assert.equal(mediaKeyAction("MediaTrackNext"), "nexttrack");
  assert.equal(mediaKeyAction("MediaTrackPrevious"), "previoustrack");
  assert.equal(mediaKeyAction("MediaStop"), "stop");
  assert.equal(mediaKeyAction("Space"), null);
  assert.equal(playbackStateFor(null), "none");
  assert.equal(playbackStateFor({ paused: false, ended: false }), "playing");
  assert.equal(playbackStateFor({ paused: false, ended: true }), "paused");
  assert.deepEqual(
    positionStateFor({ duration: 100, currentTime: 140, playbackRate: 0 }),
    { duration: 100, position: 100, playbackRate: 1 });
  assert.equal(positionStateFor({ duration: Infinity, currentTime: 5 }), null);
  assert.equal(positionStateFor({ duration: 0, currentTime: 0 }), null);

  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(mediaKeysEnabled(storage), true); // default on
  assert.equal(keepScreenOnEnabled(storage), true);
  setMediaKeysEnabled(storage, false);
  setKeepScreenOnEnabled(storage, false);
  assert.equal(store.get(MEDIA_PREF_KEYS.mediaKeys), "off");
  assert.equal(store.get(MEDIA_PREF_KEYS.keepScreenOn), "off");
  assert.equal(mediaKeysEnabled(storage), false);
  assert.equal(keepScreenOnEnabled(storage), false);
});

test("bind paints metadata, handlers, playback + position state", async () => {
  const h = harness();
  h.bind();
  await flush();
  assert.equal(h.mediaSession.metadata.title, "Song");
  assert.equal(h.mediaSession.metadata.artist, "Channel");
  assert.equal(h.mediaSession.metadata.artwork[0].src, "https://i.ytimg.com/vi/x/hq.jpg");
  assert.deepEqual(Object.keys(h.mediaSession.handlers).sort(), [
    "nexttrack", "pause", "play", "previoustrack",
    "seekbackward", "seekforward", "seekto", "stop",
  ]);
  assert.equal(h.mediaSession.playbackState, "paused");
  assert.deepEqual(h.mediaSession.positions.at(-1),
    { duration: 600, position: 42, playbackRate: 1.25 });
  // Native mirror got the same snapshot.
  assert.deepEqual(h.nativeUpdates.at(-1), {
    title: "Song", artist: "Channel", album: "",
    artwork: "https://i.ytimg.com/vi/x/hq.jpg",
    durationSecs: 600, positionSecs: 42, playing: false,
  });
});

test("overlay actions dispatch to transport handlers", async () => {
  const h = harness();
  h.bind(); await flush();
  const ms = h.mediaSession.handlers;
  ms.play(); ms.pause(); ms.nexttrack(); ms.previoustrack(); ms.stop();
  ms.seekbackward({ seekOffset: 15 });
  ms.seekforward({});
  ms.seekto({ seekTime: 300 });
  assert.deepEqual(h.calls, [
    "play", "pause", "next", "prev", "stop",
    "seekBy:-15", "seekBy:10", "seekTo:300",
  ]);
});

test("playing holds wake lock + native keep-awake; pause releases both", async () => {
  const h = harness();
  h.bind(); await flush();
  assert.deepEqual(h.wake(), { wakeRequests: 0, wakeReleases: 0 }); // paused: no lock
  h.handlers.play(); await flush();
  assert.equal(h.mediaSession.playbackState, "playing");
  assert.equal(h.wake().wakeRequests, 1);
  assert.equal(h.ctl.snapshot().wakeLockHeld, true);
  assert.deepEqual(h.nativeKeepAwake, [true]);
  h.handlers.pause(); await flush();
  assert.equal(h.mediaSession.playbackState, "paused");
  assert.equal(h.wake().wakeReleases, 1);
  assert.equal(h.ctl.snapshot().wakeLockHeld, false);
  assert.deepEqual(h.nativeKeepAwake, [true, false]);
});

test("wake lock re-acquired on return to visible, not while hidden", async () => {
  const h = harness();
  h.bind(); h.handlers.play(); await flush();
  assert.equal(h.wake().wakeRequests, 1);
  // UA auto-releases on hide.
  h.document.visibilityState = "hidden";
  h.document.emit("visibilitychange"); await flush();
  assert.equal(h.wake().wakeRequests, 1);
  h.document.visibilityState = "visible";
  h.document.emit("visibilitychange"); await flush();
  assert.equal(h.wake().wakeRequests, 2);
  assert.equal(h.ctl.snapshot().wakeLockHeld, true);
});

test("ended releases keep-awake and reports paused", async () => {
  const h = harness();
  h.bind(); h.handlers.play(); await flush();
  h.video.ended = true; h.video.paused = true;
  h.video.emit("ended"); await flush();
  assert.equal(h.mediaSession.playbackState, "paused");
  assert.equal(h.wake().wakeReleases, 1);
  assert.deepEqual(h.nativeKeepAwake, [true, false]);
});

test("hardware media keys work focused; repeat ignored", async () => {
  const h = harness();
  h.bind(); await flush();
  let prevented = 0;
  const key = (code, repeat = false) =>
    h.document.emit("keydown", { code, key: code, repeat, preventDefault: () => prevented++ });
  key("MediaPlayPause"); // paused -> play
  key("MediaPlayPause"); // playing -> pause
  key("MediaTrackNext");
  key("MediaTrackPrevious");
  key("MediaFastForward");
  key("MediaRewind");
  key("MediaStop");
  key("MediaPlayPause", true); // auto-repeat: no double toggle
  key("Space"); // not a media key: untouched
  assert.deepEqual(h.calls, [
    "play", "pause", "next", "prev", "seekBy:10", "seekBy:-10", "stop",
  ]);
  assert.equal(prevented, 7);
});

test("native live owns overlay: page session cleared, keydown skipped, native keys dispatch", async () => {
  const h = harness({ nativeLive: true });
  h.bind(); await flush();
  assert.equal(h.ctl.snapshot().nativeActive, true);
  assert.equal(h.mediaSession.metadata, null);
  assert.equal(h.mediaSession.playbackState, "none");
  assert.equal(h.mediaSession.handlers.play, null);
  // Focused keydown would double-toggle against SMTC: skipped.
  h.document.emit("keydown", { code: "MediaPlayPause", key: "MediaPlayPause", preventDefault() {} });
  assert.deepEqual(h.calls, []);
  // Native button events drive the same handlers.
  h.fireNativeKey({ action: "toggle" });
  h.fireNativeKey({ action: "nexttrack" });
  h.fireNativeKey({ action: "seekbackward", seekSecs: -30 });
  h.fireNativeKey({ action: "seekto", positionSecs: 123 });
  assert.deepEqual(h.calls, ["play", "next", "seekBy:-30", "seekTo:123"]);
});

test("prefs off: no overlay, no keys, no wake lock; toggling live re-evaluates", async () => {
  const h = harness({
    prefs: { [MEDIA_PREF_KEYS.mediaKeys]: "off", [MEDIA_PREF_KEYS.keepScreenOn]: "off" },
  });
  h.bind(); h.handlers.play(); await flush();
  assert.equal(h.mediaSession.metadata, null);
  assert.equal(h.nativeUpdates.at(-1), null); // native cleared too
  assert.equal(h.wake().wakeRequests, 0);
  assert.deepEqual(h.nativeKeepAwake, []);
  h.document.emit("keydown", { code: "MediaTrackNext", key: "MediaTrackNext", preventDefault() {} });
  assert.deepEqual(h.calls, ["play"]); // only the direct handler call

  setMediaKeysEnabled(h.storage, true);
  setKeepScreenOnEnabled(h.storage, true);
  h.window.emit("yt:media-prefs"); await flush();
  assert.equal(h.mediaSession.metadata.title, "Song");
  assert.equal(h.wake().wakeRequests, 1); // still playing
  assert.deepEqual(h.nativeKeepAwake, [true]);
});

test("timeupdate sync throttled to 1s", async () => {
  const h = harness();
  h.bind(); await flush();
  const before = h.nativeUpdates.length;
  for (let i = 0; i < 10; i++) { h.tick(100); h.video.emit("timeupdate"); }
  // 10 events over 1s -> exactly one extra sync (at t=1000ms).
  assert.equal(h.nativeUpdates.length, before + 1);
});

test("clear: overlay, handlers, listeners, wake lock all gone", async () => {
  const h = harness();
  h.bind(); h.handlers.play(); await flush();
  h.ctl.clear(); await flush();
  assert.equal(h.mediaSession.metadata, null);
  assert.equal(h.mediaSession.playbackState, "none");
  assert.equal(h.mediaSession.handlers.nexttrack, null);
  assert.equal(h.nativeUpdates.at(-1), null);
  assert.equal(h.wake().wakeReleases, 1);
  assert.deepEqual(h.nativeKeepAwake, [true, false]);
  assert.equal(h.video.count("play"), 0);
  assert.equal(h.document.count("keydown"), 0);
  // Stale native key after close does nothing.
  h.fireNativeKey({ action: "nexttrack" });
  assert.deepEqual(h.calls, ["play"]);
  assert.equal(h.ctl.snapshot().bound, false);
});

test("rebind to next video keeps one listener set, new metadata", async () => {
  const h = harness();
  h.bind(); await flush();
  h.ctl.bind({
    details: { title: "Next Song", channelName: "Other" },
    thumb: "", video: h.video, handlers: h.handlers,
  });
  await flush();
  assert.equal(h.mediaSession.metadata.title, "Next Song");
  assert.equal(h.video.count("play"), 1);
  assert.equal(h.document.count("keydown"), 1);
});
