import http from 'node:http';
import {diagnosticFields} from './diagnostics.mjs';
import {timingSafeEqual} from 'node:crypto';
import {Store,AuthError,requireAuth} from './store.mjs';
import {createEthMarket} from './eth-market.mjs';
const loopback = host => ['127.0.0.1','localhost','[::1]'].includes(host);
export function validateOrigin(value,dev=false){const url=new URL(value);requireAuth(url.origin===value&&!url.username&&!url.password&&(url.protocol==='https:'||(dev&&url.protocol==='http:'&&loopback(url.hostname))),500,'invalid_configuration');return url;}
export async function createApp(options={}) {
  const origin=options.origin??'https://hasterrad.quantumtekh.com',dev=options.dev===true;
  const publicUrl=validateOrigin(origin,dev);requireAuth(!dev||loopback(publicUrl.hostname),500,'dev_requires_loopback_origin');const cookieName=dev?'hasterrad_dev_session':'__Host-hasterrad_session';
  const burnerWalletMode=options.burnerWalletMode??'disabled';requireAuth(['disabled','localNetworksOnly','allNetworks'].includes(burnerWalletMode),500,'invalid_burner_wallet_mode');
  const sharedModule=options.sharedLogin?await import('./shared-login.mjs'):null;
  const shared=sharedModule?.configureSharedLogin(options.sharedLogin,dev);
  const store=new Store(options.dbPath??'private/auth.sqlite',options.clock);
  const market=createEthMarket(options.ethMarketOrigin,{clock:options.clock,fetcher:options.ethMarketFetch});
  const scoreModule=options.scoreDbPath?await import('./scores.mjs'):null;
  const scores=scoreModule?new scoreModule.Scores(options.scoreDbPath,options.dbPath??'private/auth.sqlite',options.clock??(()=>Date.now())):null;
  const providers={urbit:false,remilianet:false,wallet:false};
  const wallet={chainId:1,projectId:null,rpcUrl:null,burnerWalletMode};
  const cookie=(res,token)=>res.setHeader('Set-Cookie',`${cookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${dev?'':'; Secure'}`);
  const shape=row=>{const user=row.user?JSON.parse(row.user):null;if(user?.provider==='radsigdor')delete user.sharedBinding;return {authenticated:!!user,csrf:row.csrf,user,providers:{...providers},wallet:{...wallet},ethMarket:!!market,...(shared?{sharedLogin:true}:{}),...(user?{expiresAt:new Date(row.expires).toISOString()}: {})};};
  const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
  const readCookie=req=>{const pairs=(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookieName+'='));return pairs.length===1?pairs[0].slice(cookieName.length+1):undefined;};
  const bindSession=(req,row)=>{const value=req.headers['x-csrf-token'];requireAuth(typeof value==='string'&&Buffer.byteLength(value)===Buffer.byteLength(row.csrf)&&timingSafeEqual(Buffer.from(value),Buffer.from(row.csrf)),403,'csrf_failed');};
  const csrf=(req,row)=>{requireAuth(req.headers.origin===origin&&row&&row.expires>store.clock(),403,'csrf_failed');bindSession(req,row);};
  const body=async(req,maxBytes=16384)=>{requireAuth(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''),415,'json_required');let bytes=0;const chunks=[];for await(const chunk of req){bytes+=chunk.length;requireAuth(bytes<=maxBytes,413,'body_too_large');chunks.push(chunk);}try{const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));requireAuth(data&&typeof data==='object'&&!Array.isArray(data),400,'invalid_body');return data;}catch(error){if(error instanceof AuthError)throw error;throw new AuthError(400,'invalid_body');}};
  const exact=(data,keys)=>requireAuth(Object.keys(data).sort().join(',')===[...keys].sort().join(','),400,'invalid_body');
  const handlers=[];let lastPrune=0;
  const context={origin,publicUrl,dev,store,providers,wallet,cookie,shape,json,csrf,bindSession,body,exact,options};
  if(options.urbit) {const {urbitHandler}=await import('./urbit.mjs');handlers.push(await urbitHandler(context));}
  if(options.oidc) {const {oidcHandler}=await import('./oidc.mjs');handlers.push(await oidcHandler(context));}
  if(options.wallet) {const {walletHandler}=await import('./wallet.mjs');handlers.push(await walletHandler(context));}
  if(shared)handlers.push(sharedModule.sharedLoginHandler(context,shared));
  if(scores)handlers.push(scoreModule.scoreHandler(context,scores));
  if(options.staticDir) {const {staticHandler}=await import('./static.mjs');handlers.push(staticHandler(options.staticDir,{connectOrigins:options.connectOrigins,inlineStyles:options.inlineStyles}));}
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    try {
      requireAuth(req.url.startsWith('/')&&!req.url.startsWith('//'),400,'invalid_path');
      const url=new URL(req.url,origin);requireAuth(req.url.split('?')[0]===url.pathname,400,'noncanonical_path');
      // Never use X-Forwarded-* to establish authority. Exact ingress Host required.
      const shipCallback=url.pathname==='/hasterrad-auth'&&providers.urbit;
      requireAuth(req.headers.host===(shipCallback?new URL(options.urbit.publicOrigin).host:publicUrl.host),421,'misdirected_request');
      requireAuth(!req.headers['x-forwarded-host']&&!req.headers['x-forwarded-proto'],421,'untrusted_forwarded_headers');
      if(store.clock()-lastPrune>=60000){store.prune();lastPrune=store.clock();}
      const token=readCookie(req);let row=store.lookup(token);
      if(row?.user&&!row.revoked){const user=JSON.parse(row.user);if(user.provider==='radsigdor'&&(!shared||user.sharedBinding!==shared.binding)){
        store.run('UPDATE sessions SET revoked=1 WHERE id=?',row.id);row=store.lookup(token);
      }}
      const tick=req.method==='GET'&&url.pathname==='/api/eth-market/tick';
      const trades=req.method==='GET'&&url.pathname==='/api/eth-market/trades';
      // High-rate authenticated display polling must not spend the shared game/proxy IP budget.
      if(!(tick||trades)||!store.valid(row)||!row.user)store.rate('ip:'+req.socket.remoteAddress,300);
      const state={req,res,url,row,token};
      if(req.method==='GET'&&['/api/session','/api/wallet/session'].includes(url.pathname)) {
        if(store.valid(row)&&row.user&&JSON.parse(row.user).provider==='ethereum'){
          if(context.checkWalletSession)await context.checkWalletSession(row);
          else store.run('UPDATE sessions SET revoked=1 WHERE id=?',row.id);
        }
        const session=store.bootstrap(token);if(session.token)cookie(res,session.token);return json(res,200,shape(session.row));}
      // Optional presentation data: never wait for ENS on an auth/session route.
      if(tick||trades||(req.method==='GET'&&url.pathname==='/api/eth-market')){
        requireAuth(!url.search,400,'invalid_query');
        requireAuth(store.valid(row)&&row.user,401,'login_required');
        const user=JSON.parse(row.user);
        requireAuth(user.provider==='ethereum'&&/^ethereum:1:0x[0-9a-fA-F]{40}$/.test(user.id),403,'ethereum_required');
        bindSession(req,row);
        if(tick)store.rate('eth-tick:'+row.id,240);
        if(trades)store.rate('eth-trades:'+row.id,120);
        requireAuth(market,503,'market_unavailable');
        const data=await (tick?market.tick():trades?market.trades():market.get());
        requireAuth(store.valid(store.lookup(token)),401,'login_required');
        requireAuth(tick||data,503,'market_unavailable');
        return json(res,200,data);
      }
      if(req.method==='GET'&&url.pathname==='/api/wallet/display-name'){
        requireAuth(store.valid(row)&&row.user,401,'login_required');
        const user=JSON.parse(row.user);
        const address=user.provider==='ethereum'&&/^ethereum:1:(0x[0-9a-fA-F]{40})$/.exec(user.id)?.[1];
        requireAuth(address&&context.resolveEns,404,'not_found');
        let timer,name=null;
        try{
          name=await Promise.race([new Promise(resolve=>{timer=setTimeout(resolve,3000,null);}),context.resolveEns(address)]);
        }catch{}finally{clearTimeout(timer);}
        requireAuth(store.valid(store.lookup(token)),401,'login_required');
        return json(res,200,{id:user.id,name});
      }
      if((req.method==='POST'&&url.pathname==='/auth/logout')||(req.method==='DELETE'&&url.pathname==='/api/wallet/session')) {csrf(req,row);const data=await body(req);exact(data,[]);const session=store.logout(row);cookie(res,session.token);return json(res,200,shape(session.row));}
      for(const handler of handlers)if(await handler(state))return;
      if(req.method==='GET'&&url.pathname==='/auth/done'){res.writeHead(303,{Location:'/'});return res.end();}
      if(req.method==='GET'&&/^\/auth\/(urbit|remilianet)\/start$/.test(url.pathname))throw new AuthError(503,'provider_unavailable');
      throw new AuthError(404,'not_found');
    }catch(error){if(!res.headersSent)json(res,error instanceof AuthError?error.status:500,{error:error instanceof AuthError?error.code:'internal_error',...diagnosticFields(error,options.oidc?.failureDiagnostics===true&&req.method==='GET'&&req.url.split('?')[0]==='/auth/remilianet/callback'&&error instanceof AuthError&&error.status===401&&error.code==='authentication_failed')});else res.destroy();}
  });
  server.requestTimeout=10000;server.headersTimeout=10000;server.maxHeadersCount=50;
  let closed=false;
  return {store,server,context,listen:(port=0,host='127.0.0.1')=>new Promise((resolve,reject)=>{requireAuth(!dev||loopback(host),500,'dev_must_bind_loopback');server.once('error',reject);server.listen(port,host,()=>{server.removeListener('error',reject);resolve(server.address());});}),close:()=>new Promise((resolve,reject)=>{if(closed)return resolve();closed=true;server.close(error=>{scores?.close();store.close();if(error&&error.code!=='ERR_SERVER_NOT_RUNNING')reject(error);else resolve();});server.closeIdleConnections();})};
}
