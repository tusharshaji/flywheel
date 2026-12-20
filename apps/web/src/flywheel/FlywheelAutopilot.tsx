import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Fragment, useEffect } from "react";
import { useServerConfigs } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useEnvironmentQuery } from "../state/query";
import {
  receiveFlywheelPreferences,
  receiveSessions,
  sendAction,
  useFlywheelStore,
} from "./flywheelStore";

export function FlywheelAutopilot() {
  const configs = useServerConfigs();
  return [...configs.keys()].map((environmentId) => (
    <Fragment key={environmentId}>
      <SessionSync environmentId={environmentId} />
      <PreferencesSync environmentId={environmentId} />
    </Fragment>
  ));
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
