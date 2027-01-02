/**
 * @fileoverview 「次の週の下準備」: 毎週きまった曜日に、次の週の空いている所だけを、ひとりでに入れる
 *
 * 入れるのは次の3つです（設定で、1つずつ止められます）。
 *   1. 固定時間割 … 6校時までのどこにも、まだ何も書いていない日だけ。1コマでも書いてある日には入れません
 *      （5時間授業の日の6校時のように、わざと空けてあるかもしれないため）
 *   2. 単元・学習内容 … 「自動入力」と同じ計算（04_AutoFill.gs）で、空いているコマだけ
 *   3. いつもの朝学習・宿題・持ち物 … 登校日（1校時に予定がある日）の、空いている欄だけ
 *
 * ■ 先生の見ていない所で動くので、守ること
 * - はじめはオフ。先生が設定で「保存」を押すまで、トリガーは作りません。
 * - 文字や数式の入っているマスには書きません（マスに入れる所は weeklyPrepPut_ だけです）。
 * - 休みの日には入れません。迷うときは休みと見て、入れなかったことを知らせます。
 * - 書くものがあるときだけ、復元ポイント「次の週の下準備の前」を作ってから書きます。
 *   書く直前に週案を読み直し、途中で先生がシートに書いていたら、新しい中身でやり直します。
 *   続けて2回動いても、2回目は何もしません。
 * - AI は呼びません。送るのは、先生本人へのメールだけです。
 */

/** いつもの朝学習・宿題・持ち物。覚えるのも、画面に並べるのも、この順です。 */
const WEEKLY_PREP_USUAL_ = [
  { key: 'MORNING', label: '朝学習' }, { key: 'HOMEWORK', label: '宿題' }, { key: 'ITEMS', label: '持ち物' }
];

/** 「いつもの…」の1欄に書ける文字数。15欄を、プロパティ1つ（9KBまで）に入れます。 */
const WEEKLY_PREP_USUAL_MAX_ = 150;

/** トリガーの曜日（ScriptApp.WeekDay）。並びは日曜が 0。 */
const WEEKLY_PREP_WEEKDAYS_ = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

/** 行事の文のうち、「この日は休み」と読むことば。「休」の字があれば、どれも休みと読みます。 */
const WEEKLY_PREP_OFF_WORDS_ = new RegExp([
  '(?:[振繰]り?|ふり)(?:替え?|かえ(?=休|日|$|[ 、。・()\\n]))(?:休[業み]?)?日?', // 振替休業日・運動会の振替
  '[代振臨連全]?休(?:業日?|[校日み園講])?',
  '閉庁日?|閉校日|閉鎖|(?:登校|授業|学校)[はもがの]?(?:[な無][しい]|しない|しません|ありません)',
  '(?:開校|開港|創立)(?:[0-9]+周年)?の?記念日?|[都道府県市区町村]民の日|祝日|^\\(?祝\\)?$',
  '(?:自宅|在宅)学習|家庭学習(?:日|期間|(?=$|[ 、。・()\\n]))|年末年始|GW(?![A-Z])|ゴールデンウ[ィイ]ーク'
].join('|'));

/**
 * 「休み」などとあっても、学校はある日のことば。休みのことばは、これを消した残りからさがします。
 * ここに無いことばは、迷うときなので、休みと読みます（学校のある日なら、先生は「休みと見た日」の知らせで気づける）。
 */
const WEEKLY_PREP_SCHOOL_WORDS_ = new RegExp([
  '休み(?:時間|じかん)|(?:昼|ひる|朝|長|大|[0-9十]分|業間|行間|中間|なか)の?休み|(?:^|[ 、。・()\\nのは後])中休み', // 「午前中休み」は休み
  '(?:クラブ|部活動?|委員会|給食|水泳|プール|(?:朝|補充|放課後)学習|読書|朝の会|朝会|集会|練習|ALT|SC|カウンセラー|支援員|ボランティア'
    + '|実習生?|専科|教室|図書[室館]|通級|学童|先生|担任|[校会]長|教頭)[ はもがの]{0,2}(?:お?休み|休止)',
  '(?:休[み業校日]?|閉鎖|年末年始|GW|ゴールデンウ[ィイ]ーク)(?:直?前(?!半)|明け|解除'
    + '|(?:中?の)?(?:作品|課題|宿題|自由研究|図書|読書|しおり|計画|過ごし方|くらし|生活|思い出|事前))',
  '休日の?(?:授業|学校)?(?:参観|公開)|休(?:憩|けい|館|暇村)|[産育病]休|[振繰]り?替え?の?授業',
  '(?:記念日?|民の日)の?(?:児童|全校|運動|音楽|祝賀)?(?:集会|朝会|会|式典?|行事|給食|献立)'
].join('|'), 'g');

/** 結果に残す「気をつけること」の数と、1つの長さ。結果は、プロパティ1つ（9KBまで）に入れます。 */
const WEEKLY_PREP_NOTES_MAX_ = 8;
const WEEKLY_PREP_NOTE_LENGTH_ = 150;

// ===================================================
// ===== 設定 =====
// ===================================================

/** 覚えてあるもの（JSON）を読みます。無いとき・こわれているときは null。 */
function weeklyPrepStored_(key) {
  try {
    return JSON.parse(tGetProp_(key) || 'null');
  } catch (e) {
    return null;
  }
}

/**
 * いまの設定を返します。まだ一度も保存していなければ、はじめの値（オフ。入れるものは3つとも）です。
 * @returns {Object} enabled, weekday（日曜が 0）, hour, timetable, units, usual, mail … 設定
 *   ／ fiscalYear … 保存した年度 ／ saved … 保存したことがあるか
 *   ／ usualTexts … 月〜金の、いつもの［朝学習, 宿題, 持ち物］
 */
function weeklyPrepSettings_() {
  const usual = weeklyPrepStored_(SP_KEY_WEEKLY_PREP_USUAL) || [];
  const stored = weeklyPrepStored_(SP_KEY_WEEKLY_PREP);
  return Object.assign({
    enabled: false, weekday: 5, hour: 6, timetable: true, units: true, usual: true, mail: true,
    fiscalYear: fiscalYearOf_(formatDate(new Date()))
  }, stored, {
    saved: !!stored,
    usualTexts: [0, 1, 2, 3, 4].map(day => WEEKLY_PREP_USUAL_.map((item, i) => String((usual[day] || [])[i] || '')))
  });
}

/** 動く曜日と時刻の文。 */
function weeklyPrepScheduleText_(settings) {
  return `毎週 ${'日月火水木金土'.charAt(settings.weekday)}曜日 ${settings.hour} 時ごろ`;
}

/**
 * [Web API] 「次の週の下準備」の設定と、さいごの結果を返します。
 * @returns {Object} weeklyPrepSettings_ の中身と、result（さいごの結果）、vacations（これからの長期休業）
 */
function getWeeklyPrepSettings() {
  try {
    const today = formatDate(new Date());
    return Object.assign({ success: true }, weeklyPrepSettings_(), {
      usualMax: WEEKLY_PREP_USUAL_MAX_,
      result: weeklyPrepStored_(SP_KEY_WEEKLY_PREP_RESULT),
      vacations: vacationPeriods_(fiscalYearOf_(today)).filter(period => period.end >= today)
    });
  } catch (e) {
    logError('getWeeklyPrepSettings', e);
    return { success: false, error: e.message };
  }
}

/** 画面から届いた「いつもの朝学習・宿題・持ち物」を、覚える形にそろえます。 */
function weeklyPrepCheckedUsual_(texts) {
  return [0, 1, 2, 3, 4].map(day => WEEKLY_PREP_USUAL_.map((item, i) => {
    const text = String(((texts || [])[day] || [])[i] || '')
      .replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
    if (text.length > WEEKLY_PREP_USUAL_MAX_) {
      throw new Error(`${'月火水木金'.charAt(day)}曜日の「${item.label}」は、${WEEKLY_PREP_USUAL_MAX_}文字までにしてください。`);
    }
    return text;
  }));
}

/**
 * [Web API] 「次の週の下準備」の設定を保存し、トリガーをそろえます（オンなら作り直し、オフなら消します）。
 * @param {Object} settings weeklyPrepSettings_ の形
 * @returns {{success: boolean, message: string, error: ?string}}
 */
function saveWeeklyPrepSettings(settings) {
  try {
    const asked = settings || {};
    const weekday = parseInt(asked.weekday, 10);
    const hour = parseInt(asked.hour, 10);
    if (!(weekday >= 0 && weekday <= 6)) throw new Error('曜日を選んでください。');
    if (!(hour >= 0 && hour <= 23)) throw new Error('時刻は0〜23の整数で指定してください。');
    const usual = weeklyPrepCheckedUsual_(asked.usualTexts);

    const store = enabled => tSetProps_({
      [SP_KEY_WEEKLY_PREP]: JSON.stringify({
        enabled: enabled, weekday: weekday, hour: hour,
        timetable: !!asked.timetable, units: !!asked.units, usual: !!asked.usual, mail: !!asked.mail,
        fiscalYear: fiscalYearOf_(formatDate(new Date()))
      }),
      [SP_KEY_WEEKLY_PREP_USUAL]: JSON.stringify(usual)
    });

    // 「オン」と覚えるのは、トリガーができてから。先に覚えると、作れなかったときに、動かないのに動くように見える
    deleteTriggers_('prepareNextWeek');
    store(false);
    if (!asked.enabled) return { success: true, message: '保存しました（オフ。毎週の下準備はしません）' };

    if (asked.mail) { // 権限が無ければ、ここで例外になる。トリガーが動くときでは、先生に知らせられない
      MailApp.getRemainingDailyQuota();
      Session.getEffectiveUser().getEmail();
    }
    ScriptApp.newTrigger('prepareNextWeek').timeBased()
      .onWeekDay(ScriptApp.WeekDay[WEEKLY_PREP_WEEKDAYS_[weekday]]).atHour(hour).create();
    store(true);
    const schedule = weeklyPrepScheduleText_({ weekday: weekday, hour: hour });
    logInfo('次の週の下準備を設定: ' + schedule);
    return { success: true, message: `保存しました（オン。${schedule}に動きます）` };
  } catch (e) {
    logError('saveWeeklyPrepSettings', e);
    return { success: false, error: describeAuthError_(e, '次の週の下準備') };
  }
}

/** 「自動実行（トリガー）の状況」で解除したとき、設定も「オフ」にします。 */
function weeklyPrepTurnOff_() {
  const stored = weeklyPrepStored_(SP_KEY_WEEKLY_PREP);
  if (stored) tSetProp_(SP_KEY_WEEKLY_PREP, JSON.stringify(Object.assign(stored, { enabled: false })));
}

// ===================================================
// ===== 動かす =====
// ===================================================

/** [トリガー実行] 毎週の下準備。設定がオフなら、何もしません。 */
function prepareNextWeek() {
  weeklyPrepRun_(false);
}

/**
 * [Web API] 次の週の下準備を、いますぐします（毎週の設定がオフでも動きます）。
 * @param {string} [shownSheetName] 画面に出ている学級のシート名（requireShownClass_）
 * @returns {{success: boolean, message: string, error: string, result: Object}}
 */
function prepareNextWeekFromWeb(shownSheetName) {
  const result = weeklyPrepRun_(true, shownSheetName);
  return { success: result.ok, message: result.message, error: result.ok ? '' : result.message, result: result };
}

/** 次の週の月曜日（"yyyy/MM/dd"）。日曜日は、終わる週のうちと数えます。 */
function weeklyPrepMonday_() {
  return ocShiftDate_(ocMondayOf_(formatDate(new Date())), 7);
}

/**
 * ロックを取って下準備をし、メールで知らせて、結果を覚えます。例外は投げません。
 * @param {boolean} manual ボタンから動かしたか
 * @param {string} [shownSheetName] 画面に出ている学級のシート名
 * @returns {?Object} 結果。ok, message, monday, filled（入れた所）, gaps（まだ空いている所）,
 *   off（休みと見て入れなかった日）, notes（気をつけること）, mail（'sent' ／ 'failed' ／ 送らなければ ''）。
 *   設定がオフなのにトリガーが動いたとき（ロックを待つあいだにオフにしたときも）は null
 */
function weeklyPrepRun_(manual, shownSheetName) {
  const monday = weeklyPrepMonday_();
  const lock = tDataLock_();
  let result = { ok: false, message: '', filled: [], gaps: [], off: [], notes: [] };
  try {
    // ほかの書きこみが動いていたら、少し待って、もう一度だけ試す
    let locked = lock.tryLock(manual ? 10000 : 30000);
    if (!locked) {
      Utilities.sleep(manual ? 3000 : 60000);
      locked = lock.tryLock(manual ? 10000 : 60000);
    }
    tRereadUserProps_(); // 待つあいだに、ほかの画面で学級や設定が変わったかもしれない
    const settings = weeklyPrepSettings_();
    if (!manual && !settings.enabled) return null;
    if (!locked) throw new Error('ほかの保存や書きこみが終わらなかったので、できませんでした。少し待ってから、もう一度お試しください。');
    const fill = () => weeklyPrepFill_(monday, settings, manual, shownSheetName);
    const filled = fill() || fill(); // 途中で週案が変わっていたら、新しい中身で、もう一度だけ
    if (!filled) throw new Error('準備しているあいだに、週案が書きかえられたので、何も入れていません。少し待ってから、もう一度お試しください。');
    result = filled;
  } catch (e) {
    logError('weeklyPrepRun_', e);
    result.message = describeAuthError_(e, '次の週の下準備').substring(0, 400);
  } finally {
    lock.releaseLock(); // 取れていなければ何もしない
  }
  Object.assign(result, { at: new Date().toISOString(), manual: manual, monday: monday });
  weeklyPrepTell_(result);
  try {
    tSetProp_(SP_KEY_WEEKLY_PREP_RESULT, JSON.stringify(result));
  } catch (e) {
    logError('weeklyPrepRun_', e);
  }
  return result;
}

/**
 * その週（monday から7日間）の空いている所に入れます。ロックを取ってから呼ぶこと。できないときは例外を投げます。
 * @returns {?Object} 結果。書く直前に、その週の中身が変わっていたら、何も書かずに null
 */
function weeklyPrepFill_(monday, settings, manual, shownSheetName) {
  const dates = p2WeekDateStrings_(monday);
  const ss = getSs_();
  if (!manual) ss.refresh_(); // 覚えているシートの一覧が古いと、名前の変わった学級のシートを読みちがえる
  requireShownClass_(shownSheetName);
  const noClassSheet = ocMissingClassNote_(ss);
  if (noClassSheet) throw new Error(noClassSheet); // 代わりに「データベース」の学級へ書いてしまわない
  const sheet = getDbSheet_(ss);
  if (!sheet) throw new Error(dbSheetMissingMessage_());

  const week = weeklyPrepRead_(ss, sheet, dates);
  const { cols, rowState } = week;

  const result = { ok: true, message: '', filled: [], gaps: [], off: [], notes: [] };
  const days = weeklyPrepDays_(settings, sheet, week, dates, result);
  const open = days.filter(day => day.open);
  if (settings.timetable) result.notes.push(...weeklyPrepPutTimetable_(open, cols));
  if (settings.units) result.notes.push(...weeklyPrepPutUnits_(ss, days, cols));
  if (settings.usual) weeklyPrepPutUsual_(open, cols, settings.usualTexts);

  const keys = dbClearableInputKeys_();
  const before = day => rowState.rowByDate.get(day.date);
  const isNew = (day, key) => p2Text_(p2Cell_(day.row, cols, key)) !== p2Text_(p2Cell_(before(day), cols, key));
  const changed = open.filter(day => keys.some(key => isNew(day, key)));
  result.filled = changed.map(day => `${day.label} ${weeklyPrepFilledText_(key => isNew(day, key))}`);
  result.gaps.push(...open.map(day => [day.label, weeklyPrepGapText_(day, cols)]).filter(gap => gap[1]).map(gap => gap.join(' ')));
  const more = result.notes.length - WEEKLY_PREP_NOTES_MAX_;
  result.notes = result.notes.slice(0, WEEKLY_PREP_NOTES_MAX_).map(note => note.substring(0, WEEKLY_PREP_NOTE_LENGTH_));
  if (more > 0) result.notes.push(`ほかに${more}件あります。`);

  const className = isMultiClassEnabled_() ? (getClassList_().find(c => c.sheetName === sheet.getName()) || {}).name : '';
  const where = `${className ? `「${className}」の` : ''}${p2DateLabels_([monday])} からの週`;
  if (changed.length === 0) {
    result.message = `${where}に、新しく入れる所はありませんでした。`;
    return result;
  }

  let snapshotId = '';
  try {
    ensureDataProtectionReady_();
    snapshotId = p3SnapshotWeekRows_(sheet, cols, monday, rowState.rowByDate, '次の週の下準備の前');
  } catch (e) {
    throw new Error(`元に戻すための復元ポイントを作れなかったので、何も入れていません（${e.message}）。`);
  }
  if (weeklyPrepRead_(ss, sheet, dates).mark !== week.mark) return null;
  ocWritePlanCells_(sheet, cols, [].concat(...changed.map(day => keys.filter(key => isNew(day, key)).map(key => (
    { dateStr: day.date, rowNumber: rowState.rowNumberByDate.get(day.date), key: key, value: p2Cell_(day.row, cols, key) })))));
  invalidateUnitProgressCache_();
  p3RecordAudit_('WEEK_PREPARE', 'week', monday, `次の週の下準備 (${changed.length}日)`,
    { snapshotId: snapshotId, changedDates: changed.map(day => day.date).join(' ') }, null, 'prepare_' + Utilities.getUuid());
  result.message = `${where}に、${changed.length}日分を入れました。`;
  logInfo('次の週の下準備: ' + result.message);
  return result;
}

/**
 * その週の行を読みます。週案のシートは、ここでまるごと読み、進み具合や先の週の計算にも、同じ読みこみを使います。
 * 書く直前にもう一度読み、mark がちがえば、そのあいだに先生がシートに書いています（ロックは、シートへ直接書く人を止めない）。
 * @returns {{cols: Object, rowState: Object, isTyped: function(string, string): boolean, mark: string}}
 *   isTyped(日付, 列) は、数式の結果が出るマスなら false（ocTypedCells_）。mark は、その週の行と中身の印
 */
function weeklyPrepRead_(ss, sheet, dates) {
  const title = sheet.getName();
  const typed = ocTypedCells_(ss.readSheets_([title], { render: 'FORMULA' })[0]);
  ss.readSheets_([title]); // 文字は、あとに読む。数式を読むあいだに書かれた文字も、ここで分かる
  const cols = scanDbHeaderForSheet_(sheet);
  p2AssertWritableSchema_(cols, title);
  const rowState = p2LoadWeekRows_(sheet, cols, dates);
  const isTyped = (date, key) => typed(rowState.rowNumberByDate.get(date), cols[key]);
  const cell = (date, key) => [p2Text_(p2Cell_(rowState.rowByDate.get(date), cols, key)), isTyped(date, key)];
  const mark = ocSignature_([cols, dates.map(date => [rowState.rowNumberByDate.get(date), ocKeys_().map(key => cell(date, key))])]);
  return { cols: cols, rowState: rowState, isTyped: isTyped, mark: mark };
}

// ===================================================
// ===== 入れてよい日 =====
// ===================================================

/**
 * 次の週の1日ずつについて、入れてよい日かどうかを決めます。入れない日は、わけを result の off か gaps に足します。
 * @param {Object} week weeklyPrepRead_ の結果
 * @returns {Array<{date: string, index: number, label: string, row: ?Array, isTyped: function(string): boolean, open: boolean}>}
 *   row はその日の行の写し（ここに入れてから、変わったマスだけを書く）。index は月曜が 0
 */
function weeklyPrepDays_(settings, sheet, week, dates, result) {
  const cols = week.cols;
  const rowByDate = week.rowState.rowByDate;
  const holidays = weeklyPrepHolidays_(dates);
  const vacations = vacationPeriods_(fiscalYearOf_(dates[0]));
  const lost = weeklyPrepLostDays_(sheet, cols, rowByDate, dates);
  const left = { newYear: [], noRow: [], lost: [] };

  const days = dates.map((date, index) => {
    const row = rowByDate.get(date);
    const day = { date: date, index: index, label: p2DateLabels_([date]), row: row ? row.slice() : null,
      isTyped: key => week.isTyped(date, key), open: false };
    if (index > 4 && !weeklyPrepPeriods_(day, cols).some(p => p.subject)) return day; // 土日は、授業を入れてある日だけ
    const off = weeklyPrepOffReason_(date, p2Text_(p2Cell_(row, cols, 'EVENT')), holidays, vacations);
    if (fiscalYearOf_(date) !== settings.fiscalYear) left.newYear.push(date);
    else if (off) result.off.push(`${day.label} ${off}`);
    else if (!row) left.noRow.push(date);
    else if (lost.has(date)) left.lost.push(date);
    else day.open = true;
    return day;
  });

  // 年度が変わると、学級も時間割も変わる。前の学級の時間割を、新しい学級の週案に入れない
  if (left.newYear.length) {
    result.gaps.push(`${p2DateLabels_(left.newYear)} は新しい年度なので、入れていません。4月になったら、固定時間割と`
      + '「いつもの…」を新しい学級に合わせて、「次の週の下準備」の「保存」をもう一度押してください。');
  }
  if (left.noRow.length) {
    result.gaps.push(`${p2DateLabels_(left.noRow)} は、週案のシートに行が無いので、入れていません。`
      + '「設定」の「年間カレンダー生成機能（年度更新）」で作れます。');
  }
  if (left.lost.length) {
    result.gaps.push(`${p2DateLabels_(left.lost)} は、アプリの外で消えた文字があるので、入れていません。`
      + '週案の画面に出る「アプリの外で変わった所」で、先に確かめてください。');
  }
  // どの日にも入れられなければ、「できなかった」と知らせる（ぜんぶ休みの週は、これでよい）
  if (result.gaps.length && !result.off.length && !days.some(day => day.open)) throw new Error(result.gaps.join(''));
  return days;
}

/**
 * 祝日の一覧。覚えてあるものだけを使い、ここから取りには行きません。
 * その週の年の分が無いと、祝日に入れてしまうかもしれないので、例外にします。
 */
function weeklyPrepHolidays_(dates) {
  const holidays = tGetScriptProp_(SP_KEY_HOLIDAYS) ? getHolidayMap_() : {};
  const years = new Set(Object.keys(holidays).map(date => date.slice(0, 4)));
  if (!dates.every(date => years.has(date.slice(0, 4)))) {
    throw new Error('祝日の一覧がまだ無いので、何も入れていません。アプリの週案の画面を一度開いてから、もう一度お試しください。');
  }
  return holidays;
}

/** その日が休みなら、そのわけ。休みでなければ空。 */
function weeklyPrepOffReason_(date, event, holidays, vacations) {
  if (holidays[date]) return holidays[date];
  const vacation = vacations.find(period => period.start <= date && date <= period.end);
  if (vacation) return vacation.name;
  const word = weeklyPrepOffWord_(event, WEEKLY_PREP_SCHOOL_WORDS_);
  return word ? `行事に「${word}」` : '';
}

/** 行事の文にある、休みのことば（無ければ空）。except を渡すと、それにあたることばは、先に消しておきます。 */
function weeklyPrepOffWord_(event, except) {
  const text = event.normalize('NFKC').replace(/やすみ/g, '休み');
  const rest = except ? text.replace(except, ' ') : text;
  return (rest.trim().match(WEEKLY_PREP_OFF_WORDS_) || [''])[0];
}

/**
 * アプリの外で文字が消えて、まだ先生が確かめていない日。
 * そこへ入れると、控えも新しくなり、消えたことに気づけなくなります（21_OutsideChanges.gs）。
 * @returns {Set<string>}
 */
function weeklyPrepLostDays_(sheet, cols, rowByDate, dates) {
  const ss = sheet.getParent();
  const title = sheet.getName();
  const first = ocMirrorRow_(dates[0]);
  const mirror = first && tGetProp_(ocFlagKey_(ss, title)) === 'ready' ? ocMirrorSheet_(ss, title) : null;
  if (!mirror || first + dates.length - 1 > mirror.getMaxRows()) return new Set();
  const kept = mirror.getRange(first, 1, dates.length, ocPlanWidth_()).getValues();
  const wasKept = (index, key) => p2Text_(kept[index][0]) === dates[index] && p2Text_(kept[index][ocKeyColumn_(key) - 1]) !== '';
  return new Set(dates.filter((date, index) => dbClearableInputKeys_().some(key => (
    cols[key] && wasKept(index, key) && p2Text_(p2Cell_(rowByDate.get(date), cols, key)) === ''))));
}

// ===================================================
// ===== 空いているマスに入れる =====
// ===================================================

/** その日の1校時から6校時まで。 */
function weeklyPrepPeriods_(day, cols) {
  const text = key => p2Text_(p2Cell_(day.row, cols, key));
  return [1, 2, 3, 4, 5, 6].map(n => ({ subject: text('PERIOD' + n), unit: text('UNIT' + n), content: text('CONTENT' + n) }));
}

/**
 * マスが空いているか。空白や改行だけでも、文字があれば空いていません。
 * 何も見えていない数式も、空きではありません（消すと、復元ポイントからは戻せない）。
 */
function weeklyPrepIsEmpty_(day, cols, key) {
  return p2Text_(p2Cell_(day.row, cols, key)) === '' && day.isTyped(key);
}

/** マスが空いているときだけ入れます。 */
function weeklyPrepPut_(day, cols, key, text) {
  if (text && weeklyPrepIsEmpty_(day, cols, key)) p2SetRowValue_(day.row, cols, key, text);
}

/**
 * 固定時間割（時程・朝学習・教科・空きコマの印）を、授業を1つも書いていない日に入れます。
 * @returns {string[]} 気をつけること
 */
function weeklyPrepPutTimetable_(open, cols) {
  const table = getTimetableData_();
  const free = getTimetableFreeData_();
  const empty = open.filter(day => table[day.index] && table[day.index].slice(2).some(Boolean)
    && [1, 2, 3, 4, 5, 6].every(n => ['PERIOD', 'UNIT', 'CONTENT'].every(key => weeklyPrepIsEmpty_(day, cols, key + n))));
  empty.forEach(day => {
    DB_TIMETABLE_WRITE_KEYS_.forEach((key, i) => weeklyPrepPut_(day, cols, key, table[day.index][i]));
    DB_TIMETABLE_FREE_KEYS_.forEach((key, i) => {
      if (free[day.index][i]) weeklyPrepPut_(day, cols, key, markFreeContent_(''));
    });
  });
  // ほかの日は先生が書いてあるのに空いていた日は、わざと空けてある休みの日かもしれない。
  // 行事に「休み」などとあるのに、学校のある日と読んだ日（「クラブ休み」など）も、読みちがいかもしれない
  const doubtful = empty.length < open.length ? empty : empty.filter(day => weeklyPrepOffWord_(p2Text_(p2Cell_(day.row, cols, 'EVENT'))));
  if (doubtful.length === 0) return [];
  return [`${doubtful.map(day => day.label).join('、')} は、授業が1つも書いていなかったので、固定時間割を入れました。`
    + '休みの日なら、消して、行事に「代休」などと書いてください。'];
}

/**
 * 単元と学習内容を、「自動入力」と同じ計算（AIなし）で、空いているコマに入れます。
 * @returns {string[]} 気をつけること
 */
function weeklyPrepPutUnits_(ss, days, cols) {
  const week = days.map(day => ({
    date: day.date, found: !!day.row,
    periods: weeklyPrepPeriods_(day, cols).map((p, i) => {
      const fillable = day.open && weeklyPrepIsEmpty_(day, cols, 'UNIT' + (i + 1)) && weeklyPrepIsEmpty_(day, cols, 'CONTENT' + (i + 1));
      // 入れないコマのうち、単元の書いてあるコマは進み具合に数える。ほかのコマは、教科を消して計算から外す
      return { subject: fillable || parseUnitProgress_(p.unit) ? p.subject : '', unit: p.unit, content: p.content, fillable: fillable };
    })
  }));
  if (!week.some(day => day.periods.some(p => p.fillable && p.subject))) return [];
  if (!ss.getSheetByName(SHEET_NAME_UNIT_MASTER)) {
    return [`シート「${SHEET_NAME_UNIT_MASTER}」が見つからないので、単元と学習内容は入れていません。`];
  }
  const answer = calculateAutoFillForWebApp(days[0].date, week, { fillMode: 'empty', useAI: false });
  if (!answer.success) return [`単元と学習内容は、入れられませんでした（${answer.error}）。`];

  const lessons = [];
  answer.days.forEach((day, index) => day.periods.forEach((p, i) => {
    if (!p.fillable || !p.unit) return;
    lessons.push({ day: days[index], n: i + 1, subject: listSubjectNamesInCell_(p.subject)[0], unit: p.unit, content: p.content });
  }));
  const twice = weeklyPrepTwice_(lessons, days[days.length - 1].date);
  lessons.filter(lesson => !twice.has(lesson.subject)).forEach(lesson => {
    weeklyPrepPut_(lesson.day, cols, 'UNIT' + lesson.n, lesson.unit);
    weeklyPrepPut_(lesson.day, cols, 'CONTENT' + lesson.n, lesson.content);
  });
  return [...twice.values()].concat(weeklyPrepJoinSubjects_(answer.warnings));
}

/**
 * 計算の警告のうち、教科の名前だけがちがう文を、1つにまとめます（例: 単元マスタに教科「音楽」「図工」のデータが…）。
 * 単元マスタに無い教科の数だけ同じ文が並ぶと、ほかの知らせに気づけなくなります。
 */
function weeklyPrepJoinSubjects_(warnings) {
  const subject = /教科(「[^」]+」)/;
  const names = new Map(); // 教科の名前を抜いた文 → 抜いた名前
  warnings.forEach(text => {
    const sentence = text.replace(subject, '教科「」');
    names.set(sentence, (names.get(sentence) || '') + (text.match(subject) || ['', ''])[1]);
  });
  return [...names].map(([sentence, found]) => sentence.replace('教科「」', () => '教科' + found));
}

/**
 * 入れようとした時間が、もっと先の週にもう書いてある教科と、そのことを知らせる文。
 * 「自動入力」の計算は先の週を見ないので、先まで書いてあると、同じ時間を2つ作ってしまう。その教科には入れない。
 * @returns {Map<string, string>} 教科 → 文
 */
function weeklyPrepTwice_(lessons, lastDate) {
  const twice = new Map();
  if (lessons.length === 0) return twice;
  const later = [];
  const { cols, data } = readWholePlan_();
  data.slice(1).forEach(row => {
    const date = row[cols.DATE - 1];
    if (!(date instanceof Date) || formatDate(date) <= lastDate) return;
    weeklyPrepPeriods_({ row: row }, cols).forEach(p => {
      const unit = parseUnitProgress_(p.unit);
      if (unit) later.push({ date: formatDate(date), subject: p.subject, name: unit.unitName, hour: unit.currentHour });
    });
  });
  lessons.forEach(lesson => {
    const unit = parseUnitProgress_(lesson.unit);
    const same = later.find(other => other.hour === unit.currentHour && isSameUnitName_(other.name, unit.unitName)
      && subjectCellHasSubject_(other.subject, lesson.subject));
    if (!same || twice.has(lesson.subject)) return;
    twice.set(lesson.subject, `${lesson.subject}の「${lesson.unit}」は、先の ${p2DateLabels_([same.date])} にもう書いてあるので、`
      + `${lesson.subject}の単元は入れていません。`);
  });
  return twice;
}

/** いつもの朝学習・宿題・持ち物を、登校日（1校時に予定がある日）の空いている欄に入れます。 */
function weeklyPrepPutUsual_(open, cols, usualTexts) {
  open.forEach(day => {
    if (day.index > 4 || !p2Text_(p2Cell_(day.row, cols, 'PERIOD1')).trim()) return;
    WEEKLY_PREP_USUAL_.forEach((item, i) => weeklyPrepPut_(day, cols, item.key, usualTexts[day.index][i]));
  });
}

// ===================================================
// ===== 知らせる =====
// ===================================================

/** その日に入れたものの文（例: 固定時間割、単元（1・2校時）、宿題）。 */
function weeklyPrepFilledText_(isNew) {
  const periods = [1, 2, 3, 4, 5, 6];
  const units = periods.filter(n => isNew('UNIT' + n));
  return [periods.some(n => isNew('PERIOD' + n)) ? '固定時間割' : '', units.length ? `単元（${units.join('・')}校時）` : '']
    .concat(WEEKLY_PREP_USUAL_.map(item => (isNew(item.key) ? item.label : ''))).filter(Boolean).join('、');
}

/** その日にまだ空いているものの文。空いていなければ空文字。 */
function weeklyPrepGapText_(day, cols) {
  const periods = weeklyPrepPeriods_(day, cols);
  if (!periods.some(p => p.subject.trim())) return '時間割';
  const noUnit = periods.map((p, i) => (
    !p.unit.trim() && !p.content.trim() && listSubjectNamesInCell_(p.subject).some(name => name.indexOf('行事') < 0) ? i + 1 : 0
  )).filter(Boolean);
  const isLessonDay = day.index < 5 && periods[0].subject.trim();
  return [noUnit.length ? `単元（${noUnit.join('・')}校時）` : '']
    .concat(WEEKLY_PREP_USUAL_.map(item => (
      isLessonDay && item.key !== 'MORNING' && !p2Text_(p2Cell_(day.row, cols, item.key)).trim() ? item.label : '')))
    .filter(Boolean).join('、');
}

/**
 * 先生本人へ、結果をメールで知らせます。送るのは、先生がメールを「オン」にして保存してあるときだけです。
 * 何も入れず、空いている所も前に知らせたときと同じなら、送りません。メールが届かないと「何もすることが無い」と
 * 読めるので、ひとりでに動いてできなかったときは、できなかったことを送ります。
 * @param {Object} result weeklyPrepRun_ の結果。mail と told（前に知らせた中身の印）を書き足します
 */
function weeklyPrepTell_(result) {
  const settings = weeklyPrepSettings_();
  const told = (weeklyPrepStored_(SP_KEY_WEEKLY_PREP_RESULT) || {}).told || '';
  const mark = ocSignature_([result.monday, result.gaps]);
  const worth = result.ok ? result.filled.length > 0 || (result.gaps.length > 0 && mark !== told) : !result.manual;
  Object.assign(result, { mail: '', told: told });
  if (!settings.saved || !settings.mail || !worth) return;
  try {
    const email = Session.getEffectiveUser().getEmail();
    if (!email) throw new Error('送信先のメールアドレスが分かりません。');
    MailApp.sendEmail(email, result.ok ? '【週案】来週の下準備ができました' : '【週案】来週の下準備ができませんでした', weeklyPrepMailBody_(result));
    result.mail = 'sent';
    if (result.ok) result.told = mark;
  } catch (e) {
    logError('weeklyPrepTell_', e);
    result.mail = 'failed';
  }
}

/** メールの本文。 */
function weeklyPrepMailBody_(result) {
  const section = (title, lines) => (lines.length ? `■ ${title}\n${lines.map(line => '・' + line).join('\n')}\n\n` : '');
  return `${result.message}\n\n`
    + section('入れた所', result.filled)
    + section('まだ空いている所', result.gaps)
    + section('休みと見て入れなかった日', result.off)
    + section('気をつけること', result.notes)
    + (result.ok ? '' : 'アプリの「設定」の「次の週の下準備」にある「今すぐ次の週を準備する」で、もう一度できます。\n\n')
    + (result.filled.length ? '元に戻すときは、アプリの「設定」の「データ保全・復元」にある「復元ポイント一覧」で「次の週の下準備の前」を選びます。\n\n' : '')
    + '----\n週案エディタ（School Plan Note） 次の週の下準備\n（設定はWebアプリの「設定」画面から変更できます）';
}
