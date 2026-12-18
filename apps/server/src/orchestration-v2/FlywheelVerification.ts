import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ProcessRunner } from "../processRunner.ts";

export const verifyWorkspace = Effect.fn("Flywheel.verifyWorkspace")(function* (
  cwd: string,
  script: string,
) {
  const runner = yield* ProcessRunner;
  const shell = (yield* HostProcess.isWindows)
    ? { command: "cmd.exe", args: ["/d", "/q"], stdin: script + "\r\nexit %errorlevel%\r\n" }
    : { command: "/bin/sh", args: ["-c", script] };
  let tail = "";
  const decoder = new TextDecoder();
  const result = yield* runner
    .run({
      ...shell,
      cwd,
      timeout: "5 minutes",
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: 4096,
      outputMode: "truncate",
      onStdoutChunk: (chunk) => {
        tail = (tail + decoder.decode(chunk, { stream: true })).slice(-2048);
      },
    })
    .pipe(
      Effect.catch((error) =>
        Effect.succeed({ code: null, timedOut: false, stderr: error.message }),
      ),
    );
  return {
    passed: result.code === 0 && !result.timedOut,
    tail: result.timedOut
      ? "Verification timed out after five minutes."
      : (tail + decoder.decode() + "\n" + result.stderr).trim().slice(-2048) ||
        "Exit code " + result.code,
  };
});
