// 2つの操作が、ほぼ同時に届いたとき（続けて2回押した・2つの画面で使った・裏の片づけと重なった）。
//
// 行を番号で言って消す・書く処理は、読んでから書くまでのあいだに、ほかの操作が上の行を消すと、
// となりの行を相手にしてしまう。「読んで、直して、まるごと書く」一覧も、あいだに足された分を消してしまう。
// どちらも、鍵を取ってから読めば起きない。
//
// 本物の .gs を動かし、鍵を待つあいだ・それぞれの通信の直前に、もう1つの操作をまるごと割りこませて、
// 結果が「順に1つずつした」ときと同じになることを確かめる。

import test from 'node:test';
import assert from 'node:assert/strict';
import { callFunction } from './helpers/gas-runtime.mjs';
import { copyOf, outsideWorld, EMAIL, MONDAY, PLAN, TASKS, UNITS } from './helpers/outside-changes.mjs';
import { bootClient, scriptBody } from './helpers/webapp-sandbox.mjs';

const TRASH = '_週案_ごみ箱';
const SNAPSHOTS = '_週案_復元ポイント';
const META = '_週案_メタ';
const OLD = 45000; // とっくに期限の切れた日付（スプレッドシートの日付の番号）

const firstColumn = (w, title) => w.sheet(title).grid.slice(1).map(row => String((row || [])[0] ?? '')).filter(Boolean);
const taskNames = w => w.sheet(TASKS).grid.slice(1).map(row => String((row || [])[1] ?? '')).filter(Boolean);
const trashLabels = w => w.sheet(TRASH).grid.slice(1).map(row => String((row || [])[6] ?? '')).filter(Boolean);
const trashId = (w, label) => w.sheet(TRASH).grid.find(row => row && row[6] === label)[0];

/**
 * first の最中のあらゆる所に second を割りこませ、そのたびに check(w) を呼ぶ。
 * 割りこむ所: 鍵を待つあいだと、それぞれの通信の直前。
 */
function interrupted(start, first, second, check) {
  const plain = copyOf(start);
  const mark = plain.world.google.log.length;
  first(plain);
  const requests = plain.world.google.log.length - mark;
  assert.ok(requests > 0, '足場の確かめ：通信をしていない');

  const waiting = whileWaiting(start, first, second);
  check(waiting, '鍵を待つあいだ');

  for (let at = 0; at < requests; at++) {
    const w = copyOf(start);
    let count = 0;
    w.world.google.failNext = () => {
      if (count++ !== at) return undefined;
      w.world.google.failNext = null;
      second(w);
      return undefined;
    };
    first(w);
    check(w, `${at + 1}回目の通信の直前`);
  }
}

/** first が鍵を待つあいだに、second がまるごと済んだ場面。 */
function whileWaiting(start, first, second) {
  const w = copyOf(start);
  w.world.beforeAcquire = () => second(w);
  first(w);
  assert.equal(w.world.beforeAcquire, null, '足場の確かめ：鍵を取っていない');
  return w;
}

/** タスクを3つ、ごみ箱へ入れてある先生。 */
function withTrash() {
  const w = outsideWorld();
  const names = ['あ', 'い', 'う'];
  w.ok('saveTasksFromWebApp', names.map((content, i) => ({ id: 'tsk_' + i, content })));
  names.forEach((name, i) => w.ok('trashTaskFromWebApp', 'tsk_' + i));
  assert.deepEqual(trashLabels(w), names);
  return w;
}

test('ごみ箱：［復元］を続けて2回押しても、同じものが2つ戻ることも、となりの項目が消えることもない', () => {
  const start = withTrash();
  const id = trashId(start, 'あ');
  const restore = w => w.call('restoreTrashItemFromWeb', id);
  interrupted(start, restore, restore, (w, when) => {
    assert.equal(taskNames(w).filter(name => name === 'あ').length, 1, when);
    assert.deepEqual(trashLabels(w), ['い', 'う'], when);
  });

  assert.equal(restore(start).success, true);
  const again = restore(start);
  assert.equal(again.success, false);
  assert.match(again.error, /もうごみ箱にありません/);
});

test('ごみ箱：1つを復元しながら、別の1つを復元・完全削除しても、相手をまちがえない', () => {
  const start = withTrash();
  for (const [name, inTasks] of [['restoreTrashItemFromWeb', true], ['purgeTrashItemFromWeb', false]]) {
    let second;
    interrupted(start,
      w => w.ok('restoreTrashItemFromWeb', trashId(w, 'い')),
      w => { second = w.call(name, trashId(w, 'あ')); },
      (w, when) => {
        // 鍵を取れずに断られたときは、何も変わらず、先生がもう一度押せる
        if (!second.success) {
          assert.match(second.error, /前の操作がまだ終わっていません/, when);
          assert.ok(trashLabels(w).includes('あ'), when);
        }
        assert.equal(trashLabels(w).includes('い'), false, when);
        assert.ok(trashLabels(w).includes('う'), when);
        assert.ok(taskNames(w).includes('い'), when);
        assert.equal(taskNames(w).includes('あ'), second.success && inTasks, when);
        assert.equal(trashLabels(w).includes('あ'), !second.success, when);
      });
  }
});

test('ごみ箱：単元も、続けて2回復元して1つだけ戻る', () => {
  const start = outsideWorld();
  const row = start.sheet(UNITS).grid.findIndex(cells => cells[1] === '小数' && cells[3] === 2) + 1;
  start.ok('trashUnitMasterRowFromWeb', row, { subject: '算数', unitName: '小数', hourNum: 2, activity: '小数のたし算' });
  const id = start.sheet(TRASH).grid[1][0];
  const units = w => w.sheet(UNITS).grid.filter(cells => cells[1] === '小数').map(cells => cells[3]);
  const restore = w => w.call('restoreTrashItemFromWeb', id);
  interrupted(start, restore, restore, (w, when) => {
    assert.deepEqual(units(w), [1, 2, 3], when);
    assert.deepEqual(trashLabels(w), [], when);
  });
});

test('ごみ箱：戻したあと、一覧から消すところだけが失敗しても、「もう一度」とは言わない（2つ戻ってしまう）', () => {
  const start = withTrash();
  const id = trashId(start, 'あ');
  const failing = (w, name) => {
    const { sheetId } = w.sheet(TRASH);
    w.world.google.failNext = (url, options) => {
      const body = String((options && options.payload) || '');
      return body.includes('deleteDimension') && body.includes(`"sheetId":${sheetId}`)
        ? { code: 503, body: { error: { message: 'The service is currently unavailable.' } } } : null;
    };
    const answer = w.call(name, id);
    w.world.google.failNext = null;
    assert.ok(trashLabels(w).includes('あ'), '足場の確かめ：一覧から消えています');
    return answer;
  };
  let w = copyOf(start);
  const restored = failing(w, 'restoreTrashItemFromWeb');
  assert.equal(restored.success, true);
  assert.match(restored.message, /ごみ箱の一覧にも残っていますが、もう一度復元する必要はありません/);
  assert.equal(taskNames(w).filter(name => name === 'あ').length, 1);

  w = copyOf(start);
  assert.equal(failing(w, 'purgeTrashItemFromWeb').success, false, '消せていないのに、完全に削除したと伝えています');
  assert.equal(start.ok('restoreTrashItemFromWeb', id).message, 'ごみ箱から復元しました。');
});

test('期限の片づけの最中に、別の画面で1つ復元しても、まだ要る項目は消えない', () => {
  const start = withTrash();
  start.sheet(TRASH).grid.find(row => row[6] === 'い')[2] = OLD; // 「い」だけ期限切れ
  let restored;
  interrupted(start,
    w => w.ok('listTrashFromWeb'),
    w => { restored = w.call('restoreTrashItemFromWeb', trashId(w, 'あ')); },
    (w, when) => {
      assert.ok(trashLabels(w).includes('う'), when);
      assert.equal(trashLabels(w).includes('あ'), !restored.success, when);
      assert.equal(taskNames(w).includes('あ'), restored.success, when);
    });
});

test('1冊を何人かで使う旧来の形でも、別の先生の片づけと重なって、まだ要る項目が消えることはない', () => {
  const start = withTrash();
  start.sheet(TRASH).grid.slice(1, 3).forEach(row => { row[2] = OLD; }); // 「あ」「い」が期限切れ
  const own = start.world.userProps.get(EMAIL);
  const key = Object.keys(own).find(name => own[name] === start.file.id);
  start.world.scriptProps.SPREADSHEET_ID = own[key];
  delete own[key];
  interrupted(start,
    w => w.ok('listTrashFromWeb'),
    w => callFunction(w.world, 'colleague@example.jp', 'listTrashFromWeb', []),
    (w, when) => assert.deepEqual(trashLabels(w), ['う'], when));
});

test('復元ポイントの片づけの最中に、別の週を保存しても、新しい復元ポイントは消えない', () => {
  const start = outsideWorld();
  start.ok('createWeekRestorePointFromWeb', MONDAY, '古い');
  start.ok('createWeekRestorePointFromWeb', MONDAY, 'のこす');
  const labelled = label => start.sheet(SNAPSHOTS).grid.filter(row => String(row[5]).includes(label));
  labelled('古い').forEach(row => { row[6] = OLD; });
  const kept = labelled('のこす').map(row => row[0]);
  assert.ok(kept.length > 0);
  let saved;
  interrupted(start,
    w => w.ok('createWeekRestorePointFromWeb', '2026/12/14', 'あとから'),
    w => {
      const week = w.ok('getWeeklyPlanDataV2', '2026/12/28');
      week.days[0].event = '別の画面の保存';
      saved = w.call('saveWeeklyPlanDataProtected', '2026/12/28', week.days, week.revision, 'web', PLAN);
    },
    (w, when) => {
      const ids = firstColumn(w, SNAPSHOTS);
      kept.forEach(id => assert.ok(ids.includes(id), `${when}: まだ要る復元ポイントが消えた`));
      if (saved.success) assert.ok(ids.includes(saved.restorePointId), `${when}: いま作った復元ポイントが消えた`);
    });
});

test('タスク：続けて2つ足す・1つ消しながら別の1つを直す操作が重なっても、混ざらない', () => {
  // 控え（アプリの外の変化を調べるもの）があるとき・まだ無いとき・作り直すところ、のどれでも
  const states = {
    控えあり: w => w,
    控えなし: w => {
      const props = w.world.userProps.get(EMAIL);
      Object.keys(props).filter(key => key.startsWith('oc::')).forEach(key => { delete props[key]; });
      w.file.sheets = w.file.sheets.filter(sheet => !sheet.title.startsWith('_週案_控え_'));
      return w;
    },
    作り直すところ: w => {
      const props = w.world.userProps.get(EMAIL);
      Object.keys(props).filter(key => key.startsWith('oc::') && key.endsWith(TASKS)).forEach(key => { props[key] = 'stale'; });
      return w;
    }
  };
  const start = outsideWorld();
  start.ok('saveTasksFromWebApp', ['A', 'B', 'C'].map(content => ({ id: 'tsk_' + content, content })));
  for (const [state, arrange] of Object.entries(states)) {
    const arranged = arrange(copyOf(start));
    let w = whileWaiting(arranged,
      one => one.ok('saveTasksFromWebApp', [{ id: 'tsk_Y', content: 'Y' }]),
      one => one.ok('saveTasksFromWebApp', [{ id: 'tsk_X', content: 'X' }]));
    assert.ok(['X', 'Y'].every(name => taskNames(w).includes(name)), `${state}: 片方のタスクが消えた ${taskNames(w)}`);

    const statusOf = (one, name) => one.sheet(TASKS).grid.find(row => row && row[1] === name)[5];
    w = whileWaiting(arranged,
      one => one.ok('updateTaskStatusFromWebApp', 'tsk_B', '完了'),
      one => one.ok('trashTaskFromWebApp', 'tsk_A'));
    assert.deepEqual([statusOf(w, 'B'), statusOf(w, 'C')], ['完了', '未着手'], state);

    w = whileWaiting(arranged,
      one => one.ok('updateTaskFromWebApp', 'tsk_B', { content: 'B2' }),
      one => one.ok('trashTaskFromWebApp', 'tsk_A'));
    assert.deepEqual(taskNames(w).slice(-2), ['B2', 'C'], state);

    w = whileWaiting(arranged,
      one => one.ok('trashTaskFromWebApp', 'tsk_B'),
      one => one.ok('trashTaskFromWebApp', 'tsk_A'));
    assert.ok(taskNames(w).includes('C') && !taskNames(w).includes('B'), `${state}: 別のタスクが消えた ${taskNames(w)}`);
  }
});

test('開いたあとの手入れで古い控えを片づける最中に、新しい控えができても、一覧から落ちない', () => {
  const start = outsideWorld();
  start.ok('createFullBackupFromWeb', '古い');
  start.ok('createFullBackupFromWeb', '前の');
  const index = start.sheet(META).grid.find(row => row[0] === 'backupIndex');
  const backups = JSON.parse(index[1]);
  // 操作の直前に作って、30日を過ぎたもの
  Object.assign(backups.find(item => item.reason === '古い'), { pinned: false, createdAt: '2026-11-01T00:00:00.000Z' });
  index[1] = JSON.stringify(backups);
  let made;
  interrupted(start,
    w => w.ok('runDailyMaintenanceFromWeb'),
    w => { made = w.call('createFullBackupFromWeb', 'いま作った'); },
    (w, when) => {
      const { items } = w.ok('listBackupsFromWeb');
      // 足場の鍵は待たずに断る（本物は20秒待つ）。断られた控えは、一覧にもドライブにも残らない
      assert.deepEqual(items.map(item => item.reason).sort(), made.success ? ['いま作った', '前の'] : ['前の'], when);
      const live = [...w.world.google.files.values()].filter(file => /_バックアップ_/.test(file.name) && !file.trashed);
      assert.equal(live.length, items.length, `${when}: 一覧とドライブが合っていない`);
    });
});

test('学級の一覧：足す・名前を変える・消す・切り替える操作が重なっても、もう1つの画面で足した学級が消えない', () => {
  const start = outsideWorld();
  start.ok('setMultiClassEnabledFromWeb', true);
  start.ok('addClassFromWeb', '2組', '4');
  start.ok('addClassFromWeb', '3組', '5');
  const names = w => w.ok('getMultiClassSettings').classes.map(item => item.name);
  const firsts = {
    足す: w => w.ok('addClassFromWeb', '4組', '4'),
    名前を変える: w => w.ok('renameClassFromWeb', PLAN + '_2組', '2組（改）'),
    消す: w => w.ok('deleteClassFromWeb', PLAN + '_3組'),
    切り替える: w => w.ok('switchActiveClassFromWeb', PLAN + '_2組'),
    入れ直す: w => w.ok('setMultiClassEnabledFromWeb', true)
  };
  for (const [label, first] of Object.entries(firsts)) {
    const w = whileWaiting(start, first, one => one.ok('addClassFromWeb', '別の画面の組', '6'));
    assert.ok(names(w).includes('別の画面の組'), `${label}: ${names(w)}`);
  }
});

test('学級の一覧：設定を読み直せなかったら、何も書かずに止まる（空の一覧で上書きして、学級が消えないように）', () => {
  const start = outsideWorld();
  start.ok('setMultiClassEnabledFromWeb', true);
  start.ok('addClassFromWeb', '2組', '4');
  const stored = w => JSON.stringify(w.world.userProps.get(EMAIL));
  const operations = {
    入れ直す: ['setMultiClassEnabledFromWeb', true], やめる: ['setMultiClassEnabledFromWeb', false], 足す: ['addClassFromWeb', '3組', '5'],
    名前を変える: ['renameClassFromWeb', PLAN + '_2組', '2組（改）'], 消す: ['deleteClassFromWeb', PLAN + '_2組'],
    切り替える: ['switchActiveClassFromWeb', PLAN + '_2組'], 学年: ['saveGrade', '6', PLAN]
  };
  for (const [label, [name, ...args]] of Object.entries(operations)) {
    const w = copyOf(start);
    const before = stored(w);
    w.world.beforeReadProps = () => {
      if (w.world.lockLog.at(-1).op === 'acquire') throw new Error('サービス エラー: 設定を読めませんでした');
    };
    w.world.lockLog.push({ op: 'start' });
    const answer = w.call(name, ...args);
    assert.equal(w.world.lockLog.at(-1).op, 'release', `${label}: 足場の確かめ：鍵を取っていません`);
    assert.equal(answer.success, false, label);
    assert.equal(stored(w), before, label);
  }
});

test('ほかの操作が終わらず、順番が来なかったときは、英語のエラーではなく、待つように伝える', () => {
  const start = outsideWorld();
  start.ok('setMultiClassEnabledFromWeb', true);
  for (const [name, ...args] of [
    ['saveGrade', '6', PLAN], ['saveStandardHours', [{ subject: '国語', hours: 175 }], PLAN], ['addClassFromWeb', '2組', '4'],
    ['switchActiveClassFromWeb', PLAN], ['setMultiClassEnabledFromWeb', false], ['restoreTrashItemFromWeb', 'trash_1']
  ]) {
    const w = copyOf(start);
    w.world.locks.user.set(EMAIL, '全消去の最中');
    assert.equal(w.call(name, ...args).error, '前の操作がまだ終わっていません。少し待ってから、もう一度お試しください。', name);
  }
});

test('画面：ごみ箱の［復元］は、答えが来るまで、もう一度は押せない。失敗したら、また押せる', async () => {
  const app = bootClient({ serverMethods: ['restoreTrashItemFromWeb', 'listTrashFromWeb', 'getDataProtectionStatusFromWeb', 'getTaskListFromWebApp'] });
  app.run(scriptBody('App_Js_15_DataProtection_Core.html'));
  app.run(scriptBody('App_Js_15_DataProtection_Manage.html'));
  app.run('loadTasks = function () {}; p3LoadProtectionStatus = function () {};');
  const button = app.context.btn = { dataset: {}, innerHTML: '復元', disabled: false };
  const settle = async () => { for (let i = 0; i < 6; i++) await null; };

  app.run("p3RestoreTrashUI('trash_1', btn);");
  assert.equal(button.disabled, true);
  app.inflight.at(-1).handlers.ok({ success: false, error: '混みあっています' });
  await settle();
  assert.deepEqual([button.disabled, button.innerHTML], [false, '復元']);

  app.run("p3RestoreTrashUI('trash_1', btn);");
  app.inflight.at(-1).handlers.fail(new Error('通信できません'));
  await settle();
  assert.equal(button.disabled, false);
});
