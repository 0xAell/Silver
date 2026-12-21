// Fit the policy to an observed prefix only. Evaluate the continuation separately.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { call, comparePolicy, replay } from './engine.mjs'
const entry = fileURLToPath(new URL('../../src/workbench/strategies.ts', import.meta.url))
const config = {
  // esbuild labels source modules relative to this directory. Keep those
  // labels identical when Node starts in the suite or in the project root.
  absWorkingDir: fileURLToPath(new URL('./', import.meta.url)),
  entryPoints: [entry],
  bundle: true,
  platform: 'neutral',
  target: 'es2022',
  write: false,
  legalComments: 'none',
}
const bundle = buildSync({ ...config, format: 'esm' }).outputFiles[0]
const { STRATEGIES } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)
const setup = [buildSync({ ...config, format: 'iife', globalName: 'workbench' }).outputFiles[0].text]
const candles = (prices) =>
  prices.map((close, i) => {
    const open = prices[i - 1] ?? close,
      open_time = i * 60000,
      close_time = open_time + 59999
    return {
      symbol: 'fixture',
      interval: '1m',
      open_time,
      close_time,
      open_time_utc: new Date(open_time).toISOString(),
      close_time_utc: new Date(close_time).toISOString(),
      open,
      close,
      high: Math.max(open, close),
      low: Math.min(open, close),
      volume: 1,
      trade_count: 1,
    }
  })
const ramp = (n, step, start = 100) => Array.from({ length: n }, (_, i) => start + (i + 1) * step)
const prefixes = [ramp(50, 0), ramp(50, -0.5), ramp(50, 0.5), [...ramp(26, 1), ...ramp(24, -1, 126)]]
const tails = [
  ramp(24, 0, 0),
  ramp(24, 2, 0),
  ramp(24, -1, 0),
  [...ramp(8, 3, 0), ...ramp(16, -3, 24)],
  [2, 12, 10, 15, 11, 9, 10, 16],
]
const decisions = prefixes.map((p) => ({
  samples: p.length,
  last: p.at(-1),
  change: p.at(-1) - p[0],
  recent: p.at(-1) - p.at(-6),
}))
const policy = comparePolicy(decisions, ['none', 'ema-cross'], (x) => (x.recent < 0 ? 'none' : 'ema-cross'))
const cases = prefixes.flatMap((p, i) =>
  tails.map((tail, j) => ({ i, j, series: candles(p.concat(tail.map((v) => p.at(-1) + v))) })),
)
function trial(series, strategies = workbench.STRATEGIES) {
  return strategies.map((x) => x.run(series))
}
const { rows, ...evidence } = replay({
  setup,
  branches: cases.map(({ i, j, series }) => ({ name: i + '-' + j, expr: call(trial, series) })),
})
const results = rows.map(({ value }, idx) => {
  const { i, j, series } = cases[idx]
  assert.deepEqual(value, trial(series, STRATEGIES))
  const [none, test] = value
  assert.equal(none, null)
  if (test) {
    assert.equal(test.tradeCount, test.trades.length)
    assert.ok(test.maxDrawdownPct <= 0)
    assert.ok(
      test.trades.every((t) => t.entryTime <= t.exitTime && t.exitTime <= series.at(-1).close_time_utc),
    )
    const growth = test.trades.reduce((v, t) => (v * t.exitPrice) / t.entryPrice, 1)
    assert.ok(Math.abs((growth - 1) * 100 - test.totalReturnPct) < 1e-8)
  }
  return {
    prefix: i,
    tail: j,
    action: policy.actions[i],
    trades: test?.tradeCount ?? 0,
    emaReturnPct: test?.totalReturnPct ?? null,
    drawdownPct: test?.maxDrawdownPct ?? null,
    selectedReturnPct: policy.actions[i] === 'none' ? null : (test?.totalReturnPct ?? null),
  }
})
assert.equal(results[0].trades, 0)
assert.equal(rows[1].value[1].trades.at(-1).exitTime, cases[1].series.at(-1).close_time_utc)
assert.ok(results[4].drawdownPct < 0 && results[4].emaReturnPct > 0)
console.log(JSON.stringify({ evidence, decisions, results, policy }))
