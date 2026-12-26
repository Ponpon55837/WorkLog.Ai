// synthetic: can the purge of a deleted row's terms run in short transactions instead of one 'optimize'?
import { DatabaseSync } from "node:sqlite"; import { rmSync, statSync } from "node:fs";
const f="/dev/shm/mg/t.db"; const N=+process.argv[2]||8000;
const base=()=>{rmSync(f,{force:true});rmSync(f+"-wal",{force:true});const d=new DatabaseSync(f);d.exec("PRAGMA journal_mode=WAL;PRAGMA secure_delete=ON;CREATE VIRTUAL TABLE t USING fts5(text,content='',contentless_delete=1,tokenize='trigram case_sensitive 1');CREATE VIRTUAL TABLE v USING fts5vocab(t,instance)");
 let s=7;const r=()=>(s=(s*1103515245+12345)&0x7fffffff)/0x7fffffff;const ins=d.prepare("INSERT INTO t(rowid,text) VALUES(?,?)");
 for(let i=1;i<=N;){d.exec("BEGIN");for(let k=0;k<200&&i<=N;k++,i++){let x="";for(let j=0;j<1200;j++)x+=String.fromCharCode(0x4e00+Math.floor(r()**3*3000));ins.run(i,i===17?x+"zqxjvkw":x)}d.exec("COMMIT")}return d};
const left=(d)=>{let n=0;for(const r of d.prepare("SELECT block FROM t_data").iterate())if(Buffer.from(r.block).includes("zqx")||Buffer.from(r.block).includes("qxj")||Buffer.from(r.block).includes("jvk"))n++;return n};
for(const mode of ["optimize","merge","secure"]){const d=base();const segs=()=>d.prepare("SELECT count(DISTINCT segid) c FROM t_idx").get().c;
 if(mode==="secure"){try{d.exec("INSERT INTO t(t,rank) VALUES('secure-delete',1)")}catch(e){console.log("secure refused",e.message)}}
 const b=left(d),s0=segs();let t=performance.now();d.exec("DELETE FROM t WHERE rowid=17");const del=performance.now()-t;let max=0,n=0,tot=0;
 if(mode==="optimize"){t=performance.now();d.exec("INSERT INTO t(t) VALUES('optimize')");max=tot=performance.now()-t;n=1}
 if(mode==="merge"){let first=true;const q=d.prepare("INSERT INTO t(t,rank) VALUES('merge',?)");const tc=d.prepare("SELECT total_changes() c");for(;;){const c=tc.get().c;t=performance.now();q.run(first?-500:500);const e=performance.now()-t;first=false;n++;tot+=e;max=Math.max(max,e);if(tc.get().c-c<2||n>5000)break}}
 console.log(mode,"N",N,"MB",(statSync(f).size/1e6).toFixed(0),"segs",s0,"->",segs(),"delete",del.toFixed(1),"slices",n,"max",max.toFixed(0),"total",tot.toFixed(0),"blocks with term",b,"->",left(d));d.close()}
