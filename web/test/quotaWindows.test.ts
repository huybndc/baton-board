import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { peakOf, quickTone, readingNote, shownWindow, windowState, windowText } from "../src/lib/quickQuota.ts";
import type { Quota } from "../src/fixtures/data.ts";

const now = new Date(2026, 11, 4, 14, 0).getTime();
const sec = (ms: number) => Math.floor(ms / 1000);
const HOUR = 3_600_000;
const win = (usedPercentage: number, resetsAt: number | null) => ({ usedPercentage, resetsAt_sec: resetsAt === null ? null : sec(resetsAt) });

const q = (over: Partial<Quota> = {}): Quota => ({
  key: "claude",
  agent: "claude",
  accountId: null,
  accountLabel: null,
  five: null,
  week: null,
  threshold: 80,
  standby: false,
  source: "none",
  updatedAt: null,
  expires: null,
  ...over,
});

/** Measured three hours ago: the 5h window has reset since, the 7d one resets at 17:00. */
const kept = q({ last: { reportedAt_ms: now - 3 * HOUR, fiveHour: win(40, now - HOUR), sevenDay: win(62, now + 3 * HOUR) } });

describe("số đo giữ tới giờ hồi", () => {
  it("mới đo: số thường", () => {
    const fresh = q({ five: 0, week: 12, source: "measured", last: { reportedAt_ms: now, fiveHour: win(0, now + HOUR), sevenDay: win(12, now + 9 * HOUR) } });
    assert.deepEqual(windowState(fresh, "week", now), { kind: "fresh", pct: 12 });
    assert.equal(windowText("7d", windowState(fresh, "week", now)), "7d 12%");
    assert.equal(readingNote(fresh, now), null);
  });

  it("đo cũ, chưa hồi: ít nhất bằng số đã đo; cửa sổ đã qua giờ hồi thì ghi đã hồi, không ghi 0%", () => {
    assert.equal(windowText("7d", windowState(kept, "week", now)), "7d ≥ 62%");
    assert.equal(windowText("5h", windowState(kept, "five", now)), "5h đã hồi");
    assert.equal(readingNote(kept, now), "đo 3 giờ trước, 7d hồi 17:00");
    assert.deepEqual(shownWindow(kept, now), { win: "7d", state: windowState(kept, "week", now) });
    assert.equal(peakOf(kept, now), 62);
  });

  it("mọi cửa sổ đã hồi: không còn số nào để so ngưỡng", () => {
    const gone = q({ last: { reportedAt_ms: now - 20 * HOUR, fiveHour: win(90, now - 10 * HOUR), sevenDay: null } });
    assert.equal(shownWindow(gone, now).state.kind, "reset");
    assert.equal(peakOf(gone, now), null);
    assert.equal(quickTone(gone, now), "unknown");
    assert.equal(readingNote(gone, now), "chưa đo lại từ 03/12 18:00");
  });

  it("số còn mới nhưng cửa sổ vừa qua giờ hồi cũng là đã hồi", () => {
    const stale = q({ five: 97, source: "measured", last: { reportedAt_ms: now - 600_000, fiveHour: win(97, now - 60_000), sevenDay: null } });
    assert.equal(windowState(stale, "five", now).kind, "reset");
  });

  it("chưa từng đo, hoặc số cũ không có giờ hồi: không đoán", () => {
    assert.equal(shownWindow(q(), now).state.kind, "none");
    assert.equal(windowState(q({ last: { reportedAt_ms: now - 5 * HOUR, fiveHour: win(50, null), sevenDay: null } }), "five", now).kind, "none");
  });

  it("số cũ đã chạm ngưỡng thì tính là vượt, như core đang chặn", () => {
    assert.equal(quickTone(q({ ...kept, threshold: 60 }), now), "over");
  });

  it("số nhập tay vẫn là số của hôm nay", () => {
    const manual = q({ five: 30, source: "manual", last: { reportedAt_ms: now - 3 * HOUR, fiveHour: win(40, now - HOUR), sevenDay: null } });
    assert.deepEqual(windowState(manual, "five", now), { kind: "fresh", pct: 30 });
  });
});
