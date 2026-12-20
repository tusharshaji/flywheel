import { RegistryProvider } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type FlywheelSession,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { FlywheelWidget, widgetSessionsAtom } from "./FlywheelWidget";

it("keeps working visible with an alert and separates context menu, drag and click", async () => {
  const placement = Promise.withResolvers<{
    horizontal: "right";
    vertical: "bottom";
    offsetX: number;
    offsetY: number;
  }>();
  const bridge = {
    place: vi.fn(() => placement.promise),
    setExpanded: vi.fn(async () => {}),
    beginDrag: vi.fn(async () => {}),
    endDrag: vi.fn().mockResolvedValueOnce("landed").mockResolvedValue("click"),
    showContextMenu: vi.fn(async () => {}),
    onCompleted: vi.fn(),
    onPauseAll: vi.fn(),
    onPlacementChanged: vi.fn(),
  };
  using _bridge = stubGlobal("desktopBridge", { flywheelWidget: bridge });
  const lead = { instanceId: ProviderInstanceId.make("test"), model: "Replay" };
  const sessions = (["running", "awaitingApproval"] as const).map(
    (status, index): FlywheelSession => ({
      status,
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make(String(index)),
      threadKey: "local:" + index,
      events: [],
      startedAt: index,
      deadlineAt: null,
      lead,
      originalLead: lead,
      iteration: 1,
      maxIterations: 0,
      objective: "Task " + index,
      profile: "auto",
      statusDetail: null,
      pendingSwitch: null,
      lowEffort: false,
      handledMessageIds: [],
      decisions: [],
      panelOpen: true,
    }),
  );
  await using screen = await render(
    <RegistryProvider
      initialValues={[Atom.initialValue(widgetSessionsAtom, { sessions, loaded: true })]}
    >
      <FlywheelWidget />
    </RegistryProvider>,
    { router: false },
  );
  const wheel = screen.getByRole("button", { name: "Flywheel", exact: true });
  await expect.element(wheel).toHaveAccessibleDescription("Needs approval, Working");
  const button = wheel.element();
  expect(button.querySelector("svg")?.classList.contains("motion-safe:visible-animate-spin")).toBe(
    true,
  );
  expect(button.querySelector("[data-wheel-pill]")?.classList.contains("ring-warning/75")).toBe(
    true,
  );
  expect(
    button
      .querySelector("[data-wheel-pill] span")
      ?.classList.contains("motion-safe:visible-animate-pulse"),
  ).toBe(true);
  expect(button.getBoundingClientRect().width).toBe(64);
  await wheel.click({ button: "right" });
  expect(bridge.showContextMenu).toHaveBeenCalledOnce();
  expect(bridge.beginDrag).not.toHaveBeenCalled();
  await wheel.click();
  expect(bridge.endDrag).toHaveBeenCalledOnce();
  expect(bridge.place).not.toHaveBeenCalled();
  await wheel.click();
  await wheel.click();
  expect(bridge.beginDrag).toHaveBeenCalledTimes(2);
  expect(bridge.place).toHaveBeenCalledOnce();
  placement.resolve({ horizontal: "right", vertical: "bottom", offsetX: 0, offsetY: 0 });
  await expect.element(screen.getByText("Task 0")).toBeVisible();
  expect(bridge.setExpanded).toHaveBeenCalledWith(true);
  await userEvent.keyboard("{Escape}");
  await expect.element(wheel).toHaveAttribute("aria-expanded", "false");
  expect(bridge.setExpanded).toHaveBeenLastCalledWith(false);
});
