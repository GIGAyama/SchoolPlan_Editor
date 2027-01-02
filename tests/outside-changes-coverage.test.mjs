// アプリが自分で書いた所を「アプリの外で変わった」と言わないことの検査。
//
// 控え（21_OutsideChanges.gs）は、週案・単元マスタ・タスクへ書く処理のすべてが、控えにも
// 同じ内容を写すことで成り立っている。1つでも通し忘れると、アプリで直したのに
// 「アプリの外で変わった」と出て、先生が「元に戻す」を押すと自分の入力が消える。
// 書きこむ操作を足したら、下の OPERATIONS にも足すこと。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { withRuntime } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL, MONDAY, PLAN, UNITS, TASKS } from './helpers/outside-changes.mjs';

const taskId = (w, index = 1) => w.sheet(TASKS).grid.filter((row, i) => i > 0 && row && row[0])[index - 1][0];
const unitRow = (w, unit, hour) => w.sheet(UNITS).grid.findIndex(row => row && row[1] === unit && Number(row[3]) === hour) + 1;
const unitData = (w, row) => {
  const [subject, unitName, totalHours, hourNum, activity] = w.sheet(UNITS).grid[row - 1];
  return { subject, unitName, totalHours, hourNum, activity };
};

/** PDFの読みとりを頼み、裏で動く処理（時間主導トリガー）が終わるまで進める。AIの返事は reply(依頼文)。 */
function readPdf(w, start, handler, reply) {
  w.world.google.files.set('pdf_1', { id: 'pdf_1', name: '資料.pdf', mimeType: 'application/pdf', content: '%PDF-1.4', trashed: false });
  Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: 'KEY-FOR-TEST' });
  w.world.google.geminiResponder = (model, body) => JSON.stringify(reply(JSON.stringify(body)));
  const asked = w.world.google.geminiCalls.length;
  const result = start();
  w.call(handler);
  assert.ok(w.world.google.geminiCalls.length > asked, 'PDFの読みとりが動いていません。検査になる試しかたに直してください');
  return result;
}

/** 週案・単元マスタ・タスクへ書く操作（画面から呼べるもの。いまの画面では使っていない古い入口も含む）。 */
const OPERATIONS = {
  '週案を保存する': w => w.saveWeek(days => {
    days[2].event = '避難訓練 9:30〜'; days[2].homework = '4-2'; days[2].periods[1].subject = '国語2/3 行事1/3';
    days[2].recess1 = '当番'; days[2].preclass = '8:15'; days[0].periods[0].content = '全文を読む\n\n';
  }),
  '1校時を空にして保存する': w => w.saveWeek(days => { days[1].periods[0] = { subject: '', unit: '', content: '' }; }),
  '古い形の保存': w => {
    const week = w.ok('getWeeklyPlanDataV2', MONDAY);
    week.days[3].items = '画用紙、のり';
    return w.ok('saveWeeklyPlanData', MONDAY, week.days, week.revision);
  },
  '次の週の下準備をする': w => {
    // 次の週（12/28〜）は、はじめから入れてある冬休みの中。授業のある週にしてから動かす
    w.ok('saveVacationDatesFromWeb', { winterStart: '2027-01-02', winterEnd: '2027-01-03' });
    w.ok('saveWeeklyPrepSettings', { weekday: 5, hour: 6, timetable: true, units: true, usual: true, usualTexts: [['', '音読', 'なふだ'], ['計算', '', '4-2']] });
    return w.ok('prepareNextWeekFromWeb', PLAN);
  },
  '固定時間割を1週に反映する': w => w.ok('applyTimetableToWeek', '2027/01/11'),
  '時間割の年間一括転記': w => w.ok('processBulkTransferWithExclusion', []),
  '単元の一括自動入力': w => w.ok('batchAutoFillFromWeek', MONDAY),
  '単元をずらす': w => w.ok('shiftSubjectLessons', '国語', MONDAY, '2027/01/31', 'back', 1, { renumber: true }),
  '行事をPDFから取りこむ': w => w.ok('applyExtractedEventsFromWeb', [
    { date: '2026-12-28', content: '仕事納め', type: 'event' }, { date: '2026-12-28', content: '大そうじ', type: 'event' },
    { date: '2027-01-08', content: '学年会', type: 'meeting' }]),
  '振り返りを書く': w => w.ok('saveDailyReflection', '2026/12/24', 'よく話を聞けた。', '完了'),
  '振り返りをあとにする': w => w.ok('deferReflection', '2026/12/25'),
  '週のまとめを書く': w => w.ok('saveWeeklySummary', MONDAY, '算数の復習を入れる。', PLAN),
  '週の復元ポイントから戻す': w => {
    const point = w.ok('createWeekRestorePointFromWeb', MONDAY, 'テスト');
    w.saveWeek(days => { days[4].event = '式の練習'; days[4].homework = '音読'; });
    assertClean(w, '戻す前');
    return w.ok('restoreWeekSnapshotFromWeb', point.snapshotId);
  },
  'カレンダーを作り直す': w => w.ok('generateAnnualCalendar', 2026, '2026-04-06', { allowDrop: true }),
  '単元マスタの行を直す': w => {
    const row = unitRow(w, 'ごんぎつね', 3); const before = unitData(w, row);
    return w.ok('updateUnitMasterRow', row, { ...before, activity: '1/3' }, before);
  },
  '単元マスタに行を足す': w => {
    const row = unitRow(w, '冬の星', 2); const before = unitData(w, row);
    return w.ok('insertUnitMasterRow', row, { ...before, hourNum: 3, activity: 'まとめる' }, before);
  },
  '単元マスタをまとめて直す': w => {
    const row = unitRow(w, '小数', 1);
    return w.ok('batchUpdateUnitMaster', [{ rowIndex: row, data: { ...unitData(w, row), activity: '0.1の意味' } }]);
  },
  '単元マスタの行を消して戻す': w => {
    const row = unitRow(w, '小数', 2);
    const trashed = w.ok('trashUnitMasterRowFromWeb', row, unitData(w, row));
    assertClean(w, '消したあと');
    return w.ok('restoreTrashItemFromWeb', trashed.trashId);
  },
  '単元の時数を増やす': w => w.ok('applyUnitTotalHours', '算数', '小数', 5),
  '単元の時数を減らす': w => w.ok('applyUnitTotalHours', '算数', '小数', 2),
  '単元を組みかえて、復元ポイントから戻す': w => {
    const done = w.ok('applyUnitRecomposition', {
      subject: '理科', unitName: '冬の星', totalHours: 4,
      hourlyActivities: ['星をさがす', '動きを調べる', '図にかく', '発表する'].map((activity, i) => ({ hour: i + 1, activity }))
    });
    assertClean(w, '組みかえたあと');
    return w.ok('restoreUnitMasterSnapshotFromWeb', done.snapshotId);
  },
  '単元を終わりにして、また始める': w => {
    const done = w.ok('closeUnitsAtTaughtHours', '国語', ['ごんぎつね']);
    assertClean(w, '終わりにしたあと');
    w.ok('restoreUnitMasterSnapshotFromWeb', done.snapshotId);
    return w.ok('closeUnitAtTaughtHours', '理科', '冬の星');
  },
  '指導しないことにした単元を、また指導する': w => {
    w.ok('closeUnitAtTaughtHours', '理科', '冬の星');
    assertClean(w, '終わりにしたあと');
    return w.ok('reopenClosedUnits', '理科', ['冬の星']);
  },
  '単元マスタを修復する': w => {
    w.ok('updateUnitMasterRow', unitRow(w, '小数', 1), { ...unitData(w, unitRow(w, '小数', 1)), totalHours: 9 });
    assertClean(w, '直す前');
    return w.ok('repairUnitMasterConsistency', [{ subject: '算数', unitName: '小数' }]);
  },
  '単元をPDFから取りこむ': w => w.ok('applyExtractedUnitsFromWeb', [
    { subject: '社会', unitName: '県の様子', totalHours: 2, hourlyActivities: [{ hour: 1, activity: '地図を見る' }, { hour: 2, activity: '10/15' }] },
    { subject: '理科', unitName: '冬の星', totalHours: 1, hourlyActivities: [{ hour: 1, activity: '星をさがす' }] }], { addSummaryRows: true }),
  'タスクを足す': w => w.ok('saveTasksFromWebApp', [{ content: '30', memo: '4-2', dueDate: '2027-01-10' }]),
  'タスクを直す': w => w.ok('updateTaskFromWebApp', taskId(w), { content: '通知表の清書', memo: '12/25まで', dueDate: '2026-12-28' }),
  'タスクの状態を変える': w => w.ok('updateTaskStatusFromWebApp', taskId(w, 2), '完了'),
  'タスクを消して戻す': w => {
    const trashed = w.ok('trashTaskFromWebApp', taskId(w, 2));
    assertClean(w, '消したあと');
    return w.ok('restoreTrashItemFromWeb', trashed.trashId);
  },
  'タスクを消す（古い画面）': w => {
    w.ok('saveTasksFromWebApp', [{ content: '消すタスク' }]);
    return w.ok('deleteTaskFromWebApp', w.sheet(TASKS).grid.filter(row => row && row[1] === '消すタスク')[0][0]);
  },
  'タスクを消す（いちばん古い入口）': w => assert.equal(w.call('deleteTask', taskId(w, 2)), true),
  '指導計画のPDFを裏で読みとる': w => readPdf(w,
    () => w.ok('startUnitMasterProcessingFromWebApp', ['pdf_1']), 'createUnitMasterFromPdfs',
    () => [{ subject: '理科', unitName: '冬の星', totalHours: 1, hourlyActivities: [{ hour: 1, activity: '1/2の月をさがす' }] }]),
  '行事予定のPDFを裏で読みとる': w => readPdf(w,
    () => w.ok('startEventPdfProcessingFromWebApp', ['pdf_1'], 2026, [1]), 'processNextEventPdf',
    () => [{ date: '2027-01-12', content: '身体測定', type: 'event' }, { date: '2027-01-12', content: '校内研', type: 'meeting' }]),
  '完全バックアップを作る': w => w.ok('createFullBackupFromWeb', 'テスト')
};

function summary(answer) {
  return {
    days: answer.days.map(day => `${day.date} ${day.kind} ${day.cells.map(cell => `${cell.label}:${cell.before}→${cell.after}`).join(' / ')}`),
    tables: answer.tables.map(table => `${table.title} ${table.items.map(item => `${item.kind} ${item.name}`).join(' / ')}`),
    headings: answer.headings.map(item => item.label)
  };
}

function assertClean(w, when) {
  assert.deepEqual(summary(w.check()), { days: [], tables: [], headings: [] },
    `${when}に「アプリの外で変わった」と出ました。書きこみが控えに写っていません`);
}

/** 週案・単元マスタ・タスクのどれかへ、書きこむ通信をした回数。 */
function writeCount(w, from) {
  const ids = [PLAN, UNITS, TASKS].map(title => w.sheet(title).sheetId);
  return w.world.google.log.slice(from).filter(entry => {
    if (String(entry.method).toLowerCase() === 'get') return false;
    const text = decodeURIComponent(entry.url) + String(entry.payload || '');
    return /'(データベース|単元マスタ|タスク)'!/.test(text)
      || ids.some(id => new RegExp(`(insert|delete)Dimension[^}]*"sheetId":${id}\\b`).test(text));
  }).length;
}

for (const [name, run] of Object.entries(OPERATIONS)) {
  test(`${name}：アプリで書いた所は「外で変わった」に入らない`, () => {
    const w = outsideWorld();
    const from = w.world.google.log.length;
    run(w);
    if (!/バックアップ/.test(name)) {
      assert.ok(writeCount(w, from) > 0, 'この操作は何も書いていません。検査になる試しかたに直してください');
    }
    assertClean(w, name);
  });
}

test('まだ確かめていない「外で変わった所」は、アプリでほかの所を直しても残る', () => {
  for (const [name, run] of Object.entries(OPERATIONS)) {
    const w = outsideWorld();
    w.put('2027/02/03', '放課後', 'AIが書いた予定');
    w.sheet(UNITS).grid.push(['体育', 'なわとび', 1, 1, '前とび']);
    w.sheet(TASKS).grid.push(['tsk_outside1', 'AIが足したタスク', '', '', '', '未着手', '中', '']);
    const before = summary(w.check());
    assert.equal(before.days.length + before.tables.length, 3, name);
    // 途中で「出ていないこと」を確かめる操作は、ここでは使えない（出ているのが正しい）
    if (/assertClean/.test(String(run))) continue;
    run(w);
    assert.deepEqual(summary(w.check()), before, `${name} をしたら、まだ確かめていない所の知らせが変わりました`);
  }
});

test('アプリの操作を、どんな順番で重ねても、「外で変わった」と出ない', () => {
  const names = Object.keys(OPERATIONS).filter(name => !/バックアップ/.test(name));
  for (let seed = 1; seed <= 6; seed++) {
    const w = outsideWorld();
    let state = seed * 7919;
    const next = limit => { state = (state * 48271) % 2147483647; return state % limit; };
    const history = [];
    for (let i = 0; i < 12; i++) {
      const name = names[next(names.length)];
      history.push(name);
      try {
        OPERATIONS[name](w);
      } catch (e) {
        // 前の操作で相手の行が無くなっていることがある。そのときも、控えはずれていてはいけない
        if (/書きこみが控えに写っていません/.test(e.message)) throw new Error(`${history.join(' → ')}\n${e.message}`);
      }
      assertClean(w, history.join(' → '));
    }
  }
});

test('全部の入力を消したあとも、「外で変わった」と出ない', () => {
  for (const name of ['clearDatabaseDataProtectedFromWeb', 'clearDatabaseDataFromWeb']) {
    const w = outsideWorld();
    w.ok('saveDailyReflection', '2026/12/24', 'のこす振り返り', '完了');
    w.ok(name);
    assertClean(w, name);
    assert.equal(w.get('2026/12/24', '1校時'), '');
  }
  // 学級を足すときに、写したシートを空にする部品。すでに控えのあるシートに使っても、ずれない
  const w = outsideWorld();
  withRuntime(w.world, EMAIL, ctx => vm.runInContext('clearDatabaseInputsForSheet_(getDbSheet_(getSs_()), getDbColumns(), true)', ctx));
  assertClean(w, '入力を消す部品');
  assert.equal(w.get('2026/12/24', '1校時'), '');
});
