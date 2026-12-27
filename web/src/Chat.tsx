import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, time, usePolling } from './api';

interface ChatData {
  brand: string; name: string; item: string; status: string; withHuman: boolean;
  messages: { id: number; role: 'customer' | 'agent' | 'ops'; text: string; at: string }[];
}
/** Only https links to the payment page become clickable; everything else stays text. */
export function Linked({ text }: { text: string }) {
  return <>{text.split(/(https:\/\/\S+)/).map((p, i) => (p.startsWith('https://') ? <a key={i} href={p} target="_blank" rel="noreferrer">{p}</a> : p))}</>;
}

export function Chat({ token }: { token: string }) {
  const { data, error, reload } = usePolling<ChatData>(`/chat/${token}`, 2500);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [failed, setFailed] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const toEnd = () => end.current?.scrollIntoView({ block: 'end' });
    toEnd();
    window.addEventListener('resize', toEnd); // the phone keyboard opening must not hide the last message
    return () => window.removeEventListener('resize', toEnd);
  }, [data?.messages.length, sending]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setDraft('');
    setFailed('');
    setSending(text);
    try {
      await api(`/chat/${token}/messages`, 'POST', { text });
      await reload();
    } catch (err) {
      setFailed((err as Error).message);
      setDraft(text);
    }
    setSending(null);
  }

  if (error?.status === 404) return <main className="center"><h1>This chat link is not valid</h1><a className="button" href="/">Start a new chat</a></main>;
  return (
    <div className="phone">
      <header className="chat-head">
        <a href="/" aria-label="Back">←</a>
        <div className="avatar" aria-hidden="true">D</div>
        <div><strong>Dellivery</strong><span>{data ? `${data.brand} · ${data.item}` : 'Loading…'}</span></div>
        <a className="console-link" href="/ops">Ops console</a>
      </header>
      <div className="bubbles" role="log" aria-live="polite">
        {data?.messages.map((m) => (
          <div key={m.id} className={`bubble ${m.role === 'customer' ? 'mine' : 'theirs'}`}>
            {m.role === 'ops' && <b>Support desk</b>}
            <span><Linked text={m.text} /></span>
            <time>{time(m.at)}</time>
          </div>
        ))}
        {sending && <><div className="bubble mine faded"><span>{sending}</span></div>{!data?.withHuman && <div className="bubble theirs typing" aria-label="Typing"><i /><i /><i /></div>}</>}
        {data?.status === 'opted_out' && <p className="notice">This customer has opted out. No more messages will be sent.</p>}
        <div ref={end} />
      </div>
      {failed && <p className="error" role="alert">{failed}</p>}
      <form className="composer" onSubmit={send}>
        <input aria-label="Message" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Message" maxLength={1000} autoFocus autoComplete="off" />
        <button aria-label="Send" disabled={!draft.trim() || !!sending}>➤</button>
      </form>
    </div>
  );
}
