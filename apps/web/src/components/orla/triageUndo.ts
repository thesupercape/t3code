/* oxlint-disable t3code/no-untranslated-copy -- Christine's private triage controls */
import { isEditableFocused } from "../../lib/editableFocus";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { bottomToastManager } from "../ui/toast";

type Check = { restore: () => boolean; dismiss: () => void };

function makeHistory(view: Window) {
  const stack: Check[] = [];
  function undo(check: Check) {
    const index = stack.indexOf(check);
    if (index < 0) return false;
    stack.splice(index, 1);
    if (!stack.length) view.removeEventListener("keydown", onKey);
    check.dismiss();
    return check.restore();
  }
  function onKey(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey ||
      !(event.metaKey || event.ctrlKey) ||
      event.key.toLowerCase() !== "z"
    )
      return;
    const target = event.composedPath()[0] ?? event.target;
    if (
      isEditableFocused(target) &&
      !(isElementOfAnyWindow(target) && target.matches('input[type="checkbox"]'))
    )
      return;
    for (let i = stack.length - 1; i >= 0; i--) {
      const check = stack[i]!;
      if (undo(check)) {
        event.preventDefault();
        return;
      }
    }
  }
  return { stack, undo, onKey };
}

const histories = new WeakMap<Window, ReturnType<typeof makeHistory>>();

export function useTriageUndo() {
  const view = useOwnerWindow();
  return (title: string, restore: () => boolean) => {
    const history = histories.get(view) ?? makeHistory(view);
    histories.set(view, history);
    const { stack, undo, onKey } = history;
    view.addEventListener("keydown", onKey);
    let dismissed = false;
    const check: Check = {
      restore,
      dismiss() {
        if (dismissed) return;
        dismissed = true;
        view.clearTimeout(timer);
        bottomToastManager.close(id);
      },
    };
    // Keep the latest action visible and older actions available to keyboard undo.
    stack.at(-1)?.dismiss();
    const id = bottomToastManager.add({
      type: "success",
      title,
      timeout: 0,
      data: { hideCopyButton: true },
      actionProps: { children: "Undo", onClick: () => undo(check) },
    });
    const timer = view.setTimeout(check.dismiss, 10_000);
    stack.push(check);
    if (stack.length > 50) stack.shift()?.dismiss();
  };
}
