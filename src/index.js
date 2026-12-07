// 入口のWorker。部屋コードの発行と、WebSocketを部屋(Durable Object)へ渡すだけ。ゲームの処理はRoomの中。
export { Room } from './room.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 紛らわしい文字(0/O,1/I)を除く
const newCode = ()=>{ const a = new Uint8Array(5); crypto.getRandomValues(a); return [...a].map(x=>CODE_CHARS[x%CODE_CHARS.length]).join(''); };
function cors(env, req){
  const origin = req.headers.get('Origin'); const allowed = (env.ALLOWED_ORIGINS||'').split(',').map(s=>s.trim()).filter(Boolean);
  const ok = !origin || !allowed.length || allowed.includes(origin);
  return { ok, headers:{ 'Access-Control-Allow-Origin': (allowed.length && origin && ok) ? origin : '*', 'Access-Control-Allow-Methods':'GET,POST,OPTIONS', 'Access-Control-Allow-Headers':'Content-Type' } };
}
export default {
  async fetch(req, env){
    const url = new URL(req.url); const c = cors(env, req);
    if(req.method==='OPTIONS') return new Response(null, { status:204, headers:c.headers });
    if(!c.ok) return new Response('forbidden origin', { status:403 });
    if(url.pathname==='/' ) return new Response('duelbase server ok', { headers:c.headers });
    if(url.pathname==='/api/new' && (req.method==='POST' || req.method==='GET')){
      for(let i=0;i<8;i++){
        const code = newCode(); const stub = env.ROOM.get(env.ROOM.idFromName(code));
        const r = await stub.fetch('https://room/init?code='+code);
        if(r.status===200) return new Response(JSON.stringify({ code }), { headers:{ 'Content-Type':'application/json', ...c.headers } });
      }
      return new Response('busy', { status:503, headers:c.headers });
    }
    const m = url.pathname.match(/^\/ws\/([A-Z0-9]{5})$/);
    if(m){
      if(req.headers.get('Upgrade')!=='websocket') return new Response('expected websocket', { status:426 });
      return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(req);
    }
    return new Response('not found', { status:404, headers:c.headers });
  }
};
