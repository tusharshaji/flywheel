import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

export type CheckResult = {
  id: string;
  name: string;
  fingerprint?: string;
  scope?: string;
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

// A pipeline reports the last process's exit code. An && chain has one reliable
// aggregate outcome, but a failed chain does not tell us which steps ran.
function observedCommand(input: string) {
  const command = commandText(input);
  const pipe = /\s*\|\s*(?:tail|head|Select-Object)(?:\s+[-\w ]+)?$/i.exec(command);
  const source = (pipe ? command.slice(0, pipe.index) : command).trim();
  const body = source.replace(/^cd\s+[^;&|\r\n]+?(?:&&|;)\s*/i, "");
  const steps = body.split(/\s*&&\s*/);
  const names: string[] = [];
  for (const step of steps) {
    const name = checkCommand.exec(step)?.[0];
    if (!name || /[;&|\r\n]/.test(step)) return null;
    names.push(name);
  }
  return {
    bare: body === names[0],
    scope: bytesToHex(
      sha256(new TextEncoder().encode(source.slice(0, source.length - body.length) + names[0])),
    ),
    name: names.join(" && "),
    key: bytesToHex(sha256(new TextEncoder().encode(source))),
    piped: !!pipe,
  };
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

function unresolved(check: CheckResult) {
  return check.result === "failed" || check.result === "stale";
}

export function blocksCompletion(checks: readonly CheckResult[]) {
  return checks.some(unresolved);
}

export function collectChecks(
  previous: readonly CheckResult[],
  items: readonly EvidenceItem[],
  history: readonly EvidenceItem[] = items,
) {
  const keys = new Map<string, NonNullable<ReturnType<typeof observedCommand>>>();
  const ids = new Set(previous.filter((check) => !check.scope).map((check) => check.id));
  for (const item of ids.size ? history : []) {
    if (item.type !== "command_execution" || !ids.has(item.id)) continue;
    const command = observedCommand(item.input);
    if (command) keys.set(item.id, command);
  }
  let checks = [...previous];
  for (const item of items) {
    if (item.type === "file_change") {
      checks = checks.map((check) =>
        check.result === "passed" ? { ...check, result: "stale" } : check,
      );
      continue;
    }
    const command = observedCommand(item.input);
    if (!command) continue;
    const result =
      item.outputIndicatesFailure || (item.exitCode !== undefined && item.exitCode !== 0)
        ? "failed"
        : command.piped || item.exitCode === undefined
          ? "unknown"
          : "passed";
    checks = checks.filter(
      (check) =>
        !(
          result === "passed" &&
          command.bare &&
          unresolved(check) &&
          check.name === command.name &&
          (check.scope ?? keys.get(check.id)?.scope) === command.scope
        ) &&
        ((check.fingerprint ?? keys.get(check.id)?.key) !== command.key ||
          (result === "unknown" && unresolved(check))),
    );
    checks.unshift({
      id: item.id,
      name: command.name,
      fingerprint: command.key,
      scope: command.scope,
      result,
    });
  }
  return checks.filter((check, index) => index < 12 || unresolved(check));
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
