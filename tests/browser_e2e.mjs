// E2E in real headless Chrome via CDP; the page is opened as file:// (origin "null").
// Usage: node tests/browser_e2e.mjs <browserBinary> <outDir>
// Throwaway profile; does not touch the user's browser profile. Telegram delivery is intercepted in-page (no real bot used).
import { spawn } from 'child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
const [bin, outDir] = process.argv.slice(2);
const root = fileURLToPath(new URL('..', import.meta.url));
const fileUrl = pathToFileURL(join(root, 'Fluid_Liquidity_Tracker.html')).href;
const prof = mkdtempSync(join(outDir, 'prof-'));
const port = 9300 + Math.floor(Math.random() * 500);
const ch = spawn(bin, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--no-first-run', '--no-default-browser-check', '--window-size=900,1500', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0; const pend = new Map(); const errors = [];
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
const shot = async n => { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(join(outDir, n), Buffer.from(r.data, 'base64')); };
const results = []; const check = (name, ok, d) => { results.push({ name, pass: !!ok, detail: d }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (d ? ' — ' + d : '')); };
const T = id => `document.getElementById(${JSON.stringify(id)}).textContent`;
const click = sel => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
try {
  let wsUrl; for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); wsUrl = (l.find(t => t.type === 'page') || {}).webSocketDebuggerUrl; } catch (e) {} if (!wsUrl) await sleep(200); }
  ws = new WebSocket(wsUrl); await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } else if (d.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(d.params).slice(0, 300)); });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: fileUrl }); await sleep(2000);
  check('Opened as file:// (origin null)', (await ev('location.protocol+" "+origin')) === 'file: null');
  // RPC endpoints from null origin
  const rpcs = await ev(`(async()=>{const L=['https://ethereum-rpc.publicnode.com','https://mainnet.gateway.tenderly.co','https://eth-mainnet.public.blastapi.io','https://rpc.mevblocker.io'];const o={};for(const u of L){try{const s=await DLM_CORE.readSnapshot(u,{wallet:'',mode:'general',threshold:1n});o[u]='OK block '+s.blockNumber+' free '+DLM_CORE.fmtUsdc(s.liquidity)}catch(e){o[u]='FAIL '+e.message}}return o})()`);
  for (const [u, r] of Object.entries(rpcs)) check('RPC ' + u, r.startsWith('OK'), r);
  const tg = await ev(`(async()=>{try{const r=await fetch('https://api.telegram.org/bot000000:INVALIDTOKENFORCORSPROBE000000/sendMessage',{method:'POST',body:new URLSearchParams({chat_id:'1',text:'x'})});const j=await r.json();return 'HTTP '+r.status+' '+j.description}catch(e){return 'FAIL '+e.message}})()`);
  check('Telegram API reachable from file:// (response readable)', /^HTTP 40[14]/.test(tg), tg);
  // Intercept Telegram in-page to count deliveries (no real bot needed)
  await ev(`(()=>{window.__f=window.fetch;window.__tg=[];window.fetch=(u,i)=>{if(String(u).startsWith('https://api.telegram.org/')){u=String(u);if(u.includes('/getMe'))return Promise.resolve(new Response('{"ok":true,"result":{"username":"Test_bot"}}'));if(u.includes('/getUpdates'))return Promise.resolve(new Response('{"ok":true,"result":[{"update_id":1,"message":{"chat":{"id":42,"first_name":"T"}}}]}'));window.__tg.push(String(i.body));return Promise.resolve(new Response(JSON.stringify({ok:true,result:{}}),{status:200}))}return window.__f(u,i)}})()`);
  await ev(`(()=>{const t=document.getElementById('inTok');t.value='123456:TESTTOKENTESTTOKENTESTTOKENTESTTOKEN';t.dispatchEvent(new Event('input'));document.getElementById('btnConnect').click()})()`); await sleep(800);
  check('Connect Telegram → chat detected automatically', /Подключено/.test(await ev(T('tgMsg'))), await ev(T('tgMsg')));
  await click('#btnTgTest'); await sleep(500);
  check('Test message button → delivered', /Доставлено/.test(await ev(T('tgMsg'))), await ev(T('tgMsg')));
  await ev('window.__tg=[]');
  // Threshold 500 (above current) → no message
  await click('[data-thr="500"]'); await click('#btnCheck'); await sleep(5000);
  const a = await ev(`({v:${T('vLiq')},tag:${T('stTag')},n:${T('nLiq')},tg:window.__tg.length})`);
  check('Threshold 500: shows free liquidity, below threshold, no message', /USDC/.test(a.v) && /ниже/.test(a.tag) && a.tg === 0, JSON.stringify(a));
  await shot('ui_below.png');
  // Custom threshold 50 (below current ~67) → exactly one message
  await ev(`(()=>{document.getElementById('inThr').value='50';document.getElementById('btnThr').click()})()`); await click('#btnCheck'); await sleep(5000);
  await click('#btnCheck'); await sleep(5000);
  const b = await ev(`({tag:${T('stTag')},sent:${T('nSent')},tg:window.__tg.length,body:decodeURIComponent((window.__tg[0]||'').replace(/\\+/g,' '))})`);
  check('Threshold 50 reached: one Telegram message, no repeat on next check', b.tg === 1 && /достигнут/.test(b.tag), JSON.stringify({ tag: b.tag, sent: b.sent, tg: b.tg }));
  check('Message text', /свободная ликвидность достигла порога/.test(b.body) && /Порог: 50/.test(b.body), b.body.replace(/\n/g, ' | ').slice(0, 300));
  await shot('ui_reached.png');
  // Back above → rearm, then below again → new message
  await click('[data-thr="1000"]'); await click('#btnCheck'); await sleep(5000);
  await ev(`(()=>{document.getElementById('inThr').value='60';document.getElementById('btnThr').click()})()`); await click('#btnCheck'); await sleep(5000);
  check('New threshold reached again → new message', (await ev('window.__tg.length')) === 2, 'messages=' + await ev('window.__tg.length'));
  // Intervals
  for (const [s, txt] of [['60', '1 мин'], ['600', '10 мин'], ['1800', '30 мин'], ['custom:45', '45 мин'], ['custom:120', '2 ч']]) { if (s.startsWith('custom:')) await ev(`(()=>{document.getElementById('inInt').value='${s.slice(7)}';document.getElementById('btnInt').click()})()`); else await click(`[data-int="${s}"]`); await click('#btnRun'); await sleep(4500); const r = await ev(`({run:${T('runTxt')},next:${T('nextTxt')}})`); check('Interval ' + txt, r.run.includes(txt) && r.next !== '—', JSON.stringify(r)); await click('#btnRun'); }
  check('Stop', (await ev(T('runTxt'))) === 'Остановлен');
  // Outage: RPC fetches fail → error banner, no message, value not zeroed
  const before = await ev('window.__tg.length');
  await ev(`(()=>{const g=window.fetch;window.__g=g;window.fetch=(u,i)=>String(u).includes('telegram')?g(u,i):Promise.reject(new TypeError('Failed to fetch'))})()`);
  await ev(`(()=>{document.getElementById('inThr').value='1';document.getElementById('btnThr').click()})()`); await click('#btnCheck'); await sleep(3000);
  const c = await ev(`({ban:${T('banner')},tag:${T('stTag')},v:${T('vLiq')},tg:window.__tg.length})`);
  check('RPC outage: error shown, marked stale, no message, not zero', /не удалась/.test(c.ban) && /устарело/.test(c.tag) && c.tg === before && !/^0 /.test(c.v), JSON.stringify(c).slice(0, 300));
  await ev('window.fetch=window.__g'); await click('#btnCheck'); await sleep(5000);
  check('Recovery: fresh check clears error', !(await ev(T('banner'))), await ev(T('rpcTxt')));
  // Invalid input & secrets
  await ev(`(()=>{document.getElementById('inThr').value='-5';document.getElementById('btnThr').click()})()`);
  await ev(`(()=>{document.getElementById('inInt').value='0';document.getElementById('btnInt').click()})()`);
  check('Invalid custom interval rejected', !!(await ev(T('errInt'))), await ev(T('errInt')));
  check('Invalid threshold rejected', !!(await ev(T('errThr'))), await ev(T('errThr')));
  check('Token not saved unless "remember" is ticked', !(await ev('JSON.stringify(localStorage)')).includes('TESTTOKEN'));
  await ev(`(()=>{const c=document.getElementById('cbRemember');c.checked=true;c.dispatchEvent(new Event('change'))})()`);
  check('Token saved when "remember" is ticked', (await ev('JSON.stringify(localStorage)')).includes('TESTTOKEN'));
  check('No uncaught exceptions', errors.length === 0, errors.join(' || '));
} catch (e) { console.log('ERROR', e.message); }
finally { try { ch.kill(); } catch (e) {} await sleep(500); try { rmSync(prof, { recursive: true, force: true }); } catch (e) {} writeFileSync(join(outDir, 'e2e_results.json'), JSON.stringify(results, null, 1)); }
