// 「振り返り」の画面（App_Js_04_Reflection.html）は、押したらすぐに開く。
//
// 手元にある週の日は、読みに行かずに開く。そのあいだに、ほかの画面で書きかえられていたら、
// 上書きせずに知らせる（knownTexts。サーバーの側は 09_Reflection.gs の saveDailyReflection）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, setWeek, makeDays, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';
import { callFunction } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL, PLAN } from './helpers/outside-changes.mjs';

const MONDAY = '2026/08/17';
const STATUS = 'getTodayReflectionStatus';
const CONTEXT = 'getReflectionContext';
const SAVE = 'saveDailyReflection';
const pendingDay = (date, patch = {}) => ({ date, dayLabel: '月', event: '', subjects: '国語・算数', status: '', ...patch });
const statusOf = pending => ({ success: true, today: '2026/08/19', hasLessons: true, status: '', pendingCount: pending.length, pending });

/** 17日の週を出したところ。水曜（19日）に、振り返りが書いてある。 */
function boot() {
  const doc = createDocument('<span id="reflectionBadge"></span>');
  const app = bootClient({
    document: doc, extraFiles: ['App_Js_04_Reflection.html'],
    serverMethods: [STATUS, CONTEXT, SAVE, 'deferReflection', 'getDeferredBootstrapV2']
  });
  app.run(scriptBody('App_Js_04_Reflection.html')); // 足場が止めている refreshReflectionBadge を、本物に戻す
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.doc = doc;
  setWeek(app, MONDAY, makeDays().map((day, i) => ({
    ...day, reflection: i === 2 ? '前に書いた文' : '', reflectionStatus: i === 2 ? '完了' : ''
  })));
  app.inflight.length = 0;
  app.count = name => app.inflight.filter(call => call.name === name).length;
  app.take = name => {
    const index = app.inflight.findIndex(call => call.name === name);
    assert.ok(index >= 0, `${name} が呼ばれていません（${app.inflight.map(call => call.name)}）`);
    return app.inflight.splice(index, 1)[0];
  };
  app.html = () => app.swal.asked.at(-1).html;
  app.badge = () => doc.getElementById('reflectionBadge').textContent;
  app.toastText = () => app.toasts.map(([, text]) => text).join('／');
  return app;
}
const settle = async () => { for (let i = 0; i < 6; i++) await null; };

// ===== 1日ぶんの振り返り =====

test('学級の答えが届く前に開いた振り返りも、保存したら画面に写す（書いたのに「未記入」のまま残さない）', () => {
  const app = boot();
  app.STATE.multiClass.activeSheet = ''; // 起動の通信が切れて、前からの道で始まったとき
  app.run('openReflectionWizard("2026/08/18", {});');
  app.STATE.multiClass.activeSheet = 'データベース';
  app.run('saveReflectionAndFollowUp("2026/08/18", "予定どおり", "完了", "", [""]);');
  app.take(SAVE).handlers.ok({ success: true });
  const day = app.STATE.weekData.days[1];
  assert.deepEqual([day.reflection, day.reflectionStatus], ['予定どおり', '完了']);
});

test('手元にある週の日は、答えを待たずに開く。書いてある日は直す画面、まだの日は質問の画面', () => {
  const app = boot();
  app.run('openReflectionWizard("2026/08/19", {});');
  assert.match(app.html(), /id="reflPreview"[^]*前に書いた文<\/textarea>/);
  assert.match(app.html(), /1校時 \[教科水一\]/, '予定も出る');
  app.run('Swal.close(); openReflectionWizard("2026/08/18", {});');
  assert.match(app.html(), /Q1\. 予定との変更点/);
  assert.equal(app.swal.asked.length, 2);

  const auto = boot(); // 放課後に自動で開いたときは、控えたばかりなので、確かめにも行かない
  auto.run('openReflectionWizard("2026/08/18", { auto: true });');
  assert.deepEqual([auto.count(CONTEXT), auto.swal.asked.length], [0, 1]);
});

test('控えたあとに、ほかの端末で書いた文があれば、何も打っていないうちは、その文で開き直す', () => {
  const now = reflection => ({ success: true, date: '2026/08/18', dayLabel: '火', event: '', periods: [], hasLessons: true, status: '完了', reflection });
  const open = answer => {
    const app = boot();
    app.run('openReflectionWizard("2026/08/18", {});');
    app.clock.advance(0);
    answer(app, app.take(CONTEXT));
    return app;
  };
  const other = open((app, call) => call.handlers.ok(now('iPadで書いた文')));
  assert.equal(other.swal.asked.length, 2);
  assert.match(other.html(), /iPadで書いた文<\/textarea>/);
  assert.match(other.toastText(), /ほかの画面で書いた振り返りを読み込みました/);

  // 変わっていない・読めない・もう打ちはじめた・もう閉じた・次の質問へ進んだときは、そのまま
  const stays = {
    '同じ': (app, call) => call.handlers.ok(now('')),
    '読めない': (app, call) => call.handlers.fail(new Error('通信が切れました')),
    '打ちはじめた': (app, call) => {
      app.doc.getElementById('reflAnswer').value = '5校時を変えた';
      call.handlers.ok(now('iPadで書いた文'));
      assert.equal(app.doc.getElementById('reflAnswer').value, '5校時を変えた');
    },
    '閉じた': (app, call) => { app.swal.close(); app.clock.advance(1000); call.handlers.ok(now('iPadで書いた文')); }
  };
  for (const [name, answer] of Object.entries(stays)) {
    const app = open(answer);
    assert.deepEqual([app.swal.asked.length, app.toasts.length], [1, 0], name);
  }
});

test('日曜日の欄の週まとめは、日々の振り返りを直す画面には出さない', () => {
  const app = boot();
  app.run(`(function () {
    var sunday = STATE.weekData.days[6];
    sunday.reflection = '運動会だった。\\n\\n【週まとめ】\\n今週の概況';
    p2CacheWeek(STATE.weekData);
    openReflectionWizard('2026/08/23', {});
  })()`);
  assert.match(app.html(), /運動会だった。<\/textarea>/);
  assert.doesNotMatch(app.html(), /今週の概況/);
});

test('授業の無い日は、控えたあとで授業が入っていないかをきいてから伝える', () => {
  const app = boot();
  const day = { success: true, date: '2026/08/21', dayLabel: '金', event: '', periods: [], reflection: '', status: '' };
  const open = () => app.run('openReflectionWizard("2026/08/21", {});');
  app.run('STATE.weekData.days[4].periods.forEach(function (p) { p.subject = ""; }); p2CacheWeek(STATE.weekData);');
  open();
  app.take(CONTEXT).handlers.ok({ ...day, hasLessons: false });
  app.clock.advance(1000);
  assert.equal(app.swal.isVisible(), false);
  assert.match(app.toastText(), /授業データがない/);

  open(); // ほかの端末で、授業を書いていた
  app.take(CONTEXT).handlers.ok({ ...day, hasLessons: true });
  assert.match(app.html(), /Q1\. 予定との変更点/);
});

test('手元に無い週の日は、すぐに画面を出して待つ。読めなければ、閉じて伝える', () => {
  const app = boot();
  const open = () => app.run('openReflectionWizard("2026/06/03", {});');
  open();
  assert.match(app.html(), /spinner/);
  app.take(CONTEXT).handlers.ok({ success: true, date: '2026/06/03', dayLabel: '水', hasLessons: true, periods: [], event: '', reflection: '6月の文', status: '完了' });
  assert.match(app.html(), /6月の文<\/textarea>/);

  app.run('Swal.close();');
  for (const lose of [call => call.handlers.fail(new Error('通信が切れました')), call => call.handlers.ok({ success: false, error: '行が見つかりません' })]) {
    app.toasts.length = 0;
    open();
    lose(app.take(CONTEXT));
    app.clock.advance(1000);
    assert.equal(app.swal.isVisible(), false);
    assert.match(app.toastText(), /取得に失敗: (通信が切れました|行が見つかりません)/);
  }

  open();
  app.run('Swal.close();'); // 待つあいだに閉じた
  const asked = app.swal.asked.length;
  app.take(CONTEXT).handlers.ok({ success: true, hasLessons: true, periods: [], date: '2026/06/03', reflection: '' });
  assert.equal(app.swal.asked.length, asked);
});

test('開いたときの文を添えて保存する。ほかの画面で書きかえられていたら、両方の文を見せ、もう一度押したら保存する', async () => {
  const app = boot();
  app.run('openReflectionWizard("2026/08/19", {});');
  await settle();
  app.swal.confirm('直した文');
  await settle();
  const first = app.take(SAVE);
  assert.deepEqual(JSON.parse(JSON.stringify(first.args)), ['2026/08/19', '直した文', '完了', '', ['前に書いた文']]);

  first.handlers.ok({ success: false, error: 'ほかの画面で、書きかえられています。', current: 'iPadで書いた文' });
  app.clock.advance(1000);
  await settle();
  assert.match(app.html(), /ほかの画面で、書きかえられています。[^]*いま保存されている文[^]*iPadで書いた文[^]*直した文<\/textarea>/);
  app.swal.confirm('両方をまとめた文');
  await settle();
  const second = app.take(SAVE);
  assert.deepEqual(JSON.parse(JSON.stringify(second.args)),
    ['2026/08/19', '両方をまとめた文', '完了', '', ['前に書いた文', '直した文', 'iPadで書いた文']]);
});

// ===== 一覧（「振り返り」のボタン） =====

test('「振り返り」を押すと、読んである一覧ですぐに開く。変わっていれば、開いたまま新しくなる', () => {
  const app = boot();
  app.run(`takeReflectionStatus_(${JSON.stringify(statusOf([pendingDay('2026/08/18'), pendingDay('2026/06/03')]))}); openReflectionHub();`);
  app.clock.advance(0);
  const list = () => app.doc.getElementById('reflHubPending').textContent;
  assert.match(list(), /2件[^]*08\/18[^]*06\/03/);
  assert.deepEqual([app.badge(), app.count(STATUS), app.swal.asked.length], ['2', 1, 1]);

  app.take(STATUS).handlers.ok(statusOf([pendingDay('2026/06/03', { status: '保留' })]));
  assert.match(list(), /1件[^]*06\/03[^]*保留/);
  assert.deepEqual([app.badge(), app.swal.asked.length], ['1', 1], '開き直さない');

  app.doc.querySelector('.refl-hub-item').press('Enter'); // キーボードでも選べる
  assert.equal(app.take(CONTEXT).args[0], '2026/06/03');
});

test('一覧をまだ読んでいなければ、すぐに画面を出して待つ。読めなければ伝える', () => {
  const app = boot();
  app.run('openReflectionHub();');
  assert.match(app.html(), /spinner[^]*role="status">読み込んでいます/);
  app.take(STATUS).handlers.ok(statusOf([]));
  assert.match(app.html(), /未完了の振り返りはありません/);

  const cut = boot();
  cut.run('openReflectionHub();');
  cut.take(STATUS).handlers.fail(new Error('通信が切れました'));
  cut.clock.advance(1000);
  assert.deepEqual([cut.swal.isVisible(), /一覧の取得に失敗: 通信が切れました/.test(cut.toastText())], [false, true]);
});

test('書き終えた日は、その場で一覧から消える。「あとで書く」にした日は、保留になる', () => {
  const app = boot();
  app.run(`takeReflectionStatus_(${JSON.stringify(statusOf([pendingDay('2026/08/18'), pendingDay('2026/08/17')]))});`);
  app.run('saveReflectionAndFollowUp("2026/08/18", "書いた", "完了", "", [""]);');
  app.take(SAVE).handlers.ok({ success: true, status: '完了' });
  app.run('deferReflectionRemote("2026/08/17", "");');
  app.take('deferReflection').handlers.ok({ success: true });
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(STATE.pendingReflections)')).map(day => [day.date, day.status]), [['2026/08/17', '保留']]);
});

test('保存した振り返りは、出ている週にも、控えてある週にも写す。もう一度開くと、書いた文が出る', () => {
  const app = boot();
  setWeek(app, '2026/08/24', makeDays({ firstDay: 24 })); // 前の週（17日）も、控えてある
  app.inflight.length = 0;
  app.renders.length = 0;
  for (const date of ['2026/08/18', '2026/08/25']) {
    app.run(`saveReflectionAndFollowUp("${date}", "${date}に書いた", "完了", "", [""]);`);
    app.take(SAVE).handlers.ok({ success: true, status: '完了' });
    app.run(`openReflectionWizard("${date}", {});`);
    assert.match(app.html(), new RegExp(`${date}に書いた</textarea>`));
    assert.equal(app.run(`p2KeptDay_("${date}").reflectionStatus`), '完了');
  }
  assert.deepEqual([app.renders.length, app.renders[0][1].reflectionStatus], [1, '完了'], '描き直すのは、出ている週だけ');
});

test('学級を切り替えたら、前の学級の分は使わない', () => {
  const classes = [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }];
  const use = (app, activeSheet) => { app.STATE.multiClass = { enabled: true, activeSheet, classes }; };
  const app = boot();
  app.run(`takeReflectionStatus_(${JSON.stringify(statusOf([pendingDay('2026/08/18')]))}); afterClassContextChanged();`);
  assert.equal(app.STATE.pendingReflections, null);

  // 一覧を待つあいだに切り替わったら、いまの学級の分を頼み直す（「未完了はありません」と、まちがって出さない）
  const late = boot();
  use(late, 'データベース');
  late.run('openReflectionHub();');
  use(late, '2組');
  late.take(STATUS).handlers.ok(statusOf([pendingDay('2026/08/18')]));
  assert.deepEqual([late.STATE.pendingReflections, /spinner/.test(late.html())], [null, true]);
  late.take(STATUS).handlers.ok(statusOf([pendingDay('2026/06/03')]));
  assert.match(late.html(), /1件[^]*06\/03/);

  // 起動のとちゅうで切り替わった・「あとで書く」の返事を待つあいだに切り替わった
  const start = boot();
  use(start, '2組');
  start.run('STATE.performance.deferredLoaded = false; p2LoadDeferredBootstrap();');
  use(start, 'データベース');
  start.take('getDeferredBootstrapV2').handlers.ok({ success: true, reflection: statusOf([pendingDay('2026/08/18')]) });
  assert.equal(start.STATE.pendingReflections, null);
  use(start, 'データベース');
  start.run('deferReflectionRemote("2026/08/18", "データベース");');
  use(start, '2組');
  start.take('deferReflection').handlers.ok({ success: true });
  assert.notEqual(start.STATE.weekData.days[1].reflectionStatus, '保留');
});

// ===== サーバー =====

test('まだの日の一覧は、起動の答え・ボタンの数と同じもの。昔の画面が使う呼び出しも残す', () => {
  const w = outsideWorld();
  const status = w.ok(STATUS);
  assert.equal(status.pendingCount, status.pending.length);
  assert.ok(status.pending.length > 0);
  assert.deepEqual(w.ok('getPendingReflections').list, status.pending);
  const dates = status.pending.map(day => day.date);
  assert.deepEqual(dates, [...dates].sort().reverse(), '新しい日が上');
  assert.deepEqual(w.ok('getDeferredBootstrapV2').reflection.pending, status.pending);
});

test('知らない文が入っていたら、上書きせずに、その文を返す。知っている文・同じ文・空なら書く', () => {
  const w = outsideWorld();
  const DATE = '2026/12/24';
  const inSheet = () => w.ok(CONTEXT, DATE).reflection;
  const save = (text, known) => callFunction(w.world, EMAIL, SAVE, [DATE, text, '完了', PLAN, known]).value;

  assert.equal(save('はじめの文', ['']).success, true, '空の欄には書ける');
  const refused = save('古い画面からの文', ['']);
  assert.deepEqual([refused.success, refused.current, inSheet()], [false, 'はじめの文', 'はじめの文']);
  assert.match(refused.error, /ほかの画面で/);
  assert.equal(save('はじめの文', ['']).success, true, '返事が来なかった保存を、もう一度送った');
  assert.equal(save('直した文', ['', 'はじめの文']).success, true);
  assert.equal(inSheet(), '直した文');
  assert.equal(save('昔の画面からの文', undefined).success, true, '昔の画面は、知っている文を送ってこない');
});

test('日曜日の週まとめは、日々の振り返りとは別に見る。週まとめが変わっただけなら、書ける', () => {
  const w = outsideWorld();
  const SUNDAY = '2026/12/27';
  w.put(SUNDAY, '1校時', '学活');
  w.ok(SAVE, SUNDAY, '運動会だった。', '完了');
  w.ok('saveWeeklySummary', '2026/12/21', '今週の概況');
  assert.equal(callFunction(w.world, EMAIL, SAVE, [SUNDAY, '運動会は晴れた。', '完了', PLAN, ['運動会だった。']]).value.success, true);
  const cell = w.ok('getWeeklyPlanDataV2', '2026/12/21').days[6].reflection;
  assert.equal(cell, '運動会は晴れた。\n\n【週まとめ】\n今週の概況');
});
