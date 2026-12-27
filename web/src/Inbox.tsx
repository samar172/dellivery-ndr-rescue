import { useEffect, useState } from 'react';
import { ago, LANGUAGES, OUTCOMES, REASONS, SOURCES, STATUSES, usePolling } from './api';
import { Conversation } from './Conversation';

interface Row {
  id: string; awb: string; status: string; outcome: string | null; mode: string; assignee: string | null; language: string; source: string; updated_at: string;
  brand: string; reason_code: string; customer: string; last_text: string | null; last_role: string | null;
}
interface List { total: number; page: number; pages: number; rows: Row[] }

export function Badge({ status, outcome, mode }: { status: string; outcome: string | null; mode: string }) {
  if (mode === 'human') return <span className="badge human">With a person</span>;
  const label = status === 'resolved' && outcome ? OUTCOMES[outcome] : STATUSES[status];
  return <span className={`badge ${status}`}>{label}</span>;
}
function Filter({ label, value, options, onChange }: { label: string; value: string; options: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={value ? 'set' : ''}>
      <option value="">{label}: all</option>
      {Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  );
}

const EMPTY = { status: '', reason: '', language: '', outcome: '', source: '', q: '' };
export function Inbox({ onLoggedOut }: { onLoggedOut: () => void }) {
  const [f, setF] = useState(EMPTY);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const query = new URLSearchParams({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), page: String(page) });
  const { data, error } = usePolling<List>(`/ops/conversations?${query}`, 5000);
  useEffect(() => { if (error?.status === 401) onLoggedOut(); }, [error, onLoggedOut]);
  const set = (k: keyof typeof EMPTY) => (v: string) => { setF({ ...f, [k]: v }); setPage(1); };

  return (
    <div className={`inbox ${open ? 'has-open' : ''}`}>
      <section className="list">
        <div className="filters">
          <input type="search" placeholder="Customer or AWB" aria-label="Search" value={f.q} onChange={(e) => set('q')(e.target.value)} />
          <Filter label="Status" value={f.status} options={{ ...STATUSES, with_human: 'With a person' }} onChange={set('status')} />
          <Filter label="Outcome" value={f.outcome} options={OUTCOMES} onChange={set('outcome')} />
          <Filter label="Reason" value={f.reason} options={REASONS} onChange={set('reason')} />
          <Filter label="Language" value={f.language} options={LANGUAGES} onChange={set('language')} />
          <Filter label="Source" value={f.source} options={SOURCES} onChange={set('source')} />
        </div>
        <p className="count">
          {data ? `${data.total.toLocaleString('en-IN')} conversations` : error ? error.message : 'Loading…'}
          {Object.values(f).some(Boolean) && <button className="link" onClick={() => { setF(EMPTY); setPage(1); }}>Clear filters</button>}
        </p>
        <ul>
          {data?.rows.map((r) => (
            <li key={r.id}>
              <button className={`row ${open === r.id ? 'open' : ''}`} onClick={() => setOpen(r.id)}>
                <span className="line"><strong>{r.customer}</strong><time>{ago(r.updated_at)}</time></span>
                <span className="preview">{r.last_text ? `${r.last_role === 'customer' ? '' : r.last_role === 'ops' ? 'Desk: ' : 'Agent: '}${r.last_text}` : 'Nothing sent'}</span>
                <span className="line"><Badge {...r} /><small>{r.brand} · {REASONS[r.reason_code]}{r.source === 'simulated' ? ' · simulated' : ''}</small></span>
              </button>
            </li>
          ))}
          {data && !data.rows.length && <li className="empty">No conversations match these filters.</li>}
        </ul>
        {data && data.pages > 1 && (
          <div className="pager">
            <button className="link" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span>{page} of {data.pages}</span>
            <button className="link" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </section>
      {open ? <Conversation key={open} id={open} onClose={() => setOpen(null)} /> : <section className="nothing"><p>Choose a conversation to read it, see its timeline, or take over.</p></section>}
    </div>
  );
}
