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
    return forced || (!hasBridge && !win.__YOUTUBE_ANDROID__);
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
    if (done.headerLogoRegular) return false;
    var changed = false;
    if (settings.get("headerLogo") === "Premium") {
      settings.set("headerLogo", "Regular");
      changed = true;
    }
    done.headerLogoRegular = true;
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
  VX.mobileLogic = {
    isPreview: isPreview,
    updateDecision: updateDecision,
    updateFilename: updateFilename,
    migrateHeaderLogo: migrateHeaderLogo,
    cookieFacts: cookieFacts,
    diagSummary: diagSummary,
    hasIdentity: hasIdentity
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
  function thumbUrl(v, minW) {
    var list = (Array.isArray(v.thumbnails) ? v.thumbnails : []).filter(function (t) { return t && t.url; });
    if (list.length) {
      var sorted = list.slice().sort(function (a, b) { return (a.width || 0) - (b.width || 0); });
      var pick = sorted.find(function (t) { return (t.width || 0) >= (minW || 480); }) || sorted[sorted.length - 1];
      return pick.url;
    }
    return v.thumb || (v.id && !/^preview|^pshort/.test(v.id)
      ? "https://i.ytimg.com/vi/" + v.id + "/hqdefault.jpg" : "");
  }
  function avatarHtml(v, cls) {
    var list = v.channelThumbnails || v.authorThumbnails || v.thumbnails;
    var url = Array.isArray(list) && list[0] && list[0].url && (v.channelThumbnails || v.authorThumbnails)
      ? list[0].url : (v.channelAvatar || "");
    var name = v.channelName || v.author || v.title || "?";
    if (url) return '<span class="avatar ' + (cls || "") + '"><img src="' + esc(url) + '" alt="" loading="lazy"></span>';
    var hue = 0; for (var i = 0; i < name.length; i++) hue = (hue * 31 + name.charCodeAt(i)) % 360;
    return '<span class="avatar ' + (cls || "") + '" style="background:hsl(' + hue + ',45%,36%)">' +
      esc(name.replace(/^@/, "").charAt(0).toUpperCase() || "?") + "</span>";
  }
  var toastTimer = 0;
  function toast(msg) {
    var el = $("#toast"); el.textContent = msg; el.classList.add("go");
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove("go"); }, 2400);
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
        var ins = n.getInsets();
        if (ins) window.__vertexInsets(ins.top, ins.bottom);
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
    if (style === "Disabled" || S.get("useAsSystemSplash")) return;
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
    heroList: [], heroIndex: 0, subsFilter: "Latest", subsExpanded: false,
    subsData: null, library: null, downloadsCount: null,
    watch: null, // {id, details, related, streams, segments}
    playerMode: "none", // none|watch|mini
    appVersion: "", update: null, updatePath: "", updateBusy: false
  };
  var TABS = ["home", "shorts", "subs", "notifications", "you"];

  function showTab(tab) {
    
    state.tab = tab;
    document.body.dataset.tab = tab;
    TABS.forEach(function (t) {
      var scr = $("#screen-" + t); if (scr) scr.classList.toggle("on", t === tab);
    });
    document.querySelectorAll(".nav-btn").forEach(function (b) {
      b.classList.toggle("on", b.dataset.tab === tab);
    });
    window.scrollTo(0, 0);
    if (tab === "shorts") loadShorts();
    if (tab === "subs") loadSubs();
    if (tab === "you") loadYou();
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

  /* ---------------- cards ---------------- */
  function cardHtml(v) {
    var live = v.isLive || /^live$/i.test(String(v.viewCountText || ""));
    // No duration known (Shorts in search shelves) -> no badge;
    // a "0:00" badge reads as broken/mock data.
    var dur = live ? "LIVE" : (Number(v.durationSecs) > 0 ? fmtDur(v.durationSecs) : "");
    var views = [fmtViews(v), v.publishedTime].filter(Boolean).join(" · ");
    return '<article class="card" data-video="' + esc(v.id) + '">' +
      '<div class="thumb"><img src="' + esc(thumbUrl(v, 640)) + '" alt="" loading="lazy">' +
      (dur ? '<span class="dur' + (live ? " live" : "") + '">' + dur + "</span>" : "") + "</div>" +
      '<div class="card-meta">' + avatarHtml(v) +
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
    return '<div class="short-card" data-video="' + esc(v.id) + '" data-short="1">' +
      '<div class="thumb"><img src="' + esc(thumbUrl(v, 360)) + '" alt="" loading="lazy"></div>' +
      '<div class="t">' + esc(v.title) + '</div><div class="v">' + esc(fmtViews(v)) + "</div></div>";
  }
  function relCardHtml(v) {
    var dur = fmtDur(v.durationSecs);
    var sub = [v.channelName, fmtViews(v), v.publishedTime].filter(Boolean).join(" · ");
    return '<div class="rel-card" data-video="' + esc(v.id) + '">' +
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

  /* ---------------- home ---------------- */
  function renderChips(chips) {
    var el = $("#home-chips");
    el.innerHTML = (chips || []).map(function (c, i) {
      return '<button class="chip' + (i === state.chipIndex ? " on" : "") + '" data-chip="' + i +
        '" data-params="' + esc(c.params || "") + '">' + esc(c.label || "") + "</button>";
    }).join("");
    el.style.display = chips && chips.length && !S.get("hideFeedChips") ? "" : "none";
  }
  function renderHero() {
    var el = $("#home-hero"); if (!el) return;
    var v = state.heroList[state.heroIndex];
    if (!v || state.chipIndex !== 0) { el.innerHTML = ""; el.style.display = "none"; return; }
    el.style.display = "";
    var sub = [v.channelName, fmtViews(v), v.publishedTime].filter(Boolean).join(" · ");
    el.innerHTML = '<section class="cx-hero" data-video="' + esc(v.id) + '">' +
      '<img class="cx-hero-img" src="' + esc(thumbUrl(v, 640)) + '" alt="">' +
      '<div class="cx-hero-shade"></div><div class="cx-hero-copy">' +
      '<span class="cx-featured">FEATURED</span>' +
      '<div class="cx-hero-title">' + esc(v.title) + "</div>" +
      '<div class="cx-hero-sub">' + esc(sub) + "</div>" +
      '<div class="cx-hero-btns">' +
      '<button class="cx-btn primary" data-act="hero-watch" data-video-id="' + esc(v.id) + '">' + icon("play", 18) + "Watch now</button>" +
      '<button class="cx-btn glass" data-card-act="save" data-video-id="' + esc(v.id) + '">' + icon("save", 17) + "Save</button>" +
      "</div></div>" +
      (state.heroList.length > 1 ? '<div class="cx-dots">' + state.heroList.map(function (_, i) {
        return '<button class="cx-dot' + (i === state.heroIndex ? " on" : "") + '" data-hero-dot="' + i +
          '" aria-label="Featured ' + (i + 1) + '"></button>';
      }).join("") + "</div>" : "") + "</section>";
  }
  function loadContinue() {
    var el = $("#home-continue"); if (!el) return;
    if (state.chipIndex !== 0) { el.innerHTML = ""; return; }
    var hp = preview ? VX.mock.history() : (api.history ? api.history() : Promise.resolve([]));
    hp.then(function (items) {
      var list = (Array.isArray(items) ? items : (items.videos || []))
        .filter(function (v) { var pr = Number(v.resumeProgress) || 0; return v && v.id && pr > 0.02 && pr < 0.98; })
        .slice(0, 8);
      if (!list.length || state.chipIndex !== 0) { el.innerHTML = ""; return; }
      el.innerHTML = '<div class="cx-sec-head"><span>Continue watching</span>' +
        '<button class="cx-see-more" data-lib="history">See more</button></div>' +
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
      var pool = [];
      (page.shelves || []).forEach(function (sh) { (sh.videos || []).forEach(function (v) { if (v && v.id && !v.isShort) pool.push(v); }); });
      if (Array.isArray(page.videos)) page.videos.forEach(function (v) { if (v && v.id && !v.isShort) pool.push(v); });
      state.heroList = pool.slice(0, 4); state.heroIndex = 0;
      renderHero(); loadContinue();
    }
    var html = "", shortsHtml = "";
    (page.shelves || []).forEach(function (shelf) {
      var vids = (shelf.videos || []).filter(function (v) {
        return v && v.id && !state.homeSeen[v.id] && (state.homeSeen[v.id] = 1);
      });
      if (!vids.length) return;
      var isShorts = vids.every(function (v) { return v.isShort; }) || /shorts/i.test(shelf.title || "");
      if (isShorts) {
        if (S.get("hideShortsShelf")) return;
        shortsHtml += '<div class="shelf-head cx-shorts-head"><span class="shorts-mark">' + icon("bolt", 20) +
          "</span>Shorts</div>" + '<div class="shorts-row">' + vids.map(shortCardHtml).join("") + "</div>";
      } else {
        // Signed-out fallback shelves are search results and mix
        // Shorts in as full-width cards (no duration/channel);
        // pull them into the Shorts row like the real feed does.
        var shorts = vids.filter(function (v) { return v.isShort; });
        var longs = vids.filter(function (v) { return !v.isShort; });
        if (shelf.title && longs.length) html += '<div class="shelf-head">' + esc(shelf.title) + "</div>";
        html += longs.map(cardHtml).join("");
        if (shorts.length && !S.get("hideShortsShelf")) {
          shortsHtml += '<div class="shelf-head cx-shorts-head"><span class="shorts-mark">' + icon("bolt", 20) +
            "</span>Shorts</div>" + '<div class="shorts-row">' + shorts.map(shortCardHtml).join("") + "</div>";
        }
      }
    });
    // Flat video list shape (search/subs style payloads).
    if (Array.isArray(page.videos)) {
      html += page.videos.filter(function (v) { return v && v.id && !state.homeSeen[v.id] && (state.homeSeen[v.id] = 1); })
        .map(cardHtml).join("");
    }
    feed.insertAdjacentHTML("beforeend", append ? shortsHtml + html : shortsHtml + html);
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
    $("#home-feed").innerHTML = skeleton(3);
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
          if (gen !== homeGen || state.chipIndex !== 0) return;
          if (homeVideoCount(page) === 0) return;
          renderChips(page.chips);
          renderHomePage(page, false);
        }
      });
    } else p = Promise.reject(new Error("Tauri backend unavailable"));
    return p.then(function (page) {
      if (gen !== homeGen) return;
      // Signed-out home can come back empty (feed nudge only, or a
      // stale empty page from the SWR/disk cache). Never paint a
      // blank feed: force one fresh fetch, then say so + Retry.
      if (!preview && !force && homeVideoCount(page) === 0) return loadHome(true);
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
      $("#home-feed").innerHTML = emptyHtml("Couldn't load home", String(e && e.message || e),
        '<button class="signin-btn" id="home-retry">Retry</button>');
      var r = $("#home-retry"); if (r) r.onclick = function () { loadHome(true); };
    });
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
  var shortsLoaded = false;
  function loadShorts() {
    if (shortsLoaded) return; shortsLoaded = true;
    var el = $("#shorts-feed");
    el.innerHTML = '<div class="spinner-row"><div class="spin"></div></div>';
    var p = preview ? VX.mock.shorts() : api.shortsFeed(null, null);
    p.then(function (page) {
      var items = page.items || page.videos || [];
      el.innerHTML = items.map(function (v) {
        return '<section class="short-page"><img class="bg" src="' + esc(thumbUrl(v, 480)) + '" alt="">' +
          '<div class="shade"></div><div class="short-info"><div class="handle">@' +
          esc((v.channelName || "channel").replace(/\s+/g, "")) + "</div><div>" + esc(v.title) + "</div></div>" +
          '<div class="short-rail">' +
          [["like", "Like"], ["dislike", "Dislike"], ["comment", "Comments"], ["share", "Share"]].map(function (b) {
            return '<button class="rail-btn" data-short-act="' + b[0] + '" data-video="' + esc(v.id) +
              '"><span class="disc">' + icon(b[0], 24) + "</span>" + b[1] + "</button>";
          }).join("") + "</div></section>";
      }).join("") || emptyHtml("No Shorts", "Nothing came back from the feed.");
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
    var f = state.subsFilter;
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
      return list.length ? '<div class="cx-group-label">' + label + "</div>" + list.map(cardHtml).join("") : "";
    }
    $("#subs-body").innerHTML =
      '<div class="cx-page-title">Subscriptions</div>' +
      (chans.length ? '<div class="sub-channels cx-sub-channels">' + chanList.map(function (c) {
        return '<div class="sub-chan" data-channel="' + esc(c.id) + '"><span class="cx-chan-ava">' +
          avatarHtml({ channelName: c.title, channelThumbnails: c.thumbnails }) +
          (newFrom[c.id] ? '<span class="cx-new-dot"></span>' : "") + "</span>" +
          '<div class="n">' + esc(c.title) + "</div></div>";
      }).join("") +
      (chans.length > 4 ? '<button class="sub-chan cx-see-all" data-subs-all="1">' +
        '<span class="cx-see-all-disc">' + (state.subsExpanded ? "See<br>less" : "See<br>all") + "</span>" +
        '<div class="n">&nbsp;</div></button>' : "") + "</div>" : "") +
      '<nav class="chips cx-chips cx-subs-chips" aria-label="Subscription filters">' +
      ["Latest", "Videos", "Shorts", "Live", "Posts"].map(function (label) {
        return '<button class="chip' + (label === f ? " on" : "") + '" data-subs-chip="' + label + '">' + label + "</button>";
      }).join("") + "</nav>" +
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
    var others = channels.filter(function (c) { return !c.selected; });
    var head = signedIn
      ? '<div class="cx-profile">' + avatarHtml({ channelName: acc.name || "You", channelThumbnails: acc.photo ? [{ url: acc.photo }] : [] }, "cx-profile-ava") +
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
          channelThumbnails: (current && current.photo) || acc.photo ? [{ url: (current && current.photo) || acc.photo }] : [] }, "cx-chan-row-ava") +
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
      youRow("download", "Downloads", "Offline videos on this phone", state.downloadsCount, 'data-act="downloads"') +
      "</div>" +
      '<div class="cx-group-label">SETTINGS</div><div class="cx-card">' +
      youRow("gear", "Settings", "App settings", null, 'data-act="settings"') +
      youRow("sliders", "Vertex Settings", "Player, theme and more", null, 'data-act="vertex"') +
      "</div>";
    document.querySelectorAll(".top-avatar-img").forEach(function (el) {
      if (signedIn && acc.photo) el.innerHTML = '<img src="' + esc(acc.photo) + '" alt="">';
      else el.textContent = signedIn ? String(acc.name || "Y").charAt(0).toUpperCase() : "?";
    });
    var navAva = $("#nav-you-icon");
    if (navAva && signedIn && acc.photo) navAva.innerHTML = '<img class="nav-avatar" src="' + esc(acc.photo) + '" alt="">';
    else if (navAva && signedIn) navAva.innerHTML = '<span class="avatar nav-avatar-letter">' +
      esc(String(acc.name || "Y").charAt(0).toUpperCase()) + "</span>";
    else if (navAva) navAva.innerHTML = '<span class="nav-ic nav-ic-you"></span>';
  }
  function loadYou() {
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
        body.innerHTML = list.filter(function (v) { return v && v.id; }).map(cardHtml).join("");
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
      body.innerHTML = vids.length ? vids.map(cardHtml).join("")
        : emptyHtml(title || "Playlist", "No videos in this playlist yet.");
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
    return pool.slice().sort(function (a, b) {
      return kindRank(a) - kindRank(b) ||
        Number(!!a.hdr) - Number(!!b.hdr) ||
        (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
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
      var rate = videoEl.playbackRate, vol = videoEl.volume;
      playerEl.classList.add("buffering");
      videoEl.addEventListener("loadedmetadata", function () {
        if (gen !== attachGen) return;
        var at = resumeAt;
        if (isFinite(videoEl.duration) && videoEl.duration > 0) {
          at = Math.max(0, Math.min(at, videoEl.duration));
        }
        try { videoEl.currentTime = at; } catch (e) { /* metadata seek retry below */ }
        if (audioEl.src) { try { audioEl.currentTime = at; } catch (e) {} }
        videoEl.playbackRate = rate; audioEl.playbackRate = rate;
        videoEl.volume = vol; audioEl.volume = vol;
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
      videoEl.src = urls.videoUrl;
      videoEl.playbackRate = rate; videoEl.volume = vol; audioEl.volume = vol;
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
    S.set(qualityPrefKey(), val);
    var watch = state.watch;
    if (!watch) { toast("Quality: " + val); return Promise.resolve(false); }
    watch.quality = val;
    var want = val === "Auto" ? qualityCap() : parseInt(val, 10) || 0;
    var next = pickStreamAtHeight(watch.streams, want);
    if (!next) { toast("No playable stream came back"); return Promise.resolve(false); }
    if (watch.currentStream && next.url === watch.currentStream.url &&
        next.kind === watch.currentStream.kind) {
      toast("Quality: " + (val === "Auto" ? "Auto · " : "") + streamLabel(next));
      return Promise.resolve(true);
    }
    var prev = watch.currentStream;
    watch.currentStream = next;
    toast("Quality: " + streamLabel(next) +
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
    var on = !!(watch && watch.captionsOn && watch.captionIndex >= 0 &&
      track && track.mode !== "disabled");
    var lines = on ? cueLines(Array.prototype.map.call(
      track.activeCues || [], function (c) { return c.text; })) : [];
    var text = lines.join("\n");
    if (captionTextEl.textContent !== text) captionTextEl.textContent = text;
    captionOverlayEl.hidden = !text;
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
      captionGen++; captionKey = null; clearCaptionTrack(); renderCues();
      return Promise.resolve(false);
    }
    var delayMs = Math.max(-5000, Math.min(5000, Number(S.get("captionDelayMs")) || 0));
    var key = watch.id + "|" + watch.captionIndex + "|" + delayMs;
    // Re-applying the same track is a no-op besides re-asserting
    // hidden mode: changing a <track> src appends cues in
    // Chromium and duplicates them on screen (desktop note).
    if (key === captionKey && captionTrackEl) {
      if (captionTrackEl.track) captionTrackEl.track.mode = "hidden";
      renderCues();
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
      renderCues();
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
  function toggleCaptions() {
    var watch = state.watch;
    var subs = (watch && watch.subtitles) || [];
    if (!subs.length) { toast("No subtitles for this video"); return Promise.resolve(false); }
    return selectCaptions(watch.captionsOn ? -1
      : (watch.captionIndex >= 0 ? watch.captionIndex : pickCaptionIndex(subs)));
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
  function enterPip() {
    if (!state.watch) return;
    if (native("pip", state.watch.id, "vertex-pip")) return;
    // No native hook: WebView PiP if the platform offers it.
    if (document.pictureInPictureEnabled && videoEl.requestPictureInPicture) {
      videoEl.requestPictureInPicture().catch(function () { toast("PiP is not available here"); });
    } else toast("PiP needs the native shell");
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
  }
  function closePlayer() {
    attachGen++; captionGen++; captionKey = null; clearCaptionTrack();
    videoEl.pause(); audioEl.pause();
    videoEl.removeAttribute("src"); audioEl.removeAttribute("src");
    videoEl.load(); state.watch = null;
    setPlayerMode("none");
    native("backgroundPlayback", { playing: false }, "vertex-background");
  }

  /* ---------------- watch ---------------- */
  function openWatch(id, seed) {
    closeOverlay();
    // Invalidate any in-flight attach/caption fetch from the
    // previous video so it cannot land on this one.
    attachGen++; captionGen++; captionKey = null; clearCaptionTrack();
    state.watch = null;
    setPlayerMode("watch");
    window.scrollTo(0, 0);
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
        segments: data.sponsorSegments || [],
        currentStream: null, quality: S.get(qualityPrefKey()),
        captionsOn: !!S.get("captionsDefaultOn") && subtitles.length > 0,
        captionIndex: pickCaptionIndex(subtitles),
        commentsContinuation: data.commentsContinuation, commentsTitle: data.commentsTitle };
      renderWatch(data);
      setMediaSession(d);
      $("#mini-title").textContent = d.title || "";
      $("#mini-channel").textContent = d.channelName || "";
      var stream = pickStream(data.streams);
      state.watch.currentStream = stream;
      videoEl.poster = thumbUrl(d, 640);
      videoEl.playbackRate = parseFloat(S.get("defaultSpeed")) || 1;
      return attachStream(stream, { resumeAt: 0, wasPlaying: true, watch: state.watch })
        .then(function (ok) {
          playerEl.classList.remove("buffering");
          if (ok) { playPause(true); applyCaptions(); }
          else if (!preview) toast("No playable stream came back");
          paintPlayState();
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
    if (!S.get("hideLikeButton") || !S.get("hideDislikeButton")) {
      acts += '<div class="like-split">' +
        (S.get("hideLikeButton") ? "" : '<button id="w-like" class="' + (d.isLiked ? "on" : "") + '">' +
          icon("like", 19) + "<span>" + esc(likeCount || "Like") + "</span></button>") +
        (S.get("hideLikeButton") || S.get("hideDislikeButton") ? "" : '<span class="sep"></span>') +
        (S.get("hideDislikeButton") ? "" : '<button id="w-dislike" class="' + (d.isDisliked ? "on" : "") +
          '" aria-label="Dislike">' + icon("dislike", 19) + "</button>") + "</div>";
    }
    if (!S.get("hideShareButton")) acts += '<button class="pill" id="w-share">' + icon("share", 19) + "Share</button>";
    if (!S.get("hideSaveButton")) acts += '<button class="pill" id="w-save">' + icon("save", 19) + "Save</button>";
    if (!S.get("hideDownloadButton")) acts += '<button class="pill" id="w-download">' + icon("download", 19) + "Download</button>";
    acts += '<button class="pill" id="w-more" aria-label="More">' + icon("dots", 19) + "</button>";

    $("#watch-body").innerHTML =
      '<div class="watch-title">' + esc(d.title || "") + "</div>" +
      (meta ? '<div class="watch-meta">' + esc(meta) + (d.description ? ' <span class="more">...more</span>' : "") + "</div>" : "") +
      '<div class="channel-row">' + avatarHtml(d) +
      '<div style="min-width:0"><div class="channel-name">' + esc(d.channelName || "") + "</div>" +
      (d.subscriberCount ? '<div class="channel-subs">' + esc(d.subscriberCount) + "</div>" : "") + "</div>" +
      '<button class="subscribe' + (d.isSubscribed ? " on" : "") + '" id="w-subscribe">' +
      (d.isSubscribed ? "Subscribed" : "Subscribe") + "</button></div>" +
      '<div class="actions">' + acts + "</div>" +
      (d.description && !S.get("hideDescriptionSections")
        ? '<div class="desc-box clamped" id="w-desc">' + esc(d.description) + "</div>" : "") +
      (S.get("hideComments") ? "" :
        '<div class="comments-preview"><div class="section-title">' + esc(data.commentsTitle || "Comments") + '</div><div id="w-comments">' +
        '<div class="spinner-row"><div class="spin"></div></div></div></div>') +
      '<div class="section-title">Up next</div><div id="w-related">' +
      (data.related || []).map(relCardHtml).join("") + "</div>";
    wireWatchActions(d);
    loadComments(data);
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
      var url = "https://www.youtube.com/watch?v=" + id;
      if (S.get("sanitizeLinks")) url = url.split("&")[0];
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
    if (desc) desc.onclick = function () { desc.classList.toggle("clamped"); };
  }
  function loadComments(data) {
    var el = $("#w-comments");
    if (!el) return;
    if (!data.commentsContinuation && !preview) {
      el.innerHTML = '<div class="card-sub">Comments are turned off or unavailable.</div>';
      return;
    }
    var p = preview ? VX.mock.comments() : api.comments(data.commentsContinuation, "top");
    p.then(function (page) {
      var list = page.comments || [];
      el.innerHTML = list.slice(0, 1).map(function (c) {
        return '<div class="comment">' + avatarHtml(c) + '<div><div class="who">' +
          esc(c.author || "") + " · " + esc(c.publishedTime || "") + '</div><div class="txt">' +
          esc(c.text || "") + '</div><div class="acts"><span>' + icon("like", 15) + " " +
          esc(c.likeCount || "") + "</span><span>Reply</span></div></div></div>";
      }).join("") || '<div class="card-sub">No comments yet.</div>';
    }).catch(function () { el.innerHTML = '<div class="card-sub">Comments could not be loaded.</div>'; });
  }
  function startDownload(id, d) {
    // Built-in downloader via the bridge (yt_download_start).
    var q = S.get("downloadQuality");
    var height = q === "Audio only" ? null : parseInt(q, 10) || 720;
    if (preview || !api.downloadStart) { toast("Download queued (preview)"); return; }
    toast("Starting download…");
    api.downloadStart(id, height, { audioOnly: q === "Audio only" })
      .then(function () { toast("Downloading — see You tab, Downloads"); })
      .catch(function (e) { toast("Download failed: " + (e && e.message || e)); });
  }

  /* ---------------- search ---------------- */
  var searchTimer = 0;
  function runSearch(q) {
    q = (q || "").trim(); if (!q) return;
    $("#search-body").innerHTML = skeleton(2);
    var p = preview ? VX.mock.search(q) : api.search(q, null);
    p.then(function (page) {
      var vids = page.videos || [];
      $("#search-body").innerHTML = vids.length ? vids.map(cardHtml).join("")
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

  /* ---------------- downloads screen ---------------- */
  function loadDownloads() {
    openOverlay("downloads");
    var el = $("#downloads-body");
    el.innerHTML = '<div class="spinner-row"><div class="spin"></div></div>';
    var p = preview ? VX.mock.downloads() : api.downloadList();
    p.then(function (items) {
      var list = Array.isArray(items) ? items : (items.items || items.downloads || []);
      if (!list.length) {
        el.innerHTML = emptyHtml("No downloads yet", "Videos you download with the built-in downloader show up here.");
        return;
      }
      el.innerHTML = list.map(function (d) {
        var total = Number(d.totalBytes) || 0, done = Number(d.bytes) || 0;
        var pct = total ? Math.round(done / total * 100) : (d.complete ? 100 : 0);
        var st = d.complete || d.state === "complete" ? "Downloaded" : (d.state || "queued");
        var thumb = d.thumb || (d.thumbnailPath ? "file://" + d.thumbnailPath : thumbUrl(d, 320));
        return '<div class="dl-row"><div class="thumb"><img src="' + esc(thumb) + '" alt=""></div>' +
          '<div class="grow"><div class="t">' + esc(d.title || d.id) + '</div><div class="s">' +
          esc([d.channel, st, d.quality ? d.quality + "p" : "", pct + "%"].filter(Boolean).join(" · ")) + "</div>" +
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
        body.innerHTML = "<h3>Quality</h3>" +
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
        var opts = ["0.25x", "0.5x", "0.75x", "1x", "1.25x", "1.5x", "1.75x", "2x", "2.25x", "2.5x"];
        var cur = S.get("defaultSpeed");
        body.innerHTML = "<h3>Playback speed</h3>" + opts.map(function (o) {
          return '<button class="flyout-row" data-player-pick="speed" data-val="' + o + '">' +
            '<span class="grow"><span class="t">' + o + "</span></span>" +
            (o === cur ? icon("check", 20) : "") + "</button>";
        }).join("");
      } else {
        var qVal = state.watch && state.watch.currentStream
          ? (state.watch.quality === "Auto" ? "Auto · " : "") +
            streamLabel(state.watch.currentStream)
          : S.get(qualityPrefKey());
        body.innerHTML = "<h3>Settings</h3>" +
          [["play", "Quality", qVal, "quality"],
           ["clock", "Playback speed", S.get("defaultSpeed"), "speed"],
           ["caption", "Captions", captionStateLabel(), "captions"],
           ["aspect", "Aspect ratio", playerEl.dataset.aspect || "Fit", "aspect"],
           ["pip", "Picture in picture", "", "pip"]]
            .map(function (r) {
              return '<button class="flyout-row" data-player-set="' + r[3] + '">' + icon(r[0], 24) +
                '<span class="grow"><span class="t">' + esc(r[1]) + '</span></span>' +
                (r[2] ? '<span class="flyout-val">' + esc(r[2]) + "</span>" : "") + icon("chevron", 18) + "</button>";
            }).join("");
      }
    } else if (kind === "video-menu") {
      body.innerHTML = "<h3>Video options</h3>" +
        [["save", "Save to Watch later", "save"], ["download", "Download", "download"],
         ["share", "Share", "share"], ["eyeOff", "Not interested", "hide"]]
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
    var result = n && n.installApk ? n.installApk(state.updatePath) : "missing";
    if (result === "ok") {
      $("#dialog-wrap").classList.remove("on");
      toast("Opening installer\u2026");
    } else if (result === "permission") {
      showUpdateDialog(state.update,
        "Allow installs from YouTube on the screen that just opened, " +
        "then come back and tap Install again. The update is already downloaded.");
    } else {
      showUpdateDialog(state.update,
        "The downloaded update could not be opened (" + result +
        "). Tap Update now to download it again.");
      state.updatePath = "";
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
    var rows = [
      ["gear", "General", "account"], ["user", "Switch or manage account", "account"],
      ["globe", "Languages", "about"], ["bell", "Notifications", "bell"],
      ["history", "Manage all history", "history"], ["shield", "Privacy", "about"],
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
      (acc && acc.signedIn
        ? '<button class="list-row" data-act="signout">' + icon("back", 24) +
          '<span class="grow"><span class="t">Sign out</span></span></button>' : "");
  }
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
        '<span class="color-dot" style="background:' + esc(v) + '">' +
        '<input type="color" data-color="' + item.key + '" value="' + esc(v) + '" aria-label="' + esc(item.label) + '"></span></div></div>';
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
    return '<div class="set-card"><button class="set-row" data-action-setting="' + item.key + '">' + head + icon("chevron", 18) + "</button></div>";
  }
  function renderCategory(catId) {
    var cat = VX.categories.find(function (c) { return c.id === catId; });
    if (!cat) return;
    state.category = catId;
    $("#category-title").textContent = cat.title;
    $("#category-body").innerHTML =
      (catId === "theme" ? brandingPreviewHtml() : "") +
      cat.items.map(function (i) { return settingRowHtml(i, catId); }).join("");
    openOverlay("category");
  }
  function renderSettingSearch(q) {
    q = q.trim().toLowerCase();
    var el = $("#vertex-search-results");
    if (!q) { el.innerHTML = ""; $("#vertex-body").style.display = ""; return; }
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
    if (key === "captionDelayMs" && state.watch && state.watch.captionsOn) {
      // Range input fires per tick; refetching the track each
      // tick would churn, so settle first.
      clearTimeout(captionDelayTimer);
      captionDelayTimer = setTimeout(applyCaptions, 400);
    }
  }
  function settingAction(key) {
    if (key === "themeSettings") { renderCategory("theme"); return; }
    if (key === "hookButtons") { toast("Download button opens the built-in downloader"); return; }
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
  function paintNavVisibility() {
    var shortsBtn = $('.nav-btn[data-tab="shorts"]');
    var createBtn = $('.nav-btn[data-tab="create"]');
    if (shortsBtn) shortsBtn.style.display = S.get("hideShortsButton") ? "none" : "";
    if (createBtn) createBtn.style.display = S.get("hideCreateButton") ? "none" : "";
  }

  /* ---------------- player gestures / controls ---------------- */
  function setAspect(mode, announce) {
    var modes = ["Fit", "Stretch", "Crop"];
    if (modes.indexOf(mode) < 0) mode = "Fit";
    playerEl.dataset.aspect = mode;
    
    if (announce) toast("Aspect: " + mode);
  }
  function hud(iconName, text) {
    var el = $("#gesture-hud");
    el.innerHTML = icon(iconName, 22) + "<span>" + esc(text) + "</span>";
    el.style.display = "flex";
    clearTimeout(el._t); el._t = setTimeout(function () { el.style.display = "none"; }, 700);
  }
  function wirePlayer() {
    playerEl = $("#player"); videoEl = $("#video"); audioEl = $("#audio-track");
    ensureCaptionOverlay();
    setAspect(S.get("aspectMode") || "Fit", false);

    videoEl.addEventListener("timeupdate", function () {
      var d = videoEl.duration || 0, t = videoEl.currentTime || 0;
      var pct = d ? t / d * 100 : 0;
      $("#seek-fill").style.width = pct + "%";
      $("#mini-fill").style.width = pct + "%";
      $("#p-time").textContent = fmtDur(t) + " / " + fmtDur(d);
      // Belt-and-braces cue paint (cuechange is the main path;
      // a seek/quality swap can land between cue events).
      if (state.watch && state.watch.captionsOn) renderCues();
      // Keep a dash_pair audio track glued to the video clock.
      if (audioEl.src && Math.abs(audioEl.currentTime - t) > 0.35) audioEl.currentTime = t;
      // SponsorBlock auto-skip.
      if (state.watch && S.get("sbEnabled")) {
        var seg = (state.watch.segments || []).find(function (s) {
          var start = s.start != null ? s.start : s.startTime;
          var end = s.end != null ? s.end : s.endTime;
          return t >= start && t < end - 0.2;
        });
        if (seg) {
          var key = { sponsor: "sbSponsor", selfpromo: "sbSelfPromo", interaction: "sbInteraction",
            intro: "sbIntro", outro: "sbOutro", preview: "sbPreview",
            music_offtopic: "sbMusicOffTopic", filler: "sbFiller" }[seg.category] || "sbSponsor";
          if (S.get(key) === "Auto skip") {
            videoEl.currentTime = (seg.end != null ? seg.end : seg.endTime);
            if (S.get("sbToast")) toast("Skipped " + (seg.category || "segment"));
          }
        }
      }
    });
    videoEl.addEventListener("play", paintPlayState);
    videoEl.addEventListener("pause", paintPlayState);
    videoEl.addEventListener("waiting", function () { playerEl.classList.add("buffering"); });
    videoEl.addEventListener("playing", function () { playerEl.classList.remove("buffering"); });
    videoEl.addEventListener("ended", function () {
      var next = state.watch && state.watch.related && state.watch.related[0];
      if (next && !S.get("playlistAutoplayOff")) openWatch(next.id);
    });

    // Background: never pause on hide when background playback is on;
    // the native foreground service keeps the process alive.
    document.addEventListener("visibilitychange", function () {
      if (document.hidden && state.watch) {
        if (S.get("backgroundPlayback")) {
          native("backgroundPlayback",
            { playing: !videoEl.paused, videoId: state.watch.id, title: state.watch.details.title },
            "vertex-background");
        } else playPause(false);
      }
    });

    var lastTap = 0, lastTapX = 0;
    var gesture = null;
    playerEl.addEventListener("pointerdown", function (e) {
      if (state.playerMode !== "watch" || e.target.closest("button,.seek-wrap")) return;
      gesture = { x: e.clientX, y: e.clientY, t: Date.now(),
        vol: videoEl.volume, bright: Number(playerEl.dataset.brightness || 1), moved: false };
    });
    playerEl.addEventListener("pointermove", function (e) {
      if (!gesture || state.playerMode !== "watch") return;
      var dy = gesture.y - e.clientY, dx = Math.abs(e.clientX - gesture.x);
      if (Math.abs(dy) < (Number(S.get("swipeThreshold")) || 12) || dx > Math.abs(dy)) return;
      gesture.moved = true;
      var rect = playerEl.getBoundingClientRect();
      var left = gesture.x < rect.left + rect.width / 2;
      var delta = dy / rect.height; // full-height swipe = full range
      if (left && S.get("swipeBrightness")) {
        var b = Math.min(1, Math.max(0.1, gesture.bright + delta));
        playerEl.dataset.brightness = b;
        videoEl.style.filter = "brightness(" + b + ")";
        native("setBrightness", b, "vertex-brightness");
        if (S.get("swipeOverlay")) hud("sun", Math.round(b * 100) + "%");
      } else if (!left && S.get("swipeVolume")) {
        var v = Math.min(1, Math.max(0, gesture.vol + delta));
        videoEl.volume = v; audioEl.volume = v;
        native("setVolume", v, "vertex-volume");
        if (S.get("swipeOverlay")) hud("volume", Math.round(v * 100) + "%");
      }
    });
    playerEl.addEventListener("pointerup", function (e) {
      if (state.playerMode !== "watch" || e.target.closest("button,.seek-wrap")) { gesture = null; return; }
      var wasGesture = gesture && gesture.moved;
      gesture = null;
      if (wasGesture) return;
      var now = Date.now(), rect = playerEl.getBoundingClientRect();
      var seekSec = parseInt(S.get("doubleTapSeek"), 10) || 0;
      if (seekSec && now - lastTap < 320 && Math.abs(e.clientX - lastTapX) < 90) {
        var left = e.clientX < rect.left + rect.width / 2;
        seekBy(left ? -seekSec : seekSec);
        var flash = $(left ? ".seek-flash.left" : ".seek-flash.right");
        flash.textContent = (left ? "-" : "+") + seekSec + "s";
        flash.classList.remove("go"); void flash.offsetWidth; flash.classList.add("go");
        lastTap = 0; showControls();
        return;
      }
      lastTap = now; lastTapX = e.clientX;
      if (playerEl.classList.contains("show-controls")) {
        // Second single tap on the picture toggles play, like the app.
        setTimeout(function () {
          if (Date.now() - lastTap >= 300) { playPause(); showControls(); }
        }, 310);
      } else showControls();
    });

    $("#seek-wrap").addEventListener("pointerdown", function (e) {
      var rect = this.getBoundingClientRect();
      var ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      if (videoEl.duration) { videoEl.currentTime = ratio * videoEl.duration; if (audioEl.src) audioEl.currentTime = videoEl.currentTime; }
      showControls();
    });
    $("#p-play").onclick = function () { playPause(); showControls(); };
    $("#p-back").onclick = function () { minimizePlayer(); };
    $("#p-pip").onclick = enterPip;
    $("#p-prev").onclick = function () { videoEl.currentTime = 0; showControls(); };
    $("#p-next").onclick = function () {
      var next = state.watch && state.watch.related && state.watch.related[0];
      if (next) openWatch(next.id); showControls();
    };
    $("#p-settings").onclick = function () { openSheet("player-settings"); showControls(); };
    $("#p-full").onclick = function () {
      state.playerFullscreen = !state.playerFullscreen;
      playerEl.classList.toggle("player-fullscreen", state.playerFullscreen);
      native("fullscreen", state.playerFullscreen, "vertex-fullscreen");
      showControls();
    };
    $("#mini-play").onclick = function (e) { e.stopPropagation(); playPause(); };
    $("#mini-close").onclick = function (e) { e.stopPropagation(); closePlayer(); };
    $("#mini-copy").onclick = function () { setPlayerMode("watch"); };
    playerEl.querySelector(".vid-wrap").addEventListener("click", function (e) {
      // Only the mini thumbnail itself expands; control clicks bubble
      // here too and must not re-expand after minimize.
      if (e.target.closest("button,.p-controls")) return;
      if (state.playerMode === "mini") setPlayerMode("watch");
    });
  }
  function minimizePlayer() {
    if (state.playerMode === "watch") {
      setPlayerMode(S.get("minimizedPlayback") ? "mini" : "none");
      if (!S.get("minimizedPlayback")) closePlayer();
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
    if (state.playerFullscreen) { state.playerFullscreen = false;
      playerEl.classList.remove("player-fullscreen");
      native("fullscreen", false, "vertex-fullscreen"); return true; }
    if (state.playerMode === "watch") { minimizePlayer(); return true; }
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
    document.addEventListener("click", function (e) {
      var nav = e.target.closest(".nav-btn");
      if (nav) { closeOverlay(); if (state.playerMode === "watch") minimizePlayer(); showTab(nav.dataset.tab); return; }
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
        else { S.set("defaultSpeed", ppick.dataset.val); var vEl = $("#video"); if (vEl) vEl.playbackRate = parseFloat(ppick.dataset.val) || 1; if (audioEl) audioEl.playbackRate = parseFloat(ppick.dataset.val) || 1; toast("Speed: " + ppick.dataset.val); }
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
        } else if (act2 === "pip") enterPip();
        return;
      }
      var cardAct = e.target.closest("[data-card-act]");
      if (cardAct) {
        if (cardAct.dataset.cardAct === "save") {
          var saveId = cardAct.dataset.videoId ||
            (cardAct.closest("[data-video]") || {}).dataset && cardAct.closest("[data-video]").dataset.video;
          if (preview || !saveId) toast("Saved to Watch later");
          else bridgeAction({ kind: "addToWatchLater", videoId: saveId }, "Saved to Watch later");
        } else toast("Sign in to do that");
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
      var heroDot = e.target.closest("[data-hero-dot]");
      if (heroDot) { state.heroIndex = Number(heroDot.dataset.heroDot); renderHero(); return; }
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
        if (a === "hero-watch" && act.dataset.videoId) openWatch(act.dataset.videoId);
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
        if (a === "vertex") { renderVertexHome(); openOverlay("vertex"); }
        if (a === "downloads") loadDownloads();
        if (a === "history") openLibrary("history");
        if (a === "about") checkForUpdate(true);
        if (a === "settings") { renderSettingsHome(); openOverlay("settings"); }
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
      api.onDownloadProgress(function () {
        if (state.overlay === "downloads") loadDownloads();
      });
    }
  }

  /* ---------------- init ---------------- */
  function init() {
    applyTheme();
    setTimeout(applyTheme, 300);
    showSplash();
    applyBranding();
    paintNavVisibility();
    wirePlayer();
    wireGlobal();
    var vt = $("#vertex-theme-toggle");
    if (vt) vt.onclick = function () {
      S.set("useAppThemeColor", !S.get("useAppThemeColor")); onSettingChanged("useAppThemeColor");
      if (state.overlay === "category" && state.category) renderCategory(state.category);
    };
    // Label mock data in browser preview; never in the app.
    var note = $("#preview-note");
    if (note) note.style.display = preview ? "" : "none";
    loadHome();
    loadYou();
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
    if (tab === "watch") openWatch(params.get("v") || "preview0");
    else if (tab === "settings") { renderSettingsHome(); openOverlay("settings"); }
    else if (tab === "vertex") { renderVertexHome(); openOverlay("vertex"); }
    else if (tab === "theme") { renderVertexHome(); renderCategory("theme"); }
    else if (tab && TABS.indexOf(tab) >= 0) showTab(tab);
    else {
      var start = { Home: "home", Subscriptions: "subs", Library: "you" }[S.get("homepage")] || "home";
      showTab(start);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
