import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
import App from './App'
import { Callback } from './auth/Callback'
import { callbackPath } from './auth/session'

// index.html and callback.html load this same bundle; the path decides which screen runs.
const isCallback = window.location.pathname === callbackPath()

// Registered from the bundle (no inline script, so the CSP needs no exception). Scope: /gym/.
if (!isCallback) registerSW({ immediate: true })

createRoot(document.getElementById('root')!).render(<StrictMode>{isCallback ? <Callback /> : <App />}</StrictMode>)
