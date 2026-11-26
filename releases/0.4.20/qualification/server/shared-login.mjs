// Opt-in Hasterrad RP. No issuer enrollment, profile lookup or account linking.
import {createHash} from 'node:crypto';
import {createLocalJWKSet,jwtVerify} from 'jose';
import {hash,random,requireAuth} from './store.mjs';
import {providerJson,redirect,trustedRequest} from './network.mjs';
import {validateOrigin} from './app.mjs';

const flowKind='radsigdor-oidc';
const callbackPath='/auth/shared-login/callback';
const attemptPattern=/^[a-f0-9]{32}$/;
const statePattern=/^([a-f0-9]{32})\.([a-f0-9]{64})$/;
const invalidUrl=/[?#\\\s]/u;

export function configureSharedLogin(config,dev) {
  const {issuer,clientId,clientSecret}=config;
  requireAuth(typeof issuer==='string'&&!invalidUrl.test(issuer)&&!issuer.endsWith('/'),500,'invalid_shared_issuer');
  const url=new URL(issuer);validateOrigin(url.origin,dev);
  requireAuth(!url.username&&!url.password&&url.href.replace(/\/$/,'')===issuer&&
    (url.protocol==='https:'||dev&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)),500,'invalid_shared_issuer');
  requireAuth(typeof clientId==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(clientId)&&
    typeof clientSecret==='string'&&/^[\x21-\x7e]{1,1024}$/.test(clientSecret),500,'invalid_shared_client');
  return {issuer,issuerOrigin:url.origin,clientId,clientSecret,binding:hash(JSON.stringify([issuer,clientId]))};
}

export function sharedLoginHandler(ctx,config) {
  const {store,origin,cookie,json,csrf,body,exact}=ctx;
  const callback=origin+callbackPath;
  const discovery=async()=>{
    const data=providerJson(await trustedRequest(config.issuer+'/.well-known/openid-configuration'));
    requireAuth(data.issuer===config.issuer,502,'untrusted_shared_metadata');
    for(const key of ['authorization_endpoint','token_endpoint','jwks_uri']){
      requireAuth(typeof data[key]==='string'&&!invalidUrl.test(data[key]),502,'untrusted_shared_metadata');
      const url=new URL(data[key]);requireAuth(url.origin===config.issuerOrigin&&!url.username&&!url.password&&url.href===data[key],502,'untrusted_shared_metadata');
    }
    return data;
  };
  const done=(res,attempt,result)=>redirect(res,`/assets/shared-login/result.html#${attempt}.${result}`);
  return async({req,res,url,row})=>{
    if(req.method==='POST'&&url.pathname==='/api/shared-login/start'){
      requireAuth(!url.search,400,'invalid_query');csrf(req,row);
      const data=await body(req,512);exact(data,['attempt']);
      requireAuth(typeof data.attempt==='string'&&attemptPattern.test(data.attempt),400,'invalid_body');
      requireAuth(!row.user&&store.valid(row),409,'shared_login_requires_guest');
      store.rate('shared-login:'+row.family,10);
      const metadata=await discovery(),verifier=random(),nonce=random();
      const {secret}=store.issue(flowKind,row,{verifier,nonce,attempt:data.attempt});
      const next=new URL(metadata.authorization_endpoint);
      for(const [key,value] of Object.entries({client_id:config.clientId,redirect_uri:callback,response_type:'code',scope:'openid',prompt:'login',state:`${data.attempt}.${secret}`,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}))next.searchParams.set(key,value);
      json(res,200,{authorizationUrl:next.href});return true;
    }
    if(req.method!=='GET'||url.pathname!==callbackPath)return false;
    const p=url.searchParams;
    const state=p.getAll('state').length===1&&statePattern.exec(p.get('state'));
    requireAuth(state,400,'invalid_shared_callback');
    const [,attempt,secret]=state;
    try {
      requireAuth(store.valid(row));
      const flow=store.claim(secret,flowKind,row);store.bound(flow,row);
      requireAuth(flow.data.attempt===attempt,401);
      const errors=p.getAll('error'),codes=p.getAll('code');
      if(errors.length===1&&errors[0]==='access_denied'&&codes.length===0){done(res,attempt,'cancelled');return true;}
      requireAuth(!errors.length&&codes.length===1&&codes[0].length>0&&codes[0].length<=4096,401);
      const metadata=await discovery();
      const form=new URLSearchParams({grant_type:'authorization_code',code:codes[0],redirect_uri:callback,code_verifier:flow.data.verifier});
      const encode=value=>new URLSearchParams([['x',value]]).toString().slice(2);
      const basic=Buffer.from(`${encode(config.clientId)}:${encode(config.clientSecret)}`).toString('base64');
      const tokens=providerJson(await trustedRequest(metadata.token_endpoint,{method:'POST',headers:{Authorization:`Basic ${basic}`,'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:form.toString()}));
      requireAuth(typeof tokens.id_token==='string'&&tokens.id_token.length<=32768,401);
      const keys=providerJson(await trustedRequest(metadata.jwks_uri));
      const {payload}=await jwtVerify(tokens.id_token,createLocalJWKSet(keys),{
        issuer:config.issuer,audience:config.clientId,algorithms:['RS256'],clockTolerance:0,maxTokenAge:'5m',
        currentDate:new Date(store.clock()),requiredClaims:['iss','sub','aud','exp','iat','nonce'],
      });
      requireAuth(payload.nonce===flow.data.nonce&&typeof payload.sub==='string'&&payload.sub.length>0&&payload.sub.length<=512&&
        Number.isInteger(payload.iat)&&Number.isInteger(payload.exp)&&payload.exp>Math.floor(store.clock()/1000)&&
        (!Array.isArray(payload.aud)||payload.aud.length===1||payload.azp===config.clientId)&&(!('azp' in payload)||payload.azp===config.clientId),401);
      // An openid-only pairwise registration does not disclose upstream provider or user name.
      const user={provider:'radsigdor',id:'radsigdor:v1:'+hash(JSON.stringify([config.issuer,config.clientId,payload.sub])),displayName:'Shared login account',sharedBinding:config.binding};
      const session=store.finish(flow,user);cookie(res,session.token);done(res,attempt,'complete');
    } catch {
      // This fragment carries only a UI correlation key and instruction to recheck.
      // Even an unbound or expired state cannot authenticate, mutate a session, or disclose identity.
      done(res,attempt,'retry');
    }
    return true;
  };
}
