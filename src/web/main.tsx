import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './design-system/tokens.css'
import './index.css'
import App from './App.tsx'
import { ConfirmPage } from './screens/confirm/ConfirmPage'

/* The app has one page address of its own: /confirm, which every email link opens (vercel.json serves this file
   for it). Everything else is the single surface. */
const page = window.location.pathname === '/confirm' ? <ConfirmPage /> : <App />

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>)
