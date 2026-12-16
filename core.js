/* 測量杭 写真撮影アプリ — コア処理（UIに依存しない純粋関数群）
 *  - 平面直角座標系(JGD2011) ⇔ 緯度経度 変換
 *  - SIMA 読込（A01 座標 / D00-B01 画地）
 *  - 並び順案（画地ごと・北から時計回り）
 *  - Exif 読取・書込（撮影日時・GPS）
 *  - ZIP 作成（無圧縮・UTF-8ファイル名）
 */
(function (root) {
  'use strict';

  // ---------------- 平面直角座標系 ----------------
  const ZONES = {
    1: [33, 0, 129, 30], 2: [33, 0, 131, 0], 3: [36, 0, 132, 10], 4: [33, 0, 133, 30],
    5: [36, 0, 134, 20], 6: [36, 0, 136, 0], 7: [36, 0, 137, 10], 8: [36, 0, 138, 30],
    9: [36, 0, 139, 50], 10: [40, 0, 140, 50], 11: [44, 0, 140, 15], 12: [44, 0, 142, 15],
    13: [44, 0, 144, 15], 14: [26, 0, 142, 0], 15: [26, 0, 127, 30], 16: [26, 0, 124, 0],
    17: [26, 0, 131, 0], 18: [20, 0, 136, 0], 19: [26, 0, 154, 0]
  };
  const a = 6378137, F = 298.257222101, m0 = 0.9999;
  const n = 1 / (2 * F - 1);
  const n2 = n * n, n3 = n2 * n, n4 = n3 * n, n5 = n4 * n, n6 = n5 * n;
  const Abar = m0 * a / (1 + n) * (1 + n2 / 4 + n4 / 64);
  const alpha = [0,
    n / 2 - 2 * n2 / 3 + 5 * n3 / 16 + 41 * n4 / 180 - 127 * n5 / 288,
    13 * n2 / 48 - 3 * n3 / 5 + 557 * n4 / 1440 + 281 * n5 / 630,
    61 * n3 / 240 - 103 * n4 / 140 + 15061 * n5 / 26880,
    49561 * n4 / 161280 - 179 * n5 / 168,
    34729 * n5 / 80640];
  const beta = [0,
    n / 2 - 2 * n2 / 3 + 37 * n3 / 96 - n4 / 360 - 81 * n5 / 512,
    n2 / 48 + n3 / 15 - 437 * n4 / 1440 + 46 * n5 / 105,
    17 * n3 / 480 - 37 * n4 / 840 - 209 * n5 / 4480,
    4397 * n4 / 161280 - 11 * n5 / 504,
    4583 * n5 / 161280];
  const delta = [0,
    2 * n - 2 * n2 / 3 - 2 * n3 + 116 * n4 / 45 + 26 * n5 / 45 - 2854 * n6 / 675,
    7 * n2 / 3 - 8 * n3 / 5 - 227 * n4 / 45 + 2704 * n5 / 315 + 2323 * n6 / 945,
    56 * n3 / 15 - 136 * n4 / 35 - 1262 * n5 / 105 + 73814 * n6 / 2835,
    4279 * n4 / 630 - 332 * n5 / 35 - 399572 * n6 / 14175,
    4174 * n5 / 315 - 144838 * n6 / 6237,
    601676 * n6 / 22275];
  const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
  const k2 = 2 * Math.sqrt(n) / (1 + n);

  function zoneOrigin(zone) {
    const z = ZONES[zone];
    if (!z) throw new Error('系番号が不正です: ' + zone);
    return { phi0: rad(z[0] + z[1] / 60), lam0: rad(z[2] + z[3] / 60) };
  }
  // 子午線方向の量（原点補正なし）
  function rawXY(phi, dlam) {
    const s = Math.sin(phi);
    const t = Math.sinh(Math.atanh(s) - k2 * Math.atanh(k2 * s));
    const tb = Math.sqrt(1 + t * t);
    const xi = Math.atan2(t, Math.cos(dlam));
    const eta = Math.atanh(Math.sin(dlam) / tb);
    let x = xi, y = eta;
    for (let j = 1; j <= 5; j++) {
      x += alpha[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
      y += alpha[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    }
    return [Abar * x, Abar * y];
  }
  /** 緯度経度(度) → 平面直角 {x:北方向, y:東方向}(m) */
  function llToXY(lat, lon, zone) {
    const { phi0, lam0 } = zoneOrigin(zone);
    const [x, y] = rawXY(rad(lat), rad(lon) - lam0);
    const [x0] = rawXY(phi0, 0);
    return { x: x - x0, y };
  }
  /** 平面直角 → 緯度経度(度) */
  function xyToLL(X, Y, zone) {
    const { phi0, lam0 } = zoneOrigin(zone);
    const [x0] = rawXY(phi0, 0);
    const xi = (X + x0) / Abar, eta = Y / Abar;
    let xi2 = xi, eta2 = eta;
    for (let j = 1; j <= 5; j++) {
      xi2 -= beta[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
      eta2 -= beta[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    }
    const chi = Math.asin(Math.sin(xi2) / Math.cosh(eta2));
    let phi = chi;
    for (let j = 1; j <= 6; j++) phi += delta[j] * Math.sin(2 * j * chi);
    const lam = lam0 + Math.atan2(Math.sinh(eta2), Math.cos(xi2));
    return { lat: deg(phi), lon: deg(lam) };
  }
  /** 緯度経度から最も適切な系を推定（原点経度が最も近い系、14〜19系は除外） */
  function guessZone(lat, lon) {
    let best = null, bd = 1e9;
    for (let z = 1; z <= 13; z++) {
      const o = zoneOrigin(z);
      const d = Math.abs(deg(o.lam0) - lon) + Math.abs(deg(o.phi0) - lat) * 0.3;
      if (d < bd) { bd = d; best = z; }
    }
    return best;
  }

  // ---------------- 点名・杭種 ----------------
  const KIND = { S: '石杭', C: 'コンクリート杭', P: 'プラスチック杭', M: '金属プレート', R: '金属鋲', N: '刻み', I: '表示杭', Y: '図上点(仮杭)', KJ: '基準点', TK: '多角点' };
  const KIND_CODES = ['S', 'C', 'P', 'M', 'R', 'N', 'I', 'Y'];       // 点名の英字から判定する杭種
  const CTRL_CODES = ['KJ', 'TK'];
  const NO_SETTING_CODES = ['I'];                              // 既設・新設の選択が不要な杭種（表示杭）                             // 手動でのみ設定（杭写真とは別フォルダ）
  const KIND_POS = { auto: '自動（末尾が杭種記号なら末尾、なければ先頭）', head: '先頭の英字', tail: '末尾の英字' };
  /** 点名から杭種記号を判定。pos: 'auto' | 'head' | 'tail' */
  function kindCodeOf(name, pos) {
    const s = String(name || '').trim().normalize('NFKC').toUpperCase();
    const h = s.charAt(0), t = s.charAt(s.length - 1);
    const isK = c => KIND_CODES.includes(c);
    if (pos === 'head') return isK(h) ? h : 'Y';
    if (pos === 'tail') return isK(t) ? t : 'Y';
    if (s.length > 1 && isK(t) && /[0-9]/.test(s.charAt(s.length - 2))) return t;   // 自動：数字の直後の末尾英字
    return isK(h) ? h : 'Y';
  }
  /** 点名から杭種の英字が見つかったか（false＝判定できず図上点扱い） */
  function kindSure(name, pos) {
    const s = String(name || '').trim().normalize('NFKC').toUpperCase();
    const h = s.charAt(0), t = s.charAt(s.length - 1);
    if (pos === 'head') return KIND_CODES.includes(h);
    if (pos === 'tail') return KIND_CODES.includes(t);
    return (s.length > 1 && KIND_CODES.includes(t) && /[0-9]/.test(s.charAt(s.length - 2))) || KIND_CODES.includes(h);
  }
  /** 杭種名。override（手動設定の記号）があればそれを優先 */
  function kindOf(name, pos, override) {
    const c = override && KIND[override] ? override : kindCodeOf(name, pos || 'auto');
    return KIND[c] || KIND.Y;
  }

  /** ファイル名に使えない文字と区切り文字 _ を置換 */
  function sanitizeName(s) {
    return String(s || '').trim().replace(/[\\/:*?"<>|_\s]/g, '-');
  }
  function normName(s) {
    return String(s || '').normalize('NFKC').toUpperCase().replace(/[\s_\-ー－]/g, '');
  }

  // ---------------- SIMA ----------------
  function decodeText(buf) {
    const u8 = new Uint8Array(buf);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(u8);
    } catch (e) {
      return new TextDecoder('shift_jis').decode(u8);
    }
  }
  /** SIMA共通フォーマット解析 → {points:[{no,name,x,y,h}], parcels:[{no,name,points:[name]}], warnings} */
  function parseSIMA(text) {
    const points = [], parcels = [], warnings = [];
    const byNo = {};
    let cur = null;
    const lines = text.split(/\r?\n/);
    for (const raw of lines) {
      const f = raw.split(',').map(s => s.trim());
      const tag = (f[0] || '').toUpperCase();
      if (tag === 'A01') {
        const no = f[1], orig = f[2] || f[1];
        const x = parseFloat(f[3]), y = parseFloat(f[4]), h = parseFloat(f[5]);
        if (!orig || isNaN(x) || isNaN(y)) continue;
        const name = sanitizeName(orig);
        if (name !== orig) warnings.push(`点名「${orig}」は使えない文字を含むため「${name}」に置換しました`);
        const p = { no, name, x, y, h: isNaN(h) ? null : h };
        const dup = points.find(q => q.name === name);
        if (dup) { warnings.push(`点名「${name}」が重複しています（後の座標を採用）`); Object.assign(dup, p); }
        else points.push(p);
        if (no) byNo[no] = name;
      } else if (tag === 'D00') {
        cur = { no: f[1], name: f[2] || f[1], points: [] };
      } else if (tag === 'B01' && cur) {
        const nm = f[2] ? sanitizeName(f[2]) : byNo[f[1]];
        if (nm) cur.points.push(nm);
      } else if (tag === 'D99') {
        if (cur && cur.points.length) {
          // 終点が始点と同じなら除く
          if (cur.points.length > 1 && cur.points[0] === cur.points[cur.points.length - 1]) cur.points.pop();
          parcels.push(cur);
        }
        cur = null;
      }
    }
    return { points, parcels, warnings };
  }

  /** 画地の境界点を「最も北の点から時計回り」に並べる */
  function orderParcel(names, ptMap) {
    const pts = names.map(nm => ptMap[nm]).filter(Boolean);
    if (pts.length < 3) return pts.map(p => p.name);
    // 測量座標: x=北, y=東。 数学座標(東=横, 北=縦)で符号付き面積 >0 なら反時計回り
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      s += p.y * q.x - q.y * p.x;
    }
    let seq = pts.slice();
    if (s > 0) seq.reverse();
    let start = 0;
    seq.forEach((p, i) => {
      const b = seq[start];
      if (p.x > b.x + 1e-6 || (Math.abs(p.x - b.x) <= 1e-6 && p.y < b.y)) start = i;
    });
    seq = seq.slice(start).concat(seq.slice(0, start));
    const out = [];
    for (const p of seq) if (!out.includes(p.name)) out.push(p.name);
    return out;
  }

  // ---------------- 日付 ----------------
  const pad = (v, w = 2) => String(v).padStart(w, '0');
  function exifDate(d) {
    return `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function parseExifDate(s) {
    const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s || '');
    return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  }

  // ---------------- Exif 読取 ----------------
  /** JPEGのExifから DateTimeOriginal を読む（なければ null） */
  function readExifDate(buf) {
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return null;
    let off = 2;
    while (off + 4 < v.byteLength) {
      const mk = v.getUint16(off);
      if ((mk & 0xFF00) !== 0xFF00) break;
      const len = v.getUint16(off + 2);
      if (mk === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
        return parseTiffDate(v, off + 10);
      }
      if (mk === 0xFFDA) break;
      off += 2 + len;
    }
    return null;
  }
  function parseTiffDate(v, t) {
    try {
      const le = v.getUint16(t) === 0x4949;
      const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
      const str = (o, c) => { let s = ''; for (let i = 0; i < c - 1; i++) s += String.fromCharCode(v.getUint8(t + o + i)); return s; };
      const readIfd = o => {
        const cnt = u16(o), r = {};
        for (let i = 0; i < cnt; i++) {
          const e = o + 2 + i * 12, tag = u16(e), type = u16(e + 2), c = u32(e + 4);
          if (type === 2) r[tag] = str(c > 4 ? u32(e + 8) : e + 8, c);
          else if (type === 4) r[tag] = u32(e + 8);
        }
        return r;
      };
      const ifd0 = readIfd(u32(4));
      let dt = null;
      if (ifd0[0x8769]) { const ex = readIfd(ifd0[0x8769]); dt = ex[0x9003] || ex[0x9004]; }
      return parseExifDate(dt || ifd0[0x0132]);
    } catch (e) { return null; }
  }

  // ---------------- Exif 書込 ----------------
  /** Exif APP1 セグメントを作る。opts: {date:Date, lat, lon, desc} */
  function buildExifSegment(opts) {
    const ds = exifDate(opts.date) + '\0'; // 20 bytes
    const desc = opts.desc && /^[\x20-\x7e]*$/.test(opts.desc) ? opts.desc + '\0' : null;
    const hasGps = typeof opts.lat === 'number' && typeof opts.lon === 'number' && isFinite(opts.lat);
    // ---- レイアウト計算 ----
    const ifd0Tags = [];
    if (desc) ifd0Tags.push([0x010E, 2, desc]);
    ifd0Tags.push([0x0131, 2, 'KuiPhoto\0']);
    ifd0Tags.push([0x0132, 2, ds]);
    ifd0Tags.push([0x8769, 4, 0]); // ExifIFD pointer (後で埋める)
    if (hasGps) ifd0Tags.push([0x8825, 4, 0]);
    const exifTags = [[0x9000, 7, '0232'], [0x9003, 2, ds], [0x9004, 2, ds]];
    const gpsTags = [];
    if (hasGps) {
      const dms = v => { v = Math.abs(v); const d = Math.floor(v), mf = (v - d) * 60, m = Math.floor(mf), s = Math.round((mf - m) * 60 * 10000); return [[d, 1], [m, 1], [s, 10000]]; };
      gpsTags.push([0x0000, 1, [2, 3, 0, 0]]);
      gpsTags.push([0x0001, 2, (opts.lat >= 0 ? 'N' : 'S') + '\0']);
      gpsTags.push([0x0002, 5, dms(opts.lat)]);
      gpsTags.push([0x0003, 2, (opts.lon >= 0 ? 'E' : 'W') + '\0']);
      gpsTags.push([0x0004, 5, dms(opts.lon)]);
      gpsTags.push([0x0012, 2, 'WGS-84\0']);
    }
    const valSize = (type, val) => type === 5 ? val.length * 8 : (type === 1 ? val.length : (type === 4 ? 4 : val.length));
    const ifdSize = tags => 2 + tags.length * 12 + 4 + tags.reduce((s, [t, ty, v]) => { const z = valSize(ty, v); return s + (z > 4 ? z + (z & 1) : 0); }, 0);
    const off0 = 8, offEx = off0 + ifdSize(ifd0Tags), offGps = offEx + ifdSize(exifTags);
    const total = offGps + (hasGps ? ifdSize(gpsTags) : 0);
    for (const t of ifd0Tags) { if (t[0] === 0x8769) t[2] = offEx; if (t[0] === 0x8825) t[2] = offGps; }
    const tiff = new Uint8Array(total), v = new DataView(tiff.buffer);
    v.setUint16(0, 0x4D4D); v.setUint16(2, 42); v.setUint32(4, 8); // Big endian
    const writeIfd = (start, tags) => {
      tags.sort((p, q) => p[0] - q[0]);
      v.setUint16(start, tags.length);
      let data = start + 2 + tags.length * 12 + 4;
      tags.forEach(([tag, type, val], i) => {
        const e = start + 2 + i * 12;
        const cnt = type === 5 ? val.length : (type === 4 ? 1 : val.length);
        v.setUint16(e, tag); v.setUint16(e + 2, type); v.setUint32(e + 4, cnt);
        const z = valSize(type, val);
        let p = e + 8;
        if (z > 4) { v.setUint32(e + 8, data); p = data; data += z + (z & 1); }
        if (type === 4) v.setUint32(p, val);
        else if (type === 5) val.forEach(([nu, de], k) => { v.setUint32(p + k * 8, nu); v.setUint32(p + k * 8 + 4, de); });
        else if (type === 1) val.forEach((b, k) => v.setUint8(p + k, b));
        else for (let k = 0; k < val.length; k++) v.setUint8(p + k, val.charCodeAt(k));
      });
      v.setUint32(start + 2 + tags.length * 12, 0);
    };
    writeIfd(off0, ifd0Tags);
    writeIfd(offEx, exifTags);
    if (hasGps) writeIfd(offGps, gpsTags);
    const seg = new Uint8Array(4 + 6 + total);
    const sv = new DataView(seg.buffer);
    sv.setUint16(0, 0xFFE1); sv.setUint16(2, 2 + 6 + total);
    seg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
    seg.set(tiff, 10);
    return seg;
  }
  /** JPEGバイト列に Exif を埋め込む（既存の APP0/APP1 は除去） */
  function insertExif(jpeg, opts) {
    const u8 = new Uint8Array(jpeg);
    const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (v.getUint16(0) !== 0xFFD8) throw new Error('JPEGではありません');
    let off = 2;
    while (off + 4 < u8.length) {
      const mk = v.getUint16(off);
      if (mk === 0xFFE0 || mk === 0xFFE1) { off += 2 + v.getUint16(off + 2); continue; }
      break;
    }
    const seg = buildExifSegment(opts);
    const out = new Uint8Array(2 + seg.length + (u8.length - off));
    out.set([0xFF, 0xD8], 0);
    out.set(seg, 2);
    out.set(u8.subarray(off), 2 + seg.length);
    return out;
  }

  // ---------------- ZIP（無圧縮） ----------------
  const CRC_T = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function dosTime(d) {
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
  }
  /** entries: [{name, data:Uint8Array, date}] → Uint8Array 部品配列（Blob化して使う） */
  function makeZipParts(entries) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    for (const e of entries) {
      const nameB = enc.encode(e.name), data = e.data, crc = crc32(data), dt = dosTime(e.date || new Date());
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
      h.setUint16(8, 0, true); h.setUint16(10, dt.time, true); h.setUint16(12, dt.date, true);
      h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
      h.setUint16(26, nameB.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), nameB, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(10, 0, true); c.setUint16(12, dt.time, true); c.setUint16(14, dt.date, true);
      c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
      c.setUint16(28, nameB.length, true); c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), nameB);
      offset += 30 + nameB.length + data.length;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return parts.concat(central, [new Uint8Array(end.buffer)]);
  }

  /** ZIP読込（無圧縮/deflate対応）→ [{name, data:Uint8Array}]（Promise） */
  async function readZip(u8) {
    const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eo = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eo = i; break; }
    if (eo < 0) throw new Error('ZIPファイルとして読めません');
    const count = v.getUint16(eo + 10, true);
    let p = v.getUint32(eo + 16, true);
    const out = [];
    const utf8 = new TextDecoder('utf-8'), sjis = new TextDecoder('shift_jis');
    for (let i = 0; i < count; i++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      const flag = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true);
      const csize = v.getUint32(p + 20, true);
      const nl = v.getUint16(p + 28, true), el = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true);
      const lo = v.getUint32(p + 42, true);
      const nb = u8.subarray(p + 46, p + 46 + nl);
      const name = (flag & 0x800) ? utf8.decode(nb) : sjis.decode(nb);
      p += 46 + nl + el + cl;
      if (name.endsWith('/')) continue;
      const ds = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true);
      const raw = u8.subarray(ds, ds + csize);
      let data;
      if (method === 0) data = raw;
      else if (method === 8 && typeof DecompressionStream !== 'undefined') {
        const st = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        data = new Uint8Array(await new Response(st).arrayBuffer());
      } else continue;
      out.push({ name, data });
    }
    return out;
  }

  // ---------------- CSV ----------------
  function csv(rows) {
    return '﻿' + rows.map(r => r.map(c => {
      const s = c == null ? '' : String(c);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',')).join('\r\n') + '\r\n';
  }

  // ---------------- 距離・方位 ----------------
  function distBearing(from, to) {
    const dx = to.y - from.y, dy = to.x - from.x; // 東, 北
    const d = Math.hypot(dx, dy);
    let b = deg(Math.atan2(dx, dy)); if (b < 0) b += 360;
    return { d, b };
  }
  function bearingLabel(b) {
    return ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(b / 45) % 8];
  }

  // ---------------- 音声 → 点名 ----------------
  const KANA_LETTERS = [
    ['ダブリュー', 'W'], ['ダブリュ', 'W'], ['エックス', 'X'], ['エイチ', 'H'], ['エッチ', 'H'], ['キュー', 'Q'], ['ジェイ', 'J'], ['ジェー', 'J'],
    ['ゼット', 'Z'], ['ゼッド', 'Z'], ['ディー', 'D'], ['ティー', 'T'], ['アール', 'R'], ['ブイ', 'V'], ['ビー', 'B'], ['シー', 'C'], ['エフ', 'F'],
    ['ジー', 'G'], ['アイ', 'I'], ['ケー', 'K'], ['ケイ', 'K'], ['エル', 'L'], ['エム', 'M'], ['エヌ', 'N'], ['エス', 'S'], ['ピー', 'P'],
    ['ユー', 'U'], ['ワイ', 'Y'], ['エー', 'A'], ['エイ', 'A'], ['イー', 'E'], ['オー', 'O']
  ];
  function speechToName(s) {
    let t = String(s || '').normalize('NFKC').replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60));
    for (const [k, l] of KANA_LETTERS) t = t.split(k).join(l);
    t = t.replace(/[〇零]/g, '0').replace(/[一壱]/g, '1').replace(/[二弐]/g, '2').replace(/三/g, '3').replace(/四/g, '4')
      .replace(/五/g, '5').replace(/六/g, '6').replace(/七/g, '7').replace(/八/g, '8').replace(/九/g, '9');
    return t.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  /** 音声・入力文字列から候補点を探す */
  function matchPoints(query, points) {
    const q = normName(query);
    if (!q) return [];
    const exact = points.filter(p => normName(p.name) === q);
    if (exact.length) return exact;
    const starts = points.filter(p => normName(p.name).startsWith(q));
    if (starts.length) return starts;
    const digits = q.replace(/\D/g, '');
    if (digits) {
      const byDigits = points.filter(p => normName(p.name).replace(/\D/g, '') === digits);
      if (byDigits.length) return byDigits;
    }
    return points.filter(p => normName(p.name).includes(q));
  }

  const api = {
    ZONES, llToXY, xyToLL, guessZone, kindOf, kindCodeOf, kindSure, KIND, KIND_CODES, CTRL_CODES, NO_SETTING_CODES, KIND_POS, sanitizeName, normName, decodeText, parseSIMA, orderParcel,
    exifDate, parseExifDate, readExifDate, buildExifSegment, insertExif, crc32, makeZipParts, readZip, csv,
    distBearing, bearingLabel, speechToName, matchPoints, pad
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KuiCore = api;
})(typeof self !== 'undefined' ? self : this);
