import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { LanguageProvider } from './i18n.jsx'
import { ToastProvider } from './ui/index.js'
import { logClient } from './clientLog.js'

// Script errors reach the server log (see clientLog.js).
window.addEventListener("error", (e) => logClient("script-error", null, { message: String(e.message).slice(0, 200), at: `${String(e.filename).split("/").pop()}:${e.lineno}` }));
window.addEventListener("unhandledrejection", (e) => logClient("script-error", null, { message: String(e.reason?.message || e.reason).slice(0, 200) }));

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <LanguageProvider>
      <ToastProvider>
        <App />
      </ToastProvider>
    </LanguageProvider>
  </StrictMode>,
)
