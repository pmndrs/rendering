import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/')
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: [{ find: '@content', replacement: here('../content') }],
    dedupe: ['three', 'react', 'react-dom'],
  },
  optimizeDeps: { exclude: ['@pmndrs/sky'] },
  // Until the full bake has its own build folder, the building and its light come from sponza/src/light's output.
  define: { __LIGHT_DATA__: JSON.stringify(here('../sponza/dist/light')) },
  server: { fs: { allow: [here('..')] } },
  build: { target: 'esnext' },
})
