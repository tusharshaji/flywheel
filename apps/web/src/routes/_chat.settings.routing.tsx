import { createFileRoute } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { AgentRoutingSettings } from "../components/settings/AgentRoutingSettings";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

function SettingsRoutingRoute() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? gt`Reconnect ${{ label: scope.label }} to set up its agent routing.`
          : gt`Connect an environment to set up its agent routing.`}
      </p>
    );
  }
  return <AgentRoutingSettings environmentId={environment.environmentId} />;
}

export const Route = createFileRoute("/_chat/settings/routing")({
  component: SettingsRoutingRoute,
});
