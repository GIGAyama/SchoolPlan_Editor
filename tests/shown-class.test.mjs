import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { callFunction } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL, MONDAY, PLAN } from './helpers/outside-changes.mjs';

// 別の窓で学級を切り替えたあとに、前の学級を出したままの画面から書いても、別の学級へ入らないことの検査。
//
// 週案の保存だけは学級を照らし合わせていた。時間割の転記・一括自動入力・行事の取りこみ・振り返り・
// クリアは照らし合わせず、いま開いている別の学級のシートを書きかえていた。
// 学級ごとのシートへ書く操作を足したら、下の WRITES にも足すこと（shown は画面に出ている学級）。

const WRITES = {
  saveWeeklyPlanDataProtected: (shown, days) => [MONDAY, days, '', 'web', shown],
  applyTimetableToWeek: shown => ['2027/01/11', shown],
  processBulkTransferWithExclusion: shown => [{}, shown],
  batchAutoFillFromWeek: shown => [MONDAY, shown],
  shiftSubjectLessons: shown => ['国語', '2026-12-21', '2026-12-25', 'back', 1, { shownSheetName: shown }],
  applyExtractedEventsFromWeb: shown => [[{ date: '2026-12-28', content: '大そうじ', type: 'event' }], shown],
  saveDailyReflection: shown => ['2026/12/24', 'よく話を聞けた。', '完了', shown],
  deferReflection: shown => ['2026/12/23', shown],
  saveWeeklySummary: shown => [MONDAY, '算数の復習を入れる。', shown],
  generateWeeklySummary: shown => [MONDAY, true, shown],
  clearDatabaseDataProtectedFromWeb: shown => [shown]
};

test('画面の学級と、いま開いている学級がちがえば、どの操作も書かずに止まる', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  const second = w.ok('addClassFromWeb', '2組', 4).classes[1].sheetName;
  w.ok('switchActiveClassFromWeb', second);
  w.ok('applyTimetableToWeek', MONDAY, second);
  const week = w.ok('getWeeklyPlanDataV2', MONDAY);
  week.days[0].periods[0].unit = 'ごんぎつね 1/4';
  w.ok('saveWeeklyPlanDataProtected', MONDAY, week.days, week.revision, 'web', second);
  week.days[0].event = '始業式';
  // 週まとめをAIに頼めるようにする
  Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: 'KEY-FOR-TEST' });
  w.world.google.geminiResponder = () => 'AIのまとめ';

  const plans = () => [w.texts(PLAN), w.texts(second)];
  const before = plans();
  for (const [name, args] of Object.entries(WRITES)) {
    const answer = callFunction(w.world, EMAIL, name, args(PLAN, week.days));
    const error = answer.ok ? answer.value.error : answer.error;
    assert.match(String(error), /学級が「.+」に切り替わっ/, name);
    assert.deepEqual(plans(), before, `${name}：止まったのに書いています`);
  }
  // 振り返りは、書きはじめる前に断る（書いてから断ると、書いた文の行き場が無い）
  const open = shown => callFunction(w.world, EMAIL, 'getReflectionContext', ['2026/12/24', shown]).value;
  assert.match(open(PLAN).error, /学級が「2組」に切り替わっ/);
  assert.equal(open(second).success, true);

  for (const [name, args] of Object.entries(WRITES)) {
    const [first, now] = plans();
    const answer = callFunction(w.world, EMAIL, name, args(second, week.days));
    assert.ok(answer.ok && answer.value.success !== false, `${name}: ${answer.error || answer.value.error}`);
    assert.deepEqual(w.texts(PLAN), first, `${name}：前の学級まで書いています`);
    assert.notDeepEqual(w.texts(second), now, `${name}：足場の確かめ：何も書いていません`);
  }
});

test('画面は、学級ごとのシートへ書くどの呼び出しにも、出ている学級を添える', () => {
  const client = fs.readdirSync('.').filter(file => /^App_Js_.*\.html$/.test(file))
    .map(file => fs.readFileSync(file, 'utf8')).join('\n');
  for (const name of Object.keys(WRITES).concat('getReflectionContext')) {
    const calls = client.match(new RegExp(`(\\.${name}\\(|'${name}')[^;]*;`, 'g')) || [];
    assert.ok(calls.length > 0, `${name} を呼ぶ所が見つかりません`);
    calls.forEach(call => assert.match(call, /expectedClassSheetName\(\)|sheetName/, call));
  }
});
