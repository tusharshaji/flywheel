import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  latestExecutedRun,
  orchestrationV2WorktreePending,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { toastManager } from "~/components/ui/toast";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn, newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { useProjects, useQuietThreadProjection, useServerConfigs } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { orchestrationEnvironment } from "~/state/orchestration";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { instanceUsageAccounts } from "../flywheelQuota";
import type { TerminalMapNode } from "./flywheelTerminalGraph";
import type { TerminalWorkflowSubsection } from "./flywheelTerminalWorkflow";

const EMPTY_SOURCES: UsageLimitSourceSnapshots = [];

function defaultModelFor(entry: ProviderInstanceEntry): string {
  return entry.models[0]?.slug ?? "";
}

function resolveBestProvider(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  preferredInstanceId: ProviderInstanceId | null,
  strictProvider: boolean,
): ProviderInstanceEntry | null {
  const ready = entries.filter((entry) => entry.enabled && entry.models.length > 0);
  if (preferredInstanceId !== null) {
    const match = ready.find((entry) => entry.instanceId === preferredInstanceId);
    if (match) return match;
    if (strictProvider) return null;
  }
  return ready.find(isProviderInstancePickerReady) ?? ready[0] ?? null;
}

function extractFailureDetail(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null) {
    if ("detail" in error && typeof error.detail === "string" && error.detail.trim()) {
      return error.detail.trim();
    }
    if ("message" in error && typeof error.message === "string" && error.message.trim()) {
      return error.message.trim();
    }
  }
  return undefined;
}

/** TouchDesigner-style floating dialog for wiring a provider onto any node or starting a task. */
export function FlywheelTerminalAttachModal(props: {
  readonly mode:
    | {
        readonly kind: "delegate";
        readonly targetNode: TerminalMapNode;
        readonly initialInstanceId: ProviderInstanceId | null;
        readonly initialModel?: string | null;
        readonly strictProvider?: boolean;
        readonly subsection?: TerminalWorkflowSubsection | null;
      }
    | {
        readonly kind: "new_task";
        readonly environmentId: EnvironmentId;
        readonly initialInstanceId: ProviderInstanceId | null;
      };
  readonly onClose: () => void;
  readonly onCreatedThread?:
    | ((environmentId: EnvironmentId, threadId: ThreadId) => void)
    | undefined;
  readonly onDelegatedToSubsection?: ((title: string, subsectionId: string) => void) | undefined;
}) {
  const gt = useGT();
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const environmentId =
    props.mode.kind === "delegate" ? props.mode.targetNode.environmentId : props.mode.environmentId;
  const targetRef =
    props.mode.kind === "delegate" && props.mode.targetNode.threadId !== null
      ? scopeThreadRef(environmentId, props.mode.targetNode.threadId)
      : null;
  const targetProjection = useQuietThreadProjection(targetRef)?.projection ?? null;
  const providers = (useEnvironmentProviders().get(environmentId) ?? []) as ServerProvider[];
  const entries = deriveProviderInstanceEntries(providers);
  const selectableEntries = entries.filter((entry) => entry.enabled && entry.models.length > 0);
  const serverConfig = useServerConfigs().get(environmentId);
  const sources = serverConfig?.usageLimitSources ?? EMPTY_SOURCES;
  const supportsWorktreeDelegation =
    serverConfig?.environment.capabilities.clientDelegatedTaskWorktree === true;
  const supportsNoWake = serverConfig?.environment.capabilities.delegatedTaskNoWake === true;
  const allProjects = useProjects();
  const envProjects = allProjects.filter((project) => project.environmentId === environmentId);

  const strictProvider = props.mode.kind === "delegate" && props.mode.strictProvider === true;
  const initialEntry = resolveBestProvider(
    selectableEntries,
    props.mode.initialInstanceId,
    strictProvider,
  );
  const controllerProviderMissing =
    strictProvider && props.mode.initialInstanceId !== null && initialEntry === null;

  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | null>(
    initialEntry?.instanceId ?? null,
  );
  const activeEntry =
    selectedInstanceId !== null
      ? (selectableEntries.find((entry) => entry.instanceId === selectedInstanceId) ?? null)
      : null;
  const initialSubsection = props.mode.kind === "delegate" ? (props.mode.subsection ?? null) : null;
  const preferredModel = props.mode.kind === "delegate" ? (props.mode.initialModel ?? null) : null;
  const controllerModelMissing =
    strictProvider &&
    activeEntry !== null &&
    preferredModel !== null &&
    !activeEntry.models.some((model) => model.slug === preferredModel);
  const [selectedModel, setSelectedModel] = useState<string>(
    controllerModelMissing
      ? ""
      : (preferredModel ?? (activeEntry ? defaultModelFor(activeEntry) : "")),
  );
  const effectiveModel =
    activeEntry?.models.some((model) => model.slug === selectedModel) === true
      ? selectedModel
      : controllerModelMissing && selectedModel === ""
        ? ""
        : activeEntry
          ? defaultModelFor(activeEntry)
          : "";

  const [role, setRole] = useState<string>(initialSubsection?.name ?? "");
  const [taskPrompt, setTaskPrompt] = useState("");
  const [isolation, setIsolation] = useState<"shared" | "worktree">("shared");
  const effectiveIsolation = supportsWorktreeDelegation ? isolation : "shared";
  const [projectId, setProjectId] = useState<ProjectId | null>(envProjects[0]?.id ?? null);
  const [submitting, setSubmitting] = useState(false);

  // Capture previously focused element before React applies autoFocus to modal inputs.
  const previousFocusRef = useRef<HTMLElement | null>(
    typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null,
  );
  // Trap Tab focus within the modal and restore prior focus on close.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- traps keyboard focus inside modal and restores on unmount
  useEffect(() => {
    const previouslyFocused = previousFocusRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = [
        ...root.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ];
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previouslyFocused?.focus();
    };
  }, []);

  const dispatchCommand = useOrchestrationCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const targetRuns = targetProjection?.runs ?? [];
  const parentPreparing =
    targetRuns.some((run) => run.status === "preparing") ||
    orchestrationV2WorktreePending(targetProjection?.thread.worktreePath ?? null, targetRuns);
  const activeRun =
    [...targetRuns]
      .filter(
        (run) =>
          run.rootNodeId !== null &&
          (run.status === "starting" || run.status === "running" || run.status === "waiting"),
      )
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null;
  const settledOwner = latestExecutedRun(targetRuns);
  const eligibleSettledOwner =
    settledOwner !== null &&
    settledOwner.rootNodeId !== null &&
    settledOwner.status !== "rolled_back" &&
    settledOwner.status !== "queued"
      ? settledOwner
      : null;
  const activeParentRun = parentPreparing ? null : (activeRun ?? eligibleSettledOwner ?? null);

  const handleSelectProvider = (entry: ProviderInstanceEntry) => {
    setSelectedInstanceId(entry.instanceId);
    setSelectedModel(defaultModelFor(entry));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const prompt = taskPrompt.trim();
    if (!prompt || !activeEntry || !effectiveModel || submitting) return;

    const modelSelection: ModelSelection = {
      instanceId: activeEntry.instanceId,
      model: effectiveModel,
    };

    setSubmitting(true);

    if (props.mode.kind === "new_task") {
      const chosenProject =
        envProjects.find((project) => project.id === projectId) ?? envProjects[0];
      if (!chosenProject) {
        setSubmitting(false);
        toastManager.add({ type: "error", title: gt`Select a project first` });
        return;
      }
      const serverSettings = serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
      const projectSettings = resolveProjectSettings(
        serverSettings,
        chosenProject.id,
        chosenProject,
      );
      const runtimeMode = projectSettings.settings.defaultRuntimeMode;
      const threadId = newThreadId();
      const createdAt = new Date().toISOString();
      const taskTitle = prompt.split("\n")[0]?.trim().slice(0, 72) || "task";
      const result = await startTurn({
        environmentId,
        input: {
          threadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: prompt,
            attachments: [],
          },
          modelSelection,
          titleSeed: taskTitle,
          runtimeMode,
          interactionMode: "default",
          bootstrap: {
            createThread: {
              projectId: chosenProject.id,
              title: taskTitle,
              modelSelection,
              runtimeMode,
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdAt,
            },
          },
          createdAt,
        },
      });
      setSubmitting(false);
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not launch task`,
          description: extractFailureDetail(Cause.squash(result.cause)),
        });
        return;
      }
      props.onCreatedThread?.(environmentId, threadId);
      props.onClose();
      return;
    }

    const parentThreadId = props.mode.targetNode.threadId;
    if (
      parentThreadId === null ||
      activeParentRun === null ||
      activeParentRun.rootNodeId === null
    ) {
      setSubmitting(false);
      toastManager.add({
        type: "error",
        title: parentPreparing
          ? gt`Parent workspace is still preparing`
          : gt`Target task needs an executed run before attaching a subagent`,
      });
      return;
    }

    const summary = prompt.split("\n")[0]?.trim().slice(0, 64) || "subagent";
    const composedTitle = role.trim() ? `${role.trim()}: ${summary}` : summary;
    const runtimeMode =
      targetProjection?.thread.runtimeMode ??
      serverConfig?.settings.defaultRuntimeMode ??
      DEFAULT_SERVER_SETTINGS.defaultRuntimeMode;
    const interactionMode = targetProjection?.thread.interactionMode ?? "default";
    const isManualLane = initialSubsection?.controller.kind === "user";

    const result = await dispatchCommand({
      environmentId,
      input: {
        type: "delegated_task.request",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(randomUUID()),
        parentThreadId,
        parentRunId: activeParentRun.id,
        parentNodeId: activeParentRun.rootNodeId,
        task: prompt,
        title: composedTitle,
        modelSelection,
        runtimeMode,
        interactionMode,
        ...(effectiveIsolation === "worktree"
          ? {
              workspaceStrategy: {
                type: "worktree" as const,
                baseRef: "HEAD",
                startFromOrigin: false,
              },
            }
          : {}),
        completionWake: isManualLane ? (supportsNoWake ? "never" : "settled_only") : "always",
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not attach provider`,
        description: extractFailureDetail(Cause.squash(result.cause)),
      });
      return;
    }
    if (initialSubsection !== null) {
      props.onDelegatedToSubsection?.(composedTitle, initialSubsection.id);
    }
    props.onClose();
  };

  const isDelegate = props.mode.kind === "delegate";
  const isManualLane = initialSubsection?.controller.kind === "user";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isDelegate ? gt`Attach provider` : gt`New task`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-term-bg/80 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <form
        ref={dialogRef}
        onSubmit={(event) => void handleSubmit(event)}
        className="w-full max-w-lg border border-term-border bg-term-bg font-mono text-xs text-term-ink"
      >
        <div className="flex items-center justify-between border-b border-term-border px-3 py-2 text-2xs text-term-muted">
          <span className="truncate">
            {isDelegate
              ? initialSubsection !== null
                ? isManualLane
                  ? gt`→ ${{ name: initialSubsection.name }} (manual)`
                  : `→ ${initialSubsection.name}`
                : `→ ${props.mode.targetNode.title}`
              : gt`new operator`}
          </span>
          <button
            type="button"
            onClick={props.onClose}
            aria-label={gt`Close`}
            className="text-term-dim hover:text-term-ink"
          >
            {"×"}
          </button>
        </div>

        <div className="space-y-3 p-3">
          {controllerProviderMissing && selectedInstanceId === null ? (
            <div className="text-2xs text-term-rose">
              <T>Controller provider unavailable. Pick a provider below.</T>
            </div>
          ) : controllerModelMissing && selectedModel === "" ? (
            <div className="text-2xs text-term-rose">
              <T>Controller model unavailable. Pick a model below.</T>
            </div>
          ) : null}

          {/* Provider row */}
          {selectableEntries.length === 0 ? (
            <div className="text-2xs text-term-muted">
              <T>No enabled providers with models are available in this environment.</T>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {selectableEntries.map((entry) => {
                const selected = activeEntry?.instanceId === entry.instanceId;
                const account = instanceUsageAccounts(
                  entry.instanceId,
                  providers,
                  sources,
                  now,
                ).find((candidate) => !candidate.limits.unavailable);
                const sessionWindow = account?.limits.windows.find(
                  (window) => window.kind === "session",
                );
                const left = sessionWindow ? remainingPercent(sessionWindow) : null;
                return (
                  <button
                    key={entry.instanceId}
                    type="button"
                    onClick={() => handleSelectProvider(entry)}
                    className={cn(
                      "border px-2 py-1 text-2xs transition-colors",
                      selected
                        ? "border-term-ink text-term-ink"
                        : "border-term-border text-term-dim hover:border-term-muted hover:text-term-muted",
                    )}
                  >
                    {entry.displayName}
                    {left !== null ? ` ${left}%` : ""}
                  </button>
                );
              })}
            </div>
          )}

          {/* Model + Workspace/Isolation row */}
          <div className="flex flex-wrap items-center gap-2 text-2xs">
            {activeEntry ? (
              <select
                aria-label={gt`Model`}
                value={effectiveModel}
                onChange={(event) => setSelectedModel(event.currentTarget.value)}
                className="min-w-0 flex-1 border border-term-border bg-term-bg px-2 py-1 text-2xs text-term-ink focus:border-term-ink focus:outline-none"
              >
                {effectiveModel === "" ? <option value="">{gt`Select model…`}</option> : null}
                {activeEntry.models.map((model) => (
                  <option key={model.slug} value={model.slug}>
                    {model.name}
                  </option>
                ))}
              </select>
            ) : null}

            {isDelegate ? (
              <>
                <input
                  type="text"
                  value={role}
                  onChange={(event) => setRole(event.currentTarget.value)}
                  placeholder={gt`role`}
                  aria-label={gt`Role`}
                  className="w-28 border border-term-border bg-term-bg px-2 py-1 text-2xs text-term-ink placeholder:text-term-dim focus:border-term-ink focus:outline-none"
                />
                {supportsWorktreeDelegation ? (
                  <button
                    type="button"
                    onClick={() =>
                      setIsolation((current) => (current === "shared" ? "worktree" : "shared"))
                    }
                    className="border border-term-border px-2 py-1 text-2xs text-term-muted hover:border-term-ink hover:text-term-ink"
                  >
                    {effectiveIsolation === "worktree" ? gt`worktree` : gt`shared`}
                  </button>
                ) : null}
              </>
            ) : envProjects.length > 1 ? (
              <select
                aria-label={gt`Project`}
                value={projectId ?? ""}
                onChange={(event) => setProjectId(event.currentTarget.value as ProjectId)}
                className="border border-term-border bg-term-bg px-2 py-1 text-2xs text-term-muted focus:border-term-ink focus:outline-none"
              >
                {envProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            ) : null}
          </div>

          {/* Prompt */}
          <textarea
            rows={3}
            autoFocus
            value={taskPrompt}
            onChange={(event) => setTaskPrompt(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={gt`prompt…`}
            aria-label={gt`Prompt`}
            className="w-full resize-none border border-term-border bg-term-bg px-2.5 py-2 text-xs leading-relaxed text-term-ink placeholder:text-term-dim focus:border-term-ink focus:outline-none"
          />

          <div className="flex items-center justify-between text-2xs text-term-dim">
            <span>
              {isDelegate && parentPreparing
                ? gt`waiting for workspace…`
                : isDelegate && activeParentRun === null
                  ? gt`waiting for run…`
                  : "⌘↵"}
            </span>
            <button
              type="submit"
              disabled={
                submitting ||
                !activeEntry ||
                !effectiveModel ||
                !taskPrompt.trim() ||
                (isDelegate && activeParentRun === null)
              }
              className="text-term-ink hover:underline disabled:text-term-dim"
            >
              {submitting ? <T>…</T> : <T>run ↵</T>}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
