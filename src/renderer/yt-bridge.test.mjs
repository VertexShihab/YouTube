// Node tests for yt-bridge.js (run: node --test yt-bridge.test.mjs)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "yt-bridge.js"), "utf8");

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    map,
  };
}

function loadWithTauri(invokeImpl, stores = {}) {
  const calls = [];
  const push = (cmd, args) => calls.push(JSON.parse(JSON.stringify({ cmd, args })));
  const window = {
    __TAURI__: {
      core: {
        invoke: async (cmd, args) => {
          push(cmd, args);
          return invokeImpl ? invokeImpl(cmd, args) : { cmd, args };
        }
      },
      event: {
        listen: async () => () => {}
      }
    }
  };
  const sandbox = { window, console, localStorage: stores.localStorage, sessionStorage: stores.sessionStorage };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { youtube: window.youtube, calls };
}

function loadWithoutTauri() {
  const window = {};
  const sandbox = { window, console };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return window.youtube;
}

test("search invokes yt_search with query and continuation", async () => {
  const { youtube, calls } = loadWithTauri();
  await youtube.search("bangla song");
  await youtube.search("bangla song", "TOKEN");
  assert.deepEqual(calls[0], { cmd: "yt_search", args: { query: "bangla song", continuation: null } });
  assert.deepEqual(calls[1], { cmd: "yt_search", args: { query: "bangla song", continuation: "TOKEN" } });
});

test("watch invokes yt_watch with videoId, optional maxHeight and sponsorblock", async () => {
  const { youtube, calls } = loadWithTauri();
  await youtube.watch("abc");
  await youtube.watch("abc", 720, false);
  assert.deepEqual(calls[0], { cmd: "yt_watch", args: { videoId: "abc", maxHeight: null, sponsorblock: null } });
  assert.deepEqual(calls[1], { cmd: "yt_watch", args: { videoId: "abc", maxHeight: 720, sponsorblock: false } });
});

test("home, comments, subscriptions, library, channel call the right commands", async () => {
  const { youtube, calls } = loadWithTauri();
  await youtube.home();
  await youtube.homeContinue("NEXT");
  await youtube.comments("CT");
  await youtube.replies("RT");
  await youtube.subscriptions();
  await youtube.library();
  await youtube.playlist("PL1");
  await youtube.channel("UC1", "shorts");
  assert.deepEqual(calls.map((c) => c.cmd), ["yt_home", "yt_home_continue", "yt_comments", "yt_replies", "yt_subscriptions", "yt_library", "yt_playlist", "yt_channel"]);
  assert.deepEqual(calls[6].args, { playlistId: "PL1", continuation: null });
  assert.deepEqual(calls[7].args, { channelId: "UC1", tab: "shorts", continuation: null });
});

test("action, login, proxy, download, probe commands", async () => {
  const { youtube, calls } = loadWithTauri();
  await youtube.action({ kind: "like", videoId: "v1" });
  await youtube.loginStart();
  await youtube.loginCookie("SID=a; SAPISID=k");
  await youtube.loginCancel();
  await youtube.logout();
  await youtube.streamProxy({ kind: "dash_pair", url: "https://x/v", audioUrl: "https://x/a", label: "1080p", height: 1080, mime: "video/mp4", expiresAt: null });
  await youtube.proxyBase();
  await youtube.sponsorblock("v1");
  await youtube.probeReport();
  await youtube.downloadStart("v1", 720);
  await youtube.downloadList();
  await youtube.downloadRemove("v1");
  await youtube.dataDir();
  await youtube.status();
  await youtube.suggest("ban");
  assert.deepEqual(calls[0], { cmd: "yt_action", args: { action: { kind: "like", videoId: "v1" } } });
  assert.deepEqual(calls[2], { cmd: "yt_login_cookie", args: { cookie: "SID=a; SAPISID=k" } });
  assert.deepEqual(calls[9].args, { videoId: "v1", maxHeight: 720, audioOnly: false, subtitleLang: null, audioItag: null, audioTrackId: null, subtitleLangs: null, subtitleFormat: null, saveThumbnail: null, videoCodec: null, allowedCodecs: null, markWatched: false });
  assert.deepEqual(calls[14].args, { query: "ban" });
});

test("download pause/resume and start options reach the yt commands", async () => {
  const { youtube, calls } = loadWithTauri();
  await youtube.downloadStart("v1", 1080, { audioOnly: true, subtitleLang: "bn", audioItag: 251, audioTrackId: "hi.5" });
  await youtube.downloadStart("v2", 0, { subtitleLang: "" }); // "" = no subtitles, not default
  await youtube.downloadPause("v1");
  await youtube.downloadResume("v1");
  await youtube.downloadCancel("v1");
  assert.deepEqual(calls[0], {
    cmd: "yt_download_start",
    args: { videoId: "v1", maxHeight: 1080, audioOnly: true, subtitleLang: "bn", audioItag: 251, audioTrackId: "hi.5", subtitleLangs: null, subtitleFormat: null, saveThumbnail: null, videoCodec: null, allowedCodecs: null, markWatched: false },
  });
  assert.deepEqual(calls[1].args, { videoId: "v2", maxHeight: null, audioOnly: false, subtitleLang: "", audioItag: null, audioTrackId: null, subtitleLangs: null, subtitleFormat: null, saveThumbnail: null, videoCodec: null, allowedCodecs: null, markWatched: false });
  assert.deepEqual(calls[2], { cmd: "yt_download_pause", args: { id: "v1" } });
  assert.deepEqual(calls[3], { cmd: "yt_download_resume", args: { id: "v1" } });
  assert.deepEqual(calls[4], { cmd: "yt_download_cancel", args: { id: "v1" } });
  const bare = loadWithoutTauri();
  await assert.rejects(() => bare.downloadPause("v1"), /Tauri backend unavailable/);
  await assert.rejects(() => bare.downloadResume("v1"), /Tauri backend unavailable/);
});

test("onDownloadProgress subscribes to yt-download-progress", async () => {
  const events = [];
  const window = {
    __TAURI__: {
      core: { invoke: async () => ({}) },
      event: { listen: async (name) => { events.push(name); return () => {}; } }
    }
  };
  const sandbox = { window, console };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  window.youtube.onDownloadProgress(() => {});
  window.youtube.onDownloadDone(() => {});
  window.youtube.onDownloadError(() => {});
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events, ["yt-download-progress", "yt-download-done", "yt-download-error"]);
});

test("without Tauri every command rejects with the unavailable message", async () => {
  const youtube = loadWithoutTauri();
  await assert.rejects(() => youtube.home(), /Tauri backend unavailable/);
  await assert.rejects(() => youtube.search("x"), /Tauri backend unavailable/);
  await assert.rejects(() => youtube.watch("abc"), /Tauri backend unavailable/);
  await assert.rejects(() => youtube.loginStart(), /Tauri backend unavailable/);
  await youtube.loginCancel();
});

// --- speed/feature round ---
test("search filters reach yt_search; update/proxy/dearrow commands", async () => {
  const { youtube, calls } = loadWithTauri();
  await youtube.search("lofi", null, { filters: { date: "week", duration: "short", type: "video", sort: "views" } });
  assert.deepEqual(calls[0].args.filters, { date: "week", duration: "short", type: "video", sort: "views" });
  await youtube.search("lofi");
  assert.equal(calls[1].args.filters, undefined);
  await youtube.checkUpdate();
  await youtube.setProxy({ enabled: true, type: "http", host: "127.0.0.1", port: 8080 });
  await youtube.dearrow("v1");
  assert.deepEqual(calls.slice(2).map((c) => c.cmd), ["check_update", "yt_set_proxy", "yt_dearrow"]);
  assert.deepEqual(calls[3].args.proxy, { enabled: true, type: "http", host: "127.0.0.1", port: 8080 });
});

// --- integration round: comment/playlist/subs/startup wiring ---
test("postComment/like/playlists/create/add/remove/delete/subs/startup invokes", async () => {
  const { youtube, calls } = loadWithTauri((cmd) =>
    cmd === "yt_playlist_create" ? { id: "PL9", title: "Mix" } : { ok: true });
  await youtube.postComment({ videoId: "v1", text: "hi" });
  await youtube.likeComment("c1");
  await youtube.unlikeComment("c1");
  await youtube.playlists("v1");
  const created = await youtube.createPlaylist("Mix", "v1");
  assert.equal(created.containsVideo, true);
  await youtube.playlistAdd("v1", "PL9");
  await youtube.playlistRemove("v1", "PL9");
  await youtube.playlistDelete("PL9");
  await youtube.subscriptionsExport();
  await youtube.subscriptionsImport([{ channelId: "UC1" }, "UC2", { id: "UC3" }]);
  await youtube.startupMark("first_paint");
  await youtube.diagnosticsLog();
  assert.deepEqual(calls.map((c) => c.cmd), [
    "yt_comment_post", "yt_action", "yt_action", "yt_playlists",
    "yt_playlist_create", "yt_playlist_add", "yt_playlist_remove",
    "yt_playlist_delete", "yt_subscriptions_export", "yt_playlists",
    "yt_subscriptions_import", "startup_mark", "diagnostics_log",
  ]);
  assert.deepEqual(calls[0].args, { createCommentParams: null, videoId: "v1", text: "hi" });
  assert.deepEqual(calls[1].args, { action: { kind: "likeComment", commentId: "c1" } });
  assert.deepEqual(calls[4].args, { title: "Mix", privacy: null, videoId: "v1" });
  assert.deepEqual(calls[10].args, { channelIds: ["UC1", "UC2", "UC3"] });
  assert.deepEqual(calls[11].args, { name: "first_paint" });
});

test("comments is arity-2 and sort resolves to the remembered token", async () => {
  const { youtube, calls } = loadWithTauri((cmd, args) =>
    args.continuation === "TOP"
      ? { comments: [], sortOptions: [
          { label: "Top", token: "TOP", selected: true },
          { label: "Newest", token: "NEW", selected: false }] }
      : { comments: [] });
  assert.equal(youtube.comments.length, 2);
  const page = await youtube.comments("TOP");
  assert.equal(page.sortContinuations.top, "TOP");
  assert.equal(page.sortContinuations.newest, "NEW");
  await youtube.comments("TOP", "newest");
  assert.equal(calls[1].args.continuation, "NEW");
  const fresh = loadWithTauri();
  await assert.rejects(() => fresh.youtube.comments("TOP", "newest"), /not available/);
});

test("invalidateWatch exists with and without Tauri and never invokes", async () => {
  const { youtube, calls } = loadWithTauri();
  await youtube.invalidateWatch("vid1");
  assert.deepEqual(calls, []);
  const bare = loadWithoutTauri();
  await bare.invalidateWatch("vid1"); // resolves, does not reject
});

test("setIncognito syncs to the backend; boot re-syncs a kept flag", async () => {
  const { youtube, calls } = loadWithTauri(() => true);
  await youtube.setIncognito(true);
  await youtube.setIncognito(false);
  assert.deepEqual(calls, [
    { cmd: "yt_set_incognito", args: { on: true } },
    { cmd: "yt_set_incognito", args: { on: false } },
  ]);
  const kept = loadWithTauri(() => true, { sessionStorage: fakeStorage({ "yt.incognito": "on" }) });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(kept.calls, [{ cmd: "yt_set_incognito", args: { on: true } }]);
});

test("logout clears account residue keys, keeps local user data", async () => {
  const localStorage = fakeStorage({
    "youtube.account-disk.v1": "{}", "youtube.continue-disk.v1": "{}",
    "yt.local-subscriptions.v1": "[]", "yt.local-playlists.v1": "[]",
    "yt.session.v1": "{}", "youtube.watch-positions": "{}", "yt.queue.v1": "{}",
  });
  const { youtube } = loadWithTauri(() => ({ signedIn: false }), { localStorage });
  await youtube.logout();
  for (const key of ["youtube.account-disk.v1", "youtube.continue-disk.v1",
    "yt.local-subscriptions.v1", "yt.local-playlists.v1", "yt.session.v1"]) {
    assert.equal(localStorage.getItem(key), null, key);
  }
  assert.equal(localStorage.getItem("youtube.watch-positions"), "{}");
  assert.equal(localStorage.getItem("yt.queue.v1"), "{}");
});

test("playlistsExport pages every playlist and stashes the video lists", async () => {
  const localStorage = fakeStorage();
  const { youtube, calls } = loadWithTauri((cmd, args) => {
    if (cmd === "yt_playlists") return [{ id: "PL1", title: "One", author: "Me" }, { id: "PL2", title: "Two", author: "Me" }];
    if (cmd === "yt_playlist" && args.playlistId === "PL1" && !args.continuation) {
      return { videos: [{ id: "a", title: "A" }], continuation: "NEXT" };
    }
    if (cmd === "yt_playlist" && args.playlistId === "PL1") return { videos: [{ id: "b", title: "B" }], continuation: null };
    if (cmd === "yt_playlist") return { videos: [{ id: "c", title: "C" }], continuation: null };
    return {};
  }, { localStorage });
  const out = await youtube.playlistsExport();
  assert.deepEqual(JSON.parse(JSON.stringify(out.map((p) => [p.id, p.videos.map((v) => v.id)]))), [["PL1", ["a", "b"]], ["PL2", ["c"]]]);
  const stashed = JSON.parse(localStorage.getItem("yt.local-playlists.v1"));
  assert.deepEqual(stashed.map((p) => p.videos.map((v) => v.id)), [["a", "b"], ["c"]]);
  assert.ok(calls.some((c) => c.cmd === "yt_playlist" && c.args.continuation === "NEXT"));
});

test("subscriptionsExport refreshes playlist videos before resolving", async () => {
  const localStorage = fakeStorage();
  const { youtube } = loadWithTauri((cmd) => {
    if (cmd === "yt_subscriptions_export") return { channels: [{ channelId: "UC1" }] };
    if (cmd === "yt_playlists") return [{ id: "PL1", title: "One", author: "Me" }];
    if (cmd === "yt_playlist") return { videos: [{ id: "a", title: "A" }], continuation: null };
    return {};
  }, { localStorage });
  const result = await youtube.subscriptionsExport();
  assert.deepEqual(JSON.parse(JSON.stringify(result.channels)), [{ channelId: "UC1" }]);
  const stashed = JSON.parse(localStorage.getItem("yt.local-playlists.v1"));
  assert.deepEqual(stashed[0].videos.map((v) => v.id), ["a"]);
});

test("downloads folder, storage and clear-cache commands (features 5/8)", async () => {
  const { youtube, calls } = loadWithTauri((cmd) => {
    if (cmd === "yt_clear_cache") return { clearedBytes: 1234 };
    if (cmd === "yt_storage_info") return { downloadsBytes: 10, cacheBytes: 5, appDataBytes: 20 };
    return { changed: true, downloadsDir: "D:\\Videos" };
  });
  const changed = await youtube.downloadsFolderChange();
  assert.equal(changed.downloadsDir, "D:\\Videos");
  await youtube.downloadsFolderReset();
  const info = await youtube.storageInfo();
  assert.equal(info.downloadsBytes, 10);
  const cleared = await youtube.clearCache();
  assert.equal(cleared.backendClearedBytes, 1234);
  assert.ok(cleared.clearedBytes >= 1234);
  assert.deepEqual(calls.map((c) => c.cmd), [
    "yt_downloads_folder_change",
    "yt_downloads_folder_reset",
    "yt_storage_info",
    "yt_clear_cache",
  ]);
  const bare = loadWithoutTauri();
  await assert.rejects(bare.downloadsFolderChange());
  await assert.rejects(bare.storageInfo());
  await assert.rejects(bare.clearCache());
  assert.equal(await bare.localCacheBytes(), 0);
});

test("audit: logout also clears qoe/shorts/avatars/backdrop; login clears only when signed in", async () => {
  const seed = {
    "yt.qoe": "[]", "yt.shorts-launch.v1": "{}", "youtube.channel-avatars.v1": "[]",
    "youtube.accent.bg": "https://i.ytimg.com/vi/x/hq.jpg", "yt.local-subscriptions.v1": "[]",
  };
  const out = fakeStorage(seed);
  await loadWithTauri(() => ({ signedIn: false }), { localStorage: out }).youtube.logout();
  for (const k of Object.keys(seed)) assert.equal(out.getItem(k), null, k);
  const cancelled = fakeStorage(seed);
  await loadWithTauri(() => ({ signedIn: false }), { localStorage: cancelled }).youtube.loginStart();
  assert.equal(cancelled.getItem("yt.local-subscriptions.v1"), "[]");
  const signedIn = fakeStorage(seed);
  await loadWithTauri(() => ({ signedIn: true }), { localStorage: signedIn }).youtube.loginStart();
  assert.equal(signedIn.getItem("yt.local-subscriptions.v1"), null);
});

test("audit: playlistsExport never wipes stored videos on empty/failed fetch", async () => {
  const stash = JSON.stringify([{ id: "PL1", title: "One", author: "Me",
    videos: [{ id: "a", title: "A", channelName: "", channelId: "", thumb: "t.jpg", durationSecs: 1, isShort: false }] }]);
  const empty = fakeStorage({ "yt.local-playlists.v1": stash });
  await loadWithTauri((cmd) => (cmd === "yt_playlists" ? [] : {}), { localStorage: empty }).youtube.playlistsExport();
  assert.equal(empty.getItem("yt.local-playlists.v1"), stash);
  const failed = fakeStorage({ "yt.local-playlists.v1": stash });
  const out = await loadWithTauri((cmd) => {
    if (cmd === "yt_playlists") return [{ id: "PL1", title: "One", author: "Me" }];
    throw new Error("offline");
  }, { localStorage: failed }).youtube.playlistsExport();
  assert.deepEqual(JSON.parse(JSON.stringify(out[0].videos)), []);
  const kept = JSON.parse(failed.getItem("yt.local-playlists.v1"));
  assert.deepEqual(kept[0].videos.map((v) => [v.id, v.thumb]), [["a", "t.jpg"]]);
});
