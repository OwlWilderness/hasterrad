// Broadcast a UI hint, never an account, cookie, nonce, code or authorization decision.
const result=/^#([a-f0-9]{32})\.(complete|cancelled|retry)$/.exec(location.hash);
if(result){
  history.replaceState(null,'',location.pathname);
  if('BroadcastChannel' in window){
    const channel=new BroadcastChannel('hasterrad-shared-login-result-v1');
    channel.postMessage({attempt:result[1],outcome:result[2]});channel.close();
  }
  window.close();
  window.setTimeout(()=>location.replace(`/#shared-login.${result[2]}`),250);
}
