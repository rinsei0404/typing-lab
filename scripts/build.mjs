import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'

const publicBuild = process.argv.includes('--public')
const basePath = publicBuild ? (process.env.PAGES_BASE_PATH ?? '').replace(/\/$/, '') : ''
if (basePath && (!/^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(basePath) ||
    basePath.split('/').some(segment => segment === '.' || segment === '..'))) {
  throw new Error('PAGES_BASE_PATH must be / or a site path such as /typing-lab/')
}
const url = (process.env.TYPING_LAB_SUPABASE_URL ?? '').trim().replace(/\/$/, '')
const key = (process.env.TYPING_LAB_SUPABASE_PUBLISHABLE_KEY ?? '').trim()
if ((url || key) && (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !/^sb_publishable_[a-zA-Z0-9_-]{16,200}$/.test(key))) {
  throw new Error('Set a Supabase project URL and a publishable key together. Secret keys are rejected.')
}

const options = { bundle: true, write: false, format: 'iife', target: 'es2022', legalComments: 'none' }
const [worker, source, style] = await Promise.all([
  build({ ...options, entryPoints: ['src/worker.ts'] }),
  readFile('src/index.html', 'utf8'),
  readFile('src/style.css', 'utf8')
])
const app = await build({
  ...options, entryPoints: ['src/main.ts'],
  define: { __WORKER_SOURCE__: JSON.stringify(worker.outputFiles[0].text), __CLOUD_CONFIG__: JSON.stringify(url && key ? { url, key } : null) }
})
await mkdir('dist', { recursive: true })
await writeFile('dist/index.html', source
  .replace(/  <!-- BASE_PATH -->\r?\n/, publicBuild ? '  <base href="' + basePath + '/">\n' : '')
  .replace('/* INLINE_STYLE */', () => style)
  .replace('/* INLINE_SCRIPT */', () => app.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')))
await writeFile('dist/.nojekyll', '')
console.log(publicBuild ? 'Built dist/index.html for ' + basePath + '/' : 'Built dist/index.html for offline use')
