import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NdrEvent, TmsShipment } from '../src/tms/types.js';

/** A small copy of the TMS sandbox with switchable failures. Behaviour was copied from probing the real one. */
export interface Chaos {
  /** Fail with 500 before doing anything. */
  error?: number;
  /** Apply the write, then drop the connection or answer 500: the customer-visible "lost response". */
  lose?: number;
}
export class FakeTms {
  shipments = new Map<string, TmsShipment & { applied: string[] }>();
  ndrs: NdrEvent[] = [];
  chaos: Chaos = {};
  requests: { method: string; path: string; key: string | undefined }[] = [];
  down = false;
  /** Milliseconds before each answer. */
  delay = 0;
  limit = Infinity;
  private replay = new Map<string, string>();
  private server!: Server;
  url = '';

  add(awb: string, over: Partial<NdrEvent> = {}): NdrEvent {
    const n: NdrEvent = {
      ndr_id: 'N' + awb, awb, brand: 'Plum', reason_code: 'CUSTOMER_NOT_REACHABLE', courier_remark: 'Phone switched off', attempt_no: 1,
      attempted_at: new Date(Date.now() - 3600_000).toISOString(), payment_mode: 'COD', cod_amount: 499,
      customer: { name: 'Kavya ' + awb, phone: '9167021521', preferred_language: 'en' }, address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' },
      items: [{ sku: 'S', name: 'Kurta', qty: 1 }], ...over,
    };
    this.ndrs.push(n);
    this.shipments.set(awb, { awb, status: 'NDR', payment_mode: 'COD', payment_link: null, next_attempt: null, address: n.address, opted_out: false, applied: [] });
    return n;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', async () => {
        const u = new URL(req.url!, 'http://x');
        const key = req.headers['idempotency-key'] as string | undefined;
        this.requests.push({ method: req.method!, path: u.pathname, key });
        if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
        const send = (status: number, body: unknown, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
        const fail = (code: string, status = 422) => send(status, { error: { code, message: code } });
        if (this.requests.length > this.limit) { this.limit = Infinity; return send(429, { error: { code: 'RATE_LIMITED', message: '' } }, { 'retry-after': '1' }); }
        if (this.down || Math.random() < (this.chaos.error ?? 0)) return send(500, { error: { code: 'INTERNAL', message: 'Upstream timeout' } });

        const parts = u.pathname.split('/').filter(Boolean); // v1, shipments, AWB, action
        if (parts[1] === 'ndr') {
          const awb = u.searchParams.get('awb');
          const open = this.ndrs.filter((n) => { const s = this.shipments.get(n.awb)!; return awb ? n.awb === awb : s.status === 'NDR'; });
          const page = Number(u.searchParams.get('page') ?? 1);
          const data = open.slice((page - 1) * 50, page * 50);
          return send(200, { data, page, total: open.length, next_page: page * 50 < open.length ? page + 1 : null });
        }
        if (parts[1] === 'pincodes') return send(200, { pincode: parts[2], valid: parts[2]!.length === 6, serviceable: parts[2] !== '999999' });
        const s = this.shipments.get(parts[2]!);
        if (!s) return fail('NOT_FOUND', 404);
        if (req.method === 'GET') return send(200, s);

        const seen = key && this.replay.get(key);
        if (seen) return send(200, seen);
        const b = JSON.parse(raw || '{}');
        if (parts[3] !== 'opt-out' && s.opted_out) return fail('OPTED_OUT', 409);
        if (parts[3] === 'reattempt') { s.status = 'REATTEMPT_SCHEDULED'; s.next_attempt = { date: b.date, slot: b.slot }; }
        if (parts[3] === 'address') { if (b.pincode === '999999') return fail('NOT_SERVICEABLE'); s.address = b; }
        if (parts[3] === 'payment-mode') { s.payment_mode = 'PREPAID_PENDING'; s.payment_link = `https://pay.dellivery.example/${s.awb}`; }
        if (parts[3] === 'rto') { s.status = 'RTO_CONFIRMED'; s.next_attempt = null; }
        if (parts[3] === 'opt-out') s.opted_out = true;
        s.applied.push(parts[3] === 'reattempt' ? `reattempt ${b.date} ${b.slot}` : parts[3]!);
        const body = JSON.stringify(s);
        if (key) this.replay.set(key, body);
        if (Math.random() < (this.chaos.lose ?? 0)) return Math.random() < 0.5 ? void res.destroy() : send(500, { error: { code: 'INTERNAL', message: 'lost' } });
        send(200, body);
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop = () => new Promise((r) => { this.server.closeAllConnections(); this.server.close(r); });
}
