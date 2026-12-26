// 先生（やAI）が、スプレッドシートの行や列を直接ふやした・消した直後の動き。
//
// アプリは、通信を減らすために、シートの大きさ（行と列の数）を5分、カレンダーの並び（何行目が
// 何日か）をずっと覚えている。覚えている内容で読み書きすると、直した直後だけ、
//   - 右端に足した列が無いことになる（振り返りの列が2つできる・振り返りが保存できない）
//   - もう無い行を読もうとして、エラーになる
// ということが起きる。覚えている内容は、ちがっていても、そのまま使わないことを確かめる。

import test from 'node:test';
import assert from 'node:assert/strict';
import { outsideWorld, MONDAY, PLAN, TASKS } from './helpers/outside-changes.mjs';

const TUESDAY = '2026/12/22';
const LAST_WEEK = '2027/03/22';
const headers = w => w.sheet(PLAN).grid[0].map(value => String(value ?? ''));

/** シートの左から at 番目（0始まり）に、列を1つ入れる。 */
function insertColumn(w, at, header) {
  const sheet = w.sheet(PLAN);
  const width = Math.max(sheet.columnCount, ...sheet.grid.map(row => row.length));
  sheet.grid.forEach((row, index) => {
    while (row.length < at) row.push('');
    row.splice(at, 0, index === 0 ? header : '');
  });
  sheet.columnCount = width + 1;
}

/** 右に空いた列が1つも無いシートにする。 */
function trimColumns(w) {
  const sheet = w.sheet(PLAN);
  sheet.columnCount = headers(w).length;
  sheet.grid.forEach(row => { row.length = Math.min(row.length, sheet.columnCount); });
}

test('真ん中に列を足した直後でも、右端の列を見落とさない（振り返りの列が2つにならない）', () => {
  const w = outsideWorld();
  trimColumns(w);
  w.ok('saveDailyReflection', TUESDAY, 'よくできた', '完了', PLAN);
  const before = headers(w);
  assert.equal(before.at(-1), '振り返り状態', '足場の確かめ：右端は振り返り状態の列');

  // シートの大きさは、いま開いたので覚えている。そこへ、学年で使う列を足す
  w.ok('getWeeklyPlanDataV2', MONDAY);
  insertColumn(w, 6, '学年の予定');
  assert.equal(w.ok('getReflectionContext', TUESDAY).reflection, 'よくできた');
  w.ok('saveDailyReflection', TUESDAY, 'とてもよくできた', '保留', PLAN);
  assert.deepEqual(headers(w).filter(text => /振り返り/.test(text)), ['振り返り', '振り返り状態']);
  assert.equal(w.get(TUESDAY, '振り返り状態'), '保留');
  assert.equal(headers(w).length, before.length + 1, '列が、ひとりでに増えている');
  // 週の読み込みも、まとめ読みも、設定の「診断」も、右端の列まで見ている
  const tuesday = answer => answer.days.find(day => day.date === TUESDAY);
  assert.equal(tuesday(w.ok('getWeeklyPlanDataV2', MONDAY)).reflection, 'とてもよくできた');
  assert.equal(tuesday(w.ok('getWeeklyPlansV2', [MONDAY]).weeks[0]).reflection, 'とてもよくできた');
});

test('振り返りの列がまだ無く、右に空いた列も無いシートでも、列を足して保存できる', () => {
  const w = outsideWorld();
  const sheet = w.sheet(PLAN);
  const at = headers(w).indexOf('振り返り');
  if (at >= 0) sheet.grid.forEach(row => row.splice(at));
  trimColumns(w);
  w.ok('getWeeklyPlanDataV2', MONDAY);
  w.ok('saveDailyReflection', TUESDAY, 'よくできた', '完了', PLAN);
  assert.deepEqual(headers(w).slice(-2), ['振り返り', '振り返り状態']);
  assert.equal(w.get(TUESDAY, '振り返り'), 'よくできた');
  assert.equal(w.get(TUESDAY, '振り返り状態'), '完了');
});

test('同時に開いた2つの画面が、振り返りの列を2つずつ足すことはない', () => {
  const w = outsideWorld();
  const at = headers(w).indexOf('振り返り');
  if (at >= 0) w.sheet(PLAN).grid.forEach(row => row.splice(at));
  w.world.beforeAcquire = () => w.ok('getWeeklyPlanDataV2', '2026/12/28');
  w.ok('getWeeklyPlanDataV2', MONDAY);
  assert.equal(w.world.beforeAcquire, null, '足場の確かめ：鍵を取っていない');
  assert.deepEqual(headers(w).filter(text => /振り返り/.test(text)), ['振り返り', '振り返り状態']);
});

test('いちばん下の空いた行をシートで消したあとでも、タスクを足せる・ごみ箱から戻せる', () => {
  const w = outsideWorld();
  const trim = () => Object.assign(w.sheet(TASKS), { rowCount: w.sheet(TASKS).grid.length });
  const names = () => w.sheet(TASKS).grid.slice(1).map(row => row[1]);
  trim();
  w.ok('saveTasksFromWebApp', [{ id: 'tsk_1', content: '足した' }]);
  assert.equal(names().at(-1), '足した');
  w.ok('trashTaskFromWebApp', 'tsk_1');
  trim();
  w.ok('restoreTrashItemFromWeb', w.sheet('_週案_ごみ箱').grid[1][0]);
  assert.equal(names().at(-1), '足した');
});

test('年度の終わりの週をシートから消したあとでも、その週を開いてエラーにならない。日付が無いと分かる', () => {
  for (const cache of ['大きさを覚えているうち', '大きさを忘れたあと']) {
    const w = outsideWorld();
    w.ok('getWeeklyPlanDataV2', MONDAY); // カレンダーの並びを覚える
    const sheet = w.sheet(PLAN);
    sheet.grid.length = w.rowOf(LAST_WEEK);
    sheet.rowCount = sheet.grid.length;
    if (cache === '大きさを忘れたあと') { w.world.scriptCache.clear(); w.world.userCache.clear(); }

    assert.equal(w.ok('getWeeklyPlanDataV2', MONDAY).days.length, 7);
    const removed = w.ok('getWeeklyPlanDataV2', LAST_WEEK);
    assert.equal(removed.days.filter(day => !day.found).length, 7, `${cache}: 行が無いことが、画面に伝わらない`);
    const several = w.ok('getWeeklyPlansV2', [LAST_WEEK, '2027/03/15']);
    assert.equal(several.weeks[0].days.filter(day => !day.found).length, 7, cache);
    // 足し直せば、また書ける
    assert.equal(w.ok('getWeeklyPlanDataV2', '2027/03/15').days.filter(day => !day.found).length, 0, cache);
  }
});
