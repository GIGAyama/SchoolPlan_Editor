// 読めない書きかたの教科がシートに1つあっても、ほかの欄の保存が止まらないことの確認。
//
// 教科の欄は、先生やAIがスプレッドシートへ直接書くこともある。以前は「道徳/学級活動」の
// ような書きかたが1つあるだけで、直すまでその週のどの日も保存できなかった。
//   - シートにもう書いてある文字は通す（動かしていない・週の中で動かしただけなら止めない）
//   - 画面で新しく打たれた誤りは、これまでどおり止める
//   - 復元は、そのとき入っていた内容へ戻す操作なので止めない
// サーバー（07_WebApp.gs）と画面（App_Js_02_Plan.html）の両方に同じ規則がある。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, callFunction, createTeacher, serialFromYmd, withRuntime } from './helpers/gas-runtime.mjs';
import { bootClient, setWeek, makeDays, clone } from './helpers/webapp-sandbox.mjs';

const TEACHER = 'teacher-a@example.com';
const MONDAY = '2026/11/16';
const UNREADABLE = '道徳/学級活動';

function setup() {
  const world = createWorld({ scriptProps: { sp_sharedDeployment: 'true' } });
  world.now = Date.parse('2026-11-18T10:30:00+09:00');
  const teacher = createTeacher(world, TEACHER);
  const call = (name, args) => {
    const res = callFunction(world, TEACHER, name, args);
    assert.equal(res.ok, true, `${name}: ${res.error}`);
    return res.value;
  };
  const sheet = teacher.sheet('データベース');
  const head = sheet.grid[0];
  const rowNumber = day => sheet.grid.findIndex(r => r[head.indexOf('日付')] === serialFromYmd(2026, 11, day)) + 1;
  /** アプリを通さず、シートへ直接書く（mode='USER_ENTERED' は画面で打ったのと同じ読み替え）。 */
  const writeSheet = (day, name, value, mode = 'RAW') =>
    world.google.writeValues(sheet, rowNumber(day), head.indexOf(name) + 1, [[value]], mode);
  const cell = (day, name) => sheet.grid[rowNumber(day) - 1][head.indexOf(name)];
  const load = () => call('getWeeklyPlanDataV2', [MONDAY]);
  const save = week => call('saveWeeklyPlanDataProtected', [MONDAY, week.days, week.revision, 'web', null]);
  return { world, call, writeSheet, cell, load, save };
}

test('シートに読めない教科があっても、ほかの欄は保存できる', () => {
  const t = setup();
  t.writeSheet(18, '2校時', UNREADABLE);
  t.writeSheet(19, '3校時', '国語 算数');

  const week = t.load();
  week.days[0].event = '避難訓練';                                   // 別の日
  week.days[2].homework = '音読';                                    // 読めないマスと同じ日
  week.days[2].periods[0] = { subject: '国語1/3 行事2/3', unit: '物語 1/8', content: '' };
  const saved = t.save(week);

  assert.equal(saved.success, true, saved.error);
  assert.equal(t.cell(16, '行事'), '避難訓練');
  assert.equal(t.cell(18, '宿題'), '音読');
  assert.equal(t.cell(18, '1校時'), '国語1/3 行事2/3');
  assert.equal(t.cell(18, '2校時'), UNREADABLE, 'さわっていないマスが変わっています');
  assert.equal(t.cell(19, '3校時'), '国語 算数');
  assert.equal(saved.days[2].periods[1].subject, UNREADABLE);
});

test('読めない教科のコマを週の中で動かしても、保存は止まらない', () => {
  const t = setup();
  t.writeSheet(18, '2校時', UNREADABLE);
  const week = t.load();
  week.days[4].periods[5] = week.days[2].periods[1];
  week.days[2].periods[1] = { subject: '国語', unit: '', content: '' };
  assert.equal(t.save(week).success, true);
  assert.equal(t.cell(20, '6校時'), UNREADABLE);
  assert.equal(t.cell(18, '2校時'), '国語');
});

test('新しく打たれた読めない教科は、これまでどおり保存を止める（1マスも書かない）', () => {
  const t = setup();
  t.writeSheet(18, '2校時', UNREADABLE);
  const week = t.load();
  week.days[0].event = '避難訓練';
  week.days[1].periods[0].subject = '国語 図工';
  const saved = t.save(week);

  assert.equal(saved.success, false);
  assert.match(saved.error, /教科名の入力に誤りがあるため保存できません/);
  assert.match(saved.error, /国語 図工/);
  assert.doesNotMatch(saved.error, /道徳/, 'もとからシートにあるマスまで誤りとして挙げています');
  assert.equal(t.cell(16, '行事') || '', '');
});

test('開いたあとにシート側で直されていたら、「打ちまちがい」ではなく競合として知らせる', () => {
  const t = setup();
  t.writeSheet(18, '2校時', UNREADABLE);
  const week = t.load();
  t.writeSheet(18, '2校時', '特活');      // 開いているあいだに、ほかから直された
  week.days[0].event = '避難訓練';
  const saved = t.save(week);
  assert.equal(saved.success, false);
  assert.equal(saved.conflict, true, saved.error);
  assert.equal(t.cell(18, '2校時'), '特活');
});

test('読めない教科が入っていた時点へも、復元できる', () => {
  const t = setup();
  t.writeSheet(18, '2校時', UNREADABLE);
  const point = t.call('createWeekRestorePointFromWeb', [MONDAY, '手動']);
  assert.equal(point.success, true, point.error);

  const week = t.load();
  week.days[2].periods[1].subject = '特活';
  assert.equal(t.save(week).success, true);
  assert.equal(t.cell(18, '2校時'), '特活');

  const restored = t.call('restoreWeekSnapshotFromWeb', [point.snapshotId]);
  assert.equal(restored.success, true, restored.error);
  assert.equal(t.cell(18, '2校時'), UNREADABLE);
});

test('日付に化けた教科のマスは、さわらなければ日付のまま（長い英語の文字に固めない）', () => {
  const t = setup();
  t.writeSheet(18, '2校時', '4-2', 'USER_ENTERED');   // シートで直接打つと日付になる
  const before = t.cell(18, '2校時');
  assert.equal(typeof before, 'number', '前提: 日付のシリアル値になっている');

  const week = t.load();
  week.days[2].event = '避難訓練';                     // 同じ日の別の欄を直す
  const saved = t.save(week);
  assert.equal(saved.success, true, saved.error);
  assert.equal(t.cell(18, '行事'), '避難訓練');
  assert.equal(t.cell(18, '2校時'), before);

  const again = t.save(t.load());
  assert.equal(again.updatedCount, 0, '何も変えていないのに、変更として書いています');
});

for (const protectedOverrides of [false, true]) {
  const label = protectedOverrides ? '保護版' : '通常版';
  const saves = c => c.inflight.filter(call => /^saveWeeklyPlanData/.test(call.name));

  /** 水曜2校時に読めない教科が入った週を、編集モードで開く。 */
  const open = () => {
    const c = bootClient({ protectedOverrides });
    const days = makeDays({ tag: 'A' });
    days[2].periods[1].subject = UNREADABLE;
    setWeek(c, '2026/08/17', days);
    c.run('setEditMode(true)');
    return c;
  };

  test(`${label}: 読めない教科がもとからあっても、手動でも自動でも保存を送る`, () => {
    for (const action of ['saveWeeklyPlan();', 'navigateWeek(1);']) {
      const c = open();
      c.STATE.weekData.days[0].event = '避難訓練';
      c.run(action);
      assert.equal(saves(c).length, 1, `${action} で保存が止まっています: ${JSON.stringify(c.toasts)}`);
      assert.equal(saves(c)[0].args[1][2].periods[1].subject, UNREADABLE);
    }
  });

  test(`${label}: 新しく打った読めない教科は、送る前に止めて理由を言う`, () => {
    for (const action of ['saveWeeklyPlan();', 'navigateWeek(1);']) {
      const c = open();
      c.STATE.weekData.days[0].periods[0].subject = '国語 図工';
      c.run(action);
      assert.equal(saves(c).length, 0);
      const [type, message] = c.toasts[c.toasts.length - 1];
      assert.equal(type, 'error');
      assert.match(message, /国語 図工/);
      assert.doesNotMatch(message, /道徳/);
    }
  });

  test(`${label}: 編集を押したあとに届いた内容の読めない教科も、「もとからあるもの」に数える`, () => {
    const c = bootClient({ protectedOverrides });
    setWeek(c, '2026/08/17', makeDays({ tag: 'A' }), 'r1');
    c.run('setEditMode(true)');
    const fresh = makeDays({ tag: 'A' });
    fresh[2].periods[1].subject = UNREADABLE;
    c.run(`p2ApplyWeekData(${JSON.stringify({ success: true, mondayDateStr: '2026/08/17', days: fresh, revision: 'r2' })})`);
    c.STATE.weekData.days[0].event = '避難訓練';
    c.run('saveWeeklyPlan();');
    assert.equal(saves(c).length, 1, JSON.stringify(c.toasts));
  });
}

test('閲覧モードの表に、読めない教科の印と理由が出る', () => {
  const c = bootClient();
  const view = subject => c.run(`renderPeriodView(${JSON.stringify({ subject, unit: '', content: '' })})`);
  assert.match(view(UNREADABLE), /period-subject-alert/);
  assert.match(view(UNREADABLE), /title="解釈できない文字「\/」が含まれています/);
  for (const ok of ['国語', '国語1/3行事2/3', '音楽（専科）', '学級活動']) {
    assert.doesNotMatch(view(ok), /period-subject-alert/, `「${ok}」に印が付いています`);
  }
});

test('マスの途中の改行は、1行の欄では空白に見せる（さわらなければ、シートは元のまま）', () => {
  // ブラウザは1行の欄の改行をだまって捨てる。「外国語⏎活動」が「外国語活動」に見えてしまい、
  // 印は出ているのに理由が出ず、打ち直しても「変更はありませんでした」になっていた。
  const c = bootClient({ gridInputs: true });
  const days = makeDays();
  days[0].homework = '音読\r\n漢字';
  days[0].periods[0] = { subject: '外国語\n活動', unit: '大造じいさんと\r\nガン 1/5', content: '1行目\r\n2行目' };
  setWeek(c, '2026/08/17', days);

  const html = c.run('renderPeriodEdit(0, 0, STATE.weekData.days[0].periods[0])');
  assert.match(html, /value="外国語 活動"/);
  assert.match(html, /value="大造じいさんと ガン 1\/5"/);
  // 複数行の欄: <textarea> の直後の改行は1つ捨てられるので、先頭の改行が消えないよう1つ足してある
  assert.match(c.run(`renderPeriodEdit(0, 0, { subject: '', unit: '', content: '\\n2行目から' })`), />\n\n2行目から<\/textarea>/);

  // ブラウザがするように、欄に出た文字を value に入れる
  const input = (field, tag, value, period) => Object.assign(c.gridInput(
    `[data-field="${field}"][data-day="0"]` + (period === undefined ? '' : `[data-period="${period}"]`)), { tagName: tag, value });
  days.forEach((day, d) => {
    ['event', 'preclass', 'morning', 'recess1', 'recess2', 'afterschool', 'homework', 'items'].forEach(field =>
      Object.assign(c.gridInput(`[data-field="${field}"][data-day="${d}"]`), { tagName: 'TEXTAREA', value: day[field].replace(/\r\n?/g, '\n') }));
    day.periods.forEach((p, n) => ['subject', 'unit', 'content'].forEach(field =>
      Object.assign(c.gridInput(`[data-field="${field}"][data-day="${d}"][data-period="${n}"]`),
        { tagName: field === 'content' ? 'TEXTAREA' : 'INPUT', value: p[field].replace(/[\r\n]+/g, field === 'content' ? '\n' : ' ') })));
  });
  const collect = () => clone(c.run('realCollectCurrentEditData()'));
  assert.deepEqual(collect(), days, 'さわっていないマスが変わっています');

  input('subject', 'INPUT', '外国語活動', 0);
  assert.equal(collect()[0].periods[0].subject, '外国語活動', '打ち直しても、変更として扱われていません');
  assert.equal(collect()[0].periods[0].unit, days[0].periods[0].unit);
  input('unit', 'INPUT', '大造じいさんとガン 1/5', 0);
  assert.equal(collect()[0].periods[0].unit, '大造じいさんとガン 1/5');
  input('homework', 'TEXTAREA', '音読\n漢字\n計算');
  assert.equal(collect()[0].homework, '音読\n漢字\n計算');
});

test('教科の欄の理由は、離れたときに出て、直すと消える（打っている途中では出さない）', () => {
  const c = bootClient();
  const attrs = { 'aria-describedby': 'subject-help-0-0' };
  const help = { hidden: true, textContent: '' };
  c.context.document.getElementById = id => (id === 'subject-help-0-0' ? help : null);
  const classes = new Set();
  c.context.__input = {
    value: '国語 算数', title: '',
    classList: { add: n => classes.add(n), remove: n => classes.delete(n) },
    getAttribute: n => attrs[n] || null, setAttribute: (n, v) => { attrs[n] = v; }, removeAttribute: n => { delete attrs[n]; }
  };
  const check = typing => c.run(`updateSubjectInputValidity(__input, ${typing})`);

  check(true);
  assert.equal(help.hidden, true, '打っている途中に出すと、行の高さが動く');
  assert.ok(classes.has('subject-input-invalid'));
  check(false);
  assert.equal(help.hidden, false);
  assert.match(help.textContent, /「国語」「算数」に分数がありません/);
  assert.equal(attrs['aria-invalid'], 'true');
  c.context.__input.value = '国語1/2 算数1/2';
  check(true);
  assert.equal(help.hidden, true);
  assert.equal(help.textContent, '');
  assert.equal(attrs['aria-invalid'], undefined);
  assert.equal(classes.size, 0);
});

test('単元名の途中に改行があっても、単元名と何時間目かを正しく読む', () => {
  // 「.」は改行に当たらないので、「ガン」の1時間目と読まれ、一括自動入力が
  // 次の週から「ガン 2/5」を入れていた。
  const { world } = setup();
  const c = bootClient({ extraFiles: ['App_Js_16_UnitProgress.html'] });
  for (const br of ['\n', '\r\n', '\r']) {
    const text = `大造じいさんと${br}ガン 1/5`;
    const read = withRuntime(world, TEACHER, rt => rt.parseUnitProgress_(text));
    assert.deepEqual({ ...read }, { unitName: '大造じいさんと ガン', currentHour: 1, totalHours: 5 });
    assert.equal(withRuntime(world, TEACHER, rt => rt.isSameUnitName_(read.unitName, '大造じいさんとガン')), true);

    const days = makeDays();
    days[0].periods[0] = { subject: '国語', unit: text, content: '' };
    setWeek(c, '2026/08/17', days);
    const [entry] = c.run('collectWeekUnitEntries()');
    assert.equal(entry.unitName, read.unitName);
    assert.equal(entry.hour, 1);
    assert.equal(entry.cellTotal, 5);
  }
});

test('全角の分数には、半角で打つように言う（画面とサーバーで同じ文）', () => {
  const { world } = setup();
  const c = bootClient();
  const both = text => {
    const server = withRuntime(world, TEACHER, rt => rt.validateSubjectCellValue_(text));
    const screen = c.run(`validateSubjectCellValue(${JSON.stringify(text)})`);
    assert.equal(screen.valid, server.valid, text);
    assert.equal(screen.message, server.message, text);
    return server;
  };
  for (const text of ['国語１／３　行事２／３', '国語１/３ 行事２/３', '国語１／３ 行事2/3', '国語0.5 算数０．５']) {
    assert.match(both(text).message, /数字と「\/」は半角で/, text);
  }
  assert.match(both('国語 算数').message, /分数がありません/);
  assert.match(both(UNREADABLE).message, /解釈できない文字/);
  assert.equal(both('音楽（専科）').valid, true);
});

test('画面とサーバーで、同じ週の判定が一致する', () => {
  const t = setup();
  const cases = ['国語', '国語 算数', '国語1/2', '国語1/2算数1/2', '国語0.5社会0.5', '4-2', '1/3', UNREADABLE, '国語１/２', ''];
  const c = bootClient();
  for (const typed of cases) {
    for (const already of [typed, '']) {
      const week = t.load();
      const current = clone(week.days);
      current[2].periods[1].subject = already;
      const next = clone(week.days);
      next[2].periods[1].subject = typed;
      const onScreen = c.run(`validateDaysSubjects(${JSON.stringify(next)}, ${JSON.stringify(current)}).length`);
      t.writeSheet(18, '2校時', already);
      const fresh = t.load();
      fresh.days[2].periods[1].subject = typed;
      fresh.days[2].event = `${typed}|${already}|${Math.floor(t.world.now / 1000)}`;
      const saved = t.save(fresh);
      assert.equal(saved.success, onScreen === 0, `「${typed}」（シートには「${already}」）: ${saved.error}`);
    }
  }
});
