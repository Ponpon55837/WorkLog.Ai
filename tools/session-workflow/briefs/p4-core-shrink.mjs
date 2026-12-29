import * as M from './mm.mjs';
const cfg=(pick)=>({old:["","","A","AB","ABC"][pick(5)],upgraded:pick(4)===0,apart:pick(4)===0,forked:pick(2)===0,redacts:pick(4)===0,skew:[0,pick(3)*40,0]});
const cnt=()=>new Proxy({},{get:(t,k)=>t[k]??0});
const mkcount=()=>{const c={};return new Proxy(function(){}, {apply:()=>{},get:(t,k)=>k in c?c[k]:0,set:(t,k,v)=>{c[k]=v;return true}})};
function run(c,path,full){const w=M.World.start(3,c);try{for(const s of path)M.step(w,s,mkcount());if(full){M.checkRests(w);for(const x of['local','file'])M.checkConverges(w,x)}}catch(e){return e}return null}
for(const seed of process.argv.slice(2).map(Number)){const pick=M.random(seed);const c=cfg(pick);const w=M.World.start(3,c);let path=[],err=null;
try{while(path.length<M.LENGTH){const n=M.randomStep(pick,w);if(!n)continue;path.push(n);M.step(w,n,mkcount())}M.checkRests(w);for(const x of['local','file'])M.checkConverges(w,x)}catch(e){err=e}
if(!err){console.log(seed,'no error');continue}
const kind=String(err.message).split(/[:(,]/)[0].slice(0,60);const bad=(c,p)=>{const e=run(c,p,true);return e&&String(e.message).startsWith(kind.slice(0,25))?e:null};
let ch=true;while(ch){ch=false;for(let n=8;n>=1;n--)for(let i=0;i+n<=path.length;i++){const p=[...path.slice(0,i),...path.slice(i+n)];if(bad(c,p)){path=p;ch=true;i--}}
for(const k of['upgraded','apart','forked','redacts']){if(c[k]){const d={...c,[k]:false};if(bad(d,path)){Object.assign(c,d);ch=true}}}if(c.skew[1]){const d={...c,skew:[0,0,0]};if(bad(d,path)){c.skew=d.skew;ch=true}}}
console.log('SEED',seed,JSON.stringify(c),'\n ',path.join(' | '),'\n ',String((bad(c,path)??err).message).slice(0,500))}
