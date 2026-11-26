import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {prepareDirectory,sharedFixture} from './shared-login-fixture.mjs';

const binary=process.env.HASTERRAD_TEST_CHROMIUM, playwright=process.env.HASTERRAD_TEST_PLAYWRIGHT;
async function withFixture(t, {enabled=true, mobile=false}={}) {
  const root=prepareDirectory();let fixture,browser;
  t.after(async()=>{try{await browser?.close();}finally{try{await fixture?.close();}finally{rmSync(root,{recursive:true,force:true});}}});
  fixture=await sharedFixture({root,enabled});
  const {chromium,devices}=await import(playwright);
  browser=await chromium.launchPersistentContext(join(root,'browser'),{
    ...(mobile?devices['iPhone 13 Mini']:{}),executablePath:binary,headless:true,
    proxy:{server:'http://127.0.0.1:1',bypass:`<-loopback>,${new URL(fixture.origin).host},${new URL(fixture.issuer).host}`},
    env:{...process.env,TMPDIR:root},args:['--disable-background-networking','--disable-component-update','--disable-sync'],
  });
  return {fixture,page:browser.pages()[0],browser};
}
const enabled={skip:!(binary&&playwright),timeout:45_000};
const hit=async locator=>assert.equal(await locator.evaluate(el=>{
  const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
  return r.width>=40&&r.height>=40&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth&&el.contains(el.getRootNode().elementFromPoint(x,y));
}),true,'control has an unobstructed touch target before scrolling');

test('real game: opt-out leaves legacy controls, guest and no shared route',enabled,async t=>{
  const {fixture,page}=await withFixture(t,{enabled:false});
  await page.goto(fixture.origin);
  assert.equal(await page.locator('#shared-login-open').count(),0);
  assert.equal(await page.locator('#urbit-login,#remilianet-login,#wallet-login').count(),3);
  await page.getByRole('button',{name:'Start flight'}).click();
  assert.equal(await page.evaluate(()=>fetch('/api/shared-login/start',{method:'POST'}).then(r=>r.status)),404);
});

test('real game: iPhone mini cancel, expired approval and same-document retry, account A/B private history and guest',enabled,async t=>{
  const {fixture,page,browser}=await withFixture(t,{mobile:true});
  await page.goto(fixture.origin+'/asteroids.html');
  await page.evaluate(()=>window.testSameDocument=true);
  const launcher=page.getByRole('button',{name:'Shared login'});
  await launcher.waitFor();await hit(launcher);await launcher.tap();
  const widget=page.locator('radsigdor-login');
  const view=()=>widget.evaluate(el=>el.view);
  const chooser=widget.getByRole('button',{name:'Choose sign-in method'});
  async function begin(){await chooser.waitFor();await hit(chooser);const [popup]=await Promise.all([browser.waitForEvent('page'),chooser.tap()]);await popup.getByRole('heading',{name:/Synthetic issuer/}).waitFor();return popup;}
  async function resolve(button){const popup=await begin();await popup.getByRole('button',{name:button}).tap();await chooser.or(widget.getByRole('button',{name:'Sign out',exact:true})).waitFor();}
  async function session(){return page.evaluate(()=>fetch('/api/session').then(r=>r.json()));}
  async function history(csrf){return page.evaluate(async csrf=>{const res=await fetch('/api/me/score-history',{headers:csrf?{'X-CSRF-Token':csrf}:{}});return {status:res.status,body:await res.json()};},csrf);}
  const witness=()=>page.evaluate(()=>window.testSameDocument);
  await resolve('Cancel sign-in');
  assert.equal(await witness(),true);
  assert.equal(fixture.receipt.authorizations,1);
  assert.deepEqual(fixture.receipt.callbacks.map(({error,code})=>({error,code})),[{error:'access_denied',code:false}]);
  assert.match(fixture.receipt.callbacks[0].state,/^[a-f0-9]{32}\.[a-f0-9]{64}$/);
  assert.equal(fixture.receipt.callbacks[0].state,fixture.receipt.states[0]);
  assert.equal(fixture.receipt.tokenRequests,0);
  assert.equal((await session()).authenticated,false);
  assert.equal((await history()).status,401);
  assert.equal(fixture.app.store.get('SELECT count(*) AS n FROM sessions WHERE user IS NOT NULL').n,0);
  await resolve(/Simulate delayed approval/);
  assert.equal((await view()).error,'sign-in-failed');
  assert.equal(fixture.receipt.tokenRequests,0);
  assert.equal(await witness(),true);
  await resolve('Approve synthetic account A');
  const a=await session();assert.equal(a.authenticated,true);assert.equal(a.user.provider,'radsigdor');
  assert.deepEqual((await view()).account,{provider:null,displayName:'Shared login account'});
  assert.ok(!JSON.stringify(a).includes('issuer-synthetic-subject-A'));
  fixture.seed(a.user,731);
  const renew=page.getByRole('button',{name:'Return to flight'});
  await hit(renew);await renew.tap();
  await page.evaluate(()=>dispatchEvent(new Event('focus')));
  await page.locator('#personal-history tbody').getByText('731',{exact:true}).waitFor();
  assert.deepEqual((await history(a.csrf)).body.scores.map(row=>row.score),[731]);
  await hit(launcher);await launcher.tap();
  const logout=widget.getByRole('button',{name:'Sign out',exact:true});
  await hit(logout);await logout.tap();await chooser.waitFor();
  assert.equal((await history(a.csrf)).status,401);
  assert.equal(await page.locator('#personal-history tbody tr').count(),0);
  await resolve('Approve synthetic account B');
  const b=await session();assert.equal(b.authenticated,true);assert.notEqual(a.user.id,b.user.id);
  assert.equal(a.user.displayName,b.user.displayName,'labels are not identity');
  assert.equal((await history(a.csrf)).status,403);
  assert.deepEqual((await history(b.csrf)).body.scores,[]);
  fixture.seed(b.user,409);
  await renew.tap();await page.evaluate(()=>dispatchEvent(new Event('focus')));
  await page.locator('#personal-history tbody').getByText('409',{exact:true}).waitFor();
  assert.equal(await page.locator('#personal-history tbody').getByText('731',{exact:true}).count(),0);
  await launcher.tap();await logout.tap();await chooser.waitFor();
  await resolve('Approve synthetic account A');
  const aAgain=await session();assert.equal(aAgain.user.id,a.user.id);
  assert.deepEqual((await history(aAgain.csrf)).body.scores.map(row=>row.score),[731]);
  await logout.tap();await chooser.waitFor();await renew.tap();
  const start=page.getByRole('button',{name:'Start flight'});await hit(start);await start.tap();
  await page.waitForFunction(()=>document.getElementById('overlay').hidden);
  assert.equal((await session()).authenticated,false);
  assert.equal(await witness(),true);
  assert.equal(fixture.receipt.authorizations,5);assert.equal(fixture.receipt.tokenRequests,3);
});

test('real game: keyboard control and popup-blocked same-tab return',enabled,async t=>{
  const {fixture,page}=await withFixture(t);
  await page.addInitScript(()=>{window.open=()=>null;});
  await page.goto(fixture.origin);
  const launcher=page.getByRole('button',{name:'Shared login'});
  await launcher.focus();await page.keyboard.press('Enter');
  const chooser=page.locator('radsigdor-login').getByRole('button',{name:'Choose sign-in method'});
  await chooser.waitFor();await page.keyboard.press('Tab');
  assert.equal(await chooser.evaluate(el=>el===el.getRootNode().activeElement),true);
  await page.keyboard.press('Escape');
  assert.equal(await launcher.evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('Enter');await chooser.click();
  await page.getByRole('button',{name:'Cancel sign-in'}).click();
  await chooser.waitFor();
  assert.equal(new URL(page.url()).origin,fixture.origin);
  assert.equal(fixture.receipt.tokenRequests,0);
});

for(const lifecycle of ['focus','visibilitychange','pageshow']) {
  test(`real game: ${lifecycle} supersedes a held authenticated bootstrap after another tab logs out`,enabled,async t=>{
    const {fixture,page,browser}=await withFixture(t);
    await page.goto(fixture.origin);
    await page.getByRole('button',{name:'Shared login'}).click();
    const widget=page.locator('radsigdor-login'),chooser=widget.getByRole('button',{name:'Choose sign-in method'}),logout=widget.getByRole('button',{name:'Sign out',exact:true});
    const [popup]=await Promise.all([browser.waitForEvent('page'),chooser.click()]);
    await popup.getByRole('button',{name:'Approve synthetic account A'}).click();await logout.waitFor();
    const target=await browser.newPage();
    await target.addInitScript(()=>{
      const channel=window.BroadcastChannel, add=EventTarget.prototype.addEventListener;
      window.BroadcastChannel=class extends channel {
        constructor(name){super(name);if(name==='hasterrad-auth-invalidation')this.close();}
      };
      EventTarget.prototype.addEventListener=function(type,callback,options){
        if(['focus','visibilitychange','pageshow'].includes(type)&&(this===window||this===document)){
          return add.call(this,type,event=>{if(!event.isTrusted)callback.call(this,event);},options);
        }
        return add.call(this,type,callback,options);
      };
    });
    let release,deliver,store;
    const held=new Promise(resolve=>{release=resolve;}), captured=new Promise((resolve,reject)=>{store={resolve,reject};});
    const delivered=new Promise(resolve=>{deliver=resolve;});
    let requests=0;
    await target.route('**/api/session',async route=>{
      if(++requests!==1){await route.continue();return;}
      try {
        const cookie=(await route.request().allHeaders()).cookie;
        const response=await fetch(fixture.origin+'/api/session',{headers:{cookie},signal:AbortSignal.timeout(3500)});
        const json=await response.json();store.resolve(json.authenticated);
        await held;await route.fulfill({status:response.status,json});
      } catch(error) {store.reject(error);}finally{deliver();}
    });
    try {
      await target.goto(fixture.origin);assert.equal(await captured,true);
      await logout.click();await chooser.waitFor();
      await target.evaluate(type=>type==='visibilitychange'?document.dispatchEvent(new Event(type)):window.dispatchEvent(type==='pageshow'?new PageTransitionEvent(type,{persisted:true}):new Event(type)),lifecycle);
      await target.waitForFunction(()=>document.getElementById('account-status').textContent==='Guest');
    } finally {release();}
    await delivered;
    assert.ok(requests>=2,'fresh read happened before release');
    assert.equal(await target.locator('#account-status').textContent(),'Guest');
    assert.equal(await target.locator('#personal-history tbody tr').count(),0);
  });
}
