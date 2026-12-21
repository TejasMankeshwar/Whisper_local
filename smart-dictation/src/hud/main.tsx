import React from 'react';
import ReactDOM from 'react-dom/client';
import '../styles/tokens.css';
import './hud.css';
import { HudApp } from './HudApp';

ReactDOM.createRoot(document.getElementById('hud-root')!).render(
  <React.StrictMode>
    <HudApp />
  </React.StrictMode>
);
