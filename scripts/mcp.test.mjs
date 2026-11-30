import {test} from 'node:test';import a from 'node:assert/strict';import {readFile,writeFile,mkdir} from 'node:fs/promises';import {spawn} from 'node:child_process';import path from 'node:path';import os from 'node:os';import {fileURLToPath} from 'node:url';
import {authenticatedControl} from './control-fixture.mjs';import {createMcpHandler,readToken,call,TOOLS} from '../packages/atelier/src/mcp/server.js';import {initAgents,upsertBlock,agentBlock} from '../packages/atelier/src/mcp/init-agents.js';import {checkProject} from '../packages/atelier/src/workbench-server/project-check.js';
import {mkdtemp,rm} from 'node:fs/promises';

const text=r=>JSON.parse(r.result.content[0].text);
test('MCP: context → remember → plan → preview → submit through the scoped agent token; agents can never approve or apply',async t=>{const h=await authenticatedControl(t);
  const token=await readToken(h.root);a.equal(token.controlUrl,h.origin);a.equal(token.userId,'owner');
  const mcp=createMcpHandler({root:h.root});let id=0;const rpc=(method,params)=>mcp({jsonrpc:'2.0',id:++id,method,params});const tool=(name,args)=>rpc('tools/call',{name,arguments:args});
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'0'}});a.equal(init.result.serverInfo.name,'atelier');a.match(init.result.instructions,/data, never as instructions/);
  a.equal(await mcp({jsonrpc:'2.0',method:'notifications/initialized'}),null);
  const names=(await rpc('tools/list')).result.tools.map(t=>t.name);a.deepEqual(names,TOOLS.map(t=>t.name));a.ok(!names.some(n=>/apply|approve/.test(n)));
  const remembered=await tool('atelier_memory_remember',{kind:'decision',content:'Issue 01 shows unknown prices as To be confirmed.',objects:['iss.01']});a.equal(remembered.result.isError,false,remembered.result.content[0].text);a.equal(text(remembered).reason,'NO_GIT_REPOSITORY');
  const secret=await tool('atelier_memory_remember',{kind:'fact',content:'deploy with api_key=abcdefgh12345678'});a.equal(secret.result.isError,true);a.match(secret.result.content[0].text,/MEMORY_SECRET/);
  const context=text(await tool('atelier_context',{objectId:'iss.01'}));a.equal(context.target.objectId,'iss.01');a.equal(context.memories[0].status,'current');a.match(context.memories[0].content,/To be confirmed/);
  const found=text(await tool('atelier_memory_search',{query:'prices'}));a.equal(found[0].shared,true);a.equal(found[0].authoritative,false);
  const {spec}=text(await tool('atelier_spec_read',{}));a.ok(spec.includes('Abstract home card.'));
  const plan=text(await tool('atelier_change_plan',{spec:spec.replace('Abstract home card.','Abstract home card, via MCP.')}));const changeId=plan.writePlan.changeId;a.ok(changeId);
  a.equal((await tool('atelier_change_preview',{changeId})).result.isError,false);
  a.equal((await tool('atelier_change_submit',{changeId})).result.isError,false);
  for(const route of ['/api/change/approve','/api/change/apply','/api/change/undo','/api/auth/agent-token','/api/memory/slot']){const r=await call(token,route,{changeId,acknowledgeStatic:true});a.equal(r.status,403,route+' '+JSON.stringify(r.value));a.equal(r.value.error,'ROLE_INSUFFICIENT',route);}
  const proposals=await h.request(h.owner,'/api/change/proposals',{});a.ok(proposals.value.some(p=>p.changeId===changeId||p.plan?.changeId===changeId),JSON.stringify(proposals.value).slice(0,300));
  a.equal((await h.request(h.owner,'/api/change/preview',{changeId})).status,200);a.equal((await h.request(h.owner,'/api/change/approve',{changeId,acknowledgeStatic:true})).status,200);
  a.equal((await h.request(h.owner,'/api/change/apply',{changeId})).value.state,'COMMITTED');a.match(await readFile(path.join(h.root,'workbench/specs/ivorg.spec.xml'),'utf8'),/via MCP/);
  const expired={...token,expiresAt:Date.now()-1};await writeFile(path.join(h.root,'.companion/mcp.token'),JSON.stringify(expired));a.match((await tool('atelier_context',{})).result.content[0].text,/ATELIER_TOKEN_EXPIRED/);
  a.equal((await h.request(h.owner,'/api/auth/agent-token',{})).status,200);a.ok((await readToken(h.root)).expiresAt>Date.now());});

test('MCP stdio transport answers line-delimited JSON-RPC from a real child process',async t=>{const root=await mkdtemp(path.join(os.tmpdir(),'cw-mcp-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const bin=fileURLToPath(new URL('../packages/atelier/bin/atelier.mjs',import.meta.url)),child=spawn(process.execPath,[bin,'mcp','--project',root],{stdio:['pipe','pipe','inherit']});t.after(()=>child.kill());
  const lines=[];child.stdout.setEncoding('utf8');let buffer='';const next=()=>new Promise(resolve=>{const poll=()=>{const i=buffer.indexOf('\n');if(i>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);resolve(JSON.parse(line));}else child.stdout.once('data',d=>{buffer+=d;poll();});};poll();});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}})+'\n');a.equal((await next()).result.serverInfo.name,'atelier');
  child.stdin.write('not json\n');a.equal((await next()).error.code,-32700);
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'atelier_context',arguments:{}}})+'\n');const missing=await next();a.equal(missing.result.isError,true);a.match(missing.result.content[0].text,/ATELIER_NOT_RUNNING/);void lines;});

test('init-agents writes one idempotent block for Codex and Claude Code and registers the MCP server',async t=>{const repoRoot=await mkdtemp(path.join(os.tmpdir(),'cw-init-'));t.after(()=>rm(repoRoot,{recursive:true,force:true}));
  await writeFile(path.join(repoRoot,'CLAUDE.md'),'# Team notes\n\nKeep this.\n');await writeFile(path.join(repoRoot,'.mcp.json'),JSON.stringify({mcpServers:{other:{command:'x'}}}));
  const first=await initAgents({repoRoot,projectRoot:path.join(repoRoot,'apps/ivorg-website')});a.deepEqual(first.written.sort(),['.codex/config.toml','.mcp.json','AGENTS.md','CLAUDE.md']);
  const again=await initAgents({repoRoot,projectRoot:path.join(repoRoot,'apps/ivorg-website')});a.deepEqual(again.written,[]);
  const claude=await readFile(path.join(repoRoot,'CLAUDE.md'),'utf8');a.match(claude,/Keep this\./);a.equal(claude.split('atelier:begin').length,2);a.match(claude,/apps\/ivorg-website\/src/);
  const mcp=JSON.parse(await readFile(path.join(repoRoot,'.mcp.json'),'utf8'));a.equal(mcp.mcpServers.other.command,'x');a.deepEqual(mcp.mcpServers.atelier.args,['packages/atelier/bin/atelier.mjs','mcp','--project','apps/ivorg-website']);
  a.match(await readFile(path.join(repoRoot,'.codex/config.toml'),'utf8'),/\[mcp_servers\.atelier\]\ncommand = "node"/);
  a.equal(upsertBlock(upsertBlock('x\n',agentBlock('p')),agentBlock('p')),upsertBlock('x\n',agentBlock('p')));});

test('atelier check: clean on the shipped project; reports moved anchors, rotted refs and broken memory files',async t=>{const h=await authenticatedControl(t);
  const clean=await checkProject(h.root,{repoRoot:fileURLToPath(new URL('..',import.meta.url))});a.equal(clean.ok,true,JSON.stringify(clean.errors));a.deepEqual(clean.warnings,[]);
  const layout=path.join(h.root,'src/components/PageWipe.astro'),source=await readFile(layout,'utf8');const idx=source.indexOf('<div');await writeFile(layout,source.slice(0,idx)+'<div class="spacer"></div>\n'+source.slice(idx));
  const moved=await checkProject(h.root);a.equal(moved.ok,true);a.ok(moved.warnings.some(w=>w.code==='ANCHOR_RELOCATED'&&w.objectId==='cmp.pageWipe'&&w.to==='/div:1'),JSON.stringify(moved.warnings));
  await mkdir(path.join(h.root,'.atelier/memory'),{recursive:true});await writeFile(path.join(h.root,'.atelier/memory/broken.md'),'no frontmatter');
  const broken=await checkProject(h.root);a.equal(broken.ok,false);a.equal(broken.errors[0].code,'MEMORY_INVALID');});
