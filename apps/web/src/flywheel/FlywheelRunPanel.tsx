import { useGT } from "gt-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2ThreadShell,
  ServerProvider,
  ServerProviderUsageWindow,
  ThreadId,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import {
  ArrowLeftRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleDotIcon,
  ClockIcon,
  FlagIcon,
  GaugeIcon,
  HammerIcon,
  InfoIcon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  ScaleIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  TerminalIcon,
  Undo2Icon,
  type LucideIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Textarea } from "../components/ui/textarea";
import { barColor } from "../components/usage/UsageLimits";
import {
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../providerInstances";
import {
  useServerConfigs,
  useThreadProjection,
  useThreadRelationshipShells,
  useThreadShell,
} from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { FlywheelIcon } from "./FlywheelIcon";
import {
  belowReserve,
  collectRunDecisions,
  profileLabel,
  STRENGTHS,
  type FlywheelReserves,
} from "./flywheelModel";
import { instanceUsageAccounts, readQuota } from "./flywheelQuota";
import { describeSelection } from "./flywheelSend";
import {
  sendAction,
  acceptanceCriteria,
  activeRunMs,
  flywheelThreadKey,
  isBlockedByLead,
  useFlywheelRun,
  useFlywheelStore,
  useFlywheelConfig,
  type FlywheelRun,
  type FlywheelRunEvent,
} from "./flywheelStore";

const subscribeNever = () => () => {};
const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

/** Coarse clock for remaining time; a minute is the finest step the panel shows. Idle when `active` is false. */
function useMinuteClock(active: boolean) {
  const minute = useSyncExternalStore(
    active ? minuteTick.subscribe : subscribeNever,
    minuteTick.getSnapshot,
  );
  return Date.parse(`${minute}:00Z`);
}

function formatMinutes(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatReset(ms: number) {
  const hours = Math.floor(ms / 3_600_000);
  return hours < 24 ? formatMinutes(ms) : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function formatRunTime(run: FlywheelRun, now: number) {
  if (run.status === "ended") {
    const ended = { ...run, endedAt: run.endedAt ?? run.events[0]?.at ?? now };
    return `Ran ${formatMinutes(activeRunMs(ended, now))}`;
  }
  const at = run.status === "running" ? now : (run.pausedAt ?? now);
  return run.deadlineAt === null
    ? `${formatMinutes(activeRunMs(run, now))} elapsed`
    : `${formatMinutes(run.deadlineAt - at)} left`;
}

type RunStatusCategory = "working" | "needsYou" | "needsApproval" | "paused" | "finished";

function runStatusCategory(run: FlywheelRun): RunStatusCategory {
  if (run.status === "running") return "working";
  if (run.status === "awaitingApproval") return "needsApproval";
  if (run.status === "ended") return "finished";
  if (isBlockedByLead(run)) return "needsYou";
  return "paused";
}

const STATUS_META: Record<
  RunStatusCategory,
  { readonly label: string; readonly badgeClass: string; readonly icon: LucideIcon | null }
> = {
  working: {
    label: "Working",
    badgeClass: "border-success/25 bg-success/12 text-success-foreground",
    icon: null,
  },
  needsYou: {
    label: "Needs you",
    badgeClass: "border-warning/30 bg-warning/16 text-warning-foreground",
    icon: MessageCircleQuestionIcon,
  },
  needsApproval: {
    label: "Needs approval",
    badgeClass: "border-warning/30 bg-warning/16 text-warning-foreground",
    icon: CircleAlertIcon,
  },
  paused: {
    label: "Paused",
    badgeClass: "border-info/25 bg-info/10 text-info-foreground",
    icon: PauseIcon,
  },
  finished: {
    label: "Finished",
    badgeClass: "border-border bg-muted text-muted-foreground",
    icon: FlagIcon,
  },
};

const CI_LABELS = {
  endOfRun: "End of run",
  milestones: "Milestones",
  everyIteration: "Every iteration",
} as const;

function iterationLabel(run: FlywheelRun) {
  return `Iteration ${run.iteration}${run.maxIterations > 0 ? `/${run.maxIterations}` : ""}`;
}

function leadStatus(category: RunStatusCategory) {
  if (category === "working")
    return { label: "Leading", pillClass: "bg-success/12 text-success-foreground" };
  if (category === "needsYou")
    return { label: "Paused", pillClass: "bg-warning/16 text-warning-foreground" };
  if (category === "needsApproval")
    return { label: "Waiting", pillClass: "bg-warning/16 text-warning-foreground" };
  if (category === "paused")
    return { label: "Paused", pillClass: "bg-info/10 text-info-foreground" };
  return { label: "Finished", pillClass: "bg-muted text-muted-foreground" };
}

function pausedCalloutCopy(run: FlywheelRun): {
  readonly title: string;
  readonly detail: string | null;
} {
  const latestTitle = run.events[0]?.title ?? "";
  const detail = run.statusDetail;
  if (latestTitle === "Paused by you" || detail === "Paused by you.") {
    return { title: "Paused by you", detail: "Resume when you are ready to continue." };
  }
  if (latestTitle === "Paused: send failed") {
    return { title: "Could not start next iteration", detail: detail ?? "Resume to retry." };
  }
  if (latestTitle === "Paused: turn did not finish") {
    return { title: "Last turn did not finish", detail };
  }
  if (latestTitle === "Paused at reserve" || detail === "Paused at reserve.") {
    return {
      title: "Paused at usage reserve",
      detail: detail && detail !== "Paused at reserve." ? detail : "Resume when quota is ready.",
    };
  }
  return { title: "Session paused", detail };
}

function StatusCallout(props: {
  readonly run: FlywheelRun;
  readonly category: RunStatusCategory;
  readonly pendingSwitchLabel: string | null;
  readonly onResume: () => void;
  readonly onApproveSwitch: () => void;
  readonly onPauseSwitch: () => void;
  readonly onContinueInBuild: () => void;
}) {
  if (props.category === "working") return null;

  if (props.category === "needsYou") {
    return (
      <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-surface p-2.5">
        <MessageCircleQuestionIcon
          className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
          aria-hidden
        />
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
          <div className="grid grid-cols-1 gap-0.5">
            <span className="text-xs font-semibold text-warning-foreground">
              The lead is waiting on you
            </span>
            {props.run.statusDetail ? (
              <p className="min-w-0 break-words text-xs leading-snug text-foreground/90">
                {props.run.statusDetail}
              </p>
            ) : null}
            <p className="min-w-0 break-words text-2xs leading-snug text-muted-foreground">
              Reply in the chat to resume, or fix the blocker and press Resume.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="micro" onClick={props.onResume}>
              <PlayIcon />
              Resume
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (props.category === "needsApproval") {
    return (
      <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-surface p-2.5">
        <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" aria-hidden />
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
          <div className="grid grid-cols-1 gap-0.5">
            <span className="text-xs font-semibold text-warning-foreground">
              Approve lead switch
            </span>
            {props.pendingSwitchLabel ? (
              <p className="min-w-0 break-words text-xs leading-snug text-foreground/90">
                Switch the lead to{" "}
                <span className="font-medium text-foreground">{props.pendingSwitchLabel}</span>?
              </p>
            ) : null}
            {props.run.statusDetail ? (
              <p className="min-w-0 break-words text-2xs leading-snug text-muted-foreground">
                {props.run.statusDetail}
              </p>
            ) : null}
          </div>
          {props.pendingSwitchLabel ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="micro" onClick={props.onApproveSwitch}>
                Switch
              </Button>
              <Button size="micro" variant="ghost" onClick={props.onPauseSwitch}>
                Pause
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (props.category === "paused") {
    const copy = pausedCalloutCopy(props.run);
    return (
      <div className="flex items-start gap-2 rounded-md border border-border bg-accent/40 p-2.5">
        <PauseIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
          <div className="grid grid-cols-1 gap-0.5">
            <span className="text-xs font-semibold text-foreground">{copy.title}</span>
            {copy.detail ? (
              <p className="min-w-0 break-words text-2xs leading-snug text-muted-foreground">
                {copy.detail}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="micro"
              variant="outline"
              disabled={!!props.run.pendingRevert}
              onClick={props.onResume}
            >
              <PlayIcon />
              Resume
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const consult = props.run.autonomy === "consult";
  if (!props.run.statusDetail && !consult) return null;
  return (
    <div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/40 p-2">
      <FlagIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
        <div className="grid grid-cols-1 gap-0.5">
          <span className="text-2xs font-semibold text-foreground/80">Session finished</span>
          {props.run.statusDetail ? (
            <p className="min-w-0 break-words text-2xs leading-snug text-muted-foreground">
              {props.run.statusDetail}
            </p>
          ) : null}
        </div>
        {consult ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="micro"
              variant="outline"
              disabled={!!props.run.pendingRevert}
              onClick={props.onContinueInBuild}
            >
              <HammerIcon />
              Continue in Build
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ModelBadge(props: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly selection: ModelSelection;
  readonly className?: string;
}) {
  const entry = props.entries.find(
    (candidate) => candidate.instanceId === props.selection.instanceId,
  );
  const described = describeSelection(props.entries, props.selection);
  return (
    <span
      className={cn(
        "flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 text-muted-foreground",
        props.className,
      )}
    >
      {entry ? (
        <ProviderInstanceIcon
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          accentColor={entry.accentColor}
          showBadge={shouldShowInstanceBadge(entry, props.entries)}
          size="compact"
        />
      ) : null}
      <span className="truncate">{described.modelLabel}</span>
    </span>
  );
}

function Collapsible(props: {
  readonly title: string;
  readonly count?: number;
  readonly summary?: ReactNode;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? props.defaultOpen ?? false;
  return (
    <div className="grid grid-cols-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setUserOpen(!open)}
        className="flex h-7 items-center justify-between rounded-md px-2.5 text-2xs font-medium text-muted-foreground hover:bg-accent/60"
      >
        <span className="flex min-w-0 items-center gap-1">
          {props.title}
          {props.count === undefined ? null : <span className="tabular-nums">{props.count}</span>}
          {props.summary}
        </span>
        <ChevronDownIcon className={cn("size-3 transition-transform", !open && "-rotate-90")} />
      </button>
      {open ? <div className="grid grid-cols-1 gap-0.5 pb-1">{props.children}</div> : null}
    </div>
  );
}

function childStatus(shell: OrchestrationV2ThreadShell) {
  if (shell.activeRunId !== null)
    return { label: "Working", pillClass: "bg-primary/12 text-primary" };
  if (shell.pendingRuntimeRequest !== null)
    return { label: "Waiting", pillClass: "bg-warning/16 text-warning-foreground" };
  if (shell.status === "failed")
    return { label: "Failed", pillClass: "bg-destructive/12 text-destructive-foreground" };
  return { label: "Done", pillClass: "bg-success/12 text-success-foreground" };
}

function PromptEditor(props: {
  readonly objective: string;
  readonly onSave: (update: { readonly objective: string; readonly instructions: string }) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [objective, setObjective] = useState(props.objective);
  const [instructions, setInstructions] = useState("");
  const changed =
    (objective.trim() !== "" && objective.trim() !== props.objective) || instructions.trim() !== "";
  return (
    <form
      className="grid grid-cols-1 gap-1.5 rounded-md border border-border/70 bg-accent/40 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed) props.onSave({ objective, instructions });
      }}
    >
      <label className="grid gap-0.5">
        <span className="text-2xs text-muted-foreground">Objective</span>
        <Textarea
          size="sm"
          value={objective}
          onChange={(event) => setObjective(event.currentTarget.value)}
        />
        <span className="text-2xs text-muted-foreground">{gt`In Build, start each requirement with - [ ] to review it before finishing.`}</span>
      </label>
      <label className="grid gap-0.5">
        <span className="text-2xs text-muted-foreground">Add instructions</span>
        <Textarea
          size="sm"
          value={instructions}
          placeholder="Also handle…, skip…, focus on…"
          onChange={(event) => setInstructions(event.currentTarget.value)}
        />
      </label>
      <div className="flex items-center justify-end gap-1">
        <span className="me-auto text-2xs text-muted-foreground">
          Sent with the next iteration.
        </span>
        <Button type="button" size="micro" variant="ghost" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="micro" disabled={!changed}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Bold, italic and code spans that objectives carry from Markdown. */
function inlineMarkdown(text: string) {
  let offset = 0;
  return text.split(/(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*)/).map((part) => {
    const key = `${offset}`;
    offset += part.length;
    if (/^(\*\*|__).+\1$/.test(part)) return <strong key={key}>{part.slice(2, -2)}</strong>;
    if (/^`.+`$/.test(part))
      return (
        <code key={key} className="rounded bg-muted px-1 font-mono">
          {part.slice(1, -1)}
        </code>
      );
    if (/^\*.+\*$/.test(part)) return <em key={key}>{part.slice(1, -1)}</em>;
    return part;
  });
}

function AcceptanceReview({ run }: { run: FlywheelRun }) {
  const gt = useGT();

  const [approved, setApproved] = useState<ReadonlySet<string>>(new Set());
  const criteria = acceptanceCriteria(run.objective);
  return (
    <Collapsible
      title={gt`Acceptance criteria`}
      summary={
        <span className="tabular-nums">
          {approved.size}/{criteria.length}
        </span>
      }
      defaultOpen
    >
      {criteria.map((item) => (
        <label key={item.id} className="flex min-w-0 items-start gap-2 px-2.5 py-0.5 text-xs">
          <Checkbox
            checked={approved.has(item.id)}
            onCheckedChange={(checked) =>
              setApproved((previous) => {
                const next = new Set(previous);
                if (checked) next.add(item.id);
                else next.delete(item.id);
                return next;
              })
            }
          />
          <span className="min-w-0 break-words">{inlineMarkdown(item.text)}</span>
        </label>
      ))}
      <Button
        size="sm"
        className="mx-2.5 mt-1"
        disabled={!criteria.length || !criteria.every((item) => approved.has(item.id))}
        onClick={() =>
          void sendAction(run, {
            type: "accept",
            approved: [...approved],
            iteration: run.iteration,
            objective: run.objective,
          })
        }
      >{gt`Accept and finish`}</Button>
    </Collapsible>
  );
}

function formatClock(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Consecutive items of the same iteration, in the order given. */
function groupByIteration<T extends { readonly iteration: number }>(items: readonly T[]) {
  const groups: { iteration: number; items: T[] }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last && last.iteration === item.iteration) last.items.push(item);
    else groups.push({ iteration: item.iteration, items: [item] });
  }
  return groups;
}

function IterationHeading(props: {
  readonly iteration: number;
  readonly detail?: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-0.5 text-2xs font-medium text-muted-foreground">
      <span>Iteration {props.iteration}</span>
      <span className="h-px flex-1 bg-border" />
      {props.detail ? <span className="font-normal tabular-nums">{props.detail}</span> : null}
      {props.action}
    </div>
  );
}

function DecisionList(props: {
  readonly decisions: ReadonlyArray<{
    readonly what: string;
    readonly why: string | null;
    readonly iteration: number;
    readonly messageId?: string;
    readonly at?: number;
  }>;
}) {
  const keyOf = (decision: (typeof props.decisions)[number]) =>
    `${decision.messageId ?? decision.at ?? ""}:${decision.what}`;
  return groupByIteration(props.decisions).map((group) => (
    <div
      key={`${group.iteration}:${keyOf(group.items[0]!)}`}
      className="grid grid-cols-1 gap-1 pb-1"
    >
      <IterationHeading
        iteration={group.iteration}
        detail={`${group.items.length} decision${group.items.length === 1 ? "" : "s"}`}
      />
      {group.items.map((decision) => (
        <div
          key={keyOf(decision)}
          className="mx-2.5 grid grid-cols-1 gap-0.5 border-s-2 border-primary/40 ps-2"
        >
          <span className="text-foreground">{decision.what}</span>
          {decision.why ? (
            <span className="text-muted-foreground">
              <span className="font-medium text-foreground/70">Why </span>
              {decision.why}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  ));
}

function eventStyle(title: string): { readonly icon: LucideIcon; readonly tone: string } {
  if (title.startsWith("Started")) return { icon: PlayIcon, tone: "text-primary" };
  if (title.startsWith("Iteration")) return { icon: RefreshCwIcon, tone: "text-primary" };
  if (title.startsWith("Resumed")) return { icon: PlayIcon, tone: "text-success-foreground" };
  if (title.startsWith("Paused")) return { icon: PauseIcon, tone: "text-warning-foreground" };
  if (title.startsWith("Approve"))
    return { icon: CircleAlertIcon, tone: "text-warning-foreground" };
  if (title.startsWith("Switched")) return { icon: ArrowLeftRightIcon, tone: "text-foreground/80" };
  if (title.startsWith("Subagents moved") || title.startsWith("Subagent models"))
    return { icon: ScaleIcon, tone: "text-primary" };
  if (title.startsWith("Settings changed"))
    return { icon: SlidersHorizontalIcon, tone: "text-foreground/80" };
  if (title.startsWith("Conserving")) return { icon: GaugeIcon, tone: "text-warning-foreground" };
  if (title.startsWith("Session ended")) return { icon: FlagIcon, tone: "text-muted-foreground" };
  if (title.includes("prompt")) return { icon: PencilIcon, tone: "text-foreground/80" };
  return { icon: CircleDotIcon, tone: "text-muted-foreground" };
}

function ActivityList(props: {
  readonly events: readonly FlywheelRunEvent[];
  readonly checkpoints: Readonly<Record<string, string>> | undefined;
  readonly revertDisabled: boolean;
  readonly onRevert: (iteration: number) => void;
}) {
  return groupByIteration(props.events.slice(0, 40)).map((group) => (
    <div key={`${group.iteration}:${group.items[0]!.at}`} className="grid grid-cols-1 pb-1">
      <IterationHeading
        iteration={group.iteration}
        action={
          props.checkpoints?.[String(group.iteration)] ? (
            <Button
              size="micro"
              variant="ghost-muted"
              disabled={props.revertDisabled}
              title={
                props.revertDisabled
                  ? "Wait for the current turn to finish"
                  : "Restore the workspace to this iteration"
              }
              onClick={() => props.onRevert(group.iteration)}
            >
              <Undo2Icon />
              Revert
            </Button>
          ) : null
        }
      />
      {group.items.map((event) => {
        const { icon: Icon, tone } = eventStyle(event.title);
        return (
          <div key={`${event.at}:${event.title}`} className="flex gap-2 px-2.5 py-1">
            <Icon className={cn("mt-0.5 size-3 shrink-0", tone)} aria-hidden />
            <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
              <span className="flex min-w-0 gap-2">
                <span className="min-w-0 flex-1 truncate text-foreground">{event.title}</span>
                <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {formatClock(event.at)}
                </span>
              </span>
              {event.detail ? (
                <span className="whitespace-pre-line break-words text-muted-foreground">
                  {event.detail}
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  ));
}

/**
 * Usage bars sized for the narrow panel: label and figures on one line, a full-width bar under
 * it, and a tick where the reserve sits.
 */
function UsageBars(props: {
  readonly color: string;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly reserves: FlywheelReserves;
  readonly now: number;
}) {
  return (
    <div className="grid grid-cols-1 gap-1.5">
      {props.windows.map((window) => {
        const left = remainingPercent(window);
        const reserve =
          window.kind === "session"
            ? props.reserves.sessionPercent
            : window.kind === "weekly"
              ? props.reserves.weeklyPercent
              : null;
        const low = reserve !== null && left <= reserve;
        const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
        return (
          <div key={window.id} className="grid grid-cols-1 gap-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{window.label}</span>
              {Number.isFinite(resetsAt) && resetsAt > props.now ? (
                <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {formatReset(resetsAt - props.now)}
                </span>
              ) : null}
              <span
                className={cn(
                  "w-9 shrink-0 text-right font-medium tabular-nums",
                  low ? "text-warning-foreground" : "text-foreground",
                )}
              >
                {left}%
              </span>
            </div>
            <div className="relative h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full"
                style={{ width: `${left}%`, background: props.color }}
              />
              {reserve !== null && reserve > 0 ? (
                <span
                  aria-hidden
                  className="absolute inset-y-0 w-px bg-foreground/60"
                  style={{ left: `${reserve}%` }}
                />
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Subagents this run started, newest first. */
function runAgents(related: readonly OrchestrationV2ThreadShell[], run: FlywheelRun) {
  return related
    .filter(
      (shell) =>
        shell.lineage.parentThreadId === run.threadId &&
        DateTime.toEpochMillis(shell.createdAt) >= run.startedAt - 60_000,
    )
    .toReversed();
}

export function useFlywheelAgents(run: FlywheelRun) {
  return runAgents(
    useThreadRelationshipShells(scopeThreadRef(run.environmentId, run.threadId)),
    run,
  );
}

function AgentCard(props: {
  readonly name: string;
  readonly task: string | null;
  readonly status: { readonly label: string; readonly pillClass: string };
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly selection: ModelSelection;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
          {props.name}
        </span>
        <span
          className={cn(
            "inline-flex shrink-0 items-center rounded-sm px-1.5 py-px text-2xs font-medium",
            props.status.pillClass,
          )}
        >
          {props.status.label}
        </span>
      </div>
      {props.task ? (
        <p className="line-clamp-2 break-words text-foreground/80">{props.task}</p>
      ) : null}
      <ModelBadge entries={props.entries} selection={props.selection} className="max-w-full" />
    </div>
  );
}

/** Who is working in this run: shown from the Flywheel bar above the composer, where it has room. */
export function FlywheelAgentsMenu({ run }: { readonly run: FlywheelRun }) {
  const agents = useFlywheelAgents(run);
  const providers = (useEnvironmentProviders().get(run.environmentId) ?? []) as ServerProvider[];
  const entries = deriveProviderInstanceEntries(providers);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <div className="px-1 font-medium text-muted-foreground text-xs">Agents</div>
      <AgentCard
        name="Lead"
        task={null}
        status={leadStatus(runStatusCategory(run))}
        entries={entries}
        selection={run.lead}
      />
      {agents.map((child) => {
        const [role, ...rest] = child.title.split(":");
        const hasRole = rest.length > 0 && (role?.length ?? 0) <= 28;
        return (
          <AgentCard
            key={child.id}
            name={hasRole ? (role ?? "").trim() : "Subagent"}
            task={hasRole ? rest.join(":").trim() : child.title}
            status={childStatus(child)}
            entries={entries}
            selection={child.modelSelection}
          />
        );
      })}
    </div>
  );
}

/** The Flywheel block in the thread details card: who is doing what, why, and what is left. */
export function FlywheelRunPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const outcomes = {
    passed: gt`Passed`,
    failed: gt`Failed`,
    stale: gt`Outdated`,
    unknown: gt`Unknown`,
  };
  const threadKey = flywheelThreadKey(props.environmentId, props.threadId);
  const run = useFlywheelRun(threadKey);
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const related = useThreadRelationshipShells(ref);
  const projection = useThreadProjection(ref)?.projection ?? null;
  const providers = (useEnvironmentProviders().get(props.environmentId) ?? []) as ServerProvider[];
  const updateRun = useFlywheelStore((state) => state.updateRun);

  const sources = useServerConfigs().get(props.environmentId)?.usageLimitSources ?? EMPTY_SOURCES;
  const defaults = useFlywheelConfig(props.environmentId);
  const reserves = run?.config?.reserves ?? defaults.reserves;
  const now = useMinuteClock(run !== null && run.status === "running");
  const [editing, setEditing] = useState(false);
  const [revertTarget, setRevertTarget] = useState<number | null>(null);
  const turnActive = threadRuntimeIsActive(useThreadShell(ref)?.runtime);
  if (run === null) return null;

  const entries = deriveProviderInstanceEntries(providers);
  const children = runAgents(related, run);
  const label = (selection: ModelSelection) => {
    const described = describeSelection(entries, selection);
    return `${described.providerLabel} · ${described.modelLabel}`;
  };
  const time = formatRunTime(run, now);
  const collected =
    projection === null ? [] : collectRunDecisions(projection.messages, run.startMessageId);
  // Newest iteration first like Activity, in logged order within one. Runs from before decisions
  // were read live fall back to the stored list.
  const decisions =
    collected.length > 0 ? collected.toSorted((a, b) => b.iteration - a.iteration) : run.decisions;
  const live = run.status !== "ended";
  const category = runStatusCategory(run);
  const statusMeta = STATUS_META[category];
  const StatusIcon = statusMeta.icon;
  const resumeRun = () => void sendAction(run, { type: "resume" });
  const approveSwitch = () => void sendAction(run, { type: "approve" });
  const continueInBuild = () => void sendAction(run, { type: "mode", mode: "build" });
  const ciLevel = run.config?.ciLevel;
  const ciLabel =
    run.autonomy === "consult" || !ciLevel || ciLevel === "manual" ? null : CI_LABELS[ciLevel];
  const collapsed = run.detailsCollapsed === true;
  const pauseSwitch = () => void sendAction(run, { type: "decline" });
  const leadReading = readQuota(run.lead, providers, sources, now);
  const usage = [
    ...new Set([
      run.lead.instanceId,
      ...(run.reserveHolds ?? []).map((held) => held.instanceId),
      ...STRENGTHS.flatMap((strength) => {
        const pick = run.subagentModels?.[strength][0];
        return pick ? [pick.selection.instanceId] : [];
      }),
      ...children.map((child) => child.modelSelection.instanceId),
    ]),
  ].flatMap((instanceId) => {
    const entry = entries.find((candidate) => candidate.instanceId === instanceId);
    if (!entry) return [];
    const account = instanceUsageAccounts(instanceId, providers, sources, now).find(
      (candidate) => !candidate.limits.unavailable && candidate.limits.windows.length > 0,
    );
    return [{ entry, account }];
  });

  return (
    <ThreadDetailsSection
      headingId="thread-details-flywheel-heading"
      title="Flywheel"
      actions={
        <span className="flex items-center gap-0.5">
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt`Open Flywheel Terminal`}
            title={gt`Open in Flywheel Terminal Map (Experimental)`}
            onClick={() =>
              void navigate({
                to: "/flywheel-terminal",
                search: { env: props.environmentId, thread: props.threadId },
              })
            }
          >
            <TerminalIcon />
          </Button>
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand Flywheel" : "Collapse Flywheel"}
            onClick={() =>
              updateRun(threadKey, (current) => ({
                ...current,
                detailsCollapsed: !collapsed,
              }))
            }
          >
            {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
          </Button>
          {run.status === "running" ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label="Pause after this turn"
              onClick={() => void sendAction(run, { type: "pause" })}
            >
              <PauseIcon />
            </Button>
          ) : null}
          {run.status === "paused" ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label="Resume"
              disabled={!!run.pendingRevert}
              onClick={resumeRun}
            >
              <PlayIcon />
            </Button>
          ) : null}
          {live ? (
            <Button
              size="icon-micro"
              variant="ghost-destructive"
              aria-label="Stop the session"
              onClick={() => void sendAction(run, { type: "stop" })}
            >
              <SquareIcon />
            </Button>
          ) : (
            <Button
              size="micro"
              variant="ghost-muted"
              disabled={!!run.pendingRevert}
              onClick={() => void sendAction(run, { type: "clear" })}
            >
              Clear
            </Button>
          )}
        </span>
      }
    >
      <div className="grid grid-cols-1 gap-2 text-xs">
        <div className="grid grid-cols-1 gap-2 px-2.5">
          <div className="grid grid-cols-1 gap-1.5">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span
                className={cn(
                  "inline-flex min-w-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-2xs font-medium",
                  statusMeta.badgeClass,
                )}
              >
                {StatusIcon === null ? (
                  <FlywheelIcon className="size-3 shrink-0" spinning />
                ) : (
                  <StatusIcon className="size-3 shrink-0" aria-hidden />
                )}
                <span className="truncate">{statusMeta.label}</span>
              </span>
              <span className="min-w-0 truncate text-2xs font-medium text-muted-foreground">
                {profileLabel(run.profile)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex min-w-0 items-center gap-1 rounded-sm border border-border/60 bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
                <RefreshCwIcon className="size-2.5 shrink-0 opacity-75" aria-hidden />
                <span className="truncate">{iterationLabel(run)}</span>
              </span>
              <span className="inline-flex min-w-0 items-center gap-1 rounded-sm border border-border/60 bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
                <ClockIcon className="size-2.5 shrink-0 opacity-75" aria-hidden />
                <span className="truncate">{time}</span>
              </span>
              <span className="inline-flex min-w-0 items-center gap-1 rounded-sm border border-border/60 bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground">
                {run.autonomy === "consult" ? (
                  <MessageSquareIcon className="size-2.5 shrink-0 opacity-75" aria-hidden />
                ) : (
                  <HammerIcon className="size-2.5 shrink-0 opacity-75" aria-hidden />
                )}
                <span className="truncate">{run.autonomy === "consult" ? "Consult" : "Build"}</span>
              </span>
              {ciLabel ? (
                <span className="inline-flex min-w-0 items-center rounded-sm border border-border/60 bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground">
                  <span className="truncate">CI: {ciLabel}</span>
                </span>
              ) : null}
            </div>
          </div>
          {collapsed ? null : (
            <>
              {editing && live ? (
                <PromptEditor
                  objective={run.objective}
                  onCancel={() => setEditing(false)}
                  onSave={(update) => {
                    void sendAction(run, { type: "edit", ...update });
                    setEditing(false);
                  }}
                />
              ) : (
                <div className="grid grid-cols-1 gap-1 rounded-md border border-border/70 bg-muted/30 px-2.5 py-2">
                  <div className="flex min-w-0 items-center justify-between gap-1">
                    <span className="text-2xs font-medium text-muted-foreground">Objective</span>
                    {live ? (
                      <Button
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label="Edit the prompt"
                        title="Edit or add to the prompt"
                        onClick={() => setEditing(true)}
                      >
                        <PencilIcon />
                      </Button>
                    ) : null}
                  </div>
                  <p className="line-clamp-3 min-w-0 break-words text-xs leading-relaxed text-foreground/90">
                    {run.objective}
                  </p>
                </div>
              )}

              <StatusCallout
                run={run}
                category={category}
                pendingSwitchLabel={run.pendingSwitch ? label(run.pendingSwitch) : null}
                onResume={resumeRun}
                onApproveSwitch={approveSwitch}
                onPauseSwitch={pauseSwitch}
                onContinueInBuild={continueInBuild}
              />

              {run.status === "paused" && run.awaitingAcceptance ? (
                <AcceptanceReview key={run.startedAt + ":" + run.iteration} run={run} />
              ) : null}
              {live && run.pendingNote ? (
                <div className="flex items-start gap-2 rounded-md border border-info/25 bg-info/8 p-2">
                  <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-info-foreground" aria-hidden />
                  <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
                    <div className="grid grid-cols-1 gap-0.5">
                      <span className="text-2xs font-semibold text-info-foreground">
                        Prompt update queued
                      </span>
                      <p className="min-w-0 break-words text-2xs leading-snug text-foreground/80">
                        Your update goes to the lead with the next iteration.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="micro"
                        variant="outline"
                        onClick={() => void sendAction(run, { type: "discard" })}
                      >
                        Discard
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>

        {collapsed ? null : (
          <>
            {run.status === "ended" && run.summary ? (
              <Collapsible
                title={gt`Run summary`}
                summary={
                  <span className="tabular-nums">{formatMinutes(activeRunMs(run, now))}</span>
                }
              >
                <div className="mx-2 grid gap-2 rounded-lg border bg-muted/30 p-2.5">
                  <dl className="grid grid-cols-2 gap-2 tabular-nums">
                    {[
                      [gt`Iterations`, run.summary.completed],
                      [gt`Subagents`, run.summary.subagents],
                      [outcomes.passed, run.summary.checksPassed],
                      [outcomes.failed, run.summary.checksFailed],
                    ].map(([name, value]) => (
                      <div key={name} className="flex justify-between gap-1">
                        <dt className="text-muted-foreground">{name}</dt>
                        <dd className="font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="grid gap-1 border-t pt-2">
                    {run.summary.models.map((model) => {
                      const [instanceId = "", ...rest] = model.split(" · ");
                      return (
                        <ModelBadge
                          key={model}
                          entries={entries}
                          selection={{ instanceId, model: rest.join(" · ") } as ModelSelection}
                          className="max-w-full"
                        />
                      );
                    })}
                  </div>
                  {Object.entries(run.summary.quota).map(([provider, windows]) => (
                    <div key={provider} className="grid gap-0.5">
                      {(["session", "weekly"] as const).map((key) => {
                        const reading = windows[key];
                        if (reading.start === null || reading.end === null) return null;
                        return (
                          <p key={key} className="text-muted-foreground tabular-nums">
                            {provider} · {key === "session" ? gt`5 hours` : gt`Weekly`} ·{" "}
                            {Math.round(reading.start)}% → {Math.round(reading.end)}% (−
                            {Math.round(reading.spent)}%)
                          </p>
                        );
                      })}
                    </div>
                  ))}
                  {run.summary.pullRequests.map((url) => (
                    <code className="break-all" key={url}>
                      {url}
                    </code>
                  ))}
                </div>
              </Collapsible>
            ) : null}
            <Collapsible title="Decisions" count={decisions.length}>
              {decisions.length === 0 ? (
                <p className="px-2.5 text-muted-foreground">
                  The lead logs each decision and its reason here as its replies finish.
                </p>
              ) : (
                <DecisionList decisions={decisions} />
              )}
            </Collapsible>

            {run.autonomy !== "consult" && (
              <Collapsible title={gt`Verification`} count={run.checks?.length ?? 0}>
                <p className="px-2.5 text-muted-foreground">
                  {run.checks?.length
                    ? gt`Checks by the lead, newest first. Edits make earlier results outdated.`
                    : gt`No checks recorded for this objective.`}
                </p>
                {run.checks?.map((check) => (
                  <div key={check.id} className="flex justify-between gap-2 px-2.5 py-1">
                    <code className="min-w-0 flex-1 truncate">{check.name}</code>
                    <span
                      className={
                        check.result === "failed" ? "text-destructive" : "text-muted-foreground"
                      }
                    >
                      {outcomes[check.result]}
                    </span>
                    <button
                      type="button"
                      aria-label={gt`Dismiss` + " " + check.name}
                      className="size-5 shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                      onClick={() => void sendAction(run, { type: "dismiss", id: check.id })}
                    >
                      &times;
                    </button>
                  </div>
                ))}
              </Collapsible>
            )}
            <Collapsible title="Activity" count={run.events.length}>
              <ActivityList
                events={run.events}
                checkpoints={run.iterationCheckpoints}
                revertDisabled={turnActive || !!run.pendingRevert}
                onRevert={setRevertTarget}
              />
            </Collapsible>

            <Collapsible
              title="Usage"

              summary={
                leadReading.unknown ? null : (
                  <span
                    className={cn(
                      "font-normal tabular-nums",
                      belowReserve(leadReading, reserves) !== null && "text-warning-foreground",
                    )}
                  >
                    {leadReading.session ?? "–"}% / {leadReading.weekly ?? "–"}%
                  </span>
                )
              }
            >
              {usage.map(({ entry, account }) => (
                <section key={entry.instanceId} className="grid grid-cols-1 gap-1.5 px-2.5 py-1">
                  <span className="flex items-center gap-1.5">
                    <ProviderInstanceIcon
                      driverKind={entry.driverKind}
                      displayName={entry.displayName}
                      accentColor={entry.accentColor}
                      showBadge={shouldShowInstanceBadge(entry, entries)}
                      size="compact"
                    />
                    <span className="font-medium">{entry.displayName}</span>
                    {entry.instanceId === run.lead.instanceId ? (
                      <span className="rounded-sm bg-muted px-1 text-2xs text-muted-foreground">
                        Lead
                      </span>
                    ) : null}
                    {run.reserveHolds?.some((held) => held.instanceId === entry.instanceId) ? (
                      <span className="rounded-sm bg-muted px-1 text-2xs text-muted-foreground">
                        {gt`Paused`}
                      </span>
                    ) : null}
                  </span>
                  {account ? (
                    <UsageBars
                      color={
                        normalizeProviderAccentColor(account.accentColor) ??
                        barColor(account.driver)
                      }
                      windows={account.limits.windows}
                      reserves={reserves}
                      now={now}
                    />
                  ) : (
                    <span className="text-muted-foreground">No usage reported.</span>
                  )}
                </section>
              ))}
            </Collapsible>
          </>
        )}
      </div>
      <AlertDialog
        open={revertTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevertTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Revert to iteration {revertTarget}?</AlertDialogTitle>
            <AlertDialogDescription>
              {run.status === "running"
                ? "Restores the workspace to this iteration's checkpoint and pauses the session."
                : "Restores the workspace to this iteration's checkpoint."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (revertTarget !== null)
                  void sendAction(run, { type: "revert", iteration: revertTarget });
                setRevertTarget(null);
              }}
            >
              Revert
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </ThreadDetailsSection>
  );
}
