import { useState } from 'react';
import { api, LANGUAGES, OUTCOMES, REASONS, SOURCES, usePolling } from './api';

interface Group { key: string | null; total: number; replied: number; rescued: number }
interface Data {
  contacted: number; finished: number; leftToDesk: number; replied: number; resolved: number; rescued: number; rto: number; needsHuman: number; reminders: number;
  rescuedPct: number | null; rescuedOfRepliedPct: number | null; medianMinutesToResolve: number | null;
  cost: { llmInr: number; messagesInr: number; totalInr: number; perRescuedInr: number | null; llmCalls: number; whatsappTemplateInr: number };
  byOutcome: Group[]; byLanguage: Group[]; byReason: Group[]; bySource: Group[]; writes: { status: string; total: number; retried: number }[];
}
const pct = (n: number | null) => (n === null ? '–' : `${n.toFixed(1)}%`);
const inr = (n: number | null) => (n === null ? '–' : `₹${n.toFixed(2)}`);
const duration = (m: number | null) => (m === null ? '–' : m < 1 ? `${Math.round(m * 60)} s` : m < 90 ? `${m.toFixed(0)} min` : `${(m / 60).toFixed(1)} h`);

export function Metrics() {
  const [source, setSource] = useState('');
  const { data: d, error, reload } = usePolling<Data>(`/ops/metrics${source ? `?source=${source}` : ''}`, 8000);
  const [note, setNote] = useState('');
  async function play() {
    try {
      const { started } = await api<{ started: number }>('/ops/simulate', 'POST', { count: 40 });
      setNote(started ? `${started} customers from the pilot pack are now replying. This takes a few minutes.` : 'A simulation is already running, or no conversation is waiting.');
      void reload();
    } catch (e) { setNote((e as Error).message); }
  }
  if (!d) return <main className="center muted">{error ? error.message : 'Loading…'}</main>;
  const writes = d.writes.reduce((a, w) => a + w.total, 0);
  const pending = d.writes.find((w) => w.status === 'pending')?.total ?? 0;
  return (
    <main className="page">
      <div className="page-head">
        <h1>Pilot metrics</h1>
        <select aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}><option value="">All sources</option>{Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button className="button secondary" onClick={() => void play()}>Play 40 sample customers</button>
      </div>
      {note && <p className="muted" role="status">{note}</p>}
      <div className="tiles">
        <Tile label="Contacted" value={d.contacted.toLocaleString('en-IN')} note={`${d.replied.toLocaleString('en-IN')} replied, ${(d.contacted - d.finished).toLocaleString('en-IN')} still open`} />
        <Tile label="Resolved" value={d.resolved.toLocaleString('en-IN')} note={`Returns confirmed: ${d.rto}. Waiting for a person: ${d.needsHuman}`} />
        <Tile label="Rescued" value={pct(d.rescuedPct)} note={`${d.rescued} of ${d.finished} finished conversations; ${pct(d.rescuedOfRepliedPct)} of those who replied`} strong />
        <Tile label="Median time to resolve" value={duration(d.medianMinutesToResolve)} note="From first message to TMS update. Goal: under 2 h" />
        <Tile label="Cost per rescued shipment" value={inr(d.cost.perRescuedInr)} note="Finance limit: ₹10. A return costs ₹150 to ₹200" />
      </div>
      <p className="muted small">
        “Rescued” means a new slot, corrected address or online payment is saved in the TMS. Whether the parcel was then delivered is not in the sandbox. Open conversations are not counted in the rate.
        {!source && d.leftToDesk > 0 && ` ${d.leftToDesk.toLocaleString('en-IN')} failures were already more than 24 hours old and were left to the desk.`}
        {!source && d.bySource.some((g) => g.key === 'simulated') && ' These totals include simulated customers, who answer within seconds. Choose a source to separate them.'}
      </p>
      <div className="charts">
        <Bars title="Outcomes" rows={d.byOutcome.filter((g) => g.key).map((g) => ({ label: OUTCOMES[g.key!] ?? g.key!, value: g.total, text: String(g.total) }))} />
        <Bars title="Rescued, of customers who replied, by failure reason" max={100} rows={rate(d.byReason, REASONS)} />
        <Bars title="Rescued, of customers who replied, by language" max={100} rows={rate(d.byLanguage, LANGUAGES)} />
        <section className="card">
          <h2>Cost and write-backs</h2>
          <dl className="facts">
            <dt>Messages</dt><dd>{inr(d.cost.messagesInr)} ({d.contacted + d.reminders} WhatsApp templates at an assumed ₹{d.cost.whatsappTemplateInr})</dd>
            <dt>LLM</dt><dd>{inr(d.cost.llmInr)} for {d.cost.llmCalls} calls. The rules read the other messages for nothing.</dd>
            <dt>TMS writes</dt><dd>{writes} in total, {pending} waiting for the TMS</dd>
          </dl>
        </section>
      </div>
    </main>
  );
}
const rate = (groups: Group[], names: Record<string, string>) =>
  groups.filter((g) => g.replied > 0).map((g) => { const v = (100 * g.rescued) / g.replied; return { label: names[g.key ?? ''] ?? g.key ?? '', value: v, text: `${v.toFixed(0)}% (${g.rescued} of ${g.replied})` }; });

const Tile = ({ label, value, note, strong }: { label: string; value: string; note: string; strong?: boolean }) => (
  <section className={`card tile ${strong ? 'strong' : ''}`}><h2>{label}</h2><p className="value">{value}</p><p className="muted small">{note}</p></section>
);
/** One hue, value written next to every bar, so the chart also works as a table. */
function Bars({ title, rows, max }: { title: string; max?: number; rows: { label: string; value: number; text: string }[] }) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="card">
      <h2>{title}</h2>
      {rows.length ? <table className="bars"><tbody>{rows.map((r) => (
        <tr key={r.label} title={`${r.label}: ${r.text}`}><th scope="row">{r.label}</th><td><span className="bar" style={{ width: `${(r.value / top) * 62}%` }} /><span className="num">{r.text}</span></td></tr>
      ))}</tbody></table> : <p className="muted">No replies yet.</p>}
    </section>
  );
}
