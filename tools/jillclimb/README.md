# EMA strategy replay

Choose chart-only mode or the workbench’s long-only 20/50 EMA strategy using only 50 observed one-minute candles. Test each choice against five unseen synthetic continuations for each of four warm-up histories. Compare the bundled native implementation with the Jillclimb guest.

Verify compounding, final-bar liquidation and drawdown on an open trade. `null` means chart-only mode or no completed trade. The EMA columns always show the comparison run. These synthetic returns exclude execution costs, slippage and leverage. No saved market data or exchange service is read.

## Run the check

Use Node 24 from the repository root. Install the locked development dependencies with `npm ci` first.

```sh
node tools/jillclimb/engine.mjs --setup
npm run replay:jillclimb
node --test tools/jillclimb/verify-location.mjs
```

Setup verifies the JavaScript wrapper and Wasm from [OpenAI’s Jillclimb demo](https://jillclimb.openai.chatgpt.site/) by SHA-256. Replays use the verified cache offline. Set `JILLCLIMB_DIR` to use a directory containing the exact pinned pair. If either hash changes, stop and review both artifacts. Never commit the binaries or session snapshots.

The location test compares the entire report from two working directories. Both must bundle the same source and produce the same plan hash.

## Try another decision

Inspect `samples`, `last`, `change` since the first close and `recent` over five intervals. Return `none` or `ema-cross`. The example requires a positive move across the observed window.

Save one JavaScript function expression in a separate file such as `../trial.js`.

```js
x => x.change > 0 ? 'ema-cross' : 'none'
```

Run `npm run replay:jillclimb -- --candidate ../trial.js`. Keep the policy hash and plan hash with the tested Git revision. Changed decisions are reported as differences. A bad action, a mismatched reference result or a resource failure exits nonzero.

Each decision starts from a fresh [Jillclimb](https://github.com/openai/jillclimb) checkpoint. The policy has no host callbacks. Only the trusted adapter and rule sources run in Node. The child process has a 20-second timeout per job and bounded output. The demo reports fuel on return, so the fuel check cannot interrupt a running instruction. Use reviewed local experiments only.
