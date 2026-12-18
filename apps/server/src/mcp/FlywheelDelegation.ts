import { OrchestratorMcpFailure, type ThreadId, type ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { FlywheelService } from "../orchestration-v2/FlywheelService.ts";

export const makeFlywheelDelegationGuard = Effect.gen(function* () {
  const flywheel = yield* Effect.serviceOption(FlywheelService);
  return Effect.fn("Flywheel.checkDelegation")(function* (
    threadId: ThreadId,
    target: ModelSelection,
  ) {
    if (Option.isNone(flywheel)) return;
    const blocked = yield* flywheel.value.blockedForDelegation(threadId, target).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Flywheel delegation check failed", { threadId, error }),
      ),
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not verify Flywheel provider availability.",
          }),
      ),
    );
    if (blocked)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `${target.instanceId} is reserved by Flywheel. Choose another provider from the current team brief.`,
      });
  });
});
