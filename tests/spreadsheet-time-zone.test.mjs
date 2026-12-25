// スプレッドシートの時間帯が日本でないときの検査
// （18_SheetsApi.gs の日付の読み書きと、22_OutsideReview.gs の ocSettleDates_）。
//
// API で時間帯を渡さずに作ったスプレッドシートは、日本からでも世界標準時（Etc/GMT）になる。
// 前の版は「日本の0時」をその時間帯の壁時計で書いていたので、アプリでは正しい日付でも、
// シートには1日前の日付が見えていた。そのままだと、シートを直接なおす人やAIが、となりの日を直す。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, createTeacher, fireTrigger, serialFromYmd } from './helpers/gas-runtime.mjs';
import { outsideWorld, oldSerial, EMAIL, MONDAY, PLAN } from './helpers/outside-changes.mjs';

const ZONES = ['Etc/GMT', 'America/Los_Angeles', 'Asia/Shanghai', 'Australia/Sydney'];
const THU = '2026/12/24';
const FRI = '2026/12/25';
const NOTE = /スプレッドシートの日付が1日ずれて見えていたのを、アプリと同じ日付に直しました/;

const dateCells = w => w.sheet(PLAN).grid.slice(1).map(row => row[w.column(PLAN, '日付')]);
const otherTexts = w => w.texts(PLAN).map(row => row.filter((_, index) => index !== w.column(PLAN, '日付')));
const undo = (w, day) => w.resolve({ scope: 'day', date: day.date, sig: day.sig, action: 'undo' });
const weekOf = w => w.ok('getWeeklyPlanDataV2', MONDAY).days;
/** 日付の列に数で入っている行のうち、曜日の列と合わないもの（シートを見る人やAIには、別の日に見える）。 */
const mismatched = w => w.sheet(PLAN).grid.slice(1).filter(row => {
  const day = '日月火水木金土'.charAt((Math.floor(row[w.column(PLAN, '日付')]) + 6) % 7);
  return day !== row[w.column(PLAN, '曜日')];
}).length;

test('足場の確かめ：前の版が書いた日付は、日本より遅れている時間帯では、シートに1日前と見える', () => {
  assert.equal(oldSerial(serialFromYmd(2026, 12, 24), 'Asia/Tokyo'), serialFromYmd(2026, 12, 24));
  assert.equal(oldSerial(serialFromYmd(2026, 12, 24), 'Etc/GMT'), serialFromYmd(2026, 12, 23) + 15 / 24);
  assert.equal(oldSerial(serialFromYmd(2026, 12, 24), 'Australia/Sydney'), serialFromYmd(2026, 12, 24) + 2 / 24);
  assert.equal(mismatched(outsideWorld()), 0);
  assert.ok(mismatched(outsideWorld({ oldZone: 'Etc/GMT' })) > 300);
});

for (const zone of ZONES) {
  test(`${zone}：前の版が書いた日付も、直す前から、アプリでは同じ日に読める`, () => {
    assert.deepEqual(weekOf(outsideWorld({ oldZone: zone })), weekOf(outsideWorld()));
  });

  test(`${zone}：はじめて調べたとき、シートの日付をアプリと同じ日にそろえる。中身は変えない`, () => {
    const w = outsideWorld({ oldZone: zone });
    const before = otherTexts(w);
    const week = weekOf(w);
    const answer = w.check();

    assert.deepEqual(answer.days, []);
    assert.equal(answer.notes.filter(note => NOTE.test(note)).length, zone === 'Australia/Sydney' ? 0 : 1);
    assert.ok(dateCells(w).every(Number.isInteger));
    assert.equal(mismatched(w), 0);
    assert.deepEqual(otherTexts(w), before);
    assert.deepEqual(weekOf(w), week);

    const again = w.check();
    assert.deepEqual([again.days, again.notes], [[], []]);
  });

  test(`${zone}：ふつうに保存しても「変わった」と言わない。外で変わった所は、正しい日で分かって戻せる`, () => {
    const w = outsideWorld({ oldZone: zone });
    w.check();
    w.saveWeek(days => { days[3].event = '大そうじ'; days[4].periods[0].unit = '小数 2/3'; });
    assert.deepEqual(w.check().days, []);

    w.put(THU, '行事', 'AIの書いた行事');
    const { days } = w.check();
    assert.deepEqual(days.map(day => day.date), [THU]);
    assert.equal(weekOf(w)[3].event, 'AIの書いた行事');
    undo(w, days[0]);
    assert.equal(w.get(THU, '行事'), '大そうじ');
    assert.equal(w.get(FRI, '行事'), '終業式');
    assert.deepEqual(w.check().days, []);
  });

  test(`${zone}：消えた日を元に戻すと、その日ちょうどの日付で、もとの場所に入る`, () => {
    const w = outsideWorld({ oldZone: zone });
    w.check();
    const before = w.texts(PLAN);
    w.sheet(PLAN).grid.splice(w.rowOf(THU), 1);
    const { days } = w.check();
    assert.deepEqual(days.map(day => day.date), [THU]);
    undo(w, days[0]);
    assert.deepEqual(w.texts(PLAN), before);
  });

  test(`${zone}：自動投稿は待たず、日本時間の表と同じ文になる。はじめて調べる前でも後でも`, () => {
    const post = (oldZone, checkFirst) => {
      const w = outsideWorld({ oldZone });
      if (checkFirst) w.check();
      w.world.now = new Date(2026, 11, 24, 16, 0, 0).getTime();
      w.world.courses.set(EMAIL, [{ id: 'COURSE-1', name: '4年2組' }]);
      w.ok('saveAppSettings', { ...w.call('getAppSettings'), courseName: '4年2組', postHour: '16' });
      w.saveWeek(days => { days[3].homework = '計算ドリル'; });
      fireTrigger(w.world, w.world.triggers.find(item => item.handler === 'postScheduleToClassroom'));
      return w.world.announcements.map(item => item.announcement.text);
    };
    const expected = post('', true);
    assert.equal(expected.length, 1);
    assert.match(expected[0], /終業式[\s\S]*計算ドリル/);
    assert.deepEqual(post(zone, false), expected);
    assert.deepEqual(post(zone, true), expected);
  });
}

test('新しく作るデータベースは、日本の時間帯になる', () => {
  const world = createWorld();
  const teacher = createTeacher(world, EMAIL);
  assert.equal(world.google.spreadsheets.get(teacher.spreadsheetId).timeZone, 'Asia/Tokyo');
});

test('日付をそろえる前に作った完全バックアップも、つなぎ直せば同じ日に読める', () => {
  const w = outsideWorld({ oldZone: 'Etc/GMT' });
  const week = weekOf(w);
  const { backup } = w.ok('createFullBackupFromWeb', '手動');
  assert.equal(w.world.google.spreadsheets.get(backup.id).timeZone, 'Etc/GMT');
  w.ok('linkMyDatabase', backup.id);
  assert.deepEqual(weekOf(w), week);
});

test('時刻つきで打たれた日付は、だまって、その日ちょうどの日付にする', () => {
  const w = outsideWorld();
  const row = w.rowOf(THU);
  w.setCell(PLAN, row, w.column(PLAN, '日付'), serialFromYmd(2026, 12, 24) + 0.375);
  const answer = w.check();
  assert.deepEqual([answer.days, answer.notes], [[], []]);
  assert.equal(w.rowOf(THU), row);
});

test('日付が数式の行には手を付けない。直せなくても、見くらべは続け、開くたびに試さない', () => {
  const w = outsideWorld({ oldZone: 'Etc/GMT' });
  const sheet = w.sheet(PLAN);
  const column = w.column(PLAN, '日付') + 1;
  sheet.grid.slice(1).forEach((row, index) => { sheet.formulas[`${index + 2},${column}`] = '=ONCE()'; });
  const before = dateCells(w);

  assert.deepEqual(w.check().notes, []);
  assert.deepEqual(dateCells(w), before);
  w.saveWeek(days => { days[3].event = '大そうじ'; });
  assert.deepEqual(w.check().days, []);

  assert.equal(w.lastFetches, 1);

  const row = before.indexOf(oldSerial(serialFromYmd(2026, 12, 24), 'Etc/GMT')) + 1;
  w.setCell(PLAN, row, w.column(PLAN, '行事'), 'AIの書いた行事');
  assert.deepEqual(w.check().days.map(day => day.date), [THU]);
});

test('日付の列が保護されていて直せなくても、見くらべと「元に戻す」はできる', () => {
  const w = outsideWorld({ oldZone: 'Etc/GMT' });
  const letter = String.fromCharCode(65 + w.column(PLAN, '日付'));
  w.world.google.failNext = (url, options) => {
    const ranges = (JSON.parse(options.payload || '{}').data || []).map(item => item.range);
    return ranges.some(range => range.startsWith(`'${PLAN}'!${letter}`))
      ? { code: 400, body: { error: { message: 'You are trying to edit a protected cell or object.' } } } : null;
  };
  const before = dateCells(w);
  assert.deepEqual(w.check().notes, []);
  assert.deepEqual(dateCells(w), before);

  const row = before.indexOf(oldSerial(serialFromYmd(2026, 12, 24), 'Etc/GMT')) + 1;
  w.setCell(PLAN, row, w.column(PLAN, '宿題'), 'AIの書いた宿題');
  const { days } = w.check();
  assert.deepEqual(days.map(day => day.date), [THU]);
  undo(w, days[0]);
  assert.equal(w.sheet(PLAN).grid[row][w.column(PLAN, '宿題')], '漢字ドリル');
  assert.deepEqual(w.check().days, []);
});
