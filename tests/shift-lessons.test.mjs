import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bootClient, makeDays, setWeek } from './helpers/webapp-sandbox.mjs';
import { outsideWorld, MONDAY, PLAN, UNITS } from './helpers/outside-changes.mjs';

// 「単元をずらす」（shiftSubjectLessons）を、画面が送るとおりの形で動かす検査。
//
// 画面の日付の欄は 2026-12-21 の形で送る。サーバーは 2026/12/21 の形しか読まなかったので、
// 画面からは、いつも「日付形式が不正です」で終わっていた。

const FRIDAY = '2026/12/25';
const dash = date => date.replace(/\//g, '-');
const DAYS = ['2026/12/21', '2026/12/22', '2026/12/23', '2026/12/24', '2026/12/25'];
const FREE = '─── タスク ───';

/** 週の中の、教科の入ったコマを [日付, 校時, 教科, 単元, 学習内容] で返す。 */
const lessons = (w, pick = () => true) => DAYS.flatMap(date => [1, 2, 3, 4, 5, 6].map(n => [
  date, n, w.get(date, `${n}校時`), w.get(date, `単元${n}`), w.get(date, `学習内容${n}`)]))
  .filter(row => row[2] && pick(row));
const units = (w, subject) => lessons(w, row => row[2] === subject).map(row => row[3]);
const shift = (w, subject, direction, count, renumber, start = MONDAY, end = FRIDAY) =>
  w.ok('shiftSubjectLessons', subject, dash(start), dash(end), direction, count, { renumber });

/** 国語のコマに、番号のついた単元と学習内容を入れた週。 */
function worldWithUnits(options) {
  const w = outsideWorld(options);
  let n = 0;
  lessons(w, row => row[2] === '国語').forEach(([date, period]) => {
    n++;
    w.put(date, `単元${period}`, `ごんぎつね ${n}/9`);
    w.put(date, `学習内容${period}`, `内容${n}`);
  });
  w.count = n;
  w.world.userCache.clear();
  w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'accept' });
  assert.equal(w.check().count, 0);
  return w;
}

test('画面は、日付の欄の値（2026-12-21 の形）をそのまま送る', () => {
  const plan = fs.readFileSync('App_Js_02_Plan.html', 'utf8');
  assert.match(plan, /id="shiftStart" type="date"/);
  assert.match(plan, /\.shiftSubjectLessons\(params\.subject, params\.start, params\.end, params\.direction, params\.count,\s+\{ renumber: params\.renumber,/);
});

test('教科の候補には、分け合うセルの教科を1つずつ出す（行事は出さない）', () => {
  const app = bootClient();
  app.STATE.masterData = { subjects: ['算数', '図画工作'] };
  app.STATE.weekData = { days: [{ periods: [{ subject: '国語1/2 社会1/2' }, { subject: '図工' }, { subject: '理科2/3 行事1/3' }, { subject: '行事' }, { subject: '' }, null] }] };
  assert.deepEqual([...app.run('collectShiftSubjects()')], ['国語', '図画工作', '理科', '社会', '算数'].sort());
});

/** 2026/08/17（月）の週を出した画面。きょうは today。 */
function openShift(today = '2026-08-17T10:00') {
  const app = bootClient({ protectedOverrides: true, serverMethods: ['shiftSubjectLessons'] });
  app.context.Date = class extends Date { constructor(...args) { super(...(args.length ? args : [today])); } };
  setWeek(app, '2026/08/17', makeDays());
  return app;
}

test('はじめに入っている期間は、出ている週の月〜金曜。今週なら、きょうから（もう終わった授業は動かさない）', () => {
  const periodOn = today => {
    const app = openShift(today);
    let html = '';
    app.context.Swal.fire = options => { html = options.html; return Promise.resolve({}); };
    app.run('toggleEditMode(); showShiftLessonModal();');
    return ['shiftStart', 'shiftEnd'].map(id => html.match(new RegExp(`id="${id}"[^>]* value="([^"]*)"`))[1]);
  };
  assert.deepEqual(periodOn('2026-08-19T10:00'), ['2026-08-19', '2026-08-21']);
  assert.deepEqual(periodOn('2026-08-21T10:00'), ['2026-08-21', '2026-08-21']);
  for (const today of ['2026-08-12T10:00', '2026-08-17T10:00', '2026-08-22T10:00', '2026-08-26T10:00']) {
    assert.deepEqual(periodOn(today), ['2026-08-17', '2026-08-21'], today);
  }
});

test('ずらし終わるまでは編集に入れず、終われば（失敗しても）週を読み直して、また編集できる', async () => {
  const endings = [
    ['success', call => call.handlers.ok({ success: true, shifted: 3, discarded: 0, message: 'ずらしました' })],
    ['warning', call => call.handlers.ok({ success: true, shifted: 0, discarded: 0, message: 'コマが見つかりませんでした' })],
    ['error', call => call.handlers.ok({ success: false, error: 'だめでした' })],
    ['error', call => call.handlers.fail(new Error('切れました'))]
  ];
  for (const [toast, finish] of endings) {
    const app = openShift();
    app.run(`runShiftLessons({ subject: '国語', start: '2026-08-17', end: '2026-08-21', direction: 'back', count: 1, renumber: true });`);
    await new Promise(resolve => setImmediate(resolve)); // 書いた内容がすべて入っているかを確かめてから、頼む
    const call = app.inflight.at(-1);
    assert.equal(call.name, 'shiftSubjectLessons');
    app.run('toggleEditMode();');
    assert.equal(app.STATE.editMode, false);
    finish(call);
    assert.ok(app.toasts.some(([kind]) => kind === toast), JSON.stringify(app.toasts));
    assert.equal(app.toasts.some(([kind]) => kind === 'success'), toast === 'success');
    const read = app.inflight.at(-1);
    assert.equal(read.name, 'getWeeklyPlanDataV2');
    read.handlers.ok({ success: true, mondayDateStr: '2026/08/17', days: makeDays({ tag: 'ずらしたあと' }), revision: 'r2' });
    assert.match(app.STATE.weekData.days[0].periods[0].unit, /^ずらしたあと/);
    app.run('toggleEditMode();');
    assert.equal(app.STATE.editMode, true);
  }
});

test('後ろ・前のどちらへも、単元と学習内容が組で動き、あふれた分を数えて知らせる', () => {
  const back = worldWithUnits();
  const others = JSON.stringify(lessons(back, row => row[2] !== '国語'));
  const n = back.count;
  assert.ok(n >= 4, '足場の確かめ：国語のコマが足りません');
  const result = shift(back, '国語', 'back', 1, false);
  assert.equal(result.shifted, n);
  assert.equal(result.discarded, 1);
  assert.deepEqual(units(back, '国語'), ['', ...Array.from({ length: n - 1 }, (_, i) => `ごんぎつね ${i + 1}/9`)]);
  assert.deepEqual(lessons(back, row => row[2] === '国語').map(row => row[4]), ['', ...Array.from({ length: n - 1 }, (_, i) => `内容${i + 1}`)]);
  assert.equal(JSON.stringify(lessons(back, row => row[2] !== '国語')), others, 'ほかの教科まで動いています');
  assert.equal(back.check().count, 0, 'アプリでずらしたのに「アプリの外で変わった」と出ています');

  const forward = worldWithUnits();
  assert.equal(shift(forward, '国語', 'forward', 2, false).discarded, 2);
  assert.deepEqual(units(forward, '国語'), [...Array.from({ length: n - 2 }, (_, i) => `ごんぎつね ${i + 3}/9`), '', '']);

  const same = worldWithUnits(); // 日付が / の形でも、いままでどおり動く
  assert.equal(same.ok('shiftSubjectLessons', '国語', MONDAY, FRIDAY, 'back', 1, {}).shifted, n);
  for (const bad of ['', '2026-13', 'きょう', null]) {
    assert.equal(same.call('shiftSubjectLessons', '国語', bad, dash(FRIDAY), 'back', 1, {}).success, false);
  }
});

test('ずらす前の内容は復元ポイントから戻せる。切り捨てたものは、何かを知らせる', () => {
  const w = worldWithUnits();
  const before = w.texts(PLAN);
  const points = () => w.ok('listRestorePointsFromWeb', 50).items.filter(item => /単元をずらす前/.test(item.label));
  const result = shift(w, '国語', 'back', 2, true);
  const lost = [w.count - 1, w.count].map(i => `ごんぎつね ${i}/9`).join('、');
  assert.ok(result.message.includes(`あふれた2コマ分の入力は切り捨てられました（${lost}）。ずらす前の内容は、復元ポイントに残っています。`), result.message);
  assert.notDeepEqual(w.texts(PLAN), before);
  assert.equal(points().length, 1);
  w.ok('restoreWeekSnapshotFromWeb', points()[0].id);
  assert.deepEqual(w.texts(PLAN), before);

  // 何も書きかわらないときは作らない。2週にまたがれば、2つ
  const quiet = worldWithUnits();
  quiet.ok('shiftSubjectLessons', '図工', dash(DAYS[1]), dash(DAYS[1]), 'back', 1, {});
  shift(quiet, '国語', 'back', 1, false, MONDAY, '2027/01/01');
  assert.deepEqual(quiet.ok('listRestorePointsFromWeb', 50).items.filter(item => /ずらす前/.test(item.label)).length, 2);

  // 何か月ぶんもずらすときは残さない（ほかの日の復元ポイントを押し出さない）。残していないものを、残したと言わない
  const long = worldWithUnits();
  const mondays = Array.from({ length: 7 }, (_, i) => new Date(2027, 0, 4 + 7 * i)).map(d => `2027/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`);
  mondays.forEach((monday, i) => { long.put(monday, '1校時', '国語'); long.put(monday, '単元1', `ごんぎつね ${i + 1}/9`); });
  long.world.userCache.clear();
  const far = shift(long, '国語', 'forward', 6, false, mondays[0], mondays[6]);
  assert.match(far.message, /切り捨てられました（ごんぎつね 1\/9、ごんぎつね 2\/9、ごんぎつね 3\/9、ごんぎつね 4\/9、ごんぎつね 5\/9 など）。書きかわる週が多いため、ずらす前の復元ポイントは作っていません。$/);
  assert.deepEqual(mondays.map(monday => long.get(monday, '単元1')), ['ごんぎつね 7/9', '', '', '', '', '', '']);
  assert.deepEqual(long.ok('listRestorePointsFromWeb', 50).items.filter(item => /ずらす前/.test(item.label)), []);
  assert.doesNotMatch(shift(long, '図工', 'back', 1, false).message, /復元ポイント/, '何も書きかわらないのに、作っていないと言っています');
});

test('行の順ではなく、日付の順にずらす。同じ日付の行が2つあるときは、画面に出ている上の行だけ', () => {
  const rowsOf = w => w.sheet(PLAN).grid;
  const byHand = {
    '新しい日を上にして並べかえた': (w, date) => {
      const [heading, ...rows] = rowsOf(w);
      w.sheet(PLAN).grid = [heading, ...rows.sort((a, b) => b[date] - a[date])];
    },
    '抜けていた日を、いちばん下に足した': w => rowsOf(w).push(...rowsOf(w).splice(w.rowOf('2026/12/22'), 1)),
    '同じ日付の行が、もう1つ下にある': w => {
      const row = w.rowOf('2026/12/22');
      rowsOf(w).splice(row + 1, 0, rowsOf(w)[row].slice());
    }
  };
  const normal = worldWithUnits();
  shift(normal, '国語', 'back', 1, false);
  for (const [name, edit] of Object.entries(byHand)) {
    const w = worldWithUnits();
    edit(w, w.column(PLAN, '日付'));
    w.world.userCache.clear();
    assert.equal(shift(w, '国語', 'back', 1, false).shifted, w.count, name);
    assert.deepEqual(units(w, '国語'), units(normal, '国語'), name);
  }

  // 復元ポイントに残るのも、画面に出ている上の行
  const w = worldWithUnits();
  byHand['同じ日付の行が、もう1つ下にある'](w);
  rowsOf(w)[w.rowOf('2026/12/22') + 1][w.column(PLAN, '行事')] = '下の行の行事';
  w.world.userCache.clear();
  const before = w.texts(PLAN);
  shift(w, '国語', 'back', 1, false);
  w.ok('restoreWeekSnapshotFromWeb', w.ok('listRestorePointsFromWeb', 50).items.find(item => /ずらす前/.test(item.label)).id);
  assert.deepEqual(w.texts(PLAN), before);
});

test('ずらす前の内容を残せないときは、ずらさずに止まる', () => {
  const w = worldWithUnits();
  const before = w.texts(PLAN);
  const google = w.world.google;
  const real = google.fetch;
  let refused = 0;
  google.fetch = function (url, options) {
    if (!/_週案_復元ポイント.*:append/.test(decodeURIComponent(url))) return real.call(this, url, options);
    refused++;
    throw new Error('Exception: Address unavailable');
  };
  const answer = w.call('shiftSubjectLessons', '国語', dash(MONDAY), dash(FRIDAY), 'back', 1, {});
  google.fetch = real;
  assert.ok(refused > 0, '足場の確かめ：復元ポイントを作っていません');
  assert.equal(answer.success, false);
  assert.deepEqual(w.texts(PLAN), before);
});

test('番号の振り直しで、単元マスタの文は新しい番号のものになる。先生が書きかえた学習内容は、授業といっしょに動く', () => {
  const w = worldWithUnits();
  const kokugo = () => lessons(w, row => row[2] === '国語');
  // 1時間目が2回入っていて、そのあとの番号が1つずつおくれている
  const written = [['1/4', '全文を読む'], ['1/4', '全文を読む'], ['2/4', '場面を分ける（グループで）'], ['3/4', '']];
  assert.ok(kokugo().length > written.length, '足場の確かめ：国語のコマが足りません');
  kokugo().forEach(([date, n], i) => {
    w.put(date, `単元${n}`, written[i] ? `ごんぎつね ${written[i][0]}` : '');
    w.put(date, `学習内容${n}`, written[i] ? written[i][1] : '');
  });
  w.world.userCache.clear();
  w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'accept' });
  shift(w, '国語', 'back', 1, true);
  assert.deepEqual(kokugo().slice(0, 5).map(row => row.slice(3)), [['', ''],
    ['ごんぎつね 1/4', '全文を読む'], ['ごんぎつね 2/4', '場面を分ける'], ['ごんぎつね 3/4', '場面を分ける（グループで）'], ['ごんぎつね 4/4', '感想を書く']]);
  assert.equal(w.check().count, 0);
});

test('番号の振り直しは、始まりの日より前の授業に続く番号になる', () => {
  const w = worldWithUnits();
  const [first, second] = lessons(w, row => row[2] === '国語');
  assert.notEqual(first[0], second[0], '足場の確かめ：2コマが同じ日にあります');
  const start = second[0];
  shift(w, '国語', 'back', 1, true, start);
  const after = lessons(w, row => row[2] === '国語' && row[0] >= start).map(row => row[3]);
  assert.equal(after[0], '');
  assert.match(after[1], /^ごんぎつね 2\//);
  assert.equal(lessons(w, row => row[2] === '国語')[0][3], first[3], '始まりの日より前が動いています');
});

test('空き時間のコマは動かさず、そこへ単元を入れることもしない', () => {
  const w = worldWithUnits();
  const [date, period] = lessons(w, row => row[2] === '国語')[1];
  const content = `書写\n${FREE}\n・丸つけ`;
  w.saveWeek(days => {
    const cell = days[DAYS.indexOf(date)].periods[period - 1];
    cell.unit = '書写の時間'; cell.content = content;
  });
  const before = units(w, '国語').filter((_, i) => i !== 1);
  const result = shift(w, '国語', 'back', 1, false);
  assert.equal(result.shifted, w.count - 1);
  assert.deepEqual([w.get(date, `単元${period}`), w.get(date, `学習内容${period}`)], ['書写の時間', content]);
  assert.deepEqual(units(w, '国語').filter((_, i) => i !== 1), ['', ...before.slice(0, -1)]);
});

test('1コマを分け合うセルの単元は、その教科をずらすときだけ動く', () => {
  const setCell = (w, subject, unit) => w.saveWeek(days => {
    days[1].periods[1] = { subject, unit, content: `${unit}の内容` };
  });
  const cell = w => [w.get(DAYS[1], '2校時'), w.get(DAYS[1], '単元2')];

  // どちらの教科にも単元マスタがある → 単元は、自動入力が選ぶ教科（分数が同じなら先に書いた教科）のもの
  const both = worldWithUnits();
  setCell(both, '算数1/2 国語1/2', '小数の復習');
  shift(both, '国語', 'back', 1, false);
  assert.deepEqual(cell(both), ['算数1/2 国語1/2', '小数の復習'], '国語をずらしたのに、算数の単元が動いています');
  assert.ok(!units(both, '国語').some(unit => /小数/.test(unit)));
  shift(both, '算数', 'back', 1, false);
  assert.notEqual(cell(both)[1], '小数の復習');
  assert.ok(units(both, '算数').includes('小数の復習'));

  // 相手が行事なら、国語のコマとして動く
  const event = worldWithUnits();
  setCell(event, '国語1/3 行事2/3', 'ごんぎつね 7/9');
  const result = shift(event, '国語', 'forward', 1, false);
  assert.equal(result.shifted, event.count + 1);
  assert.notEqual(cell(event)[1], 'ごんぎつね 7/9');
  assert.ok(lessons(event).some(row => row[3] === 'ごんぎつね 7/9'));

  // 単元マスタが空でも、書いてある単元は、分数の大きい教科のものとして1回だけ動く
  const empty = worldWithUnits();
  empty.sheet(UNITS).grid.splice(1);
  empty.world.userCache.clear();
  setCell(empty, '社会1/3 理科2/3', '雪どけ');
  shift(empty, '社会', 'back', 1, false);
  assert.equal(cell(empty)[1], '雪どけ');
  shift(empty, '理科', 'back', 1, false);
  assert.notEqual(cell(empty)[1], '雪どけ');
});

test('時間帯が日本でないスプレッドシートでも、画面で選んだ日の中だけがずれる', () => {
  for (const oldZone of ['Etc/GMT', 'Australia/Sydney']) {
    const w = outsideWorld({ oldZone });
    const before = lessonsByApp(w);
    const result = w.ok('shiftSubjectLessons', '国語', dash(MONDAY), dash(MONDAY), 'back', 1, { renumber: false });
    const after = lessonsByApp(w);
    const kokugo = before[0].filter(period => period[0] === '国語').length;
    assert.equal(result.shifted, kokugo, oldZone);
    assert.deepEqual(after.slice(1), before.slice(1), `${oldZone}: 選んでいない日まで動いています`);
  }
});
/** アプリの画面に出る週の内容 [日][校時] = [教科, 単元]。 */
const lessonsByApp = w => w.ok('getWeeklyPlanDataV2', MONDAY).days.map(day => day.periods.map(period => [period.subject, period.unit]));

test('週案のシートの名前は、いまも PLAN のまま（足場の確かめ）', () => {
  assert.ok(outsideWorld({ prepared: false }).titles().includes(PLAN));
});
