// Node tests for yt-downloads.js + yt-data.js (round 7).
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
globalThis.document = {
  documentElement: { dataset: {}, classList: { add: () => {}, remove: () => {}, contains: () => false }, style: { setProperty: () => {}, removeProperty: () => {} }, setAttribute: () => {}, removeAttribute: () => {} },
  body: { classList: { toggle: () => {}, contains: () => false } },
};
const dl = await import("./yt-downloads.js");
const data = await import("./yt-data.js");

test("progressMeta and progressPct are honest about unknown totals", () => {
  assert.equal(dl.progressPct({ done: 50, total: 200 }), 25);
  assert.equal(dl.progressPct({ done: 50, total: 0 }), 0);
  assert.match(dl.progressMeta({ done: 0, total: 0, state: "downloading" }), /Starting/);
  assert.match(dl.progressMeta({ done: 1048576, total: 2097152, state: "downloading", speedBps: 1048576 }), /50%.*1\.00 MB\/s.*1s left/);
});

test("groupCompleted groups by channel with byte totals", () => {
  const groups = dl.groupCompleted([
    { id: "a", channel: "Chan A", bytes: 100 },
    { id: "b", channel: "Chan B", bytes: 50 },
    { id: "c", channel: "Chan A", bytes: 25 },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[0].bytes, 125);
});

test("downloadQualityChoices: downloadable heights best first, no HLS", () => {
  const choices = dl.downloadQualityChoices([
    { kind: "dash_pair", height: 720 },
    { kind: "dash_pair", height: 1080 },
    { kind: "dash_pair", height: 720 },
    { kind: "hls", height: 2160 },
    { kind: "progressive", height: 360 },
  ]);
  assert.deepEqual(choices.map((c) => c.height), [1080, 720, 360]);
  assert.equal(dl.defaultDownloadHeight(choices, 720), 720);
  assert.equal(dl.defaultDownloadHeight(choices, 144), 360);
});

test("size line: contentLength, bitrate estimate, audio-only, unknown", () => {
  assert.match(dl.downloadSizeLine([{ kind: "dash_pair", height: 720 }], 720), /not known/);
  assert.match(
    dl.downloadSizeLine([{ kind: "dash_pair", height: 720, contentLength: 10485760 }], 720),
    /10\.0 MB for the video, plus the audio/
  );
  // 8 Mbit/s for 100 s = 100 MB.
  assert.equal(dl.streamSizeEstimate({ bitrate: 8000000 }, 100), 100000000);
  assert.match(
    dl.downloadSizeLine([{ kind: "progressive", height: 360, bitrate: 8000000 }], 360, { durationSecs: 100 }),
    /audio included/
  );
  assert.match(dl.downloadSizeLine([], 720, { audioOnly: true }), /Audio only/);
  // 4K choice carries resolution/bitrate; total includes audio.
  const choices = dl.downloadQualityChoices([
    { kind: "dash_pair", height: 2160, width: 3840, label: "2160p", bitrate: 16600000, audioBitrate: 128000, contentLength: 100000000 },
    { kind: "dash_pair", height: 1440, width: 2560, label: "1440p", bitrate: 6800000, audioBitrate: 128000 },
  ]);
  assert.equal(choices[0].label, "2160p 4K");
  assert.equal(choices[1].label, "1440p HD");
  assert.equal(dl.formatBitrate(16600000), "16.6 Mbps");
  assert.equal(dl.formatBitrate(128000), "128 kbps");
  assert.equal(dl.downloadChoiceBytes(choices[0], 100), 100000000 + 1600000);
  assert.match(
    dl.downloadSizeLine([choices[0].stream], 2160, { durationSecs: 100 }),
    /total/);
  assert.match(
    dl.downloadSizeLine([choices[0].stream], 2160, { audioOnly: true, durationSecs: 100 }),
    /Audio only · 128 kbps/);
});

test("progressMeta per state: queued/paused/error/interrupted + speed/eta", () => {
  assert.equal(dl.formatSpeed(512 * 1024), "512 KB/s");
  assert.equal(dl.formatSpeed(5.2 * 1024 * 1024), "5.20 MB/s");
  assert.equal(dl.formatEta({ done: 0, total: 200, speedBps: 100 }), "2s left");
  assert.match(dl.progressMeta({ state: "queued", done: 1048576, total: 0 }, 2), /Waiting · #2 in line/);
  assert.match(dl.progressMeta({ state: "paused", done: 50, total: 100, quality: 720 }), /Paused · 50%.*720p/);
  assert.match(dl.progressMeta({ state: "error", done: 50, total: 100, error: "network: boom https://x/y?sig=1" }), /Failed — boom/);
  assert.match(dl.progressMeta({ state: "interrupted", done: 50, total: 100 }), /Interrupted · 50%/);
});

test("renderDownloadsPage: AniFam cards, parked resume, grouped completed", () => {
  const html = dl.renderDownloadsPage(
    [
      { id: "v1", title: "Saved <One>", channel: "Chan", durationSecs: 90, bytes: 1048576, audioPath: "/x.m4a", complete: true, quality: 720, subtitlePath: "/x.sub.vtt", subtitleLang: "en" },
      { id: "v3", title: "Parked", channel: "Chan", bytes: 25, totalBytes: 100, complete: false, state: "paused", quality: 1080 },
      { id: "v4", title: "Song", channel: "Chan", bytes: 10, complete: true, audioOnly: true },
    ],
    [
      { id: "v2", title: "Busy", channel: "Chan", done: 50, total: 100, state: "downloading", speedBps: 1048576 },
      { id: "v5", title: "Waiting one", channel: "Chan", done: 0, total: 0, state: "queued", queuePos: 1 },
    ]
  );
  assert.ok(html.includes("yt-download-pause"), "downloading/queued can pause");
  assert.ok(html.includes("yt-download-resume"), "parked can resume");
  assert.ok(html.includes("yt-download-cancel"));
  assert.ok(html.includes("Pause all") && html.includes("Resume all") && html.includes("Cancel all"));
  assert.ok(html.includes("#1 in line"));
  assert.ok(html.includes("Paused · 25%"));
  assert.ok(html.includes('href="#/downloads/play/v1"'));
  assert.ok(!html.includes('href="#/downloads/play/v3"'), "parked has no Play");
  assert.ok(html.includes("Audio only"));
  assert.ok(html.includes("Subtitles en"));
  assert.ok(html.includes("Saved &lt;One&gt;"));
  assert.ok(html.includes("Open folder"));
  assert.ok(html.includes("2 saved"), "only complete counted as saved");
});

test("active registry: queue/pause/error park, cancel drops, bar monotonic", () => {
  dl.clearActiveDownloads();
  dl.registerActiveDownload({ id: "x1", title: "T", channel: "C", quality: 720 });
  assert.equal(dl.listActiveDownloads()[0].state, "queued");
  dl.noteDownloadProgress({ videoId: "x1", done: 90, total: 100, state: "downloading", speedBps: 1000 });
  // Audio size joins the total: percent must not run backwards.
  dl.noteDownloadProgress({ videoId: "x1", done: 95, total: 200, state: "downloading", speedBps: 1000 });
  assert.equal(dl.listActiveDownloads()[0].pct, 90);
  dl.noteDownloadProgress({ videoId: "x1", done: 95, total: 200, state: "paused" });
  assert.equal(dl.listActiveDownloads()[0].state, "paused");
  assert.equal(dl.listActiveDownloads()[0].speedBps, 0);
  dl.noteDownloadError({ videoId: "x1", error: "network: down" });
  assert.equal(dl.listActiveDownloads()[0].state, "error", "failure parks, never vanishes");
  dl.noteDownloadError({ videoId: "x1", error: "cancelled", cancelled: true });
  assert.equal(dl.listActiveDownloads().length, 0);
  dl.registerActiveDownload({ id: "x2", title: "T2" });
  dl.noteDownloadDone({ id: "x2" });
  assert.equal(dl.listActiveDownloads().length, 0);
});

test("entryToProgress + groupCompleted skip incomplete", () => {
  const p = dl.entryToProgress({ id: "a", title: "A", bytes: 25, totalBytes: 100, state: "error", error: "x", quality: 480 });
  assert.equal(p.state, "error");
  assert.equal(p.pct, 25);
  assert.equal(dl.entryToProgress({ id: "b", state: "weird" }).state, "interrupted");
  const groups = dl.groupCompleted([
    { id: "a", channel: "C", bytes: 1, complete: false },
    { id: "b", channel: "C", bytes: 2, complete: true },
  ]);
  assert.equal(groups[0].items.length, 1);
});

function fakeStore(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    map,
  };
}

test("backup round-trip: allowlist only, no planted keys", () => {
  const store = fakeStore({
    "youtube.theme": "dark",
    "yt.max-height": "720",
    "youtube.session-cookie": "secret-value",
    "unrelated": "x",
  });
  const backup = data.buildBackup(store);
  assert.equal(backup.settings["youtube.theme"], "dark");
  assert.ok(!("youtube.session-cookie" in backup.settings));
  assert.ok(!JSON.stringify(backup).includes("secret-value"));

  const target = fakeStore();
  const parsed = data.parseBackup({
    ...backup,
    settings: { ...backup.settings, "evil.key": "planted", "youtube.font": 42 },
  });
  const count = data.applyBackup(parsed, target);
  assert.equal(target.map.get("youtube.theme"), "dark");
  assert.equal(target.map.get("yt.max-height"), "720");
  assert.ok(!target.map.has("evil.key"));
  assert.ok(!target.map.has("youtube.font")); // non-string dropped
  assert.equal(count, 2);
});

test("parseBackup rejects foreign and newer files", () => {
  assert.throws(() => data.parseBackup({ hello: 1 }), /not a YouTube backup/);
  assert.throws(
    () => data.parseBackup({ format: data.BACKUP_FORMAT, version: 99, settings: { "youtube.theme": "dark" } }),
    /newer version/
  );
  assert.throws(
    () => data.parseBackup({ format: data.BACKUP_FORMAT, version: 1, settings: {} }),
    /no settings/
  );
});

test("backup: version must be a real integer, missing prefs carried", () => {
  for (const version of [undefined, 0, -1, "x", 1.5]) {
    assert.throws(
      () => data.parseBackup({ format: data.BACKUP_FORMAT, version, settings: { "youtube.theme": "dark" } }),
      /not a YouTube backup/,
      `version ${version}`
    );
  }
  const store = fakeStore({
    "yt.shorts-muted": "1",
    "yt.subs-channels-view": "list",
    "yt.subtitle-delay-ms": "250",
    "yt.bandwidth": "999",
  });
  const backup = data.buildBackup(store);
  assert.equal(backup.settings["yt.shorts-muted"], "1");
  assert.equal(backup.settings["yt.subs-channels-view"], "list");
  assert.equal(backup.settings["yt.subtitle-delay-ms"], "250");
  assert.ok(!("yt.bandwidth" in backup.settings), "measured cache is not a preference");
});

test("backup: apply counts only real writes, oversized named as omitted", () => {
  const parsed = data.parseBackup({
    format: data.BACKUP_FORMAT, version: 1,
    settings: { "youtube.theme": "dark" },
  });
  assert.throws(() => data.applyBackup(parsed, null), /nothing was imported/);
  const broken = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => {} };
  assert.throws(() => data.applyBackup(parsed, broken), /nothing was imported/);
  const store = fakeStore({ "youtube.theme": "x".repeat(300000), "yt.max-height": "720" });
  const backup = data.buildBackup(store);
  assert.deepEqual(backup.omitted, ["youtube.theme"]);
  assert.equal(backup.settings["yt.max-height"], "720");
});

test("pause/resume/cancel/start-options go through the bridge api", async () => {
  const calls = [];
  const api = {
    downloadPause: async (id) => { calls.push(["pause", id]); return true; },
    downloadResume: async (id) => { calls.push(["resume", id]); return true; },
    downloadCancel: async (id) => { calls.push(["cancel", id]); return true; },
    downloadStart: async (videoId, height, opts) => { calls.push(["start", videoId, height, opts]); return videoId; },
  };
  assert.equal(await dl.downloadPause(api, "v1"), true);
  assert.equal(await dl.downloadResume(api, "v1"), true);
  assert.equal(await dl.downloadCancel(api, "v1"), true);
  await dl.downloadStartEx(api, "v1", 720, { audioOnly: true, subtitleLang: "bn", audioItag: 251, audioTrackId: "hi.5" });
  await dl.downloadStartEx(api, "v2", 0, { subtitleLang: "" }); // "" = no subtitles
  await dl.downloadStartEx(api, "v3", 360); // defaults: video, backend subtitle pick
  assert.deepEqual(calls, [
    ["pause", "v1"],
    ["resume", "v1"],
    ["cancel", "v1"],
    ["start", "v1", 720, { audioOnly: true, subtitleLang: "bn", audioItag: 251, audioTrackId: "hi.5" }],
    ["start", "v2", 0, { audioOnly: false, subtitleLang: "", audioItag: null, audioTrackId: null }],
    ["start", "v3", 360, { audioOnly: false, subtitleLang: null, audioItag: null, audioTrackId: null }],
  ]);
  // An api without the bridge methods: resume reports false so the
  // caller can fresh-start; the rest fail loudly, never silently.
  assert.equal(await dl.downloadResume({}, "v1"), false);
  await assert.rejects(() => dl.downloadPause({}, "v1"), /updated backend/);
  await assert.rejects(() => dl.downloadCancel({}, "v1"), /unavailable/);
  await assert.rejects(() => dl.downloadStartEx({}, "v1", 720), /updated backend/);
});

test("subtitle tracks for the modal: dedupe, no auto-translated, backend default", () => {
  const tracks = dl.downloadSubtitleTracks([
    { languageCode: "bn", name: "Bengali", kind: "", isAutoGenerated: false },
    { languageCode: "en", name: "English (auto-generated)", kind: "asr", isAutoGenerated: true },
    { languageCode: "en", name: "English", kind: "", isAutoGenerated: false },
    { languageCode: "hi", name: "Hindi (auto-translated)", kind: "asr-translated", isAutoGenerated: true },
    { name: "No code", kind: "" },
  ]);
  assert.deepEqual(tracks.map((t) => t.languageCode), ["bn", "en"]);
  assert.equal(tracks[1].name, "English", "manual beats ASR for the same language");
  // Preselect mirrors the backend: English manual first, even when
  // another track is listed first.
  assert.equal(dl.defaultSubtitleLang(tracks), "en");
  assert.equal(dl.defaultSubtitleLang([
    { languageCode: "bn", name: "Bengali", isAutoGenerated: false },
    { languageCode: "hi", name: "Hindi", isAutoGenerated: false, isDefault: true },
  ]), "hi");
  assert.equal(dl.defaultSubtitleLang([
    { languageCode: "bn", name: "Bengali (auto)", isAutoGenerated: true },
  ]), "bn");
  assert.equal(dl.defaultSubtitleLang([]), "");
  assert.deepEqual(dl.downloadSubtitleTracks(undefined), []);
});

test("downloadModalSize follows the player, AniFam roomy", () => {
  // Fullscreen 1920x1080 player: capped roomy, never huge.
  assert.deepEqual(dl.downloadModalSize({ width: 1920, height: 1080 }, { width: 1920, height: 1080 }),
    { width: 500, maxHeight: 680 });
  // Windowed watch slot 900x506: 52% width; height takes what
  // the open list needs, capped by the viewport, not the player.
  assert.deepEqual(dl.downloadModalSize({ width: 900, height: 506 }, { width: 1400, height: 900 }),
    { width: 468, maxHeight: 680 });
  // Small player: floor width, viewport-capped height.
  assert.deepEqual(dl.downloadModalSize({ width: 480, height: 270 }, { width: 800, height: 600 }),
    { width: 400, maxHeight: 552 });
  // No player: AniFam-sized default.
  assert.deepEqual(dl.downloadModalSize(null, { width: 1400, height: 900 }),
    { width: 460, maxHeight: 680 });
  // Narrow viewport wins over the floor.
  assert.equal(dl.downloadModalSize({ width: 900, height: 506 }, { width: 320, height: 600 }).width, 294);
});

test("audio choices: every rendition, default preselected, exact size", () => {
  // Live VISIONOS probe shape (dQw4w9WgXcQ): five renditions.
  const stream = {
    kind: "dash_pair", height: 720, audioUrl: "https://x/a140",
    audioItag: 140, audioBitrate: 130677, audioMime: 'audio/mp4; codecs="mp4a.40.2"',
    audioOptions: [
      { itag: 139, bitrate: 50152, mime: 'audio/mp4; codecs="mp4a.40.5"', codec: "AAC", contentLength: 1300631 },
      { itag: 140, bitrate: 130677, mime: 'audio/mp4; codecs="mp4a.40.2"', codec: "AAC", contentLength: 3449447 },
      { itag: 249, bitrate: 49496, mime: 'audio/webm; codecs="opus"', codec: "Opus", contentLength: 1231355 },
      { itag: 250, bitrate: 65508, mime: 'audio/webm; codecs="opus"', codec: "Opus", contentLength: 1628559 },
      { itag: 251, bitrate: 136544, mime: 'audio/webm; codecs="opus"', codec: "Opus", contentLength: 3433755 },
    ],
  };
  const choices = dl.downloadAudioChoices([stream]);
  assert.deepEqual(choices.map((c) => c.itag), [251, 140, 250, 139, 249]);
  assert.deepEqual(choices.map((c) => c.label),
    ["137 kbps · Opus", "131 kbps · AAC", "66 kbps · Opus", "50 kbps · AAC", "49 kbps · Opus"]);
  assert.equal(choices.find((c) => c.isDefault).itag, 140);
  assert.equal(dl.downloadAudioChoiceBytes(choices[0], 213), 3433755);
  assert.match(
    dl.downloadSizeLine([stream], 720, { audioOnly: true, audioChoice: choices[0] }),
    /Audio only · 137 kbps · Opus · about 3\.3 MB/);
  // Legacy payload without options synthesizes its one rendition.
  const legacy = dl.downloadAudioChoices([
    { kind: "dash_pair", audioUrl: "https://x/a", audioBitrate: 128000 },
  ]);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].label, "128 kbps");
  assert.equal(dl.audioBadge({ audioBitrate: 136544, audioMime: "audio/webm; codecs=\"opus\"" }), "137 kbps Opus");
});

test("confirmation is an animated icon with no visible text", () => {
  const html = dl.downloadConfirmationHtml("started", "Download started");
  assert.match(html, /class="df-disc"/);
  assert.match(html, /class="df-ring"/);
  assert.match(html, /class="df-tick"/);
  assert.doesNotMatch(html, /accent|dl-confirm/);
  assert.match(html, /aria-label="Download started"/);
  const visible = html.replace(/<[^>]+>/g, "").trim();
  assert.equal(visible, "");
  assert.match(dl.downloadConfirmationHtml("already", "Already downloaded"), /df-tick/);
});

test("subtitle switch owns none: AniFam toggle, language box only while on", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./yt-downloads.js", import.meta.url), "utf8");
  assert.match(src, /id="yt-dl-subs-switch" role="switch"/);
  assert.match(src, /aria-label="Download subtitles"/);
  assert.match(src, /Subtitles <span class="dl-subs-with">with this video<\/span>/);
  assert.match(src, /id="yt-dl-subtitles-box"\$\{subsOn \? "" : " hidden"\}/);
  assert.match(src, /subtitleLang = ""; \/\/ off = no subtitles/);
  assert.match(src, /setBoxOpen\(sBtn, sList, true\)/);
  assert.doesNotMatch(src, /\{ value: "", label: "None" \}/);
});
