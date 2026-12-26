import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bootClient, makeDays } from './helpers/webapp-sandbox.mjs';
import { createWorld, createTeacher, callFunction, serialFromYmd } from './helpers/gas-runtime.mjs';

// 「保存しようとしている内容が、どの週のものか」を取り違えないことの検査。
//
// 実際に起きた不具合:
//   編集モードのまま次の週へ移動すると、
//     保存失敗: 2026/08/31 の週に含まれない日付が送られました（2026/08/24 〜 2026/08/30）
//   と出て保存できず、画面は移動元の週のまま固まる。再読み込みするまで直らない。
//
// 原因は STATE.mondayStr を2つの意味に使っていたこと。
//   (1) これから表示したい週（週移動が真っ先に書き換える）
//   (2) いま画面に出ているデータの週（保存が送り先として使う）
// 週移動が (1) のために書き換えた値を、保存が (2) だと思って使っていた。
//
// 画面に出ているデータの週は STATE.weekData.mondayDateStr（サーバ応答に入っている）。
// 保存はこちらを送ること。

/** 指定した週を表示している状態を作る。 */
function showWeek(sandbox, mondayStr, days) {
  sandbox.run(`
    STATE.mondayStr = ${JSON.stringify(mondayStr)};
    STATE.weekData = {
      success: true,
      mondayDateStr: ${JSON.stringify(mondayStr)},
      days: ${JSON.stringify(days)},
      revision: 'rev-1',
      weekNum: 20
    };
    STATE.editBaseline = null;
  `);
}

/** 編集モードに入り、未保存の変更を1つ作る（変更が無ければ自動保存は走らない）。 */
function enterEditWithChange(sandbox) {
  sandbox.run(`
    STATE.editMode = true;
    STATE.editBaseline = JSON.parse(JSON.stringify(STATE.weekData.days));
    STATE.weekData.days[0].event = '変更しました';
  `);
}

const WEEK_AUG24 = makeDays({ month: 8, firstDay: 24 });

const savesOf = app => app.inflight.filter(c => c.name === 'saveWeeklyPlanDataProtected');
const loadsOf = app => app.inflight.filter(c => c.name === 'getWeeklyPlanDataV2').map(c => c.args[0]);

test('編集中に週を移動しても、保存先は画面に出ていた週になる', () => {
  const app = bootClient();
  showWeek(app, '2026/08/24', WEEK_AUG24);
  enterEditWithChange(app);
  app.run('navigateWeek(1);');

  const saves = savesOf(app);
  assert.equal(saves.length, 1, '移動の前の自動保存が走っていません');
  assert.equal(saves[0].args[0], '2026/08/24',
    '移動先の週を送ると、サーバーで「その週に含まれない日付」として弾かれます');
  const sentDates = saves[0].args[1].map(d => d.date);
  assert.ok(sentDates.every(d => d >= '2026/08/24' && d <= '2026/08/30'),
    `送った日付が別の週のものです: ${sentDates.join(', ')}`);
  assert.deepEqual(loadsOf(app), ['2026/08/31'], '移動先の週を読みに行っていません');
});

test('日付ジャンプでも、保存先は画面に出ていた週になる', () => {
  const app = bootClient();
  showWeek(app, '2026/08/24', WEEK_AUG24);
  enterEditWithChange(app);
  app.run('jumpToDate("2026-09-09");');
  assert.deepEqual(savesOf(app).map(c => c.args[0]), ['2026/08/24']);
  assert.deepEqual(loadsOf(app), ['2026/09/07']);
});

test('「保存する」も、画面に出ている週へ送る', () => {
  const app = bootClient();
  showWeek(app, '2026/08/24', WEEK_AUG24);
  enterEditWithChange(app);
  // 週移動の途中でずれた状態（表示は 8/24 のまま、移動先だけ進んでいる）を作る
  app.run('STATE.mondayStr = "2026/08/31"; saveWeeklyPlan();');
  assert.deepEqual(savesOf(app).map(c => c.args[0]), ['2026/08/24'],
    '画面に出ているデータと違う週へ保存しようとしています');
});

// 移動が途中で止まったとき、STATE.mondayStr だけが移動先を指したまま残ると、
// 次の操作がとなりの週に効く。教科名の誤りで移動が止まったあと「キャンセル」し、
// 週まとめを開いて保存すると、となりの週のまとめを上書きしていた。
test('教科名の誤りで移動が止まったら、次の操作の対象は画面に出ている週のまま', () => {
  const app = bootClient();
  showWeek(app, '2026/08/24', WEEK_AUG24);
  enterEditWithChange(app);
  app.run('STATE.weekData.days[0].periods[0].subject = "国語 図工"; navigateWeek(1);');
  assert.equal(savesOf(app).length, 0, '誤りがあるのに保存を送っています');
  assert.equal(app.STATE.weekData.mondayDateStr, '2026/08/24', '画面の週は変わらない');
  assert.equal(app.STATE.mondayStr, '2026/08/24', 'STATE.mondayStr だけが移動先を指しています');
  assert.deepEqual(loadsOf(app), [], '止まったのに移動先を読みに行っています');

  // もう一度押せば、となりの週へ1つだけ進む
  app.run('cancelEdit(); navigateWeek(1);');
  assert.deepEqual(loadsOf(app), ['2026/08/31']);
});

test('編集したまま続けて押しても、押した数だけ進む。保存は、書いた週の1つだけ', () => {
  const app = bootClient();
  showWeek(app, '2026/08/24', WEEK_AUG24);
  enterEditWithChange(app);
  app.run('navigateWeek(1); navigateWeek(1); navigateWeek(1);');
  assert.equal(app.STATE.mondayStr, '2026/09/14');
  assert.equal(loadsOf(app).at(-1), '2026/09/14');
  assert.deepEqual(savesOf(app).map(c => c.args[0]), ['2026/08/24']);
});

test('まとめて書きかえる処理が終わるまでに週を移っていたら、移った先の週を読み直す', () => {
  const app = bootClient();
  showWeek(app, '2026/08/24', WEEK_AUG24);
  app.run('navigateWeek(1);');
  app.run('p2InvalidateWeekCache(true);'); // 一括自動入力の答えが、先に届く
  assert.deepEqual(loadsOf(app), ['2026/08/31', '2026/08/31'], '移動を取り消して、前の週を読んでいます');
  app.inflight[0].handlers.ok({ success: true, mondayDateStr: '2026/08/31', days: makeDays({ month: 8, firstDay: 31 }), revision: '書きかえる前' });
  assert.equal(app.STATE.weekLoading, true, '書きかえる前に読んだ中身を出しています');
  app.inflight[1].handlers.ok({ success: true, mondayDateStr: '2026/08/31', days: makeDays({ month: 8, firstDay: 31 }), revision: '書きかえたあと' });
  assert.equal(app.STATE.weekData.revision, '書きかえたあと');
});

test('週の番号で移ろうとして止まったら、見出しは「検索中...」のままにしない', () => {
  const app = bootClient({ serverMethods: ['getWeekByNumberV2'] });
  const nodes = {};
  const getElementById = app.context.document.getElementById;
  app.context.document.getElementById = id => (nodes[id] = nodes[id] || getElementById(id));
  showWeek(app, '2026/08/24', WEEK_AUG24);
  enterEditWithChange(app);
  app.run('updateWeekHeader = realUpdateWeekHeader; STATE.weekData.days[0].periods[0].subject = "国語 算数"; jumpToWeek(21);');
  assert.equal(nodes.weekLabel.textContent, '検索中...');
  app.inflight.pop().handlers.ok({ success: true, sheetName: '', skipped: [], weeks: [
    { success: true, mondayDateStr: '2026/08/31', days: makeDays({ month: 8, firstDay: 31 }), weekNum: 21, revision: 'r1' }] });

  assert.equal(app.STATE.mondayStr, '2026/08/24');
  assert.equal(nodes.weekLabel.textContent, '2026年 第20週');
});

test('週まとめは、画面に出ている週のものとして保存する', async () => {
  const app = bootClient({
    extraFiles: ['App_Js_04_Reflection.html'],
    serverMethods: ['saveWeeklySummary', 'generateWeeklySummary']
  });
  showWeek(app, '2026/08/24', WEEK_AUG24);
  // 「移動先はとなりの週・画面は元の週」という食いちがいがどこかで残っても、となりへは書かない
  app.run('STATE.weekData.weekSummary = "8/24の週のまとめ"; STATE.mondayStr = "2026/08/31";');

  // 「振り返りと週報」を開き、「週まとめを表示・編集する」を押して、そのまま保存する
  const dialogs = [];
  let press = null;
  app.context.Swal.fire = opts => {
    dialogs.push(opts);
    return Promise.resolve(dialogs.length === 1 ? {} : { isConfirmed: true, value: '直したまとめ' });
  };
  app.context.Swal.getHtmlContainer = () => ({
    addEventListener() {},
    querySelector: selector => ({
      addEventListener: (type, fn) => { if (selector === '#reflHubSummaryBtn') press = fn; }
    })
  });
  app.run('updateReflectionBadge = function () {}; renderReflectionHub([]);');
  dialogs[0].didOpen();
  press();
  await new Promise(resolve => setImmediate(resolve));

  assert.match(dialogs[1].html, /8\/24の週のまとめ/);
  assert.match(dialogs[1].html, /2026\/08\/24 の週/, '見出しの週が、中身の週とちがっています');
  const saves = app.inflight.filter(c => c.name === 'saveWeeklySummary');
  assert.equal(saves.length, 1);
  assert.deepEqual([...saves[0].args], ['2026/08/24', '直したまとめ', '']);
  saves[0].handlers.ok({ success: true });
  assert.equal(app.STATE.weekData.weekSummary, '直したまとめ', '手元の週データに写っていません');

  // 保存を待つあいだに別の週へ移っていたら、その週のまとめとしては写さない
  showWeek(app, '2026/08/31', makeDays({ month: 8, firstDay: 31 }));
  app.run('STATE.weekData.weekSummary = "8/31の週のまとめ"; applyWeekSummaryLocally_("2026/08/24", "おそく届いた", "");');
  assert.equal(app.STATE.weekData.weekSummary, '8/31の週のまとめ');
});

test('書き直した週まとめは、週を行き来しても前の文に戻らない', () => {
  // 週の控え（5分）に前の文が残っていると、戻ったときに前の文が出て、保存すると元に戻っていた。
  const app = bootClient({ extraFiles: ['App_Js_04_Reflection.html'] });
  app.run(`p2ApplyWeekData(${JSON.stringify({
    success: true, mondayDateStr: '2026/08/24', days: WEEK_AUG24, revision: 'r1', weekNum: 20, weekSummary: '前の文'
  })}); STATE.mondayStr = '2026/08/24';`);
  app.run('applyWeekSummaryLocally_("2026/08/24", "書き直した文", "");');
  assert.equal(app.STATE.weekData.weekSummary, '書き直した文');

  app.run('navigateWeek(1);');
  app.inflight.pop().handlers.ok({ success: true, mondayDateStr: '2026/08/31', days: makeDays({ month: 8, firstDay: 31 }), revision: 'r1' });
  app.run('navigateWeek(-1);');
  assert.equal(app.STATE.weekData.mondayDateStr, '2026/08/24');
  assert.equal(app.STATE.weekData.weekSummary, '書き直した文');
});

test('AIの週まとめを待つあいだに学級を切り替えたら、いまの学級には出さない', async () => {
  // 学級1で頼んだまとめが学級2の画面に開き、保存すると学級2のまとめを上書きしていた。
  const app = bootClient({
    extraFiles: ['App_Js_04_Reflection.html'],
    serverMethods: ['saveWeeklySummary', 'generateWeeklySummary']
  });
  const classes = [{ sheetName: 'データベース', name: '1組', grade: 3 }, { sheetName: 'データベース_2組', name: '2組', grade: 3 }];
  const useClass = activeSheet => app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet, classes })};`);
  const dialogs = [];
  app.context.Swal.fire = opts => { dialogs.push(opts); return Promise.resolve({ isConfirmed: true, value: '1組のまとめ' }); };

  useClass('データベース');
  showWeek(app, '2026/08/24', WEEK_AUG24);
  app.run('regenerateWeeklySummary("2026/08/24", false, expectedClassSheetName());');
  useClass('データベース_2組');
  showWeek(app, '2026/08/24', WEEK_AUG24);
  app.run('STATE.weekData.weekSummary = "2組のまとめ";');
  app.inflight.pop().handlers.ok({ success: true, summary: '1組のまとめ' });
  assert.equal(dialogs.length, 0);
  assert.equal(app.STATE.weekData.weekSummary, '2組のまとめ');
  assert.match(app.toasts[app.toasts.length - 1][1], /元の学級で、もう一度/);

  // 切り替えていなければ、いままでどおり開き、どの学級のつもりかを添えて保存する
  useClass('データベース');
  app.run('regenerateWeeklySummary("2026/08/24", false, expectedClassSheetName());');
  app.inflight.pop().handlers.ok({ success: true, summary: '1組のまとめ' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dialogs.length, 1);
  assert.deepEqual([...app.inflight.pop().args], ['2026/08/24', '1組のまとめ', 'データベース']);
});

test('週まとめの保存も、サーバーで学級を照らし合わせる', () => {
  const world = createWorld({ now: new Date('2026-08-25T09:00:00+09:00') });
  const teacher = createTeacher(world, 'teacher@example.com');
  const call = (name, args = []) => callFunction(world, 'teacher@example.com', name, args);
  call('setMultiClassEnabledFromWeb', [true]);
  const second = call('addClassFromWeb', ['2組', 3]).value.classes[1].sheetName;
  const sundays = () => ['データベース', second].map(name => {
    const { grid } = teacher.sheet(name);
    const sunday = grid.find(row => row[grid[0].indexOf('日付')] === serialFromYmd(2026, 8, 30));
    return String(sunday[grid[0].indexOf('振り返り')] || '');
  });
  assert.equal(call('switchActiveClassFromWeb', [second]).value.success, true);

  const refused = call('saveWeeklySummary', ['2026/08/24', '1組のまとめ', 'データベース']).value;
  assert.equal(refused.success, false);
  assert.match(refused.error, /元の学級へ戻してから/);
  assert.deepEqual(sundays(), ['', '']);

  assert.equal(call('saveWeeklySummary', ['2026/08/24', '2組のまとめ', second]).value.success, true);
  assert.deepEqual(sundays(), ['', '【週まとめ】\n2組のまとめ']);
  // 複数学級を使わない先生（学級名を送らない）は、いままでどおり
  assert.equal(call('saveWeeklySummary', ['2026/08/24', '直した', '']).value.success, true);
  assert.deepEqual(sundays(), ['', '【週まとめ】\n直した']);
});

test('週の取り違えを防ぐ拠り所が、サーバ応答に入っている', () => {
  // STATE.weekData.mondayDateStr はサーバの応答に由来する。
  // ここが返らなくなると、保存の送り先の拠り所が無くなる。
  const source = fs.readFileSync(new URL('../12_Performance.gs', import.meta.url), 'utf8');
  assert.match(source, /mondayDateStr,/,
    'getWeeklyPlanDataV2 が mondayDateStr を返さなくなっています');
});
