// Profile page: AniFam profile layout (hero card, menu rows)
// dressed with the Google account. Name, handle, email, photo and
// the channel list come from yt_account (Aeri's account_menu +
// accounts_list system); signed out, the page is the sign-in gate.

import { escapeHtml, isIncognito, setIncognito, youtubeQueue } from "./yt-state.js";
import {
  initialDisc,
  profilePhotoUrl,
  emptyState,
  errorState,
  wireStateActions,
  isOfflineError,
  paintPage,
  toast,
  confirmModal,
} from "./yt-shell.js";
import { icon } from "./icons.js";
import { pageCache, watchCache, videoMeta, bumpCacheEpoch, clearLocalCaches } from "./yt-cache.js";

const MENU = [
  { hash: "#/history", iconName: "clock", label: "History", hint: "Videos you watched", countKey: "history" },
  { hash: "#/library?tab=watchLater", iconName: "bookmark", label: "Watch later", hint: "Saved for later", countKey: "watchLater" },
  { hash: "#/library?tab=playlists", iconName: "listView", label: "Playlists", hint: "Created and saved playlists", countKey: "playlists" },
  { hash: "#/library?tab=liked", iconName: "thumbUp", label: "Liked videos", hint: "Videos you liked", countKey: "liked" },
  { hash: "#/library?tab=yourVideos", iconName: "film", label: "Your videos", hint: "Videos from your channel", countKey: "yourVideos" },
  { hash: "#/subscriptions", iconName: "users", label: "Subscriptions", hint: "Channels you follow" },
  { hash: "#/downloads", iconName: "download", label: "Downloads", hint: "Offline videos on this device" },
];

const STATS = [
  { hash: "#/history", label: "History", countKey: "history" },
  { hash: "#/library?tab=watchLater", label: "Watch later", countKey: "watchLater" },
  { hash: "#/library?tab=playlists", label: "Playlists", countKey: "playlists" },
  { hash: "#/library?tab=liked", label: "Liked", countKey: "liked" },
];

/* The picture as uploaded (animated GIF / JPG / PNG): a plain
   <img> — no canvas first-frame, no background-image, no poster
   swap — with Google's animation/format-stripping params removed
   (profilePhotoUrl). The served URL rides along as the one
   fallback if the cleaned URL fails. */
function profilePhotoImg(photo, cls, name, extra = "") {
  const src = profilePhotoUrl(photo);
  return (
    `<img class="${cls}" src="${escapeHtml(src)}" alt="" decoding="async" referrerpolicy="no-referrer"` +
    (src !== photo ? ` data-ava-fallback="${escapeHtml(photo)}"` : "") +
    ` data-ava-name="${escapeHtml(name)}"${extra} />`
  );
}

const cleanProfileCount = (v) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : null);

/** The stats strip alone, so counts landing after the first
 *  paint can insert/update it in place. "" when no counts. */
export function renderProfileStats(counts = {}) {
  const stats = STATS.filter((st) => cleanProfileCount(counts[st.countKey]) !== null)
    .map(
      (st) =>
        `<a class="yt-profile-stat" href="${st.hash}"><span class="yt-profile-stat-num">${cleanProfileCount(counts[st.countKey])}</span>` +
        `<span class="yt-profile-stat-label">${escapeHtml(st.label)}</span></a>`
    )
    .join("");
  return stats ? `<div class="yt-profile-stats">${stats}</div>` : "";
}

/** Profile markup. account: yt_account info; counts optional. */
export function renderProfilePage(account, counts = {}, opts = {}) {
  const s = account || {};
  const name = s.name || s.channel || "YouTube account";
  const sub = [s.handle || "", s.email || ""].filter(Boolean).join(" · ") || "Signed in with Google";
  const channels = Array.isArray(s.channels) ? s.channels : [];
  const switchRows =
    channels.length > 1
      ? `<div class="yt-profile-group"><div class="yt-profile-group-title">Switch channel</div>` +
        `<div class="menu yt-profile-menu">` +
        channels
          .map(
            (ch, i) =>
              `<button type="button" class="menu-item" data-switch-channel="${i}" ${ch.selected ? "disabled" : ""}>` +
              (ch.photo
                ? profilePhotoImg(ch.photo, "yt-chan-ava", ch.name || "?")
                : initialDisc(ch.name)) +
              `<span class="mi-body"><span class="mi-label">${escapeHtml(ch.name)}</span>` +
              `<span class="mi-hint">${escapeHtml(ch.selected ? "Current channel" : ch.handle || (ch.hasChannel ? "" : "No channel"))}</span></span>` +
              (ch.selected ? `<span class="mi-arrow">${icon("check", 16)}</span>` : `<span class="mi-arrow">${icon("chevronRight", 16)}</span>`) +
              `</button>`
          )
          .join("") +
        `</div></div>`
      : "";
  const cleanCount = (v) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : null);
  const stats = renderProfileStats(counts);
  const rows = MENU.map((item) => {
    const count = item.countKey ? cleanCount(counts[item.countKey]) : null;
    return (
      `<a class="menu-item" href="${item.hash}">` +
      `<span class="mi-ico">${icon(item.iconName, 18)}</span>` +
      `<span class="mi-body"><span class="mi-label">${escapeHtml(item.label)}</span>` +
      `<span class="mi-hint">${escapeHtml(item.hint)}</span></span>` +
      (count !== null ? `<span class="yt-profile-count">${count}</span>` : "") +
      `<span class="mi-arrow">${icon("chevronRight", 16)}</span></a>`
    );
  }).join("");
  return (
    `<div class="yt-page yt-profile">` +
    `<div class="yt-profile-hero">` +
    (s.photo
      ? profilePhotoImg(s.photo, "yt-profile-photo", name, ` data-ava-hero="1"`)
      : initialDisc(name, "yt-initial yt-initial-hero")) +
    `<div class="yt-profile-info"><h1 class="yt-page-title yt-profile-name">${escapeHtml(name)}</h1>` +
    `<div class="yt-watch-meta">${escapeHtml(sub)}</div>` +
    (opts.incognito ? `<div class="yt-profile-incognito-note">${icon("shield", 13)} Incognito is on</div>` : "") +
    `</div>` +
    `<button type="button" class="yt-btn" id="yt-profile-signout">Sign out</button>` +
    `</div>` +
    stats +
    switchRows +
    `<div class="yt-profile-group"><div class="yt-profile-group-title">Your library</div>` +
    `<div class="menu yt-profile-menu">${rows}</div></div>` +
    `<div class="yt-profile-group"><div class="yt-profile-group-title">Account</div>` +
    `<div class="menu yt-profile-menu yt-profile-toggles">` +
    `<a class="menu-item" href="#/settings"><span class="mi-ico">${icon("gear", 18)}</span>` +
    `<span class="mi-body"><span class="mi-label">Settings</span>` +
    `<span class="mi-hint">Appearance, playback and more</span></span>` +
    `<span class="mi-arrow">${icon("chevronRight", 16)}</span></a>` +
    `<button type="button" class="menu-item" id="yt-profile-incognito" aria-pressed="${!!opts.incognito}">` +
    `<span class="mi-ico">${icon("shield", 18)}</span>` +
    `<span class="mi-body"><span class="mi-label">Incognito</span>` +
    `<span class="mi-hint">${opts.incognito ? "On — history, searches and resume positions are not recorded" : "Off — watch without recording history"}</span></span>` +
    `<span class="yt-switch${opts.incognito ? " on" : ""}" aria-hidden="true"><i></i></span></button>` +
    (opts.queueCount
      ? `<div class="menu-item"><span class="mi-ico">${icon("listView", 18)}</span>` +
        `<span class="mi-body"><span class="mi-label">Queue</span><span class="mi-hint">${opts.queueCount} video${opts.queueCount === 1 ? "" : "s"} queued</span></span>` +
        `<button type="button" class="btn small" id="yt-profile-queue-clear">Clear</button></div>`
      : "") +
    `</div></div>` +
    `</div>`
  );
}

/* ----------------------------- skeleton ----------------------------- */
// Exact-geometry skeleton (audit 2026-12-26): the shared
// skeletonProfile was three generic blocks (684px) vs the real
// 1139px page, hero block 220px vs the 150px hero. This mirrors
// hero / stats / menu groups at final heights; the grey-alpha
// shimmer reads in both themes. Switch-channel group is omitted
// (only multi-channel accounts have it).
const SK_BG = "background:linear-gradient(100deg,rgb(128 128 128/.16) 30%,rgb(128 128 128/.30) 50%,rgb(128 128 128/.16) 70%);background-size:200% 100%";
const skLine = (w, h = 12, mt = 8) =>
  `<div class="sk-line" style="width:${w};height:${h}px;margin-top:${mt}px;${SK_BG}"></div>`;
const skMenuGroup = (rows) =>
  `<div class="yt-profile-group"><div class="yt-profile-group-title">${skLine("110px", 11, 0)}</div>` +
  `<div class="menu yt-profile-menu">` +
  Array.from({ length: rows }, () =>
    `<div class="menu-item sk" aria-hidden="true"><span class="mi-ico" style="${SK_BG}"></span>` +
    `<span class="mi-body" style="flex:1">${skLine("150px", 13, 0)}${skLine("210px", 11, 7)}</span></div>`).join("") +
  `</div></div>`;

export function skeletonProfilePage() {
  return (
    `<div class="yt-page yt-profile" aria-busy="true">` +
    `<div class="yt-profile-hero">` +
    `<div style="width:96px;height:96px;flex:none;border-radius:50%;${SK_BG}"></div>` +
    `<div class="yt-profile-info">${skLine("260px", 26, 0)}${skLine("320px", 13, 10)}</div>` +
    `<div style="width:92px;height:38px;border-radius:999px;${SK_BG}"></div></div>` +
    `<div class="yt-profile-stats">` +
    Array.from({ length: 4 }, () =>
      `<div class="yt-profile-stat sk" aria-hidden="true" style="min-height:86px;box-sizing:border-box;justify-content:center">${skLine("34px", 22, 0)}${skLine("64px", 12, 8)}</div>`).join("") +
    `</div>` +
    skMenuGroup(7) +
    skMenuGroup(2) +
    `</div>`
  );
}

/** A photo URL can still 404: first retry the URL exactly as
 *  served (data-ava-fallback, when the format-preserving URL was
 *  the one that failed), then swap for the initial disc instead
 *  of a blank circle. Inline onerror is CSP-blocked. */
export function wireProfileAvatarFallback(root) {
  root?.querySelectorAll?.("img[data-ava-name]:not([data-ava-wired])").forEach((img) => {
    img.dataset.avaWired = "1";
    const onError = () => {
      const fallback = img.dataset.avaFallback;
      if (fallback && img.getAttribute("src") !== fallback) {
        delete img.dataset.avaFallback;
        img.src = fallback;
        return;
      }
      const holder = document.createElement("span");
      holder.innerHTML = img.dataset.avaHero
        ? initialDisc(img.dataset.avaName || "?", "yt-initial yt-initial-hero")
        : initialDisc(img.dataset.avaName || "?");
      img.replaceWith(holder.firstElementChild);
    };
    img.addEventListener("error", onError);
    if (img.complete && img.naturalWidth === 0 && img.src) onError();
  });
}

/** Counts landing after the progressive first paint: update the
 *  stats strip and menu count badges in place instead of
 *  repainting the whole page under the user. */
export function updateProfileCounts(root, counts = {}) {
  if (!root?.querySelector) return;
  const statsHtml = renderProfileStats(counts);
  const existing = root.querySelector(".yt-profile-stats");
  if (statsHtml && !existing) {
    root.querySelector(".yt-profile-hero")?.insertAdjacentHTML("afterend", statsHtml);
  } else if (statsHtml && existing) {
    for (const st of STATS) {
      const n = cleanProfileCount(counts[st.countKey]);
      const num = existing.querySelector(`a[href="${st.hash}"] .yt-profile-stat-num`);
      if (num && n !== null) num.textContent = String(n);
    }
  }
  for (const item of MENU) {
    if (!item.countKey) continue;
    const n = cleanProfileCount(counts[item.countKey]);
    if (n === null) continue;
    const row = root.querySelector(`.yt-profile-menu a.menu-item[href="${item.hash}"]`);
    if (!row) continue;
    let badge = row.querySelector(".yt-profile-count");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "yt-profile-count";
      const arrow = row.querySelector(".mi-arrow");
      if (arrow) arrow.before(badge);
      else row.appendChild(badge);
    }
    badge.textContent = String(n);
  }
}

let mountSeq = 0;

/** Mounts the profile page. deps: {youtube, onSignIn, onSignOut,
 *  accountHint, signedInHint}. Progressive: status, account and
 *  library all start together (they used to run status first,
 *  then wait on the slowest of library/account before painting
 *  anything); the disk account hint paints instantly, counts
 *  update in place when the library lands, and the full account
 *  repaint only happens if it actually differs and the user has
 *  not already started an account action on the first paint. */
export async function mountProfile(root, deps = {}) {
  const seq = ++mountSeq;
  const current = () => {
    if (seq !== mountSeq || (root.isConnected === false)) return false;
    const hash = globalThis.location?.hash || "";
    return !hash.startsWith("#/") || hash.startsWith("#/profile");
  };
  const api = deps.youtube || window.youtube;
  // Incognito/queue/sign-out/switch re-mount in place: keep the
  // painted profile until the fresh one lands, no skeleton flash.
  const keepPainted = !!root.querySelector?.(".yt-profile-hero");
  const hint = !keepPainted && deps.signedInHint !== false
    && (deps.accountHint?.name || deps.accountHint?.photo)
    ? deps.accountHint : null;

  let painted = keepPainted;
  let paintedKey = "";
  let interacted = false;
  let account = null;
  let counts = {};
  let countsKnown = false;
  const accountKey = (a) => JSON.stringify([
    a?.name || a?.channel || "", a?.handle || "", a?.email || "", a?.photo || "",
    (a?.channels || []).map((c) => `${c.pageId || ""}:${c.selected ? 1 : 0}`),
  ]);

  const paintProfile = (accountLike, { entered = false } = {}) => {
    if (!current()) return;
    root.innerHTML = renderProfilePage(accountLike, counts, {
      incognito: isIncognito(), queueCount: youtubeQueue.length,
    });
    if ((entered || keepPainted) && root.firstElementChild) {
      root.firstElementChild.dataset.pageEntered = "1";
    }
    paintPage(root);
    wireProfileAvatarFallback(root);
    painted = true;
    paintedKey = accountKey(accountLike);
    // One account operation at a time: a second channel click,
    // sign-out or incognito toggle mid-switch races the backend
    // session and the remount.
    let busy = false;
    const setBusy = (on) => {
      busy = on;
      root.querySelectorAll("[data-switch-channel], #yt-profile-signout, #yt-profile-incognito, #yt-profile-queue-clear")
        .forEach((el) => { if (!el.dataset.keepDisabled) el.disabled = on; });
    };
    root.querySelectorAll("[data-switch-channel][disabled]").forEach((el) => { el.dataset.keepDisabled = "1"; });
    root.querySelectorAll("[data-switch-channel]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ch = ((account || accountLike)?.channels || [])[Number(btn.dataset.switchChannel)];
        if (!ch || ch.selected || busy) return;
        interacted = true;
        setBusy(true);
        try {
          await api.switchChannel(ch.pageId ?? null);
          toast(`Switched to ${ch.name}`);
          deps.onSwitchChannel?.();
          mountProfile(root, deps);
        } catch (e) {
          setBusy(false);
          toast(e?.message || "Could not switch channel");
        }
      });
    });
    root.querySelector("#yt-profile-incognito")?.addEventListener("click", () => {
      if (busy) return;
      interacted = true;
      const on = setIncognito(!isIncognito());
      if (on) {
        // Clear synchronously: the backend call is async, and the
        // remount below must not paint pre-incognito copies.
        try {
          pageCache.clear();
          watchCache.clear();
          videoMeta.clear();
          bumpCacheEpoch();
          clearLocalCaches(localStorage);
        } catch { /* storage blocked */ }
      }
      toast(on ? "Incognito on — nothing will be recorded" : "Incognito off");
      deps.onIncognitoToggle?.(on);
      mountProfile(root, deps);
    });
    root.querySelector("#yt-profile-queue-clear")?.addEventListener("click", () => {
      if (busy) return;
      interacted = true;
      youtubeQueue.clear();
      toast("Queue cleared");
      mountProfile(root, deps);
    });
    root.querySelector("#yt-profile-signout")?.addEventListener("click", async () => {
      if (busy) return;
      interacted = true;
      setBusy(true);
      const ok = await confirmModal({
        title: "Sign out?",
        body: "Your feed, subscriptions and history will need sign-in again. Downloads stay on this device.",
        confirmLabel: "Sign out",
      });
      if (!ok) { setBusy(false); return; }
      try {
        await api.logout();
      } catch { /* ignore */ }
      deps.onSignOut?.();
      toast("Signed out");
      mountProfile(root, deps);
    });
  };

  if (hint) paintProfile(hint);
  else if (!keepPainted) root.innerHTML = skeletonProfilePage();

  // Signed-in hint false may just mean "not known yet" (cold
  // start before the status round trip): reads start at once
  // when likely signed in, otherwise as soon as status confirms
  // it — never skipped for a signed-in page.
  const statusPromise = api.status();
  let accountPromise = null;
  let libraryPromise = null;
  const startSignedInReads = () => {
    if (accountPromise) return;
    accountPromise = api.account ? api.account() : Promise.resolve(null);
    libraryPromise = api.library();
    libraryPromise.then((lib) => {
      if (!lib) return;
      counts = {
        history: (lib.history || []).length,
        playlists: (lib.playlists || []).length,
        liked: (lib.liked || []).length,
        watchLater: (lib.watchLater || []).length,
        yourVideos: (lib.yourVideos || []).length,
      };
      countsKnown = true;
      if (painted && current()) updateProfileCounts(root, counts);
    }, () => { /* counts are a nicety; the page renders without them */ });
    accountPromise.then((acc) => {
      if (!acc?.signedIn) return;
      account = acc;
      if (!current()) return;
      if (!painted) paintProfile(acc);
      else if (!interacted && accountKey(acc) !== paintedKey) {
        paintProfile(acc, { entered: true });
        if (countsKnown) updateProfileCounts(root, counts);
      }
    }, () => { /* status paint below still works */ });
  };
  if (deps.signedInHint !== false) startSignedInReads();

  let status;
  try {
    status = await statusPromise;
  } catch (e) {
    if (!current()) return;
    if (painted) { toast("Profile could not refresh"); return; }
    root.innerHTML = `<div class="yt-page">${errorState({ message: e?.message || "", offline: isOfflineError(e) })}</div>`;
    wireStateActions(root, { onRetry: () => mountProfile(root, deps) });
    return;
  }
  if (!current()) return;
  if (!status.signedIn) {
    root.innerHTML = `<div class="yt-page">${emptyState({
      iconName: "user",
      title: "You're not signed in",
      sub: "Sign in with Google to get your feed, subscriptions, likes and history.",
      actionLabel: "Sign in with Google",
    })}</div>`;
    wireStateActions(root, { onAction: () => deps.onSignIn?.() });
    const settingsLink = document.createElement("a");
    settingsLink.className = "btn yt-signedout-settings";
    settingsLink.href = "#/settings";
    settingsLink.textContent = "Settings";
    root.querySelector(".yt-page")?.appendChild(settingsLink);
    // Beta diagnostic: why a restart came up signed out is
    // visible in a screenshot (session file + its folder).
    const diag = document.createElement("div");
    diag.className = "yt-signin-diag";
    diag.textContent = `session file: ${status.sessionFile ? "present" : "missing"} · ${status.sessionDir || ""}`;
    root.querySelector(".yt-page")?.appendChild(diag);
    return;
  }
  startSignedInReads();
  // Signed in confirmed: paint from whatever is already here
  // (account if it landed, else the status channel) instead of
  // waiting for the library; counts fill in when they land.
  if (!painted) {
    const acc = await Promise.race([
      accountPromise.catch(() => null),
      Promise.resolve(account),
    ]);
    if (!current()) return;
    if (!painted) paintProfile(acc?.signedIn ? acc : status);
  }
  // Settle the rest so a slow library/account still lands its
  // in-place update, but nothing above waited on it to paint.
  await Promise.allSettled([accountPromise, libraryPromise]);
  if (painted && countsKnown && current()) updateProfileCounts(root, counts);
}
