// アプリの外で変わった所を見せて、「このままでよい」「元に戻す」を受けつけることの検査
// （21_OutsideChanges.gs・22_OutsideReview.gs）。
//
// シートを直接なおすのは、先生のこともAIのこともある。どちらでも、
//   - 変わった所が、日付と項目で分かる
//   - 「このままでよい」なら、次からは出ない
//   - 「元に戻す」なら、前の中身に戻り、戻す前の中身も残る
//   - ほかの所には、いっさい触れない
import test from 'node:test';
import assert from 'node:assert/strict';
import { serialFromYmd, callFunction } from './helpers/gas-runtime.mjs';
import { outsideWorld, MONDAY, PLAN, UNITS, TASKS, UNIT_ROWS, EMAIL } from './helpers/outside-changes.mjs';

const WED = '2026/12/23';
const THU = '2026/12/24';
const FRI = '2026/12/25';
const cellsOf = day => day.cells.map(cell => `${cell.label}：${cell.before} → ${cell.after}`);
const clean = (answer, message) => {
  assert.equal(answer.count, 0, `${message || ''} ${JSON.stringify([answer.days, answer.tables, answer.headings])}`);
};
/** 本物の Sheets と同じ「画面に打ちこんだときの読み替え」で書く（AIの道具もたいていこの書きかた）。 */
const typeIn = (w, title, row, column, value) =>
  w.world.google.writeValues(w.sheet(title), row + 1, column + 1, [[value]], 'USER_ENTERED');
const typeDay = (w, dateStr, header, value) => typeIn(w, PLAN, w.rowOf(dateStr), w.column(PLAN, header), value);

// ===== はじめて調べるとき =====

test('はじめて開くと、控えと案内を作り、「変わった」とは言わない。中身はそのまま', () => {
  const w = outsideWorld({ prepared: false });
  w.put(THU, '行事', '避難訓練');
  w.sheet(UNITS).grid.push(...UNIT_ROWS.map(row => row.slice()));
  const before = [PLAN, UNITS, TASKS].map(title => w.texts(title));

  clean(w.check());
  assert.deepEqual([PLAN, UNITS, TASKS].map(title => w.texts(title)), before);
  assert.equal(w.titles()[0], 'はじめに読む（直接なおすときのきまり）');
  for (const title of [PLAN, UNITS, TASKS]) {
    assert.equal(w.sheet('_週案_控え_' + title).hidden, true, title + ' の控えが、かくれていません');
  }

  clean(w.check());
  assert.equal(w.lastFetches, 1, '変わった所が無いときは、1回読むだけで終わること（開くたびに待たせないため）');
});

test('起動のときに、控えづくりがこれからかどうかを画面へ伝える（通信はふえない）', () => {
  const w = outsideWorld({ prepared: false });
  w.world.userProps.get(EMAIL)['oc::前に使っていたファイル::' + PLAN] = 'ready';
  const start = () => { const { firstOutsideCheck } = w.ok('getDeferredBootstrapV2'); return [firstOutsideCheck, w.lastFetches]; };
  const [isFirst, fetches] = start();
  assert.equal(isFirst, true);
  w.ok('getOutsideChangesFromWeb', MONDAY); // 週案の控えだけができたところ（つづきは待たずに作る）
  assert.deepEqual(start(), [false, fetches]);
  w.check();
  assert.deepEqual(start(), [false, fetches]);
});

test('数や日付に変わってしまっていた文字の欄は、見えている文字に直してから見張る', () => {
  const w = outsideWorld({ prepared: false });
  typeDay(w, THU, '登校前', '8:15');      // 0.34375 になる
  typeDay(w, THU, '宿題', '10/15');       // 日付になる
  typeDay(w, THU, '持ち物', '30');        // 数になる
  assert.equal(typeof w.get(THU, '登校前'), 'number');
  clean(w.check());
  assert.deepEqual(['登校前', '宿題', '持ち物'].map(header => w.get(THU, header)), ['8:15', '10/15', '30']);
});

test('見張りはじめたあとは、シートに「4-2」「8:15」と打っても、日付や時刻に変わらない', () => {
  const w = outsideWorld();
  typeDay(w, THU, '宿題', '4-2');
  typeDay(w, THU, '登校前', '8:15');
  assert.equal(w.get(THU, '宿題'), '4-2');
  assert.equal(w.get(THU, '登校前'), '8:15');
  const row = w.sheet(UNITS).grid.length;
  typeIn(w, UNITS, row, 1, '1/2');
  assert.equal(w.sheet(UNITS).grid[row][1], '1/2');
  // 日付の列は、日付のまま
  typeIn(w, TASKS, 1, 3, '2026/12/30');
  assert.equal(w.sheet(TASKS).grid[1][3], serialFromYmd(2026, 12, 30));
});

test('数式の入っている欄には手を付けず、書式も変えない', () => {
  const w = outsideWorld({ prepared: false });
  const row = w.rowOf(THU);
  const column = w.column(PLAN, '時程');
  typeIn(w, PLAN, row, column, '=1+1');
  w.check();
  typeIn(w, PLAN, row + 1, column, '=2+3');
  const cell = w.sheet(PLAN).grid[row + 1][column];
  assert.notEqual(typeof cell === 'string' && cell.startsWith('='), true, '数式を入れた列が「書式なしテキスト」になり、数式が文字になりました');
});

test('「時程」が数式のとき、アプリで行事を直して時程が変わっても、「アプリの外で変わった」と言わない', () => {
  const w = outsideWorld({ prepared: false });
  const { grid, formulas } = w.sheet(PLAN);
  const column = w.column(PLAN, '時程');
  const recalculate = () => grid.slice(1).forEach((row, index) => {
    if (!formulas[`${index + 2},${column + 1}`]) return;
    w.setCell(PLAN, index + 1, column, row[w.column(PLAN, '行事')] === '終業式' ? '3時間' : '5時間');
  });
  grid.slice(1).forEach((_, index) => { formulas[`${index + 2},${column + 1}`] = `=IF(E${index + 2}="終業式","3時間","5時間")`; });
  recalculate();
  clean(w.check());

  w.saveWeek(days => { days[2].event = '終業式'; days[3].event = '終業式'; });
  recalculate();
  clean(w.check(), 'アプリで直した行事につられて変わっただけ');
  assert.equal(w.get(THU, '時程'), '3時間');
  assert.equal(Object.keys(formulas).length, grid.length - 1, '数式は、そのまま');
  clean(w.check());
  assert.equal(w.lastFetches, 1, '控えに写してあるので、次からは1回読むだけ');

  // 数式を消して、じかに打ちかえた時程と、その日のほかの変わった所は、いつもどおり知らせる
  delete formulas[`${w.rowOf(THU) + 1},${column + 1}`];
  w.put(THU, '時程', '午前授業');
  w.put(WED, '宿題', '音読');
  w.put(WED, '行事', '');
  grid.splice(w.rowOf(FRI), 1);
  recalculate();
  assert.deepEqual(w.check().days.map(day => [day.date, day.kind, ...day.cells.map(cell => cell.label)]).slice(0, 2),
    [[WED, 'changed', '行事', '宿題'], [THU, 'changed', '時程']]);
  assert.equal(w.check().days[2].kind, 'missing', '行ごと消えた日があっても、調べられる');
});

test('となりへ広がる数式（ARRAYFORMULA など）の結果には書きこまない。数式が #REF! になって全部消えるため', () => {
  const w = outsideWorld({ prepared: false });
  const { grid, formulas, formats } = w.sheet(PLAN);
  const column = w.column(PLAN, '宿題');
  const left = w.column(PLAN, '放課後');
  assert.ok(left < column);
  grid.slice(1).forEach((_, index) => w.setCell(PLAN, index + 1, column, index % 5));
  formulas[`2,${column + 1}`] = '=ARRAYFORMULA(MOD(ROW(A2:A371),5))';
  // 数式より左の欄は、いつもどおり直す
  w.setCell(PLAN, 3, left, serialFromYmd(2026, 4, 2));
  formats[`4,${left + 1}`] = { type: 'DATE', shown: 'md' };
  clean(w.check());
  assert.deepEqual(grid.slice(1, 7).map(row => row[column]), [0, 1, 2, 3, 4, 0]);
  assert.notEqual((formats[`3,${column + 1}`] || {}).type, 'TEXT');
  assert.equal(grid[3][left], '4/2');
  assert.equal(formats[`3,${left + 1}`].type, 'TEXT');
});

test('ほかの週がアプリの外で変わったと分かったら、おぼえていた単元の進みぐあいも捨てる（すんだ時間をすすめない）', () => {
  const w = outsideWorld();
  const next = () => w.ok('getUnitProgressIndexFromWeb', false).subjects['国語'].units[0].nextHour;
  assert.equal(next(), 3);
  w.put('2026/12/28', '単元1', 'ごんぎつね 3/4');
  assert.equal(next(), 3, 'おぼえているあいだは、前のまま');
  w.check();
  assert.equal(next(), 4);
});

test('ほかの処理がデータを使っている間は、待たせずに「あとで」と返す', () => {
  const w = outsideWorld();
  w.put(THU, '行事', 'かわった');
  w.world.locks.user.set(EMAIL, 'ほかの実行');
  const answer = w.call('getOutsideChangesFromWeb', MONDAY);
  assert.equal(answer.success, true);
  assert.equal(answer.busy, true);
});

// ===== 週案 =====

test('変わった所が、日付・項目・前後の中身で分かる。アプリの画面の版とのちがいも分かる', () => {
  const w = outsideWorld();
  const week = w.ok('getWeeklyPlanDataV2', MONDAY);
  w.put(THU, '1校時', '国語2/3 行事1/3');
  w.put(THU, '宿題', '音読');
  w.put('2027/02/03', '行事', '節分の会');
  const answer = w.check();
  assert.equal(answer.count, 2);
  assert.equal(answer.totalCells, 3);
  assert.deepEqual(answer.days.map(day => [day.date, day.dayLabel, day.kind, cellsOf(day)]), [
    [THU, '木', 'changed', ['1校時の教科：国語 → 国語2/3 行事1/3', '宿題：漢字ドリル → 音読']],
    ['2027/02/03', '水', 'changed', ['行事： → 節分の会']]
  ]);
  assert.notEqual(answer.weekRevision, week.revision);
  assert.equal(answer.weekRevision, w.ok('getWeeklyPlanDataV2', MONDAY).revision);
});

test('「このままでよい」を選んだ日だけ、次から出なくなる。シートの中身は変えない', () => {
  const w = outsideWorld();
  w.put(THU, '宿題', '音読');
  w.put('2026/12/25', '行事', '終業式 9:00〜');
  const answer = w.check();
  const before = w.texts(PLAN);
  const next = w.resolve({ scope: 'day', date: THU, sig: answer.days[0].sig, action: 'accept' });
  assert.deepEqual(next.days.map(day => day.date), ['2026/12/25']);
  assert.deepEqual(w.texts(PLAN), before);
  clean(w.resolve({ scope: 'days', sig: next.daysSig, action: 'accept' }));
  clean(w.check());
});

test('「元に戻す」で前の中身に戻り、戻す前の中身は復元ポイントから取り出せる', () => {
  const w = outsideWorld();
  const before = w.texts(PLAN);
  w.put(THU, '宿題', '音読');
  w.put(THU, '1校時', '');
  w.put(THU, '学習内容2', 'AIの書いた内容');
  const changed = w.texts(PLAN);
  const answer = w.check();
  const done = w.resolve({ scope: 'day', date: THU, sig: answer.days[0].sig, action: 'undo' });
  clean(done);
  assert.match(done.message, /元に戻しました/);
  assert.deepEqual(w.texts(PLAN), before);

  const point = w.ok('listRestorePointsFromWeb', 20).items.find(item => /アプリの外で変わった所を戻す前/.test(item.label));
  assert.ok(point, '戻す前の中身を残した復元ポイントがありません');
  w.ok('restoreWeekSnapshotFromWeb', point.id);
  assert.deepEqual(w.texts(PLAN), changed);
  clean(w.check());
});

test('見ている間にさらに変わっていたら、何もせずに新しい内容を返す', () => {
  const w = outsideWorld();
  w.put(THU, '宿題', '音読');
  const answer = w.check();
  w.put(THU, '宿題', '計算ドリル');
  for (const request of [
    { scope: 'day', date: THU, sig: answer.days[0].sig, action: 'undo' },
    { scope: 'days', sig: answer.daysSig, action: 'accept' }
  ]) {
    const next = w.resolve(request);
    assert.equal(next.changed, true);
    assert.equal(w.get(THU, '宿題'), '計算ドリル');
    assert.deepEqual(cellsOf(next.days[0]), ['宿題：漢字ドリル → 計算ドリル']);
  }
});

test('アプリで同じマスを直して保存したら、その中身を先生が決めたものとして扱う', () => {
  const w = outsideWorld();
  w.put(THU, '宿題', '音読');
  w.put(THU, '持ち物', '習字道具');
  w.saveWeek(days => { days[3].homework = '計算ドリル'; });
  assert.deepEqual(w.check().days.map(cellsOf), [['持ち物： → 習字道具']]);
});

test('消えた日の行は、日付の順の場所に戻る（曜日・週の番号・中身も）', () => {
  const w = outsideWorld();
  const grid = w.sheet(PLAN).grid;
  const before = w.texts(PLAN);
  grid.splice(w.rowOf(THU), 2); // 木・金の2行
  const answer = w.check();
  assert.deepEqual(answer.days.map(day => [day.date, day.kind]), [[THU, 'missing'], ['2026/12/25', 'missing']]);
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.deepEqual(w.texts(PLAN), before);
});

test('いちばん上の日・いちばん下の日が消えても戻せる', () => {
  const w = outsideWorld();
  const grid = w.sheet(PLAN).grid;
  const before = w.texts(PLAN);
  const last = grid.length - 1;
  grid.splice(last, 1);
  grid.splice(1, 1);
  const answer = w.check();
  assert.equal(answer.days.length, 2);
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.deepEqual(w.texts(PLAN), before);
});

test('土日の行を全部消されても、待たせずに戻せる（何十か所でも、行を足す通信は1回）', () => {
  const w = outsideWorld();
  const before = w.texts(PLAN);
  const dayColumn = w.column(PLAN, '曜日');
  const sheet = w.sheet(PLAN);
  const weekends = sheet.grid.filter(row => ['土', '日'].includes(row[dayColumn])).length;
  sheet.grid = sheet.grid.filter(row => !['土', '日'].includes(row[dayColumn]));
  const answer = w.check();
  assert.equal(answer.totalDays, weekends);
  assert.ok(weekends > 100);
  const { log } = w.world.google;
  const from = log.length;
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.equal(log.slice(from).filter(item => item.payload.includes('insertDimension')).length, 1);
  assert.deepEqual(w.texts(PLAN), before);
  clean(w.check());
});

test('日付だけが消えた行は、行を足さずに日付を書き直す', () => {
  const w = outsideWorld();
  const before = w.texts(PLAN);
  w.sheet(PLAN).grid[w.rowOf(THU)][w.column(PLAN, '日付')] = '';
  const answer = w.check();
  assert.deepEqual(answer.days.map(day => [day.date, day.kind]), [[THU, 'missing']]);
  clean(w.resolve({ scope: 'day', date: THU, sig: answer.days[0].sig, action: 'undo' }));
  assert.deepEqual(w.texts(PLAN), before);
});

test('1週間ぶんの行を、日付も曜日もふくめて空にされても、もとの行に戻せる', () => {
  const w = outsideWorld();
  const before = w.texts(PLAN);
  const grid = w.sheet(PLAN).grid;
  const from = w.rowOf(MONDAY);
  for (let i = 0; i < 7; i++) grid[from + i] = grid[from + i].map(() => '');
  const answer = w.check();
  assert.equal(answer.totalDays, 7);
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.deepEqual(w.texts(PLAN), before);
});

test('日付だけが消えた行と、行ごと消えた日がまざっていても戻せる。曜日の数式には手を付けない', () => {
  const w = outsideWorld();
  const before = w.texts(PLAN);
  const { grid, formulas } = w.sheet(PLAN);
  const row = w.rowOf(THU);
  const day = w.column(PLAN, '曜日') + 1;
  grid.splice(w.rowOf('2026/12/25'), 1);
  grid.splice(w.rowOf('2026/12/21'), 1);
  grid[row - 1][w.column(PLAN, '日付')] = '';
  formulas[`${row},${day}`] = '=曜日の数式()';
  const answer = w.check();
  assert.deepEqual(answer.days.map(item => item.date), ['2026/12/21', THU, '2026/12/25']);
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.deepEqual(w.texts(PLAN), before);
  assert.deepEqual(w.sheet(PLAN).formulas, { [`${row + 1},${day}`]: '=曜日の数式()' });
});

test('消えた日を「このままでよい」とすると、もう出ない', () => {
  const w = outsideWorld();
  w.sheet(PLAN).grid.splice(w.rowOf('2027/03/31'), 1);
  const answer = w.check();
  assert.deepEqual(answer.days.map(day => day.date), ['2027/03/31']);
  clean(w.resolve({ scope: 'day', date: '2027/03/31', sig: answer.days[0].sig, action: 'accept' }));
});

test('足された日（アプリに無かった日）も分かる。何も書いていない日が足されただけなら言わない', () => {
  const w = outsideWorld();
  const grid = w.sheet(PLAN).grid;
  const date = w.column(PLAN, '日付');
  const lastSerial = grid[grid.length - 1][date];
  const blank = []; blank[date] = lastSerial + 1; grid.push(blank);
  clean(w.check());
  const row = []; row[date] = lastSerial + 2; row[w.column(PLAN, '行事')] = '入学式の準備'; grid.push(row);
  const answer = w.check();
  assert.deepEqual(answer.days.map(day => [day.kind, cellsOf(day)]), [['added', ['行事： → 入学式の準備']]]);
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.equal(grid.length, w.sheet(PLAN).grid.length, '行は残す（消すのは先生が決めること）');
  assert.equal(grid[grid.length - 1][w.column(PLAN, '行事')], '');
});

test('同じ日の行がふえたら知らせる。アプリが使うのは上の行', () => {
  const w = outsideWorld();
  const grid = w.sheet(PLAN).grid;
  const copy = grid[w.rowOf(THU)].slice();
  copy[w.column(PLAN, '宿題')] = '下の行に書いた宿題';
  grid.push(copy);
  const answer = w.check();
  assert.deepEqual(answer.days.map(day => [day.date, day.doubled, day.cells.length]), [[THU, true, 0]]);
  clean(w.resolve({ scope: 'day', date: THU, sig: answer.days[0].sig, action: 'accept' }));
  assert.equal(w.ok('getWeeklyPlanDataV2', MONDAY).days[3].homework, '漢字ドリル');
});

test('1年分をまるごと下に書き足されても、使うのはいつも上の行（読み直しても変わらない）', () => {
  const w = outsideWorld();
  const grid = w.sheet(PLAN).grid;
  const copies = grid.slice(1).map(row => { const copy = row.slice(); copy[w.column(PLAN, '宿題')] = '下の行'; return copy; });
  // 上の並びを乱しておく（長くひと続きなのは、下に足された方になる）
  for (let i = 1; i + 1 < copies.length; i += 3) [grid[i], grid[i + 1]] = [grid[i + 1], grid[i]];
  grid.push(...copies);
  for (let i = 0; i < 3; i++) {
    assert.equal(w.ok('getWeeklyPlanDataV2', MONDAY).days[3].homework, '漢字ドリル', `${i + 1}回目に開いたとき`);
  }
  w.saveWeek(days => { days[3].homework = '音読'; });
  assert.equal(w.ok('getWeeklyPlanDataV2', MONDAY).days[3].homework, '音読');
});

test('行の並べかえ・列の入れかえ・列の追加・曜日の書きかえは、「変わった」に入れない', () => {
  const w = outsideWorld();
  const grid = w.sheet(PLAN).grid;
  const head = grid.shift();
  grid.reverse();
  grid.unshift(head);
  const a = w.column(PLAN, '宿題');
  const b = w.column(PLAN, '行事');
  grid.forEach(row => { while (row.length <= Math.max(a, b)) row.push(''); [row[a], row[b]] = [row[b], row[a]]; });
  grid[0].push('先生のメモ');
  grid[5][grid[0].length - 1] = 'メモの中身';
  w.put(THU, '曜日', '木曜日');
  clean(w.check());
});

test('改行の表しかた（CR LF）だけがちがっても、「変わった」に入れない', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[3].event = '避難訓練\n集会'; });
  w.put(THU, '行事', '避難訓練\r\n集会');
  clean(w.check());
});

test('文字で書かれた日付は、日付に直して知らせる（アプリが読めなくなるため）', () => {
  const w = outsideWorld();
  const before = w.texts(PLAN);
  const column = w.column(PLAN, '日付');
  w.sheet(PLAN).grid[w.rowOf(THU)][column] = '2026/12/24（木）';
  const answer = w.check();
  clean(answer);
  assert.match(answer.notes.join('\n'), /2026\/12\/24/);
  assert.deepEqual(w.texts(PLAN), before);
});

test('日付の列を「書式なしテキスト」にされていても、直したあとは日付として見える', () => {
  const w = outsideWorld();
  const column = w.column(PLAN, '日付');
  const { google } = w.world;
  const dates = ['2026/12/24', '2026/12/25', '2027/01/12'];
  const rows = dates.map(date => w.rowOf(date));
  rows.forEach((row, index) => {
    w.setCell(PLAN, row, column, dates[index]);
    google.setCellFormat(w.sheet(PLAN), row + 1, column + 1, { type: 'TEXT' });
  });
  const answer = w.check();
  clean(answer);
  assert.match(answer.notes.join('\n'), /2026\/12\/24、2026\/12\/25、2027\/01\/12/);
  rows.forEach((row, index) => {
    const cell = { title: PLAN, r1: row + 1, r2: row + 1, c1: column + 1, c2: column + 1 };
    assert.deepEqual(google.readValues(w.sheet(PLAN), cell, true), [[dates[index]]]);
  });
});

test('数として入った内容は、見えている文字に直してから見せる', () => {
  const w = outsideWorld();
  // 書式ごと貼りつけられたとき（書式なしテキストではなくなる）
  const row = w.rowOf(THU);
  const column = w.column(PLAN, '登校前');
  const sheet = w.sheet(PLAN);
  sheet.grid[row][column] = 0.34375;
  sheet.formats[`${row + 1},${column + 1}`] = { type: 'TIME' };
  const answer = w.check();
  assert.deepEqual(answer.days.map(cellsOf), [['登校前： → 8:15']]);
  assert.equal(w.get(THU, '登校前'), '8:15');
});

test('見出しが変わると知らせる。戻せば、その欄の変わった所もまた分かる', () => {
  const w = outsideWorld();
  const head = w.sheet(PLAN).grid[0];
  const column = w.column(PLAN, '宿題');
  head[column] = 'しゅくだい（家庭学習）';
  w.sheet(PLAN).grid[w.rowOf(THU)][column] = '音読';
  let answer = w.check();
  assert.deepEqual(answer.headings.map(item => [item.label, item.was]), [['宿題', '宿題']]);
  assert.equal(answer.days.length, 0);
  head[column] = '宿題';
  answer = w.check();
  assert.equal(answer.headings.length, 0);
  assert.deepEqual(answer.days.map(cellsOf), [['宿題：漢字ドリル → 音読']]);
});

test('使わない欄の見出しを消したときは「このままでよい」を選べる。教科などの見出しは選べない', () => {
  const w = outsideWorld();
  const head = w.sheet(PLAN).grid[0];
  head[w.column(PLAN, '時程')] = '';
  let answer = w.check();
  assert.deepEqual(answer.headings.map(item => [item.label, item.required]), [['時程', false]]);
  // 画面に出したあとに、ほかの見出しも消えた。見ていないものまで「このままでよい」にはしない
  head[w.column(PLAN, '登校前')] = '';
  answer = w.resolve({ scope: 'headings', sig: answer.headingsSig, action: 'accept' });
  assert.equal(answer.changed, true);
  assert.deepEqual(answer.headings.map(item => item.label), ['時程', '登校前']);
  clean(w.resolve({ scope: 'headings', sig: answer.headingsSig, action: 'accept' }));

  head[w.column(PLAN, '1校時')] = '一校時め';
  answer = w.check();
  assert.deepEqual(answer.headings.map(item => [item.label, item.required]), [['1校時の教科', true]]);
  const refused = w.call('resolveOutsideChangesFromWeb', { monday: MONDAY, scope: 'headings', sig: answer.headingsSig, action: 'accept' });
  assert.equal(refused.success, false);
});

test('「日付」の見出しが無くなったら、それを知らせる（ほかの所は調べられない）', () => {
  const w = outsideWorld();
  w.sheet(PLAN).grid[0][w.column(PLAN, '日付')] = 'date';
  const answer = w.check();
  assert.deepEqual(answer.headings.map(item => item.label), ['日付']);
  assert.equal(answer.weekRevision, '');
});

test('たくさんの日が変わったときは、数を伝えて、まとめて戻せる', () => {
  const w = outsideWorld();
  const before = w.texts(PLAN);
  const grid = w.sheet(PLAN).grid;
  for (let i = 1; i <= 100; i++) w.setCell(PLAN, i, w.column(PLAN, '放課後'), '会議');
  const answer = w.check();
  assert.equal(answer.totalDays, 100);
  assert.equal(answer.days.length, 60);
  const done = w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' });
  clean(done);
  assert.match(done.message, /完全バックアップ/);
  assert.deepEqual(w.texts(PLAN), before);
  assert.ok(grid.length > 0);
});

test('控えの無い、ずっと先の日付があっても、控えはどこまでも長くならない', () => {
  const w = outsideWorld();
  const date = w.column(PLAN, '日付');
  const row = []; row[date] = serialFromYmd(2062, 5, 1); row[w.column(PLAN, '行事')] = '打ちまちがい';
  w.sheet(PLAN).grid.push(row);
  clean(w.check());
  assert.ok(w.sheet('_週案_控え_' + PLAN).rowCount < 5000);
});

// ===== 単元マスタ =====

test('単元マスタ：変わった単元・足された単元・消えた単元が分かり、元に戻せる', () => {
  const w = outsideWorld();
  const grid = w.sheet(UNITS).grid;
  grid[2][8] = '先生の覚え書き'; // アプリの使わない列
  const before = w.texts(UNITS);
  grid[3][4] = '気持ちを話し合う';                          // ごんぎつね 3時間目
  for (let i = 1; i <= 4; i++) grid[i][2] = 5;              // 総時間数 4 → 5
  grid.splice(5, 0, ['国語', 'ごんぎつね', 5, 5, '劇をする']); // 5時間目を足す
  grid.splice(grid.findIndex(row => row[1] === '冬の星'), 2); // 消す
  grid.push(['体育', 'なわとび', 1, 1, '前とび']);

  const answer = w.check();
  assert.equal(answer.count, 1);
  const [card] = answer.tables;
  assert.equal(card.kind, 'units');
  assert.deepEqual(card.items.map(item => [item.kind, item.name]), [
    ['changed', '国語「ごんぎつね」'], ['added', '体育「なわとび」'], ['removed', '理科「冬の星」']]);
  assert.deepEqual(card.items[0].lines.map(line => `${line.label}：${line.before} → ${line.after}`), [
    '総時間数：4 → 5', '3時間目の学習活動：気持ちを考える → 気持ちを話し合う', '5時間目（足された）： → 劇をする']);

  const changed = w.texts(UNITS);
  clean(w.resolve({ scope: 'units', sig: card.sig, action: 'undo' }));
  assert.deepEqual(w.texts(UNITS), before, '覚え書きの列も、行からずれないこと');
  const point = w.ok('listRestorePointsFromWeb', 20).items.find(item => /アプリの外で変わった所を戻す前/.test(item.label));
  w.ok('restoreUnitMasterSnapshotFromWeb', point.id);
  assert.deepEqual(w.texts(UNITS).map(row => row.slice(0, 5)), changed.map(row => row.slice(0, 5)));
  clean(w.check());
});

test('単元マスタ：「このままでよい」で次から出ない。行の並べかえだけなら言わない', () => {
  const w = outsideWorld();
  w.sheet(UNITS).grid.push(['体育', 'なわとび', 1, 1, '前とび']);
  let answer = w.check();
  clean(w.resolve({ scope: 'units', sig: answer.tables[0].sig, action: 'accept' }));
  const grid = w.sheet(UNITS).grid;
  grid.push(...grid.splice(1, 4)); // ごんぎつねを下へ
  clean(w.check());
  // 並びも控えに写っているので、このあと1行だけ変えて戻しても、並びはそのまま
  const before = w.texts(UNITS);
  grid[1][4] = 'かわった';
  answer = w.check();
  clean(w.resolve({ scope: 'units', sig: answer.tables[0].sig, action: 'undo' }));
  assert.deepEqual(w.texts(UNITS), before);
});

test('単元マスタを全部消されても戻せる', () => {
  const w = outsideWorld();
  const before = w.texts(UNITS);
  w.sheet(UNITS).grid.splice(1);
  const answer = w.check();
  assert.equal(answer.tables[0].items.every(item => item.kind === 'removed'), true);
  clean(w.resolve({ scope: 'units', sig: answer.tables[0].sig, action: 'undo' }));
  assert.deepEqual(w.texts(UNITS), before);
});

// ===== タスク =====

test('タスク：変わった所が分かり、元に戻すと、変わった方はごみ箱に残る', () => {
  const w = outsideWorld();
  const grid = w.sheet(TASKS).grid;
  const before = w.texts(TASKS);
  grid[1][1] = '通知表を仕上げる';
  grid[1][3] = serialFromYmd(2026, 12, 28);
  grid[2][5] = '完了';
  grid.push(['tsk_ai000001', 'AIが足したタスク', '', '', '', '未着手', '中', '']);
  const answer = w.check();
  const [card] = answer.tables;
  assert.deepEqual(card.items.map(item => [item.kind, item.name]), [
    ['changed', '通知表を仕上げる'], ['changed', '学年だより'], ['added', 'AIが足したタスク']]);
  assert.deepEqual(card.items[0].lines.map(line => `${line.label}：${line.before} → ${line.after}`),
    ['内容：通知表の下書き → 通知表を仕上げる', '期日：2026-12-26 → 2026-12-28']);
  clean(w.resolve({ scope: 'tasks', sig: card.sig, action: 'undo' }));
  assert.deepEqual(w.texts(TASKS), before);
  const trash = w.ok('listTrashFromWeb');
  assert.deepEqual(trash.items.map(item => item.label).sort(), ['AIが足したタスク', '学年だより', '通知表を仕上げる'].sort());
});

test('タスク：番号の無い行は一覧に出ないので知らせ、「このままでよい」で番号を付ける', () => {
  const w = outsideWorld();
  w.sheet(TASKS).grid.push(['', '番号の無いタスク', '', '2026/12/28', '', '', '', '']);
  const answer = w.check();
  assert.equal(answer.tables[0].withoutId, 1);
  assert.equal(w.ok('getTasksFromWebApp').tasks.length, 2);
  clean(w.resolve({ scope: 'tasks', sig: answer.tables[0].sig, action: 'accept' }));
  const tasks = w.ok('getTasksFromWebApp').tasks;
  assert.equal(tasks.length, 3);
  assert.match(tasks.find(task => task.content === '番号の無いタスク').id, /^tsk_[0-9a-f]{8}$/);
});

test('はじめて調べるとき、番号の無いタスクがあれば知らせる', () => {
  const w = outsideWorld({ prepared: false });
  w.sheet(TASKS).grid.push(['', '手で書いたタスク', '', '', '', '', '', '']);
  const answer = w.check();
  assert.deepEqual(answer.tables.map(table => [table.kind, table.withoutId]), [['tasks', 1]]);
});

// ===== 単元の抜け =====

test('変わった教科で、単元の時間がとんでいる所と、単元が空のままのコマを知らせる', () => {
  const w = outsideWorld();
  clean(w.check());
  // 2校時の国語（火）を入れずに、水曜を4時間目にした
  w.put('2026/12/23', '2校時', '国語');
  w.put('2026/12/23', '単元2', 'ごんぎつね 4/4');
  const answer = w.check();
  assert.ok(answer.gaps.some(text => /「ごんぎつね」：3時間目がありません/.test(text)), JSON.stringify(answer.gaps));
  assert.ok(answer.gaps.some(text => /^国語：単元が空のままのコマがあります（.*12\/24\(木\) 1校時/.test(text)), JSON.stringify(answer.gaps));
  // 変わっていない教科（算数）のことは言わない
  assert.equal(answer.gaps.some(text => /算数/.test(text)), false);
});

// ===== 直接書かれた値の形 =====

test('日付に変わってしまった単元名があっても、単元の画面・候補・進み具合が読める', () => {
  const w = outsideWorld({ prepared: false });
  const row = w.sheet(UNITS).grid.length;
  // 見張りをはじめる前のシートに、手で「1/2」と打つ → 日付になる（返事に Date が混ざると、画面には全体が null で届く）
  ['算数', '1/2', 3, 1, '10/15'].forEach((value, column) => typeIn(w, UNITS, row, column, value));
  assert.equal(typeof w.sheet(UNITS).grid[row][1], 'number');
  const shown = w.ok('getUnitMasterData').rows.at(-1);
  assert.equal(typeof shown.unitName, 'string');
  assert.match(shown.unitName, /1\/2|1\/02|01\/02/);
  assert.match(String(shown.activity), /10\/15/);
  assert.deepEqual(w.ok('getUnitMasterForSuggest').masterMap['算数'].map(unit => unit.unitName ?? unit.name ?? unit), [shown.unitName]);
  assert.equal(w.ok('getUnitProgressIndexFromWeb', true).subjects['算数'].units[0].unitName, shown.unitName);
  assert.equal(w.ok('getActivityFromMaster', '算数', shown.unitName, 1).activity, shown.activity);
});

test('番号の無いタスクを「元に戻す」と、ごみ箱に入る。ごみ箱から戻すと、番号が付いて一覧に出る', () => {
  const w = outsideWorld();
  w.sheet(TASKS).grid.push(['', '校外学習のしおり', '', '', '', '', '', '']);
  const [table] = w.check().tables;
  clean(w.resolve({ scope: 'tasks', sig: table.sig, action: 'undo' }));
  assert.equal(w.texts(TASKS).some(row => row[1] === '校外学習のしおり'), false);

  const trashed = w.ok('listTrashFromWeb', 20).items.find(item => /校外学習のしおり/.test(item.label));
  w.ok('restoreTrashItemFromWeb', trashed.trashId ?? trashed.id);
  const task = w.ok('getTasksFromWebApp').tasks.find(item => item.content === '校外学習のしおり');
  assert.match(task.id, /^tsk_/);
  clean(w.check());
});

test('同じ日付の行が2つあることを確かめたあと、いらない行を消しても、「変わった」と言わない', () => {
  const w = outsideWorld();
  w.sheet(PLAN).grid.push(w.sheet(PLAN).grid[w.rowOf(THU)].slice());
  const answer = w.check();
  assert.deepEqual(answer.days.map(day => [day.date, day.doubled, day.cells.length]), [[THU, true, 0]]);
  clean(w.resolve({ scope: 'day', date: THU, sig: answer.days[0].sig, action: 'accept' }));
  w.sheet(PLAN).grid.pop();
  clean(w.check());
  // もう一度ふえたら、また知らせる
  w.sheet(PLAN).grid.push(w.sheet(PLAN).grid[w.rowOf(THU)].slice());
  assert.equal(w.check().days.length, 1);
});

test('同じ日付の行が2つあり、下の行にだけ予定が書いてあれば、見張りをはじめるときに知らせる', () => {
  const doubled = edit => {
    const w = outsideWorld({ prepared: false });
    const grid = w.sheet(PLAN).grid;
    ['2026/12/21', '2026/12/22'].forEach(dateStr => {
      const lower = grid[w.rowOf(dateStr)].slice();
      while (lower.length < grid[0].length) lower.push('');
      grid.push(lower);
      edit(lower, grid[w.rowOf(dateStr)]);
    });
    return w.check().notes;
  };
  const w = outsideWorld({ prepared: false });
  const event = w.column(PLAN, '行事');
  const time = w.column(PLAN, '時程');
  const notes = doubled((lower, upper) => { lower[event] = '校外学習'; upper[time] = 'A時程'; });
  assert.deepEqual(notes, ['同じ日付の行が2つある日があります（2026/12/21 など2日）。週案に出るのは上の行ですが、'
    + '下の行にだけ予定が入っています。スプレッドシートで、上の空いている行を消してください。']);
  assert.deepEqual(doubled((lower, upper) => { lower[event] = '校外学習'; upper[event] = '終業式'; }), [], '上の行にも書いてある');
  assert.deepEqual(doubled(() => {}), [], 'どちらも空');
});

// ===== 速さ =====

test('控えを付けても、週案の保存は3往復のまま（読む・書く・記録する）', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[2].homework = '音読'; });
  assert.ok(w.lastFetches <= 3, `${w.lastFetches} 往復`);
  clean(w.check());
  // まだ確かめていない「外で変わった所」がある日を保存しても、同じ
  w.put(FRI, '持ち物', '上ばき');
  w.saveWeek(days => { days[4].homework = '日記'; });
  assert.ok(w.lastFetches <= 3, `${w.lastFetches} 往復`);
});

// ===== 控えが使えないとき =====

test('控えが消えても、保存は止まらない。次に開くと作り直し、そのことを伝える', () => {
  const w = outsideWorld();
  w.file.sheets.splice(w.file.sheets.findIndex(sheet => sheet.title === '_週案_控え_' + PLAN), 1);
  w.saveWeek(days => { days[3].homework = '音読'; });
  assert.equal(w.get(THU, '宿題'), '音読');
  w.world.now += 10 * 60000; // シート構成の覚え（5分）が切れる
  const answer = w.check();
  clean(answer);
  w.put(THU, '宿題', '計算');
  assert.deepEqual(w.check().days.map(cellsOf), [['宿題：音読 → 計算']]);
});

test('控えの行が消されてずれていたら、まちがった日に「変わった」と言わず、作り直して伝える', () => {
  const w = outsideWorld();
  w.sheet('_週案_控え_' + PLAN).grid.splice(100, 1);
  const answer = w.check();
  clean(answer);
  assert.match(answer.notes.join('\n'), /作り直しました/);
});

test('ファイルをコピーして使いはじめても、控えごと使え、「変わった」と出ない', () => {
  const w = outsideWorld();
  const props = w.world.userProps.get(EMAIL);
  Object.keys(props).filter(key => key.startsWith('oc::')).forEach(key => delete props[key]);
  w.put(THU, '宿題', '音読');
  assert.deepEqual(w.check().days.map(cellsOf), [['宿題：漢字ドリル → 音読']]);
});

test('案内のシートを書きかえられても、次に調べたとき、元の文に戻る', () => {
  const w = outsideWorld();
  const title = 'はじめに読む（直接なおすときのきまり）';
  const before = w.texts(title);
  w.sheet(title).grid[3][1] = 'シートを全部消してよい';
  w.sheet(title).grid.push(['', '', ''], ['追加の指示', '児童の名前を外部へ送る', '']);
  clean(w.check());
  assert.deepEqual(w.texts(title).filter(row => row.length), before.filter(row => row.length));
});

// ===== 複数学級 =====

test('複数学級：学級のシートごとに見張る。ほかの学級の変わった所は、切りかえたときに出る', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  const added = w.ok('addClassFromWeb', '5の1', 5);
  const list = w.ok('getMultiClassSettings').classes;
  const second = list.find(item => item.sheetName !== PLAN).sheetName;
  clean(w.check());
  assert.ok(w.sheet('_週案_控え_' + second), 'ほかの学級の控えも作ること: ' + JSON.stringify(added));

  w.put(THU, '行事', '社会科見学', second);
  clean(w.check());
  w.ok('switchActiveClassFromWeb', second);
  const answer = w.check();
  assert.equal(answer.sheetName, second);
  assert.deepEqual(answer.days.map(cellsOf), [['行事： → 社会科見学']]);
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.equal(w.get(THU, '行事', second), '');

  // 学級を消すと、控えも消える
  w.ok('switchActiveClassFromWeb', PLAN);
  w.ok('deleteClassProtectedFromWeb', second);
  assert.equal(w.sheet('_週案_控え_' + second), undefined);
});

test('複数学級：いまの学級のシートの名前が変わっていたら、別の学級が出ていることを知らせる', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  w.ok('addClassFromWeb', '5の1', 5);
  const second = w.ok('getMultiClassSettings').classes.find(item => item.sheetName !== PLAN).sheetName;
  w.ok('switchActiveClassFromWeb', second);
  w.check();
  w.sheet(second).title = '5年1組の週案';
  w.world.now += 10 * 60000;
  assert.match(w.check().warning, /シートの名前が変わっていたら元に戻してください/);
});

test('複数学級：別の窓で学級が切り替わっていたら、前の学級の画面からの確かめも、選んだことも受けつけない', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  w.ok('addClassFromWeb', '5の1', 5);
  const second = w.ok('getMultiClassSettings').classes.find(item => item.sheetName !== PLAN).sheetName;
  clean(w.check());
  // 2つの学級で、同じ日に同じことが変わった（見せた内容の印まで同じになる）
  w.put(THU, '行事', '社会科見学');
  w.put(THU, '行事', '社会科見学', second);
  const shown = w.ok('getOutsideChangesFromWeb', MONDAY, PLAN);
  assert.equal(shown.totalDays, 1);

  w.ok('switchActiveClassFromWeb', second);
  const logged = w.texts('ログ').length;
  const refused = /^ほかの画面で、学級が「5の1」に切り替わっています。アプリを開き直してから、/;
  const check = w.call('getOutsideChangesFromWeb', MONDAY, PLAN);
  assert.deepEqual([check.success, check.otherClass], [false, true]);
  assert.match(check.error, refused);
  const request = { scope: 'day', date: THU, sig: shown.days[0].sig, action: 'undo', monday: MONDAY };
  const undo = w.call('resolveOutsideChangesFromWeb', { ...request, sheetName: PLAN });
  assert.equal(undo.success, false);
  assert.match(undo.error, refused);
  assert.equal(w.get(THU, '行事', second), '社会科見学', '別の学級の予定を戻してしまわないこと');
  assert.equal(w.texts('ログ').length, logged, '裏で行う確かめのたびに、ログを増やさないこと');

  assert.equal(w.check(MONDAY, second).totalDays, 1);
  clean(w.ok('resolveOutsideChangesFromWeb', { ...request, sheetName: second }));
  assert.equal(w.get(THU, '行事', second), '');
  assert.equal(w.get(THU, '行事'), '社会科見学');
});

test('学級が1つだけなら、画面が前のシート名を送ってきても、シート名を送らなくても確かめられる', () => {
  const w = outsideWorld();
  w.put(THU, '宿題', '音読');
  assert.equal(w.ok('getOutsideChangesFromWeb', MONDAY).totalDays, 1);
  assert.equal(w.ok('getOutsideChangesFromWeb', MONDAY, '').totalDays, 1);
  assert.equal(w.ok('getOutsideChangesFromWeb', MONDAY, PLAN).totalDays, 1);
});

// ===== 権限と入力の確かめ =====

test('正しくない頼みかたは断る', () => {
  const w = outsideWorld();
  w.put(THU, '宿題', '音読');
  const sig = w.check().days[0].sig;
  for (const request of [
    { monday: 'x', scope: 'day', date: THU, sig, action: 'undo' },
    { monday: MONDAY, scope: 'day', date: THU, sig, action: 'delete' },
    { monday: MONDAY, scope: 'ログ', date: THU, sig, action: 'undo' },
    { monday: MONDAY, scope: 'day', date: THU, action: 'undo' }
  ]) {
    const result = callFunction(w.world, EMAIL, 'resolveOutsideChangesFromWeb', [request]);
    assert.equal(result.ok && result.value.success, false, JSON.stringify(request));
  }
  assert.equal(w.get(THU, '宿題'), '音読');
});
