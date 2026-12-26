// 何週かの週案を、1回の通信でまとめて読めることの確認。
//
// 出ている週の前後を先に用意しておくのに、1週ずつ読むと、そのたびに Google と往復する。
// 1分あたりの回数には上限があり、それを使い切ると、こんどは保存が待たされる。
// まとめて読んでも、1週ずつ読んだときと同じ中身になることを、本物の .gs を動かして確かめる。

import test from 'node:test';
import assert from 'node:assert/strict';
import { outsideWorld, EMAIL, MONDAY, PLAN, UNITS } from './helpers/outside-changes.mjs';

const NEAR = ['2026/12/21', '2026/12/28', '2026/12/14', '2027/01/04', '2026/12/07', '2027/01/11', '2026/11/30', '2027/01/18', '2026/11/23'];
const without = ({ performance, ...answer }) => answer;
const kilobytes = value => Buffer.byteLength(JSON.stringify(value)) / 1024;

test('まとめて読んでも、1週ずつ読んだときと同じ中身になる。通信は1回', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[1].event = '避難訓練'; days[4].periods[0].content = '4-2 まとめ'; });
  const one = NEAR.map(monday => without(w.ok('getWeeklyPlanDataV2', monday)));
  const many = w.ok('getWeeklyPlansV2', NEAR);
  assert.equal(w.lastFetches, 1);
  assert.equal(many.sheetName, PLAN);
  assert.deepEqual(many.weeks.map(without), one);
  assert.deepEqual(many.skipped, []);
});

test('年間カレンダーの外の週は、用意しない。開こうとした週（先頭）だけは、かならず返す', () => {
  const w = outsideWorld();
  const dates = w.sheet(PLAN).grid.slice(1).map(row => row[1]);
  const outside = '2020/04/06';
  const near = w.ok('getWeeklyPlansV2', [MONDAY, outside]);
  assert.deepEqual([near.weeks.length, near.skipped], [1, [outside]]);
  assert.equal(w.lastFetches, 1, '用意しておくだけのために、日付の列を読み直している');

  const asked = w.ok('getWeeklyPlansV2', [outside, MONDAY]);
  assert.deepEqual(asked.weeks.map(week => week.mondayDateStr), [outside, MONDAY]);
  assert.ok(asked.weeks[0].days.every(day => !day.found));
  assert.ok(asked.weeks[1].days.every(day => day.found));
  assert.deepEqual(w.sheet(PLAN).grid.slice(1).map(row => row[1]), dates);
});

test('週番号でさがすと、その週と、すぐ隣の週が、1回の通信で返る', () => {
  const w = outsideWorld();
  const { weekNum } = w.ok('getWeeklyPlanDataV2', MONDAY);
  const found = w.ok('getWeekByNumberV2', String(weekNum)); // 画面から届くのは文字
  assert.equal(w.lastFetches, 1);
  assert.deepEqual(found.weeks.map(week => [week.mondayDateStr, week.weekNum]),
    [[MONDAY, weekNum], ['2026/12/28', weekNum + 1], ['2026/12/14', weekNum - 1]]);
  assert.deepEqual(without(found.weeks[0]), without(w.ok('getWeeklyPlanDataV2', MONDAY)));
  assert.deepEqual(w.ok('getWeekByNumberV2', '99').weeks, []);
  // 更新の前から開いたままの画面
  assert.deepEqual([w.call('getMondayStrByWeekNumber', weekNum), w.call('getMondayStrByWeekNumber', 99)], [MONDAY, null]);
  // 番号を先生がシートで直していれば、直した番号でさがす
  w.put('2026/12/21', '第何週', 88);
  assert.equal(w.ok('getWeekByNumberV2', '88').weeks[0].mondayDateStr, MONDAY);
});

test('シートに直接、行が足されて位置がずれても、別の日の中身を返さない', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[0].event = '終業式'; });
  const before = w.ok('getWeeklyPlansV2', NEAR).weeks.map(without);
  w.sheet(PLAN).grid.splice(1, 0, ['', '', '', '', 'メモの行']);
  assert.deepEqual(w.ok('getWeeklyPlansV2', NEAR).weeks.map(without), before);
  assert.equal(w.ok('getWeeklyPlansV2', NEAR).weeks[0].days[0].event, '終業式');
  assert.equal(w.lastFetches, 1, 'ずれた並びを、覚え直していない');
});

test('起動の答えは、今週と、すぐ隣の週だけ。通信は1回で、軽い', () => {
  const w = outsideWorld();
  w.world.now = Date.parse('2026-12-23T09:00:00+09:00');
  const full = w.ok('getAppBootstrapV2');
  const quick = w.ok('getAppBootstrapV2', { quick: true });
  assert.ok(w.lastFetches <= 2, `起動に ${w.lastFetches} 回の通信`);
  assert.ok(kilobytes(quick) < 32, `起動の答えが ${kilobytes(quick).toFixed(1)}KB ある`);
  assert.deepEqual(without(quick.weeklyPlan), without(full.weeklyPlan));
  assert.deepEqual(quick.nearWeeks.map(week => week.mondayDateStr), ['2026/12/28', '2026/12/14']);
  assert.equal(quick.masterData, null);
  // 前の版の画面が開いたままでも、いままでどおりの答えが返る
  assert.ok(full.masterData.success && full.masterData.masterMap['国語'].length > 0);
  assert.deepEqual(full.nearWeeks, []);
});

test('学級を切り替えると、切り替えた学級の週がいっしょに返る', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  const other = w.ok('addClassFromWeb', '4年2組', '4').classes.find(item => item.name === '4年2組').sheetName;
  // 列の並びが、もとの学級とちがっていても、取りちがえない
  const { grid } = w.sheet(other);
  const event = w.column(other, '行事');
  const homework = w.column(other, '宿題');
  grid.forEach(row => { while (row.length <= homework) row.push(''); [row[event], row[homework]] = [row[homework], row[event]]; });
  w.put('2026/12/22', '行事', '2組の行事', other);
  w.put('2026/12/22', '行事', '1組の行事', PLAN);
  w.world.scriptCache.clear();
  w.world.userCache.get(EMAIL).clear();

  const there = w.ok('switchActiveClassFromWeb', other, NEAR);
  assert.equal(there.activeSheet, other);
  assert.equal(there.plans.sheetName, other);
  assert.equal(there.plans.weeks.length, NEAR.length);
  assert.equal(there.plans.weeks[0].days[1].event, '2組の行事');
  const back = w.ok('switchActiveClassFromWeb', PLAN, NEAR);
  assert.equal(back.plans.weeks[0].days[1].event, '1組の行事');
  assert.equal(w.ok('switchActiveClassFromWeb', other).plans, undefined);
});

test('時数の集計も、何週かをまとめて数えて、同じ結果になる。読むのは1回', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[0].periods[0].subject = '国語1/3 算数2/3'; });
  const one = NEAR.map(monday => w.ok('getHoursSummary', monday).data);
  const many = w.ok('getHoursSummaries', NEAR);
  assert.equal(w.lastFetches, 1);
  assert.deepEqual(many.weeks.map(week => week.data), one);
  assert.deepEqual(many.weeks.map(week => week.mondayDateStr), NEAR);
  assert.equal(many.sheetName, PLAN);
  assert.ok(one[0].some(row => row.weekly > 0) && JSON.stringify(one[0]) !== JSON.stringify(one[1]));
});

test('単元マスタを読むのに、どの列が日付かを毎回は調べない。日付に変わったマスは、見えている文字で返す', () => {
  const w = outsideWorld();
  w.ok('getUnitMasterForSuggest');
  assert.equal(w.lastFetches, 1);
  // 「4-2」と打つと、スプレッドシートは日付（4月2日）に変える
  const row = w.sheet(UNITS).grid.length;
  w.world.google.writeValues(w.sheet(UNITS), row + 1, 1, [['国語', '4-2', 3, 1, 'よむ']], 'USER_ENTERED');
  const units = w.ok('getUnitMasterForSuggest').masterMap['国語'].map(unit => unit.unitName);
  assert.ok(units.every(name => typeof name === 'string'), JSON.stringify(units));
  assert.ok(units.some(name => /^(4\/2|4-2|2026)/.test(name)), JSON.stringify(units));
});
