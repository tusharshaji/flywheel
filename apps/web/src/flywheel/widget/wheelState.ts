export type Category = "needsApproval" | "needsYou" | "acceptance" | "working" | "quota" | "paused";

export const UNAVAILABLE_OR_SETTLED_DETAIL = "Thread unavailable or settled.";

export function isLiveWidgetSession(
  session: { readonly status: string; readonly statusDetail: string | null },
  shell?: {
    readonly archivedAt: unknown;
    readonly settledOverride: "settled" | "active" | null;
  } | null,
): boolean {
  if (session.status === "ended") return false;
  if (session.statusDetail === UNAVAILABLE_OR_SETTLED_DETAIL) return false;
  if (shell && (shell.archivedAt !== null || shell.settledOverride === "settled")) return false;
  return true;
}

export function wheelStateOf(categories: readonly Category[], done: boolean) {
  const isWorking = !done && categories.includes("working");
  const needsAttention =
    !done &&
    categories.some(
      (category) =>
        category === "needsApproval" || category === "needsYou" || category === "acceptance",
    );
  const isQuotaOnly = !done && !isWorking && !needsAttention && categories.includes("quota");
  return { done, isWorking, needsAttention, isQuotaOnly };
}
