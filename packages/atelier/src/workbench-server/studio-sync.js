// Atelier Studio sync: the studio clone is the only writer. Each tick turns
// applied Journal transactions and new memory files into commits authored by
// the member, merges main, pushes one `studio` branch, keeps one PR open and
// merges it once the `verify` check on that exact head passes.
//
// Local git work runs under the Journal's own writer.lock, so a sync can never
// interleave with a transaction. Network work runs outside the lock.
import {open,readFile,readdir,rm,writeFile} from 'node:fs/promises';import path from 'node:path';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {parseEntry,MEMORY_DIR} from './project-memory.js';

const run=promisify(execFile);
export const studioAuthor=userId=>`${userId} <${userId}@studio.ivorg.invalid>`;
const PENDING=['PREPARED','APPLYING','RECOVERY_REQUIRED'];

export function createStudioSync({repoRoot,projectRoot,token,repo,branch='studio',base='main',check='verify',intervalMs=20000,fetchImpl=fetch,api='https://api.github.com',log=()=>{}}){
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo||''))throw Error('STUDIO_REPO');if(typeof token!=='string'||token.length<20)throw Error('STUDIO_TOKEN');
  const projectRel=path.relative(repoRoot,projectRoot).replaceAll('\\','/'),journalDir=path.join(projectRoot,'.companion/journal'),stateFile=path.join(projectRoot,'.companion/studio-sync.json');
  // The token is passed per command and never written to .git/config.
  const auth=['-c',`http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from('x-access-token:'+token).toString('base64')}`];
  const git=async(...args)=>(await run('git',args,{cwd:repoRoot,windowsHide:true,timeout:120000,maxBuffer:1<<24})).stdout.trim();
  const gitOk=async(...args)=>{try{await git(...args);return true;}catch{return false;}};
  const status={state:'idle',lastSync:null,lastError:null,pr:null,head:null,merged:[]};let timer=null,running=false;

  async function gh(method,route,body){const res=await fetchImpl(api+route,{method,headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28','user-agent':'atelier-studio',...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});const text=await res.text();let value=null;try{value=text?JSON.parse(text):null;}catch{value={message:text.slice(0,200)};}if(!res.ok)throw Object.assign(Error(`GITHUB_${res.status}: ${value?.message||''}`.trim()),{status:res.status});return value;}
  async function readState(){try{return JSON.parse(await readFile(stateFile,'utf8'));}catch{return {synced:[]};}}

  async function withWriterLock(fn){let handle;const file=path.join(journalDir,'writer.lock');try{handle=await open(file,'wx',0o600);}catch(e){if(e.code==='EEXIST'||e.code==='ENOENT')return {skipped:'WRITER_BUSY'};throw e;}
    try{await handle.writeFile(JSON.stringify({pid:process.pid,holder:'studio-sync'}));return await fn();}finally{await handle.close();await rm(file,{force:true});}}

  async function journal(){let names=[];try{names=(await readdir(journalDir)).filter(n=>n.endsWith('.json'));}catch{}const out=[];for(const n of names){try{out.push(JSON.parse(await readFile(path.join(journalDir,n),'utf8')));}catch{}}return out.sort((a,b)=>a.createdAt-b.createdAt);}

  // Local phase: commit member work and merge main. Returns false when blocked.
  async function local(){const entries=await journal();if(entries.some(e=>PENDING.includes(e.state)))return {skipped:'JOURNAL_PENDING'};
    const state=await readState(),fresh=entries.filter(e=>e.state==='COMMITTED'&&!state.synced.includes(e.id));
    const changed=(await git('-c','core.quotePath=false','status','--porcelain','-uall','--',projectRel)).split('\n').filter(Boolean).map(l=>l.slice(3).replace(/^"|"$/g,''));
    // Memory files: one commit each, authored by whoever the entry names.
    for(const file of changed.filter(f=>f.startsWith(projectRel+'/'+MEMORY_DIR+'/')&&f.endsWith('.md'))){let author;try{author=parseEntry(await readFile(path.join(repoRoot,file),'utf8'),file).author;}catch{continue;}
      await git('add','--',file);await git('commit','--only','-m',`memory: ${path.basename(file,'.md')}`,'--author',author,'--',file);}
    await git('add','-A','--',projectRel);
    if(!(await gitOk('diff','--cached','--quiet'))){const users=[...new Set(fresh.map(e=>e.actorUserId))],[first='atelier-studio',...rest]=users;
      const message=[`studio: ${fresh.length} change${fresh.length===1?'':'s'} by ${users.join(', ')||'atelier-studio'}`,'',...fresh.map(e=>`- journal ${e.id}${e.undoOf?' (undo)':''} by ${e.actorUserId}`),...(rest.length?['',...rest.map(u=>`Co-authored-by: ${studioAuthor(u)}`)]:[])].join('\n');
      await git('commit','-m',message,'--author',studioAuthor(first));}
    state.synced=[...state.synced,...fresh.map(e=>e.id)].slice(-2000);await writeFile(stateFile,JSON.stringify(state));
    await git(...auth,'fetch','--quiet','origin',base);
    if(!(await gitOk('merge-base','--is-ancestor','origin/'+base,'HEAD'))){if(!(await gitOk('merge','--no-edit','-m',`studio: merge ${base}`,'origin/'+base))){await gitOk('merge','--abort');throw Object.assign(Error('MAIN_CONFLICT: a change on '+base+' conflicts with studio edits; resolve in the studio clone'),{blocked:true});}}
    return {ok:true};}

  async function remote(){const head=await git('rev-parse','HEAD'),[owner]=repo.split('/');status.head=head;
    if(!(await gitOk('merge-base','--is-ancestor',head,'origin/'+base))){
      await git(...auth,'push','--quiet','origin',`HEAD:refs/heads/${branch}`);
      let [pr]=await gh('GET',`/repos/${repo}/pulls?state=open&head=${owner}:${branch}&base=${base}`);
      if(!pr)pr=await gh('POST',`/repos/${repo}/pulls`,{title:'Atelier Studio: member edits',head:branch,base,body:'Opened by Atelier Studio. Each commit is one member change applied through the Journal. Merged automatically when `'+check+'` passes on the exact head.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)'});
      status.pr={number:pr.number,url:pr.html_url};
      const runs=(await gh('GET',`/repos/${repo}/commits/${head}/check-runs?check_name=${encodeURIComponent(check)}`)).check_runs||[],latest=runs.sort((a,b)=>String(b.started_at).localeCompare(String(a.started_at)))[0];
      if(!latest||latest.status!=='completed')return {waiting:'CHECK_PENDING'};
      if(latest.conclusion!=='success')throw Object.assign(Error(`VERIFY_FAILED on ${head.slice(0,7)}: ${latest.html_url}`),{blocked:true});
      const merged=await gh('PUT',`/repos/${repo}/pulls/${pr.number}/merge`,{sha:head,merge_method:'merge'});status.merged=[{sha:merged.sha,pr:pr.number,at:new Date().toISOString()},...status.merged].slice(0,20);log(`[studio] merged PR #${pr.number} at ${head.slice(0,7)}`);return {merged:true};}
    return {upToDate:true};}

  async function tick(){if(running)return status;running=true;status.state='syncing';
    try{const l=await withWriterLock(local);if(l.skipped){status.state='waiting';status.lastError=null;return status;}const r=await remote();status.state=r.waiting?'waiting-for-check':'idle';status.lastError=null;status.lastSync=new Date().toISOString();}
    catch(error){status.state=error.blocked?'blocked':'error';status.lastError=String(error.message).replace(token,'[token]').slice(0,400);log('[studio] '+status.lastError);}
    finally{running=false;}return status;}
  return {tick,status:()=>structuredClone(status),start(){timer??=setInterval(()=>void tick(),intervalMs);void tick();},stop(){clearInterval(timer);timer=null;}};
}
