import { connectClientForSection, type ProjectSection, type TodayClient } from "@t3tools/contracts";
import type { Mac } from "./TodayT3.ts";

export const clientActivityQuery = `
  'clientProjects', json((SELECT json_group_array(json_object(
    'id', p.project_id, 'sections', json(p.sections_json)
  )) FROM projection_projects p WHERE p.deleted_at IS NULL AND p.archived_at IS NULL)),
  'clientThreads', json((SELECT json_group_array(json_object(
    'id', t.thread_id, 'projectId', t.project_id,
    'sectionId', json_extract(t.payload_json, '$.sectionId'),
    'active', t.archived_at IS NULL AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled',
    'messageAt', (SELECT m.created_at FROM orchestration_v2_projection_messages m
      WHERE m.thread_id = t.thread_id AND m.role IN ('user', 'assistant')
      ORDER BY m.created_at DESC, m.message_id DESC LIMIT 1),
    'runAt', (SELECT COALESCE(r.completed_at, json_extract(r.payload_json, '$.startedAt'), r.requested_at)
      FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id
      ORDER BY r.ordinal DESC LIMIT 1)
  )) FROM orchestration_v2_projection_threads t JOIN projection_projects p USING (project_id)
    WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL
      AND json_extract(t.payload_json, '$.sectionId') IS NOT NULL))
`;

export type ClientActivity = {
  clientProjects?: { id: string; sections: ProjectSection[] }[];
  clientThreads?: {
    id: string;
    projectId: string;
    sectionId: string;
    active: 0 | 1;
    messageAt: string | null;
    runAt: string | null;
  }[];
};

function newer(at: string | null, previous: string | null) {
  return (
    at !== null &&
    Number.isFinite(Date.parse(at)) &&
    (previous === null || Date.parse(at) > Date.parse(previous))
  );
}

export function clientActivity(data: ClientActivity, mac: Mac) {
  const clients = new Map<string, TodayClient>();
  const bySection = new Map<string, string>();
  const clientByThread = new Map<string, string>();
  // Nested sections add activity and aliases to the client named in the sidebar.
  for (const project of data.clientProjects ?? []) {
    for (const section of [...project.sections].sort(
      (a, b) => Number(Boolean(a.parentSectionId)) - Number(Boolean(b.parentSectionId)),
    )) {
      const match = connectClientForSection(project.sections, section.id);
      if (!match) continue;
      const parent =
        section.parentSectionId &&
        connectClientForSection(project.sections, section.parentSectionId);
      const identity =
        !match.code && parent && parent.clientName === match.clientName ? parent : match;
      const key = identity.code ? `code:${identity.code}` : identity.key.toLowerCase();
      bySection.set(JSON.stringify([project.id, section.id]), key);
      const existing = clients.get(key);
      const aliases = [match.clientName, match.name, match.code, section.name].filter(
        (name): name is string => Boolean(name),
      );
      clients.set(key, {
        key,
        name: existing?.name ?? section.name,
        aliases: [...new Set([...(existing?.aliases ?? []), ...aliases])],
        sections: [
          ...(existing?.sections ?? []),
          {
            environmentId: mac.environmentId,
            projectId: project.id,
            sectionId: section.id,
          },
        ],
        lastAt: null,
        chatAt: null,
        chat: null,
      });
    }
  }
  for (const thread of data.clientThreads ?? []) {
    const key = bySection.get(JSON.stringify([thread.projectId, thread.sectionId]));
    const client = key ? clients.get(key) : undefined;
    if (!client) continue;
    clientByThread.set(thread.id, client.key);
    const at = newer(thread.runAt, thread.messageAt) ? thread.runAt : thread.messageAt;
    const tie = at !== null && at === client.chatAt && thread.id > (client.chat?.threadId ?? "");
    clients.set(client.key, {
      ...client,
      ...(newer(at, client.lastAt) ? { lastAt: at } : {}),
      ...(thread.active && (newer(at, client.chatAt) || tie)
        ? {
            chatAt: at,
            chat: {
              environmentId: mac.environmentId,
              threadId: thread.id,
              messageId: null,
              webOrigin: mac.webOrigin,
            },
          }
        : {}),
    });
  }
  return { clients: [...clients.values()], clientByThread };
}

export function mergeTodayClients(sources: readonly TodayClient[]): TodayClient[] {
  const result = new Map<string, TodayClient>();
  for (const client of sources) {
    const existing = result.get(client.key);
    result.set(
      client.key,
      existing
        ? {
            ...existing,
            aliases: [...new Set([...existing.aliases, ...client.aliases])],
            sections: [...existing.sections, ...client.sections],
            ...(newer(client.lastAt, existing.lastAt) ? { lastAt: client.lastAt } : {}),
            ...(newer(client.chatAt, existing.chatAt)
              ? { chatAt: client.chatAt, chat: client.chat }
              : {}),
          }
        : client,
    );
  }
  return [...result.values()];
}

export function addReviewAliases(
  clients: readonly TodayClient[],
  threadMaps: readonly ReadonlyMap<string, string>[],
  reviewChats: readonly { client: string; thread: string }[],
): TodayClient[] {
  const aliases = new Map<string, Set<string>>();
  for (const { client, thread } of reviewChats) {
    const keys = new Set(threadMaps.flatMap((threads) => threads.get(thread) ?? []));
    if (keys.size !== 1) continue;
    const [key] = keys;
    const names = aliases.get(key!) ?? new Set<string>();
    names.add(client);
    aliases.set(key!, names);
  }
  return clients.map((client) => ({
    ...client,
    aliases: [...new Set([...client.aliases, ...(aliases.get(client.key) ?? [])])],
  }));
}
