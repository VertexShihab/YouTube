import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSpeed, formatSpeed, nextSpeed, applySpeed, SPEEDS } from "./yt-speed.js";

test("custom speed parses and clamps 0.1-8", () => {
  assert.equal(normalizeSpeed("1"), 1);
  assert.equal(normalizeSpeed("2x"), 2);
  assert.equal(normalizeSpeed(3.456), 3.46);
  assert.equal(normalizeSpeed(99), 8);
  assert.equal(normalizeSpeed(0.01), 0.1);
  assert.equal(normalizeSpeed("nope"), 1);
  assert.equal(formatSpeed(2.50), "2.5x");
});

test("presets keep, stepping walks custom range", () => {
  assert.deepEqual(SPEEDS, [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  assert.equal(nextSpeed(1, 1), 1.25);
  assert.equal(nextSpeed(2, 1), 2.25);
  assert.equal(nextSpeed(3, 1), 3.25);
  assert.equal(nextSpeed(3, -1), 2.75);
  assert.equal(nextSpeed(8, 1), 8);
  assert.equal(nextSpeed(0.5, -1), 0.5);
});

test("applySpeed preserves pitch", () => {
  const media = {};
  assert.equal(applySpeed(media, 8), 8);
  assert.equal(media.playbackRate, 8);
  assert.equal(media.preservesPitch, true);
});
