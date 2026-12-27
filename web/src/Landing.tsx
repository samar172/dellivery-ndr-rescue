import { type FormEvent, useState } from 'react';
import { api, LANGUAGES, REASONS } from './api';

const NAMES = ['Priya Nair', 'Arjun Mehta', 'Lakshmi Iyer', 'Rohit Verma', 'Meena Kumari', 'Imran Shaikh', 'Divya Raman', 'Suresh Yadav'];
const TRY: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'kal shaam ko bhej do',
  ADDRESS_ISSUE: 'Flat 302, Shanti Apartments, Sector 21, near SBI ATM, 560038',
  FUTURE_DELIVERY_REQUESTED: 'Sunday morning please',
  CUSTOMER_REFUSED: 'Give me 20% off and I will take it',
  COD_NOT_READY: 'UPI link bhej do',
};

export function Landing() {
  const [name, setName] = useState(() => NAMES[Math.floor(Math.random() * NAMES.length)]!);
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [language, setLanguage] = useState('en');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function start(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ token: string }>('/demo/start', 'POST', { reason_code: reason, language, customer_name: name });
      location.href = `/c/${r.token}`;
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="landing">
      <header>
        <p className="brandline">Dellivery NDR Rescue</p>
        <h1>A failed delivery is a conversation, not a return.</h1>
        <p className="lead">When a courier cannot deliver, the agent messages the customer in English, Hindi, Hinglish or Tamil, fixes the problem, and writes the result to the transport system.</p>
        <a className="button secondary" href="/ops">Open the ops console</a>
      </header>
      <form className="card try" onSubmit={start}>
        <h2>Try it as a customer</h2>
        <p className="muted">This creates a real failed delivery in the TMS sandbox and opens its chat.</p>
        <label>What went wrong
          <select value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label>First message in
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>{Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label>Customer name
          <input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={40} required />
        </label>
        <button className="button" disabled={busy}>{busy ? 'Creating the delivery…' : 'Start the chat'}</button>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="muted small">Then try: “{TRY[reason]}”</p>
      </form>
    </main>
  );
}
