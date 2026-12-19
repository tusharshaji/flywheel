import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Process from "../processRunner.ts";
import { verifyWorkspace } from "./FlywheelVerification.ts";

const layer = Process.layer.pipe(Layer.provide(NodeServices.layer));

it.live("runs all successful verification lines", () =>
  Effect.gen(function* () {
    const result = yield* verifyWorkspace(
      ".",
      'node -e "process.exit(0)"\nnode -e "console.log(12345)"',
    );
    assert.isTrue(result.passed);
    assert.include(result.tail, "12345");
  }).pipe(Effect.provide(layer)),
);

it.live.each([
  { script: 'rem comment (\nnode -e "process.exit(3)"', code: 3 },
  { script: '@rem comment\nnode -e "process.exit(4)"', code: 4 },
  { script: ':: comment\nnode -e "process.exit(5)"', code: 5 },
  { script: 'node -e ^\n"process.exit(6)"', code: 6 },
  { script: 'if exist . (\nnode -e "process.exit(7)"\n)', code: 7 },
  { script: 'echo done :)\nnode -e "process.exit(8)"', code: 8 },
  { script: 'echo "done :)"\nnode -e "process.exit(9)"', code: 9 },
  { script: "cmd /c exit 1 || echo tolerated", code: 0 },
  { script: "exit 1 || echo tolerated", code: 0 },
  { script: 'node -e "process.exit(3)" || node -e "process.exit(7)"', code: 7 },
])("checks complete cmd commands before continuing ($script)", ({ script, code }) =>
  Effect.gen(function* () {
    if (!(yield* HostProcess.isWindows)) return;
    const result = yield* verifyWorkspace(".", script + "\necho reached-end");
    assert.equal(result.code, code);
    assert.equal(result.passed, code === 0);
    assert.equal(result.tail.includes("reached-end"), code === 0);
  }).pipe(Effect.provide(layer)),
);

it.live("stops verification at the first failing line", () =>
  Effect.gen(function* () {
    const result = yield* verifyWorkspace(
      ".",
      'node -e "process.exit(1)"\r\n\r\nnode -e "console.log(12345)"',
    );
    assert.isFalse(result.passed);
    assert.equal(result.code, 1);
    assert.notInclude(result.tail, "12345");
  }).pipe(Effect.provide(layer)),
);

it.live("keeps the end of long verification errors", () =>
  Effect.gen(function* () {
    const result = yield* verifyWorkspace(
      ".",
      `node -e "console.error('start' + 'x'.repeat(12000) + 'last failure'); process.exitCode = 1"`,
    );
    assert.isFalse(result.passed);
    assert.isAtMost(result.tail.length, 2048);
    assert.notInclude(result.tail, "start");
    assert.isTrue(result.tail.endsWith("last failure"));
  }).pipe(Effect.provide(layer)),
);
