// 第一碼怎麼比：兩邊有共同第一碼時，另外的第一碼還算不算。
// 三台、一筆只有兩種內容的列（作廢／沒作廢），有的還在 1.7。真值是「看過哪些修改」，規則看不到。
// 遺失＝沒問就蓋掉（或丟下）一份和共同起點比有淨改動的內容；改了又改回起點的不算，和 Git 三方合併同義。
const rnd=(s)=>()=>{s=(s+0x6d2b79f5)>>>0;let t=Math.imul(s^(s>>>15),s|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296};
const isF=(k)=>k[0]==='~';
const join=(x,y)=>{const o={...x};for(const k in y)o[k]=Math.max(o[k]??0,y[k]);return o};
const own=(x,y)=>Object.keys(x).some(k=>isF(k)&&!(k in y));
const ignores={
  '改後':(a,b)=>Object.keys(a).some(k=>isF(k)&&k in b)&&!(own(a,b)&&own(b,a)),
  '現行':(a,b)=>Object.keys(a).some(k=>isF(k)&&k in b),
  '從不比第一碼':()=>true,
  '有共同作者就不比':(a,b)=>Object.keys(a).some(k=>k in b),
  '全部都比':()=>false,
  '回答不加一':(a,b)=>Object.keys(a).some(k=>isF(k)&&k in b)&&!(own(a,b)&&own(b,a)),
};
function order(file,here,rule){
  const ig=ignores[rule](file,here);
  const more=(x,y)=>Object.keys(x).some(k=>x[k]>(y[k]??0)&&!(ig&&isF(k)));
  const f=more(file,here),h=more(here,file);
  return f&&h?'ask':f?'take':h?'keep':'same';
}
const vvOf=(m)=>m.up?m.vv:{[`~${m.c}@${m.t}`]:1};
function run(seed,rule,steps=12){
  const r=rnd(seed),n=(k)=>Math.floor(r()*k);let clock=1,edit=0;
  const ms=[0,1,2].map(i=>({i,up:false,c:0,t:0,h:new Set()}));
  const up=(m)=>{if(!m.up){m.vv=vvOf(m);m.up=true}};
  if(n(2))up(ms[1]);if(n(2))up(ms[2]);
  let lost=0,asks=0,quiet=0;const said=[0];
  const net=(x,y)=>{let last=0;for(const e of x.h)if(y.h.has(e)&&e>last)last=e;return x.c!==said[last]&&[...x.h].some(e=>!y.h.has(e))};
  for(let s=0;s<steps;s++){
    const m=ms[n(3)],a=n(10);
    if(a<4){m.c=1-m.c;m.h.add(++edit);said[edit]=m.c;if(m.up)m.vv={...m.vv,[m.i]:(m.vv[m.i]??0)+1};else m.t=clock++;continue}
    if(a<5){up(m);continue}
    if(!m.up)continue;
    const o=ms[(m.i+1+n(2))%3],vv=vvOf(o);
    if(m.c===o.c){m.vv=join(m.vv,vv);for(const e of o.h)m.h.add(e);continue}
    const v=order(vv,m.vv,rule);
    if(v==='take'){if(net(m,o))lost++;else if([...m.h].some(e=>!o.h.has(e)))quiet++;m.c=o.c;m.vv=join(m.vv,vv);for(const e of o.h)m.h.add(e)}
    else if(v==='keep'||v==='same'){if(net(o,m))lost++;else if([...o.h].some(e=>!m.h.has(e)))quiet++}
    else{asks++;const c=n(2)?o.c:m.c;m.vv=join(m.vv,vv);if(rule!=='回答不加一')m.vv[m.i]=(m.vv[m.i]??0)+1;m.c=c;for(const e of o.h)m.h.add(e);m.h.add(++edit);said[edit]=c}
  }
  return{lost,asks,quiet};
}
const N=200000,sum=(rule)=>{let l=0,a=0,q=0;for(let s=1;s<=N;s++){const x=run(s,rule);l+=x.lost;a+=x.asks;q+=x.quiet}return{l,a,q}};
const good=sum('改後');
console.log(`隨機 ${N}`);console.log(`遺失 ${good.l}`);console.log(`問 ${good.a}；改了又改回、沒有淨改動而不問 ${good.q}`);
let ok=good.l===0;
for(const [k,label] of [['現行','基準'],['從不比第一碼','錯版'],['有共同作者就不比','錯版'],['回答不加一','錯版']]){const x=sum(k);console.log(`${label} ${k} ${x.l>0?"紅":"綠"}`);console.log(`  （遺失 ${x.l}、問 ${x.a}）`);if(!x.l)ok=false}
const all=sum('全部都比');console.log(`對照 全部都比：遺失 ${all.l}、問 ${all.a}`);
// 有一台會遮蔽文字時（它不留第一碼），回答完要停止再問：用主幹的模型跑，mB＝改後、mC＝全部都比。
const D=new URL('../m/docs/experiments/p4-core/',import.meta.url);
const again=async(f,to)=>{const M=await import(new URL(f,D));const c=new Proxy({},{get:(t,k)=>t[k]??0});let bad=0;for(let seed=1;seed<=to;seed++){const p=M.random(seed);const w=M.World.start(3,{old:['','','A','AB','ABC'][p(5)],upgraded:p(4)===0,apart:p(4)===0,forked:p(2)===0,redacts:p(4)===0,skew:[0,p(3)*40,0]});let k=0;try{while(k<M.LENGTH){const a=M.randomStep(p,w);if(!a)continue;k++;M.step(w,a,c)}for(const x of['local','file'])M.checkConverges(w,x)}catch(e){if(/do not settle/.test(e.message))bad++}}return bad};
const [b,c]=[await again('mB.mjs',1500),await again('mC.mjs',1500)];
console.log(`回答後一直再問，1500 段：改後 ${b}、全部都比 ${c}`);
if(b)ok=false;console.log(`錯版 全部都比 ${c?'紅':'綠'}`);
process.exit(ok?0:1);
