// Atelier Studio: the hosted, multi-member Atelier for the IVORG site.
//
//   node scripts/studio.mjs setup <studio-clone-dir>   one-time: clone + studio branch + npm ci
//   node scripts/studio.mjs                            run from inside the studio clone
//
// Config and secrets live in %USERPROFILE%\.atelier-studio\ (never in a repo):
//   config.json   {"repo":"owner/name","controlOrigin":"https://studio.ivorg.net","previewOrigin":"https://studio-preview.ivorg.net"}
//   github-token  fine-grained token for that repo: Contents + Pull requests read/write
// DEEPSEEK_API_KEY is read from this process's environment only.
import {fileURLToPath} from 'node:url';import {readFile,mkdir,writeFile} from 'node:fs/promises';import {execFileSync} from 'node:child_process';import os from 'node:os';import path from 'node:path';import net from 'node:net';

const repoRoot=fileURLToPath(new URL('../',import.meta.url)),root=path.join(repoRoot,'apps/ivorg-website'),home=path.join(os.homedir(),'.atelier-studio');
const git=(...args)=>execFileSync('git',args,{cwd:repoRoot,encoding:'utf8',windowsHide:true}).trim();

async function config(){let raw;try{raw=JSON.parse(await readFile(path.join(home,'config.json'),'utf8'));}catch{throw Error(`STUDIO_CONFIG: create ${path.join(home,'config.json')} (see docs/ATELIER_STUDIO.md)`);}
  const token=(process.env.ATELIER_STUDIO_GITHUB_TOKEN||await readFile(path.join(home,'github-token'),'utf8').catch(()=>'')).trim();if(!token)throw Error(`STUDIO_TOKEN: put a fine-grained GitHub token in ${path.join(home,'github-token')}`);
  return {...raw,token,agentPerHour:raw.agentPerHour??40};}

if(process.argv[2]==='setup'){const target=path.resolve(process.argv[3]||'');if(!process.argv[3])throw Error('Usage: node scripts/studio.mjs setup <studio-clone-dir>');
  const remote=git('remote','get-url','origin');execFileSync('git',['clone','--quiet',remote,target],{stdio:'inherit'});
  const inClone=(...args)=>execFileSync(args[0],args.slice(1),{cwd:target,stdio:'inherit',shell:process.platform==='win32'&&args[0]==='npm'});
  inClone('git','checkout','-q','-B','studio','origin/main');inClone('git','config','user.name','Atelier Studio');inClone('git','config','user.email','studio@studio.ivorg.invalid');inClone('npm','ci','--no-audit','--no-fund');
  await mkdir(home,{recursive:true});console.log(`STUDIO CLONE READY ${target}\nNext: fill ${home}\\config.json and github-token, then run "node scripts/studio.mjs" inside the clone.`);process.exit(0);}

const {createControlServer}=await import('@atelier/workbench/server');
const {createStudioSync,studioAuthor}=await import('@atelier/workbench/server/studio-sync.js');
const {studioOrigins,studioOriginsPlugin}=await import('@atelier/workbench/server/studio-origins.js');
const cfg=await config(),origins=studioOrigins(cfg);
if(git('rev-parse','--abbrev-ref','HEAD')!=='studio')throw Error('STUDIO_BRANCH: run Studio from a clone made by "node scripts/studio.mjs setup", on branch studio');
if(git('status','--porcelain','--untracked-files=no'))console.warn('[studio] warning: the studio clone has uncommitted tracked changes; they will be synced as member work');
for(const port of [4321,4323]){await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',e=>reject(Error(e.code==='EADDRINUSE'?`Port ${port} is in use; stop npm run dev / dev:workbench first`:e.message)));probe.listen(port,'127.0.0.1',()=>probe.close(resolve));});}
if(!process.env.DEEPSEEK_API_KEY)console.warn('[studio] DEEPSEEK_API_KEY is not set: members can edit, but the agent will fail');

process.env.COMPANION_P1='1';
const previewHost=new URL(origins.previewOrigin).host;
let sync=null;
const control=await createControlServer({root,enableWrites:true,studio:{...origins,authorFor:actor=>studioAuthor(actor.userId),agentPerHour:cfg.agentPerHour,status:()=>sync?.status()||{state:'starting'}}});
const {dev}=await import('astro');
const preview=await dev({root,server:{host:'127.0.0.1',port:4321},vite:{plugins:[studioOriginsPlugin(origins)],server:{strictPort:true,allowedHosts:[previewHost],hmr:{protocol:'wss',host:previewHost,clientPort:443}}}});
sync=createStudioSync({repoRoot,projectRoot:root,token:cfg.token,repo:cfg.repo,log:message=>console.log(message)});sync.start();
await writeFile(path.join(root,'.companion/studio-runtime.json'),JSON.stringify({pid:process.pid,...origins,startedAt:new Date().toISOString()},null,2));
console.log(`STUDIO READY members: ${origins.controlOrigin}  (local control 127.0.0.1:4323, preview 127.0.0.1:4321, repo ${cfg.repo}, branch studio)`);
const stop=async()=>{sync.stop();await Promise.allSettled([preview.stop(),control.stop()]);process.exit(0);};
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void stop());
