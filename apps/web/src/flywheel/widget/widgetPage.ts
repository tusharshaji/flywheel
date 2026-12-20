/** The floating desktop wheel's own route; it loads in a small transparent window. */
export const FLYWHEEL_WIDGET_PATH = "/flywheel-widget";

/** Desktop loads the wheel with hash history, so the route shows in the hash from the start. */
export function isFlywheelWidgetDocument(): boolean {
  return (
    typeof window !== "undefined" &&
    window.location.hash.replace(/^#/, "").split("?")[0] === FLYWHEEL_WIDGET_PATH
  );
}
