import type { ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

export const useSectionLinkStore = create<{
  target:
    | (ScopedProjectRef & {
        sectionId: string;
        threadId?: ThreadId;
        parentSectionId?: string | undefined;
      })
    | null;
}>(() => ({ target: null }));
