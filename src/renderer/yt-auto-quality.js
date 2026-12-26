// Auto quality: the preferred-quality setting and the adaptive
// decision the player runs while a video plays.
//
// The setting (`yt.max-height`, state.maxHeight) is one number:
//   0       Auto (the default) — quality follows the measured
//           connection, up to AUTO_QUALITY_CEILING.
//   144..   a manual cap — adaptive switching still happens under
//           it, but the cap is never crossed. Picking 720p means
//           "720p at most", not "720p even when the network cannot
//           carry it" (that was already the old cap semantics).
// An explicit quality pick in the player popup is different again:
// that one is exact and the adaptive decision never overrides it
// (the engine passes explicit: true and gets null back).
//
// Pure functions only, unit tested with Node. The engine
// (yt-player.js) owns the signals: the bandwidth-memory EMA, the
// buffered-ahead seconds and navigator.connection.downlink.

// Auto never climbs past this on its own. Mirrors the backend
// DEFAULT_MAX_HEIGHT (youtube-core player.rs): a watch fetch with
// no cap offers streams up to 1080p, so Auto and the offered ladder
// agree. A manual 1440p/2160p cap is how a user asks for more.
export const AUTO_QUALITY_CEILING = 1080;

/** The stored/raw preferred quality as a number: 0 = Auto. Anything
 *  unrecognised ("auto", "", null, junk, out of range) is Auto, so a
 *  fresh install, a reset and a hand-edited backup all land on the
 *  default instead of a stale cap. */
export function normalizeQualityPref(raw) {
  if (typeof raw === "string" && raw.trim().toLowerCase() === "auto") return 0;
  const h = Number(raw);
  return Number.isFinite(h) && h >= 144 && h <= 2160 ? Math.round(h) : 0;
}

/** How the pref is written back to storage. */
export function qualityPrefToStored(pref) {
  const p = normalizeQualityPref(pref);
  return p === 0 ? "auto" : String(p);
}

/** The height adaptive switching may never cross for this pref:
 *  the manual cap itself, or the Auto ceiling. */
export function qualityCapHeight(pref) {
  const p = normalizeQualityPref(pref);
  return p === 0 ? AUTO_QUALITY_CEILING : p;
}

// Hysteresis, deliberately wide so the rendition cannot flap:
// down when the estimate can no longer carry the current bitrate,
// up only when it carries the next rung with real headroom. At
// 720p (~2800 kbps) that is down under ~2660 kbps and up to 1080p
// only at ~7250 kbps, so one estimate can never argue both ways.
export const AUTO_DOWN_FACTOR = 0.95; // estimate < current * this -> too high
export const AUTO_SUSTAIN_FACTOR = 0.85; // rung bitrate <= estimate * this is sustainable
export const AUTO_UP_HEADROOM = 1.45; // estimate >= rung * this earns the rung
export const AUTO_DOWN_COOLDOWN_MS = 6000;
export const AUTO_UP_COOLDOWN_MS = 12000;
export const AUTO_UP_COOLDOWN_SRC_MS = 20000; // a src swap rebuffers; earn it slower
export const AUTO_MAX_UP_RUNGS = 2; // recovery jumps at most two rungs at once

/** Ladder rungs at or under the cap, best first, one per height
 *  (the cheapest encode at a height is the one Auto can sustain). */
export function cappedLadder(ladder, capHeight) {
  const cap = Number(capHeight) || 0;
  const byHeight = new Map();
  for (const rung of Array.isArray(ladder) ? ladder : []) {
    const height = Number(rung?.height) || 0;
    const bitrateKbps = Number(rung?.bitrateKbps) || 0;
    if (!height || !bitrateKbps) continue;
    if (cap > 0 && height > cap) continue;
    const prev = byHeight.get(height);
    if (!prev || bitrateKbps < prev.bitrateKbps) byHeight.set(height, { height, bitrateKbps });
  }
  return [...byHeight.values()].sort((a, b) => b.height - a.height);
}

/** Highest rung the estimate sustains, or the lowest rung when it
 *  sustains none (still better than stalling at the current one). */
export function sustainableRung(ladder, estimateKbps, capHeight) {
  const rungs = cappedLadder(ladder, capHeight);
  if (!rungs.length) return null;
  const est = Number(estimateKbps) || 0;
  return rungs.find((r) => r.bitrateKbps <= est * AUTO_SUSTAIN_FACTOR) ||
    rungs[rungs.length - 1];
}

/**
 * One adaptive decision. Returns null (stay) or
 * { action: "up"|"down", targetHeight, estimateKbps, reason }.
 *
 * Signals: `estimateKbps` is the measured throughput EMA,
 * `connectionKbps` navigator.connection.downlink in kbps (0 when
 * unknown; quantized by the browser, so it pulls the estimate
 * down with slack and earns climbs only while measured throughput
 * is not collapsing), `bufferedAhead` seconds of
 * buffer in front of the playhead, `sinceSwitchMs` since the last
 * quality change of any kind.
 */
export function adaptiveQualityDecision({
  ladder = [],
  currentHeight = 0,
  capHeight = 0,
  estimateKbps = 0,
  connectionKbps = 0,
  bufferedAhead = 0,
  explicit = false,
  paused = false,
  ended = false,
  seamless = true,
  sinceSwitchMs = Infinity,
  playedSecs = 0,
  remainingSecs = 0,
} = {}) {
  if (explicit || paused || ended) return null;
  const current = Number(currentHeight) || 0;
  if (!current) return null;
  const rungs = cappedLadder(ladder, capHeight);
  if (!rungs.length) return null;

  // The manual cap is a hard ceiling even with no bandwidth signal:
  // a cap lowered in Settings mid-video (or a ladder fetched under
  // a higher cap) comes down at once, no cooldown.
  const cap = Number(capHeight) || 0;
  if (cap > 0 && current > cap) {
    return { action: "down", targetHeight: rungs[0].height, estimateKbps: 0, reason: "cap" };
  }
  if (rungs.length < 2) return null;

  const rawEstimate = Number(estimateKbps) || 0;
  let estimate = rawEstimate;
  const connection = Number(connectionKbps) || 0;
  if (connection > 0) {
    estimate = estimate > 0 ? Math.min(estimate, connection * 1.25) : connection;
  }
  if (!(estimate > 0)) return null;
  estimate = Math.round(estimate);
  // The browser downlink is quantized and can dip on its own; it
  // may pull the estimate down, but a downshift argued only by
  // downlink while measured throughput sustains the rendition and
  // the buffer is deep waits for real samples instead of skipping
  // rungs on a guess.
  const connectionOnlyDown = connection > 0 && rawEstimate > estimate;

  const currentRung = rungs.find((r) => r.height === current) ||
    rungs.reduce((near, r) =>
      Math.abs(r.height - current) < Math.abs(near.height - current) ? r : near, rungs[0]);
  const ahead = Number(bufferedAhead) || 0;

  // Down: the estimate cannot carry this rendition, or the buffer
  // is draining toward a stall at a bitrate the estimate barely
  // covers. Jump straight to the sustainable rung — stepping down
  // one rung at a time through a collapse just stalls repeatedly.
  const sustain = sustainableRung(rungs, estimate, capHeight);
  const cannotCarry = estimate < currentRung.bitrateKbps * AUTO_DOWN_FACTOR;
  const draining = ahead < 2.5 && estimate < currentRung.bitrateKbps * 1.3;
  // A held downshift falls through to the climb check: the same
  // deep buffer + downlink that argues against going down may
  // already earn going up.
  const downHeld =
    (connectionOnlyDown && rawEstimate >= currentRung.bitrateKbps && ahead >= 15) ||
    // Mirror case: measured estimate frozen low by a full buffer
    // while downlink says the link sustains this rendition. The
    // deep buffer is the proof either way; if the link really
    // collapsed, the buffer drains and this hold lifts.
    (connection >= currentRung.bitrateKbps && ahead >= 15) ||
    (sinceSwitchMs < AUTO_DOWN_COOLDOWN_MS && ahead >= 2);
  if (!downHeld && sustain && sustain.height < current && (cannotCarry || draining)) {
    // A connection-pulled estimate never skips below the rung the
    // measured estimate itself sustains.
    let targetHeight = sustain.height;
    if (connectionOnlyDown) {
      const rawSustain = sustainableRung(rungs, rawEstimate, capHeight);
      if (rawSustain && rawSustain.height < current) {
        targetHeight = Math.max(targetHeight, rawSustain.height);
      }
    }
    return {
      action: "down",
      targetHeight,
      estimateKbps: estimate,
      reason: draining && !cannotCarry ? "buffer" : "bandwidth",
    };
  }

  // Up: only on proven headroom, a healthy buffer and a cooldown
  // since the last switch, and never so near the end that the
  // switch costs more than it gains. The start-of-video ramp is
  // the engine's own path; this is mid-video recovery, so it also
  // waits until some of the video has actually played.
  const upCooldown = seamless ? AUTO_UP_COOLDOWN_MS : AUTO_UP_COOLDOWN_SRC_MS;
  if (sinceSwitchMs < upCooldown) return null;
  if (playedSecs < 10) return null;
  if (remainingSecs > 0 && remainingSecs < 25) return null;
  if (ahead < (seamless ? 8 : 15)) return null;
  const higher = rungs.filter((r) => r.height > current).reverse(); // lowest first
  // Downlink may also earn a climb (on the src path it is the only
  // signal that moves once the buffer is full), but only while the
  // measured estimate is not collapsing under the current rung.
  const upEstimate = estimate >= currentRung.bitrateKbps * AUTO_DOWN_FACTOR || ahead >= 25
    ? Math.max(estimate, connection)
    : estimate;
  let target = null;
  for (const rung of higher.slice(0, AUTO_MAX_UP_RUNGS)) {
    if (upEstimate >= rung.bitrateKbps * AUTO_UP_HEADROOM) target = rung;
  }
  if (target) {
    return { action: "up", targetHeight: target.height, estimateKbps: Math.round(upEstimate), reason: "bandwidth" };
  }
  // Buffer-earned climb: once the buffer is full Chromium stops
  // downloading ahead, so no fresh sample can ever raise the
  // estimate past the headroom bar — recovery would stick under
  // the cap forever on a fast network. A deep buffer earns one
  // rung when the estimate already sustains that rung at par (the
  // buffer supplies the headroom proof samples cannot); the
  // cushion absorbs a wrong guess, and downloading at the new
  // rung produces the real sample that confirms or reverses it.
  // An estimate under the next rung's bitrate never buffer-climbs:
  // that is a known-insufficient network, not missing evidence.
  if (higher.length && ahead >= 25 && estimate >= higher[0].bitrateKbps) {
    return { action: "up", targetHeight: higher[0].height, estimateKbps: estimate, reason: "buffer" };
  }
  return null;
}
