import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './lite.ts';
import { App } from './App.tsx';
import { keepFocus } from './focus-keep.ts';
import './fonts.css';
import './styles.css';
import './atelier.css';
import './lite.css';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

keepFocus();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
