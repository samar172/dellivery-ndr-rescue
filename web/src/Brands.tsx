import { useState } from 'react';
import { api, LANGUAGES, usePolling } from './api';

interface Config { tone: 'friendly' | 'formal'; allowedActions: Record<string, boolean>; languages: string[] }
const ACTIONS: Record<string, string> = { reattempt: 'Book re-attempts', address: 'Change address', prepaid: 'Switch to prepaid', rto: 'Confirm returns' };

export function Brands() {
  const { data, error } = usePolling<{ brand: string; config: Config }[]>('/ops/brands', 3_600_000);
  if (!data) return <main className="center muted">{error ? error.message : 'Loading…'}</main>;
  return (
    <main className="page">
      <div className="page-head"><h1>Brands</h1></div>
      <p className="muted">What the agent may do for each brand. Anything switched off goes to the desk. Changes apply from the next message.</p>
      <table className="brands">
        <thead><tr><th>Brand</th><th>Tone</th><th>Agent may</th><th>Languages</th><th><span className="sr">Saved</span></th></tr></thead>
        <tbody>{data.map((b) => <BrandRow key={b.brand} brand={b.brand} initial={b.config} />)}</tbody>
      </table>
    </main>
  );
}
function BrandRow({ brand, initial }: { brand: string; initial: Config }) {
  const [c, setC] = useState(initial);
  const [note, setNote] = useState('');
  async function save(next: Config) {
    const before = c;
    setC(next);
    setNote('Saving…');
    try { await api(`/ops/brands/${encodeURIComponent(brand)}`, 'PUT', next); setNote('Saved'); } catch (e) { setC(before); setNote((e as Error).message); }
  }
  return (
    <tr>
      <th scope="row">{brand}</th>
      <td><select aria-label={`Tone for ${brand}`} value={c.tone} onChange={(e) => void save({ ...c, tone: e.target.value as Config['tone'] })}><option value="friendly">Friendly</option><option value="formal">Formal</option></select></td>
      <td>{Object.entries(ACTIONS).map(([k, label]) => <label key={k} className="check"><input type="checkbox" checked={c.allowedActions[k]} onChange={(e) => void save({ ...c, allowedActions: { ...c.allowedActions, [k]: e.target.checked } })} />{label}</label>)}</td>
      <td>{Object.entries(LANGUAGES).map(([k, label]) => {
        const on = c.languages.includes(k);
        return <label key={k} className="check"><input type="checkbox" checked={on} disabled={on && c.languages.length === 1} onChange={() => void save({ ...c, languages: on ? c.languages.filter((l) => l !== k) : [...c.languages, k] })} />{label}</label>;
      })}</td>
      <td className="muted small" role="status">{note}</td>
    </tr>
  );
}
