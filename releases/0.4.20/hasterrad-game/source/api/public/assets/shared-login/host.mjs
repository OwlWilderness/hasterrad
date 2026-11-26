// A UI adapter only. The account shell owns the only AuthSession, CSRF and logout path.
const providers=Object.freeze({urbit:'unavailable',remilianet:'unavailable',ethereum:'unavailable'});
const channelName='hasterrad-shared-login-result-v1';
const outcomes=['complete','cancelled','retry'];

export function bindSharedLogin({doc,win,panel,auth,show,afterRecheck}) {
  let launcher,body,widget,flow,channel,error=null;
  const fallback=/^#shared-login\.(complete|cancelled|retry)$/.exec(win.location.hash)?.[1];
  if(fallback){win.history.replaceState(win.history.state,'',win.location.pathname+win.location.search);if(fallback==='retry')error='sign-in-failed';}
  const paint=(state=auth.state)=>{
    if(!launcher)return;
    const capability=state.session??auth.config;
    const user=state.session?.authenticated?state.session.user:null;
    launcher.hidden=capability?.sharedLogin!==true||!!user&&user.provider!=='radsigdor';
    if(!widget)return;
    const phase=state.revoking||state.status==='loading'?'pending':flow?'signing':state.error||error?'error':user?.provider==='radsigdor'?'authenticated':'signed-out';
    widget.view={version:1,state:phase,providers,chooser:capability?.sharedLogin===true&&!user,
      account:phase==='authenticated'?{provider:null,displayName:user.displayName}:null,
      error:phase==='error'?(state.error?(auth.blocked?'sign-out-unconfirmed':'session-unavailable'):error):null};
  };
  const finish=async(current,outcome)=>{
    if(flow!==current)return;
    flow=null;current.abort.abort();win.clearInterval(current.watch);win.clearTimeout(current.deadline);
    try{current.popup?.close();}catch{}
    error=outcome==='retry'?'sign-in-failed':null;
    const session=await auth.refresh();
    if(session?.authenticated){error=null;paint();auth.signedIn?.();}
    else if(outcome==='complete'&&session){error='sign-in-failed';paint();}
    afterRecheck?.();
  };
  const choose=async event=>{
    if(event.detail?.provider!==null||flow||widget.view?.chooser!==true||!['signed-out','error'].includes(widget.view.state)||auth.state.session?.authenticated!==false||auth.blocked)return;
    if(win.self!==win.top)return;
    const attempt=Array.from(win.crypto.getRandomValues(new Uint8Array(16)),value=>value.toString(16).padStart(2,'0')).join('');
    const current={attempt,abort:new AbortController(),popup:null};
    flow=current;error=null;paint();
    // Start the top-level interaction synchronously on the genuine click so mobile browsers allow it.
    // Detach the opener BEFORE sending the child cross-site; only a same-origin signal returns.
    if(channel){
      try {
        const popup=win.open('','_blank','popup');
        if(popup){current.popup=popup;popup.opener=null;if(popup.opener!==null)throw Error('Unsafe opener');popup.document.title='Opening sign-in';popup.document.body.textContent='Opening the sign-in chooser…';}
      } catch {try{current.popup?.close();}catch{}current.popup=null;}
    }
    current.deadline=win.setTimeout(()=>void finish(current,'retry'),315000);
    if(current.popup){let closedAt=0;current.watch=win.setInterval(()=>{
      if(!current.popup.closed)return;
      if(!closedAt)closedAt=Date.now();else if(Date.now()-closedAt>1000)void finish(current,'retry');
    },250);}
    try {
      const {authorizationUrl}=await auth.startSharedLogin(attempt,current.abort.signal);
      if(flow!==current)return;
      const target=new URL(authorizationUrl);
      if(!['https:','http:'].includes(target.protocol)||target.username||target.password||target.hash)throw Error('Invalid chooser target');
      if(current.popup)current.popup.location.replace(target.href);else win.location.assign(target.href);
    } catch {void finish(current,'retry');}
  };
  return {
    update(state){
      if(!launcher&&(state.session??auth.config)?.sharedLogin===true&&win.self===win.top){
        launcher=doc.createElement('button');launcher.type='button';launcher.id='shared-login-open';launcher.setAttribute('aria-haspopup','dialog');launcher.setAttribute('aria-label','Shared login');launcher.title='Shared login';launcher.textContent='SSO';panel.append(launcher);
        launcher.addEventListener('click',()=>show(launcher));
      }
      paint(state);
    },
    async open(container,before){
      if(!body){
        body=doc.createElement('section');body.className='shared-login-body';
        const note=doc.createElement('p');note.textContent='Sign in to Hasterrad through the shared chooser, or return to flight as a guest.';
        widget=doc.createElement('radsigdor-login');body.append(note,widget);container.insertBefore(body,before);
        if('BroadcastChannel' in win){channel=new win.BroadcastChannel(channelName);channel.onmessage=({data})=>{
          if(flow&&data?.attempt===flow.attempt&&outcomes.includes(data?.outcome))void finish(flow,data.outcome);
        };}
        widget.addEventListener('radsigdor-login',choose);
        widget.addEventListener('radsigdor-logout',()=>{
          const state=widget.view?.state;if(state!=='authenticated'&&widget.view?.error!=='sign-out-unconfirmed'||auth.state.revoking)return;
          error=null;void auth.logout().then(()=>auth.refresh()).catch(()=>{});
        });
        widget.addEventListener('radsigdor-refresh',()=>{error=null;void auth.refresh();});
      }
      body.hidden=false;
      try{await import('./widget/widget.mjs');paint();}catch{body.firstElementChild.textContent='Shared login unavailable. Return to flight or try another sign-in method.';}
    },
    hide(){if(body)body.hidden=true;},
    focusEdge(last){
      const buttons=Array.from(widget?.shadowRoot?.querySelectorAll('button:not(:disabled):not([hidden])')??[]).filter(button=>!button.closest('[hidden]'));
      const edge=last?buttons.at(-1):buttons[0];edge?.focus();return !!edge;
    },
    firstFocused(){return widget?.shadowRoot?.activeElement===widget?.shadowRoot?.querySelector('button:not(:disabled):not([hidden])');},
    openAfterFallback(){if(fallback&&launcher&&!launcher.hidden)show(launcher);},
  };
}
