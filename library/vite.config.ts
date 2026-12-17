import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [react()],
  // The facts live in content/, which sponza.dev reads too.
  resolve: { alias: { '@content': fileURLToPath(new URL('../content', import.meta.url)) } },
})
