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
// 週案の保存は、画面に出ている学級ではなく、書いた学級のシートへ入る（tests/save-in-its-class.test.mjs）。

const WRITES = {
  applyTimetableToWeek: shown => ['2027/01/11', shown],
  processBulkTransferWithExclusion: shown => [{}, shown],
  batchAutoFillFromWeek: shown => [MONDAY, shown],
  shiftSubjectLessons: shown => ['国語', '2026-12-21', '2026-12-25', 'back', 1, { shownSheetName: shown }],
  applyExtractedEventsFromWeb: shown => [[{ date: '2026-12-28', content: '大そうじ', type: 'event' }], shown],
  saveDailyReflection: shown => ['2026/12/24', 'よく話を聞けた。', '完了', shown],
  deferReflection: shown => ['2026/12/23', shown],
  saveWeeklySummary: shown => [MONDAY, '算数の復習を入れる。', shown],
  generateWeeklySummary: shown => [MONDAY, true, shown],
  prepareNextWeekFromWeb: shown => [shown],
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
  // 週まとめをAIに頼めるようにする
  Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: 'KEY-FOR-TEST' });
  w.world.google.geminiResponder = () => 'AIのまとめ';
  // 次の週（12/28〜）の下準備に、入れるものがあるようにする（はじめから入れてある冬休みをずらす）
  w.ok('saveVacationDatesFromWeb', { winterStart: '2027-01-02', winterEnd: '2027-01-03' });
  w.ok('saveWeeklyPrepSettings', { weekday: 5, hour: 6, usual: true, usualTexts: [['', '音読', '']] });

  const plans = () => [w.texts(PLAN), w.texts(second)];
  const before = plans();
  for (const [name, args] of Object.entries(WRITES)) {
    const answer = callFunction(w.world, EMAIL, name, args(PLAN));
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
    const answer = callFunction(w.world, EMAIL, name, args(second));
    assert.ok(answer.ok && answer.value.success !== false, `${name}: ${answer.error || answer.value.error}`);
    assert.deepEqual(w.texts(PLAN), first, `${name}：前の学級まで書いています`);
    assert.notDeepEqual(w.texts(second), now, `${name}：足場の確かめ：何も書いていません`);
  }
});

test('その学級の週案から数える・写す操作も、画面の学級とちがえば、始めずに止まる', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  const second = w.ok('addClassFromWeb', '2組', 4).classes[1].sheetName;
  const KEPT = ['単元マスタ', '_週案_復元ポイント'];
  const operations = {
    closeUnitsAtTaughtHours: shown => ['理科', ['冬の星'], shown], // 週案に入っていないので、全0時間になる
    reopenClosedUnits: shown => ['理科', ['冬の星'], shown],
    createWeekRestorePointFromWeb: shown => [MONDAY, '手動', shown]
  };
  for (const [name, args] of Object.entries(operations)) {
    w.ok('switchActiveClassFromWeb', second); // 1組を出したままの窓とは、別の窓で
    const before = KEPT.map(w.texts);
    const refused = callFunction(w.world, EMAIL, name, args(PLAN)).value;
    assert.match(refused.error, /学級が「2組」に切り替わっ/, name);
    assert.deepEqual(KEPT.map(w.texts), before, name);
    w.ok('switchActiveClassFromWeb', PLAN);
    w.ok(name, ...args(PLAN));
    assert.notDeepEqual(KEPT.map(w.texts), before, `${name}：足場の確かめ：何も書いていません`);
  }
});

/** 2つめの学級を選んである先生。second はそのシート名。 */
function withSecondClass() {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  w.second = w.ok('addClassFromWeb', '5の1', 5).classes[1].sheetName;
  w.ok('switchActiveClassFromWeb', w.second);
  /** 起動したときに画面へ渡すものが、学級の名前と中身で食いちがっていないこと。どのシートを出しているかを返す。 */
  w.start = () => {
    const { multiClass, weeklyPlan } = w.ok('getAppBootstrapV2', { quick: true });
    assert.equal(weeklyPlan.success, true, weeklyPlan.error);
    assert.equal(multiClass.activeSheet, weeklyPlan.sheetName, '学級の名前と、出している週案が食いちがっています');
    return multiClass.activeSheet;
  };
  return w;
}

test('選んである学級のシートがもう無ければ、「データベース」の学級を出していると答える（食いちがうと、週を移れず、保存もできない）', () => {
  const w = withSecondClass();
  assert.equal(w.start(), w.second);
  w.ok('createMyDatabase', '次の年度');
  w.ok('generateAnnualCalendar', 2026, '2026-04-06');
  assert.equal(w.start(), PLAN);
  assert.equal(w.ok('getMultiClassSettings').activeSheet, PLAN);

  // 出ている学級として、書く操作がすべて通る
  const week = w.ok('getWeeklyPlansV2', [MONDAY]).weeks[0];
  week.days[0].event = '始業式';
  w.ok('saveWeeklyPlanDataProtected', MONDAY, week.days, week.revision, 'web', PLAN);
  w.ok('applyTimetableToWeek', MONDAY, PLAN);
  w.ok('saveGrade', '6', PLAN);
  assert.deepEqual(w.ok('getMultiClassSettings').classes.map(item => item.grade), ['6', '5'], '出ていない学級の学年を変えています');

  // 使わなくなった学級は、設定で消せる。消すまでは、シートが無いことを知らせる
  assert.match(w.check(MONDAY, PLAN).warning, /「5の1」のシート.*「設定」の「複数学級モード」で削除してください/);
  w.ok('deleteClassProtectedFromWeb', w.second);
  assert.equal(w.check(MONDAY, PLAN).warning, '');
});

test('学級のシートを直接消したり、名前を変えたりしても、もう一度読めば出る。名前を戻せば、元の学級にもどる', () => {
  const w = withSecondClass();
  w.start();
  w.sheet(w.second).title = '5年1組';
  const first = w.call('getWeeklyPlansV2', [MONDAY]); // シートの一覧は、しばらく覚えている
  assert.equal(first.success, false, '足場の確かめ：もう新しい一覧を読んでいます');
  assert.match(first.error, /読み書きするシートが見つかりませんでした（消したか、名前が変わったようです）。もう一度お試しください/);
  assert.equal(w.start(), PLAN);
  w.sheet('5年1組').title = w.second;
  assert.equal(w.start(), w.second);
});

test('選んである学級のシートが見つからないあいだは、学年と標準時数も、代わりに出している学級のものを読み書きする', () => {
  const w = withSecondClass();
  const settings = () => {
    const hours = w.ok('getStandardHours').data.find(item => item.subject === '国語').hours;
    assert.equal(w.ok('getHoursSummaries', [MONDAY]).weeks[0].data.find(row => row.subject === '国語').standard, hours, '時数の表の標準時数');
    const grade = w.call('getAppSettings').grade;
    assert.deepEqual([w.ok('getGrade').grade, w.ok('getNewsletterData', MONDAY).grade], [Number(grade), grade]);
    return `${grade}年 国語${hours}時間`;
  };
  const saveHours = (hours, sheetName) =>
    w.ok('saveStandardHours', w.ok('getStandardHours').data.map(item => (item.subject === '国語' ? { ...item, hours } : item)), sheetName);
  assert.equal(settings(), '5年 国語175時間');
  saveHours(170, w.second);
  w.ok('switchActiveClassFromWeb', PLAN);
  w.ok('switchActiveClassFromWeb', w.second);
  assert.equal(settings(), '5年 国語170時間', '学級を切り替えて戻ると、直した時数が消えています');
  const loseSheet = () => {
    w.start();
    w.sheet(w.second).title = '5年1組';
    w.call('getWeeklyPlansV2', [MONDAY]); // 覚えているシートの一覧を、読み直させる
    assert.equal(w.start(), PLAN);
  };
  loseSheet();
  assert.equal(settings(), '4年 国語245時間');

  // 直しても、選んである学級のものは残っている
  w.ok('saveGrade', '2', PLAN);
  assert.equal(settings(), '2年 国語315時間');
  saveHours(300, PLAN);
  assert.equal(settings(), '2年 国語300時間');
  w.sheet('5年1組').title = w.second;
  assert.equal(w.start(), w.second);
  assert.equal(settings(), '5年 国語170時間');
  w.ok('switchActiveClassFromWeb', PLAN);
  assert.equal(settings(), '2年 国語300時間');
  w.ok('switchActiveClassFromWeb', w.second);
  assert.equal(settings(), '5年 国語170時間');

  // もう使わないので消しても、出している学級のものは変わらない
  loseSheet();
  w.ok('deleteClassProtectedFromWeb', w.second);
  assert.equal(settings(), '2年 国語300時間');
});

test('担当学年は、出している学級のものを読む（プロパティにあるのは、選んである学級のもの）', () => {
  const direct = fs.readdirSync('.').filter(file => file.endsWith('.gs')).filter(file => /tGetProp_\(SCRIPT_PROP_GRADE\)/.test(fs.readFileSync(file, 'utf8')));
  // 06 は学年を決めたことがあるかだけを見る。10 は学級の設定そのもの。23 は学級が分かれていないときだけ読む
  assert.deepEqual(direct, ['06_Settings.gs', '10_MultiClass.gs', '23_GuideSheet.gs'], 'usedClassGrade_() を使ってください');
});

test('出している学級のシートの名前が直接変えられた直後でも、どの操作も、別の学級には書かない', () => {
  const w = withSecondClass();
  w.start();
  const week = w.ok('getWeeklyPlansV2', [MONDAY]).weeks[0];
  week.days[0].event = '始業式';
  const before = w.texts(PLAN);
  for (const [name, args] of Object.entries(WRITES)) {
    w.start(); // シートの一覧を覚える
    w.sheet(w.second).title = '5年1組';
    const answer = callFunction(w.world, EMAIL, name, args(w.second, week.days));
    assert.ok(!answer.ok || answer.value.success === false, `${name}：シートが無いのに、できたと答えています`);
    assert.deepEqual(w.texts(PLAN), before, `${name}：別の学級を書きかえています`);
    if (/^clear/.test(name)) assert.match(answer.value.error, /学級が「学級1」に切り替わっ/, 'クリアは、はじめる前に、いまのシートの一覧で確かめる');
    w.sheet('5年1組').title = w.second;
  }
});

test('画面は、学級ごとの内容を書きかえるどの呼び出しにも、出ている学級を添える', () => {
  const client = fs.readdirSync('.').filter(file => /^App_Js_.*\.html$/.test(file))
    .map(file => fs.readFileSync(file, 'utf8')).join('\n');
  // 学年と標準時数はシートではなく設定に書く（tests/class-switched-elsewhere.test.mjs で動かして見る）
  // Classroom への投稿は取り消せない（tests/outside-changes-post.test.mjs）
  for (const name of Object.keys(WRITES).concat('saveWeeklyPlanDataProtected', 'getReflectionContext', 'saveGrade', 'saveStandardHours',
    'postScheduleToClassroomFromWeb', 'proposeTodaySituationFromWeb')) {
    const calls = client.match(new RegExp(`(\\.${name}\\(|'${name}')[^;]*;`, 'g')) || [];
    assert.ok(calls.length > 0, `${name} を呼ぶ所が見つかりません`);
    calls.forEach(call => assert.match(call, /expectedClassSheetName\(\)|sheetName/, call));
  }
});
