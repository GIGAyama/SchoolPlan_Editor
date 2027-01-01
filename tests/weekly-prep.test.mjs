// 「次の週の下準備」（25_WeeklyPrep.gs）の検査。
//
// 先生の見ていない所で、毎週ひとりでに動く。守ることは次の3つで、どれも下で確かめる。
//   ・書いてある文字は、ぜったいに変えない
//   ・休みの日には入れない（迷うときは入れずに、そう知らせる）
//   ・書く前の週に、いつでも戻せる
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fireTrigger } from './helpers/gas-runtime.mjs';
import { copyOf, outsideWorld, EMAIL, PLAN, UNITS } from './helpers/outside-changes.mjs';

const USUAL = [['', '音読', 'なふだ'], ['朝の歌', '音読', ''], ['', '計算ドリル', ''], ['', '漢字', ''], ['', '', '上ばき\n体そう服']];
const ON = { enabled: true, weekday: 5, hour: 6, timetable: true, units: true, usual: true, mail: true, usualTexts: USUAL };
const INPUTS = ['時程', '行事', '登校前', '朝学習', '中休み', '昼休み', '放課後', '宿題', '持ち物', '振り返り', '振り返り状態']
  .concat(...[1, 2, 3, 4, 5, 6].map(n => [`${n}校時`, `単元${n}`, `学習内容${n}`]));
const MARK = '─── タスク ───\n';

const base = outsideWorld();

/** きょうが today（"yyyy/MM/dd"）の朝の世界。from を渡すと、その世界の続きから。 */
function at(today, from = base) {
  const w = copyOf(from);
  const [y, m, d] = today.split('/').map(Number);
  w.world.now = new Date(y, m - 1, d, 6, 30).getTime();
  w.save = settings => w.ok('saveWeeklyPrepSettings', { ...ON, ...settings });
  w.triggers = () => w.world.triggers.filter(trigger => trigger.handler === 'prepareNextWeek');
  w.result = () => JSON.parse(w.world.userProps.get(EMAIL).sp_weeklyPrepResult || 'null');
  /** 毎週のトリガーが動いたことにする。 */
  w.run = () => { fireTrigger(w.world, w.triggers()[0]); return w.result(); };
  w.press = shown => w.call('prepareNextWeekFromWeb', shown);
  /** その日に書いてあるもの（空でない列だけ）。 */
  w.day = date => Object.fromEntries(INPUTS.map(header => [header, String(w.get(date, header))]).filter(pair => pair[1] !== ''));
  w.subjects = date => [1, 2, 3, 4, 5, 6].map(n => w.get(date, `${n}校時`));
  w.points = () => w.texts('_週案_復元ポイント').filter(row => row.includes('次の週の下準備の前')).length;
  w.mails = () => w.world.mails.map(mail => ({ to: mail.args[0], subject: mail.args[1], body: mail.args[2] }));
  return w;
}

/** きょうは 1/15(金)。次の週は 1/18(月)〜 で、まだ何も書いていない。 */
const january = from => at('2027/01/15', from);

test('はじめはオフ。設定の画面を見ただけでは、何も動かない', () => {
  const w = january();
  const before = w.texts(PLAN);
  const settings = w.ok('getWeeklyPrepSettings');
  assert.deepEqual([settings.enabled, settings.saved, settings.result], [false, false, null]);
  assert.deepEqual([settings.timetable, settings.units, settings.usual, settings.mail, settings.weekday, settings.hour],
    [true, true, true, true, 5, 6], 'はじめてオンにしたときは、3つとも入れる');
  assert.equal(w.triggers().length, 0);

  w.save({ enabled: false });
  assert.equal(w.triggers().length, 0, 'オフで保存しても、トリガーはできない');
  assert.equal(w.call('prepareNextWeek'), null);
  assert.equal(w.result(), null, 'オフなら、トリガーが残っていても何もしない');
  assert.deepEqual(w.texts(PLAN), before);
  assert.equal(w.world.mails.length, 0);
});

test('オンで保存すると、その曜日と時刻のトリガーが1つだけできる。オフにすると消える', () => {
  const w = january();
  w.ok('saveTaskReminderSettings', true, 7, 3);
  assert.match(w.save().message, /オン。毎週 金曜日 6 時ごろ/);
  w.save({ weekday: 0, hour: 0 });
  assert.deepEqual(w.triggers().map(trigger => trigger.spec), [{ onWeekDay: 'SUNDAY', atHour: 0 }]);
  const settings = w.ok('getWeeklyPrepSettings');
  assert.deepEqual([settings.enabled, settings.weekday, settings.hour, settings.usualTexts], [true, 0, 0, USUAL]);

  // 「自動実行の状況」に出て、夜の片づけでは消えない
  const listed = () => w.ok('getMyTriggersForWebApp').triggers.filter(item => item.handler === 'prepareNextWeek');
  assert.deepEqual(listed().map(item => [item.label, item.schedule]), [['次の週の下準備', '毎週 日曜日 0 時ごろ']]);
  w.call('cleanupOrphanedTriggers');
  assert.equal(w.triggers().length, 1);

  // 「自動実行の状況」で解除しても、設定がオフになる
  w.ok('deleteMyTriggerForWebApp', listed()[0].id);
  assert.equal(w.triggers().length, 0);
  assert.deepEqual([w.ok('getWeeklyPrepSettings').enabled, w.ok('getWeeklyPrepSettings').usualTexts], [false, USUAL]);

  w.save();
  w.save({ enabled: false });
  assert.equal(w.triggers().length, 0);
  assert.equal(w.world.triggers.filter(trigger => trigger.handler === 'sendTaskReminderMail').length, 1, 'ほかの自動実行は残る');
});

test('まちがった設定は断る。トリガーを作れなかったときは、オンと覚えない', () => {
  const w = january();
  const refuse = (settings, message) => {
    const answer = w.call('saveWeeklyPrepSettings', { ...ON, ...settings });
    assert.equal(answer.success, false);
    assert.match(answer.error, message);
  };
  refuse({ weekday: 7 }, /曜日を選んでください/);
  refuse({ weekday: '' }, /曜日を選んでください/);
  refuse({ hour: 24 }, /0〜23/);
  refuse({ usualTexts: [[], [], ['', 'あ'.repeat(151), '']] }, /水曜日の「宿題」は、150文字まで/);
  assert.equal(w.world.userProps.get(EMAIL).sp_weeklyPrep, undefined, '断ったのに保存しています');

  w.save();
  w.world.mailError = 'Specified permissions are not sufficient to call MailApp.getRemainingDailyQuota.';
  refuse({ hour: 7 }, /権限が付与されていません/);
  assert.equal(w.triggers().length, 0);
  assert.equal(w.ok('getWeeklyPrepSettings').enabled, false, '動かないのに、オンに見えます');
  w.save({ mail: false }); // メールを使わなければ、メールの権限はいらない
  assert.equal(w.triggers().length, 1);
});

test('「いつもの…」は、全部の欄をいっぱいに書いても保存できる', () => {
  const w = january();
  const full = [0, 1, 2, 3, 4].map(() => ['漢'.repeat(150), '字'.repeat(150), '音\n'.repeat(75).trim() + '読']);
  w.save({ usualTexts: full });
  assert.deepEqual(w.ok('getWeeklyPrepSettings').usualTexts, full);
  w.save({ usualTexts: [[' 音読\r\n計算\u0000 ']] });
  assert.deepEqual(w.ok('getWeeklyPrepSettings').usualTexts[0], ['音読\n計算', '', '']);
});

test('ひとりでに動くと、何も書いていない週に、時間割・単元・いつもの宿題などが入り、先生にメールが届く', () => {
  const w = january();
  w.save();
  const result = w.run();
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(w.day('2027/01/18'), {
    '朝学習': '読書', '宿題': '音読', '持ち物': 'なふだ',
    '1校時': '国語', '単元1': 'ごんぎつね 3/4', '学習内容1': '気持ちを考える',
    '2校時': '算数', '単元2': '小数 2/3', '学習内容2': '小数のたし算', '3校時': '社会', '4校時': '体育', '5校時': '音楽'
  });
  assert.deepEqual(w.subjects('2027/01/19'), ['国語', '算数', '理科', '理科', '図工', '図工']);
  assert.equal(w.get('2027/01/19', '朝学習'), '読書', '朝学習は、固定時間割に書いてあるものが先');
  assert.equal(w.get('2027/01/22', '持ち物'), '上ばき\n体そう服');
  assert.deepEqual([w.day('2027/01/23'), w.day('2027/01/24'), w.day('2027/01/25')], [{}, {}, {}], '土日と、その次の週には入れない');

  assert.equal(result.monday, '2027/01/18');
  assert.equal(result.filled[0], '1/18(月) 固定時間割、単元（1・2校時）、朝学習、宿題、持ち物');
  assert.equal(result.gaps[0], '1/18(月) 単元（3・4・5校時）');
  assert.equal(result.gaps[4], '1/22(金) 単元（1・2・3・4・5・6校時）、宿題');
  assert.deepEqual(result.notes, [
    '単元マスタに教科「社会」「体育」「音楽」「図工」「外国語活動」「総合」「道徳」のデータが見つからないため、自動入力をスキップしました。',
    '教科「算数」「国語」「理科」は単元マスタ上のすべての単元が指導済みのため、自動入力をスキップしました。'
  ], '教科の名前だけがちがう警告は、1つにまとめる');
  assert.deepEqual(w.ok('getWeeklyPrepSettings').result, result, '設定の画面に出る結果');

  const [mail] = w.mails();
  assert.equal(w.world.mails.length, 1);
  assert.deepEqual([mail.to, mail.subject], [EMAIL, '【週案】来週の下準備ができました']);
  for (const line of [...result.filled, ...result.gaps, ...result.notes, '復元ポイント一覧']) assert.ok(mail.body.includes(line), line);
});

test('止めた部分は入れない', () => {
  // 1/18(月) は1校時だけ書いてあり、1/19(火) は何も書いていない
  const only = part => {
    const w = january();
    w.put('2027/01/18', '1校時', '国語');
    w.save({ mail: false, timetable: false, units: false, usual: false, [part]: true });
    w.ok('prepareNextWeekFromWeb', PLAN);
    return [w.get('2027/01/19', '1校時'), w.get('2027/01/18', '単元1'), w.get('2027/01/18', '宿題')];
  };
  assert.deepEqual(only('timetable'), ['国語', '', '']);
  assert.deepEqual(only('units'), ['', 'ごんぎつね 3/4', '']);
  assert.deepEqual(only('usual'), ['', '', '音読']);
});

test('文字の入っているマスは、どの列でも、空白だけでも、変わらない', () => {
  const w = january();
  const days = ['2027/01/18', '2027/01/19', '2027/01/20', '2027/01/21', '2027/01/22', '2027/01/23', '2027/01/24'];
  // くじ引き（毎回同じ）で、いろいろな書きかけの週をつくる
  let seed = 20270115;
  const draw = limit => { seed = (seed * 48271) % 2147483647; return seed % limit; };
  const samples = ['先生のメモ', ' ', '\n', '0', '国語', 'ごんぎつね 1/4', '4-2', MARK + '手紙を書く', '式の練習\nならびかた'];
  for (let round = 0; round < 12; round++) {
    const one = january(w);
    days.forEach(date => INPUTS.forEach(header => {
      if (draw(12) < round) one.put(date, header, samples[draw(samples.length)]);
    }));
    one.save({ mail: false });
    const before = one.texts(PLAN);
    const result = one.press(PLAN).result;
    assert.equal(result.ok, true, result.message);
    const after = one.texts(PLAN);
    before.forEach((row, r) => row.forEach((text, c) => {
      if (text !== '') assert.equal(after[r][c], text, `${round}回目：${before[0][c]} の「${text}」が変わっています`);
    }));
    assert.deepEqual(after.filter((row, r) => JSON.stringify(row) !== JSON.stringify(before[r])).length,
      result.filled.length, '知らせた日と、変わった日の数がちがいます');
  }
});

/**
 * 下準備の n 回目の通信のすぐ前に、edit をする。先生が、ちょうどその時に、シートへ直接書いたことにする。
 * @returns {Object} requests は通信の数。writeAt は、そのうち週案に書いた通信が何回目か
 */
function editDuring(from, n, edit) {
  const w = january(from);
  let requests = 0;
  let writeAt = -1;
  w.world.google.failNext = (url, options) => {
    if (/values:batchUpdate/.test(url) && options.payload.includes(PLAN)) writeAt = requests;
    if (requests++ === n) edit(w);
    w.world.now += 1000;
    return null;
  };
  const result = w.run();
  w.world.google.failNext = null;
  return { w, result, requests, writeAt };
}

test('下準備の途中でシートに直接書いた文字は、どの時に書いても消えない。復元ポイントにも入る', () => {
  const from = january();
  from.save({ mail: false });
  const typed = [['2027/01/18', '行事', '保護者会'], ['2027/01/18', '学習内容3', '社会のめあて'], ['2027/01/19', '宿題', '先生の宿題'], ['2027/01/20', '1校時', '図書']];
  const blank = w => `${w.rowOf('2027/01/21') + 1},${w.column(PLAN, '宿題') + 1}`; // ここには、何も見えていない数式を書く
  const type = w => {
    typed.forEach(cell => w.put(...cell));
    w.sheet(PLAN).formulas = { ...w.sheet(PLAN).formulas, [blank(w)]: '=IF(Z1="","",Z1)' };
  };
  const typedOnly = january(from);
  type(typedOnly);
  const { requests } = editDuring(from, -1);
  assert.ok(requests > 10);
  for (let n = 0; n < requests; n++) {
    const { w, result, writeAt } = editDuring(from, n, type);
    assert.equal(result.ok, true, result.message);
    // 書く通信と重なったときだけは、下準備が入れるマスに書いた文字は、残らない（シートには「空なら書く」という命令が無い）
    (n === writeAt ? typed.slice(0, 2) : typed).forEach(([date, header, text]) => (
      assert.equal(w.get(date, header), text, `${n}回目の通信の前に書いた「${text}」が消えました`)));
    if (n !== writeAt) assert.ok(w.sheet(PLAN).formulas[blank(w)], `${n}回目の通信の前に書いた数式が消えました`);
    if (n >= writeAt) continue;
    assert.deepEqual([w.subjects('2027/01/18'), w.subjects('2027/01/20')], [['', '', '', '', '', ''], ['図書', '', '', '', '', '']],
      `${n}回目: 書いてある日に、時間割を入れています`);
    assert.equal(result.filled.find(line => line.startsWith('1/20')), '1/20(水) 宿題');
    w.ok('restoreWeekSnapshotFromWeb', w.ok('listRestorePointsFromWeb', 10).items.find(item => item.label === '次の週の下準備の前').id);
    assert.deepEqual(w.texts(PLAN), typedOnly.texts(PLAN), `${n}回目: 復元ポイントに、書いた文字が入っていません`);
  }
});

test('下準備の途中でシートの行が増えても、ちがう日には書かない', () => {
  const from = january();
  [['2027/01/17', '行事', '地域の清掃'], ['2027/01/19', '行事', '保護者会'], ['2027/01/20', '放課後', '職員会議']].forEach(cell => from.put(...cell));
  from.save({ mail: false });
  const plan = w => ['15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25'].map(day => w.day('2027/01/' + day));
  const usual = editDuring(from, -1);
  for (let n = 0; n < usual.requests; n++) {
    const { w, writeAt } = editDuring(from, n, one => one.sheet(PLAN).grid.splice(one.rowOf('2027/01/10'), 0, []));
    if (n !== writeAt) assert.deepEqual(plan(w), plan(usual.w), `${n}回目の通信の前に行を足すと、週案がこわれます`);
  }
});

test('下準備の途中で何度も書きかえられたら、何も入れずに、できなかったと知らせる', () => {
  const w = january();
  w.save();
  let count = 0;
  w.world.google.failNext = () => { w.put('2027/01/20', '放課後', `打ちかけ${++count}`); return null; };
  const result = w.run();
  w.world.google.failNext = null;
  assert.equal(result.ok, false);
  assert.match(result.message, /準備しているあいだに、週案が書きかえられたので、何も入れていません/);
  assert.deepEqual([w.day('2027/01/18'), Object.keys(w.day('2027/01/20'))], [{}, ['放課後']]);
  assert.deepEqual(w.mails().map(mail => mail.subject), ['【週案】来週の下準備ができませんでした']);
});

test('何も見えていない数式のマスにも、入れない（消すと、復元ポイントでは戻せないため）', () => {
  const w = january();
  const formulas = w.sheet(PLAN).formulas = w.sheet(PLAN).formulas || {};
  const formula = (date, header, text) => { formulas[`${w.rowOf(date) + 1},${w.column(PLAN, header) + 1}`] = text; };
  formula('2027/01/18', '宿題', '=IF(Z1="","",Z1)');
  formula('2027/01/18', '学習内容1', '=IF(Z1="","",Z1)');
  formula('2027/01/19', '6校時', '=IF(Z1="","",Z1)');
  formula('2027/01/20', '宿題', '=ARRAYFORMULA(IF(Z2:Z="","",Z2:Z))'); // 下の日まで、1つの数式で出している
  w.saveWeek(days => { days[0].periods[0].subject = '国語'; }, '2027/01/18');
  w.save({ mail: false });
  const before = { ...formulas };
  const result = w.run();
  assert.deepEqual(w.sheet(PLAN).formulas, before, '数式が消えています');
  assert.deepEqual([w.get('2027/01/18', '宿題'), w.get('2027/01/18', '持ち物')], ['', 'なふだ'], '同じ日の、ほかの欄には入る');
  assert.deepEqual([w.get('2027/01/18', '単元1'), w.get('2027/01/18', '学習内容1')], ['', ''], '単元だけが入ることもない');
  assert.deepEqual(w.subjects('2027/01/19'), ['', '', '', '', '', ''], '1コマでも数式がある日には、時間割を入れない');
  assert.deepEqual([w.get('2027/01/20', '宿題'), w.get('2027/01/21', '宿題')], ['', '']);
  assert.match(result.gaps[0], /^1\/18\(月\) 単元（1校時）、宿題$/);
});

test('1コマでも書いてある日には、時間割を入れない（5時間の日は5時間のまま）', () => {
  const w = january();
  ['国語', '算数', '理科', '理科', '図工'].forEach((subject, i) => w.put('2027/01/19', `${i + 1}校時`, subject));
  w.put('2027/01/20', '学習内容3', '校外学習の話し合い');
  w.put('2027/01/21', '行事', '避難訓練');
  w.save();
  const result = w.run();
  assert.deepEqual(w.subjects('2027/01/19'), ['国語', '算数', '理科', '理科', '図工', '']);
  assert.equal(w.get('2027/01/19', '朝学習'), '朝の歌', '時間割を入れない日の朝学習は、「いつもの…」から');
  assert.equal(w.get('2027/01/19', '単元3'), '冬の星 1/2', '空いている単元は入る');
  assert.deepEqual(w.subjects('2027/01/20'), ['', '', '', '', '', ''], '教科が無くても、学習内容が書いてあれば入れない');
  assert.equal(w.get('2027/01/20', '宿題'), '', '1校時に予定が無い日は、登校日と見ない');
  assert.deepEqual(w.subjects('2027/01/21'), ['国語', '国語', '算数', '外国語活動', '総合', ''], '行事だけの日には入れる');
  // 先生が書いた週の中で空いていた日は、わざと空けてあるかもしれないので、知らせる
  assert.match(result.notes[0], /^1\/18\(月\)、1\/21\(木\)、1\/22\(金\) は、授業が1つも書いていなかったので、固定時間割を入れました。休みの日なら/);
});

test('空きコマは空きコマのまま。単元も入らない', () => {
  const w = january();
  const timetable = w.ok('getTimetableForEditor').data;
  timetable[0].freePeriods = [false, true, false, false, false, true];
  w.ok('saveTimetableFromEditor', timetable);
  w.save();
  const result = w.run();
  assert.deepEqual([w.get('2027/01/18', '2校時'), w.get('2027/01/18', '単元2'), w.get('2027/01/18', '学習内容2')], ['算数', '', MARK]);
  assert.deepEqual([w.get('2027/01/18', '6校時'), w.get('2027/01/18', '学習内容6')], ['', MARK]);
  assert.equal(w.get('2027/01/19', '単元2'), '小数 2/3', '飛ばした1時間は、次の算数に入る');
  assert.equal(result.gaps[0], '1/18(月) 単元（3・4・5校時）', '空きコマは「まだ空いている所」に入れない');
});

test('祝日・長期休業・行事に休みとある日には何も入れず、わけを知らせる。月曜が祝日の週も動く', () => {
  const w = at('2027/01/08'); // 次の週の 1/11(月) は成人の日
  w.put('2027/01/12', '行事', '日曜参観の代休');
  w.put('2027/01/13', '行事', '大雪のため臨時休業');
  w.put('2027/01/13', '1校時', '国語');
  w.save();
  const result = w.run();
  assert.deepEqual(result.off, ['1/11(月) 成人の日', '1/12(火) 行事に「代休」', '1/13(水) 行事に「休業」']);
  assert.deepEqual([w.day('2027/01/11'), w.day('2027/01/12')], [{}, { '行事': '日曜参観の代休' }]);
  assert.deepEqual(w.day('2027/01/13'), { '行事': '大雪のため臨時休業', '1校時': '国語' });
  assert.equal(w.get('2027/01/14', '1校時'), '国語');
  assert.deepEqual(result.filled.map(line => line.split(' ')[0]), ['1/14(木)', '1/15(金)']);
  assert.match(w.mails()[0].body, /■ 休みと見て入れなかった日\n・1\/11\(月\) 成人の日\n/);
});

test('冬休みの週には入れない。全部が休みの週は、メールも送らない', () => {
  const w = at('2027/01/01'); // 次の週は 1/4(月)〜。1/7(木) までは、はじめから入れてある冬休み
  w.save();
  assert.deepEqual(w.run().off, ['1/4(月) 冬休み', '1/5(火) 冬休み', '1/6(水) 冬休み', '1/7(木) 冬休み']);
  assert.deepEqual(w.result().filled.map(line => line.split(' ')[0]), ['1/8(金)']);

  const all = at('2026/12/25');
  all.save();
  const before = all.texts(PLAN);
  const result = all.run();
  assert.deepEqual([result.ok, result.filled, result.gaps, result.off.length, all.points()], [true, [], [], 5, 0]);
  assert.deepEqual(all.texts(PLAN), before, '冬休みの日に書いてある時間割にも、宿題などを足さない');
  assert.equal(all.world.mails.length, 0);
});

test('行事のことばから、休みの日かどうかを読む。迷うときは、休みと見る', () => {
  const w = january();
  w.save({ mail: false });
  const off = ['振替休業日', '振替休日', '代休', '運動会の代休', '臨時休校', '開校記念日', '創立記念日', '学校閉庁日', '学級閉鎖（1組）',
    '開港記念日', '県民の日', '冬季休業', '休み', 'お休み', '朝会\n学校休み', '全校はお休み', '冬休み（〜1/20）', '休日', '入試のため休み',
    '運動会の振りかえ休み', '大雪で休み！', '休', '（休）', '臨休', '三連休', '臨時休み（大雪）', '学校はお休みです', 'おやすみ', '休みの日', '午後休み',
    '午前中休み', '大会中休み', '３日間休み', '朝会\n休み', '秋休み前半', '休業日（休み明けは22日）', '給食なし・休み', '卒業式 1〜4年休み', '運動会の振替', '振替（運動会）',
    '振り替え', 'ふりかえ休日', '運動会のふりかえ', 'ふりかえ（運動会）', '振りかえ日', '土曜授業の振替', '運動会の繰り替え', '学校閉庁', '学校閉校日', '１年閉鎖',
    '児童登校なし（職員研修）', '授業無し', '授業はありません', '児童は登校しません', '登校しない日', '学校のない日', '授業休止', '開校記念', '開校記念日 研修会',
    '創立１５０周年記念日', '市民の日', '祝日', '（祝）', '自宅学習', '自宅学習 休み', '在宅学習', '家庭学習日', '家庭学習期間', '家庭学習（全学年）', '年末年始', 'ＧＷ',
    'ゴールデンウィーク'];
  const school = ['', '昼休み なわとび大会', '中休み 読み聞かせ', '20分休み 図書室開放', '休み時間の使い方', 'クラブ休み', 'ことばの教室休み',
    '夏休み作品展', '冬休み明けテスト', '休業前の集会', '休日参観', '土曜授業の振替授業', '休けい所づくり', '都道府県の学習',
    'ひるやすみ たてわり遊び', '業間休み 長なわ', '中間休み', '長休み', '部活動休み', '委員会 休み', '給食休み', '水泳休み', '朝学習休み', '朝の会 休み',
    '朝休み・大休み・行間休みの遊び', 'なかやすみ、やすみじかんのやくそく', '３校時後の中休み', '朝読書休み・朝会休み・集会休み・練習休み',
    'SC休み・支援員休み・図書室休み・通級休み・学童休み', '担任休み・教頭 休み・補充学習 休み・放課後学習休み', 'ＡＬＴ休み', 'スクールカウンセラーお休み', '図書ボランティア休み', '教育実習休み', '専科休み', '担任の先生はお休み', '校長 休み', '夏休み前集会',
    '夏休み直前個人面談', '学級閉鎖解除', '長期休業中の課題配付', '冬休みのしおり配付', '夏休みの宿題と、夏休み自由研究の提出',
    '冬休み図書の貸出、冬休み読書の記録、夏休みの計画', '冬休みのくらし、冬休み生活表、夏休み事前指導', 'ゴールデンウイークの思い出', 'ＧＷ明け集会', '年末年始の過ごし方', '図書館休館', 'プール休止',
    '休暇村で宿泊学習', '産休の先生の離任式', '開校記念集会', '開校記念日の集会', '創立１５０周年記念運動会',
    '開校記念児童集会・開校記念全校朝会・創立記念音楽会・創立記念祝賀会・創立記念式典・開校記念行事・県民の日献立', '県民の日給食', '振り替え授業・繰り替え授業',
    '休日授業参観・休日学校公開・休憩スペースづくり', '時の記念日', '１学期のふりかえり',
    '２学期をふりかえって', 'くりかえし練習', '家庭学習週間', '学級GWT', '祝 卒業', '自然教室 閉校式'];
  const days = ['2027/01/18', '2027/01/19', '2027/01/20', '2027/01/21', '2027/01/22'];
  for (const [events, isOff] of [[off, true], [school, false]]) {
    for (let i = 0; i < events.length; i += days.length) {
      const one = copyOf(w);
      const five = events.slice(i, i + days.length);
      five.forEach((event, day) => one.put(days[day], '行事', event));
      one.ok('prepareNextWeekFromWeb', PLAN);
      five.forEach((event, day) => assert.equal(one.get(days[day], '1校時') === '', isOff, event || '（空）'));
    }
  }
});

test('カードとマニュアルに書いてある「休みのことば」は、どれも休みと読む', () => {
  for (const file of ['App.html', 'MANUAL.md', 'docs/manual/manual.md', 'README.md']) {
    const words = /休みのことば（([^）]+) など）/.exec(fs.readFileSync(file, 'utf8'))[1].split('・');
    assert.ok(words.length >= 10, file);
    for (let i = 0; i < words.length; i += 5) {
      const w = january();
      const five = words.slice(i, i + 5);
      five.forEach((word, day) => w.put(`2027/01/${18 + day}`, '行事', word));
      assert.equal(w.press(PLAN).result.off.length, five.length, `${file}: ${five.join('・')}`);
    }
  }
});

test('休みと見たわけには、休みのことばだけを出す（行事の文は、メールに写さない）', () => {
  const w = january();
  ['面談（児童A）のあと、運動会の振替休業日', '児童Aの転出、学校はお休みです', '児童A 授業なし'].forEach((event, i) => w.put(`2027/01/${18 + i}`, '行事', event));
  w.save();
  assert.deepEqual(w.run().off, ['1/18(月) 行事に「振替休業日」', '1/19(火) 行事に「休み」', '1/20(水) 行事に「授業なし」']);
  assert.ok(!w.mails()[0].body.includes('児童A'));
});

test('行事に休みのようなことばがあるのに、学校のある日と読んで時間割を入れた日は、知らせる', () => {
  const w = january(); // どの日にも、授業はまだ書いていない
  w.put('2027/01/19', '行事', '避難訓練');
  w.put('2027/01/20', '行事', '委員会休み');
  w.save();
  const notes = w.run().notes.filter(note => note.includes('休みの日なら'));
  assert.deepEqual(notes, ['1/20(水) は、授業が1つも書いていなかったので、固定時間割を入れました。休みの日なら、消して、行事に「代休」などと書いてください。']);

  const written = january(); // 1日だけ書いてあれば、ほかの日を、1日ずつ名前で知らせる
  written.put('2027/01/18', '1校時', '国語');
  written.save();
  assert.match(written.run().notes[0], /^1\/19\(火\)、1\/20\(水\)、1\/21\(木\)、1\/22\(金\) は、授業が1つも書いていなかった/);
});

test('続けて動いても、2回目は何も書かない。復元ポイントもメールも増えない', () => {
  const w = january();
  w.save();
  w.run();
  const everything = () => w.titles().map(w.texts);
  const before = everything();
  const again = w.run();
  assert.deepEqual(everything(), before, '2回目なのに、シートへ書いています');
  assert.deepEqual([again.ok, again.filled, w.points(), w.world.mails.length], [true, [], 1, 1]);
  assert.match(again.message, /新しく入れる所はありませんでした/);

  // 先生が1つ消せば、そこだけ入る。空いている所が変われば、また知らせる
  w.saveWeek(days => { days[0].homework = ''; }, '2027/01/18');
  assert.deepEqual(w.run().filled, ['1/18(月) 宿題']);
  assert.deepEqual([w.points(), w.world.mails.length], [2, 2]);
});

test('復元ポイント「次の週の下準備の前」で、その週がまるごと元に戻る', () => {
  const w = january();
  w.saveWeek(days => {
    days[1].periods[0].subject = '国語'; days[1].homework = 'プリント'; days[2].event = '代休'; days[3].morning = '計算';
  }, '2027/01/18');
  w.save();
  const before = w.texts(PLAN);
  w.run();
  assert.notDeepEqual(w.texts(PLAN), before);
  const points = w.ok('listRestorePointsFromWeb', 10).items.filter(item => item.label === '次の週の下準備の前');
  assert.equal(points.length, 1);
  w.ok('restoreWeekSnapshotFromWeb', points[0].id);
  assert.deepEqual(w.texts(PLAN), before);
});

test('復元ポイントを作れなければ、何も書かない', () => {
  const w = january();
  w.save();
  const before = w.texts(PLAN);
  w.world.google.failNext = url => (/_週案_復元ポイント.*append/.test(decodeURIComponent(url)) ? { code: 403, body: '{"error":{"message":"保護されています"}}' } : null);
  const result = w.run();
  assert.equal(result.ok, false);
  assert.match(result.message, /復元ポイントを作れなかったので、何も入れていません/);
  assert.deepEqual(w.texts(PLAN), before);
});

test('AIは呼ばない。通信する先は Google スプレッドシートだけ', () => {
  const w = january();
  Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: 'KEY-FOR-TEST' });
  w.save();
  const from = w.world.google.log.length;
  w.run();
  w.ok('prepareNextWeekFromWeb', PLAN);
  const hosts = new Set(w.world.google.log.slice(from).map(entry => new URL(entry.url).host));
  assert.deepEqual([...hosts], ['sheets.googleapis.com']);
  assert.equal(w.world.google.geminiCalls.length, 0);
});

test('メールは、先生が「オン」で保存したときだけ、本人だけに送る', () => {
  const w = january();
  assert.equal(w.ok('prepareNextWeekFromWeb', PLAN).result.mail, '', '設定を保存していなければ、ボタンで動かしても送らない');
  assert.equal(w.world.mails.length, 0);
  assert.equal(w.get('2027/01/18', '1校時'), '国語', 'ボタンは、毎週の設定がオフでも動く');

  const quiet = january();
  quiet.save({ mail: false });
  assert.equal(quiet.run().mail, '');
  assert.equal(quiet.world.mails.length, 0);

  const broken = january();
  broken.save();
  broken.world.mailError = 'Service invoked too many times for one day: email.';
  const result = broken.run();
  assert.deepEqual([result.ok, result.mail], [true, 'failed'], 'メールを送れなくても、下準備はできている');
  broken.world.mailError = '';
  assert.equal(broken.run().mail, 'sent', '送れなかった「まだ空いている所」は、次に動いたときに送る');
});

test('足りないものがあるときは、例外にしないで、わけを知らせる', () => {
  const failed = (w, message) => {
    const result = w.run();
    assert.equal(result.ok, false);
    assert.match(result.message, message);
    assert.deepEqual(w.mails().map(mail => mail.subject), ['【週案】来週の下準備ができませんでした']);
    assert.ok(w.mails()[0].body.includes(result.message));
    const pressed = w.press(PLAN);
    assert.deepEqual([pressed.success, pressed.error], [false, result.message]);
    assert.equal(w.world.mails.length, 1, 'ボタンのときは、画面に出るので、メールはいらない');
  };
  const noRows = at('2027/04/09'); // カレンダーの終わりより先
  noRows.save();
  failed(noRows, /^4\/12\(月\) など 5日 は、週案のシートに行が無いので、入れていません。.*年間カレンダー生成機能/);

  const noPlan = january();
  noPlan.save();
  noPlan.sheet(PLAN).title = '消した';
  failed(noPlan, /データベース/);

  const noHolidays = january();
  noHolidays.save();
  delete noHolidays.world.scriptProps.holidayDates;
  failed(noHolidays, /祝日の一覧がまだ無いので、何も入れていません/);
  assert.deepEqual(noHolidays.day('2027/01/18'), {});
});

test('単元マスタが無くても、時間割と、いつもの宿題などは入る', () => {
  const w = january();
  w.sheet(UNITS).title = '別の名前';
  w.save();
  const result = w.run();
  assert.equal(result.ok, true, result.message);
  assert.deepEqual([w.get('2027/01/18', '1校時'), w.get('2027/01/18', '単元1'), w.get('2027/01/18', '宿題')], ['国語', '', '音読']);
  assert.match(result.notes[0], /「単元マスタ」が見つからないので、単元と学習内容は入れていません/);
});

test('ほかの書きこみが動いていたら、少し待って、もう一度だけ試す', () => {
  const w = january();
  w.save();
  const waits = [];
  w.world.locks.user.set(EMAIL, 'ほかの画面');
  w.world.onSleep = ms => { waits.push(ms); w.world.locks.user.delete(EMAIL); };
  assert.equal(w.run().ok, true);
  assert.deepEqual(waits, [60000]);

  const busy = january();
  busy.save();
  const before = busy.texts(PLAN);
  busy.world.locks.user.set(EMAIL, 'ほかの画面');
  assert.match(busy.run().message, /ほかの保存や書きこみが終わらなかった/);
  assert.deepEqual(busy.texts(PLAN), before);
  assert.equal(busy.world.locks.user.get(EMAIL), 'ほかの画面', 'ほかの画面のロックを外しています');
  assert.equal(busy.mails()[0].subject, '【週案】来週の下準備ができませんでした');
});

test('待つあいだに学級を切り替えたら、新しい学級に入れる。オフにしたら、何もしない', () => {
  const whileWaiting = (w, act) => {
    w.world.locks.user.set(EMAIL, 'ほかの画面');
    w.world.onSleep = () => { w.world.locks.user.delete(EMAIL); act(); };
    return w.run();
  };
  const w = january();
  w.ok('setMultiClassEnabledFromWeb', true);
  const second = w.ok('addClassFromWeb', '2組', 4).classes[1].sheetName;
  w.ok('switchActiveClassFromWeb', PLAN);
  w.save();
  const first = w.texts(PLAN);
  assert.match(whileWaiting(w, () => w.ok('switchActiveClassFromWeb', second)).message, /「2組」の1\/18\(月\) からの週に、5日分を入れました/);
  assert.deepEqual(w.texts(PLAN), first, '待つ前に開いていた学級に入れています');

  for (const owner of [undefined, 'ほかの画面']) { // ほかの書きこみが終わらなくても、オフにしてあれば「できませんでした」とは知らせない
    const off = january();
    off.save();
    const before = off.texts(PLAN);
    const turnOff = () => { off.save({ enabled: false }); if (owner) off.world.locks.user.set(EMAIL, owner); };
    assert.equal(whileWaiting(off, turnOff), null, 'オフにしたのに、結果が残っています');
    assert.deepEqual(off.texts(PLAN), before);
    assert.deepEqual([off.world.mails.length, off.world.locks.user.get(EMAIL)], [0, owner]);
  }
});

test('複数学級：いま開いている学級の週案だけに入れる', () => {
  const w = january();
  w.ok('setMultiClassEnabledFromWeb', true);
  const second = w.ok('addClassFromWeb', '2組', 4).classes[1].sheetName;
  w.ok('switchActiveClassFromWeb', second);
  w.save();
  const first = w.texts(PLAN);
  const result = w.run();
  assert.match(result.message, /「2組」の1\/18\(月\) からの週に、5日分を入れました/);
  assert.deepEqual(w.texts(PLAN), first, '開いていない学級まで変えています');
  assert.equal(w.get('2027/01/18', '1校時', second), '国語');
});

test('複数学級：開いている学級のシートが見つからなければ、ほかの学級に書かない', () => {
  const w = january();
  w.ok('setMultiClassEnabledFromWeb', true);
  const second = w.ok('addClassFromWeb', '2組', 4).classes[1].sheetName;
  w.ok('switchActiveClassFromWeb', second);
  w.save();
  w.ok('getWeeklyPlansV2', ['2027/01/18']); // シートの一覧を覚える
  w.sheet(second).title = '4年2組';
  const first = w.texts(PLAN);
  const result = w.run();
  assert.equal(result.ok, false);
  assert.match(result.message, /学級「2組」のシート「.+」が見つかりません/);
  assert.deepEqual(w.texts(PLAN), first);
});

test('年度が変わる週：3月までの日だけを見て、4月からの日には、保存し直すまで入れない', () => {
  const w = at('2027/03/26'); // 次の週は 3/29(月)〜4/2(金)
  w.ok('saveVacationDatesFromWeb', { springStart: '2027-03-30', springEnd: '2027-04-06' });
  w.save();
  const result = w.run();
  assert.deepEqual(result.filled.map(line => line.split(' ')[0]), ['3/29(月)']);
  assert.deepEqual(result.off, ['3/30(火) 春休み', '3/31(水) 春休み']);
  assert.match(result.gaps[0], /^4\/1\(木\)、4\/2\(金\) は新しい年度なので、入れていません/);
  assert.deepEqual([w.day('2027/04/01'), w.day('2027/04/02')], [{}, {}]);

  // 4月になっても、前の年度の設定のままでは、前の学級の時間割を入れない
  w.world.now = new Date(2027, 3, 2, 6, 30).getTime();
  const april = w.run();
  assert.equal(april.ok, false);
  assert.match(april.message, /^4\/5\(月\) など 5日 は新しい年度なので.*「保存」をもう一度押してください/);
  // 保存し直せば入る。前の年度に決めた春休みが4月へ続いていれば、その日は休み
  w.save();
  const noCalendar = w.run();
  assert.deepEqual(noCalendar.off, ['4/5(月) 春休み', '4/6(火) 春休み']);
  assert.match(noCalendar.gaps[0], /^4\/7\(水\)、4\/8\(木\)、4\/9\(金\) は、週案のシートに行が無いので/);
  assert.equal(noCalendar.mail, 'sent', '入れられなかった日があることは、知らせる');
  w.ok('generateAnnualCalendar', 2027, '2027-04-05', { allowDrop: true });
  assert.deepEqual(w.run().filled.map(line => line.split(' ')[0]), ['4/7(水)', '4/8(木)', '4/9(金)']);
});

test('アプリの外で消えた文字をまだ確かめていない日には、入れない（消えたことに気づけなくなるため）', () => {
  const w = january();
  w.saveWeek(days => { days[1].homework = '先生が決めた宿題'; }, '2027/01/18');
  w.check();
  w.put('2027/01/19', '宿題', '');
  w.save();
  const result = w.run();
  assert.deepEqual(w.day('2027/01/19'), {});
  assert.match(result.gaps[0], /^1\/19\(火\) は、アプリの外で消えた文字があるので、入れていません/);
  assert.equal(w.get('2027/01/18', '宿題'), '音読', 'ほかの日には入る');
  const changes = w.check('2027/01/18').days;
  assert.deepEqual(changes.map(day => [day.date, day.cells.map(cell => cell.before)]), [['2027/01/19', ['先生が決めた宿題']]]);
});

test('先の週にもう書いてある時間は、2つ作らない', () => {
  const w = january();
  w.saveWeek(days => {
    days[0].periods[0] = { subject: '国語', unit: 'ごんぎつね 4/4', content: '感想を書く' };
  }, '2027/02/01');
  w.save();
  const result = w.run();
  assert.equal(w.get('2027/01/18', '単元1'), '', '国語は、先まで書いてあるので入れない');
  assert.equal(w.get('2027/01/18', '単元2'), '小数 2/3', 'ほかの教科は入る');
  assert.ok(result.notes.includes('国語の「ごんぎつね 4/4」は、先の 2/1(月) にもう書いてあるので、国語の単元は入れていません。'), result.notes.join('\n'));
  assert.match(result.gaps[0], /1・3・4・5校時/);
});

test('気をつけることが長くても多くても、結果を覚えられる', () => {
  const w = january();
  for (let i = 0; i < 12; i++) { // 総時数が単元マスタと合わない単元が12こ
    const date = ['2027/01/12', '2027/01/13'][i % 2];
    const period = Math.floor(i / 2) + 1;
    const unit = `${i + 1}つめの${'長い名前の'.repeat(40)}単元`;
    w.sheet(UNITS).grid.push(['国語', unit, 5, 1, '読む']);
    w.put(date, `${period}校時`, '国語');
    w.put(date, `単元${period}`, `${unit} 1/9`);
  }
  w.save();
  const result = w.run();
  assert.equal(result.ok, true, result.message);
  assert.equal(result.notes.length, 9);
  assert.ok(result.notes.every(note => note.length <= 150));
  assert.match(result.notes[8], /^ほかに\d+件あります。$/);
});

test('長期休業：決めた期間を使う。決めていない期間は、はじめから入れてある日付で見る', () => {
  const w = january();
  assert.deepEqual(w.ok('getWeeklyPrepSettings').vacations.map(item => [item.name, item.start, item.end]), [['春休み', '2027/03/26', '2027/03/31']]);
  const shown = w.ok('getDefaultExclusionDates');
  assert.deepEqual([shown.summerStart, shown.winterEnd, shown.springStart], ['2026-07-21', '2027-01-07', '2027-03-26']);

  const refuse = (dates, message) => assert.match(w.call('saveVacationDatesFromWeb', dates).error, message);
  refuse({}, /日付を入れてから/);
  refuse({ winterStart: '2027-01-07', winterEnd: '2026-12-26' }, /冬休みは、始まりの日と終わりの日を/);
  refuse({ springStart: '2027-03-26' }, /春休みは/);

  w.ok('saveVacationDatesFromWeb', { winterStart: '2026-12-24', winterEnd: '2027-01-19', springStart: '', springEnd: '' });
  assert.deepEqual(w.ok('getWeeklyPrepSettings').vacations.map(item => [item.name, item.start, item.end]),
    [['冬休み', '2026/12/24', '2027/01/19'], ['春休み', '2027/03/26', '2027/03/31']]);
  const kept = w.ok('getDefaultExclusionDates');
  assert.deepEqual([kept.winterEnd, kept.summerStart, kept.springEnd], ['2027-01-19', '2026-07-21', shown.springEnd], '次に開いたときも、同じ日付が入る');
  w.save({ mail: false });
  assert.deepEqual(w.run().off, ['1/18(月) 冬休み', '1/19(火) 冬休み']);

  // 年間一括転記で使った期間も覚える。日付を入れずに転記しても、前に決めた期間は消えない
  w.ok('processBulkTransferWithExclusion', { springStart: '2027-03-20', springEnd: '2027-04-05' }, PLAN);
  w.ok('processBulkTransferWithExclusion', {}, PLAN);
  assert.equal(w.ok('getDefaultExclusionDates').springStart, '2027-03-20');
  // 次の年度になったら、前の年度の日付は出さない
  w.world.now = new Date(2027, 3, 12, 9, 0).getTime();
  assert.equal(w.ok('getDefaultExclusionDates').summerStart, '2027-07-21');
});

test('ボタンは、画面に出ている学級とちがえば、書かずに止まる', () => {
  const w = january();
  w.ok('setMultiClassEnabledFromWeb', true);
  const second = w.ok('addClassFromWeb', '2組', 4).classes[1].sheetName;
  w.ok('switchActiveClassFromWeb', second);
  const before = [PLAN, second].map(w.texts);
  const answer = w.press(PLAN);
  assert.equal(answer.success, false);
  assert.match(answer.error, /学級が「2組」に切り替わっ/);
  assert.deepEqual([PLAN, second].map(w.texts), before);
});
