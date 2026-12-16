/* 測量杭 写真撮影アプリ — 画面・データ保存 */
(function () {
  'use strict';
  const C = window.KuiCore;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const APP_VER = '1.5.1';
  // 解像度プリセット（4:3 横固定）。台帳枠 8.67cm 幅での印刷密度を併記
  const QUALITY = {
    low: { label: '軽量', w: 1024, h: 768, kb: 150, dpi: 300, note: '容量優先・印刷判読の下限' },
    std: { label: '標準', w: 1280, h: 960, kb: 300, dpi: 375, note: 'おすすめ' },
    high: { label: '高画質', w: 1600, h: 1200, kb: 500, dpi: 470, note: '細部重視・容量約1.7倍' }
  };
  const qOf = set => QUALITY[set && set.quality] || QUALITY.std;
  function qualitySelect(id, val) {
    return `<div class="qsel">${Object.entries(QUALITY).map(([k, q]) => `<label class="qopt"><input type="radio" name="${id}" value="${k}"${k === val ? ' checked' : ''}>
      <span><b>${q.label}</b>${q.note ? `<em>${q.note}</em>` : ''}<br><small>${q.w}×${q.h}・1枚約${q.kb}KB以内・印刷${q.dpi}dpi相当</small></span></label>`).join('')}</div>`;
  }
  const qVal = id => (document.querySelector(`input[name="${id}"]:checked`) || {}).value || 'std';


  // ================= IndexedDB =================
  const DB = {
    db: null,
    open() {
      return new Promise((res, rej) => {
        const r = indexedDB.open('kuiPhoto', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('sites', { keyPath: 'id' });
          const ps = d.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
          ps.createIndex('siteId', 'siteId');
          d.createObjectStore('blobs', { keyPath: 'id' });
        };
        r.onsuccess = () => { this.db = r.result; res(); };
        r.onerror = () => rej(r.error);
      });
    },
    run(stores, mode, fn) {
      return new Promise((res, rej) => {
        const t = this.db.transaction(stores, mode);
        let out;
        const ret = fn(t, v => { out = v; });
        if (ret && typeof ret === 'object' && 'onsuccess' in ret) ret.onsuccess = () => { out = ret.result; };
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error || new Error('保存に失敗しました（容量不足の可能性）'));
      });
    },
    all(store) { return this.run([store], 'readonly', t => t.objectStore(store).getAll()); },
    get(store, k) { return this.run([store], 'readonly', t => t.objectStore(store).get(k)); },
    put(store, v) { return this.run([store], 'readwrite', t => t.objectStore(store).put(v)); },
    photosOf(siteId) { return this.run(['photos'], 'readonly', t => t.objectStore('photos').index('siteId').getAll(siteId)); },
    blob(id) { return this.get('blobs', id).then(r => r && r.buf); }
  };

  // ================= 状態 =================
  const S = {
    site: null, photos: [], tab: 'shoot', sel: null, cat: '1',
    gps: null, gpsErr: null, ptMap: {}, view: null, listFilter: 'all'
  };
  const defaultsSettings = () => ({ quality: 'std', kindPos: 'auto' });
  const kindPos = () => (S.site && S.site.settings.kindPos) || 'auto';
  const kindCode = p => (p.kind && C.KIND[p.kind]) ? p.kind : C.kindCodeOf(p.name, kindPos());
  const kindName = p => C.KIND[kindCode(p)];
  const isCtrl = p => C.CTRL_CODES.includes(kindCode(p));
  const kindUnsure = p => !p.kind && !C.kindSure(p.name, kindPos());
  const CTRL_COLOR = { KJ: '#1a5fd1', TK: '#7a3fb8' };
  function kindLabel(p) {
    const c = kindCode(p);
    if (C.CTRL_CODES.includes(c)) return `<span class="pill" style="background:${CTRL_COLOR[c]};color:#fff">${C.KIND[c]}</span>`;
    if (kindUnsure(p)) return `${esc(C.KIND.Y)}<span class="pill" style="background:#fff4e5;color:var(--warn);margin-left:4px">判定できず</span>`;
    return esc(C.KIND[c]);
  }
  const kindPt = name => S.ptMap[name] ? kindName(S.ptMap[name]) : C.kindOf(name, kindPos());
  function kindPosSelect(id, val) {
    return `<select id="${id}">${Object.entries(C.KIND_POS).map(([k, v]) => `<option value="${k}"${k === val ? ' selected' : ''}>${v}</option>`).join('')}</select>`;
  }

  function toast(msg, ms = 2200) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), ms);
  }
  const busy = (on, msg) => { $('#busy').textContent = msg || '処理中…'; $('#busy').classList.toggle('on', !!on); };
  function openDlg(html) { $('#dlgBody').innerHTML = html; const d = $('#dlg'); if (!d.open) d.showModal(); return d; }
  function closeDlg() { const d = $('#dlg'); if (d.open) d.close(); }
  function fmtDate(t) { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${C.pad(d.getHours())}:${C.pad(d.getMinutes())}`; }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // ================= GPS =================
  function startGPS() {
    if (!('geolocation' in navigator)) { S.gpsErr = 'この端末はGPS非対応'; renderGps(); return; }
    navigator.geolocation.watchPosition(p => {
      S.gps = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
      S.gpsErr = null; updateGpsXY(); renderGps();
      if (S.view === 'site') {
        if (S.tab === 'shoot') renderNearby();
        if (S.tab === 'map') drawMap();
      }
    }, e => {
      S.gpsErr = e.code === 1 ? '位置情報が許可されていません' : 'GPS測位できません';
      renderGps();
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 30000 });
    setInterval(renderGps, 5000);
  }
  function updateGpsXY() {
    if (S.gps && S.site && S.site.zone > 0) {
      try { const xy = C.llToXY(S.gps.lat, S.gps.lon, S.site.zone); S.gps.x = xy.x; S.gps.y = xy.y; } catch (e) { }
    } else if (S.gps) { delete S.gps.x; delete S.gps.y; }
  }
  const gpsFresh = () => S.gps && Date.now() - S.gps.t < 60000;
  function renderGps() {
    const b = $('#gpsBadge');
    if (!gpsFresh()) { b.className = 'gps bad'; b.textContent = S.gpsErr ? 'GPSなし' : 'GPS測位中'; return; }
    const a = Math.round(S.gps.acc);
    b.className = 'gps ' + (a <= 10 ? 'good' : a <= 30 ? 'mid' : 'bad');
    b.textContent = 'GPS ±' + a + 'm';
  }

  // ================= 写真の集計 =================
  const active = () => S.photos.filter(p => p.active);
  function status(name) {
    let a = null, b = null;
    for (const p of S.photos) if (p.active && p.point === name) { if (p.cat === '1') a = p; else if (p.cat === '2') b = p; }
    return { far: a, near: b, st: a && b ? 'done' : (a || b ? 'part' : '') };
  }
  function fileName(p) {
    const seq = C.pad(p.seq, 3);
    if (p.cat === 'other') return `${seq}_${C.sanitizeName(p.label || 'その他')}${p.memo ? '_' + C.sanitizeName(p.memo) : ''}.jpg`;
    return `${seq}_${p.point}_${p.cat}.jpg`;
  }
  function rebuildPtMap() { S.ptMap = {}; for (const p of S.site.points) S.ptMap[p.name] = p; }
  const hasXY = p => p && typeof p.x === 'number' && typeof p.y === 'number';

  // ================= 画面切替 =================
  async function goHome() {
    S.view = 'home'; S.site = null; S.lastZip = null;
    $('#tabs').classList.add('hidden'); $('#backBtn').classList.add('hidden');
    $('#title').textContent = '測量杭 写真撮影';
    const sites = (await DB.all('sites')).sort((a, b) => b.updated - a.updated);
    const iosHint = /iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone;
    let est = '';
    if (navigator.storage && navigator.storage.estimate) {
      try { const e = await navigator.storage.estimate(); est = `使用量 ${(e.usage / 1048576).toFixed(1)}MB`; } catch (e) { }
    }
    $('#main').innerHTML = `
      ${iosHint ? `<div class="alert"><b>はじめに：ホーム画面に追加してください</b><br>Safari下部の共有ボタン <b>⬆︎</b> →「ホーム画面に追加」。追加せずに使うと、iPhoneが写真データを自動削除することがあります。</div>` : ''}
      <div class="card"><h2>現場一覧</h2>
        ${sites.length ? sites.map(s => `<div class="site"><div><b>${esc(s.name)}</b><br><small>測点 ${s.points.length}点・更新 ${fmtDate(s.updated)}${s.lastExport ? '' : '・<span style="color:var(--warn)">未出力</span>'}</small></div><button class="btn pri" data-act="open" data-id="${s.id}">開く</button></div>`).join('') : '<p class="note">まだ現場がありません。</p>'}
      </div>
      <div class="card"><h2>新しい現場</h2>
        <label class="f">現場名</label><input id="newName" placeholder="例：○○町△△番地 境界確認">
        <label class="f">座標系（SIMAの座標の系番号）</label>${zoneSelect('newZone', -1)}
        <p class="note">系がわからない場合は「自動判定」を選ぶと、現地でGPSを使って判定します。</p>
        <label class="f">杭種記号の位置（点名のどこに杭種の英字があるか）</label>${kindPosSelect('newKP', 'auto')}
        <p class="note">例：N1132＝先頭、E22800M＝末尾。自動は「数字の直後の末尾英字」を優先します。点ごとに手で直すこともできます。</p>
        <label class="f">写真の解像度（4:3 横・この現場の全写真に適用）</label>${qualitySelect('newQ', 'std')}
        <button class="btn pri blk" data-act="create">作成して SIMA を読み込む</button>
        <button class="btn blk" style="margin-top:8px" data-act="createNoSima">SIMAなしで作成</button>
      </div>
      <div class="card"><h2>メール送信先（お気に入り）</h2>
        <p class="note">${favs().length ? favs().map(x => esc(x.name)).join('・') : 'ZIPをメールで送る相手を登録しておけます。'}</p>
        <button class="btn blk" data-act="favDlg">送信先の登録・編集</button>
      </div>
      <div class="card"><h2>バックアップから復元</h2>
        <p class="note">このアプリで出力したZIPから現場を復元します（機種変更・データ消失時）。</p>
        <button class="btn blk" data-act="restore">ZIPを選んで復元</button>
      </div>
      <p class="note" style="text-align:center">${est}　ver ${APP_VER}　${navigator.onLine ? 'オンライン' : 'オフライン'}</p>`;
  }
  function zoneSelect(id, val) {
    let h = `<select id="${id}"><option value="-1"${val === -1 ? ' selected' : ''}>自動判定（現地GPSで判定）</option>`;
    for (let z = 1; z <= 19; z++) h += `<option value="${z}"${val === z ? ' selected' : ''}>${['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ', 'Ⅷ', 'Ⅸ', 'Ⅹ', 'Ⅺ', 'Ⅻ', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX'][z]}系（${z}）</option>`;
    h += `<option value="0"${val === 0 ? ' selected' : ''}>任意座標（GPSを使わない）</option></select>`;
    return h;
  }

  async function openSite(id) {
    const site = await DB.get('sites', id);
    if (!site) return goHome();
    S.site = site; S.site.settings = Object.assign(defaultsSettings(), site.settings || {});
    if (!QUALITY[S.site.settings.quality]) S.site.settings.quality = 'std';
    S.photos = (await DB.photosOf(id)).sort((a, b) => a.seq - b.seq);
    rebuildPtMap(); updateGpsXY();
    S.view = 'site'; S.sel = site.lastSel && S.ptMap[site.lastSel] ? site.lastSel : null;
    S.cat = '1'; if (S.sel) S.cat = status(S.sel).far ? '2' : '1';
    $('#tabs').classList.remove('hidden'); $('#backBtn').classList.remove('hidden');
    $('#title').textContent = site.name;
    localStorage.setItem('kuiLastSite', id);
    setTab(S.tab || 'shoot');
    requestPersist();
  }
  async function saveSite() { S.site.updated = Date.now(); await DB.put('sites', S.site); }
  async function requestPersist() {
    try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) { }
  }

  function setTab(t) {
    S.tab = t; if (t !== 'list') S.bulk = null;
    document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    ({ shoot: renderShoot, list: renderList, map: renderMap, out: renderOut })[t]();
    window.scrollTo(0, 0);
  }

  // ================= 撮影タブ =================
  function renderShoot() {
    const p = S.sel ? S.ptMap[S.sel] : null;
    const st = p ? status(p.name) : null;
    const needZone = S.site.zone === -1;
    const noPts = !S.site.points.length;
    $('#main').innerHTML = `
      ${needZone ? `<div class="alert">座標系が未設定です。現地でGPSが安定したら <button class="btn" data-act="autoZone">系を自動判定</button></div>` : ''}
      ${noPts ? `<div class="alert">測点がありません。「出力・設定」からSIMAを読み込むか、「＋点追加」で登録してください。</div>` : ''}
      <div class="card">
        ${p ? `<div class="row" style="align-items:flex-start"><div><div class="pt-name">${esc(p.name)}</div>
          <div class="pt-kind">${kindLabel(p)}${p.kind && !isCtrl(p) ? '（手動）' : ''}${p.src === 'added' ? '・現場追加点' : ''} <button class="btn" style="min-height:30px;padding:2px 10px;font-size:13px" data-act="kindDlg">杭種を変更</button></div></div>
          <div style="flex:0;text-align:right" id="selDist"></div></div>
          <div style="margin-top:6px"><span class="pill ${st.far ? 'ok' : ''}">遠景 ${st.far ? '✓' : '未'}</span><span class="pill ${st.near ? 'ok' : ''}">近景 ${st.near ? '✓' : '未'}</span></div>
          ${needSetting(p) ? `<div class="row" style="margin-top:10px;flex-wrap:nowrap;gap:6px"><span class="note" style="flex:0 0 auto">標識：</span>
            <div class="seg setseg" style="margin:0;flex:1">
              <button data-act="setSt" data-v="既設" class="${p.setting === '既設' ? 'on' : ''}">既設</button>
              <button data-act="setSt" data-v="新設" class="${p.setting === '新設' ? 'on' : ''}">新設</button></div>
            ${p.setting ? '' : '<span class="pill" style="background:#fff4e5;color:var(--warn);flex:0 0 auto">未選択</span>'}</div>` : '<p class="note" style="margin:10px 0 0">表示杭のため、既設・新設の選択は不要です。</p>'}
          <div class="seg"><button data-act="cat" data-v="1" class="${S.cat === '1' ? 'on' : ''}">遠景 _1</button><button data-act="cat" data-v="2" class="${S.cat === '2' ? 'on' : ''}">近景 _2</button></div>
          <button class="shoot" data-act="shoot">📷 ${S.cat === '1' ? '遠景' : '近景'}を撮影${(S.cat === '1' ? st.far : st.near) ? '（撮り直し）' : ''}</button>
          <p class="note" style="text-align:center;margin:6px 0 0">📱 スマホを<b>横向き</b>にして撮影（4:3 横で保存）</p>
          <div class="thumbs">
            <div class="thumb" ${st.far ? `data-act="view" data-id="${st.far.id}"` : ''}>${st.far ? `<img src="${st.far.thumb}"><span>遠景</span>` : '遠景 未撮影'}</div>
            <div class="thumb" ${st.near ? `data-act="view" data-id="${st.near.id}"` : ''}>${st.near ? `<img src="${st.near.thumb}"><span>近景</span>` : '近景 未撮影'}</div>
          </div>
          ${st.st === 'done' ? `<button class="btn pri blk" style="margin-top:10px" data-act="next">次の未撮影点へ ▶</button>` : ''}`
        : `<p style="margin:4px 0 0;font-size:17px">点を選んでください</p><p class="note">下の候補をタップ、または点名で検索・音声入力。</p>`}
      </div>
      <div class="card"><h2>点を選ぶ</h2>
        <div class="row" style="flex-wrap:nowrap">
          <input id="q" placeholder="点名で検索（例：1132）" autocomplete="off" style="flex:1">
          <button class="btn" data-act="voice" style="flex:0 0 auto">🎤</button>
        </div>
        <div id="qres"></div>
        <select id="ptSel" style="margin-top:8px"><option value="">一覧から選択（${S.site.points.length}点）</option>
          ${S.site.points.map(q => `<option value="${esc(q.name)}"${q.name === S.sel ? ' selected' : ''}>${esc(q.name)}　${status(q.name).st === 'done' ? '✓' : ''}</option>`).join('')}</select>
        <div class="row" style="margin-top:8px">
          <button class="btn" data-act="addPt">＋点追加</button>
          <button class="btn" data-act="other">杭以外の写真</button>
        </div>
      </div>
      <div class="card"><h2 id="nearTitle">近くの点</h2><div id="nearby"></div></div>`;
    renderNearby();
    const q = $('#q');
    q.addEventListener('input', () => showQuery(q.value));
    $('#ptSel').addEventListener('change', e => { if (e.target.value) selectPoint(e.target.value); });
  }
  function showQuery(v) {
    const res = v ? C.matchPoints(v, S.site.points).slice(0, 8) : [];
    $('#qres').innerHTML = res.map(candHTML).join('') || (v ? '<p class="note">該当なし（＋点追加で新規登録できます）</p>' : '');
  }
  function candHTML(p) {
    const st = status(p.name).st;
    let d = '';
    if (gpsFresh() && S.gps.x != null && hasXY(p)) {
      const r = C.distBearing(S.gps, p);
      d = `<span class="arrow" style="transform:rotate(${r.b}deg)">↑</span> ${r.d < 1000 ? r.d.toFixed(0) + 'm' : (r.d / 1000).toFixed(1) + 'km'}<br><small>${C.bearingLabel(r.b)}</small>`;
    }
    return `<div class="cand" data-act="sel" data-name="${esc(p.name)}"><span class="st ${st}"></span><b>${esc(p.name)}</b><small class="note">${kindLabel(p)}${settingBadge(p)}</small><span class="d">${d}</span></div>`;
  }
  function renderNearby() {
    const box = $('#nearby'); if (!box) return;
    const pts = S.site.points;
    let list, title;
    if (gpsFresh() && S.gps.x != null) {
      list = pts.filter(hasXY).map(p => ({ p, d: C.distBearing(S.gps, p).d })).sort((a, b) => a.d - b.d).slice(0, 6).map(o => o.p);
      title = `近くの点（GPS ±${Math.round(S.gps.acc)}m・誤差に注意）`;
    } else {
      list = pts.filter(p => status(p.name).st !== 'done').slice(0, 6);
      title = 'GPSなし：未撮影の点（登録順）';
    }
    $('#nearTitle').textContent = title;
    box.innerHTML = list.map(candHTML).join('') || '<p class="note">候補はありません。</p>';
    const sd = $('#selDist');
    if (sd) {
      const p = S.ptMap[S.sel];
      if (p && gpsFresh() && S.gps.x != null && hasXY(p)) {
        const r = C.distBearing(S.gps, p);
        sd.innerHTML = `<span class="arrow" style="font-size:34px;transform:rotate(${r.b}deg)">↑</span><div style="font-size:20px;font-weight:700">${r.d.toFixed(r.d < 10 ? 1 : 0)}m</div><small class="note" style="white-space:nowrap">${C.bearingLabel(r.b)}方向</small>`;
      } else sd.innerHTML = '';
    }
  }
  function selectPoint(name) {
    S.sel = name; const st = status(name); S.cat = st.far && !st.near ? '2' : '1';
    S.site.lastSel = name; saveSite();
    if (S.tab !== 'shoot') setTab('shoot'); else renderShoot();
  }
  function nextPoint() {
    const un = S.site.points.filter(p => status(p.name).st !== 'done' && p.name !== S.sel);
    if (!un.length) { toast('すべての点の撮影が完了しています'); return; }
    let nx = un[0];
    if (gpsFresh() && S.gps.x != null) {
      const w = un.filter(hasXY).sort((a, b) => C.distBearing(S.gps, a).d - C.distBearing(S.gps, b).d);
      if (w.length) nx = w[0];
    } else {
      const i = S.site.points.findIndex(p => p.name === S.sel);
      nx = S.site.points.slice(i + 1).find(p => status(p.name).st !== 'done') || un[0];
    }
    selectPoint(nx.name);
    toast(`次の点：${nx.name}`);
  }

  // ---------- 撮影・圧縮・保存 ----------
  let pendingShot = null;
  function startShot(info) { pendingShot = info; const i = $('#camIn'); i.value = ''; i.click(); }
  function loadImg(url) { return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('画像を読み込めません')); im.src = url; }); }
  function toBlob(c, q) { return new Promise(res => c.toBlob(res, 'image/jpeg', q)); }
  async function compress(file, settings) {
    const buf = await file.arrayBuffer();
    const exifD = C.readExifDate(buf);
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImg(url);
      const W = img.naturalWidth, H = img.naturalHeight;
      // 4:3 横に中央切り抜き（台帳枠 8.67×6.5cm と同じ比率。縦向き写真は上下を切る）
      let sx = 0, sy = 0, cw = W, ch = H;
      if (W * 3 > H * 4) { cw = Math.round(H * 4 / 3); sx = Math.round((W - cw) / 2); }
      else { ch = Math.round(W * 3 / 4); sy = Math.round((H - ch) / 2); }
      const Q = qOf(settings);
      const k = Math.min(1, Q.w / cw);
      const w = Math.round(cw * k / 4) * 4, h = w * 3 / 4;
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, sx, sy, cw, ch, 0, 0, w, h);
      const portrait = H > W;
      let q = 0.85, blob;
      for (; ;) { blob = await toBlob(c, q); if (blob.size <= Q.kb * 1024 || q <= 0.45) break; q -= 0.08; }
      const t = document.createElement('canvas'); const ts = 240 / Math.max(w, h);
      t.width = Math.round(w * ts); t.height = Math.round(h * ts);
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      const thumb = t.toDataURL('image/jpeg', 0.6);
      c.width = c.height = 0;
      return { jpeg: new Uint8Array(await blob.arrayBuffer()), thumb, date: exifD || new Date(), w, h, portrait };
    } finally { URL.revokeObjectURL(url); }
  }
  async function onCamera(e) {
    const file = e.target.files && e.target.files[0];
    const info = pendingShot; pendingShot = null;
    if (!file || !info) return;
    busy(true, '圧縮・保存中…');
    try {
      const r = await compress(file, S.site.settings);
      const g = gpsFresh() && S.gps.acc < 200 ? S.gps : null;
      const desc = info.cat === 'other' ? 'OTHER' : `${info.point}_${info.cat}`;
      const data = C.insertExif(r.jpeg, { date: r.date, lat: g && g.lat, lon: g && g.lon, desc });
      const meta = {
        siteId: S.site.id, seq: S.site.seq, point: info.point || '', cat: info.cat, label: info.label || '', memo: info.memo || '',
        takenAt: r.date.getTime(), lat: g ? g.lat : null, lon: g ? g.lon : null, acc: g ? Math.round(g.acc) : null,
        size: data.length, w: r.w, h: r.h, thumb: r.thumb, active: true, created: Date.now()
      };
      const replaced = info.cat !== 'other' ? S.photos.filter(p => p.active && p.point === info.point && p.cat === info.cat) : [];
      S.site.seq += 1; S.site.updated = S.site.changedAt = Date.now();
      await DB.run(['photos', 'blobs', 'sites'], 'readwrite', t => {
        const ps = t.objectStore('photos');
        for (const o of replaced) { o.active = false; ps.put(o); }
        const rq = ps.add(meta);
        rq.onsuccess = () => { meta.id = rq.result; t.objectStore('blobs').put({ id: rq.result, buf: data.buffer }); };
        t.objectStore('sites').put(S.site);
      });
      S.photos.push(meta);
      busy(false);
      if (r.portrait) openDlg(`<h3>縦向きで撮影されました</h3><img src="${r.thumb}" style="width:100%;border-radius:8px"><p>台帳の枠（4:3 横）に合わせて<b>上下を切り取って</b>保存しました。杭や周囲が欠けていれば撮り直してください。</p><p class="note">スマホを横向きに構えて撮影すると切り取りは起きません。</p><button class="btn pri blk" data-act="close">OK</button>`);
      if (info.cat === 'other') { toast(`保存しました：${fileName(meta)}（${Math.round(data.length / 1024)}KB）`); renderShoot(); return; }
      toast(`${info.point} ${info.cat === '1' ? '遠景' : '近景'} 保存（${Math.round(data.length / 1024)}KB）`);
      if (info.cat === '1' && !status(info.point).near) S.cat = '2';
      renderShoot();
    } catch (err) {
      busy(false); S.site.seq = Math.max(S.site.seq, 1);
      openDlg(`<h3>保存できませんでした</h3><p>${esc(err.message || err)}</p><p class="note">端末の空き容量が不足している可能性があります。ZIP出力してから不要データを削除してください。</p><button class="btn pri blk" data-act="close">閉じる</button>`);
    }
  }

  async function viewPhoto(id) {
    const p = S.photos.find(x => x.id === id); if (!p) return;
    const buf = await DB.blob(id);
    const url = buf ? URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' })) : p.thumb;
    openDlg(`<h3>${esc(fileName(p))}</h3><img src="${url}" style="width:100%;border-radius:8px">
      <p class="note">撮影 ${fmtDate(p.takenAt)}・${Math.round(p.size / 1024)}KB・${p.w}×${p.h}${p.acc != null ? '・GPS±' + p.acc + 'm' : ''}</p>
      <div class="row"><button class="btn warn" data-act="delPhoto" data-id="${p.id}">この写真を削除</button><button class="btn pri" data-act="close">閉じる</button></div>`);
  }
  async function deletePhoto(id) {
    const p = S.photos.find(x => x.id === id); if (!p) return;
    if (!confirm(`${fileName(p)} を削除しますか？（撮り直し前の写真があれば、それが復活します）`)) return;
    const prev = p.cat !== 'other' ? S.photos.filter(x => !x.active && x.point === p.point && x.cat === p.cat).sort((a, b) => b.seq - a.seq)[0] : null;
    await DB.run(['photos', 'blobs'], 'readwrite', t => {
      t.objectStore('photos').delete(id); t.objectStore('blobs').delete(id);
      if (prev) { prev.active = true; t.objectStore('photos').put(prev); }
    });
    S.photos = S.photos.filter(x => x.id !== id);
    S.site.changedAt = Date.now(); await saveSite();
    closeDlg(); toast('削除しました'); setTab(S.tab);
  }

  // ---------- 点追加・その他写真 ----------
  function addPointDlg() {
    const canPos = gpsFresh() && S.gps.x != null;
    openDlg(`<h3>点を追加</h3>
      <label class="f">点名（先頭の英字で杭種を判定：S石 C コンクリ P プラ M 金属プレート R 鋲 N 刻み I 表示杭 Y等 図上点）</label>
      <input id="apName" placeholder="例：P601" autocapitalize="characters">
      <p class="note" id="apKind"></p>
      <label class="f">杭種</label>
      <select id="apKindSel"><option value="">自動（点名から判定）</option>${C.KIND_CODES.map(k => `<option value="${k}">${k}：${C.KIND[k]}</option>`).join('')}<optgroup label="杭写真とは別フォルダ">${C.CTRL_CODES.map(k => `<option value="${k}">${C.KIND[k]}</option>`).join('')}</optgroup></select>
      <label class="f">標識の既設・新設</label><select id="apSet"><option value="">未選択</option><option>既設</option><option>新設</option></select>
      <label class="f"><input type="checkbox" id="apPos" ${canPos ? 'checked' : 'disabled'} style="width:auto;min-height:0"> 現在のGPS位置を点の位置として記録${canPos ? `（±${Math.round(S.gps.acc)}m）` : '（GPSなし）'}</label>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="close">取消</button><button class="btn pri" data-act="addPtOk">追加して選択</button></div>`);
    const n = $('#apName');
    n.addEventListener('input', () => { $('#apKind').textContent = n.value ? '自動判定：' + C.kindOf(n.value, kindPos()) : ''; });
    n.focus();
  }
  async function addPointOk() {
    const raw = $('#apName').value.trim();
    const name = C.sanitizeName(raw.normalize('NFKC')).toUpperCase();
    if (!name) return toast('点名を入力してください');
    if (S.ptMap[name]) { closeDlg(); selectPoint(name); toast('既にある点です'); return; }
    const p = { name, src: 'added', x: null, y: null, h: null };
    if ($('#apKindSel').value) p.kind = $('#apKindSel').value;
    if ($('#apSet').value) p.setting = $('#apSet').value;
    if ($('#apPos').checked && S.gps && S.gps.x != null) { p.x = +S.gps.x.toFixed(3); p.y = +S.gps.y.toFixed(3); p.gpsAcc = Math.round(S.gps.acc); }
    S.site.points.push(p); rebuildPtMap(); S.site.changedAt = Date.now(); await saveSite();
    closeDlg(); selectPoint(name);
    if (name !== raw.toUpperCase()) toast(`点名を「${name}」として登録しました`);
  }
  async function setSetting(v) {
    const p = S.ptMap[S.sel]; if (!p) return;
    p.setting = p.setting === v ? '' : v;   // 同じボタンをもう一度押すと未選択に戻す
    S.site.changedAt = Date.now(); await saveSite(); renderShoot();
  }
  const needSetting = p => !C.NO_SETTING_CODES.includes(kindCode(p));
  const settingOf = p => needSetting(p) ? (p.setting || '') : '';
  const settingBadge = p => settingOf(p) ? `<span class="pill" style="margin-left:4px;${settingOf(p) === '新設' ? 'background:#e6f4ea;color:#1d7a3e' : ''}">${settingOf(p)}</span>` : '';
  function kindDlg() {
    const p = S.ptMap[S.sel]; if (!p) return;
    const auto = C.kindOf(p.name, kindPos());
    openDlg(`<h3>${esc(p.name)} の杭種</h3><p class="note">点名からの自動判定：${esc(auto)}（${esc(C.KIND_POS[kindPos()].replace(/（.*$/, ''))}）</p>
      <div class="qsel">
        <label class="qopt"><input type="radio" name="kd" value=""${!p.kind ? ' checked' : ''}><span><b>自動</b><br><small>${esc(auto)}</small></span></label>
        ${C.KIND_CODES.map(k => `<label class="qopt"><input type="radio" name="kd" value="${k}"${p.kind === k ? ' checked' : ''}><span><b>${C.KIND[k]}</b>　<small>${k}</small></span></label>`).join('')}
      </div>
      <p class="note" style="margin:12px 0 6px"><b>基準点・多角点</b>（点名のまま「基準点・多角点写真」フォルダに分けて出力。台帳には入りません）</p>
      <div class="qsel">
        ${C.CTRL_CODES.map(k => `<label class="qopt"><input type="radio" name="kd" value="${k}"${p.kind === k ? ' checked' : ''}><span><b>${C.KIND[k]}</b></span></label>`).join('')}
      </div>
      ${p.kindChangedAt ? `<p class="note">前回の変更：${fmtDate(p.kindChangedAt)}（${esc(p.kindBefore || '')} → ${esc(kindName(p))}）</p>` : ''}
      <p class="note">撮影の前でも後でも変更できます。写真はそのままで、杭種だけが変わります。${S.site.lastExport ? '<b>ZIP出力済みの現場です。変更後はZIPを出力し直してください。</b>' : ''}</p>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="close">取消</button><button class="btn pri" data-act="kindOk">決定</button></div>`);
  }
  async function kindOk() {
    const p = S.ptMap[S.sel]; if (!p) return;
    const v = qVal('kd') === 'std' ? '' : qVal('kd');
    const before = kindName(p);
    if (v) p.kind = v; else delete p.kind;
    if (kindName(p) !== before) { p.kindChangedAt = Date.now(); p.kindBefore = before; S.site.changedAt = Date.now(); }
    await saveSite(); closeDlg(); toast(`${p.name}：${kindName(p)}`); renderShoot();
  }
  function otherDlg() {
    openDlg(`<h3>杭以外の写真</h3><p class="note">「その他写真」フォルダに分けて出力され、台帳処理には混ざりません。</p>
      <label class="f">区分</label>
      <select id="otLabel"><option>現況</option><option>引照点</option><option>全景</option><option>その他</option></select>
      <label class="f">メモ（任意・ファイル名に入ります）</label><input id="otMemo" placeholder="例：${esc(S.sel || 'N1132')}付近 ブロック塀">
      <div class="row" style="margin-top:12px"><button class="btn" data-act="close">取消</button><button class="btn pri" data-act="otherShoot">📷 撮影</button></div>`);
  }

  // ---------- 音声 ----------
  function voice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return toast('この端末は音声認識に対応していません');
    if (!navigator.onLine) return toast('音声認識は電波のある場所でのみ使えます。検索・候補・一覧をご利用ください', 3500);
    const r = new SR(); r.lang = 'ja-JP'; r.interimResults = false; r.maxAlternatives = 5;
    toast('点名を話してください（例：「エヌ 1132」）', 4000);
    r.onresult = ev => {
      const alts = Array.from(ev.results[0]).map(a => a.transcript);
      for (const a of alts) {
        const q = C.speechToName(a);
        const m = C.matchPoints(q, S.site.points);
        if (m.length === 1) { selectPoint(m[0].name); toast(`「${a}」→ ${m[0].name}`); return; }
        if (m.length > 1) { $('#q').value = q; showQuery(q); toast(`「${a}」の候補 ${m.length}件`); return; }
      }
      toast(`「${alts[0]}」に該当する点がありません`);
    };
    r.onerror = e => toast('音声認識エラー：' + e.error);
    r.start();
  }

  // ---------- 系の自動判定 ----------
  function detectZone() {
    if (!gpsFresh()) return null;
    const pts = S.site.points.filter(hasXY);
    if (!pts.length) return null;
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    let best = null, bd = Infinity;
    for (let z = 1; z <= 19; z++) {
      const xy = C.llToXY(S.gps.lat, S.gps.lon, z);
      const d = Math.hypot(xy.x - cx, xy.y - cy);
      if (d < bd) { bd = d; best = z; }
    }
    return bd < 30000 ? { zone: best, dist: bd } : { zone: null, dist: bd };
  }
  async function autoZone() {
    const r = detectZone();
    if (!r) return toast('GPSと座標付きの測点が必要です');
    if (!r.zone) return toast(`どの系でも測点から${(r.dist / 1000).toFixed(0)}km以上離れています。任意座標の可能性があります`, 4000);
    S.site.zone = r.zone; updateGpsXY(); await saveSite();
    toast(`${r.zone}系と判定しました（測点中心まで約${Math.round(r.dist)}m）`, 3500);
    setTab(S.tab);
  }

  // ================= 点一覧 =================
  function renderList() {
    const pts = S.site.points;
    const f = S.listFilter;
    const shown = pts.filter(p => f === 'all' || (f === 'todo' && status(p.name).st !== 'done') || (f === 'added' && p.src === 'added')
      || (f === 'ctrl' && isCtrl(p)) || (f === 'unsure' && kindUnsure(p)));
    const others = active().filter(p => p.cat === 'other');
    const nUnsure = pts.filter(kindUnsure).length, nCtrl = pts.filter(isCtrl).length;
    const B = S.bulk;
    $('#main').innerHTML = `
      <div class="card"><div class="seg segs" style="margin:0">
        <button data-act="lf" data-v="all" class="${f === 'all' ? 'on' : ''}">すべて</button>
        <button data-act="lf" data-v="todo" class="${f === 'todo' ? 'on' : ''}">未完了</button>
        <button data-act="lf" data-v="ctrl" class="${f === 'ctrl' ? 'on' : ''}">基準点等${nCtrl ? ' ' + nCtrl : ''}</button>
        <button data-act="lf" data-v="unsure" class="${f === 'unsure' ? 'on' : ''}">要確認${nUnsure ? ' ' + nUnsure : ''}</button>
        <button data-act="lf" data-v="added" class="${f === 'added' ? 'on' : ''}">追加点</button></div>
        ${f === 'unsure' ? '<p class="note" style="margin:8px 0 0">点名から杭種を判定できず「図上点」扱いになっている点です。基準点・多角点や実際の杭種を設定してください。</p>' : ''}
        ${B ? '' : `<button class="btn blk" style="margin-top:10px" data-act="bulkOn">まとめて杭種・既設新設を設定</button>`}</div>
      <div class="card list"${B ? ' style="margin-bottom:150px"' : ''}>${shown.map(p => B ? bulkRow(p) : candHTML(p)).join('') || '<p class="note">該当する点はありません。</p>'}</div>
      ${others.length && !B ? `<div class="card"><h2>杭以外の写真（${others.length}枚）</h2>${others.map(p => `<div class="cand" data-act="view" data-id="${p.id}"><img src="${p.thumb}" style="width:64px;border-radius:6px"><span>${esc(fileName(p))}</span></div>`).join('')}</div>` : ''}
      ${B ? `<div class="bulkbar"><div class="row" style="flex-wrap:nowrap"><b style="flex:0 0 auto">${B.size}点を選択</b>
          <button class="btn" style="flex:0 0 auto;min-height:38px" data-act="bulkAll">表示中を全選択</button></div>
        <div class="row" style="margin-top:8px;flex-wrap:nowrap">
          <select id="bulkKind"><option value="__keep" selected>杭種：変更しない</option><option value="">自動（点名から判定）</option>${C.KIND_CODES.map(k => `<option value="${k}">${C.KIND[k]}</option>`).join('')}<optgroup label="杭写真とは別フォルダ">${C.CTRL_CODES.map(k => `<option value="${k}">${C.KIND[k]}</option>`).join('')}</optgroup></select>
          <select id="bulkSet" style="max-width:40%"><option value="__keep">標識：変更しない</option><option value="既設">既設</option><option value="新設">新設</option><option value="">未選択に戻す</option></select></div>
        <div class="row" style="margin-top:8px"><button class="btn" data-act="bulkOff">やめる</button><button class="btn pri" data-act="bulkApply" ${B.size ? '' : 'disabled'}>適用</button></div></div>` : ''}`;
  }
  function bulkRow(p) {
    const on = S.bulk.has(p.name);
    return `<div class="cand" data-act="bsel" data-name="${esc(p.name)}"><span style="font-size:22px;width:26px;color:${on ? 'var(--g)' : '#aaa'}">${on ? '☑' : '☐'}</span><b>${esc(p.name)}</b><small class="note">${kindLabel(p)}${settingBadge(p)}</small></div>`;
  }
  async function bulkApply() {
    const v = $('#bulkKind').value, sv = $('#bulkSet').value; let n = 0, m = 0;
    for (const nm of S.bulk) {
      const p = S.ptMap[nm]; if (!p) continue;
      if (v !== '__keep') {
        const before = kindName(p);
        if (v) p.kind = v; else delete p.kind;
        if (kindName(p) !== before) { p.kindChangedAt = Date.now(); p.kindBefore = before; n++; }
      }
      if (sv !== '__keep' && needSetting(p) && (p.setting || '') !== sv) { p.setting = sv; m++; }
    }
    if (n || m) S.site.changedAt = Date.now();
    await saveSite(); S.bulk = null;
    toast([v !== '__keep' ? `杭種 ${n}点を「${v ? C.KIND[v] : '自動'}」` : '', sv !== '__keep' ? `標識 ${m}点を「${sv || '未選択'}」` : ''].filter(Boolean).join('、') + 'にしました'); renderList();
  }

  // ================= 配置図 =================
  const M = { cx: 0, cy: 0, sc: 1, ptrs: new Map(), moved: false, init: false, follow: false };
  function renderMap() {
    $('#main').innerHTML = `<div class="mapwrap" id="mapwrap"><canvas id="map"></canvas>
      <div class="mapbtns"><button class="btn" data-act="mapFit">全体</button><button class="btn" data-act="mapMe">現在地</button>
      <button class="btn" data-act="mapZ" data-v="1.5">＋</button><button class="btn" data-act="mapZ" data-v="0.67">－</button></div></div>
      <p class="note">●灰：未撮影 ●橙：片方のみ ●緑：完了（▲基準点 ■多角点）◎青：現在地（円はGPS誤差）。点をタップで選択。</p>`;
    const cv = $('#map');
    cv.addEventListener('pointerdown', mapDown); cv.addEventListener('pointermove', mapMove);
    cv.addEventListener('pointerup', mapUp); cv.addEventListener('pointercancel', mapUp);
    cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.offsetX, e.offsetY); }, { passive: false });
    if (!M.init || M.site !== S.site.id) { mapFit(); M.init = true; M.site = S.site.id; }
    drawMap();
  }
  function mapFit() {
    const pts = S.site.points.filter(hasXY);
    const cv = $('#map'); if (!cv) return;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!pts.length) { if (S.gps && S.gps.x != null) { M.cx = S.gps.x; M.cy = S.gps.y; M.sc = 2; } return; }
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
    M.cx = (minx + maxx) / 2; M.cy = (miny + maxy) / 2;
    M.sc = Math.min((W - 60) / Math.max(maxy - miny, 5), (H - 60) / Math.max(maxx - minx, 5));
  }
  const w2s = (x, y, W, H) => [W / 2 + (y - M.cy) * M.sc, H / 2 - (x - M.cx) * M.sc];
  function drawMap() {
    const cv = $('#map'); if (!cv) return;
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    // 縮尺バー
    const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
    const len = steps.find(s => s * M.sc > 60) || 2000;
    g.strokeStyle = '#333'; g.lineWidth = 2; g.beginPath(); g.moveTo(12, H - 16); g.lineTo(12 + len * M.sc, H - 16); g.stroke();
    g.fillStyle = '#333'; g.font = '12px sans-serif'; g.fillText(len + 'm', 14, H - 22);
    g.fillText('N↑', 12, 18);
    // 画地
    g.strokeStyle = 'rgba(31,78,61,.35)'; g.lineWidth = 1;
    for (const pc of (S.site.parcels || [])) {
      const ps = pc.points.map(n => S.ptMap[n]).filter(hasXY); if (ps.length < 2) continue;
      g.beginPath(); ps.forEach((p, i) => { const [sx, sy] = w2s(p.x, p.y, W, H); i ? g.lineTo(sx, sy) : g.moveTo(sx, sy); }); g.closePath(); g.stroke();
    }
    const pts = S.site.points.filter(hasXY);
    const showLabel = pts.length < 60 || M.sc > 3;
    for (const p of pts) {
      const [sx, sy] = w2s(p.x, p.y, W, H);
      if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) continue;
      const st = status(p.name).st;
      g.fillStyle = st === 'done' ? '#1d7a3e' : st === 'part' ? '#c98a00' : '#9aa19a';
      const r = p.name === S.sel ? 9 : 6, kc = kindCode(p);
      g.beginPath();
      if (kc === 'KJ') { g.moveTo(sx, sy - r * 1.4); g.lineTo(sx + r * 1.2, sy + r * 0.8); g.lineTo(sx - r * 1.2, sy + r * 0.8); g.closePath(); }
      else if (kc === 'TK') g.rect(sx - r, sy - r, r * 2, r * 2);
      else g.arc(sx, sy, r, 0, Math.PI * 2);
      g.fill();
      if (p.name === S.sel) { g.strokeStyle = '#d9342b'; g.lineWidth = 3; g.beginPath(); g.arc(sx, sy, 14, 0, Math.PI * 2); g.stroke(); }
      if (showLabel) { g.fillStyle = '#111'; g.font = (p.name === S.sel ? 'bold 15px' : '12px') + ' sans-serif'; g.fillText(p.name, sx + 9, sy - 7); }
    }
    if (gpsFresh() && S.gps.x != null) {
      const [sx, sy] = w2s(S.gps.x, S.gps.y, W, H);
      g.fillStyle = 'rgba(26,95,209,.15)'; g.beginPath(); g.arc(sx, sy, Math.max(8, S.gps.acc * M.sc), 0, Math.PI * 2); g.fill();
      g.fillStyle = '#1a5fd1'; g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(sx, sy, 8, 0, Math.PI * 2); g.fill(); g.stroke();
      if (M.follow) { M.cx = S.gps.x; M.cy = S.gps.y; }
    }
  }
  function zoomAt(f, ox, oy) {
    const cv = $('#map'), W = cv.clientWidth, H = cv.clientHeight;
    const wy = M.cy + (ox - W / 2) / M.sc, wx = M.cx - (oy - H / 2) / M.sc;
    M.sc = Math.min(Math.max(M.sc * f, 0.005), 200);
    M.cy = wy - (ox - W / 2) / M.sc; M.cx = wx + (oy - H / 2) / M.sc; drawMap();
  }
  function mapDown(e) { e.target.setPointerCapture(e.pointerId); M.ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY, sx: e.offsetX, sy: e.offsetY }); M.moved = false; M.follow = false; }
  function mapMove(e) {
    const p = M.ptrs.get(e.pointerId); if (!p) return;
    if (M.ptrs.size === 1) {
      const dx = e.offsetX - p.x, dy = e.offsetY - p.y;
      if (Math.abs(e.offsetX - p.sx) + Math.abs(e.offsetY - p.sy) > 6) M.moved = true;
      M.cy -= dx / M.sc; M.cx += dy / M.sc; drawMap();
    } else if (M.ptrs.size === 2) {
      const [a, b] = [...M.ptrs.values()];
      const d0 = Math.hypot(a.x - b.x, a.y - b.y);
      p.x = e.offsetX; p.y = e.offsetY;
      const d1 = Math.hypot(a.x - b.x, a.y - b.y);
      if (d0 > 0) zoomAt(d1 / d0, (a.x + b.x) / 2, (a.y + b.y) / 2);
      M.moved = true; return;
    }
    p.x = e.offsetX; p.y = e.offsetY;
  }
  function mapUp(e) {
    const wasTap = !M.moved && M.ptrs.size === 1;
    M.ptrs.delete(e.pointerId);
    if (!wasTap) return;
    const cv = $('#map'), W = cv.clientWidth, H = cv.clientHeight;
    let best = null, bd = 24;
    for (const p of S.site.points.filter(hasXY)) {
      const [sx, sy] = w2s(p.x, p.y, W, H); const d = Math.hypot(sx - e.offsetX, sy - e.offsetY);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) selectPoint(best.name);
  }

  // ================= 出力・設定 =================
  function renderOut() {
    const pts = S.site.points, act = active();
    let done = 0, part = 0;
    for (const p of pts) { const s = status(p.name).st; if (s === 'done') done++; else if (s === 'part') part++; }
    const others = act.filter(p => p.cat === 'other').length;
    const old = S.photos.filter(p => !p.active).length;
    const size = act.reduce((s, p) => s + p.size, 0);
    const le = S.site.lastExport;
    const stale = !le || (S.site.changedAt || 0) > le;
    const set = S.site.settings;
    $('#main').innerHTML = `
      <div class="card"><h2>撮影状況</h2><div class="stat">
        <div><b>${pts.length}</b><small>測点</small></div><div><b style="color:var(--ok)">${done}</b><small>完了</small></div>
        <div><b style="color:var(--part)">${part}</b><small>片方のみ</small></div><div><b>${pts.length - done - part}</b><small>未撮影</small></div></div>
        <p class="note">解像度：${qOf(set).label}（${qOf(set).w}×${qOf(set).h}）<br>出力対象 ${act.length}枚（杭以外 ${others}枚）・約${(size / 1048576).toFixed(1)}MB</p></div>
      <div class="card"><h2>ZIP出力（PC取込・バックアップ）</h2>
        ${stale ? `<div class="alert">${le ? `最後の出力（${fmtDate(le)}）以降に、撮影・削除・杭種の変更があります。PCに取り込み済みの場合は、ZIPを出力し直してリネームからやり直してください。` : 'まだ一度も出力していません。その日の撮影が終わったら出力して、PCやクラウドに保存してください。'}</div>` : `<p class="note">最終出力：${fmtDate(le)}</p>`}
        <button class="btn pri blk" data-act="export">ZIPを作成</button>
        <p class="note">内容：杭写真／基準点・多角点写真／その他写真／撮影記録.csv／測点一覧.csv${(S.site.parcels || []).length ? '／並び順案.csv' : ''}／復元用データ</p></div>
      <div class="card"><h2>測点データ（SIMA）</h2>
        <p class="note">読込済み ${pts.filter(p => p.src !== 'added').length}点・現場追加 ${pts.filter(p => p.src === 'added').length}点${(S.site.parcels || []).length ? '・画地 ' + S.site.parcels.length + '件' : ''}</p>
        <button class="btn blk" data-act="sima">SIMAを読み込む（追加・更新）</button></div>
      <div class="card"><h2>設定</h2>
        <label class="f">座標系</label>${zoneSelect('setZone', S.site.zone)}
        <button class="btn blk" style="margin-top:8px" data-act="autoZone">現在地から系を自動判定</button>
        <label class="f">杭種記号の位置（変更すると全点の自動判定が変わります。手動で直した点はそのまま）</label>${kindPosSelect('setKP', set.kindPos || 'auto')}
        <label class="f">写真の解像度（変更すると、これ以降に撮る写真から適用）</label>${qualitySelect('setQ', set.quality)}
        <label class="f">現場名</label><input id="setName" value="${esc(S.site.name)}">
        <button class="btn pri blk" style="margin-top:10px" data-act="saveSet">設定を保存</button></div>
      <div class="card"><h2>データ整理</h2>
        <button class="btn blk" data-act="purgeOld" ${old ? '' : 'disabled'}>撮り直し前の写真を削除（${old}枚）</button>
        <button class="btn warn blk" style="margin-top:8px" data-act="delSite">この現場を削除</button>
        <p class="note">削除は元に戻せません。先にZIP出力してください。</p></div>`;
  }
  async function saveSettings() {
    const z = +$('#setZone').value;
    S.site.zone = z; const nq = qVal('setQ');
    if (nq !== S.site.settings.quality && S.photos.length && !confirm('解像度を変更すると、この現場の写真で画質が混在します。変更しますか？')) return;
    S.site.settings.quality = nq;
    S.site.settings.kindPos = $('#setKP').value;
    const nm = $('#setName').value.trim(); if (nm) S.site.name = nm;
    $('#title').textContent = S.site.name;
    updateGpsXY(); await saveSite(); toast('保存しました'); renderOut();
  }

  // ---------- SIMA ----------
  let simaTarget = null;
  function pickSima(target) { simaTarget = target; const i = $('#simaIn'); i.value = ''; i.click(); }
  async function onSima(e) {
    const f = e.target.files && e.target.files[0]; if (!f || !S.site) return;
    try {
      const text = C.decodeText(await f.arrayBuffer());
      const r = C.parseSIMA(text);
      if (!r.points.length) throw new Error('A01（座標）行が見つかりません。SIMA形式か確認してください。');
      let add = 0, upd = 0;
      for (const p of r.points) {
        const ex = S.ptMap[p.name];
        if (ex) { Object.assign(ex, { x: p.x, y: p.y, h: p.h, no: p.no, src: 'sima' }); upd++; }
        else { S.site.points.push({ name: p.name, no: p.no, x: p.x, y: p.y, h: p.h, src: 'sima' }); add++; }
      }
      if (r.parcels.length) S.site.parcels = r.parcels;
      S.site.simaName = f.name;
      rebuildPtMap(); await saveSite(); M.init = false;
      let msg = `<h3>SIMAを読み込みました</h3><p>追加 ${add}点・更新 ${upd}点${r.parcels.length ? `・画地 ${r.parcels.length}件（並び順案を出力できます）` : ''}</p>`;
      if (r.warnings.length) msg += `<div class="alert">${r.warnings.slice(0, 10).map(esc).join('<br>')}${r.warnings.length > 10 ? `<br>ほか${r.warnings.length - 10}件` : ''}</div>`;
      if (S.site.zone === -1) {
        const z = detectZone();
        if (z && z.zone) { S.site.zone = z.zone; updateGpsXY(); await saveSite(); msg += `<p>現在地から <b>${z.zone}系</b> と判定しました。</p>`; }
        else msg += `<p class="note">座標系は現地でGPSが取れたときに自動判定できます（撮影画面のボタン）。</p>`;
      }
      openDlg(msg + `<button class="btn pri blk" data-act="close">OK</button>`);
      setTab(S.tab);
    } catch (err) {
      openDlg(`<h3>読み込めませんでした</h3><p>${esc(err.message)}</p><button class="btn pri blk" data-act="close">閉じる</button>`);
    }
  }

  // ---------- 現場作成 ----------
  async function createSite(withSima) {
    const name = ($('#newName').value || '').trim() || `現場 ${new Date().toLocaleDateString('ja-JP')}`;
    const site = { id: uid(), name, zone: +$('#newZone').value, points: [], parcels: [], seq: 1, created: Date.now(), updated: Date.now(), settings: { quality: qVal('newQ'), kindPos: $('#newKP').value }, lastExport: null };
    await DB.put('sites', site);
    await openSite(site.id);
    if (withSima) pickSima();
  }

  // ---------- ZIP 出力 ----------
  const safeFolder = s => String(s).replace(/[\\/:*?"<>|]/g, '-').trim() || 'site';
  async function exportZip() {
    busy(true, 'ZIP作成中…');
    try {
      const act = active().sort((a, b) => a.seq - b.seq);
      const root = safeFolder(S.site.name);
      const entries = [], recs = [];
      const recRows = [['撮影連番', 'ファイル名', '区分', '点名', '杭種', '撮影区分', '撮影日時', '緯度', '経度', 'GPS誤差m', '現場追加点', 'メモ']];
      for (const p of act) {
        const buf = await DB.blob(p.id); if (!buf) continue;
        const fn = fileName(p);
        const folder = p.cat === 'other' ? 'その他写真' : (S.ptMap[p.point] && isCtrl(S.ptMap[p.point]) ? '基準点・多角点写真' : '杭写真');
        entries.push({ name: `${root}/${folder}/${fn}`, data: new Uint8Array(buf), date: new Date(p.takenAt) });
        const pt = S.ptMap[p.point];
        recRows.push([p.seq, fn, p.cat === 'other' ? p.label : (pt && isCtrl(pt) ? kindName(pt) : '杭'), p.point, p.cat === 'other' ? '' : kindPt(p.point), p.cat === '1' ? '遠景' : p.cat === '2' ? '近景' : '',
          C.exifDate(new Date(p.takenAt)), p.lat != null ? p.lat.toFixed(7) : '', p.lon != null ? p.lon.toFixed(7) : '', p.acc ?? '', pt && pt.src === 'added' ? '○' : '', p.memo || '']);
        const { thumb, ...m } = p; recs.push(Object.assign(m, { path: `${folder}/${fn}` }));
      }
      const enc = new TextEncoder();
      const now = new Date();
      entries.push({ name: `${root}/撮影記録.csv`, data: enc.encode(C.csv(recRows)), date: now });
      const ptRows = [['点名', '杭種', '杭種記号', '既設新設', '杭種の決め方', '杭種変更日時', 'X(北)', 'Y(東)', '遠景', '近景', '現場追加点']];
      for (const p of S.site.points) { const s = status(p.name); ptRows.push([p.name, kindName(p), kindCode(p), settingOf(p), p.kind ? '手動' : (kindUnsure(p) ? '判定できず' : '点名(' + ({ auto: '自動', head: '先頭', tail: '末尾' })[kindPos()] + ')'), p.kindChangedAt ? C.exifDate(new Date(p.kindChangedAt)) : '', p.x ?? '', p.y ?? '', s.far ? '○' : '', s.near ? '○' : '', p.src === 'added' ? '○' : '']); }
      entries.push({ name: `${root}/測点一覧.csv`, data: enc.encode(C.csv(ptRows)), date: now });
      if ((S.site.parcels || []).length) {
        const rows = [['地権者名', '並び順', '点名', '地番', 'X', 'Y']];
        for (const pc of S.site.parcels) {
          C.orderParcel(pc.points, S.ptMap).forEach((nm, i) => { const p = S.ptMap[nm]; rows.push(['', i + 1, nm, pc.name, p ? p.x : '', p ? p.y : '']); });
        }
        entries.push({ name: `${root}/並び順案.csv`, data: enc.encode(C.csv(rows)), date: now });
      }
      const backup = { format: 'kuiphoto-1', app: APP_VER, exported: now.toISOString(), site: Object.assign({}, S.site), photos: recs };
      entries.push({ name: `${root}/_復元用データ.json`, data: enc.encode(JSON.stringify(backup)), date: now });
      const blob = new Blob(C.makeZipParts(entries), { type: 'application/zip' });
      const stamp = `${now.getFullYear()}${C.pad(now.getMonth() + 1)}${C.pad(now.getDate())}_${C.pad(now.getHours())}${C.pad(now.getMinutes())}`;
      const zipName = `${root}_${stamp}.zip`;
      S.site.lastExport = Date.now(); await DB.put('sites', S.site);
      busy(false);
      const file = new File([blob], zipName, { type: 'application/zip' });
      const canShare = navigator.canShare && navigator.canShare({ files: [file] });
      S.lastZip = file; S.lastZipInfo = { count: act.length, canShare };
      showZipDlg();
    } catch (err) {
      busy(false);
      openDlg(`<h3>ZIPを作成できませんでした</h3><p>${esc(err.message || err)}</p><button class="btn pri blk" data-act="close">閉じる</button>`);
    }
  }
  function showZipDlg() {
    const f = S.lastZip; if (!f) return;
    const mb = f.size / 1048576;
    openDlg(`<h3>ZIPを作成しました</h3><p>${esc(f.name)}<br>${S.lastZipInfo.count}枚・${mb.toFixed(1)}MB</p>
      ${S.lastZipInfo.canShare ? `<button class="btn pri blk" data-act="shareZip">共有・保存（ファイル／Drive／メール等）</button>` : ''}
      <button class="btn blk" style="margin-top:8px" data-act="dlZip">ダウンロード</button>
      <p class="note">iPhone：「共有・保存」→「"ファイル"に保存」が確実です。</p>
      <h3 style="margin-top:16px;font-size:16px">メールで送る</h3>
      ${favButtons()}
      ${mb > 20 ? `<p class="alert" style="margin-top:8px">ZIPが${mb.toFixed(0)}MBあります。メールの添付上限（多くは20〜25MB）を超えて送れない場合は、「共有・保存」からGoogleドライブ等に保存して共有してください。</p>` : ''}
      <p class="note" id="mailMsg"></p>
      <button class="btn blk" style="margin-top:4px" data-act="favDlg">送信先の登録・編集</button>
      <button class="btn blk" style="margin-top:8px" data-act="close">閉じる</button>`);
  }
  // ---------- メール送信先（お気に入り・端末内に保存） ----------
  const FAV_KEY = 'kuiMailFav';
  const favs = () => { try { return JSON.parse(localStorage.getItem(FAV_KEY) || '[]'); } catch (e) { return []; } };
  const saveFavs = a => localStorage.setItem(FAV_KEY, JSON.stringify(a));
  function favButtons() {
    const f = favs();
    if (!f.length) return '<p class="note">よく使う送信先を登録すると、ここにボタンが出ます。</p>';
    return f.map((x, i) => `<button class="btn blk" style="margin-top:8px;justify-content:flex-start;text-align:left" data-act="mailZip" data-i="${i}">📧 <b>${esc(x.name)}</b><small style="margin-left:auto;color:var(--mut);overflow:hidden;text-overflow:ellipsis">${esc(x.email)}</small></button>`).join('');
  }
  function mailZip(i) {
    const f = favs()[i], z = S.lastZip; if (!f || !z) return;
    const subject = `【杭写真】${S.site ? S.site.name : ''} ${fmtDate(Date.now())}`;
    const body = `${S.site ? S.site.name : ''} の杭写真をお送りします。\nファイル：${z.name}`;
    // 宛先をコピー（待たずに共有を開く：iPhoneは操作直後でないと共有メニューが開けないため）
    let copied = false;
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(f.email).then(() => { copied = true; }).catch(() => { }); copied = true; }
    const msg = $('#mailMsg');
    if (S.lastZipInfo.canShare) {
      if (msg) msg.innerHTML = copied ? `宛先 <b>${esc(f.email)}</b> をコピーしました。メールアプリを選び、<b>宛先欄に貼り付け</b>てください。` : `宛先：<b>${esc(f.email)}</b>（メールアプリで入力してください）`;
      navigator.share({ files: [z], title: subject, text: body }).catch(e => { if (e.name !== 'AbortError' && msg) msg.textContent = '共有できませんでした。ダウンロードしてから添付してください。'; });
    } else {
      dlZip();
      if (msg) msg.textContent = 'ZIPをダウンロードしました。開いたメールにZIPを添付してください。';
      location.href = `mailto:${encodeURIComponent(f.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body + '\n\n（ダウンロードしたZIPを添付してください）')}`;
    }
  }
  function favDlg() {
    const f = favs();
    openDlg(`<h3>メール送信先（お気に入り）</h3>
      <p class="note">この端末にだけ保存されます。どの現場からも使えます。</p>
      ${f.length ? f.map((x, i) => `<div class="cand"><div><b>${esc(x.name)}</b><br><small class="note">${esc(x.email)}</small></div><span class="d">
        ${i > 0 ? `<button class="btn" style="min-height:36px;padding:4px 10px" data-act="favUp" data-i="${i}">↑</button>` : ''}
        <button class="btn warn" style="min-height:36px;padding:4px 10px" data-act="favDel" data-i="${i}">削除</button></span></div>`).join('') : '<p class="note">まだ登録がありません。</p>'}
      <label class="f">表示名</label><input id="favName" placeholder="例：事務所、山田さん">
      <label class="f">メールアドレス</label><input id="favMail" type="email" inputmode="email" autocapitalize="off" placeholder="例：office@example.jp">
      <button class="btn pri blk" style="margin-top:10px" data-act="favAdd">追加</button>
      <button class="btn blk" style="margin-top:8px" data-act="favBack">${S.lastZip && S.view === 'site' ? '戻る' : '閉じる'}</button>`);
  }
  function favAdd() {
    const name = $('#favName').value.trim(), email = $('#favMail').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $('#favMail').focus(); $('#favMail').style.borderColor = 'var(--warn)'; return; }
    const f = favs(); f.push({ name: name || email.split('@')[0], email }); saveFavs(f); favDlg();
  }
  function favDel(i) { const f = favs(); if (!confirm(`「${f[i].name}」を削除しますか？`)) return; f.splice(i, 1); saveFavs(f); favDlg(); }
  function favUp(i) { const f = favs(); if (i > 0) { [f[i - 1], f[i]] = [f[i], f[i - 1]]; saveFavs(f); } favDlg(); }
  function favBack() { if (S.lastZip && S.view === 'site') showZipDlg(); else { closeDlg(); if (S.view === 'home') goHome(); } }

  async function shareZip() {
    try { await navigator.share({ files: [S.lastZip], title: S.lastZip.name }); }
    catch (e) { if (e.name !== 'AbortError') toast('共有できませんでした。ダウンロードをお試しください'); }
  }
  function dlZip() {
    const a = document.createElement('a'); const url = URL.createObjectURL(S.lastZip);
    a.href = url; a.download = S.lastZip.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // ---------- 復元 ----------
  async function onRestore(e) {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    busy(true, '復元中…');
    try {
      const ents = await C.readZip(new Uint8Array(await f.arrayBuffer()));
      const js = ents.find(x => /_復元用データ\.json$/.test(x.name));
      if (!js) throw new Error('このアプリで出力したZIPではないようです（_復元用データ.json がありません）');
      const bk = JSON.parse(new TextDecoder().decode(js.data));
      const base = js.name.replace(/_復元用データ\.json$/, '');
      const site = bk.site;
      const exists = await DB.get('sites', site.id);
      if (exists && !confirm(`端末内に同じ現場「${exists.name}」があります。ZIPの内容で置き換えますか？\n（キャンセルすると別の現場として復元します）`)) {
        site.id = uid(); site.name += '（復元）';
      } else if (exists) {
        const olds = await DB.photosOf(site.id);
        await DB.run(['photos', 'blobs'], 'readwrite', t => { for (const o of olds) { t.objectStore('photos').delete(o.id); t.objectStore('blobs').delete(o.id); } });
      }
      const byName = {}; ents.forEach(x => { byName[x.name] = x.data; });
      let n = 0;
      for (const m of bk.photos) {
        const data = byName[base + m.path]; if (!data) continue;
        const thumb = await makeThumb(data);
        const { path, id, ...meta } = m; meta.siteId = site.id; meta.thumb = thumb; meta.active = true;
        await DB.run(['photos', 'blobs'], 'readwrite', t => {
          const rq = t.objectStore('photos').add(meta);
          rq.onsuccess = () => t.objectStore('blobs').put({ id: rq.result, buf: data.slice().buffer });
        });
        n++;
      }
      site.updated = Date.now();
      await DB.put('sites', site);
      busy(false); toast(`復元しました（写真 ${n}枚）`, 3000);
      openSite(site.id);
    } catch (err) {
      busy(false);
      openDlg(`<h3>復元できませんでした</h3><p>${esc(err.message || err)}</p><button class="btn pri blk" data-act="close">閉じる</button>`);
    }
  }
  async function makeThumb(u8) {
    const url = URL.createObjectURL(new Blob([u8], { type: 'image/jpeg' }));
    try {
      const img = await loadImg(url); const s = 240 / Math.max(img.naturalWidth, img.naturalHeight);
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.6);
    } catch (e) { return ''; } finally { URL.revokeObjectURL(url); }
  }

  async function purgeOld() {
    const old = S.photos.filter(p => !p.active);
    if (!old.length || !confirm(`撮り直し前の写真 ${old.length}枚を削除しますか？`)) return;
    await DB.run(['photos', 'blobs'], 'readwrite', t => { for (const o of old) { t.objectStore('photos').delete(o.id); t.objectStore('blobs').delete(o.id); } });
    S.photos = S.photos.filter(p => p.active); toast('削除しました'); renderOut();
  }
  async function delSite() {
    if (!S.site.lastExport && !confirm('この現場はまだZIP出力されていません。本当に削除しますか？')) return;
    if (!confirm(`現場「${S.site.name}」と写真 ${S.photos.length}枚をすべて削除します。よろしいですか？`)) return;
    const id = S.site.id;
    await DB.run(['photos', 'blobs', 'sites'], 'readwrite', t => {
      for (const o of S.photos) { t.objectStore('photos').delete(o.id); t.objectStore('blobs').delete(o.id); }
      t.objectStore('sites').delete(id);
    });
    localStorage.removeItem('kuiLastSite'); toast('削除しました'); goHome();
  }

  // ================= イベント =================
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act],[data-tab]'); if (!el) return;
    if (el.dataset.tab) return setTab(el.dataset.tab);
    const a = el.dataset.act, d = el.dataset;
    const H = {
      home: goHome, open: () => openSite(d.id), create: () => createSite(true), createNoSima: () => createSite(false),
      restore: () => { const i = $('#zipIn'); i.value = ''; i.click(); },
      sel: () => selectPoint(d.name), cat: () => { S.cat = d.v; renderShoot(); },
      shoot: () => startShot({ point: S.sel, cat: S.cat }), next: nextPoint, voice,
      addPt: addPointDlg, addPtOk: addPointOk, other: otherDlg, kindDlg, kindOk, setSt: () => setSetting(d.v),
      otherShoot: () => { const info = { cat: 'other', label: $('#otLabel').value, memo: $('#otMemo').value.trim() }; closeDlg(); startShot(info); },
      view: () => viewPhoto(+d.id), delPhoto: () => deletePhoto(+d.id), close: closeDlg,
      lf: () => { S.listFilter = d.v; renderList(); },
      bulkOn: () => { S.bulk = new Set(); renderList(); }, bulkOff: () => { S.bulk = null; renderList(); }, bulkApply,
      bsel: () => { S.bulk.has(d.name) ? S.bulk.delete(d.name) : S.bulk.add(d.name); renderList(); },
      bulkAll: () => { document.querySelectorAll('[data-act=bsel]').forEach(e => S.bulk.add(e.dataset.name)); renderList(); },
      mapFit: () => { mapFit(); drawMap(); }, mapZ: () => { const cv = $('#map'); zoomAt(+d.v, cv.clientWidth / 2, cv.clientHeight / 2); },
      mapMe: () => { if (S.gps && S.gps.x != null) { M.cx = S.gps.x; M.cy = S.gps.y; M.follow = true; if (M.sc < 1) M.sc = 3; drawMap(); } else toast('現在地がわかりません（GPSまたは座標系を確認）'); },
      export: exportZip, shareZip, dlZip, mailZip: () => mailZip(+d.i), favDlg, favAdd, favDel: () => favDel(+d.i), favUp: () => favUp(+d.i), favBack, sima: () => pickSima(), saveSet: saveSettings, autoZone,
      purgeOld, delSite
    };
    if (H[a]) H[a]();
  });
  $('#camIn').addEventListener('change', onCamera);
  $('#simaIn').addEventListener('change', onSima);
  $('#zipIn').addEventListener('change', onRestore);
  window.addEventListener('resize', () => { if (S.tab === 'map' && S.view === 'site') drawMap(); });
  window.addEventListener('online', () => S.view === 'home' && goHome());

  // ================= 起動 =================
  (async () => {
    try { await DB.open(); } catch (e) { $('#main').innerHTML = `<div class="alert err">端末内の保存領域を開けません（プライベートブラウズでは使えません）。<br>${esc(e.message || e)}</div>`; return; }
    startGPS();
    const last = localStorage.getItem('kuiLastSite');
    if (last && await DB.get('sites', last)) openSite(last); else goHome();
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(() => { });
    }
  })();
})();
