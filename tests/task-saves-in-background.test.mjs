// タスク（App_Js_11_Task.html）は、足す・直す・状態を変えるのを、画面に先に出して、裏で保存する。
//
// 保存できるまでは、そのタスクに印をつけて残す。通信が切れても打った文を失わず、「もう一度」で送り直せる。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, setWeek, makeDays, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';
import { outsideWorld, TASKS } from './helpers/outside-changes.mjs';

const LIST = 'getTasksFromWebApp';
const ADD = 'saveTasksFromWebApp';
const EDIT = 'updateTaskFromWebApp';
const STATUS = 'updateTaskStatusFromWebApp';
const TRASH = 'trashTaskFromWebApp';
const OK = { success: true };

const taskOf = patch => ({ id: 'T1', content: '通知表の下書き', resource: '', dueDate: '', source: '', status: '未着手', priority: '中', memo: '', ...patch });
const settle = async () => { for (let i = 0; i < 6; i++) await null; };

/** タスクの画面を開いたところ。サーバーの一覧は、もう届いている。 */
function boot(tasks = [taskOf()]) {
  const doc = createDocument(`
    <input id="quickAddTaskInput"><input id="quickAddTaskDue"><select id="quickAddTaskPriority"><option value="中">中</option></select>
    <div id="taskSummaryBar"></div><div id="taskListContainer"></div><div id="sidebarTaskList"></div>
    <div id="aiTaskPreviewArea"></div>`);
  const app = bootClient({ document: doc, protectedOverrides: true, serverMethods: [LIST, ADD, EDIT, TRASH, 'getDeferredBootstrapV2'] });
  app.run(scriptBody('App_Js_11_Task.html')); // 足場が止めている renderWeeklyTaskPanel を、本物に戻す
  app.run('hasUnsavedTimetableChanges = function () { return false; };');
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  /** 開いているダイアログで、決定を押す。 */
  app.confirm = async value => { await settle(); app.swal.confirm(value); await settle(); };
  setWeek(app, '2026/08/17', makeDays());
  app.inflight.length = 0;
  app.names = () => app.inflight.map(call => call.name);
  app.take = name => {
    const index = app.inflight.findIndex(call => call.name === name);
    assert.ok(index >= 0, `${name} が呼ばれていません（${app.names()}）`);
    return app.inflight.splice(index, 1)[0];
  };
  app.reply = (name, value) => { const call = app.take(name); call.handlers.ok(value); return call; };
  app.cut = name => { const call = app.take(name); call.handlers.fail(new Error('通信できません')); return call; };
  app.list = () => app.STATE.allTaskData.map(task => [task.content, task.status]);
  app.rows = () => doc.querySelectorAll('.task-list-item');
  app.row = text => app.rows().find(row => row.textContent.includes(text));
  app.press = (text, label) => {
    const button = app.row(text).querySelectorAll('button').find(item => item.textContent === label || item.getAttribute('title') === label);
    assert.ok(button, `「${text}」に「${label}」がありません`);
    app.run(button.getAttribute('onclick'));
  };
  app.quickAdd = text => {
    doc.getElementById('quickAddTaskInput').value = text;
    app.run('quickAddTask()');
  };
  app.warnsOnLeave = () => {
    let isAsked = false;
    app.windowListeners.get('beforeunload').forEach(fn => fn({ preventDefault() { isAsked = true; } }));
    return isAsked;
  };
  app.toastText = () => app.toasts.map(([, text]) => text).join('／');
  app.run('loadTasks()');
  app.reply(LIST, { success: true, tasks });
  return app;
}

// ===== 足す =====

test('足したタスクは、答えを待たずに一覧へ出す。保存できるまでは「保存中…」と出し、直すボタンを出さない', () => {
  const app = boot();
  app.quickAdd('学級だよりを印刷');
  assert.deepEqual(app.list(), [['通知表の下書き', '未着手'], ['学級だよりを印刷', '未着手']]);
  assert.match(app.row('学級だよりを印刷').textContent, /保存中…/);
  assert.equal(app.row('学級だよりを印刷').querySelectorAll('.task-edit-btn').length, 0);
  assert.equal(app.row('通知表の下書き').querySelectorAll('.task-edit-btn').length, 1);
  assert.match(app.context.document.getElementById('sidebarTaskList').textContent, /学級だよりを印刷[^]*保存中…/);
  assert.equal(app.warnsOnLeave(), true);

  const [[sent]] = app.reply(ADD, OK).args;
  assert.deepEqual([sent.content, sent.status, sent.source], ['学級だよりを印刷', '未着手', 'クイック追加']);
  assert.match(sent.id, /^tsk_[0-9a-f]{16}$/);
  assert.doesNotMatch(app.row('学級だよりを印刷').textContent, /保存中/);
  assert.equal(app.row('学級だよりを印刷').querySelectorAll('.task-edit-btn').length, 1);
  assert.equal(app.warnsOnLeave(), false);
  assert.match(app.toastText(), /タスクを追加しました/);
});

test('保存できなかったタスクは、打った文を残す。「もう一度」は、同じ番号で送り直す', () => {
  const app = boot([]);
  app.quickAdd('学級だよりを印刷');
  const [[first]] = app.cut(ADD).args;
  assert.match(app.row('学級だよりを印刷').textContent, /保存できていません/);
  assert.match(app.toastText(), /タスクを保存できませんでした。[^]*通信できません/);
  assert.equal(app.warnsOnLeave(), true);

  app.press('学級だよりを印刷', 'もう一度');
  assert.match(app.row('学級だよりを印刷').textContent, /保存中…/);
  const [[second]] = app.reply(ADD, OK).args;
  assert.deepEqual(second, first);
  assert.equal(app.warnsOnLeave(), false);
});

test('答えが来ないままなら、1分で「保存できていません」にする。あとから届いた答えでは、もう動かさない', () => {
  const app = boot([]);
  app.quickAdd('学級だよりを印刷');
  app.clock.advance(61 * 1000);
  assert.match(app.row('学級だよりを印刷').textContent, /保存できていません/);
  app.press('学級だよりを印刷', 'もう一度');
  app.reply(ADD, { success: false, error: '混みあっています' }); // はじめに送った分の答え
  assert.match(app.row('学級だよりを印刷').textContent, /保存中…/);
  app.reply(ADD, OK);
  assert.doesNotMatch(app.row('学級だよりを印刷').textContent, /保存/);
});

test('「取り消す」と、足したタスクは一覧から消え、シートの一覧を読み直す（じつは書けていたなら、出てくる）', () => {
  const app = boot([]);
  app.quickAdd('学級だよりを印刷');
  const [[sent]] = app.cut(ADD).args;
  app.press('学級だよりを印刷', '取り消す');
  assert.deepEqual(app.list(), []);
  app.reply(LIST, { success: true, tasks: [taskOf(sent)] });
  assert.deepEqual(app.list(), [['学級だよりを印刷', '未着手']]);
});

test('PDFから取り出したタスクも、すぐ一覧に出る。保存できなければ、「もう一度」でまとめて送り直せる', () => {
  const app = boot([]);
  app.STATE.aiPreviewTasks = [['しおりの下書き', true], ['名札', false], ['バスの予約', true]]
    .map(([task, checked]) => ({ task, checked, resource: '', dueDate: '2026-08-20', source: '資料', priority: '高' }));
  app.run('confirmAiTaskSave()');
  assert.deepEqual(app.list().map(([content]) => content), ['しおりの下書き', 'バスの予約']);
  assert.equal(app.STATE.aiPreviewTasks.length, 0);
  app.cut(ADD);
  app.press('バスの予約', 'もう一度');
  assert.deepEqual(app.reply(ADD, OK).args[0].map(task => task.content), ['しおりの下書き', 'バスの予約']);
  assert.deepEqual(app.rows().map(row => /保存/.test(row.textContent)), [false, false]);
});

test('サーバーは、同じ番号のタスクを二重に足さない（書けていて、答えだけが届かなかった）', () => {
  const w = outsideWorld();
  const count = () => w.ok(LIST).tasks.length;
  const before = count();
  const sent = [taskOf({ id: 'tsk_0123456789abcdef' }), taskOf({ id: 'tsk_fedcba9876543210', content: 'バスの予約' })];
  w.ok(ADD, sent.slice(0, 1));
  assert.equal(count(), before + 1);
  w.ok(ADD, sent);
  assert.equal(count(), before + 2);
  assert.deepEqual(w.ok(LIST).tasks.slice(-2).map(task => task.content), ['通知表の下書き', 'バスの予約']);
  w.ok(ADD, sent);
  assert.equal(count(), before + 2);
  assert.equal(w.check().tables.filter(table => table.table === 'tasks').length, 0, 'アプリの外で変わった所には数えない');
});

// ===== 直す =====

test('直したタスクが保存できなければ、「取り消す」で前の中身に戻る。「もう一度」は、直した分を送り直す', async () => {
  const app = boot([taskOf({ dueDate: '2026-08-20' })]);
  app.press('通知表の下書き', '編集');
  await app.confirm({ content: '通知表の清書', resource: '', dueDate: '2026-08-21', priority: '高', memo: '' });
  assert.match(app.row('通知表の清書').textContent, /保存中…/);
  const { args } = app.cut(EDIT);
  assert.deepEqual([args[0], args[1].content], ['T1', '通知表の清書']);
  app.press('通知表の清書', 'もう一度');
  assert.deepEqual(app.cut(EDIT).args, args);

  app.press('通知表の清書', '取り消す');
  assert.deepEqual(app.STATE.allTaskData.map(({ content, dueDate, priority }) => [content, dueDate, priority]), [['通知表の下書き', '2026-08-20', '中']]);
  assert.equal(app.row('通知表の下書き').querySelectorAll('.task-edit-btn').length, 1);
  assert.deepEqual(app.names(), [LIST], 'じつは書けていたかもしれないので、読み直す');
});

test('状態を続けて変えたら、1つずつ、最後の状態だけを送る', () => {
  const app = boot();
  const press = () => app.run('cycleTaskStatus("T1")');
  press(); press();
  assert.deepEqual(app.list(), [['通知表の下書き', '完了']]);
  assert.deepEqual(app.names(), [STATUS]);
  assert.deepEqual([...app.reply(STATUS, OK).args], ['T1', '進行中']);
  assert.deepEqual([...app.take(STATUS).args], ['T1', '完了']);
});

test('状態を保存できなければ、シートにある状態へ戻して知らせる', () => {
  const app = boot();
  app.run('cycleTaskStatus("T1")');
  app.run('cycleTaskStatus("T1")');
  app.reply(STATUS, OK);
  app.reply(STATUS, { success: false, error: '混みあっています' });
  assert.deepEqual(app.list(), [['通知表の下書き', '進行中']]);
  assert.match(app.toastText(), /タスクの状態を保存できませんでした。[^]*混みあっています/);
});

test('足しているあいだに変えた状態は、足し終わってから送る', () => {
  const app = boot([]);
  app.quickAdd('学級だよりを印刷');
  const { id } = app.STATE.allTaskData[0];
  app.run(`cycleTaskStatus("${id}")`);
  assert.deepEqual(app.names(), [ADD]);
  assert.equal(app.cut(ADD).args[0][0].status, '未着手');
  app.press('学級だよりを印刷', 'もう一度');
  assert.equal(app.reply(ADD, OK).args[0][0].status, '未着手', 'はじめの分が書けていても、このあと送る状態とくいちがわない');
  assert.deepEqual([...app.reply(STATUS, OK).args], [id, '進行中']);
  assert.deepEqual(app.list(), [['学級だよりを印刷', '進行中']]);
});

// ===== 一覧の読み直し =====

test('一覧を頼んだあとに書いたら、届いた一覧は使わずに読み直す（足したものが消えたり、消したものが戻ったりしない）', async () => {
  const app = boot([taskOf(), taskOf({ id: 'T2', content: 'バスの予約' })]);
  const old = { success: true, tasks: [taskOf(), taskOf({ id: 'T2', content: 'バスの予約' })] };
  app.run('loadTasks()');
  assert.equal(app.rows().length, 2, '読んでいるあいだも、一覧を出しておく');
  app.quickAdd('学級だよりを印刷');
  app.press('バスの予約', '削除');
  await app.confirm();
  app.reply(LIST, old);
  const shown = [['通知表の下書き', '未着手'], ['学級だよりを印刷', '未着手']];
  assert.deepEqual(app.list(), shown);
  app.reply(ADD, OK);
  assert.deepEqual(app.names(), [TRASH], '返事がそろうまで待つ');
  app.reply(TRASH, { success: true, message: '移動しました' });
  assert.deepEqual(app.list(), shown);

  app.run('cycleTaskStatus("T1")'); // 読み直しているあいだに、また書いて、書き終わった
  app.reply(STATUS, OK);
  app.reply(LIST, old);
  assert.deepEqual(app.list()[0], ['通知表の下書き', '進行中']);
  app.reply(LIST, { success: true, tasks: [taskOf({ status: '進行中' })] });
  assert.deepEqual(app.list(), [['通知表の下書き', '進行中']]);
  app.run('cycleTaskStatus("T1")');
  app.reply(STATUS, OK);
  assert.deepEqual(app.names(), [], '読み直したあとは、書くたびには読まない');
});

test('起動のときの一覧が届く前に足したタスクも、消えない', () => {
  const app = boot([]);
  app.STATE.performance.deferredLoaded = false;
  app.run('p2LoadDeferredBootstrap()');
  app.quickAdd('学級だよりを印刷');
  app.reply(ADD, OK);
  app.reply('getDeferredBootstrapV2', { success: true, tasks: { success: true, tasks: [taskOf()] } });
  assert.deepEqual(app.list(), [['学級だよりを印刷', '未着手']]);
  app.reply(LIST, { success: true, tasks: [taskOf(), taskOf({ id: 'T2', content: '学級だよりを印刷' })] });
  assert.equal(app.list().length, 2);
});

test('書いているところへ読み直しを頼んだら、書き終わってから読む（書く前の一覧で、足したものを消さない）', () => {
  const app = boot();
  app.quickAdd('学級だよりを印刷');
  app.run('cycleTaskStatus("T1"); loadTasks(); loadTasks();');
  assert.deepEqual(app.names(), [ADD, STATUS]);
  app.reply(ADD, OK);
  assert.deepEqual(app.names(), [STATUS], '返事がそろうまで待つ');
  app.reply(STATUS, OK);
  assert.deepEqual(app.names(), [LIST]);
  app.reply(LIST, { success: true, tasks: [taskOf({ status: '進行中' }), taskOf({ id: 'T2', content: '学級だよりを印刷' })] });
  assert.deepEqual([app.list().length, app.names()], [2, []]);
});

test('一覧を読めなければ、知らせと「もう一度読み込む」を出す。足したタスクは出したまま、書き終わったら残りも読む', () => {
  const app = boot([]);
  const doc = app.context.document;
  app.STATE.taskDataLoaded = false;
  app.run('loadTasks()');
  assert.match(doc.getElementById('taskListContainer').textContent, /読み込み中/);
  app.reply(LIST, { success: false, error: '混みあっています' });
  for (const id of ['taskListContainer', 'sidebarTaskList']) {
    assert.match(doc.getElementById(id).textContent, /タスクを読み込めませんでした。（混みあっています）もう一度読み込む/);
  }
  app.quickAdd('学級だよりを印刷');
  assert.match(doc.getElementById('taskListContainer').textContent, /タスクを読み込めませんでした。.*学級だよりを印刷/s);
  app.cut(ADD);
  app.cut(LIST);
  assert.ok(app.row('保存できていません'), '通信が切れたままでも、打った文は見えている');
  app.press('学級だよりを印刷', 'もう一度');
  const { args } = app.reply(ADD, OK);
  app.reply(LIST, { success: true, tasks: [taskOf(), taskOf({ id: args[0][0].id, content: '学級だよりを印刷' })] });
  assert.deepEqual(app.list().map(([content]) => content), ['通知表の下書き', '学級だよりを印刷']);
  assert.doesNotMatch(doc.getElementById('sidebarTaskList').textContent, /読み込/);
});

test('起動の続きが届かないままなら、何度か頼み直したあとに「もう一度読み込む」を出す。押せば、そこからやり直す', () => {
  const app = boot([]);
  const panel = app.context.document.getElementById('sidebarTaskList');
  const DEFERRED = 'getDeferredBootstrapV2';
  app.STATE.taskDataLoaded = false;
  app.STATE.performance.deferredLoaded = false;
  app.run('p2LoadDeferredBootstrap()');
  for (let i = 0; i < 3; i++) { app.cut(DEFERRED); app.clock.advance(5000); }
  assert.doesNotMatch(panel.textContent, /もう一度/);
  app.cut(DEFERRED);
  assert.match(panel.textContent, /タスクを読み込めませんでした。（通信できません）/);
  app.run(panel.querySelector('button').getAttribute('onclick'));
  assert.match(panel.textContent, /読み込み中/);
  app.reply(DEFERRED, { success: true, tasks: { success: false, error: '混みあっています' } });
  app.run(panel.querySelector('button').getAttribute('onclick'));
  app.reply(LIST, { success: true, tasks: [taskOf()] });
  assert.match(panel.textContent, /通知表の下書き/);
});

test('起動の続きの答えが来ないままなら、くり返さずに「もう一度読み込む」を出す。答えが空のときは、頼み直す', () => {
  const app = boot([]);
  const panel = app.context.document.getElementById('sidebarTaskList');
  const DEFERRED = 'getDeferredBootstrapV2';
  app.STATE.taskDataLoaded = false;
  app.STATE.performance.deferredLoaded = false;
  app.run('p2LoadDeferredBootstrap()');
  app.reply(DEFERRED, null);
  app.clock.advance(5000);
  assert.equal(app.names().filter(name => name === DEFERRED).length, 1, '頼み直していません');
  app.clock.advance(60 * 1000);
  assert.match(panel.textContent, /タスクを読み込めませんでした。[^]*もう一度読み込む/);
  app.clock.advance(60 * 1000);
  assert.equal(app.names().filter(name => name === DEFERRED).length, 1);
  app.run(panel.querySelector('button').getAttribute('onclick'));
  const [lost, again] = app.inflight.filter(call => call.name === DEFERRED);
  again.handlers.ok({ success: true, tasks: { success: true, tasks: [taskOf()] } });
  assert.match(panel.textContent, /通知表の下書き/);
  lost.handlers.ok({ success: true, tasks: { success: true, tasks: [] } }); // おそく届いた、前の一覧
  assert.match(panel.textContent, /通知表の下書き/);
});

test('サーバーは、一覧を読めなければ、空ではなく失敗と答える（タスクが1つも無いように見せない）', () => {
  const w = outsideWorld();
  w.world.google.failNext = url => (/values/.test(url) ? { code: 403, body: '{"error":{"message":"権限がありません"}}' } : null);
  const answer = w.call('getTasksFromWebApp');
  assert.equal(answer.success, false);
  assert.ok(answer.error);
});

test('保存できなかったタスクは、絞りこみに合わなくても、週案の右の一覧でも、出したままにする', () => {
  const app = boot([taskOf({ dueDate: '2020-01-10' }), taskOf({ id: 'T2', content: 'バスの予約', dueDate: '2020-01-11' })]);
  app.run('setTaskFilter("overdue"); postponeTask("T1", 1);');
  assert.deepEqual([app.rows().length, !!app.row('バスの予約')], [1, true], '先送りしたので、期限切れからは消える');
  app.cut(EDIT);
  assert.ok(app.row('通知表の下書き').textContent.includes('保存できていません'));
  app.STATE.allTaskData[0].dueDate = '2099-01-10';
  app.run('renderWeeklyTaskPanel()');
  assert.match(app.context.document.getElementById('sidebarTaskList').textContent, /通知表の下書き/);
});

test('保存できなかったタスクは、一覧を読み直しても残る', () => {
  const app = boot();
  app.quickAdd('学級だよりを印刷');
  app.cut(ADD);
  app.run('postponeTask("T1", 1)');
  app.cut(EDIT);
  const { dueDate } = app.STATE.allTaskData[0];
  app.run('loadTasks()');
  app.reply(LIST, { success: true, tasks: [taskOf(), taskOf({ id: 'T2', content: 'AIが足したタスク' })] });
  assert.deepEqual(app.list().map(([content]) => content), ['AIが足したタスク', '通知表の下書き', '学級だよりを印刷']);
  assert.equal(app.STATE.allTaskData[1].dueDate, dueDate);
});

test('消したタスクの状態が保存できなくても、知らせない', async () => {
  const app = boot();
  app.run('cycleTaskStatus("T1")');
  app.press('通知表の下書き', '削除');
  await app.confirm();
  app.reply(TRASH, { success: true, message: '移動しました' });
  app.reply(STATUS, { success: false, error: '対象のタスクが見つかりませんでした' });
  assert.equal(app.toastText(), '移動しました');
});

test('ごみ箱へ移せなかったら、元の所へ戻して知らせ、一覧を読み直す', async () => {
  const both = [taskOf(), taskOf({ id: 'T2', content: 'バスの予約' })];
  const app = boot(both);
  app.press('通知表の下書き', '削除');
  await app.confirm();
  assert.deepEqual(app.list(), [['バスの予約', '未着手']]);
  app.cut(TRASH);
  const shown = [['通知表の下書き', '未着手'], ['バスの予約', '未着手']];
  assert.deepEqual(app.list(), shown);
  assert.match(app.toastText(), /タスクをごみ箱へ移せませんでした。/);
  app.cut(LIST);
  assert.deepEqual(app.list(), shown, '読み直せなくても、消えたままにならない');
  app.run('loadTasks()');
  app.reply(LIST, { success: true, tasks: both.slice(1) }); // じつは移せていた
  assert.deepEqual(app.list(), shown.slice(1));
});

// ===== 週案へ入れる =====

test('一覧がまだ届いていなければ、待つ画面をすぐに出し、届いたら選ぶ画面にかえる', async () => {
  const app = boot();
  app.STATE.taskDataLoaded = false;
  app.run('withTasksLoaded(function () { showToast("info", "選ぶ画面"); });');
  assert.equal(app.swal.asked.at(-1).title, 'タスクから選択');
  app.reply(LIST, { success: true, tasks: [taskOf()] });
  assert.match(app.toastText(), /選ぶ画面/);
  await settle();
  app.clock.advance(1000);
  assert.equal(app.swal.isVisible(), false);

  app.STATE.taskDataLoaded = false;
  app.toasts.length = 0;
  app.run('withTasksLoaded(function () { showToast("info", "選ぶ画面"); });');
  app.cut(LIST);
  assert.equal(app.toastText(), 'タスクを読み込めませんでした。（通信できません）');
  await settle();
  app.clock.advance(1000);
  assert.equal(app.swal.isVisible(), false);
});
