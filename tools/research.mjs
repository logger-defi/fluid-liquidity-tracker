// Read-only on-chain research. Usage: node tools/research.mjs <wallet> [rpc]
import { selector } from './keccak.mjs';
const WALLET = (process.argv[2]||'').toLowerCase();
const RPC = process.argv[3] || 'https://ethereum-rpc.publicnode.com';
const VAULT='0x273DA948ACa9261043fbdb2a857BC255ECC29012', USDC='0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
let id=0;
async function rpc(method, params){const r=await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});return r.json();}
const pad=a=>a.toLowerCase().replace('0x','').padStart(64,'0');
const u=n=>BigInt(n).toString(16).padStart(64,'0');
async function call(to,sig,args='',block,from){const p={to,data:selector(sig)+args};if(from)p.from=from;const r=await rpc('eth_call',[p,block]);return r;}
const blk = (await rpc('eth_blockNumber',[])).result; const B=await rpc('eth_getBlockByNumber',[blk,false]);
console.log('block',BigInt(blk),'time',new Date(Number(B.result.timestamp)*1000).toISOString());
const out={};
async function v(label,to,sig,args='',from){const r=await call(to,sig,args,blk,from);out[label]=r.result??r.error;console.log(label.padEnd(34), r.result? (r.result.length<=66?BigInt(r.result).toString():r.result.slice(0,200)) : JSON.stringify(r.error));return r;}
for (const s of ['decimals()','totalSupply()','totalAssets()','asset()','getFUSDC()','getStrategyHandler()','getIdleBalance()','isWithdrawalsPaused()','isDepositsPaused()','getWithdrawalFeeBPS()','getExchangePrice()','getEffectiveExchangePrice()','getFixedRate()','getRewardAmountPerYear()','getLastUpdateTimestamp()','getOwner()']) await v('vault.'+s,VAULT,s);
const fusdc='0x'+out['vault.getFUSDC()'].slice(26), sh='0x'+out['vault.getStrategyHandler()'].slice(26);
console.log('fUSDC',fusdc,'strategyHandler',sh);
for (const s of ['name()','symbol()','decimals()','asset()','totalAssets()']) await v('fUSDC.'+s,fusdc,s);
await v('fUSDC.balanceOf(vault)',fusdc,'balanceOf(address)',pad(VAULT));
await v('fUSDC.maxWithdraw(vault)',fusdc,'maxWithdraw(address)',pad(VAULT));
await v('fUSDC.getLiquidity()?',fusdc,'LIQUIDITY()');
await v('USDC.balanceOf(vault)',USDC,'balanceOf(address)',pad(VAULT));
await v('USDC.balanceOf(strategyHandler)',USDC,'balanceOf(address)',pad(sh));
await v('USDC.decimals()',USDC,'decimals()');
for (const [n,c] of [['vault',VAULT],['fUSDC',fusdc],['sh',sh]]){const code=await rpc('eth_getCode',[c,blk]);console.log('code',n,(code.result.length-2)/2,'bytes');}
if (WALLET){
  await v('vault.balanceOf(wallet)',VAULT,'balanceOf(address)',pad(WALLET));
  const sh=BigInt(out['vault.balanceOf(wallet)']);
  await v('vault.convertToAssets(shares)',VAULT,'convertToAssets(uint256)',u(sh));
  await v('vault.previewRedeem(shares)',VAULT,'previewRedeem(uint256)',u(sh));
  await v('vault.maxWithdraw(wallet)',VAULT,'maxWithdraw(address)',pad(WALLET));
  await v('vault.maxRedeem(wallet)',VAULT,'maxRedeem(address)',pad(WALLET));
  await v('fUSDC.balanceOf(wallet)',fusdc,'balanceOf(address)',pad(WALLET));
  for (const amt of [1n, 400000n, 1000000n, 100000000n, 500000000n]) await v(`SIM withdraw(${amt})`,VAULT,'withdraw(uint256,address,address)',u(amt)+pad(WALLET)+pad(WALLET),WALLET);
  if (sh>0n) await v('SIM redeem(all shares)',VAULT,'redeem(uint256,address,address)',u(sh)+pad(WALLET)+pad(WALLET),WALLET);
}
