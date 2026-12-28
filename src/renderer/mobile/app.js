// YouTube Android Phase 1 — mobile shell (RVX theme).
//
// Data: window.youtube.* from ../yt-bridge.js (same bridge as desktop).
// Preview fallback (mock.js) is used ONLY when the Tauri bridge is
// absent, i.e. mobile.html opened in a plain browser.
//
// Native hooks contract (Kotlin side, all optional — every call is
// guarded and mirrored as a CustomEvent on document):
//   window.__vertexNative.applyBranding({appName, icon, headerLogo,
//     splashLogo, splashStyle, splashAnimationSizePct,
//     useAsSystemSplash, disableSystemSplash, customDpi,
//     notificationDotColor, themeMode})   -> 'vertex-branding'
//     Native: enable the matching activity-alias (icon+label), set the
//     system splash, apply DPI. Called on boot and on every change.
//   window.__vertexNative.pip(videoId)    -> 'vertex-pip'
//     Native: enterPictureInPictureMode. Falls back to the WebView
//     requestPictureInPicture when the hook is absent.
//   window.__vertexNative.backgroundPlayback({playing, videoId, title})
//     -> 'vertex-background'  Native: foreground service + MediaSession
//     notification so audio survives screen-off.
//   window.__vertexNative.setBrightness(0..1) -> 'vertex-brightness'
//   window.__vertexNative.setVolume(0..1)     -> 'vertex-volume'
//   window.__vertexNative.exit()              -> 'vertex-exit'
//   window.__vertexMobileBack() — native back button calls this; it
//     returns true when the shell handled the press (closed a layer /
//     minimized the player / showed the exit toast). Native exits only
//     when it returns false... except the double-back rule below: the
//     second press inside the timeout calls __vertexNative.exit().
(function () {
  "use strict";
  var VX = window.VX, S = VX.settings, icon = VX.icon;
  var params = new URLSearchParams(location.search);
  // Preview (mock.js) is ONLY for a plain browser: no Tauri core
  // and not the Android shell. Inside the app a missing bridge is
  // an error state with Retry, never mock data — the phone build
  // showing "Preview data" over the feed is exactly the bug this
  // guards. Detection matches yt-bridge.js (core.invoke).
  function isPreview(win, search) {
    var core = win.__TAURI__ && win.__TAURI__.core;
    var hasBridge = !!(core && typeof core.invoke === "function");
    var forced = new URLSearchParams(search || "").get("preview") === "1";
    var host = (win.location && win.location.hostname) || "";
    var appHost = /tauri|asset/.test(host);
    // The Kotlin JavascriptInterface is attached in
    // onWebViewCreate, before any page script, while the
    // __YOUTUBE_ANDROID__ flag script can race page scripts on
    // Android. Either native marker means in-app, never mock.
    var nativeShell = !!(win.__YOUTUBE_ANDROID__ || win.VertexNativeNative || win.__vertexNative);
    return forced || (!hasBridge && !nativeShell && !appHost);
  }
  var preview = isPreview(window, location.search);
  if (preview) console.info("[vertex-mobile] preview data (no Tauri bridge)");
  var api = window.youtube || {};

  /* ---------------- one-time migrations ---------------- */
  // headerLogo defaulted to "Premium" in early builds and the
  // stored value survives the new "Regular" default, so existing
  // installs kept the Premium header. Migrate once; afterwards
  // the user can pick Premium again and it sticks.
  function migrateHeaderLogo(storage, settings) {
    var KEY = "vertex.migrations.v1";
    var done = {};
    try { done = JSON.parse(storage.getItem(KEY) || "{}") || {}; } catch (e) {}
    var changed = false;
    if (!done.headerLogoRegular) {
      if (settings.get("headerLogo") === "Premium") {
        settings.set("headerLogo", "Regular");
        changed = true;
      }
      done.headerLogoRegular = true;
    }
    if (!done.useAppThemeOn) {
      if (!settings.get("useAppThemeColor")) { settings.set("useAppThemeColor", true); changed = true; }
      done.useAppThemeOn = true;
    }
    // Splash defaults (Shihab order, RVX screenshots): Use as
    // system splash + Disable system splash both ON, so the
    // selected icon's animation is the system splash and no
    // static icon shows before it. Stored false/false from the
    // old defaults survives a default change, so migrate once;
    // afterwards either toggle can be turned off and sticks.
    if (!done.splashDefaultsOn) {
      if (!settings.get("useAsSystemSplash")) { settings.set("useAsSystemSplash", true); changed = true; }
      if (!settings.get("disableSystemSplash")) { settings.set("disableSystemSplash", true); changed = true; }
      done.splashDefaultsOn = true;
    }
    // Miniplayer/PiP name off (Shihab order, RVX modern
    // miniplayer shows video only): stored false from the old
    // default survives, so migrate once; the toggle can be
    // turned back off afterwards and sticks.
    if (!done.miniHideTitle) {
      if (!settings.get("revanced_miniplayer_hide_title")) { settings.set("revanced_miniplayer_hide_title", true); changed = true; }
      done.miniHideTitle = true;
    }
    try { storage.setItem(KEY, JSON.stringify(done)); } catch (e) {}
    return changed;
  }
  try { migrateHeaderLogo(localStorage, S); } catch (e) {}

  /* ---------------- sign-in diagnostics ---------------- */
  // Last sign-in attempt, persisted so the reason survives the
  // overlay closing / app restart and can be read on the You
  // page. Cookie VALUES are never stored — only which cookie
  // names arrived (booleans), the stage reached and the error
  // text the backend returned.
  var DIAG_KEY = "vertex.signin-diag.v1";
  function cookieFacts(cookie) {
    var names = String(cookie || "").split(";").map(function (kv) {
      return kv.trim().split("=")[0];
    }).filter(Boolean);
    return {
      count: names.length,
      loginInfo: names.indexOf("LOGIN_INFO") >= 0,
      sapisid: names.indexOf("SAPISID") >= 0,
      secure1p: names.indexOf("__Secure-1PAPISID") >= 0,
      secure3p: names.indexOf("__Secure-3PAPISID") >= 0,
      sid: names.indexOf("SID") >= 0 || names.indexOf("__Secure-1PSID") >= 0
    };
  }
  function recordDiag(stage, message, facts) {
    var diag = { at: Date.now(), stage: stage, message: String(message || "") };
    if (facts) diag.cookies = facts;
    try { localStorage.setItem(DIAG_KEY, JSON.stringify(diag)); } catch (e) {}
    return diag;
  }
  function readDiag() {
    try { return JSON.parse(localStorage.getItem(DIAG_KEY) || "null"); }
    catch (e) { return null; }
  }
  function diagSummary(diag) {
    if (!diag) return "";
    var when = new Date(diag.at || 0);
    var time = isNaN(when) ? "" : when.toLocaleString();
    var bits = ["Last sign-in: " + diag.stage];
    if (diag.message) bits.push(diag.message);
    if (diag.cookies) {
      bits.push("cookies received: " + diag.cookies.count +
        " (LOGIN_INFO " + (diag.cookies.loginInfo ? "yes" : "no") +
        ", SAPISID " + (diag.cookies.sapisid || diag.cookies.secure1p || diag.cookies.secure3p ? "yes" : "no") + ")");
    }
    if (time) bits.push(time);
    return bits.join(" — ");
  }
  // A session file existing is not proof of sign-in: account()
  // answers signedIn:true with empty fields when YouTube treats
  // the cookie as signed out. Identity means a name/handle/
  // email/photo/channel actually came back.
  function hasIdentity(acc) {
    return !!(acc && (acc.name || acc.handle || acc.email || acc.photo ||
      acc.channelId || (Array.isArray(acc.channels) && acc.channels.length)));
  }
  // Pure helpers, exported for the node simulation tests
  // (mobile/app.test.mjs); the shell itself uses them above.
  // In-app update decision: only a backend-confirmed newer
  // release with an APK URL opens the popup. Errors and
  // up-to-date stay silent on the automatic launch check.
  function updateDecision(res) {
    if (!res || res.error) return "silent";
    if (res.update_available && res.download_url) return "show";
    return "current";
  }
  function updateFilename(res) {
    var url = String((res && res.download_url) || "");
    var name = url.split("/").pop() || "";
    try { name = decodeURIComponent(name); } catch (e) {}
    return /\.apk$/i.test(name) ? name
      : "YouTube_" + ((res && res.latest) || "update") + "_arm64.apk";
  }
  // Profile photo as uploaded (same rule as desktop yt-shell.js):
  // YouTube's served =s176-c-k-...-rj form flattens GIF/PNG, so
  // drop only animation/format-killing Google image tokens.
  function parseGoogleImageUrl(u) {
    var m = String(u || "").match(/^((?:https?:)?\/\/(?:[^/?#]*\.)?(?:googleusercontent\.com|ggpht\.com)\/[^?#]*?)=([^?#]+)([?#].*)?$/i);
    return m ? { base: m[1], tokens: m[2].split("-").filter(Boolean), suffix: m[3] || "" } : null;
  }
  function profilePhotoUrl(url) {
    var u = String(url || ""), parsed = parseGoogleImageUrl(u);
    if (!parsed) return u;
    var tokens = parsed.tokens.filter(function (t) {
      return !/^(?:k|rj|rp|rh|a\d+|b?c0x[0-9a-f]+)$/i.test(t);
    });
    return tokens.length === parsed.tokens.length ? u
      : parsed.base + (tokens.length ? "=" + tokens.join("-") : "") + parsed.suffix;
  }
  function avatarSizedVariant(url, size) {
    var u = String(url || ""), parsed = parseGoogleImageUrl(u);
    if (!parsed || !parsed.tokens.some(function (t) { return /^s\d+$/i.test(t); })) return "";
    var tokens = parsed.tokens.filter(function (t) {
      return !/^(?:k|rj|rp|rh|a\d+|b?c0x[0-9a-f]+)$/i.test(t);
    }).map(function (t) { return /^s\d+$/i.test(t) ? "s" + (size || 88) : t; });
    if (!tokens.some(function (t) { return /^(?:c|cc|ci)$/i.test(t); })) {
      tokens.splice(tokens.findIndex(function (t) { return /^s\d+$/i.test(t); }) + 1, 0, "c");
    }
    var next = parsed.base + "=" + tokens.join("-") + parsed.suffix;
    return next !== u ? next : "";
  }
  // Header photo first, then the selected channel's, then any
  // channel photo: account_menu sometimes returns name/handle
  // with no accountPhoto while accounts_list carries the pic.
  function accountPhoto(acc) {
    if (!acc) return "";
    if (acc.photo) return profilePhotoUrl(acc.photo);
    var channels = Array.isArray(acc.channels) ? acc.channels : [];
    var picked = channels.filter(function (c) { return c && c.selected && c.photo; })[0] ||
      channels.filter(function (c) { return c && c.photo; })[0];
    return picked ? profilePhotoUrl(picked.photo) : "";
  }
  /* ---- MUST settings pure logic (RVX schema labels) ---- */
  // DeArrow clean-up (schema desc): capitals -> normal case,
  // emojis / fancy text / repeated ! removed. Only applied to
  // titles without a DeArrow title, and only when enabled.
  function cleanTitle(title) {
    var t = String(title || "")
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
      .replace(/!{2,}/g, "!")
      .replace(/\s+/g, " ").trim();
    // Fancy text: fold fullwidth / mathematical alphanumerics.
    try { t = t.normalize("NFKC"); } catch (e) {}
    if (t && t === t.toUpperCase() && /[A-Z]/.test(t)) {
      t = t.toLowerCase().replace(/(^|[.!?]\s+)([a-z])/g,
        function (m, pre, c) { return pre + c.toUpperCase(); });
    } else {
      t = t.replace(/\b[A-Z]{4,}\b/g, function (w) {
        return w.charAt(0) + w.slice(1).toLowerCase();
      });
    }
    return t;
  }
  // Casual mode: original title wins when DeArrow voters liked
  // the original (an original entry with positive votes).
  function dearrowPickTitle(branding, original, casual, minVotes) {
    if (!branding) return "";
    var titles = Array.isArray(branding.titles) ? branding.titles : [];
    var orig = titles.find(function (t) { return t && t.original; });
    var need = Math.max(1, parseInt(minVotes, 10) || 1);
    if (casual && orig && Number(orig.votes) >= need) return "";
    return branding.title || "";
  }
  var SB_CATS = ["sponsor", "selfpromo", "interaction", "highlight",
    "intro", "outro", "preview", "hook", "filler", "music_offtopic"];
  function sbActionFor(category, get) {
    if (SB_CATS.indexOf(category) < 0) return "Disable";
    return get("sb_" + category) || "Disable";
  }
  function sbColorFor(category, get) {
    if (SB_CATS.indexOf(category) < 0) return "#00d400";
    return get("sb_" + category + "_color") || "#00d400";
  }
  // Stream codec family from the served mime (models.rs mime,
  // e.g. video/webm; codecs="vp9", video/mp4; codecs="avc1...",
  // audio/webm; codecs="opus").
  function codecFamily(mime) {
    var m = String(mime || "").toLowerCase();
    if (/vp9|vp09/.test(m)) return "vp9";
    if (/av01|av1/.test(m)) return "av1";
    if (/avc1|h264/.test(m)) return "avc";
    if (/opus/.test(m)) return "opus";
    if (/mp4a|aac/.test(m)) return "aac";
    if (/webm/.test(m)) return "webm";
    if (/mp4/.test(m)) return "mp4";
    return "";
  }
  // Ads classification for feed/watch items the backend still
  // surfaces (backend strips ad renderers; these catch promoted
  // cards / shelves / banners by their served fields). Returns
  // the settings key that hides the item, or "".
  function adHideKey(v) {
    if (!v || typeof v !== "object") return "";
    var text = [v.title, v.channelName, v.description, v.badge,
      v.viewCountText, v.publishedTime].filter(Boolean).join(" ").toLowerCase();
    if (v.isAd || v.ad || v.promoted) return "revanced_hide_general_ads";
    if (v.paidPromotion || /paid promotion|includes paid promotion/.test(text))
      return "hidePaidPromotion";
    if (/youtube premium|try premium|get premium/.test(text))
      return "hidePremiumPromotion";
    if (/creator store|view products|shopping/.test(text) && v.isShelf)
      return "revanced_hide_creator_store_shelf";
    if (/merchandise|merch shelf/.test(text)) return "hideMerchandise";
    if (v.isShelf && /store|shop/.test(text)) return "revanced_hide_view_products";
    return "";
  }

  /* ---- TOP settings pure logic ---- */
  function keywordPhrases(raw) {
    return String(raw || "").split(/\n|,/).map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean);
  }
  function keywordHidden(v, surfaceKey, get) {
    get = get || function (k) { return S.get(k); };
    if (!v || !get(surfaceKey)) return false;
    var phrases = keywordPhrases(get("revanced_hide_keyword_content_phrases"));
    if (!phrases.length) return false;
    var title = String(v.title || v.text || "").toLowerCase();
    var chan = String(v.channelName || v.author || "").toLowerCase();
    var norm = function (x) { return x.replace(/[^a-z0-9]/g, ""); };
    var useAnd = !!get("revanced_hide_keyword_content_use_and_operator");
    var matchOne = function (ph) {
      if (ph.charAt(0) === "@") return norm(chan) === norm(ph.slice(1));
      var quoted = ph.length > 1 && ph.charAt(0) === '"' && ph.charAt(ph.length - 1) === '"';
      if (quoted) {
        var word = ph.slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        var re = new RegExp("(^|[^a-z0-9])" + word + "([^a-z0-9]|$)");
        return re.test(title) || re.test(chan);
      }
      return title.indexOf(ph) >= 0 || chan.indexOf(ph) >= 0;
    };
    return phrases.some(function (ph) {
      if (useAnd && ph.indexOf("&") >= 0)
        return ph.split("&").map(function (x) { return x.trim(); }).filter(Boolean)
          .every(matchOne);
      return matchOne(ph);
    });
  }
  function viewCountHidden(v, surface, get) {
    get = get || function (k) { return S.get(k); };
    var key = { home: "revanced_hide_video_by_view_counts_home",
      search: "revanced_hide_video_by_view_counts_search",
      subscriptions: "revanced_hide_video_by_view_counts_subscriptions" }[surface];
    if (!key || !get(key) || !v || v.isLive || v.isShort) return false;
    var views = Number(v.viewCount);
    if (!isFinite(views) || views <= 0) return false;
    var less = Number(get("revanced_hide_video_view_counts_less_than"));
    var greater = Number(get("revanced_hide_video_view_counts_greater_than"));
    return (less > 0 && views < less) || (greater > 0 && views > greater);
  }
  function parseRateList(raw, fallback) {
    var vals = String(raw || "").split(/[\s,]+/).map(function (x) { return parseFloat(x); })
      .filter(function (x) { return isFinite(x) && x >= 0.05 && x <= 8; });
    vals = Array.from(new Set(vals)).sort(function (a,b) { return a-b; });
    return vals.length ? vals : (fallback || [0.25,0.5,0.75,1,1.25,1.5,1.75,2]);
  }
  function bypassRedirect(href, enabled) {
    if (!enabled) return href;
    try {
      var u = new URL(href);
      if (/(^|\.)youtube\.com$/i.test(u.hostname) && u.pathname === "/redirect")
        return u.searchParams.get("q") || href;
    } catch (e) {
      var m = String(href).match(/[?&]q=([^&]+)/);
      if (m) { try { return decodeURIComponent(m[1]); } catch (e2) {} }
    }
    return href;
  }
  function linkifyText(text) {
    var out = "", last = 0, re = /https?:\/\/[^\s<>"']+/gi, m;
    text = String(text || "");
    while ((m = re.exec(text))) {
      var href = m[0].replace(/[),.;!?]+$/, "");
      out += esc(text.slice(last, m.index));
      var shown = bypassRedirect(href, S.get("revanced_bypass_url_redirects"));
      out += '<a href="' + esc(shown) + '" data-ext-link="' + esc(shown) + '">' + esc(href) + "</a>";
      last = m.index + href.length;
    }
    return out + esc(text.slice(last));
  }
  function commentSearchMatch(text, query) {
    var q = String(query || "").trim().toLowerCase(); if (!q) return true;
    var hay = String(text || "").toLowerCase();
    var phrases = [], rest = q.replace(/"([^"]+)"/g, function (_, p) { phrases.push(p); return " "; });
    return phrases.every(function (p) { return hay.indexOf(p) >= 0; }) &&
      rest.split(/\s+/).filter(Boolean).every(function (w) { return hay.indexOf(w) >= 0; });
  }
  function carouselHidden(title, get) {
    get = get || function (k) { return S.get(k); };
    if (!get("revanced_hide_comments_carousel")) return false;
    var lines = String(get("revanced_hide_comments_carousel_filter_strings") || "")
      .split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
    return lines.some(function (line) {
      return get("revanced_hide_comments_carousel_filter_type")
        ? String(title || "").indexOf(line) >= 0 : String(title || "") === line;
    });
  }
  function navOrderList(raw) {
    var known = ["home","shorts","subs","notifications","you","search","create","watchlater"];
    var out = String(raw || "").split(/[\s,]+/).map(function (x) { return x.trim().toLowerCase(); })
      .filter(function (x, i, a) { return known.indexOf(x) >= 0 && a.indexOf(x) === i; });
    known.forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); });
    return out;
  }
  function clampDownloadHeight(height, get) {
    get = get || function (k) { return S.get(k); };
    var lo = Number(get("revanced_offline_min_height")) || 144;
    var hi = Number(get("revanced_offline_max_height")) || 4320;
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    return Math.min(hi, Math.max(lo, Number(height) || 720));
  }
  function pickAudioItag(options, get) {
    get = get || function (k) { return S.get(k); };
    var list = (options || []).filter(function (o) {
      var codec = String(o.codec || o.mime || "").toLowerCase();
      if (/opus/.test(codec) && !get("revanced_offline_audio_opus")) return false;
      if (/aac|mp4a|m4a/.test(codec) && !get("revanced_offline_audio_aac")) return false;
      return true;
    });
    if (!list.length) return null;
    var target = parseInt(get("downloadAudioBitrate"), 10);
    var sorted = list.slice().sort(function (a,b) { return (b.bitrate||0)-(a.bitrate||0); });
    if (!target) return sorted[0].itag || null;
    var under = sorted.filter(function (o) { return (o.bitrate || 0) <= target * 1000; });
    return (under[0] || sorted[sorted.length - 1]).itag || null;
  }
  /* Native shell contracts (watch body / nav / settings):
     pure builders so node tests cover the payload shapes the
     Kotlin activities consume. Native side never invents data:
     every field below comes from real watch/settings state. */
  function nativeWatchBody(d, opts) {
    d = d || {}; opts = opts || {};
    var get = opts.get || function () { return undefined; };
    var likeCount = d.likeCount != null && isFinite(Number(d.likeCount))
      ? fmtViews({ viewCount: d.likeCount }).replace(" views", "") : "";
    var avatar = "";
    var thumbs = d.channelThumbnails || d.authorThumbnails;
    if (Array.isArray(thumbs) && thumbs[0] && thumbs[0].url) avatar = thumbs[0].url;
    else if (d.channelAvatar) avatar = d.channelAvatar;
    return {
      channelId: d.channelId || "",
      channelAvatar: avatar,
      subscriberCount: d.subscriberCount || "",
      subscribed: !!d.isSubscribed,
      liked: !!d.isLiked,
      disliked: !!d.isDisliked,
      likeCountText: likeCount,
      dislikeCountText: opts.dislikeCountText || "",
      metaText: [fmtViews(d), d.publishedTime].filter(Boolean).join(" · "),
      viewCountText: fmtViews(d),
      publishedTime: d.publishedTime || "",
      description: cleanDescription(d.description || ""),
      commentsTitle: opts.commentsTitle || "Comments",
      // loaded | empty | loading | off — native shows an honest
      // empty/loading line instead of fake comments.
      commentsState: opts.commentsState || "off",
      comments: (opts.comments || []).slice(0, 50).map(function (c) {
        var av = "";
        var list = c.authorThumbnails || c.channelThumbnails;
        if (Array.isArray(list) && list[0] && list[0].url) av = list[0].url;
        else if (c.channelAvatar) av = c.channelAvatar;
        return { id: c.id || "", author: c.author || "",
          publishedTime: c.publishedTime || "", text: c.text || "",
          likeCountText: c.likeCount == null ? "" : String(c.likeCount),
          avatarUrl: av };
      }),
      related: (opts.related || []).slice(0, 20).map(function (v) {
        return { id: v.id || "", title: v.title || "",
          channel: v.channelName || v.channel || "",
          metaText: [fmtViews(v), v.publishedTime].filter(Boolean).join(" · "),
          durationText: Number(v.durationSecs) > 0 ? fmtDur(v.durationSecs) : "",
          thumbUrl: thumbUrl(v, 480) };
      }),
      showActions: {
        like: !get("hideLikeButton") && !get("revanced_hide_like_dislike_button"),
        dislike: !get("hideDislikeButton") && !get("revanced_hide_like_dislike_button"),
        share: !get("hideShareButton"),
        save: !get("hideSaveButton"),
        download: !get("hideDownloadButton"),
        subscribe: !get("revanced_hide_subscribe_button")
      }
    };
  }
  function nativeSettingItem(item, get) {
    var v = item.key ? get(item.key) : null;
    var sub = "";
    if (item.type === "select") sub = v == null ? "" : String(v);
    else if (item.type === "iconpicker") sub = VX.iconPreset(v).label;
    else if (item.type === "toggle" && (item.summaryOn || item.summaryOff))
      sub = (v ? item.summaryOn : item.summaryOff) || item.desc || "";
    else sub = item.desc || "";
    var enabled = true;
    if (item.enabledBy) enabled = !!get(item.enabledBy);
    if (item.key === "customDarkColor") enabled = get("darkTheme") === "Custom";
    if (item.key === "customLightColor") enabled = get("lightTheme") === "Custom";
    if (item.key === "foregroundColor") enabled = !!get("changeForegroundColor");
    var options = null, optionValues = null;
    if (item.type === "iconpicker") {
      options = VX.iconPresets.map(function (p) { return p.label; });
      optionValues = VX.iconPresets.map(function (p) { return p.id; });
    } else if (Array.isArray(item.options)) {
      options = item.options.slice();
      if (Array.isArray(item.optionValues)) optionValues = item.optionValues.slice();
    }
    return {
      key: item.key || "", label: item.label || "", sub: sub,
      type: item.apkType === "note" ? "note" : (item.type || "action"),
      value: v === undefined ? null : v,
      options: options, optionValues: optionValues,
      min: item.min == null ? null : Number(item.min),
      max: item.max == null ? null : Number(item.max),
      step: item.step == null ? null : Number(item.step),
      unit: item.unit || "",
      enabled: enabled,
      // Action rows return their key in the pick's actions[];
      // "page:<categoryId>" opens that child category.
      action: item.type === "action" ? (item.key || "") : null,
      restart: !!item.restart
    };
  }
  // All categories, child pages flattened with parent id +
  // hideInList so the native list shows top-level only and
  // child pages render from the same payload (no second fetch).
  function nativeSettingsCategories(categories, get) {
    return (categories || []).map(function (c) {
      var items = (c.items || []).filter(function (item) {
        // Same conditional rows the WebView category page hides.
        if (item.key === "themeMode" && c.id === "theme") return false;
        if (item.key === "customAppName" && get("appName") !== "Custom") return false;
        if (item.key === "customVertexSettingsName" &&
            get("vertexSettingsName") !== "Custom") return false;
        return true;
      }).map(function (item) { return nativeSettingItem(item, get); });
      return { id: c.id, title: c.title,
        subtitle: items.length + " settings",
        icon: String(c.title || "?").charAt(0),
        parent: c.parent || null, hideInList: !!c.hideInList,
        items: items };
    });
  }
  // Native settings return contract: old {categoryId} still
  // opens that category; new {changes:{key:value},
  // actions:[key|{key}]} applies values (validated against the
  // schema) and runs action rows. Both may arrive together:
  // changes/actions first, then the category open.
  function applyNativeSettingsPick(pick, hooks) {
    var out = { applied: [], actions: [], categoryId: null, skipped: [] };
    if (!pick || typeof pick !== "object") return out;
    var changes = pick.changes && typeof pick.changes === "object"
      ? pick.changes : {};
    Object.keys(changes).forEach(function (key) {
      var item = hooks.itemFor ? hooks.itemFor(key) : null;
      if (!item || !item.key || item.type === "action" ||
          item.type === "head") { out.skipped.push(key); return; }
      var v = changes[key];
      if (item.type === "toggle") v = !!v;
      else if (item.type === "range") {
        v = Number(v);
        if (!isFinite(v)) { out.skipped.push(key); return; }
        if (item.min != null) v = Math.max(Number(item.min), v);
        if (item.max != null) v = Math.min(Number(item.max), v);
      } else if (item.type === "select") {
        if (Array.isArray(item.options) && item.options.indexOf(v) < 0) {
          out.skipped.push(key); return;
        }
      } else if (item.type === "iconpicker") v = VX.iconPreset(v).id;
      else v = v == null ? "" : String(v);
      hooks.set(key, v);
      out.applied.push(key);
      if (hooks.onChanged) hooks.onChanged(key);
    });
    (Array.isArray(pick.actions) ? pick.actions : []).forEach(function (a) {
      var key = typeof a === "string" ? a
        : (a && (a.key || a.action)) || "";
      if (!key) return;
      out.actions.push(key);
      if (key.indexOf("page:") === 0) {
        if (hooks.openCategory) hooks.openCategory(key.slice(5));
      } else if (hooks.action) hooks.action(key);
    });
    if (pick.categoryId) {
      out.categoryId = pick.categoryId;
      if (hooks.openCategory) hooks.openCategory(pick.categoryId);
    }
    return out;
  }
  function nativeNavState(tab, playerMode, dark, opts) {
    opts = opts || {};
    return { tab: tab || "home",
      visible: playerMode !== "watch" && !opts.hideBar && !opts.autoHidden,
      dark: !!dark };
  }
  // Native bottom-nav customization (RVX Navigation bar page):
  // the exact visible items in saved order plus glass/label/
  // style options and the signed-in You avatar. Mirrors
  // paintNavVisibility so native and web bars never disagree.
  function nativeNavConfig(get, account) {
    get = get || function (k) { return S.get(k); };
    var hide = { home: "revanced_hide_navigation_home_button",
      shorts: "hideShortsButton",
      subs: "revanced_hide_navigation_subscriptions_button",
      notifications: "revanced_hide_navigation_notifications_button",
      you: "revanced_hide_navigation_library_button" };
    var swapped = !!get("revanced_switch_create_with_notifications_button");
    var labels = { home: "Home", shorts: "Shorts", subs: "Subscriptions",
      notifications: "Notifications", you: "You", search: "Search",
      create: "Create", watchlater: "Watch later" };
    var items = navOrderList(get("revanced_navigation_bar_order"))
      .filter(function (id) {
        if (id === "search") return !!get("revanced_show_search_button");
        if (id === "create") return !get("hideCreateButton") && !swapped;
        if (id === "watchlater")
          return !!get("revanced_show_watch_later_button");
        if (id === "notifications")
          return swapped && !get(hide.notifications);
        return !get(hide[id]);
      })
      .map(function (id) { return { id: id, label: labels[id] }; });
    if (!items.length) items = [{ id: "home", label: "Home" }];
    var acc = account || null;
    var signedIn = !!(acc && hasIdentity(acc));
    return {
      items: items,
      labels: get("navLabels") !== false &&
        get("revanced_disable_icon_only_navigation_buttons") !== false,
      narrow: !!get("revanced_enable_narrow_navigation_buttons"),
      style: String(get("revanced_navigation_bar_style") || "Default"),
      glass: !!get("revanced_navigation_bar_glass"),
      glassOpacity: Math.min(100, Math.max(0,
        Number(get("revanced_navigation_bar_glass_opacity")) || 0)),
      glassRound: !!get("revanced_navigation_bar_glass_round"),
      glassEdge: !!get("revanced_navigation_bar_glass_edge"),
      glassHeight: Number(get("revanced_navigation_bar_glass_height")) || 100,
      glassWidth: Number(get("revanced_navigation_bar_glass_width")) || 100,
      glassGap: Number(get("revanced_navigation_bar_glass_button_spacing")) || 48,
      glassBottom: Number(get("revanced_navigation_bar_glass_bottom_spacing")) || 0,
      avatarUrl: signedIn ? accountPhoto(acc) : "",
      avatarLetter: signedIn
        ? String(acc.name || acc.handle || "Y").replace(/^@/, "")
            .charAt(0).toUpperCase() : ""
    };
  }
  // MainActivity re-pushes lastState on every resume and never
  // clears it, so a native watch action carries a one-shot key
  // (videoId + kind + tap time) and JS runs each key once.
  function nativeActionKey(action, videoId) {
    if (!action || !action.kind) return "";
    return (videoId || "") + ":" + action.kind + ":" + (action.at || "");
  }
  VX.mobileLogic = {
    isPreview: isPreview,
    profilePhotoUrl: profilePhotoUrl,
    avatarSizedVariant: avatarSizedVariant,
    accountPhoto: accountPhoto,
    updateDecision: updateDecision,
    updateFilename: updateFilename,
    migrateHeaderLogo: migrateHeaderLogo,
    cookieFacts: cookieFacts,
    diagSummary: diagSummary,
    hasIdentity: hasIdentity,
    cleanTitle: cleanTitle,
    dearrowPickTitle: dearrowPickTitle,
    sbActionFor: sbActionFor,
    sbColorFor: sbColorFor,
    codecFamily: codecFamily,
    adHideKey: adHideKey,
    keywordHidden: keywordHidden,
    viewCountHidden: viewCountHidden,
    parseRateList: parseRateList,
    bypassRedirect: bypassRedirect,
    commentSearchMatch: commentSearchMatch,
    carouselHidden: carouselHidden,
    navOrderList: navOrderList,
    clampDownloadHeight: clampDownloadHeight,
    pickAudioItag: pickAudioItag,
    nativeWatchBody: nativeWatchBody,
    nativeSettingsCategories: nativeSettingsCategories,
    applyNativeSettingsPick: applyNativeSettingsPick,
    nativeNavState: nativeNavState,
    nativeNavConfig: nativeNavConfig,
    nativeActionKey: nativeActionKey
  };

  /* ---------------- helpers ---------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtDur(sec) {
    sec = Math.round(Number(sec) || 0);
    if (!sec) return "0:00";
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
  }
  function fmtViews(v) {
    if (v.viewCountText) return v.viewCountText;
    var n = Number(v.viewCount);
    if (!n) return "";
    var out = n >= 1e9 ? (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M"
      : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(n);
    return out.replace(/\.0([BMK])/, "$1") + " views";
  }
  function bypassImageUrl(url) {
    if (!url || !S.get("revanced_bypass_image_region_restrictions")) return url;
    return String(url).replace(/\/\/[^/]*\.ggpht\.com\//, "//yt4.ggpht.com/");
  }
  function thumbUrl(v, minW) {
    var list = (Array.isArray(v.thumbnails) ? v.thumbnails : []).filter(function (t) { return t && t.url; });
    if (list.length) {
      var sorted = list.slice().sort(function (a, b) { return (a.width || 0) - (b.width || 0); });
      var pick = sorted.find(function (t) { return (t.width || 0) >= (minW || 480); }) || sorted[sorted.length - 1];
      return bypassImageUrl(pick.url);
    }
    return v.thumb || (v.id && !/^preview|^pshort/.test(v.id)
      ? "https://i.ytimg.com/vi/" + v.id + "/hqdefault.jpg" : "");
  }
  function avatarImgHtml(url, name, cls) {
    var letter = String(name || "?").replace(/^@/, "").charAt(0).toUpperCase() || "?";
    var src = bypassImageUrl(profilePhotoUrl(url));
    return '<img' + (cls ? ' class="' + cls + '"' : "") + ' src="' + esc(src) +
      '" alt="" loading="lazy" data-ava-letter="' + esc(letter) +
      '" data-ava-served="' + esc(url) + '">';
  }
  function avatarHtml(v, cls) {
    var list = v.channelThumbnails || v.authorThumbnails || v.thumbnails;
    var url = Array.isArray(list) && list[0] && list[0].url && (v.channelThumbnails || v.authorThumbnails)
      ? list[0].url : (v.channelAvatar || "");
    var name = v.channelName || v.author || v.title || "?";
    if (url) return '<span class="avatar ' + (cls || "") + '">' + avatarImgHtml(url, name) + "</span>";
    return '<span class="avatar ' + (cls || "") + '">' +
      esc(name.replace(/^@/, "").charAt(0).toUpperCase() || "?") + "</span>";
  }
  // A profile/channel photo that fails to load retries the sized
  // variant, then YouTube's served URL, then the letter disc —
  // never a blank/broken disc. Capture phase: img error does
  // not bubble. Inline onerror would be blocked by the CSP.
  document.addEventListener("error", function (e) {
    var img = e.target;
    if (!img || img.tagName !== "IMG" || !img.dataset || !img.dataset.avaLetter) return;
    var step = Number(img.dataset.avaStep || 0);
    var sized = avatarSizedVariant(img.dataset.avaServed || img.src, 176);
    if (step === 0 && sized && sized !== img.src) {
      img.dataset.avaStep = "1"; img.src = sized; return;
    }
    var served = img.dataset.avaServed || "";
    if (step <= 1 && served && served !== img.src) {
      img.dataset.avaStep = "2"; img.src = served; return;
    }
    var host = img.parentElement;
    if (host && host.classList && host.classList.contains("avatar")) {
      host.textContent = img.dataset.avaLetter;
    } else if (host) {
      host.innerHTML = '<span class="avatar nav-avatar-letter">' + esc(img.dataset.avaLetter) + "</span>";
    }
  }, true);
  var toastTimer = 0;
  function toast(msg, ms) {
    var el = $("#toast"); el.textContent = msg; el.classList.add("go");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("go"); },
      Number(ms) > 0 ? Number(ms) : 2400);
  }
  function native(name, arg, eventName) {
    try {
      var n = window.__vertexNative;
      if (n) {
        // Translate shell names to the lib.rs/Kotlin contract.
        if (name === "pip" && n.setPipState && n.pip) {
          n.setPipState(true, !videoEl.paused, videoEl.videoWidth || 16, videoEl.videoHeight || 9);
          if (n.pip()) return true;
        } else if (name === "backgroundPlayback" && n.startBackgroundPlayback) {
          if (arg && arg.playing) n.startBackgroundPlayback(arg.title || "YouTube", arg.artist || "");
          else if (arg && arg.title) n.updateBackgroundPlayback(arg.title, arg.artist || "", false);
          else n.stopBackgroundPlayback();
          return true;
        } else if (name === "fullscreen" && n.setPlayerFullscreen) {
          n.setPlayerFullscreen(!!arg); return true;
        } else if (name === "applyBranding" && n.applyBranding) {
          n.applyBranding({ name: arg.name, icon: arg.icon, splashSize: arg.splashSize,
            splashStyle: arg.splashStyle,
            useSystemSplash: arg.useSystemSplash, disableSystemSplash: arg.disableSystemSplash });
          return true;
        } else if (typeof n[name] === "function") { n[name](arg); return true; }
      }
    } catch (e) { console.warn("[vertex-mobile] native hook failed", name, e); }
    document.dispatchEvent(new CustomEvent(eventName || ("vertex-" + name), { detail: arg }));
    return false;
  }

  /* ---------------- theme / branding ---------------- */
  function resolvedAppName() {
    return S.get("appName") === "Custom" ? (S.get("customAppName") || "YouTube") : S.get("appName");
  }
  function resolvedSettingsName() {
    return S.get("vertexSettingsName") === "Custom"
      ? (S.get("customVertexSettingsName") || "Vertex Settings") : S.get("vertexSettingsName");
  }
  function applyTheme() {
    var mode = S.get("themeMode");
    if (params.get("theme") === "light") mode = "Light";
    if (params.get("theme") === "dark") mode = "Dark";
    var light = mode === "Light" ||
      (mode === "System" && matchMedia("(prefers-color-scheme: light)").matches);
    document.documentElement.dataset.theme = light ? "light" : "dark";
    var r = document.documentElement.style;
    // Custom colours win over the preset they belong to.
    if (!light && S.get("darkTheme") === "Custom") r.setProperty("--bg", S.get("customDarkColor"));
    else if (!light && S.get("darkTheme") === "Amoled Black") r.setProperty("--bg", "#000000");
    else if (!light) r.setProperty("--bg", "#0f0f0f"); // APK yt_black3 / Stock
    if (light && S.get("lightTheme") === "Custom") r.setProperty("--bg", S.get("customLightColor"));
    else if (light) r.setProperty("--bg", "#ffffff");
    r.setProperty("--dot", S.get("notificationDotColor") || "#ff0000");
    r.setProperty("--accent", S.get("accentColor") || "#7fb800");
    r.setProperty("--settings-accent", S.get("settingsAccentColor") || "#9be40b");
    r.setProperty("--card-shading", ((Number(S.get("settingsCardShading")) || 0) / 100).toFixed(2));
    r.setProperty("--seek", S.get("seekbarColor") || "#ff0033");
    if (S.get("changeForegroundColor")) r.setProperty("--text", S.get("foregroundColor"));
    else r.removeProperty("--text");
    var dpi = Number(S.get("customDpi")) || 0;
    r.setProperty("--dpi-scale", dpi ? Math.min(1.6, Math.max(0.7, dpi / 420)).toFixed(3) : 1);
    document.body.classList.toggle("no-nav-anim", !S.get("navAnimations"));
    document.body.classList.toggle("no-nav-labels", !S.get("navLabels"));
    document.body.classList.toggle("use-app-theme", !!S.get("useAppThemeColor")); document.body.classList.toggle("settings-cream", !S.get("useAppThemeColor"));
    renderLogo();
    applyStatusBar(light);
    reportNativeNav();
  }
  /* Status bar (RVX Navigation bar page): Hide status bar OFF,
     Fix status bar covering the top bars ON, translucency
     Default. Native pushes real insets via __vertexInsets;
     CSS keeps every top bar below the status row. */
  window.__vertexInsets = function (top, bottom) {
    var r = document.documentElement.style;
    if (isFinite(top)) r.setProperty("--safe-top", Math.max(0, top) + "px");
    if (isFinite(bottom)) r.setProperty("--safe-bottom", Math.max(0, bottom) + "px");
  };
  function applyStatusBar(light) {
    var fix = S.get("revanced_fix_status_bar_layout") !== false;
    var hide = !!S.get("revanced_hide_status_bar");
    var trans = String(S.get("revanced_status_bar_translucency") || "DEFAULT");
    document.body.classList.toggle("no-status-fix", !fix);
    document.body.classList.toggle("status-translucent", trans === "TRANSPARENT");
    try {
      var n = window.__vertexNative;
      if (n && n.setStatusBar) {
        n.setStatusBar(hide, !!light, trans,
          getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
      }
      if (n && n.getInsets) {
        var tries = 0;
        var poll = function () {
          var ins = null;
          try { ins = n.getInsets(); } catch (e) {}
          if (ins && (ins.top > 0 || ins.bottom > 0)) {
            window.__vertexInsets(ins.top, ins.bottom); return;
          }
          if (++tries < 24) setTimeout(poll, 250);
        };
        poll();
      }
    } catch (e) { console.warn("[vertex-mobile] status bar hook failed", e); }
  }
  function brandingPayload() {
    return {
      name: brandingNameKey(), icon: brandingIconKey(), appName: resolvedAppName(),
      headerLogo: S.get("headerLogo"), splashLogo: S.get("splashLogo"),
      splashStyle: S.get("splashStyle"),
      splashSize: Number(S.get("splashAnimationSizePct")) || 100,
      useSystemSplash: !!S.get("useAsSystemSplash"),
      disableSystemSplash: !!S.get("disableSystemSplash"),
      customDpi: Number(S.get("customDpi")) || 0,
      notificationDotColor: S.get("notificationDotColor"),
      themeMode: S.get("themeMode"), winterStyle: !!S.get("winterStyle")
    };
  }
  // Exact native keys (Branding.kt): the preset id itself, no
  // collapsing into buckets. Name keys match the 5 alias labels;
  // Custom keeps the YouTube launcher label (alias labels are
  // fixed in the manifest) while the custom text shows in-app.
  function brandingNameKey() {
    return { "YouTube": "youtube", "ReVanced Extended": "revanced-extended",
      "RVX": "rvx", "YouTube RVX": "youtube-rvx", "Custom": "custom"
    }[S.get("appName")] || "youtube";
  }
  function brandingIconKey() {
    return VX.iconPreset(S.get("launcherIcon")).id;
  }
  function applyBranding() { native("applyBranding", brandingPayload(), "vertex-branding"); }
  // Real preset artwork extracted from the RVX APK
  // (scripts/generate-branding.py -> mobile/assets/icons/<id>.png).
  function iconImg(preset, size, cls) {
    return '<img class="brand-icon ' + (cls || "") + '" src="mobile/assets/icons/' +
      preset.id + '.png" alt="" width="' + size + '" height="' + size + '">';
  }
  function selectedIconImg(size, cls) {
    return iconImg(VX.iconPreset(S.get("launcherIcon")), size, cls);
  }
  function renderLogo() {
    var header = S.get("headerLogo");
    var html = header === "Premium"
      ? VX.badge("#ff0000", 30) + '<span class="word">Premium</span>'
      : header === "Custom branding"
        ? selectedIconImg(30, "header-brand") +
          '<span class="word">' + esc(resolvedAppName()) + "</span>"
        : VX.badge("#ff0000", 30) + '<span class="word">' + esc(resolvedAppName()) + "</span>";
    document.querySelectorAll(".js-logo").forEach(function (el) { el.innerHTML = html; });
    document.title = resolvedAppName();
  }
  // In-app splash animation (splashStyle Color/Monochrome,
  // splashAnimationSizePct). Skipped when the system splash is
  // used instead: that one already shows the selected icon via
  // the launcher alias theme. The splashless alias keeps the
  // system splash transparent so this is the only splash.
  function showSplash() {
    var style = S.get("splashStyle");
    if (style === "Disabled") return;
    // Use as system splash ON: the alias theme already plays the
    // selected icon's animation as the Android system splash, so
    // an in-app splash on top would be a double splash. Preview
    // (browser screenshot) has no system splash, keep it there.
    if (S.get("useAsSystemSplash") && !preview) return;
    var preset = S.get("splashLogo") === "Original"
      ? VX.iconPreset("youtube") : VX.iconPreset(S.get("launcherIcon"));
    var size = Math.round(112 * (Number(S.get("splashAnimationSizePct")) || 100) / 100);
    var el = document.createElement("div");
    el.className = "app-splash" + (style === "Monochrome" ? " mono" : "");
    el.innerHTML = iconImg(preset, size, "splash-icon");
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add("out"); }, 750);
    setTimeout(function () { el.remove(); }, 1150);
  }

  /* ---------------- navigation state ---------------- */
  var state = {
    tab: "home", overlay: null, // search|settings|vertex|category|downloads
    category: null, account: null, homeContinuation: null,
    homeSeen: {}, homeLoading: false, chipIndex: 0,
    subsFilter: "Latest", subsExpanded: false,
    subsData: null, library: null, downloadsCount: null,
    watch: null, // {id, details, related, streams, segments}
    queue: [], playHistory: [], incognito: false,
    rate: 1, repeat: false, pauseAfterRepeat: false, loopA: null, loopB: null,
    comments: [], commentsContinuation: null, commentsTitle: "Comments",
    downloads: {}, dlProgress: {}, channel: null, startPageConsumed: false,
    autoplay: true, volumeLevel: 1, mutedBefore: 1, shortsRate: 1,
    commentsCarousel: [], pendingComments: false, miniPos: null,
    playerMode: "none", // none|watch|mini
    appVersion: "", update: null, updatePath: "", updateBusy: false
  };
  var TABS = ["home", "shorts", "subs", "notifications", "you"];

  function activeScroller() {
    return document.querySelector(".screen.on") || document.scrollingElement;
  }
  function scrollTop0(smooth) {
    var el = activeScroller();
    if (el) el.scrollTo({ top: 0, behavior: smooth ? "smooth" : "auto" });
  }
  function showTab(tab) {
    
    state.tab = tab;
    document.body.dataset.tab = tab;
    TABS.forEach(function (t) {
      var scr = $("#screen-" + t); if (scr) scr.classList.toggle("on", t === tab);
    });
    document.querySelectorAll(".nav-btn").forEach(function (b) {
      b.classList.toggle("on", b.dataset.tab === tab);
    });
    scrollTop0(false);
    if (tab === "shorts") loadShorts();
    else if (activeShortEl) {
      var sv = activeShortEl.querySelector("video");
      if (sv) sv.pause();
    }
    if (tab === "home") {
      var feed = $("#home-feed");
      if (feed && !feed.querySelector(".card") && !state.homeLoading) loadHome();
    }
    if (tab === "subs") loadSubs();
    if (tab === "you") loadYou();
    paintShortsVisibility(); refreshFeedPlayback();
    reportNativeNav();
  }
  function openOverlay(name) {
    state.overlay = name;
    if (name) document.body.dataset.overlay = name;
    else delete document.body.dataset.overlay;
    ["search", "settings", "vertex", "category", "downloads", "library"].forEach(function (n) {
      $("#overlay-" + n).classList.toggle("on", n === name);
    });
    if (name) $("#overlay-" + name).scrollTop = 0;
  }
  function closeOverlay() { openOverlay(null); }

  /* Native bottom-nav contract (sibling MainActivity renders
     the bar; CSS hides the web nav under body.native-nav):
       JS -> native: __vertexNative.setNativeNav(tab, visible,
         dark) on tab change, theme change, watch open/close.
         visible=false only in watch mode; overlays keep it.
       native -> JS: window.__vertexNativeNav(tab) runs the
         same path as a web nav tap (close overlay, minimize
         watch, show tab). Returns false for an unknown tab. */
  function reportNativeNav() {
    if (!state) return;
    var n = window.__vertexNative;
    var has = !!(n && n.setNativeNav);
    document.body.classList.toggle("native-nav", has);
    if (!has) return;
    var st = nativeNavState(state.tab, state.playerMode,
      document.documentElement.dataset.theme !== "light", {
        hideBar: !!S.get("revanced_hide_navigation_bar"),
        autoHidden: document.body.classList.contains("nav-autohide") &&
          !document.body.classList.contains("nav-show")
      });
    var cfg = JSON.stringify(nativeNavConfig(null, state.account));
    try { n.setNativeNav(st.tab, st.visible, st.dark, cfg); } catch (e) {}
  }
  window.__vertexNativeNav = function (tab) {
    if (tab === "search") {
      openOverlay("search");
      setTimeout(function () { $("#search-input").focus(); }, 60);
      return true;
    }
    if (tab === "watchlater") { openLibrary("watchLater"); return true; }
    if (tab === "create") { toast("Creating needs the native shell"); return true; }
    if (TABS.indexOf(tab) < 0) return false;
    closeOverlay();
    if (state.playerMode === "watch") minimizePlayer();
    showTab(tab);
    return true;
  };

  /* ---------------- cards ---------------- */
  function cardHtml(v, surface) {
    var live = v.isLive || /^live$/i.test(String(v.viewCountText || ""));
    // No duration known (Shorts in search shelves) -> no badge;
    // a "0:00" badge reads as broken/mock data.
    var dur = live ? "LIVE" : (Number(v.durationSecs) > 0 ? fmtDur(v.durationSecs) : "");
    var views = [fmtViews(v), v.publishedTime].filter(Boolean).join(" · ");
    return '<article class="card" data-video="' + esc(v.id) +
      '" data-surface="' + esc(surface || "home") + '" data-title="' + esc(v.title || "") +
      '" data-channel-name="' + esc(v.channelName || "") + '">' +
      '<div class="thumb"><img src="' + esc(thumbUrl(v, 640)) + '" alt="" loading="lazy">' +
      (S.get("feedWatchLater") ? '<button class="feed-watch-later" data-card-act="save" aria-label="Watch later">' + icon("save", 20) + "</button>" : "") +
      (dur ? '<span class="dur' + (live ? " live" : "") + '">' + dur + "</span>" : "") + "</div>" +
      '<div class="card-meta"><span class="card-avatar" data-channel-id="' + esc(v.channelId || "") + '" data-live="' + (live ? "1" : "") + '">' + avatarHtml(v) + "</span>" +
      '<div class="card-text"><div class="card-title">' + esc(v.title) + "</div>" +
      '<div class="card-sub">' + esc([v.channelName, views].filter(Boolean).join(" · ")) + "</div></div>" +
      '<button class="dots" data-menu="' + esc(v.id) + '" aria-label="More actions">' + icon("dots", 20) + "</button></div>" +
      '<div class="card-actions">' +
      '<button data-card-act="like" aria-label="Like">' + icon("like", 20) + "</button>" +
      '<button data-card-act="comment" aria-label="Comments">' + icon("comment", 20) + "</button>" +
      '<button data-card-act="save" aria-label="Save">' + icon("save", 20) + "</button>" +
      "</div></article>";
  }
  function shortCardHtml(v) {
    return '<div class="short-card" data-video="' + esc(v.id) +
      '" data-short="1" data-surface="home">' +
      '<div class="thumb"><img src="' + esc(thumbUrl(v, 360)) + '" alt="" loading="lazy"></div>' +
      '<div class="t">' + esc(v.title) + '</div><div class="v">' + esc(fmtViews(v)) + "</div></div>";
  }
  function relCardHtml(v) {
    var dur = fmtDur(v.durationSecs);
    var sub = [v.channelName, fmtViews(v), v.publishedTime].filter(Boolean).join(" · ");
    return '<div class="rel-card" data-video="' + esc(v.id) +
      '" data-surface="player">' +
      '<div class="thumb"><img src="' + esc(thumbUrl(v, 480)) + '" alt="" loading="lazy">' +
      (dur ? '<span class="dur">' + dur + "</span>" : "") + "</div>" +
      '<div><div class="t">' + esc(v.title) + '</div><div class="s">' + esc(sub) + "</div></div></div>";
  }
  function skeleton(n) {
    var out = "";
    for (var i = 0; i < (n || 3); i++) out += '<div class="skel"><div class="thumb"></div><div class="line"></div><div class="line short"></div></div>';
    return out;
  }
  function emptyHtml(title, body, btn) {
    return '<div class="empty"><div class="big">' + esc(title) + "</div><div>" + esc(body) + "</div>" +
      (btn ? '<div style="margin-top:16px">' + btn + "</div>" : "") + "</div>";
  }

  /* ---------------- ads filter (Ads page) ---------------- */
  // Backend strips ad renderers from InnerTube payloads; these
  // toggles additionally filter promoted/shelf/banner items the
  // parsers still surface, per category. Off = item shows.
  function filterAds(list) {
    return (list || []).filter(function (v) {
      var key = adHideKey(v);
      if (key && S.get(key)) return false;
      if (v && v.isAd && (S.get("hideVideoAds") || S.get("hideFullscreenAds") ||
          S.get("revanced_hide_player_popup_ads"))) return false;
      return true;
    });
  }
  function filterFeed(list, surface) {
    var key = { home: "revanced_hide_keyword_content_home",
      search: "revanced_hide_keyword_content_search",
      subscriptions: "revanced_hide_keyword_content_subscriptions" }[surface];
    return filterAds(list || []).filter(function (v) {
      if (!v) return false;
      if ((surface === "home" || surface === "search") &&
          S.get("revanced_hide_live_streams") && v.isLive) return false;
      if (S.get("hideMixPlaylists") && (v.isMix || /^RD/.test(String(v.playlistId || "")) ||
          /^Mix\b/i.test(String(v.title || "")))) return false;
      if (key && keywordHidden(v, key)) return false;
      if (viewCountHidden(v, surface)) return false;
      return true;
    });
  }
  function shelfHidden(shelf) {
    var title = String((shelf && shelf.title) || "").toLowerCase();
    if (/creator store|store shelf/.test(title))
      return !!S.get("revanced_hide_creator_store_shelf");
    if (/merchandise|merch/.test(title)) return !!S.get("hideMerchandise");
    if (/view products|shopping/.test(title))
      return !!S.get("revanced_hide_view_products");
    if (/premium/.test(title)) return !!S.get("hidePremiumPromotion");
    if (/promotion|banner/.test(title))
      return !!S.get("revanced_hide_promotion_alert_banner");
    if (/self.?sponsor|sponsored/.test(title))
      return !!S.get("revanced_hide_self_sponsor_cards");
    if (/\bmovies?\b/.test(title))
      return !!S.get("revanced_hide_movie_shelf");
    if (S.get("revanced_hide_carousel_shelf_home") &&
        /breaking news|explore more channels|for you|listen again|most relevant|shopping|watch it again|continue watching/.test(title))
      return true;
    return false;
  }
  // Description cleanup for shopping/self-sponsor/premium lines
  // and the paid-promotion label (watch page).
  function cleanDescription(desc) {
    var text = String(desc || "");
    if (S.get("hidePaidPromotion"))
      text = text.replace(/includes paid promotion[^\n]*/gi, "");
    var drop = [];
    if (S.get("revanced_hide_shopping_links")) drop.push(/shop|store|buy now|merch/i);
    if (S.get("revanced_hide_self_sponsor_cards")) drop.push(/sponsor|patreon|join this channel/i);
    if (S.get("hidePremiumPromotion")) drop.push(/youtube premium|try premium/i);
    if (S.get("revanced_hide_end_screen_store_banner")) drop.push(/view products|creator store/i);
    if (drop.length) {
      text = text.split("\n").filter(function (line) {
        return !drop.some(function (re) { return re.test(line) && /https?:|www\./.test(line); });
      }).join("\n");
    }
    return text.trim();
  }

  /* ---------------- DeArrow ---------------- */
  var dearrowCache = {};
  var ALT_THUMB_KEYS = { home: "revanced_alt_thumbnail_home",
    player: "revanced_alt_thumbnail_player",
    search: "revanced_alt_thumbnail_search",
    subscriptions: "revanced_alt_thumbnail_subscriptions",
    library: "revanced_alt_thumbnail_library" };
  function dearrowThumbUrl(id, ts) {
    var base = String(S.get("revanced_alt_thumbnail_dearrow_api_url") ||
      "https://dearrow-thumb.ajay.app/api/v1/getThumbnail").trim();
    if (!/^https?:\/\//.test(base))
      base = "https://dearrow-thumb.ajay.app/api/v1/getThumbnail";
    return base + (base.indexOf("?") >= 0 ? "&" : "?") + "videoID=" +
      encodeURIComponent(id) + "&time=" + Number(ts);
  }
  var dearrowToastShown = false;
  function dearrowIconHtml() {
    return S.get("revanced_dearrow_titles_icon")
      ? ' <span class="dearrow-mark" title="DeArrow title" aria-label="DeArrow title">DA</span>' : "";
  }
  function fetchDearrow(id) {
    if (!id || preview || !api.dearrow) return Promise.resolve(null);
    if (!dearrowCache[id]) {
      dearrowCache[id] = api.dearrow(id).catch(function () {
        if (S.get("revanced_alt_thumbnail_dearrow_connection_toast") && !dearrowToastShown) {
          dearrowToastShown = true;
          toast("DeArrow API is unavailable");
        }
        return null;
      });
    }
    return dearrowCache[id];
  }
  function applyDearrowCards() {
    var altOn = Object.keys(ALT_THUMB_KEYS).some(function (k) {
      return S.get(ALT_THUMB_KEYS[k]) !== "Original thumbnails";
    });
    if (!S.get("dearrowTitles") && !S.get("revanced_dearrow_clean_up_titles") && !altOn) return;
    var cards = Array.prototype.slice.call(
      document.querySelectorAll("[data-video]:not([data-dearrow-done])")).slice(0, 40);
    cards.forEach(function (card) {
      card.dataset.dearrowDone = "1";
      var id = card.dataset.video;
      if (!id || /^preview|^pshort/.test(id)) {
        // Mock/preview ids have no branding; clean-up still applies.
        if (S.get("revanced_dearrow_clean_up_titles")) {
          var t0 = card.querySelector(".card-title, .t");
          if (t0) t0.textContent = cleanTitle(t0.textContent);
        }
        return;
      }
      var surface = card.dataset.surface || "home";
      var altMode = S.get(ALT_THUMB_KEYS[surface] || ALT_THUMB_KEYS.home);
      fetchDearrow(id).then(function (b) {
        if (!card.isConnected) return;
        var titleEl = card.querySelector(".card-title, .t");
        var picked = S.get("dearrowTitles")
          ? dearrowPickTitle(b, titleEl && titleEl.textContent,
              !!S.get("revanced_dearrow_casual_mode"),
              S.get("revanced_dearrow_casual_mode_min_votes")) : "";
        if (titleEl && picked) titleEl.innerHTML = esc(picked) + dearrowIconHtml();
        else if (titleEl && S.get("revanced_dearrow_clean_up_titles"))
          titleEl.textContent = cleanTitle(titleEl.textContent);
        if (altMode === "Original thumbnails") return;
        var img = card.querySelector(".thumb img, img.bg");
        if (!img) return;
        var ts = b && b.thumbnailTimestamp;
        var stillName = { "Beginning of video": "hq1", "End of video": "hq3" }
          [S.get("revanced_alt_thumbnail_stills_time")] || "hq2";
        var still = b && b.randomTime != null
          ? dearrowThumbUrl(id, b.randomTime)
          : "https://i.ytimg.com/vi/" + id + "/" + stillName + ".jpg";
        var next = "";
        if (altMode === "DeArrow & original thumbnails")
          next = ts != null ? dearrowThumbUrl(id, ts) : "";
        else if (altMode === "DeArrow & still captures")
          next = ts != null ? dearrowThumbUrl(id, ts) : still;
        else if (altMode === "Still captures") next = still;
        if (next && img.src !== next) {
          var original = img.src;
          img.addEventListener("error", function () {
            if (img.src === next) img.src = original;
          }, { once: true });
          img.src = next;
        }
      }).catch(function () {});
    });
  }
  var dearrowTimer = 0;
  function scheduleDearrow() {
    clearTimeout(dearrowTimer);
    dearrowTimer = setTimeout(applyDearrowCards, 60);
  }

  /* ---------------- home ---------------- */
  function renderChips(chips) {
    var el = $("#home-chips");
    el.innerHTML = (chips || []).map(function (c, i) {
      return '<button class="chip' + (i === state.chipIndex ? " on" : "") + '" data-chip="' + i +
        '" data-params="' + esc(c.params || "") + '">' + esc(c.label || "") + "</button>";
    }).join("");
    el.style.display = chips && chips.length && !S.get("hideFeedChips") && !S.get("revanced_hide_chips_shelf") && !S.get("revanced_hide_category_bar_in_feed") ? "" : "none";
  }
  function loadContinue() {
    var el = $("#home-continue"); if (!el) return;
    if (state.chipIndex !== 0 || state.incognito || S.get("revanced_hide_carousel_shelf_home")) { el.innerHTML = ""; return; }
    var hp = preview ? VX.mock.history() : (api.history ? api.history() : Promise.resolve([]));
    hp.then(function (items) {
      var list = (Array.isArray(items) ? items : (items.videos || []))
        .filter(function (v) { var pr = Number(v.resumeProgress) || 0; return v && v.id && pr > 0.02 && pr < 0.98 &&
          !keywordHidden(v, "revanced_hide_keyword_content_home") &&
          !(v.isShort && S.get("hideShortsShelf") && S.get("revanced_hide_shorts_shelf_history")); })
        .slice(0, 8);
      if (!list.length || state.chipIndex !== 0) { el.innerHTML = ""; return; }
      el.innerHTML = '<div class="cx-sec-head"><span>Continue watching</span>' +
        (S.get("revanced_hide_show_more_button") ? "" :
        '<button class="cx-see-more" data-lib="history">See more</button>') + '</div>' +
        '<div class="cx-continue-row">' + list.map(function (v) {
          var pr = Number(v.resumeProgress) || 0;
          var left = v.durationSecs ? Math.max(1, Math.round(v.durationSecs * (1 - pr) / 60)) + " min left" : "";
          return '<div class="cx-cont-card" data-video="' + esc(v.id) + '">' +
            '<div class="thumb"><img src="' + esc(thumbUrl(v, 480)) + '" alt="" loading="lazy">' +
            (v.durationSecs ? '<span class="dur">' + fmtDur(v.durationSecs) + "</span>" : "") +
            '<span class="cx-prog"><i style="width:' + Math.round(pr * 100) + '%"></i></span></div>' +
            '<div class="t">' + esc(v.title) + '</div><div class="v">' +
            esc([v.channelName, left].filter(Boolean).join(" · ")) + "</div></div>";
        }).join("") + "</div>";
    }).catch(function () { el.innerHTML = ""; });
  }
  function renderHomePage(page, append) {
    var feed = $("#home-feed");
    if (!append) {
      feed.innerHTML = ""; state.homeSeen = {};
      loadContinue();
    }
    var longs = [], shorts = [];
    var take = function (v) {
      if (!v || !v.id || state.homeSeen[v.id]) return;
      state.homeSeen[v.id] = 1;
      (v.isShort ? shorts : longs).push(v);
    };
    (page.shelves || []).forEach(function (shelf) {
      if (shelfHidden(shelf)) return;
      filterFeed(shelf.videos || [], "home").forEach(take);
    });
    if (Array.isArray(page.videos)) filterFeed(page.videos, "home").forEach(take);
    var shortsBlock = function (list) {
      if (!list.length || (S.get("hideShortsShelf") &&
          S.get("revanced_hide_shorts_shelf_home_related_videos"))) return "";
      return '<div class="shelf-head cx-shorts-head"><span class="shorts-mark">' + icon("bolt", 20) +
        "</span>Shorts</div>" + '<div class="shorts-grid">' +
        list.map(shortCardHtml).join("") + "</div>";
    };
    var html;
    if (append) {
      html = longs.map(function (v) { return cardHtml(v, "home"); }).join("") + shortsBlock(shorts.slice(0, 4));
    } else {
      // Order (user, 2026-12-28): videos first, then Shorts
      // in 2 lines (4 total), then the rest. No featured card.
      html = longs.slice(0, 4).map(function (v) { return cardHtml(v, "home"); }).join("") +
        shortsBlock(shorts.slice(0, 4)) +
        longs.slice(4).map(function (v) { return cardHtml(v, "home"); }).join("");
    }
    feed.insertAdjacentHTML("beforeend", html);
    state.homeContinuation = page.continuation || null;
    $("#home-sentinel").style.display = state.homeContinuation ? "" : "none";
  }
  function homeVideoCount(page) {
    var n = 0;
    (page.shelves || []).forEach(function (s) { n += (s.videos || []).length; });
    return n + (Array.isArray(page.videos) ? page.videos.length : 0);
  }
  var homeGen = 0;
  function loadHome(force) {
    var gen = ++homeGen;
    state.homeLoading = true;
    $("#home-feed").innerHTML = skeleton(3);
    var sentinel = $("#home-sentinel"); if (sentinel) sentinel.style.display = "none";
    // Real API whenever the bridge exists; mock only in preview.
    // A missing bridge inside the app rejects into the error
    // state below instead of throwing synchronously and leaving
    // the skeleton up forever.
    var p;
    if (preview) p = VX.mock.home();
    else if (api.home) {
      p = api.home({
        force: !!force,
        // SWR: a stale page paints first, the fresh one repaints
        // here — without this a stale signed-out/empty page (or
        // the pre-login feed) stayed on screen after refresh.
        onRefresh: function (page) {
          if (S.get("disableAutoFeedRefresh")) return;
          if (gen !== homeGen || state.chipIndex !== 0) return;
          if (homeVideoCount(page) === 0) return;
          renderChips(page.chips);
          renderHomePage(page, false);
        }
      });
    } else p = Promise.reject(new Error("Tauri backend unavailable"));
    // A hung backend/network must not leave the spinner up
    // forever: 25s deadline, then the error state with Retry.
    p = Promise.race([p, new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error("Home feed timed out. Check your connection and try again.")); }, 25000);
    })]);
    return p.then(function (page) {
      if (gen !== homeGen) return;
      // Signed-out home can come back empty (feed nudge only, or a
      // stale empty page from the SWR/disk cache). Never paint a
      // blank feed: force one fresh fetch, then say so + Retry.
      if (!preview && !force && !S.get("disableAutoFeedRefresh") && homeVideoCount(page) === 0) return loadHome(true);
      renderChips(page.chips);
      renderHomePage(page, false);
      if (!preview && homeVideoCount(page) === 0) {
        $("#home-feed").innerHTML = emptyHtml("Nothing here yet",
          "The feed came back empty. Check your connection and try again.",
          '<button class="signin-btn" id="home-retry">Retry</button>');
        var r = $("#home-retry"); if (r) r.onclick = function () { loadHome(true); };
      }
    }).catch(function (e) {
      if (gen !== homeGen) return;
      var snt = $("#home-sentinel"); if (snt) snt.style.display = "none";
      $("#home-feed").innerHTML = emptyHtml("Couldn't load home", String(e && e.message || e),
        '<button class="signin-btn" id="home-retry">Retry</button>');
      var r = $("#home-retry"); if (r) r.onclick = function () { loadHome(true); };
    }).finally(function () { if (gen === homeGen) state.homeLoading = false; });
  }
  function loadHomeMore() {
    if (!state.homeContinuation || state.homeLoading || preview) return;
    state.homeLoading = true;
    api.homeContinue(state.homeContinuation).then(function (page) {
      renderHomePage(page, true);
    }).catch(function () { state.homeContinuation = null; })
      .finally(function () { state.homeLoading = false; });
  }

  /* ---------------- shorts / subs / you ---------------- */
  var shortsLoaded = false, shortsObserver = null, activeShortEl = null;
  var shortsStreamCache = {};
  function activateShort(page) {
    if (!page || activeShortEl === page) return;
    if (activeShortEl) {
      var prev = activeShortEl.querySelector("video");
      if (prev) prev.pause();
    }
    activeShortEl = page;
    var vid = page.querySelector("video");
    var id = page.dataset.video;
    if (!vid || !id) return;
    vid.loop = !!S.get("shortsLoop");
    state.shortsRate = parseFloat(S.get("revanced_default_playback_speed_shorts")) || state.shortsRate || 1;
    vid.playbackRate = state.shortsRate;
    var resumeKey = "vertex.shorts-pos." + id;
    if (S.get("revanced_disable_resuming_shorts_player")) {
      try { localStorage.removeItem(resumeKey); } catch (e) {}
      if (vid.dataset.loaded) vid.currentTime = 0;
    }
    var playIt = function () {
      if (activeShortEl !== page) return;
      if (S.get("revanced_shorts_autoplay")) vid.play().catch(function () {});
      else vid.pause();
    };
    if (vid.dataset.loaded) { playIt(); return; }
    if (preview || !api.watch) return;
    var fetchStreams = shortsStreamCache[id] ||
      (shortsStreamCache[id] = api.watch(id, shortsQualityCap(), false)
        .then(function (d) { return d.streams || []; })
        .catch(function () { return []; }));
    fetchStreams.then(function (streams) {
      if (activeShortEl !== page) return;
      var stream = pickStreamAtHeight(streams, shortsQualityCap());
      if (!stream) return;
      resolveStreamUrls(stream).then(function (urls) {
        if (activeShortEl !== page || !urls.videoUrl) return;
        vid.src = urls.videoUrl;
        vid.dataset.loaded = "1";
        vid.playbackRate = state.shortsRate || 1;
        if (!S.get("revanced_disable_resuming_shorts_player")) {
          try {
            var savedAt = Number(localStorage.getItem(resumeKey)) || 0;
            if (savedAt > 1) vid.currentTime = savedAt;
          } catch (e) {}
        }
        // dash_pair audio rides a synced hidden audio element.
        var aud = page.querySelector("audio");
        if (aud && urls.audioUrl) { aud.src = urls.audioUrl; }
        vid.addEventListener("play", function () {
          if (aud && aud.src) { aud.currentTime = vid.currentTime; aud.play().catch(function () {}); }
        });
        vid.addEventListener("pause", function () { if (aud) aud.pause(); });
        playIt();
      });
    });
  }
  function launchNativeShorts(items) {
    var n = window.__vertexNative;
    if (preview || !n || !n.openNativeShorts || !items.length) return false;
    var slice = items.slice(0, 12);
    Promise.all(slice.map(function (v) {
      var cached = shortsStreamCache[v.id];
      var p = cached || (shortsStreamCache[v.id] =
        api.watch(v.id, shortsQualityCap(), false));
      return p.then(function (res) {
        var stream = pickStreamAtHeight(res.streams || [], shortsQualityCap());
        if (!stream || !stream.url) return null;
        return { id: v.id, title: v.title || "",
          channel: v.channelHandle || v.channelName || "",
          videoUrl: stream.url, audioUrl: stream.audioUrl || "",
          poster: thumbUrl(v, 480) };
      }).catch(function () { return null; });
    })).then(function (list) {
      list = list.filter(Boolean);
      if (!list.length) return;
      try { n.openNativeShorts(JSON.stringify(
        { shorts: list, startIndex: 0, muted: false })); } catch (e) {}
    });
    return true;
  }
  function loadShorts() {
    if (shortsLoaded) {
      if (state.shortsItems) launchNativeShorts(state.shortsItems);
      return;
    }
    shortsLoaded = true;
    var el = $("#shorts-feed");
    el.innerHTML = '<div class="spinner-row"><div class="spin"></div></div>';
    var p = preview ? VX.mock.shorts() : api.shortsFeed(null, null);
    p.then(function (page) {
      var items = filterAds(page.items || page.videos || []);
      state.shortsItems = items;
      if (launchNativeShorts(items)) {
        el.innerHTML = emptyHtml("Shorts", "Playing in the native player.");
        return;
      }
      el.innerHTML = items.map(function (v) {
        var rail = [["like", "Like"], ["dislike", "Dislike"], ["comment", "Comments"], ["share", "Share"], ["save", "Save"]];
        if (S.get("revanced_enable_shorts_custom_actions_toolbar")) {
          if (S.get("revanced_shorts_custom_actions_copy_video_url")) rail.push(["copy", "Copy URL"]);
          if (S.get("revanced_shorts_custom_actions_copy_video_url_timestamp")) rail.push(["copy-time", "Timestamp"]);
          if (S.get("revanced_shorts_custom_actions_external_downloader")) rail.push(["external", "Download"]);
          if (S.get("revanced_shorts_custom_actions_open_video")) rail.push(["open", "Open"]);
          if (S.get("revanced_shorts_custom_actions_speed_dialog")) rail.push(["speed", "Speed"]);
          if (S.get("revanced_shorts_custom_actions_repeat_state")) rail.push(["autoplay", "Autoplay"]);
        }
        rail.push(["more", "More"]);
        return '<section class="short-page" data-video="' + esc(v.id) + '" data-channel-id="' + esc(v.channelId || "") + '">' +
          '<img class="bg" src="' + esc(thumbUrl(v, 480)) + '" alt="">' +
          '<video class="short-video" playsinline preload="metadata" poster="' +
          esc(thumbUrl(v, 480)) + '"></video><audio hidden></audio>' +
          '<div class="shade"></div><div class="short-info">' +
          '<div class="short-channel"><span class="short-avatar" data-channel-id="' + esc(v.channelId || "") + '">' + avatarHtml(v) + '</span>' +
          '<span class="handle">@' + esc(((S.get("revanced_replace_channel_handle")
            ? (v.channelName || v.channelHandle) : (v.channelHandle || v.channelName)) || "channel")
            .replace(/\s+/g, "").replace(/^@/, "")) + "</span>" +
          '<button class="short-subscribe" data-short-act="subscribe" data-video="' + esc(v.id) + '">Subscribe</button></div>' +
          '<div class="short-title">' + esc(v.title) + "</div></div>" +
          '<div class="short-rail">' + rail.map(function (b) {
            var iconName = b[0] === "more" ? "dots" : b[0] === "copy" || b[0] === "copy-time" ? "copy"
              : b[0] === "external" ? "external" : b[0] === "open" ? "play"
              : b[0] === "speed" ? "clock" : b[0] === "autoplay" ? "autoplay" : b[0];
            return '<button class="rail-btn" data-short-act="' + b[0] + '" data-video="' + esc(v.id) +
              '"><span class="disc">' + icon(iconName, 24) + "</span>" + b[1] + "</button>";
          }).join("") + "</div></section>";
      }).join("") || emptyHtml("No Shorts", "Nothing came back from the feed.");
      paintShortsVisibility();
      scheduleDearrow();
      if (shortsObserver) shortsObserver.disconnect();
      if ("IntersectionObserver" in window) {
        shortsObserver = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            if (en.isIntersecting && en.intersectionRatio > 0.6)
              activateShort(en.target);
          });
        }, { root: el, threshold: [0.6] });
        el.querySelectorAll(".short-page").forEach(function (pg) {
          shortsObserver.observe(pg);
          var vid = pg.querySelector("video");
          vid.addEventListener("timeupdate", function () {
            if (!S.get("revanced_disable_resuming_shorts_player") && vid.currentTime > 1) {
              try { localStorage.setItem("vertex.shorts-pos." + pg.dataset.video, String(vid.currentTime)); } catch (e) {}
            }
          });
          vid.addEventListener("ended", function () {
            try { localStorage.removeItem("vertex.shorts-pos." + pg.dataset.video); } catch (e) {}
            if (S.get("shortsLoop")) return; // loop attr replays
            var next = pg.nextElementSibling;
            if (next) next.scrollIntoView({ behavior: "smooth" });
          });
          pg.addEventListener("click", function (e) {
            if (e.target.closest("button")) return;
            if (vid.dataset.loaded) {
              if (vid.paused) vid.play().catch(function () {});
              else vid.pause();
            } else activateShort(pg);
          });
        });
      }
      var first = el.querySelector(".short-page");
      if (first) activateShort(first);
    }).catch(function (e) {
      shortsLoaded = false;
      el.innerHTML = emptyHtml("Couldn't load Shorts", String(e && e.message || e));
    });
  }
  var subsLoaded = false;
  function loadSubs(force) {
    if (subsLoaded && !force) return; subsLoaded = true;
    var el = $("#subs-body");
    el.innerHTML = skeleton(2);
    if (preview) {
      VX.mock.subscriptions().then(function (d) { renderSubs(d.channels, d.videos); });
      return;
    }
    Promise.allSettled([api.subscribedChannels(null), api.subscriptionsFeed(null)])
      .then(function (res) {
        var chans = res[0].status === "fulfilled" ? (res[0].value.channels || []) : [];
        var vids = res[1].status === "fulfilled" ? (res[1].value.videos || []) : [];
        if (!chans.length && !vids.length) {
          el.innerHTML = emptyHtml("Subscriptions",
            "Sign in to see videos from channels you subscribe to.",
            '<button class="signin-btn" data-act="signin">' + icon("user", 18) + "Sign in</button>");
          return;
        }
        renderSubs(chans, vids);
      });
  }
  function isToday(v) {
    return !!v.isLive || /^(just now|today|\d+\s*(second|minute|hour)s?\s*ago)/i.test(String(v.publishedTime || ""));
  }
  function renderSubs(chans, vids) {
    state.subsData = { chans: chans, vids: vids };
    if (S.get("revanced_hide_latest_videos_button") && state.subsFilter === "Latest")
      state.subsFilter = "Videos";
    var f = state.subsFilter;
    vids = filterFeed(vids, "subscriptions");
    if (S.get("hideShortsShelf") &&
        S.get("revanced_hide_shorts_shelf_subscriptions") && f !== "Shorts")
      vids = vids.filter(function (v) { return !v.isShort; });
    var shown = vids.filter(function (v) {
      if (f === "Videos") return !v.isShort && !v.isLive;
      if (f === "Shorts") return !!v.isShort;
      if (f === "Live") return !!v.isLive;
      if (f === "Posts") return false;
      return true;
    });
    var newFrom = {};
    vids.forEach(function (v) { if (isToday(v) && v.channelId) newFrom[v.channelId] = 1; });
    var chanList = state.subsExpanded ? chans : chans.slice(0, 4);
    var today = shown.filter(isToday), earlier = shown.filter(function (v) { return !isToday(v); });
    function group(label, list) {
      return list.length ? (S.get("revanced_hide_section_header_in_feed") ? "" :
        '<div class="cx-group-label">' + label + "</div>") +
        list.map(function (v) { return cardHtml(v, "subscriptions"); }).join("") : "";
    }
    $("#subs-body").innerHTML =
      '<div class="cx-page-title">Subscriptions</div>' +
      (chans.length && !S.get("revanced_hide_subscribed_channels_bar") ? '<div class="sub-channels cx-sub-channels">' + chanList.map(function (c) {
        return '<div class="sub-chan" data-channel="' + esc(c.id) + '"><span class="cx-chan-ava">' +
          avatarHtml({ channelName: c.title, channelThumbnails: c.thumbnails }) +
          (newFrom[c.id] ? '<span class="cx-new-dot"></span>' : "") + "</span>" +
          '<div class="n">' + esc(c.title) + "</div></div>";
      }).join("") +
      (chans.length > 4 ? '<button class="sub-chan cx-see-all" data-subs-all="1">' +
        '<span class="cx-see-all-disc">' + (state.subsExpanded ? "See<br>less" : "See<br>all") + "</span>" +
        '<div class="n">&nbsp;</div></button>' : "") + "</div>" : "") +
      (S.get("revanced_hide_category_bar_in_feed") ? "" :
      '<nav class="chips cx-chips cx-subs-chips" aria-label="Subscription filters">' +
      ["Latest", "Videos", "Shorts", "Live", "Posts"].filter(function (label) {
        return !(label === "Latest" && S.get("revanced_hide_latest_videos_button"));
      }).map(function (label) {
        return '<button class="chip' + (label === f ? " on" : "") + '" data-subs-chip="' + label + '">' + label + "</button>";
      }).join("") + "</nav>") +
      (shown.length ? group("TODAY", today) + group("EARLIER", earlier)
        : emptyHtml("Nothing here", f === "Posts" ? "Community posts are not in this feed yet."
          : "No " + f.toLowerCase() + " from your subscriptions right now."));
  }
  function libCount(lib, key) {
    var list = lib && lib[key];
    return Array.isArray(list) ? list.length : 0;
  }
  function youRow(iconName, title, sub, count, attrs) {
    return '<button class="cx-row" ' + attrs + '><span class="cx-row-ico">' + icon(iconName, 20) + "</span>" +
      '<span class="grow"><span class="t">' + esc(title) + '</span><span class="s">' + esc(sub) + "</span></span>" +
      (count != null ? '<span class="cx-row-count">' + count + "</span>" : "") +
      '<span class="cx-chev">' + icon("chevron", 18) + "</span></button>";
  }
  function renderYou(acc) {
    var lib = state.library;
    // Identity, not just a saved session: an invalid cookie used
    // to paint a signed-in "Your channel" shell with no account.
    var signedIn = hasIdentity(acc);
    var sessionInvalid = !!(acc && acc.sessionInvalid);
    var stats = [
      [libCount(lib, "history"), "History", "history"],
      [libCount(lib, "watchLater"), "Watch later", "watchLater"],
      [libCount(lib, "playlists"), "Playlists", "playlists"],
      [libCount(lib, "liked"), "Liked", "liked"]
    ];
    var channels = signedIn && Array.isArray(acc.channels) ? acc.channels : [];
    var current = channels.filter(function (c) { return c.selected; })[0] || null;
    var photo = signedIn ? accountPhoto(acc) : "";
    var others = channels.filter(function (c) { return !c.selected; });
    var head = signedIn
      ? '<div class="cx-profile">' + avatarHtml({ channelName: acc.name || "You", channelThumbnails: photo ? [{ url: photo }] : [] }, "cx-profile-ava") +
        '<div class="cx-profile-copy"><div class="name">' + esc(acc.name || "Your channel") + "</div>" +
        (acc.handle ? '<div class="handle">' + esc(acc.handle) + "</div>" : "") +
        (acc.email ? '<div class="handle">' + esc(acc.email) + "</div>" : "") + "</div>" +
        '<button class="cx-btn glass cx-signout" data-act="signout">Sign out</button></div>'
      : '<div class="cx-profile">' + avatarHtml({ channelName: "?" }, "cx-profile-ava") +
        '<div class="cx-profile-copy"><div class="name">You</div>' +
        '<div class="handle">' + (sessionInvalid
          ? "A saved session exists but YouTube returned no account for it. Sign in again."
          : "Sign in to like, subscribe and sync history") + "</div></div>" +
        '<button class="cx-btn primary cx-signout" data-act="signin">Sign in</button></div>';
    // Sign-in diagnostics: last attempt + reason, tap to copy.
    // Shown when signed out (where the failure matters) and
    // after any failed attempt even if a session exists.
    var diag = preview ? null : readDiag();
    var diagHtml = diag && (!signedIn || /fail|cancel|error|no account/i.test(diag.stage + " " + diag.message))
      ? '<div class="cx-group-label">SIGN-IN</div><div class="cx-card">' +
        '<button class="cx-row" data-act="signin-diag"><span class="cx-row-ico">' + icon("comment", 20) + "</span>" +
        '<span class="grow"><span class="t">Sign-in diagnostics</span>' +
        '<span class="s">' + esc(diagSummary(diag)) + "</span></span>" +
        '<span class="cx-chev">' + icon("chevron", 18) + "</span></button>" +
        (sessionInvalid
          ? youRow("back", "Sign out", "Clear the saved session that YouTube did not accept", null, 'data-act="signout"')
          : "") +
        "</div>"
      : "";
    var accountCard = '<div class="cx-group-label">ACCOUNT</div><div class="cx-card">' +
      youRow("loop", "Switch account", "Sign in with another Google account", null, 'data-act="switch-account"') +
      (signedIn ? '<div class="cx-row cx-row-static">' +
        avatarHtml({ channelName: (current && current.name) || acc.name || "You",
          channelThumbnails: photo ? [{ url: photo }] : [] }, "cx-chan-row-ava") +
        '<span class="grow"><span class="t">' + esc((current && current.name) || acc.name || "Your channel") + '</span>' +
        '<span class="s">Current channel</span></span>' +
        '<span class="cx-check">' + icon("check", 20) + "</span></div>" : "") +
      others.map(function (c, i) {
        return '<button class="cx-row" data-switch-chan="' + channels.indexOf(c) + '">' +
          avatarHtml({ channelName: c.name || "Channel", channelThumbnails: c.photo ? [{ url: c.photo }] : [] }, "cx-chan-row-ava") +
          '<span class="grow"><span class="t">' + esc(c.name || "Channel") + '</span>' +
          '<span class="s">' + esc(c.handle || "Switch to this channel") + "</span></span>" +
          '<span class="cx-chev">' + icon("chevron", 18) + "</span></button>";
      }).join("") + "</div>";
    $("#you-body").innerHTML = head +
      '<div class="cx-stats">' + stats.map(function (st) {
        return '<button class="cx-stat" data-lib="' + st[2] + '"><span class="n">' + st[0] +
          '</span><span class="l">' + st[1] + "</span></button>";
      }).join("") + "</div>" +
      accountCard + diagHtml +
      '<div class="cx-group-label">YOUR LIBRARY</div><div class="cx-card">' +
      youRow("history", "History", "Videos you watched", libCount(lib, "history"), 'data-lib="history"') +
      youRow("subs", "Watch later", "Saved for later", libCount(lib, "watchLater"), 'data-lib="watchLater"') +
      youRow("playlist", "Playlists", "Created and saved playlists", libCount(lib, "playlists"), 'data-lib="playlists"') +
      (S.get("revanced_show_offline_library_button") ? youRow("download", "Downloads", "Offline videos on this phone", state.downloadsCount, 'data-act="downloads"') : "") +
      "</div>" +
      '<div class="cx-group-label">SETTINGS</div><div class="cx-card">' +
      youRow("gear", "Settings", "App settings", null, 'data-act="settings"') +
      youRow("sliders", "Vertex Settings", "Player, theme and more", null, 'data-act="vertex"') +
      "</div>";
    document.querySelectorAll(".top-avatar-img").forEach(function (el) {
      if (signedIn && photo) el.innerHTML = avatarImgHtml(photo, acc.name || "You");
      else el.textContent = signedIn ? String(acc.name || "Y").charAt(0).toUpperCase() : "?";
    });
    var navAva = $("#nav-you-icon");
    if (navAva && signedIn && photo) navAva.innerHTML = avatarImgHtml(photo, acc.name || "You", "nav-avatar");
    else if (navAva && signedIn) navAva.innerHTML = '<span class="avatar nav-avatar-letter">' +
      esc(String(acc.name || "Y").charAt(0).toUpperCase()) + "</span>";
    else if (navAva) navAva.innerHTML = '<span class="nav-ic nav-ic-you"></span>';
    reportNativeNav();
  }
  function loadYou() {
    if (!state.account) {
      try {
        var cached = JSON.parse(localStorage.getItem("vertex.account-cache.v1") || "null");
        if (cached && hasIdentity(cached)) { state.account = cached; renderYou(cached); }
      } catch (e) {}
    }
    var accP = preview ? VX.mock.account()
      : Promise.allSettled([
          api.account ? api.account() : Promise.reject(new Error("Tauri backend unavailable")),
          api.status ? api.status() : Promise.reject(new Error("Tauri backend unavailable"))
        ]).then(function (r) {
          var acc = r[0].status === "fulfilled" ? (r[0].value || {}) : {};
          var sessionSaved = r[1].status === "fulfilled" && !!(r[1].value && r[1].value.signedIn);
          // Normalize: signedIn means YouTube returned an
          // identity. A saved-but-unaccepted session is flagged
          // so the You page says so instead of faking a channel.
          acc.signedIn = hasIdentity(acc);
          acc.sessionInvalid = sessionSaved && !acc.signedIn;
          if (acc.sessionInvalid && r[0].status === "rejected") {
            acc.accountError = String(r[0].reason && r[0].reason.message || r[0].reason || "");
          }
          return acc;
        });
    var libP = preview ? VX.mock.library()
      : (api.library ? api.library().catch(function () { return null; }) : Promise.resolve(null));
    var dlP = preview ? VX.mock.downloads()
      : (api.downloadList ? api.downloadList().catch(function () { return null; }) : Promise.resolve(null));
    Promise.allSettled([accP, libP, dlP]).then(function (r) {
      var acc = r[0].status === "fulfilled" ? r[0].value : { signedIn: false };
      state.account = acc;
      try {
        if (hasIdentity(acc)) localStorage.setItem("vertex.account-cache.v1", JSON.stringify(acc));
        else localStorage.removeItem("vertex.account-cache.v1");
      } catch (e) {}
      state.library = r[1].status === "fulfilled" ? r[1].value : null;
      var dl = r[2].status === "fulfilled" ? r[2].value : null;
      var dlList = Array.isArray(dl) ? dl : (dl && (dl.items || dl.downloads));
      state.downloadsCount = Array.isArray(dlList) ? dlList.length : null;
      renderYou(acc);
    });
  }
  var LIB_META = {
    history: ["History", "Videos you watch while signed in will show up here."],
    watchLater: ["Watch later", "Save videos to Watch later and they will show up here."],
    playlists: ["Playlists", "Playlists you create or save will show up here."],
    liked: ["Liked videos", "Videos you like will show up here."]
  };
  function openLibrary(key) {
    var meta = LIB_META[key]; if (!meta) return;
    $("#library-title").textContent = meta[0];
    openOverlay("library");
    var body = $("#library-body");
    var paint = function (lib) {
      var list = (lib && lib[key]) || [];
      if (!list.length) { body.innerHTML = emptyHtml(meta[0], meta[1]); return; }
      if (key === "playlists") {
        body.innerHTML = '<div class="cx-card cx-lib-card">' + list.map(function (pl) {
          var n = pl.videoCount != null ? pl.videoCount : (Array.isArray(pl.videos) ? pl.videos.length : null);
          return youRow("playlist", pl.title || pl.name || "Playlist",
            n != null ? n + " videos" : "Playlist", null, 'data-playlist="' + esc(pl.id || "") + '"');
        }).join("") + "</div>";
      } else {
        body.innerHTML = list.filter(function (v) { return v && v.id &&
            !(key === "history" && v.isShort && S.get("hideShortsShelf") &&
              S.get("revanced_hide_shorts_shelf_history")); })
          .map(function (v) { return cardHtml(v, "library"); }).join("");
      }
    };
    if (state.library) paint(state.library);
    else {
      body.innerHTML = skeleton(2);
      (preview ? VX.mock.library() : api.library()).then(function (lib) {
        state.library = lib; paint(lib);
      }).catch(function () { body.innerHTML = emptyHtml(meta[0], meta[1]); });
    }
  }
  function openPlaylist(id, title) {
    if (!id) return;
    $("#library-title").textContent = title || "Playlist";
    var body = $("#library-body");
    body.innerHTML = skeleton(2);
    var p = preview ? Promise.resolve(((state.library || {}).playlists || [])
        .filter(function (pl) { return pl.id === id; })[0] || {})
      : api.playlist(id, null);
    p.then(function (page) {
      var vids = (page && (page.videos || (page.playlist && page.playlist.videos))) || [];
      body.innerHTML = (vids.length
        ? '<div style="padding:12px 16px"><button class="cx-btn primary" id="pl-download">' +
          icon("download", 18) + " Download playlist</button></div>" : "") +
        (vids.length ? vids.map(function (v) { return cardHtml(v, "library"); }).join("")
        : emptyHtml(title || "Playlist", "No videos in this playlist yet."));
      var plBtn = $("#pl-download");
      if (plBtn) plBtn.onclick = function () { startPlaylistDownload(id, vids); };
    }).catch(function (e) {
      body.innerHTML = emptyHtml("Couldn't load playlist", String(e && e.message || e));
    });
  }
  // Failure surface that stays until dismissed (a 2.4s toast is
  // how login failures stayed invisible). Reuses the select
  // dialog shell; data-dialog-cancel already closes it.
  function showMessageDialog(title, body) {
    var dlg = $("#dialog-body");
    if (!dlg) { toast(title + ": " + body); return; }
    dlg.classList.remove("icon-dialog");
    dlg.innerHTML = "<h3>" + esc(title) + "</h3>" +
      '<div class="diag-body">' + esc(body) + "</div>" +
      '<button class="cancel" data-dialog-cancel>OK</button>';
    $("#dialog-wrap").classList.add("on");
  }
  function signInFailed(message, facts) {
    recordDiag("failed", message, facts);
    showMessageDialog("Sign-in failed", message +
      "\n\nDetails are saved under You > Sign-in diagnostics.");
    loadYou();
  }
  function signIn() {
    if (!preview && window.__vertexNative && window.__vertexNative.signIn) {
      // Wrapper returns false when the Kotlin bridge is absent;
      // never leave the user staring at "Opening sign-in…".
      if (window.__vertexNative.signIn() === false) {
        signInFailed("Sign-in is not available in this build (native bridge missing).");
        return;
      }
      recordDiag("opened", "Google sign-in page opened; waiting for it to finish.");
      toast("Opening sign-in…"); return;
    }
    if (preview || !api.loginStart) {
      signInFailed("Sign-in needs the app bridge (Tauri backend unavailable).");
      return;
    }
    recordDiag("opened", "Sign-in started.");
    toast("Opening sign-in…");
    api.loginStart().then(function (st) {
      if (st && st.signedIn) {
        recordDiag("signed in", "Session saved.");
        toast("Signed in");
      } else {
        recordDiag("cancelled", "Sign-in window closed without a session.");
        toast("Sign-in cancelled");
      }
      subsLoaded = false; state.library = null; loadYou(); loadHome(true);
    }).catch(function (e) { signInFailed(String(e && e.message || e)); });
  }

  /* ---------------- player (single surface) ---------------- */
  var playerEl, videoEl, audioEl, controlsTimer = 0;
  // Generation guards: a superseded attach/caption fetch (rapid
  // quality picks, a new video, close) must never land on top of
  // the current one. Desktop yt-player.js does the same with its
  // load/switch sequences; yt-chrome.js with _captionGen.
  var attachGen = 0, captionGen = 0;
  var captionTrackEl = null, captionKey = null, captionBlobUrl = null;
  var captionOverlayEl = null, captionTextEl = null, captionDelayTimer = 0;

  function qualityPrefKey() {
    var conn = navigator.connection || {};
    var mobile = /cellular|2g|3g/.test(conn.type || "") ||
      (conn.effectiveType && /2g|3g/.test(conn.effectiveType));
    return mobile ? "qualityMobile" : "qualityWifi";
  }
  function qualityCap() {
    var q = S.get(qualityPrefKey());
    if (q !== "Auto") return parseInt(q, 10) || 1080;
    // Spoof device dimensions: ask for the maximum ladder
    // (backend already offers to 2160p; Auto normally caps 1080).
    return S.get("revanced_spoof_device_dimensions") ? 2160 : 1080;
  }
  function shortsQualityKey() {
    return qualityPrefKey() === "qualityMobile"
      ? "revanced_default_video_quality_mobile_shorts"
      : "revanced_default_video_quality_wifi_shorts";
  }
  function shortsQualityCap() {
    var q = S.get(shortsQualityKey());
    return q === "Auto" ? 1080 : parseInt(q, 10) || 1080;
  }
  // StreamChoice shape (youtube-core models.rs): {kind:
  // "dash_pair"|"progressive"|"hls", url, audioUrl, label, height,
  // mime, bitrate, hdr, ...}. The watch ladder reaches 2160p
  // regardless of the cap (watch.rs OFFER_MAX_HEIGHT), so every
  // height the sheet lists is a real stream already in hand.
  function playableStreams(streams) {
    return (streams || []).filter(function (s) { return s && s.url; });
  }
  function streamHeights(streams) {
    var seen = {}, out = [];
    playableStreams(streams).forEach(function (s) {
      var h = Number(s.height) || 0;
      if (h > 0 && !seen[h]) { seen[h] = 1; out.push(h); }
    });
    return out.sort(function (a, b) { return b - a; });
  }
  function streamLabel(stream) {
    if (!stream) return "";
    return stream.label || ((Number(stream.height) || 0) ? stream.height + "p" : stream.kind || "");
  }
  function bestStreamAtHeight(streams, height) {
    var pool = playableStreams(streams).filter(function (s) {
      return (Number(s.height) || 0) === height;
    });
    if (!pool.length) return null;
    // Original audio: keep only streams carrying the original
    // track (watch.audioTracks isOriginal); off = default track.
    var tracks = (state.watch && state.watch.audioTracks) || [];
    if (tracks.length > 1) {
      var wantTrack = S.get("revanced_force_original_audio")
        ? tracks.find(function (t) { return t.isOriginal; })
        : tracks.find(function (t) { return t.isDefault; });
      if (wantTrack) {
        var byTrack = pool.filter(function (x) {
          return !x.audioTrackId || x.audioTrackId === wantTrack.id;
        });
        if (byTrack.length) pool = byTrack;
      }
    }
    var dropIfTwin = function (pred) {
      var kept = pool.filter(function (x) { return !pred(x); });
      if (kept.length) pool = kept;
    };
    if (S.get("hdrOff")) dropIfTwin(function (x) { return !!x.hdr; });
    if (S.get("revanced_disable_vp9_codec"))
      dropIfTwin(function (x) { return codecFamily(x.mime) === "vp9"; });
    var codecPref = S.get("revanced_video_codec");
    if (codecPref === "VP9")
      dropIfTwin(function (x) { return codecFamily(x.mime) === "av1"; });
    if (codecPref === "Auto" && videoEl && videoEl.canPlayType &&
        !videoEl.canPlayType('video/mp4; codecs="av01.0.05M.08"'))
      dropIfTwin(function (x) { return codecFamily(x.mime) === "av1"; });
    if (!S.get("revanced_enable_opus_codec"))
      dropIfTwin(function (x) { return codecFamily(x.audioMime) === "opus"; });
    // Drop encodes this WebView says it cannot decode, when any
    // decodable twin exists at the height (desktop pickSwitchStream
    // does the same for MSE); never guess codec support ourselves.
    if (videoEl && videoEl.canPlayType) {
      var playable = pool.filter(function (s) {
        return !s.mime || videoEl.canPlayType(s.mime) !== "";
      });
      if (playable.length) pool = playable;
    }
    var kindRank = function (s) {
      return s.kind === "dash_pair" ? 1 : s.kind === "hls" ? 2 : 0;
    };
    // Simple <video> first (progressive/muxed needs no synced
    // <audio>), then dash_pair, then HLS; HDR last at a height
    // (desktop streamCodecRank), then highest declared bitrate.
    var prioritize = !!S.get("revanced_video_quality_prioritize");
    var forceHdr = !!S.get("revanced_force_hdr_video");
    var opusRank = function (x) {
      return S.get("revanced_enable_opus_codec") &&
        codecFamily(x.audioMime) === "opus" ? 0 : 1;
    };
    var effRank = function (x) {
      var f = codecFamily(x.mime);
      return f === "av1" ? 0 : f === "vp9" ? 1 : 2;
    };
    return pool.slice().sort(function (a, b) {
      return kindRank(a) - kindRank(b) ||
        (forceHdr ? Number(!!b.hdr) - Number(!!a.hdr)
                  : Number(!!a.hdr) - Number(!!b.hdr)) ||
        opusRank(a) - opusRank(b) ||
        (prioritize
          ? (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0)
          : effRank(a) - effRank(b) ||
            (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    })[0];
  }
  // Closest stream to wantHeight, not above it when possible,
  // else the lowest there is (desktop pickQuality). wantHeight
  // <= 0 means the highest available.
  function pickStreamAtHeight(streams, wantHeight) {
    var heights = streamHeights(streams);
    if (!heights.length) {
      var list = playableStreams(streams);
      return list.find(function (s) { return s.kind === "hls"; }) || list[0] || null;
    }
    var want = Number(wantHeight) || 0, pick = null;
    if (want > 0) {
      var under = heights.filter(function (h) { return h <= want; });
      pick = under.length ? under[0] : heights[heights.length - 1];
    } else pick = heights[0];
    return bestStreamAtHeight(streams, pick);
  }
  function pickStream(streams) {
    return pickStreamAtHeight(streams, qualityCap());
  }
  // Resolves proxy/direct URLs WITHOUT touching the elements, so
  // the old stream keeps playing while the proxy answers and the
  // position/paused capture in attachStream is fresh at swap time
  // (capturing earlier rewound playback on desktop).
  function resolveStreamUrls(stream) {
    var direct = {
      videoUrl: stream.url || "",
      audioUrl: stream.kind === "dash_pair" ? (stream.audioUrl || "") : ""
    };
    if (preview || !api.streamProxy) return Promise.resolve(direct);
    return api.streamProxy(stream).then(function (pr) {
      var url = stream.kind === "hls" ? (pr.hlsUrl || pr.videoUrl) : pr.videoUrl;
      if (!url) return direct;
      return {
        videoUrl: url,
        audioUrl: stream.kind === "dash_pair" ? (pr.audioUrl || direct.audioUrl) : ""
      };
    }).catch(function () { return direct; });
  }
  // opts: {preservePosition} for a quality switch (position and
  // paused state read at swap time), or {resumeAt, wasPlaying}
  // for a fresh attach; {watch} pins the attach to that watch so
  // a late proxy answer cannot land on a newer video.
  function attachStream(stream, opts) {
    opts = opts || {};
    if (!stream) return Promise.resolve(false);
    var gen = ++attachGen, watchRef = opts.watch || state.watch;
    return resolveStreamUrls(stream).then(function (urls) {
      if (gen !== attachGen || (watchRef && state.watch !== watchRef)) return false;
      if (!urls.videoUrl) return false;
      var resumeAt = opts.preservePosition ? (videoEl.currentTime || 0)
        : (Number(opts.resumeAt) || 0);
      var wasPlaying = opts.preservePosition
        ? (!videoEl.paused && !videoEl.ended) : !!opts.wasPlaying;
      var rate = state.rate || videoEl.playbackRate || 1, vol = Math.min(1, state.volumeLevel == null ? videoEl.volume : state.volumeLevel);
      playerEl.classList.add("buffering");
      videoEl.addEventListener("loadedmetadata", function () {
        if (gen !== attachGen) return;
        var at = resumeAt;
        if (isFinite(videoEl.duration) && videoEl.duration > 0) {
          at = Math.max(0, Math.min(at, videoEl.duration));
        }
        try { videoEl.currentTime = at; } catch (e) { /* metadata seek retry below */ }
        if (audioEl.src) { try { audioEl.currentTime = at; } catch (e) {} }
        applyRate(rate); applyVolumeLevel(state.volumeLevel == null ? vol : state.volumeLevel);
        if (wasPlaying) {
          videoEl.play().catch(function () {});
          if (audioEl.src) audioEl.play().catch(function () {});
        } else { videoEl.pause(); audioEl.pause(); }
        playerEl.classList.remove("buffering");
        // A src swap can reset the text track mode; re-assert the
        // caption track (same-key apply is a no-op besides that).
        if (state.watch && state.watch.captionsOn) applyCaptions();
        paintPlayState();
      }, { once: true });
      if (opts.preservePosition) {
        videoEl.addEventListener("error", function () {
          if (gen !== attachGen) return;
          playerEl.classList.remove("buffering");
          toast("That quality could not be loaded");
        }, { once: true });
      }
      // dash_pair: point the synced <audio> at the new rendition,
      // unless it already carries that exact audio (same track for
      // every quality — restarting it would glitch). Any other
      // kind must clear it, or the old audio keeps playing over a
      // progressive/HLS stream that has its own.
      if (urls.audioUrl) {
        if (audioEl.getAttribute("src") !== urls.audioUrl) audioEl.src = urls.audioUrl;
      } else if (audioEl.getAttribute("src")) {
        audioEl.pause(); audioEl.removeAttribute("src"); audioEl.load();
      }
      var bufferPref = S.get("revanced_playback_buffer_size");
      videoEl.preload = bufferPref === "Low" ? "metadata" : "auto";
      audioEl.preload = bufferPref === "Low" ? "metadata" : "auto";
      if (S.get("skipSilence") || S.get("revanced_volume_boost")) {
        videoEl.crossOrigin = "anonymous";
        audioEl.crossOrigin = "anonymous";
      }
      videoEl.src = urls.videoUrl;
      applyRate(rate); applyVolumeLevel(state.volumeLevel == null ? vol : state.volumeLevel);
      if (resumeAt > 0) {
        try { videoEl.currentTime = resumeAt; } catch (e) { /* loadedmetadata seek covers it */ }
      }
      return true;
    });
  }
  // Quality sheet pick: persist the preference for the connection
  // in use, then re-attach the real stream at that height (Auto =
  // the qualityCap() pick; there is no adaptive engine on mobile,
  // so Auto is a cap, not ABR — HLS levels likewise cannot be
  // locked in a plain <video> without hls.js).
  function switchQuality(val) {
    var isShort = !!(state.watch && state.watch.isShort);
    if (isShort) {
      if (S.get("revanced_remember_video_quality_shorts_last_selected"))
        S.set(shortsQualityKey(), val);
    } else if (S.get("rememberQuality")) {
      S.set(qualityPrefKey(), val);
    }
    var watch = state.watch;
    var qualityToast = function (msg) {
      if (S.get(isShort ? "revanced_remember_video_quality_shorts_last_selected_toast"
        : "revanced_remember_video_quality_last_selected_toast")) toast(msg);
    };
    if (!watch) { qualityToast("Quality: " + val); return Promise.resolve(false); }
    watch.quality = val;
    var want = val === "Auto" ? qualityCap() : parseInt(val, 10) || 0;
    var next = pickStreamAtHeight(watch.streams, want);
    if (!next) { toast("No playable stream came back"); return Promise.resolve(false); }
    if (watch.currentStream && next.url === watch.currentStream.url &&
        next.kind === watch.currentStream.kind) {
      qualityToast("Quality: " + (val === "Auto" ? "Auto · " : "") + streamLabel(next));
      return Promise.resolve(true);
    }
    var prev = watch.currentStream;
    watch.currentStream = next;
    qualityToast("Quality: " + streamLabel(next) +
      (val !== "Auto" && (Number(next.height) || 0) !== want ? " (closest available)" : ""));
    return attachStream(next, { preservePosition: true, watch: watch })
      .then(function (ok) {
        if (!ok && state.watch === watch) watch.currentStream = prev;
        return ok;
      });
  }

  /* ---------------- captions ---------------- */
  // Subtitle shape (youtube-core models.rs): {url, languageCode,
  // name, isDefault, kind: ""|"asr"|"asr-translated",
  // isAutoGenerated}. Rendering mirrors desktop yt-chrome.js: a
  // hidden <track> for timing, cues painted into a DOM overlay
  // (native PiP shows only the video surface, so captions do not
  // appear there — the overlay is the watch/mini surface).
  function preferredCaptionLang() {
    var stored = String(S.get("revanced_preferred_caption_language") || "").trim().toLowerCase();
    if (stored && stored !== "off") return stored;
    return { English: "en", Bangla: "bn", Hindi: "hi", Arabic: "ar" }[S.get("captionLanguage")] || "";
  }
  function captionLangLabel(label) {
    return { English: "en", Bangla: "bn", Hindi: "hi", Arabic: "ar" }[label] || "";
  }
  function secondaryCaptionLang() {
    var stored = String(S.get("revanced_secondary_caption_language") || "").trim().toLowerCase();
    if (stored && stored !== "off") return stored;
    return captionLangLabel(S.get("captionSecondary"));
  }
  function pickCaptionIndex(subs) {
    if (!subs || !subs.length) return -1;
    var lang = preferredCaptionLang();
    if (lang) {
      var byLang = subs.findIndex(function (s) {
        var code = String(s.languageCode || "").toLowerCase();
        return (code === lang || code.indexOf(lang + "-") === 0 ||
          String(s.name || "").toLowerCase() === lang) && s.kind !== "asr-translated";
      });
      if (byLang >= 0) return byLang;
    }
    var translate = captionLangLabel(S.get("captionAutoTranslate"));
    if (translate) {
      var translated = subs.findIndex(function (s) {
        return s.kind === "asr-translated" &&
          String(s.languageCode || "").toLowerCase().indexOf(translate) === 0;
      });
      if (translated >= 0) return translated;
    }
    var def = subs.findIndex(function (s) { return s.isDefault; });
    if (def >= 0) return def;
    var manual = subs.findIndex(function (s) {
      return !s.isAutoGenerated && s.kind !== "asr" && s.kind !== "asr-translated";
    });
    if (manual >= 0) return manual;
    var asr = subs.findIndex(function (s) { return s.kind === "asr"; });
    return asr >= 0 ? asr : 0;
  }
  function cueLines(texts) {
    var list = (texts || []).map(function (t) {
      return String(t || "")
        .replace(/<[^>]*>/g, "")
        .replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'")
        .replace(/&amp;/gi, "&");
    }).map(function (t) {
      return t.split("\n").map(function (l) {
        return l.replace(/\s+/g, " ").trim();
      }).filter(Boolean);
    }).filter(function (lines) { return lines.length; });
    if (!list.length) return [];
    var lines = list[list.length - 1];
    return lines.length > 2 ? [lines[0], lines.slice(1).join(" ")] : lines;
  }
  function ensureCaptionOverlay() {
    if (captionOverlayEl) return captionOverlayEl;
    var wrap = playerEl.querySelector(".vid-wrap") || playerEl;
    captionOverlayEl = document.createElement("div");
    captionOverlayEl.className = "p-captions";
    captionOverlayEl.hidden = true;
    captionTextEl = document.createElement("span");
    captionOverlayEl.appendChild(captionTextEl);
    var controls = wrap.querySelector(".p-controls");
    if (controls) wrap.insertBefore(captionOverlayEl, controls);
    else wrap.appendChild(captionOverlayEl);
    paintCaptionSize();
    return captionOverlayEl;
  }
  function paintCaptionSize() {
    if (!captionOverlayEl) return;
    var pct = Number(S.get("captionSizePct")) || 100;
    captionOverlayEl.style.setProperty("--caption-scale",
      String(Math.min(2, Math.max(0.5, pct / 100))));
  }
  function renderCues() {
    if (!captionOverlayEl) return;
    var watch = state.watch;
    var track = captionTrackEl && captionTrackEl.track;
    var sub = watch && watch.subtitles ? watch.subtitles[watch.captionIndex] : null;
    var autoStyle = S.get("revanced_auto_captions_style") || "Always show";
    var autoBlocked = sub && (sub.isAutoGenerated || sub.kind === "asr") &&
      (autoStyle === "Never show" ||
       (autoStyle === "Show when unmuted" && videoEl && videoEl.muted) ||
       (autoStyle === "Show when muted" && videoEl && !videoEl.muted));
    var on = !!(watch && watch.captionsOn && watch.captionIndex >= 0 &&
      track && track.mode !== "disabled" && !autoBlocked);
    var lines = on ? cueLines(Array.prototype.map.call(
      track.activeCues || [], function (c) { return c.text; })) : [];
    var text = lines.join("\n");
    if ((S.get("captionStableBlocks") || secondaryCaptionLang()) && text && captionStableText &&
        captionStableText.indexOf(text) === 0 && captionStableText.length > text.length)
      text = captionStableText;
    else if (text) captionStableText = text;
    var secondary = "";
    var strack = secondaryTrackEl && secondaryTrackEl.track;
    if (on && watch.bilingual !== false && strack && strack.mode !== "disabled")
      secondary = cueLines(Array.prototype.map.call(strack.activeCues || [], function (c) { return c.text; })).join("\n");
    var html = esc(text) + (secondary ? '<span class="secondary">' + esc(secondary) + "</span>" : "");
    if (captionTextEl.innerHTML !== html) captionTextEl.innerHTML = html;
    captionOverlayEl.hidden = !text && !secondary;
  }
  function clearSecondaryTrack() {
    if (secondaryTrackEl) {
      if (secondaryTrackEl.track) secondaryTrackEl.track.mode = "disabled";
      secondaryTrackEl.remove(); secondaryTrackEl = null;
    }
    if (secondaryBlobUrl) { URL.revokeObjectURL(secondaryBlobUrl); secondaryBlobUrl = null; }
    secondaryKey = null;
  }
  function applySecondaryCaptions() {
    var watch = state.watch;
    var lang = secondaryCaptionLang();
    var subs = (watch && watch.subtitles) || [];
    var sub = lang && watch && watch.captionsOn && watch.bilingual !== false ? subs.find(function (x, i) {
      return i !== watch.captionIndex && String(x.languageCode || "").toLowerCase().indexOf(lang) === 0;
    }) : null;
    if (!sub || !sub.url) { clearSecondaryTrack(); renderCues(); return Promise.resolve(false); }
    var key = watch.id + "|" + lang + "|" + sub.url;
    if (key === secondaryKey && secondaryTrackEl) {
      if (secondaryTrackEl.track) secondaryTrackEl.track.mode = "hidden";
      renderCues(); return Promise.resolve(true);
    }
    clearSecondaryTrack();
    return fetch(sub.url).then(function (r) { return r.text(); }).then(function (text) {
      if (!/WEBVTT/.test(text.slice(0, 200)) || state.watch !== watch) return false;
      secondaryBlobUrl = URL.createObjectURL(new Blob([text], { type: "text/vtt" }));
      var track = document.createElement("track");
      track.kind = "subtitles"; track.label = sub.name || lang; track.srclang = sub.languageCode || lang;
      track.src = secondaryBlobUrl;
      videoEl.appendChild(track); secondaryTrackEl = track; secondaryKey = key;
      if (track.track) {
        track.track.mode = "hidden";
        track.track.addEventListener("cuechange", renderCues);
      }
      renderCues(); return true;
    }).catch(function () { return false; });
  }
  function clearCaptionTrack() {
    if (captionTrackEl) {
      if (captionTrackEl.track) captionTrackEl.track.mode = "disabled";
      captionTrackEl.remove();
      captionTrackEl = null;
    }
    if (captionBlobUrl) { URL.revokeObjectURL(captionBlobUrl); captionBlobUrl = null; }
    if (captionOverlayEl) captionOverlayEl.hidden = true;
    if (captionTextEl) captionTextEl.textContent = "";
  }
  function applyCaptions() {
    ensureCaptionOverlay();
    paintCaptionSize();
    var watch = state.watch;
    var subs = (watch && watch.subtitles) || [];
    var sub = watch && watch.captionsOn && watch.captionIndex >= 0
      ? subs[watch.captionIndex] : null;
    if (!sub || !sub.url) {
      captionGen++; captionKey = null; clearCaptionTrack(); clearSecondaryTrack(); renderCues();
      return Promise.resolve(false);
    }
    var delayMs = Math.max(-5000, Math.min(5000, Number(S.get("captionDelayMs")) || 0));
    var key = watch.id + "|" + watch.captionIndex + "|" + delayMs;
    // Re-applying the same track is a no-op besides re-asserting
    // hidden mode: changing a <track> src appends cues in
    // Chromium and duplicates them on screen (desktop note).
    if (key === captionKey && captionTrackEl) {
      if (captionTrackEl.track) captionTrackEl.track.mode = "hidden";
      applySecondaryCaptions(); renderCues();
      return Promise.resolve(true);
    }
    var gen = ++captionGen;
    var fetched = typeof fetch === "function"
      ? fetch(sub.url).then(function (resp) {
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          return resp.text();
        }).then(function (text) {
          if (!/WEBVTT/.test(text.slice(0, 200))) throw new Error("not WebVTT");
          return URL.createObjectURL(new Blob([text], { type: "text/vtt" }));
        }).catch(function () { return null; })
      : Promise.resolve(null);
    return fetched.then(function (blobUrl) {
      if (gen !== captionGen || state.watch !== watch) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        return false;
      }
      clearCaptionTrack();
      var track = document.createElement("track");
      track.kind = "subtitles";
      track.label = sub.name || sub.languageCode || "Subtitles";
      track.srclang = sub.languageCode || "en";
      track.dataset.ytCc = "1";
      track.addEventListener("error", function () {
        if (captionTrackEl !== track) return;
        toast("Subtitles could not be loaded for this video");
        watch.captionsOn = false; captionKey = null; renderCues();
      });
      track.addEventListener("load", function () {
        if (captionTrackEl !== track) return;
        if (delayMs && track.track && track.track.cues && !track.dataset.shifted) {
          track.dataset.shifted = "1";
          Array.prototype.forEach.call(track.track.cues, function (cue) {
            try {
              cue.startTime = Math.max(0, cue.startTime + delayMs / 1000);
              cue.endTime = Math.max(cue.startTime, cue.endTime + delayMs / 1000);
            } catch (e) { /* read-only cue in some engines */ }
          });
        }
        renderCues();
      });
      // Direct track load as the fallback when the VTT fetch
      // failed (no CORS headers): the track may simply never
      // load, and the error handler above says so.
      track.src = blobUrl || sub.url;
      videoEl.appendChild(track);
      captionTrackEl = track;
      captionKey = key;
      captionBlobUrl = blobUrl;
      if (track.track) {
        track.track.mode = "hidden";
        track.track.addEventListener("cuechange", function () {
          if (captionTrackEl === track) renderCues();
        });
      }
      applySecondaryCaptions(); renderCues();
      return true;
    });
  }
  function selectCaptions(index) {
    var watch = state.watch;
    var subs = (watch && watch.subtitles) || [];
    if (index >= 0 && !subs[index]) {
      toast("No subtitles for this video");
      return Promise.resolve(false);
    }
    if (!watch) return Promise.resolve(false);
    watch.captionIndex = index;
    watch.captionsOn = index >= 0;
    S.set("captionsDefaultOn", watch.captionsOn);
    toast(watch.captionsOn
      ? "Captions on (" + (subs[index].name || subs[index].languageCode || "") + ")"
      : "Captions off");
    return applyCaptions();
  }
  function captionStateLabel() {
    var watch = state.watch;
    if (!watch) return S.get("captionsDefaultOn") ? "On" : "Off";
    if (!watch.subtitles || !watch.subtitles.length) return "Unavailable";
    if (!watch.captionsOn || watch.captionIndex < 0) return "Off";
    var sub = watch.subtitles[watch.captionIndex];
    return sub ? (sub.name || sub.languageCode || "On") : "On";
  }
  function setMediaSession(d) {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: d.title || "", artist: d.channelName || "",
        artwork: thumbUrl(d, 480) ? [{ src: thumbUrl(d, 480), sizes: "480x270" }] : []
      });
      navigator.mediaSession.setActionHandler("play", function () { playPause(true); });
      navigator.mediaSession.setActionHandler("pause", function () { playPause(false); });
      navigator.mediaSession.setActionHandler("seekbackward", function () { seekBy(-10); });
      navigator.mediaSession.setActionHandler("seekforward", function () { seekBy(10); });
    } catch (e) { /* older WebView */ }
  }
  function playPause(force) {
    // Native player owns this watch: play reopens it at the
    // returned position instead of playing an empty <video>.
    if (state.watch && state.watch.native && force !== false) {
      openNativePlayer(state.watch.currentStream,
        state.watch.nativePosition || 0);
      return;
    }
    var play = typeof force === "boolean" ? force : videoEl.paused;
    if (play) {
      videoEl.play().catch(function () {});
      if (audioEl.src) { audioEl.currentTime = videoEl.currentTime; audioEl.play().catch(function () {}); }
    } else { videoEl.pause(); audioEl.pause(); }
    paintPlayState();
    if (state.watch) native("backgroundPlayback",
      { playing: play && !!S.get("backgroundPlayback"), videoId: state.watch.id, title: state.watch.details.title },
      "vertex-background");
  }
  function paintPlayState() {
    var playing = !videoEl.paused && !videoEl.ended;
    $("#p-play").innerHTML = icon(playing ? "pause" : "play", 30);
    $("#mini-play").innerHTML = icon(playing ? "pause" : "play", 26);
    if ("mediaSession" in navigator) {
      try { navigator.mediaSession.playbackState = playing ? "playing" : "paused"; } catch (e) {}
    }
    syncPipNative();
  }
  function seekBy(sec) {
    videoEl.currentTime = Math.max(0, Math.min(videoEl.duration || 1e9, videoEl.currentTime + sec));
    if (audioEl.src) audioEl.currentTime = videoEl.currentTime;
  }
  function showControls() {
    playerEl.classList.add("show-controls");
    clearTimeout(controlsTimer);
    controlsTimer = setTimeout(function () {
      if (!videoEl.paused) playerEl.classList.remove("show-controls");
    }, 2600);
  }
  /* Single tap anywhere on the player surface (buttons and
     seekbar excluded by the gesture handlers) toggles clean:
     tap hides every control incl. prev/play/next + seekbar,
     tap again brings them back. Tap never pauses/resumes and
     never goes prev/next; those are button-only (user order
     2026-12-28). */
  function toggleControls() {
    if (playerEl.classList.contains("show-controls")) {
      clearTimeout(controlsTimer);
      playerEl.classList.remove("show-controls");
    } else showControls();
  }
  /* No PiP/mini button in the player (Shihab order): back or
     the collapse chevron goes to the miniplayer over the
     previous page; PiP activates only when the app itself is
     minimized while a video is playing. */
  function syncPipNative() {
    var n = window.__vertexNative;
    var playing = !!state.watch && !videoEl.paused && !videoEl.ended;
    if (n && n.setPipAutoEnter)
      n.setPipAutoEnter(!!S.get("pipEnabled") && !!S.get("pipAutoEnter"));
    if (n && n.setPipState)
      n.setPipState(!!S.get("pipEnabled") && playing, playing,
        videoEl.videoWidth || 16, videoEl.videoHeight || 9);
  }
  function setPlayerMode(mode) {
    state.playerMode = mode;
    playerEl.classList.remove("watch", "mini");
    if (mode !== "none") playerEl.classList.add(mode);
    playerEl.style.display = mode === "none" ? "none" : "";
    document.querySelectorAll(".screen").forEach(function (s) {
      s.classList.toggle("has-mini", mode === "mini");
    });
    $("#screen-watch").classList.toggle("on", mode === "watch"); document.body.classList.toggle("watch-mode", mode === "watch");
    // Watch replaces the tab screen; mini/none hands it back.
    TABS.forEach(function (t) {
      var scr = $("#screen-" + t);
      if (scr) scr.classList.toggle("on", mode !== "watch" && t === state.tab);
    });
    if (mode === "watch") showControls();
    paintPlayerSettings();
    reportNativeNav();
  }
  function closePlayer() {
    attachGen++; captionGen++; captionKey = null; clearCaptionTrack(); clearSecondaryTrack(); hideEndscreen(); clearMiniResume();
    videoEl.pause(); audioEl.pause();
    videoEl.removeAttribute("src"); audioEl.removeAttribute("src");
    videoEl.load(); state.watch = null;
    setPlayerMode("none");
    native("backgroundPlayback", { playing: false }, "vertex-background");
  }

  /* Native Media3 player (RVX shell phase 1): watch playback
     leaves the WebView — merged dash_pair audio, real PiP /
     fullscreen rotation, gestures that never scroll the page.
     Shorts stay on the WebView player this phase. Returns
     true when the native activity took the video. */
  function openNativePlayer(stream, resumeAt) {
    var n = window.__vertexNative;
    if (preview || !n || !n.openNativePlayer || !state.watch) return Promise.resolve(false);
    if (state.watch.isShort) return Promise.resolve(false);
    // Native ExoPlayer must get loopback-proxy URLs like the web
    // player: raw googlevideo URLs 403/black-screen in ExoPlayer
    // (video 7: player 0:00 spinner forever). Resolve every
    // stream through the proxy first, then launch.
    var watchRef = state.watch;
    return Promise.all(playableStreams(watchRef.streams).map(function (st) {
      return resolveStreamUrls(st).then(function (urls) {
        return { kind: st.kind || "", url: urls.videoUrl || st.url || "",
          audioUrl: urls.audioUrl || "", height: Number(st.height) || 0,
          label: streamLabel(st) };
      });
    })).then(function (proxyStreams) {
      if (state.watch !== watchRef) return false;
      return launchNativePlayer(stream, resumeAt, proxyStreams);
    }).catch(function () { return false; });
  }
  function launchNativePlayer(stream, resumeAt, proxyStreams) {
    var n = window.__vertexNative;
    if (!n || !n.openNativePlayer || !state.watch) return false;
    var d = state.watch.details || {};
    var commentsState = state.comments.length ? "loaded"
      : state.watch.commentsPage ? "empty"
      : state.watch.commentsContinuation ? "loading" : "off";
    var payload = Object.assign({
      videoId: state.watch.id,
      title: d.title || "",
      channel: d.channelName || "",
      streams: proxyStreams,
      startHeight: stream ? Number(stream.height) || 0 : 0,
      startAt: resumeAt || 0,
      speed: defaultRateForWatch(),
      captionsOn: !!state.watch.captionsOn,
      captionIndex: state.watch.captionIndex,
      aspectMode: playerEl.dataset.aspect || S.get("aspectMode") || "Fit",
      subtitles: (state.watch.subtitles || []).map(function (sub) {
        return { label: sub.name || sub.label || sub.languageCode || "",
          lang: sub.languageCode || sub.lang || "", url: sub.url || "" };
      }),
      segments: (state.watch.segments || []).map(function (seg) {
        return { start: Number(seg.start) || 0, end: Number(seg.end) || 0,
          category: seg.category || "",
          action: sbActionFor(seg.category, function (k) { return S.get(k); }) };
      }),
      dark: document.documentElement.dataset.theme !== "light",
      mini: { enabled: true,
        type: S.get("revanced_miniplayer_type") || "Default",
        widthDip: Number(S.get("revanced_miniplayer_width_dip")) || 192,
        hideTitle: S.get("revanced_miniplayer_hide_title") !== false },
      prevVideoId: (S.get("queueUnlock") && state.playHistory.length > 1)
        ? state.playHistory[state.playHistory.length - 2] : "",
      nextVideoId: state.queue.length ? state.queue[0]
        : ((nextRelated() || {}).id || "")
    }, nativeWatchBody(d, {
      comments: state.comments, commentsTitle: state.commentsTitle,
      commentsState: commentsState, related: state.watch.related,
      dislikeCountText: state.watch.dislikeCountText || "",
      get: function (k) { return S.get(k); }
    }));
    if (!payload.streams.length) return false;
    var ok = false;
    try { ok = !!n.openNativePlayer(JSON.stringify(payload)); } catch (e) { ok = false; }
    if (ok) {
      state.watch.native = true;
      playerEl.classList.remove("buffering");
    }
    return ok;
  }
  /* Native watch actions return in lastState.action:
     {kind: like|dislike|subscribe|save|share|download|comment|
      channel, on: resulting toggle state, commentId, at}.
     MainActivity re-pushes lastState on every resume without
     clearing it, so each action key runs exactly once here.
     Handlers reuse the WebView watch actions (bridgeAction /
     startDownload / comments panel) so native and web agree. */
  var lastNativeActionKey = "";
  function runNativeWatchAction(action) {
    var watch = state.watch, d = (watch && watch.details) || {};
    var id = watch.id;
    if (action.kind === "like" || action.kind === "dislike") {
      var like = action.kind === "like";
      var on = typeof action.on === "boolean" ? action.on
        : !(like ? d.isLiked : d.isDisliked);
      var kind = on ? (like ? "like" : "dislike") : "removeLike";
      bridgeAction({ kind: kind, videoId: id }, null,
        like ? "Sign in to like videos" : "Sign in to dislike videos")
        .then(function (ok) {
          if (!ok || !state.watch || state.watch.id !== id) return;
          if (like) { d.isLiked = on; if (on) d.isDisliked = false; }
          else { d.isDisliked = on; if (on) d.isLiked = false; }
          var lb = $("#w-like"), db = $("#w-dislike");
          if (lb) lb.classList.toggle("on", !!d.isLiked);
          if (db) db.classList.toggle("on", !!d.isDisliked);
        });
    } else if (action.kind === "subscribe") {
      var subOn = typeof action.on === "boolean" ? action.on : !d.isSubscribed;
      bridgeAction({ kind: subOn ? "subscribe" : "unsubscribe",
          channelId: d.channelId },
        subOn ? "Subscribed to " + (d.channelName || "channel")
          : "Unsubscribed", "Sign in to subscribe")
        .then(function (ok) {
          if (!ok) return;
          d.isSubscribed = subOn; subsLoaded = false;
          var sb = $("#w-subscribe");
          if (sb) { sb.classList.toggle("on", subOn);
            sb.textContent = subOn ? "Subscribed" : "Subscribe"; }
        });
    } else if (action.kind === "save") {
      bridgeAction({ kind: "addToWatchLater", videoId: id },
        "Saved to Watch later", "Sign in to save videos");
    } else if (action.kind === "share") {
      var url = watchUrl(id);
      if (navigator.share && S.get("systemShareSheet"))
        navigator.share({ title: d.title, url: url }).catch(function () {});
      else copyText(url, "Link copied");
    } else if (action.kind === "download") {
      // May open the quality sheet in the WebView; it is there
      // when the user returns from the native player.
      startDownload(id, d);
    } else if (action.kind === "comment") {
      openCommentsPanel("");
    } else if (action.kind === "channel") {
      openChannel(d.channelId);
    }
  }
  window.__vertexNativePlayerState = function (json) {
    var st = null;
    try { st = typeof json === "string" ? JSON.parse(json) : json; }
    catch (e) { return; }
    if (!st || !state.watch || st.videoId !== state.watch.id) {
      if (st && st.nextVideoId) openWatch(st.nextVideoId);
      return;
    }
    state.watch.nativePosition = Number(st.position) || 0;
    var key = nativeActionKey(st.action, st.videoId);
    if (key && key !== lastNativeActionKey) {
      lastNativeActionKey = key;
      runNativeWatchAction(st.action);
    }
    if (st.nextVideoId) { openWatch(st.nextVideoId); return; }
    if (st.mini && st.closed) {
      document.body.classList.remove("native-mini");
      closePlayer(); reportNativeNav(); return;
    }
    if (st.mini) {
      // Mini over Home: MainActivity hosts the native mini
      // above the tab screens; the WebView mini surface must
      // not double it, so body.native-mini hides it (CSS).
      document.body.classList.toggle("native-mini", !!st.miniOverHome);
      // Native miniplayer collapsed in its activity; mirror it
      // here so the WebView mini surface agrees on return. The
      // native player still owns playback: mini play reopens it
      // at nativePosition (playPause native branch).
      $("#mini-title").textContent = state.watch.details.title || "";
      $("#mini-channel").textContent =
        state.watch.details.channelName || "";
      setPlayerMode("mini"); paintMini();
      $("#mini-play").innerHTML = icon(st.playing ? "pause" : "play", 26);
      saveMiniResume();
    } else if (state.playerMode === "mini") {
      document.body.classList.remove("native-mini");
      setPlayerMode("watch");
    }
    if (Number(st.duration) > 0) {
      $("#p-time").textContent =
        fmtDur(Math.floor(Number(st.position) || 0)) + " / " +
        fmtDur(Math.floor(Number(st.duration)));
    }
    reportNativeNav();
  };
  // Native mini (over Home) tap-to-expand: MainActivity
  // releases its mini player and reopens the native watch
  // activity; JS just returns to watch mode state.
  window.__vertexNativeMiniExpand = function () {
    document.body.classList.remove("native-mini");
    if (state.watch) setPlayerMode("watch");
    reportNativeNav();
    return true;
  };

  /* ---------------- watch ---------------- */
  function openWatch(id, seed) {
    closeOverlay();
    if (state.playHistory[state.playHistory.length - 1] !== id)
      state.playHistory.push(id);
    // Invalidate any in-flight attach/caption fetch from the
    // previous video so it cannot land on this one.
    attachGen++; captionGen++; captionKey = null; clearCaptionTrack(); clearSecondaryTrack(); hideEndscreen();
    state.watch = null; state.loopA = state.loopB = null; state.repeat = false;
    setPlayerMode("watch");
    scrollTop0(false);
    $("#watch-body").innerHTML = skeleton(1) +
      '<div class="spinner-row"><div class="spin"></div></div>';
    playerEl.classList.add("buffering");
    var p = preview ? VX.mock.watch(id)
      : api.watch(id, qualityCap(), !!S.get("sbEnabled"));
    p.then(function (data) {
      var d = data.details || {};
      var subtitles = (Array.isArray(data.subtitles) ? data.subtitles : [])
        .filter(function (s) { return s && s.url; });
      state.watch = { id: id, details: d, related: data.related || [],
        streams: data.streams || [], subtitles: subtitles,
        segments: (data.sponsorSegments && data.sponsorSegments.length)
          ? data.sponsorSegments : loadSbOffline(id),
        audioTracks: data.audioTracks || [],
        isShort: !!(seed && seed.isShort) || !!d.isShort,
        currentStream: null,
        quality: (seed && seed.isShort) || d.isShort
          ? S.get(shortsQualityKey()) : S.get(qualityPrefKey()),
        captionsOn: !!S.get("captionsDefaultOn") && !S.get("forcedCaptionsOff") && subtitles.length > 0,
        chapters: data.chapters || [], storyboard: data.storyboard || data.storyboardSpec || null,
        commentsPage: data.comments || null,
        captionIndex: pickCaptionIndex(subtitles), bilingual: true,
        commentsContinuation: data.commentsContinuation, commentsTitle: data.commentsTitle };
      sbSkippedOnce = {}; silenceHeard = false; silenceSince = 0;
      saveSbOffline(id, state.watch.segments);
      renderWatch(data);
      sbRefreshFromApi(id);
      if (Number(d.durationSecs) > 0) {
        $("#p-time").textContent = "0:00 / " + fmtDur(d.durationSecs);
      }
      setMediaSession(d);
      $("#mini-title").textContent = d.title || "";
      var pt = $("#p-title"); if (pt) pt.textContent = d.title || "";
      $("#mini-channel").textContent = d.channelName || "";
      var stream = state.watch.isShort
        ? pickStreamAtHeight(data.streams, shortsQualityCap())
        : pickStream(data.streams);
      state.watch.currentStream = stream;
      videoEl.poster = thumbUrl(d, 640);
      applyRate(defaultRateForWatch());
      var resumeAt = seed && seed.resumeAt ? Number(seed.resumeAt) : 0;
      if (!resumeAt && d.isLive && S.get("revanced_remember_livestream_position")) {
        try { resumeAt = Number(localStorage.getItem("vertex.live-pos." + id)) || 0; } catch (e) {}
      }
      var openMode = S.get("revanced_open_videos_fullscreen") || "Disabled";
      if (openMode !== "Disabled" && !(seed && seed.noFullscreen))
        setFullscreen(true, openMode === "Portrait" || S.get("revanced_disable_landscape_mode") ? "portrait" : "landscape");
      paintPlayerSettings();
      if (seed && seed.fullscreen)
        setFullscreen(true, S.get("revanced_disable_landscape_mode") ? "portrait" : "landscape");
      if (state.pendingComments) {
        state.pendingComments = false;
        setTimeout(function () { openCommentsPanel(""); }, 600);
      }
      return openNativePlayer(stream, resumeAt).then(function (nativeOk) {
        if (nativeOk) return null;
        return attachStream(stream, { resumeAt: resumeAt, wasPlaying: !seed || seed.wasPlaying !== false, watch: state.watch })
        .then(function (ok) {
          playerEl.classList.remove("buffering");
          if (ok) { playPause(true); applyCaptions(); }
          else if (!preview) toast("No playable stream came back");
          paintPlayState();
        });
      });
    }).catch(function (e) {
      playerEl.classList.remove("buffering");
      $("#watch-body").innerHTML = emptyHtml("Couldn't load this video", String(e && e.message || e),
        '<button class="signin-btn" id="watch-retry">Retry</button>');
      var r = $("#watch-retry"); if (r) r.onclick = function () { openWatch(id, seed); };
    });
  }
  function renderWatch(data) {
    var d = data.details || {};
    var meta = [fmtViews(d), d.publishedTime].filter(Boolean).join(" · ");
    var likeCount = d.likeCount != null && isFinite(Number(d.likeCount))
      ? fmtViews({ viewCount: d.likeCount }).replace(" views", "") : "";
    var acts = "";
    if (!S.get("revanced_hide_like_dislike_button") &&
        (!S.get("hideLikeButton") || !S.get("hideDislikeButton"))) {
      acts += '<div class="like-split' + (S.get("ryd_compact_layout") ? " compact" : "") + '">' +
        (S.get("hideLikeButton") ? "" : '<button id="w-like" class="' + (d.isLiked ? "on" : "") + '">' +
          icon("like", 16) + '<span id="w-like-count">' + esc(likeCount || "Like") + "</span></button>") +
        (S.get("hideLikeButton") || S.get("hideDislikeButton") ? "" : '<span class="sep"></span>') +
        (S.get("hideDislikeButton") ? "" : '<button id="w-dislike" class="' + (d.isDisliked ? "on" : "") +
          '" aria-label="Dislike">' + icon("dislike", 16) +
          '<span id="w-dislike-count"></span></button>') + "</div>";
    }
    if (!S.get("hideDownloadButton")) acts += '<button class="pill" id="w-download">' + icon("download", 19) + "Download</button>";
    if (!S.get("hideShareButton")) acts += '<button class="pill" id="w-share">' + icon("share", 19) + "Share</button>";
    if (!S.get("hideSaveButton")) acts += '<button class="pill" id="w-save">' + icon("save", 19) + "Save</button>";
    if (!S.get("revanced_hide_more_button"))
      acts += '<button class="pill" id="w-more" aria-label="More">' + icon("dots", 19) + "</button>";

    $("#watch-body").innerHTML =
      '<div class="watch-title">' + esc(d.title || "") + "</div>" +
      (meta && !S.get("revanced_hide_video_details_section") ? '<div class="watch-meta">' + esc(meta) + (d.description ? ' <span class="more">...more</span>' : "") + "</div>" : "") +
      '<div class="channel-row"><span class="card-avatar" data-channel-id="' + esc(d.channelId || "") + '">' + avatarHtml(d) + "</span>" +
      '<div style="min-width:0"><div class="channel-name">' + esc(d.channelName || "") + "</div>" +
      (d.subscriberCount ? '<div class="channel-subs">' + esc(d.subscriberCount) + "</div>" : "") + "</div>" +
      (S.get("revanced_hide_subscribe_button") ? "" :
      '<button class="subscribe' + (d.isSubscribed ? " on" : "") + '" id="w-subscribe">' +
      (d.isSubscribed ? "Subscribed" : "Subscribe") + "</button>") + "</div>" +
      (S.get("revanced_hide_action_bar") ? "" :
      '<div class="actions layout-' + String(S.get("revanced_video_action_bar_layout") || "Default")
        .toLowerCase().replace(/[^a-z]+/g, "-") + '">' + acts + "</div>") +
      (d.description && !S.get("hideDescriptionSections")
        ? '<div class="desc-box' + (S.get("revanced_expand_video_description") ? "" : " clamped") +
          (S.get("revanced_copy_select_text") && !S.get("revanced_disable_video_description_interaction") ? " selectable" : "") +
          (S.get("revanced_disable_video_description_interaction") ? " no-interact" : "") +
          '" id="w-desc">' + linkifyText(cleanDescription(d.description)) + "</div>" : "") +
      (S.get("revanced_fix_transcript") && !S.get("revanced_hide_transcript_section") ? '<button class="pill transcript-btn" data-act="transcript">Transcript</button>' : "") +
      (!S.get("revanced_hide_shorts_shelf_video_description") &&
        (data.related || []).some(function (v) { return v.isShort; })
        ? '<div class="section-title">Shorts</div><div class="shorts-grid">' +
          (data.related || []).filter(function (v) { return v.isShort; }).slice(0, 4).map(shortCardHtml).join("") + "</div>" : "") +
      (S.get("hideComments") || S.get("hideCommentsPreview") ? "" :
        '<div class="comments-preview"><div class="section-title" id="w-comments-title">' + esc(data.commentsTitle || "Comments") + '</div><div id="w-comments-carousel"></div><div id="w-comments">' +
        '<div class="spinner-row"><div class="spin"></div></div></div></div>') +
      (S.get("revanced_hide_related_videos") ? "" :
      '<div class="section-title">Up next</div><div id="w-related">' +
      filterFeed(data.related || [], "home").filter(function (v) {
        return !(v.isShort && S.get("hideShortsShelf") &&
          S.get("revanced_hide_shorts_shelf_home_related_videos"));
      }).map(relCardHtml).join("") + "</div>");
    wireWatchActions(d);
    loadComments(data);
    applyDearrowWatch(d);
    loadDislikeCount(state.watch.id);
    paintSbSeekbar();
  }
  // Return YouTube Dislike: backend yt_return_dislike
  // (returnyoutubedislikeapi.com/votes), count beside the
  // dislike button. Off = no fetch, no count.
  function loadDislikeCount(id) {
    var el = $("#w-dislike-count");
    if (!el || !S.get("returnDislike") || preview || !api.returnDislike) return;
    api.returnDislike(id).then(function (r) {
      if (!state.watch || state.watch.id !== id) return;
      var n = r && Number(r.dislikes), likes = r && Number(r.likes);
      if (S.get("returnDislikePct") && isFinite(likes) && isFinite(n) && likes + n > 0)
        el.textContent = Math.round(n / (likes + n) * 100) + "%";
      else if (isFinite(n) && n > 0)
        el.textContent = fmtViews({ viewCount: n }).replace(" views", "");
      if (state.watch && el.textContent)
        state.watch.dislikeCountText = el.textContent;
      var lc = $("#w-like-count");
      if (lc && S.get("ryd_estimated_like") && state.watch.details.likeCount == null &&
          isFinite(likes) && likes > 0)
        lc.textContent = fmtViews({ viewCount: likes }).replace(" views", "");
    }).catch(function () {
      if (S.get("ryd_toast_on_connection_error"))
        toast("Return YouTube Dislike API is unavailable");
    });
  }
  function applyDearrowWatch(d) {
    var titleEl = document.querySelector(".watch-title");
    if (!titleEl) return;
    if (!S.get("dearrowTitles")) {
      if (S.get("revanced_dearrow_clean_up_titles"))
        titleEl.textContent = cleanTitle(titleEl.textContent);
      return;
    }
    fetchDearrow(state.watch.id).then(function (b) {
      if (!state.watch || !titleEl.isConnected) return;
      var picked = dearrowPickTitle(b, d.title,
        !!S.get("revanced_dearrow_casual_mode"),
        S.get("revanced_dearrow_casual_mode_min_votes"));
      if (picked) {
        titleEl.innerHTML = esc(picked) + dearrowIconHtml();
        var pt = $("#p-title"); if (pt) pt.textContent = picked;
        $("#mini-title").textContent = picked;
      } else if (S.get("revanced_dearrow_clean_up_titles")) {
        titleEl.textContent = cleanTitle(titleEl.textContent);
      }
    }).catch(function () {});
  }
  function bridgeAction(action, okMsg, failMsg) {
    if (preview) { toast(okMsg || "Done"); return Promise.resolve(true); }
    return api.action(action).then(function () { if (okMsg) toast(okMsg); return true; })
      .catch(function () { toast(failMsg || "Sign in to do that"); return false; });
  }
  function wireWatchActions(d) {
    var id = state.watch.id;
    var like = $("#w-like"), dislike = $("#w-dislike");
    if (like) like.onclick = function () {
      var on = like.classList.toggle("on");
      if (dislike) dislike.classList.remove("on");
      bridgeAction({ kind: on ? "like" : "removeLike", videoId: id }, null, "Sign in to like videos")
        .then(function (ok) { if (!ok) like.classList.toggle("on", !on); });
    };
    if (dislike) dislike.onclick = function () {
      var on = dislike.classList.toggle("on");
      if (like) like.classList.remove("on");
      bridgeAction({ kind: on ? "dislike" : "removeLike", videoId: id }, null, "Sign in to dislike videos")
        .then(function (ok) { if (!ok) dislike.classList.toggle("on", !on); });
    };
    var sub = $("#w-subscribe");
    if (sub) sub.onclick = function () {
      var on = !sub.classList.contains("on");
      bridgeAction({ kind: on ? "subscribe" : "unsubscribe", channelId: d.channelId },
        on ? "Subscribed to " + (d.channelName || "channel") : "Unsubscribed", "Sign in to subscribe")
        .then(function (ok) {
          if (!ok) return;
          sub.classList.toggle("on", on);
          sub.textContent = on ? "Subscribed" : "Subscribe";
          subsLoaded = false;
        });
    };
    var share = $("#w-share");
    if (share) share.onclick = function () {
      var url = watchUrl(id);
      if (navigator.share && S.get("systemShareSheet")) navigator.share({ title: d.title, url: url }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast("Link copied"); });
      else toast(url);
    };
    var save = $("#w-save");
    if (save) save.onclick = function () {
      bridgeAction({ kind: "addToWatchLater", videoId: id }, "Saved to Watch later", "Sign in to save videos");
    };
    var dl = $("#w-download");
    if (dl) dl.onclick = function () { startDownload(id, d); };
    var desc = $("#w-desc");
    if (desc && !S.get("revanced_disable_video_description_interaction"))
      desc.onclick = function () { desc.classList.toggle("clamped"); };
  }
  function commentHtml(c) {
    return '<div class="comment" data-comment-id="' + esc(c.id || "") + '">' + avatarHtml(c) + '<div><div class="who">' +
      esc(c.author || "") + " · " + esc(c.publishedTime || "") + '</div><div class="txt' +
      (S.get("revanced_copy_select_text") ? " selectable" : "") + '">' +
      linkifyText(c.text || "") + '</div><div class="acts"><span>' + icon("like", 15) + " " +
      esc(c.likeCount || "") + "</span><span>Reply</span></div></div></div>";
  }
  function sanitizedCarousel(list) {
    var out = (list || []).filter(function (t) { return !carouselHidden(t); });
    if (S.get("revanced_hide_category_bar_in_comments")) return [];
    if (S.get("revanced_sanitize_comments_category_bar"))
      out = out.filter(function (t) { return /^(top|newest)$/i.test(String(t).trim()); });
    return out;
  }
  function paintCommentsCarousel() {
    var el = $("#w-comments-carousel"); if (!el) return;
    var list = sanitizedCarousel(state.commentsCarousel);
    el.innerHTML = list.length ? '<div class="comment-carousel">' + list.map(function (t) {
      return '<button data-carousel="' + esc(t) + '">' + esc(t) + "</button>";
    }).join("") + "</div>" : "";
  }
  function loadComments(data) {
    var el = $("#w-comments");
    state.commentsTitle = data.commentsTitle || "Comments";
    state.commentsContinuation = data.commentsContinuation || null;
    if (data.comments && Array.isArray(data.comments.comments)) {
      state.commentsCarousel = data.comments.carousel || [];
      paintCommentsCarousel();
      state.comments = data.comments.comments.filter(function (c) {
        return !keywordHidden(c, "revanced_hide_keyword_content_comments");
      });
      if (el) el.innerHTML = state.comments.slice(0, 1).map(commentHtml).join("") ||
        '<div class="card-sub">No comments yet.</div>';
      return;
    }
    if (!el && !state.watch) return;
    if (!data.commentsContinuation && !preview) {
      el.innerHTML = '<div class="card-sub">Comments are turned off or unavailable.</div>';
      return;
    }
    var p = preview ? VX.mock.comments() : api.comments(data.commentsContinuation, "top");
    p.then(function (page) {
      state.commentsCarousel = page.carousel || [];
      paintCommentsCarousel();
      state.comments = (page.comments || []).filter(function (c) {
        return !keywordHidden(c, "revanced_hide_keyword_content_comments");
      });
      state.commentsContinuation = page.continuation || state.commentsContinuation;
      if (el) el.innerHTML = state.comments.slice(0, 1).map(commentHtml).join("") ||
        '<div class="card-sub">No comments yet.</div>';
    }).catch(function () { if (el) el.innerHTML = '<div class="card-sub">Comments could not be loaded.</div>'; });
  }
  function extDownloaderPkg(kind) {
    try {
      return localStorage.getItem("vertex.ext-downloader." + kind) || "";
    } catch (e) { return ""; }
  }
  function openExternalDownload(kind, url) {
    var pkg = extDownloaderPkg(kind);
    if (!pkg) {
      toast("Set the external downloader package in Vertex Settings > Hook buttons");
      return false;
    }
    var n = window.__vertexNative;
    if (n && n.openExternalDownloader && n.openExternalDownloader(pkg, url)) {
      toast("Opening " + pkg + "…");
      return true;
    }
    toast("External downloader not found: " + pkg);
    return false;
  }
  function downloadPrefs(id) {
    var streams = (state.watch && state.watch.id === id && state.watch.streams) || [];
    var options = [];
    streams.forEach(function (st) { (st.audioOptions || []).forEach(function (o) { options.push(o); }); });
    var langs = String(S.get("revanced_offline_subtitles_languages") || "")
      .split(/[\n,]+/).map(function (x) { return x.trim(); }).filter(Boolean);
    return {
      audioItag: pickAudioItag(options),
      subtitleLang: S.get("downloadSubtitles") ? (langs[0] || null) : "",
      subtitleLangs: langs,
      subtitleFormat: String(S.get("revanced_offline_subtitles_format") || "vtt").trim().toLowerCase(),
      saveThumbnail: !!S.get("revanced_offline_save_thumbnail"),
      videoCodec: S.get("downloadCodec") || "Auto",
      allowedCodecs: [S.get("revanced_offline_codec_h264") ? "h264" : "",
        S.get("revanced_offline_codec_vp9") ? "vp9" : "",
        S.get("revanced_offline_codec_av1") ? "av1" : ""].filter(Boolean),
      videoFolder: S.get("revanced_offline_video_folder") || "",
      audioFolder: S.get("revanced_offline_audio_folder") || "",
      markWatched: !!S.get("revanced_mark_downloads_as_watched")
    };
  }
  function wifiBlocked() {
    if (!S.get("downloadWifiOnly")) return false;
    var n = window.__vertexNative;
    if (n && n.isWifiConnected) return !n.isWifiConnected();
    var c = navigator.connection || {};
    return /cellular|2g|3g/.test(c.type || c.effectiveType || "");
  }
  function builtInDownload(id, height, audioOnly) {
    if (preview || !api.downloadStart) { toast("Download queued (preview)"); return; }
    if (wifiBlocked()) { toast("Download on Wi-Fi only is on"); return; }
    var prefs = downloadPrefs(id);
    if (!audioOnly && !prefs.allowedCodecs.length) { toast("Enable a video codec in Hook buttons"); return; }
    if (audioOnly && !S.get("revanced_offline_audio_opus") && !S.get("revanced_offline_audio_aac")) {
      toast("Enable Opus or M4A audio in Hook buttons"); return;
    }
    toast("Starting download…");
    api.downloadStart(id, audioOnly ? null : clampDownloadHeight(height),
      Object.assign({ audioOnly: !!audioOnly }, prefs))
      .then(function () {
        toast("Downloading — see You tab, Downloads");
        if (state.watch && state.watch.id === id)
          saveSbOffline(id, state.watch.segments);
      })
      .catch(function (e) { toast("Download failed: " + (e && e.message || e)); });
  }
  function startDownload(id, d) {
    var url = "https://www.youtube.com/watch?v=" + id;
    // Hook buttons routing (RVX): built-in downloader wins when
    // enabled (quality picker every time); override sends the
    // native button to the external downloader; native downloads
    // off also means external. Otherwise built-in at the
    // configured download quality.
    if (S.get("revanced_override_video_download_button") &&
        S.get("revanced_override_video_download_button_queue_manager")) {
      builtInDownload(id, clampDownloadHeight(parseInt(S.get("downloadQuality"), 10) || 720), false);
      loadDownloads(); return;
    }
    if (S.get("revanced_in_app_downloader")) {
      openSheet("download-quality", { id: id });
      return;
    }
    if (S.get("revanced_override_video_download_button") ||
        !S.get("revanced_native_downloads")) {
      openExternalDownload("video", url);
      return;
    }
    var q = S.get("downloadQuality");
    var height = q === "Audio only" ? null : parseInt(q, 10) || 720;
    if (S.get("revanced_download_force_4k") && height && height < 1440) {
      openSheet("download-quality", { id: id });
      return;
    }
    builtInDownload(id, height, q === "Audio only");
  }
  function startPlaylistDownload(id, vids) {
    var url = "https://www.youtube.com/playlist?list=" + id;
    if (S.get("revanced_override_playlist_download_button") ||
        !S.get("revanced_native_downloads")) {
      openExternalDownload("playlist", url);
      return;
    }
    if (!vids || !vids.length) { toast("No videos in this playlist yet"); return; }
    if (wifiBlocked()) { toast("Download on Wi-Fi only is on"); return; }
    var q = S.get("downloadQuality");
    var height = q === "Audio only" ? null : clampDownloadHeight(parseInt(q, 10) || 720);
    toast("Downloading playlist (" + vids.length + " videos)…");
    vids.forEach(function (v) {
      if (v && v.id && api.downloadStart)
        api.downloadStart(v.id, height, Object.assign({ audioOnly: q === "Audio only" }, downloadPrefs(v.id)))
          .catch(function () {});
    });
  }

  function openChannel(id) {
    if (!id) return;
    $("#library-title").textContent = "Channel";
    openOverlay("library");
    var body = $("#library-body");
    body.innerHTML = skeleton(2);
    var p = preview ? Promise.resolve({ channel: { id: id, title: "Channel" },
        videos: [], shorts: [], playlists: [] })
      : api.channel(id, null, null);
    p.then(function (page) {
      state.channel = page;
      var ch = page.channel || {};
      $("#library-title").textContent = ch.title || ch.name || "Channel";
      var vids = filterFeed(page.videos || [], "home");
      var shorts = (page.shorts || []).filter(function (v) {
        return !(S.get("hideShortsShelf") && S.get("revanced_hide_shorts_shelf_channel"));
      });
      body.innerHTML = '<div class="channel-head">' + avatarHtml({ channelName: ch.title || ch.name,
          channelThumbnails: ch.thumbnails }) + '<div><div class="channel-name">' +
        esc(ch.title || ch.name || "Channel") + '</div><div class="channel-subs">' +
        esc(ch.subscriberCount || ch.handle || "") + "</div></div></div>" +
        (shorts.length ? '<div class="section-title">Shorts</div><div class="shorts-grid">' +
          shorts.slice(0, 4).map(shortCardHtml).join("") + "</div>" : "") +
        '<div class="section-title">Videos</div>' +
        (vids.length ? vids.map(function (v) { return cardHtml(v, "home"); }).join("")
          : emptyHtml("No videos", "Nothing came back for this channel."));
      scheduleDearrow();
    }).catch(function (e) {
      body.innerHTML = emptyHtml("Couldn't load channel", String(e && e.message || e));
    });
  }
  function openCommentsPanel(query) {
    var body = $("#sheet-body");
    var list = (state.comments || []).filter(function (c) {
      return commentSearchMatch((c.author || "") + " " + (c.text || ""), query || "");
    });
    var carousel = sanitizedCarousel(state.commentsCarousel);
    body.innerHTML = "<h3>" + esc(state.commentsTitle || "Comments") + "</h3>" +
      (S.get("revanced_enable_comments_scroll_top")
        ? '<button class="flyout-row" data-comments-top="1"><span class="grow"><span class="t">Scroll to top</span></span></button>' : "") +
      (carousel.length ? '<div class="comment-carousel">' + carousel.map(function (t) {
        return '<button data-carousel="' + esc(t) + '">' + esc(t) + "</button>";
      }).join("") + "</div>" : "") +
      (S.get("revanced_search_comments")
        ? '<div class="search-box comment-search"><input id="comment-search" type="search" placeholder="Search comments" value="' + esc(query || "") + '"></div>' : "") +
      '<div class="comments-list">' + (list.length ? list.map(commentHtml).join("")
        : '<div class="card-sub">No loaded comments match.</div>') + "</div>";
    $("#sheet-wrap").classList.add("on");
    var input = $("#comment-search");
    if (input) input.oninput = function () { openCommentsPanel(input.value); var n = $("#comment-search"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
  }
  function openTranscript() {
    var body = $("#sheet-body");
    var subs = (state.watch && state.watch.subtitles) || [];
    var sub = subs[state.watch && state.watch.captionIndex >= 0 ? state.watch.captionIndex : pickCaptionIndex(subs)];
    body.innerHTML = "<h3>Transcript</h3><div class=\"card-sub\">Loading…</div>";
    $("#sheet-wrap").classList.add("on");
    if (!sub || !sub.url) { body.innerHTML = "<h3>Transcript</h3><div class=\"card-sub\">No transcript for this video.</div>"; return; }
    fetch(sub.url).then(function (r) { return r.text(); }).then(function (text) {
      var cues = [], cur = null;
      text.split(/\r?\n/).forEach(function (line) {
        var m = line.match(/^(\d+):(\d\d):(\d\d)[.,](\d+)\s+-->/);
        if (m) { cur = { t: (+m[1])*3600 + (+m[2])*60 + (+m[3]), text: "" }; cues.push(cur); }
        else if (cur && line.trim() && line !== "WEBVTT") cur.text += (cur.text ? " " : "") + line.replace(/<[^>]*>/g, "");
      });
      body.innerHTML = "<h3>Transcript</h3>" + cues.filter(function (c) { return c.text; }).map(function (c) {
        return '<button class="flyout-row" data-transcript-seek="' + c.t + '"><span class="grow"><span class="t">' +
          fmtDur(c.t) + " · " + esc(c.text) + "</span></span></button>";
      }).join("");
    }).catch(function () {
      body.innerHTML = "<h3>Transcript</h3><div class=\"card-sub\">Transcript could not be loaded.</div>";
    });
  }

  /* ---------------- search ---------------- */
  var searchTimer = 0;
  function runSearch(q) {
    q = (q || "").trim(); if (!q) return;
    $("#search-body").innerHTML = skeleton(2);
    var p = preview ? VX.mock.search(q) : api.search(q, null);
    p.then(function (page) {
      var vids = page.videos || [];
      if (S.get("hideShortsShelf") && S.get("revanced_hide_shorts_shelf_search"))
        vids = vids.filter(function (v) { return !v.isShort; });
      if (S.get("revanced_hide_web_search_results"))
        vids = vids.filter(function (v) {
          return !(v.isWebSearchResult || v.isWebResult ||
            /web search result/i.test(String(v.badge || v.description || "")));
        });
      $("#search-body").innerHTML = vids.length
        ? filterFeed(vids, "search").map(function (v) { return cardHtml(v, "search"); }).join("")
        : emptyHtml("No results", "Try different keywords.");
    }).catch(function (e) {
      $("#search-body").innerHTML = emptyHtml("Search failed", String(e && e.message || e));
    });
  }
  function runSuggest(q) {
    if (!q.trim()) { $("#search-body").innerHTML = ""; return; }
    var p = preview ? VX.mock.suggest(q) : api.suggest(q);
    p.then(function (list) {
      $("#search-body").innerHTML = (list || []).map(function (s) {
        var text = typeof s === "string" ? s : (s.text || s.query || "");
        return '<button class="suggest-row" data-suggest="' + esc(text) + '">' +
          icon("search", 20) + "<span>" + esc(text) + "</span></button>";
      }).join("");
    }).catch(function () {});
  }

  function playDownload(d) {
    if (!d || !(d.complete || d.state === "complete")) return;
    if (S.get("revanced_offline_use_youtube_player") && navigator.onLine !== false) {
      openWatch(d.id); return;
    }
    var conv = window.__TAURI__ && window.__TAURI__.core.convertFileSrc;
    if (!conv || !d.path) { openWatch(d.id); return; }
    closeOverlay(); setPlayerMode("watch"); scrollTop0(false);
    state.watch = { id: d.id, details: { title: d.title || d.id, channelName: d.channel || "",
        durationSecs: d.durationSecs || 0 }, related: [], streams: [], subtitles: d.subtitlePath ? [{
        url: conv(d.subtitlePath), languageCode: d.subtitleLang || "en",
        name: d.subtitleName || "Subtitles", isDefault: true, kind: "" }] : [],
      segments: loadSbOffline(d.id), audioTracks: [], isShort: false, isDownload: true, currentStream: null,
      quality: (d.quality || 720) + "p", captionsOn: !!S.get("captionsDefaultOn") && !!d.subtitlePath,
      captionIndex: 0, chapters: [], storyboard: null };
    var stream = { kind: d.audioPath ? "dash_pair" : "progressive", url: conv(d.path),
      audioUrl: d.audioPath ? conv(d.audioPath) : null, height: d.quality || 0 };
    state.watch.currentStream = stream;
    $("#watch-body").innerHTML = '<div class="watch-title">' + esc(d.title || d.id) + "</div>" +
      '<div class="watch-meta">Downloaded · offline</div>';
    $("#mini-title").textContent = d.title || d.id;
    $("#mini-channel").textContent = d.channel || "";
    var offlineAspect = { FIT: "Fit", STRETCH: "Stretch", CROP: "Crop" }
      [String(S.get("revanced_offline_aspect_mode") || "FIT").toUpperCase()];
    if (offlineAspect) setAspect(offlineAspect, false);
    attachStream(stream, { resumeAt: 0, wasPlaying: true, watch: state.watch }).then(function () {
      playPause(true); applyCaptions(); paintSbSeekbar();
    });
  }

  /* ---------------- downloads screen ---------------- */
  function exportCompletedDownload(id) {
    if (!window.__vertexNative || !window.__vertexNative.exportDownload) return;
    var doneKey = "vertex.exported-download." + id;
    try { if (localStorage.getItem(doneKey)) return; } catch (e) {}
    api.downloadsList().then(function (list) {
      var item = (list || []).find(function (d) { return d.videoId === id; });
      if (!item || item.state !== "complete") return;
      var audio = !item.videoPath && !!item.audioPath;
      var folder = audio ? S.get("revanced_offline_audio_folder") : S.get("revanced_offline_video_folder");
      var title = String(item.title || id).replace(/[\\/:*?"<>|]/g, "_").trim() || id;
      var displayName = S.get("revanced_offline_file_name_video_id")
        ? title + " [" + id + "]" : title;
      var exportOne = function (path, destFolder, isAudio, name) {
        try {
          var n = window.__vertexNative;
          if (n.exportDownloadNamed)
            return n.exportDownloadNamed(path, destFolder || "", isAudio, name || "");
          return n.exportDownload(path, destFolder || "", isAudio);
        } catch (e) { return false; }
      };
      var paths = [item.videoPath, item.audioPath].concat(item.subtitlePaths || []).filter(Boolean);
      var results = paths.map(function (path) {
        return exportOne(path, folder, audio, displayName);
      });
      if (item.thumbnailPath) {
        results.push(exportOne(item.thumbnailPath,
          S.get("revanced_offline_thumbnail_folder") || folder, false, displayName));
      }
      if (results.some(Boolean)) {
        try { localStorage.setItem(doneKey, "1"); } catch (e) {}
      }
    }).catch(function () {});
  }
  function loadDownloads() {
    openOverlay("downloads");
    var el = $("#downloads-body");
    el.innerHTML = '<div class="spinner-row"><div class="spin"></div></div>';
    var p = preview ? VX.mock.downloads() : api.downloadList();
    p.then(function (items) {
      var list = Array.isArray(items) ? items : (items.items || items.downloads || []);
      var sortMode = String(S.get("revanced_offline_library_sort") || "NEWEST").toUpperCase();
      list = list.slice().sort(function (a, b) {
        if (sortMode === "OLDEST")
          return (Number(a.downloadedAt) || 0) - (Number(b.downloadedAt) || 0);
        if (sortMode === "TITLE" || sortMode === "TITLE_ASC")
          return String(a.title || "").localeCompare(String(b.title || ""));
        if (sortMode === "TITLE_DESC")
          return String(b.title || "").localeCompare(String(a.title || ""));
        return (Number(b.downloadedAt) || 0) - (Number(a.downloadedAt) || 0);
      });
      if (!list.length) {
        el.innerHTML = emptyHtml("No downloads yet", "Videos you download with the built-in downloader show up here.");
        return;
      }
      state.downloads = {};
      el.innerHTML = list.map(function (d) {
        state.downloads[d.id] = d;
        var total = Number(d.totalBytes) || 0, done = Number(d.bytes) || 0;
        var pct = total ? Math.round(done / total * 100) : (d.complete ? 100 : 0);
        var st = d.complete || d.state === "complete" ? "Downloaded" : (d.state || "queued");
        var prog = state.dlProgress[d.id] || {};
        var eta = S.get("revanced_offline_remaining_time") && prog.speedBps > 0 && total > done
          ? Math.ceil((total - done) / prog.speedBps) + "s left" : "";
        var thumb = d.thumb || (d.thumbnailPath && window.__TAURI__ && window.__TAURI__.core.convertFileSrc
          ? window.__TAURI__.core.convertFileSrc(d.thumbnailPath)
          : (d.thumbnailPath ? "file://" + d.thumbnailPath : thumbUrl(d, 320)));
        return '<div class="dl-row" data-dl-play="' + esc(d.id) + '"><div class="thumb"><img src="' + esc(thumb) + '" alt=""></div>' +
          '<div class="grow"><div class="t">' + esc(d.title || d.id) + '</div><div class="s">' +
          esc([d.channel, st, d.quality ? d.quality + "p" : "", pct + "%", eta].filter(Boolean).join(" · ")) + "</div>" +
          '<div class="progress-line"><i style="width:' + pct + '%"></i></div></div>' +
          (st === "downloading" ? '<button class="icon-btn" data-dl-pause="' + esc(d.id) + '" aria-label="Pause">' + icon("pause", 22) + "</button>" : "") +
          (["paused", "error", "interrupted"].indexOf(st) >= 0
            ? '<button class="icon-btn" data-dl-resume="' + esc(d.id) + '" aria-label="Resume">' + icon("play", 22) + "</button>" : "") +
          '<button class="icon-btn" data-dl-remove="' + esc(d.id) + '" aria-label="Remove">' + icon("close", 20) + "</button></div>";
      }).join("");
    }).catch(function (e) {
      el.innerHTML = emptyHtml("Couldn't load downloads", String(e && e.message || e));
    });
  }

  /* ---------------- sheets ---------------- */
  function openSheet(kind, arg) {
    $("#sheet-wrap").dataset.kind = kind;
    var body = $("#sheet-body");
    if (kind === "create") {
      body.innerHTML = "<h3>Create</h3>" +
        [["shorts", "Create a Short"], ["play", "Upload a video"], ["live", "Go live"], ["playlist", "New playlist"]]
          .map(function (r) {
            return '<button class="list-row" data-create="' + r[1] + '">' + icon(r[0] === "live" ? "bolt" : r[0], 24) +
              '<span class="grow"><span class="t">' + r[1] + "</span></span></button>";
          }).join("");
    } else if (kind === "player-captions") {
      var subs = (state.watch && state.watch.subtitles) || [];
      var capOn = !!(state.watch && state.watch.captionsOn && state.watch.captionIndex >= 0);
      body.innerHTML = "<h3>Captions</h3>" +
        '<button class="flyout-row" data-caption-pick="-1">' +
        '<span class="grow"><span class="t">Off</span></span>' +
        (!capOn ? icon("check", 20) : "") + "</button>" +
        subs.map(function (s, i) {
          var auto = s.isAutoGenerated || s.kind === "asr";
          return '<button class="flyout-row" data-caption-pick="' + i + '">' +
            '<span class="grow"><span class="t">' +
            esc(s.name || s.languageCode || "Subtitles") +
            (auto ? " (auto-generated)" : "") + "</span></span>" +
            (capOn && state.watch.captionIndex === i ? icon("check", 20) : "") + "</button>";
        }).join("") +
        (secondaryCaptionLang() ? '<button class="flyout-row" data-bilingual="1"><span class="grow"><span class="t">Bilingual captions</span></span>' +
          (state.watch && state.watch.bilingual !== false ? icon("check", 20) : "") + "</button>" : "") +
        (subs.length ? "" : '<div class="card-sub" style="padding:4px 16px 14px">' +
          "No subtitles for this video</div>");
    } else if (kind === "player-settings" || kind === "player-quality" || kind === "player-speed") {
      if (kind === "player-quality") {
        // Only heights this video actually has a stream for —
        // picking one re-attaches that stream (switchQuality).
        var heights = state.watch ? streamHeights(state.watch.streams) : [];
        var curQ = state.watch ? state.watch.quality : S.get(qualityPrefKey());
        var actual = state.watch && state.watch.currentStream
          ? streamLabel(state.watch.currentStream) : "";
        if (!S.get("revanced_advanced_video_quality_menu")) {
          body.innerHTML = "<h3>Quality</h3>" +
            [["Auto", "Auto · recommended"],
             [(heights[0] || 1080) + "p", "Higher picture quality"],
             ["360p", "Data saver"]].map(function (r) {
              return '<button class="flyout-row" data-player-pick="quality" data-val="' +
                r[0] + '"><span class="grow"><span class="t">' + r[1] +
                "</span></span>" + (curQ === r[0] ? icon("check", 20) : "") + "</button>";
            }).join("");
        } else body.innerHTML = "<h3>Quality</h3>" +
          '<button class="flyout-row" data-player-pick="quality" data-val="Auto">' +
          '<span class="grow"><span class="t">Auto · recommended' +
          (actual ? " · " + esc(actual) : "") + "</span></span>" +
          (curQ === "Auto" ? icon("check", 20) : "") + "</button>" +
          heights.map(function (h) {
            var at = bestStreamAtHeight(state.watch.streams, h);
            var on = curQ !== "Auto" && state.watch.currentStream &&
              (Number(state.watch.currentStream.height) || 0) === h;
            return '<button class="flyout-row" data-player-pick="quality" data-val="' + h + 'p">' +
              '<span class="grow"><span class="t">' + esc(streamLabel(at) || h + "p") + "</span></span>" +
              (on ? icon("check", 20) : "") + "</button>";
          }).join("") +
          (heights.length ? "" : '<div class="card-sub" style="padding:4px 16px 14px">' +
            "This stream does not offer separate qualities</div>");
      } else if (kind === "player-speed") {
        openSpeedSheet(false); return;
      } else {
        var qVal = state.watch && state.watch.currentStream
          ? (state.watch.quality === "Auto" ? "Auto · " : "") +
            streamLabel(state.watch.currentStream)
          : S.get(qualityPrefKey());
        body.innerHTML = "<h3>Settings</h3>" +
          [["play", "Quality", qVal, "quality"],
           ["clock", "Playback speed", (state.rate || parseFloat(S.get("defaultSpeed")) || 1) + "x", "speed"],
           ["caption", "Captions", captionStateLabel(), "captions"],
           ["aspect", "Aspect ratio", playerEl.dataset.aspect || "Fit", "aspect"]]
            .map(function (r) {
              return '<button class="flyout-row" data-player-set="' + r[3] + '">' + icon(r[0], 24) +
                '<span class="grow"><span class="t">' + esc(r[1]) + '</span></span>' +
                (r[2] ? '<span class="flyout-val">' + esc(r[2]) + "</span>" : "") + icon("chevron", 18) + "</button>";
            }).join("");
      }
    } else if (kind === "download-quality") {
      var heights2 = state.watch && state.watch.id === arg.id
        ? streamHeights(state.watch.streams) : [1080, 720, 480, 360];
      if (S.get("revanced_download_force_4k")) {
        [2160, 1440].forEach(function (h) {
          if (heights2.indexOf(h) < 0) heights2.unshift(h);
        });
        heights2.sort(function (a, b) { return b - a; });
      }
      var showIcons = !!S.get("revanced_offline_show_option_icons");
      body.innerHTML = "<h3>Download quality</h3>" +
        heights2.map(function (h) {
          var at = state.watch && state.watch.id === arg.id
            ? bestStreamAtHeight(state.watch.streams, h) : null;
          var fmt = S.get("revanced_offline_show_format_ids") && at && at.itag
            ? " · itag " + at.itag : "";
          return '<button class="flyout-row" data-dl-quality="' + h +
            '" data-video="' + esc(arg.id) + '">' +
            (showIcons ? icon("download", 20) : "") +
            '<span class="grow"><span class="t">' +
            h + "p" + (h >= 2160 ? " 4K" : h >= 1440 ? " HD" : "") + fmt +
            "</span></span></button>";
        }).join("") +
        '<button class="flyout-row" data-dl-quality="audio" data-video="' +
        esc(arg.id) + '">' + (showIcons ? icon("volume", 20) : "") +
        '<span class="grow"><span class="t">Audio only</span></span></button>';
    } else if (kind === "video-menu") {
      body.innerHTML = "<h3>Video options</h3>" +
        [["save", "Save to Watch later", "save"]]
          .concat(S.get("copyTitle") ? [["copy", "Copy video title", "copy-title"]] : [])
          .concat(S.get("revanced_feed_download_flyout_button")
            ? [["download", "Download", "download"]] : [])
          .concat([["share", "Share", "share"], ["eyeOff", "Not interested", "hide"]])
          .concat(S.get("queueUnlock") ? [["playlist", "Add to queue", "queue"]] : [])
          .map(function (r) {
            return '<button class="list-row" data-menu-act="' + r[2] + '" data-video="' + esc(arg) + '">' +
              icon(r[0], 24) + '<span class="grow"><span class="t">' + r[1] + "</span></span></button>";
          }).join("");
    } else if (kind === "select") {
      var dlg = $("#dialog-body");
      dlg.classList.remove("icon-dialog");
      dlg.innerHTML = "<h3>" + esc(arg.item.label) + "</h3>" + arg.item.options.map(function (o) {
        var on = S.get(arg.item.key) === o;
        return '<button class="opt" data-select-val="' + esc(o) + '"><span>' + esc(o) + "</span>" +
          (on ? '<span class="check">' + icon("check", 20) + "</span>" : "") + "</button>";
      }).join("") + '<button class="cancel" data-dialog-cancel>Cancel</button>';
      dlg.dataset.selectKey = arg.item.key;
      $("#dialog-wrap").classList.add("on");
      return;
    }
    $("#sheet-wrap").classList.add("on");
  }
  function closeSheet() { $("#sheet-wrap").classList.remove("on"); }
  // App icon picker: grid of the real preset icons + names,
  // selected one checked (RVX style).
  function openIconPicker() {
    var cur = VX.iconPreset(S.get("launcherIcon")).id;
    var dlg = $("#dialog-body");
    dlg.classList.add("icon-dialog");
    dlg.innerHTML = "<h3>App icon</h3>" + '<div class="icon-grid">' +
      VX.iconPresets.map(function (p) {
        var on = p.id === cur;
        return '<button class="icon-cell' + (on ? " on" : "") +
          '" data-icon-preset="' + p.id + '" aria-pressed="' + on + '">' +
          iconImg(p, 44) + '<span class="icon-name">' + esc(p.label) + "</span>" +
          (on ? '<span class="icon-check">' + icon("check", 14) + "</span>" : "") +
          "</button>";
      }).join("") + "</div>" +
      '<button class="cancel" data-dialog-cancel>Cancel</button>';
    $("#dialog-wrap").classList.add("on");
  }

  /* ---------------- in-app update ---------------- */
  // Fresh check on every launch (2.5s in, behind any dialog
  // already open) + manual Settings > About. Update now
  // downloads the APK in-app (progress in the dialog), then
  // the Kotlin bridge opens the system installer; the
  // unknown-apps permission screen comes first when needed
  // and Install again reuses the downloaded file.
  var updateAutoChecked = false;
  function fmtMB(bytes) {
    var n = Number(bytes) || 0;
    return n ? (n / 1048576).toFixed(1) + " MB" : "";
  }
  function showUpdateDialog(res, note) {
    state.update = res;
    var dlg = $("#dialog-body");
    if (!dlg) return;
    dlg.classList.remove("icon-dialog");
    var size = fmtMB(res.download_size);
    dlg.innerHTML = "<h3>Update available</h3>" +
      '<div class="diag-body">YouTube ' + esc(res.latest || "") +
      " is available (you have " + esc(res.current || state.appVersion || "") + ")." +
      (size ? "\nDownload size: " + size : "") +
      (res.notes ? "\n\n" + esc(res.notes) : "") +
      (note ? "\n\n" + esc(note) : "") + "</div>" +
      '<div class="update-progress" id="update-progress" hidden>' +
      '<div class="update-bar"><i id="update-bar-fill"></i></div>' +
      '<div class="update-pct" id="update-pct">0%</div></div>' +
      '<div class="update-actions">' +
      '<button class="cancel" data-dialog-cancel>Later</button>' +
      '<button class="cancel update-now" data-update-now>' +
      (state.updatePath ? "Install again" : "Update now") + "</button></div>";
    $("#dialog-wrap").classList.add("on");
  }
  function queueUpdateDialog(res, tries) {
    var busy = $("#dialog-wrap").classList.contains("on") ||
      $("#sheet-wrap").classList.contains("on");
    if (busy && (tries || 0) < 30) {
      setTimeout(function () { queueUpdateDialog(res, (tries || 0) + 1); }, 1000);
      return;
    }
    if (!busy) showUpdateDialog(res);
  }
  function checkForUpdate(manual) {
    if (preview || !api.checkUpdate) {
      if (manual) showMessageDialog("Check for updates",
        "Update check needs the app bridge (Tauri backend unavailable).");
      return Promise.resolve(null);
    }
    if (manual) toast("Checking for updates\u2026");
    return api.checkUpdate().then(function (res) {
      var decision = updateDecision(res);
      if (decision === "show") {
        if (state.updatePath && state.update &&
            state.update.latest !== res.latest) state.updatePath = "";
        if (manual) showUpdateDialog(res); else queueUpdateDialog(res, 0);
      } else if (manual) {
        if (res && res.error) showMessageDialog("Check for updates", res.error);
        else showMessageDialog("You're up to date",
          "YouTube " + ((res && res.current) || state.appVersion || "") +
          " is the latest version.");
      }
      return res;
    }).catch(function (e) {
      if (manual) showMessageDialog("Check for updates",
        "The update check failed. " + String(e && e.message || e || ""));
      return null;
    });
  }
  function installDownloadedUpdate() {
    var n = window.__vertexNative;
    var result = !state.updatePath ? "missing-file"
      : n && n.installApk ? n.installApk(state.updatePath) : "bridge-missing";
    if (result === "ok") {
      $("#dialog-wrap").classList.remove("on");
      toast("Opening installer\u2026");
    } else if (result === "permission") {
      showUpdateDialog(state.update,
        "Allow installs from YouTube on the screen that just opened, " +
        "then come back and tap Install again. The update is already downloaded.");
    } else {
      // Clear the path BEFORE re-rendering so the button says
      // "Update now" (re-download), not "Install again" for a
      // file the installer just rejected (v1.3.23 screenshot).
      state.updatePath = "";
      showUpdateDialog(state.update,
        "The downloaded update could not be opened (" + result +
        "). Tap Update now to download it again.");
    }
  }
  function startUpdateDownload() {
    var res = state.update;
    if (!res || state.updateBusy) return;
    if (state.updatePath) { installDownloadedUpdate(); return; }
    if (!api.downloadUpdate) {
      showMessageDialog("Update", "Update download needs the app bridge.");
      return;
    }
    state.updateBusy = true;
    var wrap = $("#update-progress"), fill = $("#update-bar-fill"),
      pct = $("#update-pct"), btn = document.querySelector("[data-update-now]");
    if (wrap) wrap.hidden = false;
    if (btn) { btn.disabled = true; btn.textContent = "Downloading\u2026"; }
    var off = api.onUpdateProgress ? api.onUpdateProgress(function (p) {
      var total = Number(p && p.total) || Number(res.download_size) || 0;
      var done = Number(p && p.downloaded) || 0;
      var percent = total ? Math.min(100, Math.round(done * 100 / total)) : 0;
      if (fill) fill.style.width = percent + "%";
      if (pct) pct.textContent = percent + "%" +
        (total ? " \u00b7 " + fmtMB(done) + " / " + fmtMB(total) : "");
    }) : function () {};
    api.downloadUpdate(res.download_url, updateFilename(res),
      res.download_size || null, res.download_digest || null)
      .then(function (path) {
        state.updatePath = String(path || "");
        state.updateBusy = false; off();
        installDownloadedUpdate();
      }).catch(function (e) {
        state.updateBusy = false; off();
        showUpdateDialog(res, "Download failed: " +
          String(e && e.message || e || "unknown error") +
          " Tap Update now to try again; it resumes where it stopped.");
      });
  }

  /* ---------------- settings rendering ---------------- */
  function snowHtml() {
    if (!S.get("winterStyle")) return "";
    var out = '<div class="snow" aria-hidden="true">';
    for (var i = 0; i < 26; i++) {
      out += '<i style="left:' + (i * 37 % 100) + "%;animation-duration:" +
        (3 + (i % 5)) + "s;animation-delay:-" + (i % 7) + 's"></i>';
    }
    return out + "</div>";
  }
  function renderSettingsHome() {
    var acc = state.account;
    // Must-only: account switch, downloads, about (update check).
    var rows = [
      ["user", "Switch or manage account", "account"],
      ["download", "Downloads", "downloads"], ["globe", "About", "about"]];
    $("#settings-body").innerHTML =
      '<button class="vertex-entry" data-act="vertex">' +
      (S.get("useIconInVertexSettings")
        ? selectedIconImg(34) : icon("bolt", 24)) +
      '<span class="grow" style="flex:1"><span class="t" style="font-size:15px;font-weight:400">' +
      esc(resolvedSettingsName()) + "</span></span></button>" +
      '<div class="set-head" style="color:var(--text);font-size:15px;font-weight:600;padding-top:14px">Account</div>' +
      rows.map(function (r) {
        return '<button class="list-row" data-act="' + r[2] + '">' + icon(r[0], 24) +
          '<span class="grow"><span class="t">' + esc(r[1]) + "</span></span></button>";
      }).join("") +
      "";
  }
  // Settings overlays open FIRST, then render inside a guard:
  // a render throw must never look like "settings does not
  // open" (phone beta.2: both Settings rows dead, no error).
  function openSettingsHome() {
    openOverlay("settings");
    try { renderSettingsHome(); } catch (e) {
      console.error("[vertex-mobile] settings render failed", e);
      $("#settings-body").innerHTML = emptyHtml("Couldn't open Settings",
        String(e && e.message || e),
        '<button class="signin-btn" data-act="settings">Retry</button>');
    }
  }
  function openVertexSettings() {
    openOverlay("vertex");
    try { renderVertexHome(); } catch (e) {
      console.error("[vertex-mobile] vertex settings render failed", e);
      $("#vertex-body").innerHTML = emptyHtml("Couldn't open Vertex Settings",
        String(e && e.message || e),
        '<button class="signin-btn" data-act="vertex">Retry</button>');
    }
  }
  window.__vertexNativeSettingsPick = function (json) {
    var pick = null;
    try { pick = typeof json === "string" ? JSON.parse(json) : json; } catch (e) {}
    if (!pick) return;
    applyNativeSettingsPick(pick, {
      itemFor: function (key) {
        var found = null;
        VX.categories.forEach(function (c) {
          c.items.forEach(function (i) { if (i.key === key) found = i; });
        });
        return found;
      },
      set: function (k, v) { S.set(k, v); },
      onChanged: onSettingChanged,
      action: settingAction,
      openCategory: function (id) {
        if (id === "backup") { openVertexSettings(); return; }
        renderCategory(id);
      }
    });
  };
  function renderVertexHome() {
    $("#vertex-title").textContent = resolvedSettingsName();
    var catIcon = { general: "general", ads: "ads", dearrow: "alt_thumbnails", feed: "feed",
      player: "player", shorts: "shorts", captions: "swipe_controls", downloads: "video",
      ryd: "ryd", ryu: "return_youtube_username", sponsorblock: "sb", watch: "misc", misc: "misc" };
    $("#vertex-body").innerHTML =
      '<div class="settings-hero">' + snowHtml() +
      (S.get("useIconInVertexSettings")
        ? selectedIconImg(54, "hero-logo")
        : '<img class="hero-logo" src="mobile/assets/rvx-hero-logo.png" alt="" width="54" height="54">') +
       '<div class="name">' + esc(resolvedSettingsName()) + '</div><div class="ver">Version ' + esc(state.appVersion || "") + ' \u00b7 GPL-3.0</div>' +
      '<div class="hero-social">' + VX.rvxIcon("github", 23) + VX.rvxIcon("telegram", 23) + VX.rvxIcon("reddit", 23) + "</div>" +
      '<div class="hero-pills"><span class="pill">' + VX.rvxIcon("wiki", 19) + "Wiki</span>" +
      '<span class="pill">' + VX.rvxIcon("translations", 19) + "Translations</span>" +
      '<span class="pill">' + VX.rvxIcon("credits", 19) + "Credits</span></div></div>" +
      VX.categories.filter(function (c) { return !c.hideInList; }).map(function (c) {
        if (c.id === "backup") return '<div class="backup-head">Backup</div>' + c.items.map(function (i) { return settingRowHtml(i, c.id); }).join("");
        return '<div class="cat-card"><button class="cat-row" data-category="' + c.id + '">' +
          (VX.rvxIcons[catIcon[c.id]] ? VX.rvxIcon(catIcon[c.id], 22) : icon(c.icon, 22)) +
          '<span class="grow"><span class="t">' + esc(c.title) + "</span></span>" +
          '<svg class="ic cat-chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4l8 8-8 8"/></svg>' +
          "</button></div>";
      }).join("");
  }
  function brandingPreviewHtml() {
    var preset = VX.iconPreset(S.get("launcherIcon"));
    var size = Number(S.get("splashAnimationSizePct")) || 100;
    var badgeW = Math.round(64 * size / 100);
    return '<div class="branding-preview"><div class="row">' +
      '<div class="launcher-mock"><div class="app-icon">' + iconImg(preset, 52) + "</div>" +
      '<div class="n">' + esc(resolvedAppName()) + "</div></div>" +
      '<div class="splash-mock' + (S.get("splashStyle") === "Color" || S.get("splashStyle") === "Monochrome" ? "" : " no-anim") +
      (S.get("splashStyle") === "Monochrome" ? " mono" : "") + '">' +
      (S.get("splashStyle") === "Disabled" ? '<span class="card-sub">No splash</span>'
        : '<span class="splash-badge">' + iconImg(preset, badgeW) + "</span>") + "</div></div>" +
      '<div class="splash-cap">Launcher icon + name · splash preview at ' + size + "%" +
      (S.get("useAsSystemSplash") ? " · used as system splash" : "") +
      (S.get("disableSystemSplash") ? " · system splash disabled" : "") + "</div></div>";
  }
  function settingRowHtml(item, catId) {
    if (item.key === "themeMode" && catId === "theme") return "";
    if (item.key === "customAppName" && S.get("appName") !== "Custom") return "";
    if (item.key === "customVertexSettingsName" && S.get("vertexSettingsName") !== "Custom") return "";
    if (item.type === "head") return '<div class="set-head">' + esc(item.label) + "</div>";
    var v = S.get(item.key);
    var sub = item.type === "select" || item.type === "iconpicker"
      ? (item.type === "iconpicker" ? VX.iconPreset(v).label : v) : item.desc;
    var head = '<span class="set-icon">' + (item.type === "iconpicker"
      ? iconImg(VX.iconPreset(v), 28)
      : icon(item.icon || ({useAppThemeColor:"sun",settingsAccentColor:"palette",winterStyle:"sun",appName:"comment",vertexSettingsName:"gear",headerLogo:"play",splashLogo:"play",splashAnimationSizePct:"aspect",useAsSystemSplash:"aspect",splashStyle:"palette",disableSystemSplash:"eyeOff",darkTheme:"sun",lightTheme:"sun",notificationDotColor:"bell",changeForegroundColor:"palette",customDpi:"aspect"}[item.key] || "sliders"), 20)) + '</span><span class="grow"><span class="t">' + esc(item.label) + "</span>" +
      (sub ? '<div class="s">' + esc(sub) + "</div>" : "") + "</span>";
    if (item.type === "toggle") {
      return '<div class="set-card"><button class="set-row" data-toggle="' + item.key + '" role="switch" aria-checked="' + !!v + '">' +
        head + '<span class="switch' + (v ? " on" : "") + '"></span></button></div>';
    }
    if (item.type === "select") {
      return '<div class="set-card"><button class="set-row" data-select="' + item.key + '" data-cat="' + catId + '">' + head +
        "</button></div>";
    }
    if (item.type === "color") {
      return '<div class="set-card"><div class="set-row">' + head +
        '<span class="color-dot" style="background:' + esc(/^#[0-9a-f]{6}$/i.test(v) ? v : (item.def || "#9be40b")) + '">' +
        '<input type="color" data-color="' + item.key + '" value="' + esc(/^#[0-9a-f]{6}$/i.test(v) ? v : (item.def || "#9be40b")) + '" aria-label="' + esc(item.label) + '"></span></div></div>';
    }
    if (item.type === "range") {
      return '<div class="set-card"><div class="set-row" style="padding-bottom:2px">' + head + "</div>" +
        '<div class="range-row"><div class="range-labels"><span>' + item.min + esc(item.unit) +
        '</span><span>' +
        item.max + esc(item.unit) + '</span></div><input type="range" data-range="' + item.key + '" min="' + item.min +
        '" max="' + item.max + '" value="' + v + '" aria-label="' + esc(item.label) + '"></div></div>';
    }
    if (item.type === "text") {
      return '<div class="set-card"><div class="set-row" style="padding-bottom:2px">' + head + "</div></div>" +
        '<input class="text-input" data-text="' + item.key + '" value="' + esc(v) +
        '" placeholder="' + esc(item.label) + '" aria-label="' + esc(item.label) + '">';
    }
    if (item.type === "iconpicker") {
      return '<div class="set-card"><button class="set-row" data-iconpicker="' + item.key + '">' + head + "</button></div>";
    }
    if (item.apkType === "note") {
      var noteSub = item.key === "revanced_app_name" ? resolvedAppName()
        : item.key === "revanced_app_version" ? (state.appVersion || "")
        : item.desc;
      return '<div class="set-card"><div class="set-row"><span class="set-icon">' +
        icon(item.icon || "shield", 20) + '</span><span class="grow"><span class="t">' +
        esc(item.label) + "</span>" +
        (noteSub ? '<div class="s">' + esc(noteSub) + "</div>" : "") +
        "</span></div></div>";
    }
    return '<div class="set-card"><button class="set-row" data-action-setting="' + item.key + '">' + head + icon("chevron", 18) + "</button></div>";
  }
  function renderCategory(catId) {
    var cat = VX.categories.find(function (c) { return c.id === catId; });
    if (!cat) return;
    state.category = catId;
    $("#category-title").textContent = cat.title;
    openOverlay("category");
    try {
      $("#category-body").innerHTML =
        (catId === "theme" ? brandingPreviewHtml() : "") +
        cat.items.map(function (i) { return settingRowHtml(i, catId); }).join("");
    } catch (e) {
      console.error("[vertex-mobile] category render failed", catId, e);
      $("#category-body").innerHTML = emptyHtml("Couldn't open " + cat.title,
        String(e && e.message || e),
        '<button class="signin-btn" data-category="' + esc(catId) + '">Retry</button>');
    }
  }
  function settingSearchHistory() {
    try { return JSON.parse(localStorage.getItem("vertex.settings-search-history") || "[]"); }
    catch (e) { return []; }
  }
  function renderSettingSearch(q) {
    var rawQ = q.trim();
    q = rawQ.toLowerCase();
    var el = $("#vertex-search-results");
    if (!q) {
      var hist = S.get("revanced_settings_search_history") ? settingSearchHistory() : [];
      el.innerHTML = hist.length
        ? '<div class="search-results"><div class="set-head">Recent searches</div>' +
          hist.map(function (h) {
            return '<div class="set-card"><button class="set-row" data-search-history="' +
              esc(h) + '"><span class="grow"><span class="t">' + esc(h) +
              "</span></span></button></div>";
          }).join("") + "</div>" : "";
      $("#vertex-body").style.display = hist.length ? "none" : "";
      return;
    }
    if (S.get("revanced_settings_search_history") && rawQ.length >= 2) {
      var next = [rawQ].concat(settingSearchHistory().filter(function (h) {
        return h.toLowerCase() !== q;
      })).slice(0, 8);
      try { localStorage.setItem("vertex.settings-search-history", JSON.stringify(next)); } catch (e) {}
    }
    $("#vertex-body").style.display = "none";
    var hits = [];
    VX.categories.forEach(function (c) {
      c.items.forEach(function (i) {
        if (i.type !== "head" && (i.label + " " + (i.desc || "") + " " + c.title).toLowerCase().indexOf(q) >= 0) {
          hits.push({ cat: c, item: i });
        }
      });
    });
    el.innerHTML = '<div class="search-results">' + (hits.length ? hits.map(function (h) {
      return '<div class="set-head" style="padding-top:14px"><span class="cat-tag">' + esc(h.cat.title) + "</span></div>" +
        settingRowHtml(h.item, h.cat.id);
    }).join("") : emptyHtml("No matches", "No setting matches “" + q + "”.")) + "</div>";
  }
  var BRANDING_KEYS = ["appName", "customAppName", "launcherIcon", "headerLogo", "splashLogo",
    "splashStyle", "splashAnimationSizePct", "useAsSystemSplash", "disableSystemSplash",
    "customDpi", "notificationDotColor", "themeMode", "winterStyle", "useIconInVertexSettings"];
  function onSettingChanged(key) {
    applyTheme();
    if (BRANDING_KEYS.indexOf(key) >= 0) applyBranding();
    if (key === "vertexSettingsName" || key === "customVertexSettingsName" ||
        key === "useIconInVertexSettings" || key === "launcherIcon" || key === "winterStyle") {
      renderVertexHome(); renderSettingsHome();
    }
    if (state.category === "theme" && state.overlay === "category") {
      var prev = $(".branding-preview");
      if (prev) prev.outerHTML = brandingPreviewHtml();
    }
    if (key === "hideShortsButton" || key === "hideCreateButton") paintNavVisibility();
    if (key === "aspectMode") setAspect(S.get("aspectMode"), false);
    if (key === "defaultSpeed") {
      videoEl.playbackRate = parseFloat(S.get("defaultSpeed")) || 1;
      audioEl.playbackRate = videoEl.playbackRate;
    }
    // Player settings changed from Vertex Settings apply to the
    // video already playing, not only the next one.
    if ((key === "qualityWifi" || key === "qualityMobile") &&
        state.watch && key === qualityPrefKey()) {
      switchQuality(S.get(key));
    }
    if (key === "captionsDefaultOn" && state.watch) {
      state.watch.captionsOn = !!S.get("captionsDefaultOn") &&
        state.watch.subtitles.length > 0;
      if (state.watch.captionsOn && state.watch.captionIndex < 0) {
        state.watch.captionIndex = pickCaptionIndex(state.watch.subtitles);
      }
      applyCaptions();
    }
    if ((key === "captionLanguage" ||
         key === "revanced_preferred_caption_language") &&
        state.watch && state.watch.captionsOn) {
      state.watch.captionIndex = pickCaptionIndex(state.watch.subtitles);
      applyCaptions();
    }
    if (key === "captionSizePct") paintCaptionSize();
    if (/dearrow|alt_thumbnail/.test(key)) {
      document.querySelectorAll("[data-dearrow-done]").forEach(function (el) {
        delete el.dataset.dearrowDone;
      });
      scheduleDearrow();
      if (state.watch) applyDearrowWatch(state.watch.details);
    }
    if (/hide.*ads|hideMerchandise|hidePaidPromotion|hidePremiumPromotion|hide_shorts_shelf|hideShortsShelf/.test(key)) {
      if (state.tab === "home") loadHome(true);
      if (state.tab === "subs") { subsLoaded = false; loadSubs(true); }
    }
    if (/^sb_|^sbEnabled$/.test(key)) paintSbSeekbar();
    if (key === "pipEnabled" || key === "pipAutoEnter") syncPipNative();
    if (key === "incognitoDefault") {
      applyIncognito(!!S.get("incognitoDefault"), true);
      subsLoaded = false; state.library = null;
      loadHome(true); loadYou();
    }
    if (key === "returnDislike" && state.watch) {
      var dc = $("#w-dislike-count");
      if (dc && !S.get("returnDislike")) dc.textContent = "";
      else loadDislikeCount(state.watch.id);
    }
    if (/navigation|hideShortsButton|hideCreateButton|show_search|switch_create/.test(key)) paintNavVisibility();
    if (/hide_keyword|hide_live|hideMix|hide_chips|hideFeedChips/.test(key)) {
      if (state.tab === "home") loadHome(true);
      if (state.tab === "subs") { subsLoaded = false; loadSubs(true); }
      if (state.watch) renderWatch({ details: state.watch.details, related: state.watch.related,
        commentsTitle: state.commentsTitle, commentsContinuation: state.commentsContinuation });
    }
    if ((key === "returnDislikePct" || key === "ryd_estimated_like") && state.watch) loadDislikeCount(state.watch.id);
    if (key === "ryd_compact_layout") {
      var ls = $(".like-split"); if (ls) ls.classList.toggle("compact", !!S.get(key));
    }
    if (key === "revanced_show_offline_library_button" && state.tab === "you") loadYou();
    if (key === "language") applyLanguage();
    if (/captionSecondary|secondary_caption|captionAutoTranslate|captionStableBlocks|auto_captions_style/.test(key) &&
        state.watch) { state.watch.captionIndex = pickCaptionIndex(state.watch.subtitles); applyCaptions(); }
    if (/hide_shorts|shortsHide|hide_navigation_bar/.test(key)) paintShortsVisibility();
    if (/player|seekbar|fullscreen|miniplayer|overlay|loop|repeat|autoplay|captions_button/.test(key)) paintPlayerSettings();
    if (key === "revanced_remove_viewer_discretion_dialog" && api.setViewerDiscretion)
      api.setViewerDiscretion(!!S.get(key)).catch(function () {});
    if (/playback_in_feeds/.test(key)) refreshFeedPlayback();
    if (/swipe|volume_boost|default_playback_speed|custom_playback|rememberSpeed|disable_default_playback/.test(key)) {
      if (state.watch) applyRate(defaultRateForWatch());
      paintPlayerSettings();
    }
    if (/comments_carousel|hideCommentsPreview|search_comments|copy_comments|copyTitle|copy_select|fix_transcript|hide_related|hide_shorts_shelf_video_description/.test(key) && state.watch)
      renderWatch({ details: state.watch.details, related: state.watch.related,
        commentsTitle: state.commentsTitle, commentsContinuation: state.commentsContinuation });
    if (/offline|download/.test(key) && state.overlay === "downloads") loadDownloads();
    if (/hide_movie_shelf|hide_carousel_shelf|hide_category_bar|hide_latest_videos|hide_show_more|hide_subscribed_channels|hide_section_header|hide_video_by_view|hide_video_view_counts/.test(key)) {
      if (state.tab === "home") loadHome(true);
      if (state.tab === "subs" && state.subsData)
        renderSubs(state.subsData.chans, state.subsData.vids);
      if (state.watch) paintCommentsCarousel();
    }
    if (/action_bar|like_dislike_button|hide_more_button|hide_subscribe_button|hide_transcript_section|hide_video_details|expand_video_description|disable_video_description|sanitize_comments_category/.test(key) && state.watch)
      renderWatch({ details: state.watch.details, related: state.watch.related,
        commentsTitle: state.commentsTitle, commentsContinuation: state.commentsContinuation });
    if (/miniplayer|hide_player_collapse|hide_time_stamp|hide_double_tap_overlay|overlay_buttons_max|fullscreen_video_scale_button_fullscreen_only|hide_autoplay_preview/.test(key))
      paintPlayerSettings();
    if (/replace_channel_handle|hide_shorts_comments_panel/.test(key) && state.tab === "shorts") {
      shortsLoaded = false; loadShorts();
    }
    if (/settings_show_slider_summaries|settings_new_indicator/.test(key) && state.category)
      renderCategory(state.category);
    if (key === "captionDelayMs" && state.watch && state.watch.captionsOn) {
      // Range input fires per tick; refetching the track each
      // tick would churn, so settle first.
      clearTimeout(captionDelayTimer);
      captionDelayTimer = setTimeout(applyCaptions, 400);
    }
  }
  function settingAction(key) {
    if (key === "revanced_preferred_caption_language_dialog") {
      var code = prompt("Preferred caption language code (e.g. en, bn, hi) or off",
        S.get("revanced_preferred_caption_language") || "off");
      if (code != null && /^(off|[a-z]{2,3}(-[a-z]+)?)$/i.test(code.trim())) {
        S.set("revanced_preferred_caption_language", code.trim().toLowerCase());
        onSettingChanged("revanced_preferred_caption_language"); toast("Caption language: " + code.trim());
      } else if (code != null) toast("Use a language code like en or bn");
      return;
    }
    if (key === "revanced_secondary_caption_language_dialog") {
      var code2 = prompt("Secondary caption language code (e.g. en, bn, hi) or off",
        S.get("revanced_secondary_caption_language") || "off");
      if (code2 != null && /^(off|[a-z]{2,3}(-[a-z]+)?)$/i.test(code2.trim())) {
        S.set("revanced_secondary_caption_language", code2.trim().toLowerCase());
        onSettingChanged("revanced_secondary_caption_language"); toast("Secondary captions: " + code2.trim());
      }
      return;
    }
    if (key === "revanced_default_playback_speed_dialog" ||
        key === "revanced_default_playback_speed_shorts_dialog") {
      var shortsSpeed = key.indexOf("shorts") >= 0;
      var curSpeed = shortsSpeed ? (S.get("revanced_default_playback_speed_shorts") || "1x") : S.get("defaultSpeed");
      var picked = prompt("Default playback speed (0.25 to 8)", parseFloat(curSpeed) || 1);
      var rate = parseFloat(picked);
      if (picked != null && isFinite(rate) && rate >= 0.25 && rate <= 8) {
        if (shortsSpeed) S.set("revanced_default_playback_speed_shorts", rate + "x");
        else { S.set("defaultSpeed", rate + "x"); onSettingChanged("defaultSpeed"); }
        toast("Default speed: " + rate + "x");
      }
      return;
    }
    if (key === "revanced_navigation_bar_order_dialog") { openNavOrderDialog(); return; }
    if (key === "revanced_watch_history_management") { openLibrary("history"); return; }
    if (key === "revanced_watch_history_about") {
      showMessageDialog("Watch history",
        "Recording: " + (state.incognito ? "blocked by incognito" : "follows your Google account") + "\n" +
        "Signed in: " + (state.account && hasIdentity(state.account) ? "yes" : "no") + "\n" +
        "Incognito: " + (state.incognito ? "on" : "off") + "\n" +
        "History items loaded: " + libCount(state.library, "history"));
      return;
    }
    if (key === "themeSettings") { renderCategory("theme"); return; }
    if (key === "hookButtons") { renderCategory("general-hook-buttons"); return; }
    if (key === "revanced_dearrow_about") {
      showMessageDialog("DeArrow",
        "DeArrow provides crowdsourced titles and thumbnails for YouTube videos. " +
        "These are often more relevant than those provided by YouTube.\n\n" +
        "If enabled, video URLs will be sent to the API server and no other data is sent. " +
        "If a video does not have DeArrow thumbnails, then the original or still captures are shown.\n\n" +
        "dearrow.ajay.app");
      return;
    }
    if (/external_downloader_package_name_(video|playlist)_dialog/.test(key) ||
        key === "revanced_external_downloader_package_name_video_long_press_dialog") {
      var kind2 = key.indexOf("long_press") >= 0 ? "video-long"
        : key.indexOf("playlist") >= 0 ? "playlist" : "video";
      var cur = extDownloaderPkg(kind2);
      var pkg = prompt("Package name of your installed external downloader app " +
        "(e.g. org.schabi.newpipe)", cur);
      if (pkg != null) {
        try { localStorage.setItem("vertex.ext-downloader." + kind2, pkg.trim()); } catch (e) {}
        toast(pkg.trim() ? "External downloader: " + pkg.trim() : "External downloader cleared");
      }
      return;
    }
    var ABOUT_DIALOGS = {
      revanced_alt_thumbnail_stills_about: ["Still video captures",
        "When DeArrow has no thumbnail for a video, a still frame from the video itself can be shown instead of the original thumbnail. The capture time is set by \u201cVideo time to take still captures from\u201d."],
      revanced_hide_carousel_shelf_about: ["Carousel shelf",
        "Carousel shelves are horizontal shelves in the feed, such as Breaking news, For You, Listen again and Continue watching."],
      revanced_hide_keyword_content_about: ["Keyword filtering",
        "Videos whose title or channel contains a keyword are hidden on the surfaces you enable. One keyword per line. Start a line with @ to match a channel name exactly."],
      revanced_hide_keyword_content_about_whole_words: ["Whole words",
        "Wrap a keyword in quotes, like \"ai\", to match whole words only instead of any part of a word."],
      revanced_hide_video_by_view_counts_about: ["View count filtering",
        "Videos with fewer or more views than the limits are hidden on the surfaces you enable. Live streams and Shorts are not filtered."],
      revanced_shorts_custom_actions_about_about: ["Custom actions",
        "Custom actions add extra buttons to the Shorts flyout menu and toolbar, such as copy URL, external downloader and speed dialog."],
      sb_guidelines: ["SponsorBlock guidelines",
        "Segments should mark only the parts other viewers would want to skip: sponsors, self-promotion, interaction reminders, intros, endcards, previews, hooks and filler.\n\nsponsor.ajay.app"]
    };
    if (ABOUT_DIALOGS[key]) {
      showMessageDialog(ABOUT_DIALOGS[key][0], ABOUT_DIALOGS[key][1]);
      return;
    }
    if (key === "revanced_ryd_attribution" || key === "revanced_sb_about_api") {
      openExternalLink(key === "revanced_ryd_attribution"
        ? "https://returnyoutubedislike.com" : "https://sponsor.ajay.app");
      return;
    }
    if (key === "revanced_swipe_vertical_zone_preview" ||
        key === "revanced_swipe_horizontal_zone_preview") {
      var vertical = key.indexOf("vertical") >= 0;
      showMessageDialog(vertical ? "Vertical swipe zones" : "Horizontal swipe zones",
        vertical
          ? "Left " + S.get("revanced_swipe_vertical_zone") + "%: " +
            S.get("revanced_swipe_left_zone") + "\nRight " +
            S.get("revanced_swipe_vertical_zone") + "%: " +
            S.get("revanced_swipe_right_zone")
          : "Top " + S.get("revanced_swipe_horizontal_zone") + "%: " +
            S.get("revanced_swipe_top_zone") + "\nBottom " +
            S.get("revanced_swipe_horizontal_zone") + "%: " +
            S.get("revanced_swipe_bottom_zone"));
      return;
    }
    if (key === "revanced_default_app_settings") {
      var n2 = window.__vertexNative;
      if (!(n2 && n2.openDefaultAppSettings && n2.openDefaultAppSettings()))
        toast("Default app settings need the native shell");
      return;
    }
    if (key === "revanced_sb_stats") {
      var sbStats = {};
      try { sbStats = JSON.parse(localStorage.getItem("vertex.sb-stats") || "{}"); } catch (e) {}
      showMessageDialog("SponsorBlock stats",
        "Segments skipped in this app: " + (sbStats.skips || 0) + "\n" +
        "Time saved: " + fmtDur(sbStats.seconds || 0));
      return;
    }
    if (key === "sb_import_export") {
      var sbKeys = Object.keys(S.all()).filter(function (k) {
        return /^sb_|^sbEnabled$|^sbToast$/.test(k);
      });
      var current = {};
      sbKeys.forEach(function (k) { current[k] = S.get(k); });
      var rawSb = prompt("SponsorBlock settings JSON (copy to export, paste to import)",
        JSON.stringify(current));
      if (rawSb) {
        try {
          var parsed = JSON.parse(rawSb);
          Object.keys(parsed).forEach(function (k) {
            if (/^sb_|^sbEnabled$|^sbToast$/.test(k)) S.set(k, parsed[k]);
          });
          paintSbSeekbar();
          if (state.category) renderCategory(state.category);
          toast("SponsorBlock settings imported");
        } catch (e) { toast("That JSON could not be read"); }
      }
      return;
    }
    if (key === "openDownloads") { loadDownloads(); return; }
    if (key === "exportSettings") {
      var json = JSON.stringify(S.all(), null, 2);
      if (navigator.clipboard) navigator.clipboard.writeText(json).then(function () { toast("Settings copied as JSON"); });
      else toast(json.slice(0, 120));
      return;
    }
    if (key === "importSettings") {
      var raw = prompt("Paste settings JSON");
      if (!raw) return;
      try {
        S.replace(JSON.parse(raw)); applyTheme(); applyBranding();
        renderVertexHome(); if (state.category) renderCategory(state.category);
        toast("Settings imported");
      } catch (e) { toast("That JSON could not be read"); }
      return;
    }
    if (key === "resetSettings") {
      S.reset(); applyTheme(); applyBranding(); renderVertexHome(); renderSettingsHome();
      if (state.category) renderCategory(state.category);
      toast("Vertex Settings reset to defaults");
    }
  }
  function openNavOrderDialog() {
    var order = navOrderList(S.get("revanced_navigation_bar_order"));
    var labels = { home: "Home", shorts: "Shorts", subs: "Subscriptions",
      notifications: "Notifications", you: "You", search: "Search", create: "Create",
      watchlater: "Watch later" };
    var dlg = $("#dialog-body"); dlg.classList.remove("icon-dialog");
    dlg.innerHTML = "<h3>Navigation bar items</h3>" + order.map(function (tab, i) {
      return '<div class="flyout-row"><span class="grow"><span class="t">' + labels[tab] + '</span></span>' +
        '<button data-nav-move="' + tab + ':-1" aria-label="Move up">↑</button>' +
        '<button data-nav-move="' + tab + ':1" aria-label="Move down">↓</button></div>';
    }).join("") + '<button class="cancel" data-dialog-cancel>Done</button>';
    $("#dialog-wrap").classList.add("on");
  }
  function languageCode() {
    var label = S.get("language") || "App language";
    var item = null;
    VX.categories.forEach(function (c) { c.items.forEach(function (i) { if (i.key === "language") item = i; }); });
    if (!item || label === "App language")
      return String(navigator.language || "en").split("-")[0].toLowerCase();
    var idx = (item.options || []).indexOf(label);
    return idx >= 0 && item.optionValues ? String(item.optionValues[idx]).toLowerCase() : "en";
  }
  function applyLanguage() {
    if (preview || !api.setLocale) return;
    api.setLocale(languageCode()).then(function () {
      if (api.clearCache) return api.clearCache();
    }).then(function () { loadHome(true); subsLoaded = false; }).catch(function () {});
  }
  function paintNavVisibility() {
    var nav = $("#nav"); if (!nav) return;
    var map = { home: "revanced_hide_navigation_home_button",
      shorts: "hideShortsButton", subs: "revanced_hide_navigation_subscriptions_button",
      notifications: "revanced_hide_navigation_notifications_button",
      you: "revanced_hide_navigation_library_button" };
    Object.keys(map).forEach(function (tab) {
      var b = $('.nav-btn[data-tab="' + tab + '"]');
      if (b) b.style.display = S.get(map[tab]) ? "none" : "";
    });
    var searchBtn = $("#nav-search"), createBtn = $("#nav-create");
    var swapped = !!S.get("revanced_switch_create_with_notifications_button");
    if (searchBtn) searchBtn.style.display = S.get("revanced_show_search_button") ? "" : "none";
    if (createBtn) createBtn.style.display = S.get("hideCreateButton") || swapped ? "none" : "";
    var notifBtn = $('.nav-btn[data-tab="notifications"]');
    if (notifBtn) notifBtn.style.display = swapped && !S.get("revanced_hide_navigation_notifications_button") ? "" : "none";
    document.body.classList.toggle("hide-nav", !!S.get("revanced_hide_navigation_bar"));
    document.body.classList.toggle("nav-no-autohide", !!S.get("revanced_disable_auto_hide_navigation_bar"));
    document.body.dataset.navStyle = String(S.get("revanced_navigation_bar_style") || "Default").toLowerCase();
    document.body.classList.toggle("nav-narrow", !!S.get("revanced_enable_narrow_navigation_buttons"));
    document.body.classList.toggle("nav-force-labels",
      !!S.get("revanced_disable_icon_only_navigation_buttons"));
    var glassNav = !!S.get("revanced_navigation_bar_glass");
    document.body.classList.toggle("nav-glass", glassNav);
    document.body.classList.toggle("nav-glass-round",
      glassNav && !!S.get("revanced_navigation_bar_glass_round"));
    document.body.classList.toggle("nav-glass-edge",
      glassNav && !!S.get("revanced_navigation_bar_glass_edge"));
    var navStyle = nav.style;
    // Same vars on :root so the miniplayer can sit above a
    // glass nav taller than the 52px bar.
    var rootStyle = document.documentElement.style;
    navStyle.setProperty("--nav-glass-opacity",
      String(Math.min(100, Math.max(0, Number(S.get("revanced_navigation_bar_glass_opacity")) || 0)) / 100));
    rootStyle.setProperty("--nav-glass-opacity", String(Math.min(100, Math.max(0, Number(S.get("revanced_navigation_bar_glass_opacity")) || 0)) / 100));
    navStyle.setProperty("--nav-glass-height",
      (Number(S.get("revanced_navigation_bar_glass_height")) || 64) + "px");
    rootStyle.setProperty("--nav-glass-height", (Number(S.get("revanced_navigation_bar_glass_height")) || 64) + "px");
    navStyle.setProperty("--nav-glass-width",
      (Number(S.get("revanced_navigation_bar_glass_width")) || 100) + "%");
    rootStyle.setProperty("--nav-glass-width", (Number(S.get("revanced_navigation_bar_glass_width")) || 100) + "%");
    navStyle.setProperty("--nav-glass-gap",
      (Number(S.get("revanced_navigation_bar_glass_button_spacing")) || 0) + "px");
    rootStyle.setProperty("--nav-glass-gap", (Number(S.get("revanced_navigation_bar_glass_button_spacing")) || 0) + "px");
    navStyle.setProperty("--nav-glass-bottom",
      (Number(S.get("revanced_navigation_bar_glass_bottom_spacing")) || 0) + "px");
    rootStyle.setProperty("--nav-glass-bottom", (Number(S.get("revanced_navigation_bar_glass_bottom_spacing")) || 0) + "px");
    var wlBtn = $("#nav-watch-later");
    if (!wlBtn) {
      wlBtn = document.createElement("button");
      wlBtn.className = "nav-btn"; wlBtn.id = "nav-watch-later";
      wlBtn.setAttribute("data-nav-action", "watch-later");
      wlBtn.innerHTML = icon("save", 24) + '<span class="lbl">Watch later</span>';
      nav.appendChild(wlBtn);
    }
    wlBtn.style.display = S.get("revanced_show_watch_later_button") ? "" : "none";
    var order = navOrderList(S.get("revanced_navigation_bar_order"));
    order.forEach(function (tab) {
      var b = tab === "search" ? searchBtn : tab === "create" ? createBtn
        : tab === "watchlater" ? wlBtn
        : $('.nav-btn[data-tab="' + tab + '"]');
      if (b) nav.appendChild(b);
    });
    var visible = Array.prototype.slice.call(nav.querySelectorAll(".nav-btn[data-tab]"))
      .filter(function (b) { return b.style.display !== "none"; });
    if (visible.length && !visible.some(function (b) { return b.dataset.tab === state.tab; }) &&
        state.playerMode !== "watch") showTab(visible[0].dataset.tab);
    reportNativeNav();
  }

  /* ---------------- player gestures / controls ---------------- */
  function setAspect(mode, announce) {
    var modes = ["Fit", "Stretch", "Crop"];
    if (modes.indexOf(mode) < 0) mode = "Fit";
    playerEl.dataset.aspect = mode;
    
    if (announce) toast("Aspect: " + mode);
  }
  function hud(iconName, text, frac, colorKey) {
    var el = $("#gesture-hud");
    var style = String(S.get("revanced_swipe_overlay_style") || "Horizontal overlay");
    el.className = "gesture-hud hud-" + style.toLowerCase().replace(/[^a-z]+/g, "-");
    var opacity = Math.min(100, Math.max(0,
      Number(S.get("revanced_swipe_overlay_background_opacity")) || 0)) / 100;
    el.style.background = "rgba(0,0,0," + opacity + ")";
    el.style.fontSize = (Number(S.get("revanced_swipe_text_overlay_size")) || 14) + "px";
    var bar = "";
    if (frac != null && style !== "Legacy overlay") {
      var color = (colorKey && S.get(colorKey)) || "#ffffff";
      bar = '<span class="hud-bar"><i style="width:' +
        Math.round(Math.min(1, Math.max(0, frac)) * 100) + "%;background:" +
        esc(color) + '"></i></span>';
    }
    el.innerHTML = icon(iconName, 22) + "<span>" + esc(text) + "</span>" + bar;
    el.style.display = "flex";
    var timeout = Number(S.get("revanced_swipe_overlay_timeout"));
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.display = "none"; },
      timeout > 0 ? timeout : 700);
  }
  /* ---------------- SponsorBlock ---------------- */
  // Per-category action (sb_<cat> label) + seekbar colour
  // (sb_<cat>_color). Skip automatically / once, Show a skip
  // button, Show in seekbar, Disable — RVX schema values.
  var sbSkippedOnce = {}, sbUndoAt = null, sbSkipBtn = null;
  function sbSegments() {
    var list = (state.watch && state.watch.segments) || [];
    var min = parseFloat(S.get("sb_min_segment_duration")) || 0;
    if (min > 0) list = list.filter(function (seg) {
      return seg.category === "highlight" ||
        (Number(seg.end) - Number(seg.start)) >= min;
    });
    return list;
  }
  function sbApiBase() {
    var base = String(S.get("sb_api_url") || "https://sponsor.ajay.app").trim()
      .replace(/\/+$/, "");
    return /^https?:\/\//.test(base) ? base : "https://sponsor.ajay.app";
  }
  function sbPrivateId() {
    var id = String(S.get("sb_private_user_id_Do_Not_Share") || "").trim();
    if (!id) {
      id = "vertex-" + Array.from({ length: 32 }, function () {
        return "0123456789abcdef"[Math.floor(Math.random() * 16)];
      }).join("");
      S.set("sb_private_user_id_Do_Not_Share", id);
    }
    return id;
  }
  function sbPost(path) {
    return fetch(sbApiBase() + path, { method: "POST" }).catch(function () {});
  }
  function sbTrackSkip(seg) {
    // Local stats always; leaderboard tracking only when enabled
    // and the segment carries its SponsorBlock UUID.
    try {
      var stats = JSON.parse(localStorage.getItem("vertex.sb-stats") || "{}");
      stats.skips = (stats.skips || 0) + 1;
      stats.seconds = (stats.seconds || 0) +
        Math.max(0, Number(seg.end) - Number(seg.start));
      localStorage.setItem("vertex.sb-stats", JSON.stringify(stats));
    } catch (e) {}
    if (S.get("sb_track_skip_count") && seg.uuid)
      sbPost("/api/viewedVideoSponsorTime?UUID=" + encodeURIComponent(seg.uuid));
  }
  var sbVoteBtn = null;
  function ensureSbVoteBtn() {
    if (sbVoteBtn) return sbVoteBtn;
    sbVoteBtn = document.createElement("button");
    sbVoteBtn.className = "sb-vote-btn";
    sbVoteBtn.hidden = true;
    sbVoteBtn.textContent = "Vote";
    var wrap = playerEl.querySelector(".vid-wrap") || playerEl;
    wrap.appendChild(sbVoteBtn);
    return sbVoteBtn;
  }
  // Custom API URL / connection-error toast: refetch segments
  // from the configured SponsorBlock server (hash-prefix lookup,
  // same shape the backend uses) and replace the watch list.
  function sbRefreshFromApi(id) {
    var custom = sbApiBase() !== "https://sponsor.ajay.app";
    if (!S.get("sbEnabled") || preview || (!custom &&
        !S.get("sb_toast_on_connection_error"))) return;
    if (!window.crypto || !crypto.subtle) return;
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(id)).then(function (buf) {
      var hex = Array.from(new Uint8Array(buf)).map(function (b) {
        return b.toString(16).padStart(2, "0");
      }).join("");
      var cats = encodeURIComponent(JSON.stringify(SB_CATS));
      return fetch(sbApiBase() + "/api/skipSegments/" + hex.slice(0, 4) +
        "?categories=" + cats);
    }).then(function (r) {
      if (r.status === 404) return [];
      if (!r.ok) throw new Error("SponsorBlock " + r.status);
      return r.json();
    }).then(function (body) {
      if (!custom || !state.watch || state.watch.id !== id) return;
      var mine = (Array.isArray(body) ? body : [])
        .find(function (v) { return v.videoID === id; });
      state.watch.segments = ((mine && mine.segments) || [])
        .filter(function (x) {
          return (x.actionType === "skip" && x.segment[1] > x.segment[0] + 0.5) ||
            (x.actionType === "poi" && x.category === "highlight");
        })
        .map(function (x) {
          return { start: x.segment[0], end: x.segment[1], category: x.category,
            videoDuration: x.videoDuration || 0, uuid: x.UUID || "" };
        });
      paintSbSeekbar();
    }).catch(function () {
      if (S.get("sb_toast_on_connection_error"))
        toast("SponsorBlock API is unavailable");
    });
  }
  function paintSbSeekbar() {
    var track = document.querySelector(".seek-track");
    if (!track) return;
    track.querySelectorAll(".sb-seg").forEach(function (el) { el.remove(); });
    if (!state.watch || !S.get("sbEnabled")) return;
    var dur = Number(state.watch.details.durationSecs) || videoEl.duration || 0;
    if (!dur) return;
    sbSegments().forEach(function (seg) {
      if (sbActionFor(seg.category, function (k) { return S.get(k); }) === "Disable") return;
      var start = seg.start != null ? seg.start : seg.startTime;
      var end = seg.end != null ? seg.end : seg.endTime;
      var el = document.createElement("i");
      el.className = "sb-seg" + (S.get("sb_square_layout") ? " square" : "");
      el.style.left = Math.max(0, Math.min(100, start / dur * 100)) + "%";
      el.style.width = Math.max(0.6, (end - start) / dur * 100) + "%";
      el.style.background = sbColorFor(seg.category, function (k) { return S.get(k); });
      track.appendChild(el);
    });
  }
  function ensureSbSkipBtn() {
    if (sbSkipBtn) return sbSkipBtn;
    sbSkipBtn = document.createElement("button");
    sbSkipBtn.className = "sb-skip-btn";
    sbSkipBtn.hidden = true;
    var wrap = playerEl.querySelector(".vid-wrap") || playerEl;
    wrap.appendChild(sbSkipBtn);
    return sbSkipBtn;
  }
  function sbSeekTo(t, seg, label) {
    sbUndoAt = videoEl.currentTime;
    videoEl.currentTime = t;
    if (audioEl.src) audioEl.currentTime = t;
    sbTrackSkip(seg);
    if (S.get("sbToast")) {
      var secs = parseFloat(S.get("sb_toast_on_skip_duration")) || 4;
      toast("Skipped " + (label || seg.category || "segment") +
        " — tap toast to undo", secs * 1000);
    }
  }
  function sbTick(t) {
    if (!state.watch || !S.get("sbEnabled")) return;
    var btn = ensureSbSkipBtn();
    var manual = null;
    for (var i = 0; i < sbSegments().length; i++) {
      var seg = sbSegments()[i];
      var start = seg.start != null ? seg.start : seg.startTime;
      var end = seg.end != null ? seg.end : seg.endTime;
      var action = sbActionFor(seg.category, function (k) { return S.get(k); });
      if (action === "Disable" || action === "Show in seekbar") continue;
      if (seg.category === "highlight") {
        if (t < start - 1) {
          if (action === "Skip automatically") {
            if (!sbSkippedOnce["highlight"]) {
              sbSkippedOnce["highlight"] = 1;
              sbSeekTo(start, seg, "to highlight");
            }
          } else if (action === "Show a skip button") {
            manual = { seg: seg, to: start, label: "Skip to highlight" };
          }
        }
        continue;
      }
      if (t >= start && t < end - 0.2) {
        var onceKey = seg.category + "@" + start;
        if (action === "Skip automatically" ||
            (action === "Skip automatically once" && !sbSkippedOnce[onceKey])) {
          sbSkippedOnce[onceKey] = 1;
          sbSeekTo(end, seg);
          btn.hidden = true;
          return;
        }
        if (action === "Show a skip button")
          manual = { seg: seg, to: end, label: "Skip " + seg.category };
      }
    }
    var voteBtn = ensureSbVoteBtn();
    if (manual) {
      btn.textContent = S.get("sb_compact_skip_button") ? "Skip" : manual.label;
      btn.classList.toggle("compact", !!S.get("sb_compact_skip_button"));
      btn.classList.toggle("square", !!S.get("sb_square_layout"));
      var segKey = manual.seg.category + "@" + manual.seg.start;
      if (btn.dataset.segKey !== segKey) {
        btn.dataset.segKey = segKey;
        btn.dataset.shownAt = String(Date.now());
      }
      var hideAfter = S.get("sb_auto_hide_skip_button")
        ? (parseFloat(S.get("sb_auto_hide_skip_button_duration")) || 4) * 1000 : 0;
      btn.hidden = hideAfter > 0 &&
        Date.now() - Number(btn.dataset.shownAt || 0) > hideAfter;
      btn.onclick = function (e) {
        e.stopPropagation();
        sbSeekTo(manual.to, manual.seg);
        btn.hidden = true; voteBtn.hidden = true;
      };
      if (S.get("sb_voting_button") && manual.seg.uuid && !btn.hidden) {
        voteBtn.hidden = false;
        voteBtn.classList.toggle("square", !!S.get("sb_square_layout"));
        voteBtn.onclick = function (e) {
          e.stopPropagation();
          sbPost("/api/voteOnSponsorTime?UUID=" +
            encodeURIComponent(manual.seg.uuid) + "&userID=" +
            encodeURIComponent(sbPrivateId()) + "&type=1")
            .then(function () { toast("Vote sent to SponsorBlock"); });
          voteBtn.hidden = true;
        };
      } else voteBtn.hidden = true;
    } else { btn.hidden = true; voteBtn.hidden = true; }
  }
  function saveSbOffline(id, segments) {
    if ((!S.get("sbOfflineInclude") && !S.get("revanced_offline_sponsorblock_include")) || !segments || !segments.length) return;
    try {
      localStorage.setItem("vertex.sb-offline." + id, JSON.stringify(segments));
    } catch (e) {}
  }
  function loadSbOffline(id) {
    if (!S.get("sbOfflineInclude") && !S.get("revanced_offline_sponsorblock_include")) return [];
    try {
      return JSON.parse(localStorage.getItem("vertex.sb-offline." + id) || "[]");
    } catch (e) { return []; }
  }
  /* Skip silence: analyser RMS on the playing element (proxy
     serves CORS *; crossOrigin set in attachStream). Silent
     stretch longer than the minimum pause -> 2x until sound
     returns. Only engages after real sound was heard once, so
     a tainted/silent analyser can never speed up a whole video. */
  var silenceCtx = null, silenceAnalyser = null, silenceSourceEl = null;
  var silenceSince = 0, silenceHeard = false, silenceBoosted = false;
  function silenceTick() {
    if (!S.get("skipSilence") || !state.watch || videoEl.paused) {
      if (silenceBoosted) {
        silenceBoosted = false;
        applyRate(state.rateBeforeSilence || defaultRateForWatch());
      }
      return;
    }
    try {
      var el = audioEl.src ? audioEl : videoEl;
      if (!silenceCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        silenceCtx = new AC();
      }
      if (silenceCtx.state === "suspended") silenceCtx.resume();
      if (silenceSourceEl !== el) {
        var node = ensureAudioGraph(el);
        if (!node) return;
        silenceCtx = topAudioCtx; silenceAnalyser = topAnalyser;
        silenceSourceEl = el;
      }
      var buf = new Uint8Array(silenceAnalyser.fftSize);
      silenceAnalyser.getByteTimeDomainData(buf);
      var sum = 0;
      for (var i = 0; i < buf.length; i++) {
        var v = (buf[i] - 128) / 128; sum += v * v;
      }
      var rms = Math.sqrt(sum / buf.length);
      var minPause = parseFloat(S.get("revanced_skip_silence_minimum_pause")) || 0.7;
      if (rms > 0.02) {
        silenceHeard = true; silenceSince = 0;
        if (silenceBoosted) {
          silenceBoosted = false;
          applyRate(state.rateBeforeSilence || defaultRateForWatch());
        }
      } else if (silenceHeard) {
        if (!silenceSince) silenceSince = Date.now();
        else if (Date.now() - silenceSince > minPause * 1000 && !silenceBoosted) {
          silenceBoosted = true;
          state.rateBeforeSilence = state.rate || defaultRateForWatch();
          applyRate(state.rateBeforeSilence * 2);
        }
      }
    } catch (e) { /* analyser unavailable: normal playback */ }
  }
  /* ---------------- TOP tier runtime ---------------- */
  var topAudioCtx = null, topAnalyser = null, topAudioNodes = {};
  var secondaryTrackEl = null, secondaryKey = null, secondaryBlobUrl = null;
  var captionStableText = "", endscreenTimer = 0, countdownTimer = 0;
  var feedPreviewEl = null, feedPreviewId = "", feedObserver = null;
  var miniDrag = null, lastScrollY = 0;
  function copyText(text, msg) {
    text = String(text || "");
    if (!text) return;
    if (navigator.clipboard) navigator.clipboard.writeText(text)
      .then(function () { toast(msg || "Copied"); }).catch(function () { toast(text); });
    else toast(text);
  }
  function isMusicWatch(d) {
    d = d || (state.watch && state.watch.details) || {};
    if (/^music$/i.test(String(d.category || ""))) return true;
    if (S.get("revanced_disable_default_playback_speed_music_type")) return false;
    return /music|official audio|vevo/i.test(String(d.title || "") + " " + String(d.channelName || ""));
  }
  function defaultRateForWatch() {
    if (S.get("revanced_disable_default_playback_speed_music") && isMusicWatch()) return 1;
    return parseFloat(S.get("defaultSpeed")) || 1;
  }
  function applyRate(rate, opts) {
    opts = opts || {};
    rate = Math.min(8, Math.max(0.05, Number(rate) || 1));
    state.rate = rate;
    if (videoEl) videoEl.playbackRate = rate;
    if (audioEl) audioEl.playbackRate = rate;
    if (opts.remember && S.get("rememberSpeed")) S.set("defaultSpeed", rate + "x");
    paintPlayerSettings();
    return rate;
  }
  function ensureAudioGraph(el) {
    if (!el) return null;
    var key = el.id || "video";
    if (topAudioNodes[key]) return topAudioNodes[key];
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!topAudioCtx) topAudioCtx = new AC();
      if (topAudioCtx.state === "suspended") topAudioCtx.resume();
      if (!topAnalyser) {
        topAnalyser = topAudioCtx.createAnalyser();
        topAnalyser.fftSize = 512;
        topAnalyser.connect(topAudioCtx.destination);
      }
      var source = topAudioCtx.createMediaElementSource(el);
      var gain = topAudioCtx.createGain();
      source.connect(gain); gain.connect(topAnalyser);
      topAudioNodes[key] = { source: source, gain: gain };
      return topAudioNodes[key];
    } catch (e) { return null; }
  }
  function applyVolumeLevel(level) {
    var max = S.get("revanced_volume_boost") ? 1.5 : 1;
    level = Math.min(max, Math.max(0, Number(level) || 0));
    state.volumeLevel = level;
    var base = Math.min(1, level);
    if (videoEl) { videoEl.volume = base; videoEl.muted = level === 0; }
    if (audioEl) { audioEl.volume = base; audioEl.muted = level === 0; }
    [videoEl, audioEl].forEach(function (el) {
      if (!el || level <= 1) {
        var existing = el && topAudioNodes[el.id || "video"];
        if (existing) existing.gain.gain.value = 1;
        return;
      }
      el.crossOrigin = "anonymous";
      var node = ensureAudioGraph(el);
      if (node) node.gain.gain.value = level;
    });
    native("setVolume", base, "vertex-volume");
    return level;
  }
  function seekToTime(t) {
    if (!videoEl) return;
    var dur = videoEl.duration || 0;
    t = Math.max(0, dur ? Math.min(dur, t) : t);
    videoEl.currentTime = t;
    if (audioEl && audioEl.src) audioEl.currentTime = t;
  }
  function chapterAt(t) {
    var chapters = (state.watch && state.watch.chapters) || [];
    var found = null;
    chapters.forEach(function (c) { if (t >= Number(c.startSecs || 0)) found = c; });
    return found;
  }
  function paintSeekExtras() {
    var track = document.querySelector(".seek-track");
    if (!track) return;
    track.querySelectorAll(".chapter-mark").forEach(function (el) { el.remove(); });
    var dur = (state.watch && Number(state.watch.details.durationSecs)) || (videoEl && videoEl.duration) || 0;
    if (dur && !S.get("revanced_disable_seekbar_chapters")) {
      ((state.watch && state.watch.chapters) || []).forEach(function (c) {
        var el = document.createElement("i");
        el.className = "chapter-mark";
        el.style.left = Math.min(100, Math.max(0, Number(c.startSecs || 0) / dur * 100)) + "%";
        el.title = c.title || "";
        track.appendChild(el);
      });
    }
    [["#loop-a", state.loopA], ["#loop-b", state.loopB]].forEach(function (pair) {
      var el = $(pair[0]); if (!el) return;
      var show = dur && pair[1] != null && S.get("revanced_overlay_button_loop_segment_seekbar");
      el.hidden = !show;
      if (show) {
        el.style.left = Math.min(100, pair[1] / dur * 100) + "%";
        var ms = Math.max(2, Number(S.get("revanced_overlay_button_loop_segment_marker_size")) || 10);
        el.style.width = ms + "px"; el.style.height = ms + "px";
      }
    });
  }
  function storyboardPreview(t) {
    var sb = state.watch && state.watch.storyboard;
    var levels = sb && sb.levels;
    if (!levels || !levels.length) return null;
    var level = levels.find(function (l) { return l.level === sb.recommendedLevel; }) ||
      levels.slice().sort(function (a, b) { return Math.abs((a.width || 0) - 160) - Math.abs((b.width || 0) - 160); })[0];
    if (!level || !level.urlTemplate) return null;
    var interval = Number(level.intervalMs) || 10000;
    var frame = Math.max(0, Math.floor(t * 1000 / interval));
    var perSheet = Number(level.framesPerSheet) || ((level.columns || 1) * (level.rows || 1));
    var sheet = Math.floor(frame / perSheet), idx = frame % perSheet;
    var col = idx % (level.columns || 1), row = Math.floor(idx / (level.columns || 1));
    return { url: level.urlTemplate.replace("$N", "M" + sheet), col: col, row: row,
      cols: level.columns || 1, rows: level.rows || 1 };
  }
  function paintSeekPreview(ratio) {
    var box = $("#seek-preview"); if (!box) return;
    var dur = (videoEl && videoEl.duration) || (state.watch && state.watch.details.durationSecs) || 0;
    if (!S.get("seekbarThumbnail") || !dur) { box.hidden = true; return; }
    var t = ratio * dur, frame = storyboardPreview(t);
    var img = box.querySelector("img"), label = box.querySelector("span");
    var chapter = !S.get("revanced_disable_seekbar_chapters") ? chapterAt(t) : null;
    label.textContent = fmtDur(t) + (chapter && chapter.title &&
      !S.get("revanced_hide_seekbar_chapter_label") ? " · " + chapter.title : "");
    box.style.left = Math.min(92, Math.max(8, ratio * 100)) + "%";
    if (frame && !S.get("revanced_hide_seekbar_thumbnail")) {
      img.src = frame.url;
      img.style.width = frame.cols * 128 + "px";
      img.style.height = frame.rows * 72 + "px";
      img.style.maxWidth = "none";
      img.style.transform = "translate(" + (-frame.col * 128) + "px," + (-frame.row * 72) + "px)";
      img.style.display = "block";
    } else img.style.display = "none";
    box.hidden = false;
  }
  function setFullscreen(on, mode) {
    if (S.get("brightnessRestore") && playerEl) {
      if (on) state.brightnessBeforeFullscreen = playerEl.dataset.brightness || "1";
      else if (state.brightnessBeforeFullscreen != null) {
        var rb = Number(state.brightnessBeforeFullscreen) || 1;
        playerEl.dataset.brightness = rb;
        if (videoEl) videoEl.style.filter = rb === 1 ? "" : "brightness(" + rb + ")";
        native("setBrightness", rb, "vertex-brightness");
      }
    }
    state.playerFullscreen = !!on;
    if (!playerEl) return;
    playerEl.classList.toggle("player-fullscreen", !!on);
    document.body.classList.toggle("player-fullscreen", !!on);
    var wanted = mode || (S.get("revanced_disable_landscape_mode") ? "portrait" : "landscape");
    playerEl.dataset.fullscreenMode = on ? wanted : "";
    var n = window.__vertexNative;
    if (n && n.setPlayerFullscreenMode) n.setPlayerFullscreenMode(!!on, wanted);
    else native("fullscreen", !!on, "vertex-fullscreen");
    paintPlayerSettings(); showControls();
  }
  function paintMini() {
    if (!playerEl) return;
    var type = S.get("revanced_miniplayer_type") || "Default";
    playerEl.classList.toggle("mini-floating", type === "Default");
    playerEl.classList.toggle("mini-minimal", type === "Minimal");
    playerEl.classList.toggle("mini-minimal2", type === "Minimal 2");
    var width = Math.min(window.innerWidth - 24, Math.max(170, Number(S.get("revanced_miniplayer_width_dip")) || 192));
    playerEl.style.setProperty("--mini-width", width + "px");
    playerEl.classList.toggle("mini-square", !S.get("revanced_miniplayer_rounded_corners"));
    var glass = !!S.get("revanced_miniplayer_glass") && !!S.get("revanced_navigation_bar_glass");
    playerEl.classList.toggle("mini-glass", glass);
    playerEl.style.setProperty("--mini-glass-bottom",
      glass ? (Number(S.get("revanced_miniplayer_glass_bottom_spacing")) || 0) + "px" : "0px");
    var miniCopy = $("#mini-copy");
    var hideMiniTitle = S.get("revanced_miniplayer_hide_title") !== false;
    playerEl.classList.toggle("mini-hide-title", hideMiniTitle);
    if (miniCopy) miniCopy.style.display = hideMiniTitle ? "none" : "";
    if (state.miniPos && type === "Default") {
      playerEl.style.left = state.miniPos.x + "px";
      playerEl.style.top = state.miniPos.y + "px";
      playerEl.style.right = "auto"; playerEl.style.bottom = "auto";
    } else {
      playerEl.style.left = ""; playerEl.style.top = "";
      playerEl.style.right = ""; playerEl.style.bottom = "";
    }
  }
  function saveMiniResume() {
    if (!state.watch || S.get("revanced_disable_resuming_miniplayer")) return;
    try {
      localStorage.setItem("vertex.mini-resume.v1", JSON.stringify({
        id: state.watch.id, title: state.watch.details.title || "",
        channel: state.watch.details.channelName || "",
        at: videoEl ? videoEl.currentTime : 0, rate: state.rate || 1
      }));
    } catch (e) {}
  }
  function clearMiniResume() {
    try { localStorage.removeItem("vertex.mini-resume.v1"); } catch (e) {}
  }
  function paintShortsVisibility() {
    var map = {
      "shorts-hide-channel": "revanced_hide_shorts_channel_bar",
      "shorts-hide-subscribe": "revanced_hide_shorts_subscribe_button",
      "shorts-hide-title": "revanced_hide_shorts_video_title",
      "shorts-hide-like": "revanced_hide_shorts_like_button",
      "shorts-hide-comments": "revanced_hide_shorts_comments_button",
      "shorts-hide-save": "revanced_hide_shorts_save_button",
      "shorts-hide-share": "revanced_hide_shorts_share_button",
      "shorts-hide-buttons": "shortsHideButtons",
      "shorts-hide-nav": "shortsHideNav"
    };
    Object.keys(map).forEach(function (cls) {
      document.body.classList.toggle(cls, !!S.get(map[cls]) && state.tab === "shorts");
    });
  }
  function overlayButtons() {
    var list = [];
    /* Autoplay/next overlay button removed: centre next button already covers it. */
    /* No captions button in either player (user order
       2026-12-28): captions live in the settings sheet.
       Fullscreen gets an aspect-ratio button in its place,
       bottom row level with the fullscreen button; the
       portrait player gets neither. */
    if (state.playerFullscreen) list.push(["aspect", "aspect", "Aspect ratio"]);
    if (S.get("reloadButton")) list.push(["reload", "reload", "Reload video"]);
    if (S.get("revanced_save_to_watch_later_button")) list.push(["save", "save", "Save to Watch later"]);
    if (S.get("revanced_overlay_button_speed_dialog")) list.push(["speed", "clock", "Playback speed"]);
    if (S.get("overlayCopyUrl")) list.push(["copy", "copy", "Copy video URL"]);
    if (S.get("overlayCopyTimestamp")) list.push(["copy-time", "clock", "Copy timestamp URL"]);
    if (S.get("overlayLoop")) list.push(["loop", "loop", "Loop segment"]);
    if (S.get("revanced_overlay_button_mute_volume")) list.push(["mute", "mute", "Mute"]);
    if (S.get("revanced_overlay_button_play_all")) list.push(["play-all", "playlist", "Play all"]);
    if (S.get("revanced_overlay_button_always_repeat")) list.push(["repeat", "loop", "Repeat"]);
    if (S.get("revanced_overlay_button_external_downloader")) list.push(["external", "external", "External downloader"]);
    if (S.get("revanced_fullscreen_video_scale_button") &&
        (!S.get("revanced_fullscreen_video_scale_button_fullscreen_only") || state.playerFullscreen))
      list.push(["scale", "aspect", "Video scale"]);
    return list;
  }
  function paintPlayerSettings() {
    if (!playerEl) return;
    playerEl.classList.toggle("hide-seekbar", !!S.get("revanced_hide_seekbar"));
    playerEl.classList.toggle("large-seekbar", !!S.get("revanced_fullscreen_large_seekbar") && !!state.playerFullscreen);
    playerEl.classList.toggle("compact-controls", !!S.get("revanced_enable_compact_controls_overlay"));
    playerEl.classList.toggle("hide-fullscreen-btn", !!S.get("revanced_hide_player_fullscreen_button"));
    playerEl.classList.toggle("hide-prev-next", !!S.get("revanced_hide_player_previous_next_button"));
    playerEl.classList.toggle("hide-collapse-btn", !!S.get("revanced_hide_player_collapse_button"));
    playerEl.classList.toggle("hide-timestamp", !!S.get("revanced_hide_time_stamp"));
    var scaleLabel = S.get("revanced_fullscreen_video_scale") || "Default";
    playerEl.dataset.scale = scaleLabel.indexOf("Stretch") === 0 ? "Stretch"
      : scaleLabel.indexOf("Zoom") === 0 ? "Zoom" : "Default";
    var title = $("#p-title");
    if (title) title.style.display = state.playerFullscreen && S.get("revanced_show_video_title_section") ? "block" : "";
    var overlay = $("#p-overlay");
    if (overlay) {
      var maxBtns = Number(S.get(window.innerWidth > window.innerHeight
        ? "revanced_overlay_buttons_max_landscape" : "revanced_overlay_buttons_max_portrait"));
      overlay.innerHTML = overlayButtons().slice(0, maxBtns > 0 ? maxBtns : 99).map(function (b) {
        var on = (b[0] === "autoplay" && state.autoplay !== false) ||
          (b[0] === "repeat" && state.repeat) ||
          (b[0] === "mute" && videoEl && videoEl.muted) ||
          (b[0] === "loop" && state.loopA != null);
        return '<button data-overlay-act="' + b[0] + '" class="' + (on ? "on" : "") +
          '" aria-label="' + b[2] + '" title="' + b[2] + '">' + icon(b[1], 24) + "</button>";
      }).join("");
    }
    paintMini(); paintSeekExtras(); syncPipNative();
  }
  function speedOptions(shorts) {
    if (!S.get("revanced_enable_custom_playback_speed"))
      return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    return parseRateList(S.get("customSpeeds"));
  }
  function openSpeedSheet(shorts, typeOverride) {
    var typeKey = shorts ? "revanced_shorts_custom_actions_speed_dialog_type"
      : "revanced_overlay_button_speed_dialog_type";
    var type = typeOverride || S.get(typeKey) ||
      S.get("revanced_custom_playback_speed_menu_type") || "Custom (Modern)";
    var cur = shorts ? (state.shortsRate || parseFloat(S.get("revanced_default_playback_speed_shorts")) || 1)
      : (state.rate || 1);
    $("#sheet-wrap").dataset.kind = shorts ? "shorts-speed" : "player-speed";
    var body = $("#sheet-body");
    var opts = speedOptions(shorts);
    if (/slider/i.test(type)) {
      body.innerHTML = "<h3>Playback speed</h3><div class=\"speed-slider\">" +
        '<div class="range-val" id="speed-slider-val">' + cur + 'x</div>' +
        '<input id="speed-slider" type="range" min="0.25" max="3" step="0.05" value="' + cur + '"></div>';
      $("#sheet-wrap").classList.add("on");
      var slider = $("#speed-slider");
      slider.oninput = function () {
        $("#speed-slider-val").textContent = slider.value + "x";
        if (shorts) applyShortsRate(parseFloat(slider.value), true);
        else applyRate(parseFloat(slider.value), { remember: true });
      };
      return;
    }
    if (/grid|modern/i.test(type)) {
      body.innerHTML = "<h3>Playback speed</h3><div class=\"speed-grid\">" + opts.map(function (o) {
        return '<button data-speed-pick="' + o + '" data-shorts="' + (shorts ? 1 : 0) +
          '" class="' + (Math.abs(o - cur) < 0.001 ? "on" : "") + '">' + o + "x</button>";
      }).join("") + "</div>";
    } else {
      body.innerHTML = "<h3>Playback speed</h3>" + opts.map(function (o) {
        return '<button class="flyout-row" data-speed-pick="' + o + '" data-shorts="' + (shorts ? 1 : 0) +
          '"><span class="grow"><span class="t">' + o + 'x</span></span>' +
          (Math.abs(o - cur) < 0.001 ? icon("check", 20) : "") + "</button>";
      }).join("");
    }
    $("#sheet-wrap").classList.add("on");
  }
  function applyShortsRate(rate, remember) {
    rate = Math.min(8, Math.max(0.05, Number(rate) || 1));
    state.shortsRate = rate;
    document.querySelectorAll(".short-video").forEach(function (v) { v.playbackRate = rate; });
    document.querySelectorAll(".short-page audio").forEach(function (a) { a.playbackRate = rate; });
    if (remember && S.get("revanced_remember_playback_speed_shorts_last_selected"))
      S.set("revanced_default_playback_speed_shorts", rate + "x");
    if (!remember || S.get("revanced_remember_playback_speed_shorts_last_selected_toast"))
      toast("Speed: " + rate + "x");
  }
  function watchUrl(id, at) {
    if (S.get("revanced_replace_links_with_shortener"))
      return "https://youtu.be/" + id + (at ? "?t=" + Math.floor(at) : "");
    var url = "https://www.youtube.com/watch?v=" + id;
    if (at) url += "&t=" + Math.floor(at) + "s";
    return S.get("sanitizeLinks") && !at ? url.split("&")[0] : url;
  }
  function overlayAction(act, longPress) {
    var watch = state.watch; if (!watch) return;
    var id = watch.id;
    if (act === "autoplay") { state.autoplay = state.autoplay === false; toast("Autoplay " + (state.autoplay ? "on" : "off")); }
    else if (act === "aspect") {
      var aspectModes = ["Fit", "Stretch", "Crop"];
      var nextAspect = aspectModes[(aspectModes.indexOf(playerEl.dataset.aspect) + 1) % aspectModes.length];
      setAspect(nextAspect, true); S.set("aspectMode", nextAspect);
    }
    else if (act === "reload") {
      var at = videoEl.currentTime, playing = !videoEl.paused;
      if (api.invalidateWatch) api.invalidateWatch(id);
      openWatch(id, { resumeAt: at, wasPlaying: playing, isShort: watch.isShort });
    }
    else if (act === "save") {
      var queue = S.get("revanced_swap_save_and_queue_actions") ? !longPress : longPress;
      if (queue) { state.queue.push(id); toast("Added to queue (" + state.queue.length + ")"); }
      else bridgeAction({ kind: "addToWatchLater", videoId: id }, "Saved to Watch later", "Sign in to save videos");
    }
    else if (act === "speed") {
      if (longPress) applyRate(1, { remember: true });
      else openSpeedSheet(false);
      return;
    }
    else if (act === "copy") copyText(watchUrl(id), "Video URL copied");
    else if (act === "copy-time") copyText(watchUrl(id, videoEl.currentTime), "Timestamp URL copied");
    else if (act === "loop") {
      if (longPress || (state.loopA != null && state.loopB != null)) {
        state.loopA = state.loopB = null; toast("Loop segment cleared");
      } else if (state.loopA == null) {
        state.loopA = videoEl.currentTime; toast("Loop start " + fmtDur(state.loopA));
      } else {
        state.loopB = videoEl.currentTime;
        if (state.loopB < state.loopA) { var t = state.loopA; state.loopA = state.loopB; state.loopB = t; }
        toast("Loop " + fmtDur(state.loopA) + " - " + fmtDur(state.loopB));
      }
    }
    else if (act === "mute") {
      state.mutedBefore = videoEl.muted ? state.mutedBefore : (state.volumeLevel == null ? videoEl.volume : state.volumeLevel);
      applyVolumeLevel(videoEl.muted ? (state.mutedBefore || 1) : 0);
    }
    else if (act === "play-all") {
      var channelId = watch.details.channelId;
      if (!channelId) { toast("No channel for this video"); return; }
      toast("Loading channel videos…");
      (preview ? Promise.resolve({ videos: watch.related }) : api.channel(channelId, null, null))
        .then(function (page) {
          var vids = filterFeed(page.videos || [], "home").filter(function (v) { return v.id !== id; });
          var mode = String(S.get("revanced_overlay_button_play_all_type") || "");
          if (/^Shorts only/.test(mode)) vids = vids.filter(function (v) { return v.isShort; });
          else if (/^Videos only/.test(mode)) vids = vids.filter(function (v) { return !v.isShort; });
          else if (/^Streamed/.test(mode)) vids = vids.filter(function (v) { return v.isLive; });
          else if (/Members only Shorts/.test(mode)) vids = vids.filter(function (v) { return v.isShort; });
          else if (/Members only live/.test(mode)) vids = vids.filter(function (v) { return v.isLive; });
          else if (/Members only videos/.test(mode)) vids = vids.filter(function (v) { return !v.isShort; });
          if (/popular/.test(mode))
            vids.sort(function (a, b) { return (Number(b.viewCount) || 0) - (Number(a.viewCount) || 0); });
          else if (/Ascending/.test(mode)) vids.reverse();
          state.queue = vids.map(function (v) { return v.id; });
          toast(state.queue.length ? "Playing all (" + (state.queue.length + 1) + " videos)" : "No more channel videos");
          paintPlayerSettings();
        }).catch(function () { toast("Could not load channel videos"); });
      return;
    }
    else if (act === "repeat") {
      if (longPress) {
        state.pauseAfterRepeat = !state.pauseAfterRepeat;
        toast("Pause after repeat " + (state.pauseAfterRepeat ? "on" : "off"));
      } else {
        state.repeat = !state.repeat;
        toast("Repeat " + (state.repeat ? "on" : "off"));
      }
    }
    else if (act === "external") {
      if (S.get("revanced_overlay_button_external_downloader_queue_manager")) {
        builtInDownload(id, clampDownloadHeight(parseInt(S.get("downloadQuality"), 10) || 720), false);
        loadDownloads();
      } else openExternalDownload(longPress && extDownloaderPkg("video-long") ? "video-long" : "video", watchUrl(id));
    }
    else if (act === "scale") {
      var modes = ["Default", "Stretch (fill screen)", "Zoom (crop to fill)"];
      var cur = S.get("revanced_fullscreen_video_scale") || "Default";
      var next = modes[(modes.indexOf(cur) + 1) % modes.length];
      S.set("revanced_fullscreen_video_scale", next);
      toast("Video scale: " + next);
    }
    paintPlayerSettings(); showControls();
  }
  function hideEndscreen() {
    clearTimeout(countdownTimer);
    var el = $("#p-endscreen"); if (el) el.hidden = true;
  }
  function nextRelated() {
    var related = filterFeed((state.watch && state.watch.related) || [], "home");
    if (S.get("revanced_disable_auto_switch_mix_playlists"))
      related = related.filter(function (v) {
        return !(v.isMix || /^RD/.test(String(v.playlistId || "")) || /^Mix\b/i.test(String(v.title || "")));
      });
    return related[0] || null;
  }
  function showEndscreen(next) {
    if (!next || S.get("revanced_hide_end_screen_suggested_video") ||
        (state.playerFullscreen && S.get("revanced_hide_autoplay_preview"))) return false;
    var el = $("#p-endscreen"); if (!el) return false;
    var seconds = S.get("revanced_skip_autoplay_countdown") ? 0 : 5;
    el.innerHTML = '<div class="s">Up next</div><div class="t">' + esc(next.title || "") + '</div>' +
      '<div class="row"><button data-endscreen="play">Play' + (seconds ? " (" + seconds + ")" : "") + '</button>' +
      '<button class="ghost" data-endscreen="cancel">Cancel</button></div>';
    el.hidden = false;
    el.querySelector('[data-endscreen="play"]').onclick = function () { hideEndscreen(); openWatch(next.id); };
    el.querySelector('[data-endscreen="cancel"]').onclick = hideEndscreen;
    if (seconds) {
      var tick = function () {
        seconds--;
        if (seconds <= 0) { hideEndscreen(); openWatch(next.id); return; }
        var btn = el.querySelector('[data-endscreen="play"]');
        if (btn) btn.textContent = "Play (" + seconds + ")";
        countdownTimer = setTimeout(tick, 1000);
      };
      countdownTimer = setTimeout(tick, 1000);
    }
    return true;
  }
  function handleEnded() {
    hideEndscreen();
    var exitMode = S.get("revanced_exit_fullscreen") || "Disabled";
    if (state.playerFullscreen && exitMode !== "Disabled") {
      var mode = state.playerFullscreenMode || playerEl.dataset.fullscreenMode || "landscape";
      if (exitMode === "Portrait and landscape" ||
          (exitMode === "Portrait" && mode === "portrait") ||
          (exitMode === "Landscape" && mode === "landscape")) setFullscreen(false);
    }
    if (state.repeat) {
      state.repeat = false;
      seekToTime(state.loopA || 0);
      if (state.pauseAfterRepeat) { playPause(false); state.pauseAfterRepeat = false; }
      else playPause(true);
      paintPlayerSettings(); return;
    }
    if (state.queue.length && (S.get("queueUnlock") || state.autoplay !== false)) {
      openWatch(state.queue.shift()); return;
    }
    if (state.autoplay === false || S.get("playlistAutoplayOff")) return;
    var next = nextRelated();
    if (next && !showEndscreen(next)) openWatch(next.id);
  }
  function openExternalLink(href) {
    href = bypassRedirect(href, S.get("revanced_bypass_url_redirects"));
    var internal = null;
    try {
      var u = new URL(href);
      if (/(^|\.)youtube\.com$/i.test(u.hostname)) {
        if (u.pathname === "/watch" && u.searchParams.get("v")) internal = u.searchParams.get("v");
        var m = u.pathname.match(/^\/(shorts|live)\/([^/?#]+)/);
        if (m) internal = m[2];
      }
      if (u.hostname === "youtu.be") internal = u.pathname.slice(1);
    } catch (e) {}
    if (internal) { openWatch(internal); return; }
    if (S.get("openLinksExternally") && api.openExternal) {
      api.openExternal(href).catch(function () { window.open(href, "_blank"); });
    } else window.open(href, "_blank");
  }
  function feedPlaybackAllowed() {
    var mode = S.get("revanced_playback_in_feeds") || "Always on";
    if (mode === "Off" || preview || !api.preview) return false;
    if (mode === "Wi-Fi only") {
      var n = window.__vertexNative;
      if (n && n.isWifiConnected) return n.isWifiConnected();
      var c = navigator.connection || {};
      return !/cellular|2g|3g/.test(c.type || c.effectiveType || "");
    }
    return true;
  }
  function stopFeedPreview() {
    if (feedPreviewEl) { feedPreviewEl.pause(); feedPreviewEl.remove(); }
    feedPreviewEl = null; feedPreviewId = "";
  }
  function startFeedPreview(card) {
    if (!feedPlaybackAllowed() || state.playerMode === "watch") return;
    var id = card.dataset.video;
    if (!id || id === feedPreviewId || card.dataset.short) return;
    stopFeedPreview();
    feedPreviewId = id;
    api.preview(id).then(function (stream) {
      if (feedPreviewId !== id || !card.isConnected || !stream || !stream.url) return;
      var thumb = card.querySelector(".thumb"); if (!thumb) return;
      var vid = document.createElement("video");
      vid.className = "feed-preview"; vid.muted = true; vid.playsInline = true;
      vid.loop = true; vid.preload = "metadata"; vid.src = stream.url;
      thumb.appendChild(vid); feedPreviewEl = vid;
      vid.play().catch(function () {});
    }).catch(function () {});
  }
  function refreshFeedPlayback() {
    if (!("IntersectionObserver" in window)) return;
    if (!feedObserver) {
      feedObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting && en.intersectionRatio > 0.65) startFeedPreview(en.target);
          else if (en.target.dataset.video === feedPreviewId) stopFeedPreview();
        });
      }, { threshold: [0.65] });
    }
    document.querySelectorAll(".card[data-video]").forEach(function (card) {
      if (!card.dataset.feedObserved) { card.dataset.feedObserved = "1"; feedObserver.observe(card); }
    });
    if (!feedPlaybackAllowed()) stopFeedPreview();
  }
  function openShortComments(id) {
    if (S.get("revanced_hide_shorts_comments_panel")) {
      toast("Shorts comments panel is hidden in Vertex Settings"); return;
    }
    if (!S.get("shortsNewCommentPanel")) { openWatch(id, { isShort: true }); return; }
    state.comments = []; state.commentsTitle = "Comments";
    openCommentsPanel("");
    if (preview || !api.watch) return;
    api.watch(id, shortsQualityCap(), false).then(function (data) {
      state.commentsContinuation = data.commentsContinuation || null;
      if (data.comments && Array.isArray(data.comments.comments)) {
        state.comments = data.comments.comments;
        openCommentsPanel("");
      } else if (data.commentsContinuation && api.comments) {
        return api.comments(data.commentsContinuation, "top").then(function (page) {
          state.comments = page.comments || [];
          state.commentsCarousel = page.carousel || [];
          openCommentsPanel("");
        });
      }
    }).catch(function () {});
  }
  function shortsCustomAction(act, id, page) {
    var vid = page && page.querySelector("video");
    var at = vid ? vid.currentTime : 0;
    if (act === "copy") copyText("https://www.youtube.com/shorts/" + id, "Video URL copied");
    else if (act === "copy-time") copyText(watchUrl(id, at), "Timestamp URL copied");
    else if (act === "external") openExternalDownload("video", watchUrl(id));
    else if (act === "open") openWatch(id, { isShort: true });
    else if (act === "speed") openSpeedSheet(true);
    else if (act === "autoplay") {
      S.set("revanced_shorts_autoplay", !S.get("revanced_shorts_autoplay"));
      toast("Autoplay Shorts " + (S.get("revanced_shorts_autoplay") ? "on" : "off"));
      if (vid) { if (S.get("revanced_shorts_autoplay")) vid.play().catch(function () {}); else vid.pause(); }
    } else if (act === "quality") openShortQuality(id, page);
    else if (act === "save") bridgeAction({ kind: "addToWatchLater", videoId: id }, "Saved to Watch later", "Sign in to save videos");
    else if (act === "subscribe") {
      var channelId = page && page.dataset.channelId;
      if (channelId) bridgeAction({ kind: "subscribe", channelId: channelId }, "Subscribed", "Sign in to subscribe");
      else toast("Channel unavailable for this Short");
    }
  }
  function openShortQuality(id, page) {
    var body = $("#sheet-body");
    body.innerHTML = "<h3>Quality</h3><div class=\"card-sub\" style=\"padding:4px 16px\">Loading…</div>";
    $("#sheet-wrap").classList.add("on");
    var fetchStreams = shortsStreamCache[id] || (preview || !api.watch
      ? Promise.resolve([]) : api.watch(id, 2160, false).then(function (d) { return d.streams || []; }));
    Promise.resolve(fetchStreams).then(function (streams) {
      var heights = streamHeights(streams);
      var advanced = S.get("revanced_advanced_video_quality_menu_type");
      var rows = advanced ? heights.map(function (h) { return [h + "p", h + "p"]; })
        : [["Auto", "Auto · recommended"], [(heights[0] || 1080) + "p", "Higher picture quality"], ["360p", "Data saver"]];
      body.innerHTML = "<h3>Quality</h3>" + rows.map(function (r) {
        return '<button class="flyout-row" data-short-quality="' + r[0] + '" data-video="' + esc(id) +
          '"><span class="grow"><span class="t">' + r[1] + "</span></span></button>";
      }).join("");
    }).catch(function () { body.innerHTML = "<h3>Quality</h3><div class=\"card-sub\" style=\"padding:4px 16px\">No qualities came back.</div>"; });
  }
  function openShortsMore(id, page) {
    var rows = [];
    if (S.get("revanced_enable_shorts_custom_actions_flyout_menu")) {
      if (S.get("revanced_shorts_custom_actions_copy_video_url")) rows.push(["copy", "Copy video URL"]);
      if (S.get("revanced_shorts_custom_actions_copy_video_url_timestamp")) rows.push(["copy-time", "Copy timestamp URL"]);
      if (S.get("revanced_shorts_custom_actions_external_downloader")) rows.push(["external", "External downloader"]);
      if (S.get("revanced_shorts_custom_actions_open_video")) rows.push(["open", "Open video"]);
      if (S.get("revanced_shorts_custom_actions_speed_dialog")) rows.push(["speed", "Playback speed"]);
      if (S.get("revanced_shorts_custom_actions_repeat_state")) rows.push(["autoplay", "Autoplay Shorts"]);
    }
    rows.push(["quality", "Quality"]);
    var body = $("#sheet-body");
    body.innerHTML = "<h3>Short options</h3>" + rows.map(function (r) {
      return '<button class="list-row" data-short-custom="' + r[0] + '" data-video="' + esc(id) +
        '"><span class="grow"><span class="t">' + r[1] + "</span></span></button>";
    }).join("");
    $("#sheet-wrap").classList.add("on");
  }
  function applyStartPage() {
    var page = S.get("homepage") || "Default";
    if (page === "Default") { showTab("home"); return; }
    if (!S.get("revanced_change_start_page_type")) {
      try {
        if (localStorage.getItem("vertex.start-page-consumed.v1") === page) { showTab("home"); return; }
        localStorage.setItem("vertex.start-page-consumed.v1", page);
      } catch (e) {}
    }
    state.startPageConsumed = true;
    var tabs = { "All subscriptions": "subs", "Browse channels": "subs",
      Notifications: "notifications", Shorts: "shorts", Subscriptions: "subs", Library: "you" };
    if (tabs[page]) { showTab(tabs[page]); return; }
    var libs = { History: "history", "Liked videos": "liked", Playlists: "playlists", "Watch later": "watchLater" };
    if (libs[page]) { showTab("you"); openLibrary(libs[page]); return; }
    if (page === "Search") { showTab("home"); openOverlay("search"); return; }
    if (page === "Your clips") { showTab("you"); toast("Your clips are not in this feed yet"); return; }
    showTab("home"); openOverlay("search");
    var q = page.replace(" / Learning", "").replace(" & Beauty", "");
    $("#search-input").value = q; runSearch(q);
  }
  function wireTopGlobal() {
    var pressTimer = 0, pressTarget = null, longPressedAt = 0;
    document.addEventListener("pointerdown", function (e) {
      var overlayBtn = e.target.closest("[data-overlay-act]");
      var card = e.target.closest("[data-video]");
      var comment = e.target.closest(".comment");
      var title = e.target.closest(".watch-title");
      pressTarget = overlayBtn || card || comment || title;
      if (!pressTarget) return;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () {
        longPressedAt = Date.now();
        if (overlayBtn) overlayAction(overlayBtn.dataset.overlayAct, true);
        else if (card && S.get("revanced_feed_long_press_menu")) openSheet("video-menu", card.dataset.video);
        else if (comment && S.get("revanced_copy_comments")) {
          var text = comment.querySelector(".txt");
          copyText(text ? text.textContent : "", "Comment copied");
        } else if (title && S.get("copyTitle")) copyText(title.textContent, "Title copied");
      }, 550);
    }, true);
    ["pointerup", "pointercancel", "pointermove"].forEach(function (name) {
      document.addEventListener(name, function () { clearTimeout(pressTimer); }, true);
    });
    document.addEventListener("click", function (e) {
      if (Date.now() - longPressedAt < 350) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    var navStart = null;
    document.addEventListener("touchstart", function (e) {
      var t = e.changedTouches[0];
      navStart = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    document.addEventListener("touchend", function (e) {
      if (!navStart || !S.get("revanced_swipe_navigation")) return;
      if (state.overlay || state.playerMode === "watch" || state.tab === "shorts") return;
      if (e.target.closest(".chips,.shorts-grid,.cx-continue-row,.actions,.comment-carousel")) return;
      var t = e.changedTouches[0], dx = t.clientX - navStart.x, dy = t.clientY - navStart.y;
      navStart = null;
      if (Math.abs(dx) < 70 || Math.abs(dy) > 60) return;
      var visible = Array.prototype.slice.call(document.querySelectorAll("#nav .nav-btn[data-tab]"))
        .filter(function (b) { return b.style.display !== "none"; })
        .map(function (b) { return b.dataset.tab; });
      var idx = visible.indexOf(state.tab);
      var next = visible[idx + (dx < 0 ? 1 : -1)];
      if (next) showTab(next);
    }, { passive: true });
    document.addEventListener("scroll", function (e) {
      var sc = e.target && e.target.classList &&
        e.target.classList.contains("screen") ? e.target : null;
      if (!sc || !sc.classList.contains("on")) return;
      var y = sc.scrollTop || 0;
      var autoHide = !S.get("revanced_disable_auto_hide_navigation_bar") &&
        !S.get("revanced_hide_navigation_bar") && state.tab !== "shorts";
      var wasAutoHidden = document.body.classList.contains("nav-autohide") &&
        !document.body.classList.contains("nav-show");
      document.body.classList.toggle("nav-autohide", autoHide && y > 140 && y > lastScrollY + 8);
      document.body.classList.toggle("nav-show", !autoHide || y < lastScrollY);
      lastScrollY = y;
      var isAutoHidden = document.body.classList.contains("nav-autohide") &&
        !document.body.classList.contains("nav-show");
      if (isAutoHidden !== wasAutoHidden) reportNativeNav();
    }, { passive: true });
    document.addEventListener("visibilitychange", function () {
      if (state.tab !== "shorts" || !activeShortEl) return;
      var vid = activeShortEl.querySelector("video");
      var aud = activeShortEl.querySelector("audio");
      if (!vid) return;
      if (document.hidden) {
        if (S.get("revanced_disable_shorts_background_playback") ||
            !S.get("revanced_shorts_autoplay_background")) { vid.pause(); if (aud) aud.pause(); }
      } else if (S.get("revanced_shorts_autoplay")) vid.play().catch(function () {});
    });
    if ("MutationObserver" in window) {
      new MutationObserver(function () { refreshFeedPlayback(); })
        .observe(document.body, { childList: true, subtree: true });
    }
  }
  function wirePlayer() {
    playerEl = $("#player"); videoEl = $("#video"); audioEl = $("#audio-track");
    ensureCaptionOverlay();
    setAspect(S.get("aspectMode") || "Fit", false);
    paintPlayerSettings();

    videoEl.addEventListener("timeupdate", function () {
      var d = videoEl.duration || 0, t = videoEl.currentTime || 0;
      var pct = d ? t / d * 100 : 0;
      $("#seek-fill").style.width = pct + "%";
      $("#mini-fill").style.width = pct + "%";
      var known = state.watch && Number(state.watch.details.durationSecs) || 0;
      var extra = "";
      if (S.get("revanced_append_time_stamp_information")) {
        var bits = [];
        if (S.get("revanced_append_time_stamp_information_type")) {
          if (state.watch && state.watch.currentStream) bits.push(streamLabel(state.watch.currentStream));
        } else if (state.rate && state.rate !== 1) bits.push(state.rate + "x");
        var chapter = !S.get("revanced_disable_seekbar_chapters") ? chapterAt(t) : null;
        if (chapter && chapter.title) bits.push(chapter.title);
        if (bits.length) extra = " · " + bits.join(" · ");
      }
      var shownDur = d || known;
      if (S.get("sb_video_length_without_segments") && shownDur) {
        var cut = 0;
        sbSegments().forEach(function (seg) {
          if (sbActionFor(seg.category, function (k) { return S.get(k); }) !== "Disable")
            cut += Math.max(0, Number(seg.end) - Number(seg.start));
        });
        shownDur = Math.max(0, shownDur - cut);
      }
      $("#p-time").textContent = (state.timeRemaining && shownDur
        ? "-" + fmtDur(Math.max(0, shownDur - t)) : fmtDur(t)) +
        " / " + fmtDur(shownDur) + extra;
      if (state.watch && state.watch.captionsOn) renderCues();
      if (audioEl.src && Math.abs(audioEl.currentTime - t) > 0.35) audioEl.currentTime = t;
      if (state.loopA != null && state.loopB != null && t >= state.loopB) seekToTime(state.loopA);
      if (state.watch && state.watch.details.isLive &&
          S.get("revanced_remember_livestream_position")) {
        try { localStorage.setItem("vertex.live-pos." + state.watch.id, String(t)); } catch (e) {}
      }
      if (state.playerMode === "mini") saveMiniResume();
      sbTick(t);
      silenceTick();
    });
    var pTime = $("#p-time");
    if (pTime) pTime.addEventListener("click", function (e) {
      e.stopPropagation();
      if (!S.get("revanced_replace_time_stamp_action")) {
        state.timeRemaining = !state.timeRemaining;
        return;
      }
      if (S.get("revanced_append_time_stamp_information_type"))
        openSheet("player-quality");
      else openSpeedSheet(false,
        S.get("revanced_append_time_stamp_information_playback_speed_menu_type"));
    });
    videoEl.addEventListener("play", function () { paintPlayState(); paintPlayerSettings(); });
    videoEl.addEventListener("pause", function () { paintPlayState(); saveMiniResume(); });
    videoEl.addEventListener("waiting", function () { playerEl.classList.add("buffering"); });
    videoEl.addEventListener("playing", function () { playerEl.classList.remove("buffering"); });
    videoEl.addEventListener("ended", handleEnded);
    document.addEventListener("visibilitychange", function () {
      if (document.hidden && state.watch) {
        saveMiniResume();
        var lockMode = S.get("revanced_auto_pause_on_screen_lock");
        var wireless = !!(window.__vertexNative &&
          window.__vertexNative.isWirelessAudioConnected &&
          window.__vertexNative.isWirelessAudioConnected());
        if (lockMode === "Always pause when locked" ||
            (lockMode === "Pause unless wireless audio is connected" && !wireless)) {
          playPause(false);
        } else if (S.get("backgroundPlayback")) {
          native("backgroundPlayback",
            { playing: !videoEl.paused, videoId: state.watch.id, title: state.watch.details.title },
            "vertex-background");
        } else playPause(false);
      }
    });

    var lastTap = 0, lastTapX = 0, gesture = null, holdTimer = 0, holding = false;
    var pointers = {};
    function swipeActionFor(g, rect) {
      var verticalArea = Math.min(50, Math.max(0, Number(S.get("revanced_swipe_vertical_zone")) || 20)) / 100;
      var horizontalArea = Math.min(50, Math.max(0, Number(S.get("revanced_swipe_horizontal_zone")) || 20)) / 100;
      var relX = (g.x - rect.left) / rect.width, relY = (g.y - rect.top) / rect.height;
      if (Math.abs(g.dy) >= Math.abs(g.dx)) {
        if (relX <= verticalArea) return S.get("revanced_swipe_left_zone");
        if (relX >= 1 - verticalArea) return S.get("revanced_swipe_right_zone");
        return "Off";
      }
      if (relY <= horizontalArea) return S.get("revanced_swipe_top_zone");
      if (relY >= 1 - horizontalArea) return S.get("revanced_swipe_bottom_zone");
      return "Off";
    }
    function applySwipe(g, rect) {
      var action = swipeActionFor(g, rect);
      if (!action || action === "Off") return false;
      var distKey = { Brightness: "revanced_swipe_brightness_distance",
        Volume: "revanced_swipe_volume_distance", Speed: "revanced_swipe_speed_distance",
        Seek: "revanced_swipe_seek_distance" }[action];
      var distance = Math.max(20, Number(S.get(distKey)) || 100);
      var vertical = Math.abs(g.dy) >= Math.abs(g.dx);
      var delta = (vertical ? g.dy : g.dx) / distance;
      if (action === "Brightness" && S.get("swipeBrightness")) {
        var rawB = g.bright + delta;
        if (rawB <= 0.1 && S.get("revanced_swipe_lowest_value_enable_auto_brightness")) {
          playerEl.dataset.brightness = 1;
          videoEl.style.filter = "";
          native("setBrightness", -1, "vertex-brightness");
          if (S.get("swipeOverlay"))
            hud("sun", "Auto", 0, "revanced_swipe_overlay_progress_brightness_color");
        } else {
          var b = Math.min(1, Math.max(0.1, rawB));
          playerEl.dataset.brightness = b;
          videoEl.style.filter = "brightness(" + b + ")";
          native("setBrightness", b, "vertex-brightness");
          if (S.get("swipeOverlay"))
            hud("sun", Math.round(b * 100) + "%", b,
              "revanced_swipe_overlay_progress_brightness_color");
        }
      } else if (action === "Volume" && S.get("swipeVolume")) {
        var sens = Math.max(1, Number(S.get("revanced_swipe_volumes_sensitivity")) || 1);
        var v = applyVolumeLevel(g.vol + delta * sens);
        if (S.get("swipeOverlay"))
          hud("volume", Math.round(v * 100) + "%", Math.min(1, v),
            "revanced_swipe_overlay_progress_volume_color");
      } else if (action === "Speed") {
        var rate = applyRate(g.rate + delta, { remember: true });
        hud("clock", rate.toFixed(2).replace(/0$/, "") + "x", rate / 3,
          "revanced_swipe_overlay_progress_speed_color");
      } else if (action === "Seek") {
        var target = g.at + delta * 30;
        seekToTime(target);
        hud("next", fmtDur(Math.max(0, target)),
          videoEl.duration ? target / videoEl.duration : null,
          "revanced_swipe_overlay_progress_seek_color");
      } else return false;
      return true;
    }
    playerEl.addEventListener("pointerdown", function (e) {
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (state.playerMode === "mini") {
        if (e.target.closest("button")) return;
        var type = S.get("revanced_miniplayer_type") || "Default";
        if (type === "Default" && S.get("revanced_miniplayer_drag_and_drop")) {
          var r = playerEl.getBoundingClientRect();
          miniDrag = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
        }
        return;
      }
      if (state.playerMode !== "watch" || e.target.closest("button,.seek-wrap,.p-endscreen")) return;
      gesture = { x: e.clientX, y: e.clientY, dx: 0, dy: 0, t: Date.now(),
        vol: state.volumeLevel == null ? videoEl.volume : state.volumeLevel,
        bright: Number(playerEl.dataset.brightness || 1),
        rate: state.rate || 1, at: videoEl.currentTime, moved: false,
        pressed: !S.get("revanced_swipe_press_to_engage") };
      clearTimeout(holdTimer);
      holdTimer = setTimeout(function () {
        if (!gesture || gesture.moved) return;
        gesture.pressed = true;
        if (S.get("pressToSwipe") && !videoEl.paused) {
          holding = true;
          state.rateBeforeHold = state.rate || 1;
          var holdRate = Number(S.get("revanced_speed_overlay_value")) || 2;
          applyRate(holdRate);
          if (!S.get("revanced_disable_speed_overlay")) hud("next", holdRate + "x>>");
        }
      }, S.get("revanced_swipe_press_to_engage") ? 350 : 500);
    });
    playerEl.addEventListener("pointermove", function (e) {
      if (pointers[e.pointerId]) pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var pts = Object.values(pointers);
      if (pts.length === 2 && state.playerMode === "watch" &&
          !S.get("revanced_disable_fullscreen_zoom_gesture")) {
        var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (state.pinchDist) {
          var zoom = Math.min(3, Math.max(1, (state.videoZoom || 1) * dist / state.pinchDist));
          state.videoZoom = zoom;
          videoEl.style.transform = "scale(" + zoom + ")";
          if (!S.get("revanced_hide_zoom_overlay")) hud("aspect", Math.round(zoom * 100) + "%");
        }
        state.pinchDist = dist;
        gesture = null; clearTimeout(holdTimer);
        return;
      }
      if (miniDrag && state.playerMode === "mini") {
        var mdx = e.clientX - miniDrag.x, mdy = e.clientY - miniDrag.y;
        if (Math.abs(mdx) + Math.abs(mdy) > 6) miniDrag.moved = true;
        if (!miniDrag.moved) return;
        if (S.get("revanced_miniplayer_horizontal_drag") &&
            Math.abs(mdx) > 90 && Math.abs(mdy) < 50) {
          if (S.get("revanced_miniplayer_disable_horizontal_drag_playback")) playPause(false);
          if (Math.abs(mdx) > 150) { miniDrag = null; closePlayer(); return; }
        }
        state.miniPos = {
          x: Math.min(window.innerWidth - 80, Math.max(0, miniDrag.left + mdx)),
          y: Math.min(window.innerHeight - 80, Math.max(0, miniDrag.top + mdy))
        };
        paintMini();
        return;
      }
      if (!gesture || state.playerMode !== "watch") return;
      gesture.dx = e.clientX - gesture.x;
      gesture.dy = gesture.y - e.clientY;
      var threshold = Number(S.get("swipeThreshold")) || 12;
      if (S.get("revanced_fix_swipe_tap_and_hold_speed") &&
          Math.max(Math.abs(gesture.dx), Math.abs(gesture.dy)) > 4 && !holding)
        clearTimeout(holdTimer);
      if (Math.max(Math.abs(gesture.dx), Math.abs(gesture.dy)) < threshold) return;
      if (Date.now() - gesture.t < (Number(S.get("revanced_swipe_delay")) || 0)) return;
      if (!gesture.pressed) return;
      gesture.moved = true; clearTimeout(holdTimer);
      if (holding) {
        holding = false;
        applyRate(state.rateBeforeHold || defaultRateForWatch());
      }
      applySwipe(gesture, playerEl.getBoundingClientRect());
    });
    function endPointer(e) {
      delete pointers[e.pointerId];
      if (Object.keys(pointers).length < 2) state.pinchDist = 0;
      clearTimeout(holdTimer);
      if (holding) {
        holding = false;
        applyRate(state.rateBeforeHold || defaultRateForWatch());
        gesture = null; return;
      }
      if (miniDrag) {
        var wasMoved = miniDrag.moved; miniDrag = null;
        if (wasMoved) {
          if (!S.get("revanced_miniplayer_disable_horizontal_reposition") && state.miniPos) {
            var r = playerEl.getBoundingClientRect();
            state.miniPos.x = state.miniPos.x + r.width / 2 < window.innerWidth / 2
              ? 12 : window.innerWidth - r.width - 12;
            paintMini();
          }
          return;
        }
      }
      if (state.playerMode !== "watch" || e.target.closest("button,.seek-wrap,.p-endscreen")) { gesture = null; return; }
      var wasGesture = gesture && gesture.moved;
      var dy = gesture ? gesture.dy : 0;
      gesture = null;
      if (wasGesture) {
        if (!state.playerFullscreen && dy > 90 &&
            !S.get("revanced_disable_swipe_to_enter_fullscreen_mode_in_the_player"))
          setFullscreen(true, S.get("revanced_disable_landscape_mode") ? "portrait" : "landscape");
        else if (state.playerFullscreen && dy < -90 &&
            !S.get("revanced_disable_swipe_to_exit_fullscreen_mode"))
          setFullscreen(false);
        return;
      }
      toggleControls();
    }
    playerEl.addEventListener("pointerup", endPointer);
    playerEl.addEventListener("pointercancel", endPointer);

    var seekDrag = false;
    function seekRatio(e) {
      var rect = $("#seek-wrap").getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    }
    function seekFromEvent(e, commit) {
      var ratio = seekRatio(e);
      paintSeekPreview(ratio);
      if (!commit) return;
      if (state.watch && state.watch.details.isLive && !S.get("revanced_livestream_dvr")) {
        toast("Livestream DVR is off");
        return;
      }
      if (videoEl.duration) seekToTime(ratio * videoEl.duration);
      showControls();
    }
    $("#seek-wrap").addEventListener("pointerdown", function (e) {
      seekDrag = true;
      this.setPointerCapture && this.setPointerCapture(e.pointerId);
      seekFromEvent(e, !!S.get("seekbarTapSeek"));
    });
    $("#seek-wrap").addEventListener("pointermove", function (e) {
      if (seekDrag) seekFromEvent(e, false);
    });
    $("#seek-wrap").addEventListener("pointerup", function (e) {
      if (seekDrag) seekFromEvent(e, true);
      seekDrag = false;
      setTimeout(function () { var p = $("#seek-preview"); if (p) p.hidden = true; }, 500);
    });
    $("#p-play").onclick = function () { playPause(); showControls(); };
    $("#p-back").onclick = function () { minimizePlayer(); };
    $("#p-prev").onclick = function () {
      if (S.get("queueUnlock") && state.playHistory.length > 1) {
        state.playHistory.pop();
        openWatch(state.playHistory[state.playHistory.length - 1]);
      } else seekToTime(0);
      showControls();
    };
    $("#p-next").onclick = function () {
      if (state.queue.length) openWatch(state.queue.shift());
      else { var next = nextRelated(); if (next) openWatch(next.id); }
      showControls();
    };
    $("#p-settings").onclick = function () { openSheet("player-settings"); showControls(); };
    $("#p-full").onclick = function () {
      setFullscreen(!state.playerFullscreen,
        S.get("revanced_disable_landscape_mode") ? "portrait" : "landscape");
    };
    $("#mini-play").onclick = function (e) { e.stopPropagation(); playPause(); };
    $("#mini-close").onclick = function (e) { e.stopPropagation(); closePlayer(); };
    $("#mini-copy").onclick = function () { setPlayerMode("watch"); };
    playerEl.querySelector(".vid-wrap").addEventListener("click", function (e) {
      if (e.target.closest("button,.p-controls")) return;
      if (state.playerMode === "mini" && !miniDrag) setPlayerMode("watch");
    });
    var watchBody = $("#watch-body");
    var belowStart = null;
    watchBody.addEventListener("touchstart", function (e) {
      belowStart = { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
    }, { passive: true });
    watchBody.addEventListener("touchend", function (e) {
      if (!belowStart || state.playerMode !== "watch" || state.playerFullscreen) return;
      var dy = e.changedTouches[0].clientY - belowStart.y;
      belowStart = null;
      if (dy > 90 && !S.get("revanced_disable_swipe_to_enter_fullscreen_mode_below_the_player"))
        setFullscreen(true, S.get("revanced_disable_landscape_mode") ? "portrait" : "landscape");
    }, { passive: true });
  }
  function minimizePlayer() {
    // Back / collapse chevron: miniplayer over the previous
    // page, always (no PiP/mini option in the player).
    if (state.playerMode === "watch") {
      if (state.playerFullscreen) setFullscreen(false);
      setPlayerMode("mini"); paintMini(); saveMiniResume();
    }
  }

  /* ---------------- back handling ---------------- */
  var lastBackAt = 0;
  function handleBack() {
    if ($("#dialog-wrap").classList.contains("on")) { $("#dialog-wrap").classList.remove("on"); return true; }
    if ($("#sheet-wrap").classList.contains("on")) { closeSheet(); return true; }
    if (state.overlay === "category") { openOverlay("vertex"); return true; }
    if (state.overlay === "vertex") { openOverlay("settings"); return true; }
    if (state.overlay) { closeOverlay(); return true; }
    if (state.playerFullscreen) { setFullscreen(false); return true; }
    if (state.playerMode === "watch") { minimizePlayer(); return true; }
    if (!S.get("revanced_back_button_always_exits_feed") &&
        activeScroller() && activeScroller().scrollTop > 300) {
      scrollTop0(true); return true;
    }
    if (state.tab !== "home") { showTab("home"); return true; }
    // Root: double-back to exit, English toast (standing rule).
    var now = Date.now(), timeout = Number(S.get("doubleBackExitMs")) || 2000;
    if (now - lastBackAt < timeout) {
      lastBackAt = 0;
      if (!native("exit", null, "vertex-exit")) toast("Exit (native shell handles this)");
      return true;
    }
    lastBackAt = now;
    toast("Press back again to exit");
    return true;
  }
  window.__vertexMobileBack = handleBack;
  window.__vertexNativeBack = function () { return handleBack() ? "handled" : "exit"; };
  window.__vertexPipToggle = function () { playPause(); };
  window.__vertexPipClose = function () { closePlayer(); };
  window.__vertexPipMode = function () { paintPlayState(); };
  window.__vertexMediaAction = function (a) {
    if (a === "play") playPause(true); else if (a === "pause") playPause(false);
    else if (a === "next") { var nx = state.watch && state.watch.related && state.watch.related[0]; if (nx) openWatch(nx.id); }
    else if (a === "previous") { videoEl.currentTime = 0; }
  };
  // Kotlin -> JS: merged cookie after Google sign-in. Every
  // outcome is recorded (names only, never values) and failures
  // get a dialog, so the exact stage that broke is visible.
  window.__vertexSignInCookie = function (cookie) {
    if (!cookie) {
      recordDiag("cancelled", "Sign-in page closed before YouTube cookies were handed over.");
      toast("Sign-in cancelled");
      loadYou();
      return;
    }
    var facts = cookieFacts(cookie);
    if (!api.loginCookie) {
      signInFailed("App bridge unavailable (yt_login_cookie missing).", facts);
      return;
    }
    recordDiag("cookie received", "Handing the session to the backend for verification.", facts);
    toast("Finishing sign-in…");
    api.loginCookie(cookie).then(function (st) {
      if (!(st && st.signedIn)) {
        signInFailed("Backend did not save a session.", facts);
        return;
      }
      // Saved is not signed in: confirm YouTube returns an
      // identity for this session before claiming success.
      var verify = api.account ? api.account({ force: true }) : Promise.resolve(null);
      return verify.then(function (acc) {
        if (hasIdentity(acc)) {
          acc.signedIn = true; state.account = acc;
          try { localStorage.setItem("vertex.account-cache.v1", JSON.stringify(acc)); } catch (e) {}
          renderYou(acc); // instant paint; loadYou refreshes behind
          recordDiag("signed in", "Signed in as " + (acc.name || acc.handle || acc.email || "your account") + ".", facts);
          toast("Signed in");
        } else {
          recordDiag("failed", "Session saved but YouTube returned no account for it. Sign in again; if it repeats, send the diagnostics.", facts);
          showMessageDialog("Sign-in did not complete",
            "Google sign-in finished and the session was saved, but YouTube returned no account for it. " +
            "Try sign-in again. Details: You > Sign-in diagnostics.");
        }
        subsLoaded = false; state.library = null; loadYou(); loadHome(true);
      }).catch(function (e) {
        recordDiag("failed", "Session saved but the account check failed: " + String(e && e.message || e), facts);
        showMessageDialog("Sign-in check failed",
          "The session was saved, but checking the account failed: " + String(e && e.message || e) +
          "\n\nDetails: You > Sign-in diagnostics.");
        subsLoaded = false; state.library = null; loadYou(); loadHome(true);
      });
    }).catch(function (e) { signInFailed(String(e && e.message || e), facts); });
  };
  // Kotlin -> JS: sign-in overlay gave up (timeout / stuck page /
  // delivery failure) with a human-readable reason.
  window.__vertexSignInError = function (reason) {
    signInFailed(String(reason || "Sign-in did not finish."));
  };
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") handleBack();
  });

  /* ---------------- global click routing ---------------- */
  function wireGlobal() {
    var toastEl = $("#toast");
    if (toastEl) toastEl.addEventListener("click", function () {
      if (sbUndoAt != null && state.watch) {
        videoEl.currentTime = sbUndoAt;
        if (audioEl.src) audioEl.currentTime = sbUndoAt;
        sbUndoAt = null;
        toastEl.classList.remove("go");
      }
    });
    document.addEventListener("click", function (e) {
      var navAction = e.target.closest("[data-nav-action]");
      if (navAction) {
        if (navAction.dataset.navAction === "search") { openOverlay("search"); setTimeout(function () { $("#search-input").focus(); }, 60); }
        else if (navAction.dataset.navAction === "watch-later") openLibrary("watchLater");
        else toast("Creating needs the native shell");
        return;
      }
      var histBtn = e.target.closest("[data-search-history]");
      if (histBtn) {
        var vs = $("#vertex-search");
        if (vs) vs.value = histBtn.dataset.searchHistory;
        renderSettingSearch(histBtn.dataset.searchHistory);
        return;
      }
      var nav = e.target.closest(".nav-btn");
      if (nav && nav.dataset.tab) { closeOverlay(); if (state.playerMode === "watch") minimizePlayer(); showTab(nav.dataset.tab); return; }
      var chanEl = e.target.closest("[data-channel-id],[data-channel]");
      if (chanEl && (chanEl.dataset.channelId || chanEl.dataset.channel) &&
          !chanEl.classList.contains("short-page")) {
        var cid = chanEl.dataset.channelId || chanEl.dataset.channel;
        var liveCard = chanEl.closest("[data-video]");
        if (!S.get("revanced_open_channel_of_live_avatar") && chanEl.dataset.live === "1" && liveCard)
          openWatch(liveCard.dataset.video);
        else openChannel(cid);
        return;
      }
      var chip = e.target.closest("[data-chip]");
      if (chip) {
        state.chipIndex = Number(chip.dataset.chip);
        document.querySelectorAll("#home-chips .chip").forEach(function (c, i) {
          c.classList.toggle("on", i === state.chipIndex);
        });
        if (chip.dataset.params && !preview) {
          $("#home-feed").innerHTML = skeleton(2);
          api.homeContinue(chip.dataset.params).then(function (page) { renderHomePage(page, false); })
            .catch(function () { loadHome(); });
        } else if (state.chipIndex === 0) loadHome();
        return;
      }
      var menu = e.target.closest("[data-menu]");
      if (menu) { e.stopPropagation(); openSheet("video-menu", menu.dataset.menu); return; }
      var dlQ = e.target.closest("[data-dl-quality]");
      if (dlQ) {
        closeSheet();
        if (dlQ.dataset.dlQuality === "audio")
          builtInDownload(dlQ.dataset.video, null, true);
        else builtInDownload(dlQ.dataset.video,
          parseInt(dlQ.dataset.dlQuality, 10) || 720, false);
        return;
      }
      var menuAct = e.target.closest("[data-menu-act]");
      if (menuAct) {
        closeSheet();
        var vid = menuAct.dataset.video;
        if (menuAct.dataset.menuAct === "save") bridgeAction({ kind: "addToWatchLater", videoId: vid }, "Saved to Watch later");
        if (menuAct.dataset.menuAct === "download") startDownload(vid, {});
        if (menuAct.dataset.menuAct === "share") {
          var url = "https://www.youtube.com/watch?v=" + vid;
          if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast("Link copied"); });
        }
        if (menuAct.dataset.menuAct === "queue") {
          state.queue.push(vid);
          toast("Added to queue (" + state.queue.length + ")");
        }
        if (menuAct.dataset.menuAct === "copy-title") {
          var titled = document.querySelector('[data-video="' + vid + '"]');
          copyText(titled ? titled.dataset.title || "" : "", "Title copied");
        }
        if (menuAct.dataset.menuAct === "hide") {
          var card = document.querySelector('.card[data-video="' + vid + '"]');
          if (card) card.remove();
          toast("Video hidden");
        }
        return;
      }
      if (e.target.closest("[data-create]")) { closeSheet(); toast("Creating needs the native shell"); return; }
      var selVal = e.target.closest("[data-select-val]");
      if (selVal) {
        var key = $("#dialog-body").dataset.selectKey;
        var val = selVal.dataset.selectVal;
        S.set(key, val); $("#dialog-wrap").classList.remove("on"); closeSheet(); onSettingChanged(key);
        if (state.overlay === "category" && state.category) renderCategory(state.category);
        if (state.overlay === "vertex") renderSettingSearch($("#vertex-search").value);
        return;
      }
      if (e.target.closest("[data-update-now]")) { startUpdateDownload(); return; }
      if (e.target.closest("[data-dialog-cancel]") || e.target.id === "dialog-wrap") { $("#dialog-wrap").classList.remove("on"); return; }
      var iconPick = e.target.closest("[data-iconpicker]");
      if (iconPick) { openIconPicker(); return; }
      var capPick = e.target.closest("[data-caption-pick]");
      if (capPick) {
        selectCaptions(parseInt(capPick.dataset.captionPick, 10));
        openSheet("player-settings");
        return;
      }
      var ppick = e.target.closest("[data-player-pick]");
      if (ppick) {
        if (ppick.dataset.playerPick === "quality") switchQuality(ppick.dataset.val);
        else { applyRate(parseFloat(ppick.dataset.val) || 1, { remember: true }); toast("Speed: " + ppick.dataset.val); }
        openSheet("player-settings");
        return;
      }
      var pset = e.target.closest("[data-player-set]");
      if (pset) {
        var act2 = pset.dataset.playerSet;
        if (act2 === "quality") { openSheet("player-quality"); return; }
        if (act2 === "speed") { openSheet("player-speed"); return; }
        if (act2 === "captions") { openSheet("player-captions"); return; }
        closeSheet();
        if (act2 === "aspect") {
          var modes = ["Fit", "Stretch", "Crop"];
          var nxt = modes[(modes.indexOf(playerEl.dataset.aspect) + 1) % modes.length];
          setAspect(nxt, true); S.set("aspectMode", nxt);
        }
        return;
      }
      var shortAct = e.target.closest("[data-short-act]");
      if (shortAct) {
        var sid = shortAct.dataset.video, sact = shortAct.dataset.shortAct;
        if (sact === "like" || sact === "dislike") {
          var on2 = shortAct.classList.toggle("on");
          bridgeAction({ kind: on2 ? sact : "removeLike", videoId: sid },
            null, "Sign in to " + sact + " videos")
            .then(function (ok) { if (!ok) shortAct.classList.toggle("on", !on2); });
        } else if (sact === "share") {
          var surl = "https://www.youtube.com/shorts/" + sid;
          if (navigator.share && S.get("systemShareSheet"))
            navigator.share({ url: surl }).catch(function () {});
          else if (navigator.clipboard)
            navigator.clipboard.writeText(surl).then(function () { toast("Link copied"); });
        } else if (sact === "comment") {
          if (S.get("revanced_enable_shorts_comments_panel")) openShortComments(sid);
          else openWatch(sid, { isShort: true });
        } else if (sact === "subscribe") {
          var page = shortAct.closest(".short-page");
          var channelId = page ? page.dataset.channelId : "";
          if (channelId) bridgeAction({ kind: "subscribe", channelId: channelId }, "Subscribed");
          else toast("Channel is not in this feed");
        } else if (sact === "save") {
          bridgeAction({ kind: "addToWatchLater", videoId: sid }, "Saved to Watch later");
        } else if (sact === "more") {
          openShortsMore(sid, shortAct.closest(".short-page"));
        } else shortsCustomAction(sact, sid, shortAct.closest(".short-page"));
        return;
      }
      var cardAct = e.target.closest("[data-card-act]");
      if (cardAct) {
        var cardId = cardAct.dataset.videoId ||
          ((cardAct.closest("[data-video]") || {}).dataset || {}).video;
        if (cardAct.dataset.cardAct === "save") {
          if (preview || !cardId) toast("Saved to Watch later");
          else bridgeAction({ kind: "addToWatchLater", videoId: cardId }, "Saved to Watch later");
        } else if (cardAct.dataset.cardAct === "like" || cardAct.dataset.cardAct === "dislike") {
          var kind = cardAct.dataset.cardAct;
          var wasOn = cardAct.classList.toggle("on");
          bridgeAction({ kind: wasOn ? kind : "removeLike", videoId: cardId },
            null, "Sign in to " + kind + " videos")
            .then(function (ok) { if (!ok) cardAct.classList.toggle("on", !wasOn); });
        } else if (cardAct.dataset.cardAct === "comment") {
          state.pendingComments = true;
          openWatch(cardId);
        } else if (cardAct.dataset.cardAct === "share") {
          var shareUrl = watchUrl(cardId);
          if (navigator.share && S.get("systemShareSheet")) navigator.share({ url: shareUrl }).catch(function () {});
          else copyText(shareUrl, "Link copied");
        }
        return;
      }
      var toggle = e.target.closest("[data-toggle]");
      if (toggle) {
        var k = toggle.dataset.toggle, v = !S.get(k);
        S.set(k, v);
        toggle.setAttribute("aria-checked", v);
        toggle.querySelector(".switch").classList.toggle("on", v);
        onSettingChanged(k);
        return;
      }
      var sel = e.target.closest("[data-select]");
      if (sel) {
        var cat = VX.categories.find(function (c) { return c.id === sel.dataset.cat; });
        var item = cat && cat.items.find(function (i) { return i.key === sel.dataset.select; });
        if (item) openSheet("select", { item: item });
        return;
      }
      var preset = e.target.closest("[data-icon-preset]");
      if (preset) {
        S.set("launcherIcon", preset.dataset.iconPreset);
        $("#dialog-wrap").classList.remove("on");
        onSettingChanged("launcherIcon");
        if (state.overlay === "category" && state.category) renderCategory(state.category);
        if (state.overlay === "vertex") renderSettingSearch($("#vertex-search").value);
        return;
      }
      var subsChip = e.target.closest("[data-subs-chip]");
      if (subsChip && state.subsData) {
        state.subsFilter = subsChip.dataset.subsChip;
        renderSubs(state.subsData.chans, state.subsData.vids); return;
      }
      if (e.target.closest("[data-subs-all]") && state.subsData) {
        state.subsExpanded = !state.subsExpanded;
        renderSubs(state.subsData.chans, state.subsData.vids); return;
      }
      var libBtn = e.target.closest("[data-lib]");
      if (libBtn) { openLibrary(libBtn.dataset.lib); return; }
      var plBtn = e.target.closest("[data-playlist]");
      if (plBtn) { openPlaylist(plBtn.dataset.playlist, plBtn.querySelector(".t").textContent); return; }
      var swChan = e.target.closest("[data-switch-chan]");
      if (swChan) {
        var ch = ((state.account || {}).channels || [])[Number(swChan.dataset.switchChan)];
        if (ch && !preview && api.switchChannel) {
          toast("Switching channel…");
          api.switchChannel(ch.pageId || null).then(function () {
            subsLoaded = false; loadYou(); loadHome(); toast("Switched to " + (ch.name || "channel"));
          }).catch(function () { toast("Could not switch channel"); });
        } else toast("Channel switching needs the app bridge");
        return;
      }
      var gotoBtn = e.target.closest("[data-goto]");
      if (gotoBtn) { closeOverlay(); showTab(gotoBtn.dataset.goto); return; }
      var actSet = e.target.closest("[data-action-setting]");
      if (actSet) { settingAction(actSet.dataset.actionSetting); return; }
      var catBtn = e.target.closest("[data-category]");
      if (catBtn) { renderCategory(catBtn.dataset.category); return; }
      var act = e.target.closest("[data-act]");
      if (act) {
        var a = act.dataset.act;
        if (a === "signin" || a === "account") {
          if (state.account && state.account.signedIn) toast("Signed in as " + (state.account.name || state.account.handle || ""));
          else signIn();
        }
        if (a === "switch-account") signIn();
        if (a === "signin-diag") {
          var summary = diagSummary(readDiag()) || "No sign-in attempt recorded yet.";
          showMessageDialog("Sign-in diagnostics", summary);
          if (navigator.clipboard) navigator.clipboard.writeText(summary).then(function () { toast("Diagnostics copied"); });
        }
        if (a === "signout") {
          if (preview || !api.logout) toast("Sign-out needs the app bridge");
          else api.logout().then(function () {
            toast("Signed out"); subsLoaded = false; state.library = null; loadYou(); loadHome();
          }).catch(function () { toast("Sign-out failed"); });
        }
        if (a === "vertex") { openVertexSettings(); }
        if (a === "downloads") loadDownloads();
        if (a === "history") openLibrary("history");
        if (a === "about") checkForUpdate(true);
        if (a === "settings") { openSettingsHome(); }
        if (a === "search") { openOverlay("search"); setTimeout(function () { $("#search-input").focus(); }, 60); }
        if (a === "cast") toast("Cast needs the native shell");
        if (a === "bell") toast(state.account && state.account.signedIn ? "No new notifications" : "Sign in for notifications");
        return;
      }
      var suggest = e.target.closest("[data-suggest]");
      if (suggest) { $("#search-input").value = suggest.dataset.suggest; runSearch(suggest.dataset.suggest); return; }
      var dlPause = e.target.closest("[data-dl-pause]");
      if (dlPause && api.downloadPause) { api.downloadPause(dlPause.dataset.dlPause).then(loadDownloads); return; }
      var dlResume = e.target.closest("[data-dl-resume]");
      if (dlResume && api.downloadResume) { api.downloadResume(dlResume.dataset.dlResume).then(loadDownloads); return; }
      var dlRemove = e.target.closest("[data-dl-remove]");
      if (dlRemove && api.downloadRemove) { api.downloadRemove(dlRemove.dataset.dlRemove).then(loadDownloads); return; }
      var backBtn = e.target.closest("[data-back]");
      if (backBtn) { handleBack(); return; }
      var overlayBtn = e.target.closest("[data-overlay-act]");
      if (overlayBtn) { overlayAction(overlayBtn.dataset.overlayAct, false); showControls(); return; }
      var endscreenBtn = e.target.closest("[data-endscreen]");
      if (endscreenBtn) {
        var nextId = endscreenBtn.dataset.endscreen;
        hideEndscreen();
        if (nextId) openWatch(nextId);
        return;
      }
      if (e.target.closest("[data-bilingual]")) {
        if (state.watch) state.watch.bilingual = state.watch.bilingual === false;
        applySecondaryCaptions(); renderCues(); openSheet("player-captions"); return;
      }
      var speedPick = e.target.closest("[data-speed-pick]");
      if (speedPick) {
        var pickedRate = parseFloat(speedPick.dataset.speedPick) || 1;
        if (speedPick.dataset.shorts) applyShortsRate(pickedRate, true);
        else {
          applyRate(pickedRate, { remember: true });
          if (S.get("revanced_remember_playback_speed_last_selected_toast"))
            toast("Speed: " + pickedRate + "x");
        }
        closeSheet(); toast("Speed: " + pickedRate + "x"); return;
      }
      var shortCustom = e.target.closest("[data-short-custom]");
      if (shortCustom) {
        closeSheet();
        shortsCustomAction(shortCustom.dataset.shortCustom, shortCustom.dataset.video,
          document.querySelector('.short-page[data-video="' + shortCustom.dataset.video + '"]'));
        return;
      }
      var shortQuality = e.target.closest("[data-short-quality]");
      if (shortQuality) {
        closeSheet();
        var sqPage = document.querySelector('.short-page[data-video="' + shortQuality.dataset.video + '"]');
        var sqVid = sqPage && sqPage.querySelector("video");
        if (sqVid) {
          var at = sqVid.currentTime, wasPlaying = !sqVid.paused;
          delete sqVid.dataset.loaded; sqVid.removeAttribute("src"); sqVid.load();
          delete shortsStreamCache[shortQuality.dataset.video];
          state.shortsQualityHeight = Number(shortQuality.dataset.shortQuality) || 0;
          activeShortEl = null; activateShort(sqPage);
          setTimeout(function () {
            if (sqVid.dataset.loaded) { sqVid.currentTime = at; if (wasPlaying) sqVid.play().catch(function () {}); }
          }, 1200);
        }
        return;
      }
      var navMove = e.target.closest("[data-nav-move]");
      if (navMove) {
        var order = navOrderList(S.get("revanced_navigation_bar_order"));
        var from = order.indexOf(navMove.dataset.navMove);
        var to = from + Number(navMove.dataset.dir || 0);
        if (from >= 0 && to >= 0 && to < order.length) {
          var moved = order.splice(from, 1)[0]; order.splice(to, 0, moved);
          S.set("revanced_navigation_bar_order", order.join(" "));
          paintNavVisibility(); openNavOrderDialog();
        }
        return;
      }
      var carouselBtn = e.target.closest("[data-carousel]");
      if (carouselBtn) { openCommentsPanel(carouselBtn.dataset.carousel); return; }
      if (e.target.closest("[data-comments-top]")) {
        var sheet = $("#sheet-body"); if (sheet) sheet.scrollTop = 0;
        return;
      }
      if (e.target.closest("[data-act=transcript]") || e.target.closest(".transcript-btn")) {
        openTranscript(); return;
      }
      var transcriptRow = e.target.closest("[data-transcript-seek]");
      if (transcriptRow) {
        seekToTime(Number(transcriptRow.dataset.transcriptSeek) || 0);
        closeSheet(); return;
      }
      if (e.target.closest(".comments-preview")) { openCommentsPanel(""); return; }
      var extLink = e.target.closest("[data-ext-link]");
      if (extLink) {
        e.preventDefault();
        openExternalLink(extLink.dataset.extLink);
        return;
      }
      var dlPlay = e.target.closest("[data-dl-play]");
      if (dlPlay) {
        var dl = (state.downloads || {})[dlPlay.dataset.dlPlay];
        if (dl) playDownload(dl);
        return;
      }
      var shortCard = e.target.closest("[data-short]");
      if (shortCard && !e.target.closest("button")) {
        var openType = S.get("revanced_shorts_player_type") || "Shorts player";
        if (openType === "Shorts player") showTab("shorts");
        else if (openType === "Regular player fullscreen")
          openWatch(shortCard.dataset.short, { isShort: true, fullscreen: true });
        else openWatch(shortCard.dataset.short, { isShort: true });
        return;
      }
      var card = e.target.closest("[data-video]");
      if (card && !e.target.closest("button")) { openWatch(card.dataset.video); return; }
    });
    $("#sheet-wrap").addEventListener("click", function (e) { if (e.target === this) closeSheet(); });
    document.addEventListener("input", function (e) {
      var color = e.target.closest("[data-color]");
      if (color) {
        S.set(color.dataset.color, color.value);
        var dot = color.closest(".color-dot"); if (dot) dot.style.background = color.value;
        var val = color.closest(".set-row").querySelector(".val"); if (val) val.textContent = color.value;
        onSettingChanged(color.dataset.color);
        return;
      }
      var range = e.target.closest("[data-range]");
      if (range) {
        S.set(range.dataset.range, Number(range.value));
        var cat = VX.categories.flatMap(function (c) { return c.items; })
          .find(function (i) { return i.key === range.dataset.range; });
        var label = document.querySelector('[data-range-val="' + range.dataset.range + '"]');
        if (label) label.textContent = range.value + (cat ? cat.unit : "");
        onSettingChanged(range.dataset.range);
        return;
      }
      var text = e.target.closest("[data-text]");
      if (text) { S.set(text.dataset.text, text.value); onSettingChanged(text.dataset.text); return; }
      if (e.target.id === "vertex-search") renderSettingSearch(e.target.value);
      if (e.target.id === "search-input") {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(function () { runSuggest(e.target.value); }, 220);
      }
    });
    $("#search-input").addEventListener("keydown", function (e) {
      if (e.key === "Enter") runSearch(this.value);
    });
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        if (entries[0].isIntersecting) loadHomeMore();
      }, { rootMargin: "600px" }).observe($("#home-sentinel"));
    }
    if (api.onDownloadProgress) {
      api.onDownloadProgress(function (ev) {
        var detail = ev && (ev.payload || ev);
        if (detail && detail.videoId) {
          state.dlProgress[detail.videoId] = detail;
          if (detail.state === "complete" || detail.state === "done") exportCompletedDownload(detail.videoId);
        }
        if (state.overlay === "downloads") loadDownloads();
      });
    }
  }

  /* Start in incognito: backend yt_set_incognito makes
     browse/watch/search anonymous (no history recording);
     sessionStorage flag matches yt-bridge cache separation. */
  function applyIncognito(on, announce) {
    state.incognito = !!on;
    try {
      if (on) sessionStorage.setItem("yt.incognito", "on");
      else sessionStorage.removeItem("yt.incognito");
    } catch (e) {}
    document.body.classList.toggle("incognito", !!on);
    if (!preview && api.setIncognito)
      api.setIncognito(!!on).catch(function () {});
    if (announce) toast(on ? "Incognito on — nothing will be recorded" : "Incognito off");
  }
  /* ---------------- init ---------------- */
  function init() {
    // Every boot step isolated: one throw (phone-only stored
    // state / native bridge shape) must not kill the rest —
    // beta.2 phone had preview note + home spinner + dead
    // Settings rows together, the signature of init dying
    // before wireGlobal/startLoads/note-hide. Wiring first so
    // taps work even if a later step fails.
    var step = function (name, fn) {
      try { fn(); } catch (e) {
        console.error("[vertex-mobile] init step failed", name, e);
      }
    };
    step("wireGlobal", wireGlobal);
    step("wireTopGlobal", wireTopGlobal);
    step("wirePlayer", wirePlayer);
    step("applyTheme", applyTheme);
    setTimeout(function () { step("applyTheme", applyTheme); }, 300);
    step("incognito", function () {
      if (S.get("incognitoDefault")) applyIncognito(true, false);
    });
    step("syncPipNative", syncPipNative);
    step("showSplash", showSplash);
    step("applyBranding", applyBranding);
    step("paintNavVisibility", paintNavVisibility);
    step("reportNativeNav", reportNativeNav);
    if (!preview && api.setViewerDiscretion)
      api.setViewerDiscretion(!!S.get("revanced_remove_viewer_discretion_dialog")).catch(function () {});
    var vt = $("#vertex-theme-toggle");
    if (vt) vt.onclick = function () {
      S.set("useAppThemeColor", !S.get("useAppThemeColor")); onSettingChanged("useAppThemeColor");
      if (state.overlay === "category" && state.category) renderCategory(state.category);
    };
    // Label mock data in browser preview; never in the app.
    var note = $("#preview-note");
    if (note) note.style.display = params.get("preview") === "1" ? "" : "none";
    if ("MutationObserver" in window) {
      new MutationObserver(scheduleDearrow)
        .observe(document.body, { childList: true, subtree: true });
    }
    var startLoads = function () {
      step("loadHome", loadHome); step("loadYou", loadYou);
    };
    var languageReady = null;
    step("applyLanguage", function () { languageReady = applyLanguage(false); });
    var cacheReady = S.get("rvx_clear_cache_on_startup") && api.clearCache
      ? api.clearCache().catch(function () {}) : Promise.resolve();
    Promise.allSettled([languageReady, cacheReady]).then(startLoads);
    if (!preview && api.appVersion) {
      api.appVersion().then(function (v) { state.appVersion = String(v || ""); })
        .catch(function () {});
    }
    if (!updateAutoChecked) {
      updateAutoChecked = true;
      setTimeout(function () { checkForUpdate(false); }, 2500);
    }
    // Screenshot / deep-link entry: ?tab=watch|you|subs|shorts|settings|vertex|theme
    var tab = params.get("tab");
    step("startPage", function () {
      if (tab === "watch") openWatch(params.get("v") || "preview0");
      else if (tab === "settings") { openSettingsHome(); }
      else if (tab === "vertex") { openVertexSettings(); }
      else if (tab === "theme") { renderVertexHome(); renderCategory("theme"); }
      else if (tab && TABS.indexOf(tab) >= 0) showTab(tab);
      else applyStartPage();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
