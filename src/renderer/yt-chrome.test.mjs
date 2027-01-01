// Node tests for yt-chrome.js pure helpers (aspect/speed/SponsorBlock/
// queue/captions) and yt-watch description linkify.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const chrome = await import("./yt-chrome.js");
const watch = await import("./yt-watch.js");

test("aspect cycles Fit/Stretch/Crop/presets and wraps", () => {
  assert.equal(chrome.nextAspect("fit"), "stretch");
  assert.equal(chrome.nextAspect("crop"), "16:9");
  assert.equal(chrome.nextAspect("21:9"), "fit");
  assert.equal(chrome.nextAspect("fit", -1), "21:9");
  assert.equal(chrome.nextAspect("bogus"), "fit");
  assert.equal(chrome.aspectLabel("crop"), "Crop");
});

test("aspect button: desktop top cluster, Android fullscreen left of exit", async () => {
  const { readFileSync } = await import("node:fs");
  const chromeJs = readFileSync(new URL("./yt-chrome.js", import.meta.url), "utf8");
  const watchCss = readFileSync(new URL("./styles-watch.css", import.meta.url), "utf8");
  const indexHtml = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  // Desktop: aspect joins CC + settings in the top-right cluster.
  assert.match(chromeJs, /p\.topActions\.append\(p\.incognitoPill, p\.aspectBtn, \$\("p-subs"\), \$\("p-settings"\)\)/);
  // Android: same desktop button, inserted before exit fullscreen
  // and shown by CSS only in fullscreen.
  assert.match(chromeJs, /if \(isAndroid\(\)\) \{[\s\S]*?\$\("p-full"\)\.before\(p\.aspectBtn\)/);
  assert.doesNotMatch(watchCss, /\.controls #p-aspect/);
  // Download stays a bottom-bar control.
  assert.match(indexHtml, /<div class="controls">[\s\S]*?id="p-dl"[\s\S]*?id="p-full"/);
  assert.match(watchCss, /\.controls #p-dl,/);
});

test("cinema mode: icon-only button, tooltip switch, T key, wide layout", async () => {
  const { readFileSync } = await import("node:fs");
  const chromeJs = readFileSync(new URL("./yt-chrome.js", import.meta.url), "utf8");
  const watchCss = readFileSync(new URL("./styles-watch.css", import.meta.url), "utf8");
  // Button in the bottom bar before mini/PiP/fullscreen, label
  // names the view it switches to.
  assert.match(chromeJs, /\$\("p-full"\)\.before\(p\.cinemaBtn, p\.miniBtn, p\.pipBtn\)/);
  assert.doesNotMatch(chromeJs, /cinemaLabel/);
  assert.match(chromeJs, /setTip\(p\.cinemaBtn, p\.cinema \? "Default view" : "Cinema mode", "T"\)/);
  assert.match(chromeJs, /wireTooltips\(root, shell\)/);
  assert.match(chromeJs, /case "KeyT": toggleCinema\(\); break;/);
  assert.match(chromeJs, /savePrefs\(\{ cinema: P\.cinema \}\)/);
  assert.match(chromeJs, /document\.body\.classList\.toggle\("cinema", !!p\.cinema && !isAndroid\(\)\)/);
  // The APK has no cinema mode: the button is dropped and T does nothing.
  assert.match(chromeJs, /if \(isAndroid\(\)\) p\.cinemaBtn\.remove\(\);/);
  assert.match(chromeJs, /function toggleCinema\(\) \{[\s\S]*?if \(document\.fullscreenElement\) return;[\s\S]*?if \(isAndroid\(\)\) return;/);
  // Wide player across both columns, Up next below it on the right.
  assert.match(watchCss, /body\.cinema \.wp-slot \{[^}]*grid-column: 1 \/ -1/);
  assert.match(watchCss, /body\.cinema \.wp-side \{[^}]*grid-column: 2; grid-row: 2/);
  assert.match(watchCss, /\.controls #p-cinema,/);
  // Fullscreen: button hidden, T is a no-op (windowed layout
  // preference untouched); both return on exit.
  assert.match(watchCss, /#player-root:fullscreen \.controls #p-cinema \{ display: none; \}/);
  assert.match(chromeJs, /function toggleCinema\(\) \{\r?\n(?:.*\r?\n)*?  if \(document\.fullscreenElement\) return;/);
  // On state is CC-style, never the accent colour: the white RVX glyph
  // reversed out on a white badge (rvxOn), white button, small white
  // dot under it.
  const stylesCss = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  assert.match(chromeJs, /const CINEMA_SVG = \(s, on\) => \(on \? rvxOn\("cinema", s\) : icon\("cinema", s\)\);/);
  assert.match(chromeJs, /background:#fff;color:#111/);
  assert.match(chromeJs, /p\.cinemaBtn\.innerHTML = CINEMA_SVG\(18, !!p\.cinema\)/);
  assert.match(stylesCss, /#p-subs\.on, #p-cinema\.on \{ color: #fff; \}/);
  assert.match(stylesCss, /#p-cinema\.on::after \{[^}]*background: #fff/);
});

test("speed steps: presets, then custom range to 8x", () => {
  assert.equal(chrome.nextSpeed(1, 1), 1.25);
  assert.equal(chrome.nextSpeed(2, 1), 2.25);
  assert.equal(chrome.nextSpeed(0.5, -1), 0.5);
  assert.equal(chrome.nextSpeed(8, 1), 8);
  assert.equal(chrome.normalizeSpeed("2x"), 2);
  assert.equal(chrome.normalizeSpeed(99), 8);
});

test("sponsor categories and muted filter", () => {
  const segs = [
    { start: 1, end: 2, category: "sponsor" },
    { start: 3, end: 4, category: "intro" },
    { start: 5, end: 6, category: "sponsor" },
  ];
  assert.deepEqual(chrome.sponsorCategories(segs), ["sponsor", "intro"]);
  assert.equal(chrome.segmentEnabled(segs[0], []), true);
  assert.equal(chrome.segmentEnabled(segs[0], ["sponsor"]), false);
  assert.equal(chrome.segmentEnabled(null, []), false);
});

test("queue step next/prev and ends", () => {
  const q = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(chrome.queueStep(q, "b", 1).id, "c");
  assert.equal(chrome.queueStep(q, "b", -1).id, "a");
  assert.equal(chrome.queueStep(q, "c", 1), null);
  assert.equal(chrome.queueStep(q, "a", -1), null);
  assert.equal(chrome.queueStep([], "a", 1), null);
});

test("liftCues normalises every cue to centred dialogue above the bar", () => {
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n\n" +
    "00:00:03.000 --> 00:00:04.000 line:10% position:5% align:start size:40% region:fred\nSign\n";
  const out = chrome.liftCues(vtt, 84);
  assert.ok(out.includes("00:00:02.000 line:84%,end position:50% align:center size:84%"));
  // YouTube's bottom-left placement is stripped, not kept.
  assert.ok(out.includes("00:00:04.000 line:84%,end position:50% align:center size:84%"));
  assert.ok(!out.includes("align:start"));
  assert.ok(!out.includes("position:5%"));
  assert.ok(!out.includes("region:"));
  assert.ok(!out.includes("line:10%"));
});

test("liftCues folds payloads past two lines into the second line", () => {
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nOne\nTwo\nThree four\n\n" +
    "00:00:05.000 --> 00:00:06.000\nShort\n";
  const out = chrome.liftCues(vtt, 84);
  assert.ok(out.includes("One\nTwo Three four\n"));
  assert.ok(out.includes("Short"));
});

test("cue size is % of player height, measured at player widths", () => {
  // 16:9 players: 640x360, 960x540, 1280x720, fullscreen 1920x1080.
  assert.equal(chrome.cueFontPx("m", 360), 13);
  assert.equal(chrome.cueFontPx("m", 540), 19.4);
  assert.equal(chrome.cueFontPx("m", 720), 25.9);
  assert.equal(chrome.cueFontPx("m", 1080), 38.9);
  assert.equal(chrome.cueFontPx("s", 720), 21.6);
  assert.equal(chrome.cueFontPx("l", 720), 31.7);
  assert.equal(chrome.cueFontPx("xl", 1080), 58.3);
  // Clamps: mini/small stays readable, huge XL bounded.
  assert.equal(chrome.cueFontPx("m", 202), 12);
  assert.equal(chrome.cueFontPx("xl", 2160), 64);
  assert.equal(chrome.cueFontPx("m", 0), 0);
});

test("liftCues strips YouTube STYLE block and <c.color> spans", () => {
  // Embedded ::cue(c.colorE5E5E5)/bgcolor rules beat the page's
  // #video::cue: Colour/Backdrop picks looked dead (harness-
  // measured). They must not survive into the blob track.
  const vtt = "WEBVTT\nKind: captions\nLanguage: en\n\nSTYLE\n" +
    "::cue(c.colorE5E5E5) { color: rgb(229,229,229); }\n" +
    "::cue(c.bgcolor080808) { background-color: rgba(8,8,8,0.75); }\n\n" +
    "00:00:01.000 --> 00:00:04.000 align:start position:0%\n" +
    "<c.colorE5E5E5.bgcolor080808>Hi <i>there</i></c>\n";
  const out = chrome.liftCues(vtt, 72);
  assert.ok(!out.includes("STYLE"));
  assert.ok(!out.includes("colorE5E5E5"));
  assert.ok(!out.includes("bgcolor"));
  assert.ok(!out.includes("<c"));
  assert.ok(out.includes("Hi <i>there</i>")); // emphasis kept
  assert.ok(out.includes("line:72%,end position:50% align:center size:84%"));
});

test("placeCue mirrors liftCues placement on a live cue", () => {
  const cue = {};
  assert.equal(chrome.placeCue(cue, 72), true);
  assert.deepEqual(
    [cue.snapToLines, cue.line, cue.lineAlign, cue.position, cue.positionAlign, cue.align, cue.size],
    [false, 72, "end", 50, "center", "center", 84]);
  chrome.placeCue(cue, 500);
  assert.equal(cue.line, 92); // clamped like liftCues
  assert.equal(chrome.placeCue(null, 84), false);
});

test("cue style css carries px size/colour/edge/backdrop/Bengali fallback", () => {
  const css = chrome.cueStyleCss({ size: "l", color: "yellow", edge: "outline", bg: "solid" }, 720);
  assert.ok(css.includes("font-size:31.7px"));
  assert.ok(!css.includes("vh"));
  assert.ok(css.includes("color:#ffe14d"));
  assert.ok(css.includes("background-color:#000"));
  assert.ok(!css.includes("background:#")); // longhand only
  assert.ok(css.includes("Noto Sans Bengali"));
  // Only ::cue-allowed properties; inner spans recoloured too.
  assert.ok(!css.includes("padding:"));
  assert.ok(!css.includes("border-radius:"));
  assert.ok(css.includes("#video::cue(b),#video::cue(i),#video::cue(u),#video::cue(c)"));
  // Backdrop off / edge off are real values, not omitted.
  const off = chrome.cueStyleCss({ size: "s", color: "cyan", edge: "off", bg: "off" }, 720);
  assert.ok(off.includes("background-color:transparent"));
  assert.ok(off.includes("text-shadow:none"));
  // Before the first player measure: container-height proportion.
  assert.ok(chrome.cueStyleCss({ size: "m" }).includes("3.6cqh"));
});

test("description linkify: urls, timestamps, in-app links, escaping", () => {
  const html = watch.linkifyDescription(
    "Intro 0:00 then 1:02:03 see https://example.com/x. Video https://youtu.be/abc123XYZ <b>no</b>"
  );
  assert.ok(html.includes('data-seek="0"'));
  assert.ok(html.includes('data-seek="3723"'));
  assert.ok(html.includes('href="https://example.com/x"'));
  assert.ok(html.includes('href="#/watch/abc123XYZ"'));
  assert.ok(html.includes("&lt;b&gt;no&lt;/b&gt;"));
  assert.equal(watch.timestampSeconds("2:30"), 150);
  assert.equal(watch.timestampSeconds("2:99"), null);
});

test("watch header pills and up next head", () => {
  const html = watch.renderWatchHeader({
    id: "v1", title: "T", channelId: "UC1", channelName: "Chan",
    viewCount: 1000, likeCount: 2500, publishedTime: "1 day ago",
    channelThumbnails: [], subscriberCount: "10K subscribers",
  });
  for (const id of ["yt-like", "yt-dislike", "yt-share", "yt-save", "yt-download", "yt-subscribe"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.includes("wp-pill"));
  assert.ok(html.includes("2.5K"));
  const head = watch.renderUpNextHead(true);
  assert.ok(head.includes("Up next"));
  assert.ok(head.includes('aria-checked="true"'));
});

test("related video uses AniFam wp-rec shape", () => {
  const html = watch.renderRelatedVideo({
    id: "r1", title: "Next & One", channelName: "Ch", viewCount: 5000,
    durationSecs: 65, thumbnails: [{ url: "https://i/r1.jpg", width: 360, height: 202 }],
  });
  assert.ok(html.includes("wp-rec"));
  assert.ok(html.includes("wp-rec-thumb"));
  assert.ok(html.includes("1:05"));
});

test("resume: fresh click starts 0, only intent resumes", () => {
  // Feed/search/up-next fresh click on the video playing in mini
  // at 0:14: startAt 0 is authoritative, seek to 0 and play.
  assert.deepEqual(chrome.resolveSessionStart({ startAt: 0 }, 14), { seek: 0, play: true });
  // Continue Watching / history intent (?t=): resume there.
  assert.deepEqual(chrome.resolveSessionStart({ startAt: 90 }, 14), { seek: 90, play: true });
  // Mini expand / back-to-player: keep the live position.
  assert.deepEqual(chrome.resolveSessionStart({ startAt: 14, keepPosition: true }, 14), { seek: null, play: null });
  assert.deepEqual(chrome.resolveSessionStart({ startAt: 0, keepPosition: true }, 14), { seek: null, play: null });
  // PiP return carries position + play state explicitly.
  assert.deepEqual(chrome.resolveSessionStart({ startAt: 33, resumePlay: false }, 14), { seek: 33, play: false });
  // Description YouTube link keeps its ?t= intent; plain stays fresh.
  assert.ok(watch.linkifyDescription("see https://youtu.be/abc123XYZ?t=90").includes('href="#/watch/abc123XYZ?t=90"'));
  assert.ok(watch.linkifyDescription("see https://www.youtube.com/watch?v=abc123XYZ&t=1m30s").includes('href="#/watch/abc123XYZ?t=90"'));
  assert.ok(!chrome.resolveSessionStart({ startAt: Number.NaN }, 14).seek);
});

test("picture click toggles chrome, never pauses (AniFam port)", () => {
  assert.equal(chrome.CLICK_MS, 200);
  assert.equal(chrome.IDLE_MS, 1800);
  // Playing or paused, shown chrome hides, hidden chrome returns.
  assert.equal(chrome.pictureClickAction({ mini: false, chromeHidden: false }), "hide-chrome");
  assert.equal(chrome.pictureClickAction({ mini: false, chromeHidden: true }), "show-chrome");
  assert.equal(chrome.pictureClickAction({}), "hide-chrome");
  // Mini keeps AniFam's mini scope: click is play/pause there.
  assert.equal(chrome.pictureClickAction({ mini: true, chromeHidden: false }), "toggle-play");
  assert.equal(chrome.pictureClickAction({ mini: true, chromeHidden: true }), "toggle-play");
  // Ended: click replays (the one exception to the chrome rule).
  assert.equal(chrome.pictureClickAction({ ended: true }), "replay");
  assert.equal(chrome.pictureClickAction({ ended: true, chromeHidden: true }), "replay");
  assert.equal(chrome.pictureClickAction({ mini: true, ended: true }), "toggle-play");
});

test("hidden chrome tap never fires the hidden button, only shows chrome", () => {
  const b = chrome.hiddenChromeTapBlocked;
  // Idle fade / click-hide: centre transport, seek, gear all blocked.
  assert.equal(b({ idle: true, control: true }), true);
  assert.equal(b({ idle: true, chromeHidden: true, control: true }), true);
  assert.equal(b({ chromeHidden: true, control: true }), true);
  // Visible chrome: buttons work.
  assert.equal(b({ control: true }), false);
  // Non-button area: not blocked, picture click toggles instead.
  assert.equal(b({ idle: true, control: false }), false);
  // Back chip / skip pill stay visible in windowed idle: tappable.
  assert.equal(b({ idle: true, control: true, back: true }), false);
  assert.equal(b({ idle: true, control: true, skip: true }), false);
  // But click-hide and fullscreen idle hide them too: blocked.
  assert.equal(b({ idle: true, chromeHidden: true, control: true, back: true }), true);
  assert.equal(b({ idle: true, fullscreen: true, control: true, back: true }), true);
  // Mini, open menu, lock/replay/countdown surfaces: never blocked.
  assert.equal(b({ idle: true, control: true, mini: true }), false);
  assert.equal(b({ idle: true, control: true, menuOpen: true }), false);
  assert.equal(b({ idle: true, chromeHidden: true, control: true, alwaysVisible: true }), false);
});

test("playbackEnded: tail stall counts as ended, mid-video does not", () => {
  const base = { duration: 230, hasPlayed: true };
  assert.equal(chrome.playbackEnded({ ...base, currentTime: 229.85 }), true);
  assert.equal(chrome.playbackEnded({ ...base, currentTime: 229.4, bufferedEnd: 229.45, waiting: true }), true);
  assert.equal(chrome.playbackEnded({ ...base, currentTime: 229.4, bufferedEnd: 229.45 }), false);
  assert.equal(chrome.playbackEnded({ ...base, currentTime: 220, bufferedEnd: 220, waiting: true }), false);
  assert.equal(chrome.playbackEnded({ ...base, currentTime: 229.9, paused: true }), false);
  assert.equal(chrome.playbackEnded({ ...base, currentTime: 229.9, seeking: true }), false);
  assert.equal(chrome.playbackEnded({ duration: 230, currentTime: 229.9 }), false);
});

test("countdown keys: Space replays, Enter advances", () => {
  assert.equal(chrome.countdownKeyAction("Space"), "replay");
  assert.equal(chrome.countdownKeyAction("KeyK"), "replay");
  assert.equal(chrome.countdownKeyAction("Enter"), "advance");
  assert.equal(chrome.countdownKeyAction("KeyN"), null);
});

test("playback surface: one surface, switch stays, PiP close returns mini", () => {
  const t = chrome.surfaceTransition;
  assert.equal(t("watch", "enter-mini"), "mini");
  assert.equal(t("mini", "open-pip"), "pip"); // mini closes
  assert.equal(t("watch", "open-pip"), "pip");
  assert.equal(t("pip", "pip-close"), "mini");
  assert.equal(t("pip", "pip-expand"), "watch");
  assert.equal(t("mini", "open-watch"), "watch");
  assert.equal(t("pip", "open-watch"), "watch");
  assert.equal(t("mini", "switch-video"), "mini");
  assert.equal(t("pip", "switch-video"), "pip");
  assert.equal(t("watch", "switch-video"), "watch");
  assert.equal(t("mini", "close"), null);
});

test("auto-PiP on minimize: playing watch/mini pops out, rest left alone", () => {
  const m = chrome.minimizeAutoPip;
  assert.equal(m({ enabled: true, surface: "watch", playing: true }), "pip");
  assert.equal(m({ enabled: true, surface: "mini", playing: true }), "pip");
  assert.equal(m({ enabled: true, surface: "pip", playing: true }), null); // already floating
  assert.equal(m({ enabled: true, surface: null, playing: true }), null); // no session
  assert.equal(m({ enabled: true, surface: "watch", playing: false }), null); // paused
  assert.equal(m({ enabled: true, surface: "watch", playing: true, ended: true }), null);
  assert.equal(m({ enabled: false, surface: "watch", playing: true }), null); // pref off
  assert.equal(m({ surface: "watch", playing: true }), "pip"); // pref defaults on
});

test("auto-PiP restore: returns to origin surface, manual PiP untouched", () => {
  const r = chrome.restoreAutoPip;
  assert.equal(r({ autoFrom: "watch", surface: "pip" }), "watch");
  assert.equal(r({ autoFrom: "mini", surface: "pip" }), "mini");
  assert.equal(r({ autoFrom: null, surface: "pip" }), null); // opened by hand
  assert.equal(r({ autoFrom: "watch", surface: "mini" }), null); // user closed it to mini
  assert.equal(r({ autoFrom: "watch", surface: "watch" }), null); // user expanded it
  assert.equal(r({}), null);
});

test("playback diagnostics (truth line) is hidden by default, opt-in only", () => {
  const on = chrome.playbackDiagnosticsEnabled;
  assert.equal(on(undefined), false);
  assert.equal(on(null), false);
  assert.equal(on({}), false);
  assert.equal(on({ playbackDiagnostics: false }), false);
  assert.equal(on({ playbackDiagnostics: "on" }), false);
  assert.equal(on({ playbackDiagnostics: true }), true);
});

test("slimPipPayload trims queue/storyboard under cap, keeps streams", () => {
  const big = {
    streams: [{ url: "x".repeat(5000) }],
    subtitles: [{ url: "y".repeat(2000) }],
    storyboard: { spec: "z".repeat(60000) },
    heatmap: { points: "h".repeat(60000) },
    chapters: [{ title: "c".repeat(60000) }],
    queue: Array.from({ length: 200 }, (_, i) => ({ id: String(i), title: "t".repeat(2000) })),
  };
  const out = chrome.slimPipPayload(big, 240 * 1024);
  assert.ok(JSON.stringify(out).length <= 240 * 1024);
  assert.equal(out.streams.length, 1);
  assert.equal(out.subtitles.length, 1);
  const small = { queue: [{ id: "a" }], storyboard: { spec: "s" } };
  assert.deepEqual(chrome.slimPipPayload(small), small);
});

test("withTimeout rejects a hung pip_open and passes a fast one", async () => {
  await assert.rejects(chrome.withTimeout(new Promise(() => {}), 20, "PiP"), /PiP timed out/);
  assert.equal(await chrome.withTimeout(Promise.resolve(7), 1000, "PiP"), 7);
  await assert.rejects(chrome.withTimeout(Promise.reject(new Error("boom")), 1000, "PiP"), /boom/);
});

test("speed/quality boxes show 3 options, rest scroll, custom inside speed box", async () => {
  const { readFileSync } = await import("node:fs");
  const playerCss = readFileSync(new URL("./styles-r22-player.css", import.meta.url), "utf8");
  const pipCss = readFileSync(new URL("./pip.css", import.meta.url), "utf8");
  const pipJs = readFileSync(new URL("./pip.js", import.meta.url), "utf8");
  // Main player: 3-row cap, footer height added for the Speed box.
  assert.match(playerCss, /\.pm-select-menu \{[^}]*max-height: calc\(var\(--pm-select-row\) \* 3/);
  assert.match(playerCss, /\.pm-select-menu\.has-footer \{[^}]*\+ 44px\)/);
  // PiP Option A AniFam sheet: floating, size follows the PiP
  // window (--pip-set-u), 3 rows visible, window never grows.
  assert.match(pipCss, /#pip-settings-sheet \{[^}]*--pip-set-u: clamp\(4\.5px, min\(1\.45vw, 2\.6vh\), 7\.1px\)/);
  assert.match(pipCss, /#pip-settings-sheet \.pip-dropdown-menu,[\s\S]*?max-height: calc\(var\(--pip-set-row\) \* 3/);
  assert.match(pipCss, /#pip-settings-sheet \.pip-dropdown-menu\.has-footer \{[\s\S]*?var\(--pip-set-u\) \* 4\.6\)/);
  assert.doesNotMatch(pipJs, /applySettingsPanelHeight|settingsPanelHeight/);
  assert.match(pipJs, /\$\("pip-settings-sheet"\)\.hidden = false/);
  assert.doesNotMatch(pipJs, /<select id="pip-(speed|quality)-select"/);
  // Custom speed is the Speed dropdown footer in PiP, not outside.
  assert.match(pipJs, /dropdown\("speed"[^;]*customFooter\)/s);
});

test("play another video: floating surfaces switch, watch opens", () => {
  assert.equal(chrome.playAnotherAction("mini"), "switch-mini");
  assert.equal(chrome.playAnotherAction("pip"), "switch-pip");
  assert.equal(chrome.playAnotherAction("watch"), "open-watch");
  assert.equal(chrome.playAnotherAction(null), "open-watch");
  assert.deepEqual(chrome.parseWatchHref("#/watch/abc123XYZ_-?t=90&list=PL1"),
    { id: "abc123XYZ_-", startAt: 90, listId: "PL1" });
  assert.deepEqual(chrome.parseWatchHref("#/watch/abc"),
    { id: "abc", startAt: 0, listId: "" });
  assert.equal(chrome.parseWatchHref("#/shorts/abc"), null);
  assert.equal(chrome.parseWatchHref("#/channel/UC1"), null);
  assert.equal(chrome.parseWatchHref("https://youtu.be/abc"), null);
  assert.equal(chrome.parseWatchHref(""), null);
});

test("PiP poster: small thumb picked, preload bounded and honest", async () => {
  const session = {
    thumb: "https://i/maxres.jpg",
    details: { thumbnails: [
      { url: "https://i/120.jpg", width: 120 },
      { url: "https://i/480.jpg", width: 480 },
      { url: "https://i/1280.jpg", width: 1280 },
    ] },
  };
  assert.equal(chrome.pickPipThumb(session), "https://i/480.jpg");
  assert.equal(chrome.pickPipThumb({ thumb: "https://i/x.jpg", details: {} }), "https://i/x.jpg");
  assert.equal(chrome.pickPipThumb(null), "");
  const fast = () => ({ set src(v) { this._src = v; }, decode: () => Promise.resolve() });
  assert.equal(await chrome.preloadPoster("https://i/480.jpg", { createImage: fast }), true);
  const slow = () => ({ set src(v) { this._src = v; }, decode: () => new Promise(() => {}) });
  const t0 = Date.now();
  assert.equal(await chrome.preloadPoster("https://i/480.jpg",
    { createImage: slow, timeoutMs: 30 }), false);
  assert.ok(Date.now() - t0 < 500, "preload cap must not delay PiP");
  assert.equal(await chrome.preloadPoster("", { createImage: fast }), false);
  const broken = () => ({ set src(v) { this._src = v; }, decode: () => Promise.reject(new Error("x")) });
  assert.equal(await chrome.preloadPoster("https://i/bad.jpg", { createImage: broken }), false);
});

test("cueLines strips tags/entities, drops spacers, folds to two lines", () => {
  assert.deepEqual(chrome.cueLines(["<c.colorE5E5E5>Hi <i>there</i></c>"]), ["Hi there"]);
  assert.deepEqual(chrome.cueLines([" \n[Music]"]), ["[Music]"]);
  assert.deepEqual(chrome.cueLines([" ", ""]), []);
  assert.deepEqual(chrome.cueLines(["Tom &amp; Jerry &#39;show&#39;"]), ["Tom & Jerry 'show'"]);
  // ASR rolling overlap: only the newest cue shows, never doubled.
  assert.deepEqual(chrome.cueLines(["We're no strangers to", "love."]), ["love."]);
  assert.deepEqual(chrome.cueLines(["One\nTwo\nThree four"]), ["One", "Two Three four"]);
  assert.deepEqual(chrome.cueLines([]), []);
  assert.deepEqual(chrome.cueLines(null), []);
});

test("skip silence: sustained silence boosts, sound or cap restores", () => {
  const step = chrome.silenceStep;
  let s = { boosting: false, silentSince: 0, boostSince: 0 };
  s = step(s, 0.001, 1000, true);
  assert.equal(s.boosting, false);
  s = step(s, 0.001, 1500, true);
  assert.equal(s.boosting, false); // 500ms < hold
  s = step(s, 0.001, 1950, true);
  assert.equal(s.boosting, true); // 950ms sustained
  s = step(s, 0.001, 3000, true);
  assert.equal(s.boosting, true); // still silent
  s = step(s, 0.2, 3200, true);
  assert.equal(s.boosting, false); // sound back
  // Speech blip resets the silence clock.
  s = step(s, 0.001, 4000, true);
  s = step(s, 0.2, 4500, true);
  s = step(s, 0.001, 4600, true);
  s = step(s, 0.001, 5400, true);
  assert.equal(s.boosting, false);
  // Boost cap and pause both restore.
  let b = { boosting: true, silentSince: 0, boostSince: 0 };
  assert.equal(step(b, 0.001, chrome.SILENCE_BOOST_MAX_MS + 1, true).boosting, false);
  assert.equal(step(b, 0.001, 100, false).boosting, false);
});

test("pitch factor: semitones to ratio, clamped", () => {
  assert.equal(chrome.pitchFactor(0), 1);
  assert.ok(Math.abs(chrome.pitchFactor(12 - 6) - Math.SQRT2) < 1e-9);
  assert.ok(Math.abs(chrome.pitchFactor(-6) - Math.SQRT1_2) < 1e-9);
  assert.equal(chrome.pitchFactor(99), chrome.pitchFactor(6));
  assert.equal(chrome.pitchFactor("x"), 1);
});

test("fast-seek overlay accumulates same-direction double-taps", () => {
  const acc = chrome.fastSeekAccumulate;
  let a = acc(null, 10, 1000);
  assert.equal(a.total, 10);
  a = acc(a, 10, 1500);
  assert.equal(a.total, 20);
  a = acc(a, 10, 2000);
  assert.equal(a.total, 30);
  a = acc(a, -10, 2200); // direction change resets
  assert.equal(a.total, 10);
  assert.equal(a.dir, -1);
  a = acc(a, -10, 4000); // window passed resets
  assert.equal(a.total, 10);
});
