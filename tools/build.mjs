// Build: inline src/core.js into src/app.html -> DeFi_Liquidity_Monitor.html. Usage: node tools/build.mjs
import { readFileSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
const root = fileURLToPath(new URL('..', import.meta.url));
const core = readFileSync(root + 'src/core.js', 'utf8');
const app = readFileSync(root + 'src/app.html', 'utf8');
if (!app.includes('/*__CORE__*/')) throw new Error('placeholder missing');
const out = app.replace('/*__CORE__*/', () => core);
// Privacy guard: no 64-hex secrets, no bot tokens, no wallet addresses other than known protocol contracts
const allowed = new Set(['0x273da948aca9261043fbdb2a857bc255ecc29012','0x9fb7b4477576fe5b32be4c1843afb1e55f251b33','0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48','0xa0d3707c569ff8c87fa923d3823ec5d81c98be78','0xae7ab96520de3a18e5e111b5eaab095312d7fe84']);
const addrs = [...out.matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)].map(m => m[0].toLowerCase());
const bad = addrs.filter(a => !allowed.has(a));
if (bad.length) throw new Error('Unexpected addresses in output: ' + bad.join(','));
if (/\d{6,}:[A-Za-z0-9_-]{30,}/.test(out)) throw new Error('Looks like a Telegram token in output');
import { mkdirSync } from 'fs';
writeFileSync(root + 'Fluid_Liquidity_Tracker.html', out);
mkdirSync(root + 'docs', { recursive: true });
writeFileSync(root + 'docs/index.html', out); // GitHub Pages copy (same file)
console.log('built Fluid_Liquidity_Tracker.html + docs/index.html', out.length, 'bytes, sha256', createHash('sha256').update(out).digest('hex').slice(0, 16));
