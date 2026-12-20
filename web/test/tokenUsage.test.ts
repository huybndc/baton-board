import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatTokenCompact,
  formatTokenTooltip,
  hasDisplayableUsage,
  visibleSessionIdsKey,
} from "../src/lib/tokenUsage.ts";

describe("tokenUsage", () => {
  it("formats compact token counts across ranges", () => {
    assert.equal(formatTokenCompact(0), "0 tok");
    assert.equal(formatTokenCompact(842), "842 tok");
    assert.equal(formatTokenCompact(1_000), "1k tok");
    assert.equal(formatTokenCompact(1_540), "1.5k tok");
    assert.equal(formatTokenCompact(85_024), "85k tok");
    assert.equal(formatTokenCompact(312_480), "312k tok");
    assert.equal(formatTokenCompact(1_240_000), "1.2M tok");
    assert.equal(formatTokenCompact(2_000_000), "2M tok");
  });

  it("builds detailed tooltip with input, output, thinking, cache, and calls", () => {
    const tip = formatTokenTooltip({
      sessionId: "abc",
      input: 254_639,
      output: 36_366,
      thinking: 22_947,
      cache_read: 4_909_007,
      cache_write: 120,
      total: 313_952,
      calls: 34,
    });
    assert.match(tip, /313,952 token \(34 lượt\)/);
    assert.match(tip, /Input: 254,639/);
    assert.match(tip, /Output: 36,366/);
    assert.match(tip, /Thinking: 22,947/);
    assert.match(tip, /Cache: đọc 4,909,007 - ghi 120/);
  });

  it("hides chip when usage is missing or zero", () => {
    assert.equal(hasDisplayableUsage(null), false);
    assert.equal(hasDisplayableUsage(undefined), false);
    assert.equal(
      hasDisplayableUsage({
        sessionId: "x",
        input: 0,
        output: 0,
        thinking: 0,
        cache_read: 0,
        cache_write: 0,
        total: 0,
        calls: 0,
      }),
      false,
    );
    assert.equal(
      hasDisplayableUsage({
        sessionId: "x",
        input: 100,
        output: 20,
        thinking: 0,
        cache_read: 0,
        cache_write: 0,
        total: 120,
        calls: 1,
      }),
      true,
    );
  });

  it("computes stable order-independent visible session IDs key", () => {
    assert.equal(visibleSessionIdsKey(["b", "a", "b"]), "a,b");
    assert.equal(visibleSessionIdsKey(["a", "b"]), "a,b");
    assert.equal(visibleSessionIdsKey([]), "");
  });
});

describe("mutation: token count boundaries", () => {
  const usage = (total: number, calls = 0) => ({ sessionId: "x", input: 0, output: 0, thinking: 0, cache_read: 0, cache_write: 0, total, calls });
  it("rejects invalid counts and rounds fractional counts", () => {
    for (const value of [NaN, Infinity, -Infinity, -7, undefined, null, "7"]) {
      assert.equal(formatTokenCompact(value as number), "0 tok");
      assert.equal(hasDisplayableUsage(usage(value as number)), false);
    }
    assert.equal(formatTokenCompact(0.49), "0 tok");
    assert.equal(formatTokenCompact(0.5), "1 tok");
  });
  it("shows usage when either calls or total alone is positive", () => {
    assert.equal(hasDisplayableUsage(usage(1)), true);
    assert.equal(hasDisplayableUsage(usage(0, 1)), true);
  });
  it("switches notation at the million rounding boundary", () => {
    assert.equal(formatTokenCompact(999499), "999k tok");
    assert.equal(formatTokenCompact(999500), "1M tok");
    assert.equal(formatTokenCompact(10000), "10k tok");
  });
  it("preserves tooltip line boundaries and sanitizes each field", () => {
    const u = { ...usage(NaN, -2), input: Infinity, output: 0.5, thinking: -1, cache_read: 7.4, cache_write: null as unknown as number };
    assert.equal(formatTokenTooltip(u), "Tổng: 0 token (0 lượt)\nInput: 0 - Output: 1\nThinking: 0\nCache: đọc 7 - ghi 0");
  });
});

it("mutation: normalizes negative zero in tooltip counters", () => {
  const u = { sessionId: "zero", total: -0, calls: -0, input: -0, output: -0, thinking: -0, cache_read: -0, cache_write: -0 };
  assert.equal(formatTokenTooltip(u), "Tổng: 0 token (0 lượt)\nInput: 0 - Output: 0\nThinking: 0\nCache: đọc 0 - ghi 0");
});

it("mutation: preserves significant digits when a finite count uses exponential notation", () => {
  assert.equal(formatTokenCompact(1.05e27), "1.05e+21M tok");
});
