import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/**
 * Dev-only frame grab. POST a data URL to /__capture and it lands on disk at
 * full resolution, which is the only reliable way to judge glyph legibility and
 * density against the reference stills — browser screenshots are downscaled.
 * Not part of the production build.
 */
function devCapture(): Plugin {
  return {
    name: 'dev-capture',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__capture', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          return res.end()
        }
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => {
          try {
            const { path, dataUrl } = JSON.parse(body) as { path: string; dataUrl: string }
            const out = resolve(server.config.root, path)
            mkdirSync(dirname(out), { recursive: true })
            writeFileSync(out, Buffer.from(dataUrl.split(',')[1], 'base64'))
            res.end(JSON.stringify({ ok: true, path: out }))
          } catch (err) {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, error: String(err) }))
          }
        })
      })
    },
  }
}

export default defineConfig({
  plugins: [devCapture()],
  server: {
    // Honour an assigned PORT so the launcher can pick a free one; fall back to
    // a non-default port, and never pin it, so a busy port just moves us along.
    port: Number(process.env.PORT) || 5180,
    strictPort: false,
    host: true,
  },
  build: { target: 'es2022', sourcemap: true },
})
