import { useGT } from "gt-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ServerProvider,
  ThreadId,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import { createModelSelection } from "@t3tools/shared/model";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  NetworkIcon,
  GaugeIcon,
  HammerIcon,
  MessageSquareIcon,
  LayersIcon,
  PlusIcon,
  WandIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import { ComposerBanner } from "../components/chat/ComposerBanner";
import { useComposerMenuProps } from "../components/chat/composerEventScope";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { LimitWindows } from "../components/usage/UsageLimits";
import type { ProviderInstanceEntry } from "../providerInstances";
import { useServerConfigs } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { FlywheelIcon } from "./FlywheelIcon";
import {
  belowReserve,
  BRIEF_SECTION_LABELS,
  BRIEF_SECTIONS,
  buildBriefSections,
  composeBrief,
  defaultBriefSectionsEnabled,
  DURATION_PRESETS_MINUTES,
  FLYWHEEL_PROFILE_TASKS,
  FLYWHEEL_PROFILES,
  formatDuration,
  formatSubagents,
  newCustomRoleId,
  profileLabel,
  resolveProfile,
  selectedTasks,
  suggestProfile,
  toggleTask,
  type BriefSectionId,
  type BriefSections,
  type FlywheelAutonomy,
  type FlywheelConfig,
  type FlywheelReserveAction,
} from "./flywheelModel";
import { readQuota } from "./flywheelQuota";
import { FlywheelAgentsMenu, useFlywheelAgents } from "./FlywheelRunPanel";
import { describeSelection } from "./flywheelSend";
import {
  flywheelThreadKey,
  useFlywheelRun,
  useFlywheelStore,
  sendAction,
  type FlywheelRun,
} from "./flywheelStore";

import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../state/server";
import { useWorkspaceFacts } from "./flywheelWorkspace";
type PickerProps = ComponentProps<typeof ProviderModelPicker>;

export interface FlywheelPickerContext {
  readonly environmentId: EnvironmentId;
  readonly workspaceCwd: string | null;
  /** The chat's model, which leads every Flywheel session. */
  readonly lead: ModelSelection;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: PickerProps["modelOptionsByInstance"];
  readonly keybindings?: PickerProps["keybindings"];
}

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

const RunKeyContext = createContext<string | null>(null);

function useConfig() {
  const key = useContext(RunKeyContext);
  const config = useFlywheelStore(
    (state) => (key ? state.runs[key]?.config : undefined) ?? state.config,
  );
  const setConfig = (update: (current: FlywheelConfig) => FlywheelConfig) => {
    const store = useFlywheelStore.getState();
    if (!key) return store.setConfig(update);
    const run = store.runs[key];
    if (run)
      void sendAction(run, { type: "configure", config: update(run.config ?? store.config) });
  };
  return [config, setConfig] as const;
}

function useUsageInputs(environmentId: EnvironmentId) {
  const providers = (useEnvironmentProviders().get(environmentId) ?? []) as ServerProvider[];
  const sources = useServerConfigs().get(environmentId)?.usageLimitSources ?? EMPTY_SOURCES;
  return { providers, sources };
}

// Composer button: arms Flywheel, or shows and hides a live session's bar above the composer.

export function FlywheelComposerButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
}) {
  const canOperate = useAtomValue(
    serverEnvironment.mutateFlywheel.permissionAtom(props.environmentId),
  );
  const armed = useFlywheelStore((state) => state.armed);
  const setArmed = useFlywheelStore((state) => state.setArmed);
  const updateRun = useFlywheelStore((state) => state.updateRun);
  const threadKey = props.threadId ? flywheelThreadKey(props.environmentId, props.threadId) : null;
  const run = useFlywheelRun(threadKey);
  const live = run !== null && run.status !== "ended";
  const label = live
    ? run.panelOpen
      ? "Hide Flywheel"
      : "Show Flywheel"
    : armed
      ? "Turn Flywheel off"
      : "Turn Flywheel on";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant={armed || live ? "ghost" : "ghost-muted"}
            size="compact"
            disabled={!canOperate && !live}
            aria-pressed={live ? run.panelOpen : armed}
            aria-label={label}
            data-pressed={(live ? run.panelOpen : armed) ? "" : undefined}
            className="relative"
            onClick={() => {
              if (live && threadKey) {
                updateRun(threadKey, (current) => ({ ...current, panelOpen: !current.panelOpen }));
                return;
              }
              setArmed(!armed);
            }}
          />
        }
      >
        <FlywheelIcon className="size-3.5" spinning={run?.status === "running"} />
        <span className="hidden sm:inline">Flywheel</span>
        {live ? (
          <span
            aria-hidden
            className={cn(
              "absolute end-0.5 top-0.5 size-1.5 rounded-full",
              run.status === "running" ? "bg-success" : "bg-warning",
            )}
          />
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

// The tray: quick menus above the composer while Flywheel is armed or a session is shown.

function TrayChip(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value?: ReactNode;
  readonly valueClassName?: string;
  readonly children: ReactNode;
  readonly width?: "sm" | "md" | "lg";
}) {
  const menuProps = useComposerMenuProps();
  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="ghost-muted" size="xs" />}>
        <span className="text-muted-foreground [&>svg]:size-3.5">{props.icon}</span>
        {/* The icon names the menu; the label stays for screen readers so the tray fits one row. */}
        <span className={props.value === undefined ? undefined : "sr-only"}>{props.label}</span>
        {props.value !== undefined ? (
          <span className={cn("max-w-36 truncate", props.valueClassName ?? "text-foreground/80")}>
            {props.value}
          </span>
        ) : null}
        <ChevronDownIcon className="size-3 opacity-60" />
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="start"
        padding="compact"
        width={props.width ?? "md"}
        className="max-h-[min(34rem,70dvh)] overflow-y-auto"
        {...menuProps}
      >
        {props.children}
      </PopoverPopup>
    </Popover>
  );
}

function SectionLabel({ children }: { readonly children: ReactNode }) {
  return <div className="px-1 pb-1 font-medium text-muted-foreground text-xs">{children}</div>;
}

function Choice(props: {
  readonly selected: boolean;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly onSelect: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-md border border-transparent",
        props.selected && "border-border bg-accent/40",
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={props.selected}
        onClick={props.onSelect}
        className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-foreground text-sm">{props.title}</span>
          {props.description ? (
            <span className="block text-muted-foreground text-xs">{props.description}</span>
          ) : null}
        </span>
        {props.selected ? <CheckIcon className="mt-0.5 size-3.5 shrink-0" /> : null}
      </button>
      {props.selected && props.children ? <div className="px-2 pb-2">{props.children}</div> : null}
    </div>
  );
}

function Segmented<T extends string>(props: {
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly onChange: (value: T) => void;
  readonly label: string;
}) {
  return (
    <div role="radiogroup" aria-label={props.label} className="flex rounded-lg bg-input/40 p-0.5">
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === props.value}
          onClick={() => props.onChange(option.value)}
          className={cn(
            "h-6 flex-1 rounded-md px-2 text-muted-foreground text-xs hover:text-foreground",
            option.value === props.value && "bg-input/72 text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function NumberInput(props: {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly label: string;
  readonly onChange: (value: number) => void;
  readonly suffix?: string;
}) {
  // A draft while typing, so clearing the field does not snap it to the minimum.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const next = Number(draft);
    setDraft(null);
    if (draft.trim() === "" || !Number.isFinite(next)) return;
    props.onChange(Math.min(props.max, Math.max(props.min, Math.round(next))));
  };
  return (
    <label className="flex items-center justify-between gap-2 text-xs">
      <span className="text-muted-foreground">{props.label}</span>
      <span className="flex items-center gap-1">
        <Input
          type="number"
          size="sm"
          min={props.min}
          max={props.max}
          value={draft ?? String(props.value)}
          aria-label={props.label}
          className="w-16"
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
        />
        {props.suffix ? <span className="text-muted-foreground">{props.suffix}</span> : null}
      </span>
    </label>
  );
}

function ProfileMenu({ idea }: { readonly idea: string }) {
  const [config, setConfig] = useConfig();
  const [custom, setCustom] = useState("");
  const profile = resolveProfile(config, idea);
  const tasks = selectedTasks(config, profile);
  const suggestion = suggestProfile(idea);
  const unselected = FLYWHEEL_PROFILE_TASKS[profile].filter((task) => !tasks.includes(task));
  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <SectionLabel>Profile</SectionLabel>
        <div role="radiogroup" aria-label="Profile" className="grid grid-cols-2 gap-1 px-1">
          {FLYWHEEL_PROFILES.map((entry) => {
            const selected = config.profile === entry.id;
            return (
              <Tooltip key={entry.id}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setConfig((current) => ({ ...current, profile: entry.id }))}
                      className={cn(
                        "h-7 truncate rounded-md border px-2 text-start text-xs",
                        selected
                          ? "border-foreground/30 bg-accent font-medium text-foreground"
                          : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    />
                  }
                >
                  {entry.id === "auto" && idea.trim() && suggestion !== "auto"
                    ? `Auto · ${profileLabel(suggestion)}`
                    : entry.label}
                </TooltipTrigger>
                <TooltipPopup side="top">{entry.description}</TooltipPopup>
              </Tooltip>
            );
          })}
        </div>
      </div>
      <div className="grid gap-1.5">
        <SectionLabel>{profileLabel(profile)} tasks</SectionLabel>
        {tasks.length ? (
          <ul className="flex flex-wrap gap-1 px-1" aria-label="Selected tasks">
            {tasks.map((task) => (
              <li key={task}>
                <button
                  type="button"
                  aria-label={`Remove ${task}`}
                  onClick={() => setConfig((current) => toggleTask(current, profile, task))}
                  className="group/chip inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs hover:border-destructive/40 hover:text-muted-foreground"
                >
                  <span className="group-hover/chip:line-through">{task}</span>
                  <XIcon className="size-3 opacity-0 group-hover/chip:opacity-70" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-1 text-muted-foreground text-xs">
            No tasks selected. The lead plans freely.
          </p>
        )}
        {unselected.length ? (
          <div className="flex flex-wrap gap-1 px-1" aria-label="Add tasks">
            {unselected.map((task) => (
              <button
                key={task}
                type="button"
                onClick={() => setConfig((current) => toggleTask(current, profile, task))}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-border px-2 text-muted-foreground text-xs hover:text-foreground"
              >
                <PlusIcon className="size-3" />
                {task}
              </button>
            ))}
          </div>
        ) : null}
        <form
          className="flex gap-1 px-1"
          onSubmit={(event) => {
            event.preventDefault();
            const task = custom.trim();
            if (!task || tasks.includes(task)) return;
            setConfig((current) => toggleTask(current, profile, task));
            setCustom("");
          }}
        >
          <Input
            size="sm"
            value={custom}
            placeholder="Add your own task"
            aria-label="Add your own task"
            onChange={(event) => setCustom(event.currentTarget.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={!custom.trim()}>
            Add
          </Button>
        </form>
      </div>
    </div>
  );
}

function DurationMenu({ context }: { context: FlywheelPickerContext }) {
  const gt = useGT();
  const { suggestion } = useWorkspaceFacts(context.environmentId, context.workspaceCwd);
  const [config, setConfig] = useConfig();
  const minutes = config.duration.kind === "minutes" ? config.duration.minutes : null;
  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <SectionLabel>Duration</SectionLabel>
        <div className="grid grid-cols-4 gap-1 px-1">
          {DURATION_PRESETS_MINUTES.map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={minutes === value ? "secondary" : "ghost"}
              aria-pressed={minutes === value}
              onClick={() =>
                setConfig((current) => ({
                  ...current,
                  duration: { kind: "minutes", minutes: value },
                }))
              }
            >
              {formatDuration({ kind: "minutes", minutes: value })}
            </Button>
          ))}
        </div>
        <div className="px-1">
          <Button
            type="button"
            size="sm"
            className="w-full"
            variant={config.duration.kind === "untilFinished" ? "secondary" : "outline"}
            aria-pressed={config.duration.kind === "untilFinished"}
            onClick={() =>
              setConfig((current) => ({ ...current, duration: { kind: "untilFinished" } }))
            }
          >
            Until the task is finished
          </Button>
        </div>
        <div className="grid gap-1.5 px-1">
          {minutes !== null ? (
            <NumberInput
              label="Custom length"
              value={minutes}
              min={1}
              max={1440}
              suffix="min"
              onChange={(value) =>
                setConfig((current) => ({
                  ...current,
                  duration: { kind: "minutes", minutes: value },
                }))
              }
            />
          ) : null}
          <NumberInput
            label="Iteration cap (0 = none)"
            value={config.maxIterations}
            min={0}
            max={500}
            onChange={(value) => setConfig((current) => ({ ...current, maxIterations: value }))}
          />
        </div>
        <p className="px-1 text-muted-foreground text-xs">
          {minutes !== null
            ? "Finishes the task, then keeps improving and verifying until time runs out."
            : "Stops as soon as the lead reports the objective done and verified."}
        </p>
      </div>
      <div className="grid gap-1.5 px-1">
        <label className="grid gap-1 text-xs">
          {gt`Verification command`}
          <Input
            value={config.verificationCommand ?? ""}
            maxLength={4096}
            placeholder={suggestion ?? gt`Optional`}
            onChange={(event) => {
              const verificationCommand = event.currentTarget.value;
              setConfig((current) => ({ ...current, verificationCommand }));
            }}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          {gt`Runs in the workspace on the server when Build reports completion. Failure output goes to the lead.`}
        </p>
        {suggestion && !config.verificationCommand && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setConfig((current) => ({ ...current, verificationCommand: suggestion }))
            }
          >
            {gt`Use ${{ suggestion }}`}
          </Button>
        )}
        <SectionLabel>Autonomy</SectionLabel>
        <Segmented
          label="Autonomy"
          value={config.autonomy}
          options={[
            { value: "build", label: "Build" },
            { value: "consult", label: "Consult" },
          ]}
          onChange={(autonomy) => setConfig((current) => ({ ...current, autonomy }))}
        />
      </div>
    </div>
  );
}

/** `autonomy` is the live session's mode, which can differ from the next session's setting. */
function SubagentsMenu(props: { readonly autonomy: FlywheelAutonomy }) {
  const [config, setConfig] = useConfig();
  const consult = props.autonomy === "consult";
  const { subagents } = config;
  return (
    <div className="grid gap-2">
      <div role="radiogroup" aria-label="Subagents" className="grid gap-0.5">
        <SectionLabel>Subagents</SectionLabel>
        <Choice
          selected={subagents.mode === "asNeeded"}
          title="Use subagents as needed"
          onSelect={() => setConfig((current) => ({ ...current, subagents: { mode: "asNeeded" } }))}
        />
        <Choice
          selected={subagents.mode === "limit"}
          title="Limit subagents"
          onSelect={() =>
            setConfig((current) =>
              current.subagents.mode === "limit"
                ? current
                : { ...current, subagents: { mode: "limit", max: 4, concurrent: 2 } },
            )
          }
        >
          {subagents.mode === "limit" ? (
            <div className="grid gap-1.5">
              <NumberInput
                label="Total"
                value={subagents.max}
                min={1}
                max={12}
                onChange={(max) =>
                  setConfig((current) => ({
                    ...current,
                    subagents: {
                      mode: "limit",
                      max,
                      concurrent: Math.min(
                        current.subagents.mode === "limit"
                          ? current.subagents.concurrent
                          : subagents.concurrent,
                        max,
                      ),
                    },
                  }))
                }
              />
              <NumberInput
                label="At once"
                value={subagents.concurrent}
                min={1}
                max={subagents.max}
                onChange={(concurrent) =>
                  setConfig((current) => ({
                    ...current,
                    subagents: {
                      mode: "limit",
                      max: subagents.max,
                      concurrent: Math.min(concurrent, subagents.max),
                    },
                  }))
                }
              />
            </div>
          ) : null}
        </Choice>
        <Choice
          selected={subagents.mode === "none"}
          title="Lead only"
          onSelect={() => setConfig((current) => ({ ...current, subagents: { mode: "none" } }))}
        />
      </div>
      {subagents.mode === "none" ? null : (
        <div className="grid gap-1.5 border-border border-t px-1 pt-2 text-xs">
          <label className="flex items-center justify-between gap-3">
            <span className="font-medium">Branch and PR per feature</span>
            {/* Consult makes no edits, so there is nothing to branch. */}
            <Switch
              size="sm"
              disabled={consult}
              checked={config.branchPerSubagent && !consult}
              onCheckedChange={(branchPerSubagent) =>
                setConfig((current) => ({ ...current, branchPerSubagent }))
              }
            />
          </label>
          {config.branchPerSubagent && !consult ? (
            <span className="flex items-center gap-1.5 rounded-md bg-warning/16 px-2 py-1 text-warning-foreground">
              <TriangleAlertIcon className="size-3.5 shrink-0" />
              Increases usage by about 25%
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

function ModelPickerButton(props: {
  readonly context: FlywheelPickerContext;
  readonly value: ModelSelection | null;
  readonly fallbackLabel: string;
  readonly ariaLabel: string;
  readonly triggerClassName?: string;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const shown = props.value ?? props.context.lead;
  return (
    <ProviderModelPicker
      environmentId={props.context.environmentId}
      workspaceCwd={props.context.workspaceCwd}
      activeInstanceId={shown.instanceId}
      model={shown.model}
      lockedProvider={null}
      instanceEntries={props.context.instanceEntries}
      modelOptionsByInstance={props.context.modelOptionsByInstance}
      {...(props.context.keybindings ? { keybindings: props.context.keybindings } : {})}
      size="xs"
      compact
      popupAlign="end"
      {...(props.value === null ? { triggerLabel: props.fallbackLabel } : {})}
      triggerAriaLabel={props.ariaLabel}
      {...(props.triggerClassName ? { triggerClassName: props.triggerClassName } : {})}
      onInstanceModelChange={(instanceId: ProviderInstanceId, model: string) =>
        props.onChange(createModelSelection(instanceId, model))
      }
    />
  );
}

function SelectionLabel(props: {
  readonly context: FlywheelPickerContext;
  readonly selection: ModelSelection;
}) {
  const entry = props.context.instanceEntries.find(
    (candidate) => candidate.instanceId === props.selection.instanceId,
  );
  const described = describeSelection(props.context.instanceEntries, props.selection);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {entry ? (
        <ProviderInstanceIcon
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          accentColor={entry.accentColor}
          size="compact"
        />
      ) : null}
      <span className="truncate">{described.modelLabel}</span>
    </span>
  );
}

function UsageMenu({ context }: { readonly context: FlywheelPickerContext }) {
  const gt = useGT();
  const [config, setConfig] = useConfig();
  const [editing, setEditing] = useState(false);
  const { providers, sources } = useUsageInputs(context.environmentId);
  const minute = useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot);
  const now = Date.parse(`${minute}:00Z`);
  const entries = context.instanceEntries.filter((entry) => entry.enabled && entry.isAvailable);
  const reserves = config.reserves;
  const setReserves = (update: Partial<FlywheelConfig["reserves"]>) =>
    setConfig((current) => ({ ...current, reserves: { ...current.reserves, ...update } }));
  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between px-1">
        <span className="font-medium text-muted-foreground text-xs">Usage limits</span>
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          aria-expanded={editing}
          onClick={() => setEditing((value) => !value)}
        >
          {editing ? "Done" : `Reserves ${reserves.sessionPercent}% · ${reserves.weeklyPercent}%`}
        </Button>
      </div>
      {editing ? (
        <div className="grid gap-2 px-1">
          <NumberInput
            label={gt`Max quota spend (0 = off)`}
            suffix="%"
            min={0}
            max={100}
            value={config.maxQuotaSpend ?? 0}
            onChange={(maxQuotaSpend) => setConfig((current) => ({ ...current, maxQuotaSpend }))}
          />
          <p className="text-xs text-muted-foreground">{gt`Pauses between turns when a provider uses this much of its 5-hour window during the run.`}</p>
          <ReserveSlider
            label="Keep in the 5-hour window"
            value={reserves.sessionPercent}
            onChange={(sessionPercent) => setReserves({ sessionPercent })}
          />
          <ReserveSlider
            label="Keep in the weekly window"
            value={reserves.weeklyPercent}
            onChange={(weeklyPercent) => setReserves({ weeklyPercent })}
          />
          <div className="grid gap-1">
            <span className="text-muted-foreground text-xs">At a reserve</span>
            <Segmented<FlywheelReserveAction>
              label="At a reserve"
              value={reserves.onReserve}
              options={[
                { value: "switch", label: "Switch model" },
                { value: "ask", label: "Ask first" },
                { value: "pause", label: "Pause" },
              ]}
              onChange={(onReserve) => setReserves({ onReserve })}
            />
          </div>
          <label className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">Conserve within 5 points of a reserve</span>
            <Switch
              size="sm"
              checked={reserves.reduceEffort}
              onCheckedChange={(reduceEffort) => setReserves({ reduceEffort })}
            />
          </label>
          <div className="grid gap-1">
            <span className="text-muted-foreground text-xs">
              Switch to, in order {config.fallbacks.length ? "" : "(empty: any provider with room)"}
            </span>
            {config.fallbacks.map((selection, index) => (
              <div
                key={`${selection.instanceId}:${selection.model}`}
                className="flex items-center justify-between gap-2 rounded-md bg-accent/40 px-2 py-1 text-xs"
              >
                <SelectionLabel context={context} selection={selection} />
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-destructive"
                  aria-label="Remove fallback"
                  onClick={() =>
                    setConfig((current) => ({
                      ...current,
                      fallbacks: current.fallbacks.filter((_, i) => i !== index),
                    }))
                  }
                >
                  <XIcon />
                </Button>
              </div>
            ))}
            {/* Dashed like an empty slot, so it reads as the place to add one. */}
            <div className="flex items-center gap-1 rounded-md border border-border/70 border-dashed ps-2 text-muted-foreground text-xs">
              <PlusIcon className="size-3 shrink-0" />
              <ModelPickerButton
                context={context}
                value={null}
                fallbackLabel="Add a fallback model"
                ariaLabel="Add a fallback model"
                onChange={(selection) =>
                  setConfig((current) =>
                    current.fallbacks.some(
                      (s) => s.instanceId === selection.instanceId && s.model === selection.model,
                    )
                      ? current
                      : { ...current, fallbacks: [...current.fallbacks, selection] },
                  )
                }
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-3 px-1">
          {entries.map((entry) => {
            const report = collectProviderUsageLimits(entry.instanceId, providers, sources, now);
            const account = report?.accounts.find(
              (candidate) => !candidate.limits.unavailable && candidate.limits.windows.length > 0,
            );
            return (
              <section key={entry.instanceId} className="grid gap-1">
                <div className="flex items-center gap-1.5 text-xs">
                  <ProviderInstanceIcon
                    driverKind={entry.driverKind}
                    displayName={entry.displayName}
                    accentColor={entry.accentColor}
                    size="compact"
                  />
                  <span className="font-medium">{entry.displayName}</span>
                  {entry.instanceId === context.lead.instanceId ? (
                    <span className="text-muted-foreground">· lead</span>
                  ) : null}
                </div>
                {account ? (
                  <LimitWindows
                    compact
                    driver={account.driver}
                    accentColor={account.accentColor}
                    windows={account.limits.windows}
                    now={now}
                  />
                ) : (
                  <span className="text-muted-foreground text-xs">No usage reported.</span>
                )}
              </section>
            );
          })}
          <label className="flex items-center justify-between gap-2 border-border border-t pt-2 text-xs">
            <span className="font-medium">Balance usage across providers</span>
            <Switch
              size="sm"
              checked={config.balanceUsage}
              onCheckedChange={(balanceUsage) =>
                setConfig((current) => ({ ...current, balanceUsage }))
              }
            />
          </label>
        </div>
      )}
    </div>
  );
}

function ReserveSlider(props: {
  readonly label: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
}) {
  return (
    <label className="grid gap-1 text-xs">
      <span className="flex justify-between text-muted-foreground">
        <span>{props.label}</span>
        <span className="text-foreground tabular-nums">{props.value}%</span>
      </span>
      <input
        type="range"
        min={0}
        max={90}
        step={5}
        value={props.value}
        aria-label={props.label}
        className="w-full accent-primary"
        onChange={(event) => props.onChange(Number(event.currentTarget.value))}
      />
    </label>
  );
}

function TeamMenu({ context }: { readonly context: FlywheelPickerContext }) {
  const [config, setConfig] = useConfig();
  const [adding, setAdding] = useState<{ name: string; mission: string } | null>(null);
  const updateRole = (
    id: string,
    update: (role: FlywheelConfig["roles"][number]) => FlywheelConfig["roles"][number],
  ) =>
    setConfig((current) => ({
      ...current,
      roles: current.roles.map((role) => (role.id === id ? update(role) : role)),
    }));
  const draftName = adding?.name.trim().toLowerCase() ?? "";
  const nameTaken =
    draftName !== "" && config.roles.some((role) => role.name.trim().toLowerCase() === draftName);
  return (
    // Fixed columns with minmax(0, 1fr): an auto track grows to its widest row and clips the controls.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <SectionLabel>Team</SectionLabel>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
        <div className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5">
          <span className="min-w-0 flex-1">
            <span className="block text-sm">Lead</span>
            <span className="block truncate text-muted-foreground text-xs">
              From chat · coordinates and verifies
            </span>
          </span>
          <span className="min-w-0 max-w-32 text-xs">
            <SelectionLabel context={context} selection={context.lead} />
          </span>
        </div>
        {config.roles.map((role) => (
          <div
            key={role.id}
            className={cn(
              "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5",
              !role.enabled && "opacity-60",
            )}
          >
            <Switch
              size="sm"
              checked={role.enabled}
              aria-label={`${role.enabled ? "Disable" : "Enable"} ${role.name}`}
              onCheckedChange={(enabled) =>
                updateRole(role.id, (current) => ({ ...current, enabled }))
              }
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{role.name}</span>
              {role.mission ? (
                <span className="block truncate text-muted-foreground text-xs">{role.mission}</span>
              ) : null}
            </span>
            <span className="flex shrink-0 items-center gap-0.5">
              <ModelPickerButton
                context={context}
                value={role.model}
                fallbackLabel="Auto"
                ariaLabel={`Model for ${role.name}`}
                triggerClassName="max-w-28"
                onChange={(model) => updateRole(role.id, (current) => ({ ...current, model }))}
              />
              {role.model ? (
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  aria-label={`Use the lead's model for ${role.name}`}
                  onClick={() => updateRole(role.id, (current) => ({ ...current, model: null }))}
                >
                  Auto
                </Button>
              ) : null}
              {role.builtIn ? null : (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-destructive"
                  aria-label={`Delete ${role.name}`}
                  onClick={() =>
                    setConfig((current) => ({
                      ...current,
                      roles: current.roles.filter((candidate) => candidate.id !== role.id),
                    }))
                  }
                >
                  <Trash2Icon />
                </Button>
              )}
            </span>
          </div>
        ))}
      </div>
      {adding ? (
        <form
          className="grid gap-1.5 rounded-md border border-border p-2"
          onSubmit={(event) => {
            event.preventDefault();
            const name = adding.name.trim();
            if (!name || nameTaken) return;
            setConfig((current) => ({
              ...current,
              roles: [
                ...current.roles,
                {
                  id: newCustomRoleId(current.roles),
                  name,
                  mission: adding.mission.trim(),
                  builtIn: false,
                  enabled: true,
                  model: null,
                },
              ],
            }));
            setAdding(null);
          }}
        >
          <Input
            size="sm"
            autoFocus
            value={adding.name}
            placeholder="Role name, e.g. Security reviewer"
            aria-label="Role name"
            onChange={(event) => {
              const name = event.currentTarget.value;
              setAdding((current) => (current ? { ...current, name } : current));
            }}
          />
          {nameTaken ? (
            <span className="px-1 text-destructive-foreground text-xs">
              A role with this name already exists.
            </span>
          ) : null}
          <Input
            size="sm"
            value={adding.mission}
            placeholder="What this role owns"
            aria-label="Role mission"
            onChange={(event) => {
              const mission = event.currentTarget.value;
              setAdding((current) => (current ? { ...current, mission } : current));
            }}
          />
          <div className="flex justify-end gap-1">
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!adding.name.trim() || nameTaken}>
              Add role
            </Button>
          </div>
        </form>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          className="justify-start"
          onClick={() => setAdding({ name: "", mission: "" })}
        >
          <PlusIcon />
          Add a role
        </Button>
      )}
      <p className="px-1 text-muted-foreground text-xs">
        Built-in roles can be switched off; roles you add can be deleted. Work for a disabled role
        goes to the lead.
      </p>
    </div>
  );
}

function leadQuotaSummary(
  context: FlywheelPickerContext,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  reserves: FlywheelConfig["reserves"],
) {
  const reading = readQuota(context.lead, providers, sources);
  if (reading.unknown) return { value: undefined, belowReserve: false };
  return {
    value: `${reading.session ?? "–"}% / ${reading.weekly ?? "–"}%`,
    belowReserve: belowReserve(reading, reserves) !== null,
  };
}

function AgentsChip({ run }: { readonly run: FlywheelRun }) {
  const agents = useFlywheelAgents(run);
  const working = agents.filter((agent) => agent.activeRunId !== null).length;
  return (
    <TrayChip
      icon={<NetworkIcon />}
      label="Agents"
      value={`${agents.length + 1} agents${working ? ` · ${working} working` : ""}`}
      width="lg"
    >
      <FlywheelAgentsMenu run={run} />
    </TrayChip>
  );
}

export function FlywheelTray(props: {
  readonly context: FlywheelPickerContext;
  readonly idea: string;
  /** The thread's live session; its settings changes reach the lead with the next iteration. */
  readonly run: FlywheelRun | null;
}) {
  const defaults = useFlywheelStore((state) => state.config);
  const setArmed = useFlywheelStore((state) => state.setArmed);
  const updateRun = useFlywheelStore((state) => state.updateRun);
  const run = props.run !== null && props.run.status !== "ended" ? props.run : null;
  const config = run?.config ?? defaults;
  const { context } = props;
  const { providers, sources } = useUsageInputs(context.environmentId);
  const profile = resolveProfile(config, props.idea);
  const enabledRoleCount = config.roles.filter((role) => role.enabled).length;
  const quota = leadQuotaSummary(context, providers, sources, config.reserves);
  const durationLabel =
    config.maxIterations > 0
      ? `${formatDuration(config.duration)} · ${config.maxIterations} iter`
      : formatDuration(config.duration);
  return (
    <RunKeyContext value={run?.threadKey ?? null}>
      <ComposerBanner.Attachment>
        <ComposerBanner.Root data-flywheel-tray="true" variant="default">
          <ComposerBanner.Row>
            <ComposerBanner.Icon>
              <FlywheelIcon
                className="size-3.5 text-foreground"
                spinning={run?.status === "running"}
              />
            </ComposerBanner.Icon>
            <ComposerBanner.Content className="flex-wrap gap-0.5">
              {/* Profile and duration shape the session's start, so a live session hides them. */}
              {run ? null : (
                <TrayChip
                  icon={<LayersIcon />}
                  label="Profile"
                  value={
                    config.profile === "auto"
                      ? `Auto${profile !== "auto" ? ` · ${profileLabel(profile)}` : ""}`
                      : profileLabel(profile)
                  }
                >
                  <ProfileMenu idea={props.idea} />
                </TrayChip>
              )}
              {run ? null : (
                <TrayChip icon={<ClockIcon />} label="Duration" value={durationLabel} width="sm">
                  <DurationMenu context={context} />
                </TrayChip>
              )}
              {run ? <AgentsChip run={run} /> : null}
              {run ? (
                <TrayChip
                  icon={run.autonomy === "consult" ? <MessageSquareIcon /> : <HammerIcon />}
                  label="Mode"
                  value={run.autonomy === "consult" ? "Consult" : "Build"}
                  width="sm"
                >
                  <div className="grid gap-1.5 px-1">
                    <SectionLabel>Mode</SectionLabel>
                    <Segmented
                      label="Mode"
                      value={run.autonomy ?? "build"}
                      options={[
                        { value: "build", label: "Build" },
                        { value: "consult", label: "Consult" },
                      ]}
                      onChange={(autonomy) =>
                        void sendAction(run, { type: "mode", mode: autonomy })
                      }
                    />
                  </div>
                </TrayChip>
              ) : null}
              <TrayChip
                icon={<BotIcon />}
                label="Subagents"
                value={`${formatSubagents(config.subagents)}${
                  config.branchPerSubagent &&
                  config.subagents.mode !== "none" &&
                  (run?.autonomy ?? config.autonomy) !== "consult"
                    ? " · PRs"
                    : ""
                }`}
              >
                <SubagentsMenu autonomy={run?.autonomy ?? config.autonomy} />
              </TrayChip>
              <TrayChip
                icon={<GaugeIcon />}
                label={quota.belowReserve ? "Usage · below reserve" : "Usage"}
                value={quota.value}
                {...(quota.belowReserve ? { valueClassName: "text-warning-foreground" } : {})}
                width="lg"
              >
                <UsageMenu context={context} />
              </TrayChip>
              <TrayChip
                icon={<UsersIcon />}
                label="Team"
                value={
                  config.subagents.mode === "none"
                    ? "Not used"
                    : `${enabledRoleCount} role${enabledRoleCount === 1 ? "" : "s"}`
                }
                width="lg"
              >
                <TeamMenu context={context} />
              </TrayChip>
            </ComposerBanner.Content>
            <ComposerBanner.Actions>
              <ComposerBanner.Dismiss
                aria-label={run ? "Hide Flywheel" : "Turn Flywheel off"}
                onClick={() =>
                  run
                    ? updateRun(run.threadKey, (current) => ({ ...current, panelOpen: false }))
                    : setArmed(false)
                }
              />
            </ComposerBanner.Actions>
          </ComposerBanner.Row>
        </ComposerBanner.Root>
      </ComposerBanner.Attachment>
    </RunKeyContext>
  );
}

// Promptmaxxing: turn the idea in the composer into a role-framed, editable brief.

export function PromptmaxxingButton(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly branch: string | null;
  readonly prompt: string;
  readonly disabled?: boolean;
  readonly onApply: (brief: string) => void;
}) {
  const config = useFlywheelStore((state) => state.config);
  const menuProps = useComposerMenuProps();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{
    sections: BriefSections;
    enabled: Record<BriefSectionId, boolean>;
  } | null>(null);
  const gt = useGT();
  const improvePrompt = gt`Improve prompt`;
  const facts = useWorkspaceFacts(props.environmentId, props.prompt.trim() ? props.cwd : null);
  const profile = resolveProfile(config, props.prompt);
  const start = () => {
    const sections = buildBriefSections({
      idea: props.prompt,
      profile,
      tasks: selectedTasks(config, profile),
      autonomy: config.autonomy,
    });
    const context = [
      facts.manager ? `Package manager: ${facts.manager}.` : "",
      facts.scripts.length ? `Available scripts: ${facts.scripts.join(", ")}.` : "",
      facts.rules.length ? `Follow ${facts.rules.join(" and ")}.` : "",
      props.branch ? `Current branch: ${JSON.stringify(props.branch)}.` : "",
    ].filter(Boolean);
    if (context.length)
      sections.constraints = [sections.constraints, context.join(" ")].filter(Boolean).join("\n");
    if (facts.suggestion && config.autonomy !== "consult")
      sections.verify += " Run " + facts.suggestion + " when relevant.";
    setDraft({ sections, enabled: defaultBriefSectionsEnabled(sections) });
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) start();
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={props.disabled}
                  aria-label={improvePrompt}
                />
              }
            />
          }
        >
          <WandIcon />
        </TooltipTrigger>
        <TooltipPopup side="top">{improvePrompt}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side="top"
        align="start"
        padding="compact"
        width="lg"
        className="max-h-[min(36rem,75dvh)] overflow-y-auto"
        {...menuProps}
      >
        {!props.prompt.trim() ? (
          <p className="p-2 text-muted-foreground text-sm">
            Type your idea in the composer first, then open Promptmaxxing to shape it into a brief.
          </p>
        ) : draft ? (
          <div className="grid gap-2">
            <div className="flex items-center justify-between px-1">
              <span className="font-medium text-sm">{profileLabel(profile)} brief</span>
              <span className="text-muted-foreground text-xs">Editable</span>
            </div>
            <div className="flex flex-wrap gap-1 px-1">
              {BRIEF_SECTIONS.filter((id) => id !== "objective").map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={draft.enabled[id]}
                  onClick={() =>
                    setDraft((current) =>
                      current
                        ? {
                            ...current,
                            enabled: { ...current.enabled, [id]: !current.enabled[id] },
                          }
                        : current,
                    )
                  }
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs",
                    draft.enabled[id]
                      ? "border-border bg-accent text-foreground"
                      : "border-dashed border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {draft.enabled[id] ? (
                    <CheckIcon className="size-3" />
                  ) : (
                    <PlusIcon className="size-3" />
                  )}
                  {BRIEF_SECTION_LABELS[id]}
                </button>
              ))}
            </div>
            {BRIEF_SECTIONS.filter((id) => id === "objective" || draft.enabled[id]).map((id) => (
              <label key={id} className="grid gap-1 px-1">
                <span className="text-muted-foreground text-xs">{BRIEF_SECTION_LABELS[id]}</span>
                <Textarea
                  value={draft.sections[id]}
                  rows={id === "objective" ? 3 : 2}
                  aria-label={BRIEF_SECTION_LABELS[id]}
                  placeholder={`Add ${BRIEF_SECTION_LABELS[id].toLowerCase()}…`}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setDraft((current) =>
                      current
                        ? { ...current, sections: { ...current.sections, [id]: value } }
                        : current,
                    );
                  }}
                />
              </label>
            ))}
            <div className="flex justify-end gap-1 px-1 pt-1">
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Keep original
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!draft.sections.objective.trim()}
                onClick={() => {
                  props.onApply(composeBrief(draft.sections, draft.enabled));
                  setOpen(false);
                }}
              >
                Apply brief
              </Button>
            </div>
          </div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
