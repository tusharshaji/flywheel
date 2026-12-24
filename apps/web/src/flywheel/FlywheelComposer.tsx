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
import { createModelSelection } from "@t3tools/shared/model";
import {
  BotIcon,
  BugIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  NetworkIcon,
  GaugeIcon,
  HammerIcon,
  MessageSquareIcon,
  LayersIcon,
  MonitorIcon,
  PenLineIcon,
  PlusIcon,
  ScanSearchIcon,
  ServerIcon,
  ShieldCheckIcon,
  TelescopeIcon,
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
  type KeyboardEvent,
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
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../providerInstances";
import { useServerConfigs } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { FlywheelIcon } from "./FlywheelIcon";
import {
  belowReserve,
  BUILT_IN_FLYWHEEL_PRESETS,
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
  type FlywheelPreset,
  type FlywheelProfileId,
  type FlywheelReserveAction,
} from "./flywheelModel";
import { CadenceSlider, useCadenceLabels } from "./CadenceSlider";
import { presetMatches } from "./flywheelPreferences";
import { RESERVE_PERCENT_LIMITS, ReserveSlider } from "./ReserveSlider";
import { instanceUsageAccounts, readQuota } from "./flywheelQuota";
import { FlywheelAgentsMenu, useFlywheelAgents } from "./FlywheelRunPanel";
import { describeSelection } from "./flywheelSend";
import {
  applyPreset,
  deleteFlywheelPreset,
  flywheelConfigFor,
  flywheelThreadKey,
  saveFlywheelPreset,
  updateFlywheelConfig,
  useFlywheelConfig,
  useFlywheelPreferencesLoaded,
  useFlywheelPresets,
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

/** Edits reach the live session when there is one, else the environment's defaults. */
const TrayScope = createContext<{
  readonly environmentId: EnvironmentId;
  readonly threadKey: string | null;
} | null>(null);

function useTrayScope() {
  const scope = useContext(TrayScope);
  if (!scope) throw new Error("Flywheel tray menus need a TrayScope.");
  return scope;
}

function useConfig() {
  const { environmentId, threadKey } = useTrayScope();
  const defaults = useFlywheelConfig(environmentId);
  const runConfig = useFlywheelStore((state) =>
    threadKey ? state.runs[threadKey]?.config : undefined,
  );
  const setConfig = (update: (current: FlywheelConfig) => FlywheelConfig) => {
    if (!threadKey) return updateFlywheelConfig(environmentId, update);
    const run = useFlywheelStore.getState().runs[threadKey];
    if (run)
      void sendAction(run, {
        type: "configure",
        config: update(run.config ?? flywheelConfigFor(environmentId)),
      });
  };
  return [runConfig ?? defaults, setConfig] as const;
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
  const { environmentId, threadKey } = useTrayScope();
  const preferencesLoaded = useFlywheelPreferencesLoaded(environmentId);
  const menuProps = useComposerMenuProps();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            disabled={threadKey === null && !preferencesLoaded}
            className="shrink-0 whitespace-nowrap"
          />
        }
      >
        <span className="text-muted-foreground [&>svg]:size-3.5">{props.icon}</span>
        {/* The icon names the menu; the label stays for screen readers so the tray fits one row. */}
        <span className={props.value === undefined ? undefined : "sr-only"}>{props.label}</span>
        {props.value !== undefined ? (
          <span className={cn("whitespace-nowrap", props.valueClassName ?? "text-foreground/80")}>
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

/** Arrow keys move through a radiogroup and select as focus lands, like native radios. */
function onRadioGroupKeyDown(event: KeyboardEvent<HTMLElement>) {
  const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
  const backward = event.key === "ArrowLeft" || event.key === "ArrowUp";
  if (!forward && !backward) return;
  const radios = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
  );
  const index = radios.indexOf(
    event.currentTarget.ownerDocument.activeElement as HTMLButtonElement,
  );
  if (index < 0) return;
  event.preventDefault();
  const next = radios[(index + (forward ? 1 : -1) + radios.length) % radios.length];
  next?.focus();
  next?.click();
}

function Segmented<T extends string>(props: {
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly onChange: (value: T) => void;
  readonly label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      onKeyDown={onRadioGroupKeyDown}
      className="flex rounded-lg bg-input/40 p-0.5"
    >
      {props.options.map((option) => {
        const selected = option.value === props.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => props.onChange(option.value)}
            className={cn(
              "h-6 flex-1 whitespace-nowrap rounded-md px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              selected
                ? "bg-background text-foreground shadow-xs/5 dark:bg-input/72"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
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
  /** Hide the visible label (it stays as the accessible name) for use inside a denser row. */
  readonly compact?: boolean;
  /** Shown instead of this value, which is committed when the field is cleared. */
  readonly blank?: { readonly value: number; readonly placeholder: string };
  readonly className?: string;
}) {
  // A draft while typing, so clearing the field does not snap it to the minimum.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const next = Number(draft);
    setDraft(null);
    if (draft.trim() === "") {
      if (props.blank) props.onChange(props.blank.value);
      return;
    }
    if (!Number.isFinite(next)) return;
    props.onChange(Math.min(props.max, Math.max(props.min, Math.round(next))));
  };
  const shown = props.blank && props.value === props.blank.value ? "" : String(props.value);
  const input = (
    <span className="flex items-center gap-1">
      <Input
        type="number"
        size="sm"
        min={props.min}
        max={props.max}
        value={draft ?? shown}
        aria-label={props.label}
        {...(props.blank ? { placeholder: props.blank.placeholder } : {})}
        className={props.className ?? "w-16"}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
      {props.suffix ? <span className="text-muted-foreground text-xs">{props.suffix}</span> : null}
    </span>
  );
  if (props.compact) return input;
  return (
    <label className="flex items-center justify-between gap-2 text-xs">
      <span className="text-muted-foreground">{props.label}</span>
      {input}
    </label>
  );
}

const PROFILE_ICONS: Record<FlywheelProfileId, ReactNode> = {
  auto: <ShieldCheckIcon />,
  frontend: <MonitorIcon />,
  backend: <ServerIcon />,
  fullStack: <LayersIcon />,
  debugging: <BugIcon />,
  review: <ScanSearchIcon />,
  writing: <PenLineIcon />,
  research: <TelescopeIcon />,
};

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function ProfileMenu({ idea }: { readonly idea: string }) {
  const gt = useGT();
  const [config, setConfig] = useConfig();
  const [custom, setCustom] = useState("");
  // Custom tasks stay listed after they are deselected, so they can be toggled back on.
  const [keptCustom, setKeptCustom] = useState<Readonly<Record<string, readonly string[]>>>({});
  const profile = resolveProfile(config, idea);
  const tasks = selectedTasks(config, profile);
  const suggestion = suggestProfile(idea);
  const defaults = FLYWHEEL_PROFILE_TASKS[profile];
  const kept = keptCustom[profile] ?? [];
  const options = [
    ...defaults,
    ...kept.filter((task) => !defaults.includes(task)),
    ...tasks.filter((task) => !defaults.includes(task) && !kept.includes(task)),
  ];
  const keepCustom = (added: readonly string[]) =>
    setKeptCustom((current) => {
      const existing = current[profile] ?? [];
      const next = [...existing, ...added.filter((task) => !existing.includes(task))];
      return next.length === existing.length ? current : { ...current, [profile]: next };
    });
  const customized = config.tasks[profile] !== undefined;
  const autoSelected = config.profile === "auto";
  const matched = idea.trim() && suggestion !== "auto" ? profileLabel(suggestion) : null;
  const setProfile = (id: FlywheelProfileId) =>
    setConfig((current) => ({ ...current, profile: id }));
  const setTasks = (next: readonly string[] | undefined) =>
    setConfig((current) => {
      const tasks = { ...current.tasks };
      delete tasks[profile];
      return { ...current, tasks: next ? { ...tasks, [profile]: next } : tasks };
    });
  const choiceClass = (selected: boolean) =>
    cn(
      "flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-start text-xs",
      FOCUS_RING,
      selected
        ? "border-primary/40 bg-primary/10 font-medium text-foreground"
        : "border-border/60 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
    );
  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <SectionLabel>{gt`Profile`}</SectionLabel>
        <div
          role="radiogroup"
          aria-label={gt`Profile`}
          onKeyDown={onRadioGroupKeyDown}
          className="grid gap-1 px-1"
        >
          <button
            type="button"
            role="radio"
            aria-checked={autoSelected}
            tabIndex={autoSelected ? 0 : -1}
            onClick={() => setProfile("auto")}
            className={cn(choiceClass(autoSelected), "h-8 w-full text-sm")}
          >
            <span className="shrink-0 [&>svg]:size-3.5">{PROFILE_ICONS.auto}</span>
            <span className="min-w-0 flex-1">
              {matched ? gt`Auto → ${{ profile: matched }}` : gt`Auto`}
            </span>
            {autoSelected ? <CheckIcon className="size-3.5 shrink-0" /> : null}
          </button>
          <div className="grid grid-cols-3 gap-1">
            {FLYWHEEL_PROFILES.filter((entry) => entry.id !== "auto").map((entry) => {
              const selected = config.profile === entry.id;
              return (
                <Tooltip key={entry.id}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => setProfile(entry.id)}
                        className={cn(choiceClass(selected), "h-7")}
                      />
                    }
                  >
                    <span className="shrink-0 [&>svg]:size-3.5">{PROFILE_ICONS[entry.id]}</span>
                    <span className="min-w-0 flex-1">{entry.label}</span>
                  </TooltipTrigger>
                  <TooltipPopup side="top">{entry.description}</TooltipPopup>
                </Tooltip>
              );
            })}
          </div>
        </div>
      </div>
      <div className="grid gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <SectionLabel>{gt`${{ profile: profileLabel(profile) }} focus`}</SectionLabel>
          <span className="flex gap-0.5 pe-1">
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              disabled={tasks.length === 0}
              onClick={() => {
                keepCustom(tasks.filter((task) => !defaults.includes(task)));
                setTasks([]);
              }}
            >
              {gt`Clear`}
            </Button>
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              disabled={!customized}
              onClick={() => setTasks(undefined)}
            >
              {gt`Reset`}
            </Button>
          </span>
        </div>
        <ul className="flex flex-wrap gap-1 px-1" aria-label={gt`Focus tasks`}>
          {options.map((task) => {
            const selected = tasks.includes(task);
            return (
              <li key={task} className="max-w-full min-w-0">
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    if (selected && !defaults.includes(task)) keepCustom([task]);
                    setConfig((current) => toggleTask(current, profile, task));
                  }}
                  className={cn(
                    "inline-flex min-h-6 max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-start text-xs break-words [overflow-wrap:anywhere]",
                    FOCUS_RING,
                    selected
                      ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                      : "border-border/60 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {selected ? <CheckIcon className="size-3 shrink-0" /> : null}
                  {task}
                </button>
              </li>
            );
          })}
        </ul>
        <form
          className="flex gap-1 px-1"
          onSubmit={(event) => {
            event.preventDefault();
            const task = custom.trim();
            if (!task || tasks.includes(task)) return;
            if (!defaults.includes(task)) keepCustom([task]);
            setConfig((current) => toggleTask(current, profile, task));
            setCustom("");
          }}
        >
          <Input
            size="sm"
            value={custom}
            placeholder={gt`Add your own task`}
            aria-label={gt`Add your own task`}
            onChange={(event) => setCustom(event.currentTarget.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={!custom.trim()}>
            {gt`Add`}
          </Button>
        </form>
      </div>
    </div>
  );
}

const ITERATION_CHIPS = [0, 5, 10, 20] as const;

function Presets({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [config] = useConfig();
  const custom = useFlywheelPresets(environmentId);
  const [name, setName] = useState<string | null>(null);
  const builtInNames: Record<string, string> = {
    feature: gt({ context: "Flywheel preset" })`Feature`,
    quickFix: gt({ context: "Flywheel preset" })`Quick fix`,
    overnight: gt({ context: "Flywheel preset" })`Overnight`,
    audit: gt({ context: "Flywheel preset" })`Audit`,
  };
  const presets: readonly FlywheelPreset[] = [...BUILT_IN_FLYWHEEL_PRESETS, ...custom];
  return (
    <div className="grid gap-1.5">
      <SectionLabel>{gt`Presets`}</SectionLabel>
      <div role="group" aria-label={gt`Presets`} className="flex flex-wrap items-center gap-1">
        {presets.map((preset) => {
          const selected = presetMatches(config, preset);
          return (
            <span key={preset.id} className="inline-flex items-center">
              <Button
                type="button"
                size="xs"
                variant={selected ? "secondary" : "outline"}
                aria-pressed={selected}
                onClick={() => applyPreset(environmentId, preset)}
              >
                {preset.builtIn ? (builtInNames[preset.id] ?? preset.name) : preset.name}
              </Button>
              {preset.builtIn ? null : (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Delete preset ${{ name: preset.name }}`}
                  onClick={() => deleteFlywheelPreset(environmentId, preset.id)}
                >
                  <XIcon />
                </Button>
              )}
            </span>
          );
        })}
        {name === null ? (
          <Button type="button" size="xs" variant="ghost-muted" onClick={() => setName("")}>
            <PlusIcon />
            {gt`Save current…`}
          </Button>
        ) : null}
      </div>
      {name !== null ? (
        <form
          className="flex gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) return;
            saveFlywheelPreset(environmentId, name);
            setName(null);
          }}
        >
          <Input
            size="sm"
            autoFocus
            value={name}
            maxLength={40}
            placeholder={gt`Preset name`}
            aria-label={gt`Preset name`}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Button type="submit" size="sm" disabled={!name.trim()}>
            {gt`Save`}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/** `consult` is the mode that applies; Consult makes no edits, so there is nothing to commit. */
function CommitCadence({ consult }: { readonly consult: boolean }) {
  const gt = useGT();
  const [config, setConfig] = useConfig();
  return (
    <div className="grid gap-1.5">
      <SectionLabel>{gt`Commits`}</SectionLabel>
      <CadenceSlider
        className="px-1"
        value={config.ciLevel ?? "manual"}
        disabled={consult}
        onChange={(ciLevel) => setConfig((current) => ({ ...current, ciLevel }))}
      />
    </div>
  );
}

function ModeSegmented(props: {
  readonly value: FlywheelAutonomy;
  readonly onChange: (value: FlywheelAutonomy) => void;
}) {
  const gt = useGT();
  return (
    <div className="grid gap-1.5">
      <SectionLabel>{gt`Mode`}</SectionLabel>
      <Segmented
        label={gt`Mode`}
        value={props.value}
        options={[
          { value: "build", label: gt`Build` },
          { value: "consult", label: gt`Consult` },
        ]}
        onChange={props.onChange}
      />
    </div>
  );
}

function DurationMenu({ context }: { context: FlywheelPickerContext }) {
  const gt = useGT();
  const { suggestion } = useWorkspaceFacts(context.environmentId, context.workspaceCwd);
  const [config, setConfig] = useConfig();
  const minutes = config.duration.kind === "minutes" ? config.duration.minutes : null;
  const [lastMinutes, setLastMinutes] = useState(60);
  const setMinutes = (value: number) =>
    setConfig((current) => ({ ...current, duration: { kind: "minutes", minutes: value } }));
  return (
    <div className="grid gap-3 px-1">
      <Presets environmentId={context.environmentId} />
      <Segmented<"untilFinished" | "minutes">
        label={gt`Duration`}
        value={config.duration.kind}
        options={[
          { value: "untilFinished", label: gt`Until done` },
          { value: "minutes", label: gt`Timed` },
        ]}
        onChange={(kind) => {
          if (minutes !== null) setLastMinutes(minutes);
          setConfig((current) =>
            current.duration.kind === kind
              ? current
              : {
                  ...current,
                  duration: kind === "minutes" ? { kind, minutes: lastMinutes } : { kind },
                },
          );
        }}
      />
      {minutes !== null ? (
        <div className="grid gap-1.5">
          <div className="grid grid-cols-4 gap-1">
            {DURATION_PRESETS_MINUTES.map((value) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={minutes === value ? "secondary" : "ghost"}
                aria-pressed={minutes === value}
                onClick={() => setMinutes(value)}
              >
                {formatDuration({ kind: "minutes", minutes: value })}
              </Button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">{gt`Custom`}</span>
            <NumberInput
              compact
              label={gt`Custom minutes`}
              value={minutes}
              min={1}
              max={1440}
              suffix={gt({ context: "abbreviation for minutes" })`min`}
              onChange={setMinutes}
            />
          </div>
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{gt`Max iterations`}</span>
        <div className="flex items-center gap-1">
          <div role="group" aria-label={gt`Max iterations presets`} className="flex gap-0.5">
            {ITERATION_CHIPS.map((value) => (
              <Button
                key={value}
                type="button"
                size="micro"
                variant={config.maxIterations === value ? "secondary" : "ghost-muted"}
                aria-pressed={config.maxIterations === value}
                onClick={() => setConfig((current) => ({ ...current, maxIterations: value }))}
              >
                {value === 0 ? gt`Off` : value}
              </Button>
            ))}
          </div>
          <NumberInput
            compact
            label={gt`Max iterations`}
            value={config.maxIterations}
            min={0}
            max={500}
            blank={{ value: 0, placeholder: gt`Unlimited` }}
            className="w-20"
            onChange={(value) => setConfig((current) => ({ ...current, maxIterations: value }))}
          />
        </div>
      </div>
      <ModeSegmented
        value={config.autonomy}
        onChange={(autonomy) => setConfig((current) => ({ ...current, autonomy }))}
      />
      <CommitCadence consult={config.autonomy === "consult"} />
      <div className="grid gap-1.5">
        <label className="grid gap-1 text-xs">
          <span className="font-medium text-muted-foreground">{gt`Verification command`}</span>
          <Input
            size="sm"
            value={config.verificationCommand ?? ""}
            maxLength={4096}
            placeholder={suggestion ?? gt`Optional`}
            onChange={(event) => {
              const verificationCommand = event.currentTarget.value;
              setConfig((current) => ({ ...current, verificationCommand }));
            }}
          />
        </label>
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
      triggerClassName={cn(
        "border-input bg-muted/70 text-foreground hover:bg-accent dark:text-foreground",
        props.triggerClassName,
      )}
      triggerSuffix={<ChevronDownIcon aria-hidden className="-me-0.5 size-3 shrink-0 opacity-70" />}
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
          showBadge={shouldShowInstanceBadge(entry, props.context.instanceEntries)}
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
  const spend = config.maxQuotaSpend ?? 0;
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
        <div className="grid gap-3 px-1">
          <ReserveSlider
            label={gt`5-hour reserve`}
            value={reserves.sessionPercent}
            max={RESERVE_PERCENT_LIMITS.reserve}
            onChange={(sessionPercent) => setReserves({ sessionPercent })}
          />
          <ReserveSlider
            label={gt`Weekly reserve`}
            value={reserves.weeklyPercent}
            max={RESERVE_PERCENT_LIMITS.reserve}
            onChange={(weeklyPercent) => setReserves({ weeklyPercent })}
          />
          <ReserveSlider
            label={gt`Max spend per run`}
            value={spend}
            max={RESERVE_PERCENT_LIMITS.spend}
            {...(spend === 0 ? { valueLabel: gt`Off` } : {})}
            onChange={(maxQuotaSpend) => setConfig((current) => ({ ...current, maxQuotaSpend }))}
          />
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-muted-foreground">{gt`At reserve`}</span>
            <div className="w-40">
              <Segmented<FlywheelReserveAction>
                label={gt`At reserve`}
                value={reserves.onReserve}
                options={[
                  { value: "switch", label: gt`Switch` },
                  { value: "ask", label: gt`Ask` },
                  { value: "pause", label: gt`Pause` },
                ]}
                onChange={(onReserve) => setReserves({ onReserve })}
              />
            </div>
          </div>
          <label className="flex items-center justify-between gap-3 text-xs">
            <span className="text-muted-foreground">{gt`Conserve near reserve`}</span>
            <Switch
              size="sm"
              checked={reserves.reduceEffort}
              onCheckedChange={(reduceEffort) => setReserves({ reduceEffort })}
            />
          </label>
          <div className="grid gap-1">
            <span className="text-muted-foreground text-xs">{gt`Fallback order`}</span>
            {config.fallbacks.map((selection, index) => (
              <div
                key={`${selection.instanceId}:${selection.model}`}
                className="flex items-center gap-2 rounded-md bg-accent/40 px-2 py-1 text-xs"
              >
                <span className="w-3 shrink-0 text-muted-foreground tabular-nums">{index + 1}</span>
                <span className="min-w-0 flex-1">
                  <SelectionLabel context={context} selection={selection} />
                </span>
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-destructive"
                  aria-label={gt`Remove fallback`}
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
                fallbackLabel={gt`Add a fallback model`}
                ariaLabel={gt`Add a fallback model`}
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
            const account = instanceUsageAccounts(entry.instanceId, providers, sources, now).find(
              (candidate) => !candidate.limits.unavailable && candidate.limits.windows.length > 0,
            );
            return (
              <section key={entry.instanceId} className="grid gap-1">
                <div className="flex items-center gap-1.5 text-xs">
                  <ProviderInstanceIcon
                    driverKind={entry.driverKind}
                    displayName={entry.displayName}
                    accentColor={entry.accentColor}
                    showBadge={shouldShowInstanceBadge(entry, entries)}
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
        Work for a disabled role goes to the lead.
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
  const gt = useGT();
  const { context } = props;
  const defaults = useFlywheelConfig(context.environmentId);
  const cadenceLabels = useCadenceLabels();
  const setArmed = useFlywheelStore((state) => state.setArmed);
  const updateRun = useFlywheelStore((state) => state.updateRun);
  const run = props.run !== null && props.run.status !== "ended" ? props.run : null;
  const config = run?.config ?? defaults;
  const autonomy = run?.autonomy ?? config.autonomy;
  const { providers, sources } = useUsageInputs(context.environmentId);
  const profile = resolveProfile(config, props.idea);
  const enabledRoleCount = config.roles.filter((role) => role.enabled).length;
  const quota = leadQuotaSummary(context, providers, sources, config.reserves);
  const baseDurationLabel =
    config.duration.kind === "untilFinished" ? gt`Until done` : formatDuration(config.duration);
  const durationLabel =
    config.maxIterations > 0
      ? gt`${{ duration: baseDurationLabel }} · ${{ count: config.maxIterations }} max`
      : baseDurationLabel;
  const cadence = config.ciLevel ?? "manual";
  const ciLabel =
    cadence !== "manual" && autonomy !== "consult"
      ? gt`CI: ${{ cadence: cadenceLabels[cadence] }}`
      : null;
  return (
    <TrayScope value={{ environmentId: context.environmentId, threadKey: run?.threadKey ?? null }}>
      <ComposerBanner.Attachment>
        <ComposerBanner.Root data-flywheel-tray="true" variant="default">
          <ComposerBanner.Row>
            <ComposerBanner.Icon>
              <FlywheelIcon
                className="size-3.5 text-foreground"
                spinning={run?.status === "running"}
              />
            </ComposerBanner.Icon>
            <ComposerBanner.Content className="flex-wrap gap-x-0.5 gap-y-1">
              {/* Profile and duration shape the session's start, so a live session hides them. */}
              {run ? null : (
                <TrayChip
                  icon={<LayersIcon />}
                  label={gt`Profile`}
                  width="lg"
                  value={
                    config.profile === "auto"
                      ? profile !== "auto"
                        ? gt`Auto · ${{ profile: profileLabel(profile) }}`
                        : gt`Auto`
                      : profileLabel(profile)
                  }
                >
                  <ProfileMenu idea={props.idea} />
                </TrayChip>
              )}
              {run ? null : (
                <TrayChip
                  icon={<ClockIcon />}
                  label={gt`Duration`}
                  value={ciLabel ? `${durationLabel} · ${ciLabel}` : durationLabel}
                  width="md"
                >
                  <DurationMenu context={context} />
                </TrayChip>
              )}
              {run ? <AgentsChip run={run} /> : null}
              {run ? (
                <TrayChip
                  icon={run.autonomy === "consult" ? <MessageSquareIcon /> : <HammerIcon />}
                  label={gt`Mode`}
                  value={`${run.autonomy === "consult" ? gt`Consult` : gt`Build`}${ciLabel ? ` · ${ciLabel}` : ""}`}
                  width="md"
                >
                  <div className="grid gap-3 px-1">
                    <ModeSegmented
                      value={run.autonomy ?? "build"}
                      onChange={(mode) => void sendAction(run, { type: "mode", mode })}
                    />
                    <CommitCadence consult={run.autonomy === "consult"} />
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
    </TrayScope>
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
  const config = useFlywheelConfig(props.environmentId);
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
