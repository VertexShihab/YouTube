// Shell system for the YouTube app on the AniFam shell (rounds 1-3):
// global toast, modal/menu layers with Esc + Ctrl+W ordering, route
// skeletons, empty/error states, offline retry timing, recent
// searches, locally stored watch positions (Continue Watching),
// appearance/general preferences and the shortcut map.
//
// Pure helpers are exported for Node tests; DOM functions guard on
// `document` so importing this module outside a browser is safe.

import { escapeHtml, isIncognito } from "./yt-state.js";
import { icon } from "./icons.js";
import { isAndroid } from "./yt-platform.js";
import { mediaRangeCache } from "./yt-cache.js";

/* ------------------------------ layers ------------------------------ */
// One stack for everything that sits over the page: anchored menus,
// the settings sheet, modals. Esc and Ctrl+W close the top layer
// only (AniFam app.js behaviour); the router clears the stack.

const layers = [];

export function registerLayer(close) {
  const layer = { close };
  layers.push(layer);
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
  };
}

export function layerCount() {
  return layers.length;
}

/** Closes the top layer. Returns true when a layer was closed. */
export function closeTopLayer() {
  const top = layers[layers.length - 1];
  if (!top) return false;
  top.close();
  return true;
}

export function closeAllLayers() {
  while (layers.length) layers[layers.length - 1].close();
}

/* ------------------------------- toast ------------------------------ */

let toastNode = null;
let toastTimer = null;

/**
 * Where overlays must live to be visible. In player fullscreen
 * only the fullscreen element's subtree renders, so a modal or
 * toast left on <body> is invisible until fullscreen exits
 * (Shihab: download popup in fullscreen only appeared after
 * leaving fullscreen). Move the node into the fullscreen
 * element while fullscreen, back to <body> after.
 */
export function overlayHost(doc = typeof document !== "undefined" ? document : null) {
  return doc?.fullscreenElement || doc?.body || null;
}

function placeOverlay(node) {
  const host = overlayHost();
  if (host && node.parentElement !== host) host.append(node);
}

/** Global toast, bottom centre, 3400ms (AniFam dom.js). */
export function toast(msg, ms = 3400) {
  if (typeof document === "undefined") return;
  if (toastNode) toastNode.remove();
  toastNode = document.createElement("div");
  toastNode.className = "toast";
  toastNode.setAttribute("role", "status");
  toastNode.textContent = msg;
  placeOverlay(toastNode);
  const node = toastNode;
  const onFsChange = () => { if (node.isConnected) placeOverlay(node); };
  document.addEventListener?.("fullscreenchange", onFsChange);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    document.removeEventListener?.("fullscreenchange", onFsChange);
    node.remove();
    if (toastNode === node) toastNode = null;
  }, ms);
}

/* ------------------------------- modal ------------------------------ */

/**
 * Modal over #modal-root (AniFam .modal-backdrop / .modal shapes).
 * actions: [{ label, primary, danger, onClick }] — onClick returning
 * false keeps the modal open. Backdrop click and Esc/Ctrl+W close.
 * onClose runs once, however the modal closes (action, backdrop,
 * Esc/Ctrl+W layer close, or the returned close()).
 */
export function openModal({ title = "", bodyHtml = "", actions = [], small = false, className = "", width = 0, maxHeight = 0, onClose = null } = {}) {
  if (typeof document === "undefined") { onClose?.(); return () => {}; }
  const root = document.getElementById("modal-root");
  if (!root) { onClose?.(); return () => {}; }
  // Fullscreen: the modal must sit inside the fullscreen element
  // or it renders behind it (invisible until fullscreen exits).
  placeOverlay(root);
  const onFsChange = () => placeOverlay(root);
  document.addEventListener?.("fullscreenchange", onFsChange);
  root.hidden = false;
  const sizeStyle = [
    width > 0 ? `width:min(${Math.round(width)}px,100%)` : "",
    maxHeight > 0 ? `max-height:min(${Math.round(maxHeight)}px,92vh)` : "",
  ].filter(Boolean).join(";");
  root.innerHTML =
    `<div class="modal-backdrop"><div class="modal${small ? " small" : ""}${className ? ` ${escapeHtml(className)}` : ""}"${sizeStyle ? ` style="${sizeStyle}"` : ""} role="dialog" aria-modal="true">` +
    (title ? `<h2 class="m-title">${escapeHtml(title)}</h2>` : "") +
    `<div class="m-body">${bodyHtml}</div>` +
    (actions.length
      ? `<div class="m-row right">${actions
          .map(
            (a, i) =>
              `<button type="button" class="btn${a.primary ? " primary" : ""}${a.danger ? " danger" : ""}" data-modal-action="${i}">${escapeHtml(a.label)}</button>`
          )
          .join("")}</div>`
      : "") +
    `</div></div>`;
  let unregister = () => {};
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    unregister();
    document.removeEventListener?.("fullscreenchange", onFsChange);
    root.hidden = true;
    root.innerHTML = "";
    // Back home so the next non-fullscreen modal is not stranded
    // inside the (now windowed) player root.
    if (!document.fullscreenElement) placeOverlay(root);
    onClose?.();
  };
  unregister = registerLayer(close);
  root.querySelector(".modal-backdrop").addEventListener("mousedown", (e) => {
    if (e.target.classList.contains("modal-backdrop")) close();
  });
  root.querySelectorAll("[data-modal-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = actions[Number(btn.dataset.modalAction)];
      if (!action || action.onClick?.() !== false) close();
    });
  });
  root.querySelector("[data-modal-action]")?.focus();
  return close;
}

/** Promise confirm dialog; resolves true/false. Esc, Ctrl+W and
 *  backdrop click resolve false too — the promise never hangs
 *  waiting for a button that will not be clicked. */
export function confirmModal({ title, body = "", confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false }) {
  if (typeof document === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title,
      small: true,
      bodyHtml: body ? `<p class="m-sub">${escapeHtml(body)}</p>` : "",
      actions: [
        { label: cancelLabel, onClick: () => finish(false) },
        { label: confirmLabel, primary: !danger, danger, onClick: () => finish(true) },
      ],
      onClose: () => finish(false),
    });
  });
}

/* -------------------------------- menu ------------------------------ */

/**
 * Anchored menu under `anchor`, right-aligned and kept on screen
 * (AniFam dom.js openAt). items: [{ label, icon, hint, danger,
 * onClick }] or { divider: true }.
 */
export function openMenu(anchor, items, { width = 252 } = {}) {
  if (typeof document === "undefined" || !anchor) return () => {};
  const menu = document.createElement("div");
  menu.className = "popover yt-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = items
    .map((item, i) => {
      if (item.divider) return `<div class="yt-menu-divider"></div>`;
      if (item.section) return `<div class="yt-menu-section">${escapeHtml(item.section)}</div>`;
      if (item.header) {
        const h = item.header;
        // Same picture as the notch/Profile page: keep its real
        // format/animation; the served URL stays as the fallback.
        const photo = h.photo ? profilePhotoUrl(h.photo) : "";
        const ava = photo
          ? `<img class="yt-menu-head-ava" src="${escapeHtml(photo)}" alt="" decoding="async" referrerpolicy="no-referrer"` +
            (photo !== h.photo ? ` data-ava-fallback="${escapeHtml(h.photo)}"` : "") +
            ` data-ava-name="${escapeHtml(h.name || "YouTube")}" />`
          : initialDisc(h.name || "YouTube");
        return (
          `<div class="yt-menu-head">${ava}<div class="yt-menu-head-text">` +
          `<span class="yt-menu-head-name">${escapeHtml(h.name || "")}</span>` +
          (h.sub ? `<span class="yt-menu-head-sub">${escapeHtml(h.sub)}</span>` : "") +
          `</div></div><div class="yt-menu-divider"></div>`
        );
      }
      return (
        `<button type="button" class="yt-menu-item${item.danger ? " danger" : ""}" data-menu-item="${i}" role="menuitem">` +
        (item.icon ? `<span class="yt-menu-ico">${icon(item.icon, 16)}</span>` : "") +
        `<span class="yt-menu-label">${escapeHtml(item.label)}</span>` +
        (item.hint ? `<span class="yt-menu-hint">${escapeHtml(item.hint)}</span>` : "") +
        `</button>`
      );
    })
    .join("");
  menu.style.position = "fixed";
  menu.style.width = width + "px";
  menu.style.zIndex = "210";
  document.body.append(menu);
  // Header photo: format-preserving URL first, the served URL
  // once if that fails, then the initial disc — never a broken img.
  menu.querySelectorAll("img.yt-menu-head-ava").forEach((img) => {
    img.addEventListener("error", () => {
      const fallback = img.dataset.avaFallback;
      if (fallback && img.getAttribute("src") !== fallback) {
        delete img.dataset.avaFallback;
        img.src = fallback;
        return;
      }
      const holder = document.createElement("span");
      holder.innerHTML = initialDisc(img.dataset.avaName || "YouTube");
      img.replaceWith(holder.firstElementChild);
    });
  });
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(12, Math.min(r.right - width, window.innerWidth - width - 12)) + "px";
  menu.style.maxHeight = Math.max(160, window.innerHeight - 24) + "px";
  menu.style.overflowY = "auto";
  menu.style.overflowX = "hidden";
  menu.style.overscrollBehavior = "contain";
  menu.style.top = Math.max(12, Math.min(r.bottom + 8, window.innerHeight - menu.offsetHeight - 16)) + "px";

  let unregister = () => {};
  const close = () => {
    unregister();
    document.removeEventListener("mousedown", onOutside, true);
    menu.remove();
  };
  const onOutside = (e) => {
    if (!menu.contains(e.target) && !anchor.contains(e.target)) close();
  };
  unregister = registerLayer(close);
  setTimeout(() => document.addEventListener("mousedown", onOutside, true), 0);
  menu.querySelectorAll("[data-menu-item]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = items[Number(btn.dataset.menuItem)];
      close();
      item?.onClick?.();
    });
  });
  menu.querySelector("[data-menu-item]")?.focus();
  return close;
}

/* ----------------------------- skeletons ---------------------------- */
// Shaped like the final layout (AniFam dom.js skeletons, 16:9 cards
// instead of 2:3 posters). HTML strings; pages paint these first.

const skCards = (n, cls = "yt-card") =>
  Array.from(
    { length: n },
    () =>
      `<div class="${cls} sk"><div class="sk-thumb"></div><div class="sk-line"></div><div class="sk-line short"></div></div>`
  ).join("");

export function skeletonHome() {
  return (
    `<div class="yt-home">` +
    `<div class="hero sk"><div class="hero-info"><div class="sk-line wide"></div><div class="sk-line"></div><div class="sk-line short"></div></div></div>` +
    `<div class="section"><div class="yt-feed-grid">${skCards(8)}</div></div>` +
    `</div>`
  );
}

export function skeletonGridPage(title = "") {
  return (
    `<div class="yt-page">` +
    (title ? `<h1 class="yt-page-title">${escapeHtml(title)}</h1>` : "") +
    `<div class="yt-grid">${skCards(12)}</div></div>`
  );
}

export function skeletonRowsPage(title = "") {
  const rows = Array.from(
    { length: 6 },
    () => `<div class="yt-row-item sk"><div class="sk-thumb sk-row-thumb"></div><div class="yt-row-info"><div class="sk-line"></div><div class="sk-line short"></div></div></div>`
  ).join("");
  return `<div class="yt-page">${title ? `<h1 class="yt-page-title">${escapeHtml(title)}</h1>` : ""}<div class="yt-search-results">${rows}</div></div>`;
}

export function skeletonShorts() {
  const cards = Array.from(
    { length: 10 },
    () => `<div class="yt-short-card sk"><div class="sk-thumb sk-short-thumb"></div><div class="sk-line"></div></div>`
  ).join("");
  return `<div class="yt-page"><h1 class="yt-page-title">Shorts</h1><div class="yt-shorts-grid">${cards}</div></div>`;
}

export function skeletonProfile() {
  return (
    `<div class="yt-page yt-profile sk">` +
    `<div class="sk-block tall"></div><div class="sk-block"></div><div class="sk-block"></div></div>`
  );
}

export function skeletonWatch() {
  return (
    `<div class="yt-page yt-watch"><div class="yt-watch-main">` +
    `<div class="sk-thumb sk-watch-thumb"></div><div class="sk-line wide"></div><div class="sk-line short"></div>` +
    `</div><aside class="yt-watch-side"><div class="sk-line title"></div>${skCards(4, "yt-related")}</aside></div>`
  );
}

/* --------------------------- empty / error -------------------------- */

/** Quiet empty state (AniFam Design A): icon, title, one sentence, one action. */
export function emptyState({ iconName = "compass", title, sub = "", actionLabel = "", actionId = "yt-empty-action" }) {
  return (
    `<div class="quiet-empty">` +
    `<div class="qe-icon">${icon(iconName, 24)}</div>` +
    `<h2>${escapeHtml(title)}</h2>` +
    (sub ? `<p>${escapeHtml(sub)}</p>` : "") +
    (actionLabel ? `<button type="button" class="btn primary" id="${escapeHtml(actionId)}">${escapeHtml(actionLabel)}</button>` : "") +
    `</div>`
  );
}

const ALERT_ICON = icon("warning", 24);

/** Error state with Retry (AniFam dom.js errorState). */
export function errorState({ title = "Something went wrong", message = "", offline = false, retryLabel = "Retry" } = {}) {
  return (
    `<div class="state" role="alert">` +
    `<div class="state-icon">${offline ? icon("bolt", 24) : ALERT_ICON}</div>` +
    `<h2>${escapeHtml(offline ? "You're offline" : title)}</h2>` +
    `<p class="muted">${escapeHtml(
      message ||
        (offline
          ? "YouTube couldn't be reached. Downloaded videos are still in Downloads."
          : "This page couldn't load. Check your connection and try again.")
    )}</p>` +
    `<button type="button" class="btn primary state-retry" data-retry><span class="state-retry-ico">${icon("refresh", 16)}</span><span>${escapeHtml(retryLabel)}</span></button>` +
    (offline ? `<a class="btn state-downloads" href="#/downloads">Open Downloads</a>` : "") +
    (offline ? `<p class="muted" data-retry-countdown></p>` : "") +
    `</div>`
  );
}

/** Wires [data-retry] and the empty-state action inside root. */
export function wireStateActions(root, { onRetry, onAction } = {}) {
  root.querySelector("[data-retry]")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const label = btn.querySelector("span:last-child");
    if (label) label.textContent = "Retrying…";
    onRetry?.();
  });
  if (onAction) root.querySelector("#yt-empty-action")?.addEventListener("click", onAction);
}

/* ------------------------------- offline ---------------------------- */

export const OFFLINE_RETRY_DELAYS = [5, 10, 15, 20, 30];

export function isOfflineError(err) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const msg = String((err && err.message) || err || "");
  return /offline|network|failed to fetch|connection|timed? ?out|dns|unreachable/i.test(msg);
}

/* --------------------------- recent searches ------------------------ */

const RECENT_KEY = "youtube.recent-searches";
export const RECENT_MAX = 8;

function storage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function listRecentSearches(store = storage()) {
  try {
    const list = JSON.parse(store?.getItem(RECENT_KEY) || "[]");
    return Array.isArray(list) ? list.filter((s) => typeof s === "string" && s).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function addRecentSearch(query, store = storage()) {
  const q = String(query || "").trim();
  if (isIncognito()) return listRecentSearches(store); // incognito: no search history writes
  if (!q) return listRecentSearches(store);
  const list = [q, ...listRecentSearches(store).filter((s) => s.toLowerCase() !== q.toLowerCase())].slice(0, RECENT_MAX);
  try {
    store?.setItem(RECENT_KEY, JSON.stringify(list));
  } catch { /* ignore */ }
  return list;
}

export function clearRecentSearches(store = storage()) {
  try {
    store?.removeItem(RECENT_KEY);
  } catch { /* ignore */ }
}

/* --------------------------- watch positions ------------------------ */
// The backend stores no resume positions, so the renderer keeps them
// locally: the watch page saves progress, Home shows Continue
// Watching from it, and the card resumes with ?t=<seconds>.

const POSITIONS_KEY = "youtube.watch-positions";
export const POSITIONS_MAX = 24;

export function listPositions(store = storage()) {
  try {
    const map = JSON.parse(store?.getItem(POSITIONS_KEY) || "{}");
    return map && typeof map === "object" && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
}

/** Saves progress for a video; finished/near-start videos are dropped.
 *  Keep from 5s in (a short music video watched a little still
 *  belongs in Continue Watching) until 95% watched. The old
 *  "last 15 seconds" rule dropped a 3-minute song at 2:50 (94%)
 *  and the 10s floor dropped short partial watches entirely. */
export function savePosition(video, seconds, store = storage()) {
  if (isIncognito()) return; // incognito: no resume/history writes
  const v = video || {};
  const id = v.id || v.videoId;
  if (!id) return;
  const t = Math.floor(Number(seconds) || 0);
  const dur = Math.floor(Number(v.durationSecs) || 0);
  const map = listPositions(store);
  if (t < 5 || (dur > 0 && (t >= dur * 0.95 || dur - t < 3))) {
    delete map[id];
  } else {
    map[id] = {
      id,
      t,
      durationSecs: dur,
      title: v.title || "",
      channelName: v.channelName || "",
      channelId: v.channelId || "",
      channelThumbnails: Array.isArray(v.channelThumbnails) ? v.channelThumbnails.slice(0, 4) : [],
      thumb: v.thumb || "",
      updated: Date.now(),
    };
  }
  const entries = Object.values(map).sort((a, b) => b.updated - a.updated).slice(0, POSITIONS_MAX);
  try {
    store?.setItem(POSITIONS_KEY, JSON.stringify(Object.fromEntries(entries.map((e) => [e.id, e]))));
  } catch { /* ignore */ }
}

export function getPosition(id, store = storage()) {
  return listPositions(store)[id] || null;
}

/** Continue Watching entries, newest first, with a progress fraction. */
export function listContinue(store = storage()) {
  return Object.values(listPositions(store))
    .filter((e) => e.t >= 5 && (!e.durationSecs || (e.t < e.durationSecs * 0.95 && e.durationSecs - e.t >= 3)))
    .sort((a, b) => b.updated - a.updated)
    .map((e) => ({ ...e, progress: e.durationSecs ? Math.min(1, e.t / e.durationSecs) : 0 }));
}

/* ------------------------------ preferences ------------------------- */

export const PREF_KEYS = {
  reduceMotion: "youtube.reduce-motion",
  autostart: "youtube.autostart",
  closeToTray: "youtube.close-to-tray",
};

export function getPref(key, store = storage()) {
  try {
    return store?.getItem(key) === "on";
  } catch {
    return false;
  }
}

export function setPref(key, on, store = storage()) {
  try {
    store?.setItem(key, on ? "on" : "off");
  } catch { /* ignore */ }
}

/** Applies the reduce-motion preference (body.reduce-motion, AniFam). */
export function applyReduceMotion() {
  if (typeof document === "undefined") return;
  document.body.classList.toggle("reduce-motion", getPref(PREF_KEYS.reduceMotion));
}

/** Keys Reset settings clears: preferences only, never sign-in,
 *  downloads, watch positions or recent searches. */
export const RESETTABLE_KEYS = [
  "youtube.theme",
  "youtube.font",
  "youtube.accent",
  "youtube.accent.meta",
  "youtube.accent-mode",
  "youtube.accent-custom",
  "youtube.theme-preset",
  "youtube.rvx",
  "youtube.accent.bg",
  "youtube.sidebar-state",
  "yt.max-height",
  "yt.sponsorblock",
  "yt.dearrow",
  "yt.autoplay-next",
  "yt.proxy.v1",
  "youtube.media-keys",
  "youtube.keep-screen-on",
  PREF_KEYS.reduceMotion,
  PREF_KEYS.autostart,
  PREF_KEYS.closeToTray,
];

export function resetSettings(store = storage()) {
  try {
    const prefs = JSON.parse(store?.getItem("youtube.player.prefs") || "{}");
    delete prefs.seekPreview;
    delete prefs.speed; delete prefs.aspect;
    delete prefs.subStyle; delete prefs.subPos; delete prefs.audioPref; delete prefs.autoPip;
    delete prefs.playbackDiagnostics;
    store?.setItem("youtube.player.prefs", JSON.stringify(prefs));
  } catch { /* ignore */ }
  for (const key of RESETTABLE_KEYS) {
    try {
      store?.removeItem(key);
    } catch { /* ignore */ }
  }
}

/* ------------------------------ shortcuts --------------------------- */

/** Ctrl+1..7 sidebar routes, in sidebar order (AniFam app.js). */
export const NAV_ROUTES = ["#/", "#/shorts", "#/subscriptions", "#/library", "#/history", "#/downloads", "#/profile"];

/**
 * Maps a keydown-like event to a shell action, or null.
 * Actions: nav:<hash>, settings, theme, reload, sidebar, search,
 * close-layer, fullscreen (F11).
 */
export function shortcutAction(e) {
  if (!e) return null;
  if (e.key === "F11" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) return "fullscreen";
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return null;
  const key = String(e.key || "");
  if (/^[1-7]$/.test(key) && !e.shiftKey) return `nav:${NAV_ROUTES[Number(key) - 1]}`;
  switch (key.toLowerCase()) {
    case ",":
      return "settings";
    case "d":
      return "theme";
    case "r":
      return "reload";
    case "b":
      return "sidebar";
    case "k":
      return "search";
    case "w":
      return "close-layer";
    default:
      return null;
  }
}

/* ------------------------------- avatars ---------------------------- */
// List data carries no channel avatar, so cards and the account chip
// use a deterministic initial disc (the concept's look) instead of a
// fake photo. Real avatar URLs are used wherever the backend has one.

export function channelInitial(name) {
  const clean = String(name || "").trim().replace(/^@/, "");
  return clean ? clean[0].toUpperCase() : "?";
}

const AVATAR_HUES = [350, 20, 45, 140, 175, 205, 255, 290, 320];

export function avatarHue(name) {
  let h = 0;
  for (const ch of String(name || "youtube")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_HUES[h % AVATAR_HUES.length];
}

export function initialDisc(name, cls = "yt-initial") {
  return `<span class="${cls}" style="--disc-hue:${avatarHue(name)}" aria-hidden="true">${escapeHtml(channelInitial(name))}</span>`;
}

/* Channel avatar cache: history/continue items often carry no
   avatar while the same channel's feed cards do (and the reverse
   after a refresh). Remember every avatar URL seen, keyed by
   channel id and by name, persisted across launches, so a card
   missing its own avatar borrows the channel's known one instead
   of falling back to the initial disc. Bounded, oldest out. */
export const CHANNEL_AVATAR_KEY = "youtube.channel-avatars.v1";
const CHANNEL_AVATAR_MAX = 300;
let channelAvatars = null; // Map key -> url, insertion order = age

function loadChannelAvatars(store) {
  if (channelAvatars) return channelAvatars;
  channelAvatars = new Map();
  try {
    const raw = JSON.parse(store?.getItem(CHANNEL_AVATAR_KEY) || "[]");
    if (Array.isArray(raw)) {
      for (const [key, url] of raw) {
        if (typeof key === "string" && key && typeof url === "string" && /^https:\/\//.test(url)) {
          channelAvatars.set(key, url);
        }
      }
    }
  } catch { /* cache is best-effort */ }
  return channelAvatars;
}

const avatarKeys = (video) => {
  const keys = [];
  const id = String(video?.channelId || "").trim();
  const name = String(video?.channelName || "").trim().toLowerCase();
  if (id) keys.push(`id:${id}`);
  if (name) keys.push(`name:${name}`);
  return keys;
};

/* Persisting is debounced: rendering a feed remembers one avatar
   per card, and each write used to JSON-stringify the whole map
   (up to 300 entries) into localStorage synchronously mid-render.
   The in-memory map is the live copy; the disk copy catches up
   once, 800ms after the last new avatar, and on pagehide. */
let avatarWriteTimer = null;
let avatarWriteStore = null;
let avatarWriteEpoch = null;
/* Sign-out / cache-clear bumps this epoch when it removes the
   avatar copy, so a debounced write scheduled before the clear
   cannot resurrect the previous account's avatars after it. */
export const CHANNEL_AVATAR_EPOCH_KEY = "youtube.channel-avatars.epoch";
const avatarEpoch = (store) => { try { return store?.getItem(CHANNEL_AVATAR_EPOCH_KEY) || ""; } catch { return ""; } };
export function flushChannelAvatars() {
  if (avatarWriteTimer !== null) { clearTimeout(avatarWriteTimer); avatarWriteTimer = null; }
  if (!channelAvatars || !avatarWriteStore) return;
  const store = avatarWriteStore;
  avatarWriteStore = null;
  if (avatarEpoch(store) !== avatarWriteEpoch) { channelAvatars = null; return; }
  try {
    store?.setItem(CHANNEL_AVATAR_KEY, JSON.stringify([...channelAvatars.entries()]));
  } catch { /* ignore */ }
}
function scheduleAvatarWrite(store) {
  avatarWriteStore = store;
  avatarWriteEpoch = avatarEpoch(store);
  if (avatarWriteTimer !== null) return;
  avatarWriteTimer = setTimeout(flushChannelAvatars, 800);
  if (typeof window !== "undefined" && typeof window.addEventListener === "function"
      && !scheduleAvatarWrite.pagehideWired) {
    scheduleAvatarWrite.pagehideWired = true;
    window.addEventListener("pagehide", flushChannelAvatars);
  }
}

export function rememberChannelAvatar(video, url, store = storage()) {
  if (!url || !/^https:\/\//.test(url) || isIncognito()) return;
  const keys = avatarKeys(video);
  if (!keys.length) return;
  const map = loadChannelAvatars(store);
  let changed = false;
  for (const key of keys) {
    if (map.get(key) !== url) {
      map.delete(key);
      map.set(key, url);
      changed = true;
    }
  }
  if (!changed) return;
  while (map.size > CHANNEL_AVATAR_MAX) map.delete(map.keys().next().value);
  scheduleAvatarWrite(store);
}

export function cachedChannelAvatar(video, store = storage()) {
  const map = loadChannelAvatars(store);
  for (const key of avatarKeys(video)) {
    const url = map.get(key);
    if (url) return url;
  }
  return "";
}

/** Test hook: drop the in-memory avatar cache. */
export function resetChannelAvatars() {
  flushChannelAvatars();
  channelAvatars = null;
}

/* Google image-serving params (`=s176-c-k-c0x00ffffff-no-rj`, the
   form YouTube hands out for account/channel photos) flatten the
   picture: `k` kills animation, `rj` forces JPEG (first frame
   only, no transparency), `rp` forces PNG (no animated PNG),
   `rh` forces MP4, `a#` picks one frame, and `c0x…`/`bc0x…` fill
   transparency with a solid colour. Dropping just those tokens
   and keeping size/crop serves the picture as uploaded — an
   animated GIF stays an animated GIF (`=s96-c` on a Google
   account photo answers image/gif with every frame), a PNG keeps
   its transparency, a JPG stays a JPG. `rg`/`rw`/`rwa` already
   carry animation, so they are kept. Pure. */
const STATIC_IMAGE_TOKEN = /^(?:k|rj|rp|rh|a\d+|(?:b?c|pc)0x[0-9a-f]+)$/i;

function parseGoogleImageUrl(u) {
  const m = u.match(
    /^((?:https?:)?\/\/(?:[^/?#]*\.)?(?:googleusercontent\.com|ggpht\.com)\/[^?#]*?)=([^?#]+)([?#].*)?$/i,
  );
  if (!m) return null;
  return { base: m[1], tokens: m[2].split("-").filter(Boolean), suffix: m[3] || "" };
}

function buildGoogleImageUrl({ base, tokens, suffix }) {
  return tokens.length ? `${base}=${tokens.join("-")}${suffix}` : `${base}${suffix}`;
}

/** The account/profile photo URL with animation- and
    format-stripping params removed (see above), so the notch and
    the Profile page show the picture as uploaded. Non-Google
    URLs (a direct .gif/.jpg/.png) pass through untouched. Pure. */
export function profilePhotoUrl(url) {
  const u = String(url || "");
  const parsed = parseGoogleImageUrl(u);
  if (!parsed) return u;
  const tokens = parsed.tokens.filter((t) => !STATIC_IMAGE_TOKEN.test(t));
  return tokens.length === parsed.tokens.length
    ? u
    : buildGoogleImageUrl({ ...parsed, tokens });
}

/** A sized variant of a googleusercontent avatar URL (`=s88-…`),
    used as the one retry when the backend's size 404s. The retry
    keeps the uploaded format/animation instead of re-adding the
    static `-k-…-rj` suffix. "" when the URL carries no size
    suffix to rewrite. Pure. */
export function avatarSizedVariant(url, size = 88) {
  const u = String(url || "");
  const parsed = parseGoogleImageUrl(u);
  if (!parsed || !parsed.tokens.some((t) => /^s\d+$/i.test(t))) return "";
  const tokens = parsed.tokens
    .filter((t) => !STATIC_IMAGE_TOKEN.test(t))
    .map((t) => (/^s\d+$/i.test(t) ? `s${size}` : t));
  if (!tokens.some((t) => /^(?:c|cc|ci)$/i.test(t))) {
    tokens.splice(tokens.findIndex((t) => /^s\d+$/i.test(t)) + 1, 0, "c");
  }
  const next = buildGoogleImageUrl({ ...parsed, tokens });
  return next !== u ? next : "";
}

/* --------------------------------- hero ----------------------------- */

/** Hero slides: feed videos in order (signed-in feed first), max 8,
 *  deduped, shorts and thumbnail-less videos left out. The first
 *  loose shelf can hold only a couple of videos before a Shorts
 *  shelf interrupts it (the 2-dot hero in Shihab's screenshot), so
 *  keep filling from later shelves until the hero is full instead
 *  of stopping at the first shelf with usable videos. */
export function heroSlides(page, max = 8) {
  // Android (RVX home): no featured hero card. Returning [] also keeps
  // the feed's top videos out of the hero-id exclusion list, so they
  // paint as normal cards in the first block instead of vanishing.
  if (isAndroid()) return [];
  const shelves = Array.isArray(page?.shelves) ? page.shelves : [];
  const seen = new Set();
  const slides = [];
  for (const shelf of shelves) {
    // A Shorts shelf's items are Shorts even when an item's own
    // isShort flag is missing; never promote one into the hero.
    if (shelf?.kind === "shorts" || /^shorts$/i.test(String(shelf?.title || "").trim())) continue;
    for (const v of shelf?.videos || []) {
      if (!v?.id || v.isShort || seen.has(v.id)) continue;
      if (!Array.isArray(v.thumbnails) || !v.thumbnails.some((t) => t?.url)) continue;
      seen.add(v.id);
      slides.push(v);
      if (slides.length >= max) return slides;
    }
  }
  return slides;
}

/* ---------------------------- settings search ----------------------- */

/** Filters settings entries [{page, label, hint}] by query words. */
export function matchSettings(entries, query) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return entries.slice();
  return entries.filter((entry) => {
    const hay = `${entry.page} ${entry.label} ${entry.hint || ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/* ------------------------- page enter / images ---------------------- */

/** Page-enter stagger + image fade for freshly painted content.
 *  The enter animation runs ONCE per page element: paintPage is
 *  called again for in-place updates (Continue Watching landing,
 *  a feed append, a refresh merge) and restarting the 320ms
 *  translateY(18px) there made the whole page jump/flicker on
 *  every one of those (fix4 harness: 4 restarts on first load). */
export function paintPage(root) {
  if (!root || typeof document === "undefined") return;
  const page = root.firstElementChild;
  if (page && !page.dataset.pageEntered &&
      !document.body.classList.contains("reduce-motion")) {
    page.dataset.pageEntered = "1";
    page.classList.add("page-enter");
  }
  root.querySelectorAll("img:not(.img-fade)").forEach((img) => {
    img.classList.add("img-fade");
    const done = () => img.classList.add("loaded");
    if (img.complete) done();
    else {
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", () => {
        img.classList.add("img-broken");
        done();
      }, { once: true });
    }
  });
}

/* --------------------------- stream prewarm ------------------------ */

/** The stream playback would start on: highest dash_pair at or
 *  under the start cap (720p desktop, 480p Android — matching
 *  the player's network-adaptive start), H.264 first on Android
 *  (hardware decode), else the lowest rendition above the cap,
 *  else any progressive. Pure. */
export function pickStartStream(streams, android = isAndroid()) {
  const list = (Array.isArray(streams) ? streams : []).filter((s) => s && s.url);
  const pairs = list.filter((s) => s.kind === "dash_pair");
  const pool = pairs.length ? pairs : list.filter((s) => s.kind !== "hls");
  if (!pool.length) return list[0] || null;
  const cap = android ? 480 : 720;
  const rank = (s) => {
    const mime = String(s.mime || "");
    if (android) return mime.includes("avc1") ? 0 : mime.includes("vp9") || mime.includes("vp09") ? 1 : 2;
    return mime.includes("vp9") || mime.includes("vp09") ? 0 : mime.includes("avc1") ? 1 : 2;
  };
  const best = (items) => items.reduce((a, b) => {
    const ah = a.height || 0;
    const bh = b.height || 0;
    if (bh !== ah) return bh > ah ? b : a;
    return rank(b) < rank(a) ? b : a;
  });
  const under = pool.filter((s) => (s.height || 0) <= cap);
  if (under.length) return best(under);
  return pool.reduce((a, b) => ((b.height || 0) < (a.height || 0) ? b : a));
}

const prewarmed = new Set();
/** First span retained for the player: init + index + the first
 *  segment at the Android/desktop start rendition. */
export const PREWARM_SPAN_BYTES = 1024 * 1024;
/** Warm the loopback proxy + upstream connection for a video's
 *  start stream before the click/attach needs it: register the
 *  stream, pull the first span through the proxy and RETAIN it
 *  in the media range cache, so the MSE engine's init/index/
 *  first-segment fetches slice from memory instead of paying
 *  the network again after the tap. Once per stream URL; every
 *  failure is silent (the real attach retries the same path).
 *  Returns true when it ran. */
export async function prewarmStream(api, streams, fetchFn) {
  const stream = pickStartStream(streams);
  if (!stream || !api?.streamProxy || prewarmed.has(stream.url)) return false;
  prewarmed.add(stream.url);
  if (prewarmed.size > 40) prewarmed.clear();
  try {
    const pr = await api.streamProxy(stream);
    const url = pr?.videoUrl || pr?.hlsUrl || "";
    const doFetch = fetchFn || (typeof fetch !== "undefined" ? fetch : null);
    if (!url || !doFetch) return true;
    const res = await doFetch(url, {
      headers: { Range: `bytes=0-${PREWARM_SPAN_BYTES - 1}` },
    });
    if (res && (res.status === 206 || res.status === 200) &&
        typeof res.arrayBuffer === "function") {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length) mediaRangeCache.put(url, 0, bytes.slice(0, PREWARM_SPAN_BYTES));
    } else {
      try { await res?.body?.cancel?.(); } catch { /* ignore */ }
    }
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------ updater --------------------------- */
// Copied from AniFam's updater.js (round 10, reworked round 50) and
// adapted to the public VertexShihab/YouTube repo and
// YouTube_<version>_x64-setup.exe asset naming. Carried over:
//   - every launch runs a fresh check (the backend check is
//     redirect-first, so an up-to-date launch spends no GitHub API
//     quota); the result cache only backs the popup up when that
//     fresh check fails, and a rate-limit reset is honoured by a
//     manual check. A cached "up to date" must never suppress the
//     launch check: a release published minutes after the last
//     check otherwise stays invisible for hours (Shihab, v1.3.13);
//   - one shared in-flight check between startup and Settings;
//   - classified error kinds with a distinct message each (only the
//     offline kind blames the connection);
//   - What's new notes in the dialog, Later dismisses for the
//     session, download progress + Cancel, closing the dialog
//     mid-download cancels it, a failed download reveals View
//     release so a renamed asset never loops on Retry.
// Backend shape (AniFam's check_update result, for the platform
// worker): window.desktop.checkUpdate() resolves
//   { current, latest, update_available, download_url,
//     download_size, download_digest, release_url, notes, os,
//     error, error_kind, retry_after_secs }
// and downloadUpdate(url, filename, size, digest) /
// cancelUpdateDownload() / onUpdateProgress(fn) drive the install.
// Until that command exists here, the check falls back to the
// GitHub releases/latest API and builds the same shape; the
// download then opens the installer/release page for a manual
// install, and says so.

export const UPDATE_REPO = "VertexShihab/YouTube";
const UPDATE_CACHE_KEY = "youtube.update-check.v1";
const UPDATE_FAIL_BACKOFF_MS = 60 * 60 * 1000;
const UPDATE_FAIL_BACKOFF_MAX_MS = 12 * 60 * 60 * 1000;

/** -1 / 0 / 1 for dotted numeric versions ("v1.2.0" ok). */
export function compareVersions(a, b) {
  const parse = (v) =>
    String(v || "")
      .replace(/^v/i, "")
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

function cleanReleaseNotes(body) {
  return String(body || "")
    .split("\n")
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[*_`]/g, "")
        .trimEnd()
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 1500);
}

/** GitHub releases/latest payload -> AniFam check_update shape. */
export function parseGithubRelease(data, current) {
  const latest = String(data?.tag_name || "").replace(/^v/i, "");
  if (!latest) return null;
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const wanted = `YouTube_${latest}_x64-setup.exe`.toLowerCase();
  const asset =
    assets.find((a) => String(a?.name || "").toLowerCase() === wanted) ||
    assets.find((a) => /-setup\.exe$/i.test(a?.name || "")) ||
    null;
  return {
    current: current || "",
    latest,
    update_available: !!current && compareVersions(latest, current) > 0,
    download_url: asset?.browser_download_url || "",
    download_size: asset?.size || null,
    download_digest: asset?.digest || null,
    release_url: data.html_url || `https://github.com/${UPDATE_REPO}/releases/latest`,
    notes: cleanReleaseNotes(data.body),
    os: "windows",
    error: null,
    error_kind: null,
    retry_after_secs: null,
  };
}

function readUpdateCache() {
  try {
    const raw = localStorage.getItem(UPDATE_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeUpdateCache(patch) {
  try {
    localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify({ ...(readUpdateCache() || {}), ...patch }));
  } catch { /* checks simply run uncached */ }
}
function recordUpdateOutcome(res) {
  if (res && !res.error) {
    writeUpdateCache({ at: Date.now(), failCount: 0, nextAutoAt: 0, rateLimitedUntil: 0, result: res });
  } else {
    const prev = readUpdateCache() || {};
    const failCount = (prev.failCount || 0) + 1;
    const backoff = Math.min(UPDATE_FAIL_BACKOFF_MS * 2 ** (failCount - 1), UPDATE_FAIL_BACKOFF_MAX_MS);
    const patch = { failCount, nextAutoAt: Date.now() + backoff };
    if (res?.error_kind === "rate_limited" && res.retry_after_secs) {
      patch.rateLimitedUntil = Date.now() + res.retry_after_secs * 1000;
      patch.nextAutoAt = Math.max(patch.nextAutoAt, patch.rateLimitedUntil);
    }
    writeUpdateCache(patch);
  }
}

let updateVersionPromise = null;
export function currentAppVersion() {
  if (!updateVersionPromise) {
    updateVersionPromise = (window.desktop?.appVersion?.() || Promise.reject(new Error("no backend")))
      .then((v) => (v ? String(v) : null))
      .catch(() => null);
  }
  return updateVersionPromise;
}

async function fetchLatestRelease(current) {
  let resp;
  try {
    resp = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
  } catch {
    return { current, error: "Could not reach GitHub — check your connection and try again.", error_kind: "offline" };
  }
  if (resp.status === 404) {
    return { current, error: "No YouTube release was found on GitHub.", error_kind: "not_found" };
  }
  if (resp.status === 403 || resp.status === 429) {
    const reset = Number(resp.headers?.get?.("x-ratelimit-reset")) || 0;
    const retry = reset ? Math.max(60, reset - Math.floor(Date.now() / 1000)) : 3600;
    return { current, error: "GitHub is rate-limiting update checks.", error_kind: "rate_limited", retry_after_secs: retry };
  }
  if (!resp.ok) {
    return { current, error: "GitHub is having problems right now — please try again later.", error_kind: "server" };
  }
  try {
    const parsed = parseGithubRelease(await resp.json(), current);
    return parsed || { current, error: "No YouTube release was found on GitHub.", error_kind: "not_found" };
  } catch {
    return { current, error: "The update check failed — please try again later.", error_kind: "server" };
  }
}

/** Backend check_update shape is snake_case; tolerate a camelCase
 *  payload from any bridge by mapping it onto the canonical fields. */
export function normalizeUpdateResult(res) {
  if (!res || typeof res !== "object") return res;
  return {
    ...res,
    update_available: res.update_available ?? res.updateAvailable ?? false,
    download_url: res.download_url ?? res.downloadUrl ?? null,
    download_size: res.download_size ?? res.downloadSize ?? null,
    download_digest: res.download_digest ?? res.downloadDigest ?? null,
    release_url: res.release_url ?? res.releaseUrl ?? null,
    error_kind: res.error_kind ?? res.errorKind ?? null,
    retry_after_secs: res.retry_after_secs ?? res.retryAfterSecs ?? null,
  };
}

let updateInFlight = null;
function runUpdateCheck() {
  if (!updateInFlight) {
    updateInFlight = (async () => {
      try {
        let res = null;
        // Prefer the backend check_update command (desktop bridge,
        // then the youtube bridge); GitHub API is only the fallback.
        const checkers = typeof window !== "undefined"
          ? [window.desktop?.checkUpdate, window.youtube?.checkUpdate].filter(Boolean)
          : [];
        for (const check of checkers) {
          try {
            res = normalizeUpdateResult(await check());
            if (res) break;
          } catch {
            res = null; // command not in this build yet: try next
          }
        }
        if (!res) {
          const current = (await currentAppVersion()) || "";
          res = await fetchLatestRelease(current);
        }
        recordUpdateOutcome(res);
        return res;
      } catch (e) {
        console.warn("update check unavailable:", e);
        return null;
      } finally {
        updateInFlight = null;
      }
    })();
  }
  return updateInFlight;
}

function updateDismissed(latest) {
  try {
    return sessionStorage.getItem("youtube.update-dismissed") === latest;
  } catch {
    return false;
  }
}
function dismissUpdateForSession(latest) {
  try {
    sessionStorage.setItem("youtube.update-dismissed", latest || "");
  } catch { /* ignore */ }
}
let pendingUpdateRes = null;
let pendingUpdateObserver = null;
function maybeShowUpdateDialog(res) {
  if (!res || res.error || !res.update_available) return false;
  if (typeof document === "undefined") return false;
  if (updateDismissed(res.latest)) return false;
  const modalRoot = document.getElementById("modal-root");
  if (modalRoot?.hidden === false) {
    // Another modal (restore-session, download confirm, ...) is up:
    // queue the update popup behind it instead of dropping it for
    // the whole launch.
    pendingUpdateRes = res;
    if (!pendingUpdateObserver && typeof MutationObserver !== "undefined") {
      pendingUpdateObserver = new MutationObserver(() => {
        if (!pendingUpdateRes || modalRoot.hidden !== true) return;
        const queued = pendingUpdateRes;
        pendingUpdateRes = null;
        maybeShowUpdateDialog(queued);
      });
      pendingUpdateObserver.observe(modalRoot, { attributes: true, attributeFilter: ["hidden"] });
    }
    return true;
  }
  showUpdateDialog(res);
  return true;
}

/** Cached result worth showing when the fresh launch check fails:
 *  only a known update for this exact build. A fresh "up to date"
 *  always wins over the cache, and a cache from another build
 *  (before an install-over) never shows. */
export function cachedUpdateFallback(res, cache, current) {
  if (res && !res.error) return null;
  const cached = cache?.result;
  if (!cached?.update_available || cached.error) return null;
  if (!current || cached.current !== current) return null;
  return cached;
}

let updateAutoChecked = false;
/** One background check per launch, 2.5 s in, always fresh: neither
 *  a cached "up to date" nor a failure backoff may suppress it, or
 *  a release published after the last check never pops up on open.
 *  The backend check is redirect-first (no API quota when up to
 *  date); the cache only backs the popup up if this check fails.
 *  Silent when up to date. */
export function autoCheckForUpdates() {
  if (updateAutoChecked || typeof window === "undefined") return;
  updateAutoChecked = true;
  setTimeout(async () => {
    const cache = readUpdateCache();
    const res = await runUpdateCheck();
    if (maybeShowUpdateDialog(res)) return;
    const fallback = cachedUpdateFallback(res, cache, await currentAppVersion());
    if (fallback) maybeShowUpdateDialog(fallback);
  }, 2500);
}

/** Settings -> About manual check: always fresh, truthful errors. */
export async function manualCheckForUpdates(btn) {
  const cache = readUpdateCache();
  if (cache?.rateLimitedUntil && Date.now() < cache.rateLimitedUntil && !updateInFlight) {
    const mins = Math.max(1, Math.ceil((cache.rateLimitedUntil - Date.now()) / 60000));
    toast(`GitHub is rate-limiting update checks — please try again in about ${mins} minute${mins === 1 ? "" : "s"}.`);
    return null;
  }
  const label = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Checking…";
  } else if (!updateInFlight) {
    toast("Checking for updates…");
  }
  try {
    const res = await runUpdateCheck();
    if (!res) {
      toast("Update check is not available in this build.");
      return null;
    }
    if (res.error) {
      console.warn("update check failed:", res.error_kind, res.error);
      toast(updateErrorMessage(res), 5200);
      return res;
    }
    if (!res.update_available) {
      toast(res.current ? `You're up to date — YouTube ${res.current}` : `Latest release is YouTube ${res.latest || ""}`);
      return res;
    }
    showUpdateDialog(res);
    return res;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label || "Check for updates";
    }
  }
}

export function updateErrorMessage(res) {
  switch (res?.error_kind) {
    case "offline":
      return res.error || "Could not reach GitHub — check your connection and try again.";
    case "rate_limited": {
      const secs = res.retry_after_secs;
      if (secs) {
        const mins = Math.max(1, Math.ceil(secs / 60));
        return `GitHub is rate-limiting update checks — please try again in about ${mins} minute${mins === 1 ? "" : "s"}.`;
      }
      return "GitHub is rate-limiting update checks — please try again later.";
    }
    case "server":
      return res.error || "GitHub is having problems right now — please try again later.";
    case "not_found":
      return "No YouTube release was found on GitHub.";
    default:
      return res?.error || "The update check failed — please try again later.";
  }
}

let updateDialogObserver = null;
/** What's new sheet: version, release notes, Update now / Later. */
export function showUpdateDialog(res) {
  if (typeof document === "undefined" || !res) return;
  const current = res.current || "";
  const latest = res.latest || "";
  const filename = (res.download_url || "").split("/").pop() || `YouTube_${latest}_x64-setup.exe`;
  const canDownload = !!(res.download_url && window.desktop?.downloadUpdate);
  let downloading = false;
  let closeDialog = () => {};

  const bodyHtml =
    `<p class="m-sub">YouTube ${escapeHtml(latest)} is available — you're on ${escapeHtml(current)}.</p>` +
    (res.notes
      ? `<p class="m-sub yt-update-notes" style="white-space:pre-line">${escapeHtml(res.notes)}</p>`
      : "") +
    `<div class="upd-bar" id="yt-upd-bar" hidden><div class="upd-fill" id="yt-upd-fill"></div></div>` +
    `<p class="upd-status" id="yt-upd-status" hidden></p>` +
    `<p class="form-error" id="yt-upd-error" hidden></p>`;

  const actions = [];
  if (canDownload || res.download_url || res.release_url) {
    actions.push({
      label: canDownload ? "Update now" : "Download installer",
      primary: true,
      onClick: () => {
        if (!canDownload) {
          // No in-app installer in this build: manual install.
          window.desktop?.openExternal?.(res.download_url || res.release_url);
          dismissUpdateForSession(latest);
          return true;
        }
        if (downloading) return false;
        downloading = true;
        const bar = document.getElementById("yt-upd-bar");
        const fill = document.getElementById("yt-upd-fill");
        const prog = document.getElementById("yt-upd-status");
        const err = document.getElementById("yt-upd-error");
        const buttons = document.querySelectorAll("#modal-root [data-modal-action]");
        const updateBtn = buttons[0];
        const laterBtn = buttons[buttons.length - 1];
        if (updateBtn) updateBtn.disabled = true;
        if (laterBtn) laterBtn.textContent = "Cancel";
        if (err) err.hidden = true;
        if (bar) bar.hidden = false;
        if (fill) fill.style.width = "0%";
        if (prog) {
          prog.hidden = false;
          prog.textContent = "Downloading installer…";
        }
        const unlisten = window.desktop?.onUpdateProgress?.((p) => {
          const total = p?.total;
          const done = p?.downloaded || 0;
          const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
          if (fill) fill.style.width = `${pct}%`;
          if (prog) {
            prog.textContent = total
              ? `Downloading installer… ${pct}%`
              : `Downloading installer… ${(done / 1048576).toFixed(1)} MB`;
            if (pct >= 100) prog.textContent = "Launching installer…";
          }
        });
        window.desktop
          .downloadUpdate(res.download_url, filename, res.download_size || null, res.download_digest || null)
          .then(() => {
            if (prog) prog.textContent = "Launching installer…";
          })
          .catch((e) => {
            const message = typeof e === "string" ? e : e?.message;
            if (bar) bar.hidden = true;
            if (message === "cancelled") {
              if (prog) {
                prog.hidden = false;
                prog.textContent = "Download cancelled.";
              }
              if (updateBtn) updateBtn.textContent = "Update now";
            } else {
              if (prog) prog.hidden = true;
              if (err) {
                err.textContent = message || "The download failed. Please try again.";
                err.hidden = false;
              }
              if (updateBtn) updateBtn.textContent = "Retry";
              const releaseBtn = document.getElementById("yt-upd-release");
              if (releaseBtn) releaseBtn.hidden = false;
            }
            if (updateBtn) updateBtn.disabled = false;
            if (laterBtn) laterBtn.textContent = "Later";
          })
          .finally(() => {
            downloading = false;
            unlisten?.();
          });
        return false; // dialog stays open during the download
      },
    });
  }
  if (res.release_url) {
    actions.push({
      label: "View release",
      onClick: () => {
        window.desktop?.openExternal?.(res.release_url);
        dismissUpdateForSession(latest);
        return true;
      },
    });
  }
  actions.push({
    label: "Later",
    onClick: () => {
      if (downloading) {
        window.desktop?.cancelUpdateDownload?.();
        return false;
      }
      dismissUpdateForSession(latest);
      return true;
    },
  });

  closeDialog = openModal({ title: "Update available", bodyHtml, actions });
  // The View release escape hatch only appears after a failed
  // in-app download when both buttons exist (AniFam behaviour);
  // with a manual download it is a normal action, so only hide it
  // in the in-app case.
  if (canDownload && res.release_url && actions.length > 2) {
    const releaseBtn = document.querySelectorAll("#modal-root [data-modal-action]")[1];
    if (releaseBtn) {
      releaseBtn.id = "yt-upd-release";
      releaseBtn.hidden = true;
    }
  }
  // Esc / backdrop close mid-download cancels the download.
  updateDialogObserver?.disconnect();
  const modalRoot = document.getElementById("modal-root");
  if (modalRoot && typeof MutationObserver !== "undefined") {
    updateDialogObserver = new MutationObserver(() => {
      if (downloading && modalRoot.hidden) window.desktop?.cancelUpdateDownload?.();
    });
    updateDialogObserver.observe(modalRoot, { attributes: true, attributeFilter: ["hidden"] });
  }
  return closeDialog;
}
