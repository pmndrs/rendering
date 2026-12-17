import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: [
      // @pmndrs/sky 0.6 imports R3F's old `/webgpu` entry; since 10.0.0-beta.1 the main entry is the WebGPU one.
      { find: '@react-three/fiber/webgpu', replacement: '@react-three/fiber' },
      // @pmndrs/gi is not on npm yet: `pnpm gi` builds it into vendor/.
      { find: /^@pmndrs\/gi\/(.*)$/, replacement: fileURLToPath(new URL('./vendor/gi/dist/$1.js', import.meta.url)) },
    ],
    dedupe: ['three', 'react', 'react-dom', '@react-three/fiber'],
  },
  // The sky must share R3F's copy of three, and the BVH starts its workers from its own files.
  optimizeDeps: { exclude: ['@pmndrs/sky', '@pmndrs/bvh'] },
  // Where light-test.html, which is for development only, finds the bake of sponza/src/light.
  define: { __LIGHT_DATA__: JSON.stringify(fileURLToPath(new URL('../sponza/dist/light', import.meta.url)).replaceAll('\\', '/')) },
  build: { target: 'esnext' },
})
