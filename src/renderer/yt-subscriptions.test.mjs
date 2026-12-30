// Node tests for yt-subscriptions.js pure helpers + rendering.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
globalThis.document = {
  documentElement: { dataset: {}, classList: { add: () => {}, remove: () => {}, contains: () => false }, style: { setProperty: () => {}, removeProperty: () => {} }, setAttribute: () => {}, removeAttribute: () => {} },
  body: { classList: { toggle: () => {}, contains: () => false } },
};
const subs = await import("./yt-subscriptions.js");

const channel = (over = {}) => ({
  id: "UC1",
  title: "Afnan The Horror World",
  handle: "@AfnanTheHorrorWorldBD",
  thumbnails: [{ url: "https://yt3.ggpht.com/a.jpg", width: 88, height: 88 }],
  subscribers: "1.2M subscribers",
  notificationLevel: "personalized",
  notificationParams: { all: "PA", personalized: "PP", none: "PN" },
  ...over,
});

test("describeChannelMenu marks current bell and disables unserved levels", () => {
  const items = subs.describeChannelMenu(channel());
  const bell = items.filter((i) => i.action === "bell");
  assert.deepEqual(bell.map((i) => i.label), ["All", "Personalized", "None"]);
  assert.equal(bell[1].selected, true);
  assert.equal(bell[1].hint, "Current");
  assert.ok(bell.every((i) => !i.disabled));
  assert.equal(items.at(-1).action, "unsubscribe");
  assert.equal(items.at(-1).danger, true);

  const noParams = subs.describeChannelMenu(channel({ notificationLevel: null, notificationParams: {} }));
  assert.ok(noParams.filter((i) => i.action === "bell").every((i) => i.disabled && i.hint === "Unavailable"));
});

test("renderChannelRow is one row with See all and channel links", () => {
  const html = subs.renderChannelRow([channel(), channel({ id: "UC2", title: "Dream" })]);
  assert.ok(html.includes("yt-sub-row"));
  assert.ok(html.includes('href="#/subscriptions/channels"'));
  assert.ok(html.includes("See all"));
  assert.ok(html.includes('href="#/channel/UC1"'));
  assert.ok(html.includes("Afnan The Horror World"));
  assert.ok(html.includes('data-channel-menu="UC1"'));
  assert.ok(html.includes("Notifications: Personalized"));
  assert.equal(subs.renderChannelRow([]), "");
});

test("renderSubscriptionsPage puts the channel row above the feed", () => {
  const html = subs.renderSubscriptionsPage({
    channels: [channel()],
    videos: [
      { id: "v1", title: "Horror Night", channelName: "Afnan", channelId: "UC1", thumbnails: [] },
      { id: "s1", title: "A Short", isShort: true, thumbnails: [] },
    ],
    continuation: "NEXT",
  });
  assert.ok(html.indexOf("yt-sub-channels") < html.indexOf("data-subs-videos"));
  assert.ok(html.includes("Horror Night"));
  assert.ok(html.includes('href="#/watch/v1"'));
  // Shorts in the feed open the Shorts player.
  assert.ok(html.includes('href="#/shorts/s1"'));
  assert.ok(html.includes("data-subs-sentinel"));
  const empty = subs.renderSubscriptionsPage({ channels: [], videos: [] });
  assert.ok(empty.includes("No subscription videos yet"));
});

test("renderAllChannelsPage grid/list, filter, count, bell state", () => {
  const grid = subs.renderAllChannelsPage([channel()], { view: "grid", continuation: "MORE" });
  assert.ok(grid.includes("All channels"));
  assert.ok(grid.includes("yt-sub-cards grid"));
  assert.ok(grid.includes("yt-sub-filter"));
  assert.ok(grid.includes("@AfnanTheHorrorWorldBD"));
  assert.ok(grid.includes("Notifications: Personalized"));
  assert.ok(grid.includes("data-channels-sentinel"));
  const list = subs.renderAllChannelsPage([channel()], { view: "list" });
  assert.ok(list.includes("yt-sub-cards list"));
  assert.ok(!list.includes("data-channels-sentinel"));
});

test("dedupeAppendChannels and channelsFromVideos", () => {
  const added = subs.dedupeAppendChannels([channel()], [channel(), channel({ id: "UC2" }), { title: "no id" }]);
  assert.deepEqual(added.map((c) => c.id), ["UC2"]);
  const derived = subs.channelsFromVideos([
    { channelId: "UC1", channelName: "One" },
    { channelId: "UC1", channelName: "One again" },
    { channelId: "UC2", channelName: "Two" },
    { title: "no channel" },
  ]);
  assert.deepEqual(derived.map((c) => c.id), ["UC1", "UC2"]);
  assert.equal(derived[0].notificationLevel, null);
});

test("normalizeChannel rejects unknown bell levels", () => {
  assert.equal(subs.normalizeChannel(channel({ notificationLevel: "loud" })).notificationLevel, null);
  assert.equal(subs.bellLabel("all"), "All");
  assert.equal(subs.bellLabel(null), "");
});

test("skeletons carry exact card geometry, not the 82px poster thumb", () => {
  const page = subs.skeletonSubscriptionsPage();
  assert.ok(page.includes("Subscriptions"));
  assert.ok(page.includes("yt-sub-channels"), "channel row reserved");
  assert.ok(page.includes("width:64px;height:64px"), "chip avatar disc");
  assert.ok(page.includes("aspect-ratio:16/9"), "16:9 skeleton thumb");
  assert.ok(page.includes("min-height:85px"), "card body reserved");
  const all = subs.skeletonAllChannelsPage("list");
  assert.ok(all.includes("yt-sub-cards list"));
  assert.ok(all.includes("width:52px;height:52px"), "channel card avatar disc");
});

test("channel avatars carry the fallback name for broken URLs", () => {
  const chip = subs.renderChannelChip(channel());
  assert.ok(chip.includes('data-ava-name="Afnan The Horror World"'));
  const card = subs.renderChannelCard(channel());
  assert.ok(card.includes('data-ava-name="Afnan The Horror World"'));
  const noThumb = subs.renderChannelChip(channel({ thumbnails: [] }));
  assert.ok(noThumb.includes("yt-initial"), "no URL still renders the initial disc");
  // Animated avatar: primary src drops static -k-…-rj params,
  // served URL stays as the fallback.
  const served = "https://yt3.googleusercontent.com/ytc/abc=s176-c-k-c0x00ffffff-no-rj";
  const animated = subs.renderChannelCard(channel({
    thumbnails: [{ url: served, width: 176, height: 176 }],
  }));
  assert.ok(animated.includes('src="https://yt3.googleusercontent.com/ytc/abc=s176-c-no"'), animated);
  assert.ok(animated.includes(`data-ava-fallback="${served}"`));
});

// --- feed audit 2026-12-27 regressions ---
test("subscriptions feed dedupes first page and reports feed errors honestly", () => {
  const v = (id) => ({ id, title: "V " + id, channelName: "C", thumbnails: [] });
  const html = subs.renderSubscriptionsPage({ channels: [], videos: [v("a"), v("a"), v("b")] });
  assert.equal((html.match(/data-video-id=/g) || []).length, 2);
  const err = subs.renderSubscriptionsPage({ channels: [channel()], videos: [], feedError: "boom" });
  assert.ok(err.includes("Subscription videos could not load"));
  assert.ok(err.includes('id="yt-subs-feed-retry"'));
  assert.ok(!err.includes("No subscription videos yet"));
});

test("channel row avatars are eager for the visible first chips", () => {
  const many = Array.from({ length: 15 }, (_, i) => channel({ id: "UC" + i, title: "C" + i }));
  const html = subs.renderChannelRow(many);
  assert.equal((html.match(/loading="eager"/g) || []).length, 12);
  assert.equal((html.match(/loading="lazy"/g) || []).length, 3);
});

test("progressive paint: pending half stays skeleton, never an empty state", () => {
  const v = (id) => ({ id, title: "V " + id, channelName: "C", thumbnails: [] });
  // Channels landed first: row paints, feed is skeleton.
  const channelsFirst = subs.renderSubscriptionsPage({
    channels: [channel()], videos: [], feedPending: true,
  });
  assert.ok(channelsFirst.includes("yt-sub-chip"));
  assert.ok(channelsFirst.includes('aria-busy="true"'));
  assert.ok(!channelsFirst.includes("No subscription videos yet"));
  // Feed landed first: cards paint, channel row is skeleton.
  const feedFirst = subs.renderSubscriptionsPage({
    channels: [], videos: [v("a")], channelsPending: true,
  });
  assert.ok(feedFirst.includes('data-video-id="a"'));
  assert.ok(feedFirst.includes('aria-busy="true"'));
  assert.ok(!feedFirst.includes("yt-sub-chip\""));
});
