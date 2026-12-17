import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createFileRoute, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useEffect } from "react";
import {
  formatOrlaRailTimestamp,
  resolveSectionChats,
} from "../components/orla/orlaClientRail.logic";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { SidebarInset, SidebarTrigger } from "../components/ui/sidebar";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { recordLocalActivityNavigation } from "../hooks/useLocalActivityNavigation";
import { useNowMinute } from "../hooks/useNowMinute";
import { revealSection, useSectionLinkStore } from "../sectionLinkStore";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import { buildThreadRouteParams } from "../threadRoutes";

export const Route = createFileRoute("/_chat/section/$sectionId")({
  validateSearch: (search): { view?: "list" } => (search.view === "list" ? { view: "list" } : {}),
  component: SectionRoute,
});

function SectionRoute() {
  const { sectionId } = useParams({ from: "/_chat/section/$sectionId" });
  const { view } = useSearch({ from: "/_chat/section/$sectionId" });
  const router = useRouter();
  const gt = useGT();
  const now = Date.parse(useNowMinute() + ":00Z");
  const newThread = useNewThreadHandler();
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const ready = useAllEnvironmentShellsBootstrapped();
  const target = useSectionLinkStore((state) => state.target);
  const matches = projects.filter(
    (project) =>
      (target?.sectionId !== sectionId ||
        (project.environmentId === target.environmentId && project.id === target.projectId)) &&
      project.sections?.some((section) => section.id === sectionId),
  );
  const project = matches.length === 1 ? matches[0] : undefined;
  const section = project?.sections?.find((entry) => entry.id === sectionId);
  const parent = project?.sections?.find((entry) => entry.id === section?.parentSectionId);
  const { chats, newest } =
    project && section
      ? resolveSectionChats(project, section, threads)
      : { chats: [], newest: undefined };
  const destination = view === "list" ? undefined : newest;
  const environmentId = project?.environmentId;
  const projectId = project?.id;
  const threadId = destination?.ref.threadId;
  const revealId = destination?.section.id ?? section?.id;
  const parentSectionId = (destination?.section ?? section)?.parentSectionId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A link can arrive before the project snapshot. Reveal without scrolling and replace when the chat resolves.
  useEffect(() => {
    if (!environmentId || !projectId || !revealId) return;
    const existingTarget = useSectionLinkStore.getState().target;
    const fromSearch = existingTarget?.sectionId === revealId;
    if (
      existingTarget?.environmentId !== environmentId ||
      existingTarget.projectId !== projectId ||
      existingTarget.sectionId !== revealId ||
      existingTarget.threadId !== threadId
    ) {
      revealSection(
        {
          environmentId,
          projectId,
          sectionId: revealId,
          parentSectionId,
          ...(threadId ? { threadId } : {}),
        },
        { scroll: false },
      );
    }
    if (threadId) {
      if (fromSearch) {
        recordLocalActivityNavigation({ environmentId, threadId }, null, "search");
      }
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams({ environmentId, threadId }),
        replace: true,
      });
    }
  }, [environmentId, projectId, revealId, parentSectionId, threadId, router]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both">
      <div className="p-3 md:hidden">
        <SidebarTrigger />
      </div>
      <div className="mx-auto my-auto w-full max-w-2xl px-5 py-10">
        {!project || !section ? (
          <p role="status" className="text-center text-sm text-muted-foreground">
            {ready ? gt`Section not found or no longer available.` : gt`Loading…`}
          </p>
        ) : (
          <section className="rounded-xl border bg-card shadow-xs">
            <header className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="min-w-0">
                <p className="truncate text-xs text-muted-foreground">
                  {parent?.name ?? project.title}
                </p>
                <h1 className="mt-1 text-xl font-semibold wrap-anywhere">{section.name}</h1>
              </div>
              <Button
                onClick={() =>
                  void newThread(scopeProjectRef(project.environmentId, project.id), {
                    sectionId,
                    envMode: "local",
                    branch: null,
                    worktreePath: null,
                  })
                }
              >
                <PlusIcon aria-hidden />
                {gt`New chat`}
              </Button>
            </header>
            {chats.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted-foreground">
                <T>No chats in this section yet</T>
              </p>
            ) : (
              <ul className="divide-y border-t">
                {chats.map((chat) => (
                  <li key={chat.ref.threadId}>
                    <button
                      type="button"
                      className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                      onClick={() => {
                        revealSection(
                          {
                            environmentId: project.environmentId,
                            projectId: project.id,
                            sectionId: chat.section.id,
                            parentSectionId: chat.section.parentSectionId,
                            threadId: chat.ref.threadId,
                          },
                          { scroll: false },
                        );
                        void router.navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(chat.ref),
                        });
                      }}
                    >
                      <span className="min-w-0 flex-1 basis-40">
                        <span className="block truncate font-medium">{chat.title}</span>
                        {chat.section.id !== sectionId && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {chat.section.name}
                          </span>
                        )}
                      </span>
                      <Badge variant={chat.status.isOpen ? "info" : "secondary"}>
                        {chat.status.label}
                      </Badge>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {formatOrlaRailTimestamp(chat.lastActivityMs, now)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </SidebarInset>
  );
}
