import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";

import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { releaseComposerDraftUploads } from "../../lib/composerDraftUploads";
import { readThreadShells, useQuietThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  resolveActiveSideQuest,
  selectOrlaSideQuests,
  sideQuestHasStarted,
} from "./orlaSideQuests.logic";
import { readOrlaSideQuestView, setOrlaSideQuestOpen } from "./orlaSideQuestStore";

/** Orla's open side quests in `environmentId`, the latest first. */
export function useOrlaSideQuests(environmentId: EnvironmentId) {
  return selectOrlaSideQuests(useQuietThreadShells(), environmentId);
}

/** Side quests are side chats, so they need a server that has those and the right to run them. */
export function useOrlaSideQuestsOffered(environmentId: EnvironmentId) {
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return canOperate && serverConfig?.environment.capabilities.sideChats === true;
}

/**
 * Leaving a side quest she never used deletes it, so opening the drawer and closing it again
 * leaves no empty thread behind. One with a typed draft or an attachment stays for her return.
 */
export function useOrlaSideQuestExit(environmentId: EnvironmentId) {
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const discardIfUnused = (threadId: ThreadId, options?: { readonly evenWithDraft?: boolean }) => {
    const threadRef = scopeThreadRef(environmentId, threadId);
    const quest = readThreadShells().find(
      (shell) => shell.environmentId === environmentId && shell.id === threadId,
    );
    const drafts = useComposerDraftStore.getState();
    if (
      quest === undefined ||
      sideQuestHasStarted(quest) ||
      (options?.evenWithDraft !== true &&
        composerDraftHasUserContent(drafts.getComposerDraft(threadRef)))
    ) {
      return false;
    }
    // The server checks again, so a message that lands first keeps its side quest.
    void deleteThread({ environmentId, input: { threadId, onlyIfUnused: true } });
    releaseComposerDraftUploads(threadRef);
    drafts.clearDraftThread(threadRef);
    return true;
  };
  return {
    discardIfUnused,
    close: () => {
      const view = readOrlaSideQuestView(environmentId);
      if (!view.open) return;
      const active = resolveActiveSideQuest(
        selectOrlaSideQuests(readThreadShells(), environmentId),
        view.activeThreadId,
      );
      setOrlaSideQuestOpen(environmentId, false);
      if (active !== null) discardIfUnused(active.id);
    },
  };
}
