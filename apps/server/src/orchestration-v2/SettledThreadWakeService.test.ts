// oxlint-disable effecttsgo/node-builtin-import -- Exercises readConnectSnapshot against a temporary SQLite database.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  eventTrackingKey,
  formatConnectReturnNote,
  hashLoopSummary,
  matchConnectWorkToSettledThreads,
  readConnectSnapshot,
  type ConnectSnapshot,
  type SettledThreadCandidate,
} from "./SettledThreadWakeService.ts";

describe("SettledThreadWakeService", () => {
  const tSettled = Date.parse("2026-12-16T17:39:00.000Z");
  const tSettledUtc = DateTime.makeUnsafe("2026-12-16T17:39:00.000Z");
  const tWatermark = Date.parse("2026-12-17T04:50:00.000Z");
  const tNew = Date.parse("2026-12-17T05:10:00.000Z");

  const aliasesByClient = new Map<string, ReadonlySet<string>>([
    ["northwind supply, llc", new Set(["NWS"])],
    ["acme roofing", new Set(["ACMR"])],
    ["summit roofing", new Set(["SUMR"])],
  ]);

  it("wakes a directly linked settled chat when a summary changes or evidence arrives, and ignores metadata-only updated_at bumps", () => {
    const threadA = ThreadId.make("11111111-1111-4111-8111-111111111111");
    const threadB = ThreadId.make("22222222-2222-4222-8222-222222222222");
    const threadUnsorted = ThreadId.make("33333333-3333-4333-8333-333333333333");
    const settled: SettledThreadCandidate[] = [
      {
        id: threadA,
        title: "12/16 NWS invoice acknowledgment drafts",
        sectionId: "sec-nws",
        sectionName: "NWS Northwind Supply",
        settledAtMs: tSettled,
        settledAt: tSettledUtc,
        createdBy: "user",
        creationSource: "web",
      },
      {
        id: threadB,
        title: "12/16 NWS monthly close checklist",
        sectionId: "sec-nws",
        sectionName: "NWS Northwind Supply",
        settledAtMs: tSettled,
        settledAt: tSettledUtc,
        createdBy: "user",
        creationSource: "web",
      },
      {
        id: threadUnsorted,
        title: "12/16 Unsorted vendor question",
        sectionId: null,
        sectionName: null,
        settledAtMs: tSettled,
        settledAt: tSettledUtc,
        createdBy: "user",
        creationSource: "web",
      },
    ];
    const unchangedSummary = "Waiting on monthly close meeting.";
    const snapshot: ConnectSnapshot = {
      loops: [
        {
          id: "loop-direct-summary-changed",
          clientCode: "NWS",
          clientName: "Northwind Supply, LLC",
          title: "Verify first automatic reply",
          status: "watching",
          ownerThreadId: threadA,
          owner: "Orla",
          actionOwner: "Millie",
          summary: "Millie checked the scheduled reply.",
          updatedAtMs: tNew,
        },
        {
          id: "loop-direct-metadata-only",
          clientCode: "NWS",
          clientName: "Northwind Supply, LLC",
          title: "Verify monthly close checklist workflow",
          status: "watching",
          ownerThreadId: threadB,
          owner: "Orla",
          actionOwner: "Orla",
          summary: unchangedSummary,
          // Timestamp bumped by a priority or due-date edit while summary stayed identical.
          updatedAtMs: tNew,
        },
        {
          id: "loop-direct-unsorted",
          clientCode: "NWS",
          clientName: "Northwind Supply, LLC",
          title: "Vendor question follow-up",
          status: "watching",
          ownerThreadId: threadUnsorted,
          owner: "Orla",
          actionOwner: "Payables",
          summary: "Vendor replied with updated routing number.",
          updatedAtMs: tNew,
        },
      ],
      evidence: [],
      events: [],
      aliasesByClient,
      maxObservedAtMs: tNew,
    };

    const matches = matchConnectWorkToSettledThreads({
      settledThreads: settled,
      snapshot,
      watermarkMs: tWatermark,
      seenLoopSummaries: {
        "loop-direct-summary-changed": hashLoopSummary("Waiting on reply test."),
        "loop-direct-metadata-only": hashLoopSummary(unchangedSummary),
        "loop-direct-unsorted": hashLoopSummary("Awaiting routing number."),
      },
    });
    expect(matches).toHaveLength(2);
    expect(matches[0]).toMatchObject({
      threadId: threadA,
      returnNote: "Millie posted an update",
      settledAt: tSettledUtc,
    });
    expect(matches[1]).toMatchObject({
      threadId: threadUnsorted,
      returnNote: "client reply from Northwind Supply, LLC",
      settledAt: tSettledUtc,
    });
  });

  it("wakes a settled chat on same-client topic match for new emails and avoids cross-client single-word collisions", () => {
    const threadOnboarding = ThreadId.make("44444444-4444-4444-8444-444444444444");
    const threadOtherRoofing = ThreadId.make("55555555-5555-4555-8555-555555555555");
    const settled: SettledThreadCandidate[] = [
      {
        id: threadOnboarding,
        title: "12/16 Alex Morgan onboarding",
        sectionId: "sec-nws",
        sectionName: "NWS Northwind Supply",
        settledAtMs: tSettled,
        createdBy: "user",
        creationSource: "web",
      },
      {
        id: threadOtherRoofing,
        title: "12/16 Annual roofing contract quote",
        sectionId: "sec-summit",
        sectionName: "Summit Roofing",
        settledAtMs: tSettled,
        createdBy: "user",
        creationSource: "web",
      },
    ];
    const snapshot: ConnectSnapshot = {
      loops: [
        {
          id: "nws-alex-1002-ach",
          clientCode: "NWS",
          clientName: "Northwind Supply, LLC",
          title: "Alex Morgan — invoice 1002 and ACH instructions",
          status: "watching",
          ownerThreadId: "other-thread-id",
          owner: "Orla",
          actionOwner: "Payables",
          summary: "Alex Morgan emailed signed W-9 and bank details.",
          updatedAtMs: tNew,
        },
        {
          id: "acme-roofing-quote",
          clientCode: "ACMR",
          clientName: "Acme Roofing",
          title: "Annual roofing contract quote",
          status: "watching",
          ownerThreadId: null,
          owner: "Orla",
          actionOwner: "Millie",
          summary: "Updated contract quote details.",
          updatedAtMs: tNew,
        },
      ],
      evidence: [
        {
          loopId: "nws-alex-1002-ach",
          kind: "checked",
          reference: "ap@northwind.example | Re: Alex Morgan W-9",
          detail: "December 17 at 8:10 AM Central, Alex Morgan emailed Northwind Payables with W-9",
          outcome: "Received W-9",
          observedAtMs: tNew,
        },
        {
          loopId: "acme-roofing-quote",
          kind: "checked",
          reference: "quotes@acme-roofing.example | Re: Annual roofing contract quote",
          detail: "December 17 at 8:15 AM Central, Acme Roofing emailed updated quote",
          outcome: "Received quote",
          observedAtMs: tNew,
        },
      ],
      events: [
        {
          source: "mail",
          eventId: "mail-alex-1",
          thread: null,
          loopId: "nws-alex-1002-ach",
          happenedAtMs: tNew,
        },
        {
          source: "mail",
          eventId: "mail-acme-1",
          thread: null,
          loopId: "acme-roofing-quote",
          happenedAtMs: tNew,
        },
      ],
      aliasesByClient,
      maxObservedAtMs: tNew,
    };

    const matches = matchConnectWorkToSettledThreads({
      settledThreads: settled,
      snapshot,
      watermarkMs: tWatermark,
      seenLoopSummaries: {},
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      threadId: threadOnboarding,
      returnNote: "new email from Alex Morgan",
    });

    // Different clients sharing multiple distinctive words plus different industry words
    // ("Summit Ridge Roofing" vs "Summit Ridge Cleaning") must never cross-match.
    const summitCleaningMatch = matchConnectWorkToSettledThreads({
      settledThreads: [
        {
          id: threadOtherRoofing,
          title: "12/16 Quarterly contract renewal",
          sectionId: "sec-summit",
          sectionName: "Summit Ridge Roofing",
          settledAtMs: tSettled,
          createdBy: "user",
          creationSource: "web",
        },
      ],
      snapshot: {
        loops: [
          {
            id: "sumc-renewal",
            clientCode: "SUMC",
            clientName: "Summit Ridge Cleaning",
            title: "Quarterly contract renewal",
            status: "watching",
            ownerThreadId: null,
            owner: "Orla",
            actionOwner: "Millie",
            summary: "New email from Summit Ridge Cleaning.",
            updatedAtMs: tNew,
          },
        ],
        evidence: [],
        events: [
          {
            source: "mail",
            eventId: "mail-sumc-1",
            thread: null,
            loopId: "sumc-renewal",
            happenedAtMs: tNew,
          },
        ],
        aliasesByClient: new Map([["summit ridge cleaning", new Set(["SUMC"])]]),
        maxObservedAtMs: tNew,
      },
      seenEventKeys: new Set(),
      seenEvidenceKeys: new Set(),
      seenLoopSummaries: {},
    });
    expect(summitCleaningMatch).toEqual([]);

    // Conflicting explicit leading section codes must block cross-client matches even when the
    // other client's code appears as a word inside the section title (e.g. "AEC Ace Electric"
    // vs clientCode "ACE" / "Ace Cleaning").
    const conflictingLeadingCodeMatch = matchConnectWorkToSettledThreads({
      settledThreads: [
        {
          id: threadOtherRoofing,
          title: "12/16 Quarterly contract renewal",
          sectionId: "sec-aec",
          sectionName: "AEC Ace Electric",
          settledAtMs: tSettled,
          createdBy: "user",
          creationSource: "web",
        },
      ],
      snapshot: {
        loops: [
          {
            id: "ace-cleaning-renewal",
            clientCode: "ACE",
            clientName: "Ace Cleaning",
            title: "Quarterly contract renewal",
            status: "watching",
            ownerThreadId: null,
            owner: "Orla",
            actionOwner: "Millie",
            summary: "New email from Ace Cleaning.",
            updatedAtMs: tNew,
          },
        ],
        evidence: [],
        events: [
          {
            source: "mail",
            eventId: "mail-ace-1",
            thread: null,
            loopId: "ace-cleaning-renewal",
            happenedAtMs: tNew,
          },
        ],
        aliasesByClient: new Map([["ace cleaning", new Set(["ACE"])]]),
        maxObservedAtMs: tNew,
      },
      seenEventKeys: new Set(),
      seenEvidenceKeys: new Set(),
      seenLoopSummaries: {},
    });
    expect(conflictingLeadingCodeMatch).toEqual([]);

    // All-uppercase section names like "AEC ACE HVAC" must NOT be mistaken for multi-code groups:
    // "HVAC" is not a verified client code, so only the leading "AEC" code applies and conflicts with "ACE".
    const uppercaseNameNotMultiCodeMatch = matchConnectWorkToSettledThreads({
      settledThreads: [
        {
          id: threadOtherRoofing,
          title: "12/16 Quarterly contract renewal",
          sectionId: "sec-aec-hvac",
          sectionName: "AEC ACE HVAC",
          settledAtMs: tSettled,
          createdBy: "user",
          creationSource: "web",
        },
      ],
      snapshot: {
        loops: [
          {
            id: "ace-cleaning-hvac-collision",
            clientCode: "ACE",
            clientName: "Ace Cleaning",
            title: "Quarterly contract renewal",
            status: "watching",
            ownerThreadId: null,
            owner: "Orla",
            actionOwner: "Millie",
            summary: "New email from Ace Cleaning.",
            updatedAtMs: tNew,
          },
        ],
        evidence: [],
        events: [
          {
            source: "mail",
            eventId: "mail-ace-hvac-1",
            thread: null,
            loopId: "ace-cleaning-hvac-collision",
            happenedAtMs: tNew,
          },
        ],
        aliasesByClient: new Map([
          ["aec hvac", new Set(["AEC"])],
          ["ace cleaning", new Set(["ACE"])],
        ]),
        maxObservedAtMs: tNew,
      },
      seenEventKeys: new Set(),
      seenEvidenceKeys: new Set(),
      seenLoopSummaries: {},
    });
    expect(uppercaseNameNotMultiCodeMatch).toEqual([]);

    // Verified multi-code sections (where every code is a verified client code in Connect, e.g.
    // "RSQ VAL LWM") match any verified member code in that group.
    const multiCodeSectionMatch = matchConnectWorkToSettledThreads({
      settledThreads: [
        {
          id: threadOtherRoofing,
          title: "12/16 Quarterly contract renewal",
          sectionId: "sec-multi",
          sectionName: "RSQ VAL LWM",
          settledAtMs: tSettled,
          createdBy: "user",
          creationSource: "web",
        },
      ],
      snapshot: {
        loops: [
          {
            id: "val-renewal",
            clientCode: "VAL",
            clientName: "Valley Holdings",
            title: "Quarterly contract renewal",
            status: "watching",
            ownerThreadId: null,
            owner: "Orla",
            actionOwner: "Millie",
            summary: "Millie updated the contract renewal.",
            updatedAtMs: tNew,
          },
        ],
        evidence: [],
        events: [
          {
            source: "mail",
            eventId: "mail-val-1",
            thread: null,
            loopId: "val-renewal",
            happenedAtMs: tNew,
          },
        ],
        aliasesByClient: new Map([
          ["valley holdings", new Set(["VAL"])],
          ["lakeview water", new Set(["LWM"])],
        ]),
        maxObservedAtMs: tNew,
      },
      seenEventKeys: new Set(),
      seenEvidenceKeys: new Set(),
      seenLoopSummaries: {},
    });
    expect(multiCodeSectionMatch).toHaveLength(1);
    expect(multiCodeSectionMatch[0]?.threadId).toBe(threadOtherRoofing);

    // Earlier unseen evidence matching the topic must not be shadowed by a newer unrelated evidence row.
    const earlierMatch = matchConnectWorkToSettledThreads({
      settledThreads: [
        {
          id: threadOnboarding,
          title: "12/16 Alex Morgan onboarding",
          sectionId: "sec-nws",
          sectionName: "NWS Northwind Supply",
          settledAtMs: tSettled,
          createdBy: "user",
          creationSource: "web",
        },
      ],
      snapshot: {
        loops: [
          {
            id: "nws-general-ap",
            clientCode: "NWS",
            clientName: "Northwind Supply, LLC",
            title: "Northwind AP inbox",
            status: "watching",
            ownerThreadId: null,
            owner: "Orla",
            actionOwner: "Payables",
            summary: "General AP queue.",
            updatedAtMs: tNew + 60_000,
          },
        ],
        evidence: [
          {
            loopId: "nws-general-ap",
            kind: "checked",
            reference: "ap@northwind.example | Alex Morgan W-9",
            detail: "Alex Morgan emailed onboarding paperwork",
            outcome: "Received",
            observedAtMs: tNew,
          },
          {
            loopId: "nws-general-ap",
            kind: "checked",
            reference: "ap@northwind.example | Utility notice",
            detail: "Routine electric meter reading",
            outcome: "Logged",
            observedAtMs: tNew + 60_000,
          },
        ],
        events: [],
        aliasesByClient,
        maxObservedAtMs: tNew + 60_000,
      },
      seenEventKeys: new Set(),
      seenEvidenceKeys: new Set(),
      seenLoopSummaries: { "nws-general-ap": hashLoopSummary("General AP queue.") },
    });
    expect(earlierMatch).toHaveLength(1);
    expect(earlierMatch[0]).toMatchObject({
      threadId: threadOnboarding,
      returnNote: "new email from Alex Morgan",
    });
  });

  it("wakes on late-arriving events whose timestamps predate an unrelated newer event when using durable per-event tracking", () => {
    const threadLate = ThreadId.make("66666666-6666-4666-8666-666666666666");
    const tLateArrival = tSettled + 60_000; // Earlier than tWatermark, but AFTER thread settled!
    const tUnrelatedNewer = tNew + 600_000;
    const seenEvent = {
      source: "mail",
      eventId: "ev-unrelated-newer",
      thread: null,
      loopId: "loop-other",
      happenedAtMs: tUnrelatedNewer,
    };
    const lateEvent = {
      source: "mail",
      eventId: "ev-late-arrival",
      thread: null,
      loopId: "loop-late",
      happenedAtMs: tLateArrival,
    };
    const matches = matchConnectWorkToSettledThreads({
      settledThreads: [
        {
          id: threadLate,
          title: "12/16 NWS vendor follow-up",
          sectionId: "sec-nws",
          sectionName: "NWS Northwind Supply",
          settledAtMs: tSettled,
          createdBy: "user",
          creationSource: "web",
        },
      ],
      snapshot: {
        loops: [
          {
            id: "loop-late",
            clientCode: "NWS",
            clientName: "Northwind Supply, LLC",
            title: "Acme Vendor — late email",
            status: "watching",
            ownerThreadId: threadLate,
            owner: "Orla",
            actionOwner: "Millie",
            summary: "Late email received.",
            updatedAtMs: tLateArrival,
          },
        ],
        evidence: [],
        events: [seenEvent, lateEvent],
        aliasesByClient,
        maxObservedAtMs: tUnrelatedNewer,
      },
      seenEventKeys: new Set([eventTrackingKey(seenEvent)]),
      seenEvidenceKeys: new Set(),
      seenLoopSummaries: {},
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      threadId: threadLate,
      returnNote: "new email from Acme Vendor",
    });
  });

  it("formats plain-English return notes for emails, client replies, and agent notes", () => {
    expect(
      formatConnectReturnNote({
        loop: {
          id: "mail-acme-vendor",
          clientCode: "NWS",
          clientName: "Northwind Supply, LLC",
          title: "Acme Vendor — December 14 installment",
          status: "watching",
          ownerThreadId: null,
          owner: "Orla",
          actionOwner: "Millie",
          summary: "New email from Acme Vendor.",
          updatedAtMs: tNew,
        },
        evidence: null,
        event: {
          source: "mail",
          eventId: "ev-1",
          thread: null,
          loopId: "mail-acme-vendor",
          happenedAtMs: tNew,
        },
      }),
    ).toBe("new email from Acme Vendor");

    expect(
      formatConnectReturnNote({
        loop: {
          id: "loop-1",
          clientCode: "NWS",
          clientName: "Northwind Supply, LLC",
          title: "Check vendor payment",
          status: "watching",
          ownerThreadId: null,
          owner: "Orla",
          actionOwner: "Millie",
          summary: "Millie posted ledger verification.",
          updatedAtMs: tNew,
        },
        evidence: null,
        event: null,
      }),
    ).toBe("Millie posted an update");
  });

  it("reads Connect SQLite databases using the real clients.project_id / orla_aliases.code schema strictly read-only", () => {
    expect(readConnectSnapshot("/nonexistent/path/frontdesk.db")).toBeNull();
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-connect-wake-"));
    try {
      const dbPath = NodePath.join(tmpDir, "frontdesk.db");
      const db = new NodeSqlite.DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE clients (
          project_id INTEGER PRIMARY KEY,
          firm TEXT,
          owner TEXT,
          reviewer TEXT,
          source_id TEXT
        );
        CREATE TABLE orla_aliases (code TEXT, client_id INTEGER);
        CREATE TABLE orla_loops (
          id TEXT PRIMARY KEY, client_code TEXT, client_name TEXT, title TEXT,
          status TEXT, owner_thread_id TEXT, owner TEXT, action_owner TEXT, summary TEXT, updated_at TEXT
        );
        CREATE TABLE orla_evidence (
          loop_id TEXT, kind TEXT, reference TEXT, detail TEXT, outcome TEXT, observed_at TEXT
        );
        CREATE TABLE orla_events (
          source TEXT, event_id TEXT, thread TEXT, loop_id TEXT, happened_at TEXT
        );
        INSERT INTO clients VALUES (8, 'Demo Firm', '', '', 'csv-client:Northwind Supply, LLC');
        INSERT INTO orla_aliases VALUES ('NWS', 8);
        INSERT INTO orla_aliases VALUES ('NORTH', 8);
        INSERT INTO orla_loops VALUES (
          'loop-nws-1', 'NWS', 'Northwind Supply, LLC', 'Acme Vendor — installment', 'watching',
          'thread-1', 'Orla', 'Millie', 'Millie checked receipt', '2026-12-17T05:10:00.000Z'
        );
      `);
      db.close();

      const snap = readConnectSnapshot(dbPath);
      expect(snap).not.toBeNull();
      expect(snap?.loops).toHaveLength(1);
      expect(snap?.aliasesByClient.get("northwind supply, llc")?.has("NWS")).toBe(true);
      expect(snap?.aliasesByClient.get("northwind supply, llc")?.has("NORTH")).toBe(true);

      // A corrupt/incompatible existing table must abort the snapshot instead of returning partial empty arrays.
      const brokenPath = NodePath.join(tmpDir, "broken.db");
      const brokenDb = new NodeSqlite.DatabaseSync(brokenPath);
      brokenDb.exec(`
        CREATE TABLE orla_loops (
          id TEXT PRIMARY KEY, client_code TEXT, client_name TEXT, title TEXT,
          status TEXT, owner_thread_id TEXT, owner TEXT, action_owner TEXT, summary TEXT, updated_at TEXT
        );
        CREATE TABLE orla_events (bad_column TEXT);
      `);
      brokenDb.close();
      expect(readConnectSnapshot(brokenPath)).toBeNull();
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
