const INTERNAL_AGENT_TITLE_RE = /(?:\(Neon\)|\(Otis\)|\(from Otis\))\s*$/i;
export const OTIS_WORK_SECTION_ID = "tsy:otis-work";

export interface ThreadSectionGuardInput {
  readonly id?: string | undefined;
  readonly title?: string | undefined;
  readonly sectionId?: string | null | undefined;
  readonly sectionManualOverride?: boolean | undefined;
  readonly createdBy?: string | undefined;
  readonly creationSource?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly delegatedFrom?: unknown;
  readonly lineage?:
    | {
        readonly relationshipToParent?: string | null | undefined;
        readonly sideChat?: boolean | undefined;
        readonly workflowStep?: boolean | undefined;
      }
    | undefined;
}

/** Agent-owned internal work (background helpers, infrastructure, Neon/Otis jobs) rather than a user's chat. */
export function isAgentInternalThread(thread: ThreadSectionGuardInput): boolean {
  if (thread.tags?.includes("otis-infrastructure") === true) return true;
  if (thread.sectionId === OTIS_WORK_SECTION_ID) return true;
  if (thread.delegatedFrom != null) return true;
  if (thread.lineage?.relationshipToParent === "subagent") return true;
  if (thread.lineage?.sideChat === true || thread.lineage?.workflowStep === true) return true;
  if (thread.id?.startsWith("thread:delegated-task:") || thread.id?.startsWith("connect-job:")) {
    return true;
  }
  // Never let a mutable title exempt a user-authored app chat (web/mobile/desktop) from protection.
  const serverOrAgentCreated =
    thread.createdBy === "agent" ||
    thread.createdBy === "system" ||
    thread.creationSource === "server" ||
    thread.creationSource === "mcp";
  if (!serverOrAgentCreated) return false;
  return INTERNAL_AGENT_TITLE_RE.test(thread.title ?? "");
}

/** A user's chat (in any section or Unsorted) cannot be settled, archived, or snoozed automatically by an agent. */
export function isProtectedUserSectionThread(thread: ThreadSectionGuardInput): boolean {
  if (isAgentInternalThread(thread)) return false;
  return thread.sectionId != null || thread.createdBy === "user";
}

/** Refusal reason when an MCP agent attempts to move a thread across sections without user consent. */
export function sectionMoveRefusalReason(
  thread: ThreadSectionGuardInput,
  targetSectionId: string | null,
): string | null {
  if (thread.sectionManualOverride === true || thread.sectionId != null) {
    return "This chat stays in the section the user chose and cannot be moved automatically. Ask the user before moving it.";
  }
  if (targetSectionId !== null && (thread.createdBy === "user" || isAgentInternalThread(thread))) {
    return "Chats cannot be moved into a client section automatically through MCP. Keep agent work out of client sections, and ask the user before moving their chats.";
  }
  return null;
}

export interface CommandActor {
  readonly kind: "user" | "agent" | "app";
  readonly label: string;
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Attributes a committed sidebar-affecting command to the user, a specific agent/MCP caller, or the app. */
export function classifyCommandActor(commandId: string | null | undefined): CommandActor {
  const id = commandId ?? "";
  if (id.startsWith("command:mcp:")) {
    const parts = id.split(":");
    const rawNs = parts[2] ? safeDecodeSegment(parts[2]) : "";
    return { kind: "agent", label: rawNs ? `agent:${rawNs.slice(0, 60)}` : "agent" };
  }
  if (id.startsWith("mcp:")) {
    return { kind: "agent", label: id.slice(0, 60) };
  }
  if (id.startsWith("cli-agent:")) {
    return { kind: "agent", label: "agent:cli" };
  }
  if (id.startsWith("scheduled-task:")) {
    return { kind: "agent", label: "Scheduled task" };
  }
  if (
    id.startsWith("server:auto-settle:") ||
    id.startsWith("auto-settle:") ||
    id.startsWith("connect-wake:") ||
    id.startsWith("title-regeneration:") ||
    id.endsWith(":title-complete") ||
    id.startsWith("system:") ||
    id.includes(":client-section")
  ) {
    return { kind: "app", label: "T3" };
  }
  return { kind: "user", label: "You" };
}
