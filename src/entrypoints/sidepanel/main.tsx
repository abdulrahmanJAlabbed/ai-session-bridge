import React from 'react';
import ReactDOM from 'react-dom/client';
import './style.css';

function SidePanelApp() {
  return (
    <main className="min-h-[100dvh] p-4 font-sans">
      <h1 className="text-base font-semibold tracking-tight text-slate-100">AI Session Bridge</h1>
      <p className="mt-1 text-xs text-slate-400">Initializing local workspace...</p>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SidePanelApp />
  </React.StrictMode>
);
