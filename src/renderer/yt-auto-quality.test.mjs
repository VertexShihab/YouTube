// Node tests for yt-auto-quality.js (run: node --test yt-auto-quality.test.mjs)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_QUALITY_CEILING, normalizeQualityPref, qualityPrefToStored,
  qualityCapHeight, cappedLadder, sustainableRung, adaptiveQualityDecision,
} from "./yt-auto-quality.js";

// A typical ladder with declared-ish bitrates (kbps).
const ladder = [
  { height: 2160, bitrateKbps: 16000 },
  { height: 1440, bitrateKbps: 9000 },
  { height: 1080, bitrateKbps: 5000 },
  { height: 720, bitrateKbps: 2800 },
  { height: 480, bitrateKbps: 1400 },
  { height: 360, bitrateKbps: 800 },
  { height: 240, bitrateKbps: 450 },
  { height: 144, bitrateKbps: 300 },
];
const decide = (over = {}) => adaptiveQualityDecision({
  ladder, currentHeight: 720, capHeight: AUTO_QUALITY_CEILING,
  estimateKbps: 3000, bufferedAhead: 20, playedSecs: 60,
  remainingSecs: 300, sinceSwitchMs: 60000, ...over,
});

test("preferred quality: Auto is the default, manual caps survive", () => {
  assert.equal(normalizeQualityPref(null), 0);
  assert.equal(normalizeQualityPref(""), 0);
  assert.equal(normalizeQualityPref("auto"), 0);
  assert.equal(normalizeQualityPref(0), 0);
  assert.equal(normalizeQualityPref("junk"), 0);
  assert.equal(normalizeQualityPref(9999), 0);
  assert.equal(normalizeQualityPref(720), 720);
  assert.equal(normalizeQualityPref("2160"), 2160);
  assert.equal(qualityPrefToStored(0), "auto");
  assert.equal(qualityPrefToStored(720), "720");
  assert.equal(qualityCapHeight(0), 1080); // Auto ceiling
  assert.equal(qualityCapHeight(720), 720); // manual cap
  assert.equal(qualityCapHeight(2160), 2160);
});

test("cappedLadder never offers a rung above the cap", () => {
  assert.deepEqual(cappedLadder(ladder, 720).map((r) => r.height), [720, 480, 360, 240, 144]);
  assert.equal(cappedLadder(ladder, 1080)[0].height, 1080);
  assert.equal(sustainableRung(ladder, 2000, 1080).height, 480);
  assert.equal(sustainableRung(ladder, 100, 1080).height, 144); // floor, not null
});

test("down: estimate below the current bitrate drops to the sustainable rung", () => {
  // At 1080p (5000 kbps) on a 2000 kbps connection: 480p is the
  // highest rung 2000*0.85 covers.
  const d = decide({ currentHeight: 1080, estimateKbps: 2000 });
  assert.deepEqual([d.action, d.targetHeight], ["down", 480]);
  // Collapse to 900 kbps at 720p skips straight to 240p (450 <= 765).
  assert.equal(decide({ estimateKbps: 900 }).targetHeight, 240);
});

test("down: a draining buffer downshifts before the stall", () => {
  // Estimate nominally covers 720p but the buffer is nearly empty.
  const d = decide({ estimateKbps: 3200, bufferedAhead: 1.5 });
  assert.equal(d.action, "down");
  assert.equal(d.reason, "buffer");
  // Same estimate with a healthy buffer stays.
  assert.equal(decide({ estimateKbps: 3200, bufferedAhead: 20 }), null);
});

test("up: proven headroom climbs, at most two rungs", () => {
  // 8000 kbps earns 1080p (5000*1.45=7250) from 720p.
  assert.deepEqual(
    (() => { const d = decide({ estimateKbps: 8000 }); return [d.action, d.targetHeight]; })(),
    ["up", 1080]);
  // From 360p a huge estimate still stops two rungs up (720p).
  assert.equal(decide({ currentHeight: 360, estimateKbps: 40000 }).targetHeight, 720);
  // 6000 kbps does not earn 1080p: hysteresis dead zone, stay at 720p.
  assert.equal(decide({ estimateKbps: 6000 }), null);
});

test("up: a deep buffer earns one rung when samples run dry", () => {
  // Estimate 5836 cannot prove 1080p headroom (7250), but a full
  // buffer means Chromium stopped downloading ahead — no sample
  // can raise the estimate, so the buffer itself earns the rung.
  const d = decide({ estimateKbps: 5836, bufferedAhead: 30 });
  assert.deepEqual([d.action, d.targetHeight, d.reason], ["up", 1080, "buffer"]);
  assert.equal(decide({ estimateKbps: 5836, bufferedAhead: 24 }), null);
  // Estimate under the next rung's bitrate is known-insufficient:
  // no buffer-climb (that flapped 480p<->720p on a 1.8 Mbps link).
  assert.equal(decide({ estimateKbps: 4000, bufferedAhead: 30 }), null);
  assert.equal(decide({ estimateKbps: 2000, bufferedAhead: 30 }).action, "down");
});

test("manual cap is respected in both directions", () => {
  // Cap 720p: a fast connection never climbs past it.
  assert.equal(decide({ capHeight: 720, estimateKbps: 40000 }), null);
  assert.equal(decide({ currentHeight: 480, capHeight: 720, estimateKbps: 8000 }).targetHeight, 720);
  // Cap lowered under the playing rendition: down at once, even
  // with no estimate and inside the cooldown.
  const d = decide({ currentHeight: 1080, capHeight: 480, estimateKbps: 0, sinceSwitchMs: 0 });
  assert.deepEqual([d.action, d.targetHeight, d.reason], ["down", 480, "cap"]);
  // A manual 2160p cap lets Auto climb past the Auto ceiling.
  assert.equal(decide({ currentHeight: 1080, capHeight: 2160, estimateKbps: 20000 }).targetHeight, 1440);
});

test("explicit pick, pause, cooldowns and thin buffer all hold", () => {
  assert.equal(decide({ explicit: true, estimateKbps: 500 }), null);
  // A manual lock beats even a lowered Settings cap and a fast
  // connection: no down, no up, until the user picks Auto.
  assert.equal(decide({ explicit: true, currentHeight: 1080, capHeight: 480, estimateKbps: 0 }), null);
  assert.equal(decide({ explicit: true, currentHeight: 480, estimateKbps: 40000 }), null);
  assert.equal(decide({ paused: true, estimateKbps: 500 }), null);
  assert.equal(decide({ ended: true, estimateKbps: 8000 }), null);
  assert.equal(decide({ estimateKbps: 8000, sinceSwitchMs: 5000 }), null); // up cooldown
  assert.equal(decide({ estimateKbps: 8000, bufferedAhead: 4 }), null); // thin buffer, no up
  assert.equal(decide({ estimateKbps: 8000, playedSecs: 3 }), null); // ramp owns the start
  assert.equal(decide({ estimateKbps: 8000, remainingSecs: 10 }), null); // near the end
  assert.equal(decide({ estimateKbps: 2000, sinceSwitchMs: 1000 }), null); // down cooldown
  // ...unless the buffer is about to run dry.
  assert.equal(decide({ estimateKbps: 2000, sinceSwitchMs: 1000, bufferedAhead: 1 }).action, "down");
});

test("connection downlink pulls down with slack, earns climbs when stable", () => {
  // EMA says 8000, browser reports 2 Mbps, buffer deep: downlink
  // alone does not skip rungs; measured samples get to argue.
  assert.equal(decide({ estimateKbps: 8000, connectionKbps: 2000 }), null);
  // Same signals with a draining buffer: downshift.
  assert.equal(decide({ estimateKbps: 8000, connectionKbps: 2000, bufferedAhead: 5 }).action, "down");
  // Recovery on the src path: estimate frozen at 4602 by a full
  // buffer, downlink reports 15 Mbps, climb earns 1080p.
  assert.equal(decide({ estimateKbps: 4602, connectionKbps: 15000, bufferedAhead: 30 }).targetHeight, 1080);
  // Collapsing measured estimate with a thin buffer: downlink
  // cannot hold the downshift or earn a climb.
  assert.equal(decide({ estimateKbps: 1500, connectionKbps: 15000, bufferedAhead: 10 }).action, "down");
  // No EMA yet: downlink alone can still earn a climb.
  assert.equal(decide({ estimateKbps: 0, connectionKbps: 9000 }).targetHeight, 1080);
  // No signal at all: stay (ramp/stall paths own that case).
  assert.equal(decide({ estimateKbps: 0, connectionKbps: 0 }), null);
});
