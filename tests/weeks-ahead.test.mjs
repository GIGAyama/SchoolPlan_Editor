import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, clone, makeDays, scriptBody, setWeek } from './helpers/webapp-sandbox.mjs';
import { simulate } from './helpers/plan-simulation.mjs';
import { createDocument } from './helpers/tiny-dom.mjs';

// 週案を先に読んでおき、週をめくっても待たせないこと（App_Js_20_Background.html）の検査。
//
// 先に読んだ中身は、そのあとで保存したり、ほかの端末が書いたりすると古くなる。すぐ出すことよりも、
// 打った文字が消えないこと・古い中身のまま直させないことのほうが大事なので、そちらを主に見る。

const MONDAY = '2026/08/17';
const NEXT = '2026/08/24';
const calls = (app, name) => app.inflight.filter(call => call.name === name);
const last = (app, name) => calls(app, name).at(-1);
const weekOf = (app, monday, tag = '') => {
  const [y, m, d] = monday.split('/').map(Number);
  const days = makeDays().map((day, i) => {
    const date = new Date(y, m - 1, d + i);
    return { ...day, date: app.run(`formatDateLocal(new Date(${date.getTime()}))`), event: tag };
  });
  return { success: true, mondayDateStr: monday, days, revision: `r-${monday}-${tag}`, weekNum: 1, weekSummary: '' };
};
/** 前後の週の読み込みに、頼まれた週をぜんぶ返す。 */
const giveWeeks = (app, call, tag) => call.handlers.ok({
  success: true, sheetName: '', skipped: [], weeks: call.args[0].map(monday => weekOf(app, monday, tag))
});

/** openPrepared のときと、同じ中身を返す。 */
const giveSame = (app, call) => call.handlers.ok({
  success: true, sheetName: '', skipped: [],
  weeks: call.args[0].map(monday => weekOf(app, monday, monday === MONDAY ? 'はじめ' : '先に読んだ'))
});

/** 8/17の週が出ていて、前後の週も用意できた画面。 */
function openPrepared(options = {}) {
  const app = bootClient({ protectedOverrides: true, serverMethods: ['getTodaysMondayStr', 'getWeekByNumberV2'], ...options });
  app.now = Date.UTC(2026, 7, 17);
  app.context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [app.now + app.clock.now])); }
    static now() { return app.now + app.clock.now; }
  };
  app.run(`STATE.mondayStr = '${MONDAY}'; doLoadWeeklyPlan();`);
  last(app, 'getWeeklyPlanDataV2').handlers.ok(weekOf(app, MONDAY, 'はじめ'));
  app.clock.advance(300);
  giveWeeks(app, last(app, 'getWeeklyPlansV2'), '先に読んだ');
  app.renders.length = 0;
  return app;
}
const shown = app => [app.STATE.weekData.mondayDateStr, app.STATE.weekData.days[0].event, app.STATE.weekLoading];

test('週が出たら、前後4週ぶんを1回にまとめて読む。めくると、読み込みを待たずに出る', () => {
  const app = bootClient({ protectedOverrides: true });
  app.run(`STATE.mondayStr = '${MONDAY}'; doLoadWeeklyPlan();`);
  last(app, 'getWeeklyPlanDataV2').handlers.ok(weekOf(app, MONDAY, 'はじめ'));
  assert.equal(calls(app, 'getWeeklyPlansV2').length, 0, '出たその場で読みはじめています');
  app.clock.advance(300);
  assert.deepEqual(calls(app, 'getWeeklyPlansV2').map(call => [...call.args[0]]), [[
    '2026/08/24', '2026/08/10', '2026/08/31', '2026/08/03', '2026/09/07', '2026/07/27', '2026/09/14', '2026/07/20']]);
  giveWeeks(app, last(app, 'getWeeklyPlansV2'), '先に読んだ');

  for (const [move, monday] of [[1, NEXT], [1, '2026/08/31'], [-1, NEXT], [-2, '2026/08/10']]) {
    app.run(`navigateWeek(${move});`);
    assert.deepEqual(shown(app), [monday, '先に読んだ', false]);
  }
  assert.equal(calls(app, 'getWeeklyPlanDataV2').length, 1, 'めくるたびに読みに行っています');
});

test('「今週」は、サーバにきかずに出す。端末の時計が合っていないときだけ、きく', () => {
  const app = openPrepared();
  for (const [now, monday] of [
    [Date.UTC(2026, 7, 16, 14, 59), '2026/08/10'], // 日本では日曜日の 23:59
    [Date.UTC(2026, 7, 16, 15, 0), MONDAY], // 月曜日の 0:00
    [Date.UTC(2026, 7, 23, 3, 0), MONDAY]]) { // 日曜日の昼
    app.now = now - app.clock.now;
    assert.equal(app.run('p2ThisMonday_()'), monday);
  }
  app.run(/function goToToday\(\) \{[\s\S]*?\n    \}\n/.exec(scriptBody('App_Js_01_Core.html'))[0]); // 足場では空にしてある
  app.run(`STATE.performance.isClockRight = true; STATE.mondayStr = '${NEXT}'; loadWeeklyPlan(); goToToday();`);
  assert.deepEqual(shown(app), [MONDAY, 'はじめ', false]);
  assert.equal(calls(app, 'getTodaysMondayStr').length, 0);

  app.run('STATE.performance.isClockRight = false; goToToday();');
  last(app, 'getTodaysMondayStr').handlers.ok(NEXT);
  assert.equal(app.STATE.weekData.mondayDateStr, NEXT);
});

test('週番号で移るとき、手元にある週ならすぐに出し、無ければ、さがした答えに入ってきた週を出す', () => {
  const app = openPrepared();
  const reads = () => calls(app, 'getWeeklyPlanDataV2').length;
  const before = reads();
  const numbered = (monday, weekNum) => ({ ...weekOf(app, monday, `第${weekNum}週`), weekNum });
  app.run(`p2CacheWeek(${JSON.stringify(numbered(NEXT, 22))}); jumpToWeek('22');`);
  assert.deepEqual(shown(app), [NEXT, '第22週', false]);
  assert.equal(calls(app, 'getWeekByNumberV2').length, 0);

  app.run(`jumpToWeek('40');`);
  const asked = last(app, 'getWeekByNumberV2');
  assert.equal(asked.args[0], '40');
  asked.handlers.ok({ success: true, sheetName: '', skipped: [], weeks: [numbered('2026/12/28', 40), numbered('2027/01/04', 41)] });
  assert.deepEqual(shown(app), ['2026/12/28', '第40週', false]);
  assert.equal(reads(), before, 'さがしたあとで、もう一度読みに行っています');

  app.run(`jumpToWeek('60');`);
  last(app, 'getWeekByNumberV2').handlers.ok({ success: true, weeks: [], skipped: [] });
  assert.deepEqual([...app.toasts.at(-1)], ['error', '指定された週が見つかりませんでした']);
  assert.equal(app.STATE.mondayStr, '2026/12/28');
});

test('「今週」や週番号の答えを待つあいだに、ほかの週へ移っていたら、連れ戻さない。見出しも変えない', () => {
  const answers = {
    '週番号（ある）': [`jumpToWeek('40');`, app => last(app, 'getWeekByNumberV2').handlers.ok(
      { success: true, sheetName: '', skipped: [], weeks: [weekOf(app, '2026/12/28', '第40週')] })],
    '週番号（無い）': [`jumpToWeek('60');`, app => last(app, 'getWeekByNumberV2').handlers.ok({ success: true, weeks: [], skipped: [] })],
    '週番号（切れた）': [`jumpToWeek('60');`, app => last(app, 'getWeekByNumberV2').handlers.fail(new Error('切れました'))],
    '今週': ['goToToday();', app => last(app, 'getTodaysMondayStr').handlers.ok('2026/08/10')]
  };
  for (const [name, [press, answer]] of Object.entries(answers)) {
    const doc = createDocument('<span id="weekLabel"></span><span id="weekRange"></span><span id="headerSubtitle"></span><input id="jumpWeekInput">');
    const app = openPrepared({ document: doc });
    const label = doc.getElementById('weekLabel');
    app.run(/function goToToday\(\) \{[\s\S]*?\n    \}\n/.exec(scriptBody('App_Js_01_Core.html'))[0]);
    app.run('updateWeekHeader = realUpdateWeekHeader; p2KeptWeeks_().forEach(function (week, i) { week.weekNum = i + 1; });');
    const nextLabel = `2026年 第${app.run(`p2GetCachedWeek('${NEXT}').weekNum`)}週`;
    app.run(press);
    app.run('navigateWeek(1);');
    answer(app);
    assert.deepEqual([...shown(app), label.textContent], [NEXT, '先に読んだ', false, nextLabel], name);

    app.run(press); // 移っていなければ、答えのとおりにする
    answer(app);
    if (name === '今週') assert.equal(app.STATE.mondayStr, '2026/08/10');
    if (name === '週番号（ある）') assert.equal(app.STATE.mondayStr, '2026/12/28');
    if (/無い|切れた/.test(name)) assert.deepEqual([app.STATE.mondayStr, label.textContent], [NEXT, nextLabel], name);
  }
});

test('無い週番号で探しても、見出しに「検索中...」「読み込み中...」が残らない（読み込みの途中でも、続けて探しても）', () => {
  const doc = createDocument('<span id="weekLabel"></span><span id="weekRange"></span><span id="headerSubtitle"></span><input id="jumpWeekInput"><input id="jumpDateInput"><div id="weekGrid"></div>');
  const app = openPrepared({ document: doc });
  const label = () => doc.getElementById('weekLabel').textContent;
  const notFound = call => call.handlers.ok({ success: true, weeks: [], skipped: [] });
  app.run('updateWeekHeader = realUpdateWeekHeader; updateWeekHeader(STATE.weekData.days, 1);');

  app.run(`jumpToWeek('60'); jumpToWeek('61');`);
  calls(app, 'getWeekByNumberV2').forEach(notFound);
  assert.equal(label(), '2026年 第1週');

  app.run(`jumpToDate('2026-12-14'); jumpToWeek('60');`); // 控えの無い週を、読んでいる途中
  assert.equal(label(), '検索中...');
  notFound(last(app, 'getWeekByNumberV2'));
  assert.equal(label(), '読み込み中...');
  last(app, 'getWeeklyPlanDataV2').handlers.ok({ ...weekOf(app, '2026/12/14', '届いた'), weekNum: 37 });
  assert.equal(label(), '2026年 第37週');

  app.run(`jumpToWeek('60'); STATE.weekData = null; STATE.weekLoadFailed = true;`);
  notFound(last(app, 'getWeekByNumberV2'));
  assert.equal(label(), '読み込めませんでした');
});

test('続けてめくっているあいだは読まず、止まったところで、出た週と足りない週だけを読む', () => {
  const app = openPrepared();
  app.clock.advance(60 * 1000);
  for (let i = 0; i < 3; i++) { app.run('navigateWeek(1);'); app.clock.advance(200); }
  assert.equal(calls(app, 'getWeeklyPlansV2').length, 1);
  app.clock.advance(300);
  // 出た週（いまの中身かを確かめる）と、まだ無い週。用意してあって新しい週は、読み直さない
  assert.deepEqual([...last(app, 'getWeeklyPlansV2').args[0]], ['2026/09/07', '2026/09/21', '2026/09/28', '2026/10/05']);
});

test('用意した週がほかの端末で直されていたら、出したあとで、いまの中身に替わる', () => {
  const app = openPrepared();
  app.clock.advance(60 * 1000);
  app.run('navigateWeek(1);');
  assert.deepEqual(shown(app), [NEXT, '先に読んだ', false]);
  app.clock.advance(300);
  giveWeeks(app, last(app, 'getWeeklyPlansV2'), 'ほかの端末で直した');
  assert.deepEqual(shown(app), [NEXT, 'ほかの端末で直した', false]);
});

test('届いた中身が、出ている週と同じなら描き直さない（打ちはじめた欄からカーソルが外れるため）', () => {
  const app = openPrepared();
  app.clock.advance(60 * 1000);
  app.run('navigateWeek(1); toggleEditMode();'); // 出てすぐに編集を始めた
  app.renders.length = 0;
  app.clock.advance(300);
  giveWeeks(app, last(app, 'getWeeklyPlansV2'), '先に読んだ');
  assert.equal(app.renders.length, 0);
  assert.equal(app.STATE.editMode, true);
});

test('夜をまたいだら、中身が同じでも描き直す（「きょう」の色と「未記入」の札が、前の日のまま残らない）', () => {
  const app = openPrepared();
  const drawn = () => { app.renders.length = 0; app.run('loadWeeklyPlan();'); return app.renders.length; };
  assert.equal(drawn(), 0);
  app.now += 24 * 60 * 60 * 1000;
  assert.equal(drawn(), 1);
  assert.equal(drawn(), 0);

  app.run('toggleEditMode();');
  app.renders.length = 0;
  app.now += 24 * 60 * 60 * 1000;
  app.run(`p2ApplyWeekData(p2GetCachedWeek('${MONDAY}'), { kept: true });`);
  assert.equal(app.renders.length, 0, '編集を始めた欄から、カーソルが外れます');
});

test('打ちはじめたあとに、ほかの端末で直した中身が届いても、打った文字は残る。保存すると、どちらの直しも残る', async () => {
  for (const field of ['homework', 'items']) { // ほかの端末で直したのが、同じマスか、ちがうマスか
    const app = openPrepared();
    const asked = [];
    app.context.Swal.fire = options => { asked.push(options.title); return Promise.resolve({}); };
    app.clock.advance(60 * 1000);
    app.run('navigateWeek(1); toggleEditMode();');
    app.STATE.weekData.days[1].homework = '打ちかけ';
    app.clock.advance(300);
    const read = last(app, 'getWeeklyPlansV2');
    const weeks = read.args[0].map(monday => weekOf(app, monday, '先に読んだ'));
    const now = weeks.find(week => week.mondayDateStr === NEXT);
    now.days[1][field] = 'ほかの端末で直した';
    now.revision = 'r-新しい';
    read.handlers.ok({ success: true, sheetName: weeks[0].sheetName, weeks, skipped: [] });
    assert.equal(app.STATE.weekData.days[1].homework, '打ちかけ');
    assert.equal(app.STATE.editMode, true);

    app.run('saveWeeklyPlan();');
    app.clock.advance(2000);
    const save = last(app, 'saveWeeklyPlanDataProtected');
    if (field === 'homework') {
      assert.equal(save, undefined, 'ほかの端末の直しを、たずねずに上書きしています');
      assert.deepEqual(asked, ['同じ所が、ほかの画面でも直されていました']);
    } else {
      assert.deepEqual([save.args[1][1].homework, save.args[1][1].items, save.args[2]], ['打ちかけ', 'ほかの端末で直した', 'r-新しい']);
      assert.deepEqual(asked, []);
    }
  }
});

test('保存する前に頼んだ読み込みが、保存のあとに届いても、古い内容へ戻さない', () => {
  const app = openPrepared();
  app.clock.advance(6 * 60 * 1000);
  app.run('toggleEditMode();');
  app.STATE.weekData.days[1].homework = '打った宿題';
  app.run('p2PrepareWeeks_(P2_SHOWN_FRESH_MS);');
  const slow = last(app, 'getWeeklyPlansV2');
  assert.equal(slow.args[0][0], MONDAY, '足場の確かめ：出ている週も読む');
  app.run('saveWeeklyPlan();');
  const save = last(app, 'saveWeeklyPlanDataProtected');
  save.handlers.ok({ success: true, message: '保存しました', days: clone(save.args[1]), revision: 'r2' });
  giveWeeks(app, slow, 'はじめ');
  assert.equal(app.STATE.weekData.days[1].homework, '打った宿題');
  app.run('navigateWeek(1); navigateWeek(-1);');
  assert.equal(app.STATE.weekData.days[1].homework, '打った宿題');
});

test('保存の答えだけが届かなかったら、その前に頼んだ読み込みの、書く前の内容は使わない', () => {
  const app = openPrepared();
  app.clock.advance(6 * 60 * 1000);
  app.run('toggleEditMode();');
  app.STATE.weekData.days[1].homework = '打った宿題';
  app.run('p2PrepareWeeks_(P2_SHOWN_FRESH_MS); saveWeeklyPlan();');
  const slow = last(app, 'getWeeklyPlansV2');
  const save = last(app, 'saveWeeklyPlanDataProtected');
  save.handlers.fail(new Error('通信が切れました')); // シートには書けている
  giveWeeks(app, slow, 'はじめ');
  app.run('cancelEdit();');
  const written = { ...weekOf(app, MONDAY, 'はじめ'), days: clone(save.args[1]), revision: 'r2' };
  last(app, 'getWeeklyPlanDataV2').handlers.ok(written);
  assert.equal(app.STATE.weekData.days[1].homework, '打った宿題');
});

test('打っているあいだに届いた、ほかの端末の直しは、「キャンセル」したら出る', () => {
  const app = openPrepared();
  app.clock.advance(60 * 1000);
  app.run('navigateWeek(1); toggleEditMode();');
  app.STATE.weekData.days[1].homework = '打ちかけ';
  app.clock.advance(300);
  giveWeeks(app, last(app, 'getWeeklyPlansV2'), 'ほかの端末で直した');
  app.run('cancelEdit();');
  assert.deepEqual([...shown(app), app.STATE.weekData.days[1].homework], [NEXT, 'ほかの端末で直した', false, '']);
});

test('編集を始めたあとで中身が入れかわったら、「やり直す」で、前の内容に戻さない', () => {
  const app = openPrepared();
  app.clock.advance(60 * 1000);
  app.run('navigateWeek(1); toggleEditMode(); pushUndo();');
  app.STATE.weekData.days[1].homework = 'はりつけた宿題';
  app.run('undo();');
  assert.equal(app.STATE.redoStack.length, 1, '足場の確かめ');
  app.clock.advance(300);
  giveWeeks(app, last(app, 'getWeeklyPlansV2'), 'ほかの端末で直した');
  for (const press of ['redo();', 'undo();']) {
    app.run(press);
    assert.equal(app.STATE.weekData.days[0].event, 'ほかの端末で直した', press);
  }
});

test('編集中に週まとめを書いても、次の保存は1回で済み、打った内容が控えに残る', () => {
  const app = bootClient({ protectedOverrides: true, extraFiles: ['App_Js_04_Reflection.html'], serverMethods: ['saveWeeklySummary'] });
  app.run(`STATE.mondayStr = '${MONDAY}'; doLoadWeeklyPlan();`);
  last(app, 'getWeeklyPlanDataV2').handlers.ok(weekOf(app, MONDAY, 'はじめ'));
  app.run('toggleEditMode(); saveWeekSummaryText_("2026/08/17", "直したまとめ", expectedClassSheetName());');
  last(app, 'saveWeeklySummary').handlers.ok({ success: true });
  app.STATE.weekData.days[6].reflection = '【週まとめ】\n直したまとめ';
  assert.equal(app.run('hasUnsavedChanges()'), false, '振り返りや週まとめは、別に保存する');
  app.STATE.weekData.days[6].reflection = '';

  /** 保存の答えには、別に保存した振り返りの、いまの文も入ってくる。 */
  const answer = reflection => {
    const save = last(app, 'saveWeeklyPlanDataProtected');
    save.handlers.ok({ success: true, message: '保存しました', revision: 'r2',
      days: clone(save.args[1]).map((day, i) => ({ ...day, reflection: i === 6 ? reflection : '' })) });
    app.clock.advance(10);
    return calls(app, 'saveWeeklyPlanDataProtected').length;
  };
  app.STATE.weekData.days[1].homework = '打った宿題';
  app.run('navigateWeek(1);');
  assert.equal(answer('【週まとめ】\n直したまとめ'), 1);
  app.run('navigateWeek(-1);');
  assert.deepEqual([app.STATE.weekData.days[1].homework, app.STATE.weekData.weekSummary], ['打った宿題', '直したまとめ']);

  app.run('toggleEditMode();');
  app.STATE.weekData.days[1].homework = '打ち直した宿題';
  app.run('saveWeeklyPlan();');
  assert.deepEqual([answer('ほかの端末で書いた振り返り'), app.STATE.editMode], [2, false]);
});

test('週まとめを直したあとに、先に頼んだ読み込みが届いても、直す前の文へ戻さない', () => {
  const app = bootClient({ protectedOverrides: true, extraFiles: ['App_Js_04_Reflection.html'], serverMethods: ['saveWeeklySummary'] });
  const week = summary => ({ ...weekOf(app, MONDAY, 'はじめ'), weekSummary: summary });
  app.run(`STATE.mondayStr = '${MONDAY}'; doLoadWeeklyPlan();`);
  last(app, 'getWeeklyPlanDataV2').handlers.ok(week('直す前'));
  app.run('p2PrepareWeeks_(-1);');
  const slow = last(app, 'getWeeklyPlansV2');
  app.run('saveWeekSummaryText_("2026/08/17", "直したまとめ", expectedClassSheetName());');
  last(app, 'saveWeeklySummary').handlers.ok({ success: true });
  slow.handlers.ok({ success: true, sheetName: '', skipped: slow.args[0].slice(1), weeks: [week('直す前')] });
  app.run('navigateWeek(1); navigateWeek(-1);');
  assert.equal(app.STATE.weekData.weekSummary, '直したまとめ');
});

test('転記などで週案が書き換わったら、用意した週も、読んでいる途中の分も使わない', () => {
  const app = openPrepared();
  app.clock.advance(6 * 60 * 1000);
  app.run('p2PrepareWeeks_(P2_SHOWN_FRESH_MS);');
  const slow = last(app, 'getWeeklyPlansV2');
  app.run('p2InvalidateWeekCache(true);');
  giveWeeks(app, slow, '転記の前');
  last(app, 'getWeeklyPlanDataV2').handlers.ok(weekOf(app, MONDAY, '転記のあと'));
  assert.deepEqual(shown(app), [MONDAY, '転記のあと', false]);
  app.run('navigateWeek(1);');
  assert.equal(app.STATE.weekLoading, true, '転記の前に読んだ週を出しています');
});

test('別の学級の週は、いまの学級の週として出さず、画面をその学級にそろえる', () => {
  const app = openPrepared();
  const classes = [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }];
  app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet: 'データベース', classes })}; p2ForgetWeeks_(); doLoadWeeklyPlan();`);
  last(app, 'getWeeklyPlanDataV2').handlers.ok({ ...weekOf(app, MONDAY, '2組の週案'), sheetName: '2組' });
  assert.equal(app.STATE.weekLoading, true, '2組の週案を、1組の画面に出しています');
  last(app, 'getMultiClassSettings').handlers.ok({ success: true, enabled: true, activeSheet: '2組', classes });
  assert.equal(app.STATE.multiClass.activeSheet, '2組');
  last(app, 'getWeeklyPlanDataV2').handlers.ok({ ...weekOf(app, MONDAY, '2組の週案'), sheetName: '2組' });
  assert.deepEqual(shown(app), [MONDAY, '2組の週案', false]);
});

test('保存しているあいだでも、ほかの画面で切り替えられた学級へ移る。書いた分は、書いた学級のシートへ送る', () => {
  const app = openPrepared();
  const classes = [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }];
  app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet: 'データベース', classes })};`);
  app.run('p2FollowClass_(function () { }); toggleEditMode();');
  app.STATE.weekData.days[1].homework = '1組の宿題';
  app.run('saveWeeklyPlan();');
  last(app, 'getMultiClassSettings').handlers.ok({ success: true, enabled: true, activeSheet: '2組', classes });
  assert.equal(app.STATE.multiClass.activeSheet, '2組');
  const save = last(app, 'saveWeeklyPlanDataProtected');
  assert.deepEqual([save.args[1][1].homework, save.args[4]], ['1組の宿題', 'データベース']);
  save.handlers.ok({ success: true, updatedCount: 1, message: '1日分を保存しました', days: clone(save.args[1]), revision: 'r2' });
  assert.equal(app.run('hasUnsavedWeeks_()'), false);
});

test('学級を切り替えると、答えに入ってきた週をすぐに出す', () => {
  const app = openPrepared();
  const classes = [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }];
  app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet: 'データベース', classes })}; switchMultiClass('2組');`);
  const asked = last(app, 'switchActiveClassFromWeb');
  assert.deepEqual([asked.args[0], asked.args[1][0], asked.args[1].length], ['2組', MONDAY, 9]);
  asked.handlers.ok({ success: true, enabled: true, activeSheet: '2組', classes,
    plans: { success: true, sheetName: '2組', skipped: [], weeks: asked.args[1].map(monday => ({ ...weekOf(app, monday, '2組'), sheetName: '2組' })) } });
  assert.deepEqual(shown(app), [MONDAY, '2組', false]);
  app.run('navigateWeek(1);');
  assert.deepEqual(shown(app), [NEXT, '2組', false]);
});

test('どの週も出せていないとき（起動で通信が切れた）も、学級を切り替えられる', () => {
  const app = bootClient({ protectedOverrides: true });
  const classes = [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }];
  app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet: 'データベース', classes })}; STATE.mondayStr = null; switchMultiClass('2組');`);
  assert.deepEqual([...last(app, 'switchActiveClassFromWeb').args[1]], []);
});

test('保存しているあいだ・画面をかくしているあいだは、読みに行かない', () => {
  const app = openPrepared();
  app.clock.advance(6 * 60 * 1000);
  const before = calls(app, 'getWeeklyPlansV2').length;
  app.run('toggleEditMode();');
  app.STATE.weekData.days[1].homework = '打った宿題';
  app.run('saveWeeklyPlan(); p2PrepareWeeksSoon_();');
  app.clock.advance(5000);
  assert.equal(calls(app, 'getWeeklyPlansV2').length, before);
  const save = last(app, 'saveWeeklyPlanDataProtected');
  save.handlers.ok({ success: true, message: '保存しました', days: clone(save.args[1]), revision: 'r2' });
  app.context.document.hidden = true;
  app.clock.advance(5000);
  assert.equal(calls(app, 'getWeeklyPlansV2').length, before);
  app.context.document.hidden = false;
  app.run('p2PrepareWeeksSoon_();');
  app.clock.advance(300);
  assert.equal(calls(app, 'getWeeklyPlansV2').length, before + 1);
});

test('カレンダーに無い週は、覚えておいて、何度も読みに行かない', () => {
  const app = bootClient({ protectedOverrides: true });
  setWeek(app, MONDAY, makeDays());
  app.run('p2PrepareWeeks_(P2_NEAR_FRESH_MS);');
  const first = last(app, 'getWeeklyPlansV2');
  const [next, ...rest] = first.args[0];
  first.handlers.ok({ success: true, sheetName: '', weeks: [weekOf(app, next)], skipped: rest });
  app.run('p2PrepareWeeks_(P2_NEAR_FRESH_MS);');
  assert.equal(calls(app, 'getWeeklyPlansV2').length, 1);
  // 年度のさいごの週（日曜の行が無い）も、このしるしが付く。画面に出したなら、いまの中身かを確かめる
  setWeek(app, rest[0], weekOf(app, rest[0]).days);
  app.run('p2PrepareWeeks_(-1);');
  assert.equal(last(app, 'getWeeklyPlansV2').args[0][0], rest[0]);
});

// ===== 端末が眠った・時計がずれている =====

test('答えの来ないことが続いたら、裏の読み込みを始めない（同時に送れる数を使い切ると、保存も送れない）。何か届いたら、また始める', () => {
  const app = openPrepared();
  const wake = () => { app.run('p2PrepareWeeks_(P2_NEAR_FRESH_MS); p2WhenCalm_(function () { __calm++; });'); app.clock.advance(6 * 60 * 1000); };
  app.run('__calm = 0;');
  app.clock.advance(6 * 60 * 1000);
  for (let i = 0; i < 6; i++) wake();
  assert.equal(calls(app, 'getWeeklyPlansV2').length, 1 + 3);
  assert.equal(app.run('__calm'), 2, 'ほかの裏の仕事も止める');
  assert.deepEqual(shown(app), [MONDAY, 'はじめ', false]);

  // 裏で確かめられないので、だいぶ前に用意した週は出さず、読んでから出す
  const reads = () => calls(app, 'getWeeklyPlanDataV2').length;
  const before = reads();
  app.run('navigateWeek(1);');
  assert.deepEqual([reads(), app.STATE.weekLoading], [before + 1, true]);
  app.clock.advance(60 * 1000); // これも来ない
  assert.deepEqual(shown(app), [MONDAY, 'はじめ', false]);
  app.run('navigateWeek(1);');
  last(app, 'getWeeklyPlanDataV2').handlers.ok(weekOf(app, NEXT, 'ほかの端末で直した'));
  assert.deepEqual(shown(app), [NEXT, 'ほかの端末で直した', false]);
  app.clock.advance(300);
  assert.equal(calls(app, 'getWeeklyPlansV2').length, 1 + 3 + 1, '通信が元に戻ったので、また用意する');
  giveSame(app, last(app, 'getWeeklyPlansV2'));
  app.clock.advance(10 * 1000);
  assert.ok(app.run('__calm') > 2, '止めてあった裏の仕事も始める');
});

test('来ないままの通信が、とちゅうに届いたものがあっても6本たまったら、裏の読み込みはもう始めない', () => {
  const app = openPrepared();
  const wake = () => { app.clock.advance(6 * 60 * 1000); app.run('p2PrepareWeeks_(P2_NEAR_FRESH_MS);'); app.clock.advance(60 * 1000); };
  const behind = () => calls(app, 'getWeeklyPlansV2').length - 1;
  for (let i = 0; i < 10; i++) {
    wake();
    app.run(`p2RunWithin_(function () {}, function () {}).getTodaysMondayStr();`); // 先生が頼んだものは届く
    last(app, 'getTodaysMondayStr').handlers.ok(MONDAY);
  }
  assert.equal(behind(), 6);
  giveSame(app, last(app, 'getWeeklyPlansV2')); // おくれて1本届けば、そのぶん空く
  wake();
  assert.equal(behind(), 7);
});

test('週を読む答えが来ないままなら、「読み込み中」で止まらず、もとの週へ戻す。もう一度押せば読める', () => {
  const app = openPrepared();
  app.run(`jumpToDate('2026-12-14');`);
  const lost = last(app, 'getWeeklyPlanDataV2');
  assert.equal(lost.args[0], '2026/12/14');
  app.clock.advance(59 * 1000);
  assert.equal(app.STATE.weekLoading, true);
  app.clock.advance(1000);
  assert.deepEqual(shown(app), [MONDAY, 'はじめ', false]);
  assert.equal(app.STATE.mondayStr, MONDAY);
  assert.deepEqual([...app.toasts.at(-1)], ['error', '通信エラー: サーバーから返事がありませんでした。']);

  app.run(`jumpToDate('2026-12-14');`);
  last(app, 'getWeeklyPlanDataV2').handlers.ok(weekOf(app, '2026/12/14', '届いた'));
  assert.deepEqual(shown(app), ['2026/12/14', '届いた', false]);
  app.renders.length = 0;
  lost.handlers.ok(weekOf(app, '2026/12/14', 'だいぶ前の')); // おそく届いたものは使わない
  app.clock.advance(100);
  assert.deepEqual([...shown(app), app.renders.length], ['2026/12/14', '届いた', false, 0]);
});

test('端末の時計があとへ直されても、前に読んだ週を、いつまでも新しいと思わない', () => {
  const app = openPrepared();
  app.now -= 3 * 60 * 60 * 1000;
  app.run('p2PrepareWeeks_(P2_NEAR_FRESH_MS);');
  assert.equal(last(app, 'getWeeklyPlansV2').args[0].length, 9);
  app.run('__asked = hoursViewStore_.check("2026", P2_NEAR_FRESH_MS); hoursViewStore_.last("2026");');
  assert.equal(app.run('__asked'), true);
});

/** 起動して、答えを待っているところ。 */
function starting() {
  const app = bootClient({ protectedOverrides: true, serverMethods: ['getAppBootstrapV2', 'getDeferredBootstrapV2'] });
  app.context.Date = class extends Date { static now() { return Date.UTC(2026, 7, 19, 3) + app.clock.now; } };
  app.run('initPdfImportUI = initAiTaskPdfUI = applyAppSettings_ = applyTenantInfo_ = function () {}; __retried = 0; p2LegacyOnload = function () { __retried++; }; p2Start_();');
  app.answer = patch => last(app, 'getAppBootstrapV2').handlers.ok({ success: true, linked: true, tenant: null, settings: null,
    mondayStr: MONDAY, weeklyPlan: weekOf(app, MONDAY, '起動'), nearWeeks: [], ...patch });
  return app;
}

test('「今週」を端末の時計で決めるのは、起動のとき、サーバーの時計とほとんどずれていなかったときだけ', () => {
  const server = Date.UTC(2026, 7, 19, 3);
  for (const [now, isRight] of [[server, true], [server - 9 * 60 * 1000, true],
    [server - 11 * 60 * 1000, false], [server + 24 * 60 * 60 * 1000, false], [undefined, false]]) {
    const app = starting();
    app.answer({ now });
    assert.deepEqual(shown(app), [MONDAY, '起動', false]);
    assert.equal(app.STATE.performance.isClockRight, isRight, String(now - server));
  }
});

test('起動の答えが来ないままなら、「読み込み中」で止まらず、前からの道で読み直す', () => {
  const app = starting();
  app.clock.advance(59 * 1000);
  assert.equal(app.run('__retried'), 0);
  app.clock.advance(2 * 1000);
  assert.equal(app.run('__retried'), 1);
  app.answer({ now: 0 }); // おそく届いても、読み直しのじゃまをしない
  assert.equal(app.STATE.weekData, null);

  for (const answer of [call => call.handlers.fail(new Error('切れました')), call => call.handlers.ok(null), call => call.handlers.ok({ success: false })]) {
    const cut = starting();
    answer(last(cut, 'getAppBootstrapV2'));
    cut.clock.advance(61 * 1000);
    assert.equal(cut.run('__retried'), 1);
  }
});

test('起動の代わりの道でも答えが来ないままなら、そこから先へ進む（週案の場所に「もう一度読み込む」が出るところまで行く）', () => {
  const app = bootClient({ protectedOverrides: true, serverMethods: ['getAppBootstrapV2', 'getTenantStatus'] });
  app.run('initWeekendVisibility = startAppInit = function () { __inits.push(1); }; __inits = []; p2LegacyOnload();');
  assert.equal(calls(app, 'getTenantStatus').length, 1);
  app.run('__inits.length = 0;');
  app.clock.advance(59 * 1000);
  assert.equal(app.run('__inits.length'), 0);
  app.clock.advance(2 * 1000);
  assert.equal(app.run('__inits.length'), 1);
  last(app, 'getTenantStatus').handlers.ok({ success: true, linked: true }); // おそく届いても、2回は始めない
  assert.equal(app.run('__inits.length'), 1);
});

// ===== 時数・印刷 =====

test('印刷の前に時数を読み直せなければ、前に読んだ時数で刷って、そう伝える。別の学級の時数は使わない', () => {
  const app = openPrepared({ extraFiles: ['App_Js_03_Print.html'] });
  app.run('printWeeklyPlanExec = function () { __printed.push(STATE.hoursSummaryData && STATE.hoursSummaryData.tag); }; __printed = [];');
  const print = () => { app.toasts.length = 0; app.run('printWhenReady_({ stats: true });'); };
  const printed = () => [...app.run('__printed.splice(0)')];
  const said = () => app.toasts.map(([, text]) => text).join('／');
  const answer = value => last(app, 'getHoursSummaries').handlers.ok(value);
  print();
  answer({ success: true, sheetName: '', weeks: [{ data: { tag: '前に読んだ' } }] });
  assert.deepEqual([printed(), said()], [['前に読んだ'], '']);

  app.clock.advance(6 * 60 * 1000);
  print();
  last(app, 'getHoursSummaries').handlers.fail(new Error('切れました'));
  assert.deepEqual(printed(), ['前に読んだ']);
  assert.match(said(), /時数を読み直せなかったので、前に読んだ時数で印刷します/);

  app.run('p2ForgetCounts_();'); // 週案を保存した
  print();
  app.clock.advance(8 * 1000); // 答えが来ない
  assert.deepEqual(printed(), ['前に読んだ']);

  app.run('p2ForgetHours_();'); // 学級が変わった
  print();
  answer({ success: false, error: '読めません' });
  assert.deepEqual(printed(), [null]);
  assert.match(said(), /時数の表は空のまま印刷します/);
});

test('印刷する時数は、書いた内容の保存を待ってから数える。保存できていなければ、そう伝える', () => {
  const SAVE = 'saveWeeklyPlanDataProtected';
  const press = () => {
    const app = openPrepared({ extraFiles: ['App_Js_03_Print.html'] });
    app.run('printWeeklyPlanExec = function () { __printed.push(STATE.hoursSummaryData && STATE.hoursSummaryData.tag); }; __printed = []; toggleEditMode();');
    app.STATE.weekData.days[0].event = '避難訓練';
    app.run('saveWeeklyPlan(); printWhenReady_({ stats: true });');
    app.clock.advance(20 * 1000); // 保存に時間がかかっている
    assert.deepEqual([app.run('__printed.length'), calls(app, 'getHoursSummaries').length], [0, 0]);
    app.toasts.length = 0;
    return app;
  };
  const answer = app => {
    app.clock.advance(0);
    last(app, 'getHoursSummaries').handlers.ok({ success: true, sheetName: '', weeks: [{ data: { tag: '数えた' } }] });
    assert.deepEqual([...app.run('__printed')], ['数えた']);
    return app.toasts.map(([, text]) => text).join('／');
  };
  const app = press();
  const save = last(app, SAVE);
  save.handlers.ok({ success: true, updatedCount: 1, message: '保存しました', revision: 'r9', days: JSON.parse(JSON.stringify(save.args[1])) });
  assert.doesNotMatch(answer(app), /入っていません/);

  const cut = press();
  last(cut, SAVE).handlers.fail(new Error('切れました'));
  assert.match(answer(cut), /まだ保存できていない週案があります。その分は、時数の表に入っていません/);
  assert.equal(calls(cut, SAVE).length, 1, '送れなかったばかりなのに、続けて送っています');
});

test('時数は、週をめくるたびには数えず、使うときに1回だけ頼む。書き換わったら数え直す', () => {
  const app = openPrepared();
  assert.equal(calls(app, 'getHoursSummaries').length, 0);
  const got = [];
  app.context.__got = hours => got.push(hours && hours.tag);
  app.run(`p2WithHours_('${MONDAY}', __got); p2WithHours_('${MONDAY}', __got);`);
  assert.equal(calls(app, 'getHoursSummaries').length, 1);
  const early = last(app, 'getHoursSummaries');
  app.run('p2ForgetCounts_();'); // 待つあいだに保存した
  early.handlers.ok({ success: true, sheetName: '', weeks: [{ data: { tag: '保存の前' } }] });
  assert.deepEqual(got, []);
  last(app, 'getHoursSummaries').handlers.ok({ success: true, sheetName: '', weeks: [{ data: { tag: '保存のあと' } }] });
  assert.deepEqual(got, ['保存のあと', '保存のあと']);
  app.run(`p2WithHours_('${MONDAY}', __got);`);
  assert.equal(calls(app, 'getHoursSummaries').length, 2);
  assert.equal(got.length, 3);
});

test('控えてある時数は、ほかの端末で変わった週が届いたときと、読んでから5分たったときにも、数え直す', () => {
  const app = openPrepared();
  const answer = tag => last(app, 'getHoursSummaries').handlers.ok({ success: true, sheetName: '', weeks: [{ data: { tag } }] });
  const ask = () => {
    app.run(`__hours = null; p2WithHours_('${MONDAY}', function (hours) { __hours = hours; });`);
    return calls(app, 'getHoursSummaries').length;
  };
  const read = give => { app.run('p2PrepareWeeks_(-1);'); give(app, last(app, 'getWeeklyPlansV2')); };
  assert.equal(ask(), 1);
  answer('はじめ');
  read(giveSame);
  assert.deepEqual([ask(), app.run('__hours.tag')], [1, 'はじめ'], '同じ中身なら、使い回す');
  read((_, call) => giveWeeks(app, call, 'ほかの端末で直した'));
  assert.deepEqual([ask(), app.run('__hours')], [2, null]);
  answer('数え直した');
  assert.equal(app.run('__hours.tag'), '数え直した');
  app.clock.advance(4 * 60 * 1000);
  assert.equal(ask(), 2);
  app.clock.advance(2 * 60 * 1000);
  assert.equal(ask(), 3, 'めったに開かない週の直しは、届かない。だいぶ前に数えたものは使わない');
});

// ===== でたらめな順番 =====

const CASES = {
  'ふつうの通信': {}, 'ほかの端末も書く': { others: 1 }, '通信がときどき切れる': { failures: 0.2 },
  '学級も切り替える': { switches: true, others: 0.5 }, 'ぜんぶ': { others: 0.7, failures: 0.1, switches: true }
};
for (const [name, options] of Object.entries(CASES)) {
  test(`でたらめに操作しても、打った文字が消えず、古い中身も残らない（${name}）`, async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const problems = await simulate({ seed, ...options });
      assert.deepEqual(problems, [], `seed ${seed}`);
    }
  });
}
