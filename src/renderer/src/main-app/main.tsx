import { createRoot } from 'react-dom/client'
import App from './App'
import { Dialogs } from '../components/Dialogs'
import '../common.css'
import { initTheme } from '../utils'
import { initSpeech } from '../speech'

initTheme()
initSpeech()
createRoot(document.getElementById('root')!).render(<><App /><Dialogs /></>)
