import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
import type { Plugin } from 'vite'

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8')) as { version: string }

// Short commit hash of the build, shown in the Help menu and attached to
// issue reports. CI hosts expose the SHA as an env var (the checkout may
// be shallow or lack .git); locally ask git, marking uncommitted changes
// with `-dirty` so a report from a dev build isn't mistaken for that commit.
function buildCommit(): string {
  const fromEnv = process.env.VITE_COMMIT_SHA ?? process.env.CF_PAGES_COMMIT_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA
  if (fromEnv) return fromEnv.slice(0, 7)
  try {
    const hash = execSync('git rev-parse --short=7 HEAD', { encoding: 'utf-8' }).trim()
    const dirty = execSync('git status --porcelain', { encoding: 'utf-8' }).trim() !== ''
    return dirty ? `${hash}-dirty` : hash
  } catch {
    return 'unknown'
  }
}

// Dev-only: serves the local test songs (`Test - *.nfz`, kept out of git) at `/__test-songs/`, so any dev server of any
// checkout or worktree can open them (`?dev=1`, File > Demo Songs). Folder: NF_TEST_SONGS_DIR, else `src/demos/` of the
// main checkout (the parent of git's common dir), else this checkout's. `apply: 'serve'`: never part of a build.
function testSongsDir(): string | null {
  const hasSongs = (d: string) => existsSync(d) && readdirSync(d).some((f) => /^Test - .*\.nfz$/.test(f))
  const candidates: string[] = []
  if (process.env.NF_TEST_SONGS_DIR) candidates.push(path.resolve(process.env.NF_TEST_SONGS_DIR))
  try {
    const common = execSync('git rev-parse --git-common-dir', { encoding: 'utf-8' }).trim()
    candidates.push(path.join(path.dirname(path.resolve(common)), 'src', 'demos'))
  } catch {
    /* not a git checkout */
  }
  candidates.push(path.resolve('src/demos'))
  return candidates.find(hasSongs) ?? null
}
function testSongsPlugin(): Plugin {
  return {
    name: 'notefall-test-songs',
    apply: 'serve',
    configureServer(server) {
      const dir = testSongsDir()
      const list = () => (dir ? readdirSync(dir).filter((f) => /^Test - .*\.nfz$/.test(f)).sort() : [])
      server.middlewares.use('/__test-songs', (req, res, next) => {
        const name = decodeURIComponent((req.url ?? '/').split('?')[0].replace(/^\//, ''))
        res.setHeader('Cache-Control', 'no-store')
        if (name === 'index.json') {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ dir, files: list() }))
          return
        }
        if (!dir || !list().includes(name)) return next()
        res.setHeader('Content-Type', 'application/octet-stream')
        res.end(readFileSync(path.join(dir, name)))
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), testSongsPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT__: JSON.stringify(buildCommit()),
  },
  build: {
    // privacy.html is a page of its own, served at /privacy.
    rollupOptions: { input: { main: path.resolve('index.html'), privacy: path.resolve('privacy.html') } },
  },
  resolve: {
    // onnxruntime-web (src/transcribe): the build without its WebAssembly inlined or emitted as an asset (it is over
    // the 25 MiB a Pages file may have; it comes from the sample CDN).
    conditions: ['onnxruntime-web-use-extern-wasm'],
  },
  server: {
    port: 5173,
    // Worktrees that symlink node_modules to another checkout (scripts/perf-bench.mjs does this) need that checkout
    // on the serving allow list: NF_VITE_FS_ALLOW=<dir>[:<dir>]. Unset = Vite's default, nothing changes.
    ...(process.env.NF_VITE_FS_ALLOW
      ? { fs: { allow: [path.resolve('.'), ...process.env.NF_VITE_FS_ALLOW.split(':')] } }
      : {}),
    // Dev-only proxy to the sample CDN. The R2 bucket's CORS allow-list
    // is locked to https://notefall.app, so a direct fetch from
    // http://localhost:* is blocked. Routing through the dev server
    // makes the request same-origin from the browser's perspective.
    // Production builds go to the CDN directly (no proxy involved).
    // SAMPLES_PROXY_TARGET=http://localhost:<port> points it at a local
    // static server laid out like the bucket (`<set>/<hash>/<file>`), to try
    // a prepared sample set before it is uploaded.
    proxy: {
      '/samples-cdn': {
        target: process.env.SAMPLES_PROXY_TARGET ?? 'https://samples.notefall.app',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/samples-cdn/, ''),
      },
      // HANDS_PROXY_TARGET=http://localhost:<port> answers `/v1:computeHandMotion` and `/v1/handMotions/…` in dev (in production
      // api.notefall.app does).
      ...(process.env.HANDS_PROXY_TARGET ? { '^/v1[:/]': { target: process.env.HANDS_PROXY_TARGET, changeOrigin: true } } : {}),
    },
  },
})
