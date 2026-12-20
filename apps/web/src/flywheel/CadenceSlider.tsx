import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { FLYWHEEL_CI_LEVELS, type FlywheelCiLevel } from "./flywheelModel";
import { sliderFillStyle } from "./ReserveSlider";

const LAST = FLYWHEEL_CI_LEVELS.length - 1;

export function useCadenceLabels(): Record<FlywheelCiLevel, string> {
  const gt = useGT();
  return {
    manual: gt({ context: "commit cadence" })`Manual`,
    endOfRun: gt({ context: "commit cadence" })`End of run`,
    milestones: gt({ context: "commit cadence" })`Milestones`,
    everyIteration: gt({ context: "commit cadence, short for every iteration" })`Every iter`,
  };
}

/** When the lead commits: a four-stop range with the stop names under it. */
export function CadenceSlider(props: {
  readonly value: FlywheelCiLevel;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onChange: (value: FlywheelCiLevel) => void;
}) {
  const gt = useGT();
  const labels = useCadenceLabels();
  const index = Math.max(0, FLYWHEEL_CI_LEVELS.indexOf(props.value));
  return (
    <div className={cn("grid gap-0.5", props.disabled && "opacity-64", props.className)}>
      <input
        type="range"
        min={0}
        max={LAST}
        step={1}
        value={index}
        disabled={props.disabled}
        aria-label={gt`Commit cadence`}
        aria-valuetext={labels[props.value]}
        // Three quarters wide and centered, so each stop sits over the middle of its label column.
        className="settings-slider w-3/4 justify-self-center disabled:cursor-not-allowed"
        style={sliderFillStyle(index, LAST)}
        onChange={(event) => {
          const level = FLYWHEEL_CI_LEVELS[Number(event.currentTarget.value)];
          if (level) props.onChange(level);
        }}
      />
      <div aria-hidden className="grid grid-cols-4 text-center text-xs leading-tight">
        {FLYWHEEL_CI_LEVELS.map((level) => (
          <span
            key={level}
            className={cn(
              "px-0.5",
              level === props.value ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {labels[level]}
          </span>
        ))}
      </div>
    </div>
  );
}
