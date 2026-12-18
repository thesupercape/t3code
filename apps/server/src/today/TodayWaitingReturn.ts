import * as Schema from "effect/Schema";
import { execute } from "./TodayT3.ts";

export interface WaitingLoopCandidate {
  readonly id: string;
  readonly owner: string;
  readonly status: string;
  readonly decision?: string | undefined;
  readonly dueAt?: string | null | undefined;
  readonly snoozeUntil?: string | null | undefined;
  readonly title: string;
  readonly summary: string;
  readonly remind?: string | undefined;
  readonly waitingOn?: string | undefined;
}

export interface WaitingReturnEvaluation {
  readonly shouldReturn: boolean;
  readonly reason: "none" | "followup_passed" | "due_passed" | "missed_payment";
  readonly label: string;
  readonly who: "Client" | "Vendor";
  readonly until: string;
  readonly missedPaymentDate: string | null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const shortMonthDayFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
});

function formatShortDate(isoDate: string): string {
  if (!/^\d{4}-\d\d-\d\d$/.test(isoDate)) return isoDate;
  const noonUtc = Date.parse(isoDate + "T18:00:00Z");
  if (!Number.isFinite(noonUtc)) return isoDate;
  return shortMonthDayFmt.format(noonUtc);
}

export function parseWaitingHeader(
  summary: string,
): { readonly who: "Client" | "Vendor"; readonly until: string } | null {
  const match = /^Triage: Waiting on (Client|Vendor) until ([0-9]{4}-[0-9]{2}-[0-9]{2})\b/m.exec(
    summary,
  );
  if (!match) return null;
  return {
    who: match[1] === "Vendor" ? "Vendor" : "Client",
    until: match[2]!,
  };
}

const utcDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "UTC",
});

function resolveMonthDay(
  monthWord: string,
  dayNum: string,
  yearOpt: string | undefined,
  todayCentral: string,
): string | null {
  const monthIdx = MONTHS.indexOf(monthWord.slice(0, 3).toLowerCase());
  if (monthIdx < 0) return null;
  const month = monthIdx + 1;
  const day = Number(dayNum);
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const baseYear = Number(todayCentral.slice(0, 4));
  const baseMonth = Number(todayCentral.slice(5, 7));
  const diff = month - baseMonth;
  const year = yearOpt ? Number(yearOpt) : baseYear + (diff < -6 ? 1 : diff > 6 ? -1 : 0);
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const ms = Date.parse(iso + "T18:00:00Z");
  if (!Number.isFinite(ms) || utcDayFmt.format(ms) !== iso) return null;
  return iso;
}

const MONTH_PATTERN =
  "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?";

const MISSED_PAYMENT_PATTERNS = [
  new RegExp(
    `\\bscheduled\\b[^.\\n]{0,80}?\\b(?:installment|payment|retainer|invoice)\\b[^.\\n]{0,40}?\\b(?:for|on|by)\\s+${MONTH_PATTERN}`,
    "i",
  ),
  new RegExp(
    `\\b(?:payment|installment|retainer)\\b[^.\\n]{0,30}?\\b(?:was\\s+)?(?:due|expected)\\s+(?:on\\s+|by\\s+)?${MONTH_PATTERN}`,
    "i",
  ),
  new RegExp(`\\b${MONTH_PATTERN}\\s+\\$[\\d,]+(?:\\.\\d{2})?\\s+(?:installment|payment)\\b`, "i"),
];

const RECEIVED_PAYMENT_PATTERNS = [
  /\b(?:payment|installment|retainer|wire|ach|check|deposit|settlement)\b[^.\n]{0,50}\b(?:was\s+|has\s+been\s+|is\s+)?(?:received|paid|cleared|posted|settled|collected|confirmed\s+received)\b/i,
  /\b(?:received|collected|cleared|settled)\s+(?:the\s+|this\s+)?(?:\$[\d,]+(?:\.\d{2})?\s+)?(?:payment|installment|retainer|wire|ach|check)\b/i,
];

const NEGATED_PAYMENT_RE =
  /\b(?:not|never|no|hasn['’]t|haven['’]t|didn['’]t|wasn['’]t|isn['’]t|aren['’]t|unpaid|still\s+open|still\s+owed|outstanding|overdue|missed|shortfall)\b/i;

const MONTH_MENTION_RE =
  /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b/gi;

const SENTENCE_SPLIT_RE = /(?:[!?]|\.(?=\s+[^\d\s]|\s*$)|\n)+/;

function isPaymentMarkedReceivedForDate(corpus: string, matchedIso: string): boolean {
  const targetMonth = Number(matchedIso.slice(5, 7));
  for (const sentence of corpus.split(SENTENCE_SPLIT_RE)) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (NEGATED_PAYMENT_RE.test(trimmed)) continue;
    if (!RECEIVED_PAYMENT_PATTERNS.some((pattern) => pattern.test(trimmed))) continue;
    const monthsMentioned = [...trimmed.matchAll(MONTH_MENTION_RE)]
      .map((m) => MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) + 1)
      .filter((m) => m > 0);
    // Reject if the receipt sentence mentions any different month (e.g. "November payment was received in December").
    if (monthsMentioned.every((m) => m === targetMonth)) {
      return true;
    }
  }
  return false;
}

export function extractMissedPaymentDate(
  title: string,
  summary: string,
  todayCentral: string,
): string | null {
  const corpus = `${title}\n${summary}`;
  for (const pattern of MISSED_PAYMENT_PATTERNS) {
    const match = pattern.exec(corpus);
    if (!match) continue;
    const iso = resolveMonthDay(match[1]!, match[2]!, match[3], todayCentral);
    if (iso && iso < todayCentral && !isPaymentMarkedReceivedForDate(corpus, iso)) {
      return iso;
    }
  }
  return null;
}

export function evaluateWaitingReturn(
  loop: WaitingLoopCandidate,
  todayCentral: string,
  nowMs?: number,
): WaitingReturnEvaluation {
  const noReturn: WaitingReturnEvaluation = {
    shouldReturn: false,
    reason: "none",
    label: "",
    who: loop.waitingOn === "Vendor" ? "Vendor" : "Client",
    until: "",
    missedPaymentDate: null,
  };
  if (loop.owner !== "Client contact") return noReturn;
  if (loop.status !== "watching") return noReturn;
  if (loop.decision === "not_needed" || loop.decision === "dismissed") return noReturn;
  if (loop.snoozeUntil && /^\d{4}-\d\d-\d\d$/.test(loop.snoozeUntil)) {
    if (loop.snoozeUntil > todayCentral) return noReturn;
  } else if (loop.snoozeUntil && nowMs !== undefined) {
    const snoozeMs = Date.parse(loop.snoozeUntil);
    if (Number.isFinite(snoozeMs) && snoozeMs > nowMs) return noReturn;
  }

  const header = parseWaitingHeader(loop.summary);
  const who = header?.who ?? (loop.waitingOn === "Vendor" ? "Vendor" : "Client");
  const remind = header?.until || (loop.remind?.trim() ?? "");
  const missedPayment = extractMissedPaymentDate(loop.title, loop.summary, todayCentral);

  // Respect an explicit future follow-up date so we never fight a deliberate waiting schedule.
  if (remind && /^\d{4}-\d\d-\d\d$/.test(remind)) {
    if (remind > todayCentral) {
      return { ...noReturn, who, until: remind, missedPaymentDate: missedPayment };
    }
    return {
      shouldReturn: true,
      reason: missedPayment ? "missed_payment" : "followup_passed",
      label: missedPayment
        ? `Missed ${formatShortDate(missedPayment)} payment · follow-up due`
        : `Follow-up date passed (${formatShortDate(remind)})`,
      who,
      until: remind,
      missedPaymentDate: missedPayment,
    };
  }

  const dueDate = loop.dueAt?.trim().slice(0, 10) ?? "";
  if (dueDate && /^\d{4}-\d\d-\d\d$/.test(dueDate) && dueDate < todayCentral) {
    return {
      shouldReturn: true,
      reason: "due_passed",
      label: `Due date passed (${formatShortDate(dueDate)})`,
      who,
      until: dueDate,
      missedPaymentDate: missedPayment,
    };
  }

  if (missedPayment) {
    return {
      shouldReturn: true,
      reason: "missed_payment",
      label: `Missed expected payment (${formatShortDate(missedPayment)})`,
      who,
      until: missedPayment,
      missedPaymentDate: missedPayment,
    };
  }

  return noReturn;
}

const promoterScript = String.raw`
import json, re, sqlite3, sys
from datetime import date, datetime, timezone
from pathlib import Path

root = Path.home() / 'Codex_Workroom/Projects/FrontDesk'
sys.path.insert(0, str(root))
import orla_loops as loops

MONTHS = ('jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec')
MONTH_RE = r'(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d\d))?'
PAYMENT_PATTERNS = [
    re.compile(r'\bscheduled\b[^.\n]{0,80}?\b(?:installment|payment|retainer|invoice)\b[^.\n]{0,40}?\b(?:for|on|by)\s+' + MONTH_RE, re.I),
    re.compile(r'\b(?:payment|installment|retainer)\b[^.\n]{0,30}?\b(?:was\s+)?(?:due|expected)\s+(?:on\s+|by\s+)?' + MONTH_RE, re.I),
    re.compile(r'\b' + MONTH_RE + r'\s+\$[\d,]+(?:\.\d{2})?\s+(?:installment|payment)\b', re.I),
]
WAIT_RE = re.compile(r'^Triage: Waiting on (Client|Vendor) until ([0-9]{4}-[0-9]{2}-[0-9]{2})\b', re.M)
ACTING_OWNERS = ('Orla', 'Millie', 'Tricia', 'Wanda', 'Micky')

def resolve_month_day(m_word, d_str, y_opt, today_iso):
    key = m_word[:3].lower()
    if key not in MONTHS:
        return None
    m = MONTHS.index(key) + 1
    d = int(d_str)
    base_y = int(today_iso[:4])
    base_m = int(today_iso[5:7])
    diff = m - base_m
    y = int(y_opt) if y_opt else base_y + (1 if diff < -6 else (-1 if diff > 6 else 0))
    try:
        return date(y, m, d).isoformat()
    except ValueError:
        return None

RECEIVED_PAYMENT_PATTERNS = [
    re.compile(r'\b(?:payment|installment|retainer|wire|ach|check|deposit|settlement)\b[^.\n]{0,50}\b(?:was\s+|has\s+been\s+|is\s+)?(?:received|paid|cleared|posted|settled|collected|confirmed\s+received)\b', re.I),
    re.compile(r'\b(?:received|collected|cleared|settled)\s+(?:the\s+|this\s+)?(?:\$[\d,]+(?:\.\d{2})?\s+)?(?:payment|installment|retainer|wire|ach|check)\b', re.I),
]

NEGATED_PAYMENT_RE = re.compile(
    r"\b(?:not|never|no|hasn['’]t|haven['’]t|didn['’]t|wasn['’]t|isn['’]t|aren['’]t|unpaid|still\s+open|still\s+owed|outstanding|overdue|missed|shortfall)\b",
    re.I,
)
MONTH_MENTION_RE = re.compile(
    r'\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b',
    re.I,
)

SENTENCE_SPLIT_RE = re.compile(r'(?:[!?]|\.(?=\s+[^\d\s]|\s*$)|\n)+')

def payment_marked_received_for_date(corpus, matched_iso):
    target_month = int(matched_iso[5:7])
    for sentence in SENTENCE_SPLIT_RE.split(corpus):
        trimmed = sentence.strip()
        if not trimmed:
            continue
        if NEGATED_PAYMENT_RE.search(trimmed):
            continue
        if not any(pat.search(trimmed) for pat in RECEIVED_PAYMENT_PATTERNS):
            continue
        mentioned = [
            MONTHS.index(m.group(1)[:3].lower()) + 1
            for m in MONTH_MENTION_RE.finditer(trimmed)
            if m.group(1)[:3].lower() in MONTHS
        ]
        if not mentioned or all(m == target_month for m in mentioned):
            return True
    return False

def missed_payment_date(title, summary, today_iso):
    corpus = (title or '') + '\n' + (summary or '')
    for pat in PAYMENT_PATTERNS:
        m = pat.search(corpus)
        if not m:
            continue
        iso = resolve_month_day(m.group(1), m.group(2), m.group(3), today_iso)
        if iso and iso < today_iso and not payment_marked_received_for_date(corpus, iso):
            return iso
    return None

def short_day(iso):
    try:
        return date.fromisoformat(iso).strftime('%b %-d')
    except ValueError:
        return iso

now_utc = datetime.now(timezone.utc)
today_iso = now_utc.astimezone(loops.CENTRAL).date().isoformat()
db = sqlite3.connect((root / 'var/frontdesk.db').as_uri() + '?mode=rw', uri=True, timeout=4)
db.row_factory = sqlite3.Row
promoted = []
skipped = []
fields = ('status', 'owner', 'owner_thread_id', 'summary', 'decision_prompt', 'updated_at')

with db:
    db.execute('BEGIN IMMEDIATE')
    rows = db.execute(
        "SELECT * FROM orla_loops WHERE owner='Client contact' AND status='watching' AND coalesce(decision,'') NOT IN ('not_needed','dismissed')"
    ).fetchall()
    for idx, raw in enumerate(rows):
        row = dict(raw)
        if row.get('snooze_until'):
            try:
                snooze = row['snooze_until']
                if (snooze > today_iso if re.fullmatch(r'\d{4}-\d\d-\d\d', snooze)
                        else loops.instant(snooze) > now_utc):
                    continue
            except Exception:
                pass
        summary = row.get('summary') or ''
        title = row.get('title') or ''
        wait_m = WAIT_RE.search(summary)
        who = wait_m.group(1) if wait_m else 'Client'
        remind = wait_m.group(2) if wait_m else ''
        missed = missed_payment_date(title, summary, today_iso)
        due_day = (row.get('due_at') or '')[:10]

        reason_line = None
        if remind:
            if remind > today_iso:
                continue
            if missed:
                reason_line = f'Triage: Follow-up due (missed {short_day(missed)} payment; was waiting on {who} until {remind})'
            else:
                reason_line = f'Triage: Follow-up due (was waiting on {who} until {remind})'
        elif due_day and len(due_day) == 10 and due_day < today_iso:
            reason_line = f'Triage: Follow-up due (due date {short_day(due_day)} passed while waiting on {who})'
        elif missed:
            reason_line = f'Triage: Follow-up due (missed expected {short_day(missed)} payment while waiting on {who})'
        else:
            continue

        cleaned_summary = re.sub(r'\ATriage: Waiting on (?:Client|Vendor) until [0-9-]{10}\n?', '', summary, count=1)
        cleaned_summary = re.sub(r'\ATriage: Follow-up due \([^)\r\n]+\)\n?', '', cleaned_summary, count=1)
        next_summary = reason_line + ('\n' + cleaned_summary if cleaned_summary else '')
        if len(next_summary) > 15000:
            skipped.append(dict(id=row['id'], reason='summary_limit'))
            continue
        row['summary'] = next_summary
        row['owner'] = 'Christine'
        row['status'] = 'ready_for_signoff'
        if row.get('owner_thread_id') in loops.OWNERS:
            row['owner_thread_id'] = 'Christine'
        if not (row.get('decision_prompt') or '').strip():
            actor = (row.get('action_owner') or '').strip()
            actor = actor if actor in ACTING_OWNERS else 'Orla'
            base_title = title.strip().rstrip('.?')
            row['decision_prompt'] = f'Follow up on {base_title}: nudge {actor} to draft a follow-up for your approval?'[:500]
        row['updated_at'] = loops.stamp()
        sp = f'promote_row_{idx}'
        db.execute(f'SAVEPOINT {sp}')
        try:
            loops.validate(row)
            db.execute('UPDATE orla_loops SET ' + ','.join(f'{col}=:{col}' for col in fields) + ' WHERE id=:id', row)
            db.execute(f'RELEASE SAVEPOINT {sp}')
            promoted.append(row['id'])
        except Exception as err:
            db.execute(f'ROLLBACK TO SAVEPOINT {sp}')
            db.execute(f'RELEASE SAVEPOINT {sp}')
            skipped.append(dict(id=row['id'], reason=type(err).__name__))

print(json.dumps(dict(promoted=promoted, skipped=skipped)))
`;

const decodePromoted = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      promoted: Schema.Array(Schema.String),
      skipped: Schema.optionalKey(
        Schema.Array(Schema.Struct({ id: Schema.String, reason: Schema.String })),
      ),
    }),
  ),
);

export interface WaitingPromotionResult {
  readonly promoted: readonly string[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

export async function promoteDueWaitingLoops(run = execute): Promise<WaitingPromotionResult> {
  const output = await run(
    "/usr/bin/python3",
    ["-I", "-B", "-c", promoterScript],
    undefined,
    20_000,
  );
  const decoded = decodePromoted(output);
  return {
    promoted: decoded.promoted,
    skipped: decoded.skipped ?? [],
  };
}
