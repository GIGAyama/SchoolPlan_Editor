import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, makeDays, setWeek, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

// 編集モードで打った文字が、先生の知らないうちに消えないことの検査。
//
// 打った文字は、「保存する」を押すまで画面の入力欄にしかない。次のときに、だまって消えていた
// （押したあとのことは、tests/background-save.test.mjs で見る）:
//   - 時間割の転記や年間一括転記のあと、週を読み直したとき
//   - 編集中にもう一度「編集」を押したとき・欄の外で E や Esc を押したとき
//   - 単元自動入力の答えを待つあいだに打ったとき（ほかの週へ移っていると、その週に答えが入った）
//   - 土曜・日曜の列をかくしたとき（保存しても入らない）
//   - 学級の切り替えを待つあいだに打ったとき・切り替えの答えだけが届かなかったとき
//   - 振り返りや週まとめの保存に失敗したとき・書いている途中に、ほかのダイアログが出たとき

const MONDAY = '2026/08/17';
const NEXT = '2026/08/24';
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const calls = (app, name) => app.inflight.filter(call => call.name === name);
const last = (app, name) => calls(app, name).at(-1);
const toastText = app => app.toasts.map(toast => toast[1]).join('\n');

/** 週を1つ表示した画面。dialogs に出たダイアログがたまり、answer が先生の答えになる。 */
function open(options = {}) {
  const app = bootClient({ protectedOverrides: true, ...options });
  app.dialogs = [];
  app.answer = { isConfirmed: true };
  app.context.Swal.fire = opts => { app.dialogs.push(opts); return Promise.resolve(app.answer); };
  setWeek(app, MONDAY, makeDays());
  return app;
}
/** 編集モードに入り、行事を打つ（sandbox では、入力欄の代わりに days をそのまま書きかえる）。 */
function type(app, text = '打ったばかりの行事') {
  app.run('if (!STATE.editMode) toggleEditMode();');
  app.STATE.weekData.days[0].event = text;
}
const save = (app, answer) => {
  const call = last(app, 'saveWeeklyPlanDataProtected');
  call.handlers.ok(answer || { success: true, updatedCount: 1, message: '1日分を保存しました', days: JSON.parse(JSON.stringify(call.args[1])), revision: 'r2' });
  app.clock.advance(10);
};

// ===== 時間割の転記・年間一括転記 =====

function openForTransfer() {
  const app = open({
    extraFiles: ['App_Js_10_Settings.html'],
    serverMethods: ['applyTimetableToWeek', 'processBulkTransferWithExclusion', 'batchAutoFillFromWeek']
  });
  app.run('confirmTimetableBeforeTransfer = function (title, html) { __confirm = html; return Promise.resolve({}); };');
  return app;
}

test('時間割の転記は、打ってある内容を先に保存する。保存できなければ、転記もしない', async () => {
  const app = openForTransfer();
  type(app);
  app.run('applyTimetableToCurrentWeek();');
  await settle();
  assert.match(app.run('__confirm'), /先に保存します/);
  assert.equal(last(app, 'saveWeeklyPlanDataProtected').args[1][0].event, '打ったばかりの行事');
  assert.equal(calls(app, 'applyTimetableToWeek').length, 0, '保存が済む前に転記しています');
  save(app);
  await settle();
  assert.deepEqual([...last(app, 'applyTimetableToWeek').args], [MONDAY, '']);

  const elsewhere = makeDays();
  elsewhere[0].event = 'ほかの端末で書いた行事';
  for (const answer of [{ success: false, error: 'だめでした' }, { success: false, conflict: true, current: { days: elsewhere, revision: 'r9' } }]) {
    const failed = openForTransfer();
    failed.answer = {}; // どちらを残すかは、「あとで決める」
    type(failed);
    failed.run('applyTimetableToCurrentWeek();');
    await settle();
    save(failed, answer);
    await settle();
    assert.equal(calls(failed, 'applyTimetableToWeek').length, 0);
    assert.match(toastText(failed), /まだ保存できていない週案があるため、始められませんでした/);
    assert.equal(failed.STATE.weekData.days[0].event, '打ったばかりの行事');
  }

  const untouched = openForTransfer(); // 何も打っていなければ、保存の話はしない
  untouched.run('toggleEditMode(); applyTimetableToCurrentWeek();');
  await settle();
  assert.doesNotMatch(untouched.run('__confirm'), /先に保存します/);
  assert.equal(calls(untouched, 'saveWeeklyPlanDataProtected').length, 0);
  assert.equal(calls(untouched, 'applyTimetableToWeek').length, 1);
  assert.equal(untouched.STATE.editMode, false, '入力欄が出たままだと、転記のあいだに打った文字が消えます');
});

test('転記を待つあいだは編集に入れず、終わっても、失敗しても、週を読み直して元にもどる', async () => {
  const answers = {
    '終わった': call => call.handlers.ok({ success: true, message: '転記しました' }),
    'サーバーで失敗した': call => call.handlers.ok({ success: false, error: 'だめでした' }),
    '答えが届かなかった': call => call.handlers.fail(new Error('つながりません'))
  };
  for (const [name, reply] of Object.entries(answers)) {
    const app = openForTransfer();
    app.run('applyTimetableToCurrentWeek();');
    await settle();
    app.run('toggleEditMode();');
    assert.equal(app.STATE.editMode, false, '待つあいだに打つと、読み直しで消える');
    assert.match(toastText(app), /読み込んでいます/);

    reply(last(app, 'applyTimetableToWeek'));
    const reload = last(app, 'getWeeklyPlanDataV2');
    assert.ok(reload, `${name}: 読み直していません`);
    reload.handlers.ok({ success: true, mondayDateStr: MONDAY, days: makeDays({ tag: '転記後の' }), revision: 'r2' });
    app.run('toggleEditMode();');
    assert.equal(app.STATE.editMode, true, `${name}: 編集に入れないままです`);
    assert.match(app.STATE.weekData.days[0].periods[0].subject, /^転記後の/);
  }
});

test('年間一括転記・一括自動入力を待つあいだに打った文字は残し、編集を終えたときに新しい内容を読む', async () => {
  const operations = [
    ['processBulkTransferWithExclusion', 'runBulkTransfer();', '一括転記が完了しました'],
    ['batchAutoFillFromWeek', 'runBatchAutoFill();', { success: true, message: '入力しました', warnings: [] }]
  ];
  for (const [name, start, answer] of operations) {
    const app = openForTransfer();
    app.context.document.getElementById = id => ({ value: '', textContent: '', style: {}, id, setAttribute() {} });
    app.run(start);
    await settle();
    type(app);
    last(app, name).handlers.ok(answer);
    assert.equal(app.STATE.editMode, true, `${name}: 打っている途中で、編集が終わっています`);
    assert.equal(app.STATE.weekData.days[0].event, '打ったばかりの行事');
    assert.equal(calls(app, 'getWeeklyPlanDataV2').length, 0);
    assert.match(toastText(app), /編集中の内容を残すため/);

    app.run('cancelEdit();');
    assert.equal(calls(app, 'getWeeklyPlanDataV2').length, 1, `${name}: やめたあとも、書きかわる前の内容のままです`);

    const looking = openForTransfer(); // 打っていなければ、すぐに読み直す
    looking.context.document.getElementById = app.context.document.getElementById;
    looking.run(start);
    await settle();
    last(looking, name).handlers.ok(answer);
    assert.equal(calls(looking, 'getWeeklyPlanDataV2').length, 1, name);
  }
});

// ===== 編集をやめる =====

test('編集中に「編集」や E・Esc を押したとき、打った文字があれば、たしかめてからやめる', async () => {
  for (const press of ['toggleEditMode();', 'askThenCancelEdit();']) {
    const app = open();
    type(app);
    app.answer = { isConfirmed: false };
    app.run(press);
    await settle();
    assert.equal(app.dialogs.length, 1);
    assert.match(app.dialogs[0].title, /編集をやめますか/);
    assert.equal(app.dialogs[0].focusCancel, true, 'Enter を続けて押しただけで消えます');
    assert.equal(app.STATE.editMode, true);
    assert.equal(app.STATE.weekData.days[0].event, '打ったばかりの行事');

    app.answer = { isConfirmed: true };
    app.run(press);
    await settle();
    assert.equal(app.STATE.editMode, false);
    assert.equal(app.STATE.weekData.days[0].event, '');

    app.run('toggleEditMode();'); // 何も打っていなければ、聞かずにやめる
    app.run(press);
    assert.equal(app.STATE.editMode, false);
    assert.equal(app.dialogs.length, 2);
  }
});

test('キーボードの E と Esc は、打った文字をだまって捨てない', async () => {
  const listeners = [];
  const app = bootClient({ protectedOverrides: true, document: undefined });
  // 押したキーを受けとる部分を、本物のまま動かす
  app.context.document.addEventListener = (kind, fn) => { if (kind === 'keydown') listeners.push(fn); };
  app.run(scriptBody('App_Js_02_Plan.html').match(/\n    document\.addEventListener\('keydown', function handleGlobalKeydown\(e\) \{[\s\S]*?\n    \}\);/)[0]);
  assert.equal(listeners.length, 1);
  app.STATE.view = 'plan';
  app.context.document.getElementById = () => null; // セル操作のメニューは開いていない
  const press = (key, extra = {}) => listeners[0]({ key, target: { tagName: 'BODY', closest: () => null }, preventDefault() {}, ...extra });
  const asked = [];
  app.context.Swal.fire = opts => { asked.push(opts.title); return Promise.resolve({ isConfirmed: false }); };
  setWeek(app, MONDAY, makeDays());
  type(app);
  press('e');
  press('Escape');
  await settle();
  assert.deepEqual(asked, ['編集をやめますか？', '編集をやめますか？']);
  assert.equal(app.STATE.editMode, true);
  assert.equal(app.STATE.weekData.days[0].event, '打ったばかりの行事');

  // メニューを閉じる Esc で、編集まで終わらせない（右クリックのメニュー・「入力支援」のメニュー）
  app.run('hideContextMenu = function () { return true; };');
  press('Escape');
  assert.equal(asked.length, 2);
  app.run('hideContextMenu = function () { return false; };');
  app.run(scriptBody('App_Js_01_Core.html').match(/\n    document\.addEventListener\('keydown', function \(e\) \{\s+\/\/ メニューを閉じる[\s\S]*?\n    \}\);/)[0]);
  for (const opened of [true, false]) {
    app.run(`closeToolbarDropdowns = function () { return ${opened}; };`);
    let isStopped = false;
    listeners[1]({ key: 'Escape', stopImmediatePropagation() { isStopped = true; } });
    assert.equal(isStopped, opened);
  }

  // 日本語の変換をやめる Esc では、入力欄から出ない
  let blurred = 0;
  const field = { tagName: 'INPUT', blur() { blurred++; }, closest: () => null };
  press('Escape', { target: field, isComposing: true });
  assert.equal(blurred, 0);
  press('Escape', { target: field, isComposing: false });
  assert.equal(blurred, 1);
  assert.equal(asked.length, 2);
});

test('「編集」のボタンは、編集しているあいだは見えない', () => {
  const app = open();
  const nodes = {};
  const node = id => (nodes[id] = nodes[id] || { classes: new Set(['d-flex']), style: {}, classList: {
    add: name => nodes[id].classes.add(name), remove: name => nodes[id].classes.delete(name) } });
  app.context.document.getElementById = node;
  app.context.document.querySelector = node;
  app.run(scriptBody('App_Js_02_Plan.html').match(/function updateEditUI\(\) \{[\s\S]*?\n    \}/)[0] + '; focusWeekGrid = function () {};');
  // d-flex は display: flex !important なので、style.display = 'none' では消えない
  app.run('STATE.editMode = true; updateEditUI();');
  assert.equal(nodes.editToggleBtn.classes.has('d-none'), true);
  app.run('STATE.editMode = false; updateEditUI();');
  assert.equal(nodes.editToggleBtn.classes.has('d-none'), false);
});

// ===== 単元自動入力 =====

async function askAutoFill() {
  const app = open({ serverMethods: ['calculateAutoFillForWebApp'] });
  app.STATE.multiClass.activeSheet = 'データベース';
  type(app, '頼む前に打った行事');
  app.run('runAutoFillRequest({});');
  await settle();
  const call = last(app, 'calculateAutoFillForWebApp');
  const days = JSON.parse(JSON.stringify(call.args[1]));
  days.forEach(day => day.periods.forEach((period, p) => { period.unit = `答え${p}`; period.content = `内容${p}`; }));
  app.reply = () => call.handlers.ok({ success: true, days, warnings: [] });
  return app;
}

test('単元自動入力を待つあいだに打った文字は残り、直したコマには答えを入れない', async () => {
  const app = await askAutoFill();
  const days = app.STATE.weekData.days;
  days[2].homework = '待つあいだに打った宿題';
  days[1].periods[0].unit = '自分で書いた単元';
  days[1].periods[1].content = '自分で書いた内容';
  days[1].periods[2].subject = '音楽';
  app.reply();
  const now = app.STATE.weekData.days;
  assert.equal(now[0].event, '頼む前に打った行事');
  assert.equal(now[2].homework, '待つあいだに打った宿題');
  assert.deepEqual([now[1].periods[0].unit, now[1].periods[0].content], ['自分で書いた単元', '']);
  assert.deepEqual([now[1].periods[1].unit, now[1].periods[1].content], ['単元11', '自分で書いた内容']);
  assert.deepEqual([now[1].periods[2].subject, now[1].periods[2].unit], ['音楽', '単元12']);
  assert.deepEqual([now[1].periods[3].unit, now[1].periods[3].content], ['答え3', '内容3']);
  assert.equal(app.run('hasUnsavedChanges()'), true);
});

test('単元自動入力の答えは、頼んだときの週・学級・編集中の画面にだけ入れる', async () => {
  const moves = {
    '編集をやめた': app => app.run('cancelEdit();'),
    '別の週へ移った': app => { app.run('cancelEdit();'); setWeek(app, NEXT, makeDays({ firstDay: 24 })); app.run('toggleEditMode();'); },
    '別の学級へ移った': app => { app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet: '2組', classes: [{ sheetName: 'データベース' }, { sheetName: '2組' }] })};`); },
    '週を読み込んでいる': app => { app.run('STATE.weekLoading = true;'); }
  };
  for (const [name, move] of Object.entries(moves)) {
    const app = await askAutoFill();
    move(app);
    const before = JSON.stringify(app.STATE.weekData.days);
    app.reply();
    assert.equal(JSON.stringify(app.STATE.weekData.days), before, name);
    assert.match(toastText(app), /結果は入れませんでした/, name);
  }
});

test('単元自動入力の答えは、ダイアログを閉じてから入れる（先に入れると、選んだものの行き場が無くなる）', async () => {
  const app = await askAutoFill();
  let isOpen = true;
  app.context.Swal.isVisible = () => isOpen;
  const before = JSON.stringify(app.STATE.weekData.days);
  app.reply();
  app.clock.advance(5000);
  assert.equal(JSON.stringify(app.STATE.weekData.days), before);
  app.STATE.weekData.days[1].periods[1].content = '[資料](https://example.com)'; // ダイアログで入れたリンク
  isOpen = false;
  app.clock.advance(1000);
  const [first, second] = app.STATE.weekData.days[1].periods;
  assert.deepEqual([first.content, second.content], ['内容0', '[資料](https://example.com)']);
});

test('ダイアログを開いているあいだに表が描き直されたら、入れたことにしない', async () => {
  const gone = { isConnected: false, value: '', style: {}, focus() {} };
  const app = open();
  app.context.__field = gone;
  app.run('refreshTaskViews = function () {};');
  app.STATE.allTaskData = [{ id: 't1', content: 'プリント', status: '未着手' }];
  app.run('applySelectedTasksToTextarea(__field, STATE.allTaskData);');
  assert.equal(calls(app, 'updateTaskStatusFromWebApp').length, 0, '週案に入っていないタスクを「進行中」にしています');
  app.answer = { isConfirmed: true, value: { url: 'https://example.com', text: '' } };
  app.run('openLinkInsertDialog(__field);');
  await settle();
  assert.equal(gone.value, '');
  assert.deepEqual(app.toasts.map(toast => toast[1]), Array(2).fill('週案の表示が変わったため、入れられませんでした。もう一度お試しください。'));

  gone.isConnected = true;
  app.run('applySelectedTasksToTextarea(__field, STATE.allTaskData);');
  assert.equal(gone.value, '☐プリント');
  assert.equal(calls(app, 'updateTaskStatusFromWebApp').length, 1);
});

// ===== 土曜・日曜の列 =====

test('打ったあとに土曜・日曜の列をかくしても、保存する内容に残る', () => {
  const app = open();
  const inputs = new Map();
  const FIELDS = ['event', 'homework', 'items'];
  app.context.document.querySelector = selector => inputs.get(selector) || null;
  // 描き直すと、見えている曜日の入力欄だけができる
  app.context.__draw = days => {
    inputs.clear();
    if (!app.STATE.editMode) return;
    days.forEach((day, d) => {
      if (!app.run(`isDayVisible(${d})`)) return;
      FIELDS.forEach(field => inputs.set(`[data-field="${field}"][data-day="${d}"]`, { tagName: 'INPUT', value: day[field] }));
    });
  };
  app.run('collectCurrentEditData = realCollectCurrentEditData; renderWeekGrid = function (days) { __draw(days); }; STATE.showSat = true; STATE.showSun = true; toggleEditMode();');
  inputs.get('[data-field="homework"][data-day="5"]').value = '土曜参観の用意';
  inputs.get('[data-field="event"][data-day="6"]').value = '運動会';
  inputs.get('[data-field="event"][data-day="0"]').value = '避難訓練';
  app.run('toggleWeekendDay("sat"); toggleWeekendDay("sun");');
  assert.equal(inputs.has('[data-field="homework"][data-day="5"]'), false);
  assert.equal(app.run('hasUnsavedChanges()'), true);
  const days = app.run('collectCurrentEditData()');
  assert.deepEqual([days[5].homework, days[6].event, days[0].event], ['土曜参観の用意', '運動会', '避難訓練']);
  app.run('toggleWeekendDay("sat");');
  assert.equal(inputs.get('[data-field="homework"][data-day="5"]').value, '土曜参観の用意', '出し直した列に、打った文字がありません');
  app.run('cancelEdit();');
  assert.equal(app.STATE.weekData.days[5].homework, '');

  app.run('toggleEditMode();');
  inputs.get('[data-field="homework"][data-day="5"]').value = '土曜参観の用意';
  app.run('toggleWeekendDay("sat"); saveWeeklyPlan();');
  assert.equal(last(app, 'saveWeeklyPlanDataProtected').args[1][5].homework, '土曜参観の用意');
  assert.equal(app.STATE.weekData.days[5].homework, '土曜参観の用意');
});

// ===== 学級の切り替え =====

test('学級の切り替えを待つあいだは編集に入れず、切り替わらなければ、元の週で編集できる', async () => {
  const actions = {
    '切り替え': { name: 'switchActiveClassFromWeb', start: app => app.run('switchMultiClass("2組");') },
    '複数学級モード': { name: 'setMultiClassEnabledFromWeb', start: app => app.run('toggleMultiClassMode({ checked: true });') },
    '学級の削除': {
      name: 'deleteClassProtectedFromWeb',
      start: app => app.run(`STATE.multiClass = { enabled: true, activeSheet: '2組', classes: [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }] };
        deleteMultiClass('2組');`)
    }
  };
  for (const [label, { name, start }] of Object.entries(actions)) {
    for (const reply of [call => call.handlers.ok({ success: false, error: 'だめでした' }), call => call.handlers.fail(new Error('つながりません'))]) {
      const app = open({ serverMethods: ['setMultiClassEnabledFromWeb', 'deleteClassProtectedFromWeb'] });
      start(app);
      await settle();
      assert.equal(calls(app, name).length, 1, label);
      app.run('toggleEditMode();');
      assert.equal(app.STATE.editMode, false, `${label}: 待つあいだに打つと、行き場が無くなります`);
      reply(last(app, name));
      const asked = last(app, 'getMultiClassSettings'); // 通信が切れたときだけ、いまの学級を聞き直す
      if (asked) asked.handlers.ok({ success: true, enabled: app.STATE.multiClass.enabled, activeSheet: app.STATE.multiClass.activeSheet, classes: [] });
      app.run('toggleEditMode();');
      assert.equal(app.STATE.editMode, true, `${label}: 失敗したあと、編集に入れないままです`);
      assert.equal(app.STATE.weekData.mondayDateStr, MONDAY);
    }
  }

  // 切り替えを頼む前から読んでいた、前の学級の週が届いても、編集に入れるようにはしない
  const app = open();
  app.run('p2ForgetWeeks_(); doLoadWeeklyPlan();');
  const older = last(app, 'getWeeklyPlanDataV2');
  app.run('switchMultiClass("2組");');
  older.handlers.ok({ success: true, mondayDateStr: MONDAY, days: makeDays(), revision: 'r1' });
  app.run('toggleEditMode();');
  assert.equal(app.STATE.editMode, false);
});

/** 学級の切り替えを、続けて times 回頼んだところ。 */
function askClassChange(times = 1) {
  const app = open();
  for (let i = 0; i < times; i++) app.run('switchMultiClass("2組");');
  app.changes = calls(app, 'switchActiveClassFromWeb');
  app.weeksAsked = () => calls(app, 'getWeeklyPlanDataV2').map(call => call.args[0]);
  app.canEdit = () => {
    app.run('toggleEditMode();');
    const isEditing = app.STATE.editMode;
    if (isEditing) app.run('cancelEdit();');
    return isEditing;
  };
  return app;
}
const CHANGED = { success: true, enabled: true, activeSheet: '2組', classes: [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }] };

test('学級の切り替えを待つあいだに週を移ったら、答えが届いてから、移った先の週を出す', () => {
  const replies = {
    '切り替わった': call => call.handlers.ok(CHANGED),
    '切り替えられなかった': call => call.handlers.ok({ success: false, error: 'だめでした' }),
    'つながらなかった': (call, app) => { call.handlers.fail(new Error('切れました')); last(app, 'getMultiClassSettings').handlers.fail(new Error('切れました')); }
  };
  for (const [label, reply] of Object.entries(replies)) {
    const app = askClassChange();
    app.run('navigateWeek(1);');
    assert.deepEqual(app.weeksAsked(), [], 'まだ前の学級の週を出すと、そこに打った文字が、切り替わったときに消えます');
    assert.equal(app.canEdit(), false);

    reply(app.changes[0], app);
    assert.deepEqual(app.weeksAsked(), [NEXT], label);
    last(app, 'getWeeklyPlanDataV2').handlers.ok({ success: true, mondayDateStr: NEXT, days: makeDays({ firstDay: 24 }), revision: 'r1' });
    assert.equal(app.canEdit(), true, label);
  }
});

test('学級の切り替えを続けて頼んだときは、全部の答えが届くまで、編集に入れない', () => {
  const failure = { success: false, error: 'だめでした' };
  for (const [first, second] of [[CHANGED, CHANGED], [CHANGED, failure], [failure, CHANGED]]) {
    const app = askClassChange(2);
    app.changes[0].handlers.ok(first);
    assert.deepEqual(app.weeksAsked(), []);
    assert.equal(app.canEdit(), false);
    app.changes[1].handlers.ok(second);
    assert.deepEqual(app.weeksAsked(), [MONDAY]);
  }
});

test('学級の切り替えの答えが来ないままなら、待つのをやめて知らせ、おくれて届いた答えは使わない', () => {
  const app = askClassChange();
  app.clock.advance(3 * 60 * 1000);
  assert.match(toastText(app), /確かめられませんでした。アプリを開き直してください/);
  type(app);
  app.changes[0].handlers.ok(CHANGED);
  assert.equal(app.STATE.weekData.days[0].event, '打ったばかりの行事');
  assert.equal(app.STATE.editMode, true);
});

test('学級の切り替えの答えだけが届かなかったら、聞き直して、いまの学級に合わせる', async () => {
  // 前の学級のまま打つと、保存は「学級がちがう」と断られ、切り替えメニューからも戻れない
  const app = askClassChange();
  useClass(app, 'データベース');
  app.changes[0].handlers.fail(new Error('切れました'));
  assert.equal(app.canEdit(), false, 'どの学級か分からないうちに編集に入れます');
  last(app, 'getMultiClassSettings').handlers.ok(CHANGED);
  assert.equal(app.STATE.multiClass.activeSheet, '2組');
  assert.deepEqual(app.weeksAsked(), [MONDAY]);
  assert.match(toastText(app), /「2組」に切り替えました/);

  const mode = open({ serverMethods: ['setMultiClassEnabledFromWeb'] }); // 学級のシートは同じでも、モードが変わっている
  mode.run('STATE.multiClass = { enabled: false, activeSheet: "データベース", classes: [] }; __box = { checked: true }; toggleMultiClassMode(__box);');
  await settle();
  last(mode, 'setMultiClassEnabledFromWeb').handlers.fail(new Error('切れました'));
  last(mode, 'getMultiClassSettings').handlers.ok({ ...CHANGED, activeSheet: 'データベース' });
  assert.equal(mode.STATE.multiClass.enabled, true);
  assert.equal(mode.run('__box.checked'), true);

  const kept = askClassChange(); // 変わっていなければ、元の週で続ける
  useClass(kept, 'データベース');
  kept.changes[0].handlers.fail(new Error('切れました'));
  last(kept, 'getMultiClassSettings').handlers.ok({ ...CHANGED, activeSheet: 'データベース' });
  assert.match(toastText(kept), /切り替えられませんでした。通信エラー: 切れました/);
  assert.deepEqual(kept.weeksAsked(), []);
  assert.equal(kept.canEdit(), true);
});

test('編集しているあいだにシートが書きかわっていたら、保存するものが無くても、画面を離れるときに読み直す', () => {
  const app = openForTransfer();
  app.run('runBulkTransfer();');
  return settle().then(() => {
    type(app);
    last(app, 'processBulkTransferWithExclusion').handlers.ok('転記しました');
    assert.equal(calls(app, 'getWeeklyPlanDataV2').length, 0);
    app.STATE.weekData.days[0].event = ''; // 打った文字を、自分で消した
    app.run('autoSaveAndThen(function () { __left = true; });');
    assert.equal(app.run('__left'), true);
    assert.equal(calls(app, 'getWeeklyPlanDataV2').length, 1, '転記する前の時間割が、画面に残ります');
  });
});

test('まとめて書きかえる操作の答えだけが届かなかったときも、週を読み直す（前の内容が画面に残る）', async () => {
  const operations = {
    applyTimetableToWeek: 'applyTimetableToCurrentWeek();',
    processBulkTransferWithExclusion: 'runBulkTransfer();',
    batchAutoFillFromWeek: 'runBatchAutoFill();',
    shiftSubjectLessons: 'runShiftLessons({ subject: "国語" });',
    applyExtractedEventsFromWeb: `PDF_PREVIEW.type = 'event';
      PDF_PREVIEW.groups = [{ items: [{ checked: true, date: '2026-08-18', content: '始業式', type: 'event' }] }]; applyPdfPreview();`,
    generateAnnualCalendar: `_callServerAsync = function (name) {
        if (name !== 'generateAnnualCalendar') return Promise.resolve({ success: true });
        return new Promise(function (ok, fail) { google.script.run.withSuccessHandler(ok).withFailureHandler(fail).generateAnnualCalendar(); });
      };
      buildCalendarConfirmHtml = function () { return ''; };
      var byId_ = document.getElementById;
      document.getElementById = function (id) { var el = byId_(id); el.value = '2026'; return el; };
      confirmGenerateCalendar();`,
    clearDatabaseDataProtectedFromWeb: 'clearDatabaseWeb();',
    restoreWeekSnapshotFromWeb: `var call_ = p3CallServer, fire_ = Swal.fire;
      Swal.fire = function (dialog) { // 待つためのダイアログは、閉じられるまで答えない
        return /spinner/.test(dialog.html || '') ? new Promise(function () {}) : fire_(dialog);
      };
      p3CallServer = function (name, id) { return name === 'previewWeekSnapshotFromWeb' ? Promise.resolve({ success: true }) : call_(name, id); };
      p3RestoreWeekUI('s1');`
  };
  for (const [name, start] of Object.entries(operations)) {
    const app = open({
      extraFiles: ['App_Js_07_PdfImport.html', 'App_Js_10_Settings.html', 'App_Js_15_DataProtection_Core.html'],
      serverMethods: Object.keys(operations)
    });
    app.run('confirmTimetableBeforeTransfer = function () { return Promise.resolve({}); }; p3SetBusy = function () {};');
    app.run(start);
    await settle();
    assert.equal(calls(app, name).length, 1, name);
    assert.equal(calls(app, 'getWeeklyPlanDataV2').length, 0, name);
    last(app, name).handlers.fail(new Error('切れました'));
    await settle();
    assert.equal(calls(app, 'getWeeklyPlanDataV2').length, 1, name);
  }
});

test('年間カレンダーのようすを調べているあいだに打った文字は、保存してから作り直す', async () => {
  const app = open({ extraFiles: ['App_Js_10_Settings.html'] });
  app.run(`__asked = [];
    _callServerAsync = function (name) { __asked.push(name); return new Promise(function (ok) { __answer = ok; }); };
    buildCalendarConfirmHtml = function () { return ''; };
    var byId_ = document.getElementById;
    document.getElementById = function (id) { var el = byId_(id); el.value = '2026'; return el; };
    confirmGenerateCalendar();`);
  await settle();
  type(app);
  app.run('__answer({ success: true });');
  await settle();
  assert.deepEqual([...app.run('__asked')], ['previewAnnualCalendarFromWeb'], '保存が済む前に作り直しています');
  assert.equal(last(app, 'saveWeeklyPlanDataProtected').args[1][0].event, '打ったばかりの行事');
  save(app);
  await settle();
  assert.deepEqual([...app.run('__asked')], ['previewAnnualCalendarFromWeb', 'generateAnnualCalendar']);
});

// ===== 印刷 =====

test('編集中に印刷すると、打ったばかりの文字も紙に出る', () => {
  const app = open({ extraFiles: ['App_Js_03_Print.html'] });
  let paper = '';
  const doc = { open() { paper = ''; }, write(html) { paper += html; }, close() {} };
  app.context.document.getElementById = () => ({ style: {}, contentWindow: { document: doc }, appendChild() {}, parentNode: null });
  app.run('toggleEditMode(); collectCurrentEditData = function () { var days = JSON.parse(JSON.stringify(STATE.weekData.days)); days[0].event = "打ったばかりの行事"; return days; };');
  try { app.run('printWeeklyPlanExec({ layout: "compact", event: true, fontSize: 10 });'); } catch (e) { /* 紙に書いたあとの測定は、ここでは動かさない */ }
  assert.match(paper, /打ったばかりの行事/);
});

// ===== 振り返り・週まとめ =====

const CLASSES = [{ sheetName: 'データベース', name: '1組' }, { sheetName: '2組', name: '2組' }];
const useClass = (app, activeSheet) => app.run(`STATE.multiClass = ${JSON.stringify({ enabled: true, activeSheet, classes: CLASSES })};`);

/** 振り返り（19日）か、週まとめを保存しているところ。 */
const REFLECTION_SAVES = {
  saveDailyReflection: 'saveReflectionAndFollowUp("2026/08/19", "打った文", "完了", expectedClassSheetName(), [""]);',
  saveWeeklySummary: 'saveWeekSummaryText_("2026/08/17", "打った文", expectedClassSheetName());'
};
function openReflectionSave(method) {
  const app = open({ extraFiles: ['App_Js_04_Reflection.html'], serverMethods: Object.keys(REFLECTION_SAVES).concat('generateWeeklySummary') });
  useClass(app, 'データベース');
  app.run(REFLECTION_SAVES[method]);
  return app;
}

test('振り返りと週まとめは、保存できなければ、打った文をもう一度出し、同じ学級へ保存し直せる', async () => {
  const failures = [call => call.handlers.ok({ success: false, error: 'だめでした' }), call => call.handlers.fail(new Error('切れました'))];
  for (const method of Object.keys(REFLECTION_SAVES)) {
    for (const fail of failures) {
      const app = openReflectionSave(method);
      app.answer = { isConfirmed: true, value: '直した文' };
      fail(last(app, method));
      assert.equal(app.dialogs.length, 1, method);
      assert.match(app.dialogs[0].html, /(だめでした|切れました)[^]*打った文</);
      useClass(app, '2組'); // ダイアログを出しているあいだに学級が変わっても、書いたときの学級へ
      await settle();
      assert.equal(calls(app, method).length, 2, method);
      const again = [...last(app, method).args];
      assert.ok(again.includes('直した文'));
      assert.ok(again.includes('データベース'));
    }
  }
});

test('保存できなかった文を直しているあいだに、別のダイアログに置きかわったら、それが閉じてから、直した文でもう一度出す', async () => {
  const app = openReflectionSave('saveWeeklySummary');
  const doc = createDocument('<div id="view-plan"></div>');
  const swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.context.document = doc;
  last(app, 'saveWeeklySummary').handlers.ok({ success: false, error: 'だめでした' });
  app.clock.advance(0);
  const box = doc.getElementById('unsavedText');
  box.value = '20分かけて直した文';
  box.send('input');
  app.run('Swal.fire({ title: "ほかの確かめ" });');
  app.clock.advance(5000);
  assert.deepEqual(swal.asked.map(dialog => dialog.title).slice(1), ['ほかの確かめ']);
  swal.close();
  app.clock.advance(2000);
  assert.equal(swal.asked.length, 3);
  assert.match(swal.asked[2].html, /だめでした[^]*20分かけて直した文<\/textarea>/);
});

test('転記の確かめ（時間割を読んでから出す）は、ほかのダイアログに書いているあいだは待つ', async () => {
  const app = open({ extraFiles: ['App_Js_10_Settings.html'], serverMethods: ['getTimetableForEditor', 'applyTimetableToWeek'] });
  let writing = false;
  app.context.Swal.isVisible = () => writing;
  app.run('renderTimetablePreviewHtml = function () { return ""; }; applyTimetableToCurrentWeek();');
  await settle();
  writing = true; // 時間割を読んでいるあいだに、保存できなかった文を出し直した
  const before = app.dialogs.length;
  last(app, 'getTimetableForEditor').handlers.ok({ success: true, data: [] });
  await settle();
  app.clock.advance(3000);
  assert.equal(app.dialogs.length, before);
  writing = false;
  app.clock.advance(1000);
  await settle();
  assert.equal(app.dialogs.length, before + 1);
});

test('編集中に保存した振り返りは、「元に戻す」「やり直す」「キャンセル」をしても、記入ずみのまま', () => {
  const app = openReflectionSave('saveWeeklySummary');
  app.run('toggleEditMode(); pushUndo();');
  type(app);
  app.run(REFLECTION_SAVES.saveDailyReflection);
  last(app, 'saveDailyReflection').handlers.ok({ success: true });
  const look = press => {
    if (press) app.run(press);
    const [monday, , wednesday] = app.STATE.weekData.days;
    return [monday.event, wednesday.reflection, wednesday.reflectionStatus];
  };
  assert.deepEqual(look(), ['打ったばかりの行事', '打った文', '完了']);
  assert.deepEqual(look('undo();'), ['', '打った文', '完了']);
  assert.deepEqual(look('redo();'), ['打ったばかりの行事', '打った文', '完了']);
  assert.deepEqual(look('cancelEdit();'), ['', '打った文', '完了']);
});

test('ほかのダイアログに書いているあいだは、閉じるまで待つ（置きかわると、書いている文が消える）', () => {
  const failed = openReflectionSave('saveDailyReflection');
  const summary = openReflectionSave('saveDailyReflection');
  const answers = [
    [failed, { success: false, error: 'だめでした' }, /保存できませんでした/],
    [summary, { success: true, weekComplete: true, summaryGenerated: true, mondayStr: MONDAY, summary: 'AIのまとめ' }, /週の報告が完成/]
  ];
  for (const [app, answer, title] of answers) {
    let writing = true;
    app.context.Swal.isVisible = () => writing;
    app.answer = {};
    last(app, 'saveDailyReflection').handlers.ok(answer);
    app.clock.advance(5000);
    assert.equal(app.dialogs.length, 0);
    writing = false;
    app.clock.advance(1000);
    assert.equal(app.dialogs.length, 1);
    assert.match(app.dialogs[0].title, title);
  }
});

test('あとから届いた知らせは、書いているダイアログが閉じるまで待つ', async () => {
  const elsewhere = makeDays();
  elsewhere[0].event = 'ほかの端末で書いた行事';
  // 頼んでおいて、答えを届ける関数を返す
  const notices = {
    '自動入力の確認事項': app => () => app.run('showAutoFillWarnings(["時数がちがいます"]);'),
    '完了（注意あり）': async app => {
      app.run('runShiftLessons({ subject: "国語" });');
      await settle();
      return () => last(app, 'shiftSubjectLessons').handlers.ok({ success: true, shifted: 3, discarded: 1, message: '1コマ消えました' });
    },
    '同じ所が、ほかの画面でも直されていました': app => {
      type(app);
      app.run('saveWeeklyPlan();');
      return () => save(app, { success: false, conflict: true, current: { days: elsewhere, revision: 'r9' } });
    }
  };
  for (const [title, ask] of Object.entries(notices)) {
    const app = open({ serverMethods: ['shiftSubjectLessons'] });
    app.answer = {};
    let writing = false;
    app.context.Swal.isVisible = () => writing;
    const arrive = await ask(app);
    writing = true;
    arrive();
    app.clock.advance(5000);
    assert.deepEqual(app.dialogs, [], title);
    writing = false;
    app.clock.advance(1000);
    assert.deepEqual(app.dialogs.map(dialog => dialog.title), [title]);
  }
});

test('振り返りは、書きはじめたときの学級へ保存する。切り替えを待つあいだは、書きはじめられない', async () => {
  const wizard = open({ extraFiles: ['App_Js_04_Reflection.html'], serverMethods: ['getReflectionContext', 'saveDailyReflection', 'deferReflection'] });
  useClass(wizard, 'データベース');
  const day = { success: true, date: '2026/06/03', dayLabel: '水', hasLessons: true, periods: [], reflection: '前に書いた文' };

  wizard.answer = new Promise(resolve => { wizard.finish = value => resolve({ isConfirmed: true, value }); });
  wizard.run('openReflectionWizard("2026/06/03", {});');
  assert.deepEqual([...last(wizard, 'getReflectionContext').args], ['2026/06/03', 'データベース']);
  last(wizard, 'getReflectionContext').handlers.ok(day);
  assert.equal(wizard.dialogs.length, 2, '待つあいだの画面と、書く画面');
  useClass(wizard, '2組'); // 書いているあいだに、切り替わった
  wizard.finish('1組で打った文');
  await settle();
  assert.deepEqual([...last(wizard, 'saveDailyReflection').args].slice(0, 4), ['2026/06/03', '1組で打った文', '完了', 'データベース']);

  wizard.run('switchMultiClass("2組"); openReflectionWizard("2026/06/03", {});');
  assert.equal(calls(wizard, 'getReflectionContext').length, 1);
  assert.match(toastText(wizard), /学級を切り替えています。終わってから/);

  const late = open({ extraFiles: ['App_Js_04_Reflection.html'], serverMethods: ['getReflectionContext'] });
  late.answer = new Promise(() => {});
  late.run('openReflectionWizard("2026/06/03", {}); switchMultiClass("2組");');
  last(late, 'getReflectionContext').handlers.ok(day);
  assert.equal(late.dialogs.length, 1, '待つあいだの画面だけ');
});

test('振り返りの保存を待つあいだに学級を切り替えたら、いまの学級の週には写さない', () => {
  const app = openReflectionSave('saveDailyReflection');
  useClass(app, '2組');
  last(app, 'saveDailyReflection').handlers.ok({ success: true, weekComplete: true, summaryGenerated: true, mondayStr: MONDAY, summary: '1組のまとめ' });
  assert.equal(app.STATE.weekData.days[2].reflection, undefined);
  assert.equal(app.dialogs.length, 0);

  const same = openReflectionSave('saveDailyReflection'); // 切り替えていなければ、いままでどおり
  same.answer = {};
  last(same, 'saveDailyReflection').handlers.ok({ success: true, weekComplete: true, summaryGenerated: true, mondayStr: MONDAY, summary: '1組のまとめ' });
  assert.equal(same.STATE.weekData.days[2].reflection, '打った文');
  assert.equal(same.dialogs.length, 1);
});
