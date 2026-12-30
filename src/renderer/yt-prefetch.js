// Page-data prefetch for bottom-nav / sidebar intent and idle
// warm-up. Every read goes through the bridge SWR cache, so a
// prefetch and the mount that follows share one request (and a
// fresh cached page costs no network at all). In-flight pages
// dedupe here too, so a touch intent racing the idle warm never
// double-fires. Failures are silent: the real mount retries and
// reports honestly.

const inFlight = new Map(); // page -> promise

/** The reads a page mount will make, by route page name. */
export function pagePrefetchReads(api, page, { signedIn = false } = {}) {
  if (!api) return [];
  switch (page) {
    case "home":
      return typeof api.home === "function" ? [() => api.home()] : [];
    case "subscriptions":
      if (!signedIn) return [];
      return [
        ...(typeof api.subscriptionsFeed === "function" ? [() => api.subscriptionsFeed(null)] : []),
        ...(typeof api.subscribedChannels === "function" ? [() => api.subscribedChannels(null)] : []),
      ];
    case "notifications":
      return signedIn && typeof api.notifications === "function"
        ? [() => api.notifications()]
        : [];
    case "profile":
      if (!signedIn) return [];
      return [
        ...(typeof api.account === "function" ? [() => api.account()] : []),
        ...(typeof api.library === "function" ? [() => api.library()] : []),
      ];
    case "library":
    case "history":
      return signedIn && typeof api.library === "function"
        ? [() => api.library()]
        : [];
    default:
      return [];
  }
}

/** Start a page's reads now (touch/hover intent). Deduped while
 *  in flight; resolves true when work ran, false when skipped. */
export function prefetchPageData(api, page, opts = {}) {
  const reads = pagePrefetchReads(api, page, opts);
  if (!reads.length) return Promise.resolve(false);
  if (inFlight.has(page)) return inFlight.get(page);
  const p = Promise.allSettled(reads.map((read) => read()))
    .then(() => true)
    .finally(() => { inFlight.delete(page); });
  inFlight.set(page, p);
  return p;
}

/** Idle warm: pages one at a time, in the given order, so the
 *  warm-up never competes with itself or the visible page.
 *  `shouldContinue` is checked before each page (route changed
 *  to watch/shorts, tab hidden, data saver…). */
export async function warmPagesSequentially(api, pages, opts = {}) {
  const warmed = [];
  for (const page of pages || []) {
    if (opts.shouldContinue && !opts.shouldContinue()) break;
    if (await prefetchPageData(api, page, opts)) warmed.push(page);
  }
  return warmed;
}

/** Route page name from a nav href ("#/subscriptions" → …). */
export function navPageFromHref(href) {
  const hash = String(href || "");
  if (hash === "#/" || hash === "#" || hash === "") return "home";
  const page = hash.replace(/^#\//, "").split(/[/?]/)[0];
  return page || "home";
}
