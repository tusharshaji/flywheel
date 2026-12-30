import { createFileRoute } from "@tanstack/react-router";

import {
  FlywheelTerminalPage,
  type FlywheelTerminalSearch,
} from "../flywheel/terminal/FlywheelTerminalPage";

const stringParam = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

export const Route = createFileRoute("/_chat/flywheel-terminal")({
  validateSearch: (raw: Record<string, unknown>): FlywheelTerminalSearch => ({
    env: stringParam(raw.env),
    thread: stringParam(raw.thread),
  }),
  component: FlywheelTerminalPage,
});
