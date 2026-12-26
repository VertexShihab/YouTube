// Feature 2 (media keys / Windows media overlay) + feature 19 (keep
// the screen on while playing).
//
// One controller owns both, bound to the live player session by
// yt-chrome's bindMediaSession() and cleared by closeSession():
//
//   - navigator.mediaSession: metadata (title / channel / artwork),
//     playbackState and position state (the overlay seek bar), and
//     the full action-handler set (play, pause, stop, prev, next,
//     seekbackward/forward/to). This is the surface Chromium maps to
//     the Windows System Media Transport Controls overlay.
//   - Native SMTC (Rust media_session.rs via window.desktop): in
//     WebView2 the page Media Session does not reliably reach the OS
//     overlay, so the same state is mirrored to a native SMTC
//     session and its button events come back as media-key events.
//     One owner rule: once the native side confirms it is live, the
//     page mediaSession is cleared so the two never fight over the
//     same keys / overlay tile. Outside Tauri (plain browser) the
//     page mediaSession stays in charge.
//   - Hardware media keys as keydown (MediaPlayPause, MediaTrackNext,
//     ...): the focused-window path when neither OS session claimed
//     the key. Skipped while the native session is live, because
//     Windows then delivers the key to SMTC and a keydown toggle on
//     top would cancel it out.
//   - Keep screen on: navigator.wakeLock ("screen") held only while
//     actually playing, re-acquired when the window becomes visible
//     again (the UA auto-releases it on hide), plus the native
//     SetThreadExecutionState mirror, which also covers the
//     hidden-to-tray mini player where a wake lock cannot be held.
//     Both release on pause / ended / close / pref off.
//
// Prefs (settings UI wires these; both default ON, "off" disables):
//   youtube.media-keys      media keys + overlay (page + native)
//   youtube.keep-screen-on  wake lock + native keep-awake
// After changing either key, dispatch window "yt:media-prefs"
// (the existing "yt:player-prefs" is honoured too) and the live
// session re-evaluates without a restart.

export const MEDIA_PREF_KEYS = {
  mediaKeys: "youtube.media-keys",
  keepScreenOn: "youtube.keep-screen-on",
};
export const MEDIA_PREFS_EVENT = "yt:media-prefs";

function prefOn(storage, key) {
  try { return !storage || storage.getItem(key) !== "off"; }
  catch { return true; }
}
export function mediaKeysEnabled(storage) {
  return prefOn(storage, MEDIA_PREF_KEYS.mediaKeys);
}
export function keepScreenOnEnabled(storage) {
  return prefOn(storage, MEDIA_PREF_KEYS.keepScreenOn);
}
export function setMediaKeysEnabled(storage, on) {
  try { storage?.setItem(MEDIA_PREF_KEYS.mediaKeys, on ? "on" : "off"); } catch { /* ignore */ }
}
export function setKeepScreenOnEnabled(storage, on) {
  try { storage?.setItem(MEDIA_PREF_KEYS.keepScreenOn, on ? "on" : "off"); } catch { /* ignore */ }
}

/** Hardware media key (KeyboardEvent.code or .key) -> action, or null. */
export function mediaKeyAction(codeOrKey) {
  switch (codeOrKey) {
    case "MediaPlayPause": return "toggle";
    case "MediaPlay": return "play";
    case "MediaPause": return "pause";
    case "MediaStop": return "stop";
    case "MediaTrackNext": return "nexttrack";
    case "MediaTrackPrevious": return "previoustrack";
    case "MediaFastForward": return "seekforward";
    case "MediaRewind": return "seekbackward";
    default: return null;
  }
}

/** MediaSession playbackState for a video-like {paused, ended}. */
export function playbackStateFor(video) {
  if (!video) return "none";
  if (video.ended) return "paused";
  return video.paused ? "paused" : "playing";
}

/**
 * Position state for setPositionState / the native timeline, or null
 * when there is no finite duration yet (loading, live). Position is
 * clamped into [0, duration]; a bogus rate falls back to 1.
 */
export function positionStateFor(video) {
  const duration = Number(video?.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const raw = Number(video?.currentTime);
  const position = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), duration) : 0;
  const rate = Number(video?.playbackRate);
  return { duration, position, playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1 };
}

const ACTIONS = [
  "play", "pause", "stop", "previoustrack", "nexttrack",
  "seekbackward", "seekforward", "seekto",
];
const VIDEO_EVENTS = [
  "play", "playing", "pause", "ended", "seeked",
  "durationchange", "loadedmetadata", "ratechange",
];

/**
 * deps (all injectable for the Node harness; defaults are the page's):
 *   navigator, document, window (prefs events), storage,
 *   MediaMetadata ctor, native ({update(payload|null)->Promise<bool>,
 *   keepAwake(on)->Promise<bool>, onKey(cb)->unsubscribe} or null),
 *   now() clock for the timeupdate throttle.
 */
export function createMediaController(deps = {}) {
  const nav = deps.navigator ?? globalThis.navigator;
  const doc = deps.document ?? globalThis.document;
  const win = deps.window ?? globalThis.window;
  const storage = deps.storage ?? globalThis.localStorage;
  const Metadata = deps.MediaMetadata ?? globalThis.MediaMetadata;
  const native = deps.native ?? null;
  const now = deps.now ?? (() => Date.now());

  let bound = null; // {details, thumb, video, handlers}
  let wakeSentinel = null;
  let wakeWanted = false;
  let nativeActive = false; // native SMTC confirmed live: it owns the overlay
  let nativeKeepAwake = false;
  let lastSyncAt = 0;
  let unsubNativeKey = null;

  const session = () => nav?.mediaSession || null;
  const playing = () => !!bound?.video && !bound.video.paused && !bound.video.ended;

  function dispatch(action, detail = {}) {
    const h = bound?.handlers;
    if (!h || !mediaKeysEnabled(storage)) return;
    if (action === "play") h.play?.();
    else if (action === "pause") h.pause?.();
    else if (action === "toggle") (playing() ? h.pause : h.play)?.();
    else if (action === "stop") (h.stop || h.pause)?.();
    else if (action === "previoustrack") h.prev?.();
    else if (action === "nexttrack") h.next?.();
    else if (action === "seekbackward") h.seekBy?.(-(detail.seekOffset || 10));
    else if (action === "seekforward") h.seekBy?.(detail.seekOffset || 10);
    else if (action === "seekto" && detail.seekTime != null) h.seekTo?.(detail.seekTime);
  }

  /* ---------------- page Media Session ---------------- */

  function paintPageSession() {
    const ms = session();
    if (!ms) return;
    if (!bound || !mediaKeysEnabled(storage) || nativeActive) {
      try { ms.metadata = null; } catch { /* ignore */ }
      try { ms.playbackState = "none"; } catch { /* ignore */ }
      for (const a of ACTIONS) {
        try { ms.setActionHandler(a, null); } catch { /* unsupported */ }
      }
      try { ms.setPositionState?.(); } catch { /* ignore */ }
      return;
    }
    try {
      ms.metadata = Metadata ? new Metadata({
        title: bound.details?.title || "",
        artist: bound.details?.channelName || "",
        album: "",
        artwork: bound.thumb
          ? [{ src: bound.thumb, sizes: "512x512", type: "image/jpeg" }]
          : [],
      }) : null;
    } catch { /* ignore */ }
    for (const a of ACTIONS) {
      try { ms.setActionHandler(a, (d) => dispatch(a, d || {})); }
      catch { /* unsupported action */ }
    }
    syncPageState();
  }

  function syncPageState() {
    const ms = session();
    if (!ms || !bound || nativeActive || !mediaKeysEnabled(storage)) return;
    try { ms.playbackState = playbackStateFor(bound.video); } catch { /* ignore */ }
    const pos = positionStateFor(bound.video);
    if (pos) {
      try { ms.setPositionState?.(pos); } catch { /* ignore */ }
    }
  }

  /* ---------------- native SMTC mirror ---------------- */

  function nativePayload() {
    if (!bound || !mediaKeysEnabled(storage)) return null;
    const pos = positionStateFor(bound.video);
    return {
      title: bound.details?.title || "",
      artist: bound.details?.channelName || "",
      album: "",
      artwork: bound.thumb || "",
      durationSecs: pos?.duration ?? 0,
      positionSecs: pos?.position ?? 0,
      playing: playing(),
    };
  }

  function pushNative() {
    if (!native?.update) return;
    let result;
    try { result = native.update(nativePayload()); } catch { return; }
    Promise.resolve(result).then((live) => {
      const was = nativeActive;
      nativeActive = !!live && !!bound;
      // One owner: native live -> clear the page session; native
      // gone (pref off / unsupported) -> page session takes back over.
      if (nativeActive !== was) paintPageSession();
    }).catch(() => { /* native is best-effort */ });
  }

  /* ---------------- keep screen on ---------------- */

  async function acquireWakeLock() {
    if (wakeSentinel || !nav?.wakeLock?.request) return;
    if (doc && doc.visibilityState && doc.visibilityState !== "visible") return;
    try {
      const sentinel = await nav.wakeLock.request("screen");
      if (!wakeWanted) { sentinel.release?.().catch?.(() => {}); return; }
      wakeSentinel = sentinel;
      sentinel.addEventListener?.("release", () => {
        if (wakeSentinel === sentinel) wakeSentinel = null;
      });
    } catch { /* NotAllowedError etc.: native mirror may still hold */ }
  }

  function releaseWakeLock() {
    const sentinel = wakeSentinel;
    wakeSentinel = null;
    try { sentinel?.release?.()?.catch?.(() => {}); } catch { /* ignore */ }
  }

  function syncKeepAwake() {
    wakeWanted = playing() && keepScreenOnEnabled(storage);
    if (wakeWanted) acquireWakeLock();
    else releaseWakeLock();
    if (native?.keepAwake && nativeKeepAwake !== wakeWanted) {
      nativeKeepAwake = wakeWanted;
      try { Promise.resolve(native.keepAwake(wakeWanted)).catch(() => {}); }
      catch { /* ignore */ }
    }
  }

  /* ---------------- sync + events ---------------- */

  function sync() {
    lastSyncAt = now();
    syncPageState();
    pushNative();
    syncKeepAwake();
  }

  const onVideoEvent = () => sync();
  const onTimeUpdate = () => {
    // Overlay position only needs ~1s granularity; timeupdate fires
    // ~4x/s and every sync is an IPC hop to the native session.
    if (now() - lastSyncAt >= 1000) sync();
  };
  const onVisibility = () => {
    // The UA releases the wake lock when hidden; drop the stale
    // sentinel (its release event may not be observed) and take
    // the lock back on return if playback never stopped.
    if (doc?.visibilityState === "hidden") wakeSentinel = null;
    else if (doc?.visibilityState === "visible" && wakeWanted) acquireWakeLock();
  };
  const onKeyDown = (e) => {
    if (!bound || nativeActive) return;
    const action = mediaKeyAction(e.code) || mediaKeyAction(e.key);
    if (!action || e.repeat) return;
    e.preventDefault?.();
    dispatch(action, { seekOffset: 10 });
  };
  const onPrefs = () => { paintPageSession(); sync(); };

  function attachListeners(video) {
    for (const ev of VIDEO_EVENTS) video.addEventListener?.(ev, onVideoEvent);
    video.addEventListener?.("timeupdate", onTimeUpdate);
    doc?.addEventListener?.("visibilitychange", onVisibility);
    doc?.addEventListener?.("keydown", onKeyDown, true);
    win?.addEventListener?.(MEDIA_PREFS_EVENT, onPrefs);
    win?.addEventListener?.("yt:player-prefs", onPrefs);
    if (native?.onKey && !unsubNativeKey) {
      try {
        unsubNativeKey = native.onKey((payload) => {
          if (!payload?.action) return;
          dispatch(payload.action, {
            seekOffset: payload.seekSecs != null ? Math.abs(payload.seekSecs) : 10,
            seekTime: payload.positionSecs,
          });
        }) || null;
      } catch { /* ignore */ }
    }
  }

  function detachListeners(video) {
    for (const ev of VIDEO_EVENTS) video?.removeEventListener?.(ev, onVideoEvent);
    video?.removeEventListener?.("timeupdate", onTimeUpdate);
    doc?.removeEventListener?.("visibilitychange", onVisibility);
    doc?.removeEventListener?.("keydown", onKeyDown, true);
    win?.removeEventListener?.(MEDIA_PREFS_EVENT, onPrefs);
    win?.removeEventListener?.("yt:player-prefs", onPrefs);
    // The native key subscription stays for the app's lifetime;
    // dispatch() no-ops while nothing is bound.
  }

  return {
    /** Bind (or rebind, next video) the live session. */
    bind({ details, thumb, video, handlers }) {
      const sameVideo = bound?.video === video;
      if (bound?.video && !sameVideo) detachListeners(bound.video);
      bound = { details, thumb, video, handlers };
      if (!sameVideo) attachListeners(video);
      paintPageSession();
      sync();
    },
    /** Session closed: overlay cleared, keys unbound, screen free. */
    clear() {
      if (bound?.video) detachListeners(bound.video);
      bound = null;
      nativeActive = false;
      paintPageSession();
      pushNative();
      syncKeepAwake();
    },
    /** Re-read prefs / playback state (settings toggle, PiP return). */
    refresh: onPrefs,
    /** Test/diagnostic snapshot. */
    snapshot() {
      return {
        bound: !!bound,
        playing: playing(),
        playbackState: playbackStateFor(bound?.video),
        nativeActive,
        wakeLockHeld: !!wakeSentinel,
        wakeWanted,
        nativeKeepAwake,
        mediaKeys: mediaKeysEnabled(storage),
        keepScreenOn: keepScreenOnEnabled(storage),
      };
    },
  };
}

/** Native adapter over the tauri-bridge desktop surface, or null. */
export function desktopNative(desktop = globalThis.window?.desktop) {
  if (!desktop?.mediaSessionUpdate) return null;
  return {
    update: (payload) => desktop.mediaSessionUpdate(payload),
    keepAwake: desktop.keepAwakeSet
      ? (on) => desktop.keepAwakeSet(on)
      : null,
    onKey: desktop.onMediaKey
      ? (cb) => desktop.onMediaKey(cb)
      : null,
  };
}

let shared = null;
/** The app-wide controller yt-chrome binds sessions to. */
export function mediaController() {
  if (!shared) shared = createMediaController({ native: desktopNative() });
  return shared;
}
