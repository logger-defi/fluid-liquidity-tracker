// Read-only: scan vault events (pull/push/withdraw/pause) over a block range. Usage: node events.mjs <fromBlock> <toBlock> [step]
const RPC=process.env.RPC||'https://ethereum-rpc.publicnode.com';
const VAULT='0x273DA948ACa9261043fbdb2a857BC255ECC29012';
const T={
 '0xfbde797d201c681b91056529119e0b02407c7bb96a4a2c75c01fc9667232c8db':'Withdraw',
 '0xd5c6064df72d34ec03b1fdb206eb9dddc7a73f81b2837b90fabd66d7873f82eb':'PullFunds',
 '0xe8656b307cb261efcd0058667e0a7e0ab945c06c82f5fdd2d2e07b81fe30d4ca':'PushFunds',
 '0x03cd3d890ee77ecac581297dcc196e22d1d859e624f644065de1f548c4309e76':'DeployIdle',
 '0xd9e6c3f798cddc3d67fa41d03da91fcfaa112432c0fc55d89806a703c1cad6bb':'PauseWithdrawals',
 '0xdcbc1c05240f31ff3ad067ef1ee35ce4997762752e3a095284754544f4c709d7':'Deposit'};
let id=0;const rpc=async(m,p)=>(await (await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:++id,method:m,params:p})})).json());
const from=+process.argv[2], to=+process.argv[3], step=+(process.argv[4]||10000);
const agg={};const mon={};const big=[];const tos={};
for(let b=from;b<=to;b+=step){const r=await rpc('eth_getLogs',[{address:VAULT,fromBlock:'0x'+b.toString(16),toBlock:'0x'+Math.min(to,b+step-1).toString(16),topics:[Object.keys(T)]}]);
 if(r.error){console.log('err',b,JSON.stringify(r.error));continue;}
 for(const l of r.result){const n=T[l.topics[0]];const d=l.data.slice(2);let amt;
  if(n==='Withdraw'||n==='Deposit') amt=BigInt('0x'+d.slice(0,64)); else amt=BigInt('0x'+d.slice(0,64));
  agg[n]??={c:0,s:0n};agg[n].c++;agg[n].s+=amt;const bk=Math.floor((Number(l.blockNumber)-from)/216000);mon[bk]??={};mon[bk][n]=(mon[bk][n]||0n)+amt;
  if(n!=='Withdraw'&&n!=='Deposit') big.push([BigInt(l.blockNumber),n,amt,l.transactionHash]);
  if(n==='Withdraw'&&Object.keys(tos).length<8){tos[l.transactionHash]=l.blockNumber;}
 }}
for(const [k,v] of Object.entries(agg)) console.log(k,v.c,'count; sum',(Number(v.s)/1e6).toFixed(2),'USDC (for Deposit/Withdraw: assets)');
for(const x of big.slice(-40)) console.log(x[0],x[1],x[1]==='PauseWithdrawals'?x[2]:(Number(x[2])/1e6).toFixed(2),x[3]);
for(const [k,v] of Object.entries(mon)) console.log('bucket',k,'blocks',from+k*216000,'..',from+(+k+1)*216000-1,Object.entries(v).map(([n,a])=>n+'='+(n==='PauseWithdrawals'?a:(Number(a)/1e6).toFixed(0))).join(' '));
if(!process.env.NOTX)for(const h of Object.keys(tos)){const t=await rpc('eth_getTransactionByHash',[h]);console.log('withdraw tx',h,'to',t.result.to,'sel',t.result.input.slice(0,10));}
