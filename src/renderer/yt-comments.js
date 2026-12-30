// Comments panel for the watch page: the first page by the watch
// page's continuation token, replies, "Load more", plus (Feature
// 10) a post box when signed in, Top/Newest sort, and a working
// like button.
//
// Backend contract (defensive; the comment commands are landing
// backend-side): post via api.postComment({videoId, text}) or
// api.action({kind:"postComment", videoId, text}); sort via a
// per-sort continuation (deps.sortContinuations) or
// api.comments(continuation, sort); like via api.likeComment(id) or
// api.action({kind:"likeComment", commentId, videoId}) — the old
// {kind:"like", commentId} payload was wrong (the backend's "like"
// action needs a videoId and likes the video). Anything the
// backend cannot do yet is said in a toast, never faked.

import { escapeHtml, state } from "./yt-state.js";
import { profilePhotoUrl } from "./yt-shell.js";
import { icon } from "./icons.js";
import { isAndroid } from "./yt-platform.js";

/**
 * Comment text as safe HTML: URLs link out, timestamps become
 * seek buttons (deps.onSeek in mountComments), rest escaped.
 * Same timestamp shapes as the description, 90:00 included.
 */
export function linkifyCommentText(text) {
  const raw = String(text || "");
  const token = /(https?:\/\/[^\s<>"']+)|(?<![\w:])(?:\d+:[0-5]\d:[0-5]\d|\d+:[0-5]\d)(?![\w:])/g;
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(token)) {
    out += escapeHtml(raw.slice(last, m.index));
    const hit = m[0];
    if (m[1]) {
      let url = hit.replace(/[.,;:!?]+$/, "");
      while (url.endsWith(")") &&
             url.split(")").length > url.split("(").length) {
        url = url.slice(0, -1).replace(/[.,;:!?]+$/, "");
      }
      out += `<a class="yt-cmt-link" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>`;
      out += escapeHtml(hit.slice(url.length));
    } else {
      const parts = hit.split(":").map(Number);
      const secs = parts.length === 3
        ? parts[0] * 3600 + parts[1] * 60 + parts[2]
        : parts[0] * 60 + parts[1];
      out += `<button type="button" class="yt-cmt-ts" data-comment-seek="${secs}">${escapeHtml(hit)}</button>`;
    }
    last = m.index + hit.length;
  }
  out += escapeHtml(raw.slice(last));
  return out;
}

/**
 * Like count after a toggle: plain integer counts tick ("5" ->
 * "6", "1,234" -> "1,235"); compact counts ("112K") and unknown
 * counts stay as served, never invented.
 */
export function tickCommentLikeCount(text, delta) {
  const raw = String(text || "").trim();
  if (!/^[\d,]+$/.test(raw)) return raw;
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n)) return raw;
  return Math.max(0, n + delta).toLocaleString("en-US");
}

/** One comment in AniFam's comment look (.cmt-item, styles.css). */
export function renderComment(comment) {
  const c = comment || {};
  const avatar = Array.isArray(c.authorThumbnails) && c.authorThumbnails.length ? c.authorThumbnails[0].url : "";
  const replies = Array.isArray(c.replies) ? c.replies : [];
  const repliesHtml = replies.length
    ? `<div class="cmt-replies">${replies.map((r) => renderComment({ ...r, isReply: true })).join("")}</div>`
    : "";
  const repliesBtn =
    c.repliesContinuation && c.replyCount
      ? `<button type="button" class="cmt-viewreplies yt-replies-more" data-replies-token="${escapeHtml(c.repliesContinuation)}">View ${escapeHtml(String(c.replyCount))} replies</button>`
      : c.repliesContinuation
      ? `<button type="button" class="cmt-viewreplies yt-replies-more" data-replies-token="${escapeHtml(c.repliesContinuation)}">View replies</button>`
      : "";
  const initial = (c.author || "?").replace(/^@/, "").trim().charAt(0).toUpperCase() || "?";
  return (
    `<div class="cmt-item${c.isReply ? " reply" : ""}"${c.id ? ` data-comment-id="${escapeHtml(c.id)}"` : ""}>` +
    (avatar
      ? `<img class="cmt-avatar" src="${escapeHtml(avatar)}" alt="" loading="lazy" />`
      : `<span class="cmt-avatar fallback">${escapeHtml(initial)}</span>`) +
    `<div class="cmt-main">` +
    `<div class="cmt-head">` +
    (c.authorChannelId
      ? `<a class="cmt-name yt-cmt-author" href="#/channel/${escapeHtml(c.authorChannelId)}"><strong>${escapeHtml(c.author || "")}</strong></a>`
      : `<strong class="cmt-name">${escapeHtml(c.author || "")}</strong>`) +
    (c.isOwner ? `<span class="cmt-rank">Owner</span>` : "") +
    (c.isPinned ? `<span class="cmt-pin">PINNED</span>` : "") +
    `<span class="cmt-time">${escapeHtml(c.publishedTime || "")}</span></div>` +
    `<div class="cmt-body">${linkifyCommentText(c.text || "")}</div>` +
    `<div class="cmt-acts">` +
    (c.id
      ? `<button type="button" class="cmt-act yt-like-comment${c.isLiked ? " on" : ""}" data-comment-id="${escapeHtml(c.id)}" aria-pressed="${!!c.isLiked}" title="Like comment">${icon("thumbUp", 14)}<span class="yt-like-count-text">${escapeHtml(c.likeCount || "Like")}</span></button>`
      : c.likeCount
      ? `<span class="cmt-act">${icon("thumbUp", 14)}<span>${escapeHtml(c.likeCount)}</span></span>`
      : "") +
    `</div>` +
    repliesBtn +
    repliesHtml +
    `</div></div>`
  );
}

/** Renders a comments page (list + "Load more"). */
export function renderCommentsPage(page) {
  const p = page || {};
  const comments = Array.isArray(p.comments) ? p.comments : [];
  const list = comments.map((c) => renderComment(c)).join("");
  const more = p.continuation ? `<button class="yt-more" id="yt-comments-more" data-token="${escapeHtml(p.continuation)}">Load more comments</button>` : "";
  return `<div class="cmt yt-comments">${p.commentCount ? `<div class="cmt-topbar"><strong>${escapeHtml(p.commentCount)}</strong></div>` : ""}${list}${more ? `<div class="cmt-footer">${more}</div>` : ""}</div>`;
}

/** Top / Newest sort toggle (AniFam .cmt-sort pills). */
export function renderSortToggle(sort) {
  const btn = (key, label) =>
    `<button type="button" class="cmt-sort yt-comment-sort${sort === key ? " on" : ""}" data-sort="${key}" aria-pressed="${sort === key}">${label}</button>`;
  return `<span class="yt-comment-sorts" role="group" aria-label="Sort comments">${btn("top", "Top")}${btn("newest", "Newest")}</span>`;
}

/** The post box (signed in) in AniFam's composer look. The
 *  account photo keeps its uploaded format/animation
 *  (profilePhotoUrl, same as the notch/Profile page); the served
 *  URL rides along as the one fallback. */
export function renderComposer(account) {
  const name = account?.name || account?.handle || "";
  const photo = account?.photo || "";
  const src = photo ? profilePhotoUrl(photo) : "";
  const initial = (name || "?").replace(/^@/, "").trim().charAt(0).toUpperCase() || "?";
  return (
    `<div class="cmt-composer yt-comment-composer">` +
    (photo
      ? `<img class="cmt-avatar" src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"${src !== photo ? ` data-ava-fallback="${escapeHtml(photo)}"` : ""} data-ava-name="${escapeHtml(name || "?")}" />`
      : `<span class="cmt-avatar fallback">${escapeHtml(initial)}</span>`) +
    `<div class="cmt-compose-main">` +
    `<textarea class="cmt-input yt-comment-input" rows="1" maxlength="10000" placeholder="Add a comment…" aria-label="Add a comment"></textarea>` +
    `<div class="cmt-tools yt-comment-tools" hidden>` +
    `<span class="grow"></span>` +
    `<button type="button" class="wp-pill yt-comment-cancel">Cancel</button>` +
    `<button type="button" class="wp-pill on yt-comment-post" disabled>Comment</button>` +
    `</div></div></div>`
  );
}

/** The action payloads for comment like/unlike (fixed shape). */
export function commentLikePayload(commentId, videoId, liked) {
  return {
    kind: liked ? "unlikeComment" : "likeComment",
    commentId,
    ...(videoId ? { videoId } : {}),
  };
}

/**
 * How a sort can be served: a dedicated continuation token for it,
 * or an api.comments that takes a sort argument (arity >= 2). The
 * current bridge takes one argument, so without a token the sort
 * is honestly unavailable instead of repainting the same page.
 */
export function sortPlan(api, sortContinuations, sort, fallbackContinuation) {
  const token = sortContinuations && sortContinuations[sort];
  if (token) return { ok: true, continuation: token, passSort: false };
  if (api && typeof api.comments === "function" && api.comments.length >= 2 && fallbackContinuation) {
    return { ok: true, continuation: fallbackContinuation, passSort: true };
  }
  if (sort === "top" && fallbackContinuation) {
    return { ok: true, continuation: fallbackContinuation, passSort: false };
  }
  return { ok: false, continuation: null, passSort: false };
}

async function postCommentVia(api, videoId, text) {
  if (typeof api.postComment === "function") return api.postComment({ videoId, text });
  if (typeof api.commentPost === "function") return api.commentPost(videoId, text);
  if (typeof api.createComment === "function") return api.createComment({ videoId, text });
  if (typeof api.action === "function") return api.action({ kind: "postComment", videoId, text });
  throw new Error("Posting comments is not available in this build yet");
}

async function likeCommentVia(api, commentId, videoId, liked) {
  if (!liked && typeof api.likeComment === "function") return api.likeComment(commentId);
  if (liked && typeof api.unlikeComment === "function") return api.unlikeComment(commentId);
  if (typeof api.action === "function") return api.action(commentLikePayload(commentId, videoId, liked));
  throw new Error("Liking comments is not available in this build yet");
}

/**
 * Mounts the comments panel into `root`, loading pages by
 * continuation. deps: { youtube, videoId, signedIn, account,
 * toast(msg), sortContinuations: {top, newest}, commentCount }
 */
export async function mountComments(root, continuation, deps = {}) {
  const api = deps.youtube || window.youtube;
  const toast = deps.toast || (() => {});
  let signedIn = deps.signedIn;
  if (signedIn == null) signedIn = !!state.signedIn;
  if (!signedIn && api && typeof api.status === "function" && deps.signedIn == null && !state.signedIn) {
    try { signedIn = !!(await api.status())?.signedIn; } catch { /* stay signed out */ }
  }
  const account = deps.account || state.account || null;
  let sort = deps.initialSort === "newest" ? "newest" : "top";
  const sortContinuations = deps.sortContinuations || {};
  if (!sortContinuations.top && continuation) sortContinuations.top = continuation;

  if (!continuation && !sortContinuations.newest) {
    root.innerHTML = `<div class="cmt"><div class="cmt-empty">Comments are turned off.</div></div>`;
    return;
  }

  // Android (RVX/YouTube app): comments start as a preview box —
  // count + first comment, tap to expand the full panel — so the
  // Up next recommendations sit right below it instead of after
  // the whole comment list. Desktop keeps the full panel open.
  const previewBox = isAndroid();
  root.innerHTML =
    `<div class="cmt yt-comments-panel${previewBox ? " yt-comments-preview" : ""}">` +
    `<div class="cmt-topbar yt-comments-topbar">` +
    `<strong class="yt-comments-count">${escapeHtml(deps.commentCount || "Comments")}</strong>` +
    `<span class="grow"></span>${renderSortToggle(sort)}` +
    (previewBox ? `<button type="button" class="yt-comments-expand" aria-expanded="false" aria-label="Show all comments">${icon("chevronDown", 18)}</button>` : "") +
    `</div>` +
    (signedIn
      ? renderComposer(account)
      : `<div class="cmt-signin yt-comment-signin"><span>Sign in to comment</span></div>`) +
    `<div class="yt-comments-list"><div class="cmt-loading"><span class="spinner"></span>Loading comments…</div></div>` +
    `</div>`;

  // Composer avatar: animation-preserving URL first, the served
  // URL once if it fails, then the initial disc.
  const composerAva = root.querySelector(".yt-comment-composer img.cmt-avatar");
  composerAva?.addEventListener("error", () => {
    const fallback = composerAva.dataset.avaFallback;
    if (fallback && composerAva.getAttribute("src") !== fallback) {
      delete composerAva.dataset.avaFallback;
      composerAva.src = fallback;
      return;
    }
    const disc = document.createElement("span");
    disc.className = "cmt-avatar fallback";
    disc.textContent = (composerAva.dataset.avaName || "?").replace(/^@/, "").trim().charAt(0).toUpperCase() || "?";
    composerAva.replaceWith(disc);
  });

  const listEl = root.querySelector(".yt-comments-list");
  const paintSort = () => {
    root.querySelectorAll(".yt-comment-sort").forEach((b) => {
      const on = b.dataset.sort === sort;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  };

  // Page generation: a slow page must not overwrite a newer sort,
  // and a load-more/replies page fetched before a sort change
  // must not append into the new list.
  let pageGen = 0;
  async function loadPage(plan) {
    const gen = ++pageGen;
    listEl.innerHTML = `<div class="cmt-loading"><span class="spinner"></span>Loading comments…</div>`;
    const page = plan.passSort
      ? await api.comments(plan.continuation, sort)
      : await api.comments(plan.continuation);
    if (gen !== pageGen) return page;
    if (page && page.commentCount) {
      const count = root.querySelector(".yt-comments-count");
      if (count) count.textContent = page.commentCount;
    }
    // A backend that returns per-sort continuations teaches us both.
    if (page?.sortContinuations) Object.assign(sortContinuations, page.sortContinuations);
    if (page?.continuation && !sortContinuations[sort]) sortContinuations[sort] = plan.continuation;
    const comments = Array.isArray(page?.comments) ? page.comments : [];
    listEl.innerHTML =
      comments.map((c) => renderComment(c)).join("") +
      (page?.continuation
        ? `<div class="cmt-footer"><button class="yt-more" id="yt-comments-more" data-token="${escapeHtml(page.continuation)}">Load more comments</button></div>`
        : comments.length ? "" : `<div class="cmt-empty">No comments yet.</div>`);
    return page;
  }

  try {
    let plan = sortPlan(api, sortContinuations, sort, continuation);
    if (!plan.ok) {
      // Initial sort cannot be served (no token): fall back to Top
      // instead of asking the backend for a null continuation.
      sort = "top";
      paintSort();
      plan = sortPlan(api, sortContinuations, sort, continuation);
    }
    await loadPage(plan);
  } catch (e) {
    listEl.innerHTML = `<div class="yt-error">${escapeHtml(e && e.message ? e.message : String(e))}</div>`;
  }

  // Composer behaviour.
  const input = root.querySelector(".yt-comment-input");
  const tools = root.querySelector(".yt-comment-tools");
  const postBtn = root.querySelector(".yt-comment-post");
  const cancelBtn = root.querySelector(".yt-comment-cancel");
  if (input && tools && postBtn) {
    const syncComposer = () => {
      tools.hidden = !input.value.trim() && document.activeElement !== input;
      postBtn.disabled = !input.value.trim();
      input.rows = input.value.includes("\n") ? Math.min(6, input.value.split("\n").length + 1) : 1;
    };
    input.addEventListener("focus", syncComposer);
    input.addEventListener("input", syncComposer);
    cancelBtn?.addEventListener("click", () => {
      input.value = "";
      tools.hidden = true;
      postBtn.disabled = true;
      input.blur();
    });
    postBtn.addEventListener("click", async () => {
      const text = input.value.trim();
      if (!text) return;
      postBtn.disabled = true;
      postBtn.textContent = "Posting…";
      try {
        const result = await postCommentVia(api, deps.videoId, text);
        const posted = result && typeof result === "object" && (result.text || result.id)
          ? result
          : {
              id: result?.commentId || "",
              author: account?.handle || account?.name || "You",
              authorThumbnails: account?.photo ? [{ url: account.photo }] : [],
              text,
              publishedTime: "just now",
              likeCount: "",
            };
        const holder = document.createElement("div");
        holder.innerHTML = renderComment(posted);
        const empty = listEl.querySelector(".cmt-empty");
        if (empty) empty.remove();
        listEl.prepend(holder.firstChild);
        input.value = "";
        tools.hidden = true;
        toast("Comment posted");
      } catch (e) {
        toast(`Could not post comment: ${e && e.message ? e.message : String(e)}`);
      } finally {
        postBtn.textContent = "Comment";
        postBtn.disabled = !input.value.trim();
      }
    });
  }

  // One delegated handler for sort / like / replies / load more, so
  // repaints never need rewiring.
  root.addEventListener("click", async (e) => {
    const panel = root.querySelector(".yt-comments-preview");
    if (panel && !panel.classList.contains("yt-comments-open")) {
      // Collapsed preview box: any tap (except a timestamp/link in
      // the previewed comment) expands the full panel in place.
      if (!e.target.closest?.("[data-comment-seek], a")) {
        panel.classList.add("yt-comments-open");
        panel.querySelector(".yt-comments-expand")?.setAttribute("aria-expanded", "true");
        return;
      }
    } else if (panel && e.target.closest?.(".yt-comments-expand")) {
      panel.classList.remove("yt-comments-open");
      panel.querySelector(".yt-comments-expand")?.setAttribute("aria-expanded", "false");
      return;
    }
    const seekBtn = e.target.closest?.("[data-comment-seek]");
    if (seekBtn) {
      if (typeof deps.onSeek === "function") deps.onSeek(Number(seekBtn.dataset.commentSeek) || 0);
      return;
    }
    const sortBtn = e.target.closest?.(".yt-comment-sort");
    if (sortBtn) {
      const next = sortBtn.dataset.sort;
      if (next === sort) return;
      const plan = sortPlan(api, sortContinuations, next, continuation);
      if (!plan.ok) {
        toast("Newest sort is not available from the backend yet");
        return;
      }
      const prev = sort;
      sort = next;
      paintSort();
      try {
        await loadPage(plan);
      } catch (err) {
        sort = prev;
        paintSort();
        toast(`Could not load ${next === "newest" ? "newest" : "top"} comments: ${err && err.message ? err.message : String(err)}`);
      }
      return;
    }
    const likeBtn = e.target.closest?.(".yt-like-comment");
    if (likeBtn) {
      const id = likeBtn.getAttribute("data-comment-id");
      if (!id || likeBtn.disabled) return;
      const liked = likeBtn.classList.contains("on");
      likeBtn.disabled = true;
      try {
        await likeCommentVia(api, id, deps.videoId, liked);
        likeBtn.classList.toggle("on", !liked);
        likeBtn.setAttribute("aria-pressed", String(!liked));
        const countEl = likeBtn.querySelector(".yt-like-count-text");
        if (countEl) countEl.textContent = tickCommentLikeCount(countEl.textContent, liked ? -1 : 1);
      } catch (err) {
        toast(signedIn
          ? `Could not ${liked ? "unlike" : "like"} comment: ${err && err.message ? err.message : String(err)}`
          : "Sign in to like comments");
      } finally {
        likeBtn.disabled = false;
      }
      return;
    }
    const repliesBtn = e.target.closest?.(".yt-replies-more");
    if (repliesBtn) {
      const token = repliesBtn.getAttribute("data-replies-token");
      if (!token || repliesBtn.disabled) return;
      repliesBtn.disabled = true;
      repliesBtn.textContent = "Loading…";
      const gen = pageGen;
      try {
        const page = await api.replies(token);
        if (gen !== pageGen || !repliesBtn.isConnected) return;
        const seen = new Set();
        const fresh = (page.comments || []).filter((c) => {
          if (!c?.id) return true;
          if (seen.has(c.id)) return false;
          seen.add(c.id);
          return true;
        });
        const holder = document.createElement("div");
        holder.className = "cmt-replies";
        holder.innerHTML = fresh.map((c) => renderComment({ ...c, isReply: true })).join("");
        repliesBtn.replaceWith(holder);
      } catch {
        repliesBtn.disabled = false;
        repliesBtn.textContent = "Try again";
      }
      return;
    }
    const more = e.target.closest?.("#yt-comments-more");
    if (more) {
      const next = more.getAttribute("data-token");
      if (!next || more.disabled) return;
      more.disabled = true;
      more.textContent = "Loading…";
      const gen = pageGen;
      try {
        const page = await api.comments(next);
        if (gen !== pageGen || !more.isConnected) return;
        // Continuations can repeat the tail of the previous page;
        // never render the same comment twice.
        const existing = new Set(
          [...listEl.querySelectorAll(":scope > .cmt-item[data-comment-id]")]
            .map((el) => el.dataset.commentId));
        const fresh = (page.comments || []).filter((c) => {
          if (!c?.id) return true;
          if (existing.has(c.id)) return false;
          existing.add(c.id);
          return true;
        });
        const tmp = document.createElement("div");
        tmp.innerHTML = fresh.map((c) => renderComment(c)).join("");
        const footer = more.closest(".cmt-footer") || more;
        while (tmp.firstChild) listEl.insertBefore(tmp.firstChild, footer);
        if (page.continuation) {
          more.setAttribute("data-token", page.continuation);
          more.disabled = false;
          more.textContent = "Load more comments";
        } else {
          footer.remove();
        }
      } catch {
        more.disabled = false;
        more.textContent = "Try again";
      }
    }
  });
}

/** Back-compat: older callers wired a static page; delegation in
 *  mountComments covers it now, so this is a no-op. */
export function wireComments() {}
