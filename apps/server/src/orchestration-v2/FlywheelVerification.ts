import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ProcessRunner } from "../processRunner.ts";

function windowsScript(script: string) {
  const lines = ["prompt $_"];
  let depth = 0;
  for (const line of script.split(/\r?\n/)) {
    lines.push(line);
    if (!line.trim() || /^\s*@?(?:rem(?:\s|$)|::)/i.test(line)) continue;
    let quoted = false;
    let continued = false;
    let handlesFailure = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') quoted = !quoted;
      if (quoted) continue;
      if (char === "^") continued = ++i === line.length;
      else if (char === "(") depth++;
      else if (char === ")") depth = Math.max(0, depth - 1);
      else if (char === "|" && line[i + 1] === "|") handlesFailure = true;
    }
    // cmd expands %errorlevel% when it parses a whole block, before any commands run.
    if (continued || depth > 0) continue;
    if (handlesFailure) {
      // Keep an explicit exit local to its side of ||. A successful built-in like echo
      // leaves the old errorlevel intact, so reset it only on success.
      lines[lines.length - 1] =
        line.replace(/^(\s*@?)exit(?=\s)/i, "$1cmd /d /c exit") + " && ver >nul";
    }
    lines.push('if not "%errorlevel%"=="0" exit %errorlevel%');
  }
  return [...lines, "exit %errorlevel%", ""].join("\r\n");
}

export const verifyWorkspace = Effect.fn("Flywheel.verifyWorkspace")(function* (
  cwd: string,
  script: string,
) {
  const runner = yield* ProcessRunner;
  const shell = (yield* HostProcess.isWindows)
    ? { command: "cmd.exe", args: ["/d", "/q"], stdin: windowsScript(script) }
    : { command: "/bin/sh", args: ["-ec", script] };
  let tail = "";
  const stdout = new TextDecoder();
  const stderr = new TextDecoder();
  const append = (text: string) => {
    tail = (tail + text).slice(-2048);
  };
  const result = yield* runner
    .run({
      ...shell,
      cwd,
      timeout: "5 minutes",
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: 4096,
      outputMode: "truncate",
      onStdoutChunk: (chunk) => append(stdout.decode(chunk, { stream: true })),
      onStderrChunk: (chunk) => append(stderr.decode(chunk, { stream: true })),
    })
    .pipe(Effect.result);
  if (result._tag === "Failure") {
    return { code: null, passed: false, tail: result.failure.message.slice(-2048) };
  }
  const { code, timedOut } = result.success;
  return {
    code,
    passed: code === 0 && !timedOut,
    tail: timedOut
      ? "Verification timed out after five minutes."
      : (tail + stdout.decode() + stderr.decode()).trim().slice(-2048) || "Exit code " + code,
  };
});
