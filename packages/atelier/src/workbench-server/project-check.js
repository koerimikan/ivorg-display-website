// `atelier check`: drift that git cannot see. Errors block (exit 1); warnings
// are reported with the object id so a human can re-anchor or fix the ref.
import {readFile} from 'node:fs/promises';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {readCanonicalRegistry} from './canonical-registry.js';import {resolveAnchor} from '../workbench-core/objects/anchors.js';import {createProjectMemory} from './project-memory.js';

const engineRoot=fileURLToPath(new URL('../../',import.meta.url));
async function lines(file){try{return (await readFile(file,'utf8')).split('\n').length;}catch(e){if(e.code==='ENOENT')return null;throw e;}}

export async function checkProject(root,{repoRoot=path.resolve(root,'../..')}={}){
  const errors=[],warnings=[],info={};const {registry}=await readCanonicalRegistry(root);
  let relocated=0;
  for(const entry of registry.anchors){let source;try{source=await readFile(path.join(root,entry.anchor.file),'utf8');}catch{errors.push({code:'ANCHOR_FILE_MISSING',objectId:entry.objectId,file:entry.anchor.file});continue;}
    const result=resolveAnchor(entry.anchor,source);
    if(result.state!=='bound')errors.push({code:'ANCHOR_'+result.state.toUpperCase(),objectId:entry.objectId,file:entry.anchor.file,path:entry.anchor.path});
    else if(result.relocated){relocated++;warnings.push({code:'ANCHOR_RELOCATED',objectId:entry.objectId,file:entry.anchor.file,from:entry.anchor.path,to:result.anchor.path,fix:'Re-anchored automatically by the next Journal change to this file.'});}}
  const refs=new Map();for(const o of registry.graph.objects)for(const ref of [o.fields?.sourceRef,o.fields?.implSource,o.provenance?.sourceRef])if(ref)refs.set(o.objectId+'|'+ref,{objectId:o.objectId,ref});
  let checked=0;
  for(const {objectId,ref} of refs.values()){const m=/^([\w./-]+\.[\w]+):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/.exec(ref);if(!m){if(ref!=='design-only')warnings.push({code:'SOURCEREF_FORMAT',objectId,ref});continue;}checked++;
    let count=null;for(const base of [root,repoRoot,engineRoot]){count=await lines(path.join(base,m[1]));if(count!==null)break;}
    const spans=m[2].split(',').map(s=>s.split('-').map(Number)).map(([start,end=start])=>[start,end]);
    if(count===null)warnings.push({code:'SOURCEREF_FILE_MISSING',objectId,ref});else if(spans.some(([start,end])=>start<1||end<start||end>count))warnings.push({code:'SOURCEREF_OUT_OF_RANGE',objectId,ref,lines:count});}
  const {entries,invalid}=await createProjectMemory({root,autoCommit:false}).evaluate();
  for(const bad of invalid)errors.push({code:'MEMORY_INVALID',file:bad.file,reason:bad.code});
  for(const e of entries.filter(e=>e.conflictingSuccessors))warnings.push({code:'MEMORY_CONFLICTING_SUCCESSORS',id:e.id,supersedes:e.conflictingSuccessors});
  const counts={};for(const e of entries.filter(e=>!e.supersededBy.length))counts[e.status]=(counts[e.status]||0)+1;
  Object.assign(info,{anchors:registry.anchors.length,relocatedAnchors:relocated,sourceRefsChecked:checked,memory:{entries:entries.length,...counts}});
  return {ok:!errors.length,errors,warnings,info};
}
