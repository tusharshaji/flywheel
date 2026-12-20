import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";

export const RESERVE_PERCENT_LIMITS = { reserve: 90, spend: 100 } as const;

/** The fill trails the thumb's center, which travels half a thumb in from each end. */
export function sliderFillStyle(value: number, max: number) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;
}

/** A percent setting: label and value on one line, a slim range below. */
export function ReserveSlider(props: {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  /** Replaces the percent readout, such as "Off" for 0. */
  readonly valueLabel?: string;
  /** For a settings row, whose title already names the setting. */
  readonly hideLabel?: boolean;
  readonly className?: string;
  readonly onChange: (value: number) => void;
}) {
  const shown = props.valueLabel ?? `${props.value}%`;
  return (
    <label className={cn("grid gap-0.5 text-xs", props.className)}>
      <span className="flex items-center justify-between gap-2">
        <span className={props.hideLabel ? "sr-only" : "text-muted-foreground"}>{props.label}</span>
        <span className="ms-auto text-foreground tabular-nums">{shown}</span>
      </span>
      <input
        type="range"
        min={0}
        max={props.max}
        step={5}
        value={props.value}
        aria-label={props.label}
        aria-valuetext={shown}
        className="settings-slider w-full"
        style={sliderFillStyle(props.value, props.max)}
        onChange={(event) => props.onChange(Number(event.currentTarget.value))}
      />
    </label>
  );
}
