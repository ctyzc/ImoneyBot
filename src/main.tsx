import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initTelegramChrome } from './lib/telegram';
import { initAppearance, initViewportTracking } from './lib/theme';
import './styles/index.css';

initTelegramChrome();
initAppearance();
initViewportTracking();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
