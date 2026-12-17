import { describe, expect, it } from "vite-plus/test";
import {
  classifyCommandActor,
  isAgentInternalThread,
  isProtectedUserSectionThread,
  sectionMoveRefusalReason,
} from "./threadSectionGuards.ts";

describe("threadSectionGuards", () => {
  it("classifies internal agent/Neon/Otis threads via trusted metadata without letting titles exempt user chats", () => {
    expect(
      isAgentInternalThread({
        title: "12/16 Sidebar stays put (Neon)",
        createdBy: "user",
        creationSource: "server",
      }),
    ).toBe(true);
    expect(
      isAgentInternalThread({
        title: "11/6 Background opener (Otis)",
        createdBy: "agent",
        creationSource: "server",
      }),
    ).toBe(true);
    expect(isAgentInternalThread({ tags: ["otis-infrastructure"], title: "Any title" })).toBe(true);
    expect(isAgentInternalThread({ id: "connect-job:584", title: "Job" })).toBe(true);
    expect(isAgentInternalThread({ sectionId: "tsy:otis-work", title: "Job" })).toBe(true);
    expect(
      isAgentInternalThread({
        title: "Subagent",
        lineage: { relationshipToParent: "subagent" },
      }),
    ).toBe(true);
    // A user-created web chat is never exempted by a mutable title suffix.
    expect(
      isAgentInternalThread({
        title: "12/16 Northwind quote review (Neon)",
        sectionId: "demo-prospects",
        createdBy: "user",
        creationSource: "web",
      }),
    ).toBe(false);
    expect(
      isAgentInternalThread({
        title: "12/16 Northwind quote review (Otis)",
        sectionId: null,
        createdBy: "user",
        creationSource: "web",
      }),
    ).toBe(false);
  });

  it("protects both sectioned and Unsorted user chats from automatic organize while allowing agent-internal threads", () => {
    expect(
      isProtectedUserSectionThread({
        title: "12/16 Northwind quote review",
        sectionId: "demo-prospects",
        createdBy: "user",
        creationSource: "web",
      }),
    ).toBe(true);
    expect(
      isProtectedUserSectionThread({
        title: "Unsorted user chat",
        sectionId: null,
        createdBy: "user",
        creationSource: "web",
      }),
    ).toBe(true);
    expect(
      isProtectedUserSectionThread({
        title: "User chat renamed with suffix (Neon)",
        sectionId: null,
        createdBy: "user",
        creationSource: "web",
      }),
    ).toBe(true);
    expect(
      isProtectedUserSectionThread({
        title: "Unsectioned agent thread",
        sectionId: null,
        createdBy: "agent",
        creationSource: "mcp",
      }),
    ).toBe(false);
    expect(
      isProtectedUserSectionThread({
        title: "Internal subagent",
        sectionId: "demo-prospects",
        lineage: { relationshipToParent: "subagent" },
      }),
    ).toBe(false);
    expect(
      isProtectedUserSectionThread({
        title: "12/16 Sidebar stays put (Neon)",
        sectionId: "demo-prospects",
        tags: ["otis-infrastructure"],
      }),
    ).toBe(false);
  });

  it("refuses moving sectioned or manually chosen threads and keeps agent/user chats from auto-filing via MCP", () => {
    expect(
      sectionMoveRefusalReason(
        { sectionId: "demo-prospects", sectionManualOverride: true, createdBy: "user" },
        "other-section",
      ),
    ).not.toBeNull();
    expect(
      sectionMoveRefusalReason(
        { sectionId: "demo-prospects", sectionManualOverride: false, createdBy: "agent" },
        null,
      ),
    ).not.toBeNull();
    expect(
      sectionMoveRefusalReason(
        { sectionId: null, sectionManualOverride: false, createdBy: "user" },
        "demo-prospects",
      ),
    ).not.toBeNull();
    expect(
      sectionMoveRefusalReason(
        {
          sectionId: null,
          sectionManualOverride: false,
          createdBy: "agent",
          creationSource: "server",
          title: "12/16 Install safety (Neon)",
        },
        "demo-prospects",
      ),
    ).not.toBeNull();
    // Moving an unsectioned thread to null is a no-op.
    expect(
      sectionMoveRefusalReason(
        { sectionId: null, sectionManualOverride: false, createdBy: "user" },
        null,
      ),
    ).toBeNull();
  });

  it("classifies command actors accurately between user, agent, and app", () => {
    expect(classifyCommandActor("command:mcp:thread-abc:thread-update:1")).toEqual({
      kind: "agent",
      label: "agent:thread-abc",
    });
    expect(classifyCommandActor("mcp:launch:12345")).toEqual({
      kind: "agent",
      label: "mcp:launch:12345",
    });
    expect(classifyCommandActor("scheduled-task:fire-1")).toEqual({
      kind: "agent",
      label: "Scheduled task",
    });
    expect(classifyCommandActor("server:auto-settle:thread-1:uuid-1")).toEqual({
      kind: "app",
      label: "T3",
    });
    expect(classifyCommandActor("req-1:title-complete")).toEqual({
      kind: "app",
      label: "T3",
    });
    expect(classifyCommandActor("connect-wake:thread-1:abcd1234")).toEqual({
      kind: "app",
      label: "T3",
    });
    expect(classifyCommandActor("11111111-1111-4111-8111-111111111111")).toEqual({
      kind: "user",
      label: "You",
    });
  });
});
