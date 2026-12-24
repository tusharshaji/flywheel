import { expect, it } from "vite-plus/test";
import { isLiveWidgetSession, UNAVAILABLE_OR_SETTLED_DETAIL, wheelStateOf } from "./wheelState";

it.each([
  [["working", "needsApproval"], true, true, false],
  [["working", "paused"], true, false, false],
  [["working", "acceptance", "quota"], true, true, false],
  [["quota", "needsYou"], false, true, false],
  [["paused"], false, false, false],
  [["quota", "paused"], false, false, true],
] as const)(
  "combines motion and attention for %j",
  (categories, isWorking, needsAttention, isQuotaOnly) => {
    expect(wheelStateOf(categories, false)).toEqual({
      done: false,
      isWorking,
      needsAttention,
      isQuotaOnly,
    });
  },
);

it("gives the completion check precedence over a stale live snapshot", () => {
  expect(wheelStateOf(["working", "needsYou"], true)).toEqual({
    done: true,
    isWorking: false,
    needsAttention: false,
    isQuotaOnly: false,
  });
});

it("filters ended, unavailable, archived and settled sessions from the wheel list", () => {
  expect(isLiveWidgetSession({ status: "running", statusDetail: null }, null)).toBe(true);
  expect(isLiveWidgetSession({ status: "paused", statusDetail: "Paused by you." }, null)).toBe(
    true,
  );
  expect(isLiveWidgetSession({ status: "awaitingApproval", statusDetail: null }, null)).toBe(true);
  expect(isLiveWidgetSession({ status: "ended", statusDetail: null }, null)).toBe(false);
  expect(
    isLiveWidgetSession({ status: "paused", statusDetail: UNAVAILABLE_OR_SETTLED_DETAIL }, null),
  ).toBe(false);
  expect(
    isLiveWidgetSession(
      { status: "paused", statusDetail: null },
      { archivedAt: null, settledOverride: "settled" },
    ),
  ).toBe(false);
  expect(
    isLiveWidgetSession(
      { status: "paused", statusDetail: null },
      { archivedAt: "2026-12-24T00:00:00Z", settledOverride: null },
    ),
  ).toBe(false);
});
