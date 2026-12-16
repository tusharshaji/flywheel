import { cn } from "~/lib/utils";

/** Monochrome spoked flywheel; inherits the surrounding text color. */
export function FlywheelIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      className={cn("size-4 shrink-0", className)}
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
