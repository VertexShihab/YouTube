// Channel pages (round 3): AniFam detail-hero shape header (avatar,
// name, handle, subscribers, Subscribe pill), tabs Videos / Shorts /
// Playlists / About (About only when the backend sent a description),
// grids in AniFam shapes, Load more wired to the continuation.

import { escapeHtml, bestThumbnail, listLocalSubscriptions, saveLocalSubscriptions } from "./yt-state.js";
import { renderPlaylistCard } from "./yt-search.js";
import { eagerBudget } from "./yt-platform.js";
import { renderVideoCard, renderShortCard, wireHoverPreview, applyDeArrow, dedupeById, feedRouteCurrent, appendNodes } from "./yt-home.js";
import {
  initialDisc,
  avatarSizedVariant,
  emptyState,
  errorState,
  wireStateActions,
  isOfflineError,
  paintPage,
  toast,
} from "./yt-shell.js";

/** The channel header: avatar, name, handle, subscribers, subscribe. */
export function renderChannelHeader(channel, opts = {}) {
  const c = channel || {};
  const avatar = bestThumbnail(c.thumbnails, 176);
  const retry = avatar ? avatarSizedVariant(avatar, 176) : "";
  const subscribed = opts.subscribed ??
    (c.id ? listLocalSubscriptions().some((sub) => sub.id === c.id) : false);
  return (
    `<div class="yt-channel-header">` +
    `<div class="yt-avatar yt-avatar-lg">` + (avatar ? `<img class="yt-chan-ava" src="${escapeHtml(avatar)}"${retry && retry !== avatar ? ` data-avatar-retry="${escapeHtml(retry)}"` : ""} data-avatar-name="${escapeHtml(c.title || "")}" data-avatar-disc-class="yt-initial yt-initial-xl" alt="" loading="eager" fetchpriority="high" decoding="async" referrerpolicy="no-referrer" />` : initialDisc(c.title, "yt-initial yt-initial-xl")) + `</div>` +
    `<div class="yt-channel-info">` +
    `<h1 class="yt-page-title">${escapeHtml(c.title || "")}</h1>` +
    (c.handle ? `<div class="yt-channel-handle">${escapeHtml(c.handle)}</div>` : "") +
    (c.subscribers ? `<div class="yt-watch-meta">${escapeHtml(c.subscribers)}</div>` : "") +
    `</div>` +
    `<button type="button" class="yt-btn yt-subscribe" id="yt-channel-subscribe" data-channel-id="${escapeHtml(c.id || "")}" data-subscribed="${subscribed ? "1" : ""}" aria-pressed="${subscribed}">${subscribed ? "Subscribed" : "Subscribe"}</button>` +
    `</div>`
  );
}

export function channelTabs(channel) {
  const tabs = [
    { key: "videos", label: "Videos" },
    { key: "shorts", label: "Shorts" },
    { key: "playlists", label: "Playlists" },
  ];
  if ((channel || {}).description) tabs.push({ key: "about", label: "About" });
  return tabs;
}

/** The whole channel page. `tab` is videos/shorts/playlists/about. */
export function renderChannelPage(page, tab) {
  const p = page || {};
  const channel = p.channel || {};
  const tabs = channelTabs(channel);
  const active = tabs.some((t) => t.key === tab) ? tab : "videos";
  const tabLink = (t) =>
    `<a class="yt-tab${active === t.key ? " active" : ""}" href="#/channel/${escapeHtml(channel.id || "")}?tab=${t.key}">${escapeHtml(t.label)}</a>`;
  let body = "";
  if (active === "about") {
    body =
      `<div class="yt-channel-about">` +
      (channel.description ? `<p class="yt-channel-desc">${escapeHtml(channel.description)}</p>` : "") +
      `<div class="yt-about-rows">` +
      (channel.handle ? `<div class="yt-about-row"><span>Handle</span><b>${escapeHtml(channel.handle)}</b></div>` : "") +
      (channel.subscribers ? `<div class="yt-about-row"><span>Subscribers</span><b>${escapeHtml(channel.subscribers)}</b></div>` : "") +
      `</div></div>`;
  } else if (active === "shorts") {
    const shorts = dedupeById(p.shorts);
    body = shorts.length
      ? `<div class="yt-shorts-grid">${shorts.map((v, i) => renderShortCard(v, { eager: i < eagerBudget(7, 2), priority: i < eagerBudget(7, 1) })).join("")}</div>`
      : emptyState({ iconName: "bolt", title: "No shorts", sub: "This channel has not posted any shorts." });
  } else if (active === "playlists") {
    const lists = dedupeById(p.playlists);
    body = lists.length
      ? `<div class="yt-grid">${lists.map((pl) => renderPlaylistCard(pl)).join("")}</div>`
      : emptyState({ iconName: "listView", title: "No playlists", sub: "This channel has no public playlists." });
  } else {
    const videos = dedupeById(p.videos);
    body = videos.length
      ? `<div class="yt-grid">${videos.map((v, i) => renderVideoCard(v, { eager: i < eagerBudget(4, 2), priority: i < eagerBudget(4, 1) })).join("")}</div>`
      : emptyState({ iconName: "film", title: "No videos", sub: "This channel has not posted any videos." });
  }
  return (
    `<div class="yt-page yt-channel-page">` +
    renderChannelHeader(channel) +
    `<div class="yt-tabs" role="tablist">${tabs.map(tabLink).join("")}</div>` +
    body +
    (p.continuation && active !== "about" ? `<button type="button" class="yt-more" id="yt-channel-more">Load more</button>` : "") +
    `</div>`
  );
}

/** Channel skeleton at final geometry: 88px avatar header, tab
    row, 16:9 card grid. The shared skeletonGridPage has no header
    and its thumb renders 82px tall, so the page jumped ~200px. */
export function skeletonChannelPage() {
  const BG = "background:linear-gradient(100deg,rgb(128 128 128/.16) 30%,rgb(128 128 128/.30) 50%,rgb(128 128 128/.16) 70%);background-size:200% 100%";
  const line = (w, h = 12, mt = 8) => `<div class="sk-line" style="width:${w};height:${h}px;margin-top:${mt}px;${BG}"></div>`;
  const card = () =>
    `<div class="yt-card sk" aria-hidden="true">` +
    `<div class="sk-thumb" style="width:100%;height:auto;aspect-ratio:16/9;border-radius:12px;${BG}"></div>` +
    `<div style="display:flex;gap:10px;min-height:85px">` +
    `<div style="width:36px;height:36px;flex:none;border-radius:50%;${BG}"></div>` +
    `<div style="flex:1;min-width:0">${line("92%", 14, 2)}${line("70%", 14, 7)}${line("45%", 12, 10)}</div></div></div>`;
  return (
    `<div class="yt-page yt-channel-page" aria-busy="true">` +
    `<div class="yt-channel-header"><div class="yt-avatar yt-avatar-lg" style="${BG}"></div>` +
    `<div class="yt-channel-info">${line("240px", 26, 2)}${line("140px", 13, 10)}${line("110px", 13, 8)}</div></div>` +
    `<div class="yt-tabs" aria-hidden="true">${line("320px", 18, 4)}</div>` +
    `<div class="yt-grid">${Array.from({ length: 12 }, card).join("")}</div></div>`
  );
}

/** Mounts a channel page. */
export async function mountChannel(root, channelId, tab, deps = {}) {
  const api = deps.youtube || window.youtube;
  const activeTab = tab || "videos";
  root.innerHTML = skeletonChannelPage();
  let page;
  try {
    // About is description data from the videos tab response; the
    // backend has no separate about tab, so fetch videos for it.
    page = await api.channel(channelId, activeTab === "about" ? "videos" : activeTab);
  } catch (e) {
    if (!feedRouteCurrent("channel", channelId)) return;
    root.innerHTML = `<div class="yt-page">${errorState({ message: e?.message || "", offline: isOfflineError(e) })}</div>`;
    wireStateActions(root, { onRetry: () => mountChannel(root, channelId, tab, deps) });
    return;
  }
  // Moved on while loading (another channel, or another tab of
  // this one: the tab rides in the query string).
  const tabParam = typeof location !== "undefined"
    ? new URLSearchParams(location.hash.split("?")[1] || "").get("tab") || "videos" : activeTab;
  if (!feedRouteCurrent("channel", channelId) || tabParam !== activeTab) return;
  root.innerHTML = renderChannelPage(page, activeTab);
  paintPage(root);
  wireHoverPreview(root, { api, onSave: deps.onSave });
  applyDeArrow(root);

  const sub = root.querySelector("#yt-channel-subscribe");
  sub?.addEventListener("click", async () => {
    const wasSubscribed = sub.dataset.subscribed === "1";
    sub.disabled = true;
    try {
      await api.action({ kind: wasSubscribed ? "unsubscribe" : "subscribe", channelId });
      sub.dataset.subscribed = wasSubscribed ? "" : "1";
      sub.setAttribute("aria-pressed", String(!wasSubscribed));
      sub.textContent = wasSubscribed ? "Subscribe" : "Subscribed";
      const local = listLocalSubscriptions().filter((c) => c.id !== channelId);
      if (!wasSubscribed) {
        const ch = page.channel || {};
        local.push({ id: channelId, title: ch.title || "", handle: ch.handle || "", thumbnails: ch.thumbnails || [] });
      }
      saveLocalSubscriptions(local);
      toast(wasSubscribed ? "Unsubscribed" : "Subscribed");
    } catch {
      toast(wasSubscribed ? "Sign in to unsubscribe" : "Sign in to subscribe");
    } finally {
      sub.disabled = false;
    }
  });

  let continuation = page.continuation || null;
  const seen = new Set(
    [...(page.videos || []), ...(page.shorts || []), ...(page.playlists || [])].map((x) => x.id)
  );
  const more = root.querySelector("#yt-channel-more");
  more?.addEventListener("click", async () => {
    if (!continuation) return;
    const used = continuation;
    more.disabled = true;
    more.textContent = "Loading…";
    try {
      const next = await api.channel(channelId, activeTab, used);
      if (!more.isConnected) return;
      const fresh = (list) =>
        (list || []).filter((x) => x?.id && !seen.has(x.id) && seen.add(x.id));
      const grid = root.querySelector(".yt-grid, .yt-shorts-grid");
      if (grid) {
        const items =
          activeTab === "playlists"
            ? fresh(next.playlists).map((pl) => renderPlaylistCard(pl)).join("")
            : activeTab === "shorts"
              ? fresh(next.shorts).map((v) => renderShortCard(v)).join("")
              : fresh(next.videos).map((v) => renderVideoCard(v)).join("");
        const nodes = appendNodes(grid, items);
        nodes.forEach((node) => applyDeArrow(node));
      }
      const rawCount = (next.videos || []).length + (next.shorts || []).length + (next.playlists || []).length;
      continuation = next.continuation && next.continuation !== used && rawCount
        ? next.continuation : null;
      if (!continuation) more.remove();
      else {
        more.disabled = false;
        more.textContent = "Load more";
      }
    } catch {
      more.disabled = false;
      more.textContent = "Try again";
    }
  });
}
