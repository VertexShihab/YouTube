// App-open splash screen for the RVX Theme settings.
//
// "Use as system splash" ON (default): the selected icon's dedicated
// splash plays — the converted RVX AnimatedVectorDrawable for the icons
// that ship one (splash-data.js + splash-anim.js), the static RVX splash
// art for the PNG icons, and the stock YouTube logo for "Stock".
// OFF: always the stock YouTube logo splash (no RVX animation).
//
// The overlay sits above everything, plays once, holds the last frame a
// moment, then fades out. Click / Esc skips it. Preview from Settings
// calls playSplash({ mode: "preview" }) to replay the selected icon.

import { getBranding, AVD_SPLASH_ICONS, STATIC_SPLASH_ICONS } from "./branding.js";
import { resolvedTheme } from "./theme.js";
import { createSplashPlayer } from "./splash-anim.js";

const FADE_MS = 300;
const MAX_BOOT_MS = 6000;
let current = null;

function reduceMotion() {
  try {
    return document.documentElement.classList.contains("reduce-motion");
  } catch {
    return false;
  }
}

/** Play the splash overlay once. Returns a promise resolved when the
 *  overlay has faded out (or was skipped). */
export function playSplash({ mode = "boot" } = {}) {
  if (typeof document === "undefined" || !document.body || typeof document.createElement !== "function") {
    return Promise.resolve();
  }
  if (current) current.cancel();
  const b = getBranding();
  const theme = resolvedTheme();
  const icon = b.icon;
  const reduce = reduceMotion();
  const useBranding = mode === "preview" ? true : b.systemSplash;

  let kind = "stock";
  if (useBranding) {
    if (icon === "original") kind = "stock";
    else if (AVD_SPLASH_ICONS.includes(icon)) kind = "avd";
    else if (STATIC_SPLASH_ICONS.includes(icon)) kind = "png";
  }

  const overlay = document.createElement("div");
  overlay.className = "yt-splash";
  overlay.dataset.kind = kind;
  overlay.dataset.icon = icon;
  overlay.setAttribute("role", "presentation");
  const art = document.createElement("div");
  art.className = "yt-splash-art";
  art.style.setProperty("--splash-scale", String((b.splashSize || 100) / 100));
  overlay.appendChild(art);
  document.body.appendChild(overlay);

  let resolveDone;
  const done = new Promise((res) => {
    resolveDone = res;
  });
  let finished = false;
  let player = null;
  let timer = 0;

  const onKey = (e) => {
    if (e.key === "Escape" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      cleanup();
    }
  };

  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try {
      player?.stop();
    } catch {
      /* ignore */
    }
    window.removeEventListener("keydown", onKey, true);
    overlay.classList.add("out");
    const kill = () => {
      overlay.remove();
      if (current && current.overlay === overlay) current = null;
      resolveDone();
    };
    setTimeout(kill, reduce ? 0 : FADE_MS);
  };

  const hold = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(cleanup, ms);
  };

  current = {
    overlay,
    cancel: () => {
      clearTimeout(timer);
      try {
        player?.stop();
      } catch {
        /* ignore */
      }
      window.removeEventListener("keydown", onKey, true);
      overlay.remove();
      if (!finished) {
        finished = true;
        resolveDone();
      }
      if (current && current.overlay === overlay) current = null;
    },
  };
  window.addEventListener("keydown", onKey, true);
  overlay.addEventListener("click", cleanup);
  // Safety net: a stalled rAF (hidden window) must never leave the
  // overlay covering the app forever.
  timer = setTimeout(cleanup, MAX_BOOT_MS);

  function showStock(ms) {
    art.innerHTML = "";
    const img = document.createElement("img");
    img.className = "yt-splash-stock";
    img.alt = "";
    img.src = theme === "light" ? "logo-light.png" : "logo-dark.png";
    art.appendChild(img);
    hold(ms);
  }

  if (kind === "avd") {
    import("./splash-data.js")
      .then(({ SPLASH, INTERPS }) => {
        if (finished) return;
        const key = icon === "squid_game" && theme === "light" ? "squid_game_light" : icon;
        const data = SPLASH.icons[key] || SPLASH.icons[icon];
        if (!data) {
          showStock(reduce ? 400 : 1100);
          return;
        }
        player = createSplashPlayer(art, data, INTERPS, {
          onDone: () => hold(reduce ? 200 : 380),
        });
        if (reduce) {
          player.seek(player.total);
          hold(250);
          return;
        }
        player.play();
      })
      .catch(() => {
        if (!finished) showStock(reduce ? 400 : 1100);
      });
  } else if (kind === "png") {
    const img = document.createElement("img");
    img.className = "yt-splash-img";
    img.alt = "";
    img.src = `assets/branding/splash/${icon}.png`;
    art.appendChild(img);
    hold(reduce ? 400 : 1250);
  } else {
    showStock(reduce ? 400 : 1100);
  }

  return done;
}

/** Boot entry: called from <head> module load in index.html. */
export function bootSplash() {
  return playSplash({ mode: "boot" });
}

if (typeof document !== "undefined" && document.body && typeof document.createElement === "function") {
  bootSplash();
}
