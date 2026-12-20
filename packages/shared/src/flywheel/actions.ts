import type { FlywheelAction } from "@t3tools/contracts";
import {
  acceptRun,
  resumeRunForWork,
  withAutonomy,
  withEvent,
  withPromptUpdate,
  withStatus,
  type FlywheelRun,
} from "./run.ts";
import {
  cadenceChangeNote,
  decodeFlywheelConfig,
  sameLead,
  withoutCadenceChange,
} from "./flywheelModel.ts";

export function applyAction(run: FlywheelRun, action: FlywheelAction): FlywheelRun {
  switch (action.type) {
    case "pause":
      return run.status === "running"
        ? withEvent(
            withStatus({ ...run, statusDetail: "Paused by you." }, "paused"),
            "Paused by you",
          )
        : run;
    case "stop":
      return run.status === "ended"
        ? run
        : withEvent(
            withStatus({ ...run, statusDetail: "Stopped by you." }, "ended"),
            "Session ended",
            "Stopped by you. The current turn, if any, finishes on its own.",
          );
    case "resume":
      return resumeRunForWork(run);
    case "mode":
      return withAutonomy(run, action.mode);
    case "edit":
      return withPromptUpdate(run, action);
    case "discard":
      return withEvent({ ...run, pendingNote: null }, "Discarded your prompt update");
    case "configure": {
      const config = decodeFlywheelConfig(action.config);
      const before = run.config?.ciLevel ?? "manual";
      const autonomy = run.autonomy ?? config.autonomy;
      // Consult sessions do not commit; the next Build iteration repeats the cadence anyway.
      if (run.status === "ended" || autonomy === "consult" || before === config.ciLevel)
        return { ...run, config };
      // Keep only the latest cadence change so repeated edits send one line.
      const earlier = withoutCadenceChange(run.pendingNote);
      return {
        ...run,
        config,
        pendingNote: [earlier, cadenceChangeNote({ ...config, autonomy })]
          .filter(Boolean)
          .join("\n"),
      };
    }
    case "accept":
      return acceptRun(
        run,
        { ...run, objective: action.objective, iteration: action.iteration },
        new Set(action.approved),
      );
    case "lead":
      return run.status !== "paused" || sameLead(run.lead, action.lead)
        ? run
        : withEvent(
            {
              ...run,
              lead: action.lead,
              lowEffort: false,
              handoffTo: null,
              leadSwitchIteration: run.iteration,
            },
            "Lead set from the composer",
            action.lead.model,
          );
    case "approve":
      return run.status === "awaitingApproval" && run.pendingSwitch
        ? withEvent(
            withStatus(
              {
                ...run,
                lead: run.pendingSwitch,
                pendingSwitch: null,
                handoffTo: null,
                leadSwitchIteration: run.iteration + 1,
                lowEffort: false,
                statusDetail: null,
                resumeRequested: true,
              },
              "running",
            ),
            "Switched lead to " + run.pendingSwitch.model,
            "Approved by you.",
          )
        : run;
    case "decline":
      return run.status === "awaitingApproval"
        ? withStatus({ ...run, pendingSwitch: null, statusDetail: "Paused at reserve." }, "paused")
        : run;
    case "dismiss": {
      const check = run.checks?.find((c) => c.id === action.id);
      return check
        ? withEvent(
            {
              ...run,
              checks: run.checks?.filter((c) => c.id !== action.id) ?? [],
              failureStreaks: run.failureStreaks?.filter((c) => c.id !== action.id) ?? [],
            },
            "Check dismissed",
            check.name,
          )
        : run;
    }
    default:
      return run;
  }
}
