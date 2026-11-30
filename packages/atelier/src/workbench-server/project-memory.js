// Shared project memory: one committed Markdown file per entry under
// .atelier/memory/. Entries are immutable; a correction is a new entry that
// supersedes the old id. Staleness is computed per binding at read time.
import {mkdir,readdir,readFile,writeFile} from 'node:fs/promises';import {existsSync} from 'node:fs';import path from 'node:path';import os from 'node:os';
import {randomBytes} from 'node:crypto';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {hash} from '../workbench-core/objects/spec.js';import {readCanonicalRegistry} from './canonical-registry.js';import {authorize,deny} from './auth.js';

const run=promisify(execFile);
export const MEMORY_DIR='.atelier/memory';
const KINDS=['decision','convention','fact','todo'];
const ID=/^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,40}-[a-z0-9]{6}$/;
const SECRETS=[
  /\bsk-[A-Za-z0-9_-]{16,}/,/\bgh[pousr]_[A-Za-z0-9]{20,}/,/\bgithub_pat_[A-Za-z0-9_]{20,}/,/\bAKIA[0-9A-Z]{16}\b/,/\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,/-----BEGIN [A-Z ]*PRIVATE KEY-----/,/\bBearer\s+[A-Za-z0-9._-]{16,}/i,
  /\b(?:password|passwd|secret|token|api[_-]?key)\b\s*[:=]\s*["']?[^\s"']{8,}/i
];

// Canonical projection of a Spec object: everything except provenance, which
// carries derived whole-Spec data.
export function objectHash(object){const {provenance,...rest}=object;return hash(JSON.stringify(rest));}
export function scanSecrets(text){return SECRETS.some(pattern=>pattern.test(text));}

function slug(content){return content.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40).replace(/-+$/,'')||'note';}
const q=value=>JSON.stringify(String(value));
function serialize(entry){
  const lines=['---',`id: ${entry.id}`,`author: ${q(entry.author)}`,`created: ${entry.created}`,`kind: ${entry.kind}`];
  lines.push(entry.binds.length?'binds:':'binds: []');for(const b of entry.binds)lines.push(b.object?`  - object: ${q(b.object)}`:`  - file: ${q(b.file)}`,`    hash: ${b.hash}`);
  lines.push(entry.supersedes.length?'supersedes:':'supersedes: []');for(const id of entry.supersedes)lines.push(`  - ${id}`);
  return lines.join('\n')+'\n---\n'+entry.content.trim()+'\n';
}
const scalar=v=>v.startsWith('"')?JSON.parse(v):v;
export function parseEntry(text,file){
  const normal=text.replace(/\r\n/g,'\n'),match=/^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normal);if(!match)throw Object.assign(Error('MEMORY_PARSE'),{code:'MEMORY_PARSE',file});
  const entry={binds:[],supersedes:[],content:match[2].trim()};let list=null;
  for(const line of match[1].split('\n')){let m;
    if((m=/^(\w+):\s*(.*)$/.exec(line))){list=null;const [,key,value]=m;if(key==='binds'||key==='supersedes'){if(value!=='[]')list=key;}else entry[key]=scalar(value);}
    else if(list==='binds'&&(m=/^  - (object|file):\s*(.+)$/.exec(line)))entry.binds.push({[m[1]]:scalar(m[2])});
    else if(list==='binds'&&(m=/^    hash:\s*([a-f0-9]{64})$/.exec(line))&&entry.binds.length)entry.binds.at(-1).hash=m[1];
    else if(list==='supersedes'&&(m=/^  - (\S+)$/.exec(line)))entry.supersedes.push(m[1]);
    else if(line.trim())throw Object.assign(Error('MEMORY_PARSE'),{code:'MEMORY_PARSE',file});}
  if(!ID.test(entry.id||'')||!KINDS.includes(entry.kind)||entry.binds.some(b=>!b.hash))throw Object.assign(Error('MEMORY_PARSE'),{code:'MEMORY_PARSE',file});
  return entry;
}

function safeFile(root,file){if(typeof file!=='string'||file.length>240||path.isAbsolute(file)||file.split(/[\\/]/).some(p=>p==='..'||p==='')||/^\.(?:companion|git)(?:\/|$)/.test(file))deny('MEMORY_BIND_PATH',400);return path.join(root,file);}
async function fileHash(root,file){try{return hash(await readFile(safeFile(root,file)));}catch(e){if(e.code==='ENOENT')return null;throw e;}}

async function git(cwd,...args){return (await run('git',args,{cwd,windowsHide:true,timeout:15000})).stdout.trim();}
// Commit exactly one new file. Never pushes; never sweeps in other staged or
// unstaged work. Any refusal leaves the file in place and reports why.
async function commitOnly(root,file,message){
  try{await git(root,'rev-parse','--show-toplevel');}catch{return {committed:false,reason:'NO_GIT_REPOSITORY'};}
  for(const marker of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply']){const p=await git(root,'rev-parse','--git-path',marker);if(existsSync(path.resolve(root,p)))return {committed:false,reason:'GIT_OPERATION_IN_PROGRESS'};}
  try{await git(root,'add','--',file);await git(root,'commit','--only','-m',message,'--',file);return {committed:true,commit:await git(root,'rev-parse','HEAD')};}
  catch(error){return {committed:false,reason:'GIT_COMMIT_FAILED',detail:String(error.stderr||error.message).trim().slice(0,400)};}
}
async function gitAuthor(root){try{const name=await git(root,'config','user.name'),email=await git(root,'config','user.email');return email?`${name} <${email}>`:name;}catch{return '';}}

export function createProjectMemory({root,autoCommit=true,authorFor=null}){
  const dir=path.join(root,MEMORY_DIR);
  async function graph(){return (await readCanonicalRegistry(root)).registry.graph;}
  async function list(){let names;try{names=(await readdir(dir)).filter(n=>n.endsWith('.md')).sort();}catch(e){if(e.code==='ENOENT')return {entries:[],invalid:[]};throw e;}
    const entries=[],invalid=[];for(const name of names){try{const entry=parseEntry(await readFile(path.join(dir,name),'utf8'),name);if(entry.id+'.md'!==name)throw Object.assign(Error('MEMORY_PARSE'),{code:'MEMORY_ID_FILENAME'});entries.push({...entry,file:MEMORY_DIR+'/'+name});}catch(error){invalid.push({file:MEMORY_DIR+'/'+name,code:error.code||'MEMORY_PARSE'});}}
    return {entries,invalid};}
  // Status per binding: current | stale | orphaned. Entry status is the worst
  // binding; no bindings means unbound (shown, but labelled unverified).
  async function evaluate(){const g=await graph(),byId=new Map(g.objects.map(o=>[o.objectId,o])),{entries,invalid}=await list(),fileCache=new Map();
    for(const entry of entries){for(const b of entry.binds){let now;if(b.object){const o=byId.get(b.object);now=o?objectHash(o):null;}else{if(!fileCache.has(b.file))fileCache.set(b.file,await fileHash(root,b.file));now=fileCache.get(b.file);}b.status=now===null?'orphaned':now===b.hash?'current':'stale';}
      entry.status=!entry.binds.length?'unbound':entry.binds.some(b=>b.status==='orphaned')?'orphaned':entry.binds.some(b=>b.status==='stale')?'stale':'current';}
    const ids=new Set(entries.map(e=>e.id)),successors=new Map();
    for(const entry of entries)for(const old of entry.supersedes){if(!successors.has(old))successors.set(old,[]);successors.get(old).push(entry.id);}
    for(const entry of entries){const by=successors.get(entry.id)||[];entry.supersededBy=by;const conflicts=entry.supersedes.filter(old=>successors.get(old).length>1);if(conflicts.length)entry.conflictingSuccessors=conflicts;entry.danglingSupersedes=entry.supersedes.filter(old=>!ids.has(old));}
    return {entries,invalid};}
  const rank={current:0,unbound:1,stale:2,orphaned:3};
  const visible=(entries,includeSuperseded)=>entries.filter(e=>includeSuperseded||!e.supersededBy.length);
  async function search(actor,query,{includeSuperseded=false,limit=50}={}){authorize(actor,{projectId:actor.projectId,action:'memory.read'});if(typeof query!=='string'||!query.trim()||query.length>256)deny('MEMORY_QUERY',400);
    const terms=query.toLowerCase().split(/\s+/).filter(Boolean),{entries}=await evaluate();
    return visible(entries,includeSuperseded).map(e=>{const hay=(e.content+' '+e.binds.map(b=>b.object||b.file).join(' ')).toLowerCase();return {e,score:terms.filter(t=>hay.includes(t)).length};}).filter(x=>x.score>0)
      .sort((a,b)=>rank[a.e.status]-rank[b.e.status]||b.score-a.score||b.e.created.localeCompare(a.e.created)).slice(0,limit).map(x=>present(x.e));}
  // Context: decisions and conventions always, plus anything bound to the target.
  async function relevant({objectId,limit=12}={}){const {entries}=await evaluate(),live=visible(entries,false);
    const bound=live.filter(e=>objectId&&e.binds.some(b=>b.object===objectId)),core=live.filter(e=>['decision','convention'].includes(e.kind)&&!bound.includes(e));
    return [...bound,...core.sort((a,b)=>rank[a.status]-rank[b.status]||b.created.localeCompare(a.created))].slice(0,limit).map(present);}
  async function remember(actor,{kind='fact',content,binds={},supersedes=[]}){authorize(actor,{projectId:actor.projectId,action:'memory.write',scope:'project'});
    if(!KINDS.includes(kind)||typeof content!=='string'||!content.trim()||Buffer.byteLength(content)>8192)deny('MEMORY_SCHEMA',400);
    const objects=binds.objects??[],files=binds.files??[];if(!Array.isArray(objects)||!Array.isArray(files)||objects.length+files.length>16||!Array.isArray(supersedes)||supersedes.length>8||supersedes.some(id=>!ID.test(id)))deny('MEMORY_SCHEMA',400);
    if(scanSecrets(content))deny('MEMORY_SECRET',400);
    const text=content.replaceAll(os.homedir(),'[HOME]').replaceAll(os.homedir().replaceAll('\\','/'),'[HOME]');
    const g=await graph(),out=[];for(const id of objects){const o=g.objects.find(x=>x.objectId===id);if(!o)deny('MEMORY_BIND_TARGET',400);out.push({object:id,hash:objectHash(o)});}
    for(const file of files){const h=await fileHash(root,file);if(!h)deny('MEMORY_BIND_TARGET',400);out.push({file,hash:h});}
    const created=new Date().toISOString(),id=`${created.slice(0,10)}-${slug(text)}-${randomBytes(4).toString('hex').slice(0,6)}`,author=authorFor?authorFor(actor):(await gitAuthor(root))||actor.userId;
    const entry={id,author,created,kind,binds:out,supersedes:[...new Set(supersedes)],content:text},rel=MEMORY_DIR+'/'+id+'.md';
    await mkdir(dir,{recursive:true});await writeFile(path.join(root,rel),serialize(entry),{flag:'wx'});
    const commit=autoCommit?await commitOnly(root,rel,`memory: ${id}`):{committed:false,reason:'AUTO_COMMIT_DISABLED'};
    return {id,file:rel,...commit};}
  return {list,evaluate,search,relevant,remember};
}
export function present(e){return {id:e.id,kind:e.kind,author:e.author,created:e.created,status:e.status,content:e.content,binds:e.binds.map(b=>({...(b.object?{object:b.object}:{file:b.file}),status:b.status})),supersedes:e.supersedes,...(e.supersededBy?.length?{supersededBy:e.supersededBy}:{}),...(e.conflictingSuccessors?{conflictingSuccessors:e.conflictingSuccessors}:{}),scope:'project',shared:true,authoritative:false};}
