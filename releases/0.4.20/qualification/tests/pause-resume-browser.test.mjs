import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const binary = process.env.HASTERRAD_TEST_CHROMIUM;
const release = fileURLToPath(new URL('../../', import.meta.url));
const assets = process.env.HASTERRAD_PAUSE_STATIC_DIR || join(release, 'hasterrad-game/source/public');
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript',
  '.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};

async function withGuestBrowser(exercise) {
  const profile = mkdtempSync(join(release, '.pause-browser-'));
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (path === '/api/session' || path === '/api/leaderboard') {
      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify(path === '/api/session' ? {authenticated:false} : {mode:'classic',board:[]}));
    }
    try {
      const file = join(assets, path === '/' ? 'index.html' : path);
      const body = readFileSync(file);
      res.writeHead(200, {'Content-Type':types[extname(file)] ?? 'application/octet-stream'});
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  let browser, exited;
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const host = `127.0.0.1:${server.address().port}`;
    const origin = `http://${host}`;
    browser = spawn(binary, ['--headless=new','--disable-background-networking','--disable-component-update',
      '--disable-sync','--no-first-run','--no-default-browser-check','--remote-debugging-pipe',
      '--proxy-server=http://127.0.0.1:1',`--proxy-bypass-list=<-loopback>;${host}`,
      `--user-data-dir=${profile}`,'about:blank'], {stdio:['ignore','ignore','ignore','pipe','pipe']});
    exited = once(browser, 'close');
    let id = 0, buffer = '';
    const pending = new Map(), exceptions = [];
    browser.stdio[4].setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\0')) !== -1;) {
        const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        pending.get(message.id)?.(message);
        if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text);
      }
    });
    const command = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const seq = ++id;
      const timer = setTimeout(() => { pending.delete(seq); reject(Error(`CDP timeout: ${method}`)); }, 5000);
      pending.set(seq, reply => {
        clearTimeout(timer); pending.delete(seq);
        if (reply.error) reject(Error(`${method}: ${reply.error.message}`)); else resolve(reply.result);
      });
      browser.stdio[3].write(JSON.stringify({id:seq,method,params,sessionId}) + '\0');
    });
    const {targetId} = await command('Target.createTarget', {url:'about:blank'});
    const {sessionId} = await command('Target.attachToTarget', {targetId,flatten:true});
    const send = (method, params) => command(method, params, sessionId);
    const run = async expression => {
      const reply = await send('Runtime.evaluate', {expression,returnByValue:true,awaitPromise:true});
      assert.ok(!reply.exceptionDetails, reply.exceptionDetails?.exception?.description);
      return reply.result.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await exercise({origin,send,run,browser:(await command('Browser.getVersion')).product});
    assert.deepEqual(exceptions, [], 'uncaught browser exceptions');
  } finally {
    try { if (browser) { browser.kill(); await exited; } }
    finally { await new Promise(resolve => server.close(resolve)); rmSync(profile,{recursive:true,force:true}); }
  }
}

// Seed the untouched core and observe time, but never place objects, skip frames,
// change lives, or accelerate the presented run. Find a compact natural idle
// scenario using the exact arena dimensions the current route/device provides.
const seedAndObserve = `(() => {
  let api, live;
  Object.defineProperty(window, 'AsteroidsCore', { get: () => api, set(core) {
    const fixture = { ...core, createGame(...args) {
      const game = core.createGame(...args);
      live = game.state;
      return { ...game, start() {
        const probe = core.createGame();
        probe.state.width = live.width; probe.state.height = live.height;
        for (let seed = 1; seed <= 512; seed++) {
          probe.start(seed);
          let lastLife;
          for (let i = 0; i < 120 * 15 && probe.state.mode === 'playing'; i++) {
            probe.step(1/120);
            if (probe.state.lives === 1) lastLife ??= probe.state.time;
          }
          if (probe.state.mode === 'gameover' && probe.state.time - lastLife < 4.8) {
            window.pauseFixture = {seed, lastLife, death:probe.state.time};
            return game.start(seed);
          }
        }
        throw Error('No compact natural idle collision seed');
      }};
    }};
    api = fixture;
  }});
  window.pauseSnapshot = () => ({...window.AsteroidsDebug.snapshot(), time:live.time});
  window.pauseClicks = [];
  document.addEventListener('click', e => {
    const id = e.target.closest('button')?.id;
    if (id === 'start' || id === 'pause') pauseClicks.push({id, trusted:e.isTrusted, mode:live.mode});
  }, true);
})();`;

for (const [device, route, width, height] of [['desktop','/',1280,900], ['mobile','/asteroids.html',390,844]]) {
  for (const resume of ['pause','start']) {
    test(`${device} ${route}: ${resume === 'pause' ? 'header' : 'overlay'} Resume excludes paused wall time`,
      {skip:!binary,timeout:30000}, async t=>withGuestBrowser(async ({origin,send,run,browser})=>{
        const mobile = device === 'mobile';
        t.diagnostic(browser);
        await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:mobile?3:1,mobile});
        if (mobile) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
        await send('Page.addScriptToEvaluateOnNewDocument',{source:seedAndObserve});
        await send('Page.navigate',{url:origin+route});
        async function wait(expression, timeout=5000) {
          const deadline = Date.now()+timeout;
          do { if (await run(expression)) return; await delay(20); } while (Date.now()<deadline);
          assert.fail(`Browser state did not settle: ${expression}`);
        }
        async function activate(id) {
          const point = await run(`(() => {
            const button = document.getElementById(${JSON.stringify(id)});
            const box = button.getBoundingClientRect();
            const x = Math.round(box.left + box.width/2), y = Math.round(box.top + box.height/2);
            return {x,y,hit:button.contains(document.elementFromPoint(x,y)),disabled:button.disabled};
          })()`);
          assert.equal(point.hit && !point.disabled, true, `${id} must be a visible, enabled hit target: ${JSON.stringify(point)}`);
          const {x,y} = point;
          if (mobile) {
            await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
            await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
          } else {
            await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
            await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
          }
        }
        const snap = () => run('pauseSnapshot()');
        await wait(`window.AsteroidsDebug?.snapshot().mode === 'ready'`);
        await activate('start');
        await wait(`pauseSnapshot().mode === 'playing'`);
        const fixture = await run('pauseFixture');
        await wait(`pauseSnapshot().lives === 1`, 16000);
        await activate('pause');
        const paused = await snap();
        assert.equal(paused.mode, 'paused');
        assert.equal(paused.lives, 1);
        assert.ok(fixture.death-paused.time >= 2, 'fixture must leave time to react after Resume');
        const hold = Math.ceil(1000*(fixture.death-paused.time+0.7));
        await delay(hold);
        assert.deepEqual(await snap(), paused, 'ship, lives, and simulation time must freeze while paused');
        await activate(resume);
        const next = await run('new Promise(resolve => requestAnimationFrame(() => resolve(pauseSnapshot())))');
        t.diagnostic(JSON.stringify({fixture,hold,paused:{time:paused.time,lives:paused.lives},
          resumed:{mode:next.mode,time:next.time,lives:next.lives},focus:await run('document.activeElement.id')}));
        assert.deepEqual(await run('pauseClicks'), [
          {id:'start',trusted:true,mode:'ready'}, {id:'pause',trusted:true,mode:'playing'},
          {id:resume,trusted:true,mode:'paused'},
        ]);
        assert.equal(next.mode, 'playing', 'Resume must not apply the idle last-life collision from paused time');
        assert.equal(next.lives, paused.lives);
        assert.ok(next.time-paused.time < 0.2, 'Resume must not fast-forward simulation');
        assert.equal(await run('document.activeElement.id'), 'space');
        await wait(`pauseSnapshot().mode === 'gameover'`, 7000);
        assert.equal((await snap()).time, fixture.death, 'the same collision still happens at its natural active tick');
      }));
  }
}
