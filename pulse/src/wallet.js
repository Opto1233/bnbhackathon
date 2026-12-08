import { shared } from './shared.js';
window.pulseShared = shared;
import { BrowserProvider, JsonRpcProvider, FallbackProvider, Contract, getCreate2Address, id, keccak256, concat, formatEther, parseEther, verifyMessage, hexlify, randomBytes } from 'ethers';
import market from './market.json';
const rpc='https://bsc-testnet-rpc.publicnode.com', explorer='https://testnet.bscscan.com';
const factory='0x4e59b44847b379578588920cA78FbF26c0B4956C';
const proxyCode='0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3';
const salt=id('Pulse Bangkok creator market v1'),address=getCreate2Address(factory,salt,keccak256(market.bytecode));
const reader=new FallbackProvider([rpc,'https://data-seed-prebsc-1-s1.bnbchain.org:8545'].map((url,i)=>({
  provider:new JsonRpcProvider(url,97,{staticNetwork:true,batchMaxCount:1}), priority:i+1,weight:1,stallTimeout:1500
})),97,{quorum:1});
const marketRead=new Contract(address,market.abi,reader);
const legacy=new Contract('0xdaB865af904e739e55A4b0510CF4FE379E7f8B23',market.abi,reader);
const legacyHash='0x2bd4640e4c188025e4753544da74e0443c4e71c528a6c93cc7e7ec7cc109f692';
let legacyAvailable;
async function marketFor(key){
  if(legacyAvailable===undefined) legacyAvailable=keccak256(await reader.getCode(legacy.target))===legacyHash;
  return key && legacyAvailable && await legacy.listed(key) ? legacy : marketRead;
}
let wallet,account,sessionUntil=0,version=0,working=false;
const wallets=new Map();
window.addEventListener('eip6963:announceProvider',e=>wallets.set(e.detail.provider,e.detail.info.name));
window.dispatchEvent(new Event('eip6963:requestProvider'));
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const pretty=x=>formatEther(x).replace(/(\.\d{9})\d+$/,'$1');
function clear(){sessionStorage.removeItem("pulse:wallet-session");shared?.logout();account=null;sessionUntil=0;version++;refresh();}
function signed(){return account&&Date.now()<sessionUntil;}
function use(provider){
  if(wallet!==provider){wallet?.removeListener?.('accountsChanged',clear);wallet?.removeListener?.('chainChanged',clear);wallet=provider;wallet.on?.('accountsChanged',clear);wallet.on?.('chainChanged',clear);}
}
async function login(provider){
  use(provider);
  await provider.request({method:'eth_requestAccounts'});
  if(BigInt(await provider.request({method:'eth_chainId'}))!==97n){
    const switchToTestnet=()=>provider.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x61'}]});
    try{await switchToTestnet();}
    catch(e){
      if(Number(e.code)!==4902&&Number(e.data?.originalError?.code)!==4902)throw e;
      await provider.request({method:'wallet_addEthereumChain',params:[{chainId:'0x61',chainName:'BSC Testnet',nativeCurrency:{name:'Test BNB',symbol:'tBNB',decimals:18},rpcUrls:[rpc],blockExplorerUrls:[explorer]}]});
      if(BigInt(await provider.request({method:'eth_chainId'}))!==97n)await switchToTestnet();
    }
  }
  const signer=await new BrowserProvider(provider).getSigner(),addr=await signer.getAddress();
  const msg=location.host+' wants you to sign in with your Ethereum account:\n'+addr+'\n\nSign in to trade Pulse creator coins on BSC Testnet.\n\nURI: '+location.origin+'\nVersion: 1\nChain ID: 97\nNonce: '+hexlify(randomBytes(16)).slice(2)+'\nIssued At: '+new Date().toISOString();
  const signature=await signer.signMessage(msg);
  if(verifyMessage(msg,signature)!==addr||BigInt(await provider.request({method:'eth_chainId'}))!==97n)throw Error('Wallet or network changed.');
  if(shared){
    await shared.login(msg,signature);
    const current=await provider.request({method:'eth_accounts'});
    if(current[0]?.toLowerCase()!==addr.toLowerCase()||BigInt(await provider.request({method:'eth_chainId'}))!==97n){
      clear();throw Error('Wallet changed. Sign in again.');
    }
  }
  account=addr;sessionUntil=Date.now()+3600000;
  sessionStorage.setItem('pulse:wallet-session',JSON.stringify({addr,until:sessionUntil}));
}
async function signerNow(){
  if(!signed()||BigInt(await wallet.request({method:'eth_chainId'}))!==97n)throw Error('Please sign in on BSC Testnet.');
  const signer=await new BrowserProvider(wallet).getSigner();if(await signer.getAddress()!==account)throw Error('Wallet changed. Sign in again.');return signer;
}
async function ready(contract=marketRead){if(contract===legacy)return true;const code=await reader.getCode(address);if(code==='0x')return false;if(code!==market.runtime)throw Error('Market bytecode mismatch.');return true;}
function refresh(){window.dispatchEvent(new Event('pulse-wallet-change'));}
const tokenId=c=>c.walletId || (c.id==='me'?null:c.id);
async function portfolioDayStart(latest){
  const midnight=new Date(latest.timestamp*1000);
  midnight.setHours(0,0,0,0);
  const target=midnight.getTime()/1000;
  let high=latest.number,low=Math.max(0,high-131072);
  let block=await reader.getBlock(low);
  while(low>0&&block?.timestamp>target){
    high=low;
    low=Math.max(0,low-131072);
    block=await reader.getBlock(low);
  }
  if(!block||block.timestamp>target)throw Error('Historical block unavailable');
  while(high-low>1){
    const middle=Math.floor((low+high)/2);
    const block=await reader.getBlock(middle);
    if(!block)throw Error('Historical block unavailable');
    if(block.timestamp<=target)low=middle;
    else high=middle;
  }
  return latest.timestamp===target?latest.number:low;
}

async function portfolioAssets(creators){
  let remote=[], complete=true;
  try{if(shared)remote=await shared.creators();}
  catch{complete=false;}
  const listed=new Map();
  for(const c of [...creators,...remote.map(row=>({id:row.id,coin:row.ticker,walletId:row.wallet}))]){
    const key=tokenId(c);
    if(c.coin&&/^(?:[1-4]|0x[0-9a-f]{40})$/i.test(key??'')){
      listed.set(String(key).toLowerCase(),{key,c});
    }
  }
  const markets=await Promise.all([...listed.values()].map(async asset=>
    ({...asset,contract:await marketFor(asset.key)})));
  const groups=new Map();
  for(const asset of markets){
    const group=groups.get(asset.contract)||[];
    group.push(asset);
    groups.set(asset.contract,group);
  }
  const active=await Promise.all([...groups].map(async ([contract,assets])=>
    await ready(contract)?{contract,assets}:null));
  return {groups:active.filter(Boolean),complete};
}

async function portfolioAt(owner,groups,blockTag){
  const options={blockTag};
  const [cash,balances]=await Promise.all([
    reader.getBalance(owner,blockTag),
    Promise.all(groups.map(async ({contract,assets})=>{
      const quantities=await contract.balanceOfBatch(assets.map(()=>owner),assets.map(asset=>asset.key),options);
      return Promise.all(assets.flatMap(({key,c},index)=>quantities[index]>0n?[
        contract.quote(key,quantities[index],false,options).then(value=>
          ({label:'$'+c.coin,value,route:'#Trading/'+encodeURIComponent(c.id)}))
      ]:[]));
    }))
  ]);
  const rows=balances.flat();
  if(cash>0n)rows.unshift({label:'Test BNB',value:cash});
  return {rows,total:rows.reduce((sum,row)=>sum+row.value,0n)};
}

async function portfolio(root,creators,usdRate){
  root.replaceChildren(node('h3','BSC Testnet wallet'));
  const body=node('div','');
  root.append(body);
  if(!signed()){
    const sign=node('a','Sign in to see holdings');
    sign.href='#Login/portfolio';
    body.append(sign);
    return;
  }
  const owner=account;
  const isCurrent=()=>body.isConnected&&signed()&&owner===account;
  const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6});
  const usd=value=>{
    const amount=Number(value)/1e18*usdRate;
    return amount>0&&amount<0.000001?'<$0.000001':dollars.format(amount);
  };
  body.textContent='Loading holdings…';
  let catalog,latest,current;
  try{
    [catalog,latest]=await Promise.all([portfolioAssets(creators),reader.getBlock('latest')]);
    if(!latest)throw Error('Latest block unavailable');
    current=await portfolioAt(owner,catalog.groups,latest.number);
  }catch{
    if(!isCurrent())return;
    body.textContent='Unable to load wallet balances. ';
    const retry=node('button','Retry');
    retry.onclick=()=>portfolio(root,creators,usdRate);
    body.append(retry);
    return;
  }
  if(!isCurrent())return;
  const summary=node('div','');
  summary.className='portfolioSummary';
  const change=node('span','Today …');
  change.className='portfolioChange';
  change.setAttribute('role','status');
  change.title='Change in portfolio value since midnight in your time zone';
  summary.append(node('strong',usd(current.total)),change);
  body.replaceChildren(summary);
  if(current.rows.length){
    const list=node('ul','');
    list.className='portfolioAssets';
    for(const {label,value,route} of current.rows){
      const row=node('li',''),name=node(route?'a':'span',label);
      if(route)name.href=route;
      row.append(name,node('span',usd(value)));
      list.append(row);
    }
    body.append(list);
  }else if(catalog.complete)body.append(node('p','No assets held.'));
  const note=node('small','BSC Testnet · 1 tBNB ≈ '+dollars.format(usdRate));
  note.className='portfolioNote';
  body.append(note);

  if(!catalog.complete){
    change.textContent='Today —';
    change.title='Daily change is unavailable with partial holdings';
    const status=node('p','Showing known assets. Could not load the full creator catalog. ');
    const retry=node('button','Retry');
    retry.onclick=()=>portfolio(root,creators,usdRate);
    status.append(retry);
    body.append(status);
    return;
  }
  try{
    const block=await portfolioDayStart(latest);
    const active=await Promise.all(catalog.groups.map(async group=>
      await reader.getCode(group.contract.target,block)!=='0x'?group:null));
    const baseline=await portfolioAt(owner,active.filter(Boolean),block);
    if(!isCurrent())return;
    if(!baseline.total){
      change.textContent='Today —';
      change.title='No portfolio value at midnight to compare against';
      return;
    }
    const movement=Number(current.total-baseline.total)/Number(baseline.total);
    const percent=new Intl.NumberFormat('en-US',{style:'percent',maximumFractionDigits:2,signDisplay:'exceptZero'});
    const formatted=percent.format(movement);
    change.textContent='Today '+formatted;
    if(formatted!==percent.format(0))change.classList.add(movement>0?'positive':'negative');
  }catch{
    if(!isCurrent())return;
    change.textContent='Today —';
    change.title='Historical portfolio value unavailable';
  }
}
const creatorReserve=n=>1000000000000n*n+1000000000n*n*n;
const creatorCap=n=>(creatorReserve(n+1n)-creatorReserve(n))*n;
function budgetQuantity(supply,maximum,budget){
  let low=0n,high=maximum;
  const before=creatorReserve(supply);
  while(low<high){
    const quantity=(low+high+1n)/2n;
    if(creatorReserve(supply+quantity)-before<=budget)low=quantity;
    else high=quantity-1n;
  }
  return low;
}
function drawMarketCaps(root,fills,since,windowMs){
  const values=fills.map(fill=>Number(fill.marketCap));
  const canvas=node('canvas','');canvas.width=640;canvas.height=160;canvas.style.width='100%';canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label','Market cap history in USD');
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  const lo=Math.min(...values),hi=Math.max(...values);
  ctx.strokeStyle=getComputedStyle(root).getPropertyValue('--pulse-line').trim()||'#363b3c';for(const y of [18,80,142]){ctx.beginPath();ctx.moveTo(4,y);ctx.lineTo(636,y);ctx.stroke();}
  ctx.strokeStyle=getComputedStyle(root).getPropertyValue('--pulse-accent').trim()||'#ec9a69';ctx.lineWidth=4;ctx.beginPath();
  values.forEach((v,i)=>{const x=8+(fills[i].time-since)*624/windowMs,y=hi===lo?80:142-(v-lo)*124/(hi-lo);if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);if(values.length===1)ctx.arc(x,y,3,0,2*Math.PI);});ctx.stroke();root.append(canvas);
}
async function marketCapHistory(root,creator,{range,windowMs},usd){
  root.replaceChildren(node('h3','Market cap'),node('small','Loading on-chain trades…'));
  try{
    const data=(await marketSnapshot([creator])).get(creator.id);
    if(!data)throw Error('Market cap history is unavailable.');
    if(data.status){root.replaceChildren(node('h3','Market cap'),node('p',data.status));return;}
    const since=data.asOf-windowMs;
    const fills=data.fills.filter(fill=>fill.time>=since&&fill.time<=data.asOf);
    const partial=data.historyStart>since;
    root.replaceChildren(node('h3','Market cap'),node('strong',usd(data.marketCap)),
      node('p','BSC Testnet · '+range+(partial?' · Partial window':'')+' · Demo USD rate'));
    if(fills.length){
      drawMarketCaps(root,fills,since,windowMs);
      root.append(node('small','First fill '+usd(fills[0].marketCap)+' · Latest fill '+usd(fills.at(-1).marketCap)));
    }else root.append(node('small',partial?'No trades in the available history.':'No trades in this window.'));
  }catch{root.replaceChildren(node('h3','Market cap'),node('p','Market cap history is unavailable.'));const retry=node('button','Retry chart');retry.onclick=()=>marketCapHistory(root,creator,{range,windowMs},usd);root.append(retry);}
}
async function marketSnapshot(creators){
  const rows=new Map();
  const blockTag=await reader.getBlockNumber();
  const firstBlock=Math.max(0,blockTag-999);
  const timestamps=new Map();
  function blockTime(number){
    if(!timestamps.has(number)){
      timestamps.set(number,reader.getBlock(number).then(block=>{
        if(!block)throw Error('Trade block is unavailable');
        return block.timestamp*1000;
      }));
    }
    return timestamps.get(number);
  }
  await Promise.allSettled(creators.map(async creator=>{
    const key=tokenId(creator),contract=await marketFor(key),listedMarket=await ready(contract);
    if(!listedMarket||!key||!await contract.listed(key,{blockTag})){
      rows.set(creator.id,{status:'Market not launched'});
      return;
    }
    const [supply,logs,historyStart,asOf]=await Promise.all([
      contract.supply(key,{blockTag}),contract.queryFilter(contract.filters.Trade(key),firstBlock,blockTag),
      blockTime(firstBlock),blockTime(blockTag)
    ]);
    const events=logs.filter(log=>log.args.id===BigInt(key))
      .sort((a,b)=>a.blockNumber-b.blockNumber||a.index-b.index);
    // Busy markets may contain many fills. Share requests across coins and fetch timestamps in batches.
    const blocks=[...new Set(events.map(event=>event.blockNumber))];
    for(let start=0;start<blocks.length;start+=12){
      await Promise.all(blocks.slice(start,start+12).map(blockTime));
    }
    let circulating=supply;
    const fills=(await Promise.all(events.reverse().map(async ({args,blockNumber})=>{
      const marketCap=formatEther(creatorCap(circulating));
      circulating+=args.bought?-args.quantity:args.quantity;
      return {side:args.bought?'buy':'sell',amount:args.amount,quantity:args.quantity,marketCap,time:await blockTime(blockNumber)};
    }))).reverse();
    rows.set(creator.id,{marketCap:formatEther(creatorCap(supply)),holders:supply<=1n?Number(supply):null,
      top10:supply>0n&&supply<=10n?'100%':null,fills,historyStart,asOf,format:formatEther});
  }));
  return rows;
}
function panel(root,creator,chartOptions){
  const current=++version;
  const usdFormatter=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6});
  const usd=value=>{
    const converted=Number(value)*chartOptions.toUsd;
    return converted>0&&converted<0.000001?'<$0.000001':usdFormatter.format(converted);
  };
  const status=node('p',''),actions=node('div',''),info=node(root.id==='reelTicket'?'div':'p','');
  const token=tokenId(creator);
  root.replaceChildren(node('h2','$'+creator.coin),node('small','BSC Testnet · Chain 97'),info,actions,status);
  const chart=node('section','');chart.className='priceHistory';root.insertBefore(chart,info);marketCapHistory(chart,creator,chartOptions,usd);
  const faucet=node('a','Get test tBNB');faucet.href='https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/';faucet.target='_blank';faucet.rel='noopener';root.append(faucet);
  const txKey='pulse:lastTx:97:'+account+':'+creator.id;
  const lastTx=sessionStorage.getItem(txKey);if(/^0x[0-9a-f]{64}$/i.test(lastTx||'')){const receipt=node('a','Latest transaction ↗');receipt.href=explorer+'/tx/'+lastTx;receipt.target='_blank';receipt.rel='noopener';root.append(receipt);}
  const sheet=root.id==='reelTicket';
  if(sheet){
    actions.className='creatorActions';
    root.append(status,actions);
  }
  function sheetStat(label,value){
    const row=node('div','');
    row.className='creatorStat';
    row.append(node('small',label),node('strong',value));
    info.append(row);
  }
  function button(label,fn){const b=node('button',label);actions.append(b);b.onclick=async()=>{if(working)return;working=true;status.textContent='Waiting…';try{await fn();}catch(e){status.textContent=e.code===4001||e.code==='ACTION_REJECTED'?'Wallet request canceled.':String(e.shortMessage||e.message||e).slice(0,200);}finally{working=false;}};return b;}
  async function receipt(tx){sessionStorage.setItem(txKey,tx.hash);const a=node('a','Pending transaction ↗');a.href=explorer+'/tx/'+tx.hash;a.target='_blank';a.rel='noopener';status.replaceChildren(a);await tx.wait(1);refresh();}
  if(!signed()){
    info.textContent='Sign in with your wallet to buy or sell. Network fees use test tBNB.';
    button('Sign in with wallet',async()=>{root.closest('dialog')?.close();location.hash='Login/'+encodeURIComponent(creator.id);});
    return;
  }
  info.textContent=account.slice(0,6)+'…'+account.slice(-4);status.textContent='Loading market…';
  (async()=>{
    const selected=await marketFor(token);
    const [exists,balance]=await Promise.all([ready(selected),reader.getBalance(account)]);
    if(current!==version||!root.isConnected)return;
    if(sheet)sheetStat('Wallet balance',pretty(balance)+' tBNB');
    else info.textContent+=' · '+pretty(balance)+' tBNB';
    status.textContent='';
    if(!exists){status.textContent='One-time shared market deployment required. Your wallet pays testnet gas.';button('Deploy testnet market',async()=>{const signer=await signerNow();if(await reader.getCode(factory)!==proxyCode)throw Error('Deployment proxy mismatch.');if(await ready()){refresh();return;}await receipt(await signer.sendTransaction({to:factory,data:concat([salt,market.bytecode]),chainId:97}));});return;}
    let key=token||account;
    if(!await selected.listed(key)){
      status.textContent='This creator has not opened the market yet.';
      if((creator.id==='me'||creator.id===shared?.userId)&&(!token||token.toLowerCase()===account.toLowerCase()))button('Launch wallet creator coin',async()=>{const contract=selected.connect(await signerNow());const owner=account;const tx=await contract.launch({chainId:97});await receipt(tx);window.dispatchEvent(new CustomEvent('pulse-creator-linked',{detail:owner}));});
      return;
    }
    if(!token&&creator.id==='me'){window.dispatchEvent(new CustomEvent('pulse-creator-linked',{detail:account}));return;}
    const owned=await selected.balanceOf(account,key);
    if(current!==version||!root.isConnected)return;
    info.append(node('small',selected===legacy?'Legacy demo market · uncapped supply':'Demo supply cap · 1,000,000 coins'));
    if(sheet)sheetStat('Your coins',owned+' $'+creator.coin);
    else info.textContent+=' · '+owned+' $'+creator.coin;
    const budget=node('input',''),percent=node('input','');
    Object.assign(budget,{type:'number',min:'0.000000000000000001',step:'any',value:'0.05',required:true});
    Object.assign(percent,{type:'number',min:'1',max:'100',step:'1',value:'100',required:true});
    for(const [label,input] of [['Buy budget (tBNB)',budget],['Sell (% of holdings)',percent]]){
      const field=node('label',label);field.append(input);actions.append(field);
    }
    for(const buy of [true,false])button(buy?'Preview buy':'Preview sell',async()=>{
      const input=buy?budget:percent;
      if(!input.reportValidity())return;
      const blockTag=await reader.getBlockNumber(),options={blockTag};
      const supply=await selected.supply(key,options);
      const maximum=1000000n;
      const limit=selected===legacy?maximum:maximum-supply;
      const holdings=buy?0n:await selected.balanceOf(account,key,options);
      const n=buy?budgetQuantity(supply,limit,parseEther(input.value)):holdings*BigInt(input.value)/100n;
      if(!n)throw Error(buy?'Your budget is below the minimum buy amount, or the curve is full.':'This percentage is below one coin.');
      if(!buy&&n>maximum)throw Error('Choose a smaller percentage. The testnet market allows up to 1,000,000 coins per trade.');
      const amount=await selected.quote(key,n,buy,options);
      if(current!==version||!root.isConnected)return;
      const nextSupply=supply+(buy?n:-n);
      actions.replaceChildren(node('p','Market cap '+usd(formatEther(creatorCap(supply)))+' → '+usd(formatEther(creatorCap(nextSupply)))),
        node('p',(buy?'Pay ':'Receive ')+formatEther(amount)+' tBNB · '+n+' $'+creator.coin+' · plus network gas'));
      button('Confirm in wallet',async()=>{
        const c=selected.connect(await signerNow());
        if(await c.supply(key)!==supply)throw Error('Market cap changed. Preview again.');
        const tx=buy?await c.buy(key,n,{value:amount,chainId:97}):await c.sell(key,n,amount,{chainId:97});
        await receipt(tx);
      });
      button('Back',async()=>refresh());status.textContent='';
    }).className=buy?'tradeBuy':'tradeSell';
  })().catch(e=>{status.textContent='Could not load testnet market: '+(e.shortMessage||e.message);button('Retry',async()=>refresh());});
}
function loginError(error){
  const code=error.code;
  const message=error.message||'';
  if(Number(code)===4001||code==='ACTION_REJECTED')return 'Sign-in canceled. You can try again or browse as a guest.';
  if(Number(code)===-32002)return 'Open MetaMask and finish the pending sign-in request.';
  if(/URI which is not allowed|Domain that does not match/i.test(message))return 'This Pulse address is not enabled for wallet sign-in. Ask your project owner to add it to Supabase Authentication.';
  if(code==='web3_provider_disabled')return 'Ethereum wallet sign-in is disabled for this Pulse project.';
  if(/Wallet (or network )?changed/i.test(message))return 'Your wallet or network changed. Select BSC Testnet and try again.';
  return 'Could not sign in. Unlock MetaMask, check that BSC Testnet is selected, and try again.';
}

function loginPage(root,complete){
  root.replaceChildren();
  if(signed()){
    root.append(node('p','Signed in as '+account.slice(0,6)+'…'+account.slice(-4)));
    const logout=node('button','Sign out');logout.onclick=clear;root.append(logout);return;
  }
  if(!wallets.size&&window.ethereum)wallets.set(window.ethereum,'Browser wallet');
  const status=node('p','');status.setAttribute('role','status');
  if(!wallets.size)status.textContent='Open Pulse in your wallet’s browser or enable a browser wallet extension to sign in.';
  for(const [provider,name] of wallets){
    const b=node('button','Continue with '+name);b.className='primary';
    b.onclick=async()=>{
      if(working)return;
      working=true;b.disabled=true;status.textContent='Confirm the sign-in message in your wallet.';
      try{await login(provider);if(location.hash.startsWith('#Login'))complete();refresh();}
      catch(e){status.textContent=loginError(e);}
      finally{working=false;b.disabled=false;}
    };root.append(b);
  }
  root.append(status);
}
window.pulseWallet={panel,address,loginPage,signed,account:()=>signed()?account:null,portfolio,marketSnapshot};

async function restoreWallet(){
  try{
    const entry=JSON.parse(sessionStorage.getItem('pulse:wallet-session')||'null');
    if(!entry || entry.until<=Date.now())return;
    for(const provider of new Set([...wallets.keys(),window.ethereum].filter(Boolean))){
      const [address]=await provider.request({method:'eth_accounts'});
      if(address?.toLowerCase()!==entry.addr.toLowerCase()||BigInt(await provider.request({method:'eth_chainId'}))!==97n)continue;
      if(shared&&!await shared.restore(address))return;
      if(account)return;
      use(provider);account=entry.addr;sessionUntil=entry.until;refresh();return;
    }
  }catch{ /* A disconnected wallet can sign in again. */ }
}
window.pulseWallet.restored=restoreWallet();
