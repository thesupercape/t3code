import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

interface OrlaSideQuestView {
  /** Whether the drawer is over Orla's chat. */
  readonly open: boolean;
  /** The side quest she last picked; the drawer falls back to the latest when it is gone. */
  readonly activeThreadId: ThreadId | null;
}

const CLOSED: OrlaSideQuestView = { open: false, activeThreadId: null };

/**
 * Where the Side Quest drawer stands, per environment. Kept out of the route and the right
 * panel on purpose: opening, switching and closing it never navigates or resizes Orla's chat.
 */
const useOrlaSideQuestStore = create<{
  readonly views: Readonly<Record<string, OrlaSideQuestView>>;
}>(() => ({ views: {} }));

const update = (environmentId: EnvironmentId, change: Partial<OrlaSideQuestView>) =>
  useOrlaSideQuestStore.setState((state) => ({
    views: {
      ...state.views,
      [environmentId]: { ...(state.views[environmentId] ?? CLOSED), ...change },
    },
  }));

export function useOrlaSideQuestView(environmentId: EnvironmentId): OrlaSideQuestView {
  return useOrlaSideQuestStore((state) => state.views[environmentId] ?? CLOSED);
}

export function readOrlaSideQuestView(environmentId: EnvironmentId): OrlaSideQuestView {
  return useOrlaSideQuestStore.getState().views[environmentId] ?? CLOSED;
}

export function setOrlaSideQuestOpen(environmentId: EnvironmentId, open: boolean) {
  update(environmentId, { open });
}

/**
 * Picks the side quest the drawer shows. It never opens the drawer: a side quest that finishes
 * starting after she closed it waits there for her next visit.
 */
export function selectOrlaSideQuest(environmentId: EnvironmentId, threadId: ThreadId) {
  update(environmentId, { activeThreadId: threadId });
}

export function resetOrlaSideQuestViewsForTests() {
  useOrlaSideQuestStore.setState({ views: {} });
}
