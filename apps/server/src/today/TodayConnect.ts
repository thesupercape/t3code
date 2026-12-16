// oxlint-disable-next-line effecttsgo/node-builtin-import -- Hash local identifiers before returning Today snapshots.
import * as NodeCrypto from "node:crypto";
import type { TodayEntry } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { emptyEntry, execute } from "./TodayT3.ts";

// Use the same read-only projection and reviewed wording as /dragon-review/live-cards.
// Review.page also includes private history and opens a writable database. Read just
// the saved identities and sibling revisions, never start the review service.
const projection = `
import json, sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0, str(Path.home()/'Codex_Workroom/Automation_Harnesses/fix_review'))
import live_review as review

now = datetime.now(timezone.utc)
rows, needs, payroll, chats = review.sources(review.UI, now)
saved, revisions = set(), {}
with closing(review.read_db(review.PRIVATE/'answers.sqlite')) as db:
    for row in db.execute("SELECT id, next_revision, json_extract(snapshot,'$.key'), json_extract(snapshot,'$.original') FROM answers"):
        saved.add(row[0])
        if row[1]:
            revisions[row[2], row[1]] = row[3]
cards, resolved = review.build(rows, needs, payroll, chats, now,
    review.brief.reviewed(review.UI/'runtime/morning-wording.json'),
    review.brief.reviewed(review.PRIVATE/'wording.json'), review.routes(review.OLD, review.CHAT), revisions)
lookup = [dict(c, question=q) for c in cards if c['kind'] != 'chat' for q in {c['action'], c['question']}]
saved.update(review.answered_elsewhere(review.CHAT, lookup))
wording = review.brief.reviewed(review.PRIVATE/'presentation.json')
today = now.astimezone(review.brief.CENTRAL).date().isoformat()
cadences = {}
with closing(review.read_db(review.UI.parent/'var/frontdesk.db')) as db:
    for client_id, body in db.execute("SELECT project_id, json_extract(body, '$.client_info.services') FROM client_properties"):
        active = {s['cadence'] for s in json.loads(body or '[]')
                  if s.get('status') == 'confirmed' and s.get('state') == 'Active'
                  and s.get('kind') == 'Books' and s.get('scope') in ('team', 'shared')
                  and s.get('effective_on','') <= today and (not s.get('end_on') or s['end_on'] >= today)}
        cadences[client_id] = next((f for f in ('Monthly','Quarterly','Annually') if f in active), '')
def is_private(source):
    return bool(source.get('private') or source.get('is_private') or
                any('[private]' in str(source.get(k,'')).lower()
                    for k in ('title','summary','action','question','decision_prompt','changed','left','proof_text')))

decisions = []
loops = {}
for r in rows:
    dismissed = r.get('decision') in ('not_needed', 'dismissed')
    if (r['status'] == 'parked' and not dismissed) or (r['snooze_until'] and review.loops.instant(r['snooze_until']) > now):
        continue
    rec = r['record']
    outcome = ('proved_done' if r['status']=='proved_done' else
               'not_needed' if dismissed else 'answered' if rec['answered'] else '')
    row = dict(id='loop:'+r['id'], client=r['client_name'] or r['client_code'], clientCode=r['client_code'],
        title=review.masked(r['title']), status=rec['label'] or r['status'].replace('_',' '),
        priority=r['priority'], at=r['updated_at'], due=r['due_at'], threadId=r['owner_thread_id'],
        cadence=cadences.get(r['client_id'], ''),
        detail=review.masked(rec['changed']), unchecked=review.masked(rec['left']),
        needs=rec['needs_me'] or r['status']=='ready_for_signoff',
        outcome=outcome, private=is_private(r) or is_private(rec),
        replyAt=max((s['at'] for s in rec['sources'] if s['label']=='Latest reply'), default=''))
    loops[r['id']] = row
resolved_keys = {r['key'] for r in resolved}
for c in cards:
    base = loops.get(c['key']) if c['kind']=='loop' else None
    if c['id'] in saved:
        if base:
            resolved_keys.add(c['key'])
        continue
    if base and base['outcome']:
        continue
    review.present(c, wording)
    display = c.get('display', {})
    facts = c['facts'] + [' · '.join(line) for line in display.get('lines', [])]
    item = dict(base or {})
    item.update(id=base['id'] if base and not c['index'] else 'decision:'+c['id'],
        client=c['client'], title=review.masked(c['question']), needs=True, private=item.get('private', False) or is_private(c) or is_private(display),
        loopId=base['id'] if base else '',
        detail=display.get('problem') or next(iter(facts), '') or review.masked(c['action']),
        fix=review.masked(c['suggestion']), changes=display.get('changes') or review.masked(c['reason']),
        unchecked=display.get('unchecked') or 'Verify the result after your decision.',
        facts=[review.masked(s) for s in facts], revision=c['version'],
        threadId=c['thread'] if c['kind']=='chat' else item.get('threadId',''),
        status=item.get('status') if item.get('status')=='ready for signoff' else 'Needs your check')
    decisions.append(item)
# The last answer hands the loop back to Orla, so build() may no longer return a card.
for key, row in loops.items():
    if not row['outcome'] and (key, row['at']) in revisions:
        row['outcome'] = 'answered'
print(json.dumps(dict(loops=list(loops.values()), decisions=decisions,
                      resolved=['loop:'+key for key in resolved_keys])))
`;

const optionalText = Schema.optionalKey(Schema.String);
const rowSchema = Schema.Struct({
  id: Schema.String,
  client: Schema.String,
  title: Schema.String,
  status: Schema.String,
  detail: Schema.String,
  needs: Schema.Boolean,
  outcome: Schema.optionalKey(Schema.Literals(["", "proved_done", "not_needed", "answered"])),
  private: Schema.optionalKey(Schema.Boolean),
  loopId: optionalText,
  clientCode: optionalText,
  priority: optionalText,
  cadence: optionalText,
  revision: optionalText,
  at: optionalText,
  due: optionalText,
  threadId: optionalText,
  fix: optionalText,
  changes: optionalText,
  unchecked: optionalText,
  replyAt: optionalText,
  facts: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      loops: Schema.Array(rowSchema),
      decisions: Schema.Array(rowSchema),
      resolved: Schema.Array(Schema.String),
    }),
  ),
);

// Drop the whole field. Trimming just a path or token can expose the rest of a private note.
const privateMarker = /\bprivate\b/i;
const unsafe = [
  /@|\w+:\/\/|\bwww\.|~\/|[a-z]:[\\/]|\\\\|[\\/]Users[\\/]|(?:^|[\s("'=])(?:\.{1,2}[\\/]|\/\w|[\w.-]+[\\/][\w./-]+\.[a-z0-9]{1,6}\b)/i,
  /\b(?:txnId|realm|qbo[ _-]?id|token|password|secret|bearer|api[ _-]?key|adapter|canonical)\b|\w+_\w+/i,
  /\b(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/i,
  /\borla-main\b|\bT-[a-z0-9]{3,}\b|\b(?:task|loop|thread)(?:[ -]?id\b|[-:#/])|[a-f0-9]{16}|\b[a-f0-9]{8}-[a-f0-9-]{27,}\b/i,
  /\b(?:account|acct\.?|routing|card)\b[^\d]{0,20}(?!20\d\d\b|19\d\d\b)(?:\d[ -]?){4,}|\b(?:checking|savings|ckg|sav|bank|ach|wire|iban|ssn|ein|tin)\b\s*(?:(?:#|no\.?|number|acct\.?|ending(?:\s+in)?|[:-])\s*)?(?!20\d\d\b|19\d\d\b)(?:\d[ -]?){4,}|#\d{6,}\b|\b\d{8,}\b|\b(?:\d{4}[ -]){2,}\d{4}\b|••••/i,
];
function plain(value = "") {
  if (privateMarker.test(value) || unsafe.some((pattern) => pattern.test(value))) return "";
  return value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\bQBO\b/g, "QuickBooks");
}

function stamp(value?: string) {
  return value &&
    /^\d{4}-\d\d-\d\d(?:T[\d:.]+(?:Z|[+-]\d\d:\d\d)?)?$/.test(value) &&
    Number.isFinite(Date.parse(value))
    ? value
    : null;
}

function opaque(value: string) {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

function connectEntries(output: string) {
  const { loops, decisions, resolved } = decode(output);
  const covered = new Set(resolved);
  for (const decision of decisions) if (decision.loopId) covered.add(decision.loopId);
  const entries: TodayEntry[] = [];
  for (const row of [...decisions, ...loops.filter((loop) => !covered.has(loop.id))]) {
    if (
      row.private ||
      [
        row.client,
        row.title,
        row.detail,
        row.status,
        row.fix,
        row.changes,
        row.unchecked,
        ...(row.facts ?? []),
      ].some((field) => field && privateMarker.test(field))
    )
      continue;
    const unchecked = plain(row.unchecked);
    const reply = stamp(row.replyAt);
    const at = stamp(row.at);
    entries.push({
      ...emptyEntry,
      id: "connect:" + opaque(row.id),
      client: plain(row.client),
      title: plain(row.title) || "Check this item in Connect",
      status: reply && !row.outcome ? "Client replied" : plain(row.status),
      detail: plain(row.detail),
      area: row.outcome ? "done" : row.needs || reply ? "needs" : "working",
      nextAction: unchecked,
      nextAt: stamp(row.due),
      lastAt: at,
      machine: "Mavis",
      destination: "Connect",
      triage: {
        ...(row.outcome ? { outcome: row.outcome } : {}),
        clientCode: plain(row.clientCode),
        priority: plain(row.priority) || "normal",
        cadence: plain(row.cadence),
        revision: opaque(JSON.stringify([row.revision, at, reply])),
        threadId:
          row.threadId &&
          /^[\w:-]+$/.test(row.threadId) &&
          !/^(?:T-[a-z0-9]{3,}|\d{9,})$|\b(?:private|token|password|secret)\b/i.test(row.threadId)
            ? row.threadId
            : "",
        fix: plain(row.fix),
        changes: plain(row.changes),
        unchecked,
        facts: row.facts?.map(plain).filter(Boolean) ?? [],
      },
    });
  }
  return entries;
}

export async function readConnectTriage(read = execute) {
  const output = await read("/usr/bin/python3", ["-I", "-B", "-c", projection]);
  return { entries: connectEntries(output), unavailable: [] };
}
