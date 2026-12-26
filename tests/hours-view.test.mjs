// 「時数」の画面（App_Js_05_Hours.html）は、前に読んだ時数を先に出し、開くたびに数え直す。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, setWeek, makeDays, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument } from './helpers/tiny-dom.mjs';
import { outsideWorld } from './helpers/outside-changes.mjs';

const VIEW = 'getHoursViewFromWeb';
const YEAR = 2026;
const viewOf = (hours, patch = {}) => ({
  success: true, sheetName: 'データベース',
  hoursData: { 国語: { 4: hours } },
  simulation: { success: true, academicYear: YEAR, asOf: '2026/12/25', remainingWeeks: 0, rows: [{ subject: '国語', standard: 245, done: hours, planned: 0, projected: hours, diff: hours - 245, neededPerWeek: 0 }] },
  ...patch
});

function boot() {
  const doc = createDocument('<span id="yearLabel"></span><div id="hoursContent"></div><div id="hoursSimContent"></div>'
    + '<button id="hoursRefreshBtn"><span class="material-symbols-outlined">refresh</span><span class="btn-label">更新</span></button>');
  const app = bootClient({ document: doc, serverMethods: [VIEW, 'getOutsideChangesFromWeb'] });
  app.run(scriptBody('App_Js_05_Hours.html')); // 足場が止めている loadAnnualHoursView を、本物に戻す
  // 「読んだばかりか」を見るので、時計もいっしょに進める
  app.context.Date = class extends Date { static now() { return 1e12 + app.clock.now; } };
  app.STATE.hoursYear = YEAR;
  app.STATE.multiClass = { enabled: true, activeSheet: 'データベース', classes: [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }] };
  setWeek(app, '2026/12/21', makeDays({ firstDay: 21, month: 12 }));
  app.inflight.length = 0;
  app.take = (name = VIEW) => {
    const index = app.inflight.findIndex(call => call.name === name);
    assert.ok(index >= 0, `${name} が呼ばれていません（${app.inflight.map(call => call.name)}）`);
    return app.inflight.splice(index, 1)[0];
  };
  app.count = (name = VIEW) => app.inflight.filter(call => call.name === name).length;
  app.open = () => { app.STATE.view = 'hours'; app.run('loadAnnualHoursView();'); };
  /** 国語の4月の時数。読んでいるあいだは「待ち」 */
  app.shown = () => {
    const content = doc.getElementById('hoursContent');
    if (content.querySelector('.spinner-lg')) return '待ち';
    const row = content.querySelectorAll('tr').find(tr => /^国語/.test(tr.textContent));
    return row ? row.children[1].textContent : content.textContent;
  };
  app.simulation = () => doc.getElementById('hoursSimContent').textContent;
  app.button = () => doc.getElementById('hoursRefreshBtn').querySelector('.btn-label').textContent;
  app.toastText = () => app.toasts.map(([, text]) => text).join('／');
  return app;
}

test('はじめて開いたときは待つ。2回目からは、前に読んだ時数がすぐに出て、数え直したものに替わる', () => {
  const app = boot();
  app.open();
  assert.deepEqual([app.shown(), app.button()], ['待ち', '更新中…']);
  app.take().handlers.ok(viewOf(20));
  assert.deepEqual([app.shown(), app.button(), app.count()], ['20', '更新', 0]);
  assert.match(app.simulation(), /国語/);

  app.open(); // 読んだばかり
  assert.deepEqual([app.shown(), app.button(), app.count()], ['20', '更新', 0]);

  app.clock.advance(11000);
  app.open();
  assert.deepEqual([app.shown(), app.button(), app.count()], ['20', '更新中…', 1]);
  app.take().handlers.ok(viewOf(21));
  assert.deepEqual([app.shown(), app.button()], ['21', '更新']);
  assert.match(app.simulation(), /21/);
});

test('手のあいたときに読んでおく。はじめて開いても待たない', () => {
  const app = boot();
  app.run('p2PrepareHoursView_();');
  app.take().handlers.ok(viewOf(20));
  app.open();
  assert.deepEqual([app.shown(), app.count()], ['20', 0]);
});

test('週案を保存したら、読んだばかりでも数え直す。保存する前に頼んだ答えは使わない', () => {
  const app = boot();
  app.open();
  app.take().handlers.ok(viewOf(20));
  app.run('p2ForgetCounts_();'); // 週案を保存したとき・まとめて書きかえたときの合流点
  app.open();
  assert.deepEqual([app.shown(), app.count()], ['20', 1]);

  app.run('p2ForgetCounts_();'); // 数えているあいだに、また保存した
  app.take().handlers.ok(viewOf(20));
  assert.deepEqual([app.shown(), app.button(), app.count()], ['20', '更新中…', 1], '数え直しを頼み直す');
  app.take().handlers.ok(viewOf(22));
  assert.deepEqual([app.shown(), app.button()], ['22', '更新']);
});

/** 週案に書いて「保存する」を押し、すぐに「時数」を開く。 */
function saveAndOpen() {
  const SAVE = 'saveWeeklyPlanDataProtected';
  const app = boot();
  app.run('loadHoursSummary = function () {}; toggleEditMode();');
  app.STATE.weekData.days[0].event = '避難訓練';
  app.run('saveWeeklyPlan();');
  app.open();
  app.saved = () => {
    const call = app.take(SAVE);
    call.handlers.ok({ success: true, updatedCount: 1, revision: 'r2', days: JSON.parse(JSON.stringify(call.args[1])) });
    app.clock.advance(0);
  };
  app.cut = () => { app.take(SAVE).handlers.fail(new Error('NetworkError')); app.clock.advance(0); };
  return app;
}

test('保存しながら開いたら、保存が済んでから、1回だけ数える。保存に時間がかかっても、読めなかったことにしない', () => {
  const app = saveAndOpen();
  assert.deepEqual([app.shown(), app.button(), app.count()], ['待ち', '更新中…', 0], '書いた分の入っていない時数になる');
  app.clock.advance(69 * 1000);
  assert.deepEqual([app.shown(), app.toastText()], ['待ち', '']);
  app.saved();
  assert.equal(app.count(), 1);
  app.clock.advance(50 * 1000); // 読むほうのかぎりは、頼んだところから数える
  app.take().handlers.ok(viewOf(22));
  assert.deepEqual([app.shown(), app.button(), app.count()], ['22', '更新', 0], '同じものを、二度読んでいます');
});

test('保存できないあいだに開いた時数は、保存できたところで数え直す', () => {
  const app = saveAndOpen();
  app.cut();
  app.take().handlers.ok(viewOf(20)); // 書いた分が、まだ入っていない
  assert.equal(app.shown(), '20');
  app.clock.advance(3000); // 送り直す
  app.saved();
  assert.deepEqual([app.shown(), app.button()], ['20', '更新中…']);
  app.take().handlers.ok(viewOf(22));
  assert.deepEqual([app.shown(), app.count()], ['22', 0]);

  // ほかの画面へ移ったあとなら、読まない
  const left = saveAndOpen();
  left.cut();
  left.take().handlers.ok(viewOf(20));
  left.STATE.view = 'plan';
  left.clock.advance(3000);
  left.saved();
  assert.equal(left.count(), 0);
});

test('「更新」は、読んだばかりでも数え直す。数えているあいだに続けて押しても、頼むのは1回', () => {
  const app = boot();
  app.open();
  app.take().handlers.ok(viewOf(20));
  app.run('loadHoursSummary = function () {}; refreshHoursView(); refreshHoursView();');
  assert.equal(app.count(), 1);
  app.take().handlers.ok(viewOf(23));
  assert.equal(app.shown(), '23');
});

test('読めなかったときは、「更新」で読み直せる。前に読んだ時数は、消さない', () => {
  const app = boot();
  app.open();
  app.take().handlers.fail(new Error('通信が切れました'));
  assert.match(app.shown(), /時数を読み込めませんでした。「更新」を押すと/);
  assert.match(app.simulation(), /読み込めませんでした/);
  app.run('loadHoursSummary = function () {}; refreshHoursView();');
  app.take().handlers.ok(viewOf(20));
  assert.equal(app.shown(), '20');

  app.clock.advance(11000);
  app.open();
  app.take().handlers.ok({ success: false, error: 'シートが見つかりません' });
  assert.deepEqual([app.shown(), app.button()], ['20', '更新']);
  assert.match(app.toastText(), /時数を読み直せませんでした。出ているのは、前に読んだ時数/);
});

test('待つあいだに年度を変えたら、あとから届いた前の年度の時数は出さない', () => {
  const app = boot();
  app.open();
  const first = app.take();
  app.run('navigateYear(1);');
  assert.equal(app.run('document.getElementById("yearLabel").textContent'), '2027年度');
  first.handlers.ok(viewOf(20));
  assert.equal(app.shown(), '待ち');
  const second = app.take();
  assert.equal(second.args[0], 2027);
  second.handlers.ok(viewOf(3));
  app.run('navigateYear(-1);');
  assert.equal(app.shown(), '20', '前の年度も、読めていれば取っておく');
});

test('学級を切り替えたら、前の学級の時数は出さない', () => {
  const app = boot();
  app.open();
  app.take().handlers.ok(viewOf(20));
  app.STATE.multiClass.activeSheet = '2組';
  app.run('afterClassContextChanged();');
  assert.deepEqual([app.shown(), app.count()], ['待ち', 1]);
  app.take().handlers.ok(viewOf(5, { sheetName: '2組' }));
  assert.equal(app.shown(), '5');
});

test('ほかの画面で学級が切り替わっていたら、その学級の時数を前の学級の名前で出さず、その学級へ移る', () => {
  const app = boot();
  app.run('applyMultiClassState = function (res) { STATE.multiClass = res; }; __followed = 0; afterClassContextChanged = function () { __followed++; };');
  app.open();
  app.take().handlers.ok(viewOf(5, { sheetName: '2組' }));
  assert.equal(app.shown(), '待ち');
  app.take('getMultiClassSettings').handlers.ok({ success: true, enabled: true, activeSheet: '2組', classes: app.STATE.multiClass.classes });
  assert.equal(app.run('__followed'), 1);

  // 「更新」を押したとき。週の時数も、いっしょに届く。そろえた学級の分を読み直して出し、失敗とは言わない
  const both = boot();
  both.run('applyMultiClassState = function (res) { STATE.multiClass = res; }; loadWeeklyPlan = function () {};');
  both.run(/function loadHoursSummary\(\) \{[\s\S]*?\n    \}\n/.exec(scriptBody('App_Js_10_Settings.html'))[0]);
  both.run('renderHoursSummary = function (hours) { __week = hours.tag; };');
  both.open();
  both.take().handlers.ok(viewOf(20));
  both.run('refreshHoursView();');
  const other = { sheetName: '2組' };
  both.take().handlers.ok(viewOf(5, other));
  both.take('getHoursSummaries').handlers.ok({ success: true, ...other, weeks: [{ data: { tag: '頼み直す前' } }] });
  while (both.count('getMultiClassSettings')) {
    both.take('getMultiClassSettings').handlers.ok({ success: true, enabled: true, activeSheet: '2組', classes: both.STATE.multiClass.classes });
  }
  assert.equal(both.STATE.multiClass.activeSheet, '2組');
  assert.deepEqual([both.count(), both.count('getHoursSummaries')], [1, 1]);
  both.take().handlers.ok(viewOf(6, other));
  both.take('getHoursSummaries').handlers.ok({ success: true, ...other, weeks: [{ data: { tag: '2組の週' } }] });
  assert.deepEqual([both.shown(), both.button(), both.run('__week')], ['6', '更新', '2組の週']);
  both.clock.advance(2 * 60 * 1000);
  // 学級が変わったあとの裏の読み込みには、この検査では答えていない
  assert.ok(both.run('lostAnswers_') <= both.inflight.length, '答えが来たものまで、来なかったことにしています');
  assert.deepEqual(both.toasts.filter(([type]) => type === 'error'), []);

  // 裏で読んでいただけなら、出している画面を勝手に切り替えない
  const quiet = boot();
  quiet.run('p2PrepareHoursView_();');
  quiet.take().handlers.ok(viewOf(5, { sheetName: '2組' }));
  assert.equal(quiet.count('getMultiClassSettings'), 0);
  quiet.open();
  assert.equal(quiet.shown(), '待ち');
});

test('学年を変えたら、標準時数の欄をその学年のものにして、時数を数え直す', () => {
  const app = boot();
  app.context.document.body.insertAdjacentHTML('beforeend', '<div id="standardHoursEditor"></div>');
  app.run(scriptBody('App_Js_10_Settings.html'));
  app.open();
  app.take().handlers.ok(viewOf(20));
  app.run(`takeGrade_('4', [{ subject: '理科', hours: 105 }]);`);
  assert.equal(app.STATE.grade, 4);
  assert.equal(app.context.document.getElementById('stdH_0').value, '105');
  app.open();
  assert.deepEqual([app.shown(), app.count()], ['20', 1], '読んだばかりでも、数え直す');
});

test('サーバー：月ごとの時数と年度末の見込みを、1回の読み込みでまとめて返す', () => {
  const w = outsideWorld();
  const view = w.ok(VIEW, YEAR);
  assert.ok(w.lastFetches <= 2, `週案を何度も読んでいます: ${w.lastFetches}回`);
  assert.equal(view.sheetName, 'データベース');
  assert.deepEqual(view.hoursData, w.ok('getAnnualHoursData', YEAR).hoursData);
  assert.deepEqual(view.simulation, w.ok('getHoursSimulation', YEAR));
  assert.ok(view.simulation.rows.some(row => row.done + row.planned > 0));
  assert.equal(w.call(VIEW, 'x').success, false);
});

test('この画面で学級を切り替えているところに、切り替わったあとの時数が先に届いても、読めなかったとは言わない', () => {
  const app = boot();
  app.run('loadWeeklyPlan = function () {};');
  app.run(/function loadHoursSummary\(\) \{[\s\S]*?\n    \}\n/.exec(scriptBody('App_Js_10_Settings.html'))[0]);
  app.run('renderHoursSummary = function (hours) { __week = hours.tag; };');
  app.open();
  app.run('loadHoursSummary(); switchMultiClass("2組");');
  const settings = { success: true, enabled: true, activeSheet: '2組', classes: app.STATE.multiClass.classes };
  const hours = (n, tag) => {
    app.take().handlers.ok(viewOf(n, { sheetName: '2組' }));
    app.take('getHoursSummaries').handlers.ok({ success: true, sheetName: '2組', weeks: [{ data: { tag } }] });
  };
  const tellClass = () => { while (app.count('getMultiClassSettings')) app.take('getMultiClassSettings').handlers.ok(settings); };
  hours(5, '頼み直す前');
  tellClass();
  app.clock.advance(3000);
  assert.deepEqual([app.shown(), app.toastText()], ['待ち', '学級を切り替えています...']);

  app.take('switchActiveClassFromWeb').handlers.ok(settings);
  app.clock.advance(1000);
  tellClass();
  hours(6, '2組の週');
  assert.deepEqual([app.shown(), app.button(), app.run('__week')], ['6', '更新', '2組の週']);
  assert.deepEqual(app.toasts.filter(([type]) => type === 'error'), []);
});
