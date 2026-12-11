// 1つの部屋 = 1試合。2人のWebSocketをつなぎ、命令を受けて、ルールエンジンで進め、各人に「見える範囲だけ」を返す。
import { DurableObject } from 'cloudflare:workers';
import { createHost } from './host.js';

const MAX_MSG = 4096;
const hex = (n)=>{ const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(x=>x.toString(16).padStart(2,'0')).join(''); };

export class Room extends DurableObject {
  constructor(ctx, env){
    super(ctx, env);
    this.seats = [null, null];      // {name, deckKey, token, ws, connected, discDeadline}
    this.status = 'lobby';          // lobby → playing → ended
    this.host = null; this.seq = 0; this.cmdCount = 0; this.idle = [0,0]; this.qDeadline = null; this.queue = Promise.resolve();
    this.sockets = new Map();       // ws → {seat}
  }
  num(k, d){ const v = parseInt(this.env[k], 10); return Number.isFinite(v) && v>0 ? v : d; }

  async fetch(req){
    const url = new URL(req.url);
    if(url.pathname==='/init'){
      if(await this.ctx.storage.get('code')) return new Response('used', { status:409 });
      await this.ctx.storage.put('code', url.searchParams.get('code')); return new Response('ok');
    }
    if(req.headers.get('Upgrade')!=='websocket') return new Response('expected websocket', { status:426 });
    if(!(await this.ctx.storage.get('code'))) return new Response('room not found', { status:404 });
    const pair = new WebSocketPair(); const [client, server] = Object.values(pair);
    server.accept();
    this.sockets.set(server, { seat:null });
    server.addEventListener('message', (ev)=>{ this.queue = this.queue.then(()=>this.onMessage(server, ev.data)).catch(e=>this.send(server, {t:'error', error:'サーバーエラー: '+String(e&&e.message||e).slice(0,100)})); });
    const closer = ()=>{ this.queue = this.queue.then(()=>this.onClose(server)).catch(()=>{}); };
    server.addEventListener('close', closer); server.addEventListener('error', closer);
    return new Response(null, { status:101, webSocket:client });
  }

  send(ws, obj){ try{ ws.send(JSON.stringify(obj)); }catch(e){} }
  broadcast(obj){ this.seats.forEach(s=>{ if(s && s.connected) this.send(s.ws, obj); }); }
  sendViews(fx){
    if(!this.host) return; this.seq++; fx = fx || [];
    this.seats.forEach((s,i)=>{ if(s && s.connected){ const v = this.host.view(i); v.deadline = this.qDeadline; this.send(s.ws, { t:'view', seq:this.seq, view:v, fx }); } });
  }

  async onMessage(ws, data){
    if(typeof data!=='string' || data.length>MAX_MSG) return this.send(ws, {t:'error', error:'メッセージが不正です'});
    let m; try{ m = JSON.parse(data); }catch(e){ return this.send(ws, {t:'error', error:'JSONではありません'}); }
    const info = this.sockets.get(ws); if(!info || !m || typeof m.t!=='string') return;
    if(m.t==='ping') return this.send(ws, {t:'pong'});
    if(m.t==='hello') return this.onHello(ws, info, m);
    if(info.seat===null) return this.send(ws, {t:'error', error:'先に hello を送ってください'});
    const seat = info.seat;
    if(m.t==='cmd'){
      if(this.status!=='playing') return this.send(ws, {t:'result', id:m.id, ok:false, error:'試合中ではありません'});
      if(!m.cmd || typeof m.cmd!=='object' || typeof m.cmd.type!=='string') return this.send(ws, {t:'result', id:m.id, ok:false, error:'命令が不正です'});
      const r = await this.host.command(seat, m.cmd);   // by は必ずサーバーが座席で上書きする（なりすまし防止）
      if(r.ok){ this.cmdCount++; this.idle[seat] = 0; }
      this.send(ws, {t:'result', id:m.id, ok:!!r.ok, error:r.error||null});
      return this.afterChange();
    }
    if(m.t==='surrender' && this.status==='playing') return this.finish(1-seat, 'surrender');
  }

  async onHello(ws, info, m){
    // 再接続（トークンが合えば同じ席に戻す）
    if(typeof m.token==='string'){
      const i = this.seats.findIndex(s=>s && s.token===m.token);
      if(i>=0){
        const s = this.seats[i]; if(s.ws && s.ws!==ws){ try{ s.ws.close(1000,'replaced'); }catch(e){} this.sockets.delete(s.ws); }
        s.ws = ws; s.connected = true; s.discDeadline = null; info.seat = i;
        this.send(ws, {t:'welcome', seat:i, token:s.token, code:await this.ctx.storage.get('code'), status:this.status, names:this.seats.map(x=>x&&x.name), resumed:true});
        this.broadcast({t:'opponent', seat:i, connected:true});
        if(this.status==='playing') this.sendViews();
        await this.scheduleAlarm(); return;
      }
    }
    if(this.status!=='lobby') return this.send(ws, {t:'error', error:'この部屋は満員か、試合中です'});
    if(info.seat!==null) return;
    const name = typeof m.name==='string' ? m.name.trim().slice(0,16) : ''; const deckKey = typeof m.deckKey==='string' ? m.deckKey.slice(0,40) : '';
    if(!name || !deckKey) return this.send(ws, {t:'error', error:'名前とデッキを指定してください'});
    if(!this.host){ const sd = new Uint32Array(1); crypto.getRandomValues(sd); this.host = createHost(sd[0]); }
    if(!this.host.decks().some(d=>d.key===deckKey)) return this.send(ws, {t:'error', error:'使えないデッキです'});
    const i = this.seats.findIndex(s=>!s); if(i<0) return this.send(ws, {t:'error', error:'この部屋は満員です'});
    const token = hex(16);
    this.seats[i] = { name, deckKey, token, ws, connected:true, discDeadline:null }; info.seat = i;
    this.send(ws, {t:'welcome', seat:i, token, code:await this.ctx.storage.get('code'), status:this.status, names:this.seats.map(x=>x&&x.name), decks:this.host.decks().map(d=>({key:d.key,name:d.name}))});
    this.broadcast({t:'lobby', names:this.seats.map(x=>x&&x.name)});
    if(this.seats[0] && this.seats[1]) await this.startGame();
  }

  async startGame(){
    const first = this.host.random()<0.5 ? 0 : 1;
    const r = await this.host.start(this.seats.map(s=>({name:s.name, deckKey:s.deckKey})), first);
    if(!r.ok){ this.broadcast({t:'error', error:r.error||'開始できません'}); return; }
    this.status = 'playing';
    this.host.flags.FREE_DECL_WHEN.attack = false; this.host.flags.FREE_DECL_WHEN.activate = false; // 対戦で許す宣言の入口は後で決める
    this.broadcast({t:'start', first, names:this.seats.map(s=>s.name)});
    await this.afterChange();
  }

  async onClose(ws){
    const info = this.sockets.get(ws); this.sockets.delete(ws); if(!info || info.seat===null) return;
    const s = this.seats[info.seat]; if(!s || s.ws!==ws) return;
    s.connected = false;
    if(this.status==='lobby'){ this.seats[info.seat] = null; this.broadcast({t:'lobby', names:this.seats.map(x=>x&&x.name)}); return; }
    if(this.status==='playing'){
      s.discDeadline = Date.now() + this.num('DISCONNECT_FORFEIT_SEC', 60)*1000;
      this.broadcast({t:'opponent', seat:info.seat, connected:false, deadline:s.discDeadline});
      await this.scheduleAlarm();
    }
  }

  // 質問の持ち時間: 宣言・応答は長め、ほかは短め
  questionSeconds(q){ return (q.kind==='declaration'||q.kind==='response') ? this.num('DECLARATION_SEC', 90) : this.num('QUESTION_SEC', 30); }
  async afterChange(){
    if(this.status!=='playing') return;
    const q = this.host.question();
    if(q && q.kind==='gameOver') return this.finish(q.winnerIdx, q.reason || 'gameover');
    if(q && q.kind!=='busy' && q.to!==undefined) this.qDeadline = Date.now() + this.questionSeconds(q)*1000;
    else if(!q) this.qDeadline = Date.now() + this.num('TURN_SEC', 120)*1000;   // 質問がない（自由に操作できる）間の持ち時間。操作のたびに数え直す
    else this.qDeadline = null;
    this.sendViews(this.host.fxDrain()); await this.scheduleAlarm();
  }
  async scheduleAlarm(){
    const ts = [this.qDeadline, ...this.seats.map(s=>s && !s.connected ? s.discDeadline : null)].filter(x=>x);
    if(this.status==='playing' && ts.length) await this.ctx.storage.setAlarm(Math.min(...ts)); else await this.ctx.storage.deleteAlarm();
  }
  async alarm(){ this.queue = this.queue.then(()=>this.onAlarm()).catch(()=>{}); await this.queue; }
  async onAlarm(){
    if(this.status!=='playing') return; const now = Date.now();
    for(let i=0;i<2;i++){ const s = this.seats[i]; if(s && !s.connected && s.discDeadline && s.discDeadline<=now) return this.finish(1-i, 'disconnect'); }
    if(this.qDeadline && this.qDeadline<=now){
      const q = this.host.question();
      if(!q){ // 持ち時間切れ：手番の人のターンを終わらせる。2回続けて何もしなければ時間切れ負け
        const cur = this.host.state().current;
        this.idle[cur]++;
        if(this.idle[cur]>=2) return this.finish(1-cur, 'timeout');
        const r0 = await this.host.command(cur, {type:'endTurn'});
        if(!r0.ok) return this.finish(1-cur, 'timeout');
        this.cmdCount++; this.broadcast({t:'timeout', seat:cur, turn:true}); return this.afterChange();
      }
      if(q.to===undefined) return this.afterChange();
      // 時間切れは「何もしない」側の答え（やめる／通す／いいえ）を自動で出す。出せない質問は、時間切れ負け
      const auto = q.kind==='response' ? {objected:false} : q.kind==='yesNo' ? false : q.kind==='acknowledge' ? true : null;
      const r = await this.host.command(q.to, {type:'answer', choice:auto});
      if(!r.ok) return this.finish(1-q.to, 'timeout');
      this.cmdCount++; this.broadcast({t:'timeout', seat:q.to});
    }
    return this.afterChange();
  }

  async finish(winner, reason){
    if(this.status==='ended') return; this.status = 'ended'; this.qDeadline = null;
    this.sendViews(); this.broadcast({t:'end', winner, reason, names:this.seats.map(s=>s&&s.name)});
    await this.ctx.storage.deleteAlarm();
  }
}
