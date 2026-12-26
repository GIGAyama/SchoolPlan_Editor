// 日曜日の「振り返り」の欄には、その日の振り返りと、週まとめの両方が入る（09_Reflection.gs）。
//
// どちらの文かを「いま、その日に授業があるか」だけで決めていたので、週まとめを書いたあとで日曜日に
// 授業を入れると、週まとめがその日の振り返りとして出て、週まとめのほうは空になっていた。
// ここでは、授業を入れる・消す・振り返りを書く順番を変えても、2つの文が入れかわらないことを見張る。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, setWeek, makeDays, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';
import { callFunction } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL, PLAN, MONDAY } from './helpers/outside-changes.mjs';

const SUNDAY = '2026/12/27';
const FRIDAY = '2026/12/25';
const SUMMARY = '【今週の概況】\n小数でつまずく子が多い。';

/** 週まとめの書いてある週。isOld なら、見出しを付けずに書いていた、前の版の欄。 */
function world(isOld) {
  const w = outsideWorld();
  if (isOld) w.put(SUNDAY, '振り返り', SUMMARY);
  else w.ok('saveWeeklySummary', MONDAY, SUMMARY, PLAN);
  return w;
}
const lesson = (w, subject) => w.saveWeek(days => { days[6].periods[0].subject = subject; });
const summaryOf = w => w.ok('getWeeklyPlanDataV2', MONDAY).weekSummary;
const dailyOf = w => w.ok('getReflectionContext', SUNDAY, PLAN).reflection;
const pendingOf = w => w.ok('getTodayReflectionStatus').pending.filter(day => day.date === SUNDAY).map(day => day.status);
const onSunday = w => { w.world.now = new Date(2026, 11, 27, 16, 0, 0).getTime(); return w; };

for (const isOld of [false, true]) {
  const name = isOld ? '（見出しの無い、前の版の欄）' : '';

  test('週まとめを書いたあとで日曜日に授業を入れても、週まとめのまま。その日の振り返りは、まだ空' + name, () => {
    const w = onSunday(world(isOld));
    assert.equal(summaryOf(w), SUMMARY);
    lesson(w, '学活');
    assert.deepEqual([summaryOf(w), dailyOf(w), pendingOf(w)], [SUMMARY, '', ['']]);

    // その日の振り返りを書いても、週まとめはそのまま残り、AIは頼まれない
    w.world.google.geminiCalls.length = 0;
    const saved = callFunction(w.world, EMAIL, 'saveDailyReflection', [SUNDAY, '運動会は晴れた。', '完了', PLAN, ['']]).value;
    assert.equal(saved.success, true);
    assert.deepEqual([summaryOf(w), dailyOf(w), pendingOf(w)], [SUMMARY, '運動会は晴れた。', []]);
    assert.equal(w.world.google.geminiCalls.length, 0);

    // 授業を消しても、2つの文は混ざらない。まとめだけを直しても、その日の振り返りは残る
    lesson(w, '');
    assert.equal(summaryOf(w), SUMMARY);
    w.ok('saveWeeklySummary', MONDAY, '直したまとめ', PLAN);
    lesson(w, '学活');
    assert.deepEqual([summaryOf(w), dailyOf(w)], ['直したまとめ', '運動会は晴れた。']);
  });

  test('「あとで書く」を押しても、週まとめが、その日の振り返りに変わらない' + name, () => {
    const w = onSunday(world(isOld));
    lesson(w, '学活');
    w.ok('deferReflection', SUNDAY, PLAN);
    assert.deepEqual([summaryOf(w), dailyOf(w), pendingOf(w)], [SUMMARY, '', ['保留']]);
  });

  test('週まとめを作り直すとき、前のまとめを「日曜日の振り返り」としてAIへ送らない' + name, () => {
    const w = onSunday(world(isOld));
    lesson(w, '学活');
    Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: 'KEY-FOR-TEST' });
    w.world.google.geminiResponder = () => 'AIのまとめ';
    const prompt = () => JSON.stringify(w.world.google.geminiCalls.at(-1).body);

    w.ok('generateWeeklySummary', MONDAY, true, PLAN);
    assert.doesNotMatch(prompt(), /小数でつまずく/);
    assert.deepEqual([summaryOf(w), dailyOf(w)], ['AIのまとめ', '']);

    // その日の振り返りは送る
    w.ok('saveDailyReflection', SUNDAY, '運動会は晴れた。', '完了', PLAN, ['']);
    w.ok('generateWeeklySummary', MONDAY, true, PLAN);
    assert.match(prompt(), /運動会は晴れた/);
    assert.doesNotMatch(prompt(), /AIのまとめ/);
    assert.deepEqual([summaryOf(w), dailyOf(w)], ['AIのまとめ', '運動会は晴れた。']);
  });
}

test('日曜日の振り返りだけがあるときは、週まとめは空。ほかの曜日の、状態の無い文は、その日の振り返り', () => {
  const w = onSunday(outsideWorld());
  lesson(w, '学活');
  w.ok('saveDailyReflection', SUNDAY, '運動会は晴れた。', '保留', PLAN, ['']);
  assert.deepEqual([summaryOf(w), dailyOf(w)], ['', '運動会は晴れた。']);

  w.put(FRIDAY, '振り返り', '手で書いた文');
  assert.equal(w.ok('getReflectionContext', FRIDAY, PLAN).reflection, '手で書いた文');
  w.ok('deferReflection', FRIDAY, PLAN);
  assert.equal(w.get(FRIDAY, '振り返り'), '手で書いた文');
});

test('週まとめを空にして保存すると、欄も空になる。その日の振り返りがあれば、それは残る', () => {
  const w = onSunday(world(false));
  assert.equal(w.get(SUNDAY, '振り返り'), '【週まとめ】\n' + SUMMARY);
  w.ok('saveWeeklySummary', MONDAY, '', PLAN);
  assert.equal(w.get(SUNDAY, '振り返り'), '');

  lesson(w, '学活');
  w.ok('saveDailyReflection', SUNDAY, '運動会は晴れた。', '完了', PLAN, ['']);
  w.ok('saveWeeklySummary', MONDAY, SUMMARY, PLAN);
  w.ok('saveWeeklySummary', MONDAY, '', PLAN);
  assert.deepEqual([summaryOf(w), dailyOf(w)], ['', '運動会は晴れた。']);
});

test('画面も同じ分け方。手元の控えから開くとき、週まとめを、その日の振り返りとして出さない', () => {
  const openSunday = (reflection, reflectionStatus, dayIndex = 6) => {
    const doc = createDocument('');
    const app = bootClient({
      document: doc, extraFiles: ['App_Js_04_Reflection.html'],
      serverMethods: ['getTodayReflectionStatus', 'getReflectionContext']
    });
    app.run(scriptBody('App_Js_04_Reflection.html'));
    const swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
    setWeek(app, '2026/08/17', makeDays().map((day, i) => (i === dayIndex ? { ...day, reflection, reflectionStatus } : day)));
    app.run('p2CacheWeek(STATE.weekData);');
    app.run(`openReflectionWizard("2026/08/${17 + dayIndex}", {});`);
    return swal.asked.at(-1).html;
  };
  const INTERVIEW = /Q1\. 予定との変更点/;
  const old = openSunday(SUMMARY, '');
  assert.match(old, INTERVIEW);
  assert.doesNotMatch(old, /小数でつまずく/);
  assert.match(openSunday('【週まとめ】\n' + SUMMARY, ''), INTERVIEW);
  assert.match(openSunday('運動会は晴れた。', '完了'), /運動会は晴れた。<\/textarea>/);
  assert.match(openSunday('運動会は晴れた。\n\n【週まとめ】\n' + SUMMARY, ''), /運動会は晴れた。<\/textarea>/);
  assert.match(openSunday('手で書いた文', '', 1), /手で書いた文<\/textarea>/);
});
