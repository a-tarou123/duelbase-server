const BASE = process.env.BASE || 'http://localhost:8787'; const WS = BASE.replace('http','ws');
const sleep = ms=>new Promise(r=>setTimeout(r,ms));
let pass=0, fail=0; const t=(n,ok,x)=>{ ok?pass++:fail++; console.log((ok?'OK  ':'NG  ')+n+(ok?'':' '+JSON.stringify(x))); };
function client(code, hello){
  const c={msgs:[],view:null,ended:null,errors:[],results:new Map(),nid:0};
  c.ws=new WebSocket(`${WS}/ws/${code}`);
  c.open=new Promise(r=>{c.ws.onopen=()=>{ if(hello) c.ws.send(JSON.stringify(Object.assign({t:'hello'},hello))); r(); }; c.ws.onerror=()=>r();});
  c.closed=new Promise(r=>{c.ws.onclose=()=>r();});
  c.ws.onmessage=ev=>{ const m=JSON.parse(ev.data); c.msgs.push(m); if(m.t==='welcome'){c.seat=m.seat;c.token=m.token;} if(m.t==='view')c.view=m; if(m.t==='end')c.ended=m; if(m.t==='error')c.errors.push(m.error); if(m.t==='result'){const f=c.results.get(m.id); if(f)f(m);} };
  c.cmd=(cmd)=>new Promise(res=>{const id=++c.nid; c.results.set(id,res); c.ws.send(JSON.stringify({t:'cmd',id,cmd}));});
  return c;
}
const newRoom=async()=> (await (await fetch(`${BASE}/api/new`)).json()).code;
async function start(da,db){ const code=await newRoom(); const A=client(code,{name:'A',deckKey:da||'starter'}); await A.open; await sleep(80); const B=client(code,{name:'B',deckKey:db||'e3'}); await B.open; await sleep(400); return {code,A,B}; }
(async()=>{
  // 1) 基本: 開始・視点
  let {code,A,B}=await start();
  t('2人そろうと試合が始まる', A.msgs.some(m=>m.t==='start') && B.msgs.some(m=>m.t==='start'));
  t('座席が0と1', A.seat===0 && B.seat===1);
  const va=A.view.view, vb=B.view.view;
  t('自分の手札は5枚見える', va.players[0].hand.length===5 && vb.players[1].hand.length===5);
  t('相手の手札は枚数だけ', !va.players[1].hand && va.players[1].handCount===5 && !vb.players[0].hand && vb.players[0].handCount===5);
  t('相手のデッキ中身は送られない', !JSON.stringify(va).includes('"deck":') && va.players[1].deckCount>0);
  // 2) なりすまし・不正
  const first = va.current; const other = first===0?B:A; const own = first===0?A:B;
  let r=await other.cmd({type:'advancePhase', by:first}); t('相手の番に、byを偽装しても通らない', !r.ok, r);
  r=await own.cmd({type:'summon', cardUid:'nope'}); t('存在しないカードは拒否', !r.ok, r);
  r=await own.cmd({type:'hack'}); t('未知の命令は拒否', !r.ok, r);
  own.ws.send('x'.repeat(5000)); await sleep(100); t('巨大メッセージは拒否', own.errors.some(e=>/不正/.test(e)), own.errors);
  own.ws.send('not json'); await sleep(100); t('JSONでないものは拒否', own.errors.some(e=>/JSON/.test(e)), own.errors);
  // 3) 3人目は入れない
  const C=client(code,{name:'C',deckKey:'starter'}); await C.open; await sleep(200); t('満員の部屋には入れない', C.errors.length>0 && !C.msgs.some(m=>m.t==='welcome'), C.msgs);
  // 4) 切断→再接続
  const tokA=A.token; A.ws.close(); await sleep(300);
  t('相手に切断が通知される', B.msgs.some(m=>m.t==='opponent'&&m.connected===false));
  const A2=client(code,{token:tokA}); await A2.open; await sleep(300);
  t('トークンで同じ席に戻れ、状態が届く', A2.seat===0 && A2.msgs.some(m=>m.t==='welcome'&&m.resumed) && !!A2.view, A2.msgs.map(m=>m.t));
  t('相手に復帰が通知される', B.msgs.some(m=>m.t==='opponent'&&m.connected===true));
  const A3=client(code,{token:'ffff'}); await A3.open; await sleep(200); t('偽のトークンは拒否', A3.errors.length>0 && !A3.msgs.some(m=>m.t==='welcome'), A3.msgs);
  // 5) 切断したまま → 時間切れで不戦敗(3秒設定)
  A2.ws.close(); await sleep(4500);
  t('一定時間戻らないと相手の勝ち(不戦敗)', B.ended && B.ended.winner===1 && B.ended.reason==='disconnect', B.ended);
  // 6) 質問の時間切れ(3秒): 攻撃対象の質問などを作るのは難しいので、手番の質問が無い場合は何も起きない
  // 7) 投了
  ({code,A,B}=await start());
  A.ws.send(JSON.stringify({t:'surrender'})); await sleep(300);
  t('投了すると相手の勝ち', B.ended && B.ended.winner===1 && B.ended.reason==='surrender', B.ended);
  // 8) 使えないデッキ・名前なし
  const code2=await newRoom(); const D=client(code2,{name:'D',deckKey:'zzz'}); await D.open; await sleep(200); t('使えないデッキは拒否', D.errors.some(e=>/デッキ/.test(e)), D.errors);
  const E=client(code2,{name:'',deckKey:'starter'}); await E.open; await sleep(200); t('名前なしは拒否', E.errors.length>0, E.errors);
  // 9) 存在しない部屋
  const F=client('ZZZZZ',{name:'F',deckKey:'starter'}); await F.open; await sleep(300); t('存在しない部屋コードには入れない', !F.msgs.some(m=>m.t==='welcome'));
  // 10) 組み合わせ
  for(const [x,y] of [['e1','e7'],['e10','e22'],['starter','e15']]){ const g=await start(x,y); t(`デッキ${x}対${y}で開始`, g.A.msgs.some(m=>m.t==='start')&&!!g.A.view, g.A.errors); g.A.ws.close(); g.B.ws.close(); }
  console.log(`\n${pass} OK / ${fail} NG`); process.exit(0);
})();
