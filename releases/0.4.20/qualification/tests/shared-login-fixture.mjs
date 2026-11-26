import http from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {generateKeyPair, exportJWK, SignJWT} from 'jose';
import {mkdtempSync, mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createApp} from '../../hasterrad-game/source/api/server/app.mjs';
import {Scores} from '../../hasterrad-game/source/api/server/scores.mjs';

const directory = resolve(fileURLToPath(new URL('../../../../../hasterrad-shared-playtest/', import.meta.url)));
export const clientId = 'synthetic-hasterrad-rp';
export const clientSecret = 'disposable-local-fixture-not-a-real-secret';
export const prepareDirectory = () => {
  const tmp = join(directory,'tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  return mkdtempSync(join(tmp,'shared-login-'));
};
const listen = (server, host, port) => new Promise((resolve,reject) => server.once('error',reject).listen(port,host,()=>resolve(server.address().port)));
const close = server => new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
const json = (res, value) => res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(value));
const actor = {a:'issuer-synthetic-subject-A',b:'issuer-synthetic-subject-B'};

export async function sharedFixture({root=prepareDirectory(),appPort=0,issuerPort=0,enabled=true}={}) {
  let offset=0;
  const clock=()=>Date.now()+offset, advance=ms=>{offset+=ms;};
  const probe=http.createServer();
  appPort=await listen(probe,'127.0.0.1',appPort);await close(probe);
  const origin=`http://127.0.0.1:${appPort}`, callback=origin+'/auth/shared-login/callback';
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const jwk={...await exportJWK(publicKey),alg:'RS256',kid:'fixture'};
  const interactions=new Map(), issued=new Map();
  const receipt={authorizations:0,states:[],tokenRequests:0,callbacks:[]};
  let issuer;
  const synthetic=http.createServer(async (req,res)=>{
    try {
      const url=new URL(req.url,issuer), query=url.searchParams;
      const endpoint=path=>issuer+path;
      const fields=async()=>{let raw='';for await(const chunk of req)raw+=chunk;return new URLSearchParams(raw);};
      if(url.pathname==='/fixture/.well-known/openid-configuration'&&req.method==='GET')return json(res,{issuer,authorization_endpoint:endpoint('/authorize'),token_endpoint:endpoint('/token'),jwks_uri:endpoint('/keys')});
      if(url.pathname==='/fixture/keys'&&req.method==='GET')return json(res,{keys:[jwk]});
      if(url.pathname==='/fixture/authorize'&&req.method==='GET'){
        if(query.get('client_id')!==clientId||query.get('redirect_uri')!==callback||query.get('response_type')!=='code'||query.get('scope')!=='openid'||query.get('prompt')!=='login'||query.get('code_challenge_method')!=='S256'||!query.get('nonce')||!query.get('state')||!query.get('code_challenge'))return res.writeHead(400).end('Fixture registration mismatch');
        const id=randomUUID();interactions.set(id,query);receipt.authorizations++;receipt.states.push(query.get('state'));
        return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin','Cache-Control':'no-store'}).end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic issuer</title><h1>Synthetic issuer · no real credentials</h1><form action="/fixture/interact" method="post"><input name="interaction" value="${id}" hidden><p><button name="action" value="a">Approve synthetic account A</button></p><p><button name="action" value="b">Approve synthetic account B</button></p><p><button name="action" value="cancel">Cancel sign-in</button></p><p><button name="action" value="expired">Simulate delayed approval (expire then approve A)</button></p></form>`);
      }
      if(url.pathname==='/fixture/interact'&&req.method==='POST'){
        const form=await fields(), id=form.get('interaction'), action=form.get('action'), flow=interactions.get(id);
        interactions.delete(id);
        if(req.headers.origin!==new URL(issuer).origin||!flow||!['a','b','cancel','expired'].includes(action))return res.writeHead(400).end();
        const dest=new URL(callback);dest.searchParams.set('state',flow.get('state'));
        if(action==='cancel')dest.searchParams.set('error','access_denied');
        else {
          if(action==='expired')advance(301000);
          const code=randomUUID();issued.set(code,{flow,sub:actor[action==='expired'?'a':action]});dest.searchParams.set('code',code);
        }
        receipt.callbacks.push({state:flow.get('state'),error:dest.searchParams.get('error'),code:dest.searchParams.has('code')});
        return res.writeHead(303,{Location:dest.href}).end();
      }
      if(url.pathname==='/fixture/token'&&req.method==='POST'){
        receipt.tokenRequests++;
        const form=await fields(), code=form.get('code'), item=issued.get(code);issued.delete(code);
        if(!item||req.headers.authorization!==`Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`||form.get('grant_type')!=='authorization_code'||form.get('redirect_uri')!==callback||createHash('sha256').update(form.get('code_verifier')??'').digest('base64url')!==item.flow.get('code_challenge'))return res.writeHead(400).end();
        const id_token=await new SignJWT({nonce:item.flow.get('nonce')}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuer(issuer).setAudience(clientId).setSubject(item.sub).setIssuedAt(Math.floor(clock()/1000)).setExpirationTime(Math.floor(clock()/1000)+120).sign(privateKey);
        return json(res,{id_token,token_type:'Bearer',access_token:'unused-by-rp'});
      }
      return res.writeHead(404).end();
    } catch {res.writeHead(500).end();}
  });
  // Distinct sites, both loopback: Chromium's SameSite=Lax callback matters here.
  issuer=`http://localhost:${await listen(synthetic,'localhost',issuerPort)}/fixture`;
  const dbPath=join(root,'auth.sqlite'),scoreDbPath=join(root,'scores.sqlite');
  let app;
  try {
    app=await createApp({origin,dev:true,dbPath,scoreDbPath,clock,staticDir:fileURLToPath(new URL('../../hasterrad-game/source/api/public/',import.meta.url)),...(enabled?{sharedLogin:{issuer,clientId,clientSecret}}:{})});
    await app.listen(appPort);
  } catch (error) {await close(synthetic);await app?.close();throw error;}
  const seed=(user,score)=>{
    const scores=new Scores(scoreDbPath,dbPath,clock), run=randomUUID(), created=clock()/1000;
    try {
      const id=scores.user(user,true);
      scores.run('INSERT INTO runs VALUES(?,?,?,?,?,?,?)',run,id,'synthetic',created-10,created+60,'synthetic','{"verified":true}');
      scores.run('INSERT INTO scores VALUES(?,?,?,?,?,?,?)',run,id,score,2,1,1000,created);
    } finally {scores.close();}
  };
  const seedActors=()=>Object.entries({a:731,b:409}).forEach(([key,score])=>seed({provider:'radsigdor',
    id:'radsigdor:v1:'+createHash('sha256').update(JSON.stringify([issuer,clientId,actor[key]])).digest('hex'),displayName:'Shared login account'},score));
  return {root,origin,issuer,callback,app,receipt,advance,seed,seedActors,close:async()=>{app.server.closeAllConnections();await Promise.all([app.close(),close(synthetic)]);}};
}
