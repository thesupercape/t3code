// oxlint-disable-next-line effecttsgo/node-builtin-import -- Opaque, one-use undo receipts stay inside this server.
import * as NodeCrypto from "node:crypto";
import type { TriageChange, TriageHeldBack } from "@t3tools/contracts";
import { execute } from "./TodayT3.ts";

// A check dismisses only the follow-up. An answer records Christine's decision for the owner.
// Neither action moves money, edits QuickBooks, sends client email, or claims verified proof.
// Use the same transaction, validation and compare-before-write as live_review.
const writer = String.raw`
import json, sqlite3, sys, re, hashlib, uuid
from pathlib import Path
from datetime import date, datetime, time, timedelta, timezone
root=Path.home()/'Codex_Workroom/Projects/FrontDesk'
sys.path.insert(0,str(root))
import orla_loops as loops
change=json.load(sys.stdin)
action=change['action']
ACTING_OWNERS=('Orla','Millie','Tricia','Wanda','Micky')
QUEUE_KIND='triage_answer_queue'
QUEUE_DONE='Each triage answer or question from Christine is acted on and updated with proof.'
fields=('status','decision','owner','owner_thread_id','needs_clarification','summary','snooze_until','proof_text','decision_prompt')

def require(ok):
    if not ok: raise ValueError('Refresh Connect')

def clean_owner(raw):
    val=(raw or '').strip()
    return val if val in ACTING_OWNERS else 'Orla'

def create_item_handoff(db, owner, title, summary, at_iso, workroom_task='', due_source=''):
    qid='triage-handoff-'+uuid.uuid4().hex[:12]
    require(db.execute('SELECT 1 FROM orla_loops WHERE id=?',(qid,)).fetchone() is None)
    new_row=dict(
        id=qid,client_code='RSQ',client_name='RSQ Internal',title=title[:220],
        status='watching',priority='normal',due_at='',owner_thread_id=owner,
        summary=summary[:15000],proof_text='',proof_uri='',decision_prompt='',snooze_until='',
        created_at=at_iso,updated_at=at_iso,owner=owner,client_id=None,
        work_kind=QUEUE_KIND,done_looks_like=QUEUE_DONE,done_source='known',
        needs_clarification=0,decision='',confirmed_at='',due_source=due_source,workroom_task=workroom_task,
    )
    if 'action_owner' in getattr(loops, 'COLUMNS', ()):
        new_row['action_owner']=owner
    loops.validate(new_row)
    loops.save_row(db,new_row)
    return dict(queueId=qid,queueUpdatedAt=at_iso)

def undo_item_handoff(db, meta):
    if not meta:
        return
    qid=meta['queueId']
    cur=db.execute('SELECT * FROM orla_loops WHERE id=?',(qid,)).fetchone()
    require(cur is not None and cur['work_kind']==QUEUE_KIND and cur['updated_at']==meta['queueUpdatedAt'])
    db.execute('DELETE FROM orla_loops WHERE id=? AND work_kind=?',(qid,QUEUE_KIND))

keys_raw=change['keys']
card_db_path=Path.home()/'Codex_Workroom/task_evidence/558-dragon/answers.sqlite'
frontdesk_uri=(root/'var/frontdesk.db').as_uri()+'?mode=rw'

# Chat-only decision cards write ONLY to frontdesk.db (single-DB atomic, zero race with live_review).
if action=='undo' and change.get('kind') in ('card','card_ask'):
    db=sqlite3.connect(frontdesk_uri,uri=True,timeout=4)
    db.row_factory=sqlite3.Row
    with db:
        db.execute('BEGIN IMMEDIATE')
        for _, before in change['restore'].items():
            undo_item_handoff(db, before.get('queue'))
    print(json.dumps(dict(kind=change['kind'],restore={})))
    sys.exit(0)

if keys_raw and all(k.startswith('card:') for k in keys_raw):
    require(len(keys_raw)==1 and action in ('answer','ask'))
    card_key=keys_raw[0]
    card_hash, ver_hash = card_key[5:].split('.', 1)
    sys.path.insert(0, str(Path.home()/'Codex_Workroom/Automation_Harnesses/fix_review'))
    import live_review as review
    now_dt=datetime.now(timezone.utc)
    rows, needs, payroll, chats = review.sources(review.UI, now_dt)
    cards, _ = review.build(rows, needs, payroll, chats, now_dt,
        review.brief.reviewed(review.UI/'runtime/morning-wording.json'),
        review.brief.reviewed(review.PRIVATE/'wording.json'), review.routes(review.OLD, review.CHAT), {})
    wording=review.brief.reviewed(review.PRIVATE/'presentation.json')
    target=None
    for c in cards:
        if c['kind']=='chat':
            review.present(c, wording)
            if hashlib.sha256(c['id'].encode()).hexdigest()==card_hash and hashlib.sha256(c['version'].encode()).hexdigest()==ver_hash:
                target=c
                break
    require(target is not None)
    text_val=(change.get('reply') if action=='answer' else change.get('note')) or ''
    note_val=(change.get('note') or '').strip() if action=='answer' else ''
    answer_text=(text_val.strip() + (': ' + note_val if note_val else '')).strip()
    require(bool(answer_text) and len(answer_text)<=1000)
    loops.check_text(dict(answer=answer_text))
    target_owner=clean_owner(change.get('routeTo'))
    raw_rev=str(target.get('revision') or '').strip()
    card_period=raw_rev[:7] if re.match(r'^\d{4}-\d\d-\d\d', raw_rev) else ''
    if card_db_path.is_file():
        ro=sqlite3.connect(card_db_path.as_uri()+'?mode=ro',uri=True,timeout=4)
        try:
            for old_ver, old_due, old_rev in ro.execute(
                "SELECT version, json_extract(snapshot,'$.due'), json_extract(snapshot,'$.revision') FROM answers WHERE id=?",
                (target['id'],),
            ):
                old_ref=str(old_due or old_rev or '')
                old_period=old_ref[:7] if re.match(r'^\d{4}-\d\d', old_ref) else ''
                if old_ver==target['version'] or (card_period and old_period==card_period) or (not card_period):
                    require(False)
        finally:
            ro.close()
    at_now=loops.stamp()
    stamp_ct=datetime.now(loops.CENTRAL).strftime('%b %-d, %-I:%M %p CT')
    client_label=(target.get('client') or 'General').strip()
    question_ref=str(target.get('question') or '')
    ans_marker='card-ans:'+target['id'][:32]+'.'+target['version'][:32]
    if action=='answer':
        wm_task=ans_marker
        due_src=f"card-ans|{target['id']}|{target['version']}|{card_period}"
        h_title=f"Act on Christine's triage answer: {client_label}"
        h_summary=f"[Answer {stamp_ct}] {client_label} (chat card) · {question_ref[:240]} -> {answer_text}"
    else:
        wm_task='card-ask:'+target['id'][:32]+'.'+target['version'][:32]
        due_src=f"card-ask|{target['id']}|{target['version']}|{target_owner}|{stamp_ct}"
        h_title=f"Reply to Christine's triage question: {client_label}"
        h_summary=f"Triage question (asked {target_owner} at {stamp_ct}): {answer_text}\nCard: {question_ref[:240]}"
    loops.check_text(dict(title=h_title,summary=h_summary))
    db=sqlite3.connect(frontdesk_uri,uri=True,timeout=4)
    db.row_factory=sqlite3.Row
    with db:
        db.execute('BEGIN IMMEDIATE')
        require(db.execute(
            'SELECT 1 FROM orla_loops WHERE work_kind=? AND workroom_task=?',
            (QUEUE_KIND, ans_marker),
        ).fetchone() is None)
        q_meta=create_item_handoff(db, target_owner, h_title, h_summary, at_now,
                                   workroom_task=wm_task, due_source=due_src)
    print(json.dumps(dict(kind='card' if action=='answer' else 'card_ask',restore={card_key:dict(queue=q_meta)})))
    sys.exit(0)

# Loop writes and per-item owner handoffs commit atomically inside frontdesk.db alone.
db=sqlite3.connect(frontdesk_uri,uri=True,timeout=4)
db.row_factory=sqlite3.Row
def key(r):
    return hashlib.sha256(('loop:'+r['id']+'@'+r['updated_at']).encode()).hexdigest()
receipt={}
# Lock the mail tracker with the ledger during compare-and-update. No mail table
# is modified. Use the same client-scoped reply lookup as the board projection.
events=db.execute("select 1 from sqlite_master where name='orla_events'").fetchone()
if events:
    sys.path.insert(0,str(root/'ui'))
    from orla_records import mail_sources
    from mail_draft_routes import registry
    db.execute('ATTACH DATABASE ? AS tracker',(Path(registry.registry_path()).as_uri()+'?mode=rw',))
with db:
    db.execute('BEGIN IMMEDIATE')
    rows={key(r):dict(r) for r in db.execute('select * from orla_loops')}
    keys=[k.split('.')[0] for k in keys_raw]
    require(keys and len(keys)==len(set(keys)))
    require(len(keys)==1 or action in ('settle','undo'))
    if len(keys)>1:
        clients={r['client_id'] for r in (rows[k] for k in keys)}
        require(len(clients)==1 and all(clients))
    for k,version in zip(keys,keys_raw):
        row=rows[k]
        reply=''
        if events:
            mail=db.execute("select e.*,l.client_id from main.orla_events e join main.orla_loops l on e.loop_id=l.id where e.loop_id=? and e.source='mail'",(row['id'],))
            reply=max((s['at'] for event in mail for s in mail_sources(db,event) if s['label']=='Latest reply'),default='')
        require(hashlib.sha256(reply.encode()).hexdigest()==version.split('.')[2])
        before={f:row[f] for f in fields}
        q_meta=None
        if action=='undo':
            saved_before=change['restore'][version]
            if 'row' in saved_before:
                row.update(saved_before['row'])
                undo_item_handoff(db, saved_before.get('queue'))
            else:
                row.update(saved_before)
        else:
            require(row['status'] in ('watching','ready_for_signoff') and row['decision']!='not_needed')
            require(row['work_kind'] not in ('triage_reconcile_queue',QUEUE_KIND,'triage_cleanup_queue'))
            if action=='settle':
                loops.require_update_review(row)
                row.update(status='parked',decision='not_needed',needs_clarification=0,snooze_until='')
            elif action in ('answer','ask'):
                require(row['owner']=='Christine' or row['status']=='ready_for_signoff')
                body=(change.get('reply') if action=='answer' else change.get('note')) or ''
                extra=(change.get('note') or '').strip() if action=='answer' else ''
                text=(body.strip() + (': ' + extra if extra else '')).strip()
                require(bool(text) and len(text)<=1000)
                loops.check_text(dict(text=text))
                target_owner=clean_owner(change.get('routeTo') or row.get('action_owner'))
                at_now=loops.stamp()
                stamp_ct=datetime.now(loops.CENTRAL).strftime('%b %-d, %-I:%M %p CT')
                question_ref=row['decision_prompt'] or row['title']
                client_label=row['client_name'] or row['client_code'] or 'General'
                demoted_summary=re.sub(
                    r'^(Triage (?:answer|question|reply) \([^)\r\n]+\):|Triage: (?:Waiting on (?:Client|Vendor)|On hold \(Not now\)) until [0-9-]{10})',
                    r'Previous \1',row['summary'],flags=re.M)
                if action=='answer':
                    summary_line=f'Triage answer ({stamp_ct} · sent to {target_owner}): {text}'
                    next_summary=summary_line + ('\n' + demoted_summary if demoted_summary else '')
                    require(len(next_summary)<=15000)
                    row['summary']=next_summary
                    proof_entry=f"{at_now} · Christine (answer for {target_owner}) · {question_ref}\n{text}"
                    next_proof=(row['proof_text'] + '\n' if row['proof_text'] else '') + proof_entry
                    require(len(next_proof)<=15000)
                    row['proof_text']=next_proof
                    row.update(status='watching',owner=target_owner,decision_prompt='',needs_clarification=0,snooze_until='')
                    if row['owner_thread_id'] in loops.OWNERS:
                        row['owner_thread_id']=target_owner
                    h_title=f"Act on Christine's triage answer: {client_label}"
                    h_summary=f"[Answer {stamp_ct}] {client_label} (item {row['id']}) · {question_ref[:240]} -> {text}"
                else:
                    # Asking a question keeps the item on Christine's Needs you list waiting for a reply.
                    # Demote earlier triage headers in place and refuse overflow instead of truncating history.
                    summary_line=f'Triage question (asked {target_owner} at {stamp_ct}): {text}'
                    next_summary=summary_line + ('\n' + demoted_summary if demoted_summary else '')
                    require(len(next_summary)<=15000)
                    row['summary']=next_summary
                    proof_entry=f"{at_now} · Christine (question for {target_owner}) · {question_ref}\n{text}"
                    next_proof=(row['proof_text'] + '\n' if row['proof_text'] else '') + proof_entry
                    require(len(next_proof)<=15000)
                    row['proof_text']=next_proof
                    row.update(status='ready_for_signoff',owner='Christine',snooze_until='')
                    h_title=f"Reply to Christine's triage question: {client_label}"
                    h_summary=f"[Question {stamp_ct}] {client_label} (item {row['id']}) · {question_ref[:240]} -> {text}"
                loops.check_text(dict(title=h_title,summary=h_summary))
                q_meta=create_item_handoff(db, target_owner, h_title, h_summary, at_now)
            elif action=='defer':
                require(row['owner']=='Christine' or row['status']=='ready_for_signoff')
                require(row['priority'] not in ('urgent','today') and row['work_kind']!='access_alert')
                require(not re.search(r'\b(?:sign-in|sign in|login|unauthorized|security\s+alert|suspicious|fraud|compromised|break-in)\b',
                                      (row['decision_prompt'] or '') + ' ' + (row['title'] or ''), re.I))
                today_ct=datetime.now(loops.CENTRAL).date()
                due_day=None
                if row['due_at']:
                    try:
                        due_day=date.fromisoformat(row['due_at'][:10])
                    except ValueError:
                        due_day=None
                if due_day is not None:
                    require(due_day > today_ct + timedelta(days=2))
                until_raw=change.get('until') or ''
                day=date.fromisoformat(until_raw[:10])
                require(day>=today_ct)
                if len(until_raw)==10:
                    wake_dt=datetime.combine(day, time(8, 0), tzinfo=loops.CENTRAL).astimezone(timezone.utc)
                    row['snooze_until']=wake_dt.isoformat()
                else:
                    row['snooze_until']=loops.instant(until_raw).isoformat()
                note=(change.get('note') or '').strip()
                if note:
                    require(len(note)<=400)
                    loops.check_text(dict(note=note))
                row['summary']=re.sub(r'\ATriage: On hold \(Not now\) until [0-9-]{10}(?: · [^\n]*)?\n?','',row['summary'],count=1)
                hold_line=f"Triage: On hold (Not now) until {day.isoformat()}" + (f" · {note}" if note else "")
                row['summary']=(hold_line + ('\n' + row['summary'] if row['summary'] else ''))[:15000]
            elif action=='unsnooze':
                require(row['owner']=='Christine' or row['status']=='ready_for_signoff')
                require(bool(row['snooze_until']))
                row['snooze_until']=''
                row['summary']=re.sub(r'\ATriage: On hold \(Not now\) until [0-9-]{10}(?: · [^\n]*)?\n?','',row['summary'],count=1)
            else:
                if action=='return':
                    require(row['owner']=='Client contact')
                    row.update(owner='Christine',status='ready_for_signoff')
                else:
                    require(action=='wait' and change['who'] in ('Client','Vendor'))
                    day=date.fromisoformat(change['date'])
                    require(day.isoformat()==change['date'] and day>=datetime.now(loops.CENTRAL).date())
                    row.update(owner='Client contact',status='watching')
                if row['owner_thread_id'] in loops.OWNERS: row['owner_thread_id']=row['owner']
                row['summary']=re.sub(r'\ATriage: Waiting on (Client|Vendor) until [0-9-]{10}\n', '', row['summary'], count=1)
                if action=='wait':
                    row['summary']='Triage: Waiting on '+change['who']+' until '+change['date']+'\n'+row['summary']
        row['updated_at']=loops.stamp()
        loops.validate(row)
        columns=(*fields,'updated_at')
        db.execute('UPDATE orla_loops SET '+','.join(f+'=:'+f for f in columns)+' WHERE id=:id',row)
        saved=loops.current(db,row['id'],row['updated_at'])
        require(all(saved[f]==row[f] for f in columns))
        receipt[key(row)+'.'+version.split('.',1)[1]]=dict(row=before,queue=q_meta) if q_meta else before
print(json.dumps(dict(kind='loop',restore=receipt)))
`;

const cleanupSyncer = String.raw`
import hashlib, json, sqlite3, sys
from pathlib import Path
root=Path.home()/'Codex_Workroom/Projects/FrontDesk'
sys.path.insert(0,str(root))
import orla_loops as loops
items=json.load(sys.stdin)
ACTING_OWNERS=('Orla','Millie','Tricia','Wanda','Micky')
KIND='triage_cleanup_queue'
DONE='The held-back triage item is repaired and passes the pre-display check.'
db=sqlite3.connect((root/'var/frontdesk.db').as_uri()+'?mode=rw',uri=True,timeout=4)
db.row_factory=sqlite3.Row
at_iso=loops.stamp()
active_ids=set()
with db:
    db.execute('BEGIN IMMEDIATE')
    for item in items:
        raw_id=str(item.get('id') or '').strip()
        if not raw_id:
            continue
        owner=item.get('owner') if item.get('owner') in ACTING_OWNERS else 'Orla'
        client=(item.get('client') or 'General').strip()
        reason=(item.get('reason') or 'Needs cleanup').strip()
        detail=(item.get('detail') or '').strip()
        short_id=hashlib.sha256(raw_id.encode()).hexdigest()[:12]
        qid='triage-cleanup-'+short_id
        active_ids.add(qid)
        title=f"Fix held-back triage item: {client} ({reason})"[:220]
        summary=f"Held-back item {short_id} for {client} ({reason}): {detail}" if detail else f"Held-back item {short_id} for {client}: {reason}"
        loops.check_text(dict(title=title,summary=summary))
        existing=db.execute('SELECT * FROM orla_loops WHERE id=?',(qid,)).fetchone()
        if existing:
            existing=dict(existing)
            if not (existing['work_kind']==KIND and existing['client_code']=='RSQ'):
                continue
            if (existing['status']=='watching' and existing['owner']==owner
                    and existing.get('action_owner', owner)==owner
                    and existing['title']==title and existing['summary']==summary[:15000]):
                continue
            updated=dict(existing,title=title,status='watching',decision='',owner=owner,owner_thread_id=owner,
                         summary=summary[:15000],updated_at=at_iso)
            if 'action_owner' in existing:
                updated['action_owner']=owner
            loops.validate(updated)
            loops.save_row(db,updated)
        else:
            new_row=dict(
                id=qid,client_code='RSQ',client_name='RSQ Internal',title=title,
                status='watching',priority='normal',due_at='',owner_thread_id=owner,
                summary=summary[:15000],proof_text='',proof_uri='',decision_prompt='',snooze_until='',
                created_at=at_iso,updated_at=at_iso,owner=owner,client_id=None,
                work_kind=KIND,done_looks_like=DONE,done_source='known',
                needs_clarification=0,decision='',confirmed_at='',due_source='',workroom_task='',
            )
            if 'action_owner' in getattr(loops, 'COLUMNS', ()):
                new_row['action_owner']=owner
            loops.validate(new_row)
            loops.save_row(db,new_row)
    # Park any previously tracked cleanup rows that are no longer held back.
    for old in db.execute("SELECT * FROM orla_loops WHERE work_kind=? AND client_code='RSQ' AND status!='parked'",(KIND,)).fetchall():
        if old['id'] not in active_ids:
            updated=dict(old,status='parked',decision='not_needed',
                         summary='Held-back triage item is now clear.',updated_at=at_iso)
            loops.validate(updated)
            loops.save_row(db,updated)
print('ok')
`;

type StoredReceipt = { kind: "loop" | "card" | "card_ask"; restore: Record<string, unknown> };
const history = new Map<string, StoredReceipt>();
export async function writeTriage(change: TriageChange, run = execute) {
  const saved = change.action === "undo" ? history.get(change.token) : undefined;
  if (change.action === "undo" && !saved) return null;
  const input = saved
    ? { action: "undo", kind: saved.kind, keys: Object.keys(saved.restore), restore: saved.restore }
    : change;
  const output = await run(
    "/usr/bin/python3",
    ["-I", "-B", "-c", writer],
    JSON.stringify(input),
    30000,
  );
  const parsed = JSON.parse(output) as StoredReceipt;
  if (change.action === "undo") {
    history.delete(change.token);
    return "restored";
  }
  const token = NodeCrypto.randomUUID();
  history.set(token, parsed);
  if (history.size > 100) history.delete(history.keys().next().value!);
  return token;
}

export async function syncHeldBackQueues(items: readonly TriageHeldBack[], run = execute) {
  await run("/usr/bin/python3", ["-I", "-B", "-c", cleanupSyncer], JSON.stringify(items), 15000);
}
