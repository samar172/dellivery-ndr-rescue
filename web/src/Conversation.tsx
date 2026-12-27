import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { api, dateTime, LANGUAGES, REASONS, SOURCES, time, usePolling } from './api';
import { Linked } from './Chat';
import { Badge } from './Inbox';

interface Trace { source?: 'rules' | 'llm'; intent?: string; sentToLlm?: string | null; ms?: number }
interface Address { line1: string; landmark?: string; city: string; pincode: string }
interface Detail {
  conversation: { id: string; awb: string; token: string; status: string; outcome: string | null; mode: string; assignee: string | null; language: string; source: string };
  ndr: { brand: string; reason_code: string; courier_remark: string; attempt_no: number; attempted_at: string; cod_amount: number; customer: { name: string; phone: string }; address: Address; items: { name: string; qty: number }[] };
  messages: { id: number; role: 'customer' | 'agent' | 'ops'; text: string; at: string; meta: Trace | null }[];
  timeline: { id: number; actor: string; type: string; detail: string; at: string }[];
  writes: { id: string; action: string; status: string; attempts: number; error: string | null }[];
}
interface TmsState { status: string; payment_mode: string; next_attempt: { date: string; slot: string } | null; address: Address; opted_out: boolean; timeline?: { at: string; event: string; detail: string }[] }

const sentence = (s: string): string => {
  const t = s.replace(/_/g, ' ').toLowerCase().replace(/\b(ndr|cod|rto)\b/g, (w) => w.toUpperCase());
  return t[0]!.toUpperCase() + t.slice(1);
};
const oneLine = (a: Address): string => [a.line1, a.landmark, a.city, a.pincode].filter(Boolean).join(', ');

export function Conversation({ id, onClose }: { id: string; onClose: () => void }) {
  const path = `/ops/conversations/${id}`;
  const { data, error, reload } = usePolling<Detail>(path, 3000);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [data?.messages.length]);

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    try { await job(); await reload(); return true; } catch (e) { setProblem((e as Error).message); return false; } finally { setBusy(false); }
  }
  if (!data) return <section className="nothing"><p>{error ? error.message : 'Loading…'}</p></section>;
  const { conversation: c, ndr, messages, timeline, writes } = data;
  const human = c.mode === 'human';
  const act = (action: string, payload: unknown) => run(() => api(`${path}/actions`, 'POST', { action, payload }));

  return (
    <>
      <section className="thread">
        <header>
          <button className="link back" onClick={onClose}>← List</button>
          <div><h2>{ndr.customer.name}</h2><p className="muted">{c.awb} · {LANGUAGES[c.language]} · {SOURCES[c.source]}</p></div>
          <Badge {...c} />
          {human
            ? <button className="button secondary" disabled={busy} onClick={() => void run(() => api(`${path}/release`, 'POST'))}>Hand back to agent</button>
            : <button className="button" disabled={busy || c.status === 'opted_out'} onClick={() => void run(() => api(`${path}/takeover`, 'POST'))}>Take over</button>}
        </header>
        <div className="bubbles">
          {messages.map((m) => (
            <div key={m.id} className={`bubble ${m.role === 'customer' ? 'theirs' : 'mine'} ${m.role}`}>
              {m.role === 'ops' && <b>Desk</b>}
              <span><Linked text={m.text} /></span>
              <time>{time(m.at)}</time>
              {m.role === 'customer' && m.meta?.source && <TraceLine t={m.meta} />}
            </div>
          ))}
          {!messages.length && <p className="notice">Nothing was sent: this customer has opted out.</p>}
          <div ref={end} />
        </div>
        {problem && <p className="error" role="alert">{problem}</p>}
        {human ? (
          <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api(`${path}/messages`, 'POST', { text: message })).then((ok) => { if (ok) setMessage(''); }); }}>
            <input aria-label="Message to customer" value={message} onChange={(e) => setMessage(e.target.value)} placeholder={`Write to ${ndr.customer.name.split(' ')[0]}`} maxLength={1000} disabled={c.status === 'opted_out'} />
            <button aria-label="Send" disabled={busy || !message.trim()}>➤</button>
          </form>
        ) : <p className="composer-note">The agent is handling this chat. Take over to write yourself.</p>}
      </section>

      <aside className="side">
        <Block title="Shipment">
          <dl>
            <dt>Order</dt><dd>{ndr.brand}: {ndr.items.map((i) => i.name).join(', ')}, ₹{ndr.cod_amount} COD</dd>
            <dt>Failed</dt><dd>{REASONS[ndr.reason_code]}, attempt {ndr.attempt_no}, {dateTime(ndr.attempted_at)}</dd>
            <dt>Remark</dt><dd>{ndr.courier_remark}</dd>
            <dt>Address</dt><dd>{oneLine(ndr.address)}</dd>
            <dt>Phone</dt><dd>{ndr.customer.phone}</dd>
          </dl>
          <a className="link" href={`/c/${c.token}`} target="_blank" rel="noreferrer">Open the customer’s view</a>
        </Block>
        <LiveTms path={path} revision={writes.filter((w) => w.status === 'done').length} />
        {c.status !== 'opted_out' && <Actions busy={busy} act={act} address={ndr.address} onNoReply={() => run(() => api(`${path}/no-reply`, 'POST'))} canNudge={!human && ['awaiting_customer', 'in_progress'].includes(c.status)} />}
        <Block title="Timeline">
          <ol className="timeline">
            {timeline.map((e) => (
              <li key={e.id} className={e.type}><strong>{sentence(e.type)}</strong><span>{e.detail}</span><small>{dateTime(e.at)} · {e.actor.replace('ops:', 'desk: ')}</small></li>
            ))}
          </ol>
          {writes.some((w) => w.status === 'pending' || w.attempts > 1) && (
            <p className="muted small">{writes.filter((w) => w.status === 'pending' || w.attempts > 1).map((w) => `${w.action}: ${w.status} after ${w.attempts} rounds`).join('; ')}</p>
          )}
        </Block>
      </aside>
    </>
  );
}

function TraceLine({ t }: { t: Trace }) {
  const what = (t.intent ?? '').replace(/_/g, ' ');
  if (t.source === 'rules') return <small className="trace">Read by rules as “{what}”. Nothing left our server.</small>;
  return <details className="trace"><summary>Read by the LLM as “{what}” in {t.ms} ms</summary>Text it received: {t.sentToLlm}</details>;
}
const Block = ({ title, children }: { title: string; children: ReactNode }) => <section className="block"><h3>{title}</h3>{children}</section>;

/** Asked from the TMS itself, so the desk can compare it with our own record. */
function LiveTms({ path, revision }: { path: string; revision: number }) {
  const [state, setState] = useState<TmsState | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => { setState(null); }, [revision]);
  async function load() {
    setNote('Asking the TMS…');
    try { setState(await api<TmsState>(`${path}/tms`)); setNote(''); } catch (e) { setNote((e as Error).message); }
  }
  return (
    <Block title="In the TMS now">
      {state ? (
        <dl>
          <dt>Status</dt><dd>{sentence(state.status)}{state.opted_out ? ', opted out' : ''}</dd>
          <dt>Next attempt</dt><dd>{state.next_attempt ? `${state.next_attempt.date}, ${state.next_attempt.slot}` : 'None'}</dd>
          <dt>Payment</dt><dd>{sentence(state.payment_mode)}</dd>
          <dt>Address</dt><dd>{oneLine(state.address)}</dd>
          <dt>History</dt><dd>{state.timeline?.map((e) => sentence(e.event)).join(' → ')}</dd>
        </dl>
      ) : <button className="link" onClick={() => void load()}>Check live status</button>}
      {note && <p className="muted small">{note}</p>}
    </Block>
  );
}

function Actions({ busy, act, address, onNoReply, canNudge }: { busy: boolean; act: (action: string, payload: unknown) => Promise<boolean>; address: Address; onNoReply: () => Promise<boolean>; canNudge: boolean }) {
  // Same rule as the TMS: today to 3 days ahead in India, no Sundays.
  const days = [0, 1, 2, 3].map((i) => new Date(Date.now() + 5.5 * 3600_000 + i * 86_400_000)).filter((d) => d.getUTCDay() !== 0);
  const [form, setForm] = useState<'reattempt' | 'address' | 'rto' | null>(null);
  const [date, setDate] = useState(days[0]!.toISOString().slice(0, 10));
  const [slot, setSlot] = useState('morning');
  const [a, setA] = useState({ line1: address.line1, landmark: address.landmark ?? '', city: address.city, pincode: address.pincode });
  const submit = (action: string, payload: unknown) => (e: FormEvent) => { e.preventDefault(); void act(action, payload).then((ok) => { if (ok) setForm(null); }); };
  return (
    <Block title="Fix it yourself">
      <div className="actions">
        <button aria-expanded={form === 'reattempt'} onClick={() => setForm(form === 'reattempt' ? null : 'reattempt')}>Book re-attempt</button>
        <button aria-expanded={form === 'address'} onClick={() => setForm(form === 'address' ? null : 'address')}>Correct address</button>
        <button disabled={busy} onClick={() => void act('payment-mode', { mode: 'prepaid' })}>Send payment link</button>
        <button aria-expanded={form === 'rto'} onClick={() => setForm(form === 'rto' ? null : 'rto')}>Return to seller</button>
        {canNudge && <button disabled={busy} title="Does now what happens after the waiting time: one reminder, then the desk" onClick={() => void onNoReply()}>Skip ahead: no reply</button>}
      </div>
      {form === 'reattempt' && (
        <form className="inline" onSubmit={submit('reattempt', { date, slot })}>
          <select aria-label="Day" value={date} onChange={(e) => setDate(e.target.value)}>{days.map((d) => { const v = d.toISOString().slice(0, 10); return <option key={v} value={v}>{d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</option>; })}</select>
          <select aria-label="Slot" value={slot} onChange={(e) => setSlot(e.target.value)}><option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="evening">Evening</option></select>
          <button className="button" disabled={busy}>Book</button>
        </form>
      )}
      {form === 'address' && (
        <form className="inline" onSubmit={submit('address', a)}>
          <input aria-label="House and street" value={a.line1} onChange={(e) => setA({ ...a, line1: e.target.value })} required minLength={3} />
          <input aria-label="Landmark" placeholder="Landmark" value={a.landmark} onChange={(e) => setA({ ...a, landmark: e.target.value })} />
          <input aria-label="City" value={a.city} onChange={(e) => setA({ ...a, city: e.target.value })} required />
          <input aria-label="Pincode" value={a.pincode} onChange={(e) => setA({ ...a, pincode: e.target.value })} pattern="[1-9][0-9]{5}" title="6 digits" required />
          <button className="button" disabled={busy}>Save address</button>
        </form>
      )}
      {form === 'rto' && (
        <div className="inline"><p>This cancels the delivery and tells the customer.</p><button className="button danger" disabled={busy} onClick={() => void act('rto', { reason: 'Confirmed by the NDR desk' }).then((ok) => { if (ok) setForm(null); })}>Return to seller</button></div>
      )}
    </Block>
  );
}
