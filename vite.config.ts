import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The browser app. `bun run build` writes dist/, which the server serves.
// In development, `bun run dev:web` proxies the server routes to `bun run dev`.
const server = 'http://localhost:3000'

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    proxy: Object.fromEntries(
      [
        '/api',
        '/files',
        '/login',
        '/logout',
        '/mcp',
        '/authorize',
        '/token',
        '/register',
        '/.well-known',
      ].map(path => [path, server]),
    ),
  },
})
