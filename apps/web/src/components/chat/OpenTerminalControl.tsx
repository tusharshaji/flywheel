import {
  AuthOrchestrationOperateScope,
  TerminalShell,
  type EnvironmentId,
  type TerminalWindowPlacement,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, SquareTerminalIcon } from "lucide-react";
import { useRef } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRemoteOpenState } from "../../remoteOpen";
import { announce } from "~/lib/announce";
import { shellEnvironment } from "~/state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";

const PREFERRED_SHELL_KEY = "flywheel:terminal-shell";
const MIN_TERMINAL_WIDTH = 640;
// Measured from Windows Terminal's default font, in CSS pixels, plus its tab bar and borders.
const CELL_WIDTH = 9.6;
const CELL_HEIGHT = 18;
const CHROME_WIDTH = 38;
const CHROME_HEIGHT = 83;

/** Beside this window when the screen has room, otherwise over its right half. */
function placeBesideWindow(): TerminalWindowPlacement {
  const screen = window.screen as Screen & { availLeft?: number };
  const screenLeft = screen.availLeft ?? 0;
  const screenRight = screenLeft + screen.availWidth;
  const windowLeft = window.screenX;
  const windowRight = windowLeft + window.outerWidth;
  const roomRight = screenRight - windowRight;
  const roomLeft = windowLeft - screenLeft;
  const width =
    roomRight >= MIN_TERMINAL_WIDTH
      ? roomRight
      : roomLeft >= MIN_TERMINAL_WIDTH
        ? roomLeft
        : Math.max(MIN_TERMINAL_WIDTH, Math.round(window.outerWidth / 2));
  const x =
    roomRight >= MIN_TERMINAL_WIDTH
      ? windowRight
      : roomLeft >= MIN_TERMINAL_WIDTH
        ? screenLeft
        : windowRight - width;
  // The terminal positions in physical pixels; the browser reports CSS pixels.
  const scale = window.devicePixelRatio || 1;
  return {
    x: Math.round(x * scale),
    y: Math.round(window.screenY * scale),
    columns: Math.max(40, Math.floor((width - CHROME_WIDTH) / CELL_WIDTH)),
    rows: Math.max(10, Math.floor((window.outerHeight - CHROME_HEIGHT) / CELL_HEIGHT)),
  };
}

export function OpenTerminalControl({
  environmentId,
  cwd,
}: {
  environmentId: EnvironmentId;
  cwd: string;
}) {
  const gt = useGT();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, "open terminal");
  const remote = useRemoteOpenState(environmentId);
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [preferredShell, setPreferredShell] = useLocalStorage(
    PREFERRED_SHELL_KEY,
    "powershell",
    TerminalShell,
  );
  // A terminal opens on the server's desktop, so only offer it when that is this computer.
  if (remote.mode !== "local-exec" || !canOperateHost) return null;

  const isWindows = navigator.platform.startsWith("Win");
  const shellLabels: Record<TerminalShell, string> = {
    powershell: gt`PowerShell`,
    cmd: gt`Command Prompt`,
  };

  const openTerminal = async (shell: TerminalShell) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (isWindows) setPreferredShell(shell);
    const result = await openInEditor({
      environmentId,
      input: {
        cwd,
        editor: "terminal",
        ...(isWindows ? { shell } : {}),
        window: placeBesideWindow(),
      },
    });
    if (result._tag === "Success") {
      announce(gt`Opened a terminal`);
      return;
    }
    toastManager.add({ type: "error", title: gt`Could not open a terminal` });
  };

  const primary = (
    <ThreadDetailsControl
      size="sm"
      variant="ghost"
      part={isWindows ? "primary" : "row"}
      onClick={() => void openTerminal(preferredShell)}
    >
      <SquareTerminalIcon aria-hidden="true" className={THREAD_DETAILS_PANEL_ICON_CLASS} />
      <span className={`min-w-0 truncate ${THREAD_DETAILS_PANEL_LABEL_CLASS}`}>
        {isWindows ? gt`Open ${{ shell: shellLabels[preferredShell] }}` : gt`Open terminal`}
      </span>
    </ThreadDetailsControl>
  );
  if (!isWindows) return primary;

  return (
    <div
      ref={anchorRef}
      role="group"
      aria-label={gt`Open terminal`}
      className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}
    >
      {primary}
      <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
      <Menu>
        <MenuTrigger
          render={
            <ThreadDetailsControl
              aria-label={gt`Choose terminal shell`}
              size="sm"
              variant="ghost"
              part="secondary"
            />
          }
        >
          <ChevronDownIcon aria-hidden="true" className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
        </MenuTrigger>
        <MenuPopup align="end" anchor={anchorRef} className="w-(--anchor-width)">
          {TerminalShell.literals.map((shell) => (
            <MenuItem key={shell} onClick={() => void openTerminal(shell)}>
              <SquareTerminalIcon aria-hidden="true" />
              <MenuItemLabel>{shellLabels[shell]}</MenuItemLabel>
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </div>
  );
}
