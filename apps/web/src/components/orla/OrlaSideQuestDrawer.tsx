/* oxlint-disable t3code/no-untranslated-copy -- Orla's internal English side quests for Christine */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { RuntimeMode, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, CompassIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { isEditableFocused } from "../../lib/editableFocus";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import type { ThreadSurface } from "../../rightPanelStore";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../chat/composerFocusRedirect";
import SideThreadPane from "../chat/SideThreadPane";
import { useSideChat } from "../chat/useSideChat";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  ORLA_SIDE_QUEST_TITLE,
  resolveActiveSideQuest,
  sideQuestAfterFinishing,
  sideQuestHasStarted,
  sideQuestIsWorking,
  sideQuestLabel,
} from "./orlaSideQuests.logic";
import {
  setOrlaSideQuestOpen,
  selectOrlaSideQuest,
  useOrlaSideQuestView,
} from "./orlaSideQuestStore";
import {
  useOrlaSideQuestExit,
  useOrlaSideQuests,
  useOrlaSideQuestsOffered,
} from "./useOrlaSideQuests";

interface OrlaSideQuestDrawerProps {
  /** Orla's own thread, which the drawer sits over and never navigates away from. */
  readonly parentRef: ScopedThreadRef;
  readonly parentPanel: SideChatParentPanel;
  readonly runtimeMode: RuntimeMode;
}

const NEW_SIDE_QUEST = "New side quest";
const COMPOSER_SELECTOR = '[data-workspace-area="composer"] [contenteditable="true"]';

/**
 * Orla's side quests: a quick chat in a drawer laid over her main chat. It is an overlay, not a
 * panel beside the chat, so the timeline underneath keeps its width, its mount and its scroll
 * position while she opens, types in, switches or closes a side quest.
 */
export function OrlaSideQuestDrawer(props: OrlaSideQuestDrawerProps) {
  const environmentId = props.parentRef.environmentId;
  const offered = useOrlaSideQuestsOffered(environmentId);
  const view = useOrlaSideQuestView(environmentId);
  if (!offered || !view.open) return null;
  return <OpenSideQuestDrawer {...props} activeThreadId={view.activeThreadId} />;
}

function OpenSideQuestDrawer({
  parentRef,
  parentPanel,
  runtimeMode,
  activeThreadId,
}: OrlaSideQuestDrawerProps & { readonly activeThreadId: ThreadId | null }) {
  const environmentId = parentRef.environmentId;
  const view = useOwnerWindow();
  const quests = useOrlaSideQuests(environmentId);
  const active = resolveActiveSideQuest(quests, activeThreadId);
  const activeId = active?.id ?? null;
  const { close, discardIfUnused } = useOrlaSideQuestExit(environmentId);
  const { archiveThread } = useThreadActions();
  const drawerRef = useRef<HTMLElement>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const startFailure = useRef<string | null>(null);
  const sideChat = useSideChat({
    threadRef: parentRef,
    title: ORLA_SIDE_QUEST_TITLE,
    // A side quest answers with Orla's own model, which the fork hands it.
    readSettings: () => ({ runtimeMode, modelSelection: undefined }),
    onError: (message) => {
      startFailure.current = message;
    },
    show: (_parent, threadId) => selectOrlaSideQuest(environmentId, threadId),
  });

  const focusComposer = () =>
    drawerRef.current
      ?.querySelector<HTMLElement>(COMPOSER_SELECTOR)
      ?.focus({ preventScroll: true });

  const startNew = useStableCallback(async () => {
    // A side quest she has not used yet is already the new one.
    const unused = quests.find((quest) => !sideQuestHasStarted(quest));
    if (unused) {
      selectOrlaSideQuest(environmentId, unused.id);
      focusComposer();
      return;
    }
    if (starting) return;
    const first = quests.length === 0;
    startFailure.current = null;
    setStartError(null);
    setStarting(true);
    const started = await sideChat.open();
    setStarting(false);
    if (started) return;
    const message = startFailure.current ?? "Could not start a side quest.";
    // With nothing to show, the drawer itself says so; otherwise her open side quest stays put.
    if (first) setStartError(message);
    else toastManager.add({ type: "error", title: message });
  });

  // Finishing the last side quest empties the list on its way to closing the drawer.
  const needsFirst = quests.length === 0 && !starting && !finishing && startError === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An open drawer with no side quest starts one, so its composer is ready without another click.
  useEffect(() => {
    if (needsFirst) void startNew();
  }, [needsFirst, startNew]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Puts the caret in the side quest's composer once its editor has mounted.
  useEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer || activeId === null) return;
    const focus = () => {
      const composer = drawer.querySelector<HTMLElement>(COMPOSER_SELECTOR);
      if (!composer) return false;
      composer.focus({ preventScroll: true });
      return true;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(drawer, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [activeId]);

  const closeDrawer = useStableCallback(() => {
    close();
    // Back to the button she opened it with, without scrolling anything into view.
    view.document
      .querySelector<HTMLElement>("[data-orla-side-quest-button]")
      ?.focus({ preventScroll: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens on the window so Escape closes the drawer after the side quest's own Escape handlers.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        // An open menu, dialog or popover takes its own Escape first.
        view.document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      const inDrawer = target !== null && drawerRef.current?.contains(target) === true;
      // The composer's editor marks every Escape as handled. One it really used (a command menu,
      // a suggestion, dictation, stopping a run) is stopped before it gets here.
      const fromSideQuestEditor = inDrawer && target.closest(".ProseMirror") !== null;
      if (event.defaultPrevented && !fromSideQuestEditor) return;
      // Escape while she types to Orla herself is not about the drawer.
      if (!inDrawer && isEditableFocused(target)) return;
      event.preventDefault();
      closeDrawer();
    };
    view.addEventListener("keydown", onKeyDown);
    return () => view.removeEventListener("keydown", onKeyDown);
  }, [closeDrawer, view]);

  const select = (threadId: ThreadId) => {
    if (activeId !== null && activeId !== threadId) discardIfUnused(activeId);
    selectOrlaSideQuest(environmentId, threadId);
  };

  const finish = async () => {
    if (active === null || finishing) return;
    const next = sideQuestAfterFinishing(quests, active.id);
    const moveOn = () => {
      if (next) {
        selectOrlaSideQuest(environmentId, next.id);
        return;
      }
      setOrlaSideQuestOpen(environmentId, false);
      view.document
        .querySelector<HTMLElement>("[data-orla-side-quest-button]")
        ?.focus({ preventScroll: true });
    };
    if (!sideQuestHasStarted(active)) {
      discardIfUnused(active.id, { evenWithDraft: true });
      moveOn();
      return;
    }
    setFinishing(true);
    // Archiving keeps the conversation, takes it off every list, and offers Undo.
    const result = await archiveThread(scopeThreadRef(environmentId, active.id));
    if (result._tag === "Success") moveOn();
    else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not finish this side quest",
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
    // After moving on, so an emptied list never reads as an invitation to start another.
    setFinishing(false);
  };

  const activeLabel =
    active === null
      ? ORLA_SIDE_QUEST_TITLE
      : sideQuestHasStarted(active)
        ? sideQuestLabel(active)
        : NEW_SIDE_QUEST;
  const canFinish = active !== null && !finishing && threadRuntimeCanArchive(active.runtime);
  const surface: ThreadSurface | null =
    active === null ? null : { id: `thread:${active.id}`, kind: "thread", threadId: active.id };

  return (
    <aside
      ref={drawerRef}
      aria-label="Side Quest"
      data-orla-side-quest-drawer=""
      data-thread-find-ignore
      className="absolute inset-y-0 right-0 z-40 flex w-full flex-col border-l border-orla/30 bg-background shadow-2xl motion-safe:transition-[translate,opacity] motion-safe:duration-200 motion-safe:ease-out sm:w-[min(30rem,calc(100%-3rem))] starting:translate-x-6 starting:opacity-0"
    >
      <header className="flex h-10 shrink-0 items-center gap-1 border-b border-orla/20 bg-orla/[0.07] pr-1.5 pl-3 dark:bg-orla/[0.12]">
        <CompassIcon className="size-4 shrink-0 text-orla-ink dark:text-orla-glow" aria-hidden />
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label={`Side quests. Showing: ${activeLabel}`}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-left text-sm font-semibold text-foreground hover:bg-orla/12 focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset"
              />
            }
          >
            <span className="min-w-0 truncate" dir="auto" data-orla-side-quest-title="">
              {activeLabel}
            </span>
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          </MenuTrigger>
          <MenuPopup align="start" className="max-w-80">
            {quests.length > 0 ? (
              <>
                <MenuRadioGroup value={activeId ?? ""}>
                  {quests.map((quest) => (
                    <MenuRadioItem
                      key={quest.id}
                      value={quest.id}
                      closeOnClick
                      onClick={() => select(quest.id)}
                    >
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate" dir="auto">
                          {sideQuestHasStarted(quest) ? sideQuestLabel(quest) : NEW_SIDE_QUEST}
                        </span>
                        {quest.hasPendingApprovals || quest.hasPendingUserInput ? (
                          <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                        ) : sideQuestIsWorking(quest) ? (
                          <span
                            className="size-1.5 shrink-0 rounded-full bg-orla motion-safe:animate-pulse"
                            aria-hidden
                          />
                        ) : null}
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                <MenuSeparator />
              </>
            ) : null}
            <MenuItem closeOnClick onClick={() => void startNew()}>
              <PlusIcon aria-hidden />
              {NEW_SIDE_QUEST}
            </MenuItem>
          </MenuPopup>
        </Menu>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={NEW_SIDE_QUEST}
          title={NEW_SIDE_QUEST}
          disabled={starting}
          onClick={() => void startNew()}
        >
          {starting ? <Spinner size="xs" /> : <PlusIcon aria-hidden />}
        </Button>
        <Button
          variant="reading-bookmark"
          size="xs"
          disabled={!canFinish}
          title={
            active !== null && !threadRuntimeCanArchive(active.runtime)
              ? "Available when the reply finishes."
              : "Finish this side quest and put it away."
          }
          onClick={() => void finish()}
        >
          {finishing ? <Spinner size="xs" /> : <CheckIcon aria-hidden />}
          Done
        </Button>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label="Close side quest"
          title="Close (Esc)"
          onClick={closeDrawer}
        >
          <XIcon aria-hidden />
        </Button>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {surface !== null ? (
          <SideThreadPane
            key={surface.id}
            hideHeader
            parentRef={parentRef}
            surface={surface}
            parentPanel={parentPanel}
            onClose={closeDrawer}
          />
        ) : startError !== null ? (
          <div className="flex flex-col items-start gap-2 p-4 text-sm" role="alert">
            <p className="text-foreground">{startError}</p>
            <Button variant="outline" size="xs" onClick={() => setStartError(null)}>
              Try again
            </Button>
          </div>
        ) : (
          <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground" role="status">
            <Spinner size="xs" />
            Getting a side quest ready…
          </p>
        )}
      </div>
    </aside>
  );
}
