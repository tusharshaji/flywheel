import { createFileRoute } from "@tanstack/react-router";

import { FlywheelWidget } from "../flywheel/widget/FlywheelWidget";

export const Route = createFileRoute("/flywheel-widget")({
  component: FlywheelWidget,
});
