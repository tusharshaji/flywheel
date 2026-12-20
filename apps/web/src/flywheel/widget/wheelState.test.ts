import { expect, it } from "vite-plus/test";
import { wheelStateOf } from "./wheelState";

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
