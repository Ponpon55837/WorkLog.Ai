// synthetic: a row deleted while an incremental merge is half done, and a deletion when one segment is left
import { DatabaseSync } from "node:sqlite"; import { rmSync } from "node:fs";
const f="/dev/shm/mg/t.db",N=3000; rmSync(f,{force:true}); const d=new DatabaseSync(f);
d.exec("PRAGMA journal_mode=WAL;CREATE VIRTUAL TABLE t USING fts5(text,content='',contentless_delete=1,tokenize='trigram case_sensitive 1');CREATE VIRTUAL TABLE v USING fts5vocab(t,row)");
let s=7;const r=()=>(s=(s*1103515245+12345)&0x7fffffff)/0x7fffffff;const ins=d.prepare("INSERT INTO t(rowid,text) VALUES(?,?)");
const A="\u0391\u0392\u0393",B="\u0021\u0022\u0023",C="\u0401\u0402\u0403",D="\u0024\u0025\u0026";const mark={17:A,18:B,19:C,20:D};
for(let i=1;i<=N;){d.exec("BEGIN");for(let k=0;k<200&&i<=N;k++,i++){let x="";for(let j=0;j<1200;j++)x+=String.fromCharCode(0x4e00+Math.floor(r()**3*3000));ins.run(i,x+(mark[i]??""))}d.exec("COMMIT")}
const raw=(w)=>{let n=0;for(const r of d.prepare("SELECT block FROM t_data").iterate())if(Buffer.from(r.block).includes(w))n++;return n};
const segs=()=>d.prepare("SELECT count(DISTINCT segid) c FROM t_idx").get().c, tomb=()=>d.prepare("SELECT count(*) c FROM t_data WHERE id>(1<<53)").get().c;
const q=d.prepare("INSERT INTO t(t,rank) VALUES('merge',?)"),tc=d.prepare("SELECT total_changes() c");
const step=(n)=>{const c=tc.get().c;q.run(n);return tc.get().c-c};
// A term's first unit is what the block stores in full or after a shared prefix, so each mark is a unit no other text has.
const say=(m,x={})=>console.log(m,{a:raw(A),b:raw(B),c:raw(C),segs:segs(),tomb:tomb(),...x});
const run=()=>{let n=0;while(step(300)>=2)n++;return n};
say("start");d.exec("DELETE FROM t WHERE rowid=17");step(-300);step(300);step(300);step(300);step(300);step(300);step(300);
d.exec("DELETE FROM t WHERE rowid=18");say("18 deleted half way");let n=run();say("boolean mark: the round ends",{n});
step(-300);n=run();say("a new round",{n});
d.exec("DELETE FROM t WHERE rowid=19");step(-300);step(300);step(300);d.exec("DELETE FROM t WHERE rowid=20");step(-300);n=run();say("restarted half way",{n,d:raw(D)});
