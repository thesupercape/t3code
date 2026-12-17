import { useEffect, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";

const controlsSelector = "button:not(:disabled), a[href], summary";
const gamepadKeys = [
  [0, "Enter"],
  [1, "Escape"],
  [12, "ArrowUp"],
  [13, "ArrowDown"],
  [14, "ArrowLeft"],
  [15, "ArrowRight"],
] as const;

function moveTodayFocus(pane: HTMLElement, active: Element | null, key: string) {
  const controls = Array.from(pane.querySelectorAll<HTMLElement>(controlsSelector)).filter(
    (control) => control.getClientRects().length > 0,
  );
  const index = controls.findIndex((control) => control === active);
  const step = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
  const next = controls[index < 0 ? 0 : (index + step + controls.length) % controls.length];
  next?.focus();
  return !!next;
}

export function focusTodayWithArrows(event: ReactKeyboardEvent<HTMLDivElement>) {
  const { key, target } = event;
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown") ||
    !(target instanceof HTMLElement) ||
    !event.currentTarget.contains(target) ||
    ((key === "ArrowUp" || key === "ArrowDown") &&
      target.closest("[data-triage-keyboard-scope]") !== null) ||
    !target.matches(controlsSelector)
  ) {
    return;
  }
  if (moveTodayFocus(event.currentTarget, target, key)) event.preventDefault();
}

export function useTodayGamepad(root: RefObject<HTMLDivElement | null>) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Translate standard gamepad buttons to focus and activation while Today is open.
  useEffect(() => {
    let frame = 0;
    let previous: readonly boolean[] = [];
    let gamepadFocused: HTMLElement | undefined;
    const clearFocusMark = () => {
      gamepadFocused?.removeAttribute("data-today-gamepad-focused");
      gamepadFocused = undefined;
    };
    const markFocus = () => {
      clearFocusMark();
      if (
        document.activeElement instanceof HTMLElement &&
        root.current?.contains(document.activeElement)
      ) {
        gamepadFocused = document.activeElement;
        gamepadFocused.setAttribute("data-today-gamepad-focused", "");
      }
    };
    const activate = (key: (typeof gamepadKeys)[number][1]) => {
      const pane = root.current;
      if (!pane) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && pane.contains(active)) {
        if (key === "Enter" && active.matches(controlsSelector)) {
          if (active.getAttribute("aria-disabled") !== "true") active.click();
          return;
        }
        if (
          key !== "Enter" &&
          !active.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
          )
        ) {
          markFocus();
          return;
        }
      }
      if (key === "Escape") return;

      if (moveTodayFocus(pane, active, key)) markFocus();
    };
    const read = () => {
      frame = 0;
      const pad = Array.from(navigator.getGamepads?.() ?? []).find(
        (item) => item?.mapping === "standard",
      );
      if (!pad) {
        previous = [];
        return;
      }
      const buttons = gamepadKeys.map(([index]) => pad.buttons[index]?.pressed ?? false);
      const pressed = buttons.findIndex((down, index) => down && !previous[index]);
      previous = buttons;
      const key = gamepadKeys[pressed]?.[1];
      if (key && document.visibilityState === "visible" && document.hasFocus()) activate(key);
      frame = requestAnimationFrame(read);
    };
    const start = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    window.addEventListener("gamepadconnected", start);
    window.addEventListener("pointerdown", clearFocusMark);
    start();
    return () => {
      window.removeEventListener("gamepadconnected", start);
      window.removeEventListener("pointerdown", clearFocusMark);
      cancelAnimationFrame(frame);
      clearFocusMark();
    };
  }, [root]);
}
