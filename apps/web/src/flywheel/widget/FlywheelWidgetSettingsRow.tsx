import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { SettingsRow } from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { Switch } from "../../components/ui/switch";

/** Desktop only: the floating wheel lives in its own always-on-top window. */
export function FlywheelWidgetSettingsRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const bridge = window.desktopBridge?.flywheelWidget;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop setting, which the wheel and tray can also change
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    const read = () =>
      void bridge.getEnabled().then((value) => {
        if (!cancelled) setEnabled(value);
      });
    read();
    window.addEventListener("focus", read);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", read);
    };
  }, [bridge]);
  if (!bridge) return null;

  return (
    <SettingsRow
      {...setting("flywheel-widget")}
      control={
        <Switch
          checked={enabled ?? true}
          disabled={enabled === null}
          onCheckedChange={(checked) => {
            setEnabled(checked);
            void bridge.setEnabled(checked);
          }}
          aria-label={gt`Floating Flywheel widget`}
        />
      }
    />
  );
}
