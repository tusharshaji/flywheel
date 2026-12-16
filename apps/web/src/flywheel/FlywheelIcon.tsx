import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";

const SPIN_STYLE = { animationDuration: "3s" };

/** Monochrome spoked flywheel; inherits the surrounding text color. */
export function FlywheelIcon({
  className,
  spinning = false,
}: {
  readonly className?: string;
  readonly spinning?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      ref={spinning ? observeVisibleAnimation : undefined}
      style={spinning ? SPIN_STYLE : undefined}
      className={cn("size-4 shrink-0", spinning && "motion-safe:visible-animate-spin", className)}
    >
      <circle cx="12" cy="12" r="10.2" strokeWidth="2.8" />
      <path
        strokeWidth="2"
        strokeLinecap="round"
        d="M12 2.5v7M12 14.5v7M3.77 7.25l6.07 3.5M14.16 13.25l6.07 3.5M3.77 16.75l6.07-3.5M14.16 10.75l6.07-3.5"
      />
      <circle cx="12" cy="12" r="2.55" strokeWidth="2.05" />
    </svg>
  );
}
