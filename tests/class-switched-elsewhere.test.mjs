import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, makeDays, scriptBody, setWeek } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';
import { callFunction } from './helpers/gas-runtime.mjs';
import { copyOf, outsideWorld, EMAIL, PLAN } from './helpers/outside-changes.mjs';

// ほかの窓や端末で学級を切り替えたとき、この窓の操作が、先生の思っているのとは別の学級に効かないことの検査。
//
// 画面は、学級が変わったと気づくと、自分から新しい学級へ移る（p2FollowClass_）。確かめの画面を開いている
// あいだや、設定に打っているあいだに移ると、「クリアしますか？」に答えた先生のねらいとは別の学級が消えたり、
// 打ちかけの文字が消えたりする。サーバーへ頼むときに学級を添えて断ってもらうだけでは、防げない
// （移ったあとの学級を添えてしまうため）。サーバーの側は tests/shown-class.test.mjs。

const MONDAY = '2026/08/17';
const CLASSES = [{ sheetName: 'データベース', name: '1組', grade: '3' }, { sheetName: '2組', name: '2組', grade: '5' }];
const now = activeSheet => ({ success: true, enabled: true, activeSheet, classes: CLASSES });
const calls = (app, name) => app.inflight.filter(call => call.name === name);
const last = (app, name) => calls(app, name).at(-1);
const settle = async () => { for (let i = 0; i < 20; i++) await null; };

/** 1組の週を出している画面。 */
function boot(options = {}) {
  const doc = createDocument('<div id="app"></div><div id="view-plan"></div><div id="view-settings"></div>'
    + '<button class="nav-btn" data-view="plan"></button><button class="nav-btn" data-view="settings"></button>'
    + '<input id="mcNewClassName"><input id="mcNewClassGrade" value="4"><button id="saveBtn"></button>');
  const app = bootClient({ protectedOverrides: true, document: doc, ...options });
  app.doc = doc;
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.run('var STATIC_VIEW_ = { settings: 1 }; loadTimetableEditor = loadVacationDates = function () {}; STATE.view = "plan";');
  app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet: 'データベース', classes: CLASSES })};`);
  setWeek(app, MONDAY, makeDays());
  app.shownClass = () => app.STATE.multiClass.activeSheet;
  app.toastText = () => app.toasts.map(([, text]) => text).join('／');
  return app;
}

test('確かめの画面を開いているあいだは、別の学級へ移らない。閉じてから、いまの学級を聞き直して移る', () => {
  const app = boot();
  app.run('p2FollowClass_(function () {}); Swal.fire({ title: "データベースをクリア" });');
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  app.clock.advance(5000);
  assert.deepEqual([app.shownClass(), calls(app, 'getMultiClassSettings').length], ['データベース', 1]);

  app.swal.close();
  app.clock.advance(2000);
  assert.equal(calls(app, 'getMultiClassSettings').length, 2);
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  assert.equal(app.shownClass(), '2組');
  assert.match(app.toastText(), /「2組」を表示します/);
});

test('見えていないタブでは、答えたダイアログの閉じる動きが終わらない。それを待って、学級を何度も聞き直さない', () => {
  const app = boot();
  app.run('Swal.fire({ title: "データベースをクリア" });');
  app.swal.popup.classList.add('swal2-hide');
  app.run('p2FollowClass_(function () {});');
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  assert.deepEqual([app.shownClass(), calls(app, 'getMultiClassSettings').length], ['2組', 1]);
});

test('設定を開いているあいだは移らずに、1回だけ知らせる。ほかの画面へ出たら移る', () => {
  const app = boot();
  app.run('STATE.view = "settings"; __others = 0; p2FollowClass_(function () { __others++; });');
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  assert.deepEqual([app.shownClass(), app.run('__others')], ['データベース', 1], '打ちかけの設定が、2組の設定に置きかわります');
  assert.match(app.toastText(), /「2組」に切り替えられました。「設定」からほかの画面へ移ると/);
  app.run('p2FollowClass_(function () {});'); // タブに戻るたびに、同じことを聞かされない
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  assert.equal(app.toasts.length, 1);

  app.run('switchView("plan");');
  assert.equal(calls(app, 'getMultiClassSettings').length, 3);
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  assert.equal(app.shownClass(), '2組');
  app.run('switchView("settings"); switchView("plan");');
  assert.equal(calls(app, 'getMultiClassSettings').length, 3, 'もうそろっているのに、また聞いています');
});

test('この画面で切り替えている途中なら、決まってから調べ直す。「ほかの画面で切り替えられた」とは言わない', () => {
  const app = boot({ serverMethods: ['getOutsideChangesFromWeb'] });
  app.run('__others = 0; p2FollowClass_(function () { __others++; }); switchMultiClass("2組");');
  const asked = () => calls(app, 'getMultiClassSettings').length;
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  app.clock.advance(5000);
  assert.deepEqual([app.shownClass(), app.run('__others'), asked()], ['データベース', 0, 1], '決まらないうちに、あきらめるか、聞き直しています');

  last(app, 'switchActiveClassFromWeb').handlers.ok(now('2組'));
  assert.equal(app.shownClass(), '2組');
  app.clock.advance(1000);
  assert.equal(asked(), 2);
  last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
  assert.equal(app.run('__others'), 1);
  assert.doesNotMatch(app.toastText(), /ほかの画面で/);

  // 切り替えているあいだに頼まれたものも、決まってから調べる
  app.run('switchMultiClass("データベース"); p2FollowClass_(function () { __others++; });');
  assert.equal(asked(), 2);
  last(app, 'switchActiveClassFromWeb').handlers.ok({ success: false, error: 'だめでした' });
  app.clock.advance(1000);
  assert.equal(asked(), 3);
});

/** まとめて書きかえる操作。start で確かめの画面まで開く（first は、その前の画面での答え）。sheetOf は、頼みに添えた学級。 */
const OPERATIONS = {
  clearDatabaseDataProtectedFromWeb: { start: 'clearDatabaseWeb();', sheetOf: args => args[0] },
  batchAutoFillFromWeek: { start: 'runBatchAutoFill();', sheetOf: args => args[1] },
  shiftSubjectLessons: {
    start: 'STATE.editMode = true; showShiftLessonModal(); STATE.editMode = false;', sheetOf: args => args[5].shownSheetName,
    value: { subject: '国語', start: '2026-08-17', end: '2026-08-21', direction: 'back', count: 1, renumber: true }
  },
  applyTimetableToWeek: { start: 'applyTimetableToCurrentWeek();', sheetOf: args => args[1] },
  processBulkTransferWithExclusion: { start: 'runBulkTransfer();', sheetOf: args => args[1] },
  generateWeeklySummary: { start: `showWeeklySummaryModal('${MONDAY}', 'まとめ', false);`, sheetOf: args => args[2], first: { isDenied: true } },
  applyExtractedEventsFromWeb: {
    start: `updatePdfPreviewCount_ = renderPdfPreviewToolbar_ = renderPdfPreviewBody_ = function () {};
      buildEventPreviewGroups_ = function () { PDF_PREVIEW.groups = [{ items: [{ checked: true, date: '2026-08-18', content: '始業式', type: 'event' }] }]; };
      PDF_IMPORT.event.files = [{ status: 'done', name: '行事', items: [{}] }]; openPdfPreview('event');`,
    confirm: 'applyPdfPreview();', sheetOf: args => args[1]
  }
};

test('まとめて書きかえる操作は、確かめを開いたときの学級で頼む（開いているあいだに切り替わっても）', async () => {
  for (const [name, { start, sheetOf, value, first, confirm }] of Object.entries(OPERATIONS)) {
    const app = boot({
      document: undefined,
      extraFiles: ['App_Js_04_Reflection.html', 'App_Js_07_PdfImport.html', 'App_Js_10_Settings.html', 'App_Js_15_DataProtection_Core.html'],
      serverMethods: Object.keys(OPERATIONS).concat('getTimetableForEditor')
    });
    let decide = null;
    app.context.Swal = { isVisible: () => false, close() {}, fire: () => new Promise(resolve => { decide = resolve; }) };
    app.run('renderTimetablePreviewHtml = function () { return ""; }; p3SetBusy = function () {};');
    app.run(start);
    await settle();
    const timetable = last(app, 'getTimetableForEditor');
    if (timetable) timetable.handlers.ok({ success: true, data: [] });
    await settle();
    app.run(`applyMultiClassState(${JSON.stringify(now('2組'))});`);
    if (first) { decide(first); await settle(); }
    if (confirm) app.run(confirm);
    else decide({ isConfirmed: true, value });
    await settle();
    assert.equal(calls(app, name).length, 1, name);
    assert.equal(sheetOf(last(app, name).args), 'データベース', `${name}：確かめのあとで切り替わった学級に書きます`);
  }
});

test('Classroom への投稿も、押したときに出ていた学級で頼む。もう切り替わっていたら、今日の様子を書く画面を開かずに知らせる', async () => {
  const POST = 'postScheduleToClassroomFromWeb', DRAFT = 'proposeTodaySituationFromWeb';
  const press = async start => {
    const app = boot({ extraFiles: ['App_Js_19_OutsideChanges.html'], serverMethods: [POST, DRAFT, 'getOutsideChangesFromWeb'] });
    app.doc.documentElement = app.doc.createElement('html');
    app.run(scriptBody('App_Js_13_SystemTools.html'));
    app.run(start);
    await settle();
    return app;
  };
  const plain = await press('postScheduleToClassroomWeb(null);');
  plain.run(`applyMultiClassState(${JSON.stringify(now('2組'))});`);
  plain.swal.confirm();
  await settle();
  assert.deepEqual([...last(plain, POST).args], ['', 'データベース']);

  for (const [answer, text] of [['confirm', 'みんなで楽しく過ごしました。'], ['deny', '']]) {
    const app = await press('postScheduleWithSituationWeb(null);');
    assert.deepEqual([...last(app, DRAFT).args], ['データベース']);
    last(app, DRAFT).handlers.ok({ success: true, available: true, draft: '下書き' });
    await settle();
    app.run(`applyMultiClassState(${JSON.stringify(now('2組'))});`);
    app.swal[answer](text);
    await settle();
    assert.deepEqual([...last(app, POST).args], [text, 'データベース']);
  }

  const refused = await press('postScheduleWithSituationWeb(null);');
  last(refused, DRAFT).handlers.ok({ success: false, available: false, message: '学級が「2組」に切り替わっています。' });
  await settle();
  assert.equal(refused.swal.isVisible(), false, '投稿できないのに、書いてもらっています');
  assert.match(refused.toastText(), /「2組」に切り替わっています/);
});

test('打ちかけの文字があれば、学級を切り替えても残す。無ければ、編集を終えて移る', () => {
  for (const typed of ['打ちかけの宿題', '']) {
    const app = boot();
    app.run('__others = 0; toggleEditMode();');
    app.STATE.weekData.days[0].homework = typed;
    app.run('p2FollowClass_(function () { __others++; });');
    last(app, 'getMultiClassSettings').handlers.ok(now('2組'));
    assert.deepEqual([app.shownClass(), app.STATE.editMode, app.run('__others')], typed ? ['データベース', true, 1] : ['2組', false, 0]);
  }
});

test('学級を足す・名前を変える・消すときの答えで、出している学級は変えない。次の保存も、出ている学級へ', async () => {
  const actions = {
    addClassFromWeb: app => { app.doc.getElementById('mcNewClassName').value = '3組'; app.run('addMultiClass();'); },
    renameClassFromWeb: app => { app.run('renameMultiClass("データベース", "1組");'); },
    deleteClassProtectedFromWeb: app => { app.run('deleteMultiClass("3組", "3組");'); }
  };
  const ask = async (app, start) => {
    start(app);
    await settle();
    app.swal.confirm('いちょう組');
    await settle();
    app.clock.advance(1000);
  };
  for (const [name, start] of Object.entries(actions)) {
    const app = boot({ serverMethods: Object.keys(actions) });
    await ask(app, start);
    // ほかの窓で、もう2組に切り替わっている
    last(app, name).handlers.ok({ ...now('2組'), classes: CLASSES.concat({ sheetName: '4組', name: '4組', grade: '4' }) });
    assert.deepEqual([app.shownClass(), app.STATE.multiClass.classes.length], ['データベース', 3], name);
    app.run('toggleEditMode();');
    app.STATE.weekData.days[0].homework = '1組の宿題';
    app.run('saveWeeklyPlan();');
    assert.equal(last(app, 'saveWeeklyPlanDataProtected').args[4], 'データベース', name);

    // 打ちかけの文字が無ければ、画面のほうを、いまの学級にそろえる
    const free = boot({ serverMethods: Object.keys(actions) });
    await ask(free, start);
    last(free, name).handlers.ok(now('2組'));
    last(free, 'getMultiClassSettings').handlers.ok(now('2組'));
    assert.equal(free.shownClass(), '2組', name);
    assert.equal(last(free, 'getWeeklyPlanDataV2').args[0], MONDAY, `${name}：学級の欄だけが2組で、週は1組のままです`);
  }
});

test('学級を消したあと、同じ名前の学級をまた作って開いても、消した学級の週案は出ない', async () => {
  const NEXT = '2026/08/24';
  const week = (mondayDateStr, sheetName, event) => {
    const days = makeDays({ firstDay: Number(mondayDateStr.slice(-2)) });
    days[0].event = event;
    return { success: true, mondayDateStr, sheetName, days, revision: `${sheetName}${event}` };
  };
  const app = boot({ serverMethods: ['deleteClassProtectedFromWeb'] });
  app.run('p2PrepareWeeks_ = function () {}; ocCheckOutside = function () {};');
  const open = (sheetName, weeks) => {
    app.run(`switchMultiClass(${JSON.stringify(sheetName)});`);
    last(app, 'switchActiveClassFromWeb').handlers.ok({ ...now(sheetName), plans: { success: true, sheetName, weeks, skipped: [] } });
  };
  open('2組', [week(MONDAY, '2組', '前の2組'), week(NEXT, '2組', '前の2組の、次の週')]);
  open('データベース', [week(MONDAY, 'データベース', '1組'), week(NEXT, 'データベース', '1組の、次の週')]);
  app.run('deleteMultiClass("2組", "2組");');
  await settle();
  app.swal.confirm();
  await settle();
  app.clock.advance(1000);
  last(app, 'deleteClassProtectedFromWeb').handlers.ok({ ...now('データベース'), classes: CLASSES.slice(0, 1) });

  open('2組', [week(MONDAY, '2組', '新しい2組')]); // また作って、開いた
  const event = () => app.STATE.weekData && app.STATE.weekData.days[0].event;
  assert.equal(event(), '新しい2組');
  app.run('navigateWeek(1);');
  assert.deepEqual([last(app, 'getWeeklyPlanDataV2')?.args[0], app.STATE.weekLoading], [NEXT, true], '消した学級の週案が出ています');
  last(app, 'getWeeklyPlanDataV2').handlers.ok(week(NEXT, '2組', ''));
  assert.equal(event(), '');

  open('データベース', [week(MONDAY, 'データベース', '1組')]); // 消していない学級の分は、捨てない
  app.run('navigateWeek(0);');
  assert.equal(event(), '1組の、次の週');
});

test('学年と標準時数は、画面に出ている学級のものだけを書きかえる', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  const second = w.ok('addClassFromWeb', '2組', '5').classes[1].sheetName;
  const settings = world => JSON.parse(world.world.userProps.get(EMAIL).sp_classList || '[]').map(item => [item.grade, item.standardHours]);
  const HOURS = [{ subject: '国語', hours: 230 }];
  const saves = { saveStandardHours: [HOURS], saveGrade: ['4'] };
  for (const [name, args] of Object.entries(saves)) {
    const other = copyOf(w);
    other.ok('switchActiveClassFromWeb', second); // ほかの窓で
    const before = settings(other);
    const refused = callFunction(other.world, EMAIL, name, [...args, PLAN]).value;
    assert.match(refused.error, /学級が「2組」に切り替わっています/, name);
    assert.deepEqual(settings(other), before, name);
    other.ok(name, ...args, second);
    assert.notDeepEqual(settings(other), before, `${name}：足場の確かめ：書いていません`);

    const waiting = copyOf(w); // 頼んだときは同じ学級だったが、順番を待つあいだに切り替わった
    let isSwitched = false;
    waiting.world.beforeAcquire = () => {
      if (isSwitched) return;
      isSwitched = true;
      waiting.ok('switchActiveClassFromWeb', second);
    };
    assert.match(callFunction(waiting.world, EMAIL, name, [...args, PLAN]).value.error, /「2組」/, name);
    assert.deepEqual(settings(waiting), before, name);
  }
});

test('画面は、学年と標準時数を、出ている学級を添えて保存する。断られたら、学年の欄を元に戻す', () => {
  const doc = createDocument('<select id="sysGradeSelect"><option value="3"></option><option value="4"></option></select><div id="standardHoursEditor"></div>'
    + ['sysCourseName', 'sysPostHour', 'sysAutoPostHold', 'sysGeminiApiKey', 'sysModuleEnabled', 'sysGeminiModelName'].map(id => `<input id="${id}">`).join(''));
  const app = boot({ document: doc, extraFiles: ['App_Js_10_Settings.html'], serverMethods: ['getAppSettings', 'saveGrade', 'saveStandardHours'] });
  app.run(scriptBody('App_Js_10_Settings.html'));
  app.run('STATE.view = "settings"; STATE.grade = 3; initCalendarDefaults = renderAutoPostStatus = loadGeminiModels = loadMyTriggers = function () {}; loadSystemSettings();');
  last(app, 'getAppSettings').handlers.ok({ grade: '3' });
  const select = doc.getElementById('sysGradeSelect');
  select.value = '4';
  select.onchange();
  assert.deepEqual([...last(app, 'saveGrade').args], ['4', 'データベース']);
  last(app, 'saveGrade').handlers.ok({ success: false, error: 'ほかの画面で、学級が「2組」に切り替わっています。' });
  assert.equal(String(select.value), '3');
  select.value = '4';
  select.onchange();
  last(app, 'saveGrade').handlers.fail(new Error('通信が切れました'));
  assert.equal(String(select.value), '3', '保存できていない学年が、欄に残っています');
  app.run('renderStdHoursEditor([{ subject: "国語", hours: 230 }]); saveStdHours();');
  assert.equal(last(app, 'saveStandardHours').args[1], 'データベース');
});
