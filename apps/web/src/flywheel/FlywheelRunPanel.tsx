import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2ThreadShell,
  ServerProvider,
  ThreadId,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import {
  ArrowLeftRightIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleDotIcon,
  FlagIcon,
  GaugeIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { LimitWindows } from "../components/usage/UsageLimits";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../providerInstances";
import {
  useServerConfigs,
  useThreadProjection,
  useThreadRelationshipShells,
} from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { FlywheelIcon } from "./FlywheelIcon";
import { belowReserve, collectRunDecisions, profileLabel } from "./flywheelModel";
import { readQuota } from "./flywheelQuota";
import { describeSelection } from "./flywheelSend";
import {
  activeRunMs,
  BLOCKED_EVENT_TITLE,
  flywheelThreadKey,
  useFlywheelRun,
  useFlywheelStore,
  withEvent,
  withPromptUpdate,
  withStatus,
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

function leadLabel(status: FlywheelRun["status"]) {
  if (status === "running") return "Leading";
  if (status === "paused") return "Paused";
  if (status === "awaitingApproval") return "Waiting";
  return "Finished";
}

function statusLabel(run: FlywheelRun) {
  if (run.status === "running")
    return `Iteration ${run.iteration}${run.maxIterations > 0 ? `/${run.maxIterations}` : ""}`;
  if (run.status === "paused") return "Paused";
  if (run.status === "awaitingApproval") return "Needs approval";
  return "Ended";
}

function ModelBadge(props: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly selection: ModelSelection;
}) {
  const entry = props.entries.find(
    (candidate) => candidate.instanceId === props.selection.instanceId,
  );
  const described = describeSelection(props.entries, props.selection);
  return (
    <span className="flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 text-muted-foreground">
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
  if (shell.activeRunId !== null) return { label: "Working", tone: "text-primary" };
  if (shell.pendingRuntimeRequest !== null)
    return { label: "Waiting", tone: "text-warning-foreground" };
  if (shell.status === "failed") return { label: "Failed", tone: "text-destructive-foreground" };
  return { label: "Done", tone: "text-success-foreground" };
}

function PromptEditor(props: {
  readonly objective: string;
  readonly onSave: (update: { readonly objective: string; readonly instructions: string }) => void;
  readonly onCancel: () => void;
}) {
  const [objective, setObjective] = useState(props.objective);
  const [instructions, setInstructions] = useState("");
  const changed =
    (objective.trim() !== "" && objective.trim() !== props.objective) || instructions.trim() !== "";
  return (
    <form
      className="grid grid-cols-1 gap-1.5 rounded-md bg-accent/40 p-1.5"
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

function IterationHeading(props: { readonly iteration: number; readonly detail?: string }) {
  return (
    <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-0.5 text-2xs font-medium text-muted-foreground">
      <span>Iteration {props.iteration}</span>
      <span className="h-px flex-1 bg-border" />
      {props.detail ? <span className="font-normal tabular-nums">{props.detail}</span> : null}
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
  if (title.startsWith("Conserving")) return { icon: GaugeIcon, tone: "text-warning-foreground" };
  if (title.startsWith("Session ended")) return { icon: FlagIcon, tone: "text-muted-foreground" };
  if (title.includes("prompt")) return { icon: PencilIcon, tone: "text-foreground/80" };
  return { icon: CircleDotIcon, tone: "text-muted-foreground" };
}

function ActivityList(props: { readonly events: readonly FlywheelRunEvent[] }) {
  return groupByIteration(props.events.slice(0, 40)).map((group) => (
    <div key={`${group.iteration}:${group.items[0]!.at}`} className="grid grid-cols-1 pb-1">
      <IterationHeading iteration={group.iteration} />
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

/** The Flywheel block in the thread details card: who is doing what, why, and what is left. */
export function FlywheelRunPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const threadKey = flywheelThreadKey(props.environmentId, props.threadId);
  const run = useFlywheelRun(threadKey);
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const related = useThreadRelationshipShells(ref);
  const projection = useThreadProjection(ref)?.projection ?? null;
  const providers = (useEnvironmentProviders().get(props.environmentId) ?? []) as ServerProvider[];
  const updateRun = useFlywheelStore((state) => state.updateRun);
  const removeRun = useFlywheelStore((state) => state.removeRun);
  const sources = useServerConfigs().get(props.environmentId)?.usageLimitSources ?? EMPTY_SOURCES;
  const reserves = useFlywheelStore((state) => state.config.reserves);
  const now = useMinuteClock(run !== null && run.status === "running");
  const [editing, setEditing] = useState(false);
  if (run === null || !run.panelOpen) return null;

  const entries = deriveProviderInstanceEntries(providers);
  const children = related
    .filter(
      (shell) =>
        shell.lineage.parentThreadId === props.threadId &&
        DateTime.toEpochMillis(shell.createdAt) >= run.startedAt - 60_000,
    )
    .toReversed();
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
  const leadReading = readQuota(run.lead, providers, sources, now);
  const usage = [
    ...new Set([run.lead.instanceId, ...children.map((child) => child.modelSelection.instanceId)]),
  ].flatMap((instanceId) => {
    const entry = entries.find((candidate) => candidate.instanceId === instanceId);
    if (!entry) return [];
    const account = collectProviderUsageLimits(instanceId, providers, sources, now)?.accounts.find(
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
          {run.status === "running" ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label="Pause after this turn"
              onClick={() =>
                updateRun(threadKey, (current) =>
                  withEvent(
                    withStatus({ ...current, statusDetail: "Paused by you." }, "paused"),
                    "Paused by you",
                  ),
                )
              }
            >
              <PauseIcon />
            </Button>
          ) : null}
          {run.status === "paused" ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label="Resume"
              onClick={() =>
                updateRun(threadKey, (current) =>
                  withEvent(
                    withStatus(
                      { ...current, statusDetail: null, resumeRequested: true },
                      "running",
                    ),
                    "Resumed",
                  ),
                )
              }
            >
              <PlayIcon />
            </Button>
          ) : null}
          {live ? (
            <Button
              size="icon-micro"
              variant="ghost-destructive"
              aria-label="Stop the session"
              onClick={() =>
                updateRun(threadKey, (current) =>
                  withEvent(
                    withStatus({ ...current, statusDetail: "Stopped by you." }, "ended"),
                    "Session ended",
                    "Stopped by you. The current turn, if any, finishes on its own.",
                  ),
                )
              }
            >
              <SquareIcon />
            </Button>
          ) : (
            <Button size="micro" variant="ghost-muted" onClick={() => removeRun(threadKey)}>
              Clear
            </Button>
          )}
        </span>
      }
    >
      <div className="grid grid-cols-1 gap-2 text-xs">
        <div className="grid grid-cols-1 gap-1 px-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <FlywheelIcon className="size-3.5 shrink-0" spinning={run.status === "running"} />
            <span className="min-w-0 truncate font-medium">{profileLabel(run.profile)}</span>
            <span
              className={cn(
                "shrink-0 whitespace-nowrap rounded-sm px-1 text-2xs",
                run.status === "running"
                  ? "bg-success/12 text-success-foreground"
                  : run.status === "ended"
                    ? "bg-muted text-muted-foreground"
                    : "bg-warning/16 text-warning-foreground",
              )}
            >
              {statusLabel(run)}
            </span>
            <span className="ms-auto min-w-0 truncate text-end text-muted-foreground tabular-nums">
              {time}
            </span>
          </div>
          {editing && live ? (
            <PromptEditor
              objective={run.objective}
              onCancel={() => setEditing(false)}
              onSave={(update) => {
                updateRun(threadKey, (current) => withPromptUpdate(current, update));
                setEditing(false);
              }}
            />
          ) : (
            <div className="flex min-w-0 items-start gap-1">
              <p className="line-clamp-2 min-w-0 flex-1 text-muted-foreground">{run.objective}</p>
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
          )}
          {live && run.pendingNote ? (
            <div className="flex items-start gap-1 rounded-md bg-accent/40 p-1.5">
              <span className="min-w-0 flex-1 text-foreground/80">
                Your update goes to the lead with the next iteration.
              </span>
              <Button
                size="micro"
                variant="ghost-muted"
                onClick={() =>
                  updateRun(threadKey, (current) =>
                    withEvent({ ...current, pendingNote: null }, "Discarded your prompt update"),
                  )
                }
              >
                Discard
              </Button>
            </div>
          ) : null}
          {run.statusDetail ? <p className="text-foreground/80">{run.statusDetail}</p> : null}
          {run.status === "paused" && run.events[0]?.title === BLOCKED_EVENT_TITLE ? (
            <p className="text-muted-foreground">
              Fix the blocker or reply in the chat, then Resume.
            </p>
          ) : null}
          {run.status === "awaitingApproval" && run.pendingSwitch ? (
            <div className="flex flex-wrap items-center gap-1 rounded-md bg-accent/50 p-1.5">
              <span className="min-w-0 basis-full">
                Switch the lead to{" "}
                <span className="font-medium text-foreground">{label(run.pendingSwitch)}</span>?
              </span>
              <Button
                size="micro"
                onClick={() =>
                  updateRun(threadKey, (current) =>
                    current.pendingSwitch
                      ? withEvent(
                          withStatus(
                            {
                              ...current,
                              lead: current.pendingSwitch,
                              pendingSwitch: null,
                              lowEffort: false,
                              statusDetail: null,
                              resumeRequested: true,
                            },
                            "running",
                          ),
                          `Switched lead to ${label(current.pendingSwitch)}`,
                          "Approved by you.",
                        )
                      : current,
                  )
                }
              >
                Switch
              </Button>
              <Button
                size="micro"
                variant="ghost"
                onClick={() =>
                  updateRun(threadKey, (current) =>
                    withStatus(
                      { ...current, pendingSwitch: null, statusDetail: "Paused at reserve." },
                      "paused",
                    ),
                  )
                }
              >
                Pause
              </Button>
            </div>
          ) : null}
        </div>

        <Collapsible title="Agents" count={children.length + 1} defaultOpen>
          <div className="flex items-center gap-2 px-2.5 py-0.5">
            <span className="w-16 shrink-0 font-medium">Lead</span>
            <span className="min-w-0 flex-1 truncate text-foreground/80">
              {leadLabel(run.status)}
            </span>
            <ModelBadge entries={entries} selection={run.lead} />
          </div>
          {children.map((child) => {
            const state = childStatus(child);
            const [role, ...rest] = child.title.split(":");
            const hasRole = rest.length > 0 && (role?.length ?? 0) <= 28;
            return (
              <div key={child.id} className="flex items-center gap-2 px-2.5 py-0.5">
                <span className="w-16 shrink-0 truncate font-medium">
                  {hasRole ? role : "Subagent"}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground/80">
                  {hasRole ? rest.join(":").trim() : child.title}
                </span>
                <span className={cn("shrink-0", state.tone)}>{state.label}</span>
                <ModelBadge entries={entries} selection={child.modelSelection} />
              </div>
            );
          })}
        </Collapsible>

        <Collapsible title="Decisions" count={decisions.length} defaultOpen={decisions.length > 0}>
          {decisions.length === 0 ? (
            <p className="px-2.5 text-muted-foreground">
              The lead logs each decision and its reason here as its replies finish.
            </p>
          ) : (
            <DecisionList decisions={decisions} />
          )}
        </Collapsible>

        <Collapsible title="Activity" count={run.events.length}>
          <ActivityList events={run.events} />
        </Collapsible>

        <Collapsible
          title="Usage"
          defaultOpen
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
            <section key={entry.instanceId} className="grid gap-1 px-2.5 py-1">
              <span className="flex items-center gap-1.5">
                <ProviderInstanceIcon
                  driverKind={entry.driverKind}
                  displayName={entry.displayName}
                  accentColor={entry.accentColor}
                  size="compact"
                />
                <span className="font-medium">{entry.displayName}</span>
                {entry.instanceId === run.lead.instanceId ? (
                  <span className="text-muted-foreground">· lead</span>
                ) : null}
              </span>
              {account ? (
                <LimitWindows
                  compact
                  driver={account.driver}
                  accentColor={account.accentColor}
                  windows={account.limits.windows}
                  now={now}
                />
              ) : (
                <span className="text-muted-foreground">No usage reported.</span>
              )}
            </section>
          ))}
          <p className="px-2.5 text-muted-foreground">
            Reserves {reserves.sessionPercent}% (5-hour) · {reserves.weeklyPercent}% (weekly)
          </p>
        </Collapsible>
      </div>
    </ThreadDetailsSection>
  );
}
