import {test} from 'node:test';import a from 'node:assert/strict';import {readFile,writeFile,readdir} from 'node:fs/promises';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {projectFixture} from './project-fixture.mjs';import {specService} from '../packages/atelier/src/workbench-server/spec-service.js';import {createJournal} from '../packages/atelier/src/workbench-server/journal.js';
import {createProjectMemory,parseEntry,scanSecrets,MEMORY_DIR} from '../packages/atelier/src/workbench-server/project-memory.js';

const actor=userId=>({authenticated:true,userId,projectId:'ivorg',role:'owner',sessionId:'s.'+userId,expiresAt:Date.now()+60000,reauthenticatedAt:Date.now()});
function git(root,...args){const run=spawnSync('git',['-c','core.autocrlf=false',...args],{cwd:root,encoding:'utf8',windowsHide:true});return {code:run.status,out:(run.stdout||'')+(run.stderr||'')};}
function ok(root,...args){const r=git(root,...args);a.equal(r.code,0,r.out);return r.out;}
async function applySpecEdit(root,from,to){const service=specService(root),current=await service.read();a.ok(current.spec.includes(from),from);const result=await service.plan(current.spec.replace(from,to));const journal=createJournal({root,secret:'test'});await journal.transact(result.writePlan,journal.approve(result.writePlan,{userId:'test',role:'owner'}),{userId:'test',role:'owner'});}
async function repo(t){const root=await projectFixture(t);await writeFile(path.join(root,'.gitignore'),'.companion/\nnode_modules\n');ok(root,'init','-q','-b','main');ok(root,'config','user.name','Member A');ok(root,'config','user.email','a@example.invalid');ok(root,'add','-A');ok(root,'commit','-qm','base');return root;}

test('remember validates, rejects secrets, writes one immutable file and commits only that file',async t=>{const root=await repo(t),memory=createProjectMemory({root});
  a.equal(scanSecrets('key is sk-abcdefghijklmnopqrstuv'),true);a.equal(scanSecrets('api_key = hunter2hunter2'),true);a.equal(scanSecrets('Issue 01 uses real club writing.'),false);
  await a.rejects(memory.remember(actor('a'),{kind:'decision',content:'token: ghp_abcdefghijklmnopqrstuvwxyz0123'}),/MEMORY_SECRET/);
  await a.rejects(memory.remember(actor('a'),{kind:'decision',content:'x',binds:{objects:['no.such.object']}}),/MEMORY_BIND_TARGET/);
  await a.rejects(memory.remember(actor('a'),{kind:'decision',content:'x',binds:{files:['../outside.txt']}}),/MEMORY_BIND_PATH/);
  await a.rejects(memory.remember({...actor('v'),role:'viewer'},{kind:'fact',content:'x'}),/ROLE_INSUFFICIENT/);
  await writeFile(path.join(root,'src/pages/index.astro'),(await readFile(path.join(root,'src/pages/index.astro'),'utf8'))+'\n');ok(root,'add','src/pages/index.astro');
  await writeFile(path.join(root,'workbench/notes.txt'),'unrelated work');
  const result=await memory.remember(actor('a'),{kind:'decision',content:'Home card copy stays abstract.',binds:{objects:['cmp.baseCard'],files:['src/lib/data.js']}});
  a.equal(result.committed,true,JSON.stringify(result));a.match(result.id,/^\d{4}-\d{2}-\d{2}-home-card-copy-stays-abstract-[a-z0-9]{6}$/);
  a.deepEqual(ok(root,'show','--name-only','--format=%an|%s','HEAD').trim().split('\n'),['Member A|memory: '+result.id,'',result.file]);
  const status=ok(root,'status','--porcelain');a.match(status,/^M  src\/pages\/index\.astro$/m);a.match(status,/^\?\? workbench\/notes\.txt$/m);
  const entry=parseEntry(await readFile(path.join(root,result.file),'utf8'),result.file);a.equal(entry.author,'Member A <a@example.invalid>');a.equal(entry.binds.length,2);
  const [shown]=await memory.search(actor('b'),'abstract');a.equal(shown.status,'current');a.equal(shown.authoritative,false);
  ok(root,'reset','-q');const mid=await writeFile(path.join(root,'.git/MERGE_HEAD'),ok(root,'rev-parse','HEAD'));void mid;
  const blocked=await memory.remember(actor('a'),{kind:'fact',content:'Written during a merge.'});a.equal(blocked.committed,false);a.equal(blocked.reason,'GIT_OPERATION_IN_PROGRESS');
  a.ok((await readdir(path.join(root,MEMORY_DIR))).includes(blocked.id+'.md'));});

test('§1 scenario: two members edit and remember in parallel, merge with zero conflicts, staleness is per binding',async t=>{const root=await repo(t),memory=createProjectMemory({root});
  const old=await memory.remember(actor('a'),{kind:'convention',content:'Base card description is the typography contract.',binds:{objects:['cmp.baseCard']}});a.equal(old.committed,true);
  ok(root,'checkout','-qb','member-a');await applySpecEdit(root,'Abstract home card.','Abstract home card, edited by A.');ok(root,'commit','-qam','a: edit card');
  const decisionA=await memory.remember(actor('a'),{kind:'decision',content:'Newsletter cards use the edited abstract copy from now on.',binds:{objects:['cmp.baseCard']}});a.equal(decisionA.committed,true);
  ok(root,'checkout','-q','main');ok(root,'checkout','-qb','member-b');ok(root,'config','user.name','Member B');ok(root,'config','user.email','b@example.invalid');
  await applySpecEdit(root,'Shared navigation rendered','Shared navigation (edited by B) rendered');ok(root,'commit','-qam','b: edit nav');
  const decisionB=await memory.remember(actor('b'),{kind:'decision',content:'Navigation keeps three entries.',binds:{objects:['cmp.nav']}});a.equal(decisionB.committed,true);
  const merge=git(root,'merge','-q','--no-edit','member-a');a.equal(merge.code,0,merge.out);a.equal(ok(root,'diff','--name-only','--diff-filter=U').trim(),'');
  const all=await memory.search(actor('b'),'card');const byId=Object.fromEntries(all.map(e=>[e.id,e]));
  a.equal(byId[decisionA.id].status,'current');a.equal(byId[decisionA.id].author,'Member A <a@example.invalid>');
  a.equal(byId[old.id].status,'stale');a.deepEqual(byId[old.id].binds,[{object:'cmp.baseCard',status:'stale'}]);
  a.equal(all[0].id,decisionA.id,'current entries rank before stale ones');
  const relevant=await memory.relevant({objectId:'cmp.nav'});a.equal(relevant[0].id,decisionB.id);a.ok(relevant.some(e=>e.id===decisionA.id));
  const fix=await memory.remember(actor('b'),{kind:'convention',content:'Base card description (edited) is the typography contract.',binds:{objects:['cmp.baseCard']},supersedes:[old.id]});
  a.ok(!(await memory.search(actor('b'),'typography')).some(e=>e.id===old.id));a.ok((await memory.search(actor('b'),'typography',{includeSuperseded:true})).some(e=>e.id===old.id&&e.supersededBy[0]===fix.id));
  await memory.remember(actor('a'),{kind:'convention',content:'Parallel typography correction.',supersedes:[old.id]});
  a.ok((await memory.search(actor('b'),'typography')).filter(e=>e.conflictingSuccessors).length===2);
  await applySpecEdit(root,'Shared navigation (edited by B) rendered','Shared navigation rendered');
  a.equal((await memory.relevant({objectId:'cmp.nav'}))[0].status,'stale');});
