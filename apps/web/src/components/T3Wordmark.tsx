import type { SVGProps } from "react";

/** Flywheel's brand mark. The name stays T3Wordmark so upstream call sites merge cleanly. */
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <g stroke="currentColor">
        <circle cx="12" cy="12" r="10.2" strokeWidth="2.8" />
        <path
          strokeWidth="2"
          strokeLinecap="round"
          d="M12 2.5v7M12 14.5v7M3.77 7.25l6.07 3.5M14.16 13.25l6.07 3.5M3.77 16.75l6.07-3.5M14.16 10.75l6.07-3.5"
        />
        <circle cx="12" cy="12" r="2.55" strokeWidth="2.05" />
      </g>
    </svg>
  );
}
