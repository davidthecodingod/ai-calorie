import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { PublikGate } from './components/PublikGate'
import { StoreProvider } from './store'
import './publik-report.js'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PublikGate>
      <StoreProvider>
        <App />
      </StoreProvider>
    </PublikGate>
  </StrictMode>,
)
