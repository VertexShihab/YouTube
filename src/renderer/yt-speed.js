// Shared playback-speed rules for watch, mini, PiP and Settings.
// Presets stay the quick picks; a custom value may be any rate from
// 0.1x to 8x (Shihab, 2026-12-27: type 1 for 1x, 2 for 2x, max 8).
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
export const MIN_SPEED = 0.1;
export const MAX_SPEED = 8;

/** Parses/clamps a stored or typed speed. Accepts "2", "2x", 2.5.
 *  Invalid input returns the fallback (itself normalized). */
export function normalizeSpeed(raw, fallback = 1) {
  const text = typeof raw === "string" ? raw.trim().replace(/x$/i, "") : raw;
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) {
    const f = Number(fallback);
    return Number.isFinite(f) && f > 0
      ? Math.round(Math.max(MIN_SPEED, Math.min(MAX_SPEED, f)) * 100) / 100
      : 1;
  }
  return Math.round(Math.max(MIN_SPEED, Math.min(MAX_SPEED, n)) * 100) / 100;
}

export function formatSpeed(rate) {
  return `${normalizeSpeed(rate)}x`;
}

/** Keyboard +/- stepping: presets inside their range, 0.25 steps
 *  beyond it so a custom 3x can walk to 8x and back. */
export function nextSpeed(rate, dir = 1) {
  const cur = normalizeSpeed(rate);
  if (dir > 0) {
    const preset = SPEEDS.find((s) => s > cur + 0.001);
    if (preset != null) return preset;
    return normalizeSpeed(cur + 0.25);
  }
  const preset = [...SPEEDS].reverse().find((s) => s < cur - 0.001);
  if (cur > SPEEDS[SPEEDS.length - 1] + 0.001) return normalizeSpeed(cur - 0.25);
  return preset ?? SPEEDS[0];
}

/** Keep voices natural at any rate where the engine supports it. */
export function preservePitch(media) {
  if (!media) return;
  try { media.preservesPitch = true; } catch { /* older engine */ }
  try { media.mozPreservesPitch = true; } catch { /* ignore */ }
  try { media.webkitPreservesPitch = true; } catch { /* ignore */ }
}

export function applySpeed(media, rate) {
  const speed = normalizeSpeed(rate);
  if (media) {
    preservePitch(media);
    media.playbackRate = speed;
  }
  return speed;
}
