import { existsSync, readFileSync } from 'node:fs';
import { db } from '../db.js';
import { log } from '../lib/log.js';
import { followUp, receiveMessage } from './conversations.js';
import { type ConversationRow, getConversation, getTenant, type Tenant } from './store.js';

/**
 * Plays customers from the pilot pack against waiting conversations, so the console has something
 * to show. The conversations are marked "simulated" and can be filtered out of every metric.
 */
interface Sample { reason_code: string; customer_turns: string[] }
const FILE = 'eval/sample_conversations.jsonl';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let running = false;

export async function simulate(tenant: Tenant, count: number): Promise<number> {
  if (running || !existsSync(FILE)) return 0;
  const samples = readFileSync(FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Sample);
  const waiting = db.prepare(
    `SELECT c.*, s.reason_code FROM conversations c JOIN shipments s ON s.tenant_id = c.tenant_id AND s.awb = c.awb
     WHERE c.tenant_id = ? AND c.status = 'awaiting_customer' AND c.source = 'poll' ORDER BY random() LIMIT ?`,
  ).all(tenant.id, count) as (ConversationRow & { reason_code: string })[];
  running = true;
  void (async () => {
    try {
      for (const c of waiting) {
        const fitting = samples.filter((s) => s.reason_code === c.reason_code);
        const sample = fitting[Math.floor(Math.random() * fitting.length)];
        if (!sample) continue;
        db.prepare("UPDATE conversations SET source = 'simulated' WHERE id = ?").run(c.id);
        for (const turn of sample.customer_turns) {
          await sleep(1500);
          await receiveMessage(c.id, getTenant, turn);
        }
        if (!sample.customer_turns.length) { followUp(getConversation(c.id)!); followUp(getConversation(c.id)!); }
        await sleep(3000); // stay well below the TMS limit, real visitors share it
      }
    } catch (e) {
      log.error('simulation stopped', { error: (e as Error).message });
    } finally {
      running = false;
    }
  })();
  return waiting.length;
}
