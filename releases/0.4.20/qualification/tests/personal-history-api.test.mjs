import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {historyFixture} from './personal-history-fixture.mjs';

const require=createRequire(import.meta.url);
const core=require('../../hasterrad-game/source/api/public/assets/asteroids-core.js');

test('history binds to the current cookie and returns only that account’s newest verified finishes', async t => {
  const {origin,root,a,b,c,owner,other,seed,cookie,signIn} = await historyFixture(t);
  const request = (session, token = session?.row.csrf, query = '') => fetch(`${origin}/api/me/score-history${query}`, {
    headers: {...(session ? {cookie:cookie(session)} : {}), ...(token ? {'X-CSRF-Token':token} : {})},
  });
  const created = 1700000000;
  for (let i = 0; i < 11; i++) seed(owner, `a-${String(i).padStart(2,'0')}`, i, created + i);
  seed(owner, 'tie', 20, created + 2);
  seed(owner, 'legacy', 500, created + 20, 'legacy');
  seed(owner, 'unfinished', 500, created + 21, 'unfinished');
  seed(other, 'b-01', 99, created + 23);
  const response = await request(a);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const {scores} = await response.json();
  assert.deepEqual(scores.map(row => row.score), [10,9,8,7,6,5,4,3,20,2]);
  assert.deepEqual(scores[0], {score:10, level:2, finishedAt:(created + 10)*1000});
  assert.deepEqual(scores.slice(-2).map(row=>row.finishedAt), [(created+2)*1000,(created+2)*1000]);
  assert.equal((await request(a,a.row.csrf,'?cursor=ignored')).status,400);
  assert.deepEqual((await (await request(b)).json()).scores.map(row => row.score), [99]);
  assert.deepEqual(await (await request(c)).json(), {scores:[]});
  assert.equal((await request()).status, 401);
  assert.equal((await request(b,a.row.csrf)).status, 403);
  assert.equal((await request(a,'')).status, 403);
  assert.equal((await request(a,a.row.csrf,'?user=other')).status, 400);
  const logout = await fetch(`${origin}/auth/logout`, {method:'POST', body:'{}', headers:{
    cookie:cookie(a), origin, 'content-type':'application/json', 'X-CSRF-Token':a.row.csrf,
  }});
  assert.equal(logout.status, 200);
  assert.equal((await request(a)).status, 401);
  const next = signIn(owner);
  assert.deepEqual((await (await request(next)).json()).scores, scores);
  const db = new DatabaseSync(join(root,'scores.sqlite'),{readOnly:true});
  try {
    const older = db.prepare("SELECT run_id FROM scores WHERE run_id IN ('a-00', 'a-01') ORDER BY run_id").all();
    assert.deepEqual(older.map(row=>row.run_id), ['a-00','a-01'], 'the display cap must not delete older finishes');
  } finally { db.close(); }
  const board = await (await fetch(`${origin}/api/leaderboard`)).json();
  assert.deepEqual(board.board.map(row => [row.name,row.score]), [['Synthetic B',99],['Synthetic A',20]]);
});

test('a real replay-verified finish is the newest history entry for its owner only', async t => {
  let now=Date.now();
  const {origin,a,b,owner,seed,cookie}=await historyFixture(t,{appOptions:{clock:()=>now}});
  seed(owner,'higher-score',1280,now/1000-60);
  const request=(session,path,body)=>fetch(origin+path,{method:body?'POST':'GET',headers:{
    cookie:cookie(session),'X-CSRF-Token':session.row.csrf,...(body?{origin,'Content-Type':'application/json'}:{}),
  },...(body?{body:JSON.stringify(body)}:{})});
  const width=780,height=620;
  const start=await request(a,'/api/runs/start',{version:'hasterrad-3',mode:'classic',width,height});
  assert.equal(start.status,201);
  const {seed:runSeed,run_id}=await start.json();
  const game=core.createGame();game.state.width=width;game.state.height=height;game.start(runSeed);
  const idle=core.decodeInput([0,-1,0]);
  let ticks=0;
  while(game.state.mode==='playing'&&ticks<36000){game.step(1/120,idle);ticks++;}
  assert.equal(game.state.mode,'gameover');
  const proof={ticks,frames:[[0,0,-1,0,width,height]],score:game.state.score,wave:game.state.wave,
    duration_ms:Math.round(game.state.time*1000)};
  now+=proof.duration_ms+2000;
  const finish=await request(a,`/api/runs/${run_id}/finish`,proof);
  assert.equal(finish.status,200);
  assert.equal((await finish.json()).verified,true);
  const history=await request(a,'/api/me/score-history');
  assert.equal(history.status,200);
  assert.deepEqual((await history.json()).scores.map(({score,level})=>[score,level]),[[proof.score,proof.wave],[1280,2]]);
  const other=await request(b,'/api/me/score-history');
  assert.equal(other.status,200);
  assert.deepEqual(await other.json(),{scores:[]});
});
