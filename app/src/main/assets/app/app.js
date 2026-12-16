'use strict';
/* かんたん動画コーチ — 動画に指導コメントを入れて、選手と意思疎通するアプリ
   データは localStorage（キー basketball-stats）に保存する。
   全データのバックアップ書き出し・取り込みと、コメントのリンク/QR共有がある。
   共有はサーバーを使わず、試合データを圧縮してURL（とQRコード）に入れる方式。 */

const LS_KEY = 'basketball-stats';
const APP_VERSION = '50.0';
const APP_VERSION_CODE = 50;
/* 試合の保管・表示上限（スコアシートアプリの200件保管にそろえる）。
   一覧は既定で直近20件だけ出し、設定で変えられる。検索中は
   上限を超えた古い試合も含め、合う試合をすべて出す。 */
const GAME_MAX = 200;
const LIST_LIMIT_OPTIONS = [10, 20, 50, 0]; // 0 = すべて
const LIST_LIMIT_DEFAULT = 20;

let lastSavedJson = null; // 変更が無いときは書き直さない（古い内容での上書き防止）
let DB = loadDB();
try { lastSavedJson = JSON.stringify(DB); } catch (e) { /* noop */ }
let curGameId = null;      // 開いている試合
let curTab = 'record';
let homeTab = 'games';   // ホームのタブ（試合一覧／設定）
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
    if (raw) {
      const d = JSON.parse(raw);
      if (d && d.games) return d;
      throw new Error('bad db');
    }
  } catch (e) {
    // 読めないデータを上書きで消さないよう、控えを残してから始める
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw && !localStorage.getItem(LS_KEY + '-corrupt')) localStorage.setItem(LS_KEY + '-corrupt', raw);
    } catch (e2) { /* noop */ }
  }
  return { settings: { author: '' }, rosterLib: [], games: [] };
}
let saveWarnedAt = 0;
function saveDB() {
  try {
    const json = JSON.stringify(DB);
    if (json === lastSavedJson) return true;
    localStorage.setItem(LS_KEY, json);
    if (localStorage.getItem(LS_KEY) !== json) throw new Error('verify failed');
    lastSavedJson = json;
    return true;
  } catch (e) {
    // 保存できなかったことを黙って流さない（容量不足など）
    if (Date.now() - saveWarnedAt > 10000) {
      saveWarnedAt = Date.now();
      setTimeout(() => toast('保存できませんでした。端末の空き容量を確認し、設定からバックアップを書き出してください'), 0);
    }
    return false;
  }
}
/* 保存は操作のたびに同期的に行う（閉じる直前の保存は、古い内容で
   上書きする危険があるため行わない） */
/* 試合を変更したら更新時刻を進めて保存する（共有・マージの新旧判定に使う） */
function touchGame(g) { g.updatedAt = new Date().toISOString(); saveDB(); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function game() { return DB.games.find(g => g.id === curGameId) || null; }
/* 一覧の並び（新しい順）。日付が同じなら作成が新しいものを先に */
function sortedGames() {
  return [...DB.games].sort((a, b) => (String(b.date || '') + String(b.createdAt || ''))
    .localeCompare(String(a.date || '') + String(a.createdAt || '')));
}
function listLimit() {
  const v = DB.settings ? Number(DB.settings.listLimit) : NaN;
  return LIST_LIMIT_OPTIONS.includes(v) ? v : LIST_LIMIT_DEFAULT;
}
/* 新しい試合を count 件足す場所を空ける。上限200件を超える場合は、
   消える最古の試合を名前で示して確認を取り、了承されたときだけ消す。
   開いている試合は消さない。キャンセルされたら false。 */
function ensureRoomForGames(count) {
  const excess = DB.games.length + count - GAME_MAX;
  if (excess <= 0) return true;
  const victims = sortedGames().reverse().filter(g => g.id !== curGameId).slice(0, excess);
  if (victims.length < excess) return false;
  const names = victims.slice(0, 3).map(g => '・' + fmtDate(g.date) + ' ' + gameHeadLabel(g)).join('\n');
  const more = victims.length > 3 ? '\n・ほか' + (victims.length - 3) + '件' : '';
  if (!confirm('試合は最大' + GAME_MAX + '件まで保存できます。\n' +
      'このまま進めると、最も古い次の試合が削除されます。\n' + names + more +
      '\n\n削除して進めますか？（残したい場合は、先に設定からバックアップを書き出してください）')) return false;
  const ids = new Set(victims.map(g => g.id));
  DB.games = DB.games.filter(g => !ids.has(g.id));
  return true;
}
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
function fmtDate(dstr) {
  if (!dstr) return '';
  const p = dstr.split('-'); if (p.length !== 3) return dstr;
  return p[0] + '/' + p[1] + '/' + p[2];
}
/* 日付欄のテキスト表示（yyyy/mm/dd）をネイティブ入力と同期し、タップでピッカーを開く */
function syncDateText(dateId) {
  const text = document.getElementById(dateId + 'Text');
  if (text) text.value = fmtDate(document.getElementById(dateId).value);
}
function wireDateText(dateId) {
  const el = document.getElementById(dateId);
  const text = document.getElementById(dateId + 'Text');
  if (!el || !text) return;
  el.addEventListener('change', () => syncDateText(dateId));
  text.addEventListener('click', () => {
    try { el.showPicker(); } catch (e) { el.focus(); el.click(); }
  });
  syncDateText(dateId);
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
/* バナー広告は試合一覧（ホームの試合タブ）と試合情報タブの下だけに出す。
   動画・コメント画面や設定タブでは隠す（ネイティブ側 AndroidAd へ通知）。
   表示可否の判定はここに集約し、画面遷移のたびに現在の状態から決める。
   ブラウザ確認時などブリッジが無い環境では何もしない。 */
let curView = 'view-home';
function updateBannerVisibility() {
  const visible =
    (curView === 'view-home' && homeTab === 'games') ||
    (curView === 'view-game' && curTab === 'config');
  if (window.AndroidAd) {
    try { window.AndroidAd.setBannerVisible(visible); } catch (e) { /* 広告の失敗で本体を止めない */ }
  }
}
function showView(id) {
  curView = id;
  closeInlineThread();
  for (const v of ['view-home', 'view-game', 'view-player']) {
    document.getElementById(v).classList.toggle('hidden', v !== id);
  }
  window.scrollTo(0, 0);
  updateBannerVisibility();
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
  updateBannerVisibility();
  if (tab !== 'video') setListPop(false);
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

/* ホームの設定タブは試合が無くても常時使える（使い方・ポリシー・
   バージョン・背景・バックアップへの入口）。 */
function switchHomeTab(tab) {
  homeTab = tab;
  for (const b of document.querySelectorAll('#homeTabs button')) b.classList.toggle('on', b.dataset.htab === tab);
  for (const t of ['games', 'settings']) {
    document.getElementById('htab-' + t).classList.toggle('hidden', t !== tab);
  }
  updateBannerVisibility();
  window.scrollTo(0, 0);
}

/* ---------- ホーム ---------- */
/* 検索条件はキーワードと日付範囲を分けて持つ（v45）。
   キーワードはスペース区切りで、すべての言葉を含む試合だけ（AND）。
   日付は開始・終了のどちらか一方だけでもよい。 */
const gameSearch = { query: '', dateFrom: '', dateTo: '' };
function searchActive() {
  return !!(gameSearch.query.trim() || gameSearch.dateFrom || gameSearch.dateTo);
}
function gameSearchText(g) {
  const parts = [g.title || '', g.ownTeam || '', g.opponent || '', g.venue || '',
    ...Object.values(g.sceneTitles || {}),
    ...((g.video && g.video.videos) || []).map(v => v.title || ''),
    ...g.comments.map(c => (c.author || '') + ' ' + (c.text || '') + ' ' + stampLabel(c.stamp))];
  return parts.join(' ').toLowerCase();
}
function filterGames(games, cond) {
  const c = typeof cond === 'string' ? { query: cond } : (cond || {});
  const words = String(c.query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const from = c.dateFrom || '', to = c.dateTo || '';
  if (!words.length && !from && !to) return games;
  return games.filter(g => {
    if ((from || to) && !g.date) return false;
    if (from && g.date < from) return false;
    if (to && g.date > to) return false;
    if (!words.length) return true;
    const t = gameSearchText(g);
    return words.every(w => t.includes(w));
  });
}
window.__search = { filterGames, gameSearchText, gameSearch, searchActive };
window.__list = { GAME_MAX, LIST_LIMIT_OPTIONS, listLimit, sortedGames, ensureRoomForGames };
function renderHome() {
  document.getElementById('authorName').value = DB.settings.author || '';
  const limitSel = document.getElementById('listLimit');
  if (limitSel) limitSel.value = String(listLimit());
  const list = document.getElementById('gameList');
  const all = sortedGames();
  const matched = filterGames(all, gameSearch);
  // 検索中は上限を掛けない（古い試合も検索で見つけられるように）
  const limit = listLimit();
  const games = (searchActive() || !limit) ? matched : matched.slice(0, limit);
  const count = document.getElementById('gameCount');
  if (count) count.textContent = !all.length ? '' :
    searchActive() ? matched.length + '件見つかりました（全' + all.length + '件）'
    : games.length < all.length
      ? '最新' + games.length + '件を表示（全' + all.length + '件・最大' + GAME_MAX + '件保存）。古い試合は検索で見つけられます'
      : '全' + all.length + '件（最大' + GAME_MAX + '件保存）';
  const clear = document.getElementById('btnSearchClear');
  if (clear) clear.classList.toggle('hidden', !searchActive());
  const fs = document.getElementById('filterShare');
  if (fs) {
    const show = searchActive() && games.length > 0;
    fs.classList.toggle('hidden', !show);
    const btn = document.getElementById('btnFilterShareLink');
    if (btn) btn.textContent = '絞り込んだ' + games.length + '試合をまとめて共有';
    if (!show) document.getElementById('homeShareResult').classList.add('hidden');
  }
  if (!all.length) {
    list.innerHTML = '<div class="empty">まだ試合がありません。<br>「新しい試合」から作ってください。</div>';
    return;
  }
  if (!games.length) {
    list.innerHTML = '<div class="empty">条件に合う試合がありません。<br>キーワードや日付を変えて検索してください。</div>';
    return;
  }
  list.innerHTML = games.map(g => {
    const own = teamScore(g, 'own'), opp = teamScore(g, 'opp');
    const scoreTxt = g.events.length ? own + ' - ' + opp : '';
    const nc = g.comments.length;
    const latest = g.comments.length ? [...g.comments].sort((a, b) => b.ts - a.ts)[0] : null;
    const latestTxt = latest ? (latest.text || stampLabel(latest.stamp)) : '';
    return '<button class="game-card" data-open="' + g.id + '">' +
      '<div class="gt">' + esc(gameHeadLabel(g)) +
      (g.finished ? '<span class="badge">終了</span>' : '') + '</div>' +
      '<div class="gm">' + fmtDate(g.date) + (g.title && gameTeamLabel(g) ? '　' + esc(g.title) : '') + (g.venue ? '　' + esc(g.venue) : '') + '</div>' +
      '<div class="gs">' + [scoreTxt, nc ? 'コメント' + nc + '件' : '', g.video && g.video.url ? '動画あり' : ''].filter(Boolean).join('　') + '</div>' +
      (latest ? '<div class="gc">最新コメント：' + esc(latest.author || 'コーチ') + '「' + esc(latestTxt.length > 40 ? latestTxt.slice(0, 40) + '…' : latestTxt) + '」</div>' : '') +
      '</button>';
  }).join('');
  for (const b of list.querySelectorAll('[data-open]')) b.addEventListener('click', () => openGame(b.dataset.open));
}
/* チーム名は設定画面から外した（2026-12-09）。既存データのownTeam/opponentは
   残し、入っている試合だけ表示に使う。未入力なら大会名・試合名を見出しにする。 */
function gameTeamLabel(g) {
  if (!g.ownTeam && !g.opponent) return '';
  return (g.ownTeam || '自チーム') + ' vs ' + (g.opponent || '相手');
}
function gameHeadLabel(g) { return gameTeamLabel(g) || g.title || '試合'; }
function newGame() {
  if (!ensureRoomForGames(1)) return null;
  const today = new Date();
  const iso = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  const g = {
    id: uid(), date: iso, title: '', ownTeam: '', opponent: '', venue: '', qLen: 6,
    roster: [], events: [], comments: [],
    video: { url: '' }, sceneTitles: {},
    clock: { q: 1, remain: 360, running: false, stamp: 0 },
    finished: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  DB.games.push(g); saveDB();
  return g;
}

/* ---------- 試合ヘッダー ---------- */
function renderGameHead() {
  const g = game(); if (!g) return;
  document.getElementById('gameTitle').textContent = gameHeadLabel(g);
  document.getElementById('gameSub').textContent = fmtDate(g.date) +
    (g.title && gameTeamLabel(g) ? '　' + g.title : '') + (g.venue ? '　' + g.venue : '');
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
    chips.innerHTML = '<div class="note">名簿が未登録です。「試合情報」タブで選手を登録してください。</div>';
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
    touchGame(g); renderRecord();
  });
  for (const b of root.querySelectorAll('[data-jump]')) b.addEventListener('click', () => {
    const e = g.events.find(x => x.id === b.dataset.jump);
    if (e) jumpToVideo(g, e.vsec, e.vid || null);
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
  touchGame(g); renderRecord();
}

/* ---------- スタッツ画面 ---------- */
function statCardHtml(g, p) {
  const st = playerStats(g, p.no);
  return '<div class="pcard" data-player="' + esc(p.no) + '">' +
    '<div class="head"><div class="no">' + esc(p.no) + '番 <small>' + esc(p.name || '') + '</small></div>' +
    '<div class="pts">得点 <b>' + st.pts + '</b></div></div>' +
    '<div class="grid">' +
    '<div class="cell"><div class="k">リバウンド</div><div class="v">' + st.reb + '</div></div>' +
    '<div class="cell"><div class="k">アシスト</div><div class="v">' + st.ast + '</div></div>' +
    '<div class="cell"><div class="k">スティール</div><div class="v">' + st.stl + '</div></div>' +
    '<div class="cell"><div class="k">ファウル</div><div class="v">' + st.pf + '</div></div></div>' +
    '<div class="shots">シュート内訳　2P <b>' + st.m2 + '/' + st.a2 + '</b>　3P <b>' + st.m3 + '/' + st.a3 + '</b>　FT <b>' + st.mft + '/' + st.aft + '</b></div>' +
    '</div>';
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
  /* 選手ページ（view-player）への導線は当面外してある。openPlayer / renderPlayer は
     復活できるよう残してあるが、ここからは呼ばない。 */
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
/* YouTube URLの解析。単体動画（watch?v= / youtu.be / shorts / live）と
   プレイリスト（playlist?list= / watch?v=...&list=）の両方を受け付ける。
   試合データの video は {url, playlistId, videos:[{id,title}], currentId}。
   プレイリストの動画一覧は、プレーヤーページが知らせてきたものを保存する。 */
/* YouTubeの動画IDは英数字・「-」・「_」で、「-」や「_」で始まることもある。
   判定はこの1か所に集約する（場所ごとに違うと、共有取り込みで動画が
   落ちてコメントの対応が1個ずれる不具合になる。v32で修正） */
const YT_VIDEO_ID_RE = /^[\w-]{6,}$/;
function isYtVideoId(id) { return YT_VIDEO_ID_RE.test(id || ''); }
function parseYtUrl(url) {
  const out = { videoId: null, playlistId: null };
  if (!url) return out;
  const str = String(url).trim();
  let u = null;
  try { u = new URL(str); } catch (e) {
    try { u = new URL('https://' + str); } catch (e2) { /* URLでない */ }
  }
  if (u) {
    const list = u.searchParams.get('list');
    if (list && /^[\w-]{8,}$/.test(list)) out.playlistId = list;
    const v = u.searchParams.get('v');
    if (isYtVideoId(v)) out.videoId = v;
    if (!out.videoId) {
      const m = u.pathname.match(/\/(?:shorts|live|embed)\/([\w-]{6,})/);
      if (m) out.videoId = m[1];
      else if (/(^|\.)youtu\.be$/.test(u.hostname)) {
        const m2 = u.pathname.match(/^\/([\w-]{6,})/);
        if (m2) out.videoId = m2[1];
      }
    }
    return out;
  }
  const m = str.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{6,})/);
  if (m) out.videoId = m[1];
  const lm = str.match(/[?&]list=([\w-]{8,})/);
  if (lm) out.playlistId = lm[1];
  return out;
}
function ytId(url) { return parseYtUrl(url).videoId; }
function ytPlaylistId(url) { return parseYtUrl(url).playlistId; }
/* 保存済みデータ（旧版含む）の video を今の形に整える */
function normalizeVideo(g) {
  if (!g.video) g.video = { url: '' };
  const parsed = parseYtUrl(g.video.url);
  if (!g.video.playlistId && parsed.playlistId) g.video.playlistId = parsed.playlistId;
  if (!Array.isArray(g.video.videos)) g.video.videos = [];
  // 既存のオブジェクトは作り直さない。作り直すと、非同期でタイトルを
  // 取得中の処理が古いオブジェクトへ書いてしまい、タイトルが残らない
  g.video.videos = g.video.videos.filter(v => v && isYtVideoId(v.id));
  for (const v of g.video.videos) if (typeof v.title !== 'string') v.title = v.title || '';
  if (!g.video.currentId) g.video.currentId = parsed.videoId || (g.video.videos[0] && g.video.videos[0].id) || null;
  return g.video;
}
function videoList(g) {
  const v = normalizeVideo(g);
  if (v.videos.length) return v.videos;
  const id = ytId(v.url) || v.currentId;
  return id ? [{ id, title: '' }] : [];
}
function isPlaylist(g) { const v = normalizeVideo(g); return !!(v.playlistId || v.videos.length > 1); }
function currentVideoId(g) {
  const v = normalizeVideo(g);
  const list = videoList(g);
  if (v.currentId && list.some(x => x.id === v.currentId)) return v.currentId;
  return (list[0] && list[0].id) || ytId(v.url) || null;
}
function videoIndex(g, vid) { return videoList(g).findIndex(v => v.id === vid); }
/* 場面一覧などの目印。動画のタイトルを使い、取れない場合だけ番号にする */
function videoLabel(g, vid) {
  const i = videoIndex(g, vid);
  const v = videoList(g)[i];
  if (v && v.title) return '「' + v.title + '」';
  return '動画' + (i + 1);
}
/* コメントが付いている動画。旧データ（vidなし）は単体動画／先頭の動画として扱う */
function commentVid(g, c) {
  if (c.vid) return c.vid;
  const list = videoList(g);
  return (list[0] && list[0].id) || ytId(g.video && g.video.url) || null;
}
function sceneKey(vid, vsec) { return vid ? vid + '@' + vsec : String(vsec); }

/* ---------- 動画プレーヤー（自前のプレーヤーページ経由でYouTube再生） ---------- */
const PLAYER_ORIGIN = 'https://k3286.github.io';
const PLAYER_URL = PLAYER_ORIGIN + '/kantan-douga-coach/player.html?';
let ytTime = null;    // プレーヤーが知らせてくる再生位置（秒）
let ytDuration = null; // 再生中の動画の長さ（秒）。取れるまではシークバーの点を出さない
let ytState = null;   // プレーヤーの状態（1=再生中, 2=一時停止, 0=終了）
let ytFrameKey = null; // 表示中のプレーヤーの目印（v:動画ID / list:プレイリストID）
let ytVideoId = null;  // プレーヤーで実際に再生中の動画ID
let ytPlaylistError = null; // プレイリストを読み込めなかった理由（案内文）
let ytPlaylistTimer = null; // 一覧が来ないまま止まらないための見張り
const PLAYLIST_LOAD_NOTE = 'プレイリストを読み込めませんでした。YouTube側でプレイリストと動画が「公開」か「限定公開」になっているか確認してください（「非公開」だとアプリでは見られません）。直したら、URLをもう一度保存してください。';
/* プレーヤーを組み直す前に再生状態を初期化する */
function resetPlayerState() {
  ytFrameKey = null; ytTime = null; ytState = null; ytVideoId = null; ytDuration = null;
  ytPlaylistError = null; clearPlaylistWatch();
}
function clearPlaylistWatch() {
  if (ytPlaylistTimer) { clearTimeout(ytPlaylistTimer); ytPlaylistTimer = null; }
}
function watchPlaylistLoad(g, key) {
  clearPlaylistWatch();
  ytPlaylistTimer = setTimeout(() => {
    ytPlaylistTimer = null;
    if (ytFrameKey !== key || normalizeVideo(g).videos.length || ytPlaylistError) return;
    ytPlaylistError = PLAYLIST_LOAD_NOTE;
    if (game() && game().id === g.id && curTab === 'video') renderVideoList(g);
  }, 20000);
}
function renderSceneBtn() {
  const btn = document.getElementById('btnSceneNow');
  if (!btn) return;
  btn.textContent = (ytState === 2 || ytState === 0) ? '▶ 再開' : '⏸ 止めて、コメント';
}
function setupPlayer(g, opts) {
  opts = opts || {};
  const wrap = document.getElementById('playerWrap');
  const v = normalizeVideo(g);
  const cur = currentVideoId(g);
  // プレイリストで動画一覧がまだ無いときは、プレイリストとして再生し、
  // プレーヤーページから一覧（動画ID）を受け取る
  const useList = !opts.forceSingle && v.playlistId && !v.videos.length;
  if (!cur && !useList) {
    resetPlayerState(); renderSceneBtn();
    wrap.innerHTML = '<div class="note">URLを保存すると、ここで動画を再生できます。単体の動画でも、プレイリストでも大丈夫です。</div>';
    return;
  }
  const key = useList ? 'list:' + v.playlistId : 'v:' + cur;
  if (ytFrameKey === key && document.getElementById('ytFrame') && opts.startSec == null) return;
  ytFrameKey = key; ytTime = null; ytState = null;
  // 同じ動画の組み直し（場面ジャンプ等）では長さを引き継ぎ、シークバーを消さない
  ytDuration = (cur && cur === ytVideoId) ? ytDuration : null;
  ytVideoId = useList ? null : cur; ytPlaylistError = null; renderSceneBtn();
  if (useList) watchPlaylistLoad(g, key); else clearPlaylistWatch();
  // pv はプレーヤーページのキャッシュ回避（版が上がったら必ず新しいページを読む）
  const src = PLAYER_URL + 'pv=' + APP_VERSION_CODE + '&' + (useList
    ? 'list=' + encodeURIComponent(v.playlistId)
    : 'v=' + encodeURIComponent(cur) + (opts.startSec != null ? '&t=' + Math.max(0, Math.round(opts.startSec)) : ''));
  wrap.innerHTML = '<div class="pframe"><iframe id="ytFrame" title="試合動画" src="' + src + '" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>';
}
const titleFetchTried = new Set(); // 試合ID+動画ID（取得を繰り返さない）
/* 取得できたタイトルを、今の保存データへ反映する（IDで引き直す） */
function applyVideoTitle(g, vid, title) {
  if (!vid || !title) return false;
  const v = normalizeVideo(g).videos.find(x => x.id === vid);
  if (!v || v.title === title) return false;
  v.title = title; saveDB();
  if (game() && game().id === g.id && curTab === 'video') { renderVideoList(g); renderMoments(g); }
  return true;
}
function fetchVideoTitles(g) {
  // 動画のタイトルは oEmbed で取れる範囲で付ける（取れなくても「動画N」で表示する）。
  // 応答が来る頃には一覧が作り直されていることがあるため、IDで引き直して書く
  for (const v of videoList(g)) {
    const key = g.id + ':' + v.id;
    if (v.title || titleFetchTried.has(key)) continue;
    titleFetchTried.add(key);
    const vid = v.id;
    fetch('https://www.youtube.com/oembed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + vid) + '&format=json')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d && d.title) applyVideoTitle(g, vid, d.title); })
      .catch(() => { /* 取れない場合は番号表示のまま。再生中の動画はプレーヤーからも届く */ });
  }
}
function onPlaylistKnown(g, listId, ids, curId) {
  const v = normalizeVideo(g);
  if (!listId || v.playlistId !== listId || !Array.isArray(ids) || !ids.length) return;
  const known = new Map(v.videos.map(x => [x.id, x]));
  const merged = ids.filter(id => isYtVideoId(id)).map(id => known.get(id) || { id, title: '' });
  if (!merged.length) return;
  const changed = JSON.stringify(merged.map(x => x.id)) !== JSON.stringify(v.videos.map(x => x.id));
  v.videos = merged;
  if (curId && merged.some(x => x.id === curId) && !v.currentId) v.currentId = curId;
  if (!v.currentId) v.currentId = merged[0].id;
  ytPlaylistError = null; clearPlaylistWatch();
  if (changed) saveDB();
  fetchVideoTitles(g);
  if (game() && game().id === g.id && curTab === 'video') { renderVideoList(g); renderMoments(g); }
}
window.addEventListener('message', (ev) => {
  if (ev.origin !== PLAYER_ORIGIN) return;
  try {
    const d = typeof ev.data === 'string' ? JSON.parse(ev.data) : null;
    if (!d) return;
    if (d.vid && d.vid !== ytVideoId) { ytVideoId = d.vid; ytDuration = null; ytTime = null; }
    if (typeof d.duration === 'number' && d.duration > 0) ytDuration = d.duration;
    if (d.vid && d.title) { const gg = game(); if (gg) applyVideoTitle(gg, d.vid, d.title); }
    if (d.event === 'coachTime' && typeof d.currentTime === 'number') {
      ytTime = d.currentTime;
      // 長さが初めて届いたら点を描く（それ以外は位置だけ更新）
      if (document.getElementById('seekBar').classList.contains('hidden')) renderSeekBar(); else updateSeekBar();
    }
    if (d.event === 'coachState' && typeof d.state === 'number') { ytState = d.state; renderSceneBtn(); renderSeekBar(); }
    if (d.event === 'coachPlaylist') {
      const g = game();
      if (g) onPlaylistKnown(g, d.listId, d.videos, d.vid);
    }
    if (d.event === 'coachError') {
      const g = game();
      // プレイリストの一覧がまだ無いときのエラーだけ案内する（単体動画の再生中エラーで騒がない）
      if (g && normalizeVideo(g).playlistId && !normalizeVideo(g).videos.length && !ytPlaylistError) {
        ytPlaylistError = PLAYLIST_LOAD_NOTE; clearPlaylistWatch();
        if (curTab === 'video') { renderVideoList(g); toast('プレイリストを読み込めませんでした'); }
      }
    }
  } catch (e) { /* プレーヤー以外からのメッセージは無視する */ }
});
function ytCommand(func, args) {
  const f = document.getElementById('ytFrame');
  if (f && f.contentWindow) { try { f.contentWindow.postMessage(JSON.stringify({ event: 'coachCmd', func, args: args || [] }), PLAYER_ORIGIN); } catch (e) { /* noop */ } }
}
function jumpToVideo(g, vsec, vid) {
  setListPop(false); // 場面へ飛んだら一覧ポップを閉じて映像を見せる
  const target = vid || currentVideoId(g);
  if (!target && !normalizeVideo(g).playlistId) { toast('先にYouTubeのURLを保存してください'); return; }
  const sec = Math.max(0, Math.round(vsec));
  const onVideo = curTab === 'video' && !document.getElementById('view-game').classList.contains('hidden');
  // 同じ動画が表示中なら、再生位置を動かすだけ（画面の組み直しやスクロールはしない）
  if (onVideo && document.getElementById('ytFrame') && (!target || ytVideoId === target)) {
    ytCommand('seekTo', [sec, true]);
    ytCommand('playVideo');
    ytTime = sec; updateSeekBar();
    ytState = 1; renderSceneBtn();
    return;
  }
  if (target) { normalizeVideo(g).currentId = target; saveDB(); }
  showView('view-game');
  switchTab('video');
  setupPlayer(g, { forceSingle: true, startSec: sec });
  ytTime = sec; renderSeekBar();
  renderVideoList(g);
  ytState = 1; renderSceneBtn();
  window.scrollTo(0, 0);
}
function selectVideo(g, vid) {
  normalizeVideo(g).currentId = vid;
  touchGame(g);
  setupPlayer(g, { forceSingle: true });
  renderVideoList(g); renderMoments(g); renderSeekBar();
}

/* ---------- シークバー（再生位置＋コメント位置の点） ----------
   動画の長さ（ytDuration）が取れるまでは出さない。点は表示中の動画の
   コメントだけ。スタンプで色分けし、タップでその場面から再生する。 */
const SEEK_STAMP_ORDER = ['important', 'fix', 'nice'];
function seekDotsFor(g, vid) {
  const bySec = new Map();
  const add = (vsec, stamp) => {
    if (vsec == null || !isFinite(vsec) || vsec < 0) return;
    const sec = Math.round(vsec);
    const cur = bySec.get(sec);
    if (!cur) { bySec.set(sec, { vsec: sec, stamp: stamp || null, cc: 1 }); return; }
    cur.cc++;
    // 色は大事なスタンプを優先（ここ大事＞直そう＞ナイスプレー＞なし）
    const rank = s => { const i = SEEK_STAMP_ORDER.indexOf(s); return i < 0 ? 99 : i; };
    if (rank(stamp) < rank(cur.stamp)) cur.stamp = stamp;
  };
  for (const c of g.comments) {
    if (c.target === 'scene' && commentVid(g, c) === vid) add(c.vsec, c.stamp);
    else if (c.target === 'event') {
      const e = g.events.find(x => x.id === c.eventId);
      if (e && e.vsec != null && (e.vid || commentVid(g, {})) === vid) add(e.vsec, c.stamp);
    }
  }
  return [...bySec.values()].sort((a, b) => a.vsec - b.vsec);
}
function seekRatio(sec, dur) { return dur > 0 ? Math.min(1, Math.max(0, sec / dur)) : 0; }
function renderSeekBar() {
  const bar = document.getElementById('seekBar');
  if (!bar) return;
  const g = game();
  const vid = ytVideoId || (g && currentVideoId(g));
  if (!g || !vid || !ytDuration) { bar.classList.add('hidden'); document.body.classList.remove('seek-on'); return; }
  bar.classList.remove('hidden'); document.body.classList.add('seek-on');
  const dots = seekDotsFor(g, vid).filter(d => d.vsec <= ytDuration);
  document.getElementById('seekDots').innerHTML = dots.map(d =>
    '<button type="button" class="seek-dot ' + (d.stamp || 'none') + '" data-vsec="' + d.vsec +
    '" style="left:' + (seekRatio(d.vsec, ytDuration) * 100) + '%" aria-label="' + fmtVideo(d.vsec) +
    ' のコメント' + d.cc + '件へ"></button>').join('');
  document.getElementById('seekDur').textContent = fmtVideo(ytDuration);
  const track = document.getElementById('seekTrack');
  track.setAttribute('aria-valuemax', String(Math.round(ytDuration)));
  updateSeekBar();
}
function updateSeekBar() {
  const bar = document.getElementById('seekBar');
  if (!bar || bar.classList.contains('hidden') || !ytDuration) return;
  const sec = ytTime == null ? 0 : ytTime;
  const pct = seekRatio(sec, ytDuration) * 100;
  document.getElementById('seekFill').style.width = pct + '%';
  document.getElementById('seekThumb').style.left = pct + '%';
  document.getElementById('seekCur').textContent = fmtVideo(sec);
  document.getElementById('seekTrack').setAttribute('aria-valuenow', String(Math.round(sec)));
}
let seekDrag = null; // ドラッグ中のプレビュー位置（秒）
function wireSeekBar() {
  const track = document.getElementById('seekTrack');
  if (!track) return;
  const secAt = (ev) => {
    const r = track.getBoundingClientRect();
    return seekRatio((ev.clientX - r.left) / r.width, 1) * (ytDuration || 0);
  };
  const preview = (sec) => { ytTime = sec; updateSeekBar(); };
  track.addEventListener('pointerdown', (ev) => {
    const g = game();
    if (!g || !ytDuration) return;
    ev.preventDefault();
    // 点の近くを押したら、そのコメントの場面へ（コメント一覧タップと同じ）
    const vid = ytVideoId || currentVideoId(g);
    const r = track.getBoundingClientRect();
    const near = seekDotsFor(g, vid).find(d =>
      Math.abs(r.left + seekRatio(d.vsec, ytDuration) * r.width - ev.clientX) <= 14);
    if (near) { jumpToVideo(g, near.vsec, vid); return; }
    seekDrag = secAt(ev);
    try { track.setPointerCapture(ev.pointerId); } catch (e) { /* noop */ }
    preview(seekDrag);
  });
  track.addEventListener('pointermove', (ev) => {
    if (seekDrag == null) return;
    seekDrag = secAt(ev);
    preview(seekDrag);
  });
  const finish = () => {
    if (seekDrag == null) return;
    const g = game();
    const sec = Math.round(seekDrag);
    seekDrag = null;
    if (g) jumpToVideo(g, sec, ytVideoId || currentVideoId(g));
  };
  track.addEventListener('pointerup', finish);
  track.addEventListener('pointercancel', () => { seekDrag = null; });
}
window.__seek = { seekDotsFor, seekRatio, renderSeekBar };
function renderVideoList(g) {
  const panel = document.getElementById('playlistPanel');
  const list = document.getElementById('videoList');
  if (!panel || !list) return;
  const videos = videoList(g);
  if (!isPlaylist(g)) { panel.classList.add('hidden'); list.innerHTML = ''; return; }
  panel.classList.remove('hidden');
  const cur = currentVideoId(g);
  if (!videos.length) {
    list.innerHTML = '<div class="note">' + esc(ytPlaylistError || 'プレイリストの動画を読み込んでいます…') + '</div>' +
      (ytPlaylistError ? '<div class="row-btns"><button id="btnPlaylistRetry" class="btn-sub flex1">もう一度読み込む</button></div>' : '');
    const retry = document.getElementById('btnPlaylistRetry');
    if (retry) retry.addEventListener('click', () => {
      ytFrameKey = null; ytPlaylistError = null; clearPlaylistWatch();
      setupPlayer(g); renderVideoList(g);
    });
    return;
  }
  list.innerHTML = videos.map((v, i) => {
    const cc = g.comments.filter(c => c.target === 'scene' && commentVid(g, c) === v.id).length;
    return '<button class="video-row' + (v.id === cur ? ' on' : '') + '" data-vid="' + esc(v.id) + '">' +
      '<img class="vthumb" src="https://i.ytimg.com/vi/' + esc(v.id) + '/hqdefault.jpg" alt="" loading="lazy" onerror="this.style.display=\'none\'">' +
      '<span class="vmeta"><span class="vname">' + (v.title ? esc(v.title) : '動画' + (i + 1)) + '</span>' +
      '<span class="vcc">' + (cc ? 'コメント' + cc + '件' : 'コメントなし') + (v.id === cur ? '　再生中' : '') + '</span></span></button>';
  }).join('');
  for (const b of list.querySelectorAll('[data-vid]')) {
    b.addEventListener('click', () => selectVideo(g, b.dataset.vid));
  }
}
function sceneTitle(g, vsec, vid) {
  const titles = g.sceneTitles || {};
  if (vid && titles[sceneKey(vid, vsec)]) return titles[sceneKey(vid, vsec)];
  // 旧データのキー（時刻だけ）は、先頭の動画の場面として読む
  const list = videoList(g);
  if (!vid || (list[0] && list[0].id === vid)) return titles[String(vsec)] || '';
  return '';
}
function sceneLink(g, vsec, vid) {
  const id = vid || currentVideoId(g);
  return id ? 'https://youtu.be/' + id + '?t=' + Math.max(0, Math.round(vsec)) : null;
}
function openExternal(url) {
  if (window.AndroidLink) window.AndroidLink.open(url); else window.open(url, '_blank');
}
function momentKey(m) { return m.eventId ? 'e' + m.eventId : (m.key || ('s' + m.sceneVsec)); }
function buildMoments(g) {
  const moments = [];
  for (const e of g.events) if (e.vsec != null) moments.push({ vsec: e.vsec, vid: e.vid || commentVid(g, {}), label: qLabel(e.q) + ' ' + evLabel(e, g), eventId: e.id, cc: evCommentCount(g, e.id) });
  const seen = new Set();
  const tops = g.comments.filter(c => c.target === 'scene' && !c.parentId).sort((a, b) => a.ts - b.ts);
  for (const c of tops) {
    const vid = commentVid(g, c);
    const key = sceneKey(vid, c.vsec);
    if (seen.has(key)) continue;
    seen.add(key);
    moments.push({
      vsec: c.vsec, sceneVsec: c.vsec, vid,
      key: isPlaylist(g) ? 's' + (vid || '') + '@' + c.vsec : 's' + c.vsec,
      title: sceneTitle(g, c.vsec, vid),
      preview: c.text || stampLabel(c.stamp) || '',
      cc: commentsFor(g, x => x.target === 'scene' && x.vsec === c.vsec && commentVid(g, x) === vid).length
    });
  }
  moments.sort((a, b) => (videoIndex(g, a.vid) - videoIndex(g, b.vid)) || (a.vsec - b.vsec));
  return moments;
}
function renderMoments(g) {
  const moments = buildMoments(g);
  const ml = document.getElementById('momentList');
  ml.innerHTML = moments.length ? moments.map(m => {
    const link = sceneLink(g, m.vsec, m.vid);
    const vlabel = isPlaylist(g) && m.vid ? videoLabel(g, m.vid) + '　' : '';
    const head = (vlabel ? '<span class="mvlabel">' + esc(vlabel) + '</span>' : '') + (m.title
      ? '<b class="mtitle">' + esc(m.title) + '</b>'
      : (m.label ? esc(m.label) : ''));
    return '<div class="moment-row" data-mkey="' + momentKey(m) + '"><span class="tm">' + fmtVideo(m.vsec) + '</span>' +
      '<span class="lb">' + head +
      (link ? ' <button class="vlink" title="上の動画でその場面を再生">動画リンク</button>' : '') +
      (m.preview ? '<span class="mprev">' + esc(m.preview) + '</span>' : '') +
      '</span>' +
      '<button class="cbtn jump-c">コメント' + (m.cc ? ' ' + m.cc : '') + '</button>' +
      '<button class="jump">▶</button></div>';
  }).join('') : '<div class="note">まだ場面がありません。動画を再生して「止めて、コメント」を押すと、ここへ並びます。</div>';
  for (const row of ml.querySelectorAll('[data-mkey]')) {
    const m = moments.find(x => momentKey(x) === row.dataset.mkey);
    if (!m) continue;
    row.querySelector('.jump').addEventListener('click', () => jumpToVideo(g, m.vsec, m.vid));
    const vl = row.querySelector('.vlink');
    if (vl) vl.addEventListener('click', () => jumpToVideo(g, m.vsec, m.vid));
    row.querySelector('.jump-c').addEventListener('click', () => {
      if (m.eventId) toggleInlineThread(row, 'm:' + momentKey(m), { kind: 'event', gameId: g.id, eventId: m.eventId });
      else toggleInlineThread(row, 'm:' + momentKey(m), { kind: 'scene', gameId: g.id, vsec: m.sceneVsec, vid: m.vid });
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
function renderVideo() {
  const g = game(); if (!g) return;
  closeThreadIfInside(document.getElementById('tab-video'));
  document.getElementById('videoUrl').value = g.video.url || '';
  // 前の試合の共有リンク・QRが残らないようにする
  document.getElementById('shareResult').classList.add('hidden');
  document.getElementById('shareQrBox').classList.add('hidden');
  document.getElementById('shareQrBox').innerHTML = '';
  document.getElementById('shareNote').textContent = '';
  clearYtCommentPreview();
  setupPlayer(g);
  renderVideoList(g);
  renderMoments(g);
  renderSeekBar();
  fetchVideoTitles(g);
}

/* ---------- スレッド（その場で開く） ---------- */
function threadTargetComments(g, ctx) {
  if (ctx.kind === 'event') return commentsFor(g, c => c.target === 'event' && c.eventId === ctx.eventId);
  if (ctx.kind === 'scene') return commentsFor(g, c => c.target === 'scene' && c.vsec === ctx.vsec && commentVid(g, c) === (ctx.vid || commentVid(g, c)));
  if (ctx.kind === 'player') return commentsFor(g, c => c.target === 'player' && c.no === ctx.no);
  return commentsFor(g, c => c.target === 'game');
}
function stampLabel(s) { return s === 'nice' ? 'ナイスプレー！' : s === 'important' ? 'ここ大事' : s === 'fix' ? '次はここを直そう' : ''; }
function ctxKey(ctx) { return [ctx.kind, ctx.gameId, ctx.eventId || '', ctx.vsec != null ? ctx.vsec : '', ctx.no || '', ctx.vid || ''].join(':'); }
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
/* 横向きの動画画面では映像が画面いっぱいなので、コメント入力は右半分に
   ポップ表示する。閉じる・縦向きに戻ると、元の場所（アンカーの下）へ戻る。 */
function setPanelPop(on) {
  if (!inlinePanel) return;
  const want = !!on && isLandscapeVideo();
  inlinePanel.classList.toggle('pop', want);
  if (want) {
    // 帯（タブ）に隠れないよう、最前面（body直下）へ出す
    if (inlinePanel.parentNode !== document.body) document.body.appendChild(inlinePanel);
  } else if (inlinePanel.parentNode === document.body) {
    const anchor = anchorByKey(inlineAnchorKey);
    if (anchor) placeInlinePanel(anchor, inlinePanel); else inlinePanel.remove();
  }
}
function closeInlineThread() {
  if (inlinePanel) inlinePanel.remove();
  inlinePanel = null; inlineCtx = null; inlineAnchorKey = null; inlStamp = null; inlReplyTo = null;
}
function closeThreadIfInside(el) {
  if (inlinePanel && inlinePanel.classList.contains('pop')) closeInlineThread();
  else if (inlinePanel && el && el.contains(inlinePanel)) closeInlineThread();
  else if (inlinePanel && !inlinePanel.isConnected) { inlinePanel = null; inlineCtx = null; inlineAnchorKey = null; inlStamp = null; inlReplyTo = null; }
}
function toggleInlineThread(anchor, anchorKey, ctx) {
  if (inlinePanel && inlinePanel.isConnected && inlineCtx && ctxKey(inlineCtx) === ctxKey(ctx)) { closeInlineThread(); return; }
  openInlineThread(anchor, anchorKey, ctx);
}
function isLandscapeVideo() {
  return window.matchMedia('(orientation: landscape) and (min-width: 640px)').matches;
}
function placeInlinePanel(anchor, panel) {
  anchor.after(panel);
}
/* 横向きのコメント一覧ポップ（映像いっぱいの上に右側から重ねる） */
function setListPop(on) {
  document.body.classList.toggle('list-pop', !!on && isLandscapeVideo());
}
/* キーボードで見える高さが変わったら --vvh に反映し、入力中の欄と投稿ボタンを見える位置へ寄せる */
function scrollPanelInputIntoView() {
  if (!inlinePanel || !inlinePanel.isConnected || inlinePanel.classList.contains('pop')) return;
  const ae = document.activeElement;
  if (!ae || !inlinePanel.contains(ae)) return;
  const row = inlinePanel.querySelector('.thread-input');
  if (row) row.scrollIntoView({ block: 'end' });
}
function syncVisibleHeight() {
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  document.documentElement.style.setProperty('--vvh', h + 'px');
  document.body.classList.toggle('kb-short', isLandscapeVideo() && h < 320);
  scrollPanelInputIntoView();
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncVisibleHeight);
  window.visualViewport.addEventListener('scroll', syncVisibleHeight);
}
window.addEventListener('resize', () => {
  syncVisibleHeight();
  /* 回転したら、ポップ表示を向きに合わせる（同じ状態なら触らない＝入力中のフォーカスを守る） */
  if (!isLandscapeVideo()) setListPop(false);
  if (!inlinePanel || !inlinePanel.isConnected || !inlineAnchorKey) return;
  const anchor = anchorByKey(inlineAnchorKey);
  if (!anchor || !anchor.closest('#tab-video')) return;
  setPanelPop(isLandscapeVideo());
});
syncVisibleHeight();
function openInlineThread(anchor, anchorKey, ctx, opts) {
  if (!anchor) return;
  const panel = threadPanelEl();
  inlineCtx = ctx; inlineAnchorKey = anchorKey; inlStamp = null; inlReplyTo = null;
  placeInlinePanel(anchor, panel);
  // 横向きの動画画面では、どこから開いてもポップ表示にする
  setPanelPop(!!(opts && opts.pop) || (isLandscapeVideo() && !!anchor.closest('#tab-video')));
  renderInlineThread();
}
/* 一覧だけを描き直すとき、開いているパネルは外して同じ行の下へ戻す（画面がガタつかないように） */
function rerenderListPreservingPanel(listEl, renderFn) {
  if (inlinePanel && listEl && listEl.contains(inlinePanel)) {
    const key = inlineAnchorKey;
    inlinePanel.remove();
    renderFn();
    const a = anchorByKey(key);
    if (a) placeInlinePanel(a, inlinePanel); else closeInlineThread();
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
    const st = sceneTitle(g, ctx.vsec, ctx.vid);
    const vl = isPlaylist(g) && ctx.vid ? videoLabel(g, ctx.vid) + '　' : '';
    title = vl + (st ? fmtVideo(ctx.vsec) + ' ' + st : '動画 ' + fmtVideo(ctx.vsec) + ' の場面');
    vsec = ctx.vsec;
  } else if (ctx.kind === 'player') {
    title = ctx.no + '番へのコメント';
  } else {
    title = '試合全体へのコメント';
  }
  return { title, vsec, vid: ctx.vid || null };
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
  const threadList = html.length ? '<div class="thread-list">' + html.join('') + '</div>' : '';
  panel.innerHTML =
    '<div class="thread-head"><div class="mt">' + esc(t.title) + '</div>' +
    (t.vsec != null && g.video.url ? '<button class="jump" id="inlJump">▶ ' + fmtVideo(t.vsec) + '</button>' : '') +
    '<button class="iclose" aria-label="閉じる">×</button></div>' +
    (inlineCtx.kind === 'scene'
      ? '<div class="title-edit"><input class="ititle" type="text" placeholder="場面のタイトル（例：ピックのところ）" value="' + esc(sceneTitle(g, inlineCtx.vsec, inlineCtx.vid)) + '"><button class="btn-mini" id="inlTitleSave">タイトル保存</button></div>'
      : '') +
    threadList +
    '<div class="thread-input"><div class="stamps">' +
    '<button class="stamp nice" data-stamp="nice">ナイスプレー！</button>' +
    '<button class="stamp imp" data-stamp="important">ここ大事</button>' +
    '<button class="stamp fix" data-stamp="fix">次はここを直そう</button></div>' +
    '<div class="inrow"><input class="itext" type="text" placeholder="コメントを書く…"><button class="btn-mic" id="inlMic" title="音声入力">🎤</button><button class="btn-send" id="inlSend">投稿</button></div>' +
    '<div class="reply-note inote"></div></div>';
  const jb = document.getElementById('inlJump');
  if (jb) jb.addEventListener('click', () => jumpToVideo(g, t.vsec, t.vid));
  const tsBtn = document.getElementById('inlTitleSave');
  if (tsBtn) tsBtn.addEventListener('click', () => {
    const v = panel.querySelector('.ititle').value.trim();
    if (!g.sceneTitles) g.sceneTitles = {};
    const skey = sceneKey(inlineCtx.vid, inlineCtx.vsec);
    if (v) g.sceneTitles[skey] = v; else { delete g.sceneTitles[skey]; delete g.sceneTitles[String(inlineCtx.vsec)]; }
    touchGame(g);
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
  for (const inp of panel.querySelectorAll('.ititle, .itext')) {
    inp.addEventListener('focus', () => {
      if (!isLandscapeVideo()) return;
      setTimeout(scrollPanelInputIntoView, 350);
      setTimeout(scrollPanelInputIntoView, 700);
    });
  }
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
    eventId: inlineCtx.eventId || null, no: inlineCtx.no || null, vsec: inlineCtx.vsec != null ? inlineCtx.vsec : null,
    vid: inlineCtx.vid || null
  };
  g.comments.push(posted);
  touchGame(g);
  inlStamp = null; inlReplyTo = null;
  // 横向きポップは投稿後も開いたまま（×で閉じると映像いっぱいに戻る）
  renderInlineThread();
  /* 画面全体は描き直さず、変わった件数の表示だけをその場で直す */
  if (inlineCtx.kind === 'scene') {
    rerenderListPreservingPanel(document.getElementById('momentList'), () => renderMoments(g));
  }
  if (inlineCtx.kind === 'event') {
    refreshEvButtons(g, inlineCtx.eventId);
    refreshMomentButton(g, 'e' + inlineCtx.eventId);
  }
  renderSeekBar();
  toast('投稿しました');
}

/* ---------- 試合情報タブ ---------- */
function renderConfig() {
  const g = game(); if (!g) return;
  document.getElementById('cfgDate').value = g.date || '';
  syncDateText('cfgDate');
  document.getElementById('cfgTitle').value = g.title || '';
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

/* ---------- YouTubeコメントの貼り付け取り込み ----------
   YouTubeのコメントを自動取得する公式手段はData APIで、APIキーと
   開発者ポリシーへの対応が必要になる。キーなしの内部エンドポイントや
   ページ取得をアプリに組み込むと、YouTubeの規約・安定性の面で問題が
   あるため、ここでは利用者がYouTubeでコピーしたコメント文を貼り付け、
   本文中の時刻（1:23 / 01:23:45）だけを場面コメントへ変換する。
   時刻のない行は取り込まず、確認画面で選んだものだけを保存する。 */
let ytCommentPreview = null; // {gameId, vid, items:[{vsec,author,text,duplicate}]}
function normalizeYtCommentText(text) {
  return String(text || '')
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/：/g, ':')
    .replace(/\r\n?/g, '\n');
}
function ytTimestampSeconds(value) {
  const p = value.split(':').map(Number);
  if (p.some(n => !Number.isFinite(n))) return null;
  if (p.length === 2) return p[1] < 60 ? p[0] * 60 + p[1] : null;
  if (p.length === 3) return p[1] < 60 && p[2] < 60 ? p[0] * 3600 + p[1] * 60 + p[2] : null;
  return null;
}
function cleanYtCommentSegment(text) {
  return String(text || '')
    .replace(/^[\s　:：\-–—、。,.）)\]】]+/, '')
    .replace(/[\s　]+$/, '')
    .trim();
}
function isYtCommentMetaLine(line) {
  return /^(返信|高く評価|低く評価|共有|報告|もっと見る|続きを読む|\d+\s*件の返信|\d+\s*(秒|分|時間|日|週間|か月|ヶ月|年)前|edited|編集済み)$/i.test(line.trim());
}
function parseYtPastedComments(text) {
  const lines = normalizeYtCommentText(text).split('\n');
  const items = [];
  let author = 'YouTubeコメント';
  let ignored = 0;
  const stampRe = /(?:^|[\s　])((?:\d{1,2}:)?\d{1,2}:\d{2})(?=$|[\s　:：、。,.）)\]】])/g;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { author = 'YouTubeコメント'; continue; }
    const authorMatch = line.match(/^(@[\w.\-]{2,60})(?:\s+.*)?$/);
    if (authorMatch && !stampRe.test(line)) { author = authorMatch[1]; stampRe.lastIndex = 0; continue; }
    stampRe.lastIndex = 0;
    if (isYtCommentMetaLine(line)) continue;
    const matches = [...line.matchAll(stampRe)]
      .map(m => ({ value: m[1], index: m.index + m[0].indexOf(m[1]), sec: ytTimestampSeconds(m[1]) }))
      .filter(m => m.sec != null);
    if (!matches.length) {
      // 時刻だけの行の次の行は本文として足す。それ以外の時刻なし文は数えて除く。
      if (items.length && items[items.length - 1]._open && !items[items.length - 1].text) {
        items[items.length - 1].text = cleanYtCommentSegment(items[items.length - 1].text + ' ' + line);
      } else ignored++;
      continue;
    }
    matches.forEach((m, i) => {
      const end = i + 1 < matches.length ? matches[i + 1].index : line.length;
      const segment = cleanYtCommentSegment(line.slice(m.index + m.value.length, end));
      items.push({ vsec: m.sec, author, text: segment, _open: i === matches.length - 1 });
    });
  }
  for (const item of items) {
    if (!item.text) item.text = 'YouTubeの時刻付きコメント';
    delete item._open;
  }
  return { items, ignored };
}
function ytCommentSig(vid, c) {
  return [vid || '', Math.round(Number(c.vsec) || 0), String(c.author || '').trim(),
    String(c.text || '').replace(/\s+/g, ' ').trim()].join('|');
}
function markYtCommentDuplicates(g, vid, items) {
  const seen = new Set(g.comments
    .filter(c => c.target === 'scene' && commentVid(g, c) === vid)
    .map(c => ytCommentSig(vid, c)));
  return items.map(item => {
    const sig = ytCommentSig(vid, item);
    const duplicate = seen.has(sig);
    if (!duplicate) seen.add(sig);
    return { ...item, duplicate };
  });
}
function clearYtCommentPreview() {
  ytCommentPreview = null;
  const box = document.getElementById('ytCommentPreview');
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}
function previewYtComments() {
  const g = game(); if (!g) return;
  const vid = currentVideoId(g);
  if (!vid) { toast('先にYouTubeのURLを保存してください'); return; }
  const parsed = parseYtPastedComments(document.getElementById('ytCommentPaste').value);
  const items = markYtCommentDuplicates(g, vid, parsed.items);
  ytCommentPreview = { gameId: g.id, vid, items, ignored: parsed.ignored };
  const box = document.getElementById('ytCommentPreview');
  const fresh = items.filter(x => !x.duplicate).length;
  const dup = items.length - fresh;
  box.innerHTML =
    '<p class="yt-import-summary">時刻付きコメント ' + items.length + '件（新規 ' + fresh + '件' +
    (dup ? '・重複 ' + dup + '件' : '') + '）' +
    (parsed.ignored ? '<br>時刻のない文 ' + parsed.ignored + '件は取り込みません。' : '') + '</p>' +
    (items.length ? '<div class="yt-import-list">' + items.map((item, i) =>
      '<label class="yt-import-row' + (item.duplicate ? ' duplicate' : '') + '">' +
      '<input type="checkbox" data-yt-import="' + i + '"' + (item.duplicate ? ' disabled' : ' checked') + '>' +
      '<span class="yt-import-time">' + fmtVideo(item.vsec) + '</span>' +
      '<span class="yt-import-body"><b>' + esc(item.author) + '</b>' +
      (item.duplicate ? '<em>既にあります</em>' : '') +
      '<span>' + esc(item.text) + '</span></span></label>').join('') + '</div>' +
      '<div class="row-btns"><button id="btnYtCommentImport" class="btn-main flex1"' + (fresh ? '' : ' disabled') + '>選んだコメントを取り込む</button>' +
      '<button id="btnYtCommentCancel" class="btn-sub flex1">やめる</button></div>'
      : '<p class="note">時刻（例：1:23）が入ったコメントが見つかりませんでした。</p>');
  box.classList.remove('hidden');
  const importBtn = document.getElementById('btnYtCommentImport');
  if (importBtn) importBtn.addEventListener('click', importYtComments);
  const cancelBtn = document.getElementById('btnYtCommentCancel');
  if (cancelBtn) cancelBtn.addEventListener('click', clearYtCommentPreview);
  box.scrollIntoView({ block: 'nearest' });
}
function importYtComments() {
  const g = game();
  if (!g || !ytCommentPreview || ytCommentPreview.gameId !== g.id ||
      ytCommentPreview.vid !== currentVideoId(g)) {
    toast('動画が変わったため、もう一度確認してください');
    clearYtCommentPreview();
    return;
  }
  const selected = [...document.querySelectorAll('[data-yt-import]:checked')]
    .map(el => ytCommentPreview.items[Number(el.dataset.ytImport)])
    .filter(item => item && !item.duplicate);
  if (!selected.length) { toast('取り込むコメントを選んでください'); return; }
  const now = Date.now();
  selected.forEach((item, i) => {
    g.comments.push({
      id: uid(), parentId: null, author: item.author, text: item.text, stamp: null,
      ts: now + i, target: 'scene', eventId: null, no: null,
      vsec: item.vsec, vid: ytCommentPreview.vid, source: 'youtube-paste'
    });
  });
  touchGame(g);
  document.getElementById('ytCommentPaste').value = '';
  clearYtCommentPreview();
  renderMoments(g);
  renderSeekBar();
  toast(selected.length + '件のコメントを取り込みました');
}
window.__ytComments = { parseYtPastedComments, markYtCommentDuplicates, ytTimestampSeconds };

/* ---------- コメントの共有（リンク・QRコード） ----------
   試合データ（動画ID・場面タイトル・コメント）を小さく整えて圧縮し、
   https://k3286.github.io/kantan-douga-coach/share.html#d=... の形にする。
   受け取った側は share.html からアプリを開き、onShareData で取り込む。
   QRコードは同じURLを qr.js（MITライセンス）で描く。入りきらない量では
   QRを出さず、リンク共有を案内する。 */
const SHARE_BASE_URL = 'https://k3286.github.io/kantan-douga-coach/share.html#d=';
const SHARE_STAMPS = [null, 'nice', 'important', 'fix'];
const SHARE_TYPES = ['shot2', 'shot3', 'ft', 'reb', 'ast', 'stl', 'blk', 'to', 'pf', 'sub'];
let shareCache = null; // {key, url}

function shareHash(str) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}
/* 末尾の既定値を落として短くする（v3形式。読み取り側で既定値に戻す） */
function trimShareTail(arr, defaults) {
  let end = arr.length;
  while (end > 1 && arr[end - 1] === defaults[end - 1]) end--;
  return arr.slice(0, end);
}
function buildSharePayload(g) {
  const authors = [];
  const authorIdx = (name) => {
    const n = name || 'コーチ';
    let i = authors.indexOf(n);
    if (i < 0) { authors.push(n); i = authors.length - 1; }
    return i;
  };
  // 場面として並ぶ記録と、コメントの付いた記録だけを運ぶ
  const commentedEv = new Set(g.comments.filter(c => c.target === 'event').map(c => c.eventId));
  const evs = g.events.filter(e => e.vsec != null || commentedEv.has(e.id));
  const evIdx = new Map(evs.map((e, i) => [e.id, i]));
  const sorted = [...g.comments].sort((a, b) => a.ts - b.ts);
  const cmIdx = new Map(sorted.map((c, i) => [c.id, i]));
  const videos = videoList(g);
  const vidIdx = (vid) => { const i = videos.findIndex(v => v.id === vid); return i >= 0 ? i : 0; };
  const curIdx = Math.max(0, videos.findIndex(v => v.id === currentVideoId(g)));
  // v3: 投稿時刻は運ばない（並び順だけ保ち、読み取り側で時刻を合成する）。
  // スタンプなし・親なし・動画0番などの既定値は末尾から落とす。
  const comments = sorted.map(c => {
    let target = 3, ref = null;
    if (c.target === 'scene') { target = 0; ref = c.vsec; }
    else if (c.target === 'event') { target = 1; ref = evIdx.has(c.eventId) ? evIdx.get(c.eventId) : -1; }
    else if (c.target === 'player') { target = 2; ref = c.no; }
    return trimShareTail([target, ref, authorIdx(c.author), c.text || '',
      Math.max(0, SHARE_STAMPS.indexOf(c.stamp || null)),
      c.parentId && cmIdx.has(c.parentId) ? cmIdx.get(c.parentId) : -1,
      vidIdx(commentVid(g, c))],
      [null, null, null, null, 0, -1, 0]);
  });
  const gArr = [g.date || '', g.title || '', g.ownTeam || '', g.opponent || '', g.venue || '',
    g.sceneTitles || {}, normalizeVideo(g).playlistId || '',
    videos.map(v => v.title ? [v.id, v.title] : v.id), curIdx, g.finished ? 1 : 0];
  while (gArr.length > 7 && (gArr[gArr.length - 1] === 0)) gArr.pop();
  return {
    v: 3,
    g: gArr,
    a: authors,
    e: evs.map(e => trimShareTail([e.vsec, e.q, Math.max(0, SHARE_TYPES.indexOf(e.type)), e.no || null,
      e.made ? 1 : 0, e.team === 'opp' ? 1 : 0, e.remain, e.dir || null, vidIdx(e.vid || commentVid(g, {}))],
      [null, 1, 0, null, 0, 0, 0, null, 0])),
    c: comments,
    u: Math.floor(Date.parse(g.updatedAt || '') / 1000) || Math.floor(Date.now() / 1000)
  };
}
function payloadToGame(p) {
  if (!p || (p.v !== 1 && p.v !== 3) || !Array.isArray(p.g)) throw new Error('bad payload');
  const slim = p.v === 3;
  // v1: [日付,題,自,相手,会場,動画ID,場面題,終了,プレイリスト,動画一覧,現在ID]
  // v3: [日付,題,自,相手,会場,場面題,プレイリスト,動画一覧,現在番号,終了]（動画IDの重複なし）
  const [date, title, ownTeam, opponent, venue] = p.g;
  const sceneTitles = slim ? p.g[5] : p.g[6];
  const finished = slim ? p.g[9] : p.g[7];
  const playlistId = slim ? p.g[6] : p.g[8];
  const videoArr = slim ? p.g[7] : p.g[9];
  // コメント・記録は動画を「番号」で指しているので、並びを詰めない。
  // 読めない動画があってもその場所は空けておき、後ろがずれないようにする
  const videoSlots = (videoArr || []).map(v => {
    const id = Array.isArray(v) ? v[0] : v;
    const vt = Array.isArray(v) ? (v[1] || '') : '';
    return isYtVideoId(id) ? { id, title: vt } : null;
  });
  const videos = videoSlots.filter(Boolean);
  const legacyVid = slim ? '' : (p.g[5] || '');
  if (!videos.length && legacyVid) videos.push({ id: legacyVid, title: '' });
  const currentId = slim
    ? ((videoSlots[p.g[8] || 0] && videoSlots[p.g[8] || 0].id) || (videos[0] && videos[0].id) || null)
    : (p.g[10] || legacyVid || (videos[0] && videos[0].id) || null);
  const vidAt = (i) => (typeof i === 'number' && videoSlots[i]) ? videoSlots[i].id
    : (currentId || (videos[0] && videos[0].id) || null);
  const base = { date, title, ownTeam, opponent };
  const gid = 'sh' + shareHash([(playlistId ? 'pl:' + playlistId : (currentId || '')), date || '', title || '', ownTeam || '', opponent || ''].join('|'));
  const events = (p.e || []).map((e, i) => ({
    id: 'se' + shareHash(gid + '|' + i + '|' + e.join('|')),
    seq: i + 1, q: e[1] || 1, remain: e[6] || 0, vsec: e[0] != null ? e[0] : null,
    team: e[5] ? 'opp' : 'own', no: e[3] != null ? e[3] : null, type: SHARE_TYPES[e[2]] || 'shot2',
    made: !!e[4], dir: e[7] || null, vid: vidAt(e[8])
  }));
  const rawComments = p.c || [];
  // v3は投稿時刻を運ばないので、並び順を保ったまま共有時刻の近くに合成する
  const tsBase = (p.u || Math.floor(Date.now() / 1000)) * 1000;
  const comments = rawComments.map((c, i) => {
    const target = ['scene', 'event', 'player', 'game'][c[0]] || 'game';
    return {
      id: 'sc' + shareHash(gid + '|' + i + '|' + c.join('|')),
      parentId: null, // 下で付け替える
      author: (p.a || [])[c[2]] || 'コーチ',
      text: c[3] || '', stamp: SHARE_STAMPS[c[4]] || null,
      ts: slim ? tsBase - (rawComments.length - i) * 1000 : ((c[6] || 0) * 1000 || Date.now()),
      target,
      eventId: target === 'event' && events[c[1]] ? events[c[1]].id : null,
      no: target === 'player' ? c[1] : null,
      vsec: target === 'scene' ? c[1] : null, vid: vidAt(slim ? c[6] : c[7]),
      _parentIdx: c[5] != null ? c[5] : -1
    };
  });
  for (const c of comments) {
    if (c._parentIdx >= 0 && comments[c._parentIdx]) c.parentId = comments[c._parentIdx].id;
    delete c._parentIdx;
  }
  const iso = new Date((p.u || Math.floor(Date.now() / 1000)) * 1000).toISOString();
  return Object.assign(base, {
    id: gid, venue: venue || '', qLen: 6, roster: [], events, comments,
    video: {
      url: playlistId ? 'https://www.youtube.com/playlist?list=' + playlistId
        : (currentId ? 'https://www.youtube.com/watch?v=' + currentId : ''),
      playlistId: playlistId || null, videos,
      currentId
    },
    sceneTitles: sceneTitles || {},
    clock: { q: 1, remain: 360, running: false, stamp: 0 },
    finished: !!finished, createdAt: iso, updatedAt: iso
  });
}
function bytesToB64url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
async function deflateBytes(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function inflateBytes(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function encodePayload(payload) {
  const json = JSON.stringify(payload);
  const raw = new TextEncoder().encode(json);
  try {
    if (typeof CompressionStream !== 'undefined') {
      return '1' + bytesToB64url(await deflateBytes(raw));
    }
  } catch (e) { /* 圧縮できない環境では無圧縮で運ぶ */ }
  return '0' + bytesToB64url(raw);
}
async function encodeShareData(g) { return encodePayload(buildSharePayload(g)); }
/* フィルターした複数試合を1つのリンクにまとめる（v2形式。
   1試合の旧リンク v1 もそのまま読める） */
async function encodeMultiShareData(games) {
  return encodePayload({ v: 2, games: games.map(buildSharePayload) });
}
async function decodeSharePayload(data) {
  const flag = data.charAt(0);
  const bytes = b64urlToBytes(data.slice(1));
  const raw = flag === '1' ? await inflateBytes(bytes) : bytes;
  return JSON.parse(new TextDecoder().decode(raw));
}
async function decodeShareGames(data) {
  const p = await decodeSharePayload(data);
  if (p && p.v === 2 && Array.isArray(p.games)) return p.games.map(payloadToGame);
  return [payloadToGame(p)]; // 旧形式（1試合）
}
async function decodeShareData(data) { return (await decodeShareGames(data))[0]; }
async function buildShareUrl(g) {
  const key = g.id + '|' + g.updatedAt + '|' + g.comments.length;
  if (shareCache && shareCache.key === key) return shareCache.url;
  const url = SHARE_BASE_URL + await encodeShareData(g);
  shareCache = { key, url };
  return url;
}
function makeQr(url) {
  // 画面表示のQRは汚れ・破損がないので誤り訂正Lにして密度を下げる。
  // 入りきらない場合は例外になる（呼び出し側で案内文を出す）
  const qr = qrcode(0, 'L');
  qr.addData(url, 'Byte');
  qr.make();
  // 容量に入っても細かすぎるとカメラで読めないので、密度の上限で案内に切り替える
  if (qr.getModuleCount() > 145) throw new Error('qr too dense');
  return qr;
}
function makeQrSvg(url) {
  return makeQr(url).createSvgTag({ cellSize: 4, margin: 8, scalable: true, alt: '共有QRコード' });
}
/* QRをタップしたら全画面に大きく出す（読み取りやすくする）。もう一度タップで閉じる */
function showQrFullscreen(svg) {
  let ov = document.getElementById('qrFullscreen');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'qrFullscreen';
    ov.className = 'qr-fullscreen hidden';
    ov.addEventListener('click', () => ov.classList.add('hidden'));
    document.body.appendChild(ov);
  }
  ov.innerHTML = svg + '<div class="qr-note">タップで閉じます</div>';
  ov.classList.remove('hidden');
}
function renderShareQr(qrBox, url, noteHtml) {
  const svg = makeQrSvg(url);
  qrBox.innerHTML = svg + '<div class="qr-note">' + noteHtml + '（タップで大きく表示）</div>';
  qrBox.classList.remove('hidden');
  const svgEl = qrBox.querySelector('svg');
  if (svgEl) svgEl.addEventListener('click', () => showQrFullscreen(svg));
}
async function prepareShare(g) {
  const url = await buildShareUrl(g);
  const box = document.getElementById('shareResult');
  document.getElementById('shareUrl').value = url;
  box.classList.remove('hidden');
  return url;
}
function shareTextOf(g, url) {
  const team = gameTeamLabel(g);
  const head = team ? team + (g.title ? '（' + g.title + '）' : '') : gameHeadLabel(g);
  return head + ' の動画コメントです。\nアプリで開くと、コメント一覧から場面へ飛べます。\n' + url;
}
async function shareLink() {
  const g = game(); if (!g) return;
  if (!g.comments.length) { toast('先にコメントを付けてください'); return; }
  const url = await prepareShare(g);
  const text = shareTextOf(g, url);
  if (window.AndroidShare && window.AndroidShare.shareText) { window.AndroidShare.shareText(text); return; }
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { /* キャンセル時はコピー案内へ */ } }
  toast('リンクを作りました。下の欄からコピーしてください');
}
async function showShareQr() {
  const g = game(); if (!g) return;
  if (!g.comments.length) { toast('先にコメントを付けてください'); return; }
  const url = await prepareShare(g);
  const qrBox = document.getElementById('shareQrBox');
  const note = document.getElementById('shareNote');
  try {
    renderShareQr(qrBox, url, 'カメラで読み取ると、コメント入りの試合が開きます（コメント' + g.comments.length + '件）');
    note.textContent = '';
  } catch (e) {
    qrBox.classList.add('hidden');
    qrBox.innerHTML = '';
    note.textContent = 'コメントが多いため、QRコードには入りきりませんでした（コメント' + g.comments.length +
      '件）。上のリンクをLINEなどで送ってください。';
    toast('QRコードには入りきりませんでした');
  }
}
async function copyShareLink() {
  const g = game(); if (!g) return;
  const url = await prepareShare(g);
  const ta = document.getElementById('shareUrl');
  try {
    await navigator.clipboard.writeText(url);
    toast('リンクをコピーしました');
  } catch (e) {
    ta.focus(); ta.select();
    toast('リンクを選択しました。コピーしてください');
  }
}
/* 共有リンクからアプリが開かれたときに呼ばれる（MainActivity / share.html 経由）。
   同じ動画の試合が既にあれば、importData がその試合へマージし、
   マージ先（既存試合）のIDを返すので、そちらを開く。 */
window.onShareData = async function (data) {
  try {
    const incs = await decodeShareGames(String(data || ''));
    // 新しく増える試合の分だけ、上限の確認を最初に1回だけ取る
    const newCount = incs.filter(inc => !findImportTarget(inc)).length;
    if (newCount && !ensureRoomForGames(newCount)) { toast('取り込みをやめました'); return; }
    let firstId = null, added = 0;
    for (const inc of incs) {
      const r = importGame(inc, incs.length > 1, true);
      if (r) { if (!firstId) firstId = r.targetId; added += r.added; }
    }
    if (incs.length > 1) {
      curGameId = null; showView('view-home'); renderHome();
      toast(incs.length + '試合を取り込みました（新しいコメント ' + added + ' 件）');
    } else if (firstId) openGame(firstId);
  } catch (e) {
    toast('共有リンクを読み取れませんでした');
  }
};
/* フィルター結果のまとめて共有（ホーム） */
function filteredGames() { return filterGames(sortedGames(), gameSearch); }
async function prepareHomeShare() {
  const games = filteredGames();
  const url = SHARE_BASE_URL + await encodeMultiShareData(games);
  document.getElementById('homeShareUrl').value = url;
  document.getElementById('homeShareResult').classList.remove('hidden');
  return { games, url };
}
async function shareFilteredLink() {
  const { games, url } = await prepareHomeShare();
  if (!games.length) { toast('共有する試合がありません'); return; }
  const text = games.length + '試合の動画コメントです。\nアプリで開くと、試合ごとにコメントが見られます。\n' + url;
  if (window.AndroidShare && window.AndroidShare.shareText) { window.AndroidShare.shareText(text); return; }
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { /* コピー案内へ */ } }
  toast('リンクを作りました。下の欄からコピーしてください');
}
async function showFilteredQr() {
  const { games, url } = await prepareHomeShare();
  const qrBox = document.getElementById('homeShareQrBox');
  const note = document.getElementById('homeShareNote');
  const nc = games.reduce((n, g) => n + g.comments.length, 0);
  try {
    renderShareQr(qrBox, url, 'カメラで読み取ると、' + games.length + '試合（コメント' + nc + '件）が取り込まれます');
    note.textContent = '';
  } catch (e) {
    qrBox.classList.add('hidden'); qrBox.innerHTML = '';
    note.textContent = '試合・コメントが多いため、QRコードには入りきりませんでした（' + games.length +
      '試合・コメント' + nc + '件）。上のリンクをLINEなどで送ってください。';
    toast('QRコードには入りきりませんでした');
  }
}
async function copyHomeShareLink() {
  const { url } = await prepareHomeShare();
  try { await navigator.clipboard.writeText(url); toast('リンクをコピーしました'); }
  catch (e) {
    const ta = document.getElementById('homeShareUrl');
    ta.focus(); ta.select(); toast('リンクを選択しました。コピーしてください');
  }
}
window.__share = { buildSharePayload, payloadToGame, encodeShareData, decodeShareData, buildShareUrl, makeQrSvg, makeQr,
  encodeMultiShareData, decodeShareGames, filteredGames };
window.__video = { parseYtUrl, ytId, ytPlaylistId, videoList, currentVideoId, isPlaylist, onPlaylistKnown, videoLabel, fetchVideoTitles, applyVideoTitle, playlistError: () => ytPlaylistError };

/* ---------- 書き出し・取り込み ----------
   現在UIから届くのはホームのバックアップ書き出し・取り込みと、
   コメントのリンク/QR共有（上の節）。importData は共有取り込みと
   バックアップ復元の両方で使う（旧版の試合単位ファイルも取り込める）。 */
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
/* 取り込み先の試合を探す。同じ試合IDがあればそれを、無ければ
   同じ動画（同じ動画ID）の試合があればその試合をマージ先にする
   （複数あるときは更新が新しいもの）。どちらも無ければ null。 */
function findImportTarget(inc) {
  const byId = DB.games.find(g => g.id === inc.id);
  if (byId) return { game: byId, sameId: true };
  const incV = normalizeVideo(inc);
  const incIds = new Set(videoList(inc).map(v => v.id));
  if (!incV.playlistId && !incIds.size) return null;
  const sameVideo = DB.games.filter(g => {
    const gv = normalizeVideo(g);
    if (incV.playlistId && gv.playlistId === incV.playlistId) return true;
    return videoList(g).some(v => incIds.has(v.id));
  });
  if (!sameVideo.length) return null;
  sameVideo.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { game: sameVideo[0], sameId: false };
}
function eventSig(e) {
  return [e.vsec, e.vid || '', e.q, e.type, e.no || '', e.team, e.made ? 1 : 0, e.remain].join('|');
}
function commentSig(c, evSigOf) {
  const ref = c.target === 'scene' ? 's' + c.vsec
    : c.target === 'event' ? 'e' + (evSigOf(c.eventId) || c.eventId || '')
    : c.target === 'player' ? 'p' + c.no : 'g';
  // 同じ動画・同じ場面で投稿者と本文が同じコメントは、投稿時刻やIDが違っても重複とみなす
  return [ref, c.vid || '', c.author || '', c.text || '', c.text ? '' : (c.stamp || '')].join('|');
}
/* inc の記録とコメントを ex へマージする。同じ記録・同じコメントは
   IDだけでなく内容でも見分けて増やさない。追加したコメント数を返す。 */
function mergeGameInto(ex, inc, sameId) {
  ex.events = ex.events || []; ex.comments = ex.comments || [];
  // 記録：既存の同じ記録へ寄せる対応表を作り、無いものだけ足す
  const evMap = new Map(); // incの記録ID -> マージ後の記録ID
  const exEvById = new Map(ex.events.map(e => [e.id, e]));
  const exEvBySig = new Map(ex.events.map(e => [eventSig(e), e]));
  let nextSeq = ex.events.length ? Math.max(...ex.events.map(e => e.seq || 0)) + 1 : 1;
  for (const e of inc.events || []) {
    const hit = exEvById.get(e.id) || exEvBySig.get(eventSig(e));
    if (hit) { evMap.set(e.id, hit.id); continue; }
    const copy = Object.assign({}, e, { seq: sameId ? e.seq : nextSeq++ });
    ex.events.push(copy);
    exEvById.set(copy.id, copy); exEvBySig.set(eventSig(copy), copy);
    evMap.set(e.id, copy.id);
  }
  ex.events.sort((a, b) => a.seq - b.seq);
  // コメント：重複は増やさず、記録への参照と返信の親を付け替える
  const exEvSig = new Map(ex.events.map(e => [e.id, eventSig(e)]));
  const incEvSig = new Map((inc.events || []).map(e => [e.id, eventSig(e)]));
  const exCmById = new Map(ex.comments.map(c => [c.id, c]));
  const exCmBySig = new Map(ex.comments.map(c => [commentSig(c, id => exEvSig.get(id)), c]));
  const cmMap = new Map(); // incのコメントID -> マージ後のコメントID
  const addedComments = [];
  for (const c of inc.comments || []) {
    const hit = exCmById.get(c.id) || exCmBySig.get(commentSig(c, id => incEvSig.get(id)));
    if (hit) { cmMap.set(c.id, hit.id); continue; }
    const copy = Object.assign({}, c, {
      eventId: c.eventId ? (evMap.get(c.eventId) || null) : null
    });
    ex.comments.push(copy); addedComments.push(copy);
    exCmById.set(copy.id, copy);
    exCmBySig.set(commentSig(copy, id => exEvSig.get(id)), copy);
    cmMap.set(c.id, copy.id);
  }
  for (const c of addedComments) {
    if (c.parentId) c.parentId = cmMap.get(c.parentId) || null;
  }
  // 試合情報：同じ試合の再取り込みで新しい版なら上書き。
  // 同じ動画の別試合へのマージでは、既存の情報を消さず空欄だけ埋める。
  if (sameId && (inc.updatedAt || '') > (ex.updatedAt || '')) {
    for (const k of ['date', 'title', 'ownTeam', 'opponent', 'venue', 'qLen', 'roster', 'video', 'sceneTitles', 'finished']) if (inc[k] !== undefined) ex[k] = inc[k];
  } else if (!sameId) {
    for (const k of ['date', 'title', 'ownTeam', 'opponent', 'venue']) if (!ex[k] && inc[k]) ex[k] = inc[k];
    if ((!ex.roster || !ex.roster.length) && inc.roster && inc.roster.length) ex.roster = inc.roster;
    ex.sceneTitles = Object.assign({}, inc.sceneTitles || {}, ex.sceneTitles || {});
    // 動画情報：プレイリストと動画一覧を合わせる（既存の再生位置は消さない）
    const exV = normalizeVideo(ex), incV = normalizeVideo(inc);
    if (!exV.playlistId && incV.playlistId) { exV.playlistId = incV.playlistId; exV.url = incV.url; }
    const have = new Map(exV.videos.map(v => [v.id, v]));
    for (const v of incV.videos) {
      if (have.has(v.id)) { if (!have.get(v.id).title && v.title) have.get(v.id).title = v.title; }
      else { exV.videos.push({ id: v.id, title: v.title || '' }); have.set(v.id, v); }
    }
    if (!exV.currentId) exV.currentId = incV.currentId;
  }
  if ((inc.updatedAt || '') > (ex.updatedAt || '')) ex.updatedAt = inc.updatedAt;
  return addedComments.length;
}
/* 1試合を取り込む。同じ動画の試合があればマージし、重複コメントは増やさない */
function importGame(inc, quiet, capChecked) {
  const target = findImportTarget(inc);
  let targetId, added;
  if (target) {
    added = mergeGameInto(target.game, inc, target.sameId);
    targetId = target.game.id;
    saveDB();
    if (!quiet) toast(target.sameId
      ? '取り込みました（新しいコメント ' + added + ' 件）'
      : '同じ動画の試合にコメントをまとめました（新しいコメント ' + added + ' 件）');
  } else {
    if (!capChecked && !ensureRoomForGames(1)) return { targetId: null, added: 0, cancelled: true };
    const seen = new Set();
    inc.comments = (inc.comments || []).filter(c => {
      const sig = commentSig(c, () => '');
      if (seen.has(sig)) return false;
      seen.add(sig); return true;
    });
    added = inc.comments.length;
    DB.games.push(inc); targetId = inc.id; saveDB();
    if (!quiet) toast('試合を取り込みました');
  }
  if (!quiet) { if (curGameId) { renderGameHead(); switchTab(curTab); } else renderHome(); }
  return { targetId, added };
}
function importData(text) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { toast('ファイルを読み取れませんでした'); return null; }
  if (obj && (obj.kind === 'kantan-douga-coach-game' || obj.kind === 'kantan-stats-game') && obj.game) {
    return importGame(obj.game).targetId;
  }
  if (obj && (obj.kind === 'kantan-douga-coach-backup' || obj.kind === 'kantan-stats-backup') && obj.db && obj.db.games) {
    const over = obj.db.games.length - GAME_MAX;
    if (!confirm('全データをバックアップの内容で置き換えます。よろしいですか？' +
        (over > 0 ? '\n試合が' + obj.db.games.length + '件あるため、最も古い' + over + '件は保存されません（最大' + GAME_MAX + '件）。' : ''))) return;
    DB = obj.db;
    if (!DB.settings) DB.settings = { author: '' };
    if (over > 0) DB.games = sortedGames().slice(0, GAME_MAX);
    saveDB(); curGameId = null; showView('view-home'); renderHome();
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


/* ---------- テーマカラー（設定タブで選択） ----------
   スコアシートアプリと同じ8柄。テーマは CSS 変数（--accent など）で
   切り替え、body の data-theme 属性が入口で、柄は上のバー（.appbar）の
   背景画像だけに付く。デフォルトは従来どおり紺。設定は localStorage
   （THEME_KEY）に保存し、バックアップの対象には含めない（背景と同じ扱い）。 */
const THEME_KEY = 'kantan-douga-coach-theme-v1';
const THEME_NAMES = ['asanoha', 'ichimatsu', 'shippou', 'kikkou', 'stripe', 'dot', 'argyle', 'chevron'];
let themeName = '';
try {
  const themeRaw = localStorage.getItem(THEME_KEY);
  if (themeRaw && THEME_NAMES.indexOf(themeRaw) >= 0) themeName = themeRaw;
} catch (e) { /* ignore */ }
function applyTheme() {
  if (!document.body) return;
  if (themeName) document.body.setAttribute('data-theme', themeName);
  else document.body.removeAttribute('data-theme');
  for (const sw of document.querySelectorAll('.theme-swatch')) {
    const v = sw.getAttribute('data-theme');
    const on = (themeName === '' && v === 'default') || v === themeName;
    sw.classList.toggle('selected', on);
  }
}
function wireThemeSettings() {
  const sw = document.getElementById('themeSwatches');
  if (!sw) return;
  sw.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('.theme-swatch') : null;
    if (!btn) return;
    const v = btn.getAttribute('data-theme');
    themeName = (v && THEME_NAMES.indexOf(v) >= 0) ? v : '';
    try { localStorage.setItem(THEME_KEY, themeName); } catch (e) { /* ignore */ }
    applyTheme();
  });
  applyTheme();
}
window.__theme = { applyTheme, THEME_KEY, get name() { return themeName; } };
applyTheme();

/* ---------- 背景のカスタマイズ（一番後ろの背景だけ） ----------
   スコアシートアプリと同じ仕様：色プリセット／端末の写真＋白かぶせ
   （60〜97%、既定85%）。設定は専用キーで端末内にだけ保存し、
   全データのバックアップ（DB）には含めない。 */
const BG_KEY = 'kantan-douga-coach-bg-v1';
let bgSetting = { kind: 'default', color: '', data: '', overlay: 85 };
try {
  const bgParsed = JSON.parse(localStorage.getItem(BG_KEY) || 'null');
  if (bgParsed && (bgParsed.kind === 'color' || bgParsed.kind === 'image')) {
    bgSetting = {
      kind: bgParsed.kind,
      color: bgParsed.color || '',
      data: bgParsed.data || '',
      overlay: Math.min(97, Math.max(60, Number(bgParsed.overlay) || 85))
    };
  }
} catch (e) { /* ignore */ }
function saveBgSetting() {
  try { localStorage.setItem(BG_KEY, JSON.stringify(bgSetting)); } catch (e) { /* ignore */ }
}
function applyBg() {
  const b = document.body;
  if (!b) return;
  b.style.backgroundImage = '';
  b.style.backgroundColor = '';
  b.style.backgroundSize = '';
  b.style.backgroundPosition = '';
  b.style.backgroundRepeat = '';
  b.style.backgroundAttachment = '';
  if (bgSetting.kind === 'color' && bgSetting.color) {
    b.style.backgroundColor = bgSetting.color;
  } else if (bgSetting.kind === 'image' && bgSetting.data) {
    const a = bgSetting.overlay / 100;
    b.style.backgroundColor = '#f7f5f0';
    b.style.backgroundImage = 'linear-gradient(rgba(255,255,255,' + a + '), rgba(255,255,255,' + a + ')), url("' + bgSetting.data + '")';
    b.style.backgroundSize = 'cover';
    b.style.backgroundPosition = 'center center';
    b.style.backgroundRepeat = 'no-repeat';
    b.style.backgroundAttachment = 'fixed';
  }
  for (const sw of document.querySelectorAll('.bg-swatch')) {
    const v = sw.getAttribute('data-bg');
    const on = (bgSetting.kind === 'default' && v === 'default') ||
               (bgSetting.kind === 'color' && v === bgSetting.color);
    sw.classList.toggle('selected', on);
  }
  const ov = document.getElementById('bgOverlay');
  if (ov) ov.value = bgSetting.overlay;
  const ovv = document.getElementById('bgOverlayVal');
  if (ovv) ovv.textContent = bgSetting.overlay + '%';
  const st = document.getElementById('bgStatus');
  if (st) {
    st.textContent = '現在の背景：' + (bgSetting.kind === 'image' ? '写真（白かぶせ ' + bgSetting.overlay + '%）'
      : bgSetting.kind === 'color' ? '色（' + bgSetting.color + '）' : 'デフォルト');
  }
}
window.__bgPicked = function (dataUrl) {
  if (!dataUrl) return;
  bgSetting = { kind: 'image', color: '', data: dataUrl, overlay: bgSetting.overlay || 85 };
  saveBgSetting();
  applyBg();
};
function wireBgSettings() {
  const sw = document.getElementById('bgSwatches');
  if (sw) sw.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('.bg-swatch') : null;
    if (!btn) return;
    const v = btn.getAttribute('data-bg');
    bgSetting = v === 'default'
      ? { kind: 'default', color: '', data: '', overlay: bgSetting.overlay || 85 }
      : { kind: 'color', color: v, data: '', overlay: bgSetting.overlay || 85 };
    saveBgSetting();
    applyBg();
  });
  const pick = document.getElementById('btnBgPick');
  const fileInput = document.getElementById('bgFileInput');
  if (pick) pick.addEventListener('click', () => {
    if (window.AndroidBg && AndroidBg.pickImage) AndroidBg.pickImage();
    else if (fileInput) fileInput.click();
  });
  if (fileInput) fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1080 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      window.__bgPicked(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  });
  const reset = document.getElementById('btnBgReset');
  if (reset) reset.addEventListener('click', () => {
    bgSetting = { kind: 'default', color: '', data: '', overlay: 85 };
    saveBgSetting();
    applyBg();
  });
  const ov = document.getElementById('bgOverlay');
  if (ov) ov.addEventListener('input', () => {
    bgSetting.overlay = Math.min(97, Math.max(60, Number(ov.value) || 85));
    saveBgSetting();
    applyBg();
  });
  applyBg();
}
window.__bg = { applyBg, BG_KEY, get setting() { return bgSetting; } };

/* ---------- 設定タブ：アプリ情報（バージョン表示と外部リンク） ----------
   スコアシートアプリの設定タブ「アプリ情報」と同じ構成・文言にそろえる。 */
const HELP_URL = 'https://k3286.github.io/kantan-douga-coach/help.html';
const PRIVACY_URL = 'https://k3286.github.io/kantan-douga-coach/privacy-policy.html';
const FEEDBACK_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSdjpb5M2tBvlSvaW4_9JNNCQXbIRAhSEvvzs9u5tfqqeKmGqQ/viewform';
function wireSettingsInfo() {
  const v = document.getElementById('settingsVersion');
  if (v) v.textContent = APP_VERSION;
  const links = [['linkHelp', HELP_URL], ['linkPrivacy', PRIVACY_URL], ['linkFeedback', FEEDBACK_URL]];
  for (const [id, url] of links) {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', () => openExternal(url));
  }
}

/* ---------- 更新のお知らせ ----------
   公開中のバージョン情報ファイル（GitHub Pages の docs/version.json）を取得し、
   自分より新しい版があればバナーを出す。取得はこの確認だけに使い、
   個人情報は送らない。取得できないとき（オフライン等）は静かに何もしない。
   version.json は Play の審査が通って公開されてから上げる運用（先に上げない）。 */
const UPDATE_INFO_URL = 'https://k3286.github.io/kantan-douga-coach/version.json';
const UPDATE_DISMISS_KEY = 'kantan-douga-coach-update-dismissed';

function checkForUpdate() {
  if (!window.fetch) return Promise.resolve();
  return fetch(UPDATE_INFO_URL + '?t=' + Date.now(), { cache: 'no-store' })
    .then(r => r.json())
    .then(info => {
      if (!info || typeof info.versionCode !== 'number') return;
      if (info.versionCode <= APP_VERSION_CODE) return;
      let dismissed = 0;
      try { dismissed = parseInt(localStorage.getItem(UPDATE_DISMISS_KEY) || '0', 10) || 0; } catch (e) { /* ignore */ }
      if (dismissed >= info.versionCode) return;
      showUpdateBanner(info);
    })
    .catch(() => { /* 取得できないときは何もしない */ });
}

function showUpdateBanner(info) {
  if (document.getElementById('updateBanner')) return;
  const bar = document.createElement('div');
  bar.id = 'updateBanner';
  bar.className = 'update-banner';
  const msg = document.createElement('span');
  msg.className = 'update-banner-msg';
  msg.textContent = '新しい版 ' + (info.versionName || '') + ' があります';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'update-banner-btn';
  btn.textContent = 'Playで更新';
  btn.addEventListener('click', () => {
    if (window.AndroidUpdate && AndroidUpdate.openStorePage) AndroidUpdate.openStorePage();
    else openExternal('https://play.google.com/store/apps/details?id=jp.k3286.kantandougacoach');
  });
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'update-banner-close';
  close.setAttribute('aria-label', '閉じる');
  close.textContent = '×';
  close.addEventListener('click', () => {
    try { localStorage.setItem(UPDATE_DISMISS_KEY, String(info.versionCode)); } catch (e) { /* ignore */ }
    bar.remove();
  });
  bar.appendChild(msg);
  bar.appendChild(btn);
  bar.appendChild(close);
  if (document.body) document.body.insertBefore(bar, document.body.firstChild);
}
window.__update = { checkForUpdate, showUpdateBanner, UPDATE_INFO_URL, UPDATE_DISMISS_KEY };
window.addEventListener('load', () => { setTimeout(checkForUpdate, 1500); });

/* ---------- イベント配線 ---------- */
function init() {
  renderHome();
  updateBannerVisibility(); // 起動時は試合一覧（ネイティブ側の表示と合わせる）
  for (const b of document.querySelectorAll('#homeTabs button')) {
    b.addEventListener('click', () => switchHomeTab(b.dataset.htab));
  }
  wireThemeSettings();
  wireBgSettings();
  document.getElementById('btnNewGame').addEventListener('click', () => {
    const g = newGame();
    if (!g) { toast('新しい試合の作成をやめました'); return; }
    openGame(g.id); switchTab('config');
    toast('試合を作りました。まず試合情報を入れてください');
  });
  const searchInput = document.getElementById('gameSearch');
  const dateFromInput = document.getElementById('gameDateFrom');
  const dateToInput = document.getElementById('gameDateTo');
  searchInput.addEventListener('input', () => { gameSearch.query = searchInput.value; renderHome(); });
  dateFromInput.addEventListener('change', () => { gameSearch.dateFrom = dateFromInput.value; renderHome(); });
  dateToInput.addEventListener('change', () => { gameSearch.dateTo = dateToInput.value; renderHome(); });
  wireDateText('gameDateFrom'); wireDateText('gameDateTo'); wireDateText('cfgDate');
  document.getElementById('btnSearchClear').addEventListener('click', () => {
    gameSearch.query = ''; gameSearch.dateFrom = ''; gameSearch.dateTo = '';
    searchInput.value = ''; dateFromInput.value = ''; dateToInput.value = '';
    syncDateText('gameDateFrom'); syncDateText('gameDateTo');
    renderHome(); searchInput.focus();
  });
  document.getElementById('listLimit').addEventListener('change', (ev) => {
    if (!DB.settings) DB.settings = { author: '' };
    DB.settings.listLimit = Number(ev.target.value);
    saveDB(); renderHome();
    toast('試合一覧の表示件数を変えました');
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
  const adjustClock = (delta) => { const g = game(); if (!g) return; g.clock.remain = Math.max(0, clockRemain(g) + delta); g.clock.stamp = Date.now(); saveDB(); renderRecord(); };
  document.getElementById('clkMinus').addEventListener('click', () => adjustClock(-10));
  document.getElementById('clkPlus').addEventListener('click', () => adjustClock(10));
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
    g.events.pop(); touchGame(g); renderRecord(); toast('1つ戻しました');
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
    touchGame(g); renderGameHead(); renderRecord();
  });

  /* 動画 */
  document.getElementById('btnVideoSave').addEventListener('click', () => {
    const g = game(); if (!g) return;
    const url = document.getElementById('videoUrl').value.trim();
    const parsed = parseYtUrl(url);
    if (url && !parsed.videoId && !parsed.playlistId) {
      toast('YouTubeの動画かプレイリストのURLを貼ってください');
      return;
    }
    const before = normalizeVideo(g);
    const sameList = parsed.playlistId && before.playlistId === parsed.playlistId;
    g.video = {
      url,
      playlistId: parsed.playlistId,
      videos: sameList ? before.videos : [],
      currentId: parsed.videoId || (sameList ? before.currentId : null)
    };
    resetPlayerState();
    touchGame(g); renderVideo();
    toast(parsed.playlistId ? 'プレイリストを保存しました' : '動画URLを保存しました');
  });
  document.getElementById('btnVideoOpen').addEventListener('click', () => {
    const g = game(); if (!g.video.url) { toast('URLが未保存です'); return; }
    openExternal(g.video.url);
  });
  document.getElementById('btnMomentList').addEventListener('click', () => {
    setListPop(!document.body.classList.contains('list-pop'));
  });
  document.getElementById('btnListClose').addEventListener('click', () => setListPop(false));
  document.getElementById('btnSceneNow').addEventListener('click', () => {
    const g = game(); if (!g) return;
    if (!currentVideoId(g) && !normalizeVideo(g).playlistId) { toast('先に動画のURLを保存してください'); return; }
    if (ytState === 2 || ytState === 0) {
      // 止まっている間は「再開」ボタンになる
      ytCommand('playVideo');
      ytState = 1; renderSceneBtn();
      return;
    }
    ytCommand('pauseVideo');
    ytState = 2; renderSceneBtn();
    if (ytTime == null) { toast('止めた位置が取れませんでした。もう一度お試しください'); return; }
    openInlineThread(document.querySelector('#tab-video .vplayer'), 'v:vplayer', { kind: 'scene', gameId: g.id, vsec: Math.floor(ytTime), vid: ytVideoId || currentVideoId(g) }, { pop: true });
    inlinePanel.querySelector('.itext').focus({ preventScroll: true });
  });

  wireSettingsInfo();

  wireSeekBar();
  document.getElementById('btnFilterShareLink').addEventListener('click', shareFilteredLink);
  document.getElementById('btnFilterShareQr').addEventListener('click', showFilteredQr);
  document.getElementById('btnHomeShareCopy').addEventListener('click', copyHomeShareLink);
  document.getElementById('btnShareLink').addEventListener('click', shareLink);
  document.getElementById('btnShareQr').addEventListener('click', showShareQr);
  document.getElementById('btnShareCopy').addEventListener('click', copyShareLink);
  document.getElementById('btnYtCommentPreview').addEventListener('click', previewYtComments);

  /* 選手ページ */
  document.getElementById('btnBackGame').addEventListener('click', () => { showView('view-game'); switchTab('stats'); });

  /* 試合情報 */
  document.getElementById('btnCfgSave').addEventListener('click', () => {
    const g = game(); if (!g) return;
    g.date = document.getElementById('cfgDate').value || g.date;
    g.title = document.getElementById('cfgTitle').value.trim();
    g.venue = document.getElementById('cfgVenue').value.trim();
    const ql = parseInt(document.getElementById('cfgQLen').value, 10);
    if (ql && ql !== g.qLen) { g.qLen = ql; if (g.clock.q === 1 && !g.events.length) g.clock.remain = ql * 60; }
    touchGame(g); renderGameHead(); toast('保存しました');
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
  document.getElementById('btnGameDelete').addEventListener('click', () => {
    const g = game(); if (!g) return;
    if (!confirm('この試合のデータをすべて削除します。よろしいですか？')) return;
    DB.games = DB.games.filter(x => x.id !== g.id); saveDB();
    curGameId = null; showView('view-home'); renderHome(); toast('削除しました');
  });
}
document.addEventListener('DOMContentLoaded', init);
