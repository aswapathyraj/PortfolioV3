import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import './index.css'

// SPA owns scroll position: stop the browser restoring the previous page's
// mid-page offset on refresh / restart (kept out of index.html so a strict
// script-src CSP needs no inline-script exception).
if ('scrollRestoration' in history) {
  history.scrollRestoration = 'manual'
}

// After a new deploy, users with an old cached app may request stale chunk
// filenames. Reload once to pick up the fresh index/assets.
window.addEventListener('vite:preloadError', () => {
  const key = 'chunk-reload'
  if (!sessionStorage.getItem(key)) {
    sessionStorage.setItem(key, '1')
    window.location.reload()
  }
})
window.addEventListener('error', (event) => {
  const msg = String(event?.message || '')
  if (msg.includes('Failed to fetch dynamically imported module') || msg.includes('Importing a module script failed')) {
    const key = 'chunk-reload'
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, '1')
      window.location.reload()
    }
  }
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
