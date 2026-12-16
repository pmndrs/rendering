import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    // @pmndrs/sky 0.6 imports R3F's old `/webgpu` entry; since 10.0.0-beta.1 the main entry is the WebGPU one.
    alias: { '@react-three/fiber/webgpu': '@react-three/fiber' },
    dedupe: ['three', 'react', 'react-dom', '@react-three/fiber'],
  },
  optimizeDeps: { exclude: ['@pmndrs/sky'] },
  build: { target: 'esnext' },
})
