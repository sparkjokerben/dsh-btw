#!/usr/bin/env node
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const check = (condition, message) => { if (!condition) problems.push(message) }

const readText = async name => {
  try { return await readFile(join(packageDir, name), 'utf8') }
  catch (error) { problems.push(`${name} unreadable: ${error.message}`); return '' }
}

const manifest = JSON.parse(await readText('package.json'))
check(manifest.name === '@gooftoken/dsh-btw', `unexpected package name: ${String(manifest.name)}`)
check(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version), `unexpected version: ${String(manifest.version)}`)
check(manifest.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch must be "./cordis.patch.yml"')
check(manifest.dsh?.client?.platform === 'web', 'dsh.client.platform must be "web"')
check(Array.isArray(manifest.dsh?.client?.inject) && manifest.dsh.client.inject.length > 0, 'dsh.client.inject must not be empty')
check(manifest.exports?.['./icon'] === './assets/icon.svg', 'missing ./icon export')
check((await readText('cordis.patch.yml')).includes(manifest.name), 'bundle patch does not insert the package')

const entry = join(packageDir, 'lib', 'index.js')
try {
  const plugin = await import(pathToFileURL(entry).href)
  check(plugin.name === 'gooftoken-btw', `unexpected plugin name: ${String(plugin.name)}`)
  check(Array.isArray(plugin.inject) && ['commands', 'subagents', 'tools'].every(item => plugin.inject.includes(item)), 'inject must include commands, subagents and tools')
  check(typeof plugin.apply === 'function', 'apply must be exported')
  check(plugin.Config !== undefined, 'Config must be exported')
} catch (error) {
  problems.push(`lib/index.js failed to load: ${error.message}`)
}

const source = await readText('lib/index.js')
const staticImports = source.match(/^\s*import\s+[^;]*from\s+['"][^'"]+['"]/gm) ?? []
for (const name of ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-subagent', '@deepseek-ai/dsh-agent']) {
  check(!staticImports.some(line => line.includes(name)), `lib/index.js must not statically import ${name}`)
}
const declared = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])
const imported = new Set([...source.matchAll(/\bfrom\s+["'](@deepseek-ai\/[^"']+)["']/g)].map(match => match[1].split('/').slice(0, 2).join('/')))
const undeclared = [...imported].filter(name => !declared.has(name))
check(undeclared.length === 0, `undeclared runtime host imports: ${undeclared.join(', ')}`)

const client = await readText('lib/client.js')
check(client.includes('window.__ModuleLoader__.load'), 'lib/client.js is not a client bundle')
check(client.includes(manifest.name), 'lib/client.js registers the wrong plugin id')

const locales = (await readdir(join(packageDir, 'locale'))).filter(name => name.endsWith('.json')).sort()
check(locales.length === 8, `expected 8 locales, found ${locales.length}`)
for (const file of locales) {
  const name = `locale/${file}`
  try {
    const meta = JSON.parse(await readText(name)).meta ?? {}
    check(typeof meta.title === 'string' && meta.title.trim() !== '', `${name}: meta.title missing`)
    check(typeof meta.description === 'string' && meta.description.trim() !== '', `${name}: meta.description missing`)
    const detail = file === 'zh.json' ? 'docs/DETAIL.zh.md' : 'docs/DETAIL.md'
    check(meta.detail === detail, `${name}: meta.detail must be "${detail}"`)
    check(manifest.files?.includes('docs'), 'manifest files must include docs')
    const info = await stat(join(packageDir, meta.detail))
    check(info.isFile() && info.size > 0 && info.size <= 1024 * 1024, `${meta.detail}: invalid detail document`)
  } catch (error) {
    problems.push(`${name}: ${error.message}`)
  }
}

try {
  const icon = await stat(join(packageDir, 'assets', 'icon.svg'))
  check(icon.isFile() && icon.size > 0 && icon.size <= 256 * 1024, 'assets/icon.svg is missing or too large')
} catch (error) {
  problems.push(`assets/icon.svg unreadable: ${error.message}`)
}

if (problems.length > 0) {
  console.error(`dsh-btw dist failed:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log('dsh-btw dist OK')
