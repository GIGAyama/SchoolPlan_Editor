/**
 * @fileoverview アプリの外で変わった所を調べて返し、「このままでよい」「元に戻す」を受けつける
 *
 * 流れ（画面は App_Js_19_OutsideChanges.html）:
 * 1. アプリを開いたあと・ほかの画面から戻ったときに `getOutsideChangesFromWeb` が、いまのシートと
 *    控え（21_OutsideChanges.gs）をくらべて、ちがう所を返す
 * 2. 先生が、1日ずつ（またはまとめて）「このままでよい」か「元に戻す」を選ぶ
 *    （`resolveOutsideChangesFromWeb`）
 *
 * ■ はじめて調べるとき（`ocAdoptSheet_`）
 * 見くらべる相手がまだ無いので、いまの中身をそのまま控えにします。あわせて、文字の欄を
 * 「書式なしテキスト」にします。「4-2」や「8:15」と打つと日付や時刻に変わるのを防ぐためです。
 * シート1枚につき1回だけです。版（スキーマ）は上げません。古い版のアプリもそのまま動きます。
 *
 * ■ ロックは短く
 * ちがいが無いとき（ほとんどの日）は、ロックを取らずに1回読むだけで終わります。ちがいがあるときは、
 * アプリ自身の書きこみの途中を見ていたのかもしれないので、ロックを取って読み直してから答えます。
 * はじめての控えづくりは1回の呼び出しで1枚だけにし、残りがあれば `more` を返して呼び直してもらいます
 * （まとめてすると、そのあいだ先生の保存を待たせてしまうため）。
 */

/** 1回に画面へ返す日の数。これより多いときは数だけを伝えます。 */
const OC_MAX_DAYS_ = 60;

/** 「抜けていないか」の知らせの数の上限。 */
const OC_MAX_GAPS_ = 10;

/** 「元に戻す」の前に週ごとの復元ポイントを作る上限。これより多い週にまたがるなら丸ごと控える。 */
const OC_MAX_SNAPSHOT_WEEKS_ = 6;

/** シートに見えている日付が、アプリの日付とずれていたのを直したときの知らせ。 */
const OC_SHIFTED_NOTE_ = 'スプレッドシートの日付が1日ずれて見えていたのを、アプリと同じ日付に直しました。';

/** アプリの読めない形で入っていた日付を直したときの知らせ。 */
function ocRepairedDatesNote_(dateStrs) {
  const shown = dateStrs.slice(0, 5).join('、') + (dateStrs.length > 5 ? ` ほか${dateStrs.length - 5}日` : '');
  return `日付が、アプリの読めない形で入っていた行を直しました（${shown}）。`;
}

/**
 * 結果が、となりのマスまで広がることのない関数。ここに無い関数（FILTER・QUERY・IMPORTRANGE など）を
 * 使った数式は、右や下へ広がっているかもしれないものとして扱います（ocTypedCells_）。
 */
const OC_ONE_CELL_FUNCTIONS_ = new Set((
  'ABS AND AVERAGE AVERAGEIF AVERAGEIFS CEILING CHAR CLEAN CODE COLUMN COLUMNS CONCAT CONCATENATE COUNT COUNTA '
  + 'COUNTBLANK COUNTIF COUNTIFS COUNTUNIQUE DATE DATEDIF DATEVALUE DAY DAYS EDATE EOMONTH EXACT FIND FLOOR '
  + 'HLOOKUP HOUR HYPERLINK IF IFERROR IFNA IFS INT ISBLANK ISDATE ISERROR ISNA ISNUMBER ISOWEEKNUM ISTEXT JOIN '
  + 'LEFT LEN LOOKUP LOWER MATCH MAX MAXIFS MEDIAN MID MIN MINIFS MINUTE MOD MONTH N NA NETWORKDAYS NOT NOW OR '
  + 'POWER PRODUCT PROPER QUOTIENT REGEXMATCH REGEXREPLACE REPLACE REPT RIGHT ROUND ROUNDDOWN ROUNDUP ROW ROWS '
  + 'SEARCH SECOND SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SWITCH T TEXT TEXTJOIN TIME TIMEVALUE TODAY '
  + 'TO_DATE TO_TEXT TRIM UPPER VALUE VLOOKUP WEEKDAY WEEKNUM WORKDAY XOR YEAR').split(' '));

/** 知らせに使う、週案の欄の名前。 */
function ocKeyLabel_(key) {
  const period = /^(PERIOD|UNIT|CONTENT)(\d)$/.exec(key);
  if (period) return period[2] + '校時の' + { PERIOD: '教科', UNIT: '単元', CONTENT: '学習内容' }[period[1]];
  return {
    TIME: '時程', EVENT: '行事', PRECLASS: '登校前', MORNING: '朝学習',
    RECESS1: '中休み', RECESS2: '昼休み', AFTERSCHOOL: '放課後', HOMEWORK: '宿題', ITEMS: '持ち物',
    REFLECTION: '振り返り', REFLECTION_STATUS: '振り返りの状態', DATE: '日付'
  }[key] || key;
}

/** 中身が同じかどうかを見分けるための、短い印。 */
function ocSignature_(value) {
  return md5Hex_(JSON.stringify(value));
}

/** "yyyy/MM/dd" の曜日（日〜土）。 */
function ocDayLabel_(dateStr) {
  return ['日', '月', '火', '水', '木', '金', '土'][ocWeekday_(dateStr)];
}

/** "yyyy/MM/dd" の曜日の番号（日曜が 0）。 */
function ocWeekday_(dateStr) {
  return new Date((ocSerialOf_(dateStr) - SHEETS_EPOCH_SERIAL_) * 86400000).getUTCDay();
}

/** "yyyy/MM/dd" から何日か動かした日付。 */
function ocShiftDate_(dateStr, days) {
  return ocDateStrOf_(ocSerialOf_(dateStr) + days);
}

/** その日をふくむ週の月曜日。 */
function ocMondayOf_(dateStr) {
  return ocShiftDate_(dateStr, -((ocWeekday_(dateStr) + 6) % 7));
}

// ===================================================
// ===== 読む =====
// ===================================================

/**
 * 控えの使える・使えないを見分けます。
 * @returns {string} 'ready' 使える ／ 'new' まだ作っていない ／ 'stale' アプリが作りなおすと決めた
 *   ／ 'lost' 作ったはずなのに、消えた・書きかえられた（変わった所を知らせられない期間ができる）
 */
function ocMirrorStatus_(ss, title, mirrorValues) {
  const flag = tGetProp_(ocFlagKey_(ss, title));
  if (flag === 'stale') return 'stale';
  if (mirrorValues && ocMirrorIsSound_(title, mirrorValues)) return 'ready';
  // 印が無く、控えのシートが空なら、はじめて作ったときに途中で止まったもの
  const isWritten = !!mirrorValues && p2Text_((mirrorValues[0] || [])[0]) !== '';
  return flag === 'ready' || isWritten ? 'lost' : 'new';
}

/** 控えのシートの作りが、このアプリの決めたとおりか。 */
function ocMirrorIsSound_(title, mirrorValues) {
  const head = mirrorValues[0] || [];
  if (p2Text_(head[0]) !== OC_MARK_) return false;
  if (ocTables_()[title]) return true;
  return ocKeys_().every(key => p2Text_(head[ocKeyColumn_(key) - 1]) === key) && !ocMirrorView_(mirrorValues).damaged;
}

/**
 * 調べるシート（いまの学級の週案・単元マスタ・タスク）と控え、案内のシートを、1回の通信で読みます。
 * @param {Object} ss スプレッドシート
 * @returns {{ss: Object, parts: Object[], guide: ?Array[]}}
 *   parts の1つ = { title, sheet, values, mirror, mirrorValues, status }。先頭が週案
 */
function ocLook_(ss) {
  const look = () => {
    const planSheet = getDbSheet_(ss);
    if (!planSheet) throw new Error(dbSheetMissingMessage_());
    const parts = [planSheet.getName(), SHEET_NAME_UNIT_MASTER, SHEET_NAME_TASK]
      .map(title => ({ title: title, sheet: ocWatchedSheet_(ss, title), mirror: ocMirrorSheet_(ss, title) }))
      .filter(part => part.sheet);
    const names = parts.reduce((all, part) => all.concat(part.mirror ? [part.title, part.mirror.getName()] : [part.title]), []);
    const hasGuide = !!ss.peekSheet_(GUIDE_SHEET_NAME_);
    const grids = ss.readSheets_(hasGuide ? names.concat(GUIDE_SHEET_NAME_) : names);
    parts.forEach(part => {
      part.values = grids[names.indexOf(part.title)];
      part.mirrorValues = part.mirror ? grids[names.indexOf(part.mirror.getName())] : null;
      part.status = ocMirrorStatus_(ss, part.title, part.mirrorValues);
    });
    return { ss: ss, parts: parts, guide: hasGuide ? grids[grids.length - 1] : null };
  };

  try {
    return look();
  } catch (e) {
    // 覚えているシート構成が古く、もう無いシートを読もうとした
    if (!ocIsMissingRangeError_(e)) throw e;
    ss.refresh_();
    return look();
  }
}

/** 見くらべるシート。無ければ null（見張っていたはずのシートなら、構成を取り直して確かめる）。 */
function ocWatchedSheet_(ss, title) {
  return ss.peekSheet_(title) || (tGetProp_(ocFlagKey_(ss, title)) ? ss.getSheetByName(title) : null);
}

/**
 * 読んだ内容から、変わった所と、アプリがだまって片づけてよいこと（手入れ）を見分けます。
 * 読み書きはしません。
 * @param {Object} state ocLook_ の結果。`review` と `tables` を書き足します
 * @returns {Object} state
 */
function ocCompare_(state) {
  state.parts.forEach((part, index) => {
    if (part.status !== 'ready') return;
    if (index === 0) ocComparePlanPart_(state.ss, part);
    else ocCompareTablePart_(part);
  });
  state.hasChanges = state.parts.some(part => part.hasChanges);
  state.needsCare = state.parts.some(part => part.status !== 'ready' || part.needsCare)
    || !guideIsCurrent_(state.guide);
  return state;
}

/** 週案の part に、くらべた結果を書き足します。 */
function ocComparePlanPart_(ss, part) {
  try {
    part.plan = ocPlanView_(part.title, part.values);
  } catch (e) {
    // 「日付」の見出しが無い。どの行がどの日か分からないので、くらべられない
    part.noDate = true;
    part.hasChanges = true;
    return;
  }
  part.mirrorView = ocMirrorView_(part.mirrorValues);
  part.compared = ocComparePlan_(part.plan, part.mirrorView, part.mirror.getMaxRows());
  const cannotRepair = ocGaveUp_(ss, ocRepairName_(part.title));
  part.dateTexts = cannotRepair ? [] : ocDateTextRows_(part.plan);
  part.numbers = cannotRepair ? [] : ocChangedNumbers_(part);
  part.looseDates = ocGaveUp_(ss, ocSettleName_(part.title)) ? [] : part.plan.looseDates;
  part.needsRepair = part.dateTexts.length + part.numbers.length + part.looseDates.length > 0;
  part.hasChanges = part.compared.days.length > 0 || part.compared.headings.length > 0;
  part.needsCare = part.needsRepair || part.compared.quietDays.length > 0
    || part.compared.newKeys.length > 0 || part.compared.beyond.length > 0;
}

/** 単元マスタ・タスクの part に、くらべた結果を書き足します。 */
function ocCompareTablePart_(part) {
  part.table = ocTables_()[part.title];
  part.nowRows = ocTableRows_(part.table, part.values);
  part.mirrorRows = ocTableRows_(part.table, part.mirrorValues);
  part.items = ocCompareRows_(part.table, part.mirrorRows, part.nowRows);
  part.hasChanges = part.items.length > 0;
  // 並べかえただけなら、知らせずに控えの並びをそろえる
  part.needsCare = !part.hasChanges && !ocSameRows_(part.mirrorRows, part.nowRows);
}

/** 変わったマスのうち、文字の欄なのに数や真偽値として入っているもの。 */
function ocChangedNumbers_(part) {
  const found = [];
  part.compared.days.forEach(day => {
    const rows = part.plan.rowsByDate.get(day.date);
    if (!rows) return;
    day.cells.forEach(cell => {
      const column = part.plan.cols[cell.key];
      const value = (part.values[rows[0]] || [])[column - 1];
      if (typeof value === 'number' || typeof value === 'boolean') found.push({ row: rows[0] + 1, column: column });
    });
  });
  return found;
}

/**
 * 「日付」の列に、日付ではなく文字で入っている行（"2026/12/24" など）や、数字だけで打たれた行
 * （20261224）をさがします。アプリはその行を読めません。同じ日の行がほかに無いものだけを返します。
 * @returns {Array<{row: number, dateStr: string}>} row は1始まり
 */
function ocDateTextRows_(plan) {
  const found = [];
  const seen = new Set();
  plan.values.forEach((row, index) => {
    const value = (row || [])[plan.cols.DATE - 1];
    if (index === 0 || (typeof value === 'number' && value < SHEETS_DATE_LIMIT_)) return;
    const text = p2Text_(value).replace(/^\s*(\d{4})(\d{2})(\d{2})\s*$/, '$1/$2/$3');
    const match = /^\s*(\d{4})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})\s*日?\s*(?:[（(][日月火水木金土]曜?日?[）)])?\s*$/
      .exec(text.normalize('NFKC').replace(/[(]/g, '（').replace(/[)]/g, '）'));
    if (!match) return;
    const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    const dateStr = ocDateStrOf_(time / 86400000 + SHEETS_EPOCH_SERIAL_);
    if (Number(dateStr.slice(8)) !== Number(match[3])) return; // 2月30日など
    if (plan.rowsByDate.has(dateStr) || seen.has(dateStr)) return;
    seen.add(dateStr);
    found.push({ row: index + 1, dateStr: dateStr });
  });
  return found;
}

/**
 * 単元マスタ・タスクの行をくらべます。並びのちがいは数えません。
 * @returns {Array<{key: string, kind: string, before: ?string[][], after: ?string[][]}>}
 */
function ocCompareRows_(table, mirrorRows, nowRows) {
  const before = ocGroupRows_(table, mirrorRows);
  const after = ocGroupRows_(table, nowRows);
  const items = [];
  after.forEach((rows, key) => {
    if (!before.has(key)) items.push({ key: key, kind: 'added', before: null, after: rows });
    else if (!ocSameRows_(before.get(key), rows)) items.push({ key: key, kind: 'changed', before: before.get(key), after: rows });
  });
  before.forEach((rows, key) => {
    if (!after.has(key)) items.push({ key: key, kind: 'removed', before: rows, after: null });
  });
  return items;
}

// ===================================================
// ===== 見張りはじめる（控えを作る） =====
// ===================================================

/**
 * シートの見張りをはじめます（はじめての1回と、控えが使えなくなったとき）。
 *
 * 1. 文字の欄に数や日付として入っている中身を、**見えている文字**に直す
 *    （「8:15」と見えていても中身が 0.34375 だと、アプリや Classroom には 0.34375 と出る）
 * 2. 文字の欄を「書式なしテキスト」にする（次から「4-2」「8:15」が変わらない）
 * 3. シートに見えている日付が、アプリの日付と1日ずれていたら、そろえる（ocSettleDates_）
 * 4. いまの中身を控えに写す
 *
 * 数式には手を付けません。数式のある列は書式もそのままにします（文字の書式にすると、
 * 次にそのマスを直したとき、数式が文字になってしまうため）。
 * @param {Object} ss スプレッドシート
 * @param {string} title シートの名前
 * @returns {string[]} 先生に知らせること（日付を直した、など）
 */
function ocAdoptSheet_(ss, title) {
  const sheet = ss.getSheetByName(title);
  if (!sheet) return [];
  const table = ocTables_()[title] || null;
  const formulas = ss.readSheets_([title], { render: 'FORMULA' })[0];
  const values = ss.readSheets_([title])[0];
  const plan = table ? null : ocPlanView_(title, values);
  const columns = table ? table.textColumns : ocTextColumns_(plan.cols);
  const isTyped = ocTypedCells_(formulas);
  const numbers = [];
  const untouched = new Set(); // 数式か、数式の結果かもしれない数のある列。書式も中身もそのままにする
  values.forEach((row, index) => {
    if (index === 0) return;
    columns.forEach(column => {
      const value = (row || [])[column - 1];
      const isNumber = typeof value === 'number' || typeof value === 'boolean';
      if (ocIsFormula_((formulas[index] || [])[column - 1]) || (isNumber && !isTyped(index + 1, column))) {
        untouched.add(column);
      } else if (isNumber) {
        numbers.push({ row: index + 1, column: column });
      }
    });
  });

  // 見えている文字を書いてから、書式を変える。逆にすると、あいだで失敗したときに「8:15」が
  // 「0.34375」と見えるようになり、次はその数字を、見えている文字として書いてしまう
  if (numbers.length > 0) {
    ocWriteShownTexts_(ss, title, numbers, ss.readSheets_([title], { render: 'FORMATTED_VALUE' })[0]);
  }
  sheet.setTextFormatForColumns_(columns.filter(column => !untouched.has(column)));
  const settled = plan ? ocSettleDates_(ss, title, plan, plan.looseDates, isTyped) : null;

  ocForgetSheet_(ss, title);
  if (table) ocCreateTableMirror_(ss, table, ss.peekValues_(title) || values);
  else ocCreatePlanMirror_(ss, title, ss.peekValues_(title) || values);
  tSetProp_(ocFlagKey_(ss, title), 'ready');
  return plan ? [settled.shifted ? OC_SHIFTED_NOTE_ : '', ocBuriedRowsNote_(plan)].filter(Boolean) : [];
}

/**
 * 同じ日付の行が2つあり、上の行は空なのに、下の行には予定がある日の知らせです（無ければ空文字）。
 * 週案にも投稿にも出るのは上の行なので（p2ReadRowsForDates_）、下の行の予定は、どこにも出ません。
 */
function ocBuriedRowsNote_(plan) {
  const keys = ocKeys_().filter(key => plan.cols[key] && key !== 'TIME'); // 時程は、アプリの画面に出ない
  const isFilled = row => keys.some(key => ocText_(plan.values[row][plan.cols[key] - 1]) !== '');
  const dates = [...plan.rowsByDate].filter(([, rows]) => !isFilled(rows[0]) && rows.some(isFilled))
    .map(([dateStr]) => dateStr).sort();
  if (dates.length === 0) return '';
  return `同じ日付の行が2つある日があります（${dates[0]}${dates.length > 1 ? ` など${dates.length}日` : ''}）。`
    + '週案に出るのは上の行ですが、下の行にだけ予定が入っています。スプレッドシートで、上の空いている行を消してください。';
}

/** 週案の日付の列に、日付を書きます（離れた行でも、まとめて1回）。 */
function ocWriteDays_(ss, title, column, items) {
  ss.writeBlocks_(ocBlocks_(title,
    items.map(item => ({ row: item.row, column: column, value: ocSerialOf_(item.dateStr) }))));
}

/** 日付をそろえられなかったことを覚えておく名前（ocTryOnce_）。 */
function ocSettleName_(title) {
  return title + '::日付をそろえる';
}

/**
 * 半端な値で入っている日付を、その日ちょうどの値にそろえます。アプリの画面に出る日付は変わりません。
 *
 * 時間帯のちがうスプレッドシートでは、前の版が書いた日付は、シートでは1日前に見えています。
 * そのままだと、シートを直接なおす人やAIが、となりの日を直してしまいます。
 *
 * そろえられないとき（日付が数式・保護されている列）は、6時間は試さず、見くらべだけを続けます。
 * @param {Object} ss スプレッドシート
 * @param {string} title 週案のシートの名前
 * @param {Object} plan ocPlanView_ の結果
 * @param {Object[]} looseDates そろえる行（ocPlanView_ の looseDates）
 * @param {function(number, number): boolean} isTyped じかに打ちこまれたマスか（ocTypedCells_）
 * @returns {{touched: boolean, shifted: boolean}} shifted は、ちがう日付に見えていた行があったか
 */
function ocSettleDates_(ss, title, plan, looseDates, isTyped) {
  const done = { touched: false, shifted: false };
  if (looseDates.length === 0) return done;
  ocTryOnce_(ss, ocSettleName_(title), () => {
    const column = plan.cols.DATE;
    const items = looseDates.filter(item => isTyped(item.row, column));
    if (items.length === 0) throw new Error('日付が数式なので、そろえられません。');
    ocWriteDays_(ss, title, column, items);
    done.touched = true;
    done.shifted = items.some(item => item.shown !== item.dateStr);
  });
  return done;
}

/**
 * 「じかに打ちこまれたマスか」を答える関数を返します。数式のマスと、数式の結果が広がった先かも
 * しれないマス（ocSpillReach_）は「ちがう」とします。どちらも、アプリからは書きかえません。
 * @param {Array[]} formulas `valueRenderOption=FORMULA` で読んだシート全体
 * @returns {function(number, number): boolean} (行, 列) を渡す。どちらも1始まり
 */
function ocTypedCells_(formulas) {
  const reaches = ocSpillReach_(formulas);
  return (row, column) => !ocIsFormula_((formulas[row - 1] || [])[column - 1]) && !reaches(row, column);
}

/**
 * 「ほかのマスにある数式の結果が、そのマスまで広がっているかもしれないか」を答える関数を返します。
 *
 * ARRAYFORMULA などの結果は、数式のマスから右と下へ広がります。広がった先に書きこむと、もとの数式が
 * #REF! になり、結果が全部消えてしまいます。広がった先かどうかは値からは分からないので、
 * 広がることのある数式より右下のマスは、どれも「広がっているかもしれない」とします。
 * 曜日や週の番号を1つの数式で下までまとめて出している列は、よくある。右には広がらないと
 * 言い切れるので、その列の下だけにします（ocSpillsDownOnly_）。
 * @param {Array[]} formulas `valueRenderOption=FORMULA` で読んだシート全体
 * @returns {function(number, number): boolean} (行, 列) を渡す。どちらも1始まり
 */
function ocSpillReach_(formulas) {
  let edge = Infinity; // ここまでの行で、いちばん左にある、右へも広がるかもしれない数式の列（0始まり）
  const down = new Map(); // 下にだけ広がる数式のある列 → その行（どちらも0始まり）
  const edges = formulas.map((row, index) => {
    (row || []).forEach((value, column) => {
      if (!ocIsFormula_(value) || ocStaysInCell_(value)) return;
      if (!ocSpillsDownOnly_(value)) edge = Math.min(edge, column);
      else if (!down.has(column)) down.set(column, index);
    });
    return edge;
  });
  return (row, column) => column - 1 >= (row <= edges.length ? edges[row - 1] : edge)
    || (down.has(column - 1) && row - 1 >= down.get(column - 1));
}

/**
 * 「行を動かしたあとの場所（ocInsertDays_ の places の1つ）の、その列は、数式の結果が出る所か」を
 * 答える関数を返します。足した行は、すぐ上の行と同じ数式の下に入ります。
 * @param {Array[]} formulas 行を動かす前に、`valueRenderOption=FORMULA` で読んだシート全体
 * @returns {function({from: number, above: number}, number): boolean} 列は1始まり
 */
function ocFormulaAt_(formulas) {
  const isTyped = ocTypedCells_(formulas);
  const reaches = ocSpillReach_(formulas);
  return (place, column) => (place.from < 0 ? reaches(place.above + 1, column) : !isTyped(place.from + 1, column));
}

/** `valueRenderOption=FORMULA` で読んだ値が、数式か。 */
function ocIsFormula_(value) {
  return typeof value === 'string' && value.charAt(0) === '=';
}

/** 結果が、その1マスにおさまると言い切れる数式か。 */
function ocStaysInCell_(formula) {
  const { bare, names } = ocReadFormula_(formula);
  return bare.indexOf('{') < 0 && names.every(name => (
    OC_ONE_CELL_FUNCTIONS_.has(name)
    || (name === 'INDEX' && names.indexOf('MATCH') >= 0)
    || (name === 'CHOOSE' && bare.indexOf(':') < 0))); // 範囲をえらぶと、その形のまま広がる
}

/**
 * 結果が広がっても、数式のマスから下にだけ、と言い切れる数式か。1マスにおさまる関数を ARRAYFORMULA で
 * くり返したもので、中の範囲がどれも1列ぶん（B2:B など）のとき。言い切れなければ false。
 */
function ocSpillsDownOnly_(formula) {
  const { names, rest } = ocReadFormula_(formula);
  const others = rest
    .replace(/\b([A-Z]{1,3})\d*:\1\d*\b/g, '')     // 1列ぶんの範囲
    .replace(/\b(?:[A-Z]{1,3}\d+|TRUE|FALSE)\b/g, ''); // 1つのマス
  return !/[^\s\d.,;()+\-*/^&=<>%]/.test(others) // 残りは、数と計算の記号だけ
    && names.every(name => name === 'ARRAYFORMULA' || name === 'CHOOSE' || OC_ONE_CELL_FUNCTIONS_.has(name));
}

/** 数式を、しらべやすい形にします。bare は文字列と $ を除いた式、names は使っている関数、rest は bare から関数の名前を除いたもの。 */
function ocReadFormula_(formula) {
  const functionName = /[A-Z_][A-Z0-9_.]*(?=\s*\()/g;
  const bare = formula.slice(1).replace(/"[^"]*"/g, '').replace(/\$/g, '').toUpperCase();
  return { bare: bare, names: bare.match(functionName) || [], rest: bare.replace(functionName, '') };
}

/** 週案のシートで、文字を入れる列（日付・曜日・週の番号のほか、アプリが中身を使う列すべて）。 */
function ocTextColumns_(cols) {
  return ocKeys_().map(key => cols[key]).filter(Boolean);
}

/** 数や日付になっているマスを、見えている文字に書きかえます。 */
function ocWriteShownTexts_(ss, title, cells, shown) {
  ss.writeBlocks_(ocBlocks_(title, cells
    .map(cell => ({
      row: cell.row, column: cell.column,
      value: p2Text_((shown[cell.row - 1] || [])[cell.column - 1])
    }))
    .filter(cell => cell.value !== '')));
}

/** 週案の控えを作り、いまの中身を写します。 */
function ocCreatePlanMirror_(ss, title, values) {
  const plan = ocPlanView_(title, values);
  const today = ocMirrorRow_(formatDate(new Date()));
  const lastRow = ocLastRow_();
  const dates = [...plan.rowsByDate.keys()].filter(dateStr => ocMirrorRow_(dateStr) && ocMirrorRow_(dateStr) <= lastRow);
  const rowCount = dates.reduce((max, dateStr) => Math.max(max, ocMirrorRow_(dateStr)), today + 800);
  const mirror = ss.insertSheet(ocMirrorName_(title), ss.getSheets().length,
    { hidden: true, rowCount: rowCount, columnCount: ocPlanWidth_() });
  ss.writeBlocks_(ocBlocks_(mirror.getName(), ocHeadingCells_(plan)
    .concat(dates.reduce((all, dateStr) => all.concat(ocMirrorCells_(plan, dateStr)), []))));
}

/** 控えの1・2行目（目印と欄の名前／シートの見出し）のマス。 */
function ocHeadingCells_(plan) {
  const cells = [
    { row: 1, column: 1, value: OC_MARK_ }, { row: 1, column: 2, value: '行の数' },
    { row: 2, column: 1, value: '' }, { row: 2, column: 2, value: '' }
  ];
  ocKeys_().forEach(key => {
    const column = ocKeyColumn_(key);
    cells.push({ row: 1, column: column, value: key });
    cells.push({ row: 2, column: column, value: plan.cols[key] ? p2Text_(plan.values[0][plan.cols[key] - 1]) : '' });
  });
  return cells;
}

/**
 * いまのシートの1日ぶんを控えに写すためのマス。その日の行が無ければ、控えの行を空にするマス。
 * シートから見出しが消えている欄は、控えをそのままにします。空にすると、見出しを戻したときに、
 * もとからあった中身が「アプリの外で入った」と出ます。
 */
function ocMirrorCells_(plan, dateStr) {
  const row = ocMirrorRow_(dateStr);
  const count = (plan.rowsByDate.get(dateStr) || []).length;
  return [
    { row: row, column: 1, value: count ? dateStr : '' },
    { row: row, column: 2, value: count ? String(count) : '' }
  ].concat(ocKeys_().filter(key => !count || plan.cols[key]).map(key => ({
    row: row, column: ocKeyColumn_(key), value: count ? ocPlanText_(plan, dateStr, key) : ''
  })));
}

/**
 * 単元マスタ・タスクの控えを作り、いまの中身を写します。
 * 番号（TaskID）の無いタスクは写しません。アプリの一覧に出ていないので、「変わった所」として
 * 知らせて、番号を付けるかを先生に決めてもらうためです。
 */
function ocCreateTableMirror_(ss, table, values) {
  const rows = ocTableRows_(table, values).filter(texts => table.kind !== 'tasks' || texts[0].trim());
  const mirror = ss.insertSheet(ocMirrorName_(table.title), ss.getSheets().length,
    { hidden: true, rowCount: rows.length + 201, columnCount: table.width });
  const head = [OC_MARK_].concat(new Array(table.width - 1).fill(''));
  ss.writeBlocks_([{ sheetName: mirror.getName(), row: 1, column: 1, values: [head].concat(rows) }]);
}

// ===================================================
// ===== 手入れ（先生にたずねなくてよいこと） =====
// ===================================================

/** 週案のシートを直せなかったことを覚えておく名前（ocTryOnce_）。 */
function ocRepairName_(title) {
  return title + '::読める形に直す';
}

/**
 * 週案のシートに、アプリが読めない形・読みちがえやすい形で入っているものを直します
 * （ロックの中で呼ぶこと）。数式には手を付けません。
 * - 文字で入っている日付（アプリはその行を読めない）を、日付に直す
 * - 半端な値の日付を、その日ちょうどの値にする
 * - 文字の欄に入っている数を、見えている文字に直す
 *
 * 何百行あっても、通信の回数は変わりません。書けないとき（保護されている範囲など）は
 * あきらめて、見くらべだけを続けます。
 * @param {Object} state ocCompare_ の結果
 * @returns {{touched: boolean, repairedDates: string[], shifted: boolean}} touched は、シートを書いたか
 */
function ocRepairPlan_(state) {
  const part = state.parts[0];
  const ss = state.ss;
  const done = { touched: false, repairedDates: [], shifted: false };
  if (part.status !== 'ready' || !part.needsRepair) return done;

  const column = part.plan.cols.DATE;
  const isTyped = ocTypedCells_(ss.readSheets_([part.title], { render: 'FORMULA' })[0]);

  ocTryOnce_(ss, ocRepairName_(part.title), () => {
    const dates = part.dateTexts.filter(item => isTyped(item.row, column));
    if (dates.length > 0) {
      // 「書式なしテキスト」のマスに数を入れると、日付ではなく「46380」と見える。先に書式を直す
      part.sheet.setDateFormatForCells_(column, dates.map(item => item.row));
      ocWriteDays_(ss, part.title, column, dates);
      done.repairedDates = dates.map(item => item.dateStr);
      done.touched = true;
    }
    const numbers = part.numbers.filter(cell => isTyped(cell.row, cell.column));
    if (numbers.length > 0) {
      ocWriteShownTexts_(ss, part.title, numbers, ss.readSheets_([part.title], { render: 'FORMATTED_VALUE' })[0]);
      done.touched = true;
    }
  });

  const settled = ocSettleDates_(ss, part.title, part.plan, part.looseDates, isTyped);
  done.shifted = settled.shifted;
  done.touched = done.touched || settled.touched;
  return done;
}

/**
 * 「時程」が数式のとき、変わった結果をだまって控えに写します（ロックの中で呼ぶこと）。
 *
 * 時程には、行事や校時の数から出す数式が入っていることがあります。アプリで行事を直すと結果も変わる
 * ので、そのままくらべると、アプリで直したのに「アプリの外で変わった」と出ます。時程は、画面にも
 * 投稿にも出ない欄なので、知らせなくても困りません。じかに打ちかえられた時程は、いつもどおり知らせます。
 * @param {Object} state ocCompare_ の結果
 * @returns {boolean} 控えに写したものがあるか
 */
function ocFollowTimeFormulas_(state) {
  const part = state.parts[0];
  const days = part.status !== 'ready' || !part.compared ? []
    : part.compared.days.filter(day => day.count > 0 && day.cells.some(cell => cell.key === 'TIME'));
  if (days.length === 0) return false;

  const isTyped = ocTypedCells_(state.ss.readSheets_([part.title], { render: 'FORMULA' })[0]);
  const cells = days
    .filter(day => !isTyped(part.plan.rowsByDate.get(day.date)[0] + 1, part.plan.cols.TIME))
    .map(day => ({ row: ocMirrorRow_(day.date), column: ocKeyColumn_('TIME'), value: ocPlanText_(part.plan, day.date, 'TIME') }));
  state.ss.writeBlocks_(ocBlocks_(part.mirror.getName(), cells));
  return cells.length > 0;
}

/**
 * 週案の控えの手入れをします（ロックの中で呼ぶこと）。
 * 何も入っていない新しい日と、足された列を、控えに足します。
 * @param {Object} state ocCompare_ の結果
 */
function ocTidyPlan_(state) {
  const part = state.parts[0];
  const ss = state.ss;
  if (part.status !== 'ready' || !part.compared) return;

  const compared = part.compared;
  ocEnsureMirrorRows_(part.mirror, compared.beyond);
  const cells = compared.beyond.reduce((all, dateStr) => all.concat(ocMirrorCells_(part.plan, dateStr)), []);
  compared.quietDays.forEach(day => {
    const row = ocMirrorRow_(day.date);
    cells.push({ row: row, column: 1, value: day.date }, { row: row, column: 2, value: String(day.count) });
  });
  compared.newKeys.forEach(key => {
    const column = ocKeyColumn_(key);
    cells.push({ row: 2, column: column, value: p2Text_(part.values[0][part.plan.cols[key] - 1]) });
    part.plan.rowsByDate.forEach((rows, dateStr) => {
      const row = ocMirrorRow_(dateStr);
      if (row && row <= part.mirror.getMaxRows()) cells.push({ row: row, column: column, value: ocPlanText_(part.plan, dateStr, key) });
    });
  });
  ss.writeBlocks_(ocBlocks_(part.mirror.getName(), cells));
}

/** 単元マスタ・タスクの手入れ（並びだけが変わったとき、控えの並びをそろえる）。 */
function ocTidyTables_(state) {
  state.parts.slice(1).forEach(part => {
    if (part.status !== 'ready' || !part.needsCare) return;
    ocWriteTableMirror_(state.ss, part.table, part.mirror, part.mirrorRows, part.nowRows);
  });
}

// ===================================================
// ===== 単元の抜け =====
// ===================================================

/**
 * 変わった所のまわりで、単元の時間がとんでいる・重なっている所と、単元が空のままのコマをさがします。
 *
 * AIの入れ忘れは「変わったマス」には出てきません（変わっていないから）。先生が見落としやすいので、
 * 変わった教科・単元にかぎって知らせます。
 * @param {Object} part 週案の part
 * @param {Array[]} masterValues 単元マスタの全行（1行目は見出し）
 * @returns {string[]} 知らせる文
 */
function ocFindGaps_(part, masterValues) {
  const plan = part.plan;
  const master = buildMasterIndex_((masterValues || []).map(row => row || []));
  const subjectOf = cell => {
    const name = resolveMasterSubjectName_(cell, key => !!master[key]);
    return name ? { key: normalizeSubjectName_(name), label: String(name).trim() } : null;
  };

  // 変わったコマの教科と単元（前・後の両方）
  const subjects = new Set();
  const units = new Set();
  const changedDates = [];
  part.compared.days.forEach(day => {
    let touched = false;
    for (let n = 1; n <= 6; n++) {
      if (!day.cells.some(cell => /^(PERIOD|UNIT|CONTENT)\d$/.test(cell.key) && cell.key.endsWith(String(n)))) continue;
      [ocMirrorText_, ocPlanText_].forEach((read, index) => {
        const source = index === 0 ? part.mirrorView : plan;
        const subject = subjectOf(read(source, day.date, 'PERIOD' + n));
        if (!subject) return;
        subjects.add(subject.key);
        const progress = parseUnitProgress_(read(source, day.date, 'UNIT' + n));
        if (progress) units.add(subject.key + '\u0001' + normalizeUnitName_(progress.unitName));
        touched = true;
      });
    }
    if (touched) changedDates.push(day.date);
  });
  if (changedDates.length === 0) return [];

  const messages = [];
  const place = item => `${Number(item.date.slice(5, 7))}/${Number(item.date.slice(8))}(${ocDayLabel_(item.date)}) ${item.period}校時`;
  const lessons = new Map();
  [...plan.rowsByDate.keys()].sort().forEach(dateStr => {
    for (let n = 1; n <= 6; n++) {
      const subject = subjectOf(ocPlanText_(plan, dateStr, 'PERIOD' + n));
      const progress = parseUnitProgress_(ocPlanText_(plan, dateStr, 'UNIT' + n));
      if (!subject || !progress) continue;
      const key = subject.key + '\u0001' + normalizeUnitName_(progress.unitName);
      if (!units.has(key)) continue;
      if (!lessons.has(key)) lessons.set(key, []);
      lessons.get(key).push({ date: dateStr, period: n, subject: subject.label, unit: progress.unitName, hour: progress.currentHour, total: progress.totalHours });
    }
  });
  lessons.forEach(list => {
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      // 変わった日をはさんでいない所は、前からそうだったもの。言わない
      if (b.hour === a.hour + 1 || !changedDates.some(date => a.date <= date && date <= b.date)) continue;
      const name = `${b.subject}「${b.unit}」`;
      if (b.hour === a.hour) messages.push(`${name}：${a.hour}/${a.total} が、${place(a)}と${place(b)}の2か所にあります。`);
      else if (b.hour < a.hour) messages.push(`${name}：${place(a)}が ${a.hour}/${a.total}、つぎの${place(b)}が ${b.hour}/${b.total} で、順番が逆です。`);
      else {
        const missing = b.hour === a.hour + 2 ? `${a.hour + 1}` : `${a.hour + 1}〜${b.hour - 1}`;
        messages.push(`${name}：${missing}時間目がありません（${place(a)}が ${a.hour}/${a.total}、つぎの${place(b)}が ${b.hour}/${b.total}）。`);
      }
    }
  });

  // 変わった週の中で、同じ教科のほかのコマには単元があるのに、空のままのコマ（教科ごとに1つの文にする）
  const emptyBySubject = new Map();
  [...new Set(changedDates.map(ocMondayOf_))].sort().forEach(monday => {
    const withUnit = new Set();
    const empty = [];
    for (let i = 0; i < 7; i++) {
      const dateStr = ocShiftDate_(monday, i);
      for (let n = 1; n <= 6; n++) {
        const subject = subjectOf(ocPlanText_(plan, dateStr, 'PERIOD' + n));
        if (!subject || !subjects.has(subject.key) || !master[subject.key]) continue;
        if (ocPlanText_(plan, dateStr, 'UNIT' + n).trim()) withUnit.add(subject.key);
        else if (!ocPlanText_(plan, dateStr, 'CONTENT' + n).trim()) empty.push({ date: dateStr, period: n, subject: subject });
      }
    }
    empty.filter(item => withUnit.has(item.subject.key)).forEach(item => {
      if (!emptyBySubject.has(item.subject.label)) emptyBySubject.set(item.subject.label, []);
      emptyBySubject.get(item.subject.label).push(place(item));
    });
  });
  emptyBySubject.forEach((places, label) => messages.push(`${label}：単元が空のままのコマがあります（`
    + places.slice(0, 5).join('、') + (places.length > 5 ? ` ほか${places.length - 5}コマ` : '') + '）。'));
  return messages;
}

// ===================================================
// ===== 画面へ返す形 =====
// ===================================================

/** 変わった日の1つを、画面に出す形にします。 */
function ocDayCard_(day) {
  return {
    date: day.date,
    dayLabel: ocDayLabel_(day.date),
    kind: day.kind,
    doubled: day.doubled,
    sig: ocDaySignature_(day),
    cells: day.cells.map(cell => ({
      label: cell.key === 'REFLECTION' && ocWeekday_(day.date) === 0 ? '週のまとめ' : ocKeyLabel_(cell.key),
      before: cell.before,
      after: cell.after
    }))
  };
}

/** 変わった日の1つの印。画面に出したあとに、さらに変わっていないかを見分けるために使います。 */
function ocDaySignature_(day) {
  return ocSignature_([day.date, day.kind, day.doubled, day.count, day.cells]);
}

/** タスクの列の名前（画面のことば）。 */
function ocTaskFieldLabels_() {
  return ['番号', '内容', '準備物', '期日', '出どころ', '状態', '優先度', 'メモ'];
}

/** 単元マスタ・タスクの変わったものを、画面に出す形にします。 */
function ocTableCard_(part) {
  return {
    kind: part.table.kind,
    title: part.title,
    sig: ocTableSignature_(part),
    total: part.items.length,
    withoutId: part.table.kind === 'tasks' ? part.nowRows.filter(texts => !texts[0].trim()).length : 0,
    items: part.items.slice(0, OC_MAX_DAYS_).map(item => {
      const texts = (item.after || item.before)[0];
      return {
        kind: item.kind,
        name: part.table.kind === 'units' ? `${texts[0]}「${texts[1]}」` : (texts[1] || '（内容が空のタスク）'),
        count: (item.after || item.before).length,
        lines: item.kind === 'changed'
          ? (part.table.kind === 'units' ? ocUnitLines_(item) : ocTaskLines_(item)).slice(0, 20) : []
      };
    })
  };
}

function ocTableSignature_(part) {
  return ocSignature_(part.items);
}

/** 単元の変わった所（何時間目のどの欄が、どう変わったか）。 */
function ocUnitLines_(item) {
  const lines = [];
  const totals = rows => [...new Set(rows.map(texts => texts[2]))].join('・');
  if (totals(item.before) !== totals(item.after)) {
    lines.push({ label: '総時間数', before: totals(item.before), after: totals(item.after) });
  }
  // 同じ「何時間目」が2行あることもあるので、その中での順番も鍵にする
  const byHour = rows => {
    const map = new Map();
    const seen = {};
    rows.forEach(texts => {
      seen[texts[3]] = (seen[texts[3]] || 0) + 1;
      map.set(texts[3] + '\u0001' + seen[texts[3]], texts);
    });
    return map;
  };
  const before = byHour(item.before);
  const after = byHour(item.after);
  new Set([...before.keys(), ...after.keys()]).forEach(key => {
    const a = before.get(key);
    const b = after.get(key);
    const label = (key.split('\u0001')[0] || '？') + '時間目';
    if (!a) lines.push({ label: label + '（足された）', before: '', after: b[4] });
    else if (!b) lines.push({ label: label + '（消えた）', before: a[4], after: '' });
    else if (a[4] !== b[4]) lines.push({ label: label + 'の学習活動', before: a[4], after: b[4] });
  });
  if (lines.length === 0) lines.push({ label: '行の順番や、教科・単元名の空白', before: '', after: '変わりました' });
  return lines;
}

/** タスクの変わった所。 */
function ocTaskLines_(item) {
  const labels = ocTaskFieldLabels_();
  if (item.before.length !== item.after.length) {
    return [{ label: '同じ番号の行の数', before: String(item.before.length), after: String(item.after.length) }];
  }
  const lines = [];
  item.after.forEach((texts, index) => texts.forEach((text, column) => {
    const old = item.before[index][column];
    if (old !== text) lines.push({ label: labels[column], before: old, after: text });
  }));
  return lines;
}

/** 見出しが無くなった欄を、画面に出す形にします。 */
function ocHeadingCards_(part) {
  return (part.noDate ? ['DATE'] : part.compared ? part.compared.headings : []).map(key => ({
    label: ocKeyLabel_(key), was: part.noDate ? '日付' : part.mirrorView.headings[key],
    required: key === 'DATE' || P2_REQUIRED_WRITE_KEYS_.indexOf(key) >= 0
  }));
}

/** いまの学級のシートが見つからないとき（名前が変わった・消えた）の知らせ。無ければ空。 */
function ocMissingClassNote_(ss) {
  if (!isMultiClassEnabled_()) return '';
  const active = getActiveClassSheetName_();
  if (active === SHEET_NAME_DATABASE || ss.peekSheet_(active)) return '';
  const entry = getClassList_().find(item => item.sheetName === active);
  return `学級「${entry ? entry.name : active}」のシート「${active}」が見つかりません。いま画面に出ているのは、シート「${SHEET_NAME_DATABASE}」の学級です。`
    + 'スプレッドシートを開き、シートの名前が変わっていたら元に戻してください。';
}

/** 見張っていた単元マスタ・タスクのシートが見つからないときの知らせ。無ければ空。 */
function ocMissingTablesNote_(ss) {
  const gone = [SHEET_NAME_UNIT_MASTER, SHEET_NAME_TASK]
    .filter(title => tGetProp_(ocFlagKey_(ss, title)) && !ocWatchedSheet_(ss, title));
  return gone.length === 0 ? '' : `シート「${gone.join('」と「')}」が見つかりません。スプレッドシートを開き、`
    + 'シートの名前が変わっていたら元に戻してください。消えていたら、「ファイル」の「変更履歴」から戻せます。';
}

/**
 * 調べた結果を、画面へ返す形にします。
 * @param {Object} state ocCompare_ の結果
 * @param {string} mondayDateStr 画面に出ている週の月曜日
 * @param {string[]} notes 先生に伝える文
 */
function ocAnswer_(state, mondayDateStr, notes) {
  const part = state.parts[0];
  const compared = part.compared || { days: [] };
  const master = state.parts.find(item => item.title === SHEET_NAME_UNIT_MASTER);
  const gaps = part.compared && compared.days.length > 0 ? ocFindGaps_(part, master ? master.values : []) : [];
  const tables = state.parts.slice(1).filter(item => item.hasChanges).map(ocTableCard_);
  const headings = ocHeadingCards_(part);
  const missingClass = ocMissingClassNote_(state.ss);
  return {
    success: true,
    sheetName: part.title,
    count: compared.days.length + tables.length + headings.length,
    days: compared.days.slice(0, OC_MAX_DAYS_).map(ocDayCard_),
    totalDays: compared.days.length,
    totalCells: compared.days.reduce((sum, day) => sum + day.cells.length, 0),
    daysSig: ocSignature_(compared.days.map(ocDaySignature_)),
    headings: headings,
    headingsSig: ocSignature_(headings),
    tables: tables,
    gaps: gaps.slice(0, OC_MAX_GAPS_),
    moreGaps: Math.max(0, gaps.length - OC_MAX_GAPS_),
    warning: missingClass + ocMissingTablesNote_(state.ss), // 直すまで出しつづける知らせ（無ければ空文字）
    notes: notes || [], // 1回だけ伝える知らせ
    heldPost: ocHeldPost_(state, missingClass),
    autoPost: getAutoPostStatus_(), // 設定タブの「自動投稿がどうなったか」を、いまの状態にそろえる
    weekRevision: part.plan && mondayDateStr ? ocWeekRevision_(part, mondayDateStr) : ''
  };
}

/** 画面に出ている週の、いまの版。画面の版とちがえば、画面が古い。 */
function ocWeekRevision_(part, mondayDateStr) {
  const dates = p2WeekDateStrings_(mondayDateStr);
  const rowState = p2ReadRowsForDates_(part.sheet, part.plan.cols, dates);
  return computeWeekRevision_([...rowState.rowByDate.values()], part.plan.cols, dates);
}

// ===================================================
// ===== 自動投稿を待つ =====
// ===================================================

/**
 * Classroom への自動投稿を、先生が確かめるまで待つべきかを決めます（05_Classroom.gs から呼ぶ）。
 *
 * 自動投稿は先生の見ていないところで走り、子どもに届いた投稿は取り消せません。アプリの外で
 * 変わった予定は、先生が確かめるまで送らないようにします。待つのは、**投稿する文が変わるときだけ**
 * です。ほかの日や、投稿に入らない欄（学習内容など）が変わっただけなら、いつもどおり投稿します。
 * @param {Object} ss スプレッドシート
 * @param {string} title 週案のシートの名前
 * @param {{rows: Array[], cols: Object}} plan 週案の行（日付の列は Date）と列マップ
 * @param {?Array[]} mirrorValues 控えの値（週案と同じ通信で読んだもの。無ければ null）
 * @param {function(Array[], Object): Object} compose 投稿の文を組み立てる関数（schedulePostComposer_）
 * @param {Object} post plan から組み立てた投稿
 * @returns {?{message: string, target: string, sheet: string}} 待たなくてよければ null。
 *   target は投稿する日、sheet は学級のシート名
 */
function ocHoldPost_(ss, title, plan, mirrorValues, compose, post) {
  if (!ocHoldIsOn_()) return null;

  // いまの学級のシートが見つからず、別の学級のシートを読んでいる
  const missingClass = ocMissingClassNote_(ss);
  if (missingClass) {
    return { target: ocPostTarget_(post), sheet: getActiveClassSheetName_(), message: '投稿しませんでした。' + missingClass };
  }

  const flag = tGetProp_(ocFlagKey_(ss, title));
  if (flag === 'stale') return null; // アプリの都合で控えを作りなおす途中。待つ理由が無い
  if (!mirrorValues || !ocMirrorIsSound_(title, mirrorValues)) {
    if (!flag) return null; // まだ見張りをはじめていない（控えを作りかけたまま止まったときも）
    return {
      target: ocPostTarget_(post), sheet: title,
      message: '週案が変わったかどうかを見くらべるための控えが無くなっていたので、投稿しませんでした。アプリを開くと作り直します。'
    };
  }

  const before = ocConfirmedPlan_(plan.rows, plan.cols, ocMirrorView_(mirrorValues), ocMirrorSheet_(ss, title).getMaxRows());
  const confirmed = compose(before.rows, before.cols);
  const text = result => (result.skip ? '' : ocText_(result.text));
  if (ocPostTarget_(post) === ocPostTarget_(confirmed) && text(post) === text(confirmed)) return null;
  return {
    target: [ocPostTarget_(post), ocPostTarget_(confirmed)].filter(Boolean).sort()[0], // 早い方の日までに確かめてほしい
    sheet: title,
    message: 'アプリの外で変わった予定があったので、投稿しませんでした。'
  };
}

/** 変わった予定を確かめるまで、自動投稿を待つ設定か（はじめは待つ）。 */
function ocHoldIsOn_() {
  return tGetProp_(SP_KEY_AUTO_POST_HOLD) !== 'off';
}

/** 投稿する日（"yyyy/MM/dd"）。投稿しないときは空文字。 */
function ocPostTarget_(post) {
  return post.skip ? '' : formatDate(post.targetDate);
}

/**
 * 週案のシートと控えを、1回の通信で読みます（05_Classroom.gs の自動投稿から呼ぶ）。
 * @returns {?Array[]} 控えの値。控えが無いとき・待たない設定のときは null
 */
function ocReadWithMirror_(ss, title) {
  const mirror = ocHoldIsOn_() ? ocMirrorSheet_(ss, title) : null;
  const grids = ss.readSheets_(mirror ? [title, mirror.getName()] : [title]);
  return mirror ? grids[1] : null;
}

/**
 * 先生が確かめた内容だけの週案を組み立てます。まだ確かめていない「変わった所」は、前の内容にします。
 * 控えの無い日（控えの行より先の日）と、見張っていない欄は、いまのシートのままです。
 * @returns {{rows: Array[], cols: Object}} rows は dbData と同じ形（見出しの行は無い。同じ日付は1行だけ）。
 *   cols は列マップ（シートから見出しが消えた欄も、控えにあれば入っている）
 */
function ocConfirmedPlan_(dbData, dbCols, mirrorView, maxRow) {
  const cols = Object.assign({}, dbCols);
  const keys = ocKeys_().filter(key => mirrorView.headings[key]);
  let width = dbData.reduce((max, row) => Math.max(max, row.length), 0);
  keys.forEach(key => { if (!cols[key]) cols[key] = ++width; });
  const fill = (row, dateStr) => {
    keys.forEach(key => {
      const index = cols[key] - 1;
      const text = ocMirrorText_(mirrorView, dateStr, key);
      // 変わっていない欄は、読んだ値のまま。文字にそろえると、0 や FALSE（数式の結果に多い）が
      // 投稿の文に出たり出なかったりして、変わっていないのに投稿を待ってしまう
      if (ocText_(row[index]) !== text) row[index] = text;
    });
    return row;
  };
  const seen = new Set();
  const rows = [];
  dbData.forEach(row => {
    const date = row[dbCols.DATE - 1];
    const dateStr = date instanceof Date ? formatDate(date) : '';
    if (!dateStr || seen.has(dateStr)) return;
    seen.add(dateStr);
    const mirrorRow = ocMirrorRow_(dateStr);
    rows.push(!mirrorRow || mirrorRow > maxRow ? row : fill(row.slice(), dateStr));
  });
  // アプリの外で行ごと消えた日
  mirrorView.days.forEach((day, dateStr) => {
    if (!day.recorded || seen.has(dateStr)) return;
    const row = [];
    row[dbCols.DATE - 1] = parseDate_(dateStr);
    rows.push(fill(row, dateStr));
  });
  return { rows: rows, cols: cols };
}

/**
 * 確かめるのを待っている自動投稿があれば、画面に出す形で返します。
 * 「いま投稿する」を押したときと同じ決めかた（ocHoldPost_）で、まだ待つかどうかを決めます。
 * 投稿する予定を確かめてあれば、ほかの日に変わった所が残っていても投稿できます。
 * @param {Object} state ocCompare_ の結果
 * @param {string} missingClass いまの学級のシートが見つからないときの知らせ（ocMissingClassNote_）
 * @returns {?{label: string, state: string}} label は投稿する日。state は
 *   'waiting' 変わった所を確かめてから ／ 'ready' いま投稿できる ／ 'late' もうその日になった・過ぎた
 */
function ocHeldPost_(state, missingClass) {
  const failure = getAutoPostStatus_().failure;
  const part = state.parts[0];
  if (!failure || !failure.held || failure.acknowledged) return null;
  if (failure.sheet !== (missingClass ? getActiveClassSheetName_() : part.title)) return null; // 別の学級の投稿

  let target = String(failure.target || '');
  let waiting = true;
  if (part.plan && !missingClass) {
    // 確かめた結果、投稿する日が変わっていることもある（休みになった日をとばすなど）
    const plan = { cols: part.plan.cols, rows: ocPlanRows_(part.plan) };
    const compose = schedulePostComposer_({ held: failure });
    const post = compose(plan.rows, plan.cols);
    const held = ocHoldPost_(state.ss, part.title, plan, part.mirrorValues, compose, post);
    waiting = !!held;
    target = held ? held.target : ocPostTarget_(post);
  }
  const late = target ? target <= formatDate(new Date()) : !waiting;
  return {
    label: target ? `${Number(target.slice(5, 7))}/${Number(target.slice(8))}(${ocDayLabel_(target)})` : '',
    state: late ? 'late' : (waiting ? 'waiting' : 'ready')
  };
}

/** ocPlanView_ の結果を、投稿を組み立てる関数に渡せる行にします（日付の列は Date。同じ日付は上の行だけ）。 */
function ocPlanRows_(plan) {
  return [...plan.rowsByDate].map(([dateStr, rows]) => {
    const row = plan.values[rows[0]].slice();
    row[plan.cols.DATE - 1] = parseDate_(dateStr);
    return row;
  });
}

// ===================================================
// ===== Webアプリ API =====
// ===================================================

/**
 * [Webアプリ API] アプリの外で変わった所を調べます。
 *
 * @param {string} mondayDateStr 画面に出ている週の月曜日（YYYY/MM/DD）
 * @param {string} [shownSheetName] 画面に出ている学級のシート名（複数学級モードのとき）
 * @returns {Object} { success, days, headings, tables, gaps, notes, count, weekRevision, … } ／
 *   ほかの処理が動いていて調べられないときは { success, busy: true } ／
 *   控えを作っている途中なら { success, more: true }（続けてもう一度呼ぶ）
 */
function getOutsideChangesFromWeb(mondayDateStr, shownSheetName) {
  try {
    validateParams_({ mondayDateStr }, {
      mondayDateStr: { type: 'string', required: true, pattern: /^\d{4}\/\d{1,2}\/\d{1,2}$/ }
    });
    const otherClass = ocOtherClassMessage_(shownSheetName);
    if (otherClass) return { success: false, error: otherClass };
    const ss = getSs_();
    const state = ocCompare_(ocLook_(ss));
    if (!state.hasChanges && !state.needsCare && !ocNextOtherClass_(ss)) return ocAnswer_(state, mondayDateStr, []);
    if (state.hasChanges) invalidateUnitProgressCache_(); // 5分間おぼえている「次は何時間目か」は、変わる前のもの

    const lock = tDataLock_();
    if (!lock.tryLock(8000)) return { success: true, busy: true };
    try {
      return ocCheckLocked_(ss, mondayDateStr);
    } finally {
      lock.releaseLock();
    }
  } catch (e) {
    logError('getOutsideChangesFromWeb', e);
    return { success: false, error: e.message };
  }
}

/**
 * 画面に出ている学級が、いまアプリで開いている学級とちがうときの文です（同じなら空文字）。
 * 別の窓で学級を切り替えると、画面だけが前の学級のまま残る。そのまま進むと、前の学級の画面に
 * 別の学級の変わった所を出し、選んだことも別の学級に効いてしまう。
 * @param {string} [shownSheetName] 画面に出ている学級のシート名。学級が1つだけのときは空
 */
function ocOtherClassMessage_(shownSheetName) {
  const active = isMultiClassEnabled_() ? getActiveClassSheetName_() : SHEET_NAME_DATABASE;
  if (!shownSheetName || shownSheetName === active) return '';
  const entry = getClassList_().find(item => item.sheetName === active);
  return `ほかの画面で、学級が「${entry ? entry.name : active}」に切り替わっています。`
    + 'アプリを開き直してから、もう一度お試しください。';
}

/** ロックの中で、手入れをしてから調べ直します。 */
function ocCheckLocked_(ss, mondayDateStr) {
  const notes = [];
  let state = ocCompare_(ocLook_(ss));

  // 控えの無いシートを、1枚だけ見張りはじめる
  const waiting = state.parts.filter(part => part.status !== 'ready' && !ocGaveUp_(ss, part.title))[0];
  if (waiting) {
    ocTryOnce_(ss, waiting.title, () => notes.push(...ocAdoptSheet_(ss, waiting.title)));
    // 単元マスタとタスクの控えが古くなるのは、まだ確かめていない所が無かったときだけ（ocSettleTable_）
    if (waiting.status === 'lost' || (waiting.status === 'stale' && waiting === state.parts[0])) {
      notes.push(`「${waiting.title}」の見くらべるための控えが使えなくなっていたので、作り直しました。作り直す前に変わった所は、お知らせできません。`);
    }
    return { success: true, more: true, notes: notes };
  }
  if (!guideIsCurrent_(state.guide) && !ocGaveUp_(ss, GUIDE_SHEET_NAME_)) {
    ocTryOnce_(ss, GUIDE_SHEET_NAME_, () => writeGuideSheet_(ss, state.guide));
    return { success: true, more: true, notes: notes };
  }

  const repaired = ocRepairPlan_(state);
  if (repaired.shifted) notes.push(OC_SHIFTED_NOTE_);
  if (repaired.repairedDates.length > 0) notes.push(ocRepairedDatesNote_(repaired.repairedDates));
  if (repaired.touched) state = ocCompare_(ocLook_(ss));
  if (ocFollowTimeFormulas_(state)) state = ocCompare_(ocLook_(ss));
  ocTidyPlan_(state);
  ocTidyTables_(state);

  const other = !state.hasChanges && ocNextOtherClass_(ss);
  if (other) ocTryOnce_(ss, other, () => ocAdoptSheet_(ss, other));
  const answer = ocAnswer_(state, mondayDateStr, notes);
  if (other && ocNextOtherClass_(ss)) answer.more = true;
  return answer;
}

/**
 * シートを用意する処理を試します。うまくいかないとき（編集を止められているなど）は、6時間は
 * 試しません。開くたびに同じ失敗をくり返すと、そのぶん先生を待たせてしまうためです。
 */
function ocTryOnce_(ss, title, fn) {
  try {
    fn();
  } catch (e) {
    logError('ocTryOnce_: ' + title, e);
    tCachePut_('ocGaveUp::' + ss.getId() + '::' + title, '1', 21600);
  }
}

function ocGaveUp_(ss, title) {
  return !!tCacheGet_('ocGaveUp::' + ss.getId() + '::' + title);
}

/** いま出していない学級のうち、まだ見張りをはじめていないシート（無ければ空文字）。 */
function ocNextOtherClass_(ss) {
  if (!isMultiClassEnabled_()) return '';
  const active = getDbSheet_(ss).getName();
  const isWatched = title => {
    const flag = tGetProp_(ocFlagKey_(ss, title));
    // ファイルごとコピーして使いはじめたときは、控えはあるのに印が無い
    return flag === 'ready' || (!flag && !!ss.peekSheet_(ocMirrorName_(title)));
  };
  const next = getClassList_().find(item => item.sheetName !== active && ss.peekSheet_(item.sheetName)
    && !isWatched(item.sheetName) && !ocGaveUp_(ss, item.sheetName));
  return next ? next.sheetName : '';
}

/**
 * [Webアプリ API] 変わった所を「このままでよい」とするか、「元に戻す」かを受けつけます。
 *
 * 画面に出したあとに、さらに変わっていることがあります。画面が見せていた内容の印（sig）を
 * 一緒に受け取り、いまの内容とちがえば、何もせずに新しい内容を返します（changed: true）。
 *
 * @param {Object} request { scope: 'day'|'days'|'headings'|'units'|'tasks', date, sig,
 *   action: 'accept'|'undo', monday: 画面に出ている週の月曜日,
 *   sheetName: 画面に出ている学級のシート名（複数学級モードのとき） }
 * @returns {Object} getOutsideChangesFromWeb と同じ形に、message を足したもの
 */
function resolveOutsideChangesFromWeb(request) {
  const lock = tDataLock_();
  try {
    lock.waitLock(20000);
  } catch (lockErr) {
    return { success: false, error: '前の操作がまだ終わっていません。少し待ってから、もう一度お試しください。' };
  }
  try {
    validateParams_({ request }, { request: { required: true, type: 'object' } });
    validateParams_(request, {
      monday: { type: 'string', required: true, pattern: /^\d{4}\/\d{1,2}\/\d{1,2}$/ },
      sig: { type: 'string', required: true }
    });
    const undo = request.action === 'undo';
    if (!undo && request.action !== 'accept') throw new Error('操作の種類が正しくありません。');
    const otherClass = ocOtherClassMessage_(request.sheetName);
    if (otherClass) return { success: false, error: otherClass };
    const ss = getSs_();
    if (undo) ss.refresh_(); // 行を足したり消したりする。シートの大きさは、覚えているものではなく、いまのもので決める
    const state = ocCompare_(ocLook_(ss));
    const part = ocRequestedPart_(state, request.scope);

    const stale = () => Object.assign(ocCheckLocked_(ss, request.monday), {
      changed: true, message: '画面に出したあとに、内容がさらに変わっていました。新しい内容を出しています。'
    });
    if (!part || part.status !== 'ready') return stale();

    let message;
    if (request.scope === 'day' || request.scope === 'days') {
      const days = !part.compared ? [] : request.scope === 'days'
        ? part.compared.days : part.compared.days.filter(day => day.date === request.date);
      const signature = request.scope === 'days'
        ? ocSignature_(days.map(ocDaySignature_)) : days.length > 0 && ocDaySignature_(days[0]);
      if (days.length === 0 || signature !== request.sig) return stale();
      message = undo ? ocUndoDays_(state, part, days) : ocAcceptDays_(state, part, days);
    } else if (request.scope === 'headings') {
      if (ocSignature_(ocHeadingCards_(part)) !== request.sig) return stale();
      message = ocAcceptHeadings_(state, part);
    } else {
      if (part.items.length === 0 || ocTableSignature_(part) !== request.sig) return stale();
      message = undo ? ocUndoTable_(state, part) : ocAcceptTable_(state, part);
    }
    return Object.assign(ocCheckLocked_(ss, request.monday), { message: message });
  } catch (e) {
    logError('resolveOutsideChangesFromWeb', e);
    return { success: false, error: e.message };
  } finally {
    lock.releaseLock();
  }
}

/** 操作の対象のシート。 */
function ocRequestedPart_(state, scope) {
  if (scope === 'units') return state.parts.find(part => part.title === SHEET_NAME_UNIT_MASTER);
  if (scope === 'tasks') return state.parts.find(part => part.title === SHEET_NAME_TASK);
  if (['day', 'days', 'headings'].indexOf(scope) < 0) throw new Error('操作の対象が正しくありません。');
  return state.parts[0];
}

/** 記録に残す1行（中身は書かない。何日・何か所かだけ）。 */
function ocRecord_(action, part, summary, detail) {
  p3RecordAudit_(action, 'outside', part.title, summary, null, detail, 'outside_' + Utilities.getUuid());
}

function ocDaysSummary_(days) {
  return {
    dates: days.slice(0, 60).map(day => day.date).join(' '),
    days: days.length,
    cells: days.reduce((sum, day) => sum + day.cells.length, 0)
  };
}

// ===================================================
// ===== このままでよい =====
// ===================================================

/** 変わった日を、いまの中身のまま控えに写します。 */
function ocAcceptDays_(state, part, days) {
  state.ss.writeBlocks_(ocBlocks_(part.mirror.getName(),
    days.reduce((all, day) => all.concat(ocMirrorCells_(part.plan, day.date)), [])));
  ocRecord_('OUTSIDE_ACCEPT', part, `アプリの外で変わった ${days.length} 日ぶんを、このままでよいと確認`, ocDaysSummary_(days));
  return days.length === 1 ? 'このまま使います。' : `${days.length}日ぶんを、このまま使います。`;
}

/** 見出しが無くなった欄を、見張るのをやめます（その欄を使わないことにした、という意味になる）。 */
function ocAcceptHeadings_(state, part) {
  if (part.noDate) throw new Error('「日付」の見出しが無いと、アプリは週案を読めません。見出しを元に戻してください。');
  const keys = part.compared.headings;
  const required = keys.filter(key => P2_REQUIRED_WRITE_KEYS_.indexOf(key) >= 0);
  if (required.length > 0) {
    throw new Error(`「${required.map(key => part.mirrorView.headings[key]).join('」「')}」の見出しが無いと、週案を保存できません。見出しを元に戻してください。`);
  }
  state.ss.writeBlocks_(ocBlocks_(part.mirror.getName(),
    keys.map(key => ({ row: 2, column: ocKeyColumn_(key), value: '' }))));
  ocRecord_('OUTSIDE_ACCEPT', part, '見出しの無くなった欄を、このままでよいと確認', { headings: keys.map(ocKeyLabel_).join(' ') });
  return 'このまま使います。見出しを戻せば、またその欄を使えます。';
}

/**
 * 単元マスタ・タスクを、いまの中身のまま控えに写します。
 * 番号（TaskID）の無いタスクには番号を付けます。無いままだと、アプリの一覧に出ないためです。
 */
function ocAcceptTable_(state, part) {
  const ss = state.ss;
  if (part.table.kind === 'tasks') {
    const cells = [];
    part.values.forEach((row, index) => {
      const texts = ocTableTexts_(part.table, row);
      if (index === 0 || texts[0].trim() || !texts.some(text => text !== '')) return;
      cells.push({ row: index + 1, column: 1, value: 'tsk_' + Utilities.getUuid().split('-')[0] });
    });
    ss.writeBlocks_(ocBlocks_(part.title, cells));
  }
  ocWriteTableMirror_(ss, part.table, part.mirror, part.mirrorRows,
    ocTableRows_(part.table, ss.peekValues_(part.title) || part.values));
  ocRecord_('OUTSIDE_ACCEPT', part, `アプリの外で変わった「${part.title}」を、このままでよいと確認`, { items: part.items.length });
  invalidateUnitProgressCache_();
  return `「${part.title}」を、このまま使います。`;
}

// ===================================================
// ===== 元に戻す =====
// ===================================================

/**
 * 変わった日を、控えにある中身へ戻します。行ごと消えた日は、行を足して戻します。
 * 戻す前の内容は、復元ポイント（多いときは完全バックアップ）に残します。
 */
function ocUndoDays_(state, part, days) {
  const ss = state.ss;
  const plan = part.plan;
  const saved = ocSaveBeforeUndo_(ss, part, days);
  const isFormula = ocFormulaAt_(ss.readSheets_([part.title], { render: 'FORMULA' })[0]);

  const inserted = ocInsertDays_(part, days.filter(day => day.kind === 'missing').map(day => day.date), isFormula);
  const cells = inserted.cells;
  const mirrorCells = [];
  let left = 0; // 数式なので、戻さなかったマス
  days.forEach(day => {
    const place = inserted.places.get(day.date);
    const now = place.from < 0 ? [] : plan.values[place.from];
    ocKeys_().forEach(key => {
      const column = plan.cols[key];
      if (!column || !part.mirrorView.headings[key]) return;
      const before = ocMirrorText_(part.mirrorView, day.date, key);
      if (before === ocText_(now[column - 1])) return;
      if (isFormula(place, column)) left++;
      else cells.push({ row: place.row, column: column, value: before });
    });
    if (day.kind === 'added') {
      const row = ocMirrorRow_(day.date);
      mirrorCells.push({ row: row, column: 1, value: day.date }, { row: row, column: 2, value: String(day.count) });
    }
  });
  if (left > 0 && cells.length === 0) throw new Error(OC_ALL_FORMULAS_);
  ss.writeBlocks_(ocBlocks_(part.title, cells).concat(ocBlocks_(part.mirror.getName(), mirrorCells)));
  p2ForgetCalendar_(part.sheet);

  invalidateUnitProgressCache_();
  ocRecord_('OUTSIDE_UNDO', part, `アプリの外で変わった ${days.length} 日ぶんを、元に戻した`,
    Object.assign(ocDaysSummary_(days), saved));
  return (days.length === 1 ? '元に戻しました。' : `${days.length}日ぶんを元に戻しました。`)
    + (saved.backupId ? '戻す前の内容は、完全バックアップに残っています。' : '戻す前の内容は、復元ポイントに残っています。')
    + ocFormulaNote_(left);
}

/** 変わったマスが数式ばかりで、1つも戻せなかったときの文。 */
const OC_ALL_FORMULAS_ = '数式の結果が出ているマスなので、元に戻せませんでした。スプレッドシートの方で、もとの数式をなおしてください。';

/** 数式のマスを戻さなかったときに足す文。 */
function ocFormulaNote_(left) {
  return left > 0 ? '数式の結果が出ているマスは、戻していません。' : '';
}

/** 元に戻す前の内容を残します。週が多いときは、復元ポイントではなく完全バックアップにします。 */
function ocSaveBeforeUndo_(ss, part, days) {
  ensureDataProtectionReady_();
  const mondays = [...new Set(days.map(day => ocMondayOf_(day.date)))];
  if (mondays.length > OC_MAX_SNAPSHOT_WEEKS_) {
    return { backupId: p3CreateFullBackup_('アプリの外で変わった所を元に戻す直前').id };
  }
  return {
    snapshotIds: mondays.map(monday => {
      const dates = p2WeekDateStrings_(monday);
      const rowState = p2ReadRowsForDates_(part.sheet, part.plan.cols, dates);
      return p3CreateSnapshot_('week', part.title + '::' + monday, '自動: アプリの外で変わった所を戻す前', {
        schemaVersion: P3_SCHEMA_VERSION_,
        spreadsheetId: ss.getId(),
        activeSheet: part.title,
        week: {
          success: true, mondayDateStr: monday,
          days: p3AddTimes_(p2BuildWeekDays_(rowState, part.plan.cols, dates, {}), rowState, part.plan.cols),
          revision: computeWeekRevision_([...rowState.rowByDate.values()], part.plan.cols, dates)
        }
      });
    }).join(' ')
  };
}

/**
 * 消えた日の行を、日付の順の場所に足します。土日の行だけを全部消されたときのように、
 * 何十か所に分かれていても、通信の回数は変わりません。
 *
 * 日付・曜日・週の番号は、ここでは書かずに返します。中身と一緒に1回で書くためです。別々に書くと、
 * 途中で失敗したときに曜日の無い行ができ、もう一度「元に戻す」を押しても空のままになります。
 * @param {Object} part 週案の part
 * @param {string[]} dates 足す日（"yyyy/MM/dd"・昇順）
 * @param {function(Object, number): boolean} isFormula 数式の結果が出る所か（ocFormulaAt_）
 * @returns {{places: Map<string, {row: number, from: number, above: number}>, cells: Object[]}}
 *   places は「日付 → 行を足したあとの場所」。row は1始まり。from はもとの行（0始まり。足した行は -1）で、
 *   above は、足した行のすぐ上にあった行（0始まり）。cells は、足した日の日付・曜日・週の番号
 */
function ocInsertDays_(part, dates, isFormula) {
  const plan = part.plan;
  const reused = ocReuseRows_(part, dates);
  const rowOf = new Map(reused); // 日付 → 0始まりの行（いまある行）
  plan.rowsByDate.forEach((rows, dateStr) => rowOf.set(dateStr, rows[0]));
  const known = [...rowOf.keys()].sort();

  const runs = [];
  dates.filter(dateStr => !reused.has(dateStr)).forEach(dateStr => {
    const last = runs[runs.length - 1];
    if (last && ocShiftDate_(last[last.length - 1], 1) === dateStr) last.push(dateStr);
    else runs.push([dateStr]);
  });

  // 同じ場所に入るまとまりが2つあれば、早い日が上（日付の順に並ぶ）
  const groups = runs.map(run => {
    const previous = known.filter(dateStr => dateStr < run[0]).pop();
    const next = known.find(dateStr => dateStr > run[0]);
    // at は入れる場所（0始まり）。前の日のすぐ下。前の日が無ければ、次の日のすぐ上
    return { at: previous ? rowOf.get(previous) + 1 : (next ? rowOf.get(next) : 1), run: run };
  }).sort((a, b) => a.at - b.at || (a.run[0] < b.run[0] ? -1 : 1));
  // 下から足す。上から足すと、その分だけ下の場所がずれる
  part.sheet.changeRows_(groups.slice().reverse().map(
    group => ({ insert: group.at, count: group.run.length, likeBelow: group.at === 1 })));

  const places = new Map();
  let shift = 0; // 上に足した行の数。その分だけ下へずれている
  groups.forEach(group => {
    group.run.forEach((dateStr, index) => places.set(dateStr,
      { row: group.at + shift + index + 1, from: -1, above: group.at - 1 }));
    shift += group.run.length;
  });
  rowOf.forEach((index, dateStr) => places.set(dateStr, {
    row: index + groups.filter(group => group.at <= index).reduce((sum, group) => sum + group.run.length, 0) + 1,
    from: index
  }));

  // 曜日と週の番号は、空のところだけ入れる。日付から出す数式のことがあり、日付が無いあいだは空に見えている
  const weekNumber = ocWeekNumbers_(part);
  const cells = [];
  dates.forEach(dateStr => {
    const place = places.get(dateStr);
    const now = place.from < 0 ? [] : plan.values[place.from];
    cells.push({ row: place.row, column: plan.cols.DATE, value: ocSerialOf_(dateStr) });
    [[plan.cols.DAY_OF_WEEK, ocDayLabel_], [plan.cols.WEEK_NUM, weekNumber]].forEach(([column, make]) => {
      if (!column || p2Text_(now[column - 1]) !== '' || isFormula(place, column)) return;
      cells.push({ row: place.row, column: column, value: make(dateStr) });
    });
  });
  part.sheet.setDateFormatForCells_(plan.cols.DATE, dates.map(dateStr => places.get(dateStr).row).sort((a, b) => a - b));
  return { places: places, cells: cells };
}

/**
 * 行は残っていて、日付だけが消えている（読めなくなっている）日をさがします。その行の日付を
 * 書き直せばよく、行を足すと同じ日の行が2つ並んでしまいます。
 * 前の日のすぐ下の行の日付が読めず、中身が控えと同じ（または空）のときだけ、その日の行とみなします。
 * @returns {Map<string, number>} 日付 → 0始まりの行
 */
function ocReuseRows_(part, dates) {
  const plan = part.plan;
  const dated = new Set([].concat(...plan.rowsByDate.values())); // 日付の読める行
  const found = new Map();
  dates.forEach(dateStr => {
    const previous = ocShiftDate_(dateStr, -1);
    const above = found.has(previous) ? found.get(previous) : (plan.rowsByDate.get(previous) || [])[0];
    if (above === undefined) return;
    const row = plan.values[above + 1];
    if (!row || dated.has(above + 1)) return;
    const same = ocKeys_().every(key => {
      const text = plan.cols[key] ? ocText_(row[plan.cols[key] - 1]) : '';
      return text === '' || text === ocMirrorText_(part.mirrorView, dateStr, key);
    });
    if (same) found.set(dateStr, above + 1);
  });
  return found;
}

/**
 * 日付から「第何週」を出す関数を返します。番号の入っている、すぐ前の日から数えます（前に無ければ、
 * いちばん早い日から）。どの日にも番号が無ければ、カレンダーを作ったときと同じに、最初の日を第1週とします。
 * @param {Object} part 週案の part
 * @returns {function(string): number}
 */
function ocWeekNumbers_(part) {
  const plan = part.plan;
  const monday = dateStr => ocSerialOf_(ocMondayOf_(dateStr));
  const known = [];
  plan.rowsByDate.forEach((rows, dateStr) => {
    const week = plan.values[rows[0]][plan.cols.WEEK_NUM - 1];
    if (typeof week === 'number') known.push({ dateStr: dateStr, week: week });
  });
  known.sort((a, b) => (a.dateStr < b.dateStr ? -1 : 1));
  if (known.length === 0) {
    const first = [...part.mirrorView.days].filter(([, day]) => day.recorded).map(([dateStr]) => dateStr).sort()[0];
    known.push({ dateStr: first, week: 1 });
  }
  return dateStr => {
    const near = known.filter(item => item.dateStr < dateStr).pop() || known[0];
    return near.week + (monday(dateStr) - monday(near.dateStr)) / 7;
  };
}

/**
 * 単元マスタ・タスクを、控えにある行へ戻します。
 *
 * 右の列に、先生が自分のメモを書いていることがあります。メモがほかの行にずれないように、1行ずつ
 * 相手を決めて、変わったマスだけを書きます。足された行は消し、消えた行はもとの場所に入れます。
 */
function ocUndoTable_(state, part) {
  const ss = state.ss;
  const table = part.table;
  const layout = ocLayoutRows_(table, part.values, part.mirrorRows);
  const isFormula = ocFormulaAt_(ss.readSheets_([part.title], { render: 'FORMULA' })[0]);
  const cells = [];
  const dateCells = [];
  let left = 0; // 数式なので、戻さなかったマス
  part.mirrorRows.forEach((texts, index) => {
    const place = layout.places[index];
    const now = place.from < 0 ? [] : ocTableTexts_(table, part.values[place.from]);
    texts.forEach((text, column) => {
      if (text === (now[column] || '')) return;
      if (isFormula(place, column + 1)) { left++; return; }
      const cell = { row: place.row, column: column + 1, value: ocTableValue_(table, column + 1, text) };
      cells.push(cell);
      if (cell.value instanceof Date) dateCells.push(cell);
    });
  });
  if (left > 0 && cells.length === 0 && layout.steps.length === 0) throw new Error(OC_ALL_FORMULAS_);

  const isUnits = table.kind === 'units';
  const saved = isUnits ? ocSaveUnitMaster_(ss, part) : ocTrashChangedTasks_(part);
  // 消す行の右の列に書いてあるものは、復元ポイントやごみ箱には入らない
  const losesNotes = layout.removed.some(index => part.values[index].slice(table.width).some(value => p2Text_(value) !== ''));
  if (losesNotes) saved.backupId = p3CreateFullBackup_('アプリの外で変わった所を元に戻す直前').id;

  part.sheet.changeRows_(layout.steps);
  table.dateColumns.forEach(column => part.sheet.setDateFormatForCells_(column,
    dateCells.filter(cell => cell.column === column).map(cell => cell.row), 'yyyy-mm-dd')); // アプリが書く期日と同じ形
  ss.writeBlocks_(ocBlocks_(part.title, cells));

  invalidateUnitProgressCache_();
  ocRecord_('OUTSIDE_UNDO', part, `アプリの外で変わった「${part.title}」を、元に戻した`,
    Object.assign({ items: part.items.length }, saved));
  return `「${part.title}」を元に戻しました。`
    + (isUnits ? '戻す前の内容は、復元ポイントに残っています。' : '戻す前のタスクは、ごみ箱に残っています。')
    + (losesNotes ? '消した行の右に書いてあったものは、完全バックアップに残っています。' : '')
    + ocFormulaNote_(left);
}

/**
 * 単元マスタ・タスクの行を控えのとおりにするための、行の動かしかたを決めます（読み書きはしません）。
 * @param {Object} table ocTables_ の1つ
 * @param {Array[]} values いまのシート全体
 * @param {string[][]} wanted 控えの行
 * @returns {{steps: Object[], places: Array<{row: number, from: number, above: number}>, removed: number[]}}
 *   steps は changeRows_ に渡す形。places は、控えの1行ごとの、動かしたあとの場所（ocInsertDays_ と同じ形）。
 *   removed は、消す行（動かす前の行。0始まり）
 */
function ocLayoutRows_(table, values, wanted) {
  const rows = values.map((row, index) => ({ index: index, texts: ocTableTexts_(table, row) })).slice(1);
  const now = rows.filter(item => item.texts.some(text => text !== ''));
  const blanks = new Set(rows.filter(item => now.indexOf(item) < 0).map(item => item.index));
  const partners = ocMatchRows_(table, wanted, now.map(item => item.texts));
  const used = new Set(partners);
  // 相手の見つからない行は、すぐ上の行の、1つ下にある行を書きかえて使う（まるごと書きかえられた行）
  let previous = -1;
  partners.forEach((partner, index) => {
    if (partner < 0 && previous + 1 < now.length && !used.has(previous + 1)) {
      partners[index] = previous + 1;
      used.add(previous + 1);
    }
    if (partners[index] >= 0) previous = partners[index];
  });

  // 行の並びを手元で動かしながら、動かしかたを書きとめる。order は「いまの並び → 動かす前の行」
  const order = values.length > 0 ? values.map((row, index) => index) : [0];
  const steps = [];
  if (wanted.length === 0) { // 見出しの下の行をぜんぶ消すことはできないので、空の行を1つ残す
    steps.push({ insert: 1, count: 1, likeBelow: true });
    order.splice(1, 0, 'blank');
  }
  let last = 0; // 1つ前に決めた行の場所（はじめは見出し）
  const tokens = partners.map((partner, index) => (partner < 0 ? 'new' + index : now[partner].index));
  tokens.forEach((token, index) => {
    const at = order.indexOf(token);
    // 中身だけが消されて、空の行が残っている。前の「元に戻す」が、行を足したあとで止まったときも同じ
    if (at < 0 && blanks.has(order[last + 1])) {
      tokens[index] = order[last + 1];
      last++;
      return;
    }
    if (at > last) {
      last = at;
      return;
    }
    const step = steps[steps.length - 1];
    if (at >= 0) {
      steps.push({ move: at, to: last + 1 });
      order.splice(at, 1);
      last--;
    } else if (step && step.insert + step.count === last + 1) {
      step.count++;
    } else {
      steps.push({ insert: last + 1, count: 1, likeBelow: last === 0 });
    }
    order.splice(last + 1, 0, token);
    last++;
  });

  const removed = now.filter((item, index) => !used.has(index)).map(item => item.index);
  removed.map(index => order.indexOf(index)).sort((a, b) => b - a).forEach(at => {
    const step = steps[steps.length - 1];
    if (step && step.remove === at + 1) {
      step.remove = at;
      step.count++;
    } else {
      steps.push({ remove: at, count: 1 });
    }
    order.splice(at, 1);
  });

  let above = 0;
  return {
    steps: steps,
    removed: removed,
    places: tokens.map(token => {
      const from = typeof token === 'number' ? token : -1;
      if (from >= 0) above = from;
      return { row: order.indexOf(token) + 1, from: from, above: above };
    })
  };
}

/** 控えの文字を、シートに入れる値にします（総時間数などは数に、期日は日付に）。 */
function ocTableValue_(table, column, text) {
  if (table.dateColumns.indexOf(column) >= 0) {
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? parseDate_(text.replace(/-/g, '/')) : text;
  }
  return table.textColumns.indexOf(column) < 0 && /^\d+$/.test(text) ? Number(text) : text;
}

/** 元に戻す前の単元マスタを、復元ポイントに残します。 */
function ocSaveUnitMaster_(ss, part) {
  ensureDataProtectionReady_();
  return {
    snapshotId: p3CreateSnapshot_('unitMaster', 'sheet::' + SHEET_NAME_UNIT_MASTER, '自動: アプリの外で変わった所を戻す前', {
      schemaVersion: P3_SCHEMA_VERSION_,
      spreadsheetId: ss.getId(),
      scopeType: 'sheet',
      rowPages: p4PageRows_(part.nowRows.map(texts => texts.map((text, index) => ocTableValue_(part.table, index + 1, text))))
    })
  };
}

/** 元に戻すと無くなるタスク（足されたもの・書きかえられたもの）を、ごみ箱に残します。 */
function ocTrashChangedTasks_(part) {
  ensureDataProtectionReady_();
  const gone = part.items.reduce((all, item) => all.concat((item.after || []).filter(texts => (
    item.kind !== 'changed' || !item.before.some(old => ocSameRows_(old, texts))))), []);
  p3AppendTrashItems_(gone.map(texts => ({
    type: 'task', id: texts[0] || '（番号なし）', label: texts[1],
    payload: {
      id: texts[0], content: texts[1], resource: texts[2], dueDate: texts[3],
      source: texts[4], status: texts[5] || '未着手', priority: texts[6] || '中', memo: texts[7]
    }
  })));
  return { trashed: gone.length };
}
