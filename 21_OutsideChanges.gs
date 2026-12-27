/**
 * @fileoverview アプリの外で変わった所を見つけるための「控え」
 *
 * スプレッドシートは、先生やAI（Claude など）が、アプリを通さずに直接なおすことがあります。
 * それ自体は止めません。困るのは、変わったことに先生が気づけないことです。
 * そこで、アプリが最後に確かめた内容を、同じスプレッドシートの隠しシート
 * （`_週案_控え_…`）に文字で控えておきます。いまのシートとくらべて、ちがっていれば、
 * それが「アプリの外で変わった所」です（見せ方と「元に戻す」は 22_OutsideReview.gs）。
 *
 * ■ アプリが自分で書いた所を「外で変わった」と言わないために
 * - 週案のマスへ書くときは、必ず `ocWritePlanCells_` を通します。シートと控えを**同じ1回の
 *   通信**（values:batchUpdate）で書くので、片方だけが新しくなることはありません。
 * - 書くのは**変わったマスだけ**です。行ごと書くと、同じ日の別のマスにアプリの外で入った
 *   内容を、読んだときの古い値で消してしまいます。
 * - 単元マスタとタスクへ書く処理は `ocTracked_` で包みます。
 * - 書きこむ道を足したら、上のどちらかを必ず通すこと。通し忘れると、アプリで直したのに
 *   「アプリの外で変わった」と出ます（tests/outside-changes-coverage.test.mjs が、書きこむ
 *   操作をすべて動かして確かめています）。
 *
 * ■ 行は日付で、列は見出しで決める
 * 週案の控えの行は、日付から計算します（`ocMirrorRow_`）。シートの行番号とはそろえません。
 * 行や列の並べかえ・挿入があっても、日付と見出しが合っていれば「変わった」とは数えません。
 * 行の場所が計算で決まるので、書くときに控えを読みに行く必要もありません。
 *
 * ■ 控えのせいで、先生の保存を止めない
 * 控えが消えていた・こわれていたときは、週案だけを書いて、控えには「作りなおす」印を付けます。
 */

/**
 * 控えのシートの名前の頭。`_週案_` で始まるシートは、どれもアプリの内部用です。
 * ⚠️ 控えを書かない前の版にいったん戻し、そのあとこの版をもう一度出すときは、この名前と ocFlagKey_ の頭の
 *    両方を変えてから出すこと。変えないと、戻しているあいだに先生がアプリで直した所まで「アプリの外で
 *    変わった」と出て、自動投稿も待ってしまう。
 */
const OC_MIRROR_PREFIX_ = '_週案_控え_';

/** 控えの作りの版。作りを変えたら上げます（ちがう版の控えは、作りなおされます）。 */
const OC_MARK_ = '控え1';

/** 週案の控えの1日目（2023/04/01 のシリアル値）と、その行。これより前の日は見張りません。 */
const OC_FIRST_SERIAL_ = 45017;
const OC_FIRST_ROW_ = 3;

/**
 * 控える週案の欄（論理名）。並びが、そのまま控えの列の並びになります。
 * 定数にしないのは、`P2_WEEK_READ_KEYS_` が別のファイルの定数だからです（読みこむ順番に
 * 左右されないよう、呼ばれたときに組み立てます。02_Database.gs の dbClearableInputKeys_ と同じ）。
 * @returns {string[]}
 */
function ocKeys_() {
  return ['TIME'].concat(P2_WEEK_READ_KEYS_, ['REFLECTION', 'REFLECTION_STATUS']);
}

/** 控えの列（1始まり）。A列は日付、B列は「その日の行がいくつあったか」。 */
function ocKeyColumn_(key) {
  return ocKeys_().indexOf(key) + 3;
}

/** 週案の控えの幅（列の数）。 */
function ocPlanWidth_() {
  return ocKeys_().length + 2;
}

/** 控えのシートの名前。 */
function ocMirrorName_(title) {
  return OC_MIRROR_PREFIX_ + title;
}

/** そのシートは控えか。 */
function ocIsMirrorName_(name) {
  return String(name || '').indexOf(OC_MIRROR_PREFIX_) === 0;
}

// ===================================================
// ===== 日付と行 =====
// ===================================================

/** "yyyy/MM/dd" → シリアル値。 */
function ocSerialOf_(dateStr) {
  const parts = String(dateStr).split('/').map(Number);
  return Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000 + SHEETS_EPOCH_SERIAL_;
}

/** シリアル値 → "yyyy/MM/dd"（時刻は切り捨て）。 */
function ocDateStrOf_(serial) {
  const date = new Date((Math.floor(serial) - SHEETS_EPOCH_SERIAL_) * 86400000);
  const pad = n => (n < 10 ? '0' : '') + n;
  return date.getUTCFullYear() + '/' + pad(date.getUTCMonth() + 1) + '/' + pad(date.getUTCDate());
}

/** 日付の控えの行（1始まり）。見張らない日（2023年3月まで）は 0。 */
function ocMirrorRow_(dateStr) {
  const row = ocSerialOf_(dateStr) - OC_FIRST_SERIAL_ + OC_FIRST_ROW_;
  return row >= OC_FIRST_ROW_ ? row : 0;
}

/**
 * 見張る、いちばん後の日の行（今日からおよそ5年先まで）。
 * 「2062/05/01」のような打ちまちがいで、控えのシートがどこまでも長くならないようにします。
 */
function ocLastRow_() {
  return ocMirrorRow_(formatDate(new Date())) + 2000;
}

/** 控えの行（1始まり）が受けもつ日付。 */
function ocDateOfMirrorRow_(row) {
  return ocDateStrOf_(row - OC_FIRST_ROW_ + OC_FIRST_SERIAL_);
}

/**
 * シートの日付のマス（シリアル値）を "yyyy/MM/dd" にします。**アプリのほかの所と同じ日**になります。
 *
 * 整数なら、見えている日付そのままです。半端な値は、時刻つきで打たれたか、前の版が時間帯の
 * ちがうスプレッドシートに書いたもの（見えている日付は1日前。18_SheetsApi.gs の
 * sheetsDateToSerial_）なので、アプリと同じ読みかたをします。
 * @param {number} serial
 * @returns {string}
 */
function ocDayOf_(serial) {
  return Number.isInteger(serial) ? ocDateStrOf_(serial)
    : formatDate(sheetsSerialToDate_(serial, getSs_().getSpreadsheetTimeZone()));
}

// ===================================================
// ===== 控えの有無 =====
// ===================================================

/** 「このシートの控えを作った」「作りなおしが要る」を覚えておくプロパティの名前。 */
function ocFlagKey_(ss, title) {
  return 'oc::' + ss.getId() + '::' + title;
}

/** この先生が、まだ1つも控えを作っていないか。印を読むだけで、シートには触りません。 */
function ocIsFirstTime_() {
  const prefix = ocFlagKey_(getSs_(), '');
  return !Object.keys(tUserProps_()).some(key => key.startsWith(prefix));
}

/**
 * 控えのシートを返します（まだ作っていなければ null）。
 *
 * 「無い」と答えて週案だけを書くと、控えが古くなり、アプリで直した所が「外で変わった」と出ます。
 * 控えができる前に始まった実行が、ロックを待ってから書くことも、同じスプレッドシートを使う
 * 別の先生が、いま作ったところのこともあります。見あたらないときは、印とシート構成を
 * 取り直して確かめます（控えができたあとは、ここまで来ません）。
 * @param {Object} ss スプレッドシート
 * @param {string} title 元のシートの名前
 * @returns {?Object} Sheet 相当のオブジェクト
 */
function ocMirrorSheet_(ss, title) {
  const name = ocMirrorName_(title);
  const found = ss.peekSheet_(name);
  if (found) return found;
  const flagKey = ocFlagKey_(ss, title);
  if (!tGetProp_(flagKey) && tReadPropAgain_(flagKey)) ss.refresh_();
  return ss.getSheetByName(name); // 持ち越した構成で見つからなければ、取り直してから答える
}

/**
 * 控えへ書けなかったとき、作りなおす印を付けます。次に「変わった所」を調べるとき、いまの内容で作りなおします。
 *
 * 控えのシートが消えていたときは、印を付けません。印があると、まだ確かめていない「変わった所」が
 * あったかもしれないのに、だまって作りなおし、自動投稿も待たなくなります。印が無ければ
 * 「控えが無くなっていた」と先生に伝えて、投稿も待ちます（22_OutsideReview.gs）。
 */
function ocMarkStale_(ss, title) {
  try {
    ss.refresh_();
    if (!ss.peekSheet_(ocMirrorName_(title))) return;
  } catch (e) {
    logError('ocMarkStale_', e); // 確かめられない。書けなかったのは確かなので、印を付ける
  }
  try {
    tSetProp_(ocFlagKey_(ss, title), 'stale');
  } catch (e) {
    logError('ocMarkStale_', e);
  }
}

/** 範囲が無い（シートが消えた・せまくなった）ために断られた失敗か。 */
function ocIsMissingRangeError_(error) {
  return /Unable to parse range|exceeds grid limits/i.test(String((error && error.message) || ''));
}

/** シートを消したとき・作りなおすときに、その控えと印も片づけます。 */
function ocForgetSheet_(ss, title) {
  try {
    const mirror = ocMirrorSheet_(ss, title);
    if (mirror) ss.deleteSheet(mirror);
    tDeleteProp_(ocFlagKey_(ss, title));
  } catch (e) {
    logError('ocForgetSheet_', e);
  }
}

/**
 * ロックを取ってから動かします。待ちきれないときは、取らずに進めます。
 *
 * 読んでから書くまでのあいだに行が動くと、別の日へ書いてしまう。それを防ぐためのロックだが、
 * 全消去やカレンダーの作り直しなどが何十秒も握っていることがある。そのあいだ「あとで書く」の1回押しまで
 * 断ると、かえって使えない。もともとロックなしで動いていた短い処理だけに使うこと。
 * @param {function(): *} fn
 * @returns {*} fn の戻り値
 */
function ocWithLockIfFree_(fn) {
  const lock = tDataLock_();
  const locked = lock.tryLock(8000);
  try {
    return fn();
  } finally {
    if (locked) lock.releaseLock();
  }
}

// ===================================================
// ===== まとめ書きの組み立て =====
// ===================================================

/**
 * ばらばらのマスを、まとめ書きできる長方形に組みます（となりどうし・上下に続くものを合わせる）。
 * @param {string} sheetName
 * @param {Array<{row: number, column: number, value: *}>} cells
 * @returns {Array<{sheetName: string, row: number, column: number, values: Array[]}>}
 */
function ocBlocks_(sheetName, cells) {
  const runs = [];
  cells.slice().sort((a, b) => a.row - b.row || a.column - b.column).forEach(cell => {
    const last = runs[runs.length - 1];
    if (last && last.row === cell.row && last.column + last.values[0].length === cell.column) {
      last.values[0].push(cell.value);
    } else {
      runs.push({ sheetName: sheetName, row: cell.row, column: cell.column, values: [[cell.value]] });
    }
  });

  const blocks = [];
  const openByShape = new Map(); // 「列と幅」→ いちばん下のまとまり
  runs.forEach(run => {
    const shape = run.column + ':' + run.values[0].length;
    const above = openByShape.get(shape);
    if (above && above.row + above.values.length === run.row) {
      above.values.push(run.values[0]);
      return;
    }
    openByShape.set(shape, run);
    blocks.push(run);
  });
  return blocks;
}

// ===================================================
// ===== 週案のマスへ書く（ただ1つの入口） =====
// ===================================================

/**
 * 週案のシートのマスを書きます。控えにも、同じ1回の通信で同じ内容を書きます。
 *
 * 渡すのは**変わったマスだけ**にすること。変わっていないマスを渡すと、先生がまだ確かめて
 * いない「アプリの外で変わった所」を、確かめたことにしてしまいます。
 *
 * @param {Object} sheet 週案のシート
 * @param {Object} cols 列マップ
 * @param {Array<{dateStr: string, rowNumber: number, key: string, value: *}>} cells
 *   dateStr が空のマスは、控えには書きません（同じ日付の2行目など、アプリが読まない行）
 * @returns {boolean} 書いた値が、そのままシートの値になると言い切れるか
 *   （文字だけなら true。日付や数が混ざるときは、呼び出し側で読み直すこと）
 */
function ocWritePlanCells_(sheet, cols, cells) {
  const list = (cells || []).filter(cell => cell && cell.rowNumber && cols[cell.key]);
  if (list.length === 0) return true;

  const ss = sheet.getParent();
  const title = sheet.getName();
  const planBlocks = ocBlocks_(title, list.map(cell => (
    { row: cell.rowNumber, column: cols[cell.key], value: cell.value })));

  const mirror = ocMirrorSheet_(ss, title);
  const mirrorBlocks = mirror ? ocBlocks_(mirror.getName(), list
    .filter(cell => cell.dateStr && ocMirrorRow_(cell.dateStr)
      && ocMirrorRow_(cell.dateStr) <= mirror.getMaxRows())
    .map(cell => ({
      row: ocMirrorRow_(cell.dateStr),
      column: ocKeyColumn_(cell.key),
      value: p2Text_(cell.value instanceof Date
        ? sheetsDateToSerial_(cell.value, ss.getSpreadsheetTimeZone()) : cell.value)
    }))) : [];

  try {
    ss.writeBlocks_(planBlocks.concat(mirrorBlocks));
  } catch (e) {
    // まとめ書きは、1か所でも書けない場所があると全体が断られる。控えのシートが消えていた・
    // せまくなっていたせいなら、先生の保存を優先して週案だけを書き、控えは次に作りなおす。
    if (mirrorBlocks.length === 0 || !ocIsMissingRangeError_(e)) throw e;
    ocMarkStale_(ss, title);
    ss.writeBlocks_(planBlocks);
  }
  return list.every(cell => typeof cell.value === 'string');
}

/**
 * 週案の入力をまとめて消したあとに、控えの同じ欄も消します。
 * @param {Object} sheet 週案のシート
 * @param {string[]} keys 消した欄（論理名）
 */
function ocClearPlanKeys_(sheet, keys) {
  const ss = sheet.getParent();
  const title = sheet.getName();
  const mirror = ocMirrorSheet_(ss, title);
  if (!mirror) return;
  try {
    const rowCount = mirror.getMaxRows() - OC_FIRST_ROW_ + 1;
    if (rowCount < 1) return;
    p2GroupConsecutiveNumbers_(keys.filter(key => ocKeys_().indexOf(key) >= 0).map(ocKeyColumn_))
      .forEach(group => mirror.getRange(OC_FIRST_ROW_, group[0], rowCount, group.length).clearContent());
  } catch (e) {
    logError('ocClearPlanKeys_', e);
    ocMarkStale_(ss, title);
  }
}

/**
 * カレンダーを作り直したあとに、控えの日付をそろえます。
 * 残った日の控えはそのまま（まだ確かめていない「変わった所」も、そのまま残る）。
 * 範囲の外になった日は控えからも消し、新しい日は「何も入っていない日」として足します。
 * @param {Object} sheet 週案のシート
 * @param {string[]} dateStrs 作り直したあとの日付
 */
function ocSyncPlanDates_(sheet, dateStrs) {
  const ss = sheet.getParent();
  const title = sheet.getName();
  const mirror = ocMirrorSheet_(ss, title);
  if (!mirror) return;
  try {
    ocEnsureMirrorRows_(mirror, dateStrs);
    const values = ss.readSheets_([mirror.getName()])[0];
    const width = ocPlanWidth_();
    const wanted = new Set(dateStrs);
    const cells = [];
    values.forEach((row, index) => {
      if (index < OC_FIRST_ROW_ - 1 || !row.some(value => p2Text_(value) !== '')) return;
      if (wanted.has(ocDateOfMirrorRow_(index + 1))) return;
      for (let column = 1; column <= width; column++) cells.push({ row: index + 1, column: column, value: '' });
    });
    dateStrs.forEach(dateStr => {
      const row = ocMirrorRow_(dateStr);
      if (!row || row > mirror.getMaxRows()) return;
      cells.push({ row: row, column: 1, value: dateStr }, { row: row, column: 2, value: '1' });
    });
    ss.writeBlocks_(ocBlocks_(mirror.getName(), cells));
  } catch (e) {
    logError('ocSyncPlanDates_', e);
    ocMarkStale_(ss, title);
  }
}

/** 控えの行が、渡された日付まで足りるようにします。 */
function ocEnsureMirrorRows_(mirror, dateStrs) {
  const needed = Math.min(ocLastRow_(), dateStrs.reduce((max, dateStr) => Math.max(max, ocMirrorRow_(dateStr)), 0));
  const lacking = needed - mirror.getMaxRows();
  if (lacking > 0) mirror.insertRowsAfter(mirror.getMaxRows(), lacking);
}

// ===================================================
// ===== 週案をくらべる =====
// ===================================================

/**
 * 週案のシートを、日付と見出しで引ける形にします。
 * 「日付」の見出しが無ければ例外になります。
 * @param {string} title シートの名前
 * @param {Array[]} values シート全体の値（日付はシリアル値）
 * @returns {{values: Array[], cols: Object, rowsByDate: Map<string, number[]>,
 *   looseDates: Array<{row: number, dateStr: string, shown: string}>}}
 *   rowsByDate は「日付 → 0始まりの行」。アプリが読むのは、同じ日付のうち先に出てくる行。
 *   looseDates は、半端な値の日付（row は1始まり、dateStr はアプリが読む日、shown は見えている日）
 */
function ocPlanView_(title, values) {
  const cols = buildDbColumnMapFromHeaders_(values[0] || [], title);
  const rowsByDate = new Map();
  const looseDates = [];
  values.forEach((row, index) => {
    const serial = (row || [])[cols.DATE - 1];
    if (index === 0 || typeof serial !== 'number' || serial < 1 || serial >= SHEETS_DATE_LIMIT_) return;
    const dateStr = ocDayOf_(serial);
    if (!Number.isInteger(serial)) looseDates.push({ row: index + 1, dateStr: dateStr, shown: ocDateStrOf_(serial) });
    if (!rowsByDate.has(dateStr)) rowsByDate.set(dateStr, []);
    rowsByDate.get(dateStr).push(index);
  });
  return { values: values, cols: cols, rowsByDate: rowsByDate, looseDates: looseDates };
}

/**
 * 週案の控えを、日付と欄の名前で引ける形にします。
 * @param {Array[]} values 控えのシート全体の値
 * @returns {{headings: Object, days: Map<string, {recorded: boolean, count: number, row: Array}>,
 *   damaged: boolean}} damaged は、日付の場所がずれている（控えの行が消された・足された）
 */
function ocMirrorView_(values) {
  const headings = {};
  ocKeys_().forEach(key => { headings[key] = p2Text_((values[1] || [])[ocKeyColumn_(key) - 1]); });
  const days = new Map();
  let damaged = false;
  for (let index = OC_FIRST_ROW_ - 1; index < values.length; index++) {
    const row = values[index] || [];
    if (row.length === 0) continue;
    const expected = ocDateOfMirrorRow_(index + 1);
    const written = p2Text_(row[0]);
    if (written && written !== expected) damaged = true;
    days.set(expected, { recorded: !!written, count: Number(row[1]) || 0, row: row });
  }
  return { headings: headings, days: days, damaged: damaged };
}

/** 週案の1日ぶんの、いまの文字を欄ごとに返します（行が無ければ空）。 */
function ocPlanText_(plan, dateStr, key) {
  const rows = plan.rowsByDate.get(dateStr);
  if (!rows || !plan.cols[key]) return '';
  return ocText_((plan.values[rows[0]] || [])[plan.cols[key] - 1]);
}

/** くらべるための文字。改行の表しかた（CR LF と LF）のちがいは、変わったうちに入れません。 */
function ocText_(value) {
  return p2Text_(value).replace(/\r\n?/g, '\n');
}

/** 控えの1日ぶんの文字を欄ごとに返します（控えが無ければ空）。 */
function ocMirrorText_(mirror, dateStr, key) {
  const day = mirror.days.get(dateStr);
  return day ? ocText_(day.row[ocKeyColumn_(key) - 1]) : '';
}

/**
 * 週案のシートと控えをくらべます（読み書きはしません）。
 *
 * 見つけるもの:
 * - マスの中身がちがう日（changed）／行が消えた日（missing）／
 *   控えに無かった日が、中身つきで入っている（added）
 * - 同じ日付の行がふえた（doubled）
 * - 見出しが無くなった（headings）。アプリはその欄を読み書きできない
 *
 * 言わないもの: 行や列の並べかえ・余分な列・曜日や週の番号の列（アプリが中身を使わない）。
 *
 * @param {Object} plan ocPlanView_ の結果
 * @param {Object} mirror ocMirrorView_ の結果
 * @param {number} maxRow 控えのシートの行数。これより先の日は、控えの行を足してから見張る
 * @returns {{days: Object[], headings: string[], newKeys: string[],
 *   quietDays: Array<{date: string, count: number}>, beyond: string[]}}
 *   newKeys … 控えに無い見出し（列が足された） ／ quietDays … 知らせずに控えへ足してよい日
 *   beyond … 控えの行が足りない日
 */
function ocComparePlan_(plan, mirror, maxRow) {
  const keys = ocKeys_();
  const watched = keys.filter(key => plan.cols[key] && mirror.headings[key]);
  const result = {
    days: [],
    headings: keys.filter(key => mirror.headings[key] && !plan.cols[key]),
    newKeys: keys.filter(key => !mirror.headings[key] && plan.cols[key]),
    quietDays: [],
    beyond: []
  };

  const dates = new Set(plan.rowsByDate.keys());
  mirror.days.forEach((day, dateStr) => { if (day.recorded) dates.add(dateStr); });

  [...dates].sort().forEach(dateStr => {
    const mirrorRow = ocMirrorRow_(dateStr);
    if (!mirrorRow) return;
    if (mirrorRow > maxRow) {
      if (mirrorRow <= ocLastRow_()) result.beyond.push(dateStr);
      return;
    }

    const count = (plan.rowsByDate.get(dateStr) || []).length;
    const own = mirror.days.get(dateStr);
    const recorded = !!(own && own.recorded);
    const cells = [];
    watched.forEach(key => {
      const before = ocMirrorText_(mirror, dateStr, key);
      const after = ocPlanText_(plan, dateStr, key);
      if (before !== after) cells.push({ key: key, before: before, after: after });
    });

    const doubled = count > 1 && count > (recorded ? own.count : 1);
    const kind = count === 0 ? 'missing' : (recorded ? 'changed' : 'added');
    if (kind !== 'missing' && cells.length === 0 && !doubled) {
      if (!recorded || own.count !== count) result.quietDays.push({ date: dateStr, count: count });
      return;
    }
    result.days.push({ date: dateStr, kind: kind, cells: cells, doubled: doubled, count: count });
  });
  return result;
}

// ===================================================
// ===== 単元マスタとタスク =====
// ===================================================

/**
 * 行の並びで持っているシート（単元マスタ・タスク）の、控えかた。
 * - textColumns … 「書式なしテキスト」にする列（打った文字が日付や数に変わると困る欄）
 * - keyOf … 同じ単元・同じタスクかどうかを見分ける鍵（行の文字の配列を受けとる）
 * - rowKeyOf … アプリの外で消えた行を、アプリで入れ直したのかどうかを見分ける鍵
 * - looseKeysOf … 中身が少し変わっていても同じ行とみなすための鍵。確かなものから順に（空なら使わない）
 */
function ocTables_() {
  const join = values => (values.every(text => text.trim() !== '') ? values.map(text => text.trim()).join('\u0001') : '');
  return {
    [SHEET_NAME_UNIT_MASTER]: {
      kind: 'units',
      title: SHEET_NAME_UNIT_MASTER,
      width: 5,
      textColumns: [MASTER_COL_SUBJECT, MASTER_COL_UNIT_NAME, MASTER_COL_ACTIVITY],
      dateColumns: [],
      keyOf: texts => texts[0].trim() + '\u0001' + texts[1].trim(),
      rowKeyOf: texts => [texts[0], texts[1], texts[4].trim() || texts[3]].map(text => text.trim()).join('\u0001'),
      looseKeysOf: [
        texts => join([texts[0], texts[1], texts[4]]), // 時間がずれた（途中に1時間入った・ぬけた）
        texts => join([texts[0], texts[1], texts[3]]), // 学習活動を直した
        texts => join([texts[3], texts[4]]) // 教科や単元の名前を直した
      ]
    },
    [SHEET_NAME_TASK]: {
      kind: 'tasks',
      title: SHEET_NAME_TASK,
      width: 8,
      textColumns: [1, 2, 3, 5, 6, 7, 8],
      dateColumns: [4],
      // 番号（TaskID）の無い行は、アプリの一覧に出ない。行の中身そのものを鍵にして見分ける
      keyOf: texts => texts[0].trim() || '\u0002' + JSON.stringify(texts),
      rowKeyOf: texts => texts[0].trim() || '\u0002' + JSON.stringify(texts),
      looseKeysOf: [
        texts => texts[0].trim(),
        texts => texts[1].trim() // 番号が消えた・書きかえられた
      ]
    }
  };
}

/** 表の1行を、控えと同じ文字の配列にします。日付は "yyyy-MM-dd"。 */
function ocTableTexts_(table, row) {
  const texts = [];
  for (let index = 0; index < table.width; index++) {
    const value = (row || [])[index];
    const isDate = typeof value === 'number' && table.dateColumns.indexOf(index + 1) >= 0;
    texts.push(isDate ? ocDayOf_(value).replace(/\//g, '-') : ocText_(value));
  }
  return texts;
}

/** 表のデータ行（2行目から）を、文字の配列にします。何も入っていない行は飛ばします。 */
function ocTableRows_(table, values) {
  return (values || []).slice(1)
    .map(row => ocTableTexts_(table, row))
    .filter(texts => texts.some(text => text !== ''));
}

/**
 * 行を、同じもの（単元・タスク）ごとにまとめます。並びは、はじめに出てきた順です。
 * @returns {Map<string, string[][]>}
 */
function ocGroupRows_(table, rows) {
  const groups = new Map();
  rows.forEach(texts => {
    const key = table.keyOf(texts);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(texts);
  });
  return groups;
}

/** 2つのまとまりが同じ中身か。 */
function ocSameRows_(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

/**
 * 2つの行の並びをくらべて、「同じ行」どうしを組にします。まったく同じ中身の行を先に、残りを
 * `looseKeysOf` の鍵で組にします。同じ鍵の行がいくつもあれば、上から順です。
 * @param {Object} table ocTables_ の1つ
 * @param {string[][]} from
 * @param {string[][]} to
 * @returns {number[]} from の1行ごとに、相手が to の何番目か（0始まり。いなければ -1）
 */
function ocMatchRows_(table, from, to) {
  const partners = new Array(from.length).fill(-1);
  const taken = new Array(to.length).fill(false);
  [texts => JSON.stringify(texts)].concat(table.looseKeysOf).forEach(keyOf => {
    const waiting = new Map(); // 鍵 → まだ相手のいない to の行
    to.forEach((texts, index) => {
      const key = taken[index] ? '' : keyOf(texts);
      if (key) waiting.set(key, (waiting.get(key) || []).concat(index));
    });
    from.forEach((texts, index) => {
      const found = partners[index] < 0 ? waiting.get(keyOf(texts)) : null;
      if (!found || found.length === 0) return;
      partners[index] = found.shift();
      taken[partners[index]] = true;
    });
  });
  return partners;
}

/**
 * アプリの操作の前後と控えから、新しい控えを決めます（読み書きはしません）。
 *
 * アプリの操作で変わったマス（前と後でちがうマス）は、後の内容を控えます。変わらなかったマスは、
 * いまの控えのままにします。同じタスクや同じ単元でも、先生がまだ確かめていない「アプリの外で
 * 変わった所」を、となりの欄を直しただけで確かめたことにしないためです。
 * @param {Object} table ocTables_ の1つ
 * @param {string[][]} mirrorRows いまの控え
 * @param {string[][]} beforeRows 操作の前
 * @param {string[][]} afterRows 操作の後
 * @returns {string[][]} 新しい控え
 */
function ocSettleRows_(table, mirrorRows, beforeRows, afterRows) {
  if (ocSameRows_(mirrorRows, beforeRows)) return afterRows;

  const beforeOf = ocMatchRows_(table, afterRows, beforeRows);
  const mirrorOf = ocMatchRows_(table, beforeRows, mirrorRows);
  const settled = []; // { at: 控えの何番目の行だったか（新しい行は -1）, texts }
  const added = new Set(); // アプリが足した行
  afterRows.forEach((texts, index) => {
    const before = beforeRows[beforeOf[index]];
    const at = before ? mirrorOf[beforeOf[index]] : -1;
    if (!before) added.add(table.rowKeyOf(texts));
    // アプリの外で足されて、まだ確かめていない行は控えない。ただし、アプリでその行を直したのなら、先生は見ている
    if (before && at < 0 && ocSameRows_(before, texts)) return;
    settled.push({
      at: at,
      texts: at < 0 ? texts : texts.map((text, column) => (text === before[column] ? mirrorRows[at][column] : text))
    });
  });

  // アプリの外で消えて、まだ確かめていない行。控えにだけ残っているので、もとの並びへ戻し入れる
  const present = new Set(mirrorOf);
  mirrorRows.forEach((texts, at) => {
    if (present.has(at) || added.has(table.rowKeyOf(texts))) return; // 残っている／アプリで入れ直した
    const above = settled.reduce((found, item, index) => (
      item.at >= 0 && item.at < at && (found < 0 || item.at > settled[found].at) ? index : found), -1);
    let place = above + 1; // その行のすぐ下にアプリが足した行は、同じ単元の続き。あいだに入れると単元が分かれる
    while (place < settled.length && settled[place].at < 0) place++;
    settled.splice(place, 0, { at: at, texts: texts });
  });
  return settled.map(item => item.texts);
}

/**
 * 控えの行を書きかえるまとめ書きを作ります。同じ行は書きません。
 * @param {string} mirrorName 控えのシートの名前
 * @param {number} width 表の幅
 * @param {string[][]} oldRows いまの控え
 * @param {string[][]} newRows 新しい控え
 * @returns {Object[]} writeBlocks_ に渡す形
 */
function ocTableMirrorBlocks_(mirrorName, width, oldRows, newRows) {
  const cells = [];
  const blank = new Array(width).fill('');
  for (let index = 0; index < Math.max(oldRows.length, newRows.length); index++) {
    const next = newRows[index] || blank;
    if (ocSameRows_(oldRows[index] || blank, next)) continue;
    next.forEach((value, column) => cells.push({ row: index + 2, column: column + 1, value: value }));
  }
  return ocBlocks_(mirrorName, cells);
}

/**
 * 単元マスタ・タスクへ書く処理を包みます。前後の内容をくらべ、アプリが変えた分だけを
 * 控えにうつします。控えが無い（まだ作っていない）ときは、そのまま動かします。
 * シートは fn の中で読むこと。先に読んでおくと、ロックを待つあいだにほかの操作で動いた行を、
 * 古い番号のまま書きかえてしまいます。
 *
 * 控えの都合で、先生の操作を止めません。また、操作が途中で失敗したときは、控えにうつしません。
 * 「消してから書く」の途中で止まると、シートから行が消えたままになります。控えまで合わせて
 * しまうと、消えたことを知らせることも、元に戻すこともできなくなります。
 * @param {string} title シートの名前
 * @param {function(): *} fn 書く処理
 * @returns {*} fn の戻り値
 */
function ocTracked_(title, fn) {
  // 同じ先生のほかの操作と重なると、前後のくらべあいが狂うので、ロックの中で動かす
  return ocWithLockIfFree_(() => {
    const watch = ocWatchTable_(title);
    const result = fn();
    ocSettleTable_(watch);
    return result;
  });
}

/**
 * 利用者のロックを取って（取れなければ例外）動かします。中で ocTracked_ などを使ってもよい形です。
 * @param {number} timeoutMs ロックを待つ時間
 * @param {function(): *} fn
 * @returns {*} fn の戻り値
 */
function ocWithLocks_(timeoutMs, fn) {
  const run = () => p3WithUserLock_(timeoutMs, fn);
  // 全員で1冊を使う旧来の形では、データのロック → 利用者のロックの順に取る決まり（12_Performance.gs）
  return tDataLockKind_() === 'user' ? run() : ocWithLockIfFree_(run);
}

/**
 * 単元マスタへ書く処理を、ロック（取れなければ例外）と控えの両方で包みます。
 * @param {number} timeoutMs ロックを待つ時間
 * @param {function(): *} fn 書く処理
 * @returns {*} fn の戻り値
 */
function ocWithUnitMaster_(timeoutMs, fn) {
  return ocWithLocks_(timeoutMs, () => ocTracked_(SHEET_NAME_UNIT_MASTER, fn));
}

/** ocTracked_ の前半: 操作の前の内容と控えを、1回の通信で読みます。 */
function ocWatchTable_(title) {
  const ss = getSs_();
  try {
    const table = ocTables_()[title];
    const mirror = ocMirrorSheet_(ss, title);
    if (!mirror || !ss.peekSheet_(title) || tGetProp_(ocFlagKey_(ss, title)) === 'stale') return null;
    const grids = ss.readSheets_([title, mirror.getName()]);
    if (p2Text_((grids[1][0] || [])[0]) !== OC_MARK_) return null;
    return {
      ss: ss, table: table, mirror: mirror, seen: grids[0],
      beforeRows: ocTableRows_(table, grids[0]),
      mirrorRows: ocTableRows_(table, grids[1])
    };
  } catch (e) {
    // 控えが読めないだけ。シートが本当に読めないなら、このあとの本来の処理が知らせる。
    // 「作りなおす」印は付けない。まだ確かめていない「変わった所」があれば、だまって消えてしまう。
    // このあとアプリで直した所まで「変わった所」に出ることになるが、消えるよりよい
    logError('ocWatchTable_', e);
    return null;
  }
}

/** ocTracked_ の後半: アプリが変えた分だけを、控えにうつします。 */
function ocSettleTable_(watch) {
  if (!watch) return;
  try {
    const cached = watch.ss.peekValues_(watch.table.title);
    if (cached === watch.seen) return; // 何も書かなかった
    const values = cached || watch.ss.readSheets_([watch.table.title])[0];
    const nextRows = ocSettleRows_(watch.table, watch.mirrorRows, watch.beforeRows,
      ocTableRows_(watch.table, values));
    ocWriteTableMirror_(watch.ss, watch.table, watch.mirror, watch.mirrorRows, nextRows);
  } catch (e) {
    logError('ocSettleTable_', e);
    // まだ確かめていない「変わった所」があるなら、控えはそのまま残す（上の ocWatchTable_ と同じ理由）
    if (ocSameRows_(watch.mirrorRows, watch.beforeRows)) ocMarkStale_(watch.ss, watch.table.title);
  }
}

/** 単元マスタ・タスクの控えを、新しい内容にします（足りない行は足す）。 */
function ocWriteTableMirror_(ss, table, mirror, oldRows, newRows) {
  const blocks = ocTableMirrorBlocks_(mirror.getName(), table.width, oldRows, newRows);
  if (blocks.length === 0) return;
  const lacking = newRows.length + 1 - mirror.getMaxRows();
  if (lacking > 0) mirror.insertRowsAfter(mirror.getMaxRows(), lacking + 200);
  ss.writeBlocks_(blocks);
}
