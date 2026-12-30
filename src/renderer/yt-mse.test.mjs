// Node tests for yt-mse.js (run: node --test yt-mse.test.mjs)
// Fixture renditions are synthetic fMP4 layouts: init bytes, a
// real sidx box, then fixed-size media segments whose header
// carries their time range for the mock SourceBuffer.
import { test } from "node:test";
import assert from "node:assert/strict";

const mse = await import("./yt-mse.js");

test("MSE buffer budget is RAM-trimmed (18s ahead, 12s back)", () => {
  assert.equal(mse.MSE_BUFFER_AHEAD_SECS, 18);
  assert.equal(mse.MSE_BACK_BUFFER_SECS, 12);
});

const SEG_SECS = 5;
const SEG_COUNT = 12; // 60s
const SEG_BYTES = 1000;
const INIT_BYTES = 100;

function buildSidx({ version = 0, count = SEG_COUNT, segBytes = SEG_BYTES, segTicks = SEG_SECS * 1000, timescale = 1000 } = {}) {
  const head = version === 1 ? 8 + 4 + 4 + 4 + 8 + 8 + 2 + 2 : 8 + 4 + 4 + 4 + 4 + 4 + 2 + 2;
  const size = head + count * 12;
  const buf = new Uint8Array(size);
  const v = new DataView(buf.buffer);
  v.setUint32(0, size);
  buf.set([0x73, 0x69, 0x64, 0x78], 4); // "sidx"
  let p = 8;
  buf[p] = version; p += 4;
  v.setUint32(p, 1); p += 4; // reference_ID
  v.setUint32(p, timescale); p += 4;
  if (version === 1) { v.setBigUint64(p, 0n); p += 8; v.setBigUint64(p, 0n); p += 8; }
  else { v.setUint32(p, 0); p += 4; v.setUint32(p, 0); p += 4; }
  v.setUint16(p, 0); p += 2;
  v.setUint16(p, count); p += 2;
  for (let i = 0; i < count; i++) {
    v.setUint32(p, segBytes); p += 4;
    v.setUint32(p, segTicks); p += 4;
    v.setUint32(p, 0x80000000); p += 4; // starts_with_SAP
  }
  return buf;
}

function buildRendition(height, codec) {
  const sidx = buildSidx();
  const total = INIT_BYTES + sidx.length + SEG_COUNT * SEG_BYTES;
  const bytes = new Uint8Array(total);
  const v = new DataView(bytes.buffer);
  bytes.set([0x49, 0x4e, 0x49, 0x54], 0); // "INIT"
  v.setUint16(4, height);
  bytes.set(sidx, INIT_BYTES);
  const segStart = INIT_BYTES + sidx.length;
  for (let i = 0; i < SEG_COUNT; i++) {
    const at = segStart + i * SEG_BYTES;
    bytes.set([0x53, 0x45, 0x47, 0x21], at); // "SEG!"
    v.setUint16(at + 4, height);
    v.setFloat64(at + 8, i * SEG_SECS);
    v.setFloat64(at + 16, (i + 1) * SEG_SECS);
  }
  const stream = {
    kind: "dash_pair",
    url: `https://gv.example/v${height}`,
    audioUrl: "https://gv.example/a140",
    label: `${height}p`,
    height,
    mime: `video/mp4; codecs="${codec}"`,
    contentLength: total,
    approxDurationMs: SEG_COUNT * SEG_SECS * 1000,
    initRange: { start: 0, end: INIT_BYTES - 1 },
    indexRange: { start: INIT_BYTES, end: INIT_BYTES + sidx.length - 1 },
  };
  return { bytes, stream };
}

const R720 = buildRendition(720, "avc1.4D401F");
const R1080 = buildRendition(1080, "avc1.640028");
const R480 = buildRendition(480, "avc1.4D401E");

/* Synthetic VP9 WebM rendition in the googlevideo layout: EBML +
 * Segment(Info TimestampScale=1ms, Void carrying the mock INIT
 * marker) as init, Cues as index, then SEG! clusters. Cue
 * positions are relative to the Segment data start, CueTimes in
 * milliseconds, exactly as the live probe found them. */
function ebmlSize(value, len = 1) {
  const out = new Uint8Array(len);
  let v = value;
  for (let i = len - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
  out[0] |= 1 << (8 - len);
  return out;
}
function ebmlElem(idHex, payload) {
  const id = Uint8Array.from(idHex.match(/../g).map((h) => parseInt(h, 16)));
  const sizeLen = payload.length < 127 ? 1 : payload.length < 16383 ? 2 : 4;
  const out = new Uint8Array(id.length + sizeLen + payload.length);
  out.set(id, 0);
  out.set(ebmlSize(payload.length, sizeLen), id.length);
  out.set(payload, id.length + sizeLen);
  return out;
}
function ebmlUintElem(idHex, value, len) {
  const payload = new Uint8Array(len);
  let v = value;
  for (let i = len - 1; i >= 0; i--) { payload[i] = v & 0xff; v >>= 8; }
  return ebmlElem(idHex, payload);
}
function buildWebmRendition(height) {
  const info = ebmlElem("1549a966", ebmlUintElem("2ad7b1", 1000000, 3));
  const marker = new Uint8Array(6);
  marker.set([0x49, 0x4e, 0x49, 0x54], 0); // "INIT"
  new DataView(marker.buffer).setUint16(4, height);
  const voidEl = ebmlElem("ec", marker);
  const segChildren = new Uint8Array(info.length + voidEl.length);
  segChildren.set(info, 0);
  segChildren.set(voidEl, info.length);
  // EBML header (9 bytes) + Segment header (4 id + 8 size).
  const segDataOffset = 9 + 12;
  const initLen = segDataOffset + segChildren.length;
  const clusterStart = (i) => initLen + CUES_LEN + i * SEG_BYTES;
  const cuePoints = [];
  for (let i = 0; i < SEG_COUNT; i++) {
    const time = ebmlUintElem("b3", i * SEG_SECS * 1000, 3);
    const track = ebmlUintElem("f7", 1, 1);
    const pos = ebmlUintElem("f1", clusterStart(i) - segDataOffset, 4);
    const positions = new Uint8Array(track.length + pos.length);
    positions.set(track, 0);
    positions.set(pos, track.length);
    const trackPositions = ebmlElem("b7", positions);
    const pointPayload = new Uint8Array(time.length + trackPositions.length);
    pointPayload.set(time, 0);
    pointPayload.set(trackPositions, time.length);
    cuePoints.push(ebmlElem("bb", pointPayload));
  }
  const cuesPayloadLen = cuePoints.reduce((n, c) => n + c.length, 0);
  const cues = ebmlElem("1c53bb6b", (() => {
    const payload = new Uint8Array(cuesPayloadLen);
    let at = 0;
    for (const c of cuePoints) { payload.set(c, at); at += c.length; }
    return payload;
  })());
  if (cues.length !== CUES_LEN) throw new Error(`cues len ${cues.length} != ${CUES_LEN}`);
  const total = initLen + cues.length + SEG_COUNT * SEG_BYTES;
  const bytes = new Uint8Array(total);
  const v = new DataView(bytes.buffer);
  bytes.set(ebmlElem("1a45dfa3", new Uint8Array(4)), 0);
  bytes.set([0x18, 0x53, 0x80, 0x67], 9); // Segment id
  bytes.set(ebmlSize(total - segDataOffset, 8), 13);
  bytes.set(segChildren, segDataOffset);
  bytes.set(cues, initLen);
  for (let i = 0; i < SEG_COUNT; i++) {
    const at = clusterStart(i);
    bytes.set([0x53, 0x45, 0x47, 0x21], at); // "SEG!"
    v.setUint16(at + 4, height);
    v.setFloat64(at + 8, i * SEG_SECS);
    v.setFloat64(at + 16, (i + 1) * SEG_SECS);
  }
  const stream = {
    kind: "dash_pair",
    url: `https://gv.example/v${height}-vp9`,
    audioUrl: "https://gv.example/a140",
    label: `${height}p`,
    height,
    mime: 'video/webm; codecs="vp9"',
    contentLength: total,
    approxDurationMs: SEG_COUNT * SEG_SECS * 1000,
    initRange: { start: 0, end: initLen - 1 },
    indexRange: { start: initLen, end: initLen + cues.length - 1 },
  };
  return { bytes, stream, segDataOffset, initLen };
}
const CUES_LEN = (() => {
  // One CuePoint: bb + size + (b3+size+3) + (b7+size+(f7+size+1)+(f1+size+4))
  const point = 1 + 1 + (1 + 1 + 3) + (1 + 1 + (1 + 1 + 1) + (1 + 1 + 4));
  const payload = point * SEG_COUNT;
  return 4 + (payload < 127 ? 1 : 2) + payload;
})();
const V720 = buildWebmRendition(720);
const V480 = buildWebmRendition(480);
const FILES = new Map([[R720.stream.url, R720.bytes], [R1080.stream.url, R1080.bytes], [R480.stream.url, R480.bytes],
  [V720.stream.url, V720.bytes], [V480.stream.url, V480.bytes]]);

test("parseSidx reads v0 and v1 segment tables", () => {
  for (const version of [0, 1]) {
    const sidx = buildSidx({ version });
    const parsed = mse.parseSidx(sidx, INIT_BYTES);
    assert.equal(parsed.timescale, 1000);
    assert.equal(parsed.segments.length, SEG_COUNT);
    assert.equal(parsed.duration, 60);
    const first = parsed.segments[0];
    assert.equal(first.start, INIT_BYTES + sidx.length);
    assert.equal(first.end, first.start + SEG_BYTES - 1);
    assert.deepEqual([first.startTime, first.endTime], [0, 5]);
    assert.deepEqual(
      [parsed.segments[11].startTime, parsed.segments[11].endTime], [55, 60]);
  }
  assert.equal(mse.parseSidx(new Uint8Array([1, 2, 3]), 0), null);
  assert.equal(mse.parseSidx(new Uint8Array(64), 0), null);
});

test("parseWebmInit + parseWebmCues read the VP9 segment table", () => {
  const initBytes = V720.bytes.slice(0, V720.initLen);
  const facts = mse.parseWebmInit(initBytes);
  assert.equal(facts.segmentDataOffset, V720.segDataOffset);
  assert.equal(facts.timestampScaleMs, 1);
  const indexBytes = V720.bytes.slice(
    V720.stream.indexRange.start, V720.stream.indexRange.end + 1);
  const parsed = mse.parseWebmCues(indexBytes, {
    segmentDataOffset: facts.segmentDataOffset,
    timestampScaleMs: facts.timestampScaleMs,
    contentLength: V720.stream.contentLength,
    durationSecs: 60,
  });
  assert.equal(parsed.segments.length, SEG_COUNT);
  assert.equal(parsed.duration, 60);
  // First Cluster sits right after the Cues index, as live.
  assert.equal(parsed.segments[0].start, V720.stream.indexRange.end + 1);
  assert.deepEqual(
    [parsed.segments[0].startTime, parsed.segments[0].endTime], [0, 5]);
  assert.deepEqual(
    [parsed.segments[11].startTime, parsed.segments[11].endTime], [55, 60]);
  assert.equal(parsed.segments[11].end, V720.stream.contentLength - 1);
  assert.equal(mse.parseWebmInit(new Uint8Array(64)), null);
  assert.equal(mse.parseWebmCues(new Uint8Array(64), {}), null);
  assert.equal(mse.mseEligible(V720.stream), true);
});

test("mseEligible needs dash_pair segment facts and duration", () => {
  assert.equal(mse.mseEligible(R720.stream), true);
  assert.equal(mse.mseEligible({ ...R720.stream, kind: "progressive" }), false);
  assert.equal(mse.mseEligible({ ...R720.stream, initRange: null }), false);
  assert.equal(mse.mseEligible({ ...R720.stream, indexRange: null }), false);
  assert.equal(mse.mseEligible({ ...R720.stream, contentLength: 10 }), false);
  // VP9 WebM with init/index (Cues) ranges is MSE-eligible: it
  // segment-switches like the MP4 encodes, so VP9 priority and
  // no-flash switching hold together.
  assert.equal(mse.mseEligible({ ...R720.stream, mime: 'video/webm; codecs="vp9"' }), true);
  assert.equal(mse.mseEligible({ ...R720.stream, mime: 'video/webm; codecs="vp09.00.31.08"' }), true);
  assert.equal(mse.mseEligible({ ...R720.stream, mime: 'video/webm; codecs="vp9"', indexRange: null }), false);
  assert.equal(mse.isVp9Webm({ mime: 'video/webm; codecs="vp9"' }), true);
  assert.equal(mse.isVp9Webm(R720.stream), false);
  const noDur = { ...R720.stream, approxDurationMs: null };
  assert.equal(mse.mseEligible(noDur), false);
  assert.equal(mse.mseEligible(noDur, 60), true);
  assert.equal(mse.mseMime({ mime: "video/mp4; codecs=avc1.640028" }),
    'video/mp4; codecs="avc1.640028"');
});

test("switchPlan lands on a boundary ahead, hole when past buffer", () => {
  const { segments } = mse.parseSidx(buildSidx(), INIT_BYTES);
  assert.deepEqual(mse.switchPlan(segments, 12, 45), { index: 3, switchTime: 15, holeFrom: null });
  // Paused keep: next boundary after the playhead.
  assert.deepEqual(mse.switchPlan(segments, 12, 45, 0.1), { index: 3, switchTime: 15, holeFrom: null });
  assert.deepEqual(mse.switchPlan(segments, 14.9, 45, 0.1), { index: 3, switchTime: 15, holeFrom: null });
  // Thin buffer: boundary past the edge needs the hole segment.
  assert.deepEqual(mse.switchPlan(segments, 12, 13), { index: 3, switchTime: 15, holeFrom: 2 });
  // Final segment: nothing to switch to.
  assert.equal(mse.switchPlan(segments, 57, 60), null);
});

test("planFetchIndex feeds playhead first, then buffer edge", () => {
  const { segments } = mse.parseSidx(buildSidx(), INIT_BYTES);
  assert.equal(mse.planFetchIndex(segments, [], 0), 0);
  assert.equal(mse.planFetchIndex(segments, [[0, 30]], 0), null); // target reached
  assert.equal(mse.planFetchIndex(segments, [[0, 30]], 20), 6); // 18s budget: edge 30 < 38
  assert.equal(mse.planFetchIndex(segments, [[0, 15]], 50), 10); // seek target
  assert.equal(mse.planFetchIndex(segments, [[0, 60]], 59), null);
  // Final segment tail missing inside the tolerance window: fetch
  // it, or endOfStream/ended never happens at the tail.
  assert.equal(mse.planFetchIndex(segments, [[0, 59.8]], 59.5), segments.length - 1);
  // Gap then a later range: fill the gap, not the covered segment.
  assert.equal(mse.planFetchIndex(segments, [[0, 10], [20, 25]], 5, 60), 2);
});

/* ---- mock MSE live-use ---- */

class MockSourceBuffer {
  constructor(ms, mime, log) {
    this.ms = ms;
    this.mime = mime;
    this.log = log;
    this.ranges = [];
    this.updating = false;
    this.listeners = new Map();
    this.failChangeType = false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  _updateEnd() {
    queueMicrotask(() => {
      this.updating = false;
      for (const fn of [...(this.listeners.get("updateend") || [])]) fn();
    });
  }
  get buffered() {
    const ranges = this.ranges;
    return {
      length: ranges.length,
      start: (i) => ranges[i][0],
      end: (i) => ranges[i][1],
    };
  }
  appendBuffer(bytes) {
    if (this.ms.readyState === "ended") this.ms.readyState = "open";
    const magic = String.fromCharCode(...bytes.slice(0, 4));
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // WebM init starts with the EBML id; its INIT marker (with
    // the fixture height) sits in a Void element inside.
    let initAt = magic === "INIT" ? 0 : -1;
    if (initAt < 0 && bytes[0] === 0x1a && bytes[1] === 0x45) {
      for (let i = 0; i + 6 <= Math.min(bytes.length, 256); i++) {
        if (String.fromCharCode(...bytes.slice(i, i + 4)) === "INIT") { initAt = i; break; }
      }
    }
    if (initAt >= 0) {
      this.log.push(["init", v.getUint16(initAt + 4)]);
    } else if (magic === "SEG!") {
      const height = v.getUint16(4);
      const start = v.getFloat64(8);
      const end = v.getFloat64(16);
      this.log.push(["seg", height, start, end]);
      // dropSegments: appendBuffer succeeds (updateend, no error)
      // but no buffered range appears — an Android WebView decoder
      // silently rejecting the profile/timestamps.
      if (this.dropSegments) {
        this.updating = true;
        this._updateEnd();
        return;
      }
      this.ranges.push([start, end]);
      this.ranges.sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const r of this.ranges) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1] + 0.001) last[1] = Math.max(last[1], r[1]);
        else merged.push([...r]);
      }
      this.ranges = merged;
    } else {
      throw new Error("unknown fixture bytes");
    }
    this.updating = true;
    this._updateEnd();
  }
  remove(start, end) {
    this.log.push(["remove", start, end]);
    const out = [];
    for (const [s, e] of this.ranges) {
      if (e <= start || s >= end) { out.push([s, e]); continue; }
      if (s < start) out.push([s, start]);
      if (e > end) out.push([end, e]);
    }
    this.ranges = out;
    this.updating = true;
    this._updateEnd();
  }
  changeType(mime) {
    this.log.push(["changeType", mime]);
    if (this.failChangeType) throw new Error("changeType unsupported");
    this.mime = mime;
  }
}

class MockMediaSource {
  constructor(log) {
    this.log = log;
    this.readyState = "closed";
    this.listeners = new Map();
    this.sb = null;
    this.duration = NaN;
    this.endedCalls = 0;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  _open() {
    this.readyState = "open";
    queueMicrotask(() => {
      for (const fn of [...(this.listeners.get("sourceopen") || [])]) fn();
    });
  }
  addSourceBuffer(mime) {
    this.sb = new MockSourceBuffer(this, mime, this.log);
    return this.sb;
  }
  removeSourceBuffer() { this.sb = null; }
  endOfStream() { this.endedCalls++; this.readyState = "ended"; }
}

function mockVideo(log) {
  const listeners = new Map();
  const video = {
    paused: false,
    ended: false,
    seeking: false,
    pauseCalls: 0,
    playCalls: 0,
    timeSets: [],
    _time: 0,
    _src: "",
    _ms: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type) { for (const fn of [...(listeners.get(type) || [])]) fn(); },
    pause() { this.pauseCalls++; this.paused = true; },
    play() { this.playCalls++; this.paused = false; return Promise.resolve(); },
    get buffered() { return this._ms?.sb?.buffered || { length: 0, start: () => 0, end: () => 0 }; },
  };
  Object.defineProperty(video, "currentTime", {
    get() { return this._time; },
    set(t) { this.timeSets.push(t); this._time = t; },
  });
  Object.defineProperty(video, "src", {
    get() { return this._src; },
    set(u) { this._src = u; if (this._ms) this._ms._open(); },
  });
  video._log = log;
  return video;
}

function makeEngine({ fetchDelayMs = 0, expireSegments = false, dropSegments = false } = {}) {
  const log = [];
  const video = mockVideo(log);
  const events = { firstAppend: 0, switches: [], expired: 0, fatal: [] };
  let msRef = null;
  class MS extends MockMediaSource {
    constructor() { super(log); msRef = this; video._ms = this; }
    addSourceBuffer(mime) {
      const sb = super.addSourceBuffer(mime);
      sb.dropSegments = dropSegments;
      return sb;
    }
  }
  const engine = new mse.MseVideoEngine({
    videoEl: video,
    durationSecs: 60,
    MediaSourceCtor: MS,
    createObjectURL: () => "blob:mock",
    revokeObjectURL: () => {},
    resolveUrl: async (stream) => stream.url,
    fetchRange: async (url, start, end, signal) => {
      if (fetchDelayMs && url === R1080.stream.url && start > R1080.stream.indexRange.end) {
        await new Promise((r) => setTimeout(r, fetchDelayMs));
      }
      if (signal?.aborted) {
        const e = new Error("aborted"); e.name = "AbortError"; throw e;
      }
      if (expireSegments && start > R720.stream.indexRange.end) {
        const e = new Error("stream_expired"); e.code = "stream_expired"; throw e;
      }
      const file = FILES.get(url);
      log.push(["fetch", url, start, end]);
      return file.slice(start, end + 1);
    },
    onFirstAppend: () => { events.firstAppend++; },
    onSwitch: (stream, switchTime) => events.switches.push([stream.height, switchTime]),
    onExpired: () => { events.expired++; },
    onFatal: (e) => events.fatal.push(e),
  });
  return { engine, video, log, events, ms: () => msRef };
}

const until = async (cond, what) => {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const bufferedEnd = (video) => {
  const b = video.buffered;
  return b.length ? b.end(b.length - 1) : 0;
};

test("live-use: seamless switch keeps position, play state, buffer", async () => {
  const { engine, video, log, events } = makeEngine({ fetchDelayMs: 40 });
  await engine.start(R720.stream, { startAt: 0 });
  await until(() => bufferedEnd(video) >= 20, "initial buffer");
  assert.equal(events.firstAppend, 1);
  assert.deepEqual(log.filter((e) => e[0] === "init"), [["init", 720]]);

  // Play to 12s; buffer runs ahead to 30s of 720p (18s budget).
  video._time = 12;
  video.dispatch("timeupdate");
  await until(() => bufferedEnd(video) >= 30, "buffer ahead");
  const setsBefore = video.timeSets.length;

  // Switch to 1080p while playback continues (prefetch is slow).
  const switching = engine.switchTo(R1080.stream);
  for (const t of [12.4, 12.8, 13.2]) {
    await new Promise((r) => setTimeout(r, 15));
    video._time = t;
    video.dispatch("timeupdate");
  }
  assert.equal(await switching, true);

  // Position was never set by the engine, playback never paused.
  assert.equal(video.timeSets.length, setsBefore);
  assert.equal(video.pauseCalls, 0);
  assert.equal(video.paused, false);
  // Switch landed at the 15s boundary, announced once.
  assert.deepEqual(events.switches, [[1080, 15]]);
  const removeAt = log.findIndex((e) => e[0] === "remove");
  assert.ok(removeAt >= 0);
  // Removal starts an overlap past the boundary so real frame
  // timestamps (offset from sidx times) splice without a gap.
  assert.deepEqual(log[removeAt].slice(0, 2), ["remove", 15.5]);
  // Commit order: remove -> changeType -> new init -> new segment.
  const commit = log.slice(removeAt).filter((e) => e[0] !== "fetch");
  assert.equal(commit[1][0], "changeType");
  assert.ok(commit[1][1].includes("avc1.640028"));
  assert.deepEqual(commit[2], ["init", 1080]);
  assert.deepEqual(commit[3], ["seg", 1080, 15, 20]);
  // No 720p segment appended after the switch point.
  const segsAfter = log.slice(removeAt).filter((e) => e[0] === "seg");
  assert.ok(segsAfter.every((e) => e[1] === 1080));
  // Buffer is contiguous from 0 (old quality up to 15, new after).
  await until(() => bufferedEnd(video) >= 30, "1080 buffer ahead");
  assert.equal(video.buffered.length, 1);
  assert.equal(video.buffered.start(0), 0);
  assert.equal(engine.stream.height, 1080);
  engine.destroy();
});

test("live-use: VP9 WebM switch is a segment switch, no src swap", async () => {
  const { engine, video, log, events } = makeEngine();
  await engine.start(V720.stream, { startAt: 0 });
  await until(() => bufferedEnd(video) >= 20, "vp9 initial buffer");
  assert.deepEqual(log.filter((e) => e[0] === "init"), [["init", 720]]);
  assert.equal(engine.sb.mime, 'video/webm; codecs="vp9"');
  video._time = 12;
  video.dispatch("timeupdate");
  await until(() => bufferedEnd(video) >= 30, "vp9 buffer ahead");
  const setsBefore = video.timeSets.length;
  const srcBefore = video.src;
  assert.equal(await engine.switchTo(V480.stream), true);
  // Same mime: no changeType, position/src/play state untouched,
  // buffer contiguous across the 15s boundary.
  assert.equal(log.filter((e) => e[0] === "changeType").length, 0);
  assert.equal(video.timeSets.length, setsBefore);
  assert.equal(video.src, srcBefore);
  assert.equal(video.pauseCalls, 0);
  assert.deepEqual(events.switches, [[480, 15]]);
  await until(() => bufferedEnd(video) >= 30, "480 vp9 buffer ahead");
  assert.equal(video.buffered.length, 1);
  assert.equal(video.buffered.start(0), 0);
  assert.equal(engine.stream.height, 480);
  assert.ok(engine.stream.mime.includes("vp9"));
  engine.destroy();
});

test("live-use: seek into unbuffered fetches covering segment, ends clean", async () => {
  const { engine, video, ms } = makeEngine();
  await engine.start(R720.stream, { startAt: 32 });
  await until(() => bufferedEnd(video) >= 35, "startAt segment");
  assert.equal(video._time, 32);
  const firstSeg = engine.rendition.segments[6];
  assert.equal(firstSeg.startTime, 30);

  video._time = 52;
  video.dispatch("seeking");
  await until(() => bufferedEnd(video) >= 60, "final segment");
  assert.equal(ms().endedCalls >= 1, true);
  engine.destroy();
});

test("live-use: failed changeType rolls back to old rendition", async () => {
  const { engine, video, log, events } = makeEngine();
  await engine.start(R720.stream, { startAt: 0 });
  await until(() => bufferedEnd(video) >= 20, "initial buffer");
  video._time = 12;
  video.dispatch("timeupdate");
  await until(() => bufferedEnd(video) >= 30, "buffer ahead");
  engine.sb.failChangeType = true;
  assert.equal(await engine.switchTo(R480.stream), false);
  assert.equal(engine.stream.height, 720);
  assert.deepEqual(events.switches, []);
  assert.equal(events.fatal.length, 0);
  // Timeline has no hole at the switch point after rollback.
  await until(() => bufferedEnd(video) >= 20, "rollback segment");
  assert.equal(video.buffered.length, 1);
  assert.equal(video.buffered.start(0), 0);
  assert.ok(bufferedEnd(video) >= 20);
  const segs = log.filter((e) => e[0] === "seg");
  assert.ok(segs.some((e) => e[1] === 720 && e[2] === 15));
  engine.destroy();
});

test("live-use: cancelDesired keeps the locked rendition, no fallback signal", async () => {
  const { engine, video, events } = makeEngine({ fetchDelayMs: 60 });
  await engine.start(R720.stream, { startAt: 0 });
  await until(() => bufferedEnd(video) >= 20, "initial buffer");
  video._time = 12;
  video.dispatch("timeupdate");
  await until(() => bufferedEnd(video) >= 30, "buffer ahead");
  // Auto switch to 1080 in flight; the user locks 720 (current).
  const switching = engine.switchTo(R1080.stream);
  engine.cancelDesired();
  // Waiters resolve true (stay), never false (src-swap fallback
  // to the overruled rendition), and nothing switches.
  assert.equal(await switching, true);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(engine.stream.height, 720);
  assert.deepEqual(events.switches, []);
  assert.equal(events.fatal.length, 0);
  engine.destroy();
});

test("live-use: expired segment fetch routes to onExpired", async () => {
  const { engine, events } = makeEngine({ expireSegments: true });
  await engine.start(R720.stream, { startAt: 0 });
  await until(() => events.expired === 1, "expiry callback");
  assert.equal(engine.expired, true);
  assert.equal(events.fatal.length, 0);
  engine.destroy();
});

test("mseMime normalises avc1 profile hex to lowercase", () => {
  // Backend mime carries uppercase hex (avc1.4D401F = Main@3.1);
  // the canonical codec string is lowercase, and some Android
  // WebView codec parsers are picky about the profile token.
  assert.equal(
    mse.mseMime({ mime: 'video/mp4; codecs="avc1.4D401F"' }),
    'video/mp4; codecs="avc1.4d401f"');
  assert.equal(
    mse.mseMime({ mime: "video/mp4; codecs=avc1.640028" }),
    'video/mp4; codecs="avc1.640028"');
});

test("live-use: appends producing no buffered data fail bounded, not an infinite re-download", async () => {
  // Phone report (beta.9): 3-4MB/s download, poster + spinner, no
  // play. Append succeeds but buffered never covers the playhead,
  // so the pump re-fetched the same segment at network speed
  // forever (281 fetches in 1.5s in the repro harness) and no
  // error event ever triggered the src-swap fallback.
  const { engine, log, events } = makeEngine({ dropSegments: true });
  await engine.start(R720.stream, { startAt: 0 });
  await until(() => events.fatal.length === 1, "no-progress fatal");
  const segFetches = log.filter(
    (e) => e[0] === "fetch" && e[2] > R720.stream.indexRange.end).length;
  assert.ok(segFetches <= 3, `segment fetches bounded, got ${segFetches}`);
  assert.match(events.fatal[0].message, /no buffered data/);
  engine.destroy();
});
