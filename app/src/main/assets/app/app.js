'use strict';
/* かんたん動画コーチ — 動画に指導コメントを入れて、選手と意思疎通するアプリ
   データは localStorage（キー basketball-stats）に保存する。
   試合データの書き出しファイルには動画URL・コメントも含まれ、
   取り込めば他の端末でもそのまま使える。 */

const LS_KEY = 'basketball-stats';
const APP_VERSION = '12.0';
const APP_VERSION_CODE = 3;

let DB = loadDB();
let curGameId = null;      // 開いている試合
let curTab = 'record';
let selPlayer = null;      // 記録画面で選択中の選手（背番号）
let inlinePanel = null;    // コメントをその場で開くパネル（タップした行の直後に差し込む）
let inlineCtx = null;      // {kind, gameId, eventId?, no?, vsec?}
let inlineAnchorKey = null; // パネルを開いた行の目印（再描画後に同じ場所へ戻すため）
let inlStamp = null;
let inlReplyTo = null;
let playerCtx = null;      // {no, name, fromGameId}

function loadDB() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) { const d = JSON.parse(raw); if (d && d.games) return d; }
  } catch (e) { /* ignore */ }
  return { settings: { author: '' }, rosterLib: [], games: [] };
}
function saveDB() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(DB)); } catch (e) { /* ignore */ }
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function game() { return DB.games.find(g => g.id === curGameId) || null; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), 2400);
}

/* ---------- 時刻・表示 ---------- */
function fmtClock(sec) { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
function fmtVideo(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h > 0 ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
function parseTimeStr(str) {
  const p = String(str || '').trim().split(':').map(x => parseInt(x, 10));
  if (p.some(isNaN)) return null;
  if (p.length === 2) return p[0] * 60 + p[1];
  if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
  if (p.length === 1) return p[0];
  return null;
}
function fmtDate(dstr) {
  if (!dstr) return '';
  const p = dstr.split('-'); if (p.length !== 3) return dstr;
  return p[0] + '/' + p[1] + '/' + p[2];
}
function qLabel(q) { return q <= 4 ? 'Q' + q : 'OT' + (q - 4); }

/* ---------- 集計 ---------- */
const PTS = { shot2: 2, shot3: 3, ft: 1 };
function teamScore(g, team) {
  let s = 0;
  for (const e of g.events) if (e.team === team && e.made && PTS[e.type]) s += PTS[e.type];
  return s;
}
function playerStats(g, no) {
  const st = { pts: 0, m2: 0, a2: 0, m3: 0, a3: 0, mft: 0, aft: 0, reb: 0, ast: 0, stl: 0, blk: 0, to: 0, pf: 0 };
  for (const e of g.events) {
    if (e.team !== 'own' || e.no !== no) continue;
    if (e.type === 'shot2') { st.a2++; if (e.made) { st.m2++; st.pts += 2; } }
    else if (e.type === 'shot3') { st.a3++; if (e.made) { st.m3++; st.pts += 3; } }
    else if (e.type === 'ft') { st.aft++; if (e.made) { st.mft++; st.pts += 1; } }
    else if (e.type === 'reb') st.reb++;
    else if (e.type === 'ast') st.ast++;
    else if (e.type === 'stl') st.stl++;
    else if (e.type === 'blk') st.blk++;
    else if (e.type === 'to') st.to++;
    else if (e.type === 'pf') st.pf++;
  }
  return st;
}
function onCourt(g) {
  const set = new Set(g.roster.slice(0, 5).map(p => p.no));
  for (const e of g.events) {
    if (e.type === 'sub' && e.team === 'own') {
      if (e.dir === 'in') set.add(e.no); else set.delete(e.no);
    }
  }
  return set;
}
function evLabel(e, g) {
  const who = e.team === 'own' ? (e.no + '番') : '相手';
  switch (e.type) {
    case 'shot2': return who + (e.team === 'own' ? (e.made ? ' 2ポイント成功' : ' 2ポイント失敗') : ' 2点');
    case 'shot3': return who + (e.team === 'own' ? (e.made ? ' 3ポイント成功' : ' 3ポイント失敗') : ' 3点');
    case 'ft': return who + (e.team === 'own' ? (e.made ? ' フリースロー成功' : ' フリースロー失敗') : ' FT');
    case 'reb': return who + ' リバウンド';
    case 'ast': return who + ' アシスト';
    case 'stl': return who + ' スティール';
    case 'blk': return who + ' ブロック';
    case 'to': return who + ' ターンオーバー';
    case 'pf': return who + ' ファウル';
    case 'sub': return who + (e.dir === 'in' ? ' 交代・入る' : ' 交代・出る');
    default: return who;
  }
}
function commentsFor(g, pred) { return g.comments.filter(pred); }
function evCommentCount(g, eventId) { return commentsFor(g, c => c.target === 'event' && c.eventId === eventId).length; }

/* ---------- 時計 ---------- */
function clockRemain(g) {
  const c = g.clock;
  if (!c.running) return c.remain;
  return Math.max(0, c.remain - (Date.now() - c.stamp) / 1000);
}
setInterval(() => {
  const g = game(); if (!g) return;
  if (curTab === 'record' && !document.getElementById('view-game').classList.contains('hidden')) {
    document.getElementById('sbClock').textContent = fmtClock(clockRemain(g));
    if (g.clock.running && clockRemain(g) <= 0) {
      g.clock.running = false; g.clock.remain = 0; saveDB(); renderRecord();
      toast('クォーター終了の時間です');
    }
  }
}, 250);

/* ---------- 画面遷移 ---------- */
function showView(id) {
  closeInlineThread();
  for (const v of ['view-home', 'view-game', 'view-player']) {
    document.getElementById(v).classList.toggle('hidden', v !== id);
  }
  window.scrollTo(0, 0);
  const g = game();
  if (window.AndroidScreen) {
    window.AndroidScreen.setKeepScreenOn(id === 'view-game' && curTab === 'record' && g && !g.finished);
  }
}
function openGame(id) {
  curGameId = id; curTab = 'video'; selPlayer = null;
  showView('view-game'); switchTab('video'); renderGameHead();
}
function switchTab(tab) {
  curTab = tab;
  for (const b of document.querySelectorAll('#gameTabs button')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const t of ['record', 'stats', 'video', 'config']) {
    document.getElementById('tab-' + t).classList.toggle('hidden', t !== tab);
  }
  const g = game();
  if (window.AndroidScreen) window.AndroidScreen.setKeepScreenOn(tab === 'record' && g && !g.finished);
  if (tab === 'record') renderRecord();
  if (tab === 'stats') renderStats();
  if (tab === 'video') renderVideo();
  if (tab === 'config') renderConfig();
}

/* ---------- ホーム ---------- */
function renderHome() {
  document.getElementById('authorName').value = DB.settings.author || '';
  const list = document.getElementById('gameList');
  const games = [...DB.games].sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  if (!games.length) {
    list.innerHTML = '<div class="empty">まだ試合がありません。<br>「新しい試合」から作ってください。<br>試しに使ってみたいときは「サンプル試合」が便利です。</div>';
    return;
  }
  list.innerHTML = games.map(g => {
    const own = teamScore(g, 'own'), opp = teamScore(g, 'opp');
    const nc = g.comments.length;
    const latest = g.comments.length ? [...g.comments].sort((a, b) => b.ts - a.ts)[0] : null;
    const latestTxt = latest ? (latest.text || stampLabel(latest.stamp)) : '';
    return '<button class="game-card" data-open="' + g.id + '">' +
      '<div class="gt">' + esc(g.ownTeam || '自チーム') + ' vs ' + esc(g.opponent || '相手') +
      (g.finished ? '<span class="badge">終了</span>' : '') + '</div>' +
      '<div class="gm">' + fmtDate(g.date) + (g.title ? '　' + esc(g.title) : '') + (g.venue ? '　' + esc(g.venue) : '') + '</div>' +
      '<div class="gs">' + own + ' - ' + opp + (nc ? '　コメント' + nc + '件' : '') + (g.video && g.video.url ? '　動画あり' : '') + '</div>' +
      (latest ? '<div class="gc">最新コメント：' + esc(latest.author || 'コーチ') + '「' + esc(latestTxt.length > 40 ? latestTxt.slice(0, 40) + '…' : latestTxt) + '」</div>' : '') +
      '</button>';
  }).join('');
  for (const b of list.querySelectorAll('[data-open]')) b.addEventListener('click', () => openGame(b.dataset.open));
}
function newGame(seed) {
  const today = new Date();
  const iso = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  const g = {
    id: uid(), date: iso, title: '', ownTeam: '', opponent: '', venue: '', qLen: 6,
    roster: [], events: [], comments: [],
    video: { url: '' }, sceneTitles: {},
    clock: { q: 1, remain: 360, running: false, stamp: 0 },
    finished: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  if (seed) Object.assign(g, seed);
  DB.games.push(g); saveDB();
  return g;
}

/* ---------- 試合ヘッダー ---------- */
function renderGameHead() {
  const g = game(); if (!g) return;
  document.getElementById('gameTitle').textContent = (g.ownTeam || '自チーム') + ' vs ' + (g.opponent || '相手');
  document.getElementById('gameSub').textContent = fmtDate(g.date) + (g.title ? '　' + g.title : '');
}

/* ---------- 記録画面 ---------- */
function renderRecord() {
  const g = game(); if (!g) return;
  closeThreadIfInside(document.getElementById('tab-record'));
  document.getElementById('sbOwnName').textContent = g.ownTeam || '自チーム';
  document.getElementById('sbOppName').textContent = g.opponent || '相手';
  document.getElementById('sbOwnPts').textContent = teamScore(g, 'own');
  document.getElementById('sbOppPts').textContent = teamScore(g, 'opp');
  document.getElementById('sbQ').textContent = qLabel(g.clock.q) + (g.finished ? '（終了）' : '');
  document.getElementById('sbClock').textContent = fmtClock(clockRemain(g));
  document.getElementById('clkToggle').textContent = g.clock.running ? '⏸' : '▶';
  document.getElementById('oppFouls').textContent = g.events.filter(e => e.team === 'opp' && e.type === 'pf' && e.q === g.clock.q).length;

  const court = onCourt(g);
  const chips = document.getElementById('playerChips');
  if (!g.roster.length) {
    chips.innerHTML = '<div class="note">名簿が未登録です。「設定・共有」タブで選手を登録してください。</div>';
  } else {
    chips.innerHTML = g.roster.map(p =>
      '<button class="pchip' + (selPlayer === p.no ? ' on' : '') + '" data-no="' + esc(p.no) + '">' + esc(p.no) +
      '<small>' + (court.has(p.no) ? '<span class="dotin">●出場中</span>' : 'ベンチ') + (p.name ? ' ' + esc(p.name) : '') + '</small></button>'
    ).join('');
    for (const b of chips.querySelectorAll('[data-no]')) b.addEventListener('click', () => { selPlayer = b.dataset.no; renderRecord(); });
    if (!selPlayer) selPlayer = g.roster[0].no;
  }

  const recent = [...g.events].slice(-8).reverse();
  document.getElementById('recentList').innerHTML = recent.length ? recent.map(e => evRowHtml(g, e, true)).join('') : '<div class="note">まだ記録がありません。</div>';
  bindEvRows(document.getElementById('recentList'), g);
}
function evRowHtml(g, e, withDel) {
  const cnt = evCommentCount(g, e.id);
  return '<div class="evrow"><span class="tm">' + qLabel(e.q) + ' ' + fmtClock(e.remain) + '</span>' +
    '<span class="lb">' + esc(evLabel(e, g)) + '</span>' +
    (e.vsec != null && g.video.url ? '<button class="jump" data-jump="' + e.id + '">▶ ' + fmtVideo(e.vsec) + '</button>' : '') +
    '<button class="cbtn" data-thread="' + e.id + '">コメント' + (cnt ? ' ' + cnt : '') + '</button>' +
    (withDel ? '<button class="dbtn" data-del="' + e.id + '">削除</button>' : '') +
    '</div>';
}
function bindEvRows(root, g) {
  for (const b of root.querySelectorAll('[data-thread]')) b.addEventListener('click', () => toggleInlineThread(b.closest('.evrow'), 'r:' + b.dataset.thread, { kind: 'event', gameId: g.id, eventId: b.dataset.thread }));
  for (const b of root.querySelectorAll('[data-del]')) b.addEventListener('click', () => {
    if (!confirm('この記録を削除しますか？')) return;
    g.events = g.events.filter(e => e.id !== b.dataset.del);
    g.updatedAt = new Date().toISOString(); saveDB(); renderRecord();
  });
  for (const b of root.querySelectorAll('[data-jump]')) b.addEventListener('click', () => {
    const e = g.events.find(x => x.id === b.dataset.jump);
    if (e) jumpToVideo(g, e.vsec);
  });
}
function addEvent(partial) {
  const g = game(); if (!g) return;
  const e = Object.assign({
    id: uid(), seq: g.events.length ? Math.max(...g.events.map(x => x.seq)) + 1 : 1,
    q: g.clock.q, remain: Math.round(clockRemain(g)),
    vsec: null,
    team: 'own', no: null, type: '', made: false, dir: null
  }, partial);
  g.events.push(e);
  g.updatedAt = new Date().toISOString(); saveDB(); renderRecord();
}

/* ---------- スタッツ画面 ---------- */
function statCardHtml(g, p) {
  const st = playerStats(g, p.no);
  return '<button class="pcard" data-player="' + esc(p.no) + '">' +
    '<div class="head"><div class="no">' + esc(p.no) + '番 <small>' + esc(p.name || '') + '</small></div>' +
    '<div class="pts">得点 <b>' + st.pts + '</b></div></div>' +
    '<div class="grid">' +
    '<div class="cell"><div class="k">リバウンド</div><div class="v">' + st.reb + '</div></div>' +
    '<div class="cell"><div class="k">アシスト</div><div class="v">' + st.ast + '</div></div>' +
    '<div class="cell"><div class="k">スティール</div><div class="v">' + st.stl + '</div></div>' +
    '<div class="cell"><div class="k">ファウル</div><div class="v">' + st.pf + '</div></div></div>' +
    '<div class="shots">シュート内訳　2P <b>' + st.m2 + '/' + st.a2 + '</b>　3P <b>' + st.m3 + '/' + st.a3 + '</b>　FT <b>' + st.mft + '/' + st.aft + '</b></div>' +
    '</button>';
}
function renderStats() {
  const g = game(); if (!g) return;
  let reb = 0, tp = 0, pf = 0;
  for (const p of g.roster) { const st = playerStats(g, p.no); reb += st.reb; tp += st.m3; pf += st.pf; }
  document.getElementById('teamTotals').innerHTML =
    '<div class="tt"><div class="k">チーム得点</div><div class="v">' + teamScore(g, 'own') + '</div></div>' +
    '<div class="tt"><div class="k">3ポイント</div><div class="v">' + tp + '本</div></div>' +
    '<div class="tt"><div class="k">リバウンド</div><div class="v">' + reb + '</div></div>' +
    '<div class="tt"><div class="k">ファウル</div><div class="v">' + pf + '</div></div>';
  const wrap = document.getElementById('playerStats');
  wrap.innerHTML = g.roster.length ? g.roster.map(p => statCardHtml(g, p)).join('') : '<div class="empty">名簿が未登録です。</div>';
  for (const b of wrap.querySelectorAll('[data-player]')) b.addEventListener('click', () => {
    const p = g.roster.find(x => x.no === b.dataset.player);
    if (p) openPlayer(p.no, p.name || '', g.id);
  });
}

/* ---------- 選手ページ ---------- */
function playerKey(no, name) { return no + '|' + (name || ''); }
function openPlayer(no, name, fromGameId) {
  playerCtx = { no, name, fromGameId };
  showView('view-player'); renderPlayer();
}
function renderPlayer() {
  const { no, name } = playerCtx;
  closeThreadIfInside(document.getElementById('view-player'));
  document.getElementById('playerTitle').textContent = no + '番' + (name ? ' ' + name : '');
  const logs = [];
  let tot = { pts: 0, reb: 0, ast: 0, m3: 0 }, gamesPlayed = 0;
  const sorted = [...DB.games].sort((a, b) => (a.date + a.createdAt).localeCompare(b.date + b.createdAt));
  for (const g of sorted) {
    const inRoster = g.roster.some(p => playerKey(p.no, p.name || '') === playerKey(no, name));
    const st = playerStats(g, no);
    const has = g.events.some(e => e.team === 'own' && e.no === no);
    if (!inRoster && !has) continue;
    gamesPlayed++;
    tot.pts += st.pts; tot.reb += st.reb; tot.ast += st.ast; tot.m3 += st.m3;
    logs.push({ g, st, cc: commentsFor(g, c => (c.target === 'event' && g.events.some(e => e.id === c.eventId && e.no === no)) || (c.target === 'player' && c.no === no)).length });
  }
  document.getElementById('playerSub').textContent = gamesPlayed + '試合に出場';
  const avg = n => gamesPlayed ? (Math.round(n / gamesPlayed * 10) / 10) : 0;
  const pcc = DB.games.reduce((n, g) => n + commentsFor(g, c => c.target === 'player' && c.no === no).length, 0);
  const maxPts = Math.max(1, ...logs.map(l => l.st.pts));
  document.getElementById('playerBody').innerHTML =
    '<div class="hero"><div class="big">' + esc(no) + '</div><div><div class="nm">' + esc(no) + '番' + (name ? ' ' + esc(name) : '') + '</div>' +
    '<div class="ds">記録は自動で集計されます</div></div></div>' +
    '<div class="avg">' +
    '<div class="cell"><div class="k">平均得点</div><div class="v">' + avg(tot.pts) + '</div></div>' +
    '<div class="cell"><div class="k">平均リバウンド</div><div class="v">' + avg(tot.reb) + '</div></div>' +
    '<div class="cell"><div class="k">3P成功</div><div class="v">' + tot.m3 + '本</div></div>' +
    '<div class="cell"><div class="k">選手コメント</div><div class="v">' + pcc + '件</div></div></div>' +
    '<div class="chart"><h3>試合ごとの得点</h3><div class="bars">' +
    logs.map(l => '<div class="bar"><div class="bv">' + l.st.pts + '</div><div class="b" style="height:' + Math.max(4, Math.round(l.st.pts / maxPts * 92)) + 'px"></div><div class="bl">' + esc((l.g.date || '').slice(5).replace('-', '/')) + '</div></div>').join('') +
    '</div></div>' +
    '<div class="glog"><h3>試合の記録</h3>' +
    [...logs].reverse().map(l => '<div class="gi"><span class="dt">' + fmtDate(l.g.date) + '</span><span>vs ' + esc(l.g.opponent || '相手') + '</span>' +
      (l.cc ? '<span class="cc">コメント' + l.cc + '件</span>' : '') + '<span class="rs">' + l.st.pts + '点</span></div>').join('') +
    '<button id="btnPlayerThread" class="btn-sub" style="width:100%;margin-top:4px">この選手へのコメント（スレッド）</button></div>';
  const btnThread = document.getElementById('btnPlayerThread');
  btnThread.addEventListener('click', () => {
    toggleInlineThread(btnThread, 'p:btn', { kind: 'player', gameId: playerCtx.fromGameId, no });
  });
}

/* ---------- 動画画面 ---------- */
function ytId(url) {
  if (!url) return null;
  const m = String(url).match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{6,})/);
  return m ? m[1] : null;
}
/* ---------- 動画プレーヤー（自前のプレーヤーページ経由でYouTube再生） ---------- */
const PLAYER_ORIGIN = 'https://k3286.github.io';
const PLAYER_URL = PLAYER_ORIGIN + '/kantan-douga-coach/player.html?v=';
let ytTime = null;    // プレーヤーが知らせてくる再生位置（秒）
let ytState = null;   // プレーヤーの状態（1=再生中, 2=一時停止, 0=終了）
let ytFrameId = null; // 表示中の動画ID（同じなら作り直さない）
function renderSceneBtn() {
  const btn = document.getElementById('btnSceneNow');
  if (!btn) return;
  btn.textContent = (ytState === 2 || ytState === 0) ? '▶ 再開' : '⏸ 止めて、コメント';
}
function setupPlayer(g) {
  const wrap = document.getElementById('playerWrap');
  const id = ytId(g.video.url);
  if (!id) {
    ytFrameId = null; ytTime = null; ytState = null; renderSceneBtn();
    wrap.innerHTML = '<div class="note">URLを保存すると、ここで動画を再生できます。</div>';
    return;
  }
  if (ytFrameId === id && document.getElementById('ytFrame')) return;
  ytFrameId = id; ytTime = null; ytState = null; renderSceneBtn();
  wrap.innerHTML = '<div class="pframe"><iframe id="ytFrame" title="試合動画" src="' + PLAYER_URL + id + '" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>';
}
window.addEventListener('message', (ev) => {
  if (ev.origin !== PLAYER_ORIGIN) return;
  try {
    const d = typeof ev.data === 'string' ? JSON.parse(ev.data) : null;
    if (d && d.event === 'coachTime' && typeof d.currentTime === 'number') ytTime = d.currentTime;
    if (d && d.event === 'coachState' && typeof d.state === 'number') { ytState = d.state; renderSceneBtn(); }
  } catch (e) { /* プレーヤー以外からのメッセージは無視する */ }
});
function ytCommand(func, args) {
  const f = document.getElementById('ytFrame');
  if (f && f.contentWindow) { try { f.contentWindow.postMessage(JSON.stringify({ event: 'coachCmd', func, args: args || [] }), PLAYER_ORIGIN); } catch (e) { /* noop */ } }
}
function jumpToVideo(g, vsec) {
  const id = ytId(g.video.url);
  if (!id) { toast('先にYouTubeのURLを保存してください'); return; }
  const sec = Math.max(0, Math.round(vsec));
  // YouTubeアプリやブラウザへは飛ばさず、アプリ内のプレーヤーでその場面から再生する
  const onVideo = curTab === 'video' && !document.getElementById('view-game').classList.contains('hidden');
  if (onVideo) {
    // すでに動画タブにいるなら、再生位置を動かすだけ（画面の組み直しやスクロールはしない）
    ytCommand('seekTo', [sec, true]);
    ytCommand('playVideo');
    ytState = 1; renderSceneBtn();
    return;
  }
  showView('view-game');
  switchTab('video');
  requestAnimationFrame(() => {
    ytCommand('seekTo', [sec, true]);
    ytCommand('playVideo');
    ytState = 1; renderSceneBtn();
    window.scrollTo(0, 0);
  });
}
function sceneTitle(g, vsec) { return (g.sceneTitles || {})[String(vsec)] || ''; }
function sceneLink(g, vsec) {
  const id = ytId(g.video.url);
  return id ? 'https://youtu.be/' + id + '?t=' + Math.max(0, Math.round(vsec)) : null;
}
function openExternal(url) {
  if (window.AndroidLink) window.AndroidLink.open(url); else window.open(url, '_blank');
}
function momentKey(m) { return m.eventId ? 'e' + m.eventId : 's' + m.sceneVsec; }
function buildMoments(g) {
  const moments = [];
  for (const e of g.events) if (e.vsec != null) moments.push({ vsec: e.vsec, label: qLabel(e.q) + ' ' + evLabel(e, g), eventId: e.id, cc: evCommentCount(g, e.id) });
  const seen = new Set();
  const tops = g.comments.filter(c => c.target === 'scene' && !c.parentId).sort((a, b) => a.ts - b.ts);
  for (const c of tops) {
    if (seen.has(c.vsec)) continue;
    seen.add(c.vsec);
    moments.push({
      vsec: c.vsec, sceneVsec: c.vsec,
      title: sceneTitle(g, c.vsec),
      preview: c.text || stampLabel(c.stamp) || '',
      cc: commentsFor(g, x => x.target === 'scene' && x.vsec === c.vsec).length
    });
  }
  moments.sort((a, b) => a.vsec - b.vsec);
  return moments;
}
function renderMoments(g) {
  const moments = buildMoments(g);
  const ml = document.getElementById('momentList');
  ml.innerHTML = moments.length ? moments.map(m => {
    const link = sceneLink(g, m.vsec);
    const head = m.title
      ? '<b class="mtitle">' + esc(m.title) + '</b>'
      : (m.label ? esc(m.label) : '');
    return '<div class="moment-row" data-mkey="' + momentKey(m) + '"><span class="tm">' + fmtVideo(m.vsec) + '</span>' +
      '<span class="lb">' + head +
      (link ? ' <button class="vlink" title="その場面の動画リンクを開く">動画リンク</button>' : '') +
      (m.preview ? '<span class="mprev">' + esc(m.preview) + '</span>' : '') +
      '</span>' +
      '<button class="cbtn jump-c">コメント' + (m.cc ? ' ' + m.cc : '') + '</button>' +
      '<button class="jump">▶</button></div>';
  }).join('') : '<div class="note">まだ場面がありません。動画を見ながら、下の「その場面にコメント」で時刻を入れると、ここへ並びます。</div>';
  for (const row of ml.querySelectorAll('[data-mkey]')) {
    const m = moments.find(x => momentKey(x) === row.dataset.mkey);
    if (!m) continue;
    row.querySelector('.jump').addEventListener('click', () => jumpToVideo(g, m.vsec));
    const vl = row.querySelector('.vlink');
    if (vl) vl.addEventListener('click', () => { const u = sceneLink(g, m.vsec); if (u) openExternal(u); });
    row.querySelector('.jump-c').addEventListener('click', () => {
      if (m.eventId) toggleInlineThread(row, 'm:' + momentKey(m), { kind: 'event', gameId: g.id, eventId: m.eventId });
      else toggleInlineThread(row, 'm:' + momentKey(m), { kind: 'scene', gameId: g.id, vsec: m.sceneVsec });
    });
  }
}
function refreshMomentButton(g, mkey) {
  const row = document.querySelector('[data-mkey="' + mkey + '"]');
  if (!row) return;
  const m = buildMoments(g).find(x => momentKey(x) === mkey);
  if (m) row.querySelector('.jump-c').textContent = 'コメント' + (m.cc ? ' ' + m.cc : '');
}
function refreshEvButtons(g, eventId) {
  const cnt = evCommentCount(g, eventId);
  for (const b of document.querySelectorAll('#recentList [data-thread="' + eventId + '"]')) {
    b.textContent = 'コメント' + (cnt ? ' ' + cnt : '');
  }
}
function updateGameCommentCount(g) {
  const gc = commentsFor(g, c => c.target === 'game').length;
  document.getElementById('gameCommentCount').textContent = gc ? 'コメント ' + gc + ' 件あります' : 'まだコメントはありません';
}
function renderVideo() {
  const g = game(); if (!g) return;
  closeThreadIfInside(document.getElementById('tab-video'));
  document.getElementById('videoUrl').value = g.video.url || '';
  setupPlayer(g);
  renderMoments(g);
  updateGameCommentCount(g);
}
function chaptersText(g) {
  const lines = [];
  const scenes = g.comments.filter(c => c.target === 'scene' && !c.parentId).sort((a, b) => (a.vsec || 0) - (b.vsec || 0));
  for (const c of scenes) lines.push(fmtVideo(c.vsec || 0) + ' ' + (sceneTitle(g, c.vsec) || (c.stamp ? stampLabel(c.stamp) : (c.text || '場面').slice(0, 24))));
  return lines.join('\n');
}

/* ---------- スレッド（その場で開く） ---------- */
function threadTargetComments(g, ctx) {
  if (ctx.kind === 'event') return commentsFor(g, c => c.target === 'event' && c.eventId === ctx.eventId);
  if (ctx.kind === 'scene') return commentsFor(g, c => c.target === 'scene' && c.vsec === ctx.vsec);
  if (ctx.kind === 'player') return commentsFor(g, c => c.target === 'player' && c.no === ctx.no);
  return commentsFor(g, c => c.target === 'game');
}
function stampLabel(s) { return s === 'nice' ? 'ナイスプレー！' : s === 'important' ? 'ここ大事' : s === 'fix' ? '次はここを直そう' : ''; }
function ctxKey(ctx) { return [ctx.kind, ctx.gameId, ctx.eventId || '', ctx.vsec != null ? ctx.vsec : '', ctx.no || ''].join(':'); }
function threadPanelEl() {
  if (!inlinePanel) {
    inlinePanel = document.createElement('div');
    inlinePanel.id = 'inlineThread';
    inlinePanel.className = 'ithread-panel';
  }
  return inlinePanel;
}
function anchorByKey(key) {
  if (!key) return null;
  const [tag, rest] = [key.slice(0, 2), key.slice(2)];
  if (tag === 'f:') return document.querySelector('[data-cid="' + rest + '"]');
  if (tag === 'm:') return document.querySelector('[data-mkey="' + rest + '"]');
  if (tag === 'r:') { const b = document.querySelector('#recentList [data-thread="' + rest + '"]'); return b ? b.closest('.evrow') : null; }
  if (tag === 'p:') return document.getElementById('btnPlayerThread');
  if (tag === 'v:') {
    if (rest === 'vplayer') return document.querySelector('#tab-video .vplayer');
    return document.getElementById(rest);
  }
  return null;
}
function closeInlineThread() {
  if (inlinePanel) inlinePanel.remove();
  inlinePanel = null; inlineCtx = null; inlineAnchorKey = null; inlStamp = null; inlReplyTo = null;
}
function closeThreadIfInside(el) {
  if (inlinePanel && el && el.contains(inlinePanel)) closeInlineThread();
  else if (inlinePanel && !inlinePanel.isConnected) { inlinePanel = null; inlineCtx = null; inlineAnchorKey = null; inlStamp = null; inlReplyTo = null; }
}
function toggleInlineThread(anchor, anchorKey, ctx) {
  if (inlinePanel && inlinePanel.isConnected && inlineCtx && ctxKey(inlineCtx) === ctxKey(ctx)) { closeInlineThread(); return; }
  openInlineThread(anchor, anchorKey, ctx);
}
function openInlineThread(anchor, anchorKey, ctx) {
  if (!anchor) return;
  const panel = threadPanelEl();
  inlineCtx = ctx; inlineAnchorKey = anchorKey; inlStamp = null; inlReplyTo = null;
  anchor.after(panel);
  renderInlineThread();
}
/* 一覧だけを描き直すとき、開いているパネルは外して同じ行の下へ戻す（画面がガタつかないように） */
function rerenderListPreservingPanel(listEl, renderFn) {
  if (inlinePanel && listEl && listEl.contains(inlinePanel)) {
    const key = inlineAnchorKey;
    inlinePanel.remove();
    renderFn();
    const a = anchorByKey(key);
    if (a) a.after(inlinePanel); else closeInlineThread();
  } else {
    renderFn();
  }
}
function threadTitle(g, ctx) {
  let title = '', vsec = null;
  if (ctx.kind === 'event') {
    const e = g.events.find(x => x.id === ctx.eventId);
    title = e ? qLabel(e.q) + ' ' + fmtClock(e.remain) + '　' + evLabel(e, g) : '（削除された記録）';
    if (e) vsec = e.vsec;
  } else if (ctx.kind === 'scene') {
    const st = sceneTitle(g, ctx.vsec);
    title = st ? fmtVideo(ctx.vsec) + ' ' + st : '動画 ' + fmtVideo(ctx.vsec) + ' の場面';
    vsec = ctx.vsec;
  } else if (ctx.kind === 'player') {
    title = ctx.no + '番へのコメント';
  } else {
    title = '試合全体へのコメント';
  }
  return { title, vsec };
}
function renderInlineThread() {
  const panel = inlinePanel; if (!panel || !inlineCtx) return;
  const g = DB.games.find(x => x.id === inlineCtx.gameId);
  if (!g) { closeInlineThread(); return; }
  const t = threadTitle(g, inlineCtx);
  const all = threadTargetComments(g, inlineCtx).sort((a, b) => a.ts - b.ts);
  const tops = all.filter(c => !c.parentId);
  const msgHtml = (c, isReply) =>
    '<div class="msg' + (isReply ? ' reply' : '') + '"><div class="av">' + esc((c.author || 'コ').slice(0, 1)) + '</div>' +
    '<div class="bubble"><div class="who">' + esc(c.author || 'コーチ') + '<span>' + new Date(c.ts).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + '</span></div>' +
    (c.text ? '<div class="txt">' + esc(c.text) + '</div>' : '') +
    (c.stamp ? '<span class="stampchip ' + c.stamp + '">' + stampLabel(c.stamp) + '</span>' : '') +
    '<br><button class="rpl" data-reply="' + c.id + '">返信する</button></div></div>';
  const html = [];
  for (const c of tops) {
    html.push(msgHtml(c, false));
    for (const r of all.filter(x => x.parentId === c.id)) html.push(msgHtml(r, true));
  }
  panel.innerHTML =
    '<div class="thread-head"><div class="mt">' + esc(t.title) + '</div>' +
    (t.vsec != null && g.video.url ? '<button class="jump" id="inlJump">▶ ' + fmtVideo(t.vsec) + '</button>' : '') +
    '<button class="iclose" aria-label="閉じる">×</button></div>' +
    (inlineCtx.kind === 'scene'
      ? '<div class="title-edit"><input class="ititle" type="text" placeholder="場面のタイトル（例：ピックのところ）" value="' + esc(sceneTitle(g, inlineCtx.vsec)) + '"><button class="btn-mini" id="inlTitleSave">タイトル保存</button></div>'
      : '') +
    '<div class="thread-list">' + (html.length ? html.join('') : '<div class="empty">まだコメントがありません。<br>下の欄から最初のコメントをどうぞ。</div>') + '</div>' +
    '<div class="thread-input"><div class="stamps">' +
    '<button class="stamp nice" data-stamp="nice">ナイスプレー！</button>' +
    '<button class="stamp imp" data-stamp="important">ここ大事</button>' +
    '<button class="stamp fix" data-stamp="fix">次はここを直そう</button></div>' +
    '<div class="inrow"><input class="itext" type="text" placeholder="コメントを書く…"><button class="btn-mic" id="inlMic" title="音声入力">🎤</button><button class="btn-send" id="inlSend">投稿</button></div>' +
    '<div class="reply-note inote"></div></div>';
  const jb = document.getElementById('inlJump');
  if (jb) jb.addEventListener('click', () => jumpToVideo(g, t.vsec));
  const tsBtn = document.getElementById('inlTitleSave');
  if (tsBtn) tsBtn.addEventListener('click', () => {
    const v = panel.querySelector('.ititle').value.trim();
    if (!g.sceneTitles) g.sceneTitles = {};
    if (v) g.sceneTitles[String(inlineCtx.vsec)] = v; else delete g.sceneTitles[String(inlineCtx.vsec)];
    g.updatedAt = new Date().toISOString(); saveDB();
    renderInlineThread();
    rerenderListPreservingPanel(document.getElementById('momentList'), () => renderMoments(g));
    toast('タイトルを保存しました');
  });
  panel.querySelector('.iclose').addEventListener('click', closeInlineThread);
  for (const b of panel.querySelectorAll('[data-reply]')) b.addEventListener('click', () => {
    const target = all.find(c => c.id === b.dataset.reply);
    if (!target) return;
    inlReplyTo = target.parentId || target.id; // 返信への返信も、いちばん上のコメントへの返信として付ける
    const note = panel.querySelector('.inote');
    note.innerHTML = '「' + esc(target.author || '') + '」さんへの返信中 <button class="icancel">やめる</button>';
    note.querySelector('.icancel').addEventListener('click', () => { inlReplyTo = null; note.innerHTML = ''; });
    panel.querySelector('.itext').focus({ preventScroll: true });
  });
  for (const b of panel.querySelectorAll('.stamp')) b.addEventListener('click', () => {
    inlStamp = inlStamp === b.dataset.stamp ? null : b.dataset.stamp;
    for (const x of panel.querySelectorAll('.stamp')) x.classList.toggle('sel', x.dataset.stamp === inlStamp);
  });
  document.getElementById('inlSend').addEventListener('click', postInlineComment);
  document.getElementById('inlMic').addEventListener('click', startCommentVoice);
}

/* ---------- コメントの音声入力（AndroidVoice ブリッジ） ---------- */
function voiceAvailable() {
  return !!(window.AndroidVoice && typeof window.AndroidVoice.startRecognition === 'function');
}
function startCommentVoice() {
  const btn = document.getElementById('inlMic');
  if (!voiceAvailable()) { toast('音声入力はアプリでのみ使えます'); return; }
  if (btn) btn.classList.add('on');
  toast('音声入力中…話してください');
  try {
    window.AndroidVoice.startRecognition();
  } catch (e) {
    if (btn) btn.classList.remove('on');
    toast('音声入力を開始できませんでした');
  }
}
window.onVoiceResult = function (text) {
  const btn = document.getElementById('inlMic'); if (btn) btn.classList.remove('on');
  if (!inlinePanel) return;
  const inp = inlinePanel.querySelector('.itext'); if (!inp) return;
  inp.value = (inp.value || '') + String(text || '');
  inp.focus({ preventScroll: true });
};
window.onVoiceError = function (code) {
  const btn = document.getElementById('inlMic'); if (btn) btn.classList.remove('on');
  if (code === -1) toast('マイクの許可が必要です');
  else if (code === -2) toast('この端末では音声認識が使えません');
  else toast('聞き取れませんでした。もう一度お試しください');
};
function postInlineComment() {
  const panel = inlinePanel; if (!panel || !inlineCtx) return;
  const g = DB.games.find(x => x.id === inlineCtx.gameId); if (!g) return;
  const text = panel.querySelector('.itext').value.trim();
  if (!text && !inlStamp) { toast('コメントを入力してください'); return; }
  const author = DB.settings.author || 'コーチ';
  const posted = {
    id: uid(), parentId: inlReplyTo, author, text, stamp: inlStamp, ts: Date.now(),
    target: inlineCtx.kind === 'event' ? 'event' : inlineCtx.kind,
    eventId: inlineCtx.eventId || null, no: inlineCtx.no || null, vsec: inlineCtx.vsec != null ? inlineCtx.vsec : null
  };
  g.comments.push(posted);
  g.updatedAt = new Date().toISOString(); saveDB();
  inlStamp = null; inlReplyTo = null;
  renderInlineThread();
  /* 画面全体は描き直さず、変わった件数の表示だけをその場で直す */
  if (inlineCtx.kind === 'scene') {
    rerenderListPreservingPanel(document.getElementById('momentList'), () => renderMoments(g));
  }
  if (inlineCtx.kind === 'event') {
    refreshEvButtons(g, inlineCtx.eventId);
    refreshMomentButton(g, 'e' + inlineCtx.eventId);
  }
  if (inlineCtx.kind === 'game') updateGameCommentCount(g);
  toast('投稿しました');
}

/* ---------- 設定・共有画面 ---------- */
function renderConfig() {
  const g = game(); if (!g) return;
  document.getElementById('cfgDate').value = g.date || '';
  document.getElementById('cfgTitle').value = g.title || '';
  document.getElementById('cfgOwn').value = g.ownTeam || '';
  document.getElementById('cfgOpp').value = g.opponent || '';
  document.getElementById('cfgVenue').value = g.venue || '';
  document.getElementById('cfgQLen').value = String(g.qLen || 6);
  renderRosterEdit();
}
function renderRosterEdit() {
  const g = game(); if (!g) return;
  const wrap = document.getElementById('rosterEdit');
  wrap.innerHTML = g.roster.map((p, i) =>
    '<div class="roster-row"><input class="rno" data-i="' + i + '" value="' + esc(p.no) + '" placeholder="背番号">' +
    '<input class="rname" data-i="' + i + '" value="' + esc(p.name || '') + '" placeholder="名前（任意）">' +
    '<button class="btn-mini rdel" data-del-i="' + i + '">削除</button></div>'
  ).join('') || '<div class="note">選手がいません。「選手を追加」から登録してください（先頭の5人が先発として扱われます）。</div>';
  for (const inp of wrap.querySelectorAll('.rno')) inp.addEventListener('change', () => { g.roster[+inp.dataset.i].no = inp.value.trim(); saveDB(); });
  for (const inp of wrap.querySelectorAll('.rname')) inp.addEventListener('change', () => { g.roster[+inp.dataset.i].name = inp.value.trim(); saveDB(); });
  for (const b of wrap.querySelectorAll('[data-del-i]')) b.addEventListener('click', () => {
    g.roster.splice(+b.dataset.delI, 1); saveDB(); renderRosterEdit();
  });
}

/* ---------- 書き出し・取り込み ---------- */
function b64encode(str) { return btoa(unescape(encodeURIComponent(str))); }
function shareOrSaveFile(name, json, share) {
  const b64 = b64encode(json);
  if (share && window.AndroidShare) { window.AndroidShare.shareFile(b64, name, 'application/json'); return; }
  if (window.AndroidSave) { window.AndroidSave.saveFile(b64, name, 'application/json'); return; }
  const blob = new Blob([json], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function gameFileName(g) {
  const base = 'coach_' + (g.date || '') + '_' + (g.opponent || 'game');
  return base.replace(/[\\/:*?"<>|\s]+/g, '_') + '.json';
}
function exportGame(g, share) {
  const payload = { kind: 'kantan-douga-coach-game', ver: 1, exportedAt: new Date().toISOString(), game: g };
  shareOrSaveFile(gameFileName(g), JSON.stringify(payload), share);
}
function importData(text) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { toast('ファイルを読み取れませんでした'); return; }
  if (obj && (obj.kind === 'kantan-douga-coach-game' || obj.kind === 'kantan-stats-game') && obj.game) {
    const inc = obj.game;
    const ex = DB.games.find(g => g.id === inc.id);
    if (ex) {
      const evIds = new Set(ex.events.map(e => e.id));
      for (const e of inc.events) if (!evIds.has(e.id)) ex.events.push(e);
      ex.events.sort((a, b) => a.seq - b.seq);
      const cmIds = new Set(ex.comments.map(c => c.id));
      let added = 0;
      for (const c of inc.comments) if (!cmIds.has(c.id)) { ex.comments.push(c); added++; }
      if ((inc.updatedAt || '') > (ex.updatedAt || '')) {
        for (const k of ['date', 'title', 'ownTeam', 'opponent', 'venue', 'qLen', 'roster', 'video', 'sceneTitles', 'finished']) if (inc[k] !== undefined) ex[k] = inc[k];
        ex.updatedAt = inc.updatedAt;
      }
      saveDB(); toast('取り込みました（新しいコメント ' + added + ' 件）');
    } else {
      DB.games.push(inc); saveDB(); toast('試合を取り込みました');
    }
    if (curGameId) { renderGameHead(); switchTab(curTab); } else renderHome();
    return;
  }
  if (obj && (obj.kind === 'kantan-douga-coach-backup' || obj.kind === 'kantan-stats-backup') && obj.db && obj.db.games) {
    if (!confirm('全データをバックアップの内容で置き換えます。よろしいですか？')) return;
    DB = obj.db; saveDB(); curGameId = null; showView('view-home'); renderHome();
    toast('バックアップを復元しました');
    return;
  }
  toast('対応していないファイルです');
}
window.onBackupFile = function (text) { importData(text); };
window.onBackupError = function () { /* キャンセル時は何もしない */ };
function pickImportFile() {
  if (window.AndroidBackup) { window.AndroidBackup.pickBackup(); return; }
  document.getElementById('filePicker').click();
}

/* ---------- サンプル試合 ---------- */
function makeSample() {
  const roster = ['4', '5', '6', '7', '9', '11', '13', '15'].map(no => ({ no, name: '' }));
  const g = newGame({
    date: '2026-11-29', title: '練習試合', ownTeam: 'さくら', opponent: 'ひまわり', venue: 'みどり体育館',
    roster, video: { url: '' }, sceneTitles: { '845': '速攻の場面', '1300': '戻りの場面' }
  });
  const evs = [
    ['shot2', '4', 1, 1, 352], ['shot3', '7', 0, 1, 330], ['shot2', '7', 1, 1, 300],
    ['reb', '4', null, 1, 296], ['shot2', '9', 1, 1, 250], ['pf', '11', null, 1, 230],
    ['shot3', '9', 1, 2, 340], ['ast', '7', null, 2, 338], ['shot2', '11', 1, 2, 290],
    ['stl', '9', null, 2, 260], ['shot2', '9', 1, 2, 255], ['ft', '4', 1, 2, 200],
    ['shot2', '7', 1, 3, 330], ['shot3', '7', 1, 3, 312], ['reb', '15', null, 3, 300],
    ['shot2', '15', 0, 3, 280], ['shot2', '4', 1, 3, 240]
  ];
  evs.forEach((a, i) => {
    g.events.push({ id: uid() + i, seq: i + 1, q: a[3], remain: a[4], vsec: null, team: 'own', no: a[1], type: a[0], made: a[2] === 1, dir: null });
  });
  const opp = [[1, 'shot2', 340], [1, 'shot3', 280], [2, 'shot2', 320], [2, 'shot2', 240], [3, 'shot2', 300], [3, 'ft', 210]];
  opp.forEach((a, i) => {
    g.events.push({ id: uid() + 'o' + i, seq: 100 + i, q: a[0], remain: a[2], vsec: null, team: 'opp', no: null, type: a[1], made: true, dir: null });
  });
  g.events.sort((a, b) => a.seq - b.seq);
  const e7 = g.events.find(e => e.no === '7' && e.type === 'shot3' && e.made);
  const cNiceId = uid() + 'c1';
  g.comments.push({ id: cNiceId, parentId: null, author: '監督', text: 'いいシュートフォーム！次も同じタイミングで狙おう', stamp: 'nice', ts: Date.now() - 3600000, target: 'event', eventId: e7.id, no: null, vsec: null });
  g.comments.push({ id: uid() + 'c2', parentId: cNiceId, author: '7番', text: '分かりました！次の試合でも狙います', stamp: null, ts: Date.now() - 3500000, target: 'event', eventId: e7.id, no: null, vsec: null });
  g.comments.push({ id: uid() + 'c5', parentId: null, author: '監督', text: 'ここ、9番がよく走って決めた場面です', stamp: 'nice', ts: Date.now() - 3450000, target: 'scene', eventId: null, no: null, vsec: 845 });
  g.comments.push({ id: uid() + 'c3', parentId: null, author: '監督', text: 'ここの戻りが遅れた場面です。次はここを直そう', stamp: 'fix', ts: Date.now() - 3400000, target: 'scene', eventId: null, no: null, vsec: 1300 });
  g.comments.push({ id: uid() + 'c4', parentId: null, author: '監督', text: 'みんな最後までよく走りました。動画で一緒に振り返ろう', stamp: null, ts: Date.now() - 3300000, target: 'game', eventId: null, no: null, vsec: null });
  g.clock = { q: 3, remain: 240, running: false, stamp: 0 };
  saveDB();
  return g;
}

/* ---------- イベント配線 ---------- */
function init() {
  renderHome();
  document.getElementById('btnNewGame').addEventListener('click', () => {
    const g = newGame();
    openGame(g.id); switchTab('config');
    toast('試合を作りました。まず試合情報と名簿を入れてください');
  });
  document.getElementById('btnSample').addEventListener('click', () => {
    const g = makeSample(); renderHome(); openGame(g.id);
    toast('サンプル試合を作りました');
  });
  document.getElementById('btnAuthorSave').addEventListener('click', () => {
    DB.settings.author = document.getElementById('authorName').value.trim(); saveDB(); toast('表示名を保存しました');
  });
  document.getElementById('btnBackupExport').addEventListener('click', () => {
    shareOrSaveFile('douga-coach-backup.json', JSON.stringify({ kind: 'kantan-douga-coach-backup', ver: 1, exportedAt: new Date().toISOString(), db: DB }), false);
  });
  document.getElementById('btnBackupImport').addEventListener('click', pickImportFile);
  document.getElementById('filePicker').addEventListener('change', (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    const r = new FileReader(); r.onload = () => importData(String(r.result)); r.readAsText(f);
    ev.target.value = '';
  });

  document.getElementById('btnBackHome').addEventListener('click', () => { curGameId = null; showView('view-home'); renderHome(); });
  for (const b of document.querySelectorAll('#gameTabs button')) b.addEventListener('click', () => switchTab(b.dataset.tab));

  /* 記録 */
  document.getElementById('clkToggle').addEventListener('click', () => {
    const g = game(); if (!g) return;
    if (g.clock.running) { g.clock.remain = clockRemain(g); g.clock.running = false; }
    else { g.clock.stamp = Date.now(); g.clock.running = true; }
    saveDB(); renderRecord();
  });
  document.getElementById('clkMinus').addEventListener('click', () => { const g = game(); g.clock.remain = Math.max(0, clockRemain(g) - 10); g.clock.stamp = Date.now(); saveDB(); renderRecord(); });
  document.getElementById('clkPlus').addEventListener('click', () => { const g = game(); g.clock.remain = clockRemain(g) + 10; g.clock.stamp = Date.now(); saveDB(); renderRecord(); });
  for (const b of document.querySelectorAll('[data-act]')) b.addEventListener('click', () => {
    const g = game(); if (!g) return;
    if (!selPlayer) { toast('先に選手を選んでください'); return; }
    const [type, arg] = b.dataset.act.split(':');
    if (type === 'sub') addEvent({ team: 'own', no: selPlayer, type: 'sub', dir: arg });
    else if (type === 'shot2' || type === 'shot3' || type === 'ft') addEvent({ team: 'own', no: selPlayer, type, made: arg === '1' });
    else addEvent({ team: 'own', no: selPlayer, type });
  });
  for (const b of document.querySelectorAll('[data-opp]')) b.addEventListener('click', () => {
    const t = b.dataset.opp;
    if (t === 'pf') addEvent({ team: 'opp', type: 'pf' });
    else addEvent({ team: 'opp', type: t, made: true });
  });
  document.getElementById('btnUndo').addEventListener('click', () => {
    const g = game(); if (!g || !g.events.length) return;
    g.events.pop(); g.updatedAt = new Date().toISOString(); saveDB(); renderRecord(); toast('1つ戻しました');
  });
  document.getElementById('btnNextQ').addEventListener('click', () => {
    const g = game(); if (!g) return;
    g.clock.q += 1; g.clock.remain = (g.qLen || 6) * 60; g.clock.running = false;
    saveDB(); renderRecord(); toast(qLabel(g.clock.q) + ' になりました');
  });
  document.getElementById('btnFinish').addEventListener('click', () => {
    const g = game(); if (!g) return;
    if (!g.finished && !confirm('試合終了にしますか？')) return;
    g.finished = !g.finished;
    if (g.finished) { g.clock.running = false; }
    g.updatedAt = new Date().toISOString(); saveDB(); renderGameHead(); renderRecord();
  });

  /* 動画 */
  document.getElementById('btnVideoSave').addEventListener('click', () => {
    const g = game(); g.video.url = document.getElementById('videoUrl').value.trim();
    g.updatedAt = new Date().toISOString(); saveDB(); renderVideo(); toast('動画URLを保存しました');
  });
  document.getElementById('btnVideoOpen').addEventListener('click', () => {
    const g = game(); if (!g.video.url) { toast('URLが未保存です'); return; }
    if (window.AndroidLink) window.AndroidLink.open(g.video.url); else window.open(g.video.url, '_blank');
  });
  document.getElementById('btnSceneNow').addEventListener('click', () => {
    const g = game(); if (!g) return;
    if (!ytId(g.video.url)) { toast('先に動画のURLを保存してください'); return; }
    if (ytState === 2 || ytState === 0) {
      // 止まっている間は「再開」ボタンになる
      ytCommand('playVideo');
      ytState = 1; renderSceneBtn();
      return;
    }
    ytCommand('pauseVideo');
    ytState = 2; renderSceneBtn();
    if (ytTime == null) { toast('止めた位置が取れませんでした。下の欄に時刻を入れてください'); return; }
    openInlineThread(document.querySelector('#tab-video .vplayer'), 'v:vplayer', { kind: 'scene', gameId: g.id, vsec: Math.floor(ytTime) });
    inlinePanel.querySelector('.itext').focus({ preventScroll: true });
  });
  document.getElementById('btnChapters').addEventListener('click', () => {
    const g = game(); const txt = chaptersText(g);
    if (!txt) { toast('場面がまだありません'); return; }
    if (window.AndroidShare) window.AndroidShare.shareText(txt);
    else if (navigator.clipboard) { navigator.clipboard.writeText(txt); toast('チャプターをコピーしました'); }
  });
  document.getElementById('btnSceneComment').addEventListener('click', () => {
    const g = game(); const sec = parseTimeStr(document.getElementById('sceneTime').value);
    if (sec == null) { toast('時刻を「12:34」の形で入れてください'); return; }
    openInlineThread(document.getElementById('scenePanel'), 'v:scenePanel', { kind: 'scene', gameId: g.id, vsec: sec });
    inlinePanel.querySelector('.itext').focus({ preventScroll: true });
  });
  document.getElementById('btnGameThread').addEventListener('click', () => {
    const g = game(); toggleInlineThread(document.getElementById('gameCommentPanel'), 'v:gameCommentPanel', { kind: 'game', gameId: g.id });
  });

  /* 選手ページ */
  document.getElementById('btnBackGame').addEventListener('click', () => { showView('view-game'); switchTab('stats'); });

  /* 設定・共有 */
  document.getElementById('btnCfgSave').addEventListener('click', () => {
    const g = game(); if (!g) return;
    g.date = document.getElementById('cfgDate').value || g.date;
    g.title = document.getElementById('cfgTitle').value.trim();
    g.ownTeam = document.getElementById('cfgOwn').value.trim();
    g.opponent = document.getElementById('cfgOpp').value.trim();
    g.venue = document.getElementById('cfgVenue').value.trim();
    const ql = parseInt(document.getElementById('cfgQLen').value, 10);
    if (ql && ql !== g.qLen) { g.qLen = ql; if (g.clock.q === 1 && !g.events.length) g.clock.remain = ql * 60; }
    g.updatedAt = new Date().toISOString(); saveDB(); renderGameHead(); toast('保存しました');
  });
  document.getElementById('btnRosterAdd').addEventListener('click', () => {
    const g = game(); g.roster.push({ no: '', name: '' }); saveDB(); renderRosterEdit();
  });
  document.getElementById('btnRosterLibSave').addEventListener('click', () => {
    const g = game(); DB.rosterLib = g.roster.filter(p => p.no).map(p => ({ no: p.no, name: p.name || '' }));
    saveDB(); toast('名簿を保存しました');
  });
  document.getElementById('btnRosterLibLoad').addEventListener('click', () => {
    const g = game();
    if (!DB.rosterLib.length) { toast('保存した名簿がありません'); return; }
    if (g.roster.length && !confirm('今の名簿を、保存した名簿で置き換えますか？')) return;
    g.roster = DB.rosterLib.map(p => ({ no: p.no, name: p.name || '' })); saveDB(); renderRosterEdit(); toast('名簿を読み込みました');
  });
  document.getElementById('btnGameShare').addEventListener('click', () => exportGame(game(), true));
  document.getElementById('btnGameSave').addEventListener('click', () => exportGame(game(), false));
  document.getElementById('btnGameImport').addEventListener('click', pickImportFile);
  document.getElementById('btnGameDelete').addEventListener('click', () => {
    const g = game(); if (!g) return;
    if (!confirm('この試合のデータをすべて削除します。よろしいですか？')) return;
    DB.games = DB.games.filter(x => x.id !== g.id); saveDB();
    curGameId = null; showView('view-home'); renderHome(); toast('削除しました');
  });
}
document.addEventListener('DOMContentLoaded', init);
