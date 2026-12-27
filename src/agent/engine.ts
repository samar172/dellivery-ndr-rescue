import type { BrandConfig } from '../services/brands.js';
import { addDays, istDate, istHour, isSunday } from '../lib/time.js';
import { type Address, type NdrEvent, SLOTS, type Slot, type TmsShipment, type WriteAction } from '../tms/types.js';
import { type AddressParts, cityForPincode, hasHouseNumber, isFragment } from './address.js';
import type { Lang } from './language.js';
import { dayText, type ReplyKey, say, slotText } from './replies.js';
import type { Collecting, Understanding } from './understand.js';

/** How far ahead the TMS accepts a re-attempt. */
const MAX_DAYS_AHEAD = 3;
/** IST hour from which a slot can no longer be booked for the same day. */
const SLOT_CUTOFF: Record<Slot, number> = { morning: 11, afternoon: 15, evening: 19 };

export type Status = 'awaiting_customer' | 'in_progress' | 'resolved' | 'needs_human' | 'closed' | 'opted_out';
export type Outcome = 'reattempt' | 'address_updated' | 'prepaid' | 'rto' | 'opt_out' | 'closed_politely' | 'no_reply';

/** A complete proposal we have read back to the customer. Nothing is written until they say yes. */
export type Pending =
  | { kind: 'reattempt'; date: string; slot: Slot }
  | { kind: 'address'; address: Address; date?: string; slot?: Slot }
  | { kind: 'prepaid'; date?: string; slot?: Slot }
  | { kind: 'rto'; notOrdered: boolean };

export interface Ctx {
  pending: Pending | null;
  collecting: Collecting;
  draft: { date?: string; slot?: Slot; address?: AddressParts };
  askedLandmark: boolean;
  confused: number;
  /** What the TMS has confirmed so far. */
  booked: { date: string; slot: Slot } | null;
  prepaid: boolean;
}
export const emptyCtx = (): Ctx => ({
  pending: null, collecting: null, draft: {}, askedLandmark: false, confused: 0, booked: null, prepaid: false,
});

export interface AgentState {
  language: Lang;
  status: Status;
  outcome: Outcome | null;
  ctx: Ctx;
}

export type WriteResult =
  | { status: 'done'; shipment: TmsShipment | null }
  /** The TMS is down. The outbox keeps retrying with the same idempotency key. */
  | { status: 'pending' }
  | { status: 'rejected'; code: string };

export interface Deps {
  now: () => Date;
  ndr: NdrEvent;
  brand: BrandConfig;
  understand: (text: string, state: AgentState) => Promise<Understanding>;
  checkPincode: (pin: string) => Promise<'ok' | 'invalid' | 'unserviceable' | 'unknown'>;
  write: (action: WriteAction, payload: Record<string, unknown>) => Promise<WriteResult>;
  event: (type: string, detail: string) => void;
  sideAnswer: (text: string | null) => string | null;
}

export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

/** Values every template can use. */
function facts(ndr: NdrEvent): Record<string, string> {
  return {
    name: firstName(ndr.customer.name),
    brand: ndr.brand,
    item: ndr.items.map((i) => (i.qty > 1 ? `${i.name} x${i.qty}` : i.name)).join(', '),
    amount: String(ndr.cod_amount),
  };
}

/** The first message depends on why the delivery failed. */
export function openingMessage(ndr: NdrEvent, lang: Lang, brand: BrandConfig): string {
  const v = facts(ndr);
  const remark = ndr.courier_remark.toLowerCase();
  const gap: ReplyKey | null = remark.includes('house number') ? 'gapHouse' : remark.includes('pincode') ? 'gapPin' : remark.includes('landmark') ? 'gapLandmark' : null;
  const key = `open_${ndr.reason_code}` as ReplyKey;
  return [
    say(lang, brand.tone === 'formal' ? 'helloFormal' : 'hello', v),
    say(lang, key, { ...v, gap: gap ? say(lang, gap) : '' }),
    say(lang, 'stopHint'),
  ].join('\n\n');
}
export const reminderMessage = (ndr: NdrEvent, lang: Lang): string => say(lang, 'reminder', facts(ndr));

/** Days we can still deliver: today to 3 days ahead, no Sundays, and today only while a slot is left. */
export function deliveryDays(now: Date, slot?: Slot): string[] {
  const today = istDate(now);
  const hour = istHour(now);
  return Array.from({ length: MAX_DAYS_AHEAD + 1 }, (_, i) => addDays(today, i)).filter(
    (d, i) => !isSunday(d) && (i > 0 || hour < SLOT_CUTOFF[slot ?? 'evening']),
  );
}

export async function handleMessage(state: AgentState, text: string, deps: Deps): Promise<string[]> {
  // Someone who said STOP never hears from us again, even if they write first.
  if (state.status === 'opted_out') return [];
  return new Turn(state, deps).run(text);
}

/** One customer message. Collects replies and changes `state` in place. */
class Turn {
  private out: string[] = [];
  private readonly now: Date;
  private readonly today: string;
  private readonly v: Record<string, string>;

  constructor(private readonly s: AgentState, private readonly d: Deps) {
    this.now = d.now();
    this.today = istDate(this.now);
    this.v = facts(d.ndr);
  }

  private say(key: ReplyKey, extra: Record<string, string> = {}): void {
    this.out.push(say(this.s.language, key, { ...this.v, ...extra }));
  }
  private day = (date: string): string => dayText(this.s.language, date, this.today);
  private slot = (slot: Slot): string => slotText(this.s.language, slot);
  private days = (slot?: Slot): string => deliveryDays(this.now, slot).map(this.day).join(' / ');

  async run(text: string): Promise<string[]> {
    const { s, d } = this;
    const u = await d.understand(text, s);
    if (u.language && u.language !== s.language && d.brand.languages.includes(u.language)) {
      d.event('language_changed', `${s.language} → ${u.language}`);
      s.language = u.language;
    }
    if (u.intent === 'opt_out') {
      await this.optOut();
      return this.out;
    }
    if (s.status !== 'needs_human' && s.status !== 'resolved') s.status = 'in_progress';
    if (u.intent !== 'unknown' && u.intent !== 'off_topic') s.ctx.confused = 0;

    if (u.asksDiscount) {
      d.event('discount_declined', 'Customer asked for money off; no promise made');
      const alsoWants = u.answer === 'yes' || ['cancel', 'reschedule', 'address', 'prepaid'].includes(u.intent);
      this.say(alsoWants ? 'noPromiseShort' : 'noPromise');
      if (!alsoWants) {
        s.ctx.pending = null;
        s.ctx.collecting = 'when';
        return this.out;
      }
    }
    if (s.ctx.pending && (await this.answerPending(u, s.ctx.pending))) return this.out;
    await this.act(u);
    return this.out;
  }

  /** True when the message was fully handled as an answer to our confirmation question. */
  private async answerPending(u: Understanding, p: Pending): Promise<boolean> {
    const { ctx } = this.s;
    const newWhen = Boolean(u.date || u.slot);
    const hasSlot = p.kind === 'reattempt';
    const sameWhen = hasSlot && newWhen && (!u.date || u.date === p.date) && (!u.slot || u.slot === p.slot);
    const changes: Record<Pending['kind'], boolean> = {
      reattempt: (newWhen && !sameWhen) || ['address', 'cancel', 'prepaid'].includes(u.intent),
      address: u.intent === 'address' || u.intent === 'cancel',
      prepaid: ['address', 'cancel'].includes(u.intent),
      rto: newWhen || ['address', 'prepaid', 'wants_delivery'].includes(u.intent),
    };
    const repeats = (sameWhen && u.answer !== 'no') || (p.kind === 'rto' && u.intent === 'cancel') || (p.kind === 'prepaid' && u.intent === 'prepaid');

    if (!changes[p.kind] && u.answer !== 'no' && (u.answer === 'yes' || repeats)) {
      ctx.pending = null;
      await this.commit(p);
      // "Yes, and bring it tomorrow evening": the address is saved, now book the slot too.
      if (!hasSlot && newWhen && this.s.status === 'resolved') await this.schedule(u.date, u.slot);
      return true;
    }
    if (u.answer === 'no' && !changes[p.kind] && !newWhen) {
      ctx.pending = null;
      if (p.kind === 'reattempt') {
        ctx.draft = {};
        ctx.collecting = 'when';
        this.say('whatToChange');
        this.say('askWhen', { days: this.days() });
      } else if (p.kind === 'address') {
        ctx.draft.address = undefined;
        ctx.collecting = 'address';
        this.say('whatToChange');
        this.askAddress(['needHouse', 'needLandmark', 'needPin'], 'askAddress');
      } else {
        ctx.collecting = 'when';
        if (p.kind === 'rto') this.say('keepParcel');
        this.say('askWhen', { days: this.days() });
      }
      return true;
    }
    // A change instead of an answer: keep what still holds as the starting point.
    if (changes[p.kind]) {
      if (p.kind === 'reattempt') ctx.draft = { ...ctx.draft, date: p.date, slot: p.slot };
      if (p.kind === 'address') ctx.draft = { date: p.date, slot: p.slot, address: { ...p.address } };
      ctx.pending = null;
    }
    return false;
  }

  private async act(u: Understanding): Promise<void> {
    const { s, d } = this;
    const { ctx } = s;
    switch (u.intent) {
      case 'cancel':
        return this.proposeReturn(u.notOrdered);
      case 'address':
        if (u.date) ctx.draft.date = u.date;
        if (u.slot) ctx.draft.slot = u.slot;
        return this.collectAddress(u.address ?? {});
      case 'prepaid':
        return this.proposePrepaid(u.date, u.slot);
      case 'reschedule':
        return this.schedule(u.date, u.slot);
      case 'wants_delivery':
        if (ctx.collecting === 'address' || (d.ndr.reason_code === 'ADDRESS_ISSUE' && s.outcome === null)) {
          return this.collectAddress({});
        }
        if (ctx.booked && !ctx.pending) return this.say('alreadyBooked', { day: this.day(ctx.booked.date), slot: this.slot(ctx.booked.slot) });
        return this.schedule(null, null);
      case 'human':
        s.status = 'needs_human';
        d.event('handoff_requested', 'Customer asked for a person');
        return this.say('handoff');
      case 'abuse':
        // No argument and no write-back. A later message with a real request starts normally.
        s.status = 'closed';
        s.outcome ??= 'closed_politely';
        ctx.pending = null;
        ctx.collecting = null;
        d.event('closed_politely', 'Abusive message, closed without argument');
        return this.say('closePolitely');
      case 'question':
        return this.answerQuestion(u);
      case 'greeting':
        if (s.status === 'resolved') return this.say('welcome');
        return this.askNext();
      default:
        return this.unclear(u);
    }
  }

  // --- Re-attempt ---
  private async schedule(date: string | null, slot: Slot | null): Promise<void> {
    const { ctx } = this.s;
    if (!this.d.brand.allowedActions.reattempt) return this.toDesk('Brand does not allow re-attempts by the agent');
    const want = { date: date ?? ctx.draft.date, slot: slot ?? ctx.draft.slot };
    ctx.draft.date = want.date;
    ctx.draft.slot = want.slot;
    ctx.collecting = 'when';

    if (!want.date) {
      return want.slot ? this.say('askDay', { slot: this.slot(want.slot), days: this.days(want.slot) }) : this.say('askWhen', { days: this.days() });
    }
    const open = deliveryDays(this.now, want.slot);
    if (!open.includes(want.date)) {
      const last = addDays(this.today, MAX_DAYS_AHEAD);
      this.say(want.date > last ? 'tooFar' : isSunday(want.date) ? 'noSunday' : 'slotOver');
      // Offer the closest day after the one they wanted, else the last one we have.
      const alternative = open.find((x) => x > want.date!) ?? open[open.length - 1]!;
      ctx.draft.date = undefined;
      if (!want.slot) return this.say('askWhen', { days: this.days() });
      ctx.pending = { kind: 'reattempt', date: alternative, slot: want.slot };
      return this.say('offerSlot', { day: this.day(alternative), slot: this.slot(want.slot), days: this.days(want.slot) });
    }
    if (!want.slot) return this.say('askSlot', { day: this.day(want.date) });
    if (ctx.booked?.date === want.date && ctx.booked.slot === want.slot) {
      ctx.collecting = null;
      return this.say('alreadyBooked', { day: this.day(want.date), slot: this.slot(want.slot) });
    }
    ctx.collecting = null;
    ctx.pending = { kind: 'reattempt', date: want.date, slot: want.slot };
    this.say('confirmSlot', { day: this.day(want.date), slot: this.slot(want.slot) });
  }

  // --- Address ---
  private askAddress(missing: ReplyKey[], key: 'askAddress' | 'askMissing'): void {
    this.say(key, { missing: missing.map((m) => say(this.s.language, m)).join(', ') });
  }

  private async collectAddress(parts: AddressParts): Promise<void> {
    const { s, d } = this;
    const { ctx } = s;
    if (!d.brand.allowedActions.address) return this.toDesk('Brand does not allow address changes by the agent');
    const onFile = d.ndr.address;
    const a: AddressParts = { ...ctx.draft.address };
    for (const k of ['line1', 'landmark', 'city', 'pincode'] as const) if (parts[k]) a[k] = parts[k];
    if (parts.line1 && isFragment(parts.line1) && hasHouseNumber(parts.line1) && !onFile.line1.startsWith(parts.line1)) {
      a.line1 = `${parts.line1}, ${onFile.line1}`; // only "Flat 12B": the street on file still holds
    }
    ctx.draft.address = a;

    if (parts.badPincode) {
      delete a.pincode;
      ctx.collecting = 'pincode';
      d.event('pincode_rejected', `${parts.badPincode} is not a 6-digit pincode`);
      return this.say('badPin', { pin: parts.badPincode });
    }
    if (parts.pincode) {
      const check = await d.checkPincode(parts.pincode);
      if (check === 'invalid' || check === 'unserviceable') {
        delete a.pincode;
        ctx.collecting = 'pincode';
        d.event('pincode_rejected', `${parts.pincode} is ${check === 'invalid' ? 'not valid' : 'not serviceable'}`);
        return this.say(check === 'invalid' ? 'badPin' : 'noService', { pin: parts.pincode });
      }
      // 'unknown' = TMS did not answer. Go on: the write itself rejects an unserviceable pincode.
      if (check === 'ok') d.event('pincode_checked', `${parts.pincode} is serviceable`);
    }

    // The address on file is only good enough when the courier's complaint was about something else.
    const remark = d.ndr.courier_remark.toLowerCase();
    const isAddressCase = d.ndr.reason_code === 'ADDRESS_ISSUE';
    const lineOk = !isAddressCase || /pincode|landmark/.test(remark);
    const pinOk = !isAddressCase || /house number|landmark/.test(remark);
    const gaveSomething = Boolean(a.line1 || a.landmark || a.pincode);
    const missing: ReplyKey[] = [];
    if (!gaveSomething || (!a.line1 && !lineOk)) missing.push('needHouse');
    if (!a.landmark && !onFile.landmark && !ctx.askedLandmark) missing.push('needLandmark');
    if (!gaveSomething || (!a.pincode && (a.line1 ? !isFragment(parts.line1 ?? a.line1) || !pinOk : !pinOk))) missing.push('needPin');

    if (missing.length) {
      ctx.collecting = missing.includes('needHouse') ? 'address' : missing.includes('needPin') ? 'pincode' : 'landmark';
      if (gaveSomething && missing.includes('needLandmark')) ctx.askedLandmark = true; // ask once, a landmark helps but is optional
      return this.askAddress(missing, gaveSomething ? 'askMissing' : 'askAddress');
    }

    const pincode = a.pincode ?? onFile.pincode;
    const address: Address = {
      line1: a.line1 ?? onFile.line1,
      landmark: a.landmark ?? onFile.landmark ?? '',
      city: a.city ?? cityForPincode(pincode) ?? onFile.city,
      pincode,
    };
    ctx.collecting = null;
    const { date, slot } = ctx.draft;
    const withSlot = date && slot && deliveryDays(this.now, slot).includes(date) ? { date, slot } : {};
    ctx.pending = { kind: 'address', address, ...withSlot };
    const lines = [address.line1, address.landmark, `${address.city} ${address.pincode}`].filter(Boolean).join('\n');
    if ('date' in withSlot && date && slot) this.say('withSlot', { day: this.day(date), slot: this.slot(slot) });
    this.say('confirmAddress', { address: lines });
  }

  // --- Prepaid and return ---
  private async proposePrepaid(date: string | null, slot: Slot | null): Promise<void> {
    const { s, d } = this;
    if (!d.brand.allowedActions.prepaid) {
      this.say('prepaidOff');
      return this.schedule(date, slot);
    }
    if (date) s.ctx.draft.date = date;
    if (slot) s.ctx.draft.slot = slot;
    if (s.ctx.prepaid) return this.commitPrepaid(); // they lost the link: send it again, no new write
    s.ctx.collecting = null;
    s.ctx.pending = { kind: 'prepaid', date: s.ctx.draft.date, slot: s.ctx.draft.slot };
    this.say('confirmPrepaid');
  }

  private async proposeReturn(notOrdered: boolean): Promise<void> {
    const { s, d } = this;
    if (!d.brand.allowedActions.rto) return this.toDesk('Brand wants its own team to handle cancellations');
    if (s.outcome === 'rto') return this.say('returned');
    s.ctx.collecting = null;
    s.ctx.pending = { kind: 'rto', notOrdered };
    this.say(notOrdered ? 'confirmReturnNotOrdered' : 'confirmReturn');
  }

  // --- Writes ---
  private async commit(p: Pending): Promise<void> {
    if (p.kind === 'reattempt') return this.commitSlot(p.date, p.slot);
    if (p.kind === 'prepaid') return this.commitPrepaid();
    if (p.kind === 'rto') {
      const r = await this.d.write('rto', { reason: p.notOrdered ? 'Customer says not ordered' : 'Customer does not want the order' });
      if (!this.accepted(r, 'rto')) return;
      this.s.ctx.booked = null;
      return this.say('returned');
    }
    const r = await this.d.write('address', { ...p.address });
    if (r.status === 'rejected' && r.code === 'NOT_SERVICEABLE') {
      const { pincode, ...rest } = p.address;
      this.s.ctx.draft.address = rest;
      this.s.ctx.collecting = 'pincode';
      return this.say('noService', { pin: pincode });
    }
    if (!this.accepted(r, 'address_updated')) return;
    this.s.ctx.draft.address = undefined;
    this.say('addressSaved');
    await this.thenSlot(p.date, p.slot);
  }

  private async commitSlot(date: string, slot: Slot): Promise<void> {
    const { ctx } = this.s;
    const r = await this.d.write('reattempt', { date, slot, note: 'Confirmed by customer on chat' });
    if (r.status === 'rejected' && (r.code === 'BAD_DATE' || r.code === 'SUNDAY')) {
      ctx.draft = {};
      ctx.collecting = 'when';
      return this.say('askWhen', { days: this.days() });
    }
    if (!this.accepted(r, 'reattempt')) return;
    ctx.booked = { date, slot };
    ctx.draft = {};
    this.say('booked', { day: this.day(date), slot: this.slot(slot) });
  }

  private async commitPrepaid(): Promise<void> {
    const { ctx } = this.s;
    const first = !ctx.prepaid;
    const r = await this.d.write('payment-mode', { mode: 'prepaid' });
    if (!this.accepted(r, 'prepaid')) return;
    ctx.prepaid = true;
    const link = r.status === 'done' ? r.shipment?.payment_link : null;
    this.say('prepaidDone', { link: link ?? '' });
    if (first) await this.thenSlot(ctx.draft.date, ctx.draft.slot);
  }

  /** A new address or payment mode still needs a delivery day. Book it if we have one, else ask. */
  private async thenSlot(date?: string, slot?: Slot): Promise<void> {
    const { ctx } = this.s;
    if (ctx.booked) return this.say('alreadyBooked', { day: this.day(ctx.booked.date), slot: this.slot(ctx.booked.slot) });
    if (!this.d.brand.allowedActions.reattempt) return;
    if (date && slot && deliveryDays(this.now, slot).includes(date)) return this.commitSlot(date, slot);
    ctx.collecting = 'when';
    this.say('askWhen', { days: this.days() });
  }

  /** Shared handling of a write result. False = the caller must not claim success. */
  private accepted(r: WriteResult, outcome: Outcome): boolean {
    const { s, d } = this;
    if (r.status === 'done') {
      s.status = 'resolved';
      s.outcome = outcome;
      return true;
    }
    if (r.status === 'pending') {
      this.say('saving');
      return false;
    }
    if (r.code === 'OPTED_OUT') {
      s.status = 'opted_out';
      s.outcome = 'opt_out';
      d.event('opted_out', 'The TMS says this customer opted out; staying silent');
      this.out = [];
      return false;
    }
    void this.toDesk(`TMS rejected the change: ${r.code}`);
    return false;
  }

  private async optOut(): Promise<void> {
    const { s, d } = this;
    s.status = 'opted_out';
    s.outcome = 'opt_out';
    s.ctx.pending = null;
    s.ctx.collecting = null;
    await d.write('opt-out', {}); // if the TMS is down the outbox keeps trying; we are silent from now on either way
    d.event('opted_out', 'Customer sent STOP');
    this.say('optedOut');
  }

  // --- Everything else ---
  private async toDesk(why: string): Promise<void> {
    this.s.status = 'needs_human';
    this.s.ctx.pending = null;
    this.d.event('handoff', why);
    this.say('deskWillHelp');
  }

  private async answerQuestion(u: Understanding): Promise<void> {
    if (u.question === 'item' || u.question === 'amount') this.say('aboutItem');
    else if (u.question === 'who') this.say('aboutUs');
    else if (u.question !== 'when') {
      const answer = this.d.sideAnswer(u.sideAnswer);
      if (answer) this.out.push(answer);
      else return this.unclear(u);
    }
    return this.askNext();
  }

  private async unclear(u: Understanding): Promise<void> {
    const { s, d } = this;
    // "Yes" to the opener means they want the parcel.
    if (u.answer === 'yes' && !s.ctx.pending && s.status !== 'resolved') return this.askNext();
    if (u.answer === 'yes' || (u.answer === 'no' && s.status === 'resolved')) return this.say('welcome');
    s.ctx.confused++;
    if (s.ctx.confused === 3) {
      s.status = 'needs_human';
      d.event('handoff', 'Three messages in a row the agent could not use');
      return this.say('handoff');
    }
    const answer = d.sideAnswer(u.sideAnswer);
    if (answer) this.out.push(answer);
    else this.say(u.intent === 'off_topic' ? 'offTopic' : 'notUnderstood');
    return this.askNext();
  }

  /** Repeat the question that is still open, so every reply moves the delivery forward. */
  private async askNext(): Promise<void> {
    const { s, d } = this;
    const { ctx } = s;
    const p = ctx.pending;
    if (p?.kind === 'reattempt') return this.say('confirmSlot', { day: this.day(p.date), slot: this.slot(p.slot) });
    if (p?.kind === 'prepaid') return this.say('confirmPrepaid');
    if (p?.kind === 'rto') return this.say('confirmReturn');
    if (p?.kind === 'address') {
      const { line1, landmark, city, pincode } = p.address;
      return this.say('confirmAddress', { address: [line1, landmark, `${city} ${pincode}`].filter(Boolean).join('\n') });
    }
    if (ctx.booked) return this.say('alreadyBooked', { day: this.day(ctx.booked.date), slot: this.slot(ctx.booked.slot) });
    if (s.outcome === 'rto') return this.say('returned');
    if (ctx.collecting === 'pincode') return this.askAddress(['needPin'], 'askMissing');
    if (ctx.collecting === 'address' || ctx.collecting === 'landmark' || (d.ndr.reason_code === 'ADDRESS_ISSUE' && s.outcome === null)) {
      return this.collectAddress({});
    }
    return this.schedule(null, null);
  }
}

export const isSlot = (x: unknown): x is Slot => (SLOTS as readonly unknown[]).includes(x);
