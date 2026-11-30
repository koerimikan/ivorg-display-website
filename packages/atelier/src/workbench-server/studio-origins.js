// The Bridge pins both window origins as constants. In Studio the browser sees
// the public tunnel hostnames, so both servers rewrite exactly these two
// literals when they serve bridge.js. Nothing else is configurable from a page.
const CONTROL = "export const CONTROL_ORIGIN = 'http://127.0.0.1:4323';", PREVIEW = "export const PREVIEW_ORIGIN = 'http://127.0.0.1:4321';";
const ORIGIN = /^https:\/\/[a-z0-9.-]+$/;
export function studioOrigins({controlOrigin,previewOrigin}){if(!ORIGIN.test(controlOrigin||'')||!ORIGIN.test(previewOrigin||'')||controlOrigin===previewOrigin)throw Error('STUDIO_ORIGINS: expected two distinct https:// origins without a path');return {controlOrigin,previewOrigin};}
export function withStudioOrigins(code,{controlOrigin,previewOrigin}){if(!code.includes(CONTROL)||!code.includes(PREVIEW))throw Error('STUDIO_BRIDGE_CONSTANTS_MOVED');return code.replace(CONTROL,`export const CONTROL_ORIGIN = ${JSON.stringify(controlOrigin)};`).replace(PREVIEW,`export const PREVIEW_ORIGIN = ${JSON.stringify(previewOrigin)};`);}
// Vite plugin for the preview server: same rewrite on the module it serves.
export function studioOriginsPlugin(origins){return {name:'atelier:studio-origins',enforce:'pre',transform(code,id){if(/[\\/]workbench-core[\\/]bridge\.js(?:\?|$)/.test(id))return {code:withStudioOrigins(code,origins),map:null};}};}
