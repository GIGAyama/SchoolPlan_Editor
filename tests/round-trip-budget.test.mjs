// 週案の読み書きが Sheets API を何往復するかを見張るテスト。
//
// GAS の遅さは、ほぼそのまま「UrlFetch を何回するか」で決まる。ところが往復の回数は
// コードを読んでも見えにくい。18_SheetsApi.gs のファサードは呼び出し側から見ると
// ただのメソッド呼び出しだが、その裏で通信が起きたり起きなかったりするためである。
//
// 実際に、次の2つがどちらも静かに入り込んでいた。
//   - 保存のたびに保全用シート4枚へ「見出しの確認と装飾」を投げ直していた（約28往復）
//   - 監査ログへの追記が getLastRow() 経由でシート全体を読んでいた
//     （保持期限が無いシートなので、使い込むほど重くなり、やがて UrlFetch の
//       応答上限 50MB に達して保存そのものが失敗する）
//
// そこで、本物の .gs をそのまま動かし、GAS のサービスだけ差し替えて往復を数える。
// 「何回までなら許す」を書いておけば、同じ壊れ方が二度目は気づかれずに入らない。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { outsideWorld, MONDAY as SHOWN } from './helpers/outside-changes.mjs';

const GS_FILES = fs.readdirSync('.').filter(f => f.endsWith('.gs')).sort();
const SOURCES = GS_FILES.map(f => ({ name: f, code: fs.readFileSync(f, 'utf8') }));

const HEADERS = ['第何週', '日付', '曜日', '時程', '行事', '登校前', '朝学習',
  '1校時', '単元1', '学習内容1', '2校時', '単元2', '学習内容2', '中休み',
  '3校時', '単元3', '学習内容3', '4校時', '単元4', '学習内容4', '昼休み',
  '5校時', '単元5', '学習内容5', '6校時', '単元6', '学習内容6',
  '放課後', '宿題', '持ち物', '振り返り', '振り返り状態'];

const SHEETS_EPOCH = Date.UTC(1899, 11, 30);
const MONDAY = '2026/06/01';

/** 1年分の「データベース」シートを持つ疑似スプレッドシートを作る。 */
function createWorkbook() {
  const grid = [HEADERS.slice()];
  let day = Date.UTC(2026, 3, 6); // 2026/04/06 (月)
  for (let i = 0; i < 370; i++) {
    const row = new Array(HEADERS.length).fill('');
    row[0] = Math.floor(i / 7) + 1;
    row[1] = (day - SHEETS_EPOCH) / 86400000;
    row[2] = '日月火水木金土'[new Date(day).getUTCDay()];
    [7, 10, 14, 17, 21, 24].forEach((base, p) => {
      row[base] = '国語';
      row[base + 1] = '単元' + (p + 1);
      row[base + 2] = '学習内容のテキスト' + (p + 1);
    });
    grid.push(row);
    day += 86400000;
  }
  return { 'データベース': grid };
}

/**
 * Sheets REST API の代わりに応答し、往復を記録する。
 * @param {Object} sheets シート名 → 二次元配列
 * @param {Array} log 記録先
 */
function createTransport(sheets, log) {
  const display = g => g.map(r => r.map(v => (v === null || v === undefined ? '' : String(v))));
  const sheetNameIn = url => decodeURIComponent(url).match(/\/values\/'?([^'!?:]+)/)[1];
  const columnNumber = letters => letters.split('')
    .reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0);

  /** 要求された範囲だけを切り出す（本物と同じく、末尾の空セルは詰める）。 */
  function pickRange(grid, body) {
    // A2:C10（行を指定）・A2:C（末尾を開ける）・2:10（行をまるごと）に対応する
    const cells = /!([A-Z]+)(\d+):([A-Z]+)(\d*)/.exec(body);
    const wholeRows = /!(\d+):(\d+)/.exec(body);
    const picked = wholeRows
      ? grid.slice(parseInt(wholeRows[1], 10) - 1, parseInt(wholeRows[2], 10)).map(row => (row || []).slice())
      : cells
      ? grid
        .slice(parseInt(cells[2], 10) - 1, cells[4] ? parseInt(cells[4], 10) : undefined)
        .map(row => (row || []).slice(columnNumber(cells[1]) - 1, columnNumber(cells[3])))
      : grid.map(row => (row || []).slice());
    const rows = picked.map(row => {
      const copy = row.slice();
      while (copy.length && (copy[copy.length - 1] === '' || copy[copy.length - 1] === undefined)) copy.pop();
      return copy;
    });
    while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
    return rows;
  }

  /** URL の /values/ 部分から範囲を取り出して切り出す。 */
  function pick(grid, text) {
    return pickRange(grid, (decodeURIComponent(text).split('/values/')[1] || '').split('?')[0]);
  }

  /** 書いた内容をシートに残す。残さないと、保全用シートの見出しやスキーマ版が
   *  いつまでも空のままになり、実際には起きない処理まで走ってしまう。 */
  function place(name, a1, values) {
    const cell = a1.match(/!([A-Z]+)(\d+)/);
    if (!cell || !values.length) return;
    const column = columnNumber(cell[1]);
    const firstRow = parseInt(cell[2], 10);
    const target = sheets[name] || (sheets[name] = []);
    values.forEach((row, r) => {
      const index = firstRow - 1 + r;
      while (target.length <= index) target.push([]);
      row.forEach((value, c) => {
        while (target[index].length < column - 1 + c) target[index].push('');
        target[index][column - 1 + c] = value;
      });
    });
  }

  return function fetch(url, options) {
    const opt = options || {};
    const method = (opt.method || 'get').toLowerCase();
    const text = decodeURIComponent(String(url));
    let body;
    let kind;

    if (text.includes(':append')) {
      const name = sheetNameIn(url);
      kind = 'append:' + name;
      const grid = sheets[name] || (sheets[name] = []);
      const values = JSON.parse(opt.payload || '{}').values || [];
      const start = grid.length + 1;
      values.forEach((row, i) => { grid[start - 1 + i] = row.slice(); });
      body = { updates: { updatedRange: `'${name}'!A${start}:J${start + values.length - 1}` } };
    } else if (text.includes('includeGridData=true')) {
      kind = 'numberFormat';
      const rowData = (sheets['データベース'] || []).slice(0, 200).map(row => ({
        values: row.map((_, i) => (i === 1 ? { effectiveFormat: { numberFormat: { type: 'DATE' } } } : {}))
      }));
      body = { sheets: [{ data: [{ rowData }] }] };
    } else if (text.includes('/values/')) {
      const name = sheetNameIn(url);
      const grid = sheets[name] || [];
      if (method === 'put' || method === 'post') {
        kind = 'write:' + name;
        place(name, text, JSON.parse(opt.payload || '{}').values || []);
        body = { updatedCells: 1 };
        // 書き込みと同時に「シートに実際に入った値」を返す（本物と同じ）
        if (text.includes('includeValuesInResponse=true')) {
          body.updatedData = { values: pick(sheets[name] || [], url) };
        }
      } else {
        kind = 'read:' + name;
        const formatted = text.includes('FORMATTED_VALUE') && !text.includes('UNFORMATTED_VALUE');
        const picked = pick(grid, url);
        body = { values: formatted ? display(picked) : picked };
      }
    } else if (text.includes(':batchGet')) {
      kind = 'batchGet';
      // ranges=... が範囲の数だけ並ぶ。1回の通信で全部返す。
      const wanted = [...decodeURIComponent(text).matchAll(/ranges=([^&]+)/g)].map(m => m[1]);
      const formatted = text.includes('FORMATTED_VALUE') && !text.includes('UNFORMATTED_VALUE');
      body = {
        valueRanges: wanted.map(range => {
          const name = range.split('!')[0].replace(/^'|'$/g, '').replace(/''/g, "'");
          const picked = pickRange(sheets[name] || [], range);
          return { range, values: formatted ? display(picked) : picked };
        })
      };
    } else if (text.includes('/values:batchUpdate')) {
      // 離れた場所を1回でまとめて書く（週案のマスと、その控え）
      const blocks = JSON.parse(opt.payload || '{}').data || [];
      const names = blocks.map(block => block.range.split('!')[0].replace(/^'|'$/g, '').replace(/''/g, "'"));
      blocks.forEach((block, index) => place(names[index], block.range, block.values));
      kind = 'write:' + [...new Set(names)].join('+');
      body = { spreadsheetId: 'ss-1' };
    } else if (text.includes(':batchUpdate')) {
      kind = 'batchUpdate';
      const requests = JSON.parse(opt.payload || '{}').requests || [];
      body = {
        replies: requests.map(request => {
          if (!request.addSheet) return {};
          const title = (request.addSheet.properties || {}).title || ('シート' + Object.keys(sheets).length);
          if (!sheets[title]) sheets[title] = [];
          const index = Object.keys(sheets).indexOf(title);
          return {
            addSheet: {
              properties: {
                sheetId: index, title, index, hidden: false,
                gridProperties: { rowCount: Math.max(1, sheets[title].length), columnCount: 40 }
              }
            }
          };
        })
      };
    } else {
      kind = 'meta';
      body = {
        spreadsheetId: 'ss-1',
        properties: { title: 'DB', timeZone: 'Asia/Tokyo' },
        sheets: Object.keys(sheets).map((title, index) => ({
          properties: {
            sheetId: index, title, index, hidden: false,
            gridProperties: { rowCount: Math.max(1, sheets[title].length), columnCount: HEADERS.length }
          }
        }))
      };
    }

    const payload = JSON.stringify(body);
    log.push({ kind, method, bytes: Buffer.byteLength(payload) });
    return { getResponseCode: () => 200, getContentText: () => payload };
  };
}

/**
 * GAS の1回の実行を模したサンドボックス。
 * 実行ごとにトップレベル変数が初期化される点まで合わせるため、毎回作り直す。
 */
function createRuntime(world) {
  // PropertiesService も CacheService も、GAS では1回ごとに Google への
  // リモート呼び出しになる（数十ms）。何回呼んだかを数えておく。
  const properties = store => ({
    getProperty: key => { world.rpc.propGet++; return store[key] === undefined ? null : store[key]; },
    setProperty: (key, value) => { world.rpc.propSet++; store[key] = String(value); },
    setProperties: obj => { world.rpc.propSet++; Object.assign(store, obj); },
    deleteProperty: key => { world.rpc.propSet++; delete store[key]; },
    getProperties: () => { world.rpc.propGetAll++; return { ...store }; }
  });
  const cache = () => ({
    get: key => {
      world.rpc.cacheGet++;
      world.cacheKeys.push(key);
      return world.cache[key] === undefined ? null : world.cache[key];
    },
    put: (key, value) => { world.rpc.cachePut++; world.cache[key] = value; },
    remove: key => { world.rpc.cachePut++; delete world.cache[key]; },
    removeAll: keys => { world.rpc.cachePut++; keys.forEach(key => delete world.cache[key]); }
  });
  const noLock = { waitLock: () => {}, releaseLock: () => {}, tryLock: () => true };

  const context = {
    console, JSON, Math, Date, String, Number, Boolean, Array, Object, Map, Set, RegExp, Error,
    isNaN, parseInt, parseFloat,
    UrlFetchApp: { fetch: createTransport(world.sheets, world.log) },
    ScriptApp: { getOAuthToken: () => 'token', getProjectTriggers: () => [], deleteTrigger: () => {} },
    PropertiesService: {
      getUserProperties: () => properties(world.userProps),
      getScriptProperties: () => properties(world.scriptProps)
    },
    CacheService: { getScriptCache: cache, getUserCache: cache },
    LockService: { getScriptLock: () => noLock, getUserLock: () => noLock },
    Session: {
      getScriptTimeZone: () => 'Asia/Tokyo',
      getEffectiveUser: () => ({ getEmail: () => 'teacher@example.com' }),
      getActiveUser: () => ({ getEmail: () => 'teacher@example.com' })
    },
    Utilities: {
      getUuid: () => 'uuid-' + (world.uuid++),
      formatDate: (date, tz, pattern) => {
        const d = new Date(date);
        const pad = n => String(n).padStart(2, '0');
        return pattern === 'yyyy/MM/dd'
          ? `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
          : d.toISOString();
      },
      sleep: () => {},
      DigestAlgorithm: { MD5: 'MD5' },
      Charset: { UTF_8: 'UTF_8' },
      computeDigest: (algorithm, text) => {
        let hash = 0;
        const s = String(text);
        for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0;
        return Array.from({ length: 16 }, (_, i) => ((hash >> (i % 4 * 8)) & 0xff) - 128);
      }
    },
    HtmlService: { createHtmlOutput: () => ({}), XFrameOptionsMode: {} },
    MailApp: { sendEmail: () => {} },
    Logger: { log: () => {} }
  };
  context.globalThis = context;
  vm.createContext(context);
  for (const source of SOURCES) vm.runInContext(source.code, context, { filename: source.name });
  // ログシートへの追記も往復1回ぶんある。黙らせずに数える。
  // 黙らせていたころ、旧バインドの通知が getSs_() のたびに出ており、
  // 保存1回で8行（＝8往復）書いていたのを、このテストは見逃していた。
  const logInfo = context.logInfo;
  const logError = context.logError;
  context.logInfo = message => { world.logs.push('INFO'); return logInfo(message); };
  context.logError = (message, error) => { world.logs.push('ERROR'); return logError(message, error); };
  return context;
}

/** 疑似スプレッドシートと、実行をまたいで残るもの（プロパティ・キャッシュ）を用意する。 */
function createWorld() {
  return {
    sheets: createWorkbook(),
    log: [],
    cache: {},
    logs: [],
    cacheKeys: [],
    rpc: { propGet: 0, propGetAll: 0, propSet: 0, cacheGet: 0, cachePut: 0 },
    uuid: 0,
    userProps: {},
    scriptProps: {
      SPREADSHEET_ID: 'ss-1',
      holidayDates: '[]',
      holidayDatesUpdatedAt: new Date().toISOString()
    }
  };
}

/** 1回の実行として関数を動かし、その間の往復だけを返す。 */
function measure(world, run) {
  world.log.length = 0;
  world.rpc = { propGet: 0, propGetAll: 0, propSet: 0, cacheGet: 0, cachePut: 0 };
  world.logs = [];
  world.cacheKeys = [];
  const result = run(createRuntime(world));
  return {
    result,
    calls: world.log.slice(),
    rpc: Object.assign({}, world.rpc),
    logs: world.logs.slice(),
    cacheKeys: world.cacheKeys.slice()
  };
}

/** 週案の1コマを書き換えて保存する（読み込み→編集→保存で1回の操作）。 */
function saveOneCell(world, text) {
  return measure(world, app => {
    const week = app.getWeeklyPlanDataV2(MONDAY);
    assert.ok(week.success, '週案を読み込めていない: ' + week.error);
    const days = JSON.parse(JSON.stringify(week.days));
    days[1].periods[1].content = text;
    const saved = app.saveWeeklyPlanWeek_(MONDAY, days, week.revision, { source: 'web' });
    assert.ok(saved.success, '保存できていない: ' + saved.error);
    assert.equal(saved.updatedCount, 1, '1日分だけ保存されるはず');
    return saved;
  });
}

/** 監査ログに、実際に近い大きさの行をためる。 */
function fillAuditLog(world, rows) {
  const sheet = world.sheets['_週案_監査ログ'];
  assert.ok(sheet, '監査ログのシートがまだ無い');
  const filler = 'あ'.repeat(3000);
  while (sheet.length - 1 < rows) {
    sheet.push(['aud_' + sheet.length, new Date(), 'teacher@example.com', 'WEEK_SAVE',
      'week', MONDAY, 'webから週案を保存', filler, filler, 'save_x']);
  }
}

/** 復元ポイントに、実際に近い大きさの行をためる。 */
function fillSnapshots(world, rows) {
  const sheet = world.sheets['_週案_復元ポイント'];
  assert.ok(sheet, '復元ポイントのシートがまだ無い');
  const payload = 'あ'.repeat(3500); // JSON約10KB相当
  while (sheet.length - 1 < rows) {
    const index = sheet.length;
    sheet.push(['snap_' + index, new Date(2026, 4, 1), 'teacher@example.com', 'week',
      'データベース::2026/05/' + ((index % 28) + 1), '自動: 週案保存前',
      new Date(2026, 10, 1), 1, 1, payload]);
  }
}

/** 保全用シートと、見くらべるための控えを作らせる（作成は最初の1回だけの費用なので、計測から外す）。 */
function warmUp(world) {
  saveOneCell(world, 'ウォームアップ');
  for (let more = true, i = 0; more; i++) {
    assert.ok(i < 10, '控えの用意が終わらない');
    const { result } = measure(world, app => app.getOutsideChangesFromWeb(MONDAY));
    assert.ok(result.success, '控えを作れない: ' + result.error);
    more = result.more;
  }
  assert.ok(world.sheets['_週案_控え_データベース'], '控えのシートがまだ無い');
}

/** 1回の操作で運んだ受信バイト数。 */
function receivedBytes(calls) {
  return calls.reduce((sum, c) => sum + c.bytes, 0);
}

test('週案の読み込みは、往復も通信量も使いすぎない', () => {
  // 年間1枚のシートから1週を出す。正味は約1.6KB なので、
  // 数十KBも運んでいたら「シート全体を読んでいる」ということ。
  const world = createWorld();
  const { calls } = measure(world, app => app.getWeeklyPlanDataV2(MONDAY));
  assert.ok(calls.length <= 4, `初回の読み込みで ${calls.length} 往復している`);
  assert.ok(receivedBytes(calls) <= 32 * 1024,
    `初回の読み込みで ${Math.round(receivedBytes(calls) / 1024)}KB 受信している`);

  // 2回目からは「日付→行番号」を覚えているので、日付列を読まずに済む。
  // 見出しと対象行は1回の batchGet にまとめる。
  const again = measure(world, app => app.getWeeklyPlanDataV2(MONDAY));
  assert.ok(again.calls.length <= 1,
    `2回目の読み込みで ${again.calls.length} 往復している`);
});

test('行がずれていたら、覚えている行番号を使わずに読み直す', () => {
  // ここが「日付→行番号を覚える」ことの唯一の危険。覚えたあとに行が動くと、
  // 別の日の行をその週の内容として読み書きしかねない。読んだ行の日付を
  // 必ず突き合わせ、食い違ったら覚えていたものを捨てて走査し直すこと。
  const world = createWorld();

  // 月曜の行に目印を置く。どの行かはアプリに決めさせる（テスト側で行番号を
  // 計算すると、タイムゾーンの扱いの違いで1日ずれた行を指してしまう）。
  const before = measure(world, app => app.getWeeklyPlanDataV2(MONDAY));
  assert.ok(before.result.success, '下ごしらえの読み込みに失敗');
  const marked = JSON.parse(JSON.stringify(before.result.days));
  marked[0].event = '目印となる行事';
  const saved = measure(world, app =>
    app.saveWeeklyPlanWeek_(MONDAY, marked, before.result.revision, { protect: false }));
  assert.ok(saved.result.success, '下ごしらえの保存に失敗: ' + saved.result.error);

  // ここまでで並びを覚えている。シートの先頭に1行差し込んで全体を1つ下へずらす。
  world.sheets['データベース'].splice(1, 0, new Array(HEADERS.length).fill(''));

  const after = measure(world, app => app.getWeeklyPlanDataV2(MONDAY));
  assert.ok(after.result.success, '読み込めていない');
  assert.equal(after.result.days[0].date, MONDAY);
  assert.equal(after.result.days[0].event, '目印となる行事',
    '行がずれているのに、覚えていた行番号のまま読んでいる');
});

test('週案の保存は、往復も通信量も使いすぎない', () => {
  const world = createWorld();
  warmUp(world);
  const { calls } = saveOneCell(world, '編集した学習内容');
  // 上限は実測値そのもの。増やすときは「なぜ1往復増やすのか」を書いてから増やすこと。
  assert.ok(calls.length <= 3, `保存で ${calls.length} 往復している`);
  assert.ok(receivedBytes(calls) <= 16 * 1024,
    `保存で ${Math.round(receivedBytes(calls) / 1024)}KB 受信している`);
});

test('見くらべるための控えがまだ無いあいだは、保存に1往復だけ多くかかる', () => {
  // 控えのシートが見あたらないと、ほかの実行が（同じスプレッドシートを使う別の先生のことも
  // ある）いま作ったところかもしれないので、シートの構成を取り直して確かめる。確かめずに
  // 週案だけを書くと、その保存が「アプリの外で変わった所」に出てしまう。
  // 控えは、新しい版を開いて何秒かあとにできる。ふだんの保存（上のテスト）では増えない。
  const world = createWorld();
  saveOneCell(world, 'ウォームアップ');
  const { calls, rpc } = saveOneCell(world, '編集した学習内容');

  assert.equal(world.sheets['_週案_控え_データベース'], undefined, '控えがもうある（まだ無いときの重さを測れていない）');
  assert.ok(calls.length <= 4, `保存で ${calls.length} 往復している`);
  assert.ok(rpc.propGet <= 1, `1件ずつのプロパティ読み取りが ${rpc.propGet} 回ある（印を読み直す1回だけ）`);
  assert.ok(rpc.propGetAll <= 2, `プロパティのまとめ読みが ${rpc.propGetAll} 回ある`);
});

test('保存のとき、監査ログのシートを読まない', () => {
  // 読むと、増え続けるシート全体を毎回取ることになる。
  const world = createWorld();
  warmUp(world);
  const { calls } = saveOneCell(world, '編集した学習内容');

  const auditReads = calls.filter(c => c.kind === 'read:_週案_監査ログ');
  assert.equal(auditReads.length, 0, '監査ログを読んでいる（values.append を使うこと）');

  const appends = calls.filter(c => c.kind === 'append:_週案_監査ログ');
  assert.equal(appends.length, 1, '監査ログへの追記が values.append になっていない');
});

test('監査ログがたまっても、保存の重さが変わらない', () => {
  // ここが本丸。以前は監査ログが増えるほど保存が重くなり、
  // やがて UrlFetch の応答上限（50MB）で保存そのものが失敗していた。
  const world = createWorld();
  warmUp(world);

  const light = saveOneCell(world, '監査ログが少ないときの編集');

  fillAuditLog(world, 400); // 1行あたり約6KB → 2MB以上
  const heavy = saveOneCell(world, '監査ログがたまったあとの編集');

  assert.equal(heavy.calls.length, light.calls.length,
    '監査ログの量で往復回数が変わっている');

  const bytesOf = run => run.calls.reduce((sum, c) => sum + c.bytes, 0);
  // 行番号の桁が増えるぶん（応答に載る A403:J403 のような文字列）は数十バイト動く。
  // 「行数に比例して増えていないこと」が見たいので、その幅だけ許す。
  assert.ok(Math.abs(bytesOf(heavy) - bytesOf(light)) < 256,
    `監査ログの量で通信量が変わっている（${bytesOf(light)}B → ${bytesOf(heavy)}B）`);
});

test('監査ログの1行は、週データを丸ごと抱え込まない', () => {
  const world = createWorld();
  warmUp(world);
  saveOneCell(world, '編集した学習内容');

  const rows = (world.sheets['_週案_監査ログ'] || []).filter(row => String(row[3]) === 'WEEK_SAVE');
  assert.ok(rows.length > 0, '週案保存の監査記録が無い');

  const latest = rows[rows.length - 1];
  const before = String(latest[7] || '');
  const after = String(latest[8] || '');
  assert.ok(before.length <= 600, `Before が大きすぎる（${before.length}文字）`);
  assert.ok(after.length <= 600, `After が大きすぎる（${after.length}文字）`);
  assert.match(before, /snapshotId/, '復元ポイントIDが残っていない');
  assert.doesNotMatch(before, /学習内容のテキスト/, '週データの中身が監査ログに入っている');
});

test('復元ポイントがたまっても、保存の重さが変わらない', () => {
  // 復元ポイントは1件が週データ相当（Payload 列）を持つ。保持上限は90日/300件なので、
  // 一覧や期限切れ判定が Payload まで読むと、上限に達したシートでは
  // 1回の保存で数MBを運ぶことになる。読むのは中身が要る復元のときだけでよい。
  const world = createWorld();
  warmUp(world);

  const light = saveOneCell(world, '復元ポイントが少ないときの編集');

  fillSnapshots(world, 300); // 保持上限いっぱい。1件あたり約10KBの Payload
  const heavy = saveOneCell(world, '復元ポイントがたまったあとの編集');

  assert.equal(heavy.calls.length, light.calls.length,
    '復元ポイントの量で往復回数が変わっている');

  const payloadReads = heavy.calls.filter(c => c.kind === 'read:_週案_復元ポイント');
  const biggest = payloadReads.reduce((max, c) => Math.max(max, c.bytes), 0);
  assert.ok(biggest < 64 * 1024,
    `復元ポイントの Payload まで読んでいる（1回で ${Math.round(biggest / 1024)}KB）`);

  const bytesOf = run => run.calls.reduce((sum, c) => sum + c.bytes, 0);
  assert.ok(Math.abs(bytesOf(heavy) - bytesOf(light)) < 4096,
    `復元ポイントの量で通信量が変わっている（${bytesOf(light)}B → ${bytesOf(heavy)}B）`);
});

test('復元ポイントを見に行く保存でも、表示形式の調査で往復を増やさない', () => {
  // 「この週の自動の復元ポイントを、さっき作ったばかりか」は、覚えている時刻で
  // 答えられる回はシートを読まない。覚えが消えた回（別インスタンス・キャッシュ切れ）
  // だけ復元ポイントの一覧を読む。そのとき、読む側が日付列を渡していないと、
  // 「どの列が日付か」を調べるためにシートの表示形式まで取りに行き、
  // それだけで往復が1回・約31KB 増えていた。列構成はこちらで決めているので不要。
  const world = createWorld();
  warmUp(world);
  fillSnapshots(world, 300);

  // 覚えている時刻を消して、一覧を読む側の経路へ入れる
  delete world.cache['p3AutoSnap::データベース::' + MONDAY];
  const { calls } = saveOneCell(world, '覚えが消えたあとの編集');

  const probes = calls.filter(c => c.kind === 'numberFormat');
  assert.equal(probes.length, 0,
    '表示形式を調べに行っている（読む側が日付列を渡すこと）');
  assert.ok(calls.length <= 4, `保存で ${calls.length} 往復している`);
});

test('プロパティの読み取りを、1回の実行で何度も繰り返さない', () => {
  // PropertiesService の getProperty は、GAS では1回ごとに Google への
  // リモート呼び出しになる（数十ms）。実測では、保存1回で 44 回呼んでいて、
  // それだけで数秒だった（保存時間の半分が Sheets API の外にあった正体）。
  // getProperties() なら1回で全部返るので、実行の最初に一度だけ取って覚える。
  const world = createWorld();
  warmUp(world);
  const { rpc } = saveOneCell(world, '編集した学習内容');

  assert.equal(rpc.propGet, 0,
    `1件ずつのプロパティ読み取りが ${rpc.propGet} 回ある（まとめて読むこと）`);
  assert.ok(rpc.propGetAll <= 2,
    `プロパティのまとめ読みが ${rpc.propGetAll} 回ある（利用者ぶんとスクリプトぶんの2回まで）`);
});

test('キャッシュの読み取りを、1回の実行で何度も繰り返さない', () => {
  // CacheService も PropertiesService と同じく、1回ごとに Google への
  // リモート呼び出しになる。保存1回で8回読んでいたが、見ている鍵は4種類しかなく、
  // 同じ鍵を何度も取りに行っていた（`p2Calendar` は4回、`p3SheetsVerified` は2回）。
  const world = createWorld();
  warmUp(world);
  const { cacheKeys } = saveOneCell(world, '編集した学習内容');

  const seen = new Set();
  const repeated = cacheKeys.filter(key => (seen.has(key) ? true : (seen.add(key), false)));
  assert.deepEqual(repeated, [],
    `同じ鍵を2回以上取りに行っている: ${[...new Set(repeated)].join(', ')}`);
  assert.ok(cacheKeys.length <= 4,
    `キャッシュの読み取りが ${cacheKeys.length} 回ある（4回まで）: ${cacheKeys.join(', ')}`);
});

test('保存のとき、ログシートへ書き込まない', () => {
  // ログの追記は1行が Sheets API の往復1回。保存のたびに書けば、そのぶん遅くなる。
  //
  // この疑似環境は「旧バインド」（ScriptProperties の SPREADSHEET_ID を使い、
  // 利用者ごとの設定を持たない）で、実際に多い形でもある。
  // かつては getLegacySpreadsheetId_ が getSs_() のたびに通知を書いていたため、
  // 保存1回で8行になり、しかも writeToLog_ → getSs_ → logInfo と再帰していた。
  const world = createWorld();
  warmUp(world);
  const { logs } = saveOneCell(world, '編集した学習内容');

  assert.deepEqual(logs, [],
    `保存の途中でログを ${logs.length} 行書いている（往復がそのぶん増える）`);
});

test('ログを書くこと自体が、またログを呼んでも入れ子にならない', () => {
  // writeToLog_ は書き込み先を得るために getSs_() を通る。その先から logInfo が
  // 呼ばれると、ここへ戻ってきて再帰する。実際に旧バインドの通知がその位置にあり、
  // ログ追記は1回が Sheets API の往復1回なので、再帰はそのまま保存時間になる。
  const world = createWorld();
  const app = createRuntime(world);
  const original = app.getSs_;
  let depth = 0;
  let deepest = 0;
  app.getSs_ = function () {
    depth += 1;
    deepest = Math.max(deepest, depth);
    try {
      app.logInfo('ログの書き込み中に出たログ');
      return original();
    } finally {
      depth -= 1;
    }
  };

  app.logInfo('外側のログ');
  assert.equal(deepest, 1, `ログの書き込みが入れ子になっている（深さ ${deepest}）`);
});

test('日付の並びが下のほうで乱れていても、続いている範囲は覚える', () => {
  // generateAnnualCalendar は、既存の行数が370行を超えていると**超えた分をそのまま残す**。
  // 前年度の日付が下に居座るシートは実際にありうる。シート全体がひと続きでなければ
  // 諦める作りだと、たった1行の乱れで週の読み込みが常に日付列の全走査へ戻ってしまう。
  const world = createWorld();
  const stray = new Array(HEADERS.length).fill('');
  stray[1] = (Date.UTC(2025, 3, 6) - SHEETS_EPOCH) / 86400000; // 1年前の日付が下に残っている
  world.sheets['データベース'].push(stray);

  warmUp(world);
  const { result, calls } = measure(world, app => app.getWeeklyPlanDataV2(MONDAY));

  assert.ok(result.success, '週案を読み込めていない: ' + result.error);
  assert.equal(calls.length, 1,
    `${calls.length}往復ある（続いている範囲を覚えていれば1往復で足りる）`);
});

test('覚えている範囲からはみ出す週は、覚えている行番号を使わない', () => {
  // 覚えた範囲の端では、週7日のうち何日かが範囲の外に出る。そこで「入っている日だけ」
  // を返すと、外に出た日は「DBに無い日」として扱われる。**行はあるのに無いことにされる**ため、
  // 入力できたはずの日が保存されないまま「保存しました」になる。
  // 1日でも外れたら、覚えている並びは使わずに走査し直す。
  const world = createWorld();
  const app = createRuntime(world);
  const grid = world.sheets['データベース'];
  const lastSerial = grid[grid.length - 1][1];
  // 1行あけてから、続きの日付を置く。日付は続いているが行が飛んでいるので、
  // 覚える範囲（いちばん長く続いている並び）には入らない。
  grid.push(new Array(HEADERS.length).fill(''));
  const detached = new Array(HEADERS.length).fill('');
  detached[1] = lastSerial + 1;
  detached[4] = '離れた行の行事';
  grid.push(detached);

  // 日付はアプリ自身に読ませる。テスト側で連番から日付を組み立てると、
  // タイムゾーンの扱いで1日ずれた日付を指してしまう。
  const detachedDate = app.formatDate(
    app.sheetsOpenById_('ss-1').getSheetByName('データベース')
      .getRange(grid.length, 2, 1, 1).getValues({ dateColumns: [2] })[0][0]);

  warmUp(world);

  const detachedAt = app.parseDate_(detachedDate);
  const monday = app.formatDate(
    new Date(detachedAt.getTime() - ((detachedAt.getDay() + 6) % 7) * 86400000));

  const { result } = measure(world, a => a.getWeeklyPlanDataV2(monday));
  assert.ok(result.success, '週案を読み込めていない: ' + result.error);

  const day = result.days.find(d => d.date === detachedDate);
  assert.ok(day, `${detachedDate} が ${monday} の週に入っていない（テストの組み立てが誤り）`);
  assert.equal(day.found, true,
    '覚えている範囲の外にある行を「DBに無い日」として落としている');
  assert.equal(day.event, '離れた行の行事',
    '覚えている範囲の外にある行の内容が読めていない');
});

test('通信の内訳を、1回ぶんずつ名前で返す', () => {
  // 回数だけでは「どこで増えたか」が分からない。手元では3往復なのに実機では8往復、
  // ということが起きる（データの形が違えば通る道も違う）。実機のコンソールだけで
  // 切り分けられるよう、何を取りに行ったかを名前で返す。
  const world = createWorld();
  warmUp(world);
  const { result, calls } = saveOneCell(world, '編集した学習内容');
  // vm の中で作られた配列なので、host 側の Array へ写してから比べる
  const log = Array.from(result.performance.fetchLog);

  assert.equal(log.length, calls.length,
    `通信は ${calls.length} 回なのに、内訳は ${log.length} 件しかない`);
  assert.ok(log.every(line => /\d+ms$/.test(line)),
    `所要時間の付いていない行がある: ${log.join(' / ')}`);
  assert.ok(!log.some(line => line.indexOf('ss-1') >= 0),
    `内訳にスプレッドシートIDが混じっている: ${log.join(' / ')}`);
  assert.deepEqual(log.map(line => line.replace(/ \d+ms$/, '')), [
    'まとめ読み(2範囲)', 'まとめ書き', "追記 '_週案_監査ログ'"
  ], '保存が通る道が変わっている');

  // 学級のシートの名前には学級名が入る。画面写真や記録を人に渡しても、分からないようにする
  const { sheetsFetchLabel_ } = createRuntime(world);
  const label = title => sheetsFetchLabel_(`https://sheets/v4/spreadsheets/x/values/${encodeURIComponent(`'${title}'!B2:C`)}?a=1`);
  assert.deepEqual(['データベース', 'データベース_5の1', '_週案_控え_データベース_5の1', '単元マスタ'].map(label), [
    "読み 'データベース'!B2:C", "読み 'データベース_*'!B2:C", "読み '_週案_控え_データベース_*'!B2:C", "読み '単元マスタ'!B2:C"]);
});

test('画面を開いたとき・先に読んでおくときの問い合わせは、どれも1回の通信で答える（起動の2回目と進み具合は2回）', () => {
  // 1回ふえると、先生の待つ時間が0.4秒ほどのびる。Google には1分あたりの回数の上限もあり、
  // 先に読んでおく分が使い切ると、保存が待たされる。
  const w = outsideWorld();
  const asked = [
    ['getAppBootstrapV2', { quick: true }], ['getDeferredBootstrapV2'], ['getWeeklyPlanDataV2', SHOWN], ['getWeeklyPlansV2', [SHOWN]],
    ['getWeekByNumberV2', 20], ['getOutsideChangesFromWeb', SHOWN, ''], ['getTasksFromWebApp'],
    ['getUnitMasterForSuggest'], ['getUnitMasterData'], ['getUnitActivitiesFromMaster', '国語', 'ごんぎつね'], ['getUnitProgressIndexFromWeb', false],
    ['getHoursSummaries', [SHOWN]], ['getHoursViewFromWeb', 2026], ['getTodayReflectionStatus'], ['getReflectionContext', SHOWN],
    ['searchWeeklyPlans', '算数'], ['getNewsletterData', SHOWN],
    ['getMultiClassSettings'], ['getAppSettings'], ['getStandardHours'], ['getTimetableForEditor']
  ];
  const twice = ['getDeferredBootstrapV2', 'getUnitProgressIndexFromWeb'];
  for (const [name, ...args] of asked) {
    w.ok(name, ...args);
    assert.ok(w.lastFetches <= (twice.includes(name) ? 2 : 1), `${name} が ${w.lastFetches} 回も通信している`);
  }
});
