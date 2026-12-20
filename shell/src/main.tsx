import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './fonts.css';
import './styles.css';
import './atelier.css';

// Low-GPU mode (?lite=1 to enable, ?lite=0 to disable, persisted in localStorage).
try {
  const liteParam = new URLSearchParams(window.location.search).get('lite');
  if (liteParam === '1' || liteParam === 'true') localStorage.setItem('tilee.lite', '1');
  else if (liteParam === '0' || liteParam === 'false') localStorage.removeItem('tilee.lite');
  if (localStorage.getItem('tilee.lite') === '1') document.documentElement.dataset.lite = '1';
} catch {
  // Ignore storage restrictions; URL param still applies for this load.
  const liteParam = new URLSearchParams(window.location.search).get('lite');
  if (liteParam === '1' || liteParam === 'true') document.documentElement.dataset.lite = '1';
}

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
