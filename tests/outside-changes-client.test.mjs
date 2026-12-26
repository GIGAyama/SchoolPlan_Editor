// アプリの外で変わった所を知らせる画面（App_Js_19_OutsideChanges.html）の検査。
// サーバーの答えは tests/outside-changes.test.mjs が見ている。ここで見るのは、
// いつ調べるか・いつ画面を読み直すか・選んだことをどう送るか・文字を HTML にしないか。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { bootClient, setWeek, makeDays, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

const MONDAY = '2026/08/17';
const NEXT_MONDAY = '2026/08/24';
const CHECK = 'getOutsideChangesFromWeb';
const RESOLVE = 'resolveOutsideChangesFromWeb';
const WEEK = 'getWeeklyPlanDataV2';
const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

/** 帯は、本物の App.html に書いてあるものを使う。 */
const NOTICE = /<div id="outsideNotice"[\s\S]*?<\/div>/.exec(read('App.html'))[0];

function answer(patch = {}) {
  return {
    success: true, sheetName: 'データベース', count: 0, days: [], totalDays: 0, totalCells: 0, daysSig: 'none',
    headings: [], headingsSig: 'none', tables: [], gaps: [], moreGaps: 0, warning: '', notes: [], heldPost: null,
    autoPost: { lastRun: null, failure: null }, weekRevision: 'r1', ...patch
  };
}
const day = (date, dayLabel, patch = {}) => ({
  date, dayLabel, kind: 'changed', doubled: false, sig: 'sig-' + date.slice(-2),
  cells: [{ label: '宿題', before: '漢字ドリル', after: '計算ドリル' }], ...patch
});
const oneDay = (patch = {}) => answer({
  count: 1, totalDays: 1, totalCells: 1, daysSig: 'days-1', days: [day('2026/08/20', '木')], ...patch
});
const threeDays = (patch = {}) => answer({
  count: 3, totalDays: 3, totalCells: 3, daysSig: 'days-3',
  days: [day('2026/08/18', '火'), day('2026/08/19', '水'), day('2026/08/20', '木')], ...patch
});
const table = (kind, sig) => ({ kind, title: kind === 'units' ? '単元マスタ' : 'タスク', sig, total: 1, withoutId: 0, items: [] });

/** 起動して、週を1つ表示したところ。app.reply(name, value) で、いちばん古い呼び出しに答える。 */
function boot({ classes } = {}) {
  const doc = createDocument(NOTICE + '<div id="weekGrid" tabindex="0"></div><button id="saveBtn"></button>');
  const app = bootClient({
    document: doc, protectedOverrides: true,
    extraFiles: ['App_Js_10_Settings.html', 'App_Js_12_UnitMaster.html', 'App_Js_19_OutsideChanges.html'],
    serverMethods: [CHECK, RESOLVE, 'postHeldScheduleFromWeb', 'acknowledgeAutoPostFailureFromWeb',
      'updateUnitMasterRow', 'deleteClassProtectedFromWeb', 'getDeferredBootstrapV2', 'getAppBootstrapV2', 'getTenantStatus', 'getAppSettings', 'saveAppSettings']
  });
  const start = Date.now();
  app.context.Date = class extends Date { static now() { return start + app.clock.now; } };
  app.doc = doc;
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.run(`
    __log = [];
    ['loadTasks', 'invalidateMasterData', 'loadUnitMasterData'].forEach(function (name) {
        window[name] = function () { __log.push(name); };
    });
    renderUnitMasterTable = function () {};
    STATE.outside.checkedAt = Date.now();
    p2PrepareWeeks_ = function () {}; // 前後の週の用意は、tests/weeks-ahead.test.mjs で見る
    p2PrepareUnitProgress_ = function () {}; // 単元えらびの用意は、tests/unit-picker-after-master-change.test.mjs で見る
  `);
  if (classes) {
    app.STATE.multiClass = { enabled: true, activeSheet: 'データベース', classes: [
      { name: '4年2組', sheetName: 'データベース' }, { name: '5の1', sheetName: 'データベース_5の1' }] };
  }
  setWeek(app, MONDAY, makeDays());
  app.inflight.length = 0;
  app.names = () => app.inflight.map(call => call.name);
  app.count = name => app.names().filter(item => item === name).length;
  app.reply = (name, value) => {
    const index = app.inflight.findIndex(call => call.name === name);
    assert.ok(index >= 0, `${name} が呼ばれていません（${app.names()}）`);
    const [call] = app.inflight.splice(index, 1);
    call.handlers.ok(value);
    return call;
  };
  app.fail = name => {
    const [call] = app.inflight.splice(app.inflight.findIndex(item => item.name === name), 1);
    call.handlers.fail(new Error('通信できません'));
  };
  /** 週の読み込みに、サーバーが答えたところ。 */
  app.weekArrives = (revision, days = makeDays()) => {
    const call = app.reply(WEEK, { success: true, mondayDateStr: app.STATE.mondayStr, days, revision, weekNum: 1 });
    app.STATE.weekData.revision = revision;
    return call;
  };
  /** 週案の保存に、サーバーが答えたところ（送ったとおりに入った）。 */
  app.weekSaved = revision => app.reply('saveWeeklyPlanDataProtected', {
    success: true, updatedCount: 1, message: '1日分を保存しました', revision,
    days: JSON.parse(JSON.stringify(app.inflight.find(call => call.name === 'saveWeeklyPlanDataProtected').args[1]))
  });
  app.check = value => { app.run('ocCheckOutside()'); return app.reply(CHECK, value); };
  /** ほかの画面から戻ってくる（この2つがほとんど同時に起きる）。 */
  app.back = () => {
    doc.listeners.get('visibilitychange').forEach(fn => fn());
    app.windowListeners.get('focus').forEach(fn => fn());
  };
  app.html = value => app.run(`ocDialogHtml_(${JSON.stringify(value)})`);
  app.noticeText = value => app.run(`ocNoticeText_(${JSON.stringify(value)})`);
  app.notice = () => (doc.getElementById('outsideNotice').hidden ? '' : doc.getElementById('outsideNoticeText').textContent);
  app.wait = ms => app.clock.advance(ms);
  /** 帯の「確かめる」を押し、ダイアログが開いたところ（開くと同時に始まる確かめには、同じ答えを返す）。 */
  app.open = () => {
    app.run(doc.getElementById('outsideNoticeBtn').getAttribute('onclick'));
    app.wait(0);
    if (app.count(CHECK)) app.reply(CHECK, JSON.parse(JSON.stringify(app.STATE.outside.answer)));
  };
  app.dialog = () => doc.getElementById('ocBody');
  app.cards = () => app.dialog().querySelectorAll('.oc-card');
  app.button = (label, scope = app.dialog()) => {
    const found = scope.querySelectorAll('button').find(item => item.textContent === label);
    assert.ok(found, `「${label}」のボタンがありません`);
    return found;
  };
  return app;
}

// ---------------------------------------------------------------- いつ調べるか

test('打っているときに帯が出ても、その欄は、見えていた所から動かない', () => {
  const app = boot();
  app.doc.body.insertAdjacentHTML('beforeend', '<div class="view"><div id="box"><input id="field"></div></div>');
  const [box, field, bar] = ['box', 'field', 'outsideNotice'].map(id => app.doc.getElementById(id));
  const top = () => 300 + (bar.hidden ? 0 : 60) - box.scrollTop;
  field.getBoundingClientRect = () => ({ top: top(), bottom: top() + 30 });
  field.scrollIntoView = () => {};
  app.context.innerHeight = 600;
  app.context.getComputedStyle = el => ({ overflowY: el === box ? 'auto' : 'visible' });
  box.scrollTop = 100;
  field.focus();
  app.check(oneDay());
  assert.notEqual(app.notice(), '');
  assert.deepEqual([box.scrollTop, top()], [160, 200]);
});

test('控えを作っている途中は、続けて呼ぶ。知らせは最後にまとめて出す', () => {
  const app = boot();
  app.run('ocCheckOutside()');
  app.reply(CHECK, { success: true, more: true, notes: ['控えを作り直しました。'] });
  app.reply(CHECK, { success: true, more: true, notes: [] });
  const call = app.reply(CHECK, oneDay({ notes: ['日付を直しました。'] }));
  assert.deepEqual([...call.args], [MONDAY, '']);
  assert.deepEqual(app.inflight, []);
  assert.deepEqual(app.toasts.map(item => item[1]), ['控えを作り直しました。', '日付を直しました。']);
  assert.equal(app.STATE.outside.answer.totalDays, 1);
  assert.equal(app.STATE.outside.checking, false);
});

test('「続けて呼んで」が終わらなくても、15回でやめる', () => {
  const app = boot();
  app.run('ocCheckOutside()');
  let calls = 0;
  while (app.inflight.length) {
    app.reply(CHECK, { success: true, more: true, notes: [] });
    calls++;
    assert.ok(calls <= 15, '呼びつづけています');
  }
  assert.equal(calls, 15);
  assert.equal(app.STATE.outside.checking, false);
});

test('調べられなかったら、先生には何も言わず、20秒おきに3回まで試し直す。戻ってくれば、また試す', () => {
  const failures = {
    'ほかの処理が動いている': app => app.reply(CHECK, { success: true, busy: true }),
    '通信が切れた': app => app.fail(CHECK),
    'サーバーで失敗した': app => app.reply(CHECK, { success: false, error: '何かの失敗' }),
    '返事が空': app => app.reply(CHECK, null)
  };
  for (const [name, answerWith] of Object.entries(failures)) {
    const app = boot();
    const tries = () => {
      let calls = 0;
      for (let i = 0; i < 10; i++) {
        if (app.inflight.length) {
          answerWith(app);
          assert.equal(app.STATE.outside.checking, false, name);
          calls++;
          app.wait(19 * 1000);
          assert.equal(app.count(CHECK), 0, `${name}: すぐには試し直さない`);
        }
        app.wait(1000);
      }
      return calls;
    };
    app.run('ocCheckOutside()');
    assert.equal(tries(), 4, name);
    app.wait(60 * 1000);
    app.back();
    app.wait(0);
    assert.equal(tries(), 4, `${name}: ほかの画面から戻ったとき`);
    assert.deepEqual(app.toasts, [], '裏で行う確かめなので、先生には何も言わない');

    // 1回でも調べられたら、数えなおす
    app.check(answer());
    app.run('ocCheckOutside()');
    assert.equal(tries(), 4, `${name}: 調べられたあと`);
  }
});

test('編集中に戻ってきたときの確かめは、編集が終わってから行う（抜け落ちない）', () => {
  const app = boot();
  app.run('toggleEditMode(); ocCheckOutside();');
  app.wait(60 * 1000);
  assert.equal(app.count(CHECK), 0, '編集中は調べない');
  app.run('exitEditMode()');
  app.wait(2000);
  assert.equal(app.count(CHECK), 1);
  app.reply(CHECK, oneDay());
  app.wait(60 * 1000);
  app.run('ocCatchUpLater_()'); // ほかの後回し（週の読み直し）で、また手があいたか見に来たとき
  app.wait(2000);
  assert.equal(app.count(CHECK), 0, '調べるのは1回だけ');
  assert.match(app.notice(), /アプリの外で変わった所があります/);
});

test('調べている途中・選んだことを送っている途中に頼まれた確かめも、終わってから行う', () => {
  const app = boot();
  app.run('ocCheckOutside(); ocCheckOutside();');
  assert.equal(app.count(CHECK), 1);
  app.reply(CHECK, answer());
  app.wait(2000);
  assert.equal(app.count(CHECK), 1);
  app.reply(CHECK, answer());
  app.run('STATE.outside.acting = true; ocCheckOutside();');
  app.wait(2000);
  assert.equal(app.count(CHECK), 0);
  app.run('STATE.outside.acting = false;');
  app.wait(2000);
  assert.equal(app.count(CHECK), 1);
});

test('ほかの画面から戻ったら調べる。調べたばかりなら、前から1分たつのを待って1回だけ調べる', () => {
  const app = boot();
  app.wait(30 * 1000);
  app.check(answer());
  app.wait(40 * 1000);
  app.back();
  app.wait(19 * 1000);
  assert.equal(app.count(CHECK), 0);
  app.wait(1000);
  assert.equal(app.count(CHECK), 1);
  app.back();
  app.reply(CHECK, answer());
  app.wait(10 * 60 * 1000);
  assert.equal(app.count(CHECK), 0, '戻ってきていないのに、くり返し調べない');
  app.back();
  app.wait(0);
  assert.equal(app.count(CHECK), 1);
  app.reply(CHECK, answer());

  app.wait(10 * 60 * 1000);
  app.doc.hidden = true;
  app.back();
  app.wait(60 * 1000);
  assert.equal(app.count(CHECK), 0, '隠れたときには調べない');
  app.doc.hidden = false;
  app.STATE.weekData = null;
  app.back();
  app.wait(60 * 1000);
  assert.equal(app.count(CHECK), 0, '週案がまだ出ていないうちは調べない');
});

test('知らせを出しているあいだは、戻ってきたら5秒で調べ直す（シートを直したら、知らせが消える）', () => {
  const app = boot();
  app.check(oneDay());
  app.run('ocCheckOnReturn_()');
  app.wait(4000);
  assert.equal(app.count(CHECK), 0);
  app.wait(1000);
  app.reply(CHECK, answer());
  assert.equal(app.notice(), '');
});

test('学級を切り替えると、前の学級の知らせが消え、あとから届いた前の学級の答えも出さず、新しい学級を調べる', () => {
  const app = boot({ classes: true });
  app.check(oneDay());
  assert.notEqual(app.notice(), '');
  app.run('ocCheckOutside()');
  app.STATE.multiClass.activeSheet = 'データベース_5の1';
  app.run('afterClassContextChanged()');
  assert.equal(app.notice(), '');
  assert.deepEqual([...app.reply(CHECK, oneDay()).args], [MONDAY, 'データベース']);
  assert.equal(app.notice(), '');
  app.wait(1500);
  assert.deepEqual([...app.reply(CHECK, answer({ count: 1, tables: [table('units', 'a')] })).args], [MONDAY, 'データベース_5の1']);
  assert.match(app.notice(), /単元マスタ/);
});

test('学級がちがうと断られたら、画面をいまの学級にそろえて調べ直す（シートが見つからないことも、すぐに伝わる）', () => {
  const app = boot({ classes: true });
  const classes = app.STATE.multiClass.classes;
  app.STATE.multiClass.activeSheet = 'データベース_5の1';
  app.back();
  app.wait(60 * 1000);
  assert.deepEqual([...app.reply(CHECK, { success: false, otherClass: true, error: '学級が切り替わっています。' }).args], [MONDAY, 'データベース_5の1']);
  app.reply('getMultiClassSettings', { success: true, enabled: true, activeSheet: 'データベース', classes });
  assert.equal(app.STATE.multiClass.activeSheet, 'データベース');
  app.wait(1500);
  assert.deepEqual([...app.reply(CHECK, answer({ warning: '学級「5の1」のシートが見つかりません。' })).args], [MONDAY, 'データベース']);
  assert.match(app.notice(), /見つかりません/);

  // 学級を聞けなかったときは、少し待って試し直す。それでもだめなら、次に戻ってくるまで待つ
  const lost = boot({ classes: true });
  lost.run('ocCheckOutside()');
  for (let i = 0; i < 4; i++) {
    lost.reply(CHECK, { success: false, otherClass: true, error: '学級が切り替わっています。' });
    lost.fail('getMultiClassSettings');
    lost.wait(20 * 1000);
  }
  assert.equal(lost.count(CHECK), 0);
});

test('知らせている所を、アプリの中で直して保存したら、調べ直して知らせを消す', () => {
  for (const method of ['saveWeeklyPlan()', 'autoSaveAndThen(function () {})']) {
    const app = boot();
    app.check(oneDay());
    const save = text => {
      app.run(`toggleEditMode(); STATE.weekData.days[3].homework = "${text}";`);
      app.run(method);
      app.weekSaved('r2');
      app.wait(2000);
    };
    save('計算ドリル');
    app.reply(CHECK, answer({ weekRevision: 'r2' }));
    assert.equal(app.notice(), '', method);
    save('音読');
    assert.equal(app.count(CHECK), 0, '知らせが無ければ、保存のたびに調べない');
  }
});

test('シートが見つからないと知らせている学級を「設定」で消したら、調べ直して知らせを消す', async () => {
  const app = boot({ classes: true });
  const remove = async () => {
    app.run('deleteMultiClass("データベース_5の1", "5の1");');
    await new Promise(resolve => setImmediate(resolve));
    app.swal.confirm();
    await new Promise(resolve => setImmediate(resolve));
    app.reply('deleteClassProtectedFromWeb', { success: true, ...app.STATE.multiClass, classes: app.STATE.multiClass.classes.slice(0, 1) });
  };
  await remove();
  assert.equal(app.count(CHECK), 0, '知らせが無ければ、調べない');
  app.check(answer({ warning: '学級「5の1」のシート「データベース_5の1」が見つかりません。' }));
  assert.match(app.notice(), /5の1/);
  await remove();
  app.reply(CHECK, answer());
  assert.equal(app.notice(), '');
});

test('アプリを開いたら調べる。いつもの起動ができず、昔の起動になったときも調べる', () => {
  const app = boot();
  app.run('p2LoadDeferredBootstrap()');
  app.reply('getDeferredBootstrapV2', { success: true, firstOutsideCheck: false });
  app.wait(1000);
  assert.equal(app.count(CHECK), 1);

  const old = boot();
  old.run(`['goToToday', 'loadAnnualHoursView', 'loadSettingsView', 'loadMasterData', 'restoreTaskSidebarState', 'checkAutoReflection',
    'initPdfImportUI', 'initAiTaskPdfUI', 'maybeOfferSetupWizard', 'loadMultiClassState', 'initWeekendVisibility',
    'p2ShowWeekLoading'].forEach(function (name) { window[name] = function () {}; });
    window.onload();`);
  old.fail('getAppBootstrapV2');
  old.fail('getTenantStatus');
  old.wait(5000);
  assert.equal(old.count(CHECK), 1);
});

test('はじめて調べるときは、1日1回のバックアップが終わるころまで待つ（重なると、そのあいだ保存が断られる）', () => {
  const app = boot();
  app.run('p2LoadDeferredBootstrap()');
  app.reply('getDeferredBootstrapV2', { success: true, firstOutsideCheck: true });
  app.wait(89 * 1000);
  assert.equal(app.count(CHECK), 0);
  app.wait(2000);
  assert.equal(app.count(CHECK), 1);

  // サーバーが答えられなかった項目は、理由の入ったオブジェクトで返ってくる
  const unknown = boot();
  unknown.run('p2LoadDeferredBootstrap()');
  unknown.reply('getDeferredBootstrapV2', { success: true, firstOutsideCheck: { success: false, error: '読めません' } });
  unknown.wait(1000);
  assert.equal(unknown.count(CHECK), 1);
});

// ---------------------------------------------------------------- 画面の読み直し

test('画面の週が古くなっていたら読み直す。同じ版なら読み直さない', () => {
  const reloads = value => { const app = boot(); app.check(value); return app.count(WEEK); };
  const old = boot();
  old.check(oneDay({ weekRevision: 'r2' }));
  assert.equal(old.count(WEEK), 1);
  assert.deepEqual(Object.keys(old.STATE.performance.weekCache), [], '待っているあいだに、手元の古い内容を「いまの週」として見せない');
  assert.equal(reloads(oneDay({ weekRevision: 'r1' })), 0);
  assert.equal(reloads(oneDay({ weekRevision: '' })), 0);
});

test('裏で週を読み直すあいだも、いまの週を出しておく（読んでいた所を見失わせない）。編集には、届くまで入れない', () => {
  const app = boot();
  const grid = app.doc.getElementById('weekGrid');
  grid.innerHTML = '<p>いまの週</p>';
  app.check(oneDay({ weekRevision: 'r2' }));
  assert.equal(app.count(WEEK), 1);
  assert.equal(grid.textContent, 'いまの週');
  app.run('toggleEditMode()');
  assert.equal(app.STATE.editMode, false, '古い内容を直しはじめて、保存のときに食いちがわないようにする');
  app.weekArrives('r2');
  app.run('toggleEditMode()');
  assert.equal(app.STATE.editMode, true);

  const moved = boot(); // 先生が週を移ったときは、読み込み中だと分かるようにする
  moved.run(`STATE.mondayStr = '${NEXT_MONDAY}'; loadWeeklyPlan();`);
  assert.match(moved.doc.getElementById('weekGrid').textContent, /読み込み中/);
});

test('選んだことを送っている途中や、週が古いと分かっているときは、編集に入れない（戻す前の中身を直さない）', () => {
  const app = boot();
  app.check(oneDay());
  app.open();
  app.button('元に戻す').click();
  app.swal.close();
  app.run('toggleEditMode()');
  assert.equal(app.STATE.editMode, false);
  assert.match(app.toasts.at(-1)[1], /選んだことを送っています。終わってから「編集」を押してください。/);
  app.reply(RESOLVE, answer({ weekRevision: 'r2', message: '元に戻しました。' }));
  app.weekArrives('r2');
  app.run('toggleEditMode()');
  assert.equal(app.STATE.editMode, true, '終われば入れる');

  // 読み直しを、ほかのダイアログが閉じるまで待っていたとき
  const waiting = boot();
  waiting.run('ocCheckOutside()');
  waiting.run(`Swal.fire({ html: '<textarea id="memo"></textarea>' })`);
  waiting.reply(CHECK, oneDay({ weekRevision: 'r2' }));
  waiting.swal.close();
  waiting.wait(500);
  assert.equal(waiting.count(WEEK), 0);
  waiting.run('toggleEditMode()');
  assert.equal(waiting.STATE.editMode, false);
  assert.equal(waiting.count(WEEK), 1, '先に読み直す');
});

test('週の番号や日付を打っている途中は、週を読み直さない（打ちかけの番号の週へ飛ばない）', () => {
  for (const id of ['jumpWeekInput', 'jumpDateInput']) {
    const app = boot();
    app.doc.body.appendChild(Object.assign(app.doc.createElement('input'), { id }));
    app.doc.getElementById(id).focus();
    assert.equal(app.doc.activeElement.id, id);
    app.check(oneDay({ weekRevision: 'r2' }));
    app.wait(30 * 1000);
    assert.equal(app.count(WEEK), 0, id);
    app.doc.getElementById('weekGrid').focus();
    app.wait(2000);
    assert.equal(app.count(WEEK), 1, id);
  }
});

test('編集中に古いと分かった週は、打った文字に手を出さず、編集が終わってから1回だけ読み直す', () => {
  const app = boot();
  app.run('ocCheckOutside(); toggleEditMode(); STATE.weekData.days[0].homework = "打った文字";');
  app.reply(CHECK, oneDay({ weekRevision: 'r2' }));
  app.wait(30 * 1000);
  assert.deepEqual(app.inflight, [], '編集中は、読み直しも保存もしない');
  assert.equal(app.STATE.weekData.days[0].homework, '打った文字');
  assert.equal(app.STATE.editMode, true);
  app.run('exitEditMode()');
  app.wait(2000);
  app.weekArrives('r2');
  app.wait(30 * 1000);
  assert.equal(app.count(WEEK), 0);
});

test('ほかのダイアログを開いているあいだは週を読み直さず、閉じてから読み直す', () => {
  const app = boot();
  app.run('ocCheckOutside()');
  app.run(`Swal.fire({ html: '<textarea id="memo"></textarea>' })`);
  app.reply(CHECK, oneDay({ weekRevision: 'r2' }));
  app.wait(30 * 1000);
  assert.equal(app.count(WEEK), 0);
  app.swal.close();
  app.wait(2000);
  assert.equal(app.count(WEEK), 1);
});

test('週案の描き直しは、ダイアログで打っている途中のフォーカスを奪わない', () => {
  const app = boot();
  vm.runInContext(scriptBody('App_Js_02_Plan.html'), app.context); // 描く関数を本物に戻す
  app.run('dayHasLessons = function () { return false; }; renderWeekGrid(STATE.weekData.days);');
  assert.equal(app.doc.activeElement.id, 'weekGrid', 'ふだんは、キーで操作できるようにグリッドへ移す');
  app.run(`Swal.fire({ html: '<textarea id="memo"></textarea>' })`);
  app.doc.getElementById('memo').focus();
  app.run('renderWeekGrid(STATE.weekData.days)');
  assert.equal(app.doc.activeElement.id, 'memo');
});

test('「元に戻す」の途中で週を移っても、移った先に古い内容が残らない', () => {
  // 移った先の読み込みが、先に終わっているとき・まだ終わっていないとき
  for (const loadedFirst of [true, false]) {
    const app = boot();
    app.check(threeDays());
    app.open();
    app.button('元に戻す', app.cards()[0]).click();
    app.swal.close();
    app.run(`STATE.mondayStr = '${NEXT_MONDAY}'; loadWeeklyPlan();`);
    if (loadedFirst) app.weekArrives('old', makeDays({ firstDay: 24 }));
    app.reply(RESOLVE, oneDay({ weekRevision: 'r1', message: '元に戻しました。' }));
    if (!loadedFirst) app.weekArrives('old', makeDays({ firstDay: 24 }));
    app.wait(2000);
    app.weekArrives('new', makeDays({ firstDay: 24 }));
    app.wait(30 * 1000);
    assert.equal(app.count(WEEK), 0);
    assert.equal(app.STATE.weekData.revision, 'new');
  }
});

test('待っているあいだに週を移っても、何も変わっていなければ読み直さない', () => {
  const app = boot();
  app.check(oneDay());
  app.run('ocCheckOutside()');
  setWeek(app, NEXT_MONDAY, makeDays({ firstDay: 24 }), 'r9');
  app.reply(CHECK, oneDay({ weekRevision: 'r2' }));
  app.wait(30 * 1000);
  assert.equal(app.count(WEEK), 0);
});

test('古いと分かったあとで、保存や読み込みで新しくなった週は、もう読み直さない', () => {
  // 先生が自分で読み直した（そのあいだに、また変わっていたかもしれない）
  for (const revision of ['r2', 'r3']) {
    const app = boot();
    app.run('ocCheckOutside(); toggleEditMode();');
    app.reply(CHECK, oneDay({ weekRevision: 'r2' }));
    app.run('exitEditMode(); loadWeeklyPlan();');
    app.weekArrives(revision);
    app.wait(30 * 1000);
    assert.equal(app.count(WEEK), 0, revision);
  }
  // 編集して保存した。checked: 編集中に届いた確かめの答えにあった版、saved: 保存でできた版
  for (const [checked, saved] of [['r1', 'r2'], ['r2', 'r2']]) {
    const app = boot();
    app.run('ocCheckOutside(); toggleEditMode(); STATE.weekData.days[0].homework = "音読"; saveWeeklyPlan();');
    app.reply(CHECK, answer({ weekRevision: checked }));
    app.weekSaved(saved);
    app.wait(30 * 1000);
    assert.equal(app.STATE.editMode, false);
    assert.equal(app.count(WEEK), 0, `${checked} → ${saved}`);
  }
});

test('週案の変わった所が動いたら、5分間おぼえているほかの週の内容も捨てる', () => {
  const app = boot();
  const remembered = () => Object.keys(app.STATE.performance.weekCache).length;
  app.check(oneDay());
  assert.equal(remembered(), 1, 'はじめの答えだけでは捨てない');
  const PROGRESS = 'getUnitProgressIndexFromWeb';
  const useProgress = () => { app.run('p2WithUnitProgress_(function () {})'); return app.count(PROGRESS); };
  useProgress();
  app.reply(PROGRESS, { success: true, subjects: {} });
  app.check(oneDay());
  assert.deepEqual([remembered(), useProgress()], [1, 0]);
  app.check(oneDay({ daysSig: 'days-2' }));
  assert.deepEqual([remembered(), useProgress()], [0, 1], '単元の進み具合も数え直す');
});

test('週案の変わった所が動いて、読んでいる途中の週も捨てたら、読み直す（ほかの端末で書いた振り返りも出る）', () => {
  const app = boot();
  app.run('__prepared = 0; p2PrepareWeeks_ = function () { __prepared++; };');
  app.check(oneDay());
  app.wait(1000);
  assert.equal(app.run('__prepared'), 0);
  app.check(oneDay({ daysSig: 'days-2' }));
  app.wait(1000);
  assert.equal(app.run('__prepared'), 1);
});

test('単元マスタ・タスクが変わった（元に戻した）ら、画面が持っている古い一覧を取り直す', () => {
  const app = boot();
  app.STATE.umDataLoaded = true;
  const receive = value => { app.run('__log.length = 0'); app.check(value); return [...app.run('__log')]; };
  const first = boot();
  first.check(answer());
  assert.deepEqual([...first.run('__log')], [], '起動してすぐの一覧は、読んだばかりなので取り直さない');
  // はじめの答えで分かったときは、一覧を読んだあとで変わったのかもしれない（調べるのが、編集などで遅れたとき）
  assert.deepEqual(receive(answer({ count: 1, tables: [table('units', 'a')] })), ['invalidateMasterData']);
  app.STATE.umDataLoaded = true;
  assert.deepEqual(receive(answer({ count: 1, tables: [table('units', 'a')] })), []);
  assert.equal(app.STATE.umDataLoaded, true);
  assert.deepEqual(receive(answer({ count: 2, tables: [table('units', 'b'), table('tasks', 'c')] })), ['invalidateMasterData', 'loadTasks']);
  assert.equal(app.STATE.umDataLoaded, false, '単元の画面は、次に開いたときに読む');
  app.run('afterClassContextChanged()');
  assert.deepEqual(receive(answer()), ['invalidateMasterData', 'loadTasks'], '学級を切り替えても、前の一覧と見くらべる');
  app.STATE.view = 'unitmaster';
  assert.deepEqual(receive(answer({ count: 1, tables: [table('units', 'd')] })), ['invalidateMasterData', 'loadUnitMasterData']);
});

test('タスクの編集画面を開いているあいだに一覧が読み直されても、保存した内容が一覧に出る', async () => {
  const app = bootClient({ extraFiles: ['App_Js_11_Task.html'], serverMethods: ['updateTaskFromWebApp'] });
  const task = { id: 'T1', content: '通知表の下書き', priority: '中', status: '未着手' };
  let save;
  app.context.Swal = { fire: () => new Promise(resolve => { save = value => resolve({ value }); }), isVisible: () => true };
  app.run('refreshTaskViews = function () {};');
  app.STATE.allTaskData = [{ ...task }];
  const edited = app.run("showEditTaskInput('T1')");
  app.STATE.allTaskData = [{ ...task }, { ...task, id: 'T2', content: 'AIが足したタスク' }];
  save({ content: '通知表の清書', resource: '', dueDate: '', priority: '高', memo: '' });
  await edited;
  assert.deepEqual(app.STATE.allTaskData.map(item => [item.content, item.priority]), [['通知表の清書', '高'], ['AIが足したタスク', '中']]);
  assert.deepEqual(app.inflight.map(call => call.name), ['updateTaskFromWebApp']);
});

test('単元マスタの一覧を重ねて読んだら、あとに頼んだ分の答えだけを使う（前の答えで直しはじめた行を消さない）', () => {
  const doc = createDocument('<table><tbody id="umTableBody"></tbody></table><select id="umFilterSubject"></select>');
  const app = bootClient({ document: doc, extraFiles: ['App_Js_12_UnitMaster.html'], serverMethods: ['getUnitMasterData'] });
  app.run('__drawn = []; renderUnitMasterTable = function () { __drawn.push(STATE.umAllRows.length); };');
  app.inflight.length = 0;
  app.run('loadUnitMasterData(); loadUnitMasterData();');
  const [older, newer] = app.inflight;
  older.handlers.ok({ success: true, rows: [{}], subjects: [] });
  assert.deepEqual([...app.run('__drawn')], [], '直せる行を、まだ出さない');
  assert.match(doc.getElementById('umTableBody').textContent, /読み込み中/);
  newer.handlers.ok({ success: true, rows: [{}, {}], subjects: [] });
  const drawn = [...app.run('__drawn')];
  assert.deepEqual([...new Set(drawn)], [2]);
  app.run('STATE.umEditingRowIndex = 2');
  older.handlers.ok({ success: true, rows: [{}], subjects: [] });
  older.handlers.fail(new Error('通信できません'));
  assert.deepEqual([...app.run('__drawn')], drawn);
  assert.equal(app.STATE.umEditingRowIndex, 2);
  assert.doesNotMatch(doc.getElementById('umTableBody').textContent, /読み込めませんでした/);
});

test('単元マスタの行を直している途中なら、一覧を読み直すのは、直し終わってから', () => {
  const row = { rowIndex: 5, subject: '国語', unitName: 'ごんぎつね', totalHours: 4, hourNum: 2, activity: '場面を分ける' };
  const start = () => {
    const app = boot();
    Object.assign(app.STATE, { view: 'unitmaster', umDataLoaded: true, umAllRows: [{ ...row }] });
    app.doc.body.appendChild(Object.assign(app.doc.createElement('div'), {
      innerHTML: ['Subject', 'UnitName', 'Total', 'Hour', 'Activity'].map(name => `<input id="umEdit${name}" value="国語">`).join('')
        + '<select id="umFilterSubject"></select>'
    }));
    app.run('startUmEdit(5)');
    app.check(answer());
    app.check(answer({ count: 1, tables: [table('units', 'b')] }));
    assert.deepEqual([...app.run('__log')], ['invalidateMasterData'], '打っている途中の行を消さない');
    assert.equal(app.STATE.umEditingRowIndex, 5);
    app.run('__log.length = 0');
    return app;
  };
  const cancelled = start();
  cancelled.run('cancelUmEdit()');
  assert.deepEqual([...cancelled.run('__log')], ['loadUnitMasterData']);

  const saved = start();
  saved.run('saveUmEdit(5)');
  assert.deepEqual([...saved.run('__log')], [], '保存の返事が来るまで待つ');
  saved.check(answer({ count: 1, tables: [table('units', 'c')] }));
  assert.deepEqual([...saved.run('__log')], ['invalidateMasterData']);
  saved.reply('updateUnitMasterRow', { success: true, rowIndex: 5 });
  assert.deepEqual([...saved.run('__log')].slice(1), ['invalidateMasterData', 'loadUnitMasterData']);

  const usual = boot();
  Object.assign(usual.STATE, { view: 'unitmaster', umDataLoaded: true, umAllRows: [{ ...row }] });
  usual.run('cancelUmEdit()');
  assert.deepEqual([...usual.run('__log')], [], 'いつもは読み直さない');
});

// ---------------------------------------------------------------- 帯と、確かめる画面

test('帯の文：変わった所・見出し・待っている投稿・シートが見つからない知らせ', () => {
  const app = boot();
  assert.equal(app.noticeText(answer()), '');
  assert.equal(app.noticeText(oneDay()), 'アプリの外で変わった所があります（週案 1日ぶん）。');
  assert.equal(app.noticeText(oneDay({
    count: 3, headings: [{ label: '宿題', was: '宿題', required: false }], tables: [table('units', 'x')],
    heldPost: { label: '12/25(金)', state: 'waiting' }
  })), 'アプリの外で変わった所があります（週案 1日ぶん・シートの見出し・単元マスタ）。12/25(金) の予定の自動投稿は、確かめるまで待っています。');
  assert.equal(app.noticeText(answer({ heldPost: { label: '12/25(金)', state: 'ready' } })),
    '12/25(金) の予定は、まだ Classroom に投稿していません。');
  assert.equal(app.noticeText(answer({ heldPost: { label: '12/25(金)', state: 'late' } })),
    '12/25(金) の予定は、確かめる前にその日になったので、Classroom に投稿していません。');
  assert.match(app.noticeText(answer({ heldPost: { label: '', state: 'late' } })), /次の登校日が見つからないので、出していません。$/);
  assert.equal(app.noticeText(answer({ warning: 'シートが見つかりません。' })), 'シートが見つかりません。');
});

test('帯は、知らせることがあるときだけ出る。選ぶことが無ければ「確かめる」は出さない', () => {
  const app = boot();
  const box = app.doc.getElementById('outsideNotice');
  const button = app.doc.getElementById('outsideNoticeBtn');
  assert.equal(app.notice(), '');
  app.check(oneDay());
  assert.match(app.notice(), /週案 1日ぶん/);
  assert.equal(button.hidden, false);
  app.check(answer({ warning: 'シートが見つかりません。' }));
  assert.equal(app.notice(), 'シートが見つかりません。');
  assert.equal(button.hidden, true);
  assert.equal(box.hidden, false);
  app.check(answer());
  assert.equal(box.hidden, true);
});

test('シートに書かれた文字は、どこに出るものも HTML として解釈させない', () => {
  const app = boot();
  const bad = '<img src=x onerror=alert(1)>"\'';
  const html = app.html(oneDay({
    count: 9,
    days: [day('2026/08/20', '木', { doubled: true, sig: bad, cells: [{ label: bad, before: bad, after: bad }] })],
    daysSig: bad, totalDays: 2,
    headings: [{ label: bad, was: bad, required: false }], headingsSig: bad,
    tables: ['units', 'tasks'].map(kind => ({ kind, title: bad, sig: bad, total: 2, withoutId: 1,
      items: ['added', 'changed', 'removed'].map(item => ({ kind: item, name: bad, count: 2, lines: [{ label: bad, before: bad, after: bad }] })) })),
    gaps: [bad], moreGaps: 2, heldPost: { label: bad, state: 'ready' }
  }));
  assert.doesNotMatch(html, /<img/);
  // 属性の中の引用符も閉じられない
  const tags = html.match(/<button[^>]*>/g);
  assert.ok(tags.length >= 10);
  tags.forEach(tag => assert.match(tag, /^<button type="button" class="btn btn-(primary|outline)"( data-oc-[a-z]+="[^"<>]*")+>$/));
});

test('確かめる画面：日ごとに前とあとを出し、2日以上あるときだけ「すべて」のボタンを出す', () => {
  const app = boot();
  const one = app.html(oneDay());
  assert.match(one, /8\/20\(木\)/);
  assert.match(one, /漢字ドリル[\s\S]*→[\s\S]*計算ドリル/);
  assert.doesNotMatch(one, /すべて/);
  const two = app.html(oneDay({ totalDays: 61 }));
  assert.match(two, /すべてこのままでよい/);
  assert.match(two, /すべて元に戻す/);
  assert.match(two, /ほかに 60日ぶんあります/);
});

test('確かめる画面の文：空の欄・改行・無くなった日・足された日・単元とタスク・見出し・抜けの心当たり', () => {
  const app = boot();
  const text = value => { app.doc.getElementById('weekGrid').innerHTML = app.html(value); return app.doc.getElementById('weekGrid').textContent; };
  const lines = app.html(oneDay({ days: [day('2026/08/20', '木', { cells: [
    { label: '宿題', before: '', after: '音読\n計算' }, { label: '行事', before: '遠足', after: '' }] })] }));
  assert.match(lines, /宿題<\/span><span class="oc-change"><span class="oc-empty">（空）<\/span>.*→.*音読<br>計算/);
  assert.match(lines, /遠足<\/span>.*→<\/span><span class="oc-empty">（空）/);
  assert.match(text(oneDay({ days: [day('2026/08/20', '木', { kind: 'missing' })] })), /この日の行が、シートから無くなっています。/);
  assert.match(text(oneDay({ days: [day('2026/08/20', '木', { kind: 'added' })] })), /この日の行が、シートに足されています。/);

  const items = [{ kind: 'added', name: '国語／冬の星', count: 2, lines: [] },
    { kind: 'changed', name: '算数／小数', count: 3, lines: [{ label: '3時間め', before: 'はかる', after: '比べる' }] },
    { kind: 'removed', name: '理科／てこ', count: 4, lines: [] }];
  const units = text(answer({ count: 1, tables: [{ ...table('units', 'x'), total: 9, items }] }));
  assert.match(units, /単元マスタ足された国語／冬の星（2時間分）変わった算数／小数3時間めはかる→比べる消えた理科／てこ（4時間分）ほかに 6件あります。/);
  const tasks = text(answer({ count: 1, tables: [{ ...table('tasks', 'x'), withoutId: 2, items }] }));
  assert.doesNotMatch(tasks, /時間分/);
  assert.match(tasks, /番号の無いタスクが 2件あります。「このままでよい」を押すと番号が付き、タスクの一覧に出ます。/);

  const gaps = text(oneDay({ gaps: ['8/20(木) 3校時：単元が空です'], moreGaps: 4 }));
  assert.match(gaps, /抜けていないか、確かめてください8\/20\(木\) 3校時：単元が空ですほかに 4件あります。/);
  assert.match(text(answer({ count: 1, headings: [{ label: '宿題', was: '宿題', required: false }] })),
    /「宿題」の見出しが見つかりません。この欄は、アプリに出ません。/);
});

test('同じ日付の行が2つあるだけの日は、「元に戻す」を出さない（戻すものが無い）', () => {
  const app = boot();
  const html = app.html(oneDay({ days: [day('2026/08/20', '木', { doubled: true, cells: [] })] }));
  assert.match(html, /週案に出るのは、いちばん上の行だけです。授業時数にはどの行も数えられてしまう/);
  assert.match(html, /わかりました/);
  assert.doesNotMatch(html, /元に戻す<\/button>/);
});

test('無いと週案を保存できない見出しには、「使わない」を出さない', () => {
  const app = boot();
  const html = required => app.html(answer({ count: 1, headings: [{ label: '1校時', was: '1校時', required }] }));
  assert.match(html(false), /この欄は使わない/);
  assert.doesNotMatch(html(true), /この欄は使わない/);
  assert.match(html(true), /このままでは、アプリから週案を保存できません。スプレッドシートを開いて、見出しを元の名前に戻してください/);
});

test('ほかの年の日付には、年をつける', () => {
  const app = boot();
  const year = app.run('new Date().getFullYear()');
  assert.equal(app.run(`ocDayName_({ date: '${year}/01/05', dayLabel: '月' })`), '1/5(月)');
  assert.equal(app.run(`ocDayName_({ date: '${year + 1}/01/05', dayLabel: '火' })`), `${year + 1}/1/5(火)`);
});

test('「確かめる」は、編集中なら、打った文字を保存しながら開く。いまの内容を取り直すのは、保存のあと', () => {
  const app = boot();
  app.check(oneDay());
  app.run('toggleEditMode(); STATE.weekData.days[0].homework = "打った文字";');
  app.run('openOutsideChanges()');
  app.wait(0);
  assert.equal(app.STATE.editMode, false);
  assert.match(app.dialog().textContent, /8\/20\(木\)/);
  assert.equal(app.count(CHECK), 0, '保存の前の内容を調べています');
  assert.equal(app.weekSaved('r1').args[1][0].homework, '打った文字');
  app.wait(0);
  assert.equal(app.count(CHECK), 1);
});

test('開いたら、いまの内容を取り直す。確かめる所がもう無ければ、そう伝えて閉じる', () => {
  const app = boot();
  app.check(oneDay());
  app.run('openOutsideChanges()');
  app.wait(0);
  assert.equal(app.count(CHECK), 1);
  const card = app.cards()[0];
  app.reply(CHECK, oneDay());
  assert.equal(app.cards()[0], card, '中身が同じなら作り直さない（押そうとしていたボタンが消えるため）');
  app.check(oneDay({ days: [day('2026/08/21', '金')], daysSig: 'days-9' }));
  assert.match(app.dialog().textContent, /8\/21\(金\)/);
  assert.deepEqual(app.toasts, []);
  app.check(answer());
  assert.deepEqual([...app.toasts.at(-1)], ['info', '確かめる所は、もうありません。']);
  app.wait(200);
  assert.equal(app.swal.isVisible(), false);
});

// ---------------------------------------------------------------- 送る

test('1日ぶんの「元に戻す」は、見せていた内容の印・画面の週・学級をつけて送る', () => {
  const app = boot({ classes: true });
  app.check(oneDay());
  app.open();
  const undo = app.button('元に戻す');
  const accept = app.button('このままでよい');
  undo.click();
  assert.equal(undo.disabled && accept.disabled, true, '送っている途中の2回めは受けつけない');
  app.run('ocOnClick_({ target: STATE })');
  assert.deepEqual(app.names(), [RESOLVE]);
  const call = app.reply(RESOLVE, answer({ weekRevision: 'r2', message: '元に戻しました。', notes: ['日付を直しました。'] }));
  assert.deepEqual({ ...call.args[0] }, { scope: 'day', date: '2026/08/20', sig: 'sig-20', action: 'undo', monday: MONDAY, sheetName: 'データベース' });
  assert.deepEqual(app.toasts.map(item => [...item]), [['success', '元に戻しました。'], ['info', '日付を直しました。']]);
  assert.equal(app.STATE.outside.acting, false);
  assert.deepEqual(app.names(), [WEEK], '戻した内容を、画面に読み直す');
  app.wait(200);
  assert.equal(app.swal.isVisible(), false, '確かめるものが無くなったら閉じる');
});

test('送っているあいだは、ボタンを押せなくして「送っています…」と出す。閉じて開き直しても同じ', () => {
  const app = boot();
  app.check(threeDays());
  app.open();
  const isBusy = () => {
    const buttons = app.dialog().querySelectorAll('button');
    assert.ok(buttons.length >= 8);
    assert.ok(buttons.every(button => button.disabled) || buttons.every(button => !button.disabled));
    assert.equal(app.doc.getElementById('ocStatus').textContent, buttons[0].disabled ? '送っています…' : '');
    assert.equal(app.dialog().classList.contains('oc-acting'), buttons[0].disabled);
    return buttons[0].disabled;
  };
  assert.equal(isBusy(), false);
  app.button('このままでよい', app.cards()[1]).click();
  assert.equal(isBusy(), true);
  app.swal.close();
  app.run('openOutsideChanges()');
  app.wait(0);
  assert.equal(isBusy(), true);
  app.fail(RESOLVE);
  assert.equal(isBusy(), false, '送れなかったら、もう一度押せる');
  assert.equal(app.toasts.at(-1)[0], 'error');
  assert.equal(app.count(CHECK), 1, '送れていて、返事だけが届かなかったのかもしれないので、調べ直す');
});

test('キーボードで選んだあとも、フォーカスはダイアログの中の、同じ所のカードに残る', () => {
  const app = boot();
  app.check(threeDays());
  app.open();
  app.button('このままでよい', app.cards()[1]).click();
  assert.equal(app.doc.activeElement, app.swal.getPopup(), '待っているあいだも、Esc で閉じられる');
  app.reply(RESOLVE, threeDays({ days: [day('2026/08/18', '火'), day('2026/08/20', '木')], totalDays: 2, daysSig: 'days-2', message: 'このまま使います。' }));
  assert.equal(app.doc.activeElement, app.cards()[1]);
  assert.match(app.doc.activeElement.textContent, /8\/20\(木\)/, '次の日のカードへ');

  // 裏の確かめで描き直されても、見ていたカードに残る
  app.button('元に戻す', app.cards()[0]).focus();
  app.check(threeDays({ days: [day('2026/08/18', '火', { sig: 'x' })], totalDays: 1, daysSig: 'days-4' }));
  assert.equal(app.doc.activeElement, app.cards()[0]);
  // 中身が変わらなければ、動かさない
  app.button('元に戻す', app.cards()[0]).focus();
  app.check(threeDays({ days: [day('2026/08/18', '火', { sig: 'x' })], totalDays: 1, daysSig: 'days-4' }));
  assert.equal(app.doc.activeElement.textContent, '元に戻す');
});

test('描き直しても、読んでいた所まで送った位置は動かさない', () => {
  const app = boot();
  app.check(threeDays());
  app.open();
  Object.defineProperty(app.dialog(), 'innerHTML', { set(html) { // 本物は、中身が入れかわると先頭へ戻ることがある
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), 'innerHTML').set.call(this, html);
    this.scrollTop = 0;
  } });
  app.dialog().scrollTop = 300;
  app.check(threeDays({ daysSig: 'days-5', days: [day('2026/08/18', '火'), day('2026/08/19', '水', { sig: 'y' }), day('2026/08/20', '木')] }));
  assert.equal(app.dialog().scrollTop, 300);
});

test('見せたあとにさらに変わっていたら、注意として知らせ、新しい内容を出す', () => {
  const app = boot();
  app.check(answer({ count: 1, tables: [table('units', 'x')] }));
  app.open();
  app.button('このままでよい').click();
  const call = app.reply(RESOLVE, oneDay({ changed: true, message: '内容がさらに変わっていました。', daysSig: 'new' }));
  assert.equal(call.args[0].scope, 'units');
  assert.equal(call.args[0].sig, 'x');
  assert.equal(app.toasts.at(-1)[0], 'warning');
  assert.equal(app.STATE.outside.answer.daysSig, 'new');
  assert.match(app.dialog().textContent, /8\/20\(木\)/);
});

test('送れなかったら知らせ、見せていた内容を残して、もう一度押せるようにする', () => {
  const app = boot();
  app.check(oneDay());
  app.open();
  app.button('元に戻す').click();
  app.reply(RESOLVE, { success: false, error: '前の操作がまだ終わっていません。' });
  assert.deepEqual([...app.toasts.at(-1)], ['error', '前の操作がまだ終わっていません。']);
  assert.equal(app.button('元に戻す').disabled, false);
  assert.equal(app.count(CHECK), 1, 'いまの内容を調べ直す');
});

test('選んだことを送る前に頼んであった確かめの答えは、あとから届いても使わない（すんだ日が戻ってこない）', () => {
  const app = boot();
  app.check(oneDay());
  app.open();
  app.run('ocCheckOutside()');
  app.button('このままでよい').click();
  const [older] = app.inflight.splice(0, 1);
  app.reply(RESOLVE, answer({ message: 'このまま使います。' }));
  older.handlers.ok(oneDay());
  assert.equal(app.notice(), '');
  assert.equal(app.STATE.outside.checking, false);
});

test('答えを待つあいだに学級を切り替えたら、前の学級の答えは出さず、いまの学級を調べる', () => {
  const app = boot({ classes: true });
  app.check(threeDays());
  app.open();
  app.button('元に戻す', app.cards()[0]).click();
  app.swal.close();
  app.STATE.multiClass.activeSheet = 'データベース_5の1';
  app.run('afterClassContextChanged()');
  app.wait(1500);
  assert.equal(app.count(CHECK), 0, '送っている途中は待つ');
  app.reply(RESOLVE, oneDay({ message: '元に戻しました。' }));
  assert.equal(app.notice(), '');
  assert.deepEqual([...app.toasts.at(-1)], ['success', '元に戻しました。']);
  assert.equal(app.reply(CHECK, answer()).args[1], 'データベース_5の1');
});

test('「すべて」のときだけ、もう一度たずねてから送る。やめたら送らない', () => {
  for (const confirmed of [false, true]) {
    const app = boot();
    app.check(threeDays());
    app.open();
    app.button('すべて元に戻す').click();
    assert.equal(app.dialog(), null);
    app.swal[confirmed ? 'confirm' : 'close']();
    app.wait(0);
    assert.deepEqual(app.swal.asked.map(item => item.title),
      ['アプリの外で変わった所', '週案をすべて元に戻す', 'アプリの外で変わった所'], '答えたら、元の画面を開き直す');
    assert.equal(app.count(RESOLVE), confirmed ? 1 : 0);
    assert.equal(app.button('すべて元に戻す').disabled, confirmed, '送っているあいだは押せない');
    if (confirmed) assert.deepEqual({ ...app.inflight[0].args[0] }, { scope: 'days', date: '', sig: 'days-3', action: 'undo', monday: MONDAY, sheetName: '' });
  }
});

const settle = () => new Promise(resolve => setImmediate(resolve));

test('待っていた投稿は「いま投稿する」「投稿しない」で送り、すぐに消して、結果を調べ直す', async () => {
  for (const [label, method, result] of [
    ['いま投稿する', 'postHeldScheduleFromWeb', { success: true, posted: true, message: '投稿しました。' }],
    ['投稿しない', 'acknowledgeAutoPostFailureFromWeb', { success: true }]
  ]) {
    const app = boot();
    app.check(answer({ heldPost: { label: '8/24(月)', state: 'ready' } }));
    app.STATE.isSystemSettingsLoaded = true;
    app.open();
    app.button(label).click();
    await settle(); // 書いた週案がすべて入っているかを確かめてから、投稿する
    app.reply(method, result);
    assert.equal(app.notice(), '', label);
    assert.equal(app.STATE.isSystemSettingsLoaded, true, '設定タブを読み直すと、保存していない入力が消える');
    app.reply(CHECK, answer());
    app.wait(200);
    assert.equal(app.swal.isVisible(), false);
    assert.deepEqual(app.toasts.map(item => item[1]), result.message ? [result.message] : [], '自分で終えたのに「もうありません」とは言わない');
  }
});

test('「いま投稿する」を押したら、書いた週案の保存を待つあいだも、「投稿しない」は押せない。保存できなければ、また押せる', async () => {
  const SAVE = 'saveWeeklyPlanDataProtected', POST = 'postHeldScheduleFromWeb';
  const press = async () => {
    const app = boot();
    app.check(answer({ heldPost: { label: '8/24(月)', state: 'ready' } }));
    app.run('toggleEditMode()');
    app.STATE.weekData.days[0].event = '避難訓練';
    app.run('saveWeeklyPlan()');
    app.open();
    app.button('いま投稿する').click();
    await settle();
    app.canPress = () => app.dialog().querySelectorAll('button').map(button => !button.disabled);
    assert.deepEqual([app.count(SAVE), app.count(POST), app.canPress()], [1, 0, [false, false]]);
    assert.match(app.doc.getElementById('ocStatus').textContent, /送っています/);
    assert.equal(app.doc.activeElement, app.swal.popup, '押したボタンが押せなくなって、居場所を失っています');
    return app;
  };
  const app = await press();
  app.weekSaved('r2');
  await app.clock.flow();
  assert.deepEqual([app.count(POST), app.count('acknowledgeAutoPostFailureFromWeb')], [1, 0]);

  const cut = await press();
  cut.fail(SAVE);
  await cut.clock.flow();
  assert.deepEqual([cut.count(POST), cut.canPress()], [0, [true, true]]);
  assert.match(cut.toasts.at(-1)[1], /まだ保存できていない週案があるため、始められませんでした/);
  cut.run('toggleEditMode()');
  assert.equal(cut.STATE.editMode, true, '投稿をやめたのに、編集に入れません');
});

test('投稿できなかった・まだ確かめていない所があったときは、待っている投稿を消さない', async () => {
  for (const result of [{ success: false, message: '通信できません' }, { success: true, held: true, message: '確かめるまで待っています。' }]) {
    const app = boot();
    app.check(answer({ heldPost: { label: '8/24(月)', state: 'ready' } }));
    app.open();
    app.button('いま投稿する').click();
    await settle();
    app.reply('postHeldScheduleFromWeb', result);
    assert.match(app.notice(), /まだ Classroom に投稿していません/);
    assert.equal(app.toasts.at(-1)[0], result.success ? 'warning' : 'error');
    assert.equal(app.toasts.at(-1)[1], result.message);
    assert.equal(app.button('いま投稿する').disabled, false);
  }
});

test('待っている投稿のカードは、いまできることのボタンだけを出す', () => {
  const app = boot();
  const buttons = patch => [...app.html(answer({ heldPost: { label: '8/24(月)', state: 'waiting' }, ...patch }))
    .split('</section>')[0].matchAll(/<button[^>]*>([^<]*)</g)].map(match => match[1]);
  assert.deepEqual(buttons({ heldPost: { label: '8/24(月)', state: 'ready' } }), ['いま投稿する', '投稿しない']);
  assert.deepEqual(buttons({ heldPost: { label: '8/24(月)', state: 'late' } }), ['わかりました']);
  assert.deepEqual(buttons({ heldPost: { label: '8/24(月)', state: 'late' }, count: 1 }), [],
    '確かめると、次の登校日の予定を投稿できるようになることがある。先に「わかりました」を押すと、それが消える');
  assert.deepEqual(buttons({ count: 1 }), [], '先に、変わった所を確かめてもらう');
  assert.deepEqual(buttons({ count: 0 }), ['投稿しない'], '確かめる所を出せないときも、行き止まりにしない');
});

// ---------------------------------------------------------------- 設定タブと、開いたときの知らせ

const HELD = {
  at: '2026-08-20T07:00:00.000Z', held: true, target: '2026/08/21', sheet: 'データベース', acknowledged: false,
  message: 'アプリの外で変わった予定があったので、投稿しませんでした。'
};

/** 設定タブの「自動投稿がどうなったか」の欄を、文字とボタンの名前で返す。 */
function settingsLine(app, autoPost) {
  if (!app.doc.getElementById('sysAutoPostStatus')) {
    app.doc.body.appendChild(Object.assign(app.doc.createElement('div'), { id: 'sysAutoPostStatus' }));
  }
  app.run(`renderAutoPostStatus(${JSON.stringify(autoPost)})`);
  return app.doc.getElementById('sysAutoPostStatus').children.map(child => child.textContent);
}

test('設定タブは、待っている投稿に「確認しました」を出さない（押すと、だまって投稿がとりやめになる）', () => {
  const app = boot();
  const [line, ...buttons] = settingsLine(app, { lastRun: HELD, failure: HELD });
  assert.match(line, /の自動投稿: .*投稿しませんでした。週案の画面の上に出ている「確かめる」を押してください。$/);
  assert.deepEqual(buttons, []);
  assert.deepEqual(settingsLine(app, { lastRun: HELD, failure: { ...HELD, acknowledged: true } }),
    [line.replace(/週案の画面の.*$/, '')], '「投稿しない」を選んだあとは、確かめるように言わない');
  assert.deepEqual(settingsLine(app, { lastRun: null, failure: { at: HELD.at, message: '通信できません' } }).slice(1),
    ['確認しました'], 'できなかった知らせには、いままでどおり出す');
  const classes = boot({ classes: true });
  assert.match(settingsLine(classes, { failure: { ...HELD, sheet: 'データベース_5の1' } })[0],
    /の自動投稿（5の1）: .*学級を切り替えて、週案の画面の上に出ている「確かめる」/);
});

test('変わった所を調べるたびに、設定タブの「自動投稿がどうなったか」もそろう', () => {
  const app = boot();
  settingsLine(app, { lastRun: HELD, failure: HELD });
  app.check(answer({ autoPost: { lastRun: { at: HELD.at, message: '8/21(金) の予定を投稿しました。' }, failure: null } }));
  assert.match(app.doc.getElementById('sysAutoPostStatus').textContent, /^前回の自動投稿: .*予定を投稿しました。$/);
});

test('設定の「確かめるまで投稿しない」は、保存してある値を出し、変えた値を保存する', () => {
  const app = boot();
  const ids = ['sysCourseName', 'sysPostHour', 'sysAutoPostStatus', 'sysAutoPostHold', 'sysGeminiModelName', 'sysGradeSelect',
    'sysGeminiApiKey', 'sysModuleEnabled'];
  app.doc.body.appendChild(Object.assign(app.doc.createElement('div'), { innerHTML: ids.map(id => `<input id="${id}">`).join('') }));
  vm.runInContext(scriptBody('App_Js_10_Settings.html'), app.context);
  app.run('initCalendarDefaults = loadGeminiModels = function () {};');
  const box = app.doc.getElementById('sysAutoPostHold');
  for (const [stored, shown] of [[true, true], [false, false], [undefined, true]]) {
    app.run('STATE.isSystemSettingsLoaded = false; loadSystemSettings();');
    try { app.reply('getAppSettings', { grade: '4', autoPostHold: stored }); } catch (e) { if (e.code === 'ERR_ASSERTION') throw e; /* ほかの欄は、ここでは見ない */ }
    assert.equal(box.checked, shown, String(stored));
  }
  box.checked = false;
  app.run('saveSystemSettings()');
  assert.equal(app.reply('saveAppSettings', { success: false }).args[0].autoPostHold, false);
});

test('開いたときの知らせは、ほかの学級の投稿なら、学級の名前をつけて切り替えるように言う', () => {
  const app = boot({ classes: true });
  const toast = failure => { app.run(`notifyAutoPostFailure({ failure: ${JSON.stringify(failure)} })`); return app.toasts.pop(); };
  assert.equal(toast({ ...HELD, sheet: 'データベース_5の1' })[1],
    '5の1に、まだ Classroom に自動投稿していない予定があります。学級を切り替えて、週案の画面の上に出る「確かめる」を押してください。');
  assert.equal(toast({ ...HELD, sheet: '消えた学級' })[1].slice(0, 6), 'ほかの学級に');
  assert.equal(toast(HELD), undefined, '週案の画面には、すぐあとに同じことの帯が出る');
  app.STATE.view = 'task';
  assert.equal(toast(HELD)[1], 'まだ Classroom に自動投稿していない予定があります。週案の画面の上に出る「確かめる」を押してください。');
  assert.equal(toast({ ...HELD, acknowledged: true }), undefined);
  app.STATE.multiClass = { enabled: false };
  assert.equal(toast({ ...HELD, sheet: 'データベース_5の1' })[1].slice(0, 2), 'まだ', '学級が1つだけのときは、学級の話をしない');
});

// ---------------------------------------------------------------- ほかの画面とのつながり

test('画面には、このファイルと見た目のファイルが読みこまれ、帯が読み上げられる形で入っている', () => {
  const app = read('App.html');
  assert.match(app, /include\('App_Js_19_OutsideChanges'\)/);
  assert.match(app, /include\('App_Css_06_OutsideChanges'\)/);
  assert.match(NOTICE, /role="status" hidden/);
  assert.match(NOTICE, /onclick="openOutsideChanges\(\)">確かめる</);
  assert.match(app, /<input type="checkbox" id="sysAutoPostHold" checked>/);
  assert.match(read('App_Js_19_OutsideChanges.html'), /cancelButtonText: '閉じる'/);
});

test('手で投稿するときのことわりに、まだ確かめていない日があることを添える', () => {
  const app = boot();
  assert.equal(app.run('ocPostCaution_()'), '');
  app.STATE.outside.answer = answer({ count: 1, tables: [table('units', 'x')] });
  assert.equal(app.run('ocPostCaution_()'), '', '投稿に出ない単元マスタだけなら、言わない');
  app.STATE.outside.answer = oneDay({ totalDays: 2 });
  assert.equal(app.run('ocPostCaution_()'), 'アプリの外で変わったまま、まだ確かめていない予定が 2日ぶんあります。');
  const tools = read('App_Js_13_SystemTools.html');
  assert.equal(tools.match(/ocPostCaution_\(\)/g).length, 3, '投稿の2つの入り口（予定だけ・今日の様子つき）のどちらにも出すこと');
  assert.equal(tools.match(/onDone: ocCheckOutside/g).length, tools.match(/method: 'postScheduleToClassroomFromWeb'/g).length,
    '投稿したら、「まだ投稿していません」の知らせを消すこと');
});

test('学習活動に改行があっても、単元マスタの行を編集したときに1行につながらない', () => {
  const app = bootClient({ extraFiles: ['App_Js_12_UnitMaster.html'] });
  app.run(`__body = { innerHTML: '' }; __count = {};
    document.getElementById = function (id) { return id === 'umTableBody' ? __body : id === 'umRowCount' ? __count : { value: '' }; };
    STATE.umAllRows = [{ rowIndex: 2, subject: '国語', unitName: 'ごんぎつね', totalHours: 8, hourNum: 1, activity: '\\n全文を読む\\n</textarea><img src=x>' }];
    STATE.umEditingRowIndex = 2; renderUnitMasterTable();`);
  const html = app.run('__body.innerHTML');
  // <textarea> は、はじめの改行を1つ落とすので、1つ余分に入れておく
  assert.match(html, /<textarea class="um-input" id="umEditActivity" rows="2">\n\n全文を読む\n&lt;\/textarea&gt;&lt;img src=x&gt;<\/textarea>/);
});
