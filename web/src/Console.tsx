import { type FormEvent, useEffect, useState } from 'react';
import { api, usePolling } from './api';
import { Brands } from './Brands';
import { Inbox } from './Inbox';
import { Metrics } from './Metrics';

const TABS = { inbox: 'Conversations', metrics: 'Metrics', brands: 'Brands' } as const;
type Tab = keyof typeof TABS;

export function Console() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>(() => (location.hash.slice(1) in TABS ? (location.hash.slice(1) as Tab) : 'inbox'));
  useEffect(() => { api<{ user: string }>('/ops/me').then((r) => setUser(r.user), () => setUser(null)); }, []);
  useEffect(() => { history.replaceState(null, '', '#' + tab); }, [tab]);
  if (user === undefined) return <main className="center muted">Loading…</main>;
  if (user === null) return <Login onDone={setUser} />;
  return (
    <div className="console">
      <header className="topbar">
        <strong>NDR Rescue</strong>
        <nav>{(Object.keys(TABS) as Tab[]).map((t) => <button key={t} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>{TABS[t]}</button>)}</nav>
        <span className="muted who">{user}</span>
        <button className="link" onClick={() => void api('/ops/logout', 'POST').finally(() => setUser(null))}>Log out</button>
      </header>
      {tab === 'inbox' && <Inbox onLoggedOut={() => setUser(null)} />}
      {tab === 'metrics' && <Metrics />}
      {tab === 'brands' && <Brands />}
    </div>
  );
}

function Login({ onDone }: { onDone: (user: string) => void }) {
  const hint = usePolling<{ user?: string; password?: string }>('/ops/login-hint', 3_600_000).data;
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    try { onDone((await api<{ user: string }>('/ops/login', 'POST', { user, password })).user); } catch (err) { setError((err as Error).message); }
  }
  return (
    <main className="center">
      <form className="card login" onSubmit={submit}>
        <h1>Ops console</h1>
        <label>User name<input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" required autoFocus /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
        <button className="button">Log in</button>
        {hint?.user && <button type="button" className="button secondary" onClick={() => { setUser(hint.user!); setPassword(hint.password!); }}>Fill in the demo login</button>}
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </main>
  );
}
