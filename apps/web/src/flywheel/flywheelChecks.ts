export type CheckResult = {
  id: string;
  name: string;
  result: "passed" | "failed" | "unknown" | "stale";
};

type EvidenceItem =
  | { type: "file_change" }
  | {
      type: "command_execution";
      id: string;
      input: string;
      exitCode?: number | undefined;
      outputIndicatesFailure?: boolean | undefined;
    };

// Keep command arguments (which may include credentials) out of persisted session history.
const checkCommand =
  /^(?:(?:vp|pnpm|npm|yarn|bun|cargo|go|dotnet)\s+(?:run\s+)?(?:test|build|check|lint|typecheck|type-check)(?:[:\w-]*)|(?:pytest|vitest|jest|tsc|eslint))(?=\s|$)/i;

function commandText(input: string) {
  const text = input.trim();
  const wrapper =
    /^(?:(?:\/[^\s]+\/)?(?:ba|z)?sh\s+-(?:l?c)|(?:.*[\\/])?(?:powershell|pwsh)(?:\.exe)?["']?\s+(?:-NoProfile\s+)?-Command)\s+([\x22'])(.+)\1$/i.exec(
      text,
    );
  return wrapper?.[2]?.trim() ?? text;
}

export type FailureStreak = { id: string; count: number };

export function failureStreaks(
  previous: readonly FailureStreak[],
  items: readonly EvidenceItem[],
  checks: readonly CheckResult[],
) {
  const commands = new Map<string, string>();
  for (const item of items) {
    if (item.type === "command_execution") commands.set(item.id, item.input);
  }
  const seen = new Set<string>();
  const failures: FailureStreak[] = [];
  for (const check of checks) {
    const input = commands.get(check.id);
    if (!input) continue;
    const command = commandText(input);
    if (seen.has(command)) continue;
    seen.add(command);
    if (check.result !== "failed") continue;
    const earlier = previous.find((entry) => commandText(commands.get(entry.id) ?? "") === command);
    failures.push({ id: check.id, count: (earlier?.count ?? 0) + 1 });
  }
  return failures;
}

export function collectChecks(previous: readonly CheckResult[], items: readonly EvidenceItem[]) {
  let checks = [...previous];
  for (const item of items) {
    if (item.type === "file_change") {
      checks = checks.map(({ id, name }) => ({ id, name, result: "stale" }));
      continue;
    }
    const name = checkCommand.exec(commandText(item.input))?.[0];
    if (!name || /[;&|\r\n]/.test(item.input)) continue;
    const result = item.outputIndicatesFailure
      ? "failed"
      : item.exitCode === undefined
        ? "unknown"
        : item.exitCode === 0
          ? "passed"
          : "failed";
    checks.unshift({ id: item.id, name, result });
    checks.length = Math.min(12, checks.length);
  }
  return checks;
}

export function continuationReason(input: {
  resume: boolean;
  updated: boolean;
  status: string | undefined;
  detail: string | null;
}) {
  if (input.updated) return "Applying your changes.";
  if (input.resume) return "Session resumed.";
  if (input.status === "complete")
    return "The lead reported completion. Time remains for improvements.";
  if (!input.status) return "The lead omitted its status.";
  return input.detail || "The lead requested another iteration.";
}
