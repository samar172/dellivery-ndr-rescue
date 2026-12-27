import { createRoot } from 'react-dom/client';
import { Chat } from './Chat';
import { Console } from './Console';
import { Landing } from './Landing';
import './styles.css';

const [page, token] = location.pathname.split('/').filter(Boolean);
createRoot(document.getElementById('root')!).render(page === 'c' && token ? <Chat token={token} /> : page === 'ops' ? <Console /> : <Landing />);
