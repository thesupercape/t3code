import type { SectionNeedsRefresh, SectionNeedsView } from "@t3tools/contracts";

export interface SectionNeedsEntry {
  readonly view: SectionNeedsView | null;
  readonly loading: boolean;
  /** The last request never reached the server; the view is whatever was shown before. */
  readonly unreachable: boolean;
  /** When the last answer arrived, so an older list can show its date. */
  readonly receivedAt: number;
}

const EMPTY: SectionNeedsEntry = { view: null, loading: false, unreachable: false, receivedAt: 0 };
const entries = new Map<string, SectionNeedsEntry>();
const listeners = new Set<() => void>();
const inFlight = new Set<string>();

export const sectionNeedsKey = (environmentId: string, projectId: string, sectionId: string) =>
  `${environmentId}:${projectId}:${sectionId}`;

export const subscribeSectionNeeds = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const readSectionNeeds = (key: string | null): SectionNeedsEntry =>
  (key === null ? undefined : entries.get(key)) ?? EMPTY;

function write(key: string, entry: SectionNeedsEntry) {
  entries.set(key, entry);
  for (const listener of listeners) listener();
}

/**
 * Asks the server for a section's list and keeps the answer for every chat in that section.
 * The server owns the cache and decides whether the model runs again for this kind of refresh.
 */
export async function loadSectionNeeds(
  key: string,
  refresh: SectionNeedsRefresh,
  request: (refresh: SectionNeedsRefresh) => Promise<SectionNeedsView | null>,
): Promise<void> {
  if (inFlight.has(key)) return;
  inFlight.add(key);
  const before = readSectionNeeds(key);
  write(key, { ...before, loading: true });
  try {
    const view = await request(refresh);
    write(key, {
      view: view ?? before.view,
      loading: false,
      unreachable: view === null,
      receivedAt: Date.now(),
    });
  } finally {
    inFlight.delete(key);
  }
}

export function resetSectionNeedsForTests() {
  entries.clear();
  inFlight.clear();
}
