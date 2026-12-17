import '@fontsource-variable/instrument-sans'
import '@fontsource/marcellus'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { sponza } from '@content/sponza'
import { ModelPage } from './ModelPage'
import './style.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ModelPage model={sponza} picture={{ src: './sponza-court.avif', caption: 'Ultra-light with curtains, in baked afternoon light.' }} />
  </StrictMode>,
)
