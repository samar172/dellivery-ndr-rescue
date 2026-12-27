import { llmCostInr } from '../agent/understanding.js';
import { config } from '../config.js';
import { db } from '../db.js';

const RESCUED = "('reattempt','address_updated','prepaid')";
/** Someone who has not had time to answer is not a failure yet, so rates only count finished conversations. */
const FINISHED = "status NOT IN ('awaiting_customer','in_progress')";

/** Sources are listed separately so simulated and test conversations never pass as real results. */
export function getMetrics(source?: string) {
  const where = source ? 'WHERE source = @source' : '';
  const p = { source: source ?? null };
  const t = db.prepare(
    `SELECT COUNT(*) AS total,
       SUM(last_outbound_at IS NOT NULL) AS contacted,
       SUM(first_reply_at IS NOT NULL) AS replied,
       SUM(last_outbound_at IS NOT NULL AND ${FINISHED}) AS finished,
       SUM(CASE WHEN last_outbound_at IS NOT NULL AND ${FINISHED} THEN 1 + (reminder_at IS NOT NULL) ELSE 0 END) AS finishedMessages,
       SUM(status IN ('resolved','closed','opted_out') AND outcome IS NOT NULL) AS resolved,
       SUM(outcome IN ${RESCUED}) AS rescued,
       SUM(outcome = 'rto') AS rto,
       SUM(status = 'needs_human') AS needsHuman,
       SUM(mode = 'human') AS withHuman,
       SUM(reminder_at IS NOT NULL) AS reminders,
       SUM(llm_calls) AS llmCalls, SUM(llm_in) AS llmIn, SUM(llm_out) AS llmOut
     FROM conversations ${where}`,
  ).get(p) as Record<string, number | null>;
  const n = (k: string) => t[k] ?? 0;

  const minutes = (db.prepare(
    `SELECT (julianday(resolved_at) - julianday(created_at)) * 1440 AS m FROM conversations
     WHERE resolved_at IS NOT NULL AND outcome IN ('reattempt','address_updated','prepaid','rto') ${source ? 'AND source = @source' : ''} ORDER BY m`,
  ).all(p) as { m: number }[]).map((r) => r.m);

  const group = (col: 'outcome' | 'language' | 'reason_code' | 'source' | 'status') =>
    db.prepare(
      `SELECT ${col === 'reason_code' ? 's.reason_code' : 'c.' + col} AS key, COUNT(*) AS total, SUM(c.first_reply_at IS NOT NULL) AS replied, COALESCE(SUM(c.outcome IN ${RESCUED}), 0) AS rescued
       FROM conversations c JOIN shipments s ON s.tenant_id = c.tenant_id AND s.awb = c.awb ${source ? 'WHERE c.source = @source' : ''}
       GROUP BY 1 ORDER BY 2 DESC`,
    ).all(p);

  const llmInr = llmCostInr(n('llmIn'), n('llmOut'));
  const messagesInr = (n('contacted') + n('reminders')) * config.WHATSAPP_TEMPLATE_INR;
  const finishedInr = llmInr + n('finishedMessages') * config.WHATSAPP_TEMPLATE_INR;
  const { leftToDesk } = db.prepare(
    "SELECT COUNT(*) AS leftToDesk FROM shipments s WHERE ndr_status = 'open' AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant_id = s.tenant_id AND c.awb = s.awb)",
  ).get() as { leftToDesk: number };
  const writes = db.prepare("SELECT status, COUNT(*) AS total, SUM(attempts > 1) AS retried FROM writes GROUP BY status").all();
  return {
    contacted: n('contacted'), finished: n('finished'), leftToDesk, replied: n('replied'), resolved: n('resolved'), rescued: n('rescued'), rto: n('rto'),
    needsHuman: n('needsHuman'), withHuman: n('withHuman'), reminders: n('reminders'),
    rescuedPct: n('finished') ? (100 * n('rescued')) / n('finished') : null,
    rescuedOfRepliedPct: n('replied') ? (100 * n('rescued')) / n('replied') : null,
    medianMinutesToResolve: minutes.length ? minutes[Math.floor(minutes.length / 2)]! : null,
    cost: { llmInr, messagesInr, totalInr: llmInr + messagesInr, perRescuedInr: n('rescued') ? finishedInr / n('rescued') : null, llmCalls: n('llmCalls'), whatsappTemplateInr: config.WHATSAPP_TEMPLATE_INR },
    byOutcome: group('outcome'), byLanguage: group('language'), byReason: group('reason_code'), bySource: group('source'), byStatus: group('status'), writes,
  };
}
