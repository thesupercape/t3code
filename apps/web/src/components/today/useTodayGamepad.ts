import { useEffect, type RefObject } from "react";

export function useTodayGamepad(root: RefObject<HTMLDivElement | null>) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Translate standard gamepad buttons to focus and activation while Today is open.
  useEffect(() => {
    let frame = 0;
    let previous: readonly boolean[] = [];
    const read = () => {
      frame = 0;
      const pad = Array.from(navigator.getGamepads?.() ?? []).find(
        (item) => item?.mapping === "standard",
      );
      if (!pad) {
        previous = [];
        return;
      }
      const buttons = [0, 12, 13, 14, 15].map((index) => pad.buttons[index]?.pressed ?? false);
      const pressed = buttons.findIndex((down, index) => down && !previous[index]);
      previous = buttons;
      if (pressed >= 0 && document.hasFocus()) {
        const controls = Array.from(
          root.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], summary") ??
            [],
        ).filter((control) => control.getClientRects().length > 0);
        const active = controls.findIndex((control) => control === document.activeElement);
        if (pressed === 0 && active >= 0) controls[active]?.click();
        else if (active < 0) controls[0]?.focus();
        else
          controls[
            (active + (pressed === 1 || pressed === 3 ? -1 : 1) + controls.length) % controls.length
          ]?.focus();
      }
      frame = requestAnimationFrame(read);
    };
    const start = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    window.addEventListener("gamepadconnected", start);
    start();
    return () => {
      window.removeEventListener("gamepadconnected", start);
      cancelAnimationFrame(frame);
    };
  }, [root]);
}
