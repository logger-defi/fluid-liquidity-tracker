// Unit tests for core logic on mock data. Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import vm from 'vm';
import { selector, keccak256 } from '../tools/keccak.mjs';

// Load core exactly as embedded in the built HTML (tests the shipped artifact)
const root = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(root + 'Fluid_Liquidity_Tracker.html', 'utf8');
const coreSrc = html.match(/<script id="core">([\s\S]*?)<\/script>/)[1];
const ctx = { TextEncoder, TextDecoder, URL, AbortController, setTimeout, clearTimeout, console, BigInt };
ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(coreSrc, ctx);
const C = ctx.DLM_CORE;
const U = n => BigInt(Math.round(n * 1e6));

test('selectors match keccak256 of signatures', () => {
  const sigs = { isWithdrawalsPaused: 'isWithdrawalsPaused()', getIdleBalance: 'getIdleBalance()', getWithdrawalFeeBPS: 'getWithdrawalFeeBPS()', getFUSDC: 'getFUSDC()', asset: 'asset()', balanceOf: 'balanceOf(address)', convertToAssets: 'convertToAssets(uint256)', previewRedeem: 'previewRedeem(uint256)', maxWithdraw: 'maxWithdraw(address)', withdraw: 'withdraw(uint256,address,address)', redeem: 'redeem(uint256,address,address)' };
  for (const [k, s] of Object.entries(sigs)) assert.equal(C.SEL[k], selector(s), k);
  assert.equal(selector('FluidLiteVaultError(uint256)'), '0xf72897a8');
  assert.equal(C.keccak256Hex('abc'), keccak256('abc'));
  assert.equal(C.keccak256Hex(''), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
});

test('address validation incl. EIP-55', () => {
  assert.equal(C.validateAddress('').empty, true);
  assert.equal(C.validateAddress('0x123').ok, false);
  assert.equal(C.validateAddress('0x273DA948ACa9261043fbdb2a857BC255ECC29012').ok, true);       // valid checksum
  assert.equal(C.validateAddress('0x273dA948ACa9261043fbdb2a857BC255ECC29012').ok, false);      // broken checksum
  assert.equal(C.validateAddress('0x273da948aca9261043fbdb2a857bc255ecc29012').address, '0x273da948aca9261043fbdb2a857bc255ecc29012');
  assert.equal(C.validateAddress('0x0000000000000000000000000000000000000000').ok, false);
});

test('USDC amounts: parse/format with BigInt, decimals = 6', () => {
  assert.equal(C.parseUsdc('500').value, 500000000n);
  assert.equal(C.parseUsdc('1 000').value, 1000000000n);
  assert.equal(C.parseUsdc('0,5').value, 500000n);
  assert.equal(C.parseUsdc('0.000001').value, 1n);
  assert.equal(C.parseUsdc('0.0000001').ok, false);
  assert.equal(C.parseUsdc('0').ok, false);
  assert.equal(C.parseUsdc('-5').ok, false);
  assert.equal(C.parseUsdc('abc').ok, false);
  assert.equal(C.parseUsdc('1e3').ok, false);
  assert.equal(C.fmtUsdc(1962841685n), '1 962,841685');
  assert.equal(C.fmtUsdc(1962841685n, { maxFrac: 2 }), '1 962,84');
  assert.equal(C.fmtUsdc(0n), '0');
  assert.equal(C.fmtUsdc(499558n), '0,499558');
  const huge = (1n << 255n);
  assert.ok(C.fmtUsdc(huge).length > 60); // no precision loss / no exponent
  assert.equal(C.decUint('0x' + 'f'.repeat(64)), (1n << 256n) - 1n);
  assert.throws(() => C.decUint('0x'));
  assert.throws(() => C.decBool('0x' + '2'.padStart(64, '0')));
});

test('stETH amounts: decimals = 18, BigInt exact', () => {
  assert.equal(C.parseEth('10').value, 10n ** 19n);
  assert.equal(C.parseEth('0,5').value, 5n * 10n ** 17n);
  assert.equal(C.parseEth('0.000000000000000001').value, 1n);
  assert.equal(C.parseEth('0.0000000000000000001').ok, false);
  assert.equal(C.parseEth('-1').ok, false);
  assert.equal(C.fmtEth(18866459110265263000000n, { maxFrac: 2 }).replace(/\s/g, ' '), '18 866,45');
  assert.equal(C.fmtEth(10n ** 18n), '1');
  assert.equal(C.parseUsdc('0.0000001').error.includes('USDC'), true);
});
test('revert decoding', () => {
  assert.match(C.decodeRevert('0xf72897a8' + (20005).toString(16).padStart(64, '0')).text, /InsufficientIdleFunds/);
  assert.match(C.decodeRevert('0xf72897a8' + (20004).toString(16).padStart(64, '0')).text, /WithdrawalsPaused/);
  assert.match(C.decodeRevert('0xdcab82e2' + (11024).toString(16).padStart(64, '0')).text, /FluidLiquidityError\(11024\)/);
  const msg = Buffer.from('boom'); const enc = '0x08c379a0' + '20'.padStart(64, '0') + msg.length.toString(16).padStart(64, '0') + msg.toString('hex').padEnd(64, '0');
  assert.equal(C.decodeRevert(enc).text, 'Error: boom');
  assert.equal(C.decodeRevert('0x').name, 'revert без данных');
  assert.match(C.decodeRevert('0xdeadbeef').text, /неизвестный/);
});

test('alert machine: 499 → 500 → 700 → 499 → 501 gives exactly two events', () => {
  const thr = U(500); let st = { armed: true }, fires = [];
  for (const v of [499, 500, 700, 499, 501]) { const r = C.alertStep(st, { valid: true, meets: U(v) >= thr }); st = r.state; fires.push(r.fire); }
  assert.deepEqual(fires, [false, true, false, false, true]);
});

test('alert machine: errors/stale do not reset or fire', () => {
  let st = { armed: true };
  let r = C.alertStep(st, { valid: true, meets: true }); assert.equal(r.fire, true); st = r.state;
  r = C.alertStep(st, { valid: false }); assert.equal(r.fire, false); assert.equal(r.state.armed, false); st = r.state;
  r = C.alertStep(st, { valid: true, meets: true }); assert.equal(r.fire, false); // still above -> no spam
  r = C.alertStep({ armed: true }, { valid: false }); assert.equal(r.fire, false); assert.equal(r.state.armed, true);
  // exactly-equal threshold fires (>=)
  assert.equal(C.alertStep({ armed: true }, { valid: true, meets: U(500) >= U(500) }).fire, true);
});

test('alert keys separate wallet/mode/threshold', () => {
  const a = C.alertKey({ wallet: '0xa', mode: 'personal', threshold: U(500) });
  const b = C.alertKey({ wallet: '0xa', mode: 'personal', threshold: U(100) });
  const c = C.alertKey({ wallet: '0xb', mode: 'personal', threshold: U(500) });
  const d = C.alertKey({ wallet: '0xa', mode: 'general', threshold: U(500) });
  assert.equal(new Set([a, b, c, d]).size, 4);
});

/* ---------- mock RPC ---------- */
const W = '0x1111111111111111111111111111111111111111';
function mockChain(o) {
  const st = Object.assign({ chainId: 1, block: 26585274, blockAgeSec: 5, idle: U(67.244), fusdcMax: U(67.244), paused: false, fee: 5n, shares: 1845188038889910357396n, price: 1063762415844630585n, fusdc: '0x9fb7b4477576fe5b32be4c1843afb1e55f251b33', ethIdle: 18866459110265263000000n, ethAsset: '0xae7ab96520de3a18e5e111b5eaab095312d7fe84', fail: null, calls: [] }, o || {});
  const w = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const toAssets = sh => sh * st.price / 10n ** 30n;
  const net = sh => { const g = toAssets(sh); return g - (g * st.fee + 9999n) / 10000n; };
  const fetchImpl = async (url, init) => {
    const req = JSON.parse(init.body); st.calls.push(req);
    if (st.fail === 'network') throw new TypeError('Failed to fetch');
    if (st.fail === 'timeout') return new Promise((_, rej) => init.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }));
    if (st.fail === '429') return { ok: false, status: 429, json: async () => ({}) };
    if (st.fail === 'html') return { ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } };
    const ok = result => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: req.id, result }) });
    const revert = code => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: req.id, error: { code: 3, message: 'execution reverted', data: '0xf72897a8' + BigInt(code).toString(16).padStart(64, '0') } }) });
    if (req.method === 'eth_chainId') return ok('0x' + st.chainId.toString(16));
    if (req.method === 'eth_getBlockByNumber') return ok({ number: '0x' + st.block.toString(16), timestamp: '0x' + Math.floor(Date.now() / 1000 - st.blockAgeSec).toString(16) });
    if (req.method !== 'eth_call') throw new Error('unexpected method ' + req.method);
    assert.equal(req.params[1], '0x' + st.block.toString(16), 'all calls pinned to one block');
    if (st.fail === 'callerr') return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'header not found' } }) };
    const { to, data, from } = req.params[0]; const sel = data.slice(0, 10); const arg = i => BigInt('0x' + data.slice(10 + 64 * i, 74 + 64 * i));
    const S = C.SEL;
    if (sel === S.asset && to.toLowerCase() === C.ADDR.IETH) return ok(w(BigInt(st.ethAsset)));
    if (sel === S.balanceOf && to.toLowerCase() === C.ADDR.STETH) { assert.equal(data.slice(34).toLowerCase(), C.ADDR.IETH.slice(2)); return ok(w(st.ethIdle)); }
    if (sel === S.isWithdrawalsPaused) return ok(w(st.paused ? 1 : 0));
    if (sel === S.getIdleBalance) return ok(w(st.idle));
    if (sel === S.getWithdrawalFeeBPS) return ok(w(st.fee));
    if (sel === S.getFUSDC) return ok(w(BigInt(st.fusdc)));
    if (sel === S.maxWithdraw && to.toLowerCase() === C.ADDR.FUSDC) return ok(w(st.fusdcMax));
    if (sel === S.balanceOf) return ok(w(st.shares));
    if (sel === S.maxWithdraw) { const a = toAssets(st.shares); const g = a < st.idle ? a : st.idle; return ok(w(st.paused ? 0n : g * (10000n - st.fee) / 10000n)); }
    if (sel === S.convertToAssets) return ok(w(toAssets(arg(0))));
    if (sel === S.previewRedeem) return ok(w(net(arg(0))));
    if (sel === S.withdraw || sel === S.redeem) {
      assert.equal(from, W, 'simulation from owner');
      if (st.paused) return revert(20004);
      const assets = sel === S.redeem ? net(arg(0)) : arg(0);
      if (st.idle < assets || st.fusdcMax < assets) return revert(20005);
      if (sel === S.withdraw && assets > net(st.shares)) return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: req.id, error: { code: 3, message: 'execution reverted', data: '0xe450d38c' } }) };
      return ok(w(1));
    }
    throw new Error('unknown selector ' + sel);
  };
  return { st, fetchImpl };
}
const read = (m, set, extra) => C.readSnapshot('https://mock.rpc', set, Object.assign({ fetchImpl: m.fetchImpl, timeoutMs: 200 }, extra || {}));

test('snapshot: personal, below threshold, lower bound confirmed', async () => {
  const m = mockChain();
  const s = await read(m, { wallet: W, mode: 'personal', threshold: U(500) });
  assert.equal(s.idle, U(67.244)); assert.equal(s.liquidity, U(67.244));
  assert.equal(s.personal.meets, false);
  assert.equal(s.personal.confirmed, U(67.244)); // min(net, liquidity)
  assert.match(s.personal.sims[0].reason, /InsufficientIdleFunds/);
  const inp = C.signalInput(s, { wallet: W, mode: 'personal', threshold: U(500) });
  assert.deepEqual([inp.valid, inp.meets], [true, false]);
  assert.ok(!m.st.calls.some(c => /^eth_send|sign/.test(c.method)), 'no write methods');
});

test('snapshot: liquidity arrives → personal threshold met', async () => {
  const m = mockChain({ idle: U(800), fusdcMax: U(800) });
  const s = await read(m, { wallet: W, mode: 'personal', threshold: U(500) });
  assert.equal(s.personal.meets, true); assert.ok(s.personal.confirmed >= U(500));
});

test('snapshot: threshold above position → full redeem is checked', async () => {
  const m = mockChain({ idle: U(5000), fusdcMax: U(5000) });
  const s = await read(m, { wallet: W, mode: 'personal', threshold: U(2500) });
  assert.equal(s.personal.targetKind, 'redeem'); assert.equal(s.personal.meets, true);
  const m2 = mockChain({ idle: U(1500), fusdcMax: U(1500) });
  const s2 = await read(m2, { wallet: W, mode: 'personal', threshold: U(2500) });
  assert.equal(s2.personal.meets, false); assert.equal(s2.personal.confirmed, U(1500));
});

test('snapshot: fUSDC limit lower than idle caps liquidity', async () => {
  const m = mockChain({ idle: U(1000), fusdcMax: U(300) });
  const s = await read(m, { wallet: '', mode: 'general', threshold: U(500) });
  assert.equal(s.liquidity, U(300));
  assert.equal(C.signalInput(s, { wallet: '', mode: 'general', threshold: U(500) }).meets, false);
});

test('snapshot: true zero reserve is a valid value, not an error', async () => {
  const m = mockChain({ idle: 0n, fusdcMax: 0n });
  const s = await read(m, { wallet: W, mode: 'personal', threshold: U(100) });
  assert.equal(s.idle, 0n); assert.equal(s.personal.meets, false); assert.equal(s.personal.confirmed, null);
});

test('snapshot: withdrawals paused', async () => {
  const m = mockChain({ paused: true, idle: U(10000), fusdcMax: U(10000) });
  const s = await read(m, { wallet: W, mode: 'personal', threshold: U(100) });
  assert.equal(s.paused, true); assert.equal(s.liquidity, 0n); assert.equal(s.personal.meets, false);
  assert.match(s.personal.sims[0].reason, /WithdrawalsPaused/);
});

test('snapshot: no position', async () => {
  const m = mockChain({ shares: 0n });
  const s = await read(m, { wallet: W, mode: 'personal', threshold: U(100) });
  assert.equal(s.personal.shares, 0n);
  const inp = C.signalInput(s, { wallet: W, mode: 'personal', threshold: U(100) });
  assert.equal(inp.meets, false);
});

test('snapshot: ETH vault free liquidity = stETH held by iETHv2, same block', async () => {
  const m = mockChain();
  const s = await read(m, { wallet: '', mode: 'general', threshold: 0n });
  assert.equal(s.ethLiquidity, 18866459110265263000000n);
  assert.equal(s.liquidity, U(67.244));
  const z = await read(mockChain({ ethIdle: 0n }), { wallet: '', mode: 'general', threshold: 0n });
  assert.equal(z.ethLiquidity, 0n); // true zero is a value, not an error
  await assert.rejects(read(mockChain({ ethAsset: '0x2222222222222222222222222222222222222222' }), { wallet: '', mode: 'general', threshold: 0n }), e => e.kind === 'unexpected');
});
test('failures throw RpcError (never zero liquidity)', async () => {
  const set = { wallet: W, mode: 'personal', threshold: U(500) };
  await assert.rejects(read(mockChain({ chainId: 5 }), set), e => e.kind === 'chain');
  await assert.rejects(read(mockChain({ blockAgeSec: 600 }), set), e => e.kind === 'stale');
  await assert.rejects(read(mockChain({ fail: 'network' }), set), e => e.kind === 'network');
  await assert.rejects(read(mockChain({ fail: 'timeout' }), set), e => e.kind === 'timeout');
  await assert.rejects(read(mockChain({ fail: '429' }), set), e => e.kind === 'ratelimit');
  await assert.rejects(read(mockChain({ fail: 'html' }), set), e => e.kind === 'badjson');
  await assert.rejects(read(mockChain({ fail: 'callerr' }), set), e => e.kind === 'rpcerror');
  await assert.rejects(read(mockChain({ fusdc: '0x2222222222222222222222222222222222222222' }), set), e => e.kind === 'unexpected');
  assert.equal(C.signalInput(null, set).valid, false);
});

test('forbidden write methods are refused before any network call', async () => {
  let called = false; const f = async () => { called = true; };
  for (const m of ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'personal_sign', 'eth_signTypedData_v4']) await assert.rejects(C.rpcCall('https://x', m, [], { fetchImpl: f }), /Запрещённый/);
  assert.equal(called, false);
});

test('built HTML contains no private data', () => {
  const allowed = new Set(Object.values(C.ADDR));
  for (const m of html.matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)) assert.ok(allowed.has(m[0].toLowerCase()), 'unexpected address embedded: ' + m[0]);
  assert.ok(!/api\.telegram\.org\/bot\d/.test(html), 'no token in URLs');
});
