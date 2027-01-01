// Google の API を、メモリの上で代わりに応えるテスト用の足場。
//
// このアプリは SpreadsheetApp / DriveApp を使わず、Sheets REST v4 と Drive REST v3 を
// UrlFetchApp で直接呼ぶ（drive.file スコープを保つため。18_SheetsApi.gs / 17_DriveApi.gs）。
// つまり「UrlFetchApp.fetch の応答」さえ差し替えれば、リポジトリの .gs をそのまま
// Node の上で動かせる。gas-runtime.mjs と組にして使う。
//
// 応えるもの:
//   - Sheets: 構成の取得・値の読み書き・追記・消去・batchGet・batchUpdate・copyTo・新規作成
//   - Drive : アップロード・取得・一覧・名前変更／ごみ箱・複製・共有
//   - Gemini: generateContent とモデル一覧（応答は geminiResponder で決める）
//   - 祝日 CSV、tokeninfo
//
// ⚠️ USER_ENTERED の読み替え（"9:00" → 0.375、"10/15" → 日付 など）は、Google の実装を
//    **近似**したものです。公式の説明（「画面に打ちこんだときと同じ規則で解釈する」）に
//    沿って、よくある形だけを再現しています。ここで通ることは「アプリの側の経路が
//    正しい」ことの確認であって、本物のシートの挙動の証明ではありません。

export const SHEETS_EPOCH = Date.UTC(1899, 11, 30);
const JST = 9 * 3600 * 1000;

export function serialFromYmd(y, m, d) { return (Date.UTC(y, m - 1, d) - SHEETS_EPOCH) / 86400000; }
export function ymdFromSerial(serial) {
  const t = new Date(SHEETS_EPOCH + Math.round(serial * 86400000));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(),
    hh: t.getUTCHours(), mm: t.getUTCMinutes(), ss: t.getUTCSeconds() };
}
const pad = (n) => String(n).padStart(2, '0');

function colNumber(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** 'シート名'!A1:C3 / A1:C / A:C / 1:200 / シート名 を矩形にする（null は開いた端） */
export function parseRange(rangeText) {
  let text = rangeText;
  let title = null;
  const bang = text.lastIndexOf('!');
  if (bang >= 0) { title = text.slice(0, bang); text = text.slice(bang + 1); }
  else if (!/^[A-Z]*\d*(:[A-Z]*\d*)?$/.test(text)) { title = text; text = ''; }
  if (title !== null) title = title.replace(/^'|'$/g, '').replace(/''/g, "'");
  const rect = { title, r1: 1, c1: 1, r2: null, c2: null };
  if (!text) return rect;
  const [a, b] = text.split(':');
  const one = (s) => { const m = /^([A-Z]*)(\d*)$/.exec(s); return { c: m[1] ? colNumber(m[1]) : null, r: m[2] ? parseInt(m[2], 10) : null }; };
  const p = one(a);
  rect.r1 = p.r || 1; rect.c1 = p.c || 1;
  if (b === undefined) { rect.r2 = p.r || null; rect.c2 = p.c || null; if (p.r && p.c) { rect.r2 = p.r; rect.c2 = p.c; } return rect; }
  const q = one(b);
  rect.r2 = q.r; rect.c2 = q.c;
  return rect;
}

export class FakeGoogle {
  constructor() {
    // id -> { id, title, sheets: [ {sheetId,title,hidden,grid,formats,rowCount,columnCount} ] }
    this.spreadsheets = new Map();
    // id -> { id, name, mimeType, content(Buffer|string), trashed, createdTime, modifiedTime, owner, sharedWith, inTrashedFolder, inSharedDrive }
    // owner（作った先生）が無いもの（テストがじかに置いたもの）は、だれのものでもあるとみなす
    this.files = new Map();
    this.seq = 1;
    this.log = [];                   // 往復の記録
    this.permissions = [];
    this.geminiCalls = [];
    this.geminiResponder = null;     // (model, body) => string | null
    this.geminiModels = null;        // (apiKey) => モデル一覧。キーごとに違う一覧を返したいとき
    this.failNext = null;            // (url) => {code, body} | {lost: つながらなかったわけ} | null
    this.now = () => Date.now();     // ファイルの日時に使う「いま」。createWorld が、世界の時計につなぐ
    this.user = null;                // いま通信している先生（トークンから分かる）
  }

  time() { return new Date(this.now()).toISOString(); }

  newId(prefix) { return `${prefix}_${String(this.seq++).padStart(4, '0')}_fakefakefakefakefakefakefakefake`; }

  /** 時間帯を渡さずに API で作ると、日本からでも世界標準時になる（画面から作ったときとはちがう） */
  createSpreadsheet(title, id, timeZone = 'Etc/GMT') {
    const ss = { id: id || this.newId('ss'), title, timeZone, sheets: [], nextSheetId: 1 };
    this.addSheet(ss, 'シート1');
    this.spreadsheets.set(ss.id, ss);
    this.files.set(ss.id, { id: ss.id, name: title, mimeType: 'application/vnd.google-apps.spreadsheet', trashed: false, createdTime: this.time(), owner: this.user });
    return ss;
  }
  addSheet(ss, title, props = {}) {
    const sheet = { sheetId: ss.nextSheetId++, title, hidden: !!props.hidden, grid: [], formats: {}, formulas: {},
      rowCount: (props.gridProperties && props.gridProperties.rowCount) || 1000,
      columnCount: (props.gridProperties && props.gridProperties.columnCount) || 26 };
    // 本物と同じく、index を渡されたらその位置へ入れる（省略時は末尾）
    const at = props.index;
    if (typeof at === 'number' && at >= 0 && at < ss.sheets.length) ss.sheets.splice(at, 0, sheet);
    else ss.sheets.push(sheet);
    return sheet;
  }
  sheetByTitle(ss, title) { return ss.sheets.find((s) => s.title === title) || null; }
  sheetProps(ss, sheet) {
    return { sheetId: sheet.sheetId, title: sheet.title, index: ss.sheets.indexOf(sheet), hidden: sheet.hidden,
      gridProperties: { rowCount: Math.max(sheet.rowCount, sheet.grid.length), columnCount: Math.max(sheet.columnCount, ...sheet.grid.map((r) => r.length), 1) } };
  }

  // ---- 値の読み書き ----
  cellFormat(sheet, r, c) { return sheet.formats[`${r},${c}`] || sheet.formats[`col,${c}`] || null; }
  setCellFormat(sheet, r, c, fmt) { sheet.formats[`${r},${c}`] = fmt; }

  /**
   * 行・列を入れる・消すとき、マスごとに持っている表示形式も一緒に動かす。
   * 入れた行・列は、となりの形式を引きつぐ（inheritFromBefore なら前、そうでなければ後ろ）。
   * @param {Object} map 'r,c' → 形式（列まるごとの 'col,c' も混ざる）
   * @param {?boolean} inheritFromBefore null なら何も引きつがない（数式を動かすとき）
   */
  shiftCells(map, isRow, startIndex, count, inserting, inheritFromBefore) {
    const moved = {};
    // 引きつぐもと（動かす前の1始まり）
    const source = inheritFromBefore === null ? -1 : inheritFromBefore ? startIndex : startIndex + 1;
    const put = (r, c, value) => { moved[`${r},${c}`] = value; };
    for (const [key, value] of Object.entries(map)) {
      const [first, second] = key.split(',');
      const at = isRow ? Number(first) : Number(second);
      if (isRow && first === 'col') { moved[key] = value; continue; }
      const place = (position) => (isRow ? put(position, second, value) : put(first, position, value));
      if (inserting) {
        place(at > startIndex ? at + count : at);
        if (at === source) for (let i = 1; i <= count; i++) place(startIndex + i);
      } else if (at <= startIndex) {
        place(at);
      } else if (at > startIndex + count) {
        place(at - count);
      }
    }
    return moved;
  }

  /** USER_ENTERED の読み替え（近似）。戻り値 { value, format } */
  interpretUserEntered(input, existingFormat) {
    if (typeof input !== 'string') return { value: input === null || input === undefined ? '' : input };
    if (existingFormat && existingFormat.type === 'TEXT') return { value: input };
    const s = input;
    if (s === '') return { value: '' };
    if (s.charAt(0) === "'") return { value: s.slice(1) };
    if (s.charAt(0) === '=' || /^\+[^\s]/.test(s)) {
      // 数式として解釈される。数どうしの四則（左から順）だけ計算し、ほかはエラー値にする。
      const expr = s.replace(/^=/, '');
      const whole = /^\s*([+-]?\d+(?:\.\d+)?)((?:\s*[-+*/]\s*\d+(?:\.\d+)?)*)\s*$/.exec(expr);
      if (whole) {
        let acc = parseFloat(whole[1]);
        for (const step of whole[2].matchAll(/([-+*/])\s*(\d+(?:\.\d+)?)/g)) {
          const n = parseFloat(step[2]);
          acc = step[1] === '+' ? acc + n : step[1] === '-' ? acc - n : step[1] === '*' ? acc * n : acc / n;
        }
        return { value: acc, formula: s };
      }
      return { value: '#NAME?', formula: s };
    }
    const t = s.trim();
    if (/^(true|false)$/i.test(t)) return { value: /^true$/i.test(t) };
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return { value: parseFloat(t.replace(/,/g, '')) };
    if (/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return { value: parseFloat(t) };
    if (/^-?\d+(\.\d+)?%$/.test(t)) return { value: parseFloat(t) / 100, format: { type: 'PERCENT' } };
    let m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(t);
    if (m) return { value: serialFromYmd(+m[1], +m[2], +m[3]), format: { type: 'DATE', shown: t.includes('-') ? 'ymd-dash' : 'ymd-slash' } };
    m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
    if (m && +m[4] < 24 && +m[5] < 60) {
      return { value: serialFromYmd(+m[1], +m[2], +m[3]) + (+m[4] * 3600 + +m[5] * 60 + (+m[6] || 0)) / 86400,
        format: { type: 'DATE_TIME' } };
    }
    m = /^(\d{1,2})[/-](\d{1,2})$/.exec(t);
    if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) {
      // 年の無い日付は、本物のシートと同じく「ことし」の日付になる。「ことし」は世界の時計で決める。
      // パソコンの時計で決めていたので、2026年の時計で動かす検査が、年が明けたとたんに落ちた（2027-01-01）。
      return { value: serialFromYmd(new Date(this.now() + JST).getUTCFullYear(), +m[1], +m[2]), format: { type: 'DATE', shown: 'md' } };
    }
    m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
    if (m && +m[1] < 24 && +m[2] < 60) return { value: (+m[1] * 3600 + +m[2] * 60 + (+m[3] || 0)) / 86400, format: { type: 'TIME' } };
    return { value: s };
  }

  writeValues(sheet, r1, c1, values, inputOption) {
    values.forEach((row, i) => {
      const r = r1 + i;
      while (sheet.grid.length < r) sheet.grid.push([]);
      const target = sheet.grid[r - 1];
      (row || []).forEach((raw, j) => {
        const c = c1 + j;
        while (target.length < c) target.push('');
        if (raw === null || raw === undefined) return; // null は「触らない」
        if (sheet.formulas) delete sheet.formulas[`${r},${c}`];
        if (inputOption === 'USER_ENTERED') {
          const res = this.interpretUserEntered(raw, this.cellFormat(sheet, r, c));
          target[c - 1] = res.value;
          if (res.format) this.setCellFormat(sheet, r, c, res.format);
          if (res.formula) (sheet.formulas = sheet.formulas || {})[`${r},${c}`] = res.formula;
        } else {
          target[c - 1] = raw;
        }
      });
    });
  }

  /**
   * 書きこむ矩形がシートの大きさに収まっているか。収まらなければ文言を返す。
   * まとめ書き（values:batchUpdate）だけが使う。本物が自動で広げるかどうかに頼らず、
   * 「先に広げてから書く」ことを確かめるため、こちらは断る側に倒してある。
   */
  gridLimitError(ss, sheet, rangeText, r1, c1, values) {
    const props = this.sheetProps(ss, sheet).gridProperties;
    const r2 = r1 + Math.max(1, values.length) - 1;
    const c2 = c1 + Math.max(1, ...values.map((row) => (row || []).length)) - 1;
    if (r2 <= props.rowCount && c2 <= props.columnCount) return '';
    return `Range (${rangeText}) exceeds grid limits. Max rows: ${props.rowCount}, max columns: ${props.columnCount}`;
  }

  /**
   * 読む・書く範囲が、シートの外から始まっていないか。始まっていれば文言を返す（本物は 400 で断る）。
   * 終わりだけがはみ出すのは、かまわない（読むときは返らないだけ、書くときはシートが広がる）。
   */
  startLimitError(ss, sheet, rangeText, rect) {
    const { rowCount, columnCount } = this.sheetProps(ss, sheet).gridProperties;
    if (rect.r1 <= rowCount && rect.c1 <= columnCount) return '';
    return `Range (${rangeText}) exceeds grid limits. Max rows: ${rowCount}, max columns: ${columnCount}`;
  }

  /** 読み出しの形。FORMATTED_VALUE は見えている文字、FORMULA は数式 */
  renderOf(query, key = 'valueRenderOption') {
    const option = query.get(key);
    return option === 'FORMATTED_VALUE' ? true : option === 'FORMULA' ? 'FORMULA' : false;
  }

  readValues(sheet, rect, formatted) {
    const grid = sheet.grid;
    const r2 = rect.r2 === null ? grid.length : Math.min(rect.r2, grid.length);
    const out = [];
    for (let r = rect.r1; r <= r2; r++) {
      const row = grid[r - 1] || [];
      const c2 = rect.c2 === null ? row.length : Math.min(rect.c2, row.length);
      const line = [];
      for (let c = rect.c1; c <= c2; c++) {
        let v = row[c - 1];
        if (v === undefined || v === null) v = '';
        if (formatted === 'FORMULA') v = (sheet.formulas || {})[`${r},${c}`] || v;
        else if (formatted) v = this.formatValue(v, this.cellFormat(sheet, r, c));
        line.push(v);
      }
      while (line.length && line[line.length - 1] === '') line.pop();
      out.push(line);
    }
    while (out.length && out[out.length - 1].length === 0) out.pop();
    return out;
  }

  formatValue(v, fmt) {
    if (typeof v === 'number' && fmt && (fmt.type === 'DATE' || fmt.type === 'DATE_TIME')) {
      const p = ymdFromSerial(v);
      // 本物のシートは、入力された形（2026-11-18 / 2026/11/18 / 11/18）に近い表示形式を自動で付ける
      const dashed = fmt.shown === 'ymd-dash' || fmt.pattern === 'yyyy-mm-dd';
      const date = dashed ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : fmt.shown === 'md' ? `${p.m}/${p.d}` : `${p.y}/${pad(p.m)}/${pad(p.d)}`;
      return fmt.type === 'DATE_TIME' ? `${date} ${pad(p.hh)}:${pad(p.mm)}:${pad(p.ss)}` : date;
    }
    if (typeof v === 'number' && fmt && fmt.type === 'TIME') { const sec = Math.round(v * 86400); return `${Math.floor(sec / 3600)}:${pad(Math.floor(sec % 3600 / 60))}`; }
    if (typeof v === 'number' && fmt && fmt.type === 'PERCENT') return `${Math.round(v * 10000) / 100}%`;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
  }

  // ---- 入口 ----
  fetch(url, options) {
    const opt = options || {};
    const method = String(opt.method || 'get').toLowerCase();
    const u = String(url);
    const started = Date.now();
    this.user = (/fake-oauth-token-of-(.+)$/.exec((opt.headers || {}).Authorization || '') || [])[1] || null;
    const forced = this.failNext && this.failNext(u, opt);
    if (forced && forced.lost) throw new Error(forced.lost);
    let res;
    try {
      if (forced) res = forced;
      else if (u.startsWith('https://sheets.googleapis.com/')) res = this.sheetsApi(u, method, opt);
      else if (u.startsWith('https://www.googleapis.com/upload/drive/') || u.startsWith('https://www.googleapis.com/drive/')) res = this.driveApi(u, method, opt);
      else if (u.startsWith('https://generativelanguage.googleapis.com/')) res = this.geminiApi(u, method, opt);
      else if (u.includes('syukujitsu.csv')) res = { code: 200, text: HOLIDAY_CSV };
      else if (u.includes('oauth2/v3/tokeninfo')) res = { code: 200, body: { aud: '123456789012-abcdef.apps.googleusercontent.com' } };
      else res = { code: 404, body: { error: { message: 'fake-google: unknown endpoint ' + u.slice(0, 120) } } };
    } catch (e) {
      res = { code: 500, body: { error: { message: 'fake-google crashed: ' + (e && e.stack || e) } } };
    }
    const text = res.text !== undefined ? res.text : (res.raw !== undefined ? '' : JSON.stringify(res.body === undefined ? {} : res.body));
    this.log.push({ method, url: decodeURIComponent(u).slice(0, 200), payload: String(opt.payload || '').slice(0, 2000), code: res.code, bytes: Buffer.byteLength(text), ms: Date.now() - started });
    const raw = res.raw;
    return {
      getResponseCode: () => res.code,
      getContentText: () => (raw !== undefined ? Buffer.from(raw).toString('utf8') : text),
      getHeaders: () => ({}),
      getBlob: () => { let name = ''; const blob = { getBytes: () => Array.from(raw !== undefined ? Buffer.from(raw) : Buffer.from(text)), getDataAsString: () => (raw !== undefined ? Buffer.from(raw).toString('utf8') : text), getContentType: () => res.contentType || 'application/json', getName: () => name, setName: (n) => { name = n; return blob; } }; return blob; },
      getContent: () => Array.from(raw !== undefined ? Buffer.from(raw) : Buffer.from(text)),
    };
  }

  // ---- Sheets ----
  sheetsApi(u, method, opt) {
    const base = 'https://sheets.googleapis.com/v4/spreadsheets';
    let rest = u.slice(base.length);
    const [pathPart, queryPart = ''] = rest.split('?');
    const query = new URLSearchParams(queryPart);
    const payload = opt.payload ? JSON.parse(opt.payload) : {};
    const notFound = (what) => ({ code: 404, body: { error: { code: 404, message: `Requested entity was not found. (${what})`, status: 'NOT_FOUND' } } });

    if (pathPart === '' || pathPart === '/') {
      if (method !== 'post') return notFound('root');
      const wanted = payload.properties || {};
      const ss = this.createSpreadsheet(wanted.title || '無題のスプレッドシート', undefined, wanted.timeZone);
      return { code: 200, body: { spreadsheetId: ss.id } };
    }
    const m = /^\/([^/:]+)(.*)$/.exec(pathPart);
    const ssId = decodeURIComponent(m[1]);
    const tail = m[2];
    // ごみ箱に入れただけなら、完全に消えるまで、読むことも書くこともできるものとする（本物では確かめていない）
    const ss = this.spreadsheets.get(ssId);
    if (!ss) return notFound('spreadsheet ' + ssId);
    if (method !== 'get' && !/:copyTo$/.test(tail) && this.files.has(ssId)) this.files.get(ssId).modifiedTime = this.time();

    if (tail === '') {
      if (query.get('includeGridData') === 'true') {
        const rect = parseRange(query.get('ranges'));
        const sheet = this.sheetByTitle(ss, rect.title);
        if (!sheet) return { code: 400, body: { error: { message: 'Unable to parse range: ' + query.get('ranges') } } };
        const r2 = Math.min(rect.r2 || sheet.grid.length, sheet.grid.length);
        const rowData = [];
        const width = Math.max(1, ...sheet.grid.map((r) => r.length));
        for (let r = rect.r1; r <= r2; r++) {
          const values = [];
          for (let c = 1; c <= width; c++) {
            const fmt = this.cellFormat(sheet, r, c);
            values.push(fmt ? { effectiveFormat: { numberFormat: { type: fmt.type } } } : {});
          }
          rowData.push({ values });
        }
        return { code: 200, body: { sheets: [{ data: [{ rowData }] }] } };
      }
      return { code: 200, body: { spreadsheetId: ss.id, properties: { title: ss.title, timeZone: ss.timeZone },
        sheets: ss.sheets.map((s) => ({ properties: this.sheetProps(ss, s) })) } };
    }
    if (tail === ':batchUpdate') return this.sheetsBatchUpdate(ss, payload.requests || []);
    if (tail === '/values:batchUpdate') {
      // 1つでも書けない範囲があれば、全体を書かない（本物と同じ）
      const blocks = [];
      for (const [i, d] of (payload.data || []).entries()) {
        const rect = parseRange(d.range);
        const sheet = this.sheetByTitle(ss, rect.title);
        if (!sheet) return { code: 400, body: { error: { message: `Invalid data[${i}]: Unable to parse range: ${d.range}` } } };
        const over = this.gridLimitError(ss, sheet, d.range, rect.r1, rect.c1, d.values || []);
        if (over) return { code: 400, body: { error: { message: over } } };
        blocks.push({ sheet, rect, range: d.range, values: d.values || [] });
      }
      const responses = blocks.map((b) => {
        this.writeValues(b.sheet, b.rect.r1, b.rect.c1, b.values, payload.valueInputOption || 'RAW');
        const one = { spreadsheetId: ss.id, updatedRange: b.range };
        if (payload.includeValuesInResponse) {
          const w = Math.max(0, ...b.values.map((r) => r.length));
          one.updatedData = { range: b.range, values: this.readValues(b.sheet, { r1: b.rect.r1, c1: b.rect.c1, r2: b.rect.r1 + b.values.length - 1, c2: b.rect.c1 + w - 1 }, false) };
        }
        return one;
      });
      return { code: 200, body: { spreadsheetId: ss.id, responses } };
    }
    if (tail === '/values:batchGet') {
      const formatted = this.renderOf(query);
      const valueRanges = [];
      for (const r of query.getAll('ranges')) {
        const rect = parseRange(r);
        const sheet = this.sheetByTitle(ss, rect.title);
        if (!sheet) return { code: 400, body: { error: { message: 'Unable to parse range: ' + r } } };
        const outside = this.startLimitError(ss, sheet, r, rect);
        if (outside) return { code: 400, body: { error: { message: outside } } };
        valueRanges.push({ range: r, values: this.readValues(sheet, rect, formatted) });
      }
      return { code: 200, body: { valueRanges } };
    }
    let mm = /^\/sheets\/(\d+):copyTo$/.exec(tail);
    if (mm) {
      const src = ss.sheets.find((s) => s.sheetId === +mm[1]);
      const dest = this.spreadsheets.get(payload.destinationSpreadsheetId);
      if (!src || !dest) return notFound('copyTo');
      let title = src.title + ' のコピー';
      while (this.sheetByTitle(dest, title)) title += ' 2';
      const copy = this.addSheet(dest, title);
      copy.grid = src.grid.map((r) => r.slice());
      copy.formats = { ...src.formats };
      copy.formulas = { ...(src.formulas || {}) };
      copy.rowCount = src.rowCount; copy.columnCount = src.columnCount;
      if (this.files.has(dest.id)) this.files.get(dest.id).modifiedTime = this.time();
      return { code: 200, body: this.sheetProps(dest, copy) };
    }
    mm = /^\/values\/(.+?)(:append|:clear)?$/.exec(tail);
    if (mm) {
      const rangeText = decodeURIComponent(mm[1]);
      const op = mm[2] || '';
      const rect = parseRange(rangeText);
      const sheet = this.sheetByTitle(ss, rect.title);
      if (!sheet) return { code: 400, body: { error: { message: 'Unable to parse range: ' + rangeText } } };
      if (op === ':append') {
        const start = sheet.grid.length + 1;
        // 本物は「表の末尾」を探す。ここではデータのある最終行の次。
        while (sheet.grid.length && sheet.grid[sheet.grid.length - 1].every((v) => v === '' || v === undefined)) sheet.grid.pop();
        const at = sheet.grid.length + 1;
        this.writeValues(sheet, at, rect.c1 || 1, payload.values || [], query.get('valueInputOption') || 'RAW');
        const n = (payload.values || []).length;
        void start;
        return { code: 200, body: { spreadsheetId: ss.id, updates: { updatedRange: `'${sheet.title}'!A${at}:Z${at + n - 1}`, updatedRows: n } } };
      }
      if (op === ':clear') {
        const r2 = rect.r2 === null ? sheet.grid.length : rect.r2;
        for (let r = rect.r1; r <= r2; r++) {
          const row = sheet.grid[r - 1]; if (!row) continue;
          const c2 = rect.c2 === null ? row.length : rect.c2;
          for (let c = rect.c1; c <= c2; c++) if (c - 1 < row.length) row[c - 1] = '';
        }
        return { code: 200, body: { clearedRange: rangeText } };
      }
      const outside = this.startLimitError(ss, sheet, rangeText, rect);
      if (method === 'put' || method === 'post') {
        if (outside) return { code: 400, body: { error: { message: outside } } };
        this.writeValues(sheet, rect.r1, rect.c1, payload.values || [], query.get('valueInputOption') || 'RAW');
        const body = { spreadsheetId: ss.id, updatedRange: rangeText, updatedCells: (payload.values || []).reduce((a, r) => a + r.length, 0) };
        if (query.get('includeValuesInResponse') === 'true') {
          const n = (payload.values || []).length;
          const w = Math.max(0, ...(payload.values || []).map((r) => r.length));
          body.updatedData = { range: rangeText, values: this.readValues(sheet, { r1: rect.r1, c1: rect.c1, r2: rect.r1 + n - 1, c2: rect.c1 + w - 1 }, query.get('responseValueRenderOption') === 'FORMATTED_VALUE') };
        }
        return { code: 200, body };
      }
      if (outside) return { code: 400, body: { error: { message: outside } } };
      return { code: 200, body: { range: rangeText, majorDimension: 'ROWS', values: this.readValues(sheet, rect, this.renderOf(query)) } };
    }
    return notFound('sheets path ' + tail);
  }

  /**
   * シート操作の命令が、シートの大きさに合っているか。合わなければ、本物と同じように断る文言を返す。
   * - 範囲は、いまの行の数を超えられない
   * - 行を入れるとき、下に行が無ければ、下から書式を引きつぐ（inheritFromBefore: false）とは言えない
   * - 見出し（固定した行）の下を、ぜんぶ消すことはできない
   */
  dimensionError(ss, sheet, kind, body) {
    const rows = this.sheetProps(ss, sheet).gridProperties.rowCount;
    if (kind === 'repeatCell') {
      const rg = body.range;
      if ((rg.startRowIndex || 0) >= rows) return `range.startRowIndex[${rg.startRowIndex}] is after last row in grid[${rows}]`;
      if (rg.endRowIndex > rows) return `range.endRowIndex[${rg.endRowIndex}] is after last row in grid[${rows}]`;
      return '';
    }
    const rg = body.range || body.source;
    if (rg.dimension !== 'ROWS') return '';
    if (kind === 'insertDimension') {
      if (rg.startIndex > rows) return `range.startIndex[${rg.startIndex}] must be less than or equal to the grid size (${rows})`;
      if (!body.inheritFromBefore && rg.startIndex === rows) return `range.startIndex[${rows}] must be less than the grid size (${rows}) if inheritFromBefore is false.`;
      if (body.inheritFromBefore && rg.startIndex === 0) return 'inheritFromBefore cannot be true if inserting at index 0';
      return '';
    }
    if (rg.endIndex > rows) return `range.endIndex[${rg.endIndex}] is after last row in grid[${rows}]`;
    if (kind === 'moveDimension') return body.destinationIndex > rows ? `destinationIndex[${body.destinationIndex}] is after last row in grid[${rows}]` : '';
    return rg.startIndex <= 1 && rg.endIndex - rg.startIndex >= rows - rg.startIndex ? "You can't delete all the rows on the sheet." : '';
  }

  /** シートの構成・書式・行の操作。まとめて送った命令は、1つでも断られると、どれも行われない。 */
  sheetsBatchUpdate(ss, requests) {
    const before = requests.length > 1 ? { sheets: ss.sheets.slice(), copies: ss.sheets.map((sheet) => (
      { ...sheet, grid: sheet.grid.map((row) => row.slice()), formats: { ...sheet.formats }, formulas: { ...(sheet.formulas || {}) } })) } : null;
    const result = this.applySheetsRequests(ss, requests);
    if (result.code !== 200 && before) ss.sheets = before.sheets.map((sheet, index) => Object.assign(sheet, before.copies[index]));
    return result;
  }

  applySheetsRequests(ss, requests) {
    const replies = [];
    const bySheetId = (id) => ss.sheets.find((s) => s.sheetId === id);
    for (const req of requests) {
      const kind = Object.keys(req)[0];
      const body = req[kind];
      let reply = {};
      if (/^(repeatCell|insertDimension|deleteDimension|moveDimension)$/.test(kind)) {
        const sheet = bySheetId((body.range || body.source).sheetId);
        const message = sheet ? this.dimensionError(ss, sheet, kind, body) : `No grid with id: ${(body.range || body.source).sheetId}`;
        if (message) return { code: 400, body: { error: { message: `Invalid requests[${replies.length}].${kind}: ${message}` } } };
      }
      if (kind === 'addSheet') {
        const title = (body.properties && body.properties.title) || `シート${ss.sheets.length + 1}`;
        if (this.sheetByTitle(ss, title)) return { code: 400, body: { error: { message: `A sheet with the name "${title}" already exists.` } } };
        const sheet = this.addSheet(ss, title, body.properties || {});
        reply = { addSheet: { properties: this.sheetProps(ss, sheet) } };
      } else if (kind === 'deleteSheet') {
        if (!ss.sheets.some((s) => s.sheetId !== body.sheetId && !s.hidden)) return { code: 400, body: { error: { message: `Invalid requests[${replies.length}].deleteSheet: You can't remove all the visible sheets in a document.` } } };
        ss.sheets = ss.sheets.filter((s) => s.sheetId !== body.sheetId);
      } else if (kind === 'updateSheetProperties') {
        const sheet = bySheetId(body.properties.sheetId);
        if (sheet) {
          const refuse = (message) => ({ code: 400, body: { error: { message: `Invalid requests[${replies.length}].updateSheetProperties: ${message}` } } });
          if (body.fields.includes('title')) {
            const taken = this.sheetByTitle(ss, body.properties.title);
            if (taken && taken !== sheet) return refuse(`A sheet with the name "${body.properties.title}" already exists. Please enter another name.`);
            sheet.title = body.properties.title;
          }
          if (body.fields.includes('hidden')) {
            if (body.properties.hidden && !ss.sheets.some((s) => s !== sheet && !s.hidden)) return refuse("You can't hide all the sheets in a document.");
            sheet.hidden = !!body.properties.hidden;
          }
          if (body.properties.gridProperties) Object.assign(sheet, { rowCount: body.properties.gridProperties.rowCount || sheet.rowCount, columnCount: body.properties.gridProperties.columnCount || sheet.columnCount });
        }
      } else if (kind === 'repeatCell') {
        const rg = body.range || {};
        const sheet = bySheetId(rg.sheetId);
        const nf = body.cell && body.cell.userEnteredFormat && body.cell.userEnteredFormat.numberFormat;
        if (sheet && nf) {
          const r1 = (rg.startRowIndex || 0) + 1, r2 = rg.endRowIndex || this.sheetProps(ss, sheet).gridProperties.rowCount;
          const c1 = (rg.startColumnIndex || 0) + 1, c2 = rg.endColumnIndex || c1;
          for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) this.setCellFormat(sheet, r, c, { type: nf.type, pattern: nf.pattern });
        }
      } else if (kind === 'insertDimension' || kind === 'deleteDimension') {
        const rg = body.range;
        const sheet = bySheetId(rg.sheetId);
        if (sheet) {
          const count = rg.endIndex - rg.startIndex;
          const inserting = kind === 'insertDimension';
          const isRow = rg.dimension === 'ROWS';
          sheet.formats = this.shiftCells(sheet.formats, isRow, rg.startIndex, count, inserting, body.inheritFromBefore);
          sheet.formulas = this.shiftCells(sheet.formulas || {}, isRow, rg.startIndex, count, inserting, null);
          sheet[isRow ? 'rowCount' : 'columnCount'] += inserting ? count : -count;
          if (rg.dimension === 'ROWS') {
            if (kind === 'insertDimension') sheet.grid.splice(rg.startIndex, 0, ...Array.from({ length: count }, () => []));
            else sheet.grid.splice(rg.startIndex, count);
          } else {
            sheet.grid.forEach((row) => { if (kind === 'insertDimension') row.splice(rg.startIndex, 0, ...new Array(count).fill('')); else row.splice(rg.startIndex, count); });
          }
        }
      } else if (kind === 'moveDimension') {
        // 行き先は「動かす前」の番号。もとの場所より下なら、抜けた分だけ上にずれて入る
        const rg = body.source;
        const sheet = bySheetId(rg.sheetId);
        if (sheet && rg.dimension === 'ROWS') {
          const count = rg.endIndex - rg.startIndex;
          const to = body.destinationIndex > rg.startIndex ? body.destinationIndex - count : body.destinationIndex;
          while (sheet.grid.length < Math.max(rg.endIndex, body.destinationIndex)) sheet.grid.push([]);
          const order = sheet.grid.map((_, index) => index);
          order.splice(to, 0, ...order.splice(rg.startIndex, count));
          const newRowOf = new Map(order.map((from, index) => [from + 1, index + 1]));
          const carry = (map) => Object.fromEntries(Object.entries(map || {}).map(([key, value]) => {
            const [first, second] = key.split(',');
            return [first === 'col' ? key : `${newRowOf.get(Number(first)) || first},${second}`, value];
          }));
          sheet.formats = carry(sheet.formats);
          sheet.formulas = carry(sheet.formulas);
          sheet.grid = order.map((from) => sheet.grid[from]);
        }
      } else if (kind === 'appendDimension') {
        const sheet = bySheetId(body.sheetId);
        if (sheet) { if (body.dimension === 'ROWS') sheet.rowCount += body.length; else sheet.columnCount += body.length; }
      } else if (kind === 'sortRange') {
        const rg = body.range; const sheet = bySheetId(rg.sheetId);
        if (sheet) {
          const start = rg.startRowIndex || 0, end = rg.endRowIndex || sheet.grid.length;
          const part = sheet.grid.slice(start, end);
          const specs = body.sortSpecs || [];
          part.sort((a, b) => { for (const sp of specs) { const i = sp.dimensionIndex; const x = a[i] ?? '', y = b[i] ?? ''; if (x < y) return sp.sortOrder === 'DESCENDING' ? 1 : -1; if (x > y) return sp.sortOrder === 'DESCENDING' ? -1 : 1; } return 0; });
          sheet.grid.splice(start, part.length, ...part);
        }
      } else if (kind === 'addProtectedRange') {
        reply = { addProtectedRange: { protectedRange: { protectedRangeId: this.seq++ } } };
      }
      // それ以外（書式・枠線・幅など）は見た目だけなので受け流す
      this.batchKinds = this.batchKinds || {};
      this.batchKinds[kind] = (this.batchKinds[kind] || 0) + 1;
      replies.push(reply);
    }
    return { code: 200, body: { spreadsheetId: ss.id, replies } };
  }

  // ---- Drive ----
  driveApi(u, method, opt) {
    const isUpload = u.startsWith('https://www.googleapis.com/upload/drive/v3');
    const base = isUpload ? 'https://www.googleapis.com/upload/drive/v3' : 'https://www.googleapis.com/drive/v3';
    const [pathPart, queryPart = ''] = u.slice(base.length).split('?');
    const query = new URLSearchParams(queryPart);
    const notFound = (id) => ({ code: 404, body: { error: { code: 404, message: `File not found: ${id}.` } } });
    // drive.file では、自分が作ったものと、選んで開いたもの（sharedWith に入れておく）しか見えない。ごみ箱へ入れる・戻すのは持ち主だけ
    // 共有ドライブのファイルは、supportsAllDrives を付けないと見えない。持ち主は共有ドライブなので、だれのものでもない
    const isMine = (f) => !f.inSharedDrive && (!f.owner || f.owner === this.user);
    const isSeen = (f) => (f.inSharedDrive ? query.get('supportsAllDrives') === 'true' : isMine(f) || (f.sharedWith || []).includes(this.user));
    const canTrash = (f) => isMine(f) || !!f.inSharedDrive;
    const isTrashed = (f) => !!(f.trashed || f.inTrashedFolder);
    const meta = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, trashed: isTrashed(f), createdTime: f.createdTime, modifiedTime: f.modifiedTime || f.createdTime, size: f.content ? String(Buffer.byteLength(f.content)) : undefined, webViewLink: `https://drive.google.com/file/d/${f.id}/view`, parents: ['root'],
      ...(f.inSharedDrive ? {} : { ownedByMe: isMine(f), shared: (f.sharedWith || []).length > 0 }), capabilities: { canUntrash: canTrash(f) && !!f.trashed } });

    if (isUpload && pathPart === '/files' && method === 'post') {
      const id = this.newId('file');
      const file = { id, name: 'Untitled', mimeType: opt.contentType || 'application/octet-stream', trashed: false, createdTime: this.time(), owner: this.user };
      const payload = opt.payload;
      if (query.get('uploadType') === 'multipart') {
        // 本体は文字列（HTML→ドキュメント変換など）か、バイト列
        const text = typeof payload === 'string' ? payload : Buffer.from(payload && payload.getBytes ? payload.getBytes() : payload || []).toString('utf8');
        const metaMatch = /\{[\s\S]*?\}/.exec(text);
        try { Object.assign(file, JSON.parse(metaMatch[0])); } catch (e) { /* noop */ }
        file.content = text;
      } else {
        file.content = payload && payload.getBytes ? Buffer.from(payload.getBytes()) : (typeof payload === 'string' ? payload : Buffer.from(payload || []));
        if (payload && payload.getContentType && payload.getContentType()) file.mimeType = payload.getContentType();
      }
      this.files.set(id, file);
      return { code: 200, body: { id, name: file.name } };
    }
    if (pathPart === '/files' && method === 'get') {
      const q = query.get('q') || '';
      let list = [...this.files.values()].filter((f) => isSeen(f) && (!f.inSharedDrive || query.get('includeItemsFromAllDrives') === 'true'));
      if (/trashed\s*=\s*false/.test(q)) list = list.filter((f) => !isTrashed(f));
      const nameContains = /name contains '([^']*)'/.exec(q); if (nameContains) list = list.filter((f) => f.name.includes(nameContains[1].replace(/\\'/g, "'")));
      const nameEq = /name\s*=\s*'([^']*)'/.exec(q); if (nameEq) list = list.filter((f) => f.name === nameEq[1]);
      const mime = /mimeType\s*=\s*'([^']*)'/.exec(q); if (mime) list = list.filter((f) => f.mimeType === mime[1]);
      // pageSize を小さくすると、続きがあることを nextPageToken で伝える（本物と同じ）
      const size = Number(query.get('pageSize')) || 100;
      const from = Number(query.get('pageToken')) || 0;
      const body = { files: list.slice(from, from + size).map(meta) };
      if (from + size < list.length) body.nextPageToken = String(from + size);
      return { code: 200, body };
    }
    let m = /^\/files\/([^/]+)\/copy$/.exec(pathPart);
    if (m && method === 'post') {
      const src = this.files.get(decodeURIComponent(m[1]));
      if (!src || src.trashed) return notFound(m[1]);
      const body = opt.payload ? JSON.parse(opt.payload) : {};
      let id;
      if (this.spreadsheets.has(src.id)) {
        const from = this.spreadsheets.get(src.id);
        const copy = { id: this.newId('ss'), title: body.name || from.title + ' のコピー', timeZone: from.timeZone, nextSheetId: from.nextSheetId,
          sheets: from.sheets.map((s) => ({ ...s, grid: s.grid.map((r) => r.slice()), formats: { ...s.formats } })) };
        this.spreadsheets.set(copy.id, copy);
        id = copy.id;
        this.files.set(id, { id, name: copy.title, mimeType: src.mimeType, trashed: false, createdTime: this.time(), owner: this.user });
      } else {
        id = this.newId('file');
        this.files.set(id, { ...src, id, name: body.name || src.name, createdTime: this.time(), owner: this.user });
      }
      return { code: 200, body: { id, name: this.files.get(id).name } };
    }
    m = /^\/files\/([^/]+)\/permissions$/.exec(pathPart);
    if (m && method === 'post') {
      this.permissions.push({ fileId: decodeURIComponent(m[1]), body: JSON.parse(opt.payload || '{}') });
      return { code: 200, body: { id: 'perm_' + this.seq++ } };
    }
    m = /^\/files\/([^/]+)$/.exec(pathPart);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const file = this.files.get(id);
      if (!file || !isSeen(file)) return notFound(id);
      if (method === 'get') {
        if (query.get('alt') === 'media') {
          if (file.trashed) return notFound(id);
          return typeof file.content === 'string' ? { code: 200, text: file.content } : { code: 200, raw: file.content || Buffer.alloc(0), contentType: file.mimeType };
        }
        return { code: 200, body: meta(file) };
      }
      if (method === 'patch') {
        const body = opt.payload ? (typeof opt.payload === 'string' ? JSON.parse(opt.payload) : null) : {};
        if (isUpload) { file.content = typeof opt.payload === 'string' ? opt.payload : Buffer.from(opt.payload.getBytes ? opt.payload.getBytes() : opt.payload); file.modifiedTime = this.time(); return { code: 200, body: meta(file) }; }
        if (body && 'trashed' in body && !canTrash(file)) return { code: 403, body: { error: { code: 403, message: 'The user does not have sufficient permissions for this file.' } } };
        if (body) { Object.assign(file, body); if (this.spreadsheets.has(id) && body.name) this.spreadsheets.get(id).title = body.name; }
        // ごみ箱へ入れる・戻すだけでは、中身は変わらない
        if (!body || !('trashed' in body)) file.modifiedTime = this.time();
        return { code: 200, body: meta(file) };
      }
      if (method === 'delete') { this.files.delete(id); this.spreadsheets.delete(id); return { code: 204, text: '' }; }
    }
    return { code: 404, body: { error: { message: 'fake-google: unknown drive path ' + method + ' ' + pathPart } } };
  }

  // ---- Gemini ----
  geminiApi(u, method, opt) {
    const key = (opt.headers && (opt.headers['x-goog-api-key'] || opt.headers['X-Goog-Api-Key'])) || new URL(u).searchParams.get('key');
    if (u.includes('/models?')) {
      this.geminiCalls.push({ kind: 'models', key: key || '' });
      if (!key) return { code: 403, body: { error: { message: 'API key missing' } } };
      if (this.geminiModels) return { code: 200, body: { models: this.geminiModels(key) } };
      return { code: 200, body: { models: [
        { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] }] } };
    }
    const model = (/models\/([^:]+):generateContent/.exec(u) || [])[1];
    const body = opt.payload ? JSON.parse(opt.payload) : {};
    this.geminiCalls.push({ kind: 'generate', model, key: key || '', keyInUrl: /[?&]key=/.test(u), body });
    if (!key) return { code: 400, body: { error: { message: 'API key not valid. Please pass a valid API key.' } } };
    const text = this.geminiResponder ? this.geminiResponder(model, body) : null;
    if (text === null || text === undefined) return { code: 503, body: { error: { message: 'fake-google: no canned Gemini response' } } };
    if (typeof text === 'object') return { code: text.code || 200, body: text.body };
    return { code: 200, body: { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100 } } };
  }
}

const HOLIDAY_CSV = [
  '国民の祝日・休日月日,国民の祝日・休日名称',
  '2026/1/1,元日', '2026/1/12,成人の日', '2026/2/11,建国記念の日', '2026/2/23,天皇誕生日', '2026/3/20,春分の日',
  '2026/4/29,昭和の日', '2026/5/3,憲法記念日', '2026/5/4,みどりの日', '2026/5/5,こどもの日', '2026/5/6,休日',
  '2026/7/20,海の日', '2026/8/11,山の日', '2026/9/21,敬老の日', '2026/9/22,休日', '2026/9/23,秋分の日',
  '2026/10/12,スポーツの日', '2026/11/3,文化の日', '2026/11/23,勤労感謝の日',
  '2027/1/1,元日', '2027/1/11,成人の日', '2027/2/11,建国記念の日', '2027/2/23,天皇誕生日', '2027/3/21,春分の日', '2027/3/22,休日',
].join('\r\n');
