import { config } from '../config.js';
import { db } from '../db.js';
import { log } from '../lib/log.js';
import { inQuietHours } from '../lib/time.js';
import type { NdrEvent } from '../tms/types.js';
import { contactNewNdr } from './conversations.js';
import { addNdr, type Tenant } from './store.js';

const PER_PAGE = 50;
const FULL_SWEEP_EVERY_MS = 30 * 60_000;
/** Openers per tick, so the first run on a big backlog does not flood customers or the desk. */
const OPENERS_PER_TICK = 100;

/**
 * Reads the NDR feed. The TMS lists only open NDRs, oldest first, which has two consequences:
 * - New NDRs land on the LAST page, so that is the page we read every tick.
 * - Each NDR that closes moves all later ones up, so a sweep from page 1 onwards would skip rows.
 *   We sweep backwards instead: rows only ever move to pages we have not read yet.
 * The webhook drops events sometimes, so polling is the source of truth and the webhook only makes it faster.
 */
export class Poller {
  private total = 0;
  private lastFullSweep = 0;
  private running = false;

  constructor(private readonly tenant: Tenant) {}

  async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const full = now.getTime() - this.lastFullSweep > FULL_SWEEP_EVERY_MS;
      if (!this.total) await this.readPage(1);
      await this.readBackwards(full);
      if (full) this.lastFullSweep = now.getTime();
      this.contactWaiting(now);
    } catch (e) {
      log.warn('poll failed, will try again', { error: (e as Error).message });
    } finally {
      this.running = false;
    }
  }

  private lastPage = (): number => Math.max(1, Math.ceil(this.total / PER_PAGE));

  /** Returns how many NDRs on the page were new to us. */
  private async readPage(page: number): Promise<number> {
    const res = await this.tenant.client.listNdr(page, 'open');
    this.total = res.total;
    let added = 0;
    db.transaction(() => { for (const n of res.data) if (addNdr(this.tenant.id, n)) added++; })();
    if (added) {
      log.info('ndr page read', { page, added, total: this.total });
      this.contactWaiting(new Date());
    }
    return added;
  }

  /** From the end towards page 1. The normal tick stops at the first page with nothing new. */
  private async readBackwards(all: boolean): Promise<void> {
    let page = this.lastPage();
    let added = await this.readPage(page);
    if (this.lastPage() > page) added += await this.readPage((page = this.lastPage())); // the list grew meanwhile
    while (--page >= 1 && (all || added > 0 || page >= this.lastPage())) added = await this.readPage(page);
  }

  /** Open NDRs that have no conversation yet, newest failure first: those can still be saved. */
  private contactWaiting(now: Date): void {
    if (inQuietHours(now, config.QUIET_START_HOUR, config.QUIET_END_HOUR)) return;
    const rows = db.prepare(
      `SELECT ndr_json FROM shipments s WHERE tenant_id = ? AND ndr_status = 'open' AND attempted_at > ?
         AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.tenant_id = s.tenant_id AND c.awb = s.awb AND c.created_at > s.attempted_at)
       ORDER BY attempted_at DESC LIMIT ?`,
    ).all(this.tenant.id, new Date(now.getTime() - config.MAX_NDR_AGE_HOURS * 3600_000).toISOString(), OPENERS_PER_TICK) as { ndr_json: string }[];
    db.transaction(() => { for (const r of rows) contactNewNdr(this.tenant, JSON.parse(r.ndr_json) as NdrEvent, 'poll'); })();
  }
}
