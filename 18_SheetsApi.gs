/**
 * @fileoverview Sheets REST API (v4) の薄いファサード。
 *
 * ## なぜ SpreadsheetApp を使わないのか
 *
 * Apps Script 組み込みの `SpreadsheetApp` は **`spreadsheets` スコープを要求します**。
 * `spreadsheets` は sensitive スコープで、Google の OAuth 審査では
 * 「アプリが作った／利用者が選んだファイルだけを触る `drive.file` で足りるのでは」
 * と指摘されます（2026-08 の差し戻し。docs/C6_VERIFICATION_RESPONSE.md）。
 *
 * Sheets REST API v4 は **`drive.file` を認可スコープとして受け付ける**ので、
 * `UrlFetchApp` + `ScriptApp.getOAuthToken()` で直接呼べば `spreadsheets` は要りません。
 * これは Drive で `DriveApp` を捨てて REST v3 に移した 17_DriveApi.gs と同じ判断です。
 *
 * ## 呼び出し側を書き換えないための「ファサード」
 *
 * `SpreadsheetApp` 由来の呼び出しはアプリ全体で 22 ファイル・約 470 箇所あります。
 * 全部を REST の作法に書き換えるのは現実的でないため、ここでは
 * **`Spreadsheet` / `Sheet` / `Range` と同じ形をしたオブジェクト**を返し、
 * 中身だけ REST に差し替えます。呼び出し側のコードは基本的にそのままです。
 *
 * ## 押さえている挙動の差（詳細は docs/B5_SHEETS_SCOPE_AUDIT.md §4）
 *
 * - **日付**: REST は日付をシリアル値で返すため、そのままでは `instanceof Date` が
 *   偽になり、週案の行照合が全滅します。列の表示形式を一度だけ調べ、日付列だけ
 *   `Date` に戻します。
 * - **矩形**: `values.get` は末尾の空セルを詰めた不揃いな配列を返します。
 *   `SpreadsheetApp` は必ず矩形なので、要求されたサイズに `''` で埋めて返します。
 * - **`getLastRow()`**: 「データのある最終行」であって、シートの行数ではありません。
 *   `values.get` の返り値の長さで求めます。
 * - **書き込み**: `valueInputOption=USER_ENTERED` を使います。`=` 始まりを数式として
 *   解釈するなど、`SpreadsheetApp.setValues()` と同じ振る舞いになります。
 *   **ただし週案のシート（データベース・学級のシート）へは `RAW` で書きます。**
 *   USER_ENTERED は「画面で打ったのと同じ規則」で文字列を解釈し直すため、先生が
 *   行事の欄に `9:00` とだけ打つと時刻（0.375）に、`10/15` や `4-2` は日付に、
 *   `50%` は 0.5 に、`+αのプリント` は数式のエラーに変わっていました。週案の欄は
 *   どれも「打ったとおりに残す文字」なので、解釈させません（`literalInput`）。
 *   Date は従来どおりシリアル値にして書き、日付の表示形式を当てます。
 *
 * ## 通信量
 *
 * 素朴に「1 呼び出し = 1 リクエスト」にすると往復が跳ね上がるため、
 * **シート単位の値をこの実行中だけキャッシュ**します。書き込みはキャッシュにも
 * 反映するので、読み直しのための再取得は起きません。
 *
 * ただし**シート全体しか読めない**と、それはそれで高くつきます。週案は年間1枚の
 * シートに全部入っているため、1週（正味 約1.6KB）を出すのに全体（数百KB）を運ぶ
 * ことになっていました。そこで `getRange(...).getValues()` は、**全体を読み込み済み
 * ならそこから切り出し、まだならその範囲だけを取りに行き**ます。
 *
 * 増え続けるシート（監査ログ・復元ポイント）では、これに加えて次の2つが効きます。
 *
 * - **`getLastRow()` / `getLastColumn()` を呼ばない。** 「データのある最終行・列」を
 *   知るにはシート全体が要るため、呼んだ時点で全体読みが走ります。大きさは
 *   `getMaxRows()` / `getMaxColumns()`（シート構成に入っている＝通信なし）で足ります。
 * - **追記は `appendRow` / `appendRows`（`values.append`）を使う。** 末尾はサーバ側が
 *   探すので、読み取りが要りません。
 *
 * さらに往復を減らすために、次の2つを持っています。
 *
 * - **`prefetchRanges`**（`values:batchGet`）。分かっている範囲をまとめて1回で取ります。
 *   範囲キャッシュは「広く読んだものから狭い範囲を切り出す」ので、先に大きめに
 *   取っておけば、続く `getRange(...).getValues()` は通信なしで済みます。
 * - **`setValuesReadingBack`**（`includeValuesInResponse`）。書き込みの応答が
 *   「シートに実際に入った値」を返すため、書いたあとの読み直しが要りません。
 *   応答に入っていなければ null を返すので、呼び出し側は従来どおり読み直せます。
 * - **`readSheets_` / `writeBlocks_`**（`values:batchGet` / `values:batchUpdate`）。
 *   何枚かのシートを1回でまるごと読む・離れた場所を1回でまとめて書くためのものです。
 *   週案のマスと、その控え（21_OutsideChanges.gs）を、いつも同じ1回で書くのに使います。
 *
 * 何往復するかは `tests/round-trip-budget.test.mjs` が見張っています。
 */

/** Sheets REST API のベース URL */
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

/**
 * この実行中だけ有効なキャッシュ。
 * スクリプトの実行が終われば消えるので、他の実行や他の利用者に漏れることはありません。
 * @type {Object<string, Object>}
 */
let SHEETS_CACHE_ = {};

/** キャッシュを捨てます（テスト・障害時の保険）。 */
function sheetsResetCache_() {
  SHEETS_CACHE_ = {};
  SHEETS_FETCH_COUNT_ = 0;
  SHEETS_FETCH_MS_ = 0;
  SHEETS_FETCH_LOG_ = [];
}

// --- 通信の実測 -----------------------------------------------------------
//
// GAS の待ち時間は、ほぼ「Sheets API を何回叩いたか」で決まる。ところが
// 実際に何秒かかっているかは、GAS 実環境でしか分からない。
// 何回・何ミリ秒だったかを応答に載せておけば、「往復が重いのか、
// それとも GAS 側の固定費（スクリプトの読み込みなど）が重いのか」を切り分けられる。
// トップレベル変数なので、実行が変われば 0 から数え直しになる。
let SHEETS_FETCH_COUNT_ = 0;
let SHEETS_FETCH_MS_ = 0;

// 回数だけでは「どこで増えたか」が分からない。手元の検査では3往復なのに実機では
// 8往復、ということが起きる（データの形が違えば通る道も違う）。
// 1回ぶんずつ「何を取りに行って何ミリ秒だったか」を残しておけば、実機の
// コンソールだけで切り分けられる。
const SHEETS_FETCH_LOG_MAX_ = 30;
let SHEETS_FETCH_LOG_ = [];

/**
 * 通信の中身を、人が読める短い名前にします。
 * スプレッドシートIDとアクセストークンは名前に入れません。学級のシートの名前（データベース_5の1 など）も、
 * 学級名が分かるので、伏せます。この名前は、画面の開発者コンソールに出ます。
 * @param {string} url
 * @param {Object} options
 * @returns {string}
 */
function sheetsFetchLabel_(url, options) {
  const text = String(url);
  const method = String((options && options.method) || 'get').toLowerCase();
  if (text.indexOf('/values:batchUpdate') >= 0) return 'まとめ書き';
  if (text.indexOf(':batchUpdate') >= 0) return '書式・シート操作';
  if (text.indexOf('/values:batchGet') >= 0) {
    return 'まとめ読み(' + (text.match(/ranges=/g) || []).length + '範囲)';
  }
  const matched = /\/values\/([^?]+)/.exec(text);
  if (matched) {
    const range = decodeURIComponent(matched[1]).replace(/:append$/, '')
      .replace(new RegExp(SHEET_NAME_DATABASE + "_[^'!]*"), SHEET_NAME_DATABASE + '_*');
    if (text.indexOf(':append') >= 0) return '追記 ' + range;
    if (method === 'put') return '書き ' + range;
    return '読み ' + range;
  }
  return 'シート構成';
}

/**
 * この実行で Sheets API を何回叩き、合計何ミリ秒待ったかを返します。
 * `fetchLog` は1回ぶんずつの内訳（先頭 SHEETS_FETCH_LOG_MAX_ 件まで）です。
 * @returns {{fetches: number, fetchMs: number, fetchLog: Array<string>}}
 */
function sheetsFetchStats_() {
  return {
    fetches: SHEETS_FETCH_COUNT_,
    fetchMs: Math.round(SHEETS_FETCH_MS_),
    fetchLog: SHEETS_FETCH_LOG_.slice()
  };
}

// --- シート構成の持ち越しキャッシュ ---------------------------------------
//
// シート構成（どんな名前のシートが何番目にあるか）は、画面の操作1つごとに
// 必ず1回取りに行っていた。google.script.run は呼び出しごとに実行が分かれるので、
// 上の SHEETS_CACHE_ は次の呼び出しには残らないためである。
//
// これが「1分あたりの読み取り回数」の上限に効いていた。週の移動・時数の集計・
// 単元の進捗・タスクの件数……と画面が裏で何度もサーバを呼ぶため、
// 短時間に操作すると 429（Quota exceeded）が出る（実際に報告があった）。
//
// シート構成はめったに変わらないので、実行をまたいで持ち越す。
// **利用者ごとのキャッシュに入れる**こと。スクリプト全体のキャッシュに入れると、
// 1つのURLを多数の先生へ配る運用で他人のシート構成が見えてしまう。
const SHEETS_META_CACHE_TTL_SEC = 300; // 5分
const SHEETS_META_CACHE_MAX_BYTES = 90000; // CacheService の上限（100KB）に余裕を持たせる

function sheetsMetaCacheKey_(id) {
  return 'sheetsMeta:' + id;
}

/** 持ち越したシート構成を読みます。無ければ null。 */
function sheetsReadCachedMeta_(id) {
  try {
    const raw = tCacheGet_(sheetsMetaCacheKey_(id));
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null; // キャッシュが使えなくても、取りに行けば動く
  }
}

/** シート構成を持ち越します。 */
function sheetsWriteCachedMeta_(id, meta) {
  try {
    const text = JSON.stringify(meta);
    if (text.length > SHEETS_META_CACHE_MAX_BYTES) return;
    tCachePut_(sheetsMetaCacheKey_(id), text, SHEETS_META_CACHE_TTL_SEC);
  } catch (e) { /* 入らなくても動作に影響しない */ }
}

/** 持ち越したシート構成を捨てます（構成を変えた後始末）。 */
function sheetsDropCachedMeta_(id) {
  try {
    tCacheRemove_(sheetsMetaCacheKey_(id));
  } catch (e) { /* 消せなくても、TTL で消える */ }
}

/**
 * 断られた通信の相手について、持ち越したシート構成を捨てます。効くのは、次の実行から。
 * この実行の中では変えない。途中で変わると、学級を確かめたあとに、別の学級のシートへ書いてしまう。
 * @param {string} url Sheets API の URL
 */
function sheetsForgetMeta_(url) {
  sheetsDropCachedMeta_(decodeURIComponent(url.slice(SHEETS_API_BASE.length + 1).split(/[/:?]/)[0]));
}

// ============================================================
// ===== 通信 =====
// ============================================================

/**
 * Sheets API を呼び出します。2xx 以外は例外にします。
 * 429（レート制限）と 5xx は指数バックオフで再試行します。
 * @param {string} url 完全な URL
 * @param {Object} [options] UrlFetchApp のオプション（headers は上書きされます）
 * @param {boolean} [movesRows] 行や列を足す・消す・動かす命令か（5xx では送り直しません）
 * @returns {Object} パース済みのレスポンス
 */
/**
 * 再試行までの待ち時間を決めます。
 *
 * 429 は「1分あたりの読み取り回数」の上限に当たったもので、**待たないと直りません。**
 * 1秒・2秒・4秒では上限の窓が明けないまま4回とも失敗し、先生には
 * 英語の "Quota exceeded" だけが出ていました（実際にこの報告がありました）。
 * 5xx（サーバ側の一時的な不調）は短い待ちで直ることが多いので、従来どおりにします。
 *
 * Apps Script の実行時間には上限（6分）があるため、待ちは長くしすぎないこと。
 * Retry-After がある場合はそれを尊重します。
 * @param {number} code HTTP ステータス
 * @param {GoogleAppsScript.URL_Fetch.HTTPResponse} response
 * @param {number} attempt 0 始まりの試行回数
 * @returns {number} 待つミリ秒
 */
function sheetsRetryWaitMs_(code, response, attempt) {
  const headers = (response && response.getHeaders && response.getHeaders()) || {};
  const retryAfter = parseInt(headers['Retry-After'] || headers['retry-after'], 10);
  if (!isNaN(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 30000);
  // 429 は分単位の枠が空くまで待つ必要がある（5秒 → 15秒 → 30秒）
  if (code === 429) return [5000, 15000, 30000][Math.min(attempt, 2)];
  return Math.pow(2, attempt) * 1000;
}

function sheetsFetch_(url, options, movesRows) {
  const opts = options || {};
  const MAX_ATTEMPTS = 4;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const startedAt = Date.now();
    let response;
    try {
      response = UrlFetchApp.fetch(url, Object.assign({}, opts, {
        headers: Object.assign({}, opts.headers || {}, {
          Authorization: 'Bearer ' + ScriptApp.getOAuthToken()
        }),
        muteHttpExceptions: true
      }));
    } catch (e) {
      // 使う許しが無い・1日に使える回数を超えた、は、待っても直らない
      if (/permission|権限|one day|1 ?日/i.test(e.message)) throw e;
      // 答えのコードも届かない（時間切れ・つながらない）。5xx と同じ、一時的な不調
      const lost = new Error('Google Sheets API へつながりませんでした（一時的な不調です）。少し待ってから、もう一度お試しください。'
        + `\n\n元のメッセージ: ${e.message}`);
      lost.isBusy = true;
      throw lost;
    }
    const elapsedMs = Date.now() - startedAt;
    SHEETS_FETCH_COUNT_++;
    SHEETS_FETCH_MS_ += elapsedMs;
    if (SHEETS_FETCH_LOG_.length < SHEETS_FETCH_LOG_MAX_) {
      SHEETS_FETCH_LOG_.push(sheetsFetchLabel_(url, opts) + ' ' + elapsedMs + 'ms');
    }
    const code = response.getResponseCode();

    if (code >= 200 && code < 300) {
      const text = response.getContentText();
      return text ? JSON.parse(text) : {};
    }

    // 429 と 5xx だけ再試行する。権限不足（401/403）は待っても直らない。
    // 行を足す・消す・動かす命令は、5xx では送り直さない。実は済んでいて、返事だけが失敗のことがある。
    // もう一度送ると、関係のない行まで消えたり、書きこむ場所がずれたりする（429 は、受けつけられていない）
    const retryable = code === 429 || (code >= 500 && !movesRows);
    if (!retryable || attempt === MAX_ATTEMPTS - 1) {
      let message = response.getContentText();
      try {
        const parsed = JSON.parse(message);
        if (parsed && parsed.error && parsed.error.message) message = parsed.error.message;
      } catch (ignore) { /* JSON でなければ本文をそのまま使う */ }
      // 覚えているシートの一覧が古かった（シートが直接消された・名前が変わった）。次は取り直す。
      // 何番めの範囲かを、前に書いてくることがある
      if (/Unable to parse range/.test(message)) sheetsForgetMeta_(url);
      // 「API がオンになっていない」「混み合っている」は、権限の問題と紛らわしいので言い換える
      const failure = new Error(describeApiDisabledError_('Google Sheets API', code, message));
      failure.isBusy = code === 429 || code >= 500; // 待てば直る見こみ
      throw failure;
    }
    Utilities.sleep(sheetsRetryWaitMs_(code, response, attempt));
  }
  throw new Error('Sheets API: 再試行の上限に達しました');
}

/**
 * `spreadsheets.batchUpdate` を呼びます。
 * @param {string} spreadsheetId
 * @param {Object[]} requests
 * @returns {Object}
 */
function sheetsBatchUpdate_(spreadsheetId, requests) {
  if (SHEETS_LOOKS_ && SHEETS_LOOKS_.id === spreadsheetId && requests.every(sheetsIsLook_)) {
    SHEETS_LOOKS_.requests.push.apply(SHEETS_LOOKS_.requests, requests);
    return { replies: requests.map(() => ({})) };
  }
  const movesRows = requests.some(item => item.insertDimension || item.deleteDimension || item.moveDimension);
  return sheetsFetch_(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ requests: requests })
  }, movesRows);
}

/** ためている見た目の命令。{ id: スプレッドシートの ID, requests: Object[] }。ためていなければ null。 */
let SHEETS_LOOKS_ = null;

/** 中身も名前も変えない、見た目だけの命令か（マスの書式・列の幅・見出しの固定）。 */
function sheetsIsLook_(request) {
  return !!(request.repeatCell || request.updateDimensionProperties
    || (request.updateSheetProperties
      && request.updateSheetProperties.fields === 'gridProperties.frozenRowCount'));
}

/**
 * fn の中で付けた見た目を、**1回の通信に**まとめて送ります。
 *
 * 書式は、付ける所ごとに1回の通信になる。シート4枚の見出しをそろえるだけで22回になり、
 * その日はじめての保存が、そのぶん待たされていた。
 * ためるのは見た目だけで、中身を書く命令や、返事が要る命令は、いままでどおりその場で送る。
 * @param {string} spreadsheetId
 * @param {function(): *} fn
 * @returns {*} fn の返り値
 */
function sheetsLooksTogether_(spreadsheetId, fn) {
  if (SHEETS_LOOKS_) return fn();
  const looks = { id: spreadsheetId, requests: [] };
  SHEETS_LOOKS_ = looks;
  let result;
  try {
    result = fn();
  } finally {
    SHEETS_LOOKS_ = null;
  }
  if (looks.requests.length > 0) sheetsBatchUpdate_(spreadsheetId, looks.requests);
  return result;
}

// ============================================================
// ===== A1 記法・座標 =====
// ============================================================

/**
 * A1 記法で使えるようにシート名を引用符で囲みます。
 * 名前に `'` を含む場合は `''` にエスケープします。
 * @param {string} title
 * @returns {string}
 */
function sheetsQuoteTitle_(title) {
  return "'" + String(title).replace(/'/g, "''") + "'";
}

/**
 * 列番号（1始まり）を A1 記法の列名にします。27 → 'AA'
 * @param {number} column
 * @returns {string}
 */
function sheetsColumnLetter_(column) {
  let letter = '';
  let n = column;
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letter = String.fromCharCode(65 + remainder) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

/**
 * A1 記法（`A1` / `A1:E1` / `A:A`）を 1 始まりの矩形に直します。
 * 行や列が省略されている場合は null を入れ、呼び出し側でシートの大きさに合わせます。
 * @param {string} a1
 * @returns {{row: number, column: number, numRows: (number|null), numColumns: (number|null)}}
 */
function sheetsParseA1_(a1) {
  const text = String(a1).replace(/^.*!/, '').trim();
  const parts = text.split(':');
  const parse = (token) => {
    const m = /^\$?([A-Za-z]*)\$?(\d*)$/.exec(token.trim());
    if (!m) throw new Error(`A1 記法として読めません: ${a1}`);
    const letters = m[1].toUpperCase();
    let column = 0;
    for (let i = 0; i < letters.length; i++) column = column * 26 + (letters.charCodeAt(i) - 64);
    return { column: column || null, row: m[2] ? parseInt(m[2], 10) : null };
  };

  const start = parse(parts[0]);
  const end = parts.length > 1 ? parse(parts[1]) : start;
  const row = start.row || 1;
  const column = start.column || 1;
  return {
    row: row,
    column: column,
    numRows: end.row ? (end.row - row + 1) : null,
    numColumns: end.column ? (end.column - column + 1) : null
  };
}

/**
 * `values.append` の応答が返す `updatedRange`（例: `'ログ'!A123:C123`）から、
 * 実際に書かれた行番号を取り出します。読めなければ 0 を返します。
 * @param {string} updatedRange
 * @returns {number} 1始まりの行番号。不明なら 0
 */
function sheetsAppendedRowNumber_(updatedRange) {
  if (!updatedRange) return 0;
  try {
    return sheetsParseA1_(updatedRange).row || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 追記した行の日付セルに表示形式を付けます。
 *
 * REST は数値を書くだけなので、付けないと日時が「46253.5」のような数値で表示されます。
 * どの列が日付かを調べる `dateColumns()` はシートの書式を取りに行くため、
 * **既に読み込んである時だけ**参照します。追記のために読み取りを増やしては本末転倒なので、
 * 分からないときは付ける側に倒します（同じ書式を上書きするだけで害はありません）。
 *
 * @param {Object} sheet Sheet 相当のオブジェクト
 * @param {Object} api シート内部API（`sheetsMakeSheet_` が返す第2の顔）
 * @param {number} rowNumber 1始まりの行番号
 * @param {number} numRows 追記した行数
 * @param {Object<number, string>} offsets 0始まりの列オフセット → 表示形式
 * @param {number[]} [declaredDateColumns] 既に日付の表示形式が付いている列（1始まり）
 */
function sheetsApplyAppendedDateFormats_(sheet, api, rowNumber, numRows, offsets, declaredDateColumns) {
  const targets = Object.keys(offsets || {});
  if (targets.length === 0) return;

  const known = (api.peekDateColumns && api.peekDateColumns()) || {};
  (declaredDateColumns || []).forEach(column => { known[Number(column)] = true; });
  const requests = targets
    .filter(offset => !known[Number(offset) + 1])
    .map(offset => ({
      repeatCell: {
        range: {
          sheetId: sheet.getSheetId(),
          startRowIndex: rowNumber - 1, endRowIndex: rowNumber - 1 + Math.max(1, numRows),
          startColumnIndex: Number(offset), endColumnIndex: Number(offset) + 1
        },
        cell: {
          userEnteredFormat: {
            numberFormat: {
              type: offsets[offset].indexOf('H') >= 0 ? 'DATE_TIME' : 'DATE',
              pattern: offsets[offset]
            }
          }
        },
        fields: 'userEnteredFormat.numberFormat'
      }
    }));
  if (requests.length === 0) return;

  sheetsBatchUpdate_(api.spreadsheetId, requests);
  // どの列を Date に戻すかが変わったので、判定をやり直させる
  api.invalidateDateColumns();
}

// ============================================================
// ===== 日付（シリアル値 ⇄ Date） =====
// ============================================================

/** 1970-01-01 のシリアル値。Sheets の基準日は 1899-12-30。 */
const SHEETS_EPOCH_SERIAL_ = 25569;

/**
 * 10000-01-01 のシリアル値。日付の列でも、これより大きい数は日付として読みません。
 * 「20261224」と数字だけで打たれたマスは57373年の日付になり、その1マスのせいで、
 * どの週も「日付形式が不正です」と開けなくなっていました。
 */
const SHEETS_DATE_LIMIT_ = 2958466;

/**
 * 指定のタイムゾーンでの UTC オフセット（ミリ秒）を返します。
 * @param {Date} date
 * @param {string} timeZone
 * @returns {number}
 */
function sheetsTimeZoneOffset_(date, timeZone) {
  const z = Utilities.formatDate(date, timeZone, 'Z'); // 例: '+0900'
  const sign = z.charAt(0) === '-' ? -1 : 1;
  const hours = parseInt(z.substr(1, 2), 10);
  const minutes = parseInt(z.substr(3, 2), 10);
  return sign * ((hours * 60 + minutes) * 60 * 1000);
}

/**
 * Sheets のシリアル値を Date に戻します。
 *
 * - 時刻の無い日付（整数）は、**どの時間帯のスプレッドシートでも、その日の0時**です。
 *   シートに「2026/12/24」と見えているものを、別の日として読まないためです。
 * - 時刻のあるもの（ログの日時など）は「スプレッドシートの時間帯での壁時計」なので、
 *   その時間帯で同じ日時に見える瞬間を作ります。
 * @param {number} serial
 * @param {string} timeZone
 * @returns {Date}
 */
function sheetsSerialToDate_(serial, timeZone) {
  const wallClockMs = Math.round((serial - SHEETS_EPOCH_SERIAL_) * 86400000);
  if (Number.isInteger(serial)) {
    const day = new Date(wallClockMs);
    return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  }
  const offset = sheetsTimeZoneOffset_(new Date(wallClockMs), timeZone);
  let result = new Date(wallClockMs - offset);
  // 夏時間の境界をまたいだときのために一度だけ測り直す（Asia/Tokyo では起きない）
  const corrected = sheetsTimeZoneOffset_(result, timeZone);
  if (corrected !== offset) result = new Date(wallClockMs - corrected);
  return result;
}

/**
 * Date を Sheets のシリアル値にします。
 * 数値として書き込むので、表示形式さえ日付なら日付として表示されます。
 * 文字列で書くとスプレッドシートのロケール解釈に左右されるため、この方式を採ります。
 *
 * ちょうど0時の Date は「時刻の無い日付」とみなし、時間帯をあてはめずに整数にします。
 * API で時間帯を指定せずに作ったスプレッドシートは世界標準時 (Etc/GMT) なので、あてはめると
 * 日本の12月24日0時が「12月23日15時」になり、シートには1日前の日付が見えていました。
 * アプリの画面では正しく出るため気づきにくく、シートを直接なおす人やAIが、となりの日を直す原因になります。
 * @param {Date} date
 * @param {string} timeZone
 * @returns {number}
 */
function sheetsDateToSerial_(date, timeZone) {
  if (date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0 && date.getMilliseconds() === 0) {
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000 + SHEETS_EPOCH_SERIAL_;
  }
  const offset = sheetsTimeZoneOffset_(date, timeZone);
  return (date.getTime() + offset) / 86400000 + SHEETS_EPOCH_SERIAL_;
}

// ============================================================
// ===== 色 =====
// ============================================================

/** 名前付きの色。アプリ内で使っているものだけ。 */
const SHEETS_NAMED_COLORS_ = {
  white: '#ffffff',
  black: '#000000',
  red: '#ff0000'
};

/**
 * `#rrggbb` や `white` を Sheets API の Color にします。
 * @param {string} color
 * @returns {{red: number, green: number, blue: number}}
 */
function sheetsParseColor_(color) {
  let hex = String(color || '').trim().toLowerCase();
  if (SHEETS_NAMED_COLORS_[hex]) hex = SHEETS_NAMED_COLORS_[hex];
  hex = hex.replace('#', '');
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  if (!/^[0-9a-f]{6}$/.test(hex)) return { red: 0, green: 0, blue: 0 };
  return {
    red: parseInt(hex.substr(0, 2), 16) / 255,
    green: parseInt(hex.substr(2, 2), 16) / 255,
    blue: parseInt(hex.substr(4, 2), 16) / 255
  };
}

// ============================================================
// ===== PDF 書き出し =====
// ============================================================

function sheetsOpenById_(spreadsheetId) {
  const id = String(spreadsheetId);
  // metaFromCache … シート構成を持ち越しキャッシュから読んだか（古い可能性があるか）
  if (!SHEETS_CACHE_[id]) SHEETS_CACHE_[id] = { meta: null, metaFromCache: false, grids: {} };
  const state = SHEETS_CACHE_[id];

  /** シート構成をサーバから取り直します。 */
  function loadMeta() {
    const fields = encodeURIComponent(
      'spreadsheetId,properties(title,timeZone),sheets.properties(sheetId,title,index,hidden,gridProperties)');
    state.meta = sheetsFetch_(`${SHEETS_API_BASE}/${encodeURIComponent(id)}?fields=${fields}`);
    state.metaFromCache = false;
    sheetsWriteCachedMeta_(id, state.meta);
    return state.meta;
  }
  function meta() {
    if (state.meta) return state.meta;
    const cached = sheetsReadCachedMeta_(id);
    if (cached) {
      state.meta = cached;
      state.metaFromCache = true;
      return state.meta;
    }
    return loadMeta();
  }
  function timeZone() {
    return (meta().properties && meta().properties.timeZone) || Session.getScriptTimeZone() || 'Asia/Tokyo';
  }
  /** 構成が変わったので、次に触ったときに取り直させます。 */
  function invalidateMeta() {
    state.meta = null;
    state.metaFromCache = false;
    sheetsDropCachedMeta_(id);
  }
  /**
   * 持ち越したシート構成が古いせいで「見つからない」と誤判定していないか確かめます。
   *
   * アプリの外（スプレッドシートを直接開いて）シートを足したり名前を変えたりすると、
   * 持ち越した構成は古くなります。**「無い」と答える前に一度だけ取り直す**ことで、
   * 古いまま「シートが見つかりません」と言い切ってしまうのを防ぎます。
   * @returns {boolean} 取り直したなら true
   */
  function refreshIfStale() {
    if (!state.metaFromCache) return false;
    sheetsDropCachedMeta_(id);
    loadMeta();
    return true;
  }

  const spreadsheet = {
    /** @returns {string} */
    getId: function () { return id; },
    /** @returns {string} */
    getName: function () { return (meta().properties && meta().properties.title) || ''; },
    /** @returns {string} */
    getUrl: function () { return `https://docs.google.com/spreadsheets/d/${id}/edit`; },
    /** @returns {string} スプレッドシートのタイムゾーン */
    getSpreadsheetTimeZone: function () { return timeZone(); },

    /** シート構成を次に触ったときに取り直させます（構成を変えた後始末）。 */
    refresh_: function () { invalidateMeta(); },

    /**
     * @param {string} name
     * @returns {Object|null} Sheet 相当のオブジェクト
     */
    getSheetByName: function (name) {
      const pick = () => (meta().sheets || []).filter(s => s.properties.title === name)[0];
      let found = pick();
      // 見つからないときだけ、持ち越した構成が古い可能性を潰してから答える
      if (!found && refreshIfStale()) found = pick();
      return found ? sheetsMakeSheet_(spreadsheet, state, found.properties, invalidateMeta) : null;
    },

    /**
     * いま分かっているシート構成の中から、名前でシートを探します。**無くても取り直しません。**
     *
     * `getSheetByName` は、見つからないと構成を取り直してから「無い」と答えます。控えのシートの
     * ように「無いこともある」ものを尋ねるたびに取り直すと、そのぶん往復が増えるので、
     * あれば使う・無ければ使わない、で足りるところではこちらを使います。
     * @param {string} name
     * @returns {Object|null} Sheet 相当のオブジェクト
     */
    peekSheet_: function (name) {
      const found = (meta().sheets || []).filter(s => s.properties.title === name)[0];
      return found ? sheetsMakeSheet_(spreadsheet, state, found.properties, invalidateMeta) : null;
    },

    /**
     * 何枚かのシートを、**1回の通信で**まるごと読みます。
     *
     * 読んだ値はシートごとのキャッシュに入るので、続く `getRange(...).getValues()` や
     * `getLastRow()` は通信なしで済みます（`options.render` を指定したときは入れません）。
     * 1枚でも見つからないと、Sheets API は全体をエラーにします。呼び出し側で受け止めること。
     * @param {string[]} names シート名
     * @param {Object} [options] `options.render` に 'FORMATTED_VALUE'（見えている文字）か
     *   'FORMULA'（数式）を渡せます。省略時は中身の値（日付はシリアル値）
     * @returns {Array[][]} names と同じ順の二次元配列（末尾の空の行・列は詰められたまま）
     */
    readSheets_: function (names, options) {
      const render = (options && options.render) || '';
      const ranges = names.map(name => 'ranges=' + encodeURIComponent(sheetsQuoteTitle_(name))).join('&');
      const query = render
        ? 'valueRenderOption=' + render
        : 'valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER';
      const result = sheetsFetch_(
        `${SHEETS_API_BASE}/${encodeURIComponent(id)}/values:batchGet?${ranges}&${query}`);
      return names.map((name, index) => {
        const values = (((result.valueRanges || [])[index]) || {}).values || [];
        if (!render) {
          const grid = state.grids[name] || (state.grids[name] = {});
          grid.values = values;
          delete grid.dirty;
          delete grid.windows;
        }
        return values;
      });
    },

    /**
     * 何枚かのシートの、決まった場所だけを、**1回の通信で**読んでおきます。
     *
     * 続く `getRange(...)` の読み取りと、`reuse` を付けた `getValuesToEnd` は、ここで読んだ
     * ものから切り出されるので、通信になりません（そのシートに何か書くと、忘れます）。
     * 1枚でも見つからないと、Sheets API は全体をエラーにします。在るシートだけを渡すこと。
     * @param {Array<{sheetName: string, row: number, column: number, numRows: (number|undefined),
     *   numColumns: number}>} specs `numRows` を省くと、データのある所まで
     * @param {Object} [options] `options.formatted` で、画面に見えている文字
     */
    prefetchRanges_: function (specs, options) {
      if (specs.length === 0) return;
      const formatted = !!(options && options.formatted);
      const ranges = specs.map(spec => {
        const from = sheetsColumnLetter_(spec.column) + spec.row;
        const to = sheetsColumnLetter_(spec.column + spec.numColumns - 1)
          + (spec.numRows ? spec.row + spec.numRows - 1 : '');
        return 'ranges=' + encodeURIComponent(`${sheetsQuoteTitle_(spec.sheetName)}!${from}:${to}`);
      }).join('&');
      const query = formatted
        ? 'valueRenderOption=FORMATTED_VALUE'
        : 'valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER';
      const result = sheetsFetch_(
        `${SHEETS_API_BASE}/${encodeURIComponent(id)}/values:batchGet?${ranges}&${query}`);
      specs.forEach((spec, index) => {
        const lines = (((result.valueRanges || [])[index]) || {}).values || [];
        const grid = state.grids[spec.sheetName] || (state.grids[spec.sheetName] = {});
        if (!grid.windows) grid.windows = [];
        grid.windows.push({
          formatted: formatted,
          row: spec.row, column: spec.column,
          numRows: spec.numRows || lines.length, numColumns: spec.numColumns,
          toEnd: !spec.numRows,
          data: sheetsPlaceValues_(lines, spec.row, spec.column)
        });
      });
    },

    /**
     * 離れた場所を、**1回の通信で**まとめて書きます。文字は打ったとおりに置きます（`RAW`）。
     * 1か所でも書けない場所（無いシート・シートの外）があると、どこも書かれません。
     * @param {Array<{sheetName: string, row: number, column: number, values: Array[]}>} blocks
     */
    writeBlocks_: function (blocks) {
      const list = (blocks || []).filter(block => block && block.values && block.values.length > 0);
      if (list.length === 0) return;
      const zone = timeZone();
      const data = list.map(block => {
        const values = block.values.map(line => line.map(value => {
          if (value instanceof Date) return sheetsDateToSerial_(value, zone);
          return value === undefined || value === null ? '' : value;
        }));
        const width = values.reduce((max, line) => Math.max(max, line.length), 1);
        const from = sheetsColumnLetter_(block.column) + block.row;
        const to = sheetsColumnLetter_(block.column + width - 1) + (block.row + values.length - 1);
        return { range: `${sheetsQuoteTitle_(block.sheetName)}!${from}:${to}`, values: values };
      });
      sheetsFetch_(`${SHEETS_API_BASE}/${encodeURIComponent(id)}/values:batchUpdate`, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ valueInputOption: 'RAW', data: data })
      });

      // 手元の値にも写す。RAW は解釈し直されないので、読み直さなくてもシートの中身と同じになる
      list.forEach((block, index) => {
        const grid = state.grids[block.sheetName];
        if (!grid) return;
        delete grid.display;
        delete grid.windows;
        if (!grid.values) return;
        data[index].values.forEach((line, r) => {
          const target = block.row - 1 + r;
          while (grid.values.length <= target) grid.values.push([]);
          const own = grid.values[target];
          line.forEach((value, c) => {
            while (own.length < block.column - 1 + c) own.push('');
            own[block.column - 1 + c] = value;
          });
        });
      });
    },

    /**
     * まるごと読んであるシートの値を、通信なしで返します。
     * 読んでいない・読んだあとに書いた（読み直しが要る）ときは null。
     * @param {string} name シート名
     * @returns {?Array[]}
     */
    peekValues_: function (name) {
      const grid = state.grids[name];
      return grid && grid.values && !grid.dirty ? grid.values : null;
    },

    /**
     * 返事に入っていたシートの情報から、Sheet 相当のオブジェクトを作ります（通信しません）。
     * @param {Object} properties Sheets API の SheetProperties
     */
    adoptSheet_: function (properties) {
      invalidateMeta();
      return sheetsMakeSheet_(spreadsheet, state, properties, invalidateMeta);
    },

    /** @returns {Object[]} 並び順どおりの Sheet 相当のオブジェクト */
    getSheets: function () {
      return (meta().sheets || [])
        .slice()
        .sort((a, b) => (a.properties.index || 0) - (b.properties.index || 0))
        .map(s => sheetsMakeSheet_(spreadsheet, state, s.properties, invalidateMeta));
    },

    /**
     * シートを追加します。
     * @param {string} [name] 省略時は Sheets 側の既定名
     * @param {number} [index] 0 始まりの挿入位置
     * @param {Object} [options] { hidden: 隠して作るか, rowCount, columnCount: 大きさ（既定は 1000×26） }
     * @returns {Object} Sheet 相当のオブジェクト
     */
    insertSheet: function (name, index, options) {
      const properties = {};
      if (name) properties.title = name;
      if (typeof index === 'number') properties.index = index;
      if (options && options.hidden) properties.hidden = true;
      if (options && options.rowCount && options.columnCount) {
        properties.gridProperties = { rowCount: options.rowCount, columnCount: options.columnCount };
      }
      const result = sheetsBatchUpdate_(id, [{ addSheet: { properties: properties } }]);
      return spreadsheet.adoptSheet_(result.replies[0].addSheet.properties);
    },

    /**
     * よそから写してきたシート（`copyTo` の返り値）の名前と、隠すかどうかを決めて、
     * 要らないシートを消します。**何枚でも1回の通信です。** 1つでも断られると、どれも行われません。
     *
     * いったん全部を仮の名前にしてから、決めた名前にします。写したシートには自動で
     * 「〇〇 のコピー」のような名前が付くので、もとからその名前のシートがあると、ぶつかるためです。
     * @param {Array<{sheet: Object, name: string, hidden: boolean}>} list
     * @param {Object[]} unneeded 消すシート
     */
    settleCopies_: function (list, unneeded) {
      const rename = (sheet, properties, fields) => ({
        updateSheetProperties: {
          properties: Object.assign({ sheetId: sheet.getSheetId() }, properties), fields: fields
        }
      });
      const all = unneeded.concat(list.map(item => item.sheet));
      sheetsBatchUpdate_(id, all.map((sheet, index) => rename(sheet, { title: '__copy_' + index }, 'title'))
        .concat(
          list.map(item => rename(item.sheet, { title: item.name, hidden: !!item.hidden }, 'title,hidden')),
          unneeded.map(sheet => ({ deleteSheet: { sheetId: sheet.getSheetId() } }))));
      all.forEach(sheet => { delete state.grids[sheet.getName()]; });
      invalidateMeta();
    },

    /**
     * シートを削除します。
     * @param {Object} sheet Sheet 相当のオブジェクト
     */
    deleteSheet: function (sheet) {
      sheetsBatchUpdate_(id, [{ deleteSheet: { sheetId: sheet.getSheetId() } }]);
      delete state.grids[sheet.getName()];
      invalidateMeta();
    }
  };
  return spreadsheet;
}

/**
 * スプレッドシートを新規作成します（`SpreadsheetApp.create()` の置き換え）。
 *
 * 時間帯は必ず渡します。渡さないと世界標準時になり、ログの日時などが9時間前に見えます。
 * シートを写す先にするときは、**もとのスプレッドシートと同じ時間帯**にします。日時の値は
 * 時間帯の無い数で写るので、ちがう時間帯で読むと、別の日時になります。
 * @param {string} title
 * @param {string} [timeZone] 省略するとアプリの時間帯（日本）
 * @returns {Object} Spreadsheet 相当のオブジェクト
 */
function sheetsCreate_(title, timeZone) {
  // 「GMT-07:00」のような独自の時間帯は、作るときには使えない（"Asia/Tokyo" の形だけ）
  const zone = /\//.test(timeZone || '') ? timeZone : Session.getScriptTimeZone() || 'Asia/Tokyo';
  const created = sheetsFetch_(`${SHEETS_API_BASE}?fields=spreadsheetId`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ properties: { title: String(title), timeZone: zone } })
  });
  return sheetsOpenById_(created.spreadsheetId);
}

// ============================================================
// ===== Sheet =====
// ============================================================

/** 取れた値を、シート全体での座標に置き直します。 */
function sheetsPlaceValues_(values, row, column) {
  const placed = [];
  (values || []).forEach((line, offset) => {
    const target = [];
    line.forEach((value, index) => { target[column - 1 + index] = value; });
    placed[row - 1 + offset] = target;
  });
  return placed;
}

/**
 * Sheet 相当のオブジェクトを作ります。
 * @param {Object} spreadsheet 親の Spreadsheet 相当オブジェクト
 * @param {Object} state キャッシュ
 * @param {Object} properties Sheets API の SheetProperties
 * @param {function()} invalidateMeta 構成変更を親に知らせる
 * @returns {Object}
 */
function sheetsMakeSheet_(spreadsheet, state, properties, invalidateMeta) {
  const spreadsheetId = spreadsheet.getId();
  let props = properties;

  /** このシートのキャッシュ（値・表示文字列・日付列）。 */
  function grid() {
    if (!state.grids[props.title]) state.grids[props.title] = {};
    return state.grids[props.title];
  }

  /** シート全体を読み直します。 */
  function loadValues() {
    const range = encodeURIComponent(sheetsQuoteTitle_(props.title));
    const result = sheetsFetch_(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${range}` +
      '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');
    const g = grid();
    g.values = result.values || [];
    delete g.dirty;
    return g.values;
  }

  /**
   * 値のキャッシュ。書き込み後も読み直しません。
   * 行数・列数を数えるだけの用途（`getLastRow()` など）と、書き込みの反映先に使います。
   */
  function valuesCached() {
    const g = grid();
    return g.values || loadValues();
  }

  /**
   * セルの中身を読むためのキャッシュ。
   *
   * 書き込み後に一度だけシートを読み直すのが肝心です。スプレッドシートは
   * 書き込んだ値を解釈し直すため（"1/3" は日付に、"007" は 7 になる）、
   * 送った値をそのまま返すと、クライアントの持つ内容と実データが恒久的にずれ、
   * 保存のたびに「競合」と誤判定されます（tests/regression-fixes.test.mjs）。
   */
  function values() {
    const g = grid();
    if (!g.values) return loadValues();
    if (g.dirty) return loadValues();
    return g.values;
  }

  /**
   * 範囲だけを読みます。
   *
   * シート全体を読み込み済みならそこから切り出し、まだならその範囲だけを取りに行きます。
   * 週案は年間1枚のシートに全部入っているため、1週を出すのに全体を取ると、
   * 実データの100倍以上を運ぶことになります（1週の正味は約1.6KB）。
   *
   * 返す配列は**シート全体と同じ座標**に値を置きます。こうしておくと、
   * 切り出し側（`sheetsMakeRange_` の `slice`）が全体キャッシュのときと同じコードで済みます。
   *
   * @param {number} row 1始まり
   * @param {number} column 1始まり
   * @param {number} numRows
   * @param {number} numColumns
   * @param {boolean} formatted 画面に見えている文字列で欲しいか
   * @returns {Array[]} シート全体と同じ座標の疎な二次元配列
   */
  /**
   * 範囲だけを読んだものを覚えておく入れ物。
   * **広く読んだものから狭い範囲を切り出せる**ようにしてあります。
   * 先にまとめて読んでおけば（`prefetchRanges`）、続く読み取りは通信なしで済みます。
   * @returns {Array<{formatted: boolean, row: number, column: number,
   *   numRows: number, numColumns: number, data: Array[]}>}
   */
  function windows_() {
    const g = grid();
    if (!g.windows) g.windows = [];
    return g.windows;
  }

  /** シートをまるごと読んであれば、その中身。書いたあとは読み直しが要るので（dirty）、使わない。 */
  function whole_(formatted) {
    const g = grid();
    return formatted ? g.display : (g.dirty ? null : g.values);
  }

  /** 要求された矩形を丸ごと含んでいる読み取り済みの範囲を探します。 */
  function findWindow_(row, column, numRows, numColumns, formatted) {
    return windows_().filter(w => w.formatted === formatted
      && w.row <= row && w.row + w.numRows >= row + numRows
      && w.column <= column && w.column + w.numColumns >= column + numColumns)[0] || null;
  }

  /**
   * A1 記法（シート名つき）を組み立てます。`numRows` が null なら末尾を開けます。
   * `numColumns` が Infinity なら、行をまるごと（「1:1」の形。右端までで、幅は言わない）。
   */
  function rangeA1_(row, column, numRows, numColumns) {
    if (numColumns === Infinity) return `${sheetsQuoteTitle_(props.title)}!${row}:${row + numRows - 1}`;
    const from = `${sheetsColumnLetter_(column)}${row}`;
    const to = sheetsColumnLetter_(column + numColumns - 1) + (numRows === null ? '' : (row + numRows - 1));
    return `${sheetsQuoteTitle_(props.title)}!${from}:${to}`;
  }

  /** 読み取りのクエリ文字列。 */
  function readQuery_(formatted) {
    return formatted
      ? 'valueRenderOption=FORMATTED_VALUE'
      : 'valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER';
  }

  /**
   * 複数の範囲を**1回の通信**でまとめて読み、範囲キャッシュへ入れます。
   *
   * GAS の待ち時間はほぼ往復の回数で決まるので、先に分かっている範囲は
   * まとめて取ってしまうのが効きます。読み終えたぶんは、続く
   * `getRange(...).getValues()` が通信なしで切り出せます。
   *
   * @param {Array<{row: number, column: number, numRows: number, numColumns: number}>} specs
   *   `numColumns` を Infinity にすると、右端まで（列の数を知らなくてよい）
   * @param {boolean} [formatted] 画面に見えている文字列で欲しいか
   */
  function prefetchRanges_(specs, formatted) {
    const wanted = (specs || []).filter(spec => spec && spec.numRows > 0 && spec.numColumns > 0
      && !findWindow_(spec.row, spec.column, spec.numRows, spec.numColumns, !!formatted));
    if (wanted.length === 0 || whole_(!!formatted)) return;
    if (wanted.length === 1) {
      window_(wanted[0].row, wanted[0].column, wanted[0].numRows, wanted[0].numColumns, !!formatted);
      return;
    }
    const ranges = wanted
      .map(spec => 'ranges=' + encodeURIComponent(rangeA1_(spec.row, spec.column, spec.numRows, spec.numColumns)))
      .join('&');
    const result = sheetsFetch_(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchGet` +
      `?${ranges}&${readQuery_(!!formatted)}`);
    (result.valueRanges || []).forEach((valueRange, index) => {
      const spec = wanted[index];
      if (!spec) return;
      windows_().push({
        formatted: !!formatted,
        row: spec.row, column: spec.column,
        numRows: spec.numRows, numColumns: spec.numColumns,
        data: sheetsPlaceValues_(valueRange.values, spec.row, spec.column)
      });
    });
  }

  /**
   * 範囲だけを読みます。
   *
   * シート全体を読み込み済みならそこから切り出し、まだならその範囲だけを取りに行きます。
   * 週案は年間1枚のシートに全部入っているため、1週を出すのに全体を取ると、
   * 実データの100倍以上を運ぶことになります（1週の正味は約1.6KB）。
   *
   * 返す配列は**シート全体と同じ座標**に値を置きます。こうしておくと、
   * 切り出し側（`sheetsMakeRange_` の `slice`）が全体キャッシュのときと同じコードで済みます。
   *
   * @param {number} row 1始まり
   * @param {number} column 1始まり
   * @param {number} numRows
   * @param {number} numColumns
   * @param {boolean} formatted 画面に見えている文字列で欲しいか
   * @returns {Array[]} シート全体と同じ座標の疎な二次元配列
   */
  function window_(row, column, numRows, numColumns, formatted) {
    const whole = whole_(formatted); // 全体を持っているなら、それが最も安い
    if (whole) return whole;

    const found = findWindow_(row, column, numRows, numColumns, formatted);
    if (found) return found.data;

    const result = sheetsFetch_(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/` +
      `${encodeURIComponent(rangeA1_(row, column, numRows, numColumns))}?${readQuery_(formatted)}`);
    const placed = sheetsPlaceValues_(result.values, row, column);
    windows_().push({ formatted, row, column, numRows, numColumns, data: placed });
    return placed;
  }

  /** 書き込んだので、範囲だけ読んで持っていた分は捨てる。 */
  function dropWindows() {
    delete grid().windows;
  }

  /**
   * 末尾を開けた範囲（`A2:C`）を読み、範囲キャッシュへ入れます。
   *
   * `getMaxRows()` は**シートの宣言上の行数**で、追記で伸びた分がすぐには
   * 反映されません。「データのある行を全部」読みたいときにこれを当てにすると、
   * 直前に足した行を取りこぼします（実際、スキーマ版が読めなくなりました）。
   * 末尾を開けて要求すれば、Sheets 側がデータのある行だけを返してくれます。
   *
   * @param {number} startRow 1始まり
   * @param {number} column 1始まり
   * @param {number} numColumns
   * @param {boolean} formatted 画面に見えている文字列で欲しいか
   * @param {boolean} reuse この実行の中で、末尾まで読んだものがあれば、それで足りるか
   * @returns {number} 返ってきた行数（0 ならデータなし）
   */
  function windowToEnd_(startRow, column, numColumns, formatted, reuse) {
    const g = grid();
    const whole = formatted ? g.display : (g.dirty ? null : g.values);
    if (whole) return Math.max(0, whole.length - startRow + 1);
    const known = reuse && windows_().filter(w => w.toEnd && w.formatted === formatted && w.row <= startRow
      && w.column <= column && w.column + w.numColumns >= column + numColumns)[0];
    if (known) return Math.max(0, known.row + known.numRows - startRow);

    const result = sheetsFetch_(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/` +
      `${encodeURIComponent(rangeA1_(startRow, column, null, numColumns))}?${readQuery_(formatted)}`);

    const lines = result.values || [];
    // 前に末尾まで読んだものは、古い。残しておくと、あとの読み取りがそちらから切り出される
    grid().windows = windows_().filter(w => !w.toEnd);
    if (lines.length === 0) return 0;

    // 続く getRange(...).getValues() がこのキャッシュに当たるようにする
    windows_().push({
      formatted: formatted,
      row: startRow, column: column,
      numRows: lines.length, numColumns: numColumns,
      toEnd: true,
      data: sheetsPlaceValues_(lines, startRow, column)
    });
    return lines.length;
  }

  /** 表示文字列のキャッシュ。`getDisplayValues()` でしか使わないので遅延取得。 */
  function displayValues() {
    const g = grid();
    if (!g.display) {
      const range = encodeURIComponent(sheetsQuoteTitle_(props.title));
      const result = sheetsFetch_(
        `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${range}` +
        '?valueRenderOption=FORMATTED_VALUE');
      g.display = result.values || [];
    }
    return g.display;
  }

  /**
   * 日付として表示されている列（1始まり）の集合。
   * REST はシリアル値しか返さないため、どの列を Date に戻すかをここで決めます。
   * 表示形式は列ごとにそろっている前提で、先頭 200 行を1回だけ調べます。
   */
  function dateColumns() {
    const g = grid();
    if (!g.dateColumns) {
      const set = {};
      let failure = '';
      try {
        const range = encodeURIComponent(sheetsQuoteTitle_(props.title) + '!1:200');
        const fields = encodeURIComponent(
          'sheets(data(rowData(values(effectiveFormat(numberFormat(type))))))');
        const result = sheetsFetch_(
          `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}` +
          `?ranges=${range}&includeGridData=true&fields=${fields}`);
        const rowData = (((result.sheets || [])[0] || {}).data || [])[0];
        ((rowData && rowData.rowData) || []).forEach(row => {
          (row.values || []).forEach((cell, index) => {
            const type = cell && cell.effectiveFormat && cell.effectiveFormat.numberFormat
              && cell.effectiveFormat.numberFormat.type;
            if (type === 'DATE' || type === 'DATE_TIME') set[index + 1] = true;
          });
        });
      } catch (e) {
        // 表示形式が取れなくても、日付以外の読み書きは動かしたい
        failure = e.message;
      }
      // ログ出力より先に覚えさせる。logInfo はログシートへの追記を通じて
      // ここへ戻ってくるので、未確定のままログを出すと無限に再入する。
      g.dateColumns = set;
      if (failure) {
        logInfo(`表示形式の取得に失敗したため日付列の判定を省略します: ${props.title} (${failure})`);
      }
    }
    return g.dateColumns;
  }

  /** 値を書き換えたので、読み直しに備えて表示文字列だけ捨てる。 */
  function invalidateDisplay() {
    delete grid().display;
    dropWindows();
  }
  /** 数式を書いた等、キャッシュでは追随できないときに全部捨てる。 */
  function invalidateValues() {
    delete grid().values;
    delete grid().display;
    dropWindows();
  }

  /** 表示形式を変えたので、日付列の判定をやり直させる。 */
  function invalidateDateColumns() {
    delete grid().dateColumns;
  }

  /**
   * 行・列を足し引きしたぶん、覚えているシートの大きさを直します。
   * @param {string} key 'rowCount' か 'columnCount'
   * @param {number} delta
   */
  function growGrid_(key, delta) {
    const gridProperties = Object.assign({}, props.gridProperties || {});
    gridProperties[key] = Math.max(0, (gridProperties[key] || 0) + delta);
    props = Object.assign({}, props, { gridProperties: gridProperties });
  }

  const sheet = {
    /** @returns {string} */
    getName: function () { return props.title; },
    /** @returns {number} */
    getSheetId: function () { return props.sheetId; },
    /** @returns {Object} 親の Spreadsheet 相当オブジェクト */
    getParent: function () { return spreadsheet; },
    /** @returns {number} シートの行数（データの最終行ではない） */
    getMaxRows: function () { return (props.gridProperties && props.gridProperties.rowCount) || 0; },
    /** @returns {number} シートの列数（データの最終列ではない） */
    getMaxColumns: function () { return (props.gridProperties && props.gridProperties.columnCount) || 0; },
    /** @returns {boolean} */
    isSheetHidden: function () { return !!props.hidden; },

    // 行数・列数は書き込み後もキャッシュから数えられる（解釈し直しで行は増減しない）。
    // ログ追記のように「最終行を見て1行足す」処理が読み直しを繰り返さないようにするため。

    /** @returns {number} データのある最終行。空なら 0 */
    getLastRow: function () { return valuesCached().length; },

    /** @returns {number} データのある最終列。空なら 0 */
    getLastColumn: function () {
      return valuesCached().reduce((max, row) => Math.max(max, row.length), 0);
    },

    /**
     * `getRange(a1)` / `getRange(row, column)` /
     * `getRange(row, column, numRows)` / `getRange(row, column, numRows, numColumns)`
     * @returns {Object} Range 相当のオブジェクト
     */
    getRange: function (a, b, c, d) {
      if (typeof a === 'string') {
        const parsed = sheetsParseA1_(a);
        return sheetsMakeRange_(sheet, api, parsed.row, parsed.column,
          parsed.numRows || Math.max(1, sheet.getLastRow() - parsed.row + 1),
          parsed.numColumns || Math.max(1, sheet.getLastColumn() - parsed.column + 1));
      }
      return sheetsMakeRange_(sheet, api, a, b, c === undefined ? 1 : c, d === undefined ? 1 : d);
    },

    /** @returns {Object} データのある範囲。空なら A1 の1セル */
    getDataRange: function () {
      return sheetsMakeRange_(sheet, api, 1, 1,
        Math.max(1, sheet.getLastRow()), Math.max(1, sheet.getLastColumn()));
    },

    /**
     * 最終行の次に1行足します。
     *
     * `getLastRow()` を使うと、書き足すだけなのにシート全体を読むことになります。
     * 監査ログのように増え続けるシートでは、これが追記のたびに重くなり、
     * やがて UrlFetch の応答上限（50MB）に達して追記そのものが失敗します。
     * Sheets の `values.append` は末尾をサーバ側で探すため、読み取りが要りません。
     *
     * @param {Array} row
     */
    /**
     * 末尾を開けて読みます（`A2:C`）。データのある行だけが返るので、
     * シートの行数を知る必要がありません。追記で伸びた分も取りこぼしません。
     * @param {number} startRow 1始まり
     * @param {number} column 1始まり
     * @param {number} numColumns
     * @param {Object} [options] `options.formatted` で表示文字列、
     *   `options.dateColumns` で日付として読む列（1始まり）、
     *   `options.reuse` で、この実行の中でもう読んであれば読み直さない（書いたあとは読み直す）
     * @returns {Array[]} 矩形の二次元配列（データが無ければ空配列）
     */
    /**
     * 複数の範囲を1回の通信でまとめて読みます。
     * 続く `getRange(...).getValues()` は、この読み取りから切り出されます。
     * @param {Array<{row: number, column: number, numRows: number, numColumns: number}>} specs
     * @param {Object} [options] `options.formatted` で表示文字列
     */
    prefetchRanges: function (specs, options) {
      prefetchRanges_(specs, !!(options && options.formatted));
      return sheet;
    },

    /**
     * 1行を、右端まで読みます。見出しの行を読むのに使います。
     *
     * 列の数（`getMaxColumns()`）は、覚えているシート構成（最大5分前）のものです。先生が
     * スプレッドシートに列を足した直後に、その数で読むと、右端の見出しを読み落とします。
     * @param {number} row 1始まり
     * @param {Object} [options] `options.formatted` で表示文字列
     * @returns {Array} 値のある右端の列まで（何も無ければ空配列）
     */
    getWholeRow_: function (row, options) {
      const data = window_(row, 1, 1, Infinity, !!(options && options.formatted));
      return (data[row - 1] || []).slice();
    },

    getValuesToEnd: function (startRow, column, numColumns, options) {
      const formatted = !!(options && options.formatted);
      const rows = windowToEnd_(startRow, column, numColumns, formatted, !!(options && options.reuse));
      if (rows <= 0) return [];
      const range = sheet.getRange(startRow, column, rows, numColumns);
      return formatted ? range.getDisplayValues() : range.getValues(options);
    },

    appendRow: function (row, options) { return sheet.appendRows([row], options); },

    /**
     * 最終行の次に複数行をまとめて足します（1回の通信で書きます）。
     * @param {Array[]} rows
     * @param {Object} [options] `options.knownDateColumns` に「既に日付の表示形式が
     *   付いている列」（1始まり）を渡すと、その列には表示形式を当て直しません。
     *   当て直しは1回ぶんの通信になるため、列構成が決まっているシート
     *   （保全用の内部シートなど）では作成時に付けておき、ここで渡します。
     */
    appendRows: function (rows, options) {
      const lines = (rows || []).filter(Boolean);
      if (lines.length === 0) return sheet;
      const timeZone = spreadsheet.getSpreadsheetTimeZone();
      // Date を書いた列を覚えておく。表示形式は書いたあとに付ける（setValues と同じ理由）。
      const dateColumnOffsets = {};
      const payload = lines.map(line => line.map((v, c) => {
        if (v instanceof Date) {
          dateColumnOffsets[c] = (v.getHours() || v.getMinutes() || v.getSeconds())
            ? 'yyyy/MM/dd HH:mm:ss' : 'yyyy/MM/dd';
          return sheetsDateToSerial_(v, timeZone);
        }
        return v === undefined || v === null ? '' : v;
      }));

      const result = sheetsFetch_(
        `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/` +
        `${encodeURIComponent(sheetsQuoteTitle_(props.title))}:append` +
        `?valueInputOption=${literalInput() ? 'RAW' : 'USER_ENTERED'}&insertDataOption=INSERT_ROWS`, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify({ values: payload })
        });

      // 実際に書かれた行は応答が教えてくれる（'ログ'!A123:C123 の形）。
      const updatedRange = (result && result.updates && result.updates.updatedRange) || '';
      const appendedRow = sheetsAppendedRowNumber_(updatedRange);

      // 追記した行ぶんだけキャッシュを伸ばす。ここで valuesCached() を呼ぶと
      // 全体読みが走ってしまうので、既に読み込んである時だけ手を入れる。
      const g = grid();
      if (g.values && appendedRow) {
        payload.forEach((line, offset) => {
          const index = appendedRow - 1 + offset;
          while (g.values.length <= index) g.values.push([]);
          g.values[index] = line.slice();
        });
        g.dirty = true;
      }
      delete g.display;
      dropWindows();

      // 追記でシートが伸びていることがある。覚えている行数を実態に合わせる。
      if (appendedRow) {
        const reached = appendedRow + payload.length - 1;
        if (reached > sheet.getMaxRows()) {
          growGrid_('rowCount', reached - sheet.getMaxRows());
        }
      }

      if (appendedRow) {
        const declared = (options && options.knownDateColumns) || null;
        sheetsApplyAppendedDateFormats_(
          sheet, api, appendedRow, payload.length, dateColumnOffsets, declared);
      }
      return sheet;
    },

    /**
     * @param {number} position 削除する行（1始まり）
     */
    deleteRow: function (position) { sheet.deleteRows(position, 1); },

    /**
     * @param {number} position 削除を始める行（1始まり）
     * @param {number} howMany 行数
     */
    deleteRows: function (position, howMany) {
      return sheet.changeRows_([{ remove: position - 1, count: howMany }]);
    },

    /**
     * @param {number} beforePosition この行の前に1行入れる（1始まり）
     */
    insertRowBefore: function (beforePosition) {
      return sheet.insertRows_(beforePosition - 1, 1);
    },

    /**
     * @param {number} afterPosition この行の後に入れる（1始まり）
     * @param {number} [howMany]
     */
    insertRowsAfter: function (afterPosition, howMany) {
      return sheet.insertRows_(afterPosition, howMany === undefined ? 1 : howMany);
    },

    /**
     * 行を挿入します（内部用）。
     * @param {number} startIndex 0 始まりの挿入位置
     * @param {number} howMany
     * @param {boolean} [likeBelow] 上ではなく下の行の書式を引きつぐ（見出しのすぐ下へ入れるとき）
     */
    insertRows_: function (startIndex, howMany, likeBelow) {
      return sheet.changeRows_([{ insert: startIndex, count: howMany, likeBelow: likeBelow }]);
    },

    /**
     * 行を入れる・消す・動かすを、まとめて行います（いくつあっても1回の通信）。
     * @param {Object[]} steps 前から順に行う。場所はどれも0始まりで、**その1つ手前まで済ませた
     *   ときの行**で数える。中身は、次のどれか
     *   - { insert: 場所, count: 行数, likeBelow: 上ではなく下の行の書式を引きつぐか }
     *   - { remove: 場所, count: 行数 }
     *   - { move: 場所, to: 行き先 }（1行を、いま to にある行の上へ動かす）
     */
    changeRows_: function (steps) {
      if (steps.length === 0) return sheet;
      const rows = (start, count) => (
        { sheetId: props.sheetId, dimension: 'ROWS', startIndex: start, endIndex: start + count });
      const rowCount = sheet.getMaxRows();
      let added = 0;
      sheetsBatchUpdate_(spreadsheetId, steps.map(step => {
        if (step.move !== undefined) {
          return { moveDimension: { source: rows(step.move, 1), destinationIndex: step.to } };
        }
        if (step.remove !== undefined) {
          added -= step.count;
          return { deleteDimension: { range: rows(step.remove, step.count) } };
        }
        // 見出しだけになったシートなど、下に行が無ければ、上から引きつぐ（下からと言うと、断られる）
        const hasBelow = step.insert < rowCount + added;
        added += step.count;
        return {
          insertDimension: {
            range: rows(step.insert, step.count),
            inheritFromBefore: step.insert > 0 && !(step.likeBelow && hasBelow)
          }
        };
      }));
      invalidateValues();
      invalidateMeta();
      growGrid_('rowCount', added);
      return sheet;
    },

    /**
     * シートが小さくて入りきらなければ、行・列を足します。
     *
     * 先生がシートの空いた行や列を消したあとは、いちばん下（右）の次が、シートの外になります。
     * 覚えている大きさは古いことがあるので、読み直してくらべます。
     * @param {number} rowCount 要る行の数
     * @param {number} columnCount 要る列の数
     * @returns {boolean} 足したか
     */
    makeRoom_: function (rowCount, columnCount) {
      spreadsheet.refresh_();
      const now = spreadsheet.getSheetByName(props.title);
      if (!now) return false;
      const rows = rowCount - now.getMaxRows();
      const columns = columnCount - now.getMaxColumns();
      if (rows > 0) now.insertRowsAfter(now.getMaxRows(), rows);
      if (columns > 0) now.insertColumnsAfter(now.getMaxColumns(), columns);
      growGrid_('rowCount', now.getMaxRows() - sheet.getMaxRows());
      growGrid_('columnCount', now.getMaxColumns() - sheet.getMaxColumns());
      return rows > 0 || columns > 0;
    },

    /**
     * @param {number} afterPosition この列の後に入れる（1始まり）
     */
    insertColumnAfter: function (afterPosition) {
      return sheet.insertColumnsAfter(afterPosition, 1);
    },

    /**
     * @param {number} afterPosition この列の後に入れる（1始まり）
     * @param {number} howMany
     */
    insertColumnsAfter: function (afterPosition, howMany) {
      sheetsBatchUpdate_(spreadsheetId, [{
        insertDimension: {
          range: {
            sheetId: props.sheetId, dimension: 'COLUMNS',
            startIndex: afterPosition, endIndex: afterPosition + howMany
          },
          inheritFromBefore: afterPosition > 0
        }
      }]);
      invalidateValues();
      invalidateMeta();
      growGrid_('columnCount', howMany);
      return sheet;
    },

    /**
     * 列を「書式なしテキスト」にします（見出しの行を除く。何列あっても1回の通信）。
     * 「4-2」や「8:15」が、日付や時刻に変わらなくなります。中身は変わりません。
     * @param {number[]} columns 1始まりの列番号
     */
    setTextFormatForColumns_: function (columns) {
      const requests = (columns || []).filter(Boolean).map(column => ({
        repeatCell: {
          // 終わりの行は言わない（いちばん下まで）。覚えている行の数より減っていると、断られる
          range: { sheetId: props.sheetId, startRowIndex: 1, startColumnIndex: column - 1, endColumnIndex: column },
          cell: { userEnteredFormat: { numberFormat: { type: 'TEXT', pattern: '@' } } },
          fields: 'userEnteredFormat.numberFormat'
        }
      }));
      if (requests.length === 0 || sheet.getMaxRows() < 2) return sheet;
      sheetsBatchUpdate_(spreadsheetId, requests);
      invalidateDateColumns();
      return sheet;
    },

    /**
     * マスに日付の表示形式を付けます（離れた行でも1回の通信）。中身は変わりません。
     * @param {number} column 1始まりの列番号
     * @param {number[]} rows 1始まりの行番号（上から順に）
     * @param {string} [pattern] 表示の形（省略すると yyyy/MM/dd）
     */
    setDateFormatForCells_: function (column, rows, pattern) {
      if (rows.length === 0) return sheet;
      sheetsBatchUpdate_(spreadsheetId, p2GroupConsecutiveNumbers_(rows).map(group => ({
        repeatCell: {
          range: {
            sheetId: props.sheetId, startRowIndex: group[0] - 1, endRowIndex: group[0] - 1 + group.length,
            startColumnIndex: column - 1, endColumnIndex: column
          },
          cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: pattern || 'yyyy/MM/dd' } } },
          fields: 'userEnteredFormat.numberFormat'
        }
      })));
      invalidateDateColumns();
      return sheet;
    },

    /**
     * @param {number} columnPosition 1始まり
     * @param {number} width ピクセル
     */
    setColumnWidth: function (columnPosition, width) {
      sheetsBatchUpdate_(spreadsheetId, [{
        updateDimensionProperties: {
          range: {
            sheetId: props.sheetId, dimension: 'COLUMNS',
            startIndex: columnPosition - 1, endIndex: columnPosition
          },
          properties: { pixelSize: width },
          fields: 'pixelSize'
        }
      }]);
      return sheet;
    },

    /**
     * @param {number} howMany 固定する行数
     */
    setFrozenRows: function (howMany) {
      sheetsBatchUpdate_(spreadsheetId, [{
        updateSheetProperties: {
          properties: { sheetId: props.sheetId, gridProperties: { frozenRowCount: howMany } },
          fields: 'gridProperties.frozenRowCount'
        }
      }]);
      return sheet;
    },

    /**
     * 文章を読むためのシートとして整えます（1行目を太字にして固定・列の幅・折り返し）。
     * どれも見た目だけなので、1回の通信にまとめます。
     * @param {number[]} widths 左の列からの幅（ピクセル）
     */
    layoutAsNotes_: function (widths) {
      const columns = { sheetId: props.sheetId, startColumnIndex: 0, endColumnIndex: widths.length };
      sheetsBatchUpdate_(spreadsheetId, widths.map((width, index) => ({
        updateDimensionProperties: {
          range: { sheetId: props.sheetId, dimension: 'COLUMNS', startIndex: index, endIndex: index + 1 },
          properties: { pixelSize: width },
          fields: 'pixelSize'
        }
      })).concat([
        {
          repeatCell: {
            range: columns,
            cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP', numberFormat: { type: 'TEXT', pattern: '@' } } },
            fields: 'userEnteredFormat(wrapStrategy,verticalAlignment,numberFormat)'
          }
        },
        {
          repeatCell: {
            range: Object.assign({ startRowIndex: 0, endRowIndex: 1 }, columns),
            cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: sheetsParseColor_('#e8f0fe') } },
            fields: 'userEnteredFormat.textFormat.bold,userEnteredFormat.backgroundColor'
          }
        },
        {
          updateSheetProperties: {
            properties: { sheetId: props.sheetId, gridProperties: { frozenRowCount: 1 } },
            fields: 'gridProperties.frozenRowCount'
          }
        }
      ]));
      return sheet;
    },

    /**
     * @param {string} name 新しいシート名
     */
    setName: function (name) {
      sheetsBatchUpdate_(spreadsheetId, [{
        updateSheetProperties: {
          properties: { sheetId: props.sheetId, title: name },
          fields: 'title'
        }
      }]);
      const oldTitle = props.title;
      if (state.grids[oldTitle]) {
        state.grids[name] = state.grids[oldTitle];
        delete state.grids[oldTitle];
      }
      props = Object.assign({}, props, { title: name });
      invalidateMeta();
      return sheet;
    },

    /** シートを隠します。 */
    hideSheet: function () {
      sheetsBatchUpdate_(spreadsheetId, [{
        updateSheetProperties: {
          properties: { sheetId: props.sheetId, hidden: true },
          fields: 'hidden'
        }
      }]);
      props = Object.assign({}, props, { hidden: true });
      invalidateMeta();
      return sheet;
    },

    /**
     * シートを別（または同じ）スプレッドシートへ複製します。
     * @param {Object} destination Spreadsheet 相当のオブジェクト
     * @returns {Object} 複製された Sheet 相当のオブジェクト
     */
    copyTo: function (destination) {
      const copied = sheetsFetch_(
        `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/sheets/${props.sheetId}:copyTo`, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify({ destinationSpreadsheetId: destination.getId() })
        });
      return destination.adoptSheet_(copied);
    },

    /**
     * シート全体を保護し、編集できる人を所有者だけにします。
     *
     * `SpreadsheetApp` の `protect()` / `addEditor()` / `removeEditors()` /
     * `setDomainEdit()` を連ねる書き方を、REST では 1 回の batchUpdate にまとめられるため、
     * 呼び出し側ごとこの 1 メソッドに置き換えています。
     * @param {string} description 保護の説明
     * @param {string} ownerEmail 編集を許す唯一のアカウント
     */
    protectWholeSheet: function (description, ownerEmail) {
      const existing = (sheetsProtectedRangesBySheet_(spreadsheetId)[props.sheetId] || []);
      const requests = existing.map(id => ({ deleteProtectedRange: { protectedRangeId: id } }));
      requests.push({
        addProtectedRange: {
          protectedRange: {
            range: { sheetId: props.sheetId },
            description: description,
            warningOnly: false,
            editors: { users: [ownerEmail], domainUsersCanEdit: false }
          }
        }
      });
      sheetsBatchUpdate_(spreadsheetId, requests);
      return sheet;
    }
  };

  /**
   * このシートへ書く文字列を、打ったとおりに置くか（`valueInputOption=RAW`）。
   *
   * どのシートがそうかは、このファサードではなくアプリ側が決める
   * （00_config.gs の `sheetsIsLiteralInputSheet_`。週案のシートが該当する）。
   * 書き込みの経路ごとに指定させると、あとから足した経路で指定を忘れる。
   * シートの名前で決めておけば、保存・自動入力・一括転記・振り返り・行事の反映の
   * どこから書いても同じ扱いになる。
   * @returns {boolean}
   */
  function literalInput() {
    return typeof sheetsIsLiteralInputSheet_ === 'function'
      && !!sheetsIsLiteralInputSheet_(props.title);
  }

  // getRange から参照するための自己参照。ファサード内でだけ使う。
  const api = { values: values, valuesCached: valuesCached, literalInput: literalInput,
    displayValues: displayValues, dateColumns: dateColumns,
    invalidateDisplay: invalidateDisplay, invalidateValues: invalidateValues,
    invalidateDateColumns: invalidateDateColumns,
    // 日付列の判定を「取りに行かずに、分かっていれば返す」。
    // 追記のためだけに書式を取りに行くのを避けるために使う。
    peekDateColumns: function () { return grid().dateColumns || null; },
    // 全体の値も「取りに行かずに、あれば返す」。書き込み後のキャッシュ更新で使う。
    peekValues: function () { return grid().values || null; },
    window: window_, dropWindows: dropWindows,
    markDirty: function () { grid().dirty = true; },
    spreadsheetId: spreadsheetId, spreadsheet: spreadsheet,
    title: function () { return props.title; } };

  return sheet;
}

/**
 * シート全体の保護 ID を sheetId ごとに集めます。
 * @returns {Object<number, number[]>}
 */
function sheetsProtectedRangesBySheet_(spreadsheetId) {
  const fields = encodeURIComponent('sheets(properties(sheetId),protectedRanges(protectedRangeId,range))');
  const result = sheetsFetch_(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=${fields}`);
  const map = {};
  (result.sheets || []).forEach(s => {
    const sheetId = s.properties.sheetId;
    map[sheetId] = (s.protectedRanges || [])
      // range に行・列の指定が無いものが「シート全体の保護」
      .filter(p => !p.range || (p.range.startRowIndex === undefined && p.range.startColumnIndex === undefined))
      .map(p => p.protectedRangeId);
  });
  return map;
}

// ============================================================
// ===== Range =====
// ============================================================

/**
 * Range 相当のオブジェクトを作ります。
 * @param {Object} sheet Sheet 相当のオブジェクト
 * @param {Object} api シート内部の道具立て
 * @param {number} row 1始まり
 * @param {number} column 1始まり
 * @param {number} numRows
 * @param {number} numColumns
 * @returns {Object}
 */
function sheetsMakeRange_(sheet, api, row, column, numRows, numColumns) {
  const spreadsheetId = api.spreadsheetId;

  /** この範囲の A1 記法（シート名つき）。 */
  function a1(withSheet) {
    const from = sheetsColumnLetter_(column) + row;
    const to = sheetsColumnLetter_(column + numColumns - 1) + (row + numRows - 1);
    const body = numRows === 1 && numColumns === 1 ? from : `${from}:${to}`;
    return withSheet ? `${sheetsQuoteTitle_(api.title())}!${body}` : body;
  }

  /**
   * この範囲を矩形で切り出します。
   * `SpreadsheetApp` は必ず矩形を返すので、足りないところは '' で埋めます。
   * @param {Array[]} source シート全体と同じ座標の二次元配列
   * @param {boolean} convertDates シリアル値を Date に戻すか
   * @param {number[]} [knownDateColumns] 日付として読む列（1始まり）。
   *   渡されたときはシートの表示形式を調べません（その調査は往復1回ぶん高いため）。
   */
  function slice(source, convertDates, knownDateColumns) {
    let dateCols = null;
    if (convertDates) {
      if (knownDateColumns) {
        dateCols = {};
        knownDateColumns.forEach(c => { dateCols[c] = true; });
      } else {
        dateCols = api.dateColumns();
      }
    }
    const timeZone = api.spreadsheet.getSpreadsheetTimeZone();
    const out = [];
    for (let r = 0; r < numRows; r++) {
      const sourceRow = source[row - 1 + r] || [];
      const outRow = [];
      for (let c = 0; c < numColumns; c++) {
        let value = sourceRow[column - 1 + c];
        if (value === undefined || value === null) value = '';
        if (convertDates && typeof value === 'number' && value < SHEETS_DATE_LIMIT_ && dateCols[column + c]) {
          value = sheetsSerialToDate_(value, timeZone);
        }
        outRow.push(value);
      }
      out.push(outRow);
    }
    return out;
  }

  const range = {
    /** @returns {number} */
    getRow: function () { return row; },
    /** @returns {number} */
    getColumn: function () { return column; },
    /** @returns {number} */
    getNumRows: function () { return numRows; },
    /** @returns {number} */
    getNumColumns: function () { return numColumns; },
    /** @returns {string} */
    getA1Notation: function () { return a1(false); },
    /** @returns {Object} */
    getSheet: function () { return sheet; },

    /**
     * @param {Object} [options] `options.dateColumns` に日付として読む列（1始まり）を
     *   渡すと、シートの表示形式を調べずに済みます（その調査は往復1回ぶん高い）。
     * @returns {Array[]} 日付セルは Date に戻した二次元配列
     */
    getValues: function (options) {
      const known = options && options.dateColumns;
      return slice(api.window(row, column, numRows, numColumns, false), true, known);
    },

    /** @returns {*} 左上のセルの値 */
    getValue: function () { return range.getValues()[0][0]; },

    /** @returns {string[][]} 画面に見えているとおりの文字列 */
    getDisplayValues: function () {
      return slice(api.window(row, column, numRows, numColumns, true), false);
    },

    /**
     * 値を書き込みます。`SpreadsheetApp` と同じく `=` 始まりは数式になります
     * （週案のシートを除く。そちらは打ったとおりの文字として置きます）。
     * @param {Array[]} values
     */
    setValues: function (values) {
      range.setValuesReadingBack(values);
      return range;
    },

    /**
     * 値を書き込み、**スプレッドシートが解釈し直した結果**を返します。
     *
     * スプレッドシートは書いた値を解釈し直します（"1/3" は日付に、"007" は 7 に）。
     * 送った値をそのまま手元に残すと実データと食い違い、以降の保存が毎回
     * 「保存の競合」になります（tests/regression-fixes.test.mjs）。
     * 書いたあとに読み直せば解決しますが、それは往復1回ぶんの費用になります。
     * `includeValuesInResponse` を付ければ、書き込みの応答がそのまま結果を返します。
     *
     * @param {Array[]} values
     * @returns {?Array[]} 解釈後の値。応答に入っていなければ null（呼び出し側は読み直すこと）
     */
    setValuesReadingBack: function (values) {
      const timeZone = api.spreadsheet.getSpreadsheetTimeZone();
      // 週案のシートへは、打ったとおりに置く（解釈させない）。数式にもならない。
      const literal = api.literalInput();
      let hasFormula = false;
      // Date を書いた列を覚えておく。書式が日付でない列は、書いたあとに付ける（下記）。
      const dateColumnOffsets = {};
      const payload = values.map(r => r.map((v, c) => {
        if (v instanceof Date) {
          if (dateColumnOffsets[c] === undefined) {
            dateColumnOffsets[c] = (v.getHours() || v.getMinutes() || v.getSeconds())
              ? 'yyyy/MM/dd HH:mm:ss' : 'yyyy/MM/dd';
          }
          return sheetsDateToSerial_(v, timeZone);
        }
        if (!literal && typeof v === 'string' && v.charAt(0) === '=') hasFormula = true;
        return v === undefined || v === null ? '' : v;
      }));

      const put = () => sheetsFetch_(
        `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(a1(true))}` +
        `?valueInputOption=${literal ? 'RAW' : 'USER_ENTERED'}&includeValuesInResponse=true` +
        '&responseValueRenderOption=UNFORMATTED_VALUE&responseDateTimeRenderOption=SERIAL_NUMBER', {
          method: 'put',
          contentType: 'application/json',
          payload: JSON.stringify({ values: payload })
        });
      let result;
      try {
        result = put();
      } catch (e) {
        // シートの外に書こうとして断られた。広げてから、もう一度だけ書く
        if (!ocIsMissingRangeError_(e) || !sheet.makeRoom_(row + numRows - 1, column + numColumns - 1)) throw e;
        result = put();
      }

      applyDateFormats(dateColumnOffsets);

      if (hasFormula) {
        // 数式の計算結果はキャッシュでは分からないので、まるごと読み直させる
        api.invalidateValues();
        return null;
      }
      patchCache(values);
      api.invalidateDisplay();

      const written = result && result.updatedData && result.updatedData.values;
      if (!written) return null;
      // 要求した矩形にそろえる（末尾の空セルは詰められて返る）
      const rectangle = [];
      for (let r = 0; r < numRows; r++) {
        const line = [];
        for (let c = 0; c < numColumns; c++) {
          const value = (written[r] || [])[c];
          line.push(value === undefined || value === null ? '' : value);
        }
        rectangle.push(line);
      }
      return rectangle;
    },

    /**
     * @param {*} value 単一の値
     */
    setValue: function (value) {
      const filled = [];
      for (let r = 0; r < numRows; r++) {
        filled.push(new Array(numColumns).fill(value));
      }
      return range.setValues(filled);
    },

    /** 値だけを消します（書式は残します）。 */
    clearContent: function () {
      sheetsFetch_(
        `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/` +
        `${encodeURIComponent(a1(true))}:clear`, {
          method: 'post',
          contentType: 'application/json',
          payload: '{}'
        });
      const blank = [];
      for (let r = 0; r < numRows; r++) blank.push(new Array(numColumns).fill(''));
      patchCache(blank);
      api.invalidateDisplay();
      return range;
    },

    /**
     * @param {string} color `#rrggbb` または既知の色名
     */
    setBackground: function (color) {
      return format({ backgroundColor: sheetsParseColor_(color) }, 'userEnteredFormat.backgroundColor');
    },

    /**
     * @param {string} color
     */
    setFontColor: function (color) {
      return format({ textFormat: { foregroundColor: sheetsParseColor_(color) } },
        'userEnteredFormat.textFormat.foregroundColor');
    },

    /**
     * @param {string} weight 'bold' または 'normal'
     */
    setFontWeight: function (weight) {
      return format({ textFormat: { bold: String(weight).toLowerCase() === 'bold' } },
        'userEnteredFormat.textFormat.bold');
    },

    /**
     * @param {string} pattern 例 'yyyy/MM/dd'。'@' は「書式なしテキスト」
     */
    setNumberFormat: function (pattern) {
      // 'yyyy/MM/dd' のような日付書式か、そうでないかだけ見分ければ足りる
      const isDate = /[yMdHms]/.test(String(pattern)) && !/^[#0.,%]+$/.test(String(pattern));
      const type = String(pattern) === '@' ? 'TEXT'
        : isDate ? (/[Hms]/.test(String(pattern)) ? 'DATE_TIME' : 'DATE') : 'NUMBER';
      const result = format({ numberFormat: { type: type, pattern: pattern } },
        'userEnteredFormat.numberFormat');
      // どの列を Date に戻すかが変わるので、判定をやり直させる
      api.invalidateDateColumns();
      return result;
    }
  };

  /**
   * 書式を一括で当てます。
   * @param {Object} cellFormat userEnteredFormat の一部
   * @param {string} fields フィールドマスク
   */
  function format(cellFormat, fields) {
    sheetsBatchUpdate_(spreadsheetId, [{
      repeatCell: {
        range: {
          sheetId: sheet.getSheetId(),
          startRowIndex: row - 1, endRowIndex: row - 1 + numRows,
          startColumnIndex: column - 1, endColumnIndex: column - 1 + numColumns
        },
        cell: { userEnteredFormat: cellFormat },
        fields: fields
      }
    }]);
    return range;
  }

  /**
   * 日付を書いた列に、まだ日付の表示形式が付いていなければ付けます。
   *
   * `SpreadsheetApp` は Date を書くとセルの表示形式も日付にしてくれますが、
   * REST は数値を書くだけなので、そのままだとログの日時が「46253.5」のような
   * 数値で表示されてしまいます。書いた直後に付け直して見た目をそろえます。
   * @param {Object<number, string>} offsets 範囲内の列オフセット → 表示形式
   */
  function applyDateFormats(offsets) {
    const targets = Object.keys(offsets);
    if (targets.length === 0) return;

    // 日付列かどうかは、既に分かっているときだけ参照します。
    // 調べに行くと、シートの書式を200行ぶん取る往復（数十KB）が書き込みのたびに増えます。
    // 分からないときは付ける側に倒します（同じ書式を上書きするだけで害はありません）。
    const known = api.peekDateColumns() || {};
    const requests = targets
      .filter(offset => !known[column + Number(offset)])
      .map(offset => ({
        repeatCell: {
          range: {
            sheetId: sheet.getSheetId(),
            startRowIndex: row - 1, endRowIndex: row - 1 + numRows,
            startColumnIndex: column - 1 + Number(offset),
            endColumnIndex: column + Number(offset)
          },
          cell: {
            userEnteredFormat: {
              numberFormat: {
                type: offsets[offset].indexOf('H') >= 0 ? 'DATE_TIME' : 'DATE',
                pattern: offsets[offset]
              }
            }
          },
          fields: 'userEnteredFormat.numberFormat'
        }
      }));
    if (requests.length === 0) return;

    sheetsBatchUpdate_(spreadsheetId, requests);
    // どの列を Date に戻すかが変わったので、判定をやり直させる
    api.invalidateDateColumns();
  }

  /**
   * 書き込んだ内容をキャッシュにも反映し、「次に中身を読むときは読み直す」印をつけます。
   *
   * 反映するのは行数・列数を正しく保つためで、値そのものは信用しません。
   * スプレッドシートが書き込んだ値を解釈し直す（"1/3" → 日付）ので、
   * 中身を読むときは必ずシートから取り直します。
   * @param {Array[]} values
   */
  function patchCache(values) {
    // 書いたので、範囲だけ読んで持っていた分は当てにならない。
    api.dropWindows();
    // まだシート全体を読んでいないなら、ここで読みに行かない。
    // 書き込みのたびに全体を取ることになり、範囲読みにした意味が無くなる。
    const grid = api.peekValues();
    if (!grid) return;
    for (let r = 0; r < values.length; r++) {
      const targetRow = row - 1 + r;
      while (grid.length <= targetRow) grid.push([]);
      const line = grid[targetRow];
      for (let c = 0; c < values[r].length; c++) {
        const targetColumn = column - 1 + c;
        while (line.length < targetColumn) line.push('');
        let value = values[r][c];
        line[targetColumn] = (value === undefined || value === null) ? '' : value;
      }
    }
    api.markDirty();
  }

  return range;
}
