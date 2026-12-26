const { chromium } = require('playwright');
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1440,height:900}});
const f='file://'+process.argv[2];
for(const h of ['home','log','know','pages','pending','graph','report','manage']){
 await p.goto('about:blank');await p.goto(f+'#'+h);await p.waitForTimeout(500);
 const r=await p.evaluate(()=>{const o=[];const seen=new Set();
  for(const e of document.querySelectorAll('body *')){const own=[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).join('');
   const c=getComputedStyle(e),q=e.getBoundingClientRect();if(!q.width||!q.height||q.y>900||q.x<70)continue;
   const tag=e.tagName;if(!own&&!['BUTTON','SELECT','INPUT'].includes(tag))continue;
   o.push([tag+'.'+String(e.className?.baseVal??e.className).slice(0,28),Math.round(q.x),Math.round(q.y),Math.round(q.width),Math.round(q.height),c.fontSize+'/'+c.fontWeight+'/'+c.lineHeight,c.color.replace('rgb','').replace(/ /g,''),c.padding,c.borderTopWidth+' '+(c.backgroundColor==='rgba(0, 0, 0, 0)'?'-':c.backgroundColor.replace(/ /g,'')),(own||e.title||e.getAttribute('aria-label')||'').slice(0,22)].join(' | '))}
  return o});
 console.log('## '+h+' '+r.length);console.log(r.join('\n'))}
await b.close()})()
