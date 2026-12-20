export type Category = "needsApproval" | "needsYou" | "acceptance" | "working" | "quota" | "paused";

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
