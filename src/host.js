// ルールエンジンを「サーバーの中の1試合」として動かす入れ物。
// 画面は持たず、時計と乱数はサーバーが握る（乱数の種は部屋ごとの秘密。クライアントには送らない）。
import { createEngine } from './engine_mod.js';

function dummy(name){ // 画面(DOM)の代わり。何を呼んでも何も起きない
  const f = function(){ return dummy(name+'()'); };
  return new Proxy(f, {
    get:(t,k)=>{ if(k===Symbol.toPrimitive) return ()=>''; if(k==='length') return 0; if(k==='then') return undefined;
      if(k==='querySelectorAll'||k==='children'||k==='childNodes') return ()=>[];
      if(k==='getBoundingClientRect') return ()=>({left:0,top:0,width:0,height:0,right:0,bottom:0});
      return dummy(name+'.'+String(k)); },
    set:()=>true, apply:()=>dummy(name+'()')
  });
}
function makeRng(seed){ let s = seed>>>0; return ()=>{ s=(s+0x6D2B79F5)>>>0; let t=s; t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61); return ((t^(t>>>14))>>>0)/4294967296; }; }
const flush = async (n=6)=>{ for(let i=0;i<n;i++) await Promise.resolve(); };

export function createHost(seed){
  const store = {}, timers = []; let now = 0, id = 0;
  const rnd = makeRng(seed);
  const M = Object.create(Math); M.random = rnd;
  const win = { addEventListener(){}, matchMedia:()=>({matches:false,addEventListener(){}}) }; win.top = null; win.self = win; // top!==self → 画面用タイマーは動かない
  const env = {
    window:win, document:dummy('document'),
    localStorage:{ getItem:k=>(k in store?store[k]:null), setItem:(k,v)=>{ store[k]=String(v); }, removeItem:k=>{ delete store[k]; } },
    navigator:{ onLine:true, userAgent:'duelbase-server' }, location:{ href:'http://server/' }, performance:{ now:()=>now },
    setTimeout:(f,ms)=>{ timers.push({f, at:now+(+ms||0), id:++id}); return id; },
    clearTimeout:(i)=>{ const k=timers.findIndex(t=>t.id===i); if(k>=0) timers.splice(k,1); },
    setInterval:()=>0, clearInterval(){}, requestAnimationFrame:(f)=>{ timers.push({f, at:now+16, id:++id}); return id; },
    fetch:()=>Promise.reject(new Error('offline')), confirm:()=>false, console:{ log(){}, error(){}, warn(){}, info(){} },
    Math:M, Date:{ now:()=>1.7e12+now, UTC:Date.UTC, parse:Date.parse }, Image:function(){}, FileReader:function(){}, URL, CSS:dummy('CSS'),
    CARD_ARTS:{}, CARD_BACK:'', ENEMY_BUSTS:{}, ENEMY_PORTRAITS:{}, PLAYER_BUST:'', PLAYER_PORTRAIT:'',
  };
  const E = createEngine(env);
  E.setRule('standard'); // 対戦はスタンダードルールで行う（デッキ・初期デッキもスタンダード用になる）
  const errors = [];

  // 画面の演出待ち・順番待ちのタイマーを、時間を進めて全部消化する（途中で質問が出たら、その質問を残して止まる）
  async function pump(maxSteps=4000){
    for(let i=0;i<maxSteps;i++){
      await flush();
      if(!timers.length) break;
      timers.sort((a,b)=>a.at-b.at||a.id-b.id);
      const t = timers.shift(); now = Math.max(now, t.at);
      try{ t.f(); }catch(e){ errors.push('timer:'+String(e&&e.message).slice(0,120)); }
    }
    await flush();
  }
  return {
    random: rnd,
    errors,
    decks:()=>E.pvpDeckList(),
    async start(specs, first){ const r = E.startPvpMatch(specs, first); await pump(); E.drainFx(); return r; },
    fxDrain:()=>E.drainFx(),
    async command(seat, cmd){ const r = E.applyCommand(Object.assign({}, cmd, { by: seat })); await pump(); return r; },
    view:(seat)=>E.engineView(seat),
    question:()=>E.engineQuestion(),
    state:()=>E.getState(),
    flags:{ FREE_DECL_WHEN:E.FREE_DECL_WHEN, FREE_DECL_LIMIT:E.FREE_DECL_LIMIT },
  };
}
