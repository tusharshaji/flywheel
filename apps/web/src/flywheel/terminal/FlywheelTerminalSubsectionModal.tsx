import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { cn } from "~/lib/utils";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "~/providerInstances";
import type { TerminalMapNode } from "./flywheelTerminalGraph";
import type { SubsectionController, TerminalWorkflowSubsection } from "./flywheelTerminalWorkflow";

function firstReadyProvider(
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ProviderInstanceEntry | null {
  const ready = entries.filter((entry) => entry.enabled && entry.models.length > 0);
  return ready.find(isProviderInstancePickerReady) ?? ready[0] ?? null;
}

/** Monochrome TouchDesigner dialog for creating or editing a workflow subsection and who controls it. */
export function FlywheelTerminalSubsectionModal(props: {
  readonly mode:
    | { readonly kind: "create" }
    | { readonly kind: "edit"; readonly subsection: TerminalWorkflowSubsection };
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly agents: ReadonlyArray<TerminalMapNode>;
  readonly canOperate: boolean;
  readonly onSave: (name: string, controller: SubsectionController) => void;
  readonly onDelete?: (() => void) | undefined;
  readonly onAttachAgent?:
    | ((updated: { readonly name: string; readonly controller: SubsectionController }) => void)
    | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const isEdit = props.mode.kind === "edit";
  const initialController: SubsectionController = isEdit
    ? props.mode.subsection.controller
    : { kind: "lead" };

  const selectableEntries = props.entries.filter(
    (entry) => entry.enabled && entry.models.length > 0,
  );
  const delegatableAgents = props.agents.filter((agent) => agent.canDelegate);
  const fallbackProvider = firstReadyProvider(selectableEntries);

  const [name, setName] = useState(isEdit ? props.mode.subsection.name : "");
  const [controllerKind, setControllerKind] = useState<SubsectionController["kind"]>(
    initialController.kind,
  );
  const [providerInstanceId, setProviderInstanceId] = useState<ProviderInstanceId | null>(
    initialController.kind === "provider"
      ? initialController.modelSelection.instanceId
      : (fallbackProvider?.instanceId ?? null),
  );
  const activeEntry =
    providerInstanceId !== null
      ? (selectableEntries.find((entry) => entry.instanceId === providerInstanceId) ?? null)
      : null;
  const initialModelMissing =
    initialController.kind === "provider" &&
    activeEntry !== null &&
    !activeEntry.models.some((model) => model.slug === initialController.modelSelection.model);
  const [modelSlug, setModelSlug] = useState<string>(
    initialController.kind === "provider"
      ? initialModelMissing
        ? ""
        : initialController.modelSelection.model
      : (activeEntry?.models[0]?.slug ?? ""),
  );
  const effectiveModelSlug =
    activeEntry?.models.some((model) => model.slug === modelSlug) === true
      ? modelSlug
      : modelSlug === ""
        ? ""
        : (activeEntry?.models[0]?.slug ?? "");

  const initialAgentExists =
    initialController.kind === "agent" &&
    delegatableAgents.some((agent) => agent.id === initialController.nodeId);
  const [agentNodeId, setAgentNodeId] = useState<string>(
    initialController.kind === "agent"
      ? initialAgentExists
        ? initialController.nodeId
        : ""
      : (delegatableAgents[0]?.id ?? ""),
  );

  const previousFocusRef = useRef<HTMLElement | null>(
    typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null,
  );
  // Trap Tab focus inside modal and restore previous focus on close.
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

  const selectedAgent = delegatableAgents.find((agent) => agent.id === agentNodeId) ?? null;
  const controllerValid =
    controllerKind === "lead" ||
    controllerKind === "user" ||
    (controllerKind === "provider" && activeEntry !== null && effectiveModelSlug.length > 0) ||
    (controllerKind === "agent" && selectedAgent !== null);

  const buildController = (): SubsectionController | null => {
    if (controllerKind === "lead") return { kind: "lead" };
    if (controllerKind === "user") return { kind: "user" };
    if (controllerKind === "provider" && activeEntry && effectiveModelSlug) {
      const modelSelection: ModelSelection = {
        instanceId: activeEntry.instanceId,
        model: effectiveModelSlug,
      };
      return { kind: "provider", modelSelection };
    }
    if (controllerKind === "agent" && selectedAgent) {
      return { kind: "agent", nodeId: selectedAgent.id, label: selectedAgent.role };
    }
    return null;
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    const controller = buildController();
    if (!clean || controller === null) return;
    props.onSave(clean, controller);
    props.onClose();
  };

  const controllerKindOptions =
    delegatableAgents.length > 0 || initialController.kind === "agent"
      ? (["lead", "user", "provider", "agent"] as const)
      : (["lead", "user", "provider"] as const);

  const labelForKind = (kind: SubsectionController["kind"]) => {
    switch (kind) {
      case "lead":
        return gt`lead`;
      case "user":
        return gt`you`;
      case "provider":
        return gt`provider`;
      case "agent":
        return gt`agent`;
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? gt`Edit subsection` : gt`New subsection`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-term-bg/80 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <form
        ref={dialogRef}
        onSubmit={handleSubmit}
        className="w-full max-w-md border border-term-border bg-term-bg font-mono text-xs text-term-ink"
      >
        <div className="flex items-center justify-between border-b border-term-border px-3 py-2 text-2xs text-term-muted">
          <span>{isEdit ? props.mode.subsection.name : gt`new subsection`}</span>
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
          {/* Subsection name */}
          <input
            type="text"
            autoFocus
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder={gt`subsection name…`}
            aria-label={gt`Subsection name`}
            className="w-full border border-term-border bg-term-bg px-2.5 py-1.5 text-xs text-term-ink placeholder:text-term-dim focus:border-term-ink focus:outline-none"
          />

          {/* Controller mode */}
          <div className="space-y-2">
            <div className="text-3xs text-term-dim">
              <T>in control</T>
            </div>
            <div className="flex flex-wrap gap-2">
              {controllerKindOptions.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setControllerKind(kind)}
                  className={cn(
                    "border px-2 py-1 text-2xs transition-colors",
                    controllerKind === kind
                      ? "border-term-ink text-term-ink"
                      : "border-term-border text-term-dim hover:border-term-muted hover:text-term-muted",
                  )}
                >
                  {labelForKind(kind)}
                </button>
              ))}
            </div>

            {controllerKind === "provider" ? (
              selectableEntries.length === 0 ? (
                <div className="text-2xs text-term-rose">
                  <T>No enabled providers available.</T>
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  {activeEntry === null ? (
                    <div className="text-2xs text-term-rose">
                      <T>Previous controller provider is unavailable. Pick a provider.</T>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-1.5">
                    {selectableEntries.map((entry) => (
                      <button
                        key={entry.instanceId}
                        type="button"
                        onClick={() => {
                          setProviderInstanceId(entry.instanceId);
                          setModelSlug(entry.models[0]?.slug ?? "");
                        }}
                        className={cn(
                          "border px-2 py-0.5 text-3xs transition-colors",
                          activeEntry?.instanceId === entry.instanceId
                            ? "border-term-ink text-term-ink"
                            : "border-term-border text-term-dim hover:text-term-muted",
                        )}
                      >
                        {entry.displayName}
                      </button>
                    ))}
                  </div>
                  {activeEntry ? (
                    <select
                      aria-label={gt`Controller model`}
                      value={effectiveModelSlug}
                      onChange={(event) => setModelSlug(event.currentTarget.value)}
                      className="w-full border border-term-border bg-term-bg px-2 py-1 text-2xs text-term-ink focus:border-term-ink focus:outline-none"
                    >
                      {effectiveModelSlug === "" ? (
                        <option value="">{gt`Select model…`}</option>
                      ) : null}
                      {activeEntry.models.map((model) => (
                        <option key={model.slug} value={model.slug}>
                          {model.name}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
              )
            ) : null}

            {controllerKind === "agent" ? (
              delegatableAgents.length === 0 ? (
                <div className="text-2xs text-term-rose">
                  <T>No delegatable agents are available. Choose another controller.</T>
                </div>
              ) : (
                <div className="space-y-1.5 pt-1">
                  {selectedAgent === null ? (
                    <div className="text-2xs text-term-rose">
                      <T>Previous controller agent is unavailable. Choose a replacement.</T>
                    </div>
                  ) : null}
                  <select
                    aria-label={gt`Controller agent`}
                    value={agentNodeId}
                    onChange={(event) => setAgentNodeId(event.currentTarget.value)}
                    className="w-full border border-term-border bg-term-bg px-2 py-1 text-2xs text-term-ink focus:border-term-ink focus:outline-none"
                  >
                    {selectedAgent === null ? (
                      <option value="">{gt`Select controlling agent…`}</option>
                    ) : null}
                    {delegatableAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {`${agent.role.toLowerCase()}: ${agent.title.slice(0, 48)}`}
                      </option>
                    ))}
                  </select>
                </div>
              )
            ) : null}
          </div>

          <div className="flex items-center justify-between border-t border-term-border pt-2.5 text-2xs">
            <div className="flex items-center gap-3">
              {isEdit && props.onAttachAgent && props.canOperate ? (
                <button
                  type="button"
                  disabled={!name.trim() || !controllerValid}
                  onClick={() => {
                    const clean = name.trim();
                    const controller = buildController();
                    if (!clean || controller === null) return;
                    props.onSave(clean, controller);
                    props.onClose();
                    props.onAttachAgent?.({ name: clean, controller });
                  }}
                  className="text-term-muted hover:text-term-ink disabled:text-term-dim"
                >
                  <T>+ agent</T>
                </button>
              ) : null}
              {isEdit && props.onDelete ? (
                <button
                  type="button"
                  onClick={() => {
                    props.onDelete?.();
                    props.onClose();
                  }}
                  className="text-term-dim hover:text-term-rose"
                >
                  <T>remove</T>
                </button>
              ) : null}
            </div>
            <button
              type="submit"
              disabled={!name.trim() || !controllerValid}
              className="text-term-ink hover:underline disabled:text-term-dim"
            >
              {isEdit ? <T>save ↵</T> : <T>add ↵</T>}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
