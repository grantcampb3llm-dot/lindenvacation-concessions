{
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>'$'+(Math.round(n*100)/100).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const int=n=>Math.round(n).toLocaleString();
const norm=s=>String(s||'').toLowerCase().replace(/\(.*?\)/g,'').replace(/[^a-z0-9]/g,'');
const clone=o=>JSON.parse(JSON.stringify(o));
const CATS={hydration:'Water & sports drinks',soda:'Soda',juice:'Juice',hot:'Hot drinks',chocolate:'Chocolate',candy:'Candy',salty:'Salty snacks',snack:'Other snacks'};
const DEF={sports:{Football:1,Basketball:.55,Soccer:.45,Baseball:.4,Softball:.35,Volleyball:.4},indoor:['Basketball','Volleyball'],
 levels:{Varsity:1,JV:.55,Freshman:.4,'Middle School':.35},
 tags:{Rivalry:1.3,'First Game':1.15,'Senior Night':1.2,Homecoming:1.5,Playoffs:1.35,State:1.6,'Special Event':1.15},
 before:60,after:60,dur:{Football:150,Basketball:100,Soccer:120,Baseball:150,Softball:120,Volleyball:120},buffer:{High:10,Medium:20,Low:30},
 location:{lat:27.40,lon:-82.40,name:'Lakewood Ranch, FL'}};

let S={games:[],items:[],settings:clone(DEF)};
let cfg={ai:false};
let loaded=false;
let ui={game:null,lastSales:null,importMsg:'',schedMsg:'',wxMsg:'',ai:{},unknown:{},busy:false};

/* ---------- server ---------- */
async function api(method,url,body){
 const r=await fetch(url,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,credentials:'same-origin'});
 if(r.status===401){location.href='/login';throw new Error('Signed out')}
 let j=null;try{j=await r.json()}catch(e){}
 if(!r.ok)throw Object.assign(new Error(j?.error||('Request failed ('+r.status+')')),{status:r.status});
 return j}
function upsert(list){for(const g of list){const i=S.games.findIndex(x=>x.id===g.id);i<0?S.games.push(g):S.games[i]=g}}
async function putGame(g){const {id,...body}=g;const r=await api('PUT','/api/games/'+encodeURIComponent(id),{game:body});upsert([r.game]);render()}
async function putGames(list){if(!list.length)return[];const r=await api('POST','/api/games/batch',{games:list});upsert(r.games);render();return r.games}
async function delGame(id){await api('DELETE','/api/games/'+encodeURIComponent(id));S.games=S.games.filter(g=>g.id!==id);render()}
async function putItems(list){const r=await api('PUT','/api/items',{list});S.items=r.items;render()}
async function putSettings(st){const r=await api('PUT','/api/settings',{settings:st});S.settings={...clone(DEF),...r.settings};render()}
function fail(e){showBanner(e?.message||'That change could not be saved. Try again.')}
function showBanner(t){const b=$('#banner');b.textContent=t||'';b.hidden=!t}
function setState(j){S.items=j.items||[];S.games=j.games||[];S.settings={...clone(DEF),...(j.settings||{})}}

/* ---------- model ---------- */
const st=()=>({...DEF,...S.settings});
const isIndoor=sp=>st().indoor.includes(sp);
const sportM=g=>st().sports[g.sport]??.4;
const levelM=g=>st().levels[g.level]??.5;
const tagsM=g=>Math.min(3.5,(g.tags||[]).reduce((m,t)=>m*(st().tags[t]??1),1));
const hasT=g=>g.tempF!=null&&g.tempF!=='';
function attW(g){if(isIndoor(g.sport))return 1;let w={none:1,light:.85,heavy:.65}[g.rain||'none']??1;
 if(hasT(g)){const t=+g.tempF;if(t>=95)w*=g.level==='Varsity'?.95:.85;else if(t<=40)w*=.85}return w}
const ctx=g=>sportM(g)*levelM(g)*tagsM(g)*attW(g);
function itemW(cat,g){if(isIndoor(g.sport)||!hasT(g))return 1;const t=+g.tempF;
 switch(cat){case'hydration':return t>=85?1+Math.min(.8,(t-80)*.03):t<55?.75:1;
 case'soda':return t>=85?1.1:t<50?.85:1;case'juice':return t>=85?1.1:1;
 case'hot':return t<=55?1+Math.min(1,(55-t)*.04):t>=70?.35:1;
 case'chocolate':return t>=88?.8:1;default:return t>=95?.9:1}}
const hasSales=g=>g.sales&&Object.keys(g.sales).length>0;
const gStart=g=>new Date(g.date+'T'+(g.start||'18:00'));
const gEnd=g=>g.end?new Date(g.date+'T'+g.end):new Date(gStart(g).getTime()+(st().dur[g.sport]||120)*6e4);
const isPast=g=>hasSales(g)||gEnd(g)<new Date();
function sim(h,G){let s=1;if(h.sport===G.sport)s+=2;if(h.level===G.level)s+=1;
 if(!isIndoor(G.sport)&&!isIndoor(h.sport)&&hasT(h)&&hasT(G))s+=1-Math.min(1,Math.abs(h.tempF-G.tempF)/30);
 const a=new Set(h.tags||[]),b=new Set(G.tags||[]),u=new Set([...a,...b]);if(u.size){let i=0;a.forEach(t=>b.has(t)&&i++);s+=.5*i/u.size}else s+=.5;return s}

function forecast(G){
 const hist=S.games.filter(h=>h.id!==G.id&&hasSales(h));
 const seenTags=new Set(hist.flatMap(h=>h.tags||[]));const seenSport=hist.some(h=>h.sport===G.sport);
 const temps=hist.filter(h=>!isIndoor(h.sport)&&hasT(h)).map(h=>+h.tempF);
 const adj=G.aiAdj||{};const cG=ctx(G);
 const rows=S.items.map(it=>{
  let sw=0,sx=0,obs=[],nEff=0,ever=0;
  for(const h of hist){const q=+(h.sales[it.id]||0);if(q>0)ever++;
   const den=ctx(h)*itemW(it.cat,h);if(!(den>0))continue;
   const nv=q/den;const s=sim(h,G);sw+=s;sx+=s*nv;obs.push([nv,s]);nEff+=s/5.5}
  const k=2,prior=+it.prior||0;const base=(sx+k*prior)/(sw+k);
  const pred=base*cG*itemW(it.cat,G)*(adj[it.id]||1);
  let cv=0;if(obs.length>1){const m=sx/sw||0;const v=obs.reduce((a,[x,s])=>a+s*(x-m)**2,0)/sw;cv=m>0?Math.sqrt(v)/m:1}
  let score=(1-Math.exp(-nEff/4))*Math.max(.4,1-cv/2);const why=[];
  if(!seenSport&&hist.length){score*=.6;why.push('first '+G.sport+' game on record')}
  const newTags=(G.tags||[]).filter(t=>!seenTags.has(t));if(newTags.length){score*=Math.pow(.8,newTags.length);why.push('no past '+newTags.join(', ')+' games')}
  if(!isIndoor(G.sport)&&hasT(G)&&temps.length){const lo=Math.min(...temps),hi=Math.max(...temps);if(G.tempF>hi+10||G.tempF<lo-10){score*=.75;why.push(G.tempF+'°F is outside past range')}}
  if(!ever){score=Math.min(score,.25);why.unshift(hist.length?'no sales history for this item':'starting estimate only')}
  else why.unshift(Math.round(nEff*10)/10+' similar-game weight, sold at '+ever+' game'+(ever>1?'s':''));
  if(adj[it.id])why.push('AI '+(adj[it.id]>=1?'+':'')+Math.round((adj[it.id]-1)*100)+'%');
  score=Math.round(score*100);const tier=score>=70?'High':score>=40?'Medium':'Low';
  const prep=Math.ceil(pred*(1+(st().buffer[tier]||0)/100));const need=Math.max(0,prep-(+it.onHand||0));const cases=it.bulk>0?Math.ceil(need/it.bulk):0;
  return {it,pred,prep,cases,cost:cases*it.bulk*it.cost,rev:pred*it.price,score,tier,why:why.join('; '),actual:G.sales?.[it.id]}});
 return {rows,hist,cG}}

/* ---------- parsing ---------- */
function csv(text){text=String(text).replace(/^﻿/,'');const out=[];let row=[],f='',q=false;for(let i=0;i<text.length;i++){const c=text[i];
 if(q){if(c==='"'){if(text[i+1]==='"'){f+='"';i++}else q=false}else f+=c}
 else if(c==='"')q=true;else if(c===','){row.push(f);f=''}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(f);f='';if(row.some(x=>x.trim()))out.push(row);row=[]}else f+=c}
 row.push(f);if(row.some(x=>x.trim()))out.push(row);return out}
const MON={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
function pDate(s){s=String(s||'').trim();let m;const p=n=>String(n).padStart(2,'0');
 if(m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))return m[1]+'-'+p(m[2])+'-'+p(m[3]);
 if(m=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/)){let y=+m[3];if(y<100)y+=2000;return y+'-'+p(m[1])+'-'+p(m[2])}
 if((m=s.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i))&&MON[m[1].toLowerCase()])return m[3]+'-'+p(MON[m[1].toLowerCase()])+'-'+p(m[2]);return null}
function pTime(s,assumePM){s=String(s||'').trim();const m=s.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?/i);if(!m)return null;let h=+m[1];
 if(m[3]){const pm=/p/i.test(m[3]);if(pm&&h<12)h+=12;if(!pm&&h===12)h=0}else if(assumePM&&h>=1&&h<=11)h+=12;if(h>23)return null;return String(h).padStart(2,'0')+':'+m[2]}
const col=(hdr,...names)=>{const H=hdr.map(h=>h.trim().toLowerCase());for(const n of names){const i=H.indexOf(n);if(i>=0)return i}for(const n of names){const i=H.findIndex(h=>h.includes(n));if(i>=0)return i}return -1};
const fit=(s,list,def)=>{const v=String(s||'').trim().toLowerCase();if(!v)return def;return list.find(x=>x.toLowerCase()===v)||list.find(x=>v.includes(x.toLowerCase()))||def};
const genderOf=s=>/\bgirls\b/i.test(s||'')?'girls':/\bboys\b/i.test(s||'')?'boys':'';
const gid=g=>{const x=genderOf(g.team||g.opponent);return (g.date+'_'+g.sport+'_'+g.level+'_'+(g.start||'')+(x?'_'+x:'')).replace(/[^A-Za-z0-9_-]/g,'')};
function levelOf(s){s=String(s||'');if(/middle school|\bms\b/i.test(s))return'Middle School';if(/junior varsity|\bjv\b/i.test(s))return'JV';if(/fresh/i.test(s))return'Freshman';return fit(s,Object.keys(st().levels),'Varsity')}

function matchItem(name,pp){const n=norm(name),n2=norm(name+' '+(pp||''));
 for(const it of S.items){if((it.aliases||[]).some(a=>norm(a)===n||norm(a)===n2))return it}
 for(const it of S.items){const k=norm(it.name);if(k===n||k===n2)return it}
 for(const it of S.items){const k=norm(it.name);if(k&&n.length>2&&(n.includes(k)||k.includes(n)))return it}return null}

async function importSales(rows){
 if(!rows.length){ui.importMsg='That file is empty.';return render()}
 const hdr=rows[0];const iD=col(hdr,'date'),iT=col(hdr,'time'),iI=col(hdr,'item','item name'),iQ=col(hdr,'qty','quantity','count'),iP=col(hdr,'price point name','variation');
 if(iD<0||iI<0||iQ<0){ui.importMsg='Could not find Date, Item and Qty columns. Export the Square "Item Sales" detail report as CSV.';return render()}
 const s=st();const win=S.games.map(g=>({g,a:gStart(g).getTime()-s.before*6e4,b:gEnd(g).getTime()+s.after*6e4,st:gStart(g).getTime()}));
 const tot={},unknown={};let matched=0,outside=0,total=0;
 for(const r of rows.slice(1)){const d=pDate(r[iD]);const t=pTime(iT>=0?r[iT]:r[iD]);const q=parseFloat(String(r[iQ]??'').replace(/[^0-9.-]/g,''));if(!d||!t||!isFinite(q))continue;total++;
  const ts=new Date(d+'T'+t).getTime();const c=win.filter(w=>ts>=w.a&&ts<=w.b);if(!c.length){outside++;continue}
  const dist=w=>{const s0=w.st,e0=gEnd(w.g).getTime();return ts>=s0&&ts<=e0?0:Math.min(Math.abs(ts-s0),Math.abs(ts-e0))};
  c.sort((x,y)=>dist(x)-dist(y)||Math.abs(ts-x.st)-Math.abs(ts-y.st));const name=String(r[iI]||'').trim();const it=matchItem(name,iP>=0?r[iP]:'');
  if(!it){unknown[name]=(unknown[name]||0)+q;continue}
  const id=c[0].g.id;tot[id]??={};tot[id][it.id]=(tot[id][it.id]||0)+q;matched++}
 ui.unknown=unknown;
 const list=Object.entries(tot).map(([id,sales])=>({...S.games.find(x=>x.id===id),sales}));
 try{await putGames(list)}catch(e){fail(e)}
 const n=list.length;
 ui.importMsg=`${total} sale lines read. ${matched} linked to ${n} game${n===1?'':'s'}. ${outside} outside every game window.`+(Object.keys(unknown).length?` ${Object.keys(unknown).length} item names need matching below.`:'');render()}

async function importSchedule(rows){
 if(!rows.length){ui.schedMsg='Nothing to import.';return render()}
 const hdr=rows[0];const iD=col(hdr,'date'),iS=col(hdr,'sport','team'),iL=col(hdr,'level'),iT=col(hdr,'start','game time','time'),iE=col(hdr,'end'),iO=col(hdr,'opponent','vs'),iG=col(hdr,'tag','title'),iW=col(hdr,'temp'),iR=col(hdr,'rain'),iV=col(hdr,'location','venue');
 if(iD<0||iS<0){ui.schedMsg='Need at least Date and Sport columns.';return render()}
 const s=st();let bad=0,skipped=0;const list=[];
 for(const r of rows.slice(1)){const date=pDate(r[iD]);if(!date){bad++;continue}
  const team=String(r[iS]||'');const sport=fit(team.split(' - ')[0],Object.keys(s.sports),'');if(!sport){skipped++;continue}
  const lvlSrc=iL>=0?r[iL]:team.split(' - ').slice(1).join(' ');
  const tagSrc=iG>=0?String(r[iG]||''):'';
  const g={date,sport,level:levelOf(lvlSrc),start:(iT>=0&&pTime(r[iT],true))||'18:00',end:(iE>=0&&pTime(r[iE],true))||'',opponent:iO>=0?String(r[iO]||'').trim():'',venue:iV>=0?String(r[iV]||'').trim():'',
   tags:Object.keys(s.tags).filter(t=>tagSrc.toLowerCase().includes(t.toLowerCase())),tempF:iW>=0&&String(r[iW]).trim()?+r[iW]:null,rain:iR>=0?fit(r[iR],['none','light','heavy'],'none'):'none'};
  if(g.end&&g.end<=g.start)g.end='';
  const extra=team.split(' - ').slice(1).join(' ').replace(/^(middle school|ms|junior varsity|jv|varsity|freshman)\s*/i,'').trim();
  if(extra)g.opponent=(g.opponent||'TBD')+' ('+extra+')';
  g.id=gid({...g,team});const old=S.games.find(x=>x.id===g.id);
  list.push(old?{...old,...g,sales:old.sales,tags:g.tags.length?g.tags:old.tags,tempF:g.tempF??old.tempF,rain:iR>=0?g.rain:old.rain}:g)}
 try{const saved=await putGames(list);ui.schedMsg=`${saved.length} game${saved.length===1?'':'s'} saved.`+(bad?` ${bad} rows skipped (date not read).`:'')+(skipped?` ${skipped} rows skipped (sport not in Settings).`:'')}catch(e){fail(e)}
 render()}

/* ---------- weather ---------- */
async function wx(g){const q=new URLSearchParams({date:g.date,start:g.start||'18:00',end:g.end||''});return api('GET','/api/weather?'+q)}
async function fillWeather(){const today=new Date();const lim=new Date(today.getTime()+15*864e5).toISOString().slice(0,10);
 const todo=S.games.filter(g=>!isIndoor(g.sport)&&!hasT(g)&&g.date<=lim);
 if(!todo.length){ui.wxMsg='Every outdoor game already has weather.';return render()}
 ui.busy=true;ui.wxMsg=`Getting weather for ${todo.length} games…`;render();const out=[];let errs=0;
 for(const g of todo){try{const w=await wx(g);out.push({...g,tempF:w.tempF,rain:w.rain,weatherSource:w.source})}catch(e){errs++}}
 try{await putGames(out)}catch(e){fail(e)}
 ui.busy=false;ui.wxMsg=`Weather added to ${out.length} game${out.length===1?'':'s'}.`+(errs?` ${errs} could not be found.`:'');render()}

/* ---------- views ---------- */
const sportOpts=v=>Object.keys(st().sports).map(k=>`<option${k===v?' selected':''}>${esc(k)}</option>`).join('');
const levelOpts=v=>Object.keys(st().levels).map(k=>`<option${k===v?' selected':''}>${esc(k)}</option>`).join('');
const fmtDate=d=>new Date(d+'T12:00').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'});
const fmtTime=t=>t?new Date('2000-01-01T'+t).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}):'';
const sorted=()=>[...S.games].sort((a,b)=>(a.date+a.start).localeCompare(b.date+b.start));
const gLabel=g=>`${fmtDate(g.date)} · ${fmtTime(g.start)} · ${g.level} ${g.sport}${g.opponent?' vs '+g.opponent:''}`;

function vPrep(){
 if(!loaded)return '<p class="sub">Loading…</p>';
 if(!S.items.length||!S.games.length)return `<h1>Prep sheet</h1><p class="sub">Forecast what to stock for the next game.</p>
  <div class="panel empty"><h2>${S.items.length?'Add your schedule to start':'Add your items to start'}</h2><p>The forecast needs items, a schedule and Square sales.</p>
  <div class="steps"><div class="panel"><b>1. Items</b>${S.items.length?'Done: '+S.items.length+' items loaded.':'Add what you sell on the Items tab.'}</div>
  <div class="panel"><b>2. Schedule</b>Upload or type past and upcoming games on the Import tab.</div>
  <div class="panel"><b>3. Square sales</b>Upload the Square item sales CSV. Sales are linked to games by time.</div></div></div>`;
 const all=sorted();const up=all.filter(g=>!isPast(g));
 if(!ui.game||!S.games.find(g=>g.id===ui.game))ui.game=(up[0]||all[all.length-1]).id;
 const G=S.games.find(g=>g.id===ui.game);const F=forecast(G);const ind=isIndoor(G.sport);const past=hasSales(G);
 const T=F.rows.reduce((a,r)=>({pred:a.pred+r.pred,prep:a.prep+r.prep,cost:a.cost+r.cost,rev:a.rev+r.rev,act:a.act+(+r.actual||0)}),{pred:0,prep:0,cost:0,rev:0,act:0});
 const conf=Math.round(F.rows.reduce((a,r)=>a+r.score*r.pred,0)/(T.pred||1));const ctier=conf>=70?'High':conf>=40?'Medium':'Low';
 const hc=F.hist.length?F.hist.reduce((a,h)=>a+ctx(h),0)/F.hist.length:1;
 const ai=ui.ai[G.id];const pastList=all.filter(isPast).reverse();
 return `<h1>${esc(fmtDate(G.date))}</h1><p class="sub">${esc(G.level)} ${esc(G.sport)}${G.opponent?' vs '+esc(G.opponent):''} · ${esc(fmtTime(G.start))} · ${esc(G.venue||(ind?'Indoor':'Outdoor'))}${G.note?' · '+esc(G.note):''}${past?' · Completed: forecast shown next to actual sales':''}</p>
 <div class="kpis"><div class="kpi"><b>${(F.cG/hc).toFixed(2)}×</b><span>Demand vs. average past game</span></div>
 <div class="kpi"><b>${int(T.prep)}</b><span>Units to prep</span></div>
 <div class="kpi"><b>${money(T.rev)}</b><span>Expected revenue</span></div>
 <div class="kpi"><b>${money(T.cost)}</b><span>To buy at Sam's Club</span></div>
 <div class="kpi"><b>${conf}%</b><span>Overall confidence · ${ctier}</span></div></div>
 <div class="grid g2"><div class="panel"><h3>Game</h3><label for="pick">Forecast for</label><select id="pick">
 ${up.length?`<optgroup label="Upcoming">${up.map(g=>`<option value="${esc(g.id)}"${g.id===G.id?' selected':''}>${esc(gLabel(g))}</option>`).join('')}</optgroup>`:''}
 ${pastList.length?`<optgroup label="Past (check accuracy)">${pastList.map(g=>`<option value="${esc(g.id)}"${g.id===G.id?' selected':''}>${esc(gLabel(g))}</option>`).join('')}</optgroup>`:''}</select>
 <h3 style="margin-top:18px">Tags</h3><div class="chips">${Object.keys(st().tags).map(t=>`<button class="chip" data-tag="${esc(t)}" aria-pressed="${(G.tags||[]).includes(t)}">${esc(t)}</button>`).join('')}</div>
 <p class="note">Tags stack. Combined demand multiplier: ${tagsM(G).toFixed(2)}×.</p></div>
 <div class="panel"><h3>Weather</h3>${ind?`<p class="note" style="margin-top:0">${esc(G.sport)} is indoors, so weather does not change this forecast.</p>`:''}
 <div class="row"><div><label for="w-t">Temperature at game time (°F)</label><input id="w-t" type="number" inputmode="numeric" value="${hasT(G)?esc(G.tempF):''}" ${ind?'disabled':''} placeholder="e.g. 78"></div>
 <div><label for="w-r">Rain</label><select id="w-r" ${ind?'disabled':''}>${['none','light','heavy'].map(r=>`<option value="${r}"${(G.rain||'none')===r?' selected':''}>${r[0].toUpperCase()+r.slice(1)}</option>`).join('')}</select></div>
 ${ind?'':`<div style="flex:0 0 auto"><button class="sec" id="wx-one" ${ui.busy?'disabled':''}>${isPast(G)?'Get actual weather':'Get forecast'}</button></div>`}</div>
 <p class="note">${ind?'':(G.weatherSource?'From Open-Meteo ('+esc(G.weatherSource)+'). ':'')+'Heat raises water and sports drinks, lowers chocolate. Rain lowers walk-up crowd.'}</p>
 <div class="row" style="margin-top:14px"><button id="ai-go" ${cfg.ai&&!ai?.busy?'':'disabled'}>Ask AI to review</button><button class="sec" id="dl">Download prep sheet</button></div>
 ${cfg.ai?'':'<p class="note">AI review is off. Add ANTHROPIC_API_KEY in Railway to turn it on.</p>'}</div></div>
 ${ai?`<div class="panel ai"><h3>AI review</h3>${ai.busy?'<p>Reviewing the forecast…</p>':ai.err?`<p>${esc(ai.err)}</p>`:`<p>${esc(ai.summary)}</p>${(ai.adjustments||[]).length?`<div class="scroll"><table><thead><tr><th>Item</th><th class="n">Change</th><th>Reason</th></tr></thead><tbody>${ai.adjustments.map(a=>`<tr><td>${esc(a.item)}</td><td class="n">${a.factor>=1?'+':''}${Math.round((a.factor-1)*100)}%</td><td>${esc(a.reason)}</td></tr>`).join('')}</tbody></table></div><div class="row" style="margin-top:12px"><button id="ai-apply">Apply changes</button>${G.aiAdj?'<button class="sec" id="ai-clear">Remove AI changes</button>':''}</div>`:'<p class="note">No changes suggested.</p>'}`}</div>`:G.aiAdj?`<div class="panel ai"><h3>AI changes applied</h3><p>${esc(G.aiNote||'')}</p><button class="sec" id="ai-clear">Remove AI changes</button></div>`:''}
 <div class="sect panel" style="padding:8px 8px 4px"><div class="scroll"><table><thead><tr><th>Item</th><th class="n">Forecast</th><th class="n">Prep</th><th class="n hide-s">On hand</th><th class="n">Buy</th><th class="n hide-s">Cost</th><th class="n hide-s">Revenue</th>${past?'<th class="n">Actual</th>':''}<th>Confidence</th></tr></thead><tbody>
 ${F.rows.map(r=>`<tr><td><div>${esc(r.it.name)}</div><div class="why">${esc(r.why)}</div></td><td class="n">${int(r.pred)}</td><td class="n big">${int(r.prep)}</td><td class="n hide-s">${int(+r.it.onHand||0)}</td><td class="n">${r.cases?r.cases+' case'+(r.cases>1?'s':''):'—'}</td><td class="n hide-s">${money(r.cost)}</td><td class="n hide-s">${money(r.rev)}</td>${past?`<td class="n">${int(+r.actual||0)}</td>`:''}
 <td><div class="conf"><div class="bar"><i style="width:${r.score}%;background:var(--${r.tier==='High'?'hi':r.tier==='Medium'?'md':'lo'})"></i></div>${r.score}% <span class="tier ${r.tier}">${r.tier}</span></div></td></tr>`).join('')}</tbody>
 <tfoot><tr><td>Total</td><td class="n">${int(T.pred)}</td><td class="n">${int(T.prep)}</td><td class="hide-s"></td><td></td><td class="n hide-s">${money(T.cost)}</td><td class="n hide-s">${money(T.rev)}</td>${past?`<td class="n">${int(T.act)}</td>`:''}<td></td></tr></tfoot></table></div></div>
 <p class="note">Prep adds a safety buffer by confidence (High +${+st().buffer.High||0}%, Medium +${+st().buffer.Medium||0}%, Low +${+st().buffer.Low||0}%). Buy = full cases needed after what is on hand. Based on ${F.hist.length} past game${F.hist.length===1?'':'s'} with sales.</p>`}

function vGames(){const all=sorted();
 return `<div class="head"><div><h1>Games</h1><p class="sub" style="margin:0">${all.length} games · ${all.filter(hasSales).length} with linked sales</p></div><button class="sec" id="wx-all" ${ui.busy?'disabled':''}>Fill weather for outdoor games</button></div>
 ${ui.wxMsg?`<p class="note" style="margin:-6px 0 12px">${esc(ui.wxMsg)}</p>`:''}
 <div class="panel"><h3>Add a game</h3><form id="addg" class="row"><div><label for="ng-d">Date</label><input id="ng-d" type="date" required></div>
 <div><label for="ng-s">Sport</label><select id="ng-s">${sportOpts('Football')}</select></div><div><label for="ng-l">Level</label><select id="ng-l">${levelOpts('Varsity')}</select></div>
 <div><label for="ng-t">Start</label><input id="ng-t" type="time" value="19:00" required></div><div><label for="ng-e">End (optional)</label><input id="ng-e" type="time"></div>
 <div><label for="ng-o">Opponent</label><input id="ng-o" placeholder="Optional"></div><div style="flex:0 0 auto"><button>Add game</button></div></form></div>
 <div class="sect panel" style="padding:8px">${all.length?`<div class="scroll"><table class="tbl"><thead><tr><th>Date</th><th>Game</th><th class="hide-s">Tags</th><th class="n">Temp °F</th><th>Rain</th><th class="n">Sold</th><th class="n hide-s">Revenue</th><th></th></tr></thead><tbody>
 ${all.map(g=>{const sold=Object.values(g.sales||{}).reduce((a,b)=>a+ +b,0);const rev=Object.entries(g.sales||{}).reduce((a,[k,q])=>a+q*(S.items.find(i=>i.id===k)?.price||0),0);const ind=isIndoor(g.sport);
 return `<tr><td style="white-space:nowrap">${esc(fmtDate(g.date))}<div class="why">${esc(fmtTime(g.start))}${g.end?'–'+esc(fmtTime(g.end)):''}</div></td><td>${esc(g.level)} ${esc(g.sport)}<div class="why">${g.opponent?'vs '+esc(g.opponent):''}${g.venue?' · '+esc(g.venue):''}</div></td>
 <td class="hide-s">${(g.tags||[]).map(t=>`<span class="pill">${esc(t)}</span>`).join('')||'<span class="why">—</span>'}</td>
 <td class="n"><input style="width:72px" type="number" data-gt="${esc(g.id)}" value="${hasT(g)?esc(g.tempF):''}" ${ind?'disabled title="Indoor"':''} aria-label="Temperature"></td>
 <td><select data-gr="${esc(g.id)}" ${ind?'disabled':''} aria-label="Rain">${['none','light','heavy'].map(r=>`<option${(g.rain||'none')===r?' selected':''}>${r}</option>`).join('')}</select></td>
 <td class="n">${sold?int(sold):'<span class="why">—</span>'}</td><td class="n hide-s">${sold?money(rev):''}</td>
 <td style="white-space:nowrap"><button class="ghost" data-open="${esc(g.id)}">Forecast</button><button class="ghost" data-del="${esc(g.id)}" style="color:var(--lo)">${ui.confirm===g.id?'Confirm delete':'Delete'}</button></td></tr>`}).join('')}</tbody></table></div>`:'<div class="empty">No games yet. Add one above or import a schedule.</div>'}</div>`}

function vImport(){const unk=Object.entries(ui.unknown||{});
 return `<h1>Import</h1><p class="sub">Schedule first, then Square sales. Sales are linked to a game when sold from ${+st().before||0} min before start to ${+st().after||0} min after the end.</p>
 <div class="grid g2"><div class="panel"><h3>1. Game schedule</h3><p class="note" style="margin:0 0 12px">CSV columns: Date, Sport (or Team, e.g. "Soccer - Varsity Boys"), Level, Start (or Game Time), End, Opponent, Tags (or Title), Location. Only Date and Sport are required.</p>
 <label for="sf">Upload CSV</label><input id="sf" type="file" accept=".csv,text/csv">
 <label for="st" style="margin-top:12px">Or paste</label><textarea id="st" placeholder="Date,Team,Title,Opponent,Game Time
12/8/2026,Basketball - Varsity Boys,Senior Night,Out-of-Door Rival,7:00 PM"></textarea>
 <div class="row" style="margin-top:12px"><button id="sgo">Save schedule</button></div>${ui.schedMsg?`<p class="note">${esc(ui.schedMsg)}</p>`:''}</div>
 <div class="panel"><h3>2. Square sales</h3><p class="note" style="margin:0 0 12px">In Square Dashboard: Reports › Item sales › Export › Item detail CSV. Needs Date, Time, Item and Qty. Re-importing replaces sales for the games in that file.</p>
 <label for="qf">Upload CSV</label><input id="qf" type="file" accept=".csv,text/csv">
 ${ui.importMsg?`<p class="note">${esc(ui.importMsg)}</p>`:''}
 ${unk.length?`<h3 style="margin-top:18px">Match item names</h3><div class="scroll"><table class="tbl"><thead><tr><th>Square name</th><th class="n">Qty</th><th>Is item</th></tr></thead><tbody>${unk.map(([n,q],i)=>`<tr><td>${esc(n)}</td><td class="n">${int(q)}</td><td><select data-unk="${i}" aria-label="Match ${esc(n)}"><option value="">Ignore</option>${S.items.map(it=>`<option value="${esc(it.id)}">${esc(it.name)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
 <div class="row" style="margin-top:12px"><button id="remap">Save matches and re-run</button></div>`:''}</div></div>`}

function vItems(){const L=ui.itemsDraft||S.items;
 return `<div class="head"><div><h1>Items</h1><p class="sub" style="margin:0">${L.length} items. Starting estimate = units you expect at a normal Varsity Football game before any sales history.</p></div><div class="row"><button class="sec" id="i-add">Add item</button>${ui.itemsDraft?'<button class="sec" id="i-cancel">Cancel</button>':''}<button id="i-save">Save changes</button></div></div>
 <div class="panel" style="padding:8px"><div class="scroll"><table class="tbl"><thead><tr><th>Item</th><th>Type</th><th class="n">Case size</th><th class="n">Cost each</th><th class="n">Sell price</th><th class="n">Margin</th><th class="n">On hand</th><th class="n">Starting est.</th><th>Square names</th><th></th></tr></thead><tbody>
 ${L.map((it,i)=>`<tr><td><input data-i="${i}" data-f="name" value="${esc(it.name)}" style="min-width:180px" aria-label="Item name"></td><td><select data-i="${i}" data-f="cat" aria-label="Type">${Object.entries(CATS).map(([k,v])=>`<option value="${k}"${it.cat===k?' selected':''}>${v}</option>`).join('')}</select></td>
 ${['bulk','cost','price'].map(f=>`<td class="n"><input type="number" step="${f==='bulk'?1:.01}" min="0" data-i="${i}" data-f="${f}" value="${esc(it[f]??'')}" style="width:80px" aria-label="${f}"></td>`).join('')}
 <td class="n">${it.price?Math.round((1-it.cost/it.price)*100)+'%':'—'}</td>
 ${['onHand','prior'].map(f=>`<td class="n"><input type="number" min="0" data-i="${i}" data-f="${f}" value="${esc(it[f]??'')}" style="width:72px" aria-label="${f}"></td>`).join('')}
 <td><input data-i="${i}" data-f="aliases" value="${esc((it.aliases||[]).join(', '))}" placeholder="e.g. Gatorade, Gator" style="min-width:150px" aria-label="Square names"></td>
 <td><button class="ghost" data-irm="${i}" style="color:var(--lo)">Remove</button></td></tr>`).join('')}</tbody></table></div></div>
 <p class="note">Cost each = case price ÷ case size. "Square names" are extra spellings used when matching your POS export.</p>`}

function vSettings(){const s=sDraft||st();const grp=(k,t)=>`<div class="panel"><h3>${t}</h3>${Object.entries(s[k]).map(([n,v])=>`<div class="row" style="margin-bottom:8px;align-items:center"><div>${esc(n)}</div><div style="flex:0 0 96px"><input type="number" step="0.05" min="0" data-s="${k}" data-k="${esc(n)}" value="${esc(v)}" aria-label="${esc(n)}"></div></div>`).join('')}</div>`;
 return `<div class="head"><div><h1>Settings</h1><p class="sub" style="margin:0">Multipliers the forecast uses. Varsity Football = 1.00 is the reference game.</p></div><button id="s-save">Save settings</button></div>
 <div class="grid g2">${grp('sports','Sport (base crowd)')}${grp('levels','Level')}${grp('tags','Special event tags (stack)')}
 <div class="panel"><h3>Sales window and buffer</h3>
 <div class="row"><div><label for="s-b">Minutes before start</label><input id="s-b" type="number" min="0" value="${esc(s.before)}"></div><div><label for="s-a">Minutes after end</label><input id="s-a" type="number" min="0" value="${esc(s.after)}"></div></div>
 ${['High','Medium','Low'].map(t=>`<div class="row" style="margin-top:8px;align-items:center"><div>Safety buffer, ${t} confidence (%)</div><div style="flex:0 0 96px"><input type="number" min="0" data-s="buffer" data-k="${t}" value="${esc(s.buffer[t])}" aria-label="${t} buffer"></div></div>`).join('')}
 <h3 style="margin-top:18px">Indoor sports (no weather)</h3><div class="chips">${Object.keys(s.sports).map(n=>`<button class="chip" data-indoor="${esc(n)}" aria-pressed="${s.indoor.includes(n)}">${esc(n)}</button>`).join('')}</div>
 <h3 style="margin-top:18px">Default game length (minutes)</h3>${Object.keys(s.sports).map(n=>`<div class="row" style="margin-bottom:8px;align-items:center"><div>${esc(n)}</div><div style="flex:0 0 96px"><input type="number" min="0" data-s="dur" data-k="${esc(n)}" value="${esc(s.dur[n]??120)}" aria-label="${esc(n)} minutes"></div></div>`).join('')}</div>
 <div class="panel"><h3>Weather location</h3><div class="row"><div style="flex:1 1 100%"><label for="l-n">Name</label><input id="l-n" value="${esc(s.location?.name||'')}"></div><div><label for="l-a">Latitude</label><input id="l-a" type="number" step="0.01" value="${esc(s.location?.lat??'')}"></div><div><label for="l-o">Longitude</label><input id="l-o" type="number" step="0.01" value="${esc(s.location?.lon??'')}"></div></div><p class="note">Used for game-time weather from Open-Meteo.</p></div></div>`}

/* ---------- render & routing ---------- */
const VIEWS={prep:vPrep,games:vGames,import:vImport,items:vItems,settings:vSettings};
let view='prep',sDraft=null;
let pressing=false,pendingRender=false;
addEventListener('pointerdown',()=>{pressing=true},true);
const release=()=>{if(!pressing)return;pressing=false;if(pendingRender){pendingRender=false;setTimeout(render,0)}};
addEventListener('click',()=>setTimeout(release,0),true);addEventListener('pointerup',()=>setTimeout(release,0),true);addEventListener('pointercancel',release,true);
function render(){
 if(pressing){pendingRender=true;return}
 for(const k in VIEWS){const el=$('#v-'+k);el.hidden=k!==view;if(k===view)el.innerHTML=VIEWS[k]()}
 document.querySelectorAll('#tabs a').forEach(a=>{if(a.getAttribute('href')==='#'+view)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')})}
function route(){const h=location.hash.slice(1);view=VIEWS[h]?h:'prep';sDraft=null;render();scrollTo(0,0)}
addEventListener('hashchange',route);

/* ---------- events ---------- */
const G=()=>S.games.find(g=>g.id===ui.game);
const draftItems=()=>ui.itemsDraft||(ui.itemsDraft=clone(S.items));
const draftSettings=()=>sDraft||(sDraft=clone(st()));
document.addEventListener('change',async e=>{const t=e.target;
 try{
 if(t.id==='pick'){ui.game=t.value;render()}
 else if(t.id==='w-t'){await putGame({...G(),tempF:t.value===''?null:+t.value,weatherSource:'manual'})}
 else if(t.id==='w-r'){await putGame({...G(),rain:t.value,weatherSource:'manual'})}
 else if(t.dataset.gt){const g=S.games.find(x=>x.id===t.dataset.gt);await putGame({...g,tempF:t.value===''?null:+t.value,weatherSource:'manual'})}
 else if(t.dataset.gr){const g=S.games.find(x=>x.id===t.dataset.gr);await putGame({...g,rain:t.value,weatherSource:'manual'})}
 else if(t.dataset.f){const it=draftItems()[+t.dataset.i],f=t.dataset.f;
  it[f]=f==='aliases'?t.value.split(',').map(x=>x.trim()).filter(Boolean):['name','cat'].includes(f)?t.value:(t.value===''?0:Math.max(0,+t.value));render()}
 else if(t.dataset.s){const grp=t.dataset.s,min=['sports','levels','tags'].includes(grp)?.05:grp==='dur'?10:0;
  if(t.value===''||!isFinite(+t.value)){t.value=draftSettings()[grp][t.dataset.k];return}
  const v=Math.max(min,+t.value);t.value=v;draftSettings()[grp][t.dataset.k]=v}
 else if(t.id==='sf'&&t.files[0]){await importSchedule(csv(await t.files[0].text()));t.value=''}
 else if(t.id==='qf'&&t.files[0]){ui.lastSales=csv(await t.files[0].text());await importSales(ui.lastSales);t.value=''}
 }catch(err){fail(err)}});
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b||b.closest('form[action="/logout"]')||b.closest('#addg'))return;
 try{
 if(b.dataset.tag){const g=G();const tags=new Set(g.tags||[]);tags.has(b.dataset.tag)?tags.delete(b.dataset.tag):tags.add(b.dataset.tag);await putGame({...g,tags:[...tags]})}
 else if(b.dataset.open){ui.game=b.dataset.open;location.hash='prep'}
 else if(b.dataset.del){if(ui.confirm===b.dataset.del){ui.confirm=null;await delGame(b.dataset.del)}else{ui.confirm=b.dataset.del;render()}}
 else if(b.id==='sgo'){const v=$('#st').value.trim();if(v)await importSchedule(csv(v))}
 else if(b.id==='i-add'){draftItems().push({id:'i'+Date.now().toString(36),name:'New item',cat:'snack',bulk:24,cost:0,price:1,onHand:0,prior:10,aliases:[]});render()}
 else if(b.dataset.irm){draftItems().splice(+b.dataset.irm,1);render()}
 else if(b.id==='i-cancel'){ui.itemsDraft=null;render()}
 else if(b.id==='i-save'){if(!ui.itemsDraft)return showBanner('No changes to save.');await putItems(ui.itemsDraft);ui.itemsDraft=null;showBanner('Items saved.');render()}
 else if(b.dataset.indoor){const d=draftSettings();const s=new Set(d.indoor);s.has(b.dataset.indoor)?s.delete(b.dataset.indoor):s.add(b.dataset.indoor);d.indoor=[...s];b.setAttribute('aria-pressed',s.has(b.dataset.indoor))}
 else if(b.id==='s-save'){const d=draftSettings();d.before=Math.max(0,+$('#s-b').value||0);d.after=Math.max(0,+$('#s-a').value||0);
  const lat=parseFloat($('#l-a').value),lon=parseFloat($('#l-o').value);if(isFinite(lat)&&isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180)d.location={name:$('#l-n').value.trim(),lat,lon};
  await putSettings(d);sDraft=null;showBanner('Settings saved.');render()}
 else if(b.id==='remap'){const L=clone(S.items);const unk=Object.keys(ui.unknown||{});document.querySelectorAll('[data-unk]').forEach(s=>{if(s.value){const it=L.find(x=>x.id===s.value);if(it)it.aliases=[...(it.aliases||[]),unk[+s.dataset.unk]]}});await putItems(L);if(ui.lastSales)await importSales(ui.lastSales)}
 else if(b.id==='ai-go')await aiReview();
 else if(b.id==='ai-apply'){const a=ui.ai[ui.game];const adj={};for(const x of a.adjustments||[]){const it=S.items.find(i=>i.name===x.item);if(it)adj[it.id]=x.factor}await putGame({...G(),aiAdj:adj,aiNote:a.summary});delete ui.ai[ui.game];render()}
 else if(b.id==='ai-clear'){const g={...G()};delete g.aiAdj;delete g.aiNote;await putGame(g)}
 else if(b.id==='dl')download();
 else if(b.id==='wx-one'){ui.busy=true;render();try{const w=await wx(G());await putGame({...G(),tempF:w.tempF,rain:w.rain,weatherSource:w.source})}finally{ui.busy=false;render()}}
 else if(b.id==='wx-all')await fillWeather();
 }catch(err){ui.busy=false;fail(err)}});
document.addEventListener('submit',async e=>{if(e.target.id!=='addg')return;e.preventDefault();
 const g={date:$('#ng-d').value,sport:$('#ng-s').value,level:$('#ng-l').value,start:$('#ng-t').value,end:$('#ng-e').value,opponent:$('#ng-o').value.trim(),tags:[],tempF:null,rain:'none'};g.id=gid(g);
 if(S.games.some(x=>x.id===g.id))return showBanner('That game is already on the schedule.');
 try{await putGame(g);showBanner('')}catch(err){fail(err)}});

async function aiReview(){const g=G();if(!g)return;const F=forecast(g);ui.ai[g.id]={busy:true};render();
 const name=k=>S.items.find(i=>i.id===k)?.name||k;
 const similar=F.hist.map(h=>({h,s:sim(h,g)})).sort((a,b)=>b.s-a.s).slice(0,6).map(({h})=>({date:h.date,game:h.level+' '+h.sport,indoor:isIndoor(h.sport),tags:h.tags,tempF:h.tempF,rain:h.rain,sold:Object.fromEntries(Object.entries(h.sales).map(([k,q])=>[name(k),q]))}));
 const payload={game:{date:g.date,sport:g.sport,level:g.level,indoor:isIndoor(g.sport),start:g.start,opponent:g.opponent,tags:g.tags,note:g.note,tempF:g.tempF,rain:g.rain},
  forecast:F.rows.map(r=>({item:r.it.name,type:CATS[r.it.cat],units:Math.round(r.pred),confidencePct:r.score})),similarPastGames:similar,pastGamesWithSales:F.hist.length};
 try{const r=await api('POST','/api/ai',payload);ui.ai[g.id]={summary:r.summary,adjustments:r.adjustments||[]}}
 catch(err){ui.ai[g.id]={err:err.message}}render()}

function download(){const g=G();const F=forecast(g);const q=v=>'"'+String(v).replace(/"/g,'""')+'"';
 const lines=[['Item','Forecast','Prep','On hand','Cases to buy','Case size','Est cost','Est revenue','Confidence %','Tier'].join(',')].concat(F.rows.map(r=>[q(r.it.name),Math.round(r.pred),r.prep,+r.it.onHand||0,r.cases,r.it.bulk,r.cost.toFixed(2),r.rev.toFixed(2),r.score,r.tier].join(',')));
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/csv'}));
 a.download=`prep-${g.date}-${g.level}-${g.sport}.csv`.replace(/\s+/g,'-');document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}

/* ---------- boot & refresh ---------- */
async function load(first){
 try{const [state,c]=await Promise.all([api('GET','/api/state'),first?api('GET','/api/config'):Promise.resolve(cfg)]);cfg=c;
  const editing=ui.itemsDraft||sDraft||ui.busy||document.activeElement?.matches?.('input,select,textarea');
  if(first||!editing){setState(state);loaded=true;render()}}
 catch(e){if(first){$('#v-prep').innerHTML='<p class="sub">Could not load data. Refresh to try again.</p>'}}}
route();load(true);
setInterval(()=>{if(document.visibilityState==='visible')load(false)},30000);
}
