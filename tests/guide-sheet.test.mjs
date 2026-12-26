// 案内のシート（23_GuideSheet.gs）に書いてあることが、アプリの本当の動きと合っているかの検査。
//
// 案内は、スプレッドシートを直接なおす先生やAIが「このとおりに書けばよい」と信じる文章である。
// 処理のほうを変えて案内を直し忘れると、案内どおりに書いたのに時数に数えられない・子どもに
// 届かない、という見つけにくい間違いになる。そこで、書いてある例を1つずつ本物の処理に通す。
import test from 'node:test';
import assert from 'node:assert/strict';
import { withRuntime, fireTrigger } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL, MONDAY, PLAN, UNITS, TASKS } from './helpers/outside-changes.mjs';

const GUIDE = 'はじめに読む（直接なおすときのきまり）';
const THU = '2026/12/24';
const FRI = '2026/12/25';
const SUN = '2026/12/27';
const NEXT_MON = '2026/12/28';

const guideOf = w => new Map(w.texts(GUIDE).filter(row => row[0]).map(row => [row[0], { rule: row[1] || '', example: row[2] || '' }]));
const row = (w, start) => {
  const found = [...guideOf(w)].find(([name]) => name.startsWith(start));
  assert.ok(found, `案内に「${start}」の行がありません`);
  return found[1];
};
test('案内は、かくれていない先頭のシートで、項目・きまり・例の3列。長すぎて切れる欄が無い', () => {
  const w = outsideWorld();
  assert.equal(w.titles()[0], GUIDE);
  assert.notEqual(w.sheet(GUIDE).hidden, true);
  const rows = w.texts(GUIDE).filter(items => items.length);
  assert.deepEqual(rows[0], ['項目', 'きまり', '例']);
  rows.slice(1).forEach(items => {
    assert.ok(items.length >= 2 && items.length <= 3, JSON.stringify(items));
    assert.ok(items[1].length > 0 && items[1].length <= 400, `${items[0]}：長すぎます（${items[1].length}字）`);
  });
});

test('案内に出てくるシート名と見出しは、本当にある', () => {
  const w = outsideWorld();
  const titles = w.titles();
  const headings = [PLAN, UNITS, TASKS].flatMap(title => w.sheet(title).grid[0].map(String));
  // 「…」で書いてあるシート名
  const place = row(w, '直してよい場所').rule + row(w, '変えてはいけない所').rule;
  const named = [...place.matchAll(/「([^」]+)」/g)].map(match => match[1]);
  assert.deepEqual(named, [PLAN, UNITS, TASKS, 'ログ', '学級通信データ', '_週案_']);
  named.slice(0, 5).forEach(title => assert.ok(titles.includes(title), `シートがありません: ${title}`));
  assert.ok(titles.some(title => title.startsWith('_週案_')));
  // 週案の欄ごとの決まり：項目名を「・」で分けたものが、そのまま見出し
  for (const start of ['行事・', '時程', '振り返り・振り返り状態']) {
    const name = [...guideOf(w).keys()].find(key => key.startsWith(start));
    name.split('・').forEach(heading => assert.ok(headings.includes(heading), `見出しがありません: ${heading}`));
  }
  for (const [start, make] of [['N校時', n => `${n}校時`], ['単元N', n => `単元${n}`], ['学習内容N', n => `学習内容${n}`]]) {
    row(w, start);
    for (let n = 1; n <= 6; n++) assert.ok(headings.includes(make(n)), `見出しがありません: ${make(n)}`);
  }
  assert.deepEqual([...row(w, '読むとき').rule.matchAll(/「([^」]+)」/g)].map(match => match[1]), [PLAN, '振り返り', '振り返り状態']);
  ['第何週', '日付', '曜日'].forEach(heading => {
    assert.ok(row(w, 'データベース：1日').rule.includes(`「${heading}」`));
    assert.ok(headings.includes(heading), heading);
  });
  assert.ok(row(w, '単元マスタ').rule.includes('「総時間数」') && headings.includes('総時間数'));
  assert.ok(row(w, '学習内容N').rule.includes('「時間ごとの学習活動」') && headings.includes('時間ごとの学習活動'));
  ['TaskID', 'Status', 'Priority', 'DueDate'].forEach(heading => {
    assert.ok(row(w, 'タスク').rule.includes(heading) && headings.includes(heading), heading);
  });
});

/** 案内のとおりにシートへ書いたあと、アプリの処理を直接呼ぶ。 */
const app = (w, body) => withRuntime(w.world, EMAIL, body);
/** Classroom へ自動で投稿できるようにして、dateStr の16時に投稿の時刻が来たことにする。投稿した文を返す。 */
const autoPost = (w, day) => {
  w.world.courses.set(EMAIL, [{ id: 'COURSE-1', name: '4年2組' }]);
  w.world.now = new Date(2026, 11, day, 16, 0, 0).getTime();
  w.ok('saveAppSettings', { ...w.call('getAppSettings'), courseName: '4年2組', postHour: '16', autoPostHold: false });
  const before = w.world.announcements.length;
  fireTrigger(w.world, w.world.triggers.find(item => item.handler === 'postScheduleToClassroom'));
  return w.world.announcements.slice(before).map(item => item.announcement.text);
};

// ---------------------------------------------------------------- 週案の書きかた

test('校時の例は、どれもアプリが読める書きかたで、合わせて1コマに数えられる', () => {
  const w = outsideWorld();
  const examples = row(w, 'N校時').example.split(' ／ ');
  assert.deepEqual(examples, ['国語', '国語2/3 行事1/3', '行事']);
  app(w, ctx => examples.forEach(example => {
    assert.equal(ctx.validateSubjectCellValue_(example).valid, true, example);
    const total = ctx.parseSubjectHours_(example).reduce((sum, item) => sum + item.fraction, 0);
    assert.ok(Math.abs(total - 1) < 1e-9, `${example} は ${total} コマ`);
  }));

  // きまりを破った書きかたは、本当に困ることになる（意味のない決まりを書いていないこと）
  app(w, ctx => {
    ['国語2/3', '国語２/３ 行事１/３', '国語 理科'].forEach(bad => assert.equal(ctx.validateSubjectCellValue_(bad).valid, false, bad));
    assert.deepEqual([...ctx.parseSubjectHours_('国語（図書）')].map(item => item.subject), ['国語（図書）'], 'かっこ書きは別の教科になる');
  });
});

test('校時の例を書くと、時数の表にそのとおり足される', () => {
  const w = outsideWorld();
  const weekly = () => Object.fromEntries(w.ok('getHoursSummary', MONDAY).data.map(item => [item.subject, item.weekly]));
  w.put(THU, '1校時', ''); w.put(THU, '2校時', ''); w.put(THU, '3校時', '');
  const before = weekly();
  row(w, 'N校時').example.split(' ／ ').forEach((example, index) => w.put(THU, `${index + 1}校時`, example));
  const after = weekly();
  assert.equal(Math.round((after['国語'] - before['国語']) * 10) / 10, 1.7); // 1 + 2/3
  assert.equal(Math.round(((after['行事'] || 0) - (before['行事'] || 0)) * 10) / 10, 1.3); // 1/3 + 1
});

test('単元の例は、単元名・何時間目・総時間数に分かれ、進み具合に数えられる', () => {
  const w = outsideWorld();
  const { example } = row(w, '単元N');
  const { unitName, currentHour, totalHours } = app(w, ctx => ctx.parseUnitProgress_(example));
  assert.deepEqual([unitName, currentHour, totalHours], ['ごんぎつね', 3, 8]);

  const unit = () => w.ok('getUnitProgressIndexFromWeb', true).subjects['国語'];
  assert.equal(unit().units[0].plannedHour, 2);
  w.put(THU, '単元1', 'ごんぎつね 3/4');
  assert.equal(unit().units[0].plannedHour, 3);
  // 単元マスタとちがう名前にすると、別の単元になってしまう
  w.put(THU, '単元1', 'ごん、おまえだったのか 3/4');
  assert.equal(unit().units[0].plannedHour, 2);
  assert.deepEqual(unit().orphans.map(item => item.unitName), ['ごん、おまえだったのか']);
});

test('分け合うコマの単元は、単元マスタにある教科のもの。どちらもあれば、分数の大きいほう、同じなら先のほう', () => {
  const w = outsideWorld();
  assert.ok(row(w, '単元N').rule.includes('単元マスタにある教科のものを書きます（どちらもあるときは、分数の大きいほう。同じなら先に書いたほう）'));
  const planned = subject => w.ok('getUnitProgressIndexFromWeb', true).subjects[subject].units[0].plannedHour;
  assert.deepEqual([planned('国語'), planned('算数')], [2, 1]);
  for (const cell of ['学級活動1/2 国語1/2', '国語1/2 算数1/2', '算数1/3 国語2/3']) {
    w.put(THU, '1校時', cell); w.put(THU, '単元1', '');
    assert.equal(planned('国語'), 2, cell);
    w.put(THU, '単元1', 'ごんぎつね 3/4');
    assert.equal(planned('国語'), 3, cell);
  }
  // 逆の教科のものを書くと、どちらの単元にも数えられない（意味のない決まりを書いていないこと）
  w.put(THU, '単元1', '小数 2/3');
  assert.deepEqual([planned('国語'), planned('算数')], [2, 1]);
});

test('単元マスタに無い教科は、教科名だけでよい（保存でき、時数に数えられ、抜けとは言われない）', () => {
  const w = outsideWorld();
  assert.ok(row(w, '書くことが決まっていない欄').rule.includes('単元マスタに無い教科は、教科名だけにしておきます'));
  const weekly = subject => w.ok('getHoursSummary', MONDAY).data.find(item => item.subject === subject).weekly;
  const before = weekly('体育');
  w.put(THU, '4校時', '体育'); w.put(THU, '5校時', '図工');
  const answer = w.check();
  assert.deepEqual([answer.totalDays, answer.gaps], [1, []]);
  w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' });
  w.saveWeek(days => { days[3].afterschool = '学年会'; });
  assert.deepEqual([w.get(THU, '4校時'), w.get(THU, '単元4'), w.get(THU, '放課後')], ['体育', '', '学年会']);
  assert.equal(weekly('体育') - before, 1);
});

test('空き時間の例は、アプリが空き時間と読み、下に書いた仕事が分かれる', () => {
  const w = outsideWorld();
  const { rule, example } = row(w, '空き時間');
  app(w, ctx => {
    assert.ok(rule.includes('「' + ctx.markFreeContent_('').trim() + '」'), '区切りの行が、アプリの印と同じこと');
    assert.equal(ctx.isFreeContent_(example), true);
    assert.deepEqual({ ...ctx.splitFreeContent_(example) }, { subjectPart: '', taskPart: '学年だよりを作る' });
    assert.deepEqual({ ...ctx.splitFreeContent_('合奏の練習\n' + example) }, { subjectPart: '合奏の練習', taskPart: '学年だよりを作る' });
  });
  // 週案の画面でも、保存しても、そのまま残る
  w.put(MONDAY, '学習内容5', example);
  w.saveWeek(days => { days[1].homework = '音読'; });
  assert.equal(w.get(MONDAY, '学習内容5'), example);
  assert.equal(w.get(MONDAY, '5校時'), '音楽');
});

test('文字の欄に「4-2」「8:15」と打っても、そのまま入る', () => {
  const w = outsideWorld();
  assert.ok(row(w, 'データベース：1日').rule.includes('「4-2」や「8:15」もそのまま入ります'));
  const at = w.rowOf(THU) + 1;
  for (const [header, text] of [['宿題', '4-2'], ['登校前', '8:15'], ['持ち物', '1/2'], ['1校時', '007']]) {
    w.world.google.writeValues(w.sheet(PLAN), at, w.column(PLAN, header) + 1, [[text]], 'USER_ENTERED');
    assert.strictEqual(w.get(THU, header), text, header);
  }
});

test('同じ日付の行が2つあると、週案には上の行だけが出て、時数には両方が数えられる', () => {
  const w = outsideWorld();
  assert.ok(row(w, 'データベース：1日').rule.includes('週案には上の行しか出ないのに、時数には両方が数えられます'));
  const weekly = () => w.ok('getHoursSummary', MONDAY).data.find(item => item.subject === '国語').weekly;
  w.put(THU, '1校時', '国語');
  const before = weekly();
  const copy = w.sheet(PLAN).grid[w.rowOf(THU)].slice();
  copy[w.column(PLAN, '宿題')] = '下の行の宿題';
  w.sheet(PLAN).grid.push(copy);
  assert.equal(w.ok('getWeeklyPlanDataV2', MONDAY).days[3].homework, '漢字ドリル');
  assert.ok(weekly() > before);
});

test('時程は週案の画面に出ない。その日だけの変更は、行事に書けば出る', () => {
  const w = outsideWorld();
  assert.match(row(w, '時程').rule, /週案の画面に出ない欄です。.*行事の欄に書きます/);
  w.put(THU, '時程', '短縮日課@時程');
  w.put(THU, '行事', '短縮日課@行事');
  const shown = JSON.stringify(w.ok('getWeeklyPlanDataV2', MONDAY));
  assert.deepEqual([shown.includes('短縮日課@時程'), shown.includes('短縮日課@行事')], [false, true]);
});

test('朝学習は、教科名だけなら時数に数えられ、かっこ書きを足すと数えられない（モジュール学習の設定のとき）', () => {
  const w = outsideWorld();
  assert.ok(row(w, '行事・').rule.includes('朝学習で教科の学習をするときは、教科名だけを書きます（設定によって、時数に1/3時間ぶん数えます。かっこ書きを足すと数えられません）'));
  w.ok('saveAppSettings', { ...w.call('getAppSettings'), moduleEnabled: true });
  const weekly = text => {
    w.put(THU, '朝学習', text);
    return w.ok('getHoursSummary', MONDAY).data.find(item => item.subject === '国語').weekly;
  };
  const without = weekly('読書');
  assert.equal(Math.round((weekly('国語') - without) * 10) / 10, 0.3);
  assert.equal(weekly('国語（漢字の小テスト）'), without);
});

// ---------------------------------------------------------------- 子どもに届く文

test('Classroom に届くのは、つぎの授業の日の予定と持ち物、その日の行の宿題だけ', () => {
  const w = outsideWorld();
  const put = (day, header) => w.put(day, header, `${header}@${day.slice(-2)}`);
  const sent = ['行事', '朝学習', '持ち物'];
  const notSent = ['時程', '登校前', '中休み', '昼休み', '放課後', '学習内容1', '振り返り'];
  [THU, FRI].forEach(day => [...sent, ...notSent, '宿題', '単元1'].forEach(header => put(day, header)));
  const [text] = autoPost(w, 24);
  sent.concat('単元1').forEach(header => {
    assert.ok(text.includes(`${header}@25`), `${header} が届いていません\n${text}`);
    assert.ok(!text.includes(`${header}@24`), `${header} は、その日の行のものが届いています`);
  });
  assert.ok(text.includes('宿題@24') && !text.includes('宿題@25'), '宿題は、出す日の行のものが届く');
  notSent.forEach(header => assert.ok(!text.includes(header + '@'), `${header} が届いています\n${text}`));
  // 案内の文が、この動きのとおりに書いてあること
  const { rule } = row(w, 'Classroomへの投稿');
  assert.match(rule, /つぎの授業の日の行の「行事・朝学習・校時・単元・持ち物」と、その日の行の「宿題」/);
});

test('授業のない日は、教科だけを空にすると単元と学習内容が画面に残るので、3つとも空にする', () => {
  const w = outsideWorld();
  assert.ok(row(w, '授業のない日').rule.startsWith('1〜6校時の教科・単元・学習内容をすべて空にし、行事の欄に書きます'));
  w.put(FRI, '1校時', '国語'); w.put(FRI, '単元1', 'ごんぎつね 4/4'); w.put(FRI, '学習内容1', '感想を書く');
  w.put(FRI, '1校時', '');
  const { unit, content } = w.ok('getWeeklyPlanDataV2', MONDAY).days[4].periods[0];
  assert.deepEqual([unit, content], ['ごんぎつね 4/4', '感想を書く']);
});

test('1〜6校時が空の日は、授業のない日として、とばされる', () => {
  const w = outsideWorld();
  for (let n = 1; n <= 6; n++) w.put(FRI, `${n}校時`, '');
  w.put(FRI, '行事', '冬休みに入る日');
  assert.match(autoPost(w, 24)[0], /あしたのよてい📅（2026\/12\/28（月）/);
  assert.deepEqual(autoPost(w, 25), [], '授業のない日には、投稿しない');
});

// ---------------------------------------------------------------- 振り返り・まとめ

test('振り返り状態は「完了」「保留」、空の3つ。完了だけが、書きのこしの一覧から消える', () => {
  const w = outsideWorld();
  w.put(MONDAY, '振り返り状態', '完了');
  w.put('2026/12/22', '振り返り状態', '保留');
  const pending = w.ok('getPendingReflections').list.filter(item => item.date >= MONDAY && item.date <= '2026/12/23');
  assert.deepEqual(pending.map(item => [item.date, item.status]), [['2026/12/23', ''], ['2026/12/22', '保留']]);
  assert.match(row(w, '振り返り・').rule, /完了 か 保留 か空/);
});

test('週のまとめは、その週の日曜日の「振り返り」に書くと、その週の画面に出る', () => {
  const w = outsideWorld();
  const { example } = row(w, '週のまとめ');
  const [heading, text] = example.split('\n');
  const summary = () => w.ok('getWeeklyPlanDataV2', MONDAY).weekSummary;
  w.put(SUN, '振り返り', example);
  assert.equal(summary(), text);
  assert.equal(w.ok('getWeeklyPlanDataV2', NEXT_MON).weekSummary, '');
  // 見出しより上は、日曜日の振り返り
  w.put(SUN, '1校時', '学活');
  w.put(SUN, '振り返り', `運動会は晴れた。\n\n${example}`);
  assert.deepEqual([summary(), w.ok('getReflectionContext', SUN).reflection], [text, '運動会は晴れた。']);
  // 見出しを忘れても、振り返りのまだ無い日曜日なら、週のまとめとして読む
  w.put(SUN, '振り返り', '小数でつまずく子が多い。');
  assert.equal(summary(), '小数でつまずく子が多い。');
  assert.ok(row(w, '週のまとめ').rule.includes(`見出し「${heading}」の行を入れ、その下に書きます`));
});

// ---------------------------------------------------------------- 単元マスタ・タスク

test('単元の時間を足す：最後の行の下に1行入れて、総時間数をどの行も同じにすると、そのとおりに数えられる', () => {
  const w = outsideWorld();
  const grid = w.sheet(UNITS).grid;
  const last = grid.findLastIndex(items => items[1] === 'ごんぎつね');
  grid.splice(last + 1, 0, ['国語', 'ごんぎつね', 5, 5, '続きの話を書く']);
  const unit = () => w.ok('getUnitProgressIndexFromWeb', true).subjects['国語'].units[0];
  grid.forEach(items => { if (items[1] === 'ごんぎつね') items[2] = 5; });
  assert.deepEqual([unit().effectiveTotal, unit().totalMismatch], [5, false]);
  // 総時間数だけを増やすと、行が足りないことになる
  grid.forEach(items => { if (items[1] === 'ごんぎつね') items[2] = 6; });
  assert.equal(unit().totalMismatch, true);
  // 単元名を変えると、それまでの進み具合が切れる
  grid.forEach(items => { if (items[1] === 'ごんぎつね') items[1] = 'ごんぎつねを読もう'; });
  assert.equal(unit().plannedHour, 0);
});

test('単元は、単元マスタの行の順に教える。新しい単元を教える順の所に入れると、その順に出る', () => {
  const orderWith = place => {
    const w = outsideWorld();
    const { grid } = w.sheet(UNITS);
    const isKokugo = cells => cells[0] === '国語';
    grid.splice(place === 'end' ? grid.length : grid.findIndex(isKokugo), 0, ['国語', '冬の俳句', 1, 1, '俳句を読む']);
    return [...w.ok('getUnitProgressIndexFromWeb', true).subjects['国語'].units].map(unit => unit.unitName);
  };
  assert.deepEqual([orderWith('end')[0], orderWith('end').at(-1)], ['ごんぎつね', '冬の俳句']);
  assert.deepEqual(orderWith('first').slice(0, 2), ['冬の俳句', 'ごんぎつね']);
  assert.ok(row(outsideWorld(), '単元マスタ').rule.startsWith('同じ教科の中では、行の順番が教える順番です。新しい単元は、教える順の所に行を入れます。'));
});

test('総時間数を変えたとき、すんだ日の「/総時間数」はそのままでも、つづきの時間が自動入力に出る', () => {
  const w = outsideWorld();
  assert.ok(row(w, '単元マスタ').rule.includes('これからの日の週案に入っている「/総時間数」も同じ数に直します（すんだ日はそのまま）'));
  w.put('2026/12/22', '単元3', '冬の星 1/2');
  w.put('2026/12/22', '単元4', '冬の星 2/2');
  const { grid } = w.sheet(UNITS);
  const last = grid.findIndex(cells => cells[1] === '冬の星' && cells[3] === 2);
  grid[last - 1][2] = 3;
  grid[last][2] = 3;
  grid.splice(last + 1, 0, ['理科', '冬の星', 3, 3, 'まとめる']);
  const week = w.ok('getWeeklyPlanDataV2', MONDAY);
  const filled = w.ok('calculateAutoFillForWebApp', MONDAY, week.days, {}).days[4].periods[2];
  assert.deepEqual([filled.subject, filled.unit, filled.content], ['理科', '冬の星 3/3', 'まとめる']);
});

test('タスクの例のとおりに書いた行は一覧に出る。TaskID が空だと出ない', () => {
  const w = outsideWorld();
  const { rule, example } = row(w, 'タスク');
  assert.match(example, /^tsk_[0-9a-z]{8}$/);
  const [status, priority] = [rule.match(/Status は ([^、]+)、/)[1], rule.match(/Priority は ([^、]+)、/)[1]].map(text => text.split('・'));
  assert.deepEqual([status, priority], [['未着手', '進行中', '完了'], ['高', '中', '低']]);
  const date = rule.match(/DueDate は (\S+) の形/)[1];
  const headings = w.sheet(TASKS).grid[0];
  const line = values => {
    Object.keys(values).forEach(heading => assert.ok(headings.includes(heading), heading));
    return headings.map(heading => values[heading] ?? '');
  };
  const at = w.sheet(TASKS).grid.length;
  // シートに手で打つのと同じ書きこみ（日付は、日付に変わる）
  w.world.google.writeValues(w.sheet(TASKS), at + 1, 1, [
    line({ TaskID: example, TaskContent: '案内のとおり', DueDate: date, Status: status[1], Priority: priority[2] }),
    line({ TaskID: '', TaskContent: '番号なし', DueDate: date, Status: status[0], Priority: priority[0] })
  ], 'USER_ENTERED');
  const tasks = w.ok('getTasksFromWebApp').tasks;
  const added = tasks.find(task => task.id === example);
  assert.deepEqual([added.content, added.dueDate, added.status, added.priority], ['案内のとおり', date, '進行中', '低']);
  assert.equal(tasks.some(task => task.content === '番号なし'), false);
});

test('控えのファイルの名前には、案内に書いてある目じるしが付く', () => {
  const w = outsideWorld();
  const rule = row(w, '控えのファイル').rule;
  w.ok('createFullBackupFromWeb');
  const names = [...w.world.google.spreadsheets.values()].map(file => file.title || file.name).filter(name => /控え|バックアップ/.test(name));
  assert.ok(names.length > 0);
  names.forEach(name => assert.ok(['_バックアップ_', '_保管用の控え_'].some(mark => name.includes(mark) && rule.includes(mark)), name));
});

// ---------------------------------------------------------------- 先生の設定から作る行

test('学年と固定時間割は、先生の設定のとおりに出て、設定を変えると書きかわる', () => {
  const w = outsideWorld();
  assert.equal(row(w, '（アプリが自動で書く欄）学年').rule, '4年');
  assert.match(row(w, '（アプリが自動で書く欄）固定時間割').rule, /^月：国語／算数／社会／体育／音楽\n火：/);

  w.ok('saveGrade', '5');
  const none = [false, false, false, false, false, false];
  w.ok('saveTimetableFromEditor', [0, 1, 2, 3, 4].map(day => ({
    day, time: '', morning: '',
    periods: day === 0 ? ['理科', '国語', '', '音楽', '', ''] : ['', '', '', '', '', ''],
    freePeriods: day === 0 ? [false, false, false, true, false, false] : none
  })));
  const answer = w.check();
  assert.equal(answer.count, 0, '案内の書きかえを、アプリの外で変わった所と間違えないこと');
  assert.equal(row(w, '（アプリが自動で書く欄）学年').rule, '5年');
  assert.equal(row(w, '（アプリが自動で書く欄）固定時間割').rule, '月：理科／国語／（なし）／音楽（空き時間）');
});

test('複数の学級があるときは、学級とシートの対応が出る', () => {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  w.ok('addClassFromWeb', '5の1', 5);
  w.check();
  const second = w.ok('getMultiClassSettings').classes.find(item => item.sheetName !== PLAN);
  const { rule } = row(w, '（アプリが自動で書く欄）学級とシート');
  assert.ok(rule.includes(`5の1（5年）：シート「${second.sheetName}」`), rule);
  assert.match(rule, /シート「データベース」　← いまアプリで開いている学級/);
  assert.ok(w.titles().includes(second.sheetName));
});

test('案内を別の場所へ動かしても、そのままにする', () => {
  const w = outsideWorld();
  const [guide] = w.file.sheets.splice(0, 1);
  w.file.sheets.push(guide);
  w.file.sheets.forEach((sheet, index) => { if ('index' in sheet) sheet.index = index; });
  w.ok('saveGrade', '6');
  w.check();
  assert.equal(w.titles().filter(title => title === GUIDE).length, 1);
  assert.equal(w.titles().at(-1), GUIDE);
  assert.equal(row(w, '（アプリが自動で書く欄）学年').rule, '6年');
});
