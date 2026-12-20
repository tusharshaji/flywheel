import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type {
  EnvironmentId,
  ModelSelection,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import type {
  FlywheelConfig,
  FlywheelProviderRouting,
  FlywheelReserveAction,
  FlywheelStrength,
} from "@t3tools/shared/flywheel/flywheelModel";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, XIcon } from "lucide-react";

import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import { readQuota } from "../../flywheel/flywheelQuota";
import { describeSelection } from "../../flywheel/flywheelSend";
import { CadenceSlider } from "../../flywheel/CadenceSlider";
import {
  updateFlywheelConfig,
  useFlywheelConfig,
  useFlywheelPreferencesLoaded,
} from "../../flywheel/flywheelStore";
import { RESERVE_PERCENT_LIMITS, ReserveSlider } from "../../flywheel/ReserveSlider";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import {
  connectedEntries,
  hasSelection,
  moveItem,
  pickerModelOptions,
  pinIsAvailable,
  reasoningChoices,
  withProviderRouting,
  withoutIndex,
} from "./AgentRoutingSettings.logic";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];
const EMPTY_PROVIDERS: readonly ServerProvider[] = [];
const TIERS: readonly FlywheelStrength[] = ["light", "standard", "strong"];
const AUTO = "auto";

function EntryIcon({ entry }: { readonly entry: ProviderInstanceEntry }) {
  return (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      size="compact"
    />
  );
}

function ChoiceSelect<T extends string>(props: {
  readonly value: T;
  readonly items: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly ariaLabel: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: T) => void;
}) {
  return (
    <Select
      items={props.items}
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (value !== null) props.onChange(value);
      }}
    >
      <SelectTrigger size="xs" className={cn("w-32", props.className)} aria-label={props.ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {props.items.map(({ value, label }) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const SLIDER_CLASSNAME = "w-full @min-[32rem]/settings-row:w-52";

function RoutingBadge({ children }: { readonly children: string }) {
  return <span className="shrink-0 text-xs font-normal text-muted-foreground">{children}</span>;
}

// The model picker defaults to composer styling; match the Select triggers on this page.
const PICKER_TRIGGER_CLASSNAME = "text-left dark:text-foreground";
const PICKER_CHEVRON = (
  <ChevronDownIcon aria-hidden className="-me-1 size-3.5 shrink-0 opacity-70" />
);

export function AgentRoutingSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const providers = (useEnvironmentProviders().get(environmentId) ??
    EMPTY_PROVIDERS) as readonly ServerProvider[];
  const sources = useServerConfigs().get(environmentId)?.usageLimitSources ?? EMPTY_SOURCES;
  const settings = useEnvironmentSettings(environmentId);
  return (
    <AgentRoutingSettingsView
      environmentId={environmentId}
      settings={settings}
      providers={providers}
      sources={sources}
    />
  );
}

export function AgentRoutingSettingsView({
  environmentId,
  settings,
  providers,
  sources,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: UnifiedSettings;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const searchableSetting = useSearchableSetting();
  const config = useFlywheelConfig(environmentId);
  const preferencesLoaded = useFlywheelPreferencesLoaded(environmentId);
  const updateConfig = (update: (config: FlywheelConfig) => FlywheelConfig) =>
    updateFlywheelConfig(environmentId, update);
  const routingBadge = (instanceId: string) => {
    const routing = config.providerRouting?.[instanceId];
    return routing === "off" ? gt`Off` : routing === "fallback" ? gt`Fallback` : null;
  };
  const allEntries = deriveProviderInstanceEntries(providers);
  const entries = connectedEntries(providers);
  const readyIds = new Set(entries.map((entry) => entry.instanceId));
  const modelOptions = pickerModelOptions(entries, settings);
  const first = entries.find((entry) => (modelOptions.get(entry.instanceId)?.length ?? 0) > 0);
  const firstModel = first ? modelOptions.get(first.instanceId)![0]!.slug : null;

  const providerItems: ReadonlyArray<{ value: FlywheelProviderRouting; label: string }> = [
    { value: "prefer", label: gt`Prefer` },
    { value: "normal", label: gt({ context: "provider routing preference" })`Normal` },
    { value: "fallback", label: gt`Fallback only` },
    { value: "off", label: gt`Off` },
  ];
  const reserveItems: ReadonlyArray<{ value: FlywheelReserveAction; label: string }> = [
    { value: "switch", label: gt`Switch` },
    { value: "ask", label: gt`Ask` },
    { value: "pause", label: gt`Pause` },
  ];
  const tierLabels: Record<FlywheelStrength, string> = {
    light: gt({ context: "model tier" })`Light`,
    standard: gt({ context: "model tier" })`Standard`,
    strong: gt({ context: "model tier" })`Strong`,
  };

  const setTier = (tier: FlywheelStrength, model: ModelSelection | null, effort: string | null) =>
    updateConfig((current) => {
      const tierOverrides = { ...current.tierOverrides };
      if (model === null && effort === null) delete tierOverrides[tier];
      else tierOverrides[tier] = { model, effort };
      return { ...current, tierOverrides };
    });
  const setReserves = (patch: Partial<FlywheelConfig["reserves"]>) =>
    updateConfig((current) => ({ ...current, reserves: { ...current.reserves, ...patch } }));
  const spend = config.maxQuotaSpend ?? 0;
  const setFallbacks = (next: readonly ModelSelection[]) =>
    updateConfig((current) => ({ ...current, fallbacks: next }));

  const providersSection = searchableSetting("routing-providers");
  const tiersSection = searchableSetting("routing-tiers");
  const reservesSection = searchableSetting("routing-reserves");

  if (!preferencesLoaded)
    return (
      <SettingsPageContainer>
        <Spinner size="sm" tone="muted" />
      </SettingsPageContainer>
    );

  return (
    <SettingsPageContainer>
      <SettingsSection id={providersSection.id} title={gt`Providers`}>
        {entries.length === 0 ? (
          <SettingsRow
            title={gt`No connected providers`}
            control={
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void navigate({ to: "/settings/providers", search: { environmentId } })
                }
              >
                {gt`Providers`}
              </Button>
            }
          />
        ) : (
          entries.map((entry) => {
            const model = modelOptions.get(entry.instanceId)?.[0]?.slug ?? entry.models[0]?.slug;
            const reading = model
              ? readQuota(createModelSelection(entry.instanceId, model), providers, sources)
              : null;
            const quota =
              reading && !reading.unknown
                ? { session: reading.session ?? "–", weekly: reading.weekly ?? "–" }
                : null;
            return (
              <SettingsRow
                key={entry.instanceId}
                title={
                  <span className="flex min-w-0 items-center gap-2">
                    <EntryIcon entry={entry} />
                    <span className="truncate">{entry.displayName}</span>
                    {quota ? (
                      <span
                        className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground"
                        aria-label={gt`${{ session: quota.session }}% of the 5-hour window and ${{ weekly: quota.weekly }}% of the weekly window remaining`}
                      >
                        {quota.session}% · {quota.weekly}%
                      </span>
                    ) : null}
                  </span>
                }
                control={
                  <ChoiceSelect
                    value={config.providerRouting?.[entry.instanceId] ?? "normal"}
                    items={providerItems}
                    ariaLabel={gt`${{ provider: entry.displayName }} routing`}
                    onChange={(routing) =>
                      updateConfig((current) =>
                        withProviderRouting(current, entry.instanceId, routing),
                      )
                    }
                  />
                }
              />
            );
          })
        )}
      </SettingsSection>

      <SettingsSection id={tiersSection.id} title={gt`Tiers`}>
        {first && firstModel ? (
          TIERS.map((tier) => {
            const override = config.tierOverrides?.[tier];
            const pinned = override?.model ?? null;
            const pinnedAvailable = pinned !== null && pinIsAvailable(pinned, modelOptions);
            const pinnedModel = pinnedAvailable
              ? entries
                  .find((entry) => entry.instanceId === pinned.instanceId)
                  ?.models.find((model) => model.slug === pinned.model)
              : undefined;
            const choices = pinned
              ? pinnedAvailable
                ? (reasoningChoices(pinnedModel) ?? [])
                : []
              : [
                  { value: "low", label: gt`Low` },
                  { value: "medium", label: gt`Medium` },
                  { value: "high", label: gt`High` },
                ];
            const effort = override?.effort ?? null;
            const effortItems = [{ value: AUTO, label: gt`Auto` }, ...choices];
            const shownEffort =
              effort !== null && choices.some((choice) => choice.value === effort) ? effort : AUTO;
            const badge = pinnedAvailable ? routingBadge(pinned.instanceId) : null;
            return (
              <SettingsRow
                key={tier}
                title={
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate">{tierLabels[tier]}</span>
                    {badge ? <RoutingBadge>{badge}</RoutingBadge> : null}
                  </span>
                }
                control={
                  <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                    <ProviderModelPicker
                      environmentId={environmentId}
                      activeInstanceId={pinnedAvailable ? pinned.instanceId : first.instanceId}
                      model={pinnedAvailable ? pinned.model : firstModel}
                      lockedProvider={null}
                      instanceEntries={entries}
                      modelOptionsByInstance={modelOptions}
                      size="xs"
                      compact
                      popupAlign="end"
                      triggerClassName={cn(
                        SETTINGS_PICKER_TRIGGER_CLASSNAME,
                        PICKER_TRIGGER_CLASSNAME,
                        "w-44",
                        pinned !== null &&
                          !pinnedAvailable &&
                          "text-muted-foreground dark:text-muted-foreground",
                      )}
                      triggerSuffix={PICKER_CHEVRON}
                      triggerAriaLabel={gt`${{ tier: tierLabels[tier] }} model`}
                      {...(pinnedAvailable
                        ? {}
                        : {
                            triggerLabel: pinned
                              ? gt`${{ model: pinned.model }} · Unavailable`
                              : gt`Auto`,
                          })}
                      onInstanceModelChange={(instanceId, model) =>
                        setTier(tier, createModelSelection(instanceId, model), null)
                      }
                    />
                    <ChoiceSelect
                      value={shownEffort}
                      items={effortItems}
                      className="w-28"
                      disabled={effortItems.length <= 1}
                      ariaLabel={gt`${{ tier: tierLabels[tier] }} reasoning`}
                      onChange={(value) => setTier(tier, pinned, value === AUTO ? null : value)}
                    />
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      className={pinned ? undefined : "invisible"}
                      disabled={!pinned}
                      aria-hidden={!pinned}
                      tabIndex={pinned ? undefined : -1}
                      aria-label={gt`${{ tier: tierLabels[tier] }} model: use Auto`}
                      onClick={() => setTier(tier, null, null)}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>
                }
              />
            );
          })
        ) : (
          <SettingsRow title={gt`Connect a provider to pin tier models`} />
        )}
      </SettingsSection>

      <SettingsSection title={gt`Runs`}>
        <SettingsRow
          {...searchableSetting("routing-commit-cadence")}
          control={
            <CadenceSlider
              className="w-80"
              value={config.ciLevel ?? "manual"}
              onChange={(ciLevel) => updateConfig((current) => ({ ...current, ciLevel }))}
            />
          }
        />
      </SettingsSection>

      <SettingsSection id={reservesSection.id} title={gt`Reserves`}>
        <SettingsRow
          {...searchableSetting("routing-session-reserve")}
          control={
            <ReserveSlider
              hideLabel
              className={SLIDER_CLASSNAME}
              label={gt`5-hour reserve`}
              value={config.reserves.sessionPercent}
              max={RESERVE_PERCENT_LIMITS.reserve}
              onChange={(sessionPercent) => setReserves({ sessionPercent })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("routing-weekly-reserve")}
          control={
            <ReserveSlider
              hideLabel
              className={SLIDER_CLASSNAME}
              label={gt`Weekly reserve`}
              value={config.reserves.weeklyPercent}
              max={RESERVE_PERCENT_LIMITS.reserve}
              onChange={(weeklyPercent) => setReserves({ weeklyPercent })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("routing-max-spend")}
          control={
            <ReserveSlider
              hideLabel
              className={SLIDER_CLASSNAME}
              label={gt`Max spend per run`}
              value={spend}
              max={RESERVE_PERCENT_LIMITS.spend}
              {...(spend === 0 ? { valueLabel: gt`Off` } : {})}
              onChange={(maxQuotaSpend) =>
                updateConfig((current) => ({ ...current, maxQuotaSpend }))
              }
            />
          }
        />
        <SettingsRow
          {...searchableSetting("routing-on-reserve")}
          control={
            <ChoiceSelect
              value={config.reserves.onReserve}
              items={reserveItems}
              className="w-24"
              ariaLabel={gt`At reserve`}
              onChange={(onReserve) => setReserves({ onReserve })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("routing-conserve-reasoning")}
          control={
            <Switch
              aria-label={gt`Conserve reasoning`}
              checked={config.reserves.reduceEffort}
              onCheckedChange={(reduceEffort) => setReserves({ reduceEffort })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("routing-auto-resume")}
          control={
            <Switch
              aria-label={gt`Auto-resume`}
              checked={config.autoResume ?? true}
              onCheckedChange={(autoResume) =>
                updateConfig((current) => ({ ...current, autoResume }))
              }
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Routing & fallbacks`}>
        <SettingsRow
          {...searchableSetting("routing-balance-usage")}
          control={
            <Switch
              aria-label={gt`Balance usage`}
              checked={config.balanceUsage}
              onCheckedChange={(balanceUsage) =>
                updateConfig((current) => ({ ...current, balanceUsage }))
              }
            />
          }
        />
        <SettingsRow
          {...searchableSetting("routing-cross-provider-review")}
          control={
            <Switch
              aria-label={gt`Cross-provider review`}
              checked={config.crossProviderReview ?? true}
              onCheckedChange={(crossProviderReview) =>
                updateConfig((current) => ({ ...current, crossProviderReview }))
              }
            />
          }
        />
        <SettingsRow
          {...searchableSetting("routing-fallbacks")}
          control={
            first && firstModel ? (
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={first.instanceId}
                model={firstModel}
                lockedProvider={null}
                instanceEntries={entries}
                modelOptionsByInstance={modelOptions}
                size="xs"
                compact
                popupAlign="end"
                triggerClassName={cn(SETTINGS_PICKER_TRIGGER_CLASSNAME, PICKER_TRIGGER_CLASSNAME)}
                triggerSuffix={PICKER_CHEVRON}
                triggerLabel={gt`Add model`}
                triggerAriaLabel={gt`Add fallback model`}
                onInstanceModelChange={(instanceId, model) => {
                  const selection = createModelSelection(instanceId, model);
                  if (!hasSelection(config.fallbacks, selection))
                    setFallbacks([...config.fallbacks, selection]);
                }}
              />
            ) : null
          }
        />
        {config.fallbacks.map((selection, index) => {
          const entry = allEntries.find(
            (candidate) => candidate.instanceId === selection.instanceId,
          );
          const connected = readyIds.has(selection.instanceId);
          const label = describeSelection(allEntries, selection).modelLabel;
          return (
            <SettingsRow
              key={`${selection.instanceId}:${selection.model}`}
              title={
                <span className={cn("flex min-w-0 items-center gap-2", !connected && "opacity-64")}>
                  <span className="w-4 shrink-0 text-xs tabular-nums text-muted-foreground">
                    {index + 1}
                  </span>
                  {entry ? <EntryIcon entry={entry} /> : null}
                  <span className="truncate">{label}</span>
                  {connected ? (
                    config.providerRouting?.[selection.instanceId] === "off" ? (
                      <RoutingBadge>{gt`Off`}</RoutingBadge>
                    ) : null
                  ) : (
                    <RoutingBadge>{gt`Unavailable`}</RoutingBadge>
                  )}
                </span>
              }
              control={
                <div className="flex items-center gap-0.5">
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={index === 0}
                    aria-label={gt`Move ${{ model: label }} up`}
                    onClick={() => setFallbacks(moveItem(config.fallbacks, index, -1))}
                  >
                    <ArrowUpIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={index === config.fallbacks.length - 1}
                    aria-label={gt`Move ${{ model: label }} down`}
                    onClick={() => setFallbacks(moveItem(config.fallbacks, index, 1))}
                  >
                    <ArrowDownIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`Remove ${{ model: label }}`}
                    onClick={() => setFallbacks(withoutIndex(config.fallbacks, index))}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
              }
            />
          );
        })}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
