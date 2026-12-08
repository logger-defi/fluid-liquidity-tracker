// Live read-only snapshot via core.js. Usage: node tools/live_snapshot.mjs <rpc> [wallet] [thresholdUSDC] [mode]
import { createRequire } from 'module'; const require = createRequire(import.meta.url);
const C = require('../src/core.js');
const [rpc, wallet = '', thr = '500', mode = wallet ? 'personal' : 'general'] = process.argv.slice(2);
const t = C.parseUsdc(thr).value;
const s = await C.readSnapshot(rpc, { wallet: wallet.toLowerCase(), threshold: t, mode });
const j = JSON.stringify(s, (k, v) => typeof v === 'bigint' ? v.toString() : v, 1);
console.log(j.replace(new RegExp(wallet || '^$', 'gi'), '<wallet>'));
console.log('signal input:', JSON.stringify(C.signalInput(s, { wallet, threshold: t, mode }), (k, v) => typeof v === 'bigint' ? v.toString() : v));
