/* DeFi Liquidity Monitor — core logic (no DOM). Read-only. Version 2.0.0
   Pure functions + RPC client + snapshot reader. Tested by tests/core.test.mjs. */
(function (G) {
  'use strict';

  const VERSION = '2.0.0';
  const CHAIN_ID = 1n;
  const USDC_DECIMALS = 6;
  const ETH_DECIMALS = 18;

  // Addresses verified on-chain 2026-12-08 (see RESEARCH.md)
  const ADDR = {
    VAULT: '0x273da948aca9261043fbdb2a857bc255ecc29012', // FluidLiteVaultProxy (ERC1967/UUPS), token fLiteUSD
    FUSDC: '0x9fb7b4477576fe5b32be4c1843afb1e55f251b33', // Fluid fUSDC (ERC-4626), vault.getFUSDC()
    USDC:  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', // USDC, vault.asset()
    IETH:  '0xa0d3707c569ff8c87fa923d3823ec5d81c98be78', // Fluid Lite ETH Vault 2 = Instadapp ETH v2 (iETHv2), InfiniteProxy
    STETH: '0xae7ab96520de3a18e5e111b5eaab095312d7fe84'  // Lido stETH = iETHv2.asset(); withdrawals pay out of the vault's own stETH balance
  };

  // Function selectors (keccak256 of signature, first 4 bytes) — verified in tests
  const SEL = {
    isWithdrawalsPaused: '0x5398d2c2',
    getIdleBalance:      '0xe8b276f9',
    getWithdrawalFeeBPS: '0x0631d806',
    getFUSDC:            '0x95dbb1e5',
    asset:               '0x38d52e0f',
    balanceOf:           '0x70a08231',
    convertToAssets:     '0x07a2d13a',
    previewRedeem:       '0x4cdad506',
    maxWithdraw:         '0xce96cb77',
    withdraw:            '0xb460af94',
    redeem:              '0xba087652'
  };

  const ERR_SEL = {
    '0xf72897a8': 'FluidLiteVaultError',
    '0xdcab82e2': 'FluidLiquidityError',
    '0x694bda1d': 'FluidLendingError',
    '0x08c379a0': 'Error',
    '0x4e487b71': 'Panic'
  };
  const LITE_ERRORS = {
    20001: 'AddressZero — нулевой адрес',
    20002: 'Unauthorized',
    20003: 'DepositsPaused — депозиты на паузе',
    20004: 'WithdrawalsPaused — выводы на паузе',
    20005: 'InsufficientIdleFunds — недостаточно свободной ликвидности в хранилище',
    20006: 'ZeroAmount — нулевая сумма',
    20015: 'ZeroShares — сумма слишком мала'
  };

  /* ---------- Keccak-256 (for EIP-55 checksum validation only) ---------- */
  const RC = [1n,0x8082n,0x800000000000808an,0x8000000080008000n,0x808bn,0x80000001n,0x8000000080008081n,0x8000000000008009n,0x8an,0x88n,0x80008009n,0x8000000an,0x8000808bn,0x800000000000008bn,0x8000000000008089n,0x8000000000008003n,0x8000000000008002n,0x8000000000000080n,0x800an,0x800000008000000an,0x8000000080008081n,0x8000000000008080n,0x80000001n,0x8000000080008008n];
  const ROT = [0,1,62,28,27,36,44,6,55,20,3,10,43,25,39,41,45,15,21,8,18,2,61,56,14];
  const M64 = (1n << 64n) - 1n;
  const rotl = (x, n) => n === 0 ? x : (((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64);
  function kf(s) {
    for (let r = 0; r < 24; r++) {
      const C = []; for (let x = 0; x < 5; x++) C[x] = s[x] ^ s[x+5] ^ s[x+10] ^ s[x+15] ^ s[x+20];
      for (let x = 0; x < 5; x++) { const D = C[(x+4)%5] ^ rotl(C[(x+1)%5], 1); for (let y = 0; y < 25; y += 5) s[y+x] ^= D; }
      const B = new Array(25);
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5*((2*x + 3*y) % 5)] = rotl(s[x+5*y], ROT[x+5*y]);
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) s[x+5*y] = B[x+5*y] ^ ((~B[(x+1)%5+5*y]) & M64 & B[(x+2)%5+5*y]);
      s[0] ^= RC[r];
    }
  }
  function keccak256Hex(input) {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    const rate = 136; const p = new Uint8Array(Math.ceil((bytes.length + 1) / rate) * rate);
    p.set(bytes); p[bytes.length] ^= 1; p[p.length - 1] ^= 0x80;
    const s = new Array(25).fill(0n);
    for (let o = 0; o < p.length; o += rate) {
      for (let i = 0; i < rate / 8; i++) { let v = 0n; for (let b = 7; b >= 0; b--) v = (v << 8n) | BigInt(p[o + i*8 + b]); s[i] ^= v; }
      kf(s);
    }
    let out = ''; for (let i = 0; i < 4; i++) { let v = s[i]; for (let b = 0; b < 8; b++) { out += Number(v & 0xffn).toString(16).padStart(2, '0'); v >>= 8n; } }
    return out;
  }

  /* ---------- Addresses ---------- */
  function validateAddress(raw) {
    const s = String(raw || '').trim();
    if (!s) return { ok: true, empty: true, address: '' };
    if (!/^0x[0-9a-fA-F]{40}$/.test(s)) return { ok: false, error: 'Неверный формат: нужен адрес 0x + 40 шестнадцатеричных символов' };
    const body = s.slice(2);
    const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
    if (mixed) {
      const h = keccak256Hex(body.toLowerCase());
      for (let i = 0; i < 40; i++) {
        const c = body[i]; if (!/[a-fA-F]/.test(c)) continue;
        const up = parseInt(h[i], 16) >= 8;
        if ((up && c !== c.toUpperCase()) || (!up && c !== c.toLowerCase())) return { ok: false, error: 'Ошибка контрольной суммы EIP-55 в адресе' };
      }
    }
    if (/^0x0{40}$/i.test(s)) return { ok: false, error: 'Нулевой адрес недопустим' };
    return { ok: true, empty: false, address: s.toLowerCase() };
  }
  const shortAddr = a => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';

  /* ---------- ABI ---------- */
  const encAddr = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  function encUint(v) { const b = BigInt(v); if (b < 0n || b >= (1n << 256n)) throw new Error('uint out of range'); return b.toString(16).padStart(64, '0'); }
  function decUint(hex) {
    if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]*$/.test(hex)) throw new Error('Некорректный ответ RPC (не hex)');
    if (hex.length < 66) throw new Error('Некорректный ответ RPC (пустой/короткий результат)');
    return BigInt('0x' + hex.slice(2, 66));
  }
  function decBool(hex) { const v = decUint(hex); if (v > 1n) throw new Error('Некорректное значение bool'); return v === 1n; }
  function decAddr(hex) { const v = decUint(hex); if (v >> 160n) throw new Error('Некорректный адрес в ответе'); return '0x' + v.toString(16).padStart(40, '0'); }

  function decodeRevert(data) {
    if (!data || typeof data !== 'string' || data === '0x') return { name: 'revert без данных', text: 'revert без данных' };
    const sel = data.slice(0, 10).toLowerCase();
    const name = ERR_SEL[sel];
    try {
      if (name === 'FluidLiteVaultError' || name === 'FluidLiquidityError' || name === 'FluidLendingError' || name === 'Panic') {
        const code = Number(BigInt('0x' + data.slice(10, 74)));
        let text = name + '(' + code + ')';
        if (name === 'FluidLiteVaultError' && LITE_ERRORS[code]) text += ': ' + LITE_ERRORS[code];
        if (name === 'FluidLiquidityError') text += ': ошибка Liquidity Layer Fluid (лимит/сумма)';
        return { name, code, text };
      }
      if (name === 'Error') {
        const len = Number(BigInt('0x' + data.slice(74, 138)));
        const hex = data.slice(138, 138 + len * 2);
        const bytes = new Uint8Array(hex.match(/../g).map(h => parseInt(h, 16)));
        const msg = new TextDecoder().decode(bytes);
        return { name, text: 'Error: ' + msg };
      }
    } catch (e) { /* fallthrough */ }
    return { name: 'unknown', text: 'неизвестный revert ' + sel };
  }

  /* ---------- Amounts (BigInt fixed-point: USDC 6 decimals, stETH 18) ---------- */
  function parseAmount(raw, dec, sym) {
    let s = String(raw == null ? '' : raw).trim().replace(/[\s  _]/g, '').replace(',', '.');
    if (!s) return { ok: false, error: 'Введите сумму' };
    if (!/^\d+(\.\d+)?$/.test(s)) return { ok: false, error: 'Сумма должна быть положительным числом' };
    const [i, f = ''] = s.split('.');
    if (f.length > dec) return { ok: false, error: 'Не более ' + dec + ' знаков после запятой (decimals ' + sym + ' = ' + dec + ')' };
    const D = BigInt(dec);
    const v = BigInt(i) * 10n ** D + BigInt((f + '0'.repeat(dec)).slice(0, dec));
    if (v <= 0n) return { ok: false, error: 'Сумма должна быть больше нуля' };
    if (v > 10n ** (12n + D)) return { ok: false, error: 'Слишком большая сумма' };
    return { ok: true, value: v };
  }
  const parseUsdc = raw => parseAmount(raw, USDC_DECIMALS, 'USDC');
  const parseEth = raw => parseAmount(raw, ETH_DECIMALS, 'stETH');
  const fmtUsdc = (v, opts) => fmtUnits(v, USDC_DECIMALS, opts);
  const fmtEth = (v, opts) => fmtUnits(v, ETH_DECIMALS, opts);
  function fmtUnits(v, dec, opts) {
    if (v === null || v === undefined) return '—';
    const o = Object.assign({ maxFrac: dec, minFrac: 0 }, opts || {});
    const U = 10n ** BigInt(dec);
    let b = BigInt(v); const neg = b < 0n; if (neg) b = -b;
    const int = b / U; let frac = (b % U).toString().padStart(dec, '0').slice(0, o.maxFrac);
    while (frac.length > o.minFrac && frac.endsWith('0')) frac = frac.slice(0, -1);
    const intS = int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return (neg ? '−' : '') + intS + (frac ? ',' + frac : '');
  }
  const toNum6 = v => v === null || v === undefined ? null : Number(v) / 1e6; // charts only, never for tx math

  /* ---------- Alert state machine (rules §9) ---------- */
  // input: {valid:boolean, meets:boolean}; state: {armed:boolean}
  function alertStep(state, input) {
    const st = { armed: state && state.armed !== false };
    if (!input || !input.valid) return { state: st, fire: false, change: 'ignored' };
    if (input.meets) {
      if (st.armed) return { state: { armed: false }, fire: true, change: 'fired' };
      return { state: st, fire: false, change: 'held' };
    }
    return { state: { armed: true }, fire: false, change: st.armed ? 'below' : 'rearmed' };
  }
  function alertKey(s) {
    return ['1', 'fluid-lite-usdc', s.wallet || 'no-wallet', s.mode, String(s.threshold)].join('/');
  }

  /* ---------- RPC client ---------- */
  class RpcError extends Error { constructor(msg, kind) { super(msg); this.kind = kind || 'rpc'; } }
  class RevertError extends Error { constructor(data, msg) { super(msg || 'execution reverted'); this.data = data; this.decoded = decodeRevert(data); } }

  const FORBIDDEN = /^(eth_send|eth_sign|personal_|eth_signTypedData|wallet_)/;

  async function rpcCall(url, method, params, opts) {
    if (FORBIDDEN.test(method)) throw new Error('Запрещённый метод: ' + method);
    const o = Object.assign({ timeoutMs: 8000, fetchImpl: G.fetch && G.fetch.bind(G) }, opts || {});
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(() => ctl && ctl.abort(), o.timeoutMs);
    let res, body;
    try {
      res = await o.fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now() % 1e9, method, params }), signal: ctl ? ctl.signal : undefined, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch (e) {
      clearTimeout(t);
      if (e && e.name === 'AbortError') throw new RpcError('Таймаут RPC (' + o.timeoutMs / 1000 + ' с)', 'timeout');
      throw new RpcError('Сетевая ошибка/CORS: ' + (e && e.message || e), 'network');
    }
    try {
      if (res.status === 429) throw new RpcError('RPC: превышен лимит запросов (HTTP 429)', 'ratelimit');
      if (!res.ok) throw new RpcError('RPC: HTTP ' + res.status, 'http');
      try { body = await res.json(); } catch (e) { throw new RpcError('RPC: ответ не JSON', 'badjson'); }
    } finally { clearTimeout(t); }
    if (!body || body.jsonrpc !== '2.0') throw new RpcError('RPC: некорректный JSON-RPC ответ', 'badjson');
    if (body.error) {
      const msg = String(body.error.message || '');
      const data = typeof body.error.data === 'string' ? body.error.data : (body.error.data && body.error.data.data) || null;
      if (method === 'eth_call' && (body.error.code === 3 || /revert/i.test(msg))) throw new RevertError(data, msg);
      if (/rate|limit|too many|capacity/i.test(msg) || body.error.code === -32005 || body.error.code === 429) throw new RpcError('RPC лимит: ' + msg.slice(0, 120), 'ratelimit');
      throw new RpcError('RPC ошибка ' + body.error.code + ': ' + msg.slice(0, 160), 'rpcerror');
    }
    if (!('result' in body)) throw new RpcError('RPC: нет поля result', 'badjson');
    return body.result;
  }

  /* ---------- Snapshot (one block) ---------- */
  // settings: {wallet, threshold(BigInt), mode:'personal'|'general'}; returns a snapshot object or throws RpcError
  async function readSnapshot(url, settings, opts) {
    const o = Object.assign({ maxBlockAgeSec: 90, now: () => Date.now(), verifyChain: true }, opts || {});
    const call = (m, p) => rpcCall(url, m, p, o);
    if (o.verifyChain) {
      const cid = await call('eth_chainId', []);
      if (BigInt(cid) !== CHAIN_ID) throw new RpcError('Неверная сеть: chainId ' + BigInt(cid) + ' вместо 1', 'chain');
    }
    const blk = await call('eth_getBlockByNumber', ['latest', false]);
    if (!blk || !blk.number || !blk.timestamp) throw new RpcError('RPC: некорректный блок', 'badjson');
    const blockNumber = BigInt(blk.number), blockTs = Number(BigInt(blk.timestamp));
    const ageSec = Math.round(o.now() / 1000 - blockTs);
    if (ageSec > o.maxBlockAgeSec) throw new RpcError('Устаревший блок: возраст ' + ageSec + ' с', 'stale');
    const tag = '0x' + blockNumber.toString(16);
    const ec = (to, data, from) => call('eth_call', [from ? { from, to, data } : { to, data }, tag]);
    const view = async (to, data) => {
      try { return await ec(to, data); }
      catch (e) { if (e instanceof RevertError) throw new RpcError('Неожиданный revert view-функции: ' + e.decoded.text, 'unexpected'); throw e; }
    };

    const [pausedH, idleH, feeH, fusdcH, fMaxH, ethAssetH, ethIdleH] = await Promise.all([
      view(ADDR.VAULT, SEL.isWithdrawalsPaused),
      view(ADDR.VAULT, SEL.getIdleBalance),
      view(ADDR.VAULT, SEL.getWithdrawalFeeBPS),
      view(ADDR.VAULT, SEL.getFUSDC),
      view(ADDR.FUSDC, SEL.maxWithdraw + encAddr(ADDR.VAULT)),
      view(ADDR.IETH, SEL.asset),
      view(ADDR.STETH, SEL.balanceOf + encAddr(ADDR.IETH))
    ]);
    const snap = {
      ok: true, rpc: hostOf(url), blockNumber, blockTs, ageSec, readAt: o.now(),
      paused: decBool(pausedH), idle: decUint(idleH), feeBps: decUint(feeH), fusdcAddr: decAddr(fusdcH), fusdcMax: decUint(fMaxH),
      wallet: settings.wallet || '', mode: settings.mode, threshold: settings.threshold,
      personal: null
    };
    if (snap.fusdcAddr !== ADDR.FUSDC) throw new RpcError('Адрес fUSDC в контракте изменился (' + snap.fusdcAddr + ') — требуется повторное исследование', 'unexpected');
    if (snap.feeBps > 50n) throw new RpcError('Комиссия вывода вне допустимого диапазона: ' + snap.feeBps, 'unexpected');
    // General liquidity = what the vault can currently pay out: idle fUSDC assets, capped by fUSDC withdrawable limit
    snap.liquidity = snap.paused ? 0n : (snap.idle < snap.fusdcMax ? snap.idle : snap.fusdcMax);
    // ETH Vault 2 (iETHv2): withdraw()/redeem() check only the owner's position, then transfer stETH from the
    // vault's own balance (OZ ERC4626 _withdraw). So the instantly withdrawable amount = stETH.balanceOf(vault).
    if (decAddr(ethAssetH) !== ADDR.STETH) throw new RpcError('Базовый актив ETH-хранилища изменился (' + decAddr(ethAssetH) + ') — требуется повторное исследование', 'unexpected');
    snap.ethLiquidity = decUint(ethIdleH);

    if (settings.wallet) {
      const w = settings.wallet;
      const [sharesH, maxWH] = await Promise.all([
        view(ADDR.VAULT, SEL.balanceOf + encAddr(w)),
        view(ADDR.VAULT, SEL.maxWithdraw + encAddr(w))
      ]);
      const p = { shares: decUint(sharesH), maxWithdraw: decUint(maxWH), value: 0n, netValue: 0n, sims: [], confirmed: null, meets: false, target: null, targetKind: null };
      if (p.shares > 0n) {
        const [aH, nH] = await Promise.all([
          view(ADDR.VAULT, SEL.convertToAssets + encUint(p.shares)),
          view(ADDR.VAULT, SEL.previewRedeem + encUint(p.shares))
        ]);
        p.value = decUint(aH); p.netValue = decUint(nH);
        const sim = async (kind, amount) => {
          const data = kind === 'redeem'
            ? SEL.redeem + encUint(p.shares) + encAddr(w) + encAddr(w)
            : SEL.withdraw + encUint(amount) + encAddr(w) + encAddr(w);
          try { await ec(ADDR.VAULT, data, w); return { kind, amount, ok: true }; }
          catch (e) { if (e instanceof RevertError) return { kind, amount, ok: false, reason: e.decoded.text }; throw e; }
        };
        // Target: threshold, or full redemption if threshold >= net position value
        if (settings.threshold >= p.netValue) { p.targetKind = 'redeem'; p.target = p.netValue; }
        else { p.targetKind = 'withdraw'; p.target = settings.threshold; }
        // Lower-bound search: contract maxWithdraw() is conservative (fee deducted from idle), while withdraw()
        // only requires idle >= net assets. Try min(net position, liquidity) first, then maxWithdraw as fallback.
        const first = await sim(p.targetKind, p.target);
        p.sims = [first];
        if (!snap.paused) {
          const lim = p.netValue < snap.liquidity ? p.netValue : snap.liquidity;
          const cands = [];
          for (const c of [lim, p.maxWithdraw]) if (c > 0n && c !== p.target && !cands.includes(c) && !(first.ok && c <= p.target)) cands.push(c);
          for (const c of cands) { const r = await sim('withdraw', c); p.sims.push(r); if (r.ok) break; }
        }
        for (const s of p.sims) if (s.ok && (p.confirmed === null || s.amount > p.confirmed)) p.confirmed = s.amount;
        p.meets = first.ok;
      }
      snap.personal = p;
    }
    return snap;
  }
  function hostOf(url) { try { return new URL(url).host; } catch (e) { return 'custom'; } }

  // Decide signal input from a snapshot for the chosen mode
  function signalInput(snap, settings) {
    if (!snap || !snap.ok) return { valid: false };
    if (settings.mode === 'personal') {
      if (!settings.wallet || !snap.personal) return { valid: false, reason: 'нет адреса' };
      if (snap.personal.shares === 0n) return { valid: true, meets: false, reason: 'позиция не найдена' };
      return { valid: true, meets: !!snap.personal.meets, value: snap.personal.confirmed };
    }
    return { valid: true, meets: snap.liquidity >= settings.threshold, value: snap.liquidity };
  }

  const API = { VERSION, CHAIN_ID, ADDR, SEL, ERR_SEL, LITE_ERRORS, keccak256Hex, validateAddress, shortAddr, encAddr, encUint, decUint, decBool, decAddr, decodeRevert,
    parseAmount, parseUsdc, parseEth, fmtUnits, fmtUsdc, fmtEth, toNum6, alertStep, alertKey, rpcCall, readSnapshot, signalInput, RpcError, RevertError, hostOf };
  G.DLM_CORE = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
