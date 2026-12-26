// 週案の画面（本物の App_Js_*.html）を、「気まぐれな先生」と「遅かったり切れたりする通信」で動かし続ける足場。
//
// 通信は、頼んだ順に終わるとはかぎらない。どの順で答えが届いても、打った文字が消えず、
// 前の内容が出たままにもならないことを、乱数で作ったたくさんの筋書きで確かめる。
// 筋書きは番号（seed）で決まるので、見つかった失敗は、同じ番号でもう一度起こせる。
import { createHash } from 'node:crypto';
import { bootClient, clone } from './webapp-sandbox.mjs';

export const SHEET = 'データベース';
export const OTHER_SHEET = 'データベース_5の1';
const YEAR_START = Date.UTC(2026, 2, 30);   // 2026年度のカレンダーのはじめの月曜日
const WEEKS = 53;
const FIELDS = ['homework', 'items', 'event'];

/** 番号から、いつも同じ乱数の並びを作る（mulberry32）。 */
export function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ymd = ms => {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}`;
};
const msOf = text => { const [y, m, d] = text.split('/').map(Number); return Date.UTC(y, m - 1, d); };
const shift = (monday, weeks) => ymd(msOf(monday) + weeks * 7 * 86400000);

/** 週案のシートの役。読む・保存する・競合を見つける、のきまりは 12_Performance.gs と同じ。 */
export class PlanSheet {
  constructor() {
    this.active = SHEET;
    this.weeks = { [SHEET]: new Map(), [OTHER_SHEET]: new Map() };
  }

  days(sheet, monday) {
    const weeks = this.weeks[sheet];
    if (!weeks.has(monday)) {
      weeks.set(monday, Array.from({ length: 7 }, (_, d) => ({
        date: ymd(msOf(monday) + d * 86400000), dayLabel: '月火水木金土日'[d], found: this.hasRows(monday),
        event: '', preclass: '', morning: '', recess1: '', recess2: '', afterschool: '', homework: '', items: '',
        periods: Array.from({ length: 6 }, () => ({ subject: d < 5 ? '国語' : '', unit: '', content: '' }))
      })));
    }
    return weeks.get(monday);
  }

  hasRows(monday) { const n = (msOf(monday) - YEAR_START) / 604800000; return n >= 0 && n < WEEKS; }
  revision(sheet, monday) { return createHash('md5').update(JSON.stringify(this.days(sheet, monday))).digest('hex'); }

  read(monday) {
    return {
      success: true, mondayDateStr: monday, sheetName: this.active, weekNum: (msOf(monday) - YEAR_START) / 604800000 + 1,
      weekSummary: '', days: clone(this.days(this.active, monday)), revision: this.revision(this.active, monday)
    };
  }

  call(name, args) {
    switch (name) {
      case 'getWeeklyPlanDataV2': return this.read(args[0]);
      case 'getWeeklyPlansV2': {
        const wanted = args[0].filter((monday, i) => i === 0 || this.hasRows(monday));
        return { success: true, sheetName: this.active, weeks: wanted.map(monday => this.read(monday)),
          skipped: args[0].filter(monday => !wanted.includes(monday)) };
      }
      case 'saveWeeklyPlanDataProtected': return this.save(...args);
      case 'getUnitMasterForSuggest': return { success: true, subjects: ['国語'], masterMap: { 国語: [{ unitName: '物語', totalHours: 9 }] } };
      case 'getUnitProgressIndexFromWeb': return { success: true, sheetName: this.active, subjects: {}, counted: this.typed() };
      case 'getUnitMasterData': return { success: true, rows: [], subjects: [] };
      case 'getHoursViewFromWeb': return { success: true, sheetName: this.active, hoursData: {}, counted: this.typed() };
      case 'getMultiClassSettings': return this.classes();
      case 'getOutsideChangesFromWeb': return { success: true, sheetName: this.active, count: 0, totalDays: 0, days: [], daysSig: '',
        tables: [], headings: [], heldPost: null, warning: '', more: false, autoPost: null,
        weekRevision: this.revision(this.active, args[0]) };
      case 'switchActiveClassFromWeb':
        this.active = args[0];
        return { ...this.classes(), plans: args[1] ? this.call('getWeeklyPlansV2', [args[1]]) : undefined };
      default: throw new Error(`シートの役が知らない呼び出し: ${name}`);
    }
  }

  /** この学級の週案に入っている、先生の打った文字。（進み具合が、どこまで数えたものかを見分けるのに使う） */
  typed() { return [...new Set(JSON.stringify([...this.weeks[this.active].values()]).match(/\bt\d+/g))].sort().join(' '); }

  classes() {
    return { success: true, enabled: true, activeSheet: this.active,
      classes: [{ name: '4の2', sheetName: SHEET, grade: '4' }, { name: '5の1', sheetName: OTHER_SHEET, grade: '5' }] };
  }

  save(monday, days, base, source, expected) {
    const name = expected || this.active; // 切り替わっていても、書いた学級に入れる
    if (!this.weeks[name]) return { success: false, error: `この学級（シート「${name}」）は、いまは使われていません。` };
    const now = this.days(name, monday);
    const revision = this.revision(name, monday);
    const changed = days.map((day, i) => i).filter(i => JSON.stringify(days[i]) !== JSON.stringify(now[i]));
    if (base && base !== revision && changed.length) {
      return { success: false, conflict: true, error: '変わっています', current: { mondayDateStr: monday, revision, days: clone(now) } };
    }
    changed.forEach(i => { now[i] = clone(days[i]); });
    return { success: true, message: `${changed.length}日分を保存しました`, updatedCount: changed.length,
      revision: this.revision(name, monday), days: clone(now) };
  }
}

/**
 * 筋書きを1つ動かす。
 * @param {Object} plan seed: 番号 / steps: 先生のすることの数 / failures: 通信が切れる割合 /
 *   others: ほかの端末が書きこむ割合（書く所は、先生と同じマスのこともある） / switches: 学級を切り替えるか
 * @returns {Promise<string[]>} 見つかったおかしな所（なければ空）
 */
export async function simulate({ seed, steps = 60, failures = 0, others = 0, switches = false }) {
  const random = randomFrom(seed);
  const pick = list => list[Math.floor(random() * list.length)];
  const between = (low, high) => low + Math.floor(random() * (high - low));
  const sheet = new PlanSheet();
  const app = bootClient({ protectedOverrides: true, serverMethods: ['getOutsideChangesFromWeb'] });
  const { STATE, clock } = app;
  const start = Date.UTC(2026, 11, 21, 0, 0, 0);
  app.context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [start + clock.now])); }
    static now() { return start + clock.now; }
  };

  const problems = [];
  const story = [];
  const tell = text => story.push(`${(clock.now / 1000).toFixed(1)}秒 ${text}`);
  const fail = text => problems.push(`${text}\n${story.slice(-25).join('\n')}`);

  // ---------- 画面の役 ----------
  let grid = null;      // 画面の表に出ている中身（編集中なら、入力欄の中身）
  let dialog = null;
  app.context.__sim = {
    render: days => { grid = clone(days); },
    blank: () => { grid = null; },
    collect: () => (STATE.editMode && grid ? clone(grid) : clone(STATE.weekData.days))
  };
  app.run(`
    renderWeekGrid = function (days) { __sim.render(days); };
    rerenderGridPreservingFocus = function () { renderWeekGrid(STATE.weekData.days); };
    collectCurrentEditData = function () { return STATE.weekData ? __sim.collect() : null; };
    (function (original) {
      p2ShowWeekLoading = function (opts) { original(opts); if (!(opts && opts.quiet)) __sim.blank(); };
    })(p2ShowWeekLoading);
    renderMultiClassSettingsUI = renderAutoPostStatus = ocRefreshLists_ = function () {};
    (function (original) {
      askWhichToKeep_ = function (week) { __sim.asked = week; original(week); };
    })(askWhichToKeep_);
  `);
  Object.assign(app.context.Swal, {
    fire: options => new Promise(resolve => { dialog = { options, resolve }; }),
    isVisible: () => !!dialog
  });

  // ---------- 通信の役 ----------
  const flying = new Set();
  const lost = []; // 答えが来なかった通信
  app.inflight.push = call => {
    const cuts = random() < failures ? pick(['行き', '帰り', '答えが来ない']) : '';
    flying.add(call);
    call.args = clone(call.args);
    clock.setTimeout(() => {
      const answer = cuts === '行き' ? null : clone(sheet.call(call.name, call.args));
      clock.setTimeout(() => {
        flying.delete(call);
        tell(`← ${call.name}${cuts ? `（${cuts}）` : answer.conflict ? '（ほかでも直されていた）' : ''}`);
        if (cuts === '答えが来ない') { lost.push(call); return; }
        if (cuts) call.handlers.fail(new Error('通信が切れました'));
        else call.handlers.ok(answer);
      }, between(50, 900));
    }, between(100, 1800));
    tell(`→ ${call.name} ${typeof call.args[0] === 'string' ? call.args[0] : JSON.stringify(call.args[0])}`);
  };

  // ---------- 打った文字の行方 ----------
  const marks = [];   // 先生が打った { text, sheet, monday, cell, dropped } と、ほかの端末が書いた { …, isOthers }
  let nextMark = 0;
  const has = (days, text) => !!days && days.some(day => [...FIELDS, 'afterschool'].some(field => (day[field] || '').split(' ').includes(text)));
  const shownSheet = () => STATE.multiClass.activeSheet || SHEET;
  const weekKey = mark => `${mark.sheet}::${mark.monday}`;
  const unsaved = app.run('unsavedWeeks_');
  const wanted = app.run('wantedDays_');
  const isInSheet = mark => has(sheet.days(mark.sheet, mark.monday), mark.text);
  const isWaiting = mark => !!unsaved[weekKey(mark)] && has(wanted(unsaved[weekKey(mark)]), mark.text);
  const isShown = mark => !!STATE.weekData && !STATE.weekLoading && !!grid
    && mark.sheet === shownSheet() && mark.monday === STATE.weekData.mondayDateStr;
  const report = (mark, text) => { mark.dropped = true; fail(text); };

  /** いつ見ても成り立つはずのこと。 */
  const look = () => {
    for (const mark of marks.filter(item => !item.dropped)) {
      if (mark.isOthers) {
        if (!isInSheet(mark)) report(mark, `ほかの端末で書いた「${mark.text}」（${mark.cell}）が、知らせずに消されました`);
        continue;
      }
      if (!isInSheet(mark) && !isWaiting(mark) && !(STATE.editMode && isShown(mark) && has(grid, mark.text))) {
        report(mark, `打った文字「${mark.text}」（${mark.cell}）が消えました`);
      } else if (isShown(mark) && !has(grid, mark.text)) {
        report(mark, `打った文字「${mark.text}」（${mark.cell}）が、その週の画面に出ていません`);
      }
    }
    if (!grid || !STATE.weekData || STATE.weekLoading) return;
    const monday = STATE.weekData.mondayDateStr;
    if (grid[0].date !== monday) fail(`${monday} の週のはずの画面に、${grid[0].date} の週が出ています`);
  };
  const settle = async () => { for (let i = 0; i < 6; i++) await null; };
  const pass = async ms => {
    // 少しずつ進める。通信の答えと先生の操作が、いろいろな順で重なるように
    for (let left = ms; left > 0; left -= 50) {
      clock.advance(Math.min(50, left));
      await settle();
      look();
    }
  };
  const toast = app.toasts.push.bind(app.toasts);
  app.toasts.push = item => { tell(`〔${item[0]}〕${item[1]}`); return toast(item); };

  // ---------- 先生のすること ----------
  const monday = () => STATE.weekData && STATE.weekData.mondayDateStr;
  const actions = {
    打つ() {
      if (!STATE.editMode || !grid) return;
      const text = `t${++nextMark}`;
      const day = between(0, 5);
      const field = pick(FIELDS);
      grid[day][field] = `${grid[day][field]} ${text}`.trim();
      const cell = `${grid[day].date} ${field}`;
      marks.push({ text, sheet: shownSheet(), monday: monday(), cell });
      tell(`打つ ${text}（${cell}）`);
    },
    編集() { if (!STATE.editMode) { tell('「編集」'); app.run('toggleEditMode()'); } },
    保存() { if (STATE.editMode) { tell('「保存する」'); app.run('saveWeeklyPlan()'); } },
    やめる() {
      if (!STATE.editMode) return;
      tell('「キャンセル」');
      // 前に「保存する」を押した分は、まだ送っている途中でも残る
      marks.filter(mark => !mark.isOthers && isShown(mark) && !isInSheet(mark) && !isWaiting(mark)).forEach(mark => { mark.dropped = true; });
      app.run('cancelEdit()');
    },
    次の週() { tell('次の週'); app.run('navigateWeek(1)'); },
    前の週() { tell('前の週'); app.run('navigateWeek(-1)'); },
    日付で移る() {
      const to = shift('2026/12/21', between(-10, 10));
      tell(`${to} へ移る`);
      app.run(`jumpToDate(${JSON.stringify(to.replace(/\//g, '-'))})`);
    },
    ほかの端末() {
      if (random() >= others) return;
      const target = shift(monday() || '2026/12/21', between(-2, 3));
      if (!sheet.hasRows(target)) return;
      const day = sheet.days(sheet.active, target)[between(0, 5)];
      const field = pick(['afterschool', 'afterschool', ...FIELDS]);
      const mark = { text: `o${++nextMark}`, sheet: sheet.active, monday: target, cell: `${day.date} ${field}`, isOthers: true };
      day[field] = `${day[field]} ${mark.text}`.trim();
      marks.push(mark);
      tell(`（ほかの端末が ${mark.cell} に ${mark.text} と書いた）`);
    },
    学級() {
      if (!switches || random() > 0.3) return;
      const to = shownSheet() === SHEET ? OTHER_SHEET : SHEET;
      tell(`学級を ${to} へ`);
      app.run(`onClassSwitcherChange(${JSON.stringify(to)})`);
    },
    戻る() {
      tell('ほかの画面から戻った');
      ['visibilitychange', 'focus', 'online'].forEach(type => [app.documentListeners, app.windowListeners]
        .forEach(listeners => (listeners.get(type) || []).forEach(fn => fn())));
    },
    帯() { if (!STATE.editMode && Object.keys(unsaved).length) { tell('帯のボタン'); app.run('onSaveNoticeClick()'); } }
  };
  const answerDialog = async (choices = ['isConfirmed', 'isDenied', 'isDismissed']) => {
    const { options, resolve } = dialog;
    if (!/同じ所が/.test(options.title)) throw new Error(`知らないダイアログ: ${options.title}`);
    const choice = pick(choices);
    tell(`〔${options.title}〕→ ${choice === 'isConfirmed' ? options.confirmButtonText : choice === 'isDenied' ? options.denyButtonText : options.cancelButtonText}`);
    dialog = null;
    // 選ばれなかったほうの文字は、消えてよい（ダイアログに出ていたマスの分だけ）
    const week = app.context.__sim.asked;
    if (choice !== 'isDismissed') {
      app.run('clashes_')(week).forEach(cell => marks
        .filter(mark => weekKey(mark) === week.key && mark.cell === cell.name && !mark.isOthers === (choice === 'isDenied'))
        .filter(mark => !(choice === 'isDenied' ? has([cell.day], mark.text) : wanted(week).some(day => has([day], mark.text))))
        .forEach(mark => { mark.dropped = true; }));
    }
    resolve({ isConfirmed: choice === 'isConfirmed', isDenied: choice === 'isDenied', isDismissed: choice === 'isDismissed' });
    await settle();
  };
  const usual = ['打つ', '打つ', '打つ', '編集', '編集', '保存', '保存', '次の週', '前の週', '前の週', '日付で移る', 'やめる',
    'ほかの端末', 'ほかの端末', '学級', '帯', '戻る'];

  // ---------- 筋書き ----------
  app.run('applyMultiClassState(' + JSON.stringify(sheet.classes()) + '); STATE.mondayStr = "2026/12/21"; doLoadWeeklyPlan();');
  await pass(between(0, 3000));
  for (let i = 0; i < steps && problems.length < 3; i++) {
    if (dialog) await answerDialog();
    else actions[pick(usual)]();
    await settle();
    look();
    await pass(pick([0, 50, 200, 700, 2000, 6000]));
  }

  // ---------- おわり: 編集していれば保存し、落ちつくのを待つ ----------
  failures = 0;
  const isBusy = () => dialog || STATE.editMode || STATE.weekLoading || STATE.weekLoadFailed || Object.keys(unsaved).length || flying.size;
  for (let i = 0; i < 60 && isBusy(); i++) {
    if (dialog) await answerDialog(['isConfirmed', 'isDenied']);
    else if (STATE.weekLoadFailed && !flying.size) { tell('「もう一度読み込む」'); app.run('retryLoadWeek()'); }
    else if (STATE.editMode) actions.保存();
    else if (app.run('!!problemWeek_()')) actions.帯();
    await pass(4000);
  }
  if (isBusy()) fail('いつまでたっても、保存が終わりません');
  if (lost.length) {
    await pass(75000); // 来ない答えを待っているあいだ（1分）は、前後の週を読まない
    lost.forEach(call => call.handlers.fail(new Error('だいぶたってから、切れたことが分かった')));
  }
  await pass(15000);
  for (let i = 0; i < 5 && STATE.weekLoading; i++) await pass(4000); // ちょうど読み直しているところなら、終わるまで
  for (const mark of marks.filter(item => !item.dropped && !isInSheet(item))) fail(`「${mark.text}」（${mark.cell}）が、シートに入っていません`);

  // ほかの端末がいま書いたばかりのことは、その週を開き直すまでは、出ていなくてよい
  const mine = days => JSON.stringify(days).replace(/o\d+ | ?o\d+/g, '');
  const isCurrent = where => {
    const now = monday();
    const isOpened = where !== 'おわり';
    if (STATE.weekLoading || STATE.weekLoadFailed || !grid) { fail(`${where}: 週案が出ていません`); return; }
    if (now !== STATE.mondayStr) fail(`${where}: 画面は ${now}、行き先は ${STATE.mondayStr}`);
    // 切り替えの答えが届かなかったら、そう知らせて前の学級のままでいる。次に週を読んだときに移る
    const real = sheet.days(isOpened ? sheet.active : shownSheet(), now);
    if (isOpened ? JSON.stringify(grid) !== JSON.stringify(real) : mine(grid) !== mine(real)) {
      fail(`${where}: ${now} の画面が、シートの中身とちがいます`);
    }
    if (isOpened && STATE.weekData.revision !== sheet.revision(sheet.active, now)) fail(`${where}: ${now} の版が、シートとちがいます`);
  };
  isCurrent('おわり');
  // ほかの週も、開いて落ちつけば、シートと同じになる
  for (const weeks of [1, 1, -3, -1]) {
    app.run(`navigateWeek(${weeks})`);
    await pass(12000);
    isCurrent('見て回る');
  }
  // 単元の進み具合と、年間の時数は、保存したことを、もう数えている
  for (const [what, ask] of [['単元の進み具合', 'p2WithUnitProgress_(__sim.take)'],
    ['年間の時数', `(function (year) {
      if (!hoursViewStore_.check(year, P2_SHOWN_FRESH_MS, __sim.take)) __sim.take(hoursViewStore_.last(year));
    })(String(STATE.hoursYear))`]]) {
    let counted = null;
    app.context.__sim.take = answer => { counted = answer && answer.counted; };
    app.run(ask);
    await pass(3000);
    if (counted !== sheet.typed()) fail(`${what}が、保存する前のままです`);
  }
  return problems;
}
