// oxlint-disable-next-line effecttsgo/node-builtin-import -- Hash local identifiers before returning Today snapshots.
import * as NodeCrypto from "node:crypto";
import {
  TriageAnswer,
  TriagePriorityFields,
  type TodayEntry,
  type TriageHeldBack,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { centralDay, emptyEntry, execute } from "./TodayT3.ts";
import { evaluateWaitingReturn } from "./TodayWaitingReturn.ts";
import { applyTriageEnrichment, detectExternalBlocker } from "./TodayTriageEnrich.ts";
export { detectExternalBlocker };

// Use the same read-only projection and reviewed wording as /dragon-review/live-cards.
// Review.page also includes private history and opens a writable database. Read just
// the saved identities and sibling revisions, never start the review service.
const projection = `
import json, sys, re
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0, str(Path.home()/'Codex_Workroom/Automation_Harnesses/fix_review'))
try:
    import live_review as review
    import triage_priority
except ModuleNotFoundError as exc:
    if exc.name != 'triage_priority':
        raise
    # Newer orla_records imports the helper during live_review startup. Let it
    # add no ranking fields so the same legacy eligibility checks still run.
    if 'live_review' not in sys.modules:
        from types import ModuleType
        legacy = ModuleType('triage_priority')
        legacy.decision_priority = lambda *args, **kwargs: {}
        legacy.classify_decision = lambda *args, **kwargs: None
        legacy.deadline = lambda row: row.get('due_at')
        sys.modules['triage_priority'] = legacy
        import live_review as review
    triage_priority = None
decision_priority = getattr(triage_priority, 'decision_priority', None)
deadline = getattr(triage_priority, 'deadline', None)

now = datetime.now(timezone.utc)
now_year = now.astimezone(review.loops.CENTRAL).year
def _parse_ct_stamp(text):
    val = (text or '').strip()
    for fmt in ('%Y-%m-%d %H:%M', '%Y-%m-%dT%H:%M', '%Y %b %d, %I:%M %p CT'):
        try:
            src = f'{now_year} {val}' if fmt.startswith('%Y %b') else val
            return datetime.strptime(src, fmt)
        except ValueError:
            pass
    return None

def _reply_not_before(ask_at, rep_at):
    a_dt, r_dt = _parse_ct_stamp(ask_at), _parse_ct_stamp(rep_at)
    if a_dt is None or r_dt is None:
        return False
    if (a_dt - r_dt).days > 180:
        r_dt = r_dt.replace(year=r_dt.year + 1)
    elif (r_dt - a_dt).days > 180:
        a_dt = a_dt.replace(year=a_dt.year + 1)
    return r_dt >= a_dt

def _latest_matching_reply(summary, ask_owner, ask_at):
    best_dt, best_text = None, ''
    for m_r in re.finditer(r'^Triage reply \\((Orla|Millie|Tricia|Wanda|Micky) at ([^)\\r\\n]+)\\):\\s*(.+)$', summary or '', re.M):
        if m_r.group(1) != ask_owner or not _reply_not_before(ask_at, m_r.group(2)):
            continue
        r_dt = _parse_ct_stamp(m_r.group(2))
        if best_dt is None or (r_dt is not None and r_dt >= best_dt):
            best_dt, best_text = r_dt, m_r.group(3).strip()
    return best_text

rows, needs, payroll, chats = review.sources(review.UI, now)
saved_ids, saved_versions, saved_periods, revisions, answered_history, card_questions = set(), {}, {}, {}, [], {}
with closing(review.read_db(review.PRIVATE/'answers.sqlite')) as db:
    for row in db.execute("SELECT id, version, next_revision, json_extract(snapshot,'$.key'), json_extract(snapshot,'$.original'), json_extract(snapshot,'$.client'), json_extract(snapshot,'$.question'), json_extract(snapshot,'$.due'), json_extract(snapshot,'$.revision'), saved FROM answers"):
        saved_ids.add(row[0])
        if row[1]:
            saved_versions.setdefault(row[0], set()).add(row[1])
        card_ref_date = row[7] or row[8] or ''
        ans_period = card_ref_date[:7] if re.match(r'^\\d{4}-\\d\\d', str(card_ref_date)) else ''
        if ans_period:
            saved_periods.setdefault(row[0], set()).add(ans_period)
        if row[2]:
            revisions[row[3], row[2]] = row[4]
        if row[5] and row[6]:
            answered_history.append(dict(client=row[5], question=row[6], due=(card_ref_date if ans_period else (row[9] or ''))))
for past in review.past_answers(review.OLD):
    if past.get('client') and past.get('question'):
        answered_history.append(dict(client=past['client'], question=past['question'], due=(past.get('due') or past.get('saved') or past.get('at') or '')))
try:
    with closing(review.read_db(review.UI/review.brief.today.STORE)) as db:
        cols = {c[1] for c in db.execute("PRAGMA table_info(needs)")}
        ts_col = 'updated_at' if 'updated_at' in cols else ('created_at' if 'created_at' in cols else "''")
        for client, question, when in db.execute(f"SELECT client, question, {ts_col} FROM needs WHERE status='answered'"):
            if client and question:
                answered_history.append(dict(client=client, question=question, due=(when or '')))
except Exception:
    pass
cards, resolved = review.build(rows, needs, payroll, chats, now,
    review.brief.reviewed(review.UI/'runtime/morning-wording.json'),
    review.brief.reviewed(review.PRIVATE/'wording.json'), review.routes(review.OLD, review.CHAT), revisions)
lookup = [dict(c, question=q) for c in cards if c['kind'] != 'chat' for q in {c['action'], c['question']}]
saved_ids.update(review.answered_elsewhere(review.CHAT, lookup))
wording = review.brief.reviewed(review.PRIVATE/'presentation.json')
today = now.astimezone(review.brief.CENTRAL).date().isoformat()
cadences = {}
mail_subjects = {}
with closing(review.read_db(review.UI.parent/'var/frontdesk.db')) as db:
    for client_id, body in db.execute("SELECT project_id, json_extract(body, '$.client_info.services') FROM client_properties"):
        active = {s['cadence'] for s in json.loads(body or '[]')
                  if s.get('status') == 'confirmed' and s.get('state') == 'Active'
                  and s.get('kind') == 'Books' and s.get('scope') in ('team', 'shared')
                  and s.get('effective_on','') <= today and (not s.get('end_on') or s['end_on'] >= today)}
        cadences[client_id] = next((f for f in ('Monthly','Quarterly','Annually') if f in active), '')
    try:
        mail_threads = list(db.execute("SELECT loop_id, thread FROM orla_events WHERE source='mail'"))
    except Exception:
        mail_threads = []
    try:
        for ds, summ in db.execute("SELECT due_source, summary FROM orla_loops WHERE work_kind='triage_answer_queue' AND (due_source LIKE 'card-ans|%' OR due_source LIKE 'card-ask|%') ORDER BY created_at ASC, rowid ASC"):
            parts = (ds or '').split('|')
            if parts[0] == 'card-ans' and len(parts) >= 3:
                cid, cver = parts[1], parts[2]
                saved_versions.setdefault(cid, set()).add(cver)
                if len(parts) >= 4 and re.match(r'^\\d{4}-\\d\\d$', parts[3]):
                    saved_periods.setdefault(cid, set()).add(parts[3])
            elif parts[0] == 'card-ask' and len(parts) >= 5:
                cid, cver, a_owner, a_at = parts[1], parts[2], parts[3], parts[4]
                m_q = re.search(r'^Triage question \\([^)\\r\\n]+\\):\\s*(.+)$', summ or '', re.M)
                rep_text = _latest_matching_reply(summ, a_owner, a_at)
                card_questions[(cid, cver)] = dict(owner=a_owner, at=a_at, note=(m_q.group(1).strip() if m_q else ''), reply=rep_text)
    except Exception:
        pass
if mail_threads:
    try:
        with closing(review.read_db(Path(review.brief.registry.registry_path()))) as mdb:
            for loop_id, tkey in mail_threads:
                subj = mdb.execute("SELECT subject_summary FROM needs_reply WHERE thread_key=?", (tkey,)).fetchone()
                if subj and subj[0]:
                    mail_subjects.setdefault(loop_id, []).append(subj[0])
    except Exception:
        pass
def is_private(source):
    return bool(source.get('private') or source.get('is_private') or
                any('[private]' in str(source.get(k,'')).lower()
                    for k in ('title','summary','action','question','decision_prompt','changed','left','proof_text')))

try:
    from triage_stale import stale_ids
    stale = stale_ids(rows)
except Exception:
    stale = set()
def still_snoozed(value):
    if re.fullmatch(r'\\d{4}-\\d\\d-\\d\\d', value):
        return value > today
    return review.loops.instant(value) > now

def priority_fields(row, question=None):
    rec = row['record']
    # A sibling may narrow the ask, but must retain the original prompt,
    # evidence and pre-redaction vetoes on the verified record.
    if question == (row.get('done_looks_like') or '') + ' Does that cover it?':
        question = ''
    if decision_priority and (question is not None or 'eligible' not in rec):
        rank = decision_priority(row, now, question=question)
    else:
        rank = rec
    eligible = (row['owner'] == 'Christine' and row['status'] in ('watching','ready_for_signoff')
                and not rec['answered'] and row['decision'] not in ('not_needed','dismissed')
                and rec.get('eligible', True) and rank.get('eligible', rec['needs_me']))
    if eligible and 'eligible' not in rank:
        if row['snooze_until'] and still_snoozed(row['snooze_until']):
            eligible = False
        for day in re.findall(r'^Triage: (?:Waiting on (?:Client|Vendor)|On hold \\(Not now\\)) until (\\d{4}-\\d\\d-\\d\\d)\\b', row['summary'], re.M):
            try:
                if still_snoozed(day):
                    eligible = False
            except ValueError:
                eligible = False
    if not eligible:
        return dict(eligible=False)
    fields = dict(eligible=True, priorityKind=rank.get('priority_kind'),
                  checkRequired=bool(rank.get('check_required')))
    if rank.get('priority_tier'):
        fields['priorityTier'] = rank['priority_tier']
    if rank.get('sort_key'):
        fields['sortKey'] = rank['sort_key']
    return fields

def sibling_priority(row, card):
    action = card['action']
    rec = row['record']
    shown = review.masked(action)
    default = shown if shown.endswith('?') else 'How should we handle this? ' + shown
    question = action if card['question'] == default else card['question']
    if rec.get('verified_draft'):
        # Only a displayed handoff from the verified wording may borrow the hidden review request.
        handoff = question.strip().rstrip('.!?')
        if re.fullmatch(r'(?:please )?(?:open in outlook|(?:open|review) (?:the )?draft(?: in outlook)?)', handoff, re.I):
            parts = re.split(r'(?<=[.!?])\\s+|\\n+', rec['left'].strip())
            if any(part.rstrip('.!?') == handoff for part in parts):
                return priority_fields(row)
        # The classifier also inherits the request when the question equals the entire record text.
        row = dict(row, record=dict(rec, draft_review_requested=False))
    return priority_fields(row, question)

source_rows = {r['id']: r for r in rows}
decisions = []
loops = {}
for r in rows:
    dismissed = r.get('decision') in ('not_needed', 'dismissed')
    if r['status'] == 'parked' and not dismissed:
        continue
    snoozed_until = ''
    if r['snooze_until'] and still_snoozed(r['snooze_until']):
        snoozed_until = r['snooze_until']
    rec = r['record']
    outcome = ('proved_done' if r['status']=='proved_done' else
               'not_needed' if dismissed else 'answered' if rec['answered'] else '')
    if outcome and (r.get('decision_prompt') or r.get('title')):
        answered_history.append(dict(
            client=r['client_name'] or r['client_code'],
            question=r.get('decision_prompt') or r.get('title'),
            due=r.get('due_at') or r.get('updated_at') or '',
            loopId='loop:'+r['id'],
        ))
    wait = re.match(r'^Triage: Waiting on (Client|Vendor) until ([0-9-]{10})$',r['summary'],re.M) if r['owner']=='Client contact' else None
    summary_text = r['summary'] or ''
    acting_owner = ''
    for col in ('action_owner', 'acting_owner', 'next_owner', 'handler'):
        val = (r.get(col) or '').strip()
        if val in ('Orla', 'Millie', 'Tricia', 'Wanda', 'Micky'):
            acting_owner = val
            break
    if not acting_owner:
        m_owner = re.search(r'^(?:Acting owner|Owner after answer|Next owner|Assigned owner):\\s*(Orla|Millie|Tricia|Wanda|Micky)\\b', summary_text, re.I | re.M)
        if m_owner:
            acting_owner = m_owner.group(1).capitalize()
    if not acting_owner and r['owner'] in ('Orla', 'Millie', 'Tricia', 'Wanda', 'Micky'):
        acting_owner = r['owner']
    m_yes = re.search(r'^Yes:\\s*(.+)$', summary_text, re.M)
    m_no = re.search(r'^No:\\s*(.+)$', summary_text, re.M)
    yes_effect = (r.get('yes_effect') or (m_yes.group(1).strip() if m_yes else '')).strip()
    no_effect = (r.get('no_effect') or (m_no.group(1).strip() if m_no else '')).strip()
    m_ask = re.search(r'^Triage question \\(asked (Orla|Millie|Tricia|Wanda|Micky) at ([^)\\r\\n]+)\\):\\s*(.+)$', summary_text, re.M)
    matched_reply = _latest_matching_reply(summary_text, m_ask.group(1), m_ask.group(2)) if m_ask else ''
    m_ans = re.search(r'^Triage answer \\(([^)·\\r\\n]+?)(?:\\s*·\\s*sent to (Orla|Millie|Tricia|Wanda|Micky))?\\):\\s*(.+)$', summary_text, re.M)
    m_nudge = re.search(r'^Triage nudge \\(([^)·\\r\\n]+?)\\s*·\\s*asked (Orla|Millie|Tricia|Wanda|Micky)[^)\\r\\n]*\\):', summary_text, re.M)
    m_due_return = re.search(r'^Triage: Follow-up due \\(([^)\\r\\n]+)\\)', summary_text, re.M)
    manual_return = bool(re.search(r'^Triage: Returned to Needs you \\([^)\\r\\n]+\\)', summary_text, re.M))
    title=r['title']
    # Only recover a single broken amount from a unique complete value on that record.
    broken=list(re.finditer(r'(?<!\\S)(?:,[0-9]{3})+(?:[.][0-9]{2})?(?![0-9]|[,.][0-9])',title))
    if len(broken)==1:
        amounts=set(re.findall(r'[$][0-9]{1,3}(?:,[0-9]{3})+(?:[.][0-9]{2})?(?![0-9]|[,.][0-9])',r['summary']))
        part=broken[0]
        if len(amounts)==1 and next(iter(amounts)).endswith(part[0]):
            title=title[:part.start()]+next(iter(amounts))+title[part.end():]
    srcs = rec.get('sources') or []
    newest_src = max(srcs, key=lambda s: s.get('at') or '', default=None)
    source_label = newest_src.get('label', '') if newest_src else ''
    source_at = newest_src.get('at', '') if newest_src else ''
    source_excerpts = [s.get('excerpt', '') for s in srcs if s.get('excerpt')] + mail_subjects.get(r['id'], [])
    checked = re.search(r'^Checked against records: ([0-9T:+.-]+)$', summary_text, re.M)
    row = dict(**priority_fields(r),
        reminderOnly=bool(deadline and r.get('due_at') and not deadline(r)),
        mayBeStale=r['id'] in stale, checkedAt=checked[1] if checked else '',
        readOnly=bool(rec.get('read_only')),owner=r['owner'], actingOwner=acting_owner,
        yesEffect=review.masked(yes_effect) if yes_effect else '',
        noEffect=review.masked(no_effect) if no_effect else '',
        snoozedUntil=snoozed_until,
        askedOwner=m_ask.group(1) if m_ask else '',
        askedAt=m_ask.group(2).strip() if m_ask else '',
        askedSummary=review.masked(m_ask.group(3).strip()) if m_ask else '',
        replyText=review.masked(matched_reply) if matched_reply else '',
        answeredAt=m_ans.group(1).strip() if m_ans else '',
        answeredOwner=(m_ans.group(2) or acting_owner or 'Orla') if m_ans else '',
        answeredText=review.masked(m_ans.group(3).strip()) if m_ans else '',
        nudgedAt=m_nudge.group(1).strip() if m_nudge else '',
        nudgedOwner=m_nudge.group(2) if m_nudge else '',
        followUpDueLabel=review.masked(m_due_return.group(1).strip()) if m_due_return else '',
        manualReturn=manual_return,
        waitingOn=wait[1] if wait else '', remind=wait[2] if wait else '', id='loop:'+r['id'], client=r['client_name'] or r['client_code'], clientCode=r['client_code'],
        title=review.masked(title), actionTitle=review.masked(title), question=review.masked(r.get('decision_prompt') or ''),
        rawQuestion=r.get('decision_prompt') or '', rawTitle=title, rawSummary=summary_text,
        sourceExcerpts=source_excerpts, sourceLabel=source_label, sourceAt=source_at,
        workKind=r.get('work_kind') or '',
        status=rec['label'] or r['status'].replace('_',' '),
        priority=r['priority'], at=r['updated_at'], due=r['due_at'], threadId=r['owner_thread_id'],
        cadence=cadences.get(r['client_id'], ''),
        detail=review.masked(rec['changed']), unchecked=review.masked(rec['left']),
        needs=rec['needs_me'], assignedElsewhere=r['owner']!='Christine',
        outcome=outcome, private=is_private(r) or is_private(rec),
        replyAt=max((s['at'] for s in srcs if s['label']=='Latest reply'), default=''))
    loops[r['id']] = row
resolved_keys = {r['key'] for r in resolved}
for c in cards:
    base = loops.get(c['key']) if c['kind']=='loop' else None
    if c['kind'] != 'chat' and c['id'] in saved_ids:
        if base:
            resolved_keys.add(c['key'])
        continue
    if c['kind']=='loop' and (not base or not base['eligible'] or base['outcome'] or base.get('snoozedUntil')):
        continue
    review.present(c, wording)
    raw_rev = str(c.get('revision') or '').strip()
    card_at = (raw_rev.replace(' ', 'T', 1) if (not base and re.match(r'^\\d{4}-\\d\\d-\\d\\d(?:[T ][\\d:.]+(?:Z|[+-]\\d\\d:\\d\\d)?)?$', raw_rev)) else '')
    card_period = card_at[:7] if len(card_at) >= 7 else ''
    if c['kind'] == 'chat':
        if (c['version'] in saved_versions.get(c['id'], ())
                or (card_period and card_period in saved_periods.get(c['id'], ()))
                or (not card_period and c['id'] in saved_ids)):
            continue
    display = c.get('display', {})
    facts = c['facts'] + [' · '.join(line) for line in display.get('lines', [])]
    cq = card_questions.get((c['id'], c['version'])) if (not base and c['kind']=='chat') else None
    item = dict(base or {})
    if base:
        for field in ('priorityTier','sortKey'):
            item.pop(field, None)
        item.update(sibling_priority(source_rows[c['key']], c))
    item.update(id=base['id'] if base and not c['index'] else 'decision:'+c['id'],
        cardId=c['id'] if (not base and c['kind']=='chat') else '',
        cardVersion=c['version'] if (not base and c['kind']=='chat') else '',
        at=item.get('at') or card_at,
        due=item.get('due') or (c.get('due') or ''),
        askedOwner=cq['owner'] if cq else item.get('askedOwner',''),
        askedAt=cq['at'] if cq else item.get('askedAt',''),
        askedSummary=review.masked(cq['note']) if cq else item.get('askedSummary',''),
        replyText=review.masked(cq['reply']) if (cq and cq.get('reply')) else item.get('replyText',''),
        client=c['client'], title=review.masked(c['question']),
        actionTitle=base['actionTitle'] if base else '',
        question=review.masked(c['question']),
        rawQuestion=c['question'],
        choices=display.get('choices') or [],
        needs=True, private=item.get('private', False) or is_private(c) or is_private(display),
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
def handoffs():
    import re, sqlite3
    path = Path.home()/'.t3/orla/triage-answers.sqlite3'
    try:
        with closing(review.read_db(review.CHAT)) as db:
            local_ids = {r[0] for r in db.execute(
                "select thread_id from orchestration_v2_projection_threads "
                "where thread_id <> 'orla-main'")}
            delegated_ok = {r[0] for r in db.execute("""
                select t.thread_id
                from orchestration_v2_projection_threads t
                join projection_projects p on p.project_id=t.project_id
                where t.thread_id like 'thread:delegated-task:%'
                  and t.archived_at is null and t.deleted_at is null
                  and p.archived_at is null and p.deleted_at is null
                  and lower(coalesce(t.title,'')) not like '%[private]%'
                  and not exists(
                      select 1 from orchestration_v2_projection_messages m
                      where m.thread_id=t.thread_id and lower(coalesce(m.payload_json,'')) like '%[private]%'
                  )
                  and not exists(
                      select 1 from json_each(coalesce(t.payload_json,'{}'),'$.tags')
                      where value='otis-infrastructure'
                  )
                  and not exists(
                      select 1 from json_each(coalesce(p.sections_json,'[]')) s
                      where json_extract(s.value,'$.id')=json_extract(t.payload_json,'$.sectionId')
                        and json_extract(s.value,'$.name')='Otis work'
                  )
            """)}
            for row in (*loops.values(), *decisions):
                tid = (row.get('threadId') or '').strip()
                if tid.startswith('thread:delegated-task:'):
                    if tid in delegated_ok:
                        row['delegatedSafe'] = True
                    else:
                        row['hasLocalThread'] = True
                elif tid in local_ids or tid == 'otis-main' or tid.startswith('thread:subagent:'):
                    row['hasLocalThread'] = True
            if not path.is_file():
                return
            with closing(review.read_db(path)) as saved:
                records = [r[0] for r in saved.execute(
                    "select body from answers where length(body)<=16384 order by rowid desc limit 1000")]
            if not records:
                return
            threaded = []
            for raw in records:
                try:
                    parsed = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(parsed, dict):
                    continue
                if (not parsed.get('threadId') and not parsed.get('projectId')
                        and not parsed.get('sectionId') and not parsed.get('title')
                        and isinstance(parsed.get('item'), str) and parsed['item'].startswith('connect:')):
                    if not any('[private]' in str(parsed.get(k, '')).lower()
                               for k in ('think', 'fix', 'changed', 'unchecked')):
                        yield parsed
                else:
                    threaded.append(raw)
            if not threaded:
                return
            for body, title in db.execute("""
                select a.value, t.title
                from json_each(?) a join orchestration_v2_projection_threads t
                  on t.thread_id=json_extract(a.value,'$.threadId')
                join projection_projects p on p.project_id=t.project_id
                join orchestration_v2_projection_messages u on u.message_id=(
                    select message_id from orchestration_v2_projection_messages
                    where thread_id=t.thread_id and role='user' order by created_at desc limit 1)
                where t.project_id=json_extract(a.value,'$.projectId')
                  and json_extract(t.payload_json,'$.sectionId')=json_extract(a.value,'$.sectionId')
                  and exists (select 1 from json_each(p.sections_json) s
                      where json_extract(s.value,'$.id')=json_extract(a.value,'$.sectionId') and json_extract(s.value,'$.name')<>'Otis work')
                  and t.archived_at is null and t.deleted_at is null
                  and p.archived_at is null and p.deleted_at is null
                  and t.thread_id not in ('orla-main','otis-main')
                  and json_extract(t.payload_json,'$.lineage.relationshipToParent') is not 'subagent'
                  and t.thread_id not like 'thread:delegated-task:%'
                  and json_extract(t.payload_json,'$.delegatedFrom') is null
                  and coalesce(json_extract(t.payload_json,'$.lineage.sideChat'),0)=0
                  and coalesce(json_extract(t.payload_json,'$.lineage.workflowStep'),0)=0
                  and not exists(select 1 from json_each(t.payload_json,'$.tags') where value='otis-infrastructure')
                  and coalesce(json_extract(t.payload_json,'$.snoozedUntil'),'') <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
                  and (json_extract(t.payload_json,'$.createdBy') is not 'agent' or
                      (lower(t.title) not like '/root%' and lower(t.title) not like 'otis repair%'
                      and (json_extract(t.payload_json,'$.lineage.relationshipToParent') is not 'child'
                        or json_extract(t.payload_json,'$.lineage.parentThreadId')='orla-main')))
                  and lower(t.title) not like '%[private]%'
                  and lower(u.payload_json) not like '%[private]%'
                  and u.created_at<=json_extract(a.value,'$.savedAt')
                """, ('['+','.join(threaded)+']',)):
                answer = json.loads(body)
                label = re.sub(r'^\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\s+', '', title).strip()
                if answer.get('title') and answer['title'].casefold()!=label.casefold():
                    continue
                yield answer
    except (sqlite3.Error, ValueError, OSError):
        return

print(json.dumps(dict(answers=list(handoffs()), loops=list(loops.values()), decisions=decisions,
                      resolved=['loop:'+key for key in resolved_keys],
                      answeredHistory=answered_history)))
`;

const optionalText = Schema.optionalKey(Schema.String);
const rowSchema = Schema.Struct({
  id: Schema.String,
  mayBeStale: Schema.optionalKey(Schema.Boolean),
  checkedAt: optionalText,
  cardId: optionalText,
  cardVersion: optionalText,
  client: Schema.String,
  title: Schema.String,
  actionTitle: optionalText,
  question: optionalText,
  rawQuestion: optionalText,
  rawTitle: optionalText,
  rawSummary: optionalText,
  sourceExcerpts: Schema.optionalKey(Schema.Array(Schema.String)),
  sourceLabel: optionalText,
  sourceAt: optionalText,
  workKind: optionalText,
  decisionClass: Schema.optionalKey(
    Schema.Literals(["", "draft_review", "fast_answer", "check_draft"]),
  ),
  reminderOnly: Schema.optionalKey(Schema.Boolean),
  choices: Schema.optionalKey(Schema.Array(Schema.String)),
  status: Schema.String,
  detail: Schema.String,
  needs: Schema.Boolean,
  ...TriagePriorityFields,
  owner: optionalText,
  actingOwner: optionalText,
  yesEffect: optionalText,
  noEffect: optionalText,
  snoozedUntil: optionalText,
  askedOwner: optionalText,
  askedAt: optionalText,
  askedSummary: optionalText,
  replyText: optionalText,
  answeredAt: optionalText,
  answeredOwner: optionalText,
  answeredText: optionalText,
  nudgedAt: optionalText,
  nudgedOwner: optionalText,
  followUpDueLabel: optionalText,
  manualReturn: Schema.optionalKey(Schema.Boolean),
  waitingOn: optionalText,
  remind: optionalText,
  assignedElsewhere: Schema.optionalKey(Schema.Boolean),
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
  hasLocalThread: Schema.optionalKey(Schema.Boolean),
  delegatedSafe: Schema.optionalKey(Schema.Boolean),
  fix: optionalText,
  changes: optionalText,
  unchecked: optionalText,
  replyAt: optionalText,
  facts: Schema.optionalKey(Schema.Array(Schema.String)),
});
const historySchema = Schema.Struct({
  client: Schema.String,
  question: Schema.String,
  due: optionalText,
  loopId: optionalText,
});
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      answers: Schema.optionalKey(Schema.Array(Schema.Unknown)),
      loops: Schema.Array(rowSchema),
      decisions: Schema.Array(rowSchema),
      resolved: Schema.Array(Schema.String),
      answeredHistory: Schema.optionalKey(Schema.Array(historySchema)),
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

function expandShortDollars(value: string) {
  return value.replace(/\$(\d+(?:\.\d+)?)([kKmM])\b/g, (_, rawNum: string, unit: string) => {
    const amount = Number(rawNum) * (unit.toLowerCase() === "m" ? 1_000_000 : 1_000);
    if (!Number.isFinite(amount)) return `$${rawNum}${unit}`;
    return (
      "$" +
      amount.toLocaleString("en-US", {
        maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
        minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      })
    );
  });
}

function plain(value = "") {
  if (privateMarker.test(value) || unsafe.some((pattern) => pattern.test(value))) return "";
  return expandShortDollars(
    value
      .trim()
      .replace(/\s+/g, " ")
      .replace(/\bQBO\b/g, "QuickBooks"),
  );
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

const isAnswer = Schema.is(TriageAnswer);
const brokenDollar =
  /(?:^|[^\d,])(?:,\d{3})+(?:\.\d{2})?(?!\d|,\d{3})|(?:^|[\s(["':–—-])\.00(?=$|[\s)\].,;:!?/"'-])/;
const hexHash = /\b(?=[0-9a-f]{7,}\b)(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/i;
const nonThreadOwners = new Set([
  "",
  "orla",
  "orla-main",
  "christine",
  "millie",
  "wanda",
  "tricia",
  "micky",
  "client contact",
]);

function allowsItemBound(row: typeof rowSchema.Type) {
  if (row.hasLocalThread) return false;
  const tid = (row.threadId ?? "").trim();
  if (tid.startsWith("thread:delegated-task:")) return Boolean(row.delegatedSafe);
  return nonThreadOwners.has(tid.toLowerCase());
}

function normClient(value = "") {
  return value
    .toLowerCase()
    .replace(/[, ]+(?:llc|inc\.?|incorporated|corp\.?|corporation|pllc|ltd\.?)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normQuestion(value = "") {
  return value
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/[^a-z0-9$]+/g, " ")
    .trim();
}

const systemWorkKinds = new Set([
  "orla_update",
  "system_build",
  "system_deploy",
  "system_setup",
  "board_release",
  "client_answers_proof",
  "triage_reconcile_queue",
  "triage_answer_queue",
  "triage_cleanup_queue",
]);

function isInternalSystemItem(row: typeof rowSchema.Type, isPrompt: boolean) {
  if (isPrompt || row.needs || row.owner === "Christine") return false;
  if ((row.clientCode ?? "").toUpperCase() === "SYS") return true;
  if (row.workKind && systemWorkKinds.has(row.workKind)) return true;
  const loopKey = row.loopId || row.id;
  if (
    /^loop:(?:work-watch-|reconcile-hints-|triage-handoff-|triage-answers-|triage-cleanup-|otis-fix-|rsq-t3-restart-|connect-pilot-|connect-564-|orla-client-answers-|orla-triage-launch-)/.test(
      loopKey,
    )
  ) {
    return true;
  }
  const title = row.rawTitle || row.title || "";
  return /\b(?:com\.(?:otis|christine|rsq)\.|build\s*&\s*review\s+t3\s+code|t3 ui branch|t3 restart|t3 nightly|proof or reply hints|held-back triage items|triage answers from christine|approved browser tools|client-answers processor|client answers stopped|connect pilot checks|spoken updates on mavis|triage board: launch client chats|private connect bookkeeping questions)\b/i.test(
    title,
  );
}

function extractInvoiceNumbers(text = ""): Set<string> {
  if (!text) return new Set();
  const stripped = text
    .replace(/\breused an old email subject\s*\([^)]*\)/gi, " ")
    .replace(/\bold email subject\s*\([^)]*\)/gi, " ")
    .replace(
      /\brenumber(?:ed|ing)?\s+(?:[\w-]+\s+){0,5}?(?:inv(?:oice)?s?\s*#?\s*|INV-)[A-Z0-9-]*\d{3,8}\s+to\s+(?:inv(?:oice)?s?\s*#?\s*|INV-)[A-Z0-9-]*\d{3,8}/gi,
      " ",
    );
  const found = new Set<string>();
  const singleInv = /\b(?:inv(?:oice)?s?\s*(?:#|no\.?|number)?\s*|INV-)([A-Z]{0,6}\d{3,8})\b/gi;
  for (const m of stripped.matchAll(singleInv)) {
    const token = m[1]!.toUpperCase().replace(/^INV-?/, "");
    if (!/^(?:19|20)\d\d$/.test(token)) found.add(token);
  }
  // Also catch "invoices 2021213 ($440) and 2021214 ($220)" or "invoices 1828 and 1829"
  const multiInv =
    /\binvoices?\s+(?:#|no\.?\s*)?([A-Z]{0,6}\d{3,8})(?:\s*\([^)]*\))?(?:\s*(?:,|and|&)\s*(?:#|no\.?\s*)?([A-Z]{0,6}\d{3,8}))+/gi;
  for (const m of stripped.matchAll(multiInv)) {
    const withoutMoney = m[0].replace(/\$\d[\d,]*(?:\.\d{2})?/g, " ");
    for (const num of withoutMoney.matchAll(/\b([A-Z]{0,6}\d{3,8})\b/g)) {
      const token = num[1]!.toUpperCase().replace(/^INV-?/, "");
      if (!/^(?:19|20)\d\d$/.test(token)) found.add(token);
    }
  }
  return found;
}

function hasInvoiceDisagreement(row: typeof rowSchema.Type): string | null {
  const titleNums = extractInvoiceNumbers(row.actionTitle || row.rawTitle || row.title);
  const questionNums = extractInvoiceNumbers(row.rawQuestion || row.question || "");
  const summaryText = [row.rawSummary || row.detail || "", ...(row.facts ?? [])].join(" ");
  const explainsOldSubject =
    /\b(?:reused an old email subject|old email subject|renumber(?:ed|ing)?)\b/i.test(summaryText);
  const summaryNums = extractInvoiceNumbers(summaryText);
  const sourceNums = extractInvoiceNumbers((row.sourceExcerpts ?? []).join(" "));
  if (titleNums.size && questionNums.size) {
    const overlap = [...titleNums].some((n) => questionNums.has(n));
    if (!overlap) {
      return `Title cites invoice ${[...titleNums].join(", ")} while question cites ${[...questionNums].join(", ")}.`;
    }
  }
  const headerNums = new Set([...titleNums, ...questionNums]);
  if (headerNums.size && sourceNums.size && !explainsOldSubject) {
    const mismatchedSource = [...headerNums].filter((n) => !sourceNums.has(n));
    if (mismatchedSource.length) {
      return `Header cites invoice ${mismatchedSource.join(", ")} but source mail cites ${[...sourceNums].join(", ")}.`;
    }
  }
  const bodyNums = new Set([...summaryNums, ...sourceNums]);
  if (headerNums.size && bodyNums.size) {
    const mismatched = [...headerNums].filter((n) => !bodyNums.has(n));
    if (mismatched.length) {
      return `Header cites invoice ${mismatched.join(", ")} but source cites ${[...bodyNums].join(", ")}.`;
    }
  }
  return null;
}

function qualityGate(
  row: typeof rowSchema.Type,
  isPrompt: boolean,
  answeredWithPeriod: ReadonlySet<string>,
  answeredUndated: ReadonlySet<string>,
  seenOpenQuestions: Set<string>,
): { reason: string; detail: string } | null {
  if (row.outcome) return null;
  const checkTexts = [
    row.rawTitle ?? row.title,
    row.rawQuestion ?? row.question ?? "",
    row.rawSummary ?? row.detail,
    ...(row.facts ?? []),
  ];
  for (const value of checkTexts) {
    if (value && brokenDollar.test(value)) {
      return {
        reason: "Damaged dollar amount",
        detail:
          "An amount lost its leading digits and must be verified against the source before display.",
      };
    }
  }
  const invDiff = hasInvoiceDisagreement(row);
  if (invDiff) {
    return {
      reason: "Invoice numbers disagree",
      detail: invDiff,
    };
  }
  const needsHer = isPrompt || (row.needs && !row.assignedElsewhere);
  if (needsHer) {
    const cleanedTitle = plain(row.title);
    const cleanedQuestion = plain(row.question || "");
    const hasRawQuestion = Boolean((row.rawQuestion || "").trim());
    if ((hasRawQuestion && !cleanedQuestion) || (!cleanedTitle && !cleanedQuestion)) {
      return {
        reason: "Needs plain wording",
        detail:
          "The question contains an email address or restricted detail and could not be shown safely.",
      };
    }
    const clientKey = normClient(row.client);
    const qKey = normQuestion(cleanedQuestion || cleanedTitle);
    const periodKey = stamp(row.due)?.slice(0, 7) ?? stamp(row.at)?.slice(0, 7) ?? "";
    const openKey =
      periodKey || (!row.loopId && !row.id.startsWith("loop:") && row.revision ? row.revision : "");
    if (clientKey && qKey.length >= 12) {
      const bareComposite = clientKey + "::" + qKey;
      const exactComposite = periodKey ? bareComposite + "::" + periodKey : bareComposite;
      const openComposite = openKey ? bareComposite + "::" + openKey : bareComposite;
      // Match same period when a period is known, or undated only when the open item is also undated.
      if (
        (periodKey && answeredWithPeriod.has(exactComposite)) ||
        (!periodKey && answeredUndated.has(bareComposite))
      ) {
        return {
          reason: "Already answered",
          detail: "This question matches an answer Christine already gave.",
        };
      }
      if (seenOpenQuestions.has(openComposite)) {
        return {
          reason: "Duplicate open question",
          detail: "An open card for this client already asks the same question.",
        };
      }
      seenOpenQuestions.add(openComposite);
    }
  }
  return null;
}

function connectEntries(output: string) {
  const { loops, decisions, resolved, answers = [], answeredHistory = [] } = decode(output);
  const covered = new Set(resolved);
  for (const decision of decisions) if (decision.loopId) covered.add(decision.loopId);
  const answeredWithPeriod = new Set<string>();
  const answeredUndated = new Set<string>();
  for (const entry of answeredHistory) {
    const ck = normClient(entry.client);
    const qk = normQuestion(entry.question);
    const pk = stamp(entry.due)?.slice(0, 7) ?? "";
    if (ck && qk.length >= 12) {
      if (pk) answeredWithPeriod.add(ck + "::" + qk + "::" + pk);
      else answeredUndated.add(ck + "::" + qk);
    }
  }
  const seenOpenQuestions = new Set<string>();
  const entries: TodayEntry[] = [];
  const heldBack: TriageHeldBack[] = [];
  const itemBoundEligible = new Set<string>();
  // Connect's final tie-breaker is a private loop ID. Preserve its lexical
  // order on the wire without disclosing identifiers to remote clients.
  const ids = [
    ...new Set([...decisions, ...loops].flatMap((row) => (row.sortKey ? [row.sortKey[6]] : []))),
  ].sort();
  const tieBreakers = new Map(ids.map((id, index) => [id, String(index).padStart(10, "0")]));
  const prompts = new Set(decisions);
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
    const isPrompt = prompts.has(row);
    if (isInternalSystemItem(row, isPrompt)) continue;
    const held = qualityGate(row, isPrompt, answeredWithPeriod, answeredUndated, seenOpenQuestions);
    if (held) {
      const explicitOwner =
        plain(row.actingOwner) ||
        (row.owner && row.owner !== "Christine" && row.owner !== "Client contact"
          ? plain(row.owner)
          : "");
      const owner = explicitOwner || "Orla";
      heldBack.push({
        id: "connect:" + opaque(row.id),
        client: plain(row.client) || "General",
        owner,
        reason: held.reason,
        detail: held.detail,
      });
      continue;
    }
    const unchecked = plain(row.unchecked);
    const reply = stamp(row.replyAt);
    const at = stamp(row.at);
    // oxlint-disable-next-line effecttsgo/global-date -- Compare due waiting items against today's Central calendar day.
    const todayCentral = centralDay(Date.now());
    const waitingEval =
      !row.outcome && row.owner === "Client contact"
        ? evaluateWaitingReturn(
            {
              id: row.id,
              owner: row.owner,
              status: "watching",
              dueAt: row.due,
              snoozeUntil: row.snoozedUntil,
              title: row.rawTitle ?? row.title,
              summary: row.rawSummary ?? "",
              remind: row.remind,
              waitingOn: row.waitingOn,
            },
            todayCentral,
          )
        : null;
    const hasFutureWaitingReminder = Boolean(
      row.owner === "Client contact" &&
      row.remind &&
      /^\d{4}-\d\d-\d\d$/.test(row.remind) &&
      row.remind > todayCentral,
    );
    const agentOwned = row.owner && row.owner !== "Christine" && row.owner !== "Client contact";
    const excluded =
      row.eligible === false || agentOwned || Boolean(row.snoozedUntil) || hasFutureWaitingReminder;
    const waitingReturned = Boolean(
      !excluded && !row.outcome && (waitingEval?.shouldReturn || plain(row.followUpDueLabel)),
    );
    const waitingReturnReason = waitingEval?.shouldReturn
      ? waitingEval.label
      : plain(row.followUpDueLabel)
        ? `Follow-up due (${plain(row.followUpDueLabel)})`
        : "";
    const blockedBy =
      !excluded &&
      !row.outcome &&
      !waitingReturned &&
      !row.manualReturn &&
      !reply &&
      !row.assignedElsewhere &&
      (row.owner === "Christine" || row.needs || isPrompt) &&
      row.owner !== "Client contact"
        ? detectExternalBlocker(plain(row.question), plain(row.title))
        : "";
    // A new reply or overdue waiting item returns to Christine's Needs-you lane.
    // Items blocked on someone else belong in Waiting, labeled with who.
    const assignedElsewhere =
      (agentOwned || row.owner === "Client contact" || (row.assignedElsewhere && !isPrompt)) &&
      !row.outcome &&
      !waitingReturned;
    const effectiveOwner = blockedBy ? "Client contact" : plain(row.owner);
    const effectiveWaitingOn = blockedBy || plain(row.waitingOn);
    const loop = row.loopId || row.id;
    const singleLoopDecision = decisions.filter((d) => d.loopId === loop).length <= 1;
    const actionable =
      at && !row.readOnly && !row.outcome && loop.startsWith("loop:") && singleLoopDecision;
    const loopVersionKey =
      at && loop.startsWith("loop:")
        ? opaque(loop + "@" + at) + "." + opaque(row.revision ?? "") + "." + opaque(reply ?? "")
        : "";
    const active = !excluded && !row.outcome && !assignedElsewhere && !blockedBy;
    const answerKey =
      actionable &&
      active &&
      (isPrompt || row.needs || waitingReturned || row.owner === "Christine")
        ? loopVersionKey
        : active && !row.readOnly && row.cardId && row.cardVersion
          ? "card:" + opaque(row.cardId) + "." + opaque(row.cardVersion)
          : "";
    const entryId = "connect:" + opaque(row.id);
    const itemBoundAllowed = allowsItemBound(row);
    if (itemBoundAllowed) itemBoundEligible.add(entryId);
    const kind = row.priorityKind === undefined ? row.decisionClass : row.priorityKind;
    const checkDraft = Boolean(
      row.checkRequired ||
      kind === "check_draft" ||
      (kind === "draft_review" && (row.mayBeStale || reply || row.answeredText)),
    );
    const priorityKind = active && !checkDraft && !row.mayBeStale ? row.priorityKind : null;
    const decisionClass = !active
      ? undefined
      : checkDraft
        ? "check_draft"
        : row.mayBeStale || (kind === "fast_answer" && !answerKey)
          ? undefined
          : kind;
    const keepRank =
      active &&
      ((row.priorityTier !== "draft_review" && row.priorityTier !== "fast_answer") ||
        row.priorityTier === priorityKind);
    const key = keepRank && row.sortKey;
    // These fixed work kinds contain underscores, which the free-text
    // sanitizer otherwise treats as opaque identifiers.
    const workKind =
      row.workKind === "access_alert" ||
      row.workKind === "monthly_reconciliation" ||
      row.workKind === "chat_work"
        ? row.workKind
        : plain(row.workKind);
    const safeChoices = row.choices?.map(plain).filter(Boolean) ?? [];
    entries.push({
      ...emptyEntry,
      id: entryId,
      client: plain(row.client),
      title: plain(row.title) || "Review the client follow-up",
      status:
        reply &&
        !row.outcome &&
        (row.owner !== "Client contact" || Date.parse(reply) > Date.parse(at ?? ""))
          ? "Client replied"
          : blockedBy
            ? `Waiting on ${blockedBy}`
            : waitingReturned
              ? "Follow-up due"
              : plain(row.status),
      detail: plain(row.detail),
      area: row.outcome
        ? "done"
        : blockedBy
          ? "working"
          : active && (row.needs || waitingReturned || reply)
            ? "needs"
            : "working",
      nextAction: unchecked,
      nextAt: stamp(row.due),
      lastAt: at,
      machine: "Mavis",
      destination: "Connect",
      triage: {
        ...(!row.readOnly && loop.startsWith("loop:")
          ? { refreshKey: "connect:" + opaque(loop) }
          : {}),
        ...(row.mayBeStale || checkDraft ? { mayBeStale: true } : {}),
        ...(decisionClass ? { decisionClass } : {}),
        ...(row.eligible !== undefined ? { eligible: row.eligible } : {}),
        ...(row.readOnly !== undefined ? { readOnly: row.readOnly } : {}),
        ...(row.checkRequired !== undefined || checkDraft ? { checkRequired: checkDraft } : {}),
        ...(row.priorityKind !== undefined ? { priorityKind } : {}),
        ...(keepRank && row.priorityTier ? { priorityTier: row.priorityTier } : {}),
        ...(key
          ? {
              sortKey: [
                key[0],
                key[1],
                key[2],
                key[3],
                key[4],
                key[5],
                tieBreakers.get(key[6])!,
              ] as const,
            }
          : {}),
        ...(row.reminderOnly ? { reminderOnly: true } : {}),
        ...(stamp(row.checkedAt) ? { checkedAt: stamp(row.checkedAt)! } : {}),
        ...(actionable ? { actionKey: loopVersionKey } : {}),
        ...(answerKey ? { answerKey } : {}),
        ...(plain(row.actionTitle) ? { actionTitle: plain(row.actionTitle) } : {}),
        ...(plain(row.question) ? { question: plain(row.question) } : {}),
        ...(workKind ? { workKind } : {}),
        ...(safeChoices.length ? { choices: safeChoices } : {}),
        ...(plain(row.sourceLabel) ? { sourceLabel: plain(row.sourceLabel) } : {}),
        ...(stamp(row.sourceAt) ? { sourceAt: stamp(row.sourceAt)! } : {}),
        owner: effectiveOwner,
        ...(plain(row.actingOwner) ? { actingOwner: plain(row.actingOwner) } : {}),
        ...(plain(row.yesEffect) ? { yesEffect: plain(row.yesEffect) } : {}),
        ...(plain(row.noEffect) ? { noEffect: plain(row.noEffect) } : {}),
        ...(stamp(row.snoozedUntil) ? { snoozedUntil: stamp(row.snoozedUntil)! } : {}),
        ...(plain(row.askedSummary) ? { askedSummary: plain(row.askedSummary) } : {}),
        ...(plain(row.askedOwner) ? { askedOwner: plain(row.askedOwner) } : {}),
        ...(plain(row.askedAt) ? { askedAt: plain(row.askedAt) } : {}),
        ...(plain(row.replyText) ? { replyText: plain(row.replyText) } : {}),
        ...(plain(row.answeredText) ? { answeredText: plain(row.answeredText) } : {}),
        ...(plain(row.answeredOwner) ? { answeredOwner: plain(row.answeredOwner) } : {}),
        ...(plain(row.answeredAt) ? { answeredAt: plain(row.answeredAt) } : {}),
        waitingOn: effectiveWaitingOn,
        ...(blockedBy ? { blockedBy } : {}),
        remind: plain(row.remind),
        ...(waitingReturned ? { waitingReturned: true } : {}),
        ...(waitingReturnReason ? { waitingReturnReason } : {}),
        ...(plain(row.nudgedOwner) ? { nudgedOwner: plain(row.nudgedOwner) } : {}),
        ...(plain(row.nudgedAt) ? { nudgedAt: plain(row.nudgedAt) } : {}),
        ...(row.outcome ? { outcome: row.outcome } : {}),
        ...(assignedElsewhere ? { assignedElsewhere: true } : {}),
        clientCode: plain(row.clientCode),
        priority: plain(row.priority) || "normal",
        cadence: plain(row.cadence),
        revision: opaque(JSON.stringify([row.revision, at, reply])),
        threadId:
          !itemBoundAllowed &&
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
  const triageAnswers: TriageAnswer[] = [];
  for (const record of answers) {
    if (!isAnswer(record) || !stamp(record.savedAt)) continue;
    const { threadId, projectId, sectionId, item, title } = record;
    const itemBound = Boolean(item && !threadId && !projectId && !sectionId && !title);
    if (
      !itemBound &&
      (!threadId || !projectId || !sectionId || (!item && (title || record.revision)))
    )
      continue;
    if (item) {
      const target = entries.find((row) => row.id === item);
      if (
        !target?.triage ||
        !record.revision ||
        target.triage.revision !== record.revision ||
        Date.parse(target.lastAt ?? "") > Date.parse(record.savedAt) ||
        (itemBound
          ? !itemBoundEligible.has(item)
          : title
            ? target.title !== title || !plain(title)
            : target.triage.threadId !== threadId)
      )
        continue;
    }
    let rejected = false;
    const [think, fix, changed, unchecked] = [
      record.think,
      record.fix,
      record.changed,
      record.unchecked,
    ].map((value) => {
      if (!value.trim()) return "";
      const cleaned =
        value.length > 400 ||
        /[\x60{}<>]/.test(value) ||
        hexHash.test(value) ||
        brokenDollar.test(value)
          ? ""
          : plain(value);
      if (!cleaned) rejected = true;
      return cleaned;
    });
    if (!rejected && (think || fix || changed || unchecked))
      triageAnswers.push({
        savedAt: record.savedAt,
        revision: record.revision,
        threadId,
        projectId,
        sectionId,
        item,
        title,
        think: think ?? "",
        fix: fix ?? "",
        changed: changed ?? "",
        unchecked: unchecked ?? "",
      });
  }
  return { entries, triageAnswers, ...(heldBack.length ? { heldBack } : {}) };
}

export async function readConnectTriage(
  read = execute,
  enrichmentOptions?: {
    readonly enableBackgroundHaiku?: boolean;
    readonly onCacheUpdated?: () => void;
  },
) {
  const output = await read("/usr/bin/python3", ["-I", "-B", "-c", projection], undefined, 30_000);
  const parsed = connectEntries(output);
  const enriched = applyTriageEnrichment(parsed, enrichmentOptions);
  return {
    ...parsed,
    entries: enriched.entries,
    triageAnswers: enriched.triageAnswers,
    unavailable: [],
  };
}
