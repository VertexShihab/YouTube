// Node tests for yt-prefetch.js: nav-intent / idle page-data
// prefetch dedupe, signed-in gating and sequential warm order.
import { test } from "node:test";
import assert from "node:assert/strict";

const prefetch = await import("./yt-prefetch.js");

function fakeApi() {
  const calls = [];
  const read = (name) => async () => { calls.push(name); return { name }; };
  return {
    calls,
    api: {
      home: read("home"),
      subscriptionsFeed: read("subsFeed"),
      subscribedChannels: read("subsChannels"),
      notifications: read("notifications"),
      account: read("account"),
      library: read("library"),
    },
  };
}

test("prefetch: subscriptions reads feed+channels, deduped in flight", async () => {
  const { api, calls } = fakeApi();
  const [a, b] = await Promise.all([
    prefetch.prefetchPageData(api, "subscriptions", { signedIn: true }),
    prefetch.prefetchPageData(api, "subscriptions", { signedIn: true }),
  ]);
  assert.equal(a, true);
  assert.equal(b, true);
  assert.deepEqual(calls.sort(), ["subsChannels", "subsFeed"]);
});

test("prefetch: signed-out pages and unknown pages read nothing", async () => {
  const { api, calls } = fakeApi();
  assert.equal(await prefetch.prefetchPageData(api, "subscriptions", { signedIn: false }), false);
  assert.equal(await prefetch.prefetchPageData(api, "notifications", { signedIn: false }), false);
  assert.equal(await prefetch.prefetchPageData(api, "profile", { signedIn: false }), false);
  assert.equal(await prefetch.prefetchPageData(api, "settings", { signedIn: true }), false);
  assert.deepEqual(calls, []);
  // Home reads regardless of sign-in.
  assert.equal(await prefetch.prefetchPageData(api, "home", { signedIn: false }), true);
  assert.deepEqual(calls, ["home"]);
});

test("prefetch: profile warms account+library, notifications its inbox", async () => {
  const { api, calls } = fakeApi();
  await prefetch.prefetchPageData(api, "profile", { signedIn: true });
  await prefetch.prefetchPageData(api, "notifications", { signedIn: true });
  assert.deepEqual(calls, ["account", "library", "notifications"]);
});

test("warm: sequential order, shouldContinue stops between pages", async () => {
  const { api, calls } = fakeApi();
  let checks = 0;
  const warmed = await prefetch.warmPagesSequentially(
    api,
    ["subscriptions", "notifications", "profile"],
    { signedIn: true, shouldContinue: () => ++checks < 3 },
  );
  assert.deepEqual(warmed, ["subscriptions", "notifications"]);
  assert.deepEqual(calls, ["subsFeed", "subsChannels", "notifications"]);
});

test("warm: a failing read never rejects the warm-up", async () => {
  const api = { notifications: async () => { throw new Error("boom"); } };
  assert.equal(await prefetch.prefetchPageData(api, "notifications", { signedIn: true }), true);
});

test("navPageFromHref maps bottom-nav hrefs", () => {
  assert.equal(prefetch.navPageFromHref("#/"), "home");
  assert.equal(prefetch.navPageFromHref("#/subscriptions"), "subscriptions");
  assert.equal(prefetch.navPageFromHref("#/notifications"), "notifications");
  assert.equal(prefetch.navPageFromHref("#/profile"), "profile");
  assert.equal(prefetch.navPageFromHref("#/library?tab=liked"), "library");
});
