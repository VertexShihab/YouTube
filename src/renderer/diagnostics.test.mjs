// Node tests for diagnostics.js: media resource errors are captured
// (capture phase — <video>/<audio> error events do not bubble), CSP
// violations are recorded on the opening attempt, and failPlayback
// writes the error code/message the exported log shows.
import { test } from "node:test";
import assert from "node:assert/strict";

const handlers = { window: {}, document: {} };
globalThis.window = {
  addEventListener(type, fn, capture) { (handlers.window[type] ||= []).push({ fn, capture }); },
};
globalThis.document = {
  addEventListener(type, fn, capture) { (handlers.document[type] ||= []).push({ fn, capture }); },
};
const diag = await import("./diagnostics.js");

test("media resource errors are captured in the capture phase with the MediaError details", () => {
  diag.installDiagnostics();
  const listeners = handlers.window.error || [];
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].capture, true, "resource errors do not bubble: listener must use capture");
  const target = {
    tagName: "VIDEO",
    currentSrc: "http://127.0.0.1:9/media?u=signed-secret",
    error: { code: 4, message: "Format error" },
  };
  listeners[0].fn({ target });
  const report = diag.buildLogReport({ native: { app_version: "test" } });
  assert.match(report, /"kind": "resource"/);
  assert.match(report, /"code": 4/);
  assert.match(report, /Format error/);
  assert.doesNotMatch(report, /signed-secret/);
});

test("CSP violations are recorded and attached to the opening attempt", () => {
  const id = diag.startPlaybackAttempt({ source: "youtube", kind: "dash_pair" });
  const listeners = handlers.document.securitypolicyviolation || [];
  assert.equal(listeners.length, 1);
  // Inline style blocks (Tauri's nonce'd style-src) are noise: skipped.
  listeners[0].fn({ effectiveDirective: "style-src-attr", blockedURI: "inline" });
  listeners[0].fn({ effectiveDirective: "media-src", blockedURI: "http://127.0.0.1:9/media?u=signed-secret" });
  const report = diag.buildLogReport({ native: { app_version: "test" } });
  const parsed = JSON.parse(report.slice(report.indexOf("{"), report.lastIndexOf("}") + 1));
  assert.ok(parsed.appErrors.some((e) => e.kind === "csp" && /media-src/.test(e.message)), "csp logged");
  assert.ok(!parsed.appErrors.some((e) => e.kind === "csp" && /style-src/.test(e.message)), "style-src skipped");
  const attempt = parsed.playbackAttempts.find((a) => a.id === id);
  assert.ok(attempt && attempt.events.some((ev) => ev.type === "csp" && ev.directive === "media-src"));
  assert.doesNotMatch(report, /signed-secret/);
});

test("failPlayback marks the attempt as error with code and message", () => {
  const id = diag.startPlaybackAttempt({ source: "youtube", kind: "dash_pair" });
  diag.failPlayback(id, "MEDIA_ERR_SRC_NOT_SUPPORTED", "src stream failed (code 4: Format error)");
  const report = diag.buildLogReport({ native: { app_version: "test" } });
  const parsed = JSON.parse(report.slice(report.indexOf("{"), report.lastIndexOf("}") + 1));
  const attempt = parsed.playbackAttempts.find((a) => a.id === id);
  assert.equal(attempt.outcome, "error");
  assert.equal(attempt.error.code, "MEDIA_ERR_SRC_NOT_SUPPORTED");
  assert.match(attempt.error.message, /Format error/);
  assert.ok(parsed.appErrors.some((e) => e.kind === "playback"));
});
