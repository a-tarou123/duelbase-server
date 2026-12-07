// 2人のクライアントがWebSocketでつながり、見えるビューだけを頼りに最後まで対戦する試験
const BASE = process.env.BASE || 'http://localhost:8787';
const WS = BASE.replace('http','ws');
const sleep = ms=>new Promise(r=>setTimeout(r,ms));
function client(name, deckKey, code){
  const c = { name, view:null, ended:null, results:new Map(), msgs:[], seat:null, token:null, nid:0 };
  c.ws = new WebSocket(`${WS}/ws/${code}`);
  c.ready = new Promise(res=>{ c.ws.onopen = ()=>{ c.ws.send(JSON.stringify({t:'hello', name, deckKey})); res(); }; });
  c.ws.onmessage = (ev)=>{ const m = JSON.parse(ev.data); c.msgs.push(m.t);
    if(m.t==='welcome'){ c.seat = m.seat; c.token = m.token; }
    if(m.t==='view') c.view = m;
    if(m.t==='end') c.ended = m;
    if(m.t==='result'){ const f = c.results.get(m.id); if(f) f(m); }
    if(m.t==='error') c.err = m.error;
  };
  c.cmd = (cmd)=>new Promise(res=>{ const id = ++c.nid; c.results.set(id, res); c.ws.send(JSON.stringify({t:'cmd', id, cmd})); });
  return c;
}
function decide(v){ // 見えるビューだけで次の命令を決める
  const q = v.question, me = v.players[v.you];
  if(q){
    if(q.kind==='waiting') return null;
    if(q.kind==='busy') return null;
    let ch;
    if(q.kind==='yesNo'||q.kind==='acknowledge') ch = true;
    else if(q.kind==='chooseOption') ch = 0;
    else if(q.kind==='chooseCards') ch = q.pool.slice(0, q.need!==undefined?q.need:q.min);
    else if(q.kind==='chooseTarget') ch = q.need ? q.options.slice(0,q.need) : (q.options[0]||null);
    else if(q.kind==='battleTrap') ch = q.traps[0] ? q.traps[0].uid : null;
    else if(q.kind==='declaration') ch = null;
    else if(q.kind==='response') ch = {objected:false};
    else return null;
    return {type:'answer', choice:ch};
  }
  if(v.current!==v.you) return null;
  const foe = v.players[1-v.you];
  if(v.phase==='main1'){
    if(!me.normalSummonUsed && me.field.some(x=>x===null) && !v.__sum){
      const costT = c=>c.cost>=9?3:c.cost>=7?2:c.cost>=5?1:0;
      const c = me.hand.filter(h=>h.type==='monster' && costT(h)<=me.field.filter(Boolean).length).sort((a,b)=>b.atk-a.atk)[0];
      if(c){ v.__sum = 1; return {type:'summon', cardUid:c.uid, tributeUids:me.field.filter(Boolean).slice(0,costT(c)).map(m=>m.uid)}; }
    }
    return {type:'advancePhase'};
  }
  if(v.phase==='battle'){
    const a = me.field.find(m=>m && !m.attackedThisTurn && m.position==='attack');
    const f = foe.field.filter(Boolean).sort((x,y)=>x.atk-y.atk)[0];
    if(a && v.turnCount>1 && !v.__att){ if(!f){ v.__att=1; return {type:'declareAttack', attackerUid:a.uid}; } if(a.atk > (f.position==='defense'?f.def:f.atk)){ v.__att=1; return {type:'declareAttack', attackerUid:a.uid, targetUid:f.uid}; } }
    return {type:'endTurn'};
  }
  return {type:'advancePhase'};
}
async function main(){
  const t0 = Date.now();
  const code = (await (await fetch(`${BASE}/api/new`)).json()).code;
  const A = client('アリス', process.env.DA||'starter', code); await A.ready; await sleep(100);
  const B = client('ボブ', process.env.DB||'e3', code); await B.ready;
  
  const cs = [A,B]; let ok=0, ng=0, leaks=0; const errs = new Set(); let lastSeq=-1, idle=0;
  for(let it=0; it<30000 && !(A.ended&&B.ended); it++){
    await sleep(4);
    let acted = false;
    for(const c of cs){
      const v = c.view && c.view.view; if(!v || c.ended) continue;
      if(c.last===c.view.seq) continue;               // 同じビューには1回だけ反応
      let cmd = decide(v); c.last = c.view.seq; if(c===B && process.env.B_SILENT && v.question && v.question.kind!=='waiting') cmd=null;
      // 隠すべき情報が漏れていないか
      const o = v.players[1-v.you]; if(o.hand||o.extraDeck||o.deck||(o.spellTrap||[]).some(s=>s&&s.faceDown&&(s.name||s.effectType))) leaks++;
      if(!cmd) continue; acted = true;
      globalThis.__pend=JSON.stringify(cmd).slice(0,100); const r = await c.cmd(cmd); globalThis.__pend=null; r.ok?ok++:(ng++, errs.add(cmd.type+':'+r.error)); globalThis.__ok=ok; globalThis.__lastcmd=JSON.stringify(cmd).slice(0,100);
    }
    idle = acted?0:idle+1; if(idle>5000) break;
  }
  console.log(JSON.stringify({timeouts:[A,B].map(c=>c.msgs.filter(x=>x==='timeout').length),code, A:{seat:A.seat,ended:A.ended&&{w:A.ended.winner,r:A.ended.reason}}, B:{seat:B.seat,ended:B.ended&&{w:B.ended.winner,r:B.ended.reason}}, ok, ng, leaks, errs:[...errs].slice(0,5), sec:((Date.now()-t0)/1000).toFixed(1), turns:(A.view&&A.view.view.turnCount)}));
  A.ws.close(); B.ws.close(); process.exit(0);
}
main();
