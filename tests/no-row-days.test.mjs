// 週案のシートに行の無い日（年度の外の週、アプリの外で行が消された日）や、列の無い欄（「登校前」の列が
// できる前に作ったシートなど）に打った文字が、「保存しました」と出たあとにだまって消えないことの検査。
//
// 以前は、教科のほかの欄（宿題など）は何も言わずに捨て、教科を打った日は成功の知らせの
// うしろに「（DB未登録日: …）」と足すだけだった。画面は保存後の内容で描き直すので、
// どちらも打った文字が消えていた。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { outsideWorld, MONDAY, PLAN } from './helpers/outside-changes.mjs';
import { bootClient, setWeek, makeDays, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

const THU = '2026/12/24';
const FRI = '2026/12/25';

const removeRow = (w, dateStr) => w.sheet(PLAN).grid.splice(w.rowOf(dateStr), 1);
const save = (w, week) => w.call('saveWeeklyPlanDataProtected', week.mondayDateStr, week.days, week.revision, 'web', PLAN);

test('行の無い日に何か打ってあったら、保存できなかったことを日付つきで知らせ、どの日も書かない', () => {
  const inputs = {
    '宿題だけ': day => { day.homework = '音読'; },
    '教科': day => { day.periods[0].subject = '国語'; },
    '単元だけ': day => { day.periods[2].unit = '小数 1/3'; },
    '行事だけ': day => { day.event = '校外学習'; }
  };
  for (const [name, input] of Object.entries(inputs)) {
    const w = outsideWorld();
    removeRow(w, FRI);
    const week = w.ok('getWeeklyPlanDataV2', MONDAY);
    assert.equal(week.days[4].found, false);
    input(week.days[4]);
    week.days[3].homework = '計算ドリル';
    const before = w.texts(PLAN);
    const result = save(w, week);
    assert.equal(result.success, false, name);
    assert.match(result.error, /^12\/25\(金\) は、週案のシートに行が無いので保存できません。/, name);
    assert.deepEqual(w.texts(PLAN), before, `${name}: 半分だけ書かれていないこと`);
  }
});

test('行の無い日に何も打っていなければ、ほかの日はいつもどおり保存できる', () => {
  const w = outsideWorld();
  removeRow(w, FRI);
  const week = w.ok('getWeeklyPlanDataV2', MONDAY);
  week.days[3].homework = '計算ドリル';
  const result = save(w, week);
  assert.equal(result.success, true, result.error);
  assert.equal(result.message, '1日分を保存しました');
  assert.equal(w.get(THU, '宿題'), '計算ドリル');
});

test('カレンダーの外の週に打ったら、まとめて「など 5日」と知らせる', () => {
  const w = outsideWorld();
  const week = w.ok('getWeeklyPlanDataV2', '2030/04/01');
  assert.ok(week.days.every(day => day.found === false));
  week.days.slice(0, 5).forEach(day => { day.periods[0].subject = '国語'; });
  const result = save(w, week);
  assert.equal(result.success, false);
  assert.match(result.error, /^4\/1\(月\) など 5日 は、/);
});

test('画面を開いたあとで行が戻っていれば、その行に保存できる', () => {
  const w = outsideWorld();
  const [row] = removeRow(w, FRI);
  const week = w.ok('getWeeklyPlanDataV2', MONDAY);
  w.sheet(PLAN).grid.push(row);
  const latest = w.ok('getWeeklyPlanDataV2', MONDAY);
  week.days[4].homework = '音読'; // found:false のまま送られてくる
  const result = w.call('saveWeeklyPlanDataProtected', MONDAY, week.days, latest.revision, 'web', PLAN);
  assert.equal(result.success, true, result.error);
  assert.equal(w.get(FRI, '宿題'), '音読');
});

test('「登校前」などの列が無いシートで、その欄に打ってあったら、保存できなかったわけを知らせ、列を足せば書ける', () => {
  const removeColumn = (w, heading) => {
    const column = w.column(PLAN, heading);
    w.sheet(PLAN).grid.forEach(row => row && row.splice(column, 1));
    w.world.userCache.clear();
  };
  for (const [heading, field] of [['登校前', 'preclass'], ['中休み', 'recess1'], ['昼休み', 'recess2']]) {
    const w = outsideWorld();
    removeColumn(w, heading);
    const week = w.ok('getWeeklyPlanDataV2', MONDAY);
    week.days[3].homework = '計算ドリル';
    week.days[3][field] = '読み聞かせ';
    const before = w.texts(PLAN);
    const refused = save(w, week);
    assert.equal(refused.success, false, heading);
    assert.ok(refused.error.startsWith(`シート「${PLAN}」に「${heading}」の列が無いので、そこに書いた文字を保存できません。`), refused.error);
    assert.deepEqual(w.texts(PLAN), before, `${heading}: 半分だけ書かれていないこと`);

    // 知らせに書いてあるとおり、文字を消すか、右のはしに列を足すと、書ける
    const [header] = w.sheet(PLAN).grid;
    const width = Math.max(...w.sheet(PLAN).grid.map(row => (row ? row.length : 0)));
    while (header.length < width) header.push('');
    header.push(heading);
    assert.equal(save(w, week).success, true, `${heading}: 列を足しても保存できません`);
    assert.deepEqual([w.get(THU, heading), w.get(THU, '宿題')], ['読み聞かせ', '計算ドリル']);
  }

  // 列が無くても、その欄に何も打っていなければ、いつもどおり保存できる。2つ無ければ、2つとも言う
  const w = outsideWorld();
  removeColumn(w, '登校前');
  removeColumn(w, '昼休み');
  const week = w.ok('getWeeklyPlanDataV2', MONDAY);
  Object.assign(week.days[3], { homework: '計算ドリル', preclass: ' ' });
  const saved = save(w, week);
  assert.equal(saved.success, true, saved.error);
  assert.equal(w.get(THU, '宿題'), '計算ドリル');
  Object.assign(week.days[2], { preclass: '読み聞かせ', recess2: '委員会' });
  assert.match(save(w, { ...week, revision: saved.revision }).error, /に「登校前」「昼休み」の列が無い.*「登校前」「昼休み」と入れるか/);
});

test('列の無くなった欄の文字が復元ポイントに入っていても、ほかの欄は戻せる', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[3].preclass = '読み聞かせ'; });
  w.ok('createWeekRestorePointFromWeb', MONDAY, '確かめ用');
  w.saveWeek(days => { days[3].homework = '計算ドリル'; });
  w.sheet(PLAN).grid[0][w.column(PLAN, '登校前')] = 'メモ';
  w.world.userCache.clear();
  const point = w.ok('listRestorePointsFromWeb', 20).items.find(item => /確かめ用/.test(item.label));
  w.ok('restoreWeekSnapshotFromWeb', point.id);
  assert.equal(w.get(THU, '宿題'), '漢字ドリル');
});

test('復元ポイントから戻すとき、行の無い日があれば、戻していないことを知らせてほかの日を戻す', () => {
  const w = outsideWorld();
  w.ok('createWeekRestorePointFromWeb', MONDAY, '確かめ用');
  w.saveWeek(days => { days[3].homework = '計算ドリル'; });
  removeRow(w, FRI);
  const point = w.ok('listRestorePointsFromWeb', 20).items.find(item => /確かめ用/.test(item.label));
  const result = w.ok('restoreWeekSnapshotFromWeb', point.id);
  assert.match(result.message, /12\/25\(金\) は、いまの週案のシートに行が無いため戻していません/);
  assert.equal(w.get(THU, '宿題'), '漢字ドリル');
});

test('まるごとシートに無い週では、編集モードに入らず、書けるようにする手順を知らせる', () => {
  const app = bootClient({ protectedOverrides: true });
  setWeek(app, '2026/08/17', makeDays().map(day => ({ ...day, found: false })));
  app.run('toggleEditMode()');
  assert.equal(app.STATE.editMode, false);
  assert.match(app.toasts.at(-1)[1], /年間カレンダー生成機能/);

  // 1日だけ無い週なら、ほかの日は編集できる
  setWeek(app, '2026/08/17', makeDays().map((day, i) => (i === 4 ? { ...day, found: false } : day)));
  app.run('toggleEditMode()');
  assert.equal(app.STATE.editMode, true);
});

test('行の無い日には、入力欄も、セルのメニュー（⋮）も出さず、見出しにわけを書く', () => {
  const doc = createDocument('<div id="weekGrid" tabindex="0"></div>');
  const app = bootClient({ document: doc, protectedOverrides: true });
  app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.context.window.matchMedia = () => ({ matches: false });
  vm.runInContext(scriptBody('App_Js_02_Plan.html'), app.context); // 週案の表を描く、本物の関数
  app.run(`dayHasLessons = function () { return false; }; updateSubjectInputValidity = autoResizeTextarea = function () {};
    renderPeriodEdit = function () { return '<input data-field="subject"><textarea></textarea>'; };`);
  setWeek(app, '2026/08/17', makeDays().map((day, i) => (i === 4 ? { ...day, found: false, homework: '' } : day)));
  const fieldsOf = day => doc.querySelectorAll(`.grid-cell[data-day="${day}"] textarea`).length;
  const handleOf = (day, row) => {
    app.run(`selectCell(${day}, ${row}, GRID_ROWS[${row}].key, { keepFocus: true })`);
    const handle = doc.getElementById('cellActionHandle');
    return handle ? handle.closest('.grid-cell').getAttribute('data-day') : null;
  };

  app.run('renderWeekGrid(STATE.weekData.days)');
  assert.deepEqual([fieldsOf(3), fieldsOf(4), handleOf(3, 3)], [0, 0, null], '見るだけのときは、どの日にも出さない');
  assert.equal(doc.querySelectorAll('.no-row').length, 0);

  app.STATE.editMode = true;
  app.run('renderWeekGrid(STATE.weekData.days)');
  assert.deepEqual([fieldsOf(3), fieldsOf(4)], [14, 0]);
  assert.equal(doc.querySelectorAll('.grid-cell.no-row[data-day="4"]').length, 14);
  assert.deepEqual([handleOf(3, 3), handleOf(4, 3), handleOf(3, 3)], ['3', null, '3']);
  assert.deepEqual(doc.querySelectorAll('.no-row-note').map(note => note.parentNode.textContent),
    ['金08/21シートに行が無く、入力できません']);
});

test('行の無い日には、コピーしたコマも貼り付けない（貼っても保存できない）', () => {
  const app = bootClient({ protectedOverrides: true });
  setWeek(app, '2026/08/17', makeDays().map((day, i) => (i === 4 ? { ...day, found: false } : day)));
  app.run(`toggleEditMode();
    __row = GRID_ROWS.findIndex(function (row) { return row.key === 'period0'; });
    STATE.clipboard = { type: 'period', data: { subject: '国語', unit: 'ごんぎつね 1/8', content: '' } };`);
  const paste = day => app.run(`STATE.selectedCell = { day: ${day}, row: __row, key: 'period0' }; pasteCellData();`);
  const before = JSON.stringify(app.STATE.weekData.days[4]);
  assert.equal(paste(4), false);
  assert.equal(JSON.stringify(app.STATE.weekData.days[4]), before);
  assert.match(app.toasts.at(-1)[1], /行が無いので貼り付けられません/);
  assert.equal(paste(3), true);
  assert.equal(app.STATE.weekData.days[3].periods[0].unit, 'ごんぎつね 1/8');
});
