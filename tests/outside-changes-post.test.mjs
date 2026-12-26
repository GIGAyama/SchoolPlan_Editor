// アプリの外で変わった予定を、先生が確かめるまで Classroom へ自動投稿しないことの検査
// （05_Classroom.gs の postScheduleToClassroom_core_ と、22_OutsideReview.gs の ocHoldPost_）。
//
// 自動投稿は先生の見ていないところで走り、子どもに届いた投稿は取り消せない。
// かといって、待ちすぎると予定が届かない。「投稿の文が変わるときだけ」待つこと。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fireTrigger } from './helpers/gas-runtime.mjs';
import { outsideWorld, MONDAY, PLAN, EMAIL } from './helpers/outside-changes.mjs';

const THU = '2026/12/24';
const FRI = '2026/12/25';
const COURSE = '4年2組';

/** 12/24(木) 16時。きょうの宿題は「漢字ドリル」、あした 12/25 は行事「終業式」のある登校日。 */
function postingWorld() {
  const w = outsideWorld();
  w.world.now = new Date(2026, 11, 24, 16, 0, 0).getTime();
  w.world.courses.set(EMAIL, [{ id: 'COURSE-1', name: COURSE }]);
  const settings = w.call('getAppSettings');
  w.ok('saveAppSettings', { ...settings, courseName: COURSE, postHour: '16' });
  w.fire = () => {
    const trigger = w.world.triggers.find(item => item.handler === 'postScheduleToClassroom');
    const before = w.world.announcements.length;
    fireTrigger(w.world, trigger);
    return w.world.announcements.slice(before).map(item => item.announcement.text);
  };
  w.status = () => w.call('getAppSettings').autoPost;
  return w;
}

const lastPost = w => w.world.announcements.at(-1).announcement.text;

test('変わった所が無ければ、いつもどおり自動で投稿する', () => {
  const w = postingWorld();
  const posts = w.fire();
  assert.equal(posts.length, 1);
  assert.match(posts[0], /終業式[\s\S]*きょうのかだい[\s\S]*漢字ドリル/);
  assert.equal(w.status().failure, null);
});

const CHANGES = {
  'あしたの教科': w => w.put(FRI, '2校時', '体育'),
  'あしたの単元': w => w.put(FRI, '単元1', '小数 3/3'),
  'あしたの行事': w => w.put(FRI, '行事', '終業式・大そうじ'),
  'あしたの持ち物': w => w.put(FRI, '持ち物', '大きな袋'),
  'きょうの宿題': w => w.put(THU, '宿題', '計算ドリル'),
  'あしたを休みにした（1校時が空）': w => w.put(FRI, '1校時', ''),
  'きょうを休みにした（1校時が空）': w => w.put(THU, '1校時', ''),
  'あしたの行が消えた': w => w.sheet(PLAN).grid.splice(w.rowOf(FRI), 1),
  '「行事」の見出しが変わった': w => { w.sheet(PLAN).grid[0][w.column(PLAN, '行事')] = '学校行事'; }
};
for (const [name, change] of Object.entries(CHANGES)) {
  test(`${name}：アプリの外で変わったら、確かめるまで投稿しない`, () => {
    const w = postingWorld();
    change(w);
    assert.deepEqual(w.fire(), []);
    const { failure } = w.status();
    assert.equal(failure.held, true);
    assert.equal(failure.target, FRI);
    assert.equal(failure.message, 'アプリの外で変わった予定があったので、投稿しませんでした。');
  });
}

const HARMLESS = {
  '投稿に入らない欄（学習内容・放課後・振り返り）': w => {
    w.put(FRI, '学習内容1', 'AIの書いた内容'); w.put(FRI, '放課後', '学年会'); w.put(THU, '振り返り', 'よくがんばった');
  },
  '別の日の予定': w => { w.put('2026/12/28', '行事', '仕事納め'); w.put(THU, '1校時', '算数'); },
  '単元マスタ': w => w.sheet('単元マスタ').grid.push(['体育', 'なわとび', 1, 1, '前とび']),
  '改行の表しかた': w => {
    w.saveWeek(days => { days[4].event = '終業式\n大そうじ'; });
    w.put(FRI, '行事', '終業式\r\n大そうじ');
  },
  '行の並べかえ': w => { const grid = w.sheet(PLAN).grid; const head = grid.shift(); grid.reverse(); grid.unshift(head); }
};
for (const [value, seen] of [[0, '0'], [true, 'TRUE'], [false, 'FALSE'], [5, '5']]) {
  test(`数式の結果が ${seen} の欄は、変わっていなければ、投稿を待つ理由にならない`, () => {
    const w = postingWorld();
    const row = w.rowOf(FRI);
    const column = w.column(PLAN, '持ち物');
    w.sheet(PLAN).formulas[`${row + 1},${column + 1}`] = '=持ち物表!B2';
    w.setCell(PLAN, row, column, value);
    const { days } = w.check();
    assert.deepEqual(days.map(day => day.cells.map(cell => cell.after)), [[seen]]);
    w.resolve({ scope: 'day', date: FRI, sig: days[0].sig, action: 'accept' });
    assert.equal(w.fire().length, 1);
    assert.equal(w.status().failure, null);
  });
}

for (const [name, change] of Object.entries(HARMLESS)) {
  test(`${name}が変わっただけなら、いつもどおり投稿する`, () => {
    const w = postingWorld();
    change(w);
    assert.equal(w.fire().length, 1);
    assert.equal(w.status().failure, null);
  });
}

test('待っている投稿は、アプリを開くと分かり、確かめると「いま投稿できる」に変わる', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  let answer = w.check();
  assert.deepEqual(answer.heldPost, { label: '12/25(金)', state: 'waiting' });
  answer = w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' });
  assert.deepEqual(answer.heldPost, { label: '12/25(金)', state: 'ready' });

  const posted = w.ok('postHeldScheduleFromWeb');
  assert.equal(posted.posted, true, posted.message);
  assert.match(JSON.stringify(w.world.announcements), /終業式 9:00〜/);
  assert.equal(w.status().failure, null, '届いたので、「待っています」は消える');
  assert.equal(w.check().heldPost, null);
  // このあと自動投稿の時刻が来ても、同じ日の予定を二重に投稿しない
  assert.deepEqual(w.fire(), []);
  assert.equal(w.ok('postHeldScheduleFromWeb').message, '待っている投稿はありません。');
});

test('待っていた投稿は、休みの日に出しても、待ちはじめた日の自動投稿と同じ文になる', () => {
  const homework = w => w.saveWeek(days => { days[4].homework = '冬休みのドリル'; });
  const same = postingWorld();
  homework(same);
  same.saveWeek(days => { days[0].event = '1月の仕事始め'; }, '2026/12/28');
  same.world.now = new Date(2026, 11, 25, 16, 0, 0).getTime();
  const [expected] = same.fire();
  assert.match(expected, /1月の仕事始め[\s\S]*きょうのかだい🏚️\n・冬休みのドリル/);

  const w = postingWorld();
  homework(w);
  w.world.now = new Date(2026, 11, 25, 16, 0, 0).getTime(); // 金曜。次の登校日は 12/28（月）
  w.put('2026/12/28', '行事', '1月の仕事始め');
  assert.deepEqual(w.fire(), []);
  w.world.now = new Date(2026, 11, 26, 10, 0, 0).getTime(); // 土曜に確かめる
  const answer = w.check();
  assert.deepEqual(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' }).heldPost,
    { label: '12/28(月)', state: 'ready' });
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.equal(lastPost(w), expected);
});

test('1年生の担任が待っていた投稿を出しても、AI（Gemini）へは送らない', () => {
  const w = postingWorld();
  w.ok('saveGrade', '1');
  w.ok('saveAppSettings', { ...w.call('getAppSettings'), courseName: COURSE, postHour: '16', geminiApiKey: 'AIzaTESTTESTTESTTEST' });
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'accept' });
  const from = w.world.google.log.length;
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.deepEqual(w.world.google.log.slice(from).filter(entry => /generativelanguage/.test(entry.url)), []);
  assert.match(lastPost(w), /１じかんめ：さんすう/);
});

test('ボタンから手で投稿したら、待っていた投稿は無くなる（二重に届かない）', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  assert.equal(w.ok('postScheduleToClassroomFromWeb', '').posted, true);
  assert.equal(w.status().failure, null);
  assert.equal(w.check().heldPost, null);
  assert.equal(w.check().days.length, 1, '変わった所は、確かめるまで残る');
});

test('まだ確かめていないうちに「いま投稿する」が届いても、投稿しない', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  const result = w.ok('postHeldScheduleFromWeb');
  assert.equal(result.posted, false);
  assert.equal(result.held, true);
  assert.equal(w.world.announcements.length, 0);
  assert.equal(w.check().heldPost.state, 'waiting');
});

test('確かめた結果、あしたが休みになったら、その次の登校日の予定を出せる', () => {
  const w = postingWorld();
  w.put(FRI, '1校時', '');
  w.fire();
  w.world.now = new Date(2026, 11, 25, 9, 0, 0).getTime(); // 休みになった 12/25 に確かめる
  let answer = w.check();
  assert.deepEqual(answer.heldPost, { label: '12/25(金)', state: 'late' });
  answer = w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' });
  assert.deepEqual(answer.heldPost, { label: '12/28(月)', state: 'ready' });
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.match(lastPost(w), /あしたのよてい📅（2026\/12\/28（月））/);
});

test('待っていた投稿は、別の学級に切り替えているあいだは出さない', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  w.ok('setMultiClassEnabledFromWeb', true);
  w.ok('addClassFromWeb', '5の1', 5);
  const second = w.ok('getMultiClassSettings').classes.find(item => item.sheetName !== PLAN).sheetName;
  w.ok('switchActiveClassFromWeb', second);
  assert.equal(w.check().heldPost, null);
  assert.equal(w.call('postHeldScheduleFromWeb').posted, false);
  assert.equal(w.world.announcements.length, 0);
});

/**
 * 学級が2つあり、連携クラス名を学級ごとに書きかえて使っている先生。1つめ（4年2組）の投稿が待っているところ。
 * w.second は2つめの学級のシート名、w.course は連携クラス名を書きかえる操作。
 */
function twoClassesWaiting() {
  const w = postingWorld();
  w.world.courses.set(EMAIL, [{ id: 'COURSE-1', name: COURSE }, { id: 'COURSE-2', name: '5年1組' }]);
  w.ok('setMultiClassEnabledFromWeb', true);
  w.ok('addClassFromWeb', '5の1', 5);
  w.second = w.ok('getMultiClassSettings').classes.find(item => item.sheetName !== PLAN).sheetName;
  w.put(THU, '1校時', '国語', w.second);
  w.put(FRI, '1校時', '理科', w.second);
  w.check(); // 2つめの学級の控えも作る
  w.course = name => w.ok('saveAppSettings', { ...w.call('getAppSettings'), courseName: name, postHour: '16' });
  w.courses = () => w.world.announcements.map(item => item.courseId);
  w.put(FRI, '行事', '終業式 9:00〜');
  assert.deepEqual(w.fire(), []);
  return w;
}
const acceptDays = w => w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'accept' });

test('別の学級の予定を手で投稿しても、待っている投稿は無くならない', () => {
  const w = twoClassesWaiting();
  w.ok('switchActiveClassFromWeb', w.second);
  w.course('5年1組');
  assert.equal(w.ok('postScheduleToClassroomFromWeb', '').posted, true);
  w.ok('switchActiveClassFromWeb', PLAN);
  w.course(COURSE);
  assert.equal(acceptDays(w).heldPost.state, 'ready');
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.deepEqual(w.courses(), ['COURSE-2', 'COURSE-1']);
  assert.equal(w.check().heldPost, null);
});

test('ボタンからの投稿は、画面に出ている学級の予定だけ。ほかの画面で学級が切り替えられていたら、下書きもせずに断る', () => {
  const w = twoClassesWaiting();
  Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: 'KEY-FOR-TEST' });
  let asked = 0;
  w.world.google.geminiResponder = () => { asked++; return 'きょうの様子'; };
  w.ok('switchActiveClassFromWeb', w.second);
  const answers = shown => [w.call('proposeTodaySituationFromWeb', shown), w.call('postScheduleToClassroomFromWeb', '楽しく過ごしました。', shown)];
  for (const answer of answers(PLAN)) {
    assert.equal(answer.success, false);
    assert.match(answer.message, /学級が「5の1」に切り替わっています/);
  }
  assert.deepEqual([asked, w.courses()], [0, []]);
  const [draft, posted] = answers(w.second);
  assert.deepEqual([draft.available, posted.posted, asked], [true, true, 1]);
});

test('選んである学級のシートが見つからないあいだは、代わりに出している学級の予定を、その学級のものとして投稿しない', () => {
  for (const autoPostHold of [true, false]) { // 変わった予定を待たない設定でも、別の学級の予定は送らない
    const w = twoClassesWaiting();
    w.ok('acknowledgeAutoPostFailureFromWeb');
    w.ok('switchActiveClassFromWeb', w.second);
    w.ok('saveAppSettings', { ...w.call('getAppSettings'), courseName: '5年1組', postHour: '16', autoPostHold });
    w.call('getWeeklyPlansV2', [MONDAY]); // シートの一覧を覚える
    w.sheet(w.second).title = '5年1組';
    for (const time of ['1回め', '言われたとおり、もう一度', '3回め']) {
      const answer = w.call('postScheduleToClassroomFromWeb', '', w.second);
      assert.deepEqual([answer.success, answer.posted], [false, false], time);
    }
    assert.deepEqual(w.fire(), []);
    assert.match(w.status().failure.message, /学級「5の1」のシート.*が見つかりません/);
    // 画面がその学級にそろえば投稿できる。5の1の分は、待ったまま
    assert.equal(w.ok('postScheduleToClassroomFromWeb', '', PLAN).posted, true);
    assert.match(lastPost(w), /終業式 9:00〜/);
    assert.equal(w.status().failure.sheet, w.second);
  }
});

test('待っているあいだに連携クラス名を別の学級のものに変えていたら、投稿しない（別の学級の子どもに届くため）', () => {
  const w = twoClassesWaiting();
  w.course('5年1組');
  assert.equal(acceptDays(w).heldPost.state, 'ready');
  const refused = w.call('postHeldScheduleFromWeb');
  assert.deepEqual([refused.success, refused.posted], [false, false]);
  assert.match(refused.message, /クラス「4年2組」へ送るものですが、いまの連携クラス名は「5年1組」です。/);
  assert.equal(w.check().heldPost.state, 'ready', '待っている投稿は残る');
  w.course(COURSE);
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.deepEqual(w.courses(), ['COURSE-1']);

  // 学級が1つだけの先生が直したのなら、直したあとのクラスへ送る
  const single = postingWorld();
  single.put(FRI, '行事', '終業式 9:00〜');
  single.fire();
  single.world.courses.set(EMAIL, [{ id: 'COURSE-3', name: '4年2組（新しい）' }]);
  single.ok('saveAppSettings', { ...single.call('getAppSettings'), courseName: '4年2組（新しい）', postHour: '16' });
  acceptDays(single);
  assert.equal(single.ok('postHeldScheduleFromWeb').posted, true);
  assert.equal(single.world.announcements[0].courseId, 'COURSE-3');
});

test('待っている学級を消したり、複数学級をやめたりしたら、確かめようのない知らせを残さない', () => {
  const waitingInSecond = () => {
    const w = twoClassesWaiting();
    acceptDays(w);
    w.ok('postHeldScheduleFromWeb');
    w.ok('switchActiveClassFromWeb', w.second);
    w.course('5年1組');
    w.put(FRI, '行事', '校外学習', w.second);
    w.fire();
    assert.equal(w.status().failure.sheet, w.second);
    return w;
  };
  const removed = waitingInSecond();
  removed.ok('deleteClassProtectedFromWeb', removed.second);
  assert.equal(removed.status().failure, null);
  const stopped = waitingInSecond();
  stopped.ok('setMultiClassEnabledFromWeb', false);
  assert.equal(stopped.status().failure, null);

  // 残っている学級の投稿は、待ったまま
  const kept = twoClassesWaiting();
  kept.ok('deleteClassProtectedFromWeb', kept.second);
  kept.ok('setMultiClassEnabledFromWeb', false);
  assert.equal(kept.status().failure.sheet, PLAN);
  assert.equal(kept.check().heldPost.state, 'waiting');
});

test('その日になってから確かめたら、「いま投稿できる」とは言わない（別の日の予定が出てしまうため）', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  w.world.now = new Date(2026, 11, 25, 7, 40, 0).getTime();
  let answer = w.check();
  assert.equal(answer.heldPost.state, 'late');
  answer = w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' });
  assert.equal(answer.heldPost.state, 'late');
  const late = w.ok('postHeldScheduleFromWeb');
  assert.equal(late.posted, false);
  w.world.userProps.get(EMAIL).sp_autoPostStatus = JSON.stringify({ failure: {
    at: new Date(2026, 11, 24, 16, 0, 0).toISOString(), held: true, target: FRI, sheet: PLAN, acknowledged: false } });
  w.ok('acknowledgeAutoPostFailureFromWeb');
  assert.equal(w.check().heldPost, null);
});

test('元に戻せば、次の自動投稿は前の内容で届く', () => {
  const w = postingWorld();
  w.put(FRI, '行事', 'なぞの行事');
  const answer = w.check();
  w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' });
  assert.match(w.fire()[0], /行事：終業式\n/);
});

test('確かめたあとで同じ日の行が2つあっても、上の行の内容で投稿する（待ちつづけない）', () => {
  const w = postingWorld();
  const grid = w.sheet(PLAN).grid;
  const copy = grid[w.rowOf(FRI)].slice();
  copy[w.column(PLAN, '行事')] = '下の行の行事';
  grid.push(copy);
  const posts = w.fire();
  assert.equal(posts.length, 1);
  assert.match(posts[0], /行事：終業式\n/);
  assert.equal(w.check().days[0].doubled, true);
});

test('見張りをはじめていない先生（まだ新しい版を開いていない）の投稿は、止めない', () => {
  const w = outsideWorld({ prepared: false });
  w.world.now = new Date(2026, 11, 24, 16, 0, 0).getTime();
  w.world.courses.set(EMAIL, [{ id: 'COURSE-1', name: COURSE }]);
  w.ok('saveAppSettings', { ...w.call('getAppSettings'), courseName: COURSE, postHour: '16' });
  w.put(THU, '1校時', '国語'); w.put(FRI, '1校時', '算数');
  fireTrigger(w.world, w.world.triggers.find(item => item.handler === 'postScheduleToClassroom'));
  assert.equal(w.world.announcements.length, 1);
});

test('控えが消えていたら、見くらべられないので待つ。アプリを開けば、また投稿できる', () => {
  const w = postingWorld();
  w.file.sheets.splice(w.file.sheets.findIndex(sheet => sheet.title === '_週案_控え_' + PLAN), 1);
  w.world.now += 10 * 60000;
  assert.deepEqual(w.fire(), []);
  assert.equal(w.status().failure.held, true);
  assert.equal(w.check().heldPost.state, 'ready');
  assert.equal(w.fire().length, 1);
});

test('いまの学級のシートが見つからないときは、別の学級の予定を投稿しない', () => {
  const w = postingWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  w.ok('addClassFromWeb', '5の1', 5);
  const second = w.ok('getMultiClassSettings').classes.find(item => item.sheetName !== PLAN).sheetName;
  w.ok('switchActiveClassFromWeb', second);
  w.check();
  w.sheet(second).title = '5年1組の週案';
  w.world.now += 10 * 60000;
  assert.deepEqual(w.fire(), []);
  assert.match(w.status().failure.message, /シート/);
  assert.equal(w.status().failure.sheet, second, '読んでしまった別の学級ではなく、いまの学級の投稿として待つ');
  assert.equal(w.check().heldPost.state, 'waiting');
  // シートの名前を元に戻せば、その学級の予定を出せる
  w.sheet('5年1組の週案').title = second;
  w.put(THU, '1校時', '国語', second); w.put(FRI, '1校時', '理科', second);
  w.world.now += 10 * 60000;
  const answer = w.check();
  assert.equal(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' }).heldPost.state, 'ready');
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.match(lastPost(w), /１時間目：理科/);
});

// ---------------------------------------------------------------- 待っている投稿を、なくさない・だまって出さない・二重に出さない

/** 12/25(金) 16時の自動投稿（12/28 の予定）が、行事が変わったせいで待っているところ。 */
function heldOnFriday() {
  const w = postingWorld();
  w.world.now = new Date(2026, 11, 25, 16, 0, 0).getTime();
  w.put('2026/12/28', '行事', '仕事納め');
  assert.deepEqual(w.fire(), []);
  assert.equal(w.status().failure.target, '2026/12/28');
  return w;
}

test('土曜日に授業が足されて待ち直しても、元に戻せば、金曜日に出すはずだった投稿が出せる', () => {
  const w = heldOnFriday();
  w.world.now = new Date(2026, 11, 26, 16, 0, 0).getTime();
  w.put('2026/12/26', '1校時', '国語'); // 土曜日を登校日にされた
  assert.deepEqual(w.fire(), []);
  w.world.now = new Date(2026, 11, 26, 19, 0, 0).getTime();
  let answer = w.check();
  w.resolve({ scope: 'day', date: '2026/12/26', sig: answer.days.find(day => day.date === '2026/12/26').sig, action: 'undo' });
  answer = w.check();
  answer = w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' });
  assert.deepEqual(answer.heldPost, { label: '12/28(月)', state: 'ready' });
  const posted = w.ok('postHeldScheduleFromWeb');
  assert.equal(posted.posted, true, posted.message);
  assert.match(lastPost(w), /2026\/12\/28（月）[\s\S]*仕事納め/);
});

test('待っているあいだに「きょう」が休みに変わっても、次の登校日の投稿は出せる', () => {
  const w = postingWorld();
  w.put(THU, '1校時', ''); // きょう 12/24 を休みにした
  assert.deepEqual(w.fire(), []);
  let answer = w.check();
  answer = w.resolve({ scope: 'days', sig: answer.daysSig, action: 'accept' });
  assert.deepEqual(answer.heldPost, { label: '12/25(金)', state: 'ready' });
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.match(lastPost(w), /あしたのよてい📅（2026\/12\/25（金））[\s\S]*終業式/);
});

test('休みの日に自動投稿が1回失敗しても、待っている投稿は消えない。その日になったら、失敗を知らせる', () => {
  const w = heldOnFriday();
  const failAt = day => {
    w.world.now = new Date(2026, 11, day, 16, 0, 0).getTime();
    w.world.courses.delete(EMAIL); // クラスが見つからない
    w.fire();
    return w.status();
  };
  const sunday = failAt(27);
  assert.equal(sunday.lastRun.ok, false, '足場: 失敗している');
  assert.equal(sunday.failure.held, true);
  assert.equal(w.check().heldPost.state, 'waiting');
  const monday = failAt(28);
  assert.equal(!!monday.failure.held, false, '12/28 になった。もう待っても出せない');
});

test('投稿する予定を確かめたら、ほかの日が残っていても「いま投稿できる」に変わる', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.put('2026/12/28', '行事', '仕事納め');
  w.fire();
  let answer = w.check();
  assert.equal(answer.heldPost.state, 'waiting');
  const friday = answer.days.find(day => day.date === FRI);
  answer = w.resolve({ scope: 'day', date: FRI, sig: friday.sig, action: 'accept' });
  assert.equal(answer.days.length, 1);
  assert.deepEqual(answer.heldPost, { label: '12/25(金)', state: 'ready' });
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
});

test('控えのシートが消えたあとにアプリで保存しても、変わった予定をだまって投稿しない', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.file.sheets.splice(w.file.sheets.findIndex(sheet => sheet.title === '_週案_控え_' + PLAN), 1);
  w.saveWeek(days => { days[0].homework = '音読'; });
  assert.equal(w.get(MONDAY, '宿題'), '音読', '先生の保存は止めない');
  assert.deepEqual(w.fire(), []);
  const answer = w.check();
  assert.match(answer.notes.join(), /控えが使えなくなっていたので、作り直しました/);
});

test('控えを作りかけて止まったままの先生の投稿は、止めない（まだ見張りをはじめていない）', () => {
  const w = postingWorld();
  w.sheet('_週案_控え_' + PLAN).grid.length = 0;
  Object.keys(w.world.userProps.get(EMAIL)).filter(key => key.startsWith('oc::'))
    .forEach(key => { delete w.world.userProps.get(EMAIL)[key]; });
  assert.equal(w.fire().length, 1);
});

test('先生の保存と自動投稿が重なっても、「アプリの外で変わった」とまちがえない', () => {
  const w = postingWorld();
  // 自動投稿は、週案と控えを1回の通信で読む。別々に読むと、あいだの保存が「外で変わった」に見える
  const from = w.world.google.log.length;
  assert.equal(w.fire().length, 1);
  const reads = w.world.google.log.slice(from).map(entry => decodeURIComponent(entry.url)).filter(url => /values/.test(url));
  assert.equal(reads.filter(url => url.includes('_週案_控え_')).length, 1);
  assert.match(reads.find(url => url.includes('_週案_控え_')), /ranges=[^&]*データベース[^&]*&ranges=[^&]*_週案_控え_データベース/);
});

test('2つの窓で「いま投稿する」を押しても、1回しか届かない', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'accept' });
  // 1つめの窓がロックを取って送っているあいだは、2つめは待ってもらう
  w.world.locks.user.set(EMAIL, 'ほかの窓');
  const second = w.call('postHeldScheduleFromWeb');
  assert.equal(second.posted, false);
  assert.match(second.message, /少し待ってから/);
  w.world.locks.user.delete(EMAIL);
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, true);
  assert.equal(w.ok('postHeldScheduleFromWeb').posted, false);
  assert.equal(w.world.announcements.length, 1);
});

test('時刻の自動投稿と「いま投稿する」が重なっても、1回しか届かない', () => {
  // 待っているあいだに投稿の時刻を遅くすると、同じ日の分が、確かめたあとにもう一度まわってくる。
  // 片方の通信のあいだに、もう片方がはじめから終わりまで走ったとき。どの通信のあいだでも、同じであること
  for (const first of ['自動投稿', 'ボタン']) {
    for (let at = 0; ; at++) {
      const w = postingWorld();
      w.put(FRI, '行事', '終業式 9:00〜');
      w.fire();
      w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'accept' });
      w.world.now += 60 * 60 * 1000;
      const press = () => w.call('postHeldScheduleFromWeb');
      const [run, other] = first === 'ボタン' ? [press, w.fire] : [w.fire, press];
      const google = w.world.google;
      const real = google.fetch;
      let count = 0;
      google.fetch = function (...args) {
        if (count++ === at) other();
        return real.apply(this, args);
      };
      run();
      google.fetch = real;
      if (count <= at) { assert.ok(at >= 1, '通信がありませんでした'); break; }
      assert.equal(w.world.announcements.length, 1, `${first}の ${at + 1} 回目の通信のあいだ`);
      assert.equal(w.status().failure, null);
    }
  }
});

test('「いま投稿する」がうまくいかなかったときは、押し直す前に Classroom を見るように言う', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  w.fire();
  w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'accept' });
  w.world.courses.set(EMAIL, []);
  const result = w.call('postHeldScheduleFromWeb');
  assert.equal(result.success, false);
  assert.match(result.message, /もう一度押す前に、Classroom に届いていないか確かめてください。$/);
  assert.equal(w.check().heldPost.state, 'ready', '待っている投稿は残る');
});

test('設定で「待たない」にした先生には、変わった予定もそのまま届く', () => {
  const w = postingWorld();
  w.put(FRI, '行事', '終業式 9:00〜');
  assert.equal(w.call('getAppSettings').autoPostHold, true, '決めていなければ、待つ');
  w.ok('saveAppSettings', { ...w.call('getAppSettings'), postHour: '16', autoPostHold: false });
  assert.equal(w.call('getAppSettings').autoPostHold, false);
  assert.match(w.fire()[0], /終業式 9:00〜/);
  w.ok('saveAppSettings', { ...w.call('getAppSettings'), postHour: '16', autoPostHold: true });
  assert.equal(w.call('getAppSettings').autoPostHold, true);
});

test('自動投稿は、控えを読む1回だけ通信がふえる', () => {
  const w = postingWorld();
  const count = () => { const from = w.world.google.log.length; w.fire(); return w.world.google.log.length - from; };
  const withMirror = count();
  assert.ok(withMirror <= 5, `自動投稿の通信が ${withMirror} 回になりました`);
});
