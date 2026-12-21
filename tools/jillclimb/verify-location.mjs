// All launches use the same source tree. The caller's directory must not
// affect the bytes esbuild hands to Jillclimb or the reported evidence.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('replaying from either the workbench project or the adapter gives identical evidence', () => {
  const entry = fileURLToPath(new URL('./replay.mjs', import.meta.url))
  const launch = (base) =>
    execFileSync(process.execPath, [entry], {
      cwd: new URL(base, import.meta.url),
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 1048576,
    })
  const root = launch('../../')
  const adapter = launch('./')
  assert.equal(JSON.parse(root).evidence.planHash, JSON.parse(adapter).evidence.planHash)
  assert.equal(root, adapter)
})
