#!/usr/bin/env python3
"""ゲーム本体(HTML)から、サーバー用のルールエンジン src/engine_mod.js を作る。
使い方:  python3 tools/build_engine.py ../duel_base_all_in_one.html
ゲームのスクリプトを関数で包み、画面・時計・乱数などを外から渡す形にする（文字列からコードを実行しないため、Cloudflareで動く）。"""
import re, sys, pathlib
html_path = pathlib.Path(sys.argv[1]); out = pathlib.Path(__file__).resolve().parent.parent / 'src' / 'engine_mod.js'
h = html_path.read_text(encoding='utf8')
h = re.sub(r"data:image/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]+", "D", h)           # 画像データは不要
scripts = re.findall(r'<script>(.*?)</script>', h, re.S)
src = max(scripts, key=len)
assert 'function applyCommand' in src and 'function startPvpMatch' in src, 'ゲームのスクリプトが見つかりません'
params = "window,document,localStorage,navigator,location,performance,setTimeout,clearTimeout,setInterval,clearInterval,requestAnimationFrame,fetch,confirm,console,Math,Date,Image,FileReader,URL,CSS,CARD_ARTS,CARD_BACK,ENEMY_BUSTS,ENEMY_PORTRAITS,PLAYER_BUST,PLAYER_PORTRAIT"
mod = f'''// 自動生成ファイル（tools/build_engine.py）。直接は編集しない。
export function createEngine(env){{
"use strict";
const {{{params}}} = env;
{src}
;render = function(){{}}; // サーバーでは画面を描かない
return {{ applyCommand, engineView, engineQuestion, startPvpMatch, pvpDeckList, getState:()=>state, FREE_DECL_WHEN, FREE_DECL_LIMIT }};
}}
'''
out.write_text(mod, encoding='utf8')
print('wrote', out, len(mod.encode('utf8')), 'bytes')
