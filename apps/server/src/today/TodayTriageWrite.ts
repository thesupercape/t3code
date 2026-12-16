// oxlint-disable-next-line effecttsgo/node-builtin-import -- Opaque, one-use undo receipts stay inside this server.
import * as NodeCrypto from "node:crypto";
import type { TriageChange } from "@t3tools/contracts";
import { execute } from "./TodayT3.ts";

// A check dismisses only the follow-up. It cannot approve, send, post or claim proof.
// Use the same transaction, validation and compare-before-write as live_review.
const writer = String.raw`
import json, sqlite3, sys, re, hashlib
from pathlib import Path
from datetime import date, datetime
root=Path.home()/'Codex_Workroom/Projects/FrontDesk'
sys.path.insert(0,str(root))
import orla_loops as loops
change=json.load(sys.stdin)
action=change['action']
db=sqlite3.connect((root/'var/frontdesk.db').as_uri()+'?mode=rw',uri=True,timeout=4)
db.row_factory=sqlite3.Row
def require(ok):
    if not ok: raise ValueError('Refresh Connect')
def key(r):
    return hashlib.sha256(('loop:'+r['id']+'@'+r['updated_at']).encode()).hexdigest()
fields=('status','decision','owner','owner_thread_id','needs_clarification','summary','snooze_until')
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
    keys=[k.split('.')[0] for k in change['keys']]
    require(keys and len(keys)==len(set(keys)))
    require(len(keys)==1 or action in ('settle','undo'))
    if len(keys)>1:
        clients={r['client_id'] for r in (rows[k] for k in keys)}
        require(len(clients)==1 and all(clients))
    for k,version in zip(keys,change['keys']):
        row=rows[k]
        reply=''
        if events:
            mail=db.execute("select e.*,l.client_id from main.orla_events e join main.orla_loops l on e.loop_id=l.id where e.loop_id=? and e.source='mail'",(row['id'],))
            reply=max((s['at'] for event in mail for s in mail_sources(db,event) if s['label']=='Latest reply'),default='')
        require(hashlib.sha256(reply.encode()).hexdigest()==version.split('.')[2])
        before={f:row[f] for f in fields}
        if action=='undo':
            row.update(change['restore'][version])
        else:
            require(row['status'] in ('watching','ready_for_signoff') and row['decision']!='not_needed')
            if action=='settle':
                loops.require_update_review(row)
                row.update(status='parked',decision='not_needed',needs_clarification=0,snooze_until='')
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
        receipt[key(row)+'.'+version.split('.',1)[1]]=before
print(json.dumps(receipt))
`;

type Receipt = Record<string, unknown>;
const history = new Map<string, Receipt>();
export async function writeTriage(change: TriageChange, run = execute) {
  const restore = change.action === "undo" ? history.get(change.token) : undefined;
  if (change.action === "undo" && !restore) return null;
  const input = restore ? { action: "undo", keys: Object.keys(restore), restore } : change;
  const output = await run(
    "/usr/bin/python3",
    ["-I", "-B", "-c", writer],
    JSON.stringify(input),
    30000,
  );
  const receipt = JSON.parse(output) as Receipt;
  if (change.action === "undo") {
    history.delete(change.token);
    return "restored";
  }
  const token = NodeCrypto.randomUUID();
  history.set(token, receipt);
  if (history.size > 100) history.delete(history.keys().next().value!);
  return token;
}
