import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  ProviderInstanceId,
  type EnvironmentId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { readProviderAuthCallbackMode } from "./providerSignInRouting";

export function AddCodexAccountButton({
  environmentId,
  environmentLabel,
  homePath,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly homePath: string | null;
  readonly onSelect: (id: ProviderInstanceId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const settings = useEnvironmentSettings(environmentId);
  const create = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const start = useAtomCommand(serverEnvironment.startProviderAuth, "Sign in to Codex");
  const [pending, setPending] = useState(false);
  const [account, setAccount] = useState<{ id: ProviderInstanceId; name: string } | null>(null);
  const provider = useAtomValue(serverEnvironment.providersValueAtom(environmentId), (providers) =>
    account ? providers?.find((provider) => provider.instanceId === account.id) : undefined,
  );
  const started = useRef<ProviderInstanceId | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server registers the new CLI after saving settings. Wait for its auth controller before starting login.
  useEffect(() => {
    if (
      !provider?.installed ||
      !provider.enabled ||
      !provider.setup?.canAuthenticate ||
      provider.auth.status === "authenticated" ||
      started.current === provider.instanceId ||
      !canManage ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope)
    )
      return;
    started.current = provider.instanceId;
    void start({
      environmentId,
      input: {
        instanceId: provider.instanceId,
        callbackMode: readProviderAuthCallbackMode(environmentId),
      },
    });
  }, [canManage, environmentId, provider, start]);
  if (!canManage) return null;

  async function addAccount() {
    if (pending || account || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return;
    setPending(true);
    const names = new Set(
      Object.values(settings.providerInstances ?? {}).map((entry) => entry.displayName),
    );
    let number = 2;
    while (names.has(`Codex ${number}`)) number++;
    const name = `Codex ${number}`;
    // Removing a provider leaves its credentials on disk. Never reuse a previous login directory.
    const id = ProviderInstanceId.make(`codex_${randomUUID()}`);
    const shadowHomePath = `~/.flywheel/accounts/${id}`;
    const result = await create({
      operation: "create",
      instanceId: id,
      instance: {
        driver: ProviderDriverKind.make("codex"),
        displayName: name,
        enabled: true,
        config: {
          setupMode: "existing",
          ...(homePath ? { homePath } : {}),
          shadowHomePath,
          launchArgs: '-c cli_auth_credentials_store="file"',
        },
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not add provider instance`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`The settings update failed.`,
      });
      return;
    }
    const saved = result.value.providerInstances?.[id]?.config;
    if (
      !saved ||
      typeof saved !== "object" ||
      !("shadowHomePath" in saved) ||
      saved.shadowHomePath !== shadowHomePath
    ) {
      toastManager.add({
        type: "error",
        title: gt`This environment does not support this setting. Update Flywheel on it.`,
      });
      return;
    }
    setAccount({ id, name });
  }

  function finish() {
    if (account) onSelect(account.id);
    setAccount(null);
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => void addAccount()}>
        <PlusIcon aria-hidden />
        {pending ? gt`Adding account…` : <T>Add account</T>}
      </Button>
      {account ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) finish();
          }}
        >
          <WizardPopup size="wide">
            <WizardHeader
              title={account.name}
              description={gt`Each account has its own Codex instance and sign-in. Choose the other account on the sign-in page.`}
            />
            {provider ? (
              <ProviderWizardAuthenticationStep
                environmentId={environmentId}
                environmentLabel={environmentLabel}
                instanceId={account.id}
                onFinish={finish}
              />
            ) : (
              <>
                <WizardPanel>
                  <p role="status">{gt`Discovering sign-in methods…`}</p>
                </WizardPanel>
                <WizardFooter>
                  <Button variant="outline" onClick={finish}>
                    <T>Finish later</T>
                  </Button>
                </WizardFooter>
              </>
            )}
          </WizardPopup>
        </Dialog>
      ) : null}
    </>
  );
}
