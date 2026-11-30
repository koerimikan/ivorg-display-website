import {test} from 'node:test';import a from 'node:assert/strict';import http from 'node:http';import {mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises';import {spawnSync} from 'node:child_process';import os from 'node:os';import path from 'node:path';
import {projectFixture} from './project-fixture.mjs';import {createControlServer} from '../packages/atelier/src/workbench-server/server.js';
import {createStudioSync,studioAuthor} from '../packages/atelier/src/workbench-server/studio-sync.js';import {withStudioOrigins,studioOrigins} from '../packages/atelier/src/workbench-server/studio-origins.js';

const origins={controlOrigin:'https://studio.example.test',previewOrigin:'https://studio-preview.example.test'};
function raw(port,{method='GET',route,host,origin,cookie,csrf,body}){const data=body===undefined?undefined:JSON.stringify(body);return new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port,method,path:route,agent:false,headers:{host,...(origin?{origin}:{}),...(cookie?{cookie}:{}),...(csrf?{'x-companion-token':csrf}:{}),...(data?{'content-type':'application/json','content-length':Buffer.byteLength(data)}:{})}},res=>{let s='';res.setEncoding('utf8');res.on('data',c=>s+=c);res.on('end',()=>{let value;try{value=JSON.parse(s);}catch{value=s;}resolve({status:res.statusCode,headers:res.headers,value});});});req.on('error',reject);req.end(data);});}

test('studio origins: strict https pair and an exact two-literal rewrite of the Bridge',async()=>{a.throws(()=>studioOrigins({controlOrigin:'http://x.test',previewOrigin:'https://y.test'}),/STUDIO_ORIGINS/);a.throws(()=>studioOrigins({controlOrigin:'https://x.test/a',previewOrigin:'https://y.test'}),/STUDIO_ORIGINS/);
  const bridge=await readFile(new URL('../packages/atelier/src/workbench-core/bridge.js',import.meta.url),'utf8'),out=withStudioOrigins(bridge,origins);
  a.match(out,/CONTROL_ORIGIN = "https:\/\/studio\.example\.test";/);a.match(out,/PREVIEW_ORIGIN = "https:\/\/studio-preview\.example\.test";/);a.equal(out.replace(/"https:\/\/studio(-preview)?\.example\.test"/g,'X').length,bridge.replace(/'http:\/\/127\.0\.0\.1:432[13]'/g,'X').length);
  a.throws(()=>withStudioOrigins('export const X=1;',origins),/STUDIO_BRIDGE_CONSTANTS_MOVED/);});

test('studio control server: public Host/Origin accepted over loopback, Secure cookie, CodeAct off, member-authored memory left for sync',async t=>{const cleanup=[],root=await projectFixture({after:fn=>cleanup.push(fn)});
  const control=await createControlServer({root,port:0,enableWrites:true,studio:{...origins,authorFor:actor=>studioAuthor(actor.userId),agentPerHour:0}});t.after(async()=>{await control.stop();for(const fn of cleanup.reverse())await fn();});const port=control.server.address().port,host='studio.example.test',origin=origins.controlOrigin;
  a.equal((await raw(port,{route:'/src/workbench-core/bridge.js',host:'evil.example.test'})).value.error,'LOOPBACK_HOST');
  const bridge=await raw(port,{route:'/src/workbench-core/bridge.js',host});a.match(bridge.value,/CONTROL_ORIGIN = "https:\/\/studio\.example\.test"/);a.match(bridge.headers['content-security-policy'],/frame-src http:\/\/127\.0\.0\.1:4321 https:\/\/studio-preview\.example\.test;/);
  a.match((await raw(port,{route:'/',host})).value,/data-preview-origin="https:\/\/studio-preview\.example\.test"/);
  const password=/password=(.+)/.exec(await readFile(path.join(root,'.companion/auth/bootstrap-owner.txt'),'utf8'))[1];
  a.equal((await raw(port,{method:'POST',route:'/api/auth/login',host,origin:'http://127.0.0.1:'+port,body:{userId:'owner',password}})).value.error,'ORIGIN');
  const login=await raw(port,{method:'POST',route:'/api/auth/login',host,origin,body:{userId:'owner',password}});a.equal(login.status,200,JSON.stringify(login.value));a.match(login.headers['set-cookie'][0],/; Secure$/);
  const s={cookie:login.headers['set-cookie'][0].split(';')[0],csrf:login.value.csrfToken};
  const health=await raw(port,{route:'/api/health',host,...s});a.equal(health.value.origin,origin);a.equal(health.value.previewOrigin,origins.previewOrigin);a.equal(health.value.studio,true);
  a.equal((await raw(port,{method:'POST',route:'/api/memory/codeact',host,origin,...s,body:{}})).value.error,'CODEACT_DISABLED_IN_STUDIO');
  const remembered=await raw(port,{method:'POST',route:'/api/memory/remember',host,origin,...s,body:{scope:'project',kind:'decision',content:'Studio members sign their own edits.'}});a.equal(remembered.status,200,JSON.stringify(remembered.value));a.equal(remembered.value.reason,'AUTO_COMMIT_DISABLED');
  a.match(await readFile(path.join(root,remembered.value.file),'utf8'),/author: "owner <owner@studio\.ivorg\.invalid>"/);
  a.equal((await raw(port,{route:'/api/studio/status',host})).status,401);a.equal((await raw(port,{route:'/api/studio/status',host,...s})).status,200);
  const quota=await raw(port,{method:'POST',route:'/api/change/agent',host,origin,...s,body:{capability:'explain',intent:'x'}});a.equal(quota.status,429);a.equal(quota.value.error,'AGENT_QUOTA');
  a.equal((await raw(port,{route:'/api/health',host:'127.0.0.1:'+port,...s})).value.origin,'http://127.0.0.1:'+port,'local loopback access keeps working');});

// --- sync worker against a local bare "GitHub" plus a stub REST API ---
function g(cwd,...args){const r=spawnSync('git',['-c','core.autocrlf=false',...args],{cwd,encoding:'utf8',windowsHide:true});if(r.status!==0)throw Error(args.join(' ')+': '+r.stderr);return r.stdout.trim();}
async function world(t){const dir=await mkdtemp(path.join(os.tmpdir(),'cw-studio-'));t.after(()=>rm(dir,{recursive:true,force:true}));const bare=path.join(dir,'origin.git'),seed=path.join(dir,'seed'),studio=path.join(dir,'studio'),helper=path.join(dir,'helper');
  g(dir,'init','-q','--bare','-b','main',bare);await mkdir(path.join(seed,'apps/site'),{recursive:true});g(seed,'init','-q','-b','main');for(const c of [seed])g(c,'config','user.name','Seed'),g(c,'config','user.email','seed@x.invalid');
  await writeFile(path.join(seed,'.gitignore'),'.companion/\n');await writeFile(path.join(seed,'apps/site/a.txt'),'one\ntwo\nthree\n');g(seed,'add','-A');g(seed,'commit','-qm','base');g(seed,'remote','add','origin',bare);g(seed,'push','-q','origin','main');
  g(dir,'clone','-q',bare,studio);g(studio,'checkout','-q','-B','studio','origin/main');g(studio,'config','core.autocrlf','false');g(studio,'config','user.name','Atelier Studio');g(studio,'config','user.email','studio@x.invalid');
  g(dir,'clone','-q',bare,helper);g(helper,'config','user.name','Owner');g(helper,'config','user.email','owner@x.invalid');
  await mkdir(path.join(studio,'apps/site/.companion/journal'),{recursive:true});
  const calls=[],checks={conclusion:null};let pr=null;
  const fetchImpl=async(url,init)=>{const route=url.replace('https://api.github.example',''),method=init.method;calls.push({method,route,auth:init.headers.authorization});const ok=v=>({ok:true,status:200,text:async()=>JSON.stringify(v)});
    if(method==='GET'&&route.startsWith('/repos/club/site/pulls'))return ok(pr?[pr]:[]);
    if(method==='POST'&&route==='/repos/club/site/pulls'){pr={number:7,html_url:'https://github.example/club/site/pull/7'};return ok(pr);}
    if(method==='GET'&&route.includes('/check-runs'))return ok({check_runs:checks.conclusion===null?[{status:'in_progress',started_at:'1'}]:[{status:'completed',conclusion:checks.conclusion,started_at:'1',html_url:'https://ci.example/run'}]});
    if(method==='PUT'&&route==='/repos/club/site/pulls/7/merge'){const sha=JSON.parse(init.body).sha;g(helper,'fetch','-q','origin');g(helper,'checkout','-q','main');g(helper,'reset','-q','--hard','origin/main');g(helper,'merge','-q','--no-ff','-m','Merge pull request #7',sha);g(helper,'push','-q','origin','main');pr=null;return ok({sha:g(helper,'rev-parse','HEAD'),merged:true});}
    return {ok:false,status:404,text:async()=>'{"message":"no route"}'};};
  const token='ghp_'+'t'.repeat(36);const sync=createStudioSync({repoRoot:studio,projectRoot:path.join(studio,'apps/site'),token,repo:'club/site',api:'https://api.github.example',fetchImpl});
  return {studio,helper,bare,sync,calls,checks,token,journal:(id,user,extra={})=>writeFile(path.join(studio,'apps/site/.companion/journal',id+'.json'),JSON.stringify({id,state:'COMMITTED',createdAt:Date.now(),actorUserId:user,files:[],...extra}))};}

test('studio sync: member-authored commits → one PR → merged only on a green check for that exact head → fast-forward back',async t=>{const w=await world(t);
  await writeFile(path.join(w.studio,'apps/site/a.txt'),'one\nTWO by alice\nthree\n');await w.journal('tx-1','alice');
  await mkdir(path.join(w.studio,'apps/site/.atelier/memory'),{recursive:true});await writeFile(path.join(w.studio,'apps/site/.atelier/memory/2026-11-29-note-abc123.md'),'---\nid: 2026-11-29-note-abc123\nauthor: "bob <bob@studio.ivorg.invalid>"\ncreated: 2026-11-29T00:00:00Z\nkind: fact\nbinds: []\nsupersedes: []\n---\nNote.\n');
  let s=await w.sync.tick();a.equal(s.state,'waiting-for-check',s.lastError);a.equal(s.pr.number,7);
  a.deepEqual(g(w.studio,'log','--format=%an|%s','origin/main..HEAD').split('\n'),['alice|studio: 1 change by alice','bob|memory: 2026-11-29-note-abc123']);
  a.equal(g(w.bare,'rev-parse','refs/heads/studio'),s.head);a.ok(w.calls.every(c=>c.auth==='Bearer '+w.token));a.ok(!g(w.studio,'config','--list').includes(w.token),'token never persisted in git config');
  s=await w.sync.tick();a.equal(s.state,'waiting-for-check');a.ok(!w.calls.some(c=>c.method==='PUT'),'no merge while the check is pending');
  w.checks.conclusion='success';s=await w.sync.tick();a.equal(s.state,'idle',s.lastError);a.equal(s.merged.length,1);a.equal(w.calls.filter(c=>c.method==='PUT').length,1);
  a.match(g(w.bare,'show','main:apps/site/a.txt'),/TWO by alice/);
  s=await w.sync.tick();a.equal(s.state,'idle');a.equal(g(w.studio,'rev-parse','HEAD'),g(w.bare,'rev-parse','main'),'studio fast-forwarded to the merged main');a.equal(w.calls.filter(c=>c.method==='POST').length,1);
  a.equal(g(w.studio,'status','--porcelain'),'');});

test('studio sync: waits for the Journal lock and pending transactions, blocks on main conflicts and failed checks without losing work',async t=>{const w=await world(t);const journalDir=path.join(w.studio,'apps/site/.companion/journal');
  await writeFile(path.join(journalDir,'writer.lock'),JSON.stringify({pid:process.pid}));await writeFile(path.join(w.studio,'apps/site/a.txt'),'one\nstudio edit\nthree\n');await w.journal('tx-1','alice');
  a.equal((await w.sync.tick()).state,'waiting');a.equal(g(w.studio,'log','--oneline','origin/main..HEAD'),'','nothing committed while a transaction holds the writer lock');await rm(path.join(journalDir,'writer.lock'));
  await w.journal('tx-2','carol',{state:'APPLYING'});a.equal((await w.sync.tick()).state,'waiting');await w.journal('tx-2','carol');
  g(w.helper,'checkout','-q','main');await writeFile(path.join(w.helper,'apps/site/a.txt'),'one\nowner edit on main\nthree\n');g(w.helper,'commit','-qam','owner');g(w.helper,'push','-q','origin','main');
  let s=await w.sync.tick();a.equal(s.state,'blocked');a.match(s.lastError,/MAIN_CONFLICT/);a.ok(!s.lastError.includes(w.token));
  a.equal(g(w.studio,'status','--porcelain'),'','merge aborted cleanly');a.match(await readFile(path.join(w.studio,'apps/site/a.txt'),'utf8'),/studio edit/);
  a.match(g(w.studio,'log','-1','--format=%an|%b'),/alice\|- journal tx-1 by alice\n- journal tx-2 by carol\n\nCo-authored-by: carol <carol@studio\.ivorg\.invalid>/);
  g(w.studio,'merge','-q','origin/main','-X','ours','-m','resolve');w.checks.conclusion='failure';
  s=await w.sync.tick();a.equal(s.state,'blocked');a.match(s.lastError,/VERIFY_FAILED/);a.ok(!w.calls.some(c=>c.method==='PUT'),'a red head is never merged');});
