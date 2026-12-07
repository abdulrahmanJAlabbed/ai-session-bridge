import React from 'react';
import ReactDOM from 'react-dom/client';
import '../sidepanel/style.css';

function OptionsApp() {
  return (
    <main className="mx-auto max-w-3xl p-6 font-sans">
      <h1 className="text-lg font-semibold tracking-tight text-slate-100">
        AI Session Bridge — Settings & Permissions
      </h1>
      <p className="mt-1 text-sm text-slate-400">
        Configure per-platform permissions, local storage retention, and optional Brain OS bridge scopes.
      </p>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <OptionsApp />
  </React.StrictMode>
);
