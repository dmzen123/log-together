import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  // GitHub Pages hosts this preview under /log-together/.
  // Local development continues to use the root path.
  base: process.env.GITHUB_ACTIONS ? '/log-together/' : '/',
  plugins: [react()],
})
