import { useRouter } from "@tanstack/react-router";
import { observeResize } from "../../lib/observeResize";
import { useState, useLayoutEffect } from "react";
import { useOwnerWindow } from "../../lib/ownerWindow";

// Keep navigation state in this window only. Never persist client filters to disk.
const positions = new WeakMap<object, Map<string, number>>();
const values = new WeakMap<object, Map<string, unknown>>();

export function useTriageValue<T>(key: string, initial: T) {
  const router = useRouter();
  const read = () => (values.get(router)?.get(key) as T | undefined) ?? initial;
  const [value, setValue] = useState<T>(read);
  const [previousKey, setPreviousKey] = useState(key);
  if (previousKey !== key) {
    setPreviousKey(key);
    setValue(read);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Snapshot committed UI choices for the return from chat.
  useLayoutEffect(() => {
    const map = values.get(router) ?? new Map();
    values.set(router, map);
    map.set(key, value);
  }, [key, value, router]);
  return [value, setValue] as const;
}

export function useTriageScroll(key: string | undefined) {
  const view = useOwnerWindow();
  const router = useRouter();
  return (content: HTMLElement | null) => {
    if (!content || !key) return;
    let parent = content.parentElement;
    while (parent && !/^(auto|scroll)$/.test(view.getComputedStyle(parent).overflowY)) {
      parent = parent.parentElement;
    }
    if (!parent) return;
    const viewport = parent;
    const map = positions.get(router) ?? new Map();
    positions.set(router, map);
    const top = map.get(key) ?? 0;
    // The first render can be a partial chat list while Connect catches up.
    let pending = top > 0;
    let disconnect: (() => void) | undefined;
    function restore() {
      viewport.scrollTop = top;
      if (Math.abs(viewport.scrollTop - top) < 1) stop();
    }
    function stop() {
      pending = false;
      disconnect?.();
    }
    if (top) {
      disconnect = observeResize(content, restore);
      viewport.addEventListener("wheel", stop);
      viewport.addEventListener("pointerdown", stop);
      viewport.addEventListener("keydown", stop);
    }
    restore();
    function remember() {
      if (!pending) map.set(key, viewport.scrollTop);
    }
    // Siblings can disappear before ref cleanup and change scrollTop via scroll anchoring.
    viewport.addEventListener("scroll", remember);
    viewport.addEventListener("click", remember, true);
    return () => {
      viewport.removeEventListener("scroll", remember);
      viewport.removeEventListener("click", remember, true);
      stop();
      viewport.removeEventListener("wheel", stop);
      viewport.removeEventListener("pointerdown", stop);
      viewport.removeEventListener("keydown", stop);
    };
  };
}
