import { execSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, matchesGlob } from 'node:path'
import { describe, expect, it } from 'vitest'

// Keeps CLAUDE.md and .claude/rules small and their paths true ("Keeping these files small" in CLAUDE.md).

const ROOT = join(import.meta.dirname, '..')
const RULES = '.claude/rules'
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')
const rules = readdirSync(join(ROOT, RULES)).filter((f) => f.endsWith('.md')).map((f) => `${RULES}/${f}`)
// What git tracks or would track: leaves out node_modules, dist, _local and other worktrees.
const files = execSync('git ls-files --cached --others --exclude-standard', { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)

const lines = (text: string) => text.trimEnd().split('\n').length
const frontmatter = (text: string) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? ''
const paths = (text: string) => {
  const list = /^paths:\n((?:[ \t]*-.*(?:\n|$))+)/m.exec(frontmatter(text))?.[1] ?? ''
  return list.split('\n').map((l) => l.replace(/^\s*-\s*/, '').replace(/^(["'])(.*)\1\s*$/, '$2').trim()).filter(Boolean)
}
const imports = (text: string) => {
  const prose = text.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '')
  return [...prose.matchAll(/(?:^|\s)(@[\w~./][^\s]*)/g)].map((m) => m[1])
}

describe('instruction files', () => {
  it('CLAUDE.md stays small', () => {
    const text = read('CLAUDE.md')
    const fix = `CLAUDE.md: move what is about one area to a rule in ${RULES}, background to docs/internals`
    expect(lines(text), `${fix} (lines)`).toBeLessThanOrEqual(200)
    expect(text.length, `${fix} (characters)`).toBeLessThanOrEqual(10_000)
  })

  it.each(rules)('%s stays small', (file) => {
    const text = read(file)
    const fix = `${file}: split it by topic, or move background to docs/internals`
    expect(lines(text), `${fix} (lines)`).toBeLessThanOrEqual(150)
    expect(text.length, `${fix} (characters)`).toBeLessThanOrEqual(9_000)
  })

  it.each(rules)('%s loads for files that exist', (file) => {
    const patterns = paths(read(file))
    expect(patterns, `${file}: add a "paths" list to the frontmatter, or it loads in every session`).not.toEqual([])
    const dead = patterns.filter((p) => !files.some((f) => matchesGlob(f, p)))
    expect(dead, `${file}: these paths match no file; fix or remove them`).toEqual([])
  })

  it.each(['CLAUDE.md', ...rules])('%s imports nothing', (file) => {
    expect(imports(read(file)), `${file}: an @path loads that file too; name it in backticks instead`).toEqual([])
  })
})
