import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  DesktopFlywheelWidgetPlacement,
  FlywheelSession,
  ServerProvider,
} from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { blockedByLead } from "@t3tools/shared/flywheel/desktopMarker";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { CheckIcon, PauseIcon, PlayIcon, ThumbsUpIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { flushSync } from "react-dom";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Badge } from "../../components/ui/badge";
import { instanceUsageAccounts } from "../flywheelQuota";
import { Button } from "../../components/ui/button";
import { barColor } from "../../components/usage/UsageLimits";
import { useTheme } from "../../hooks/useTheme";
import { deriveProviderInstanceEntries, shouldShowInstanceBadge } from "../../providerInstances";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { FlywheelIcon } from "../FlywheelIcon";
import { mutateFlywheelSession, pauseFlywheelSessions } from "./flywheelWidgetActions";
import { isLiveWidgetSession, wheelStateOf, type Category } from "./wheelState";
import "./flywheelWidget.css";

const WHEEL_SIZE = 64;
// Matches the card's transition; reduced motion skips it, so collapse never waits on transitionend.
const CARD_TRANSITION_MS = 200;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const MAX_QUOTA_ROWS = 4;
// Waiting for quota: slower than the default pulse, so it reads as idle rather than busy.
const PULSE_STYLE = { animationDuration: "3.2s" };
const DEFAULT_PLACEMENT: DesktopFlywheelWidgetPlacement = {
  horizontal: "right",
  vertical: "bottom",
  offsetX: 0,
  offsetY: 0,
};

type Phase = "collapsed" | "opening" | "open" | "closing";

const CATEGORY_ORDER: Readonly<Record<Category, number>> = {
  needsApproval: 0,
  needsYou: 1,
  acceptance: 2,
  working: 3,
  quota: 4,
  paused: 5,
};

/** Every live session in every connected environment; `loaded` once each has answered. */
export const widgetSessionsAtom = Atom.make((get) => {
  const configs = get(environmentPresentations.serverConfigsAtom);
  const sessions: FlywheelSession[] = [];
  let loaded = configs.size > 0;
  for (const environmentId of configs.keys()) {
    const result = get(serverEnvironment.flywheelLive({ environmentId, input: {} }));
    const data = AsyncResult.getOrElse(result, () => null);
    if (data === null) loaded = false;
    else {
      for (const session of data) {
        const shell = get(
          environmentThreadShells.quietThreadShellAtom(
            scopeThreadRef(environmentId, session.threadId),
          ),
        );
        if (isLiveWidgetSession(session, shell)) sessions.push(session);
      }
    }
  }
  return { sessions, loaded };
}).pipe(Atom.withLabel("flywheel-widget:sessions"));

function categoryOf(session: FlywheelSession): Category {
  if (session.status === "awaitingApproval") return "needsApproval";
  if (blockedByLead(session)) return "needsYou";
  if (session.awaitingAcceptance === true) return "acceptance";
  if (session.status === "running") return "working";
  if (session.quotaWait === true) return "quota";
  return "paused";
}

function formatMinutes(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const subscribeNever = () => () => {};

function useMinuteClock(active: boolean) {
  const minute = useSyncExternalStore(
    active ? minuteTick.subscribe : subscribeNever,
    minuteTick.getSnapshot,
  );
  return Date.parse(`${minute}:00Z`);
}

const sessionKey = (session: FlywheelSession) => `${session.environmentId}/${session.threadId}`;

export function FlywheelWidget() {
  useTheme();
  const gt = useGT();
  const bridge = window.desktopBridge?.flywheelWidget;
  const { sessions, loaded } = useAtomValue(widgetSessionsAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const configs = useServerConfigs();
  const [phase, setPhase] = useState<Phase>("collapsed");
  const [placement, setPlacement] = useState(DEFAULT_PLACEMENT);
  const [completedSessions, setCompletedSessions] = useState<readonly FlywheelSession[] | null>(
    null,
  );
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const pendingOpen = useRef<object | null>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; time: number; reset: number } | null>(
    null,
  );
  const now = useMinuteClock(phase !== "collapsed");

  const rows = sessions
    .map((session) => ({ session, category: categoryOf(session) }))
    .toSorted(
      (a, b) =>
        CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
        b.session.startedAt - a.session.startedAt,
    );
  const { done, isWorking, needsAttention, isQuotaOnly } = wheelStateOf(
    rows.map((row) => row.category),
    completedSessions === sessions || (loaded && rows.length === 0),
  );

  const categoryMeta: Record<
    Category,
    { readonly label: string; readonly variant: "warning" | "success" | "info" }
  > = {
    needsApproval: { label: gt`Needs approval`, variant: "warning" },
    needsYou: { label: gt`Needs you`, variant: "warning" },
    acceptance: { label: gt`Acceptance ready`, variant: "warning" },
    working: { label: gt`Working`, variant: "success" },
    quota: { label: gt`Waiting for quota`, variant: "info" },
    paused: { label: gt`Paused`, variant: "info" },
  };

  const quotaRows = [...configs.entries()]
    .flatMap(([environmentId, config]) => {
      const providers = (providersByEnvironment.get(environmentId) ?? []) as ServerProvider[];
      const entries = deriveProviderInstanceEntries(providers);
      return entries.flatMap((entry) => {
        const account = instanceUsageAccounts(
          entry.instanceId,
          providers,
          config.usageLimitSources ?? [],
          now,
        ).find((candidate) => !candidate.limits.unavailable);
        const window = account?.limits.windows.find((candidate) => candidate.kind === "session");
        if (!account || !window) return [];
        return [
          {
            key: `${environmentId}/${entry.instanceId}`,
            entry,
            showBadge: shouldShowInstanceBadge(entry, entries),
            left: remainingPercent(window),
            color: normalizeProviderAccentColor(account.accentColor) ?? barColor(account.driver),
          },
        ];
      });
    })
    .slice(0, MAX_QUOTA_ROWS);

  const expand = async () => {
    if (!bridge || phase !== "collapsed" || pendingOpen.current) return;
    const request = {};
    pendingOpen.current = request;
    const next = await bridge.place().catch(() => null);
    if (pendingOpen.current !== request) return;
    pendingOpen.current = null;
    if (!next) return;
    // The wheel takes its corner before the window grows, so it does not jump.
    flushSync(() => {
      setPlacement(next);
      setPhase("opening");
    });
    try {
      await bridge.setExpanded(true);
    } catch {
      setPhase("collapsed");
      return;
    }
    requestAnimationFrame(() => setPhase((current) => (current === "opening" ? "open" : current)));
  };

  const collapse = () => {
    pendingOpen.current = null;
    if (!bridge || (phase !== "open" && phase !== "opening")) return;
    setPhase("closing");
    window.setTimeout(
      () => {
        void bridge.setExpanded(false).then(
          () => setPhase("collapsed"),
          () => setPhase("open"),
        );
      },
      reducedMotion() ? 0 : CARD_TRANSITION_MS,
    );
  };

  const toggle = () => {
    if (phase === "collapsed") void expand();
    else collapse();
  };

  const onWheelPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      drag.current ||
      !bridge ||
      pendingOpen.current ||
      phase === "opening" ||
      phase === "closing"
    )
      return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const gesture = {
      id: event.pointerId,
      x: event.screenX,
      y: event.screenY,
      time: event.timeStamp,
      reset: 0,
    };
    drag.current = gesture;
    if (phase === "collapsed") {
      void bridge.beginDrag().catch(() => {
        if (drag.current === gesture) drag.current = null;
      });
    }
  };

  // Only the deformation uses renderer coordinates. The native cursor drives all window movement.
  const onWheelPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    const element = pill.current;
    if (
      !element ||
      !state ||
      state.id !== event.pointerId ||
      phase !== "collapsed" ||
      reducedMotion()
    )
      return;
    const dx = event.screenX - state.x;
    const dy = event.screenY - state.y;
    const distance = Math.hypot(dx, dy);
    if (!distance) return;
    const stretch = Math.min(0.07, (distance / Math.max(4, event.timeStamp - state.time)) * 0.035);
    state.x = event.screenX;
    state.y = event.screenY;
    state.time = event.timeStamp;
    const x = dx / distance;
    const y = dy / distance;
    const shear = 1.5 * stretch * x * y;
    const sx = 1 + stretch * (1.5 * x * x - 0.5);
    const sy = 1 + stretch * (1.5 * y * y - 0.5);
    element.style.transform = `matrix(${sx}, ${shear}, ${shear}, ${sy}, 0, 0) rotate(${x * stretch * 35}deg)`;
    window.clearTimeout(state.reset);
    state.reset = window.setTimeout(() => {
      element.style.transform = "";
    }, 65);
  };

  const finishDrag = async (pointerId: number, cancelled: boolean) => {
    const state = drag.current;
    if (!state || pointerId !== state.id) return;
    drag.current = null;
    window.clearTimeout(state.reset);
    const element = pill.current;
    if (element) element.style.transform = "";
    if (phase !== "collapsed") {
      if (!cancelled) collapse();
      return;
    }
    const result = await bridge?.endDrag(reducedMotion()).catch(() => "cancelled");
    if (cancelled || drag.current || !element?.isConnected) return;
    if (result === "click") toggle();
    if (result === "landed" && !reducedMotion()) {
      element.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(0.92, 1.07)", offset: 0.22 },
          { transform: "scale(1.04, 0.97)", offset: 0.55 },
          { transform: "scale(1)" },
        ],
        { duration: 260, easing: "ease-out" },
      );
    }
  };

  const onEscapeOrBlur = useEffectEvent(() => {
    if (drag.current) void finishDrag(drag.current.id, true);
    collapse();
  });
  const onCompleted = useEffectEvent(() => {
    // A new live snapshot supersedes the check even if the desktop cancels retirement.
    setCompletedSessions(sessions);
    collapse();
  });
  const onPauseAll = useEffectEvent(() => {
    void pauseFlywheelSessions(sessions.filter((session) => session.status === "running"));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop bridge and to window focus and keys
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onEscapeOrBlur();
    };
    const onBlur = () => onEscapeOrBlur();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    const stopCompleted = bridge?.onCompleted(() => onCompleted());
    const stopPlacement = bridge?.onPlacementChanged(setPlacement);
    const stopPauseAll = bridge?.onPauseAll(() => onPauseAll());
    return () => {
      pendingOpen.current = null;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      if (drag.current) {
        window.clearTimeout(drag.current.reset);
        drag.current = null;
        void bridge?.endDrag(true).catch(() => {});
      }
      stopCompleted?.();
      stopPlacement?.();
      stopPauseAll?.();
    };
  }, [bridge]);

  const onWheelKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggle();
  };

  const act = async (session: FlywheelSession, type: "pause" | "resume" | "approve") => {
    const key = sessionKey(session);
    setBusy((current) => new Set(current).add(key));
    await mutateFlywheelSession(session, { type });
    setBusy((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  };

  const openThread = (session: FlywheelSession) => {
    void bridge?.openThread(session.environmentId, session.threadId);
    collapse();
  };

  const expanded = phase !== "collapsed";
  const vertical = placement.vertical;
  const horizontal = placement.horizontal;
  const otherHorizontal = horizontal === "right" ? "left" : "right";
  const offsetX = expanded ? placement.offsetX : 0;
  const offsetY = expanded ? placement.offsetY : 0;
  const activeCount = rows.length;

  return (
    <div
      className="fixed inset-0 overflow-hidden text-foreground select-none"
      onPointerDown={(event) => {
        // Transparent space still belongs to this window; a click there means "outside".
        if (event.target === event.currentTarget) collapse();
      }}
    >
      {expanded ? (
        <div
          data-state={phase === "open" ? "open" : "closed"}
          data-wheel-card=""
          className="surface-glass absolute flex flex-col overflow-hidden rounded-xl border border-border/70 text-sm shadow-lg/10"
          style={{
            [horizontal]: offsetX,
            [otherHorizontal]: 0,
            [vertical]: offsetY + WHEEL_SIZE,
            maxHeight: `calc(100% - ${offsetY + WHEEL_SIZE}px)`,
            transformOrigin: `${horizontal === "left" ? "32px" : "calc(100% - 32px)"} ${vertical === "top" ? "-32px" : "calc(100% + 32px)"}`,
          }}
        >
          <ul className="min-h-0 flex-1 overflow-y-auto p-1">
            {rows.length === 0 ? (
              <li className="px-2.5 py-3 text-center text-muted-foreground">
                {gt`No active sessions`}
              </li>
            ) : null}
            {rows.map(({ session, category }) => {
              const meta = categoryMeta[category];
              const providers = (providersByEnvironment.get(session.environmentId) ??
                []) as ServerProvider[];
              const leadEntries = deriveProviderInstanceEntries(providers);
              const lead = leadEntries.find(
                (entry) => entry.instanceId === session.lead.instanceId,
              );
              const at = session.status === "running" ? now : (session.pausedAt ?? now);
              const timeLeft =
                session.deadlineAt === null ? null : formatMinutes(session.deadlineAt - at);
              const label = session.objective.split("\n")[0]?.trim() || gt`Flywheel session`;
              const key = sessionKey(session);
              const action =
                session.status === "awaitingApproval"
                  ? { type: "approve" as const, label: gt`Approve`, icon: ThumbsUpIcon }
                  : session.status === "running"
                    ? { type: "pause" as const, label: gt`Pause`, icon: PauseIcon }
                    : { type: "resume" as const, label: gt`Resume`, icon: PlayIcon };
              const ActionIcon = action.icon;
              return (
                <li key={key} className="flex items-center gap-1 rounded-lg hover:bg-accent/60">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    onClick={() => openThread(session)}
                  >
                    {lead ? (
                      <ProviderInstanceIcon
                        driverKind={lead.driverKind}
                        displayName={lead.displayName}
                        accentColor={lead.accentColor}
                        acpRegistryIconUrl={lead.acpRegistryIconUrl}
                        showBadge={shouldShowInstanceBadge(lead, leadEntries)}
                        size="compact"
                      />
                    ) : (
                      <FlywheelIcon className="text-muted-foreground" />
                    )}
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate font-medium">{label}</span>
                      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                        <Badge size="sm" variant={meta.variant}>
                          {meta.label}
                        </Badge>
                        <span className="shrink-0 tabular-nums">{gt`Iter ${{ iteration: session.iteration }}`}</span>
                        {timeLeft !== null ? (
                          <span className="truncate tabular-nums">{gt`${{ time: timeLeft }} left`}</span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="me-1"
                    aria-label={action.label}
                    title={action.label}
                    disabled={busy.has(key)}
                    onClick={() => void act(session, action.type)}
                  >
                    <ActionIcon />
                  </Button>
                </li>
              );
            })}
          </ul>
          {quotaRows.length > 0 ? (
            <div className="grid gap-1.5 border-t border-border/70 px-3 py-2">
              {quotaRows.map((row) => (
                <div key={row.key} className="flex items-center gap-2 text-xs">
                  <ProviderInstanceIcon
                    driverKind={row.entry.driverKind}
                    displayName={row.entry.displayName}
                    accentColor={row.entry.accentColor}
                    acpRegistryIconUrl={row.entry.acpRegistryIconUrl}
                    showBadge={row.showBadge}
                    size="compact"
                  />
                  <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${row.left}%`, background: row.color }}
                    />
                  </div>
                  <span className="w-8 shrink-0 text-right text-muted-foreground tabular-nums">
                    {row.left}%
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <div className="flex items-center justify-between border-t border-border/70 px-1.5 py-1">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                void bridge?.openApp();
                collapse();
              }}
            >
              {gt`Open Flywheel`}
            </Button>
            <Button size="xs" variant="ghost-muted" onClick={() => void bridge?.setEnabled(false)}>
              {gt`Hide`}
            </Button>
          </div>
        </div>
      ) : null}
      <button
        type="button"
        aria-label={gt`Flywheel`}
        aria-expanded={expanded}
        data-wheel-button=""
        aria-description={
          done
            ? undefined
            : [...new Set(rows.map((row) => categoryMeta[row.category].label))].join(", ")
        }
        className="absolute flex touch-none items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        style={{
          [horizontal]: offsetX,
          [vertical]: offsetY,
          width: WHEEL_SIZE,
          height: WHEEL_SIZE,
        }}
        onPointerDown={onWheelPointerDown}
        onPointerMove={onWheelPointerMove}
        onPointerUp={(event) => void finishDrag(event.pointerId, false)}
        onPointerCancel={(event) => void finishDrag(event.pointerId, true)}
        onLostPointerCapture={(event) => void finishDrag(event.pointerId, true)}
        onContextMenu={(event) => {
          event.preventDefault();
          void bridge?.showContextMenu().catch(() => {});
        }}
        onKeyDown={onWheelKeyDown}
      >
        <span
          ref={pill}
          data-wheel-pill=""
          className={cn(
            "surface-glass relative flex size-11 items-center justify-center rounded-full border border-border/70 shadow-md/10",
            needsAttention && "border-warning ring-2 ring-warning/75",
            done && "border-success ring-2 ring-success/50",
          )}
        >
          {done ? (
            <CheckIcon className="size-5 text-success" />
          ) : isQuotaOnly ? (
            <span
              ref={observeVisibleAnimation}
              style={PULSE_STYLE}
              className="flex opacity-70 motion-safe:visible-animate-pulse"
            >
              <FlywheelIcon className="size-6" />
            </span>
          ) : (
            <FlywheelIcon
              className={cn("size-6", needsAttention && "text-warning-foreground")}
              spinning={isWorking}
            />
          )}
          {!done && (needsAttention || activeCount > 1) ? (
            <span
              ref={needsAttention ? observeVisibleAnimation : undefined}
              className={cn(
                "absolute -top-0.5 -right-0.5 flex items-center justify-center rounded-full text-3xs leading-none font-semibold tabular-nums",
                activeCount > 1 ? "h-4 min-w-4 px-1" : "size-3",
                needsAttention
                  ? "bg-warning text-black ring-1 ring-foreground/25 motion-safe:visible-animate-pulse"
                  : "bg-primary text-primary-foreground",
              )}
            >
              {activeCount > 1 ? activeCount : null}
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );
}
