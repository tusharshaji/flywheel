import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Fragment, useEffect } from "react";
import { useServerConfigs, useThreadProjection } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useEnvironmentQuery } from "../state/query";
import {
  BLOCKED_EVENT_TITLE,
  hasUserReplyAfterBlock,
  isBlockedByLead,
  receiveFlywheelPreferences,
  receiveSessions,
  sendAction,
  useFlywheelStore,
  type FlywheelRun,
} from "./flywheelStore";

export function FlywheelAutopilot() {
  const configs = useServerConfigs();
  return [...configs.keys()].map((environmentId) => (
    <Fragment key={environmentId}>
      <SessionSync environmentId={environmentId} />
      <PreferencesSync environmentId={environmentId} />
      <BlockedReplySync environmentId={environmentId} />
    </Fragment>
  ));
}
const resumingBlocked = new Set<string>();
function BlockedReplySync({ environmentId }: { environmentId: EnvironmentId }) {
  const runs = useFlywheelStore((state) => state.runs);
  const canOperate = useAtomValue(serverEnvironment.mutateFlywheel.permissionAtom(environmentId));
  if (!canOperate) return null;
  const blocked = Object.values(runs).filter(
    (run) => run.environmentId === environmentId && isBlockedByLead(run) && !run.pendingRevert,
  );
  return blocked.map((run) => <BlockedRunReplyWatcher key={run.threadKey} run={run} />);
}
function BlockedRunReplyWatcher({ run }: { run: FlywheelRun }) {
  const projection =
    useThreadProjection(scopeThreadRef(run.environmentId, run.threadId))?.projection ?? null;
  const blockedAt = run.events.find((event) => event.title === BLOCKED_EVENT_TITLE)?.at ?? 0;
  const replied = projection !== null && hasUserReplyAfterBlock(run, projection.messages);
  const key = `${run.threadKey}:${run.startedAt}:${blockedAt}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispatch resume once a user reply lands in a blocked thread
  useEffect(() => {
    if (!replied || resumingBlocked.has(key)) return;
    resumingBlocked.add(key);
    void sendAction(run, { type: "resume" }).then((ok) => {
      if (!ok) resumingBlocked.delete(key);
    });
  }, [replied, key, run]);
  return null;
}
function PreferencesSync({ environmentId }: { environmentId: EnvironmentId }) {
  const snapshot = useAtomValue(
    serverEnvironment.flywheelPreferencesLive({ environmentId, input: {} }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirror the environment's saved defaults into the composer cache
  useEffect(() => {
    if (snapshot._tag === "Success") receiveFlywheelPreferences(environmentId, snapshot.value);
  }, [snapshot, environmentId]);
  return null;
}
const migrating = new Set<string>();
function SessionSync({ environmentId }: { environmentId: EnvironmentId }) {
  const { data } = useEnvironmentQuery(
    serverEnvironment.flywheelLive({ environmentId, input: {} }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirror authoritative RPC snapshots into the composer cache
  useEffect(() => {
    if (!data) return;
    receiveSessions(environmentId, data);
    for (const run of Object.values(useFlywheelStore.getState().legacy)) {
      if (run.environmentId !== environmentId || migrating.has(run.threadKey)) continue;
      migrating.add(run.threadKey);
      void sendAction(run, { type: "import", run })
        .then((ok) => {
          if (ok)
            useFlywheelStore.setState((state) => {
              const legacy = { ...state.legacy };
              delete legacy[run.threadKey];
              return { legacy };
            });
        })
        .finally(() => migrating.delete(run.threadKey));
    }
  }, [data, environmentId]);
  return null;
}
