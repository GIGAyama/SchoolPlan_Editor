/**
 * @fileoverview Phase 2: 体感速度・通信効率・週案データ整合性の改善API
 *
 * 既存APIは後方互換のため残し、Webアプリの新しい起動経路からV2 APIを利用します。
 */

const P2_WEEK_READ_KEYS_ = [
  'EVENT', 'PRECLASS', 'MORNING',
  'PERIOD1', 'UNIT1', 'CONTENT1',
  'PERIOD2', 'UNIT2', 'CONTENT2', 'RECESS1',
  'PERIOD3', 'UNIT3', 'CONTENT3',
  'PERIOD4', 'UNIT4', 'CONTENT4', 'RECESS2',
  'PERIOD5', 'UNIT5', 'CONTENT5',
  'PERIOD6', 'UNIT6', 'CONTENT6',
  'AFTERSCHOOL', 'HOMEWORK', 'ITEMS'
];

const P2_REQUIRED_WRITE_KEYS_ = [
  'DATE', 'EVENT', 'MORNING',
  'PERIOD1', 'UNIT1', 'CONTENT1',
  'PERIOD2', 'UNIT2', 'CONTENT2',
  'PERIOD3', 'UNIT3', 'CONTENT3',
  'PERIOD4', 'UNIT4', 'CONTENT4',
  'PERIOD5', 'UNIT5', 'CONTENT5',
  'PERIOD6', 'UNIT6', 'CONTENT6',
  'AFTERSCHOOL', 'HOMEWORK', 'ITEMS'
];

// 画面から届く月曜日の日付の形
const P2_MONDAY_RULE_ = { type: 'string', required: true, pattern: /^\d{4}\/\d{1,2}\/\d{1,2}$/ };

function p2WeekDateStrings_(mondayDateStr) {
  const monday = parseDate_(mondayDateStr);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return formatDate(d);
  });
}

function p2GroupConsecutiveNumbers_(numbers) {
  const sorted = [...new Set((numbers || []).filter(n => Number.isFinite(n)))].sort((a, b) => a - b);
  const groups = [];
  for (const n of sorted) {
    const last = groups[groups.length - 1];
    if (!last || n !== last[last.length - 1] + 1) groups.push([n]);
    else last.push(n);
  }
  return groups;
}

/**
 * 列マップが指す最も右の列（1始まり）を返します。
 * 週案が読み書きするのはこの範囲までなので、行を読む幅にも使います。
 * @param {Object} cols 列マップ
 * @returns {number}
 */
function p2MappedWidth_(cols) {
  return Object.keys(cols || {})
    .reduce((max, key) => Math.max(max, Number(cols[key]) || 0), 1);
}

/**
 * 「日付 → 行番号」の対応を覚えておく場所（利用者ごと）。
 * 中身は { id: スプレッドシートのID, runs: { シート名: [先頭の日付, その行番号, 続く行数] } }。
 *
 * 以前は6時間で消えるキャッシュに置いていたので、毎朝いちばん最初の起動だけが、日付の列を
 * 読み直すぶん遅かった。プロパティなら消えず、起動のときに全部まとめて読んであるので、
 * 見るための通信も要らない。
 */
const UP_KEY_CALENDAR_RUNS = 'up_calendarRuns';

/** 覚えている並びを、シートごとに返します（ほかのスプレッドシートのものなら、無いのと同じ）。 */
function p2CalendarRuns_(sheet) {
  try {
    const saved = JSON.parse(tGetUserProp_(UP_KEY_CALENDAR_RUNS) || 'null');
    if (saved && saved.id === sheet.getParent().getId() && saved.runs) return saved.runs;
  } catch (e) { /* 読めなければ、覚えていないのと同じ */ }
  return {};
}

/**
 * このシートの並びを覚えます。run が null なら忘れます。
 * 前と同じなら書きません（年度の外の週を開くたびに、書き直すことになるため）。
 */
function p2StoreCalendarRun_(sheet, run) {
  const runs = p2CalendarRuns_(sheet);
  const name = sheet.getName();
  const next = run ? [run.firstDate, run.firstRow, run.count] : undefined;
  if (JSON.stringify(runs[name]) === JSON.stringify(next)) return;
  if (next) runs[name] = next;
  else delete runs[name];
  try {
    tSetProp_(UP_KEY_CALENDAR_RUNS, JSON.stringify({ id: sheet.getParent().getId(), runs: runs }));
  } catch (e) { /* 覚えられなくても、走査すれば同じ結果になる */ }
}

/**
 * 年間カレンダーの並びを覚えておきます。
 *
 * データベースの日付列は「2行目から1日ずつ連続」で作られます
 * （`initializeNewDatabase_` / `generateAnnualCalendar`）。であれば、
 * 先頭の日付と行番号さえ分かれば、任意の日付の行番号は引き算で出せます。
 * 覚えておけば、週を開くたびに日付列（370行）を読む必要がなくなります。
 *
 * ただし、シート全体が1本の並びになっているとは限りません。`generateAnnualCalendar` は
 * 既存の行数が370行を超えていると**超えた分をそのまま残す**ため、前年度の日付が下に
 * 居座ることがあります。手で行を足した場合も同じです。
 *
 * そこで「いちばん長く続いている範囲」だけを覚えます。シート全体がひと続きで
 * なければ諦める、という作りだと、たった1行の乱れで週の読み込みが常に
 * 日付列の全走査に戻ってしまいます。
 *
 * 覚えた範囲を使うときは、読んだ行の日付を必ず突き合わせます
 * （`p2ReadRowsByRememberedCalendar_`）。覚え違いがあっても、走査し直すだけです。
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {Array<{dateStr: string, rowNumber: number}>} scanned 走査で分かった対応（行番号昇順）
 */
function p2RememberCalendar_(sheet, scanned) {
  p2StoreCalendarRun_(sheet, p2LongestCalendarRun_(scanned));
}

/**
 * 「行番号も日付も1ずつ進む」がいちばん長く続く範囲を返します。
 * 2行に満たなければ null（引き算で行番号を出す意味がないため）。
 * @param {Array<{dateStr: string, rowNumber: number}>} scanned 行番号昇順
 * @returns {?{firstDate: string, firstRow: number, count: number}}
 */
function p2LongestCalendarRun_(scanned) {
  const list = scanned || [];
  if (list.length < 2) return null;

  const followsPrevious = (previous, current) => {
    if (!previous || current.rowNumber !== previous.rowNumber + 1) return false;
    const expected = new Date(parseDate_(previous.dateStr).getTime());
    expected.setDate(expected.getDate() + 1);
    return formatDate(expected) === current.dateStr;
  };

  let best = null;
  let startIndex = 0;
  for (let index = 1; index <= list.length; index++) {
    if (index < list.length && followsPrevious(list[index - 1], list[index])) continue;
    const length = index - startIndex;
    if (length >= 2 && (!best || length > best.count)) {
      best = {
        firstDate: list[startIndex].dateStr,
        firstRow: list[startIndex].rowNumber,
        count: length
      };
    }
    startIndex = index;
  }
  return best;
}

/** 覚えている並びから、日付に対応する行番号を出します。分からなければ null。 */
function p2GuessRowNumbers_(sheet, dateStrs) {
  const [firstDate, firstRow, count] = p2CalendarRuns_(sheet)[sheet.getName()] || [];
  if (!firstDate || !firstRow) return null;

  const firstTime = parseDate_(firstDate).getTime();
  const guessed = new Map();
  for (const dateStr of dateStrs) {
    const offset = Math.round((parseDate_(dateStr).getTime() - firstTime) / 86400000);
    // **1日でも範囲の外に出たら、この週は覚えている並びで扱わない。**
    // 一部だけ返すと、残りの日は「DBに無い日」として扱われ、入力できたはずの日が
    // 保存されないまま「保存しました」になる。覚えている範囲の端の週で起きる。
    if (offset < 0 || offset >= count) return null;
    guessed.set(dateStr, firstRow + offset);
  }
  return guessed.size > 0 ? guessed : null;
}

/** 覚えている並びを捨てます（カレンダーを作り直したときなど）。 */
function p2ForgetCalendar_(sheet) {
  p2StoreCalendarRun_(sheet, null);
}

/**
 * 覚えている並びで対象週の行を読み、日付が合っているか確かめます。
 *
 * **合っていなければ何も返しません。** 行が動いていた場合に、別の日の行を
 * その週の内容として読み書きしてしまうと取り返しがつかないためです。
 * 呼び出し側は従来どおり日付列を走査し直します。
 *
 * @returns {?Object} 確かめられた rowState。合わなければ null
 */
function p2ReadRowsByRememberedCalendar_(sheet, cols, dateStrs) {
  const guessed = p2GuessRowNumbers_(sheet, dateStrs);
  if (!guessed) return null;

  const lastColumn = p2MappedWidth_(cols);
  const rowNumbers = [...guessed.values()].sort((a, b) => a - b);
  const rowByNumber = new Map();
  for (const group of p2GroupConsecutiveNumbers_(rowNumbers)) {
    const values = sheet.getRange(group[0], 1, group.length, lastColumn)
      .getValues({ dateColumns: [cols.DATE] });
    values.forEach((row, offset) => rowByNumber.set(group[0] + offset, row));
  }

  const rowByDate = new Map();
  for (const [dateStr, rowNumber] of guessed) {
    const row = rowByNumber.get(rowNumber);
    const actual = row ? row[cols.DATE - 1] : null;
    // 覚えていた行に、期待した日付が入っているか
    if (!(actual instanceof Date) || formatDate(actual) !== dateStr) return null;
    rowByDate.set(dateStr, row);
  }

  return { lastColumn, rowNumbers, rowNumberByDate: guessed, rowByNumber, rowByDate };
}

/**
 * 対象週を読むのに要る範囲を、1回の通信でまとめて取っておきます。
 *
 * 見出し行と、対象週の行。行番号は覚えている並びから引けるので、
 * 読む前から分かります。GAS の待ち時間はほぼ往復の回数で決まるため、
 * 分かっているものは先にまとめて取ってしまうのが効きます。
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string[]} dateStrs 対象週の日付
 */
function p2PrefetchWeek_(sheet, dateStrs) {
  // 行はまるごと読む（列の数は聞かない。理由は 00_config.gs の scanDbHeaderForSheet_）
  const wholeRows = (row, numRows) => ({ row: row, column: 1, numRows: numRows, numColumns: Infinity });
  const specs = [wholeRows(1, 1)];
  const guessed = p2GuessRowNumbers_(sheet, dateStrs);
  if (guessed) {
    for (const group of p2GroupConsecutiveNumbers_([...guessed.values()])) {
      specs.push(wholeRows(group[0], group.length));
    }
  }
  try {
    sheet.prefetchRanges(specs);
  } catch (e) {
    // 覚えている並びの行が、いまのシートにはもう無い（年度の終わりの行を、シートで消したあと）。
    // 並びを忘れれば、続く読み取りが日付の列から調べ直す
    if (!guessed || !ocIsMissingRangeError_(e)) throw e;
    p2ForgetCalendar_(sheet);
  }
}

/**
 * 対象週の行を読みます。
 *
 * 覚えている並びが使えれば日付列（370行）を読まずに済みます。読んだ行の日付が
 * 食い違ったら、日付列を走査し直して、覚え直します。
 * **食い違ったまま進むことはありません**（別の日の行を読み書きしてしまうため）。
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {Object} cols 列マップ
 * @param {string[]} dateStrs 対象週の日付
 * @returns {Object} rowState
 */
function p2LoadWeekRows_(sheet, cols, dateStrs) {
  return p2ReadRowsByRememberedCalendar_(sheet, cols, dateStrs)
    || p2ReadRowsForDates_(sheet, cols, dateStrs);
}

/**
 * 日付列だけを先に読み、対象日の行だけを取得します。
 * 年間DB全体を全列読み込む従来方式を避けます。
 */
function p2ReadRowsForDates_(sheet, cols, dateStrs) {
  // getLastRow() / getLastColumn() は「データのある最終行・列」なので、
  // 呼ぶとシート全体の読み込みが走る。年間1枚のシートで1週を出すのに
  // 全部を運ぶことになるため、ここでは使わない。
  const lastColumn = p2MappedWidth_(cols);
  const wanted = new Set(dateStrs);
  const rowNumberByDate = new Map();

  // 日付列を末尾まで読む。日付列であることは見出しから分かっているので、
  // 表示形式を調べに行かせない。
  const dateValues = sheet.getValuesToEnd(2, cols.DATE, 1, { dateColumns: [cols.DATE] });
  const allScanned = [];
  const seen = new Set();
  dateValues.forEach((row, index) => {
    const value = row[0];
    if (!(value instanceof Date)) return;
    const dateStr = formatDate(value);
    // 同じ日付の行が2つ以上あるときは、いつも上の行を使う。下の行まで覚えてしまうと、
    // 覚えた並びで読んだときだけ下の行が出て、開くたびに中身が変わって見える
    if (seen.has(dateStr)) return;
    seen.add(dateStr);
    allScanned.push({ dateStr, rowNumber: index + 2 });
    if (wanted.has(dateStr)) rowNumberByDate.set(dateStr, index + 2);
  });

  const rowNumbers = [...rowNumberByDate.values()].sort((a, b) => a - b);
  const rowByNumber = new Map();
  const rowByDate = new Map();

  for (const group of p2GroupConsecutiveNumbers_(rowNumbers)) {
    const startRow = group[0];
    const values = sheet.getRange(startRow, 1, group.length, lastColumn)
      .getValues({ dateColumns: [cols.DATE] });
    values.forEach((row, offset) => rowByNumber.set(startRow + offset, row));
  }

  rowNumberByDate.forEach((rowNumber, dateStr) => {
    const row = rowByNumber.get(rowNumber);
    if (row) rowByDate.set(dateStr, row);
  });

  // 次からは日付列を読まずに済むよう、並びを覚えておく
  p2RememberCalendar_(sheet, allScanned);

  return { lastColumn, rowNumbers, rowNumberByDate, rowByNumber, rowByDate };
}

/**
 * 書き込んだあと、対象の行だけを読み直します。
 *
 * スプレッドシートは書き込んだ値を解釈し直す（"1/3" は日付に、"007" は 7 になる）ため、
 * 保存後のリビジョンは「送った値」ではなく「シートに実際に入った値」から求める必要が
 * あります。日付と行番号の対応はもう分かっているので、日付列は読み直しません。
 *
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet 対象シート
 * @param {Object} cols 列マップ
 * @param {Object} rowState p2ReadRowsForDates_ の戻り値
 * @returns {Object} 読み直した rowState（同じ形）
 */
function p2RereadRows_(sheet, cols, rowState) {
  const lastColumn = p2MappedWidth_(cols);
  const rowByNumber = new Map();
  for (const group of p2GroupConsecutiveNumbers_(rowState.rowNumbers)) {
    const startRow = group[0];
    const values = sheet.getRange(startRow, 1, group.length, lastColumn)
      .getValues({ dateColumns: [cols.DATE] });
    values.forEach((row, offset) => rowByNumber.set(startRow + offset, row));
  }
  const rowByDate = new Map();
  rowState.rowNumberByDate.forEach((rowNumber, dateStr) => {
    const row = rowByNumber.get(rowNumber);
    if (row) rowByDate.set(dateStr, row);
  });
  return {
    lastColumn,
    rowNumbers: rowState.rowNumbers,
    rowNumberByDate: rowState.rowNumberByDate,
    rowByNumber,
    rowByDate
  };
}

/**
 * 読み込み済みの行状態から週7日分のdayオブジェクトを構築します。
 * getWeeklyPlanDataV2 と保存時のスナップショット用 beforeDays の双方で使用します。
 */
/**
 * セルの値を、画面へ返す文字列にします。
 *
 * 以前は `String(value || '')` としていたため、数の 0 と真偽値の false が空文字になり、
 * 画面では空欄に見えていた（シートには値があるのに、次の保存で空欄として上書きされる）。
 * 週案の欄はいまは打ったとおりの文字で書くが、過去に数や真偽値として入ったセルや、
 * 先生がスプレッドシートで直接打ったセルは残っているので、落とさずに文字にする。
 * 真偽値は、スプレッドシートに見えているとおり TRUE / FALSE にする。
 * @param {*} value
 * @returns {string}
 */
function p2Text_(value) {
  if (value === null || value === undefined) return '';
  if (value === true) return 'TRUE';
  if (value === false) return 'FALSE';
  return String(value);
}

function p2BuildWeekDays_(rowState, dbCols, weekDateStrs, holidayMap) {
  const dayLabels = ['月', '火', '水', '木', '金', '土', '日'];
  const holidays = holidayMap || {};
  return weekDateStrs.map((dateStr, index) => {
    const row = rowState.rowByDate.get(dateStr);
    return {
      date: dateStr,
      dayLabel: dayLabels[index],
      holiday: holidays[dateStr] || '',
      event: p2Text_(p2Cell_(row, dbCols, 'EVENT')),
      preclass: p2Text_(p2Cell_(row, dbCols, 'PRECLASS')),
      morning: p2Text_(p2Cell_(row, dbCols, 'MORNING')),
      periods: [1, 2, 3, 4, 5, 6].map(n => ({
        subject: p2Text_(p2Cell_(row, dbCols, 'PERIOD' + n)),
        unit: p2Text_(p2Cell_(row, dbCols, 'UNIT' + n)),
        content: p2Text_(p2Cell_(row, dbCols, 'CONTENT' + n))
      })),
      recess1: p2Text_(p2Cell_(row, dbCols, 'RECESS1')),
      recess2: p2Text_(p2Cell_(row, dbCols, 'RECESS2')),
      afterschool: p2Text_(p2Cell_(row, dbCols, 'AFTERSCHOOL')),
      homework: p2Text_(p2Cell_(row, dbCols, 'HOMEWORK')),
      items: p2Text_(p2Cell_(row, dbCols, 'ITEMS')),
      reflection: p2Text_(p2Cell_(row, dbCols, 'REFLECTION')),
      reflectionStatus: p2Text_(p2Cell_(row, dbCols, 'REFLECTION_STATUS')).trim(),
      found: !!row
    };
  });
}

// 単元・学習内容だけを書き換える処理（一括自動入力・単元のずらし）が使う列。
const P2_UNIT_CONTENT_KEYS_ = [
  'UNIT1', 'CONTENT1', 'UNIT2', 'CONTENT2', 'UNIT3', 'CONTENT3',
  'UNIT4', 'CONTENT4', 'UNIT5', 'CONTENT5', 'UNIT6', 'CONTENT6'
];

/**
 * シート全体を読んだ配列から、変更した行の指定列だけを書き戻します。
 *
 * シート全体を丸ごと書き戻すと、曜日・週番号などの数式列が計算結果の静的な値に
 * 置き換わり、さらに書き換えていない列まで「読んだ時点の値」で上書きしてしまう
 * （読み込み中に他から入った変更が消える）。
 *
 * @param {Array[]} dbData シート全体の値（0始まり・先頭がヘッダー行）
 * @param {number[]} changedRowNumbers 1始まりの行番号
 * @param {string[]} writeKeys 書き戻す論理列キー
 */
function p2WriteRowsFromSheetArray_(sheet, cols, dbData, changedRowNumbers, writeKeys) {
  const unique = [...new Set(changedRowNumbers)].sort((a, b) => a - b);
  if (unique.length === 0) return;
  const rowByNumber = new Map();
  unique.forEach(rowNumber => rowByNumber.set(rowNumber, dbData[rowNumber - 1]));
  // 同じ日付の行が2つあるとき、アプリが読むのは上の行。その行だけを日付に結びつける
  const rowNumberByDate = new Map();
  for (let index = 1; index < dbData.length; index++) {
    const date = dbData[index][cols.DATE - 1];
    const dateStr = date instanceof Date ? formatDate(date) : '';
    if (dateStr && !rowNumberByDate.has(dateStr)) rowNumberByDate.set(dateStr, index + 1);
  }
  p2WriteChangedWeekRows_(sheet, cols, { rowByNumber, rowNumberByDate }, unique, writeKeys);
}

function p2Cell_(row, cols, key) {
  const col = cols[key];
  if (!row || !col) return '';
  const value = row[col - 1];
  return value === null || value === undefined ? '' : value;
}

function p2AssertWritableSchema_(cols, sheetName) {
  const missing = P2_REQUIRED_WRITE_KEYS_.filter(key => !cols[key]);
  if (missing.length > 0) {
    const headings = missing.map(key => Object.keys(DB_HEADER_KEY_MAP_).find(name => DB_HEADER_KEY_MAP_[name] === key));
    throw new Error(`シート「${sheetName}」の1行目に、「${headings.join('」「')}」の見出しが見つかりません。`
      + 'スプレッドシートを開いて、見出しを元の名前に戻してください。');
  }
}

/**
 * 起動時の重要データを1回の通信で返します。
 * 初期表示に不要な時数・設定・タスク・振り返りは遅延取得します。
 */
function getAppBootstrapV2(options) {
  const startedAt = Date.now();
  try {
    const tenant = getTenantStatus();
    if (tenant && tenant.success && tenant.linked === false) {
      return { success: true, tenant, linked: false, elapsedMs: Date.now() - startedAt };
    }

    const mondayStr = getTodaysMondayStr();
    // 週案が早く出るように、起動では、すぐに要るものだけを読む。単元マスタは画面があとから取りに来る。
    // すぐ隣の週は、同じ1回の通信で読めるので、いっしょに返す（開いてすぐ、めくられることが多い）。
    const quick = !!(options && options.quick);
    const plans = quick
      ? getWeeklyPlansV2([mondayStr, p2ShiftWeek_(mondayStr, 1), p2ShiftWeek_(mondayStr, -1)]) : null;
    const weeklyPlan = !quick ? getWeeklyPlanDataV2(mondayStr) : plans.success ? plans.weeks[0] : plans;
    const masterData = quick ? null : getUnitMasterForSuggest();
    const multiClass = getMultiClassSettings();

    return {
      success: true,
      linked: true,
      tenant,
      now: Date.now(), // 端末の時計が合っているかを、画面が調べる（App_Js_14_MultiClass の isClockRight）
      mondayStr,
      weeklyPlan,
      nearWeeks: plans && plans.success ? plans.weeks.slice(1) : [],
      masterData,
      multiClass,
      settings: quick ? p2SettingsForStart_() : null,
      elapsedMs: Date.now() - startedAt,
      // 内訳（Sheets API を何回叩き、合計何ミリ秒待ったか）。
      // elapsedMs との差が GAS 側の処理時間になる。
      performance: Object.assign({ api: 'bootstrap', elapsedMs: Date.now() - startedAt },
        sheetsFetchStats_())
    };
  } catch (e) {
    logError('getAppBootstrapV2', e);
    return { success: false, error: e.message, elapsedMs: Date.now() - startedAt };
  }
}

/**
 * 初期描画後に必要なデータを1回の通信で返します。
 */
function getDeferredBootstrapV2() {
  const startedAt = Date.now();
  const safeCall = function (name, fn) {
    try {
      return fn();
    } catch (e) {
      logError('getDeferredBootstrapV2:' + name, e);
      return { success: false, error: e.message };
    }
  };

  return {
    success: true,
    tasks: safeCall('tasks', () => getTasksFromWebApp()),
    reflection: safeCall('reflection', () => getTodayReflectionStatus()),
    setup: safeCall('setup', () => getSetupStatus()),
    // Classroom への自動投稿ができなかったときの知らせ（プロパティを読むだけ）
    autoPost: safeCall('autoPost', () => getAutoPostStatus_()),
    // アプリの外で変わった所を調べるのが、はじめてか（画面が、調べはじめる時を決める）
    firstOutsideCheck: safeCall('firstOutsideCheck', () => ocIsFirstTime_()),
    elapsedMs: Date.now() - startedAt
  };
}

/** 起動の答えに添える設定（学年など）。プロパティを読むだけで、通信は増えない。読めなくても起動は止めない。 */
function p2SettingsForStart_() {
  try {
    return getAppSettings();
  } catch (e) {
    return null;
  }
}

/** 何週か前後の月曜日（"yyyy/MM/dd"）。 */
function p2ShiftWeek_(mondayDateStr, weeks) {
  const monday = parseDate_(mondayDateStr);
  monday.setDate(monday.getDate() + weeks * 7);
  return formatDate(monday);
}

/** 列マップ。振り返りの列が無ければ足す（足せなくても、週案は読めるようにする）。 */
function p2ColumnsForWeek_() {
  try {
    return ensureReflectionColumns_();
  } catch (colErr) {
    logError('振り返り列の確認', colErr);
    return getDbColumns();
  }
}

/** 読んだ行から、画面へ返す1週ぶんの答えを組み立てます。 */
function p2WeekAnswer_(sheet, mondayDateStr, rows, dbCols) {
  const weekDateStrs = p2WeekDateStrings_(mondayDateStr);
  const mondayRow = rows.rowByDate.get(mondayDateStr);
  const sundayRow = rows.rowByDate.get(weekDateStrs[6]);
  const weekRows = weekDateStrs.map(dateStr => rows.rowByDate.get(dateStr)).filter(Boolean);
  return {
    success: true,
    days: p2BuildWeekDays_(rows, dbCols, weekDateStrs, getHolidayMap_()),
    mondayDateStr,
    // どの学級の週か。ほかのタブで学級を切り替えたあとに届くと、別の学級の週になっている
    sheetName: sheet.getName(),
    weekNum: mondayRow && dbCols.WEEK_NUM ? (mondayRow[dbCols.WEEK_NUM - 1] || '?') : '?',
    revision: computeWeekRevision_(weekRows, dbCols, weekDateStrs),
    weekSummary: sundayRow && dbCols.REFLECTION ? readWeekSummaryFromRow_(sundayRow, dbCols) : ''
  };
}

/**
 * 対象週7日分だけを読み込む週案取得API。
 */
function getWeeklyPlanDataV2(mondayDateStr) {
  const startedAt = Date.now();
  try {
    validateParams_({ mondayDateStr }, { mondayDateStr: P2_MONDAY_RULE_ });

    const dbSheet = getDbSheet_(getSs_());
    if (!dbSheet) throw new Error(dbSheetMissingMessage_());

    // 見出しと対象週の行を1回でまとめて取る（以降の読み取りは通信なしで済む）
    const weekDateStrs = p2WeekDateStrings_(mondayDateStr);
    p2PrefetchWeek_(dbSheet, weekDateStrs);

    const dbCols = p2ColumnsForWeek_();
    const rows = p2LoadWeekRows_(dbSheet, dbCols, weekDateStrs);
    return Object.assign(p2WeekAnswer_(dbSheet, mondayDateStr, rows, dbCols), {
      performance: Object.assign({
        api: 'v2',
        rowsRead: rows.rowNumbers.length,
        elapsedMs: Date.now() - startedAt
      }, sheetsFetchStats_())
    });
  } catch (e) {
    logError('getWeeklyPlanDataV2', e);
    return { success: false, error: e.message, performance: { api: 'v2', elapsedMs: Date.now() - startedAt } };
  }
}

// 1回にまとめて読む週の数の上限。画面が頼むのは、出ている週と前後4週の9週まで。
const P2_WEEKS_PER_CALL_ = 12;

/**
 * [Web API] いくつかの週を、**1回の通信で**まとめて読みます。
 *
 * 画面が、出ている週の前後を先に用意しておくために呼びます。1週ずつの中身は
 * getWeeklyPlanDataV2 の答えと同じです。
 *
 * 先頭の週は、先生がいま待っている週なので、かならず返します。ほかの週は、年間カレンダーの
 * 外にかかるものだけ、返さずに `skipped` に入れます。行があるかどうかは、日付の列を
 * 読み直さないと分からず、先に用意しておくだけのために、そこまで通信を増やしたくないためです
 * （その週を開いたときに、画面があらためて頼みます）。
 *
 * @param {string[]} mondayDateStrs 月曜日の日付（"yyyy/MM/dd"）。先頭がいちばん要る週
 * @returns {{success: boolean, sheetName: string, weeks: Object[], skipped: string[]}}
 */
function getWeeklyPlansV2(mondayDateStrs) {
  const startedAt = Date.now();
  try {
    validateParams_({ mondayDateStrs }, { mondayDateStrs: { required: true, isArray: true } });
    const mondays = [...new Set(mondayDateStrs)].slice(0, P2_WEEKS_PER_CALL_);
    if (mondays.length === 0) throw new Error('読み込む週が指定されていません。');
    mondays.forEach(mondayDateStr => validateParams_({ mondayDateStr }, { mondayDateStr: P2_MONDAY_RULE_ }));

    const dbSheet = getDbSheet_(getSs_());
    if (!dbSheet) throw new Error(dbSheetMissingMessage_());

    const datesOf = list => [].concat(...list.map(p2WeekDateStrings_));
    const isKnown = monday => !!p2GuessRowNumbers_(dbSheet, p2WeekDateStrings_(monday));
    // 先頭の週の行が分からなければ、どのみち日付の列を読む。そのときは全部の週がいちどに分かる
    const wanted = isKnown(mondays[0]) ? mondays.filter(isKnown) : mondays;

    p2PrefetchWeek_(dbSheet, datesOf(wanted));
    const dbCols = p2ColumnsForWeek_();
    const rows = p2LoadWeekRows_(dbSheet, dbCols, datesOf(wanted));
    return {
      success: true,
      sheetName: dbSheet.getName(),
      weeks: wanted.map(monday => p2WeekAnswer_(dbSheet, monday, rows, dbCols)),
      skipped: mondays.filter(monday => wanted.indexOf(monday) === -1),
      performance: Object.assign({
        api: 'weeks',
        rowsRead: rows.rowNumbers.length,
        elapsedMs: Date.now() - startedAt
      }, sheetsFetchStats_())
    };
  } catch (e) {
    logError('getWeeklyPlansV2', e);
    return { success: false, error: e.message, performance: { api: 'weeks', elapsedMs: Date.now() - startedAt } };
  }
}

/** 週番号（第N週）の行をさがし、その週の月曜日を返します。無ければ空文字。 */
function p2MondayOfWeekNumber_(weekNum) {
  const { cols, data } = readWholePlan_();
  const row = data.slice(1).find(cells => cells[cols.WEEK_NUM - 1] == weekNum && cells[cols.DATE - 1] instanceof Date);
  return row ? formatDate(getMondayOfWeek(row[cols.DATE - 1])) : '';
}

/**
 * [Web API] 週番号（第N週）の週を、すぐ前後の週といっしょに返します。
 *
 * 番号をさがすのにシートをまるごと読むので、週の中身はそこから切り出せます（通信は1回のまま）。
 * @param {number|string} weekNum 週番号
 * @returns {Object} getWeeklyPlansV2 と同じ形（先頭がその週）。見つからなければ weeks が空
 */
function getWeekByNumberV2(weekNum) {
  try {
    const monday = p2MondayOfWeekNumber_(weekNum);
    if (!monday) return { success: true, weeks: [], skipped: [] };
    return getWeeklyPlansV2([monday, p2ShiftWeek_(monday, 1), p2ShiftWeek_(monday, -1)]);
  } catch (e) {
    logError('getWeekByNumberV2', e);
    return { success: false, error: e.message };
  }
}

/**
 * 行の1マスに、画面から届いた値を入れます。変わったら true を返します。
 *
 * 「変わったか」は、画面へ渡したときと同じ文字（p2Text_）どうしで比べる。スプレッドシートで
 * 直接打たれたマスには、数や日付として入っているものがあり（「4-2」は日付になる）、画面には
 * 文字にして渡している。値のまま比べると、先生がさわっていなくても「変わった」ことになり、
 * 日付のマスが「Thu Apr 02 2026 …」という文字に固まってしまう。
 */
function p2SetRowValue_(row, cols, key, value) {
  const col = cols[key];
  if (!col) return false;
  const normalized = value === null || value === undefined ? '' : value;
  if (p2Text_(row[col - 1]) === p2Text_(normalized)) return false;
  row[col - 1] = normalized;
  return true;
}

function p2ApplyDayToRow_(row, cols, day) {
  let changed = false;
  changed = p2SetRowValue_(row, cols, 'EVENT', day.event || '') || changed;
  if (cols.PRECLASS) changed = p2SetRowValue_(row, cols, 'PRECLASS', day.preclass || '') || changed;
  changed = p2SetRowValue_(row, cols, 'MORNING', day.morning || '') || changed;

  for (let n = 1; n <= 6; n++) {
    const period = (day.periods && day.periods[n - 1]) || {};
    changed = p2SetRowValue_(row, cols, 'PERIOD' + n, period.subject || '') || changed;
    changed = p2SetRowValue_(row, cols, 'UNIT' + n, period.unit || '') || changed;
    changed = p2SetRowValue_(row, cols, 'CONTENT' + n, period.content || '') || changed;
  }

  if (cols.RECESS1) changed = p2SetRowValue_(row, cols, 'RECESS1', day.recess1 || '') || changed;
  if (cols.RECESS2) changed = p2SetRowValue_(row, cols, 'RECESS2', day.recess2 || '') || changed;
  changed = p2SetRowValue_(row, cols, 'AFTERSCHOOL', day.afterschool || '') || changed;
  changed = p2SetRowValue_(row, cols, 'HOMEWORK', day.homework || '') || changed;
  changed = p2SetRowValue_(row, cols, 'ITEMS', day.items || '') || changed;
  return changed;
}

/** その日に、週案の文字が1つでも書いてあるか。 */
function p2DayHasText_(day) {
  return [day.event, day.preclass, day.morning, day.recess1, day.recess2, day.afterschool, day.homework, day.items]
    .concat(...(day.periods || []).map(p => (p ? [p.subject, p.unit, p.content] : [])))
    .some(value => value !== null && value !== undefined && String(value).trim() !== '');
}

/** 画面には欄があるのに、シートに列が無くて、書いた文字を入れられない所の名前（「登校前」など）。 */
function p2HeadingsWithoutColumn_(days, cols) {
  return [['PRECLASS', 'preclass'], ['RECESS1', 'recess1'], ['RECESS2', 'recess2']]
    .filter(([key, field]) => !cols[key] && days.some(day => day && String(day[field] || '').trim() !== ''))
    .map(([key]) => ocKeyLabel_(key));
}

/** 「12/24(木)、12/25(金)」の形にします。多いときは「4/5(月) など 7日」。 */
function p2DateLabels_(dateStrs) {
  const label = dateStr => {
    const date = parseDate_(dateStr);
    return `${date.getMonth() + 1}/${date.getDate()}(${'日月火水木金土'.charAt(date.getDay())})`;
  };
  return dateStrs.length > 3
    ? `${label(dateStrs[0])} など ${dateStrs.length}日`
    : dateStrs.map(label).join('、');
}

/**
 * 変えた行の、**変えたマスだけ**を書きます。
 *
 * 行ごと書くと、曜日・週番号などの数式がただの値になり、さらに、同じ日の別の欄に
 * アプリの外（スプレッドシートを直接なおした先生やAI）で入った内容まで、読んだときの
 * 古い値で消してしまう。読んだときの値と文字でくらべ、ちがうマスだけを書く。
 *
 * @param {Object} rowState 日付と行の対応（p2LoadWeekRows_ などの戻り値）。行の配列は、
 *   呼び出し側が新しい値に書きかえてあるもの
 * @param {number[]} changedRowNumbers 1始まりの行番号
 * @param {string[]} [writeKeys] 書き戻す論理列キー。省略時は週案の入力列すべて。
 * @returns {boolean} 手元の行の値が、シートに実際に入った値と同じだと言い切れるか
 *   （false なら、呼び出し側が p2RereadRows_ で読み直す）
 */
function p2WriteChangedWeekRows_(sheet, cols, rowState, changedRowNumbers, writeKeys) {
  if (changedRowNumbers.length === 0) return true;

  const keys = (writeKeys || P2_WEEK_READ_KEYS_).filter(key => cols[key]);
  const dateByRowNumber = new Map();
  (rowState.rowNumberByDate || new Map()).forEach((rowNumber, dateStr) => dateByRowNumber.set(rowNumber, dateStr));

  const cells = [];
  for (const group of p2GroupConsecutiveNumbers_(changedRowNumbers)) {
    // 読んだときの値。直前に読んだ範囲なので、手元に残っていて通信は起きない
    const before = sheet.getRange(group[0], 1, group.length, p2MappedWidth_(cols))
      .getValues({ dateColumns: [cols.DATE] });
    group.forEach((rowNumber, offset) => {
      const row = rowState.rowByNumber.get(rowNumber);
      keys.forEach(key => {
        const index = cols[key] - 1;
        if (p2Text_(row[index]) === p2Text_(before[offset][index])) return;
        cells.push({
          dateStr: dateByRowNumber.get(rowNumber) || '',
          rowNumber: rowNumber, key: key, value: row[index]
        });
      });
    });
  }
  return ocWritePlanCells_(sheet, cols, cells);
}

/**
 * [Web API] 対象週7日分だけを書き込む週案保存API。
 *
 * 保存前スナップショットと監査ログは必ず作成される。省略できるのはサーバ内部の
 * 復元処理だけで、その経路はクライアントから呼べない saveWeeklyPlanWeek_ を使う。
 *
 * @param {string} [expectedSheetName] 先生が書いた学級のシート（p2SheetToSave_）
 */
function saveWeeklyPlanDataV2(mondayDateStr, days, baseRevision, expectedSheetName) {
  return saveWeeklyPlanWeek_(mondayDateStr, days, baseRevision, {
    source: 'web',
    expectedSheetName: expectedSheetName
  });
}

/**
 * 週案を保存するシートを返します。
 *
 * 保存は裏で送るので、学級を切り替えたあとに、前の学級で書いた内容が届くことがあります。
 * いまの学級のシートへ書くと、その学級の週案を壊します。先生が書いた学級のシートへ書きます。
 * @param {string} [sheetName] 先生が書いた学級のシートの名前。省けば、いまの学級
 * @returns {Object|null} その学級がもう無ければ null
 */
function p2SheetToSave_(ss, sheetName) {
  const active = getDbSheet_(ss);
  if (!sheetName || (active && active.getName() === sheetName)) return active;
  return isDbSheetName_(sheetName) ? ss.getSheetByName(sheetName) : null;
}

/**
 * 週案保存の実装本体。
 *
 * ロックは tDataLock_()（11_Tenant.gs）で取る。自分のデータベースを使う先生は利用者ごとの
 * ロック、全員で1冊を使う旧来の形は ScriptLock になる。保存の中から呼ばれる復元ポイント作成や
 * マイグレーション（p3WithUserLock_）とは深さを共有するので、入れ子になっても先に外れない。
 * 旧来の形では ScriptLock(保存・クリア) → UserLock(migration) の順で取る。逆順で取らないこと。
 *
 * @param {Object} [options] { protect:false } でスナップショット省略(サーバ内部の復元専用)、
 *   { source } で監査ログの操作元、{ expectedSheetName } で保存する学級（p2SheetToSave_）。
 *   末尾のアンダースコアによりクライアントからは呼び出せない。
 * @returns {Object} 書けなかったときの busy: true は、待てば書ける見こみ（画面が、あとで送り直す）
 */
function saveWeeklyPlanWeek_(mondayDateStr, days, baseRevision, options) {
  const startedAt = Date.now();
  // どこで時間を使っているかを段階ごとに測る。
  // 実測では、保存にかかる時間の半分が Sheets API の外だった（GAS 側の処理）。
  // 往復の数だけ見ていても、その半分は説明できない。
  const phase = { lockMs: 0, readMs: 0, protectMs: 0, writeMs: 0, auditMs: 0 };
  const since = (mark) => Date.now() - mark;

  const lockAt = Date.now();
  const lock = tDataLock_();
  let locked = false;
  try {
    lock.waitLock(10000);
    locked = true;
    phase.lockMs = since(lockAt);
  } catch (lockErr) {
    return { success: false, busy: true, error: '他の保存処理が進行中です。少し待ってから再度お試しください。' };
  }

  try {
    validateParams_({ mondayDateStr, days }, {
      mondayDateStr: { type: 'string', required: true, pattern: /^\d{4}\/\d{1,2}\/\d{1,2}$/ },
      days: { required: true, isArray: true }
    });

    const ss = getSs_();
    const expectedSheetName = options && options.expectedSheetName;
    const dbSheet = p2SheetToSave_(ss, expectedSheetName);
    if (!dbSheet) {
      throw new Error(expectedSheetName && expectedSheetName !== SHEET_NAME_DATABASE
        ? `この学級（シート「${expectedSheetName}」）は、いまは使われていません。`
          + 'シートの名前を変えたときと、複数学級モードを無効にしたときは、元に戻してから、もう一度送ってください。'
          + '学級を削除したときは、「書いた内容を捨てる」を押すと出る一覧から、残したい文字を写してください。'
        : dbSheetMissingMessage_());
    }
    const readAt = Date.now();
    const weekDateStrs = p2WeekDateStrings_(mondayDateStr);
    // 見出しと対象週の行を1回でまとめて取る（以降の読み取りは通信なしで済む）
    p2PrefetchWeek_(dbSheet, weekDateStrs);

    const dbCols = scanDbHeaderForSheet_(dbSheet);
    p2AssertWritableSchema_(dbCols, dbSheet.getName());

    const rowState = p2LoadWeekRows_(dbSheet, dbCols, weekDateStrs);
    phase.readMs = since(readAt);
    const currentRows = [...rowState.rowByDate.values()];
    const currentRevision = computeWeekRevision_(currentRows, dbCols, weekDateStrs);
    const holidayMap = getHolidayMap_();

    // p2ApplyDayToRow_ は rowState の行配列を直接書き換えるため、
    // スナップショット用の保存前状態はここで確定しておく。
    const beforeDays = p2BuildWeekDays_(rowState, dbCols, weekDateStrs, holidayMap);

    // 送られてきた日付が対象週のものか確かめる。画面側の状態がずれて別の週の内容が
    // 届いた場合、そのまま「保存しました」と返すと、実際には保存されていないのに
    // 保存できたように見えてしまう。
    const weekDateSet = new Set(weekDateStrs);
    const foreignDates = (days || [])
      .map(day => (day && day.date) ? String(day.date) : '')
      .filter(date => date && !weekDateSet.has(date));
    if (foreignDates.length > 0) {
      return {
        success: false,
        error: `${mondayDateStr} の週に含まれない日付が送られました（${foreignDates.join(', ')}）。`
          + '画面を再読み込みしてから、もう一度お試しください。'
      };
    }

    const changedRowNumbers = [];
    const noRowDates = []; // シートに行が無いのに、何か書いてある日

    for (const day of days) {
      if (!day || !day.date) continue;
      const hasText = p2DayHasText_(day);
      if (!day.found && !hasText) continue;
      const rowNumber = rowState.rowNumberByDate.get(day.date);
      const row = rowNumber ? rowState.rowByNumber.get(rowNumber) : null;
      if (!row) {
        if (hasText) noRowDates.push(day.date);
        continue;
      }
      if (p2ApplyDayToRow_(row, dbCols, day)) changedRowNumbers.push(rowNumber);
    }

    const uniqueChangedRows = [...new Set(changedRowNumbers)].sort((a, b) => a - b);

    // 楽観ロックの判定は「リビジョンの不一致」ではなく「他者の変更を上書きするか」で行う。
    // 送信内容がシートの現在値と完全に一致するなら書き込む差分が無く、誰の変更も失われない。
    // 同一内容の二重送信(手動保存と画面切替の自動保存が重なる等)を競合として弾かないことで、
    // 実際には競合していない保存が「保存の競合」ダイアログになるのを防ぐ。
    if (baseRevision && currentRevision !== baseRevision && uniqueChangedRows.length > 0) {
      return {
        success: false,
        conflict: true,
        error: 'この週の内容が、いま保存しようとしている編集を始めた時点から変わっています。'
          + '最新を読み込み直してから保存してください。',
        // クライアントが差分提示・上書き再送に使う現在値
        current: { mondayDateStr, revision: currentRevision, days: beforeDays }
      };
    }

    // protect:false はサーバ内部の復元だけが使う
    const protect = !(options && options.protect === false);

    // シートに行の無い日（年度の外の週、アプリの外で行が消された日）に打った文字は、入れる所が無い。
    // 「保存しました」と返すと、画面が描き直されて、打った文字がだまって消える。
    // 復元は、戻せない日があっても、ほかの日を戻す（noRowDates を呼び出し側が知らせる）。
    if (protect && noRowDates.length > 0) {
      return {
        success: false,
        error: p2DateLabels_(noRowDates) + ' は、週案のシートに行が無いので保存できません。'
          + 'この日の文字を消すと、ほかの日は保存できます。'
      };
    }
    // 「登校前」などの列が無い、前に作ったシートや手作りのシートでも、同じ
    const noColumns = protect ? p2HeadingsWithoutColumn_(days, dbCols).join('」「') : '';
    if (noColumns) {
      return {
        success: false,
        error: `シート「${dbSheet.getName()}」に「${noColumns}」の列が無いので、そこに書いた文字を保存できません。`
          + `スプレッドシートを開いて列を足し、1行目に「${noColumns}」と入れるか、書いた文字を消してください。`
      };
    }

    // 教科の書きかたの検査。シートにもう書いてある文字は通す（validateDaysSubjects_）。
    // 競合の判定よりあとに置くこと。先に見ると、開いたあとにシート側で直された教科が
    // 「先生の打ちまちがい」に見え、読み込み直せばよいことが伝わらない。
    // 復元は、そのとき入っていた内容へそのまま戻す操作なので、検査しない。
    const subjectErrors = protect ? validateDaysSubjects_(days, beforeDays) : [];
    if (subjectErrors.length > 0) {
      return { success: false, error: '教科名の入力に誤りがあるため保存できません。\n' + subjectErrors.join('\n') };
    }

    let restorePointId = '';

    const protectAt = Date.now();
    if (uniqueChangedRows.length > 0 && protect) {
      try {
        ensureDataProtectionReady_();
        const scope = p3WeekScope_(mondayDateStr, dbSheet);
        if (p3ShouldCreateAutoSnapshot_(scope)) {
          restorePointId = p3CreateSnapshot_('week', scope, '自動: 週案保存前', {
            schemaVersion: P3_SCHEMA_VERSION_,
            spreadsheetId: ss.getId(),
            activeSheet: dbSheet.getName(),
            week: { success: true, days: beforeDays, mondayDateStr, revision: currentRevision }
          });
        }
      } catch (protectErr) {
        const failure = new Error('保存前の復元ポイントを作成できなかったため保存を中止しました（'
          + protectErr.message + '）。設定画面の「保全基盤を更新」を実行してから再度お試しください。');
        failure.isBusy = protectErr.isBusy;
        throw failure;
      }
    }

    phase.protectMs = since(protectAt);

    const writeAt = Date.now();
    const readBackComplete = p2WriteChangedWeekRows_(dbSheet, dbCols, rowState, uniqueChangedRows);

    // 新しいリビジョンは「書き込んだ値」ではなく「シートに実際に入った値」から算出する。
    // スプレッドシートは setValues の際に文字列を解釈し直す("1/3"→日付、"007"→7、
    // "TRUE"→真偽値 など)。メモリ上の行から算出すると、クライアントが持つリビジョンが
    // シートの実データと食い違ったままになり、そのタブでの以降の保存が毎回
    // 「保存の競合」になっていた(単独利用でも頻発する原因)。
    let afterState = rowState;
    if (uniqueChangedRows.length > 0) {
      // 書き込みの応答が解釈後の値を返していれば、rowState はもう最新。
      // 返らなかったときだけ、対象行を読み直す。
      if (!readBackComplete) afterState = p2RereadRows_(dbSheet, dbCols, rowState);
      // 単元セルが変わると単元の進捗も変わるため、進捗インデックスのキャッシュを捨てる。
      invalidateUnitProgressCache_();
    }
    const savedDays = p2BuildWeekDays_(afterState, dbCols, weekDateStrs, holidayMap);
    const newRevision = computeWeekRevision_([...afterState.rowByDate.values()], dbCols, weekDateStrs);
    phase.writeMs = since(writeAt);

    const auditAt = Date.now();
    if (uniqueChangedRows.length > 0 && protect) {
      // 監査ログには「どの日を変えたか」までを残す。保存前の中身そのものは
      // 復元ポイント（snapshotId）に入っているので、ここへ二重に持たせない。
      const changedRowSet = new Set(uniqueChangedRows);
      const changedDates = weekDateStrs
        .filter(dateStr => changedRowSet.has(rowState.rowNumberByDate.get(dateStr)));
      p3RecordAudit_(
        'WEEK_SAVE',
        'week',
        mondayDateStr,
        ((options && options.source) || 'web') + 'から週案を保存 (' + uniqueChangedRows.length + '日)',
        { revision: currentRevision, snapshotId: restorePointId, changedDates: changedDates.join(' ') },
        { revision: newRevision },
        'save_' + Utilities.getUuid()
      );
    }
    phase.auditMs = since(auditAt);

    const message = uniqueChangedRows.length > 0
      ? `${uniqueChangedRows.length}日分を保存しました`
      : '変更はありませんでした';

    return {
      success: true,
      message,
      noRowDates, // 復元のときだけ、入ることがある
      updatedCount: uniqueChangedRows.length,
      revision: newRevision,
      // シートに実際に入った値。クライアントはこれで手元のデータを揃え、
      // シート側で正規化された値(例: "007"→7)を持ち続けないようにする。
      days: savedDays,
      restorePointId,
      // fetches / fetchMs は「Sheets API を何回叩き、合計何ミリ秒待ったか」。
      // elapsedMs との差が、GAS 側でかかっている時間になる。
      performance: Object.assign({
        api: 'v2',
        rowsRead: rowState.rowNumbers.length,
        rowsWritten: uniqueChangedRows.length,
        elapsedMs: Date.now() - startedAt
      }, sheetsFetchStats_(), phase)
    };
  } catch (e) {
    logError('saveWeeklyPlanWeek_', e);
    return { success: false, busy: !!e.isBusy, error: e.message, performance: { api: 'v2', elapsedMs: Date.now() - startedAt } };
  } finally {
    if (locked) lock.releaseLock();
  }
}

/**
 * 設定画面・保守用の列構成診断API。
 */
function getDbSchemaDiagnosticsFromWeb() {
  try {
    const ss = getSs_();
    const sheet = getDbSheet_(ss);
    if (!sheet) throw new Error('データベースシートが見つかりません');
    // 見出しの行だけを読む（getLastColumn() は、1年分のシートを全部読んでしまう）
    const headers = sheet.getWholeRow_(1, { formatted: true });
    const columns = buildDbColumnMapFromHeaders_(headers, sheet.getName());
    const normalizedToColumns = {};
    headers.forEach((header, index) => {
      const normalized = normalizeDbHeader_(header);
      if (!normalized) return;
      if (!normalizedToColumns[normalized]) normalizedToColumns[normalized] = [];
      normalizedToColumns[normalized].push(index + 1);
    });
    const duplicates = Object.keys(normalizedToColumns)
      .filter(key => normalizedToColumns[key].length > 1)
      .map(key => ({ header: key, columns: normalizedToColumns[key] }));
    const missingWriteKeys = P2_REQUIRED_WRITE_KEYS_.filter(key => !columns[key]);

    return {
      success: true,
      sheetName: sheet.getName(),
      sheetId: sheet.getSheetId(),
      headers,
      columns,
      duplicates,
      missingWriteKeys,
      safeToWrite: missingWriteKeys.length === 0,
      mappingMode: 'live-header-scan'
    };
  } catch (e) {
    logError('getDbSchemaDiagnosticsFromWeb', e);
    return { success: false, error: e.message };
  }
}
