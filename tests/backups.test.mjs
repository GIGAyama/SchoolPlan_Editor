// スプレッドシート全体のコピー（完全バックアップ）と、アプリを開いたあとの手入れの確認。
//
// 2026年12月まで、アプリは1日のはじめに、スプレッドシートを丸ごとコピーしていた。コピーは先生の
// マイドライブに並ぶので、ドライブが散らかる。そこで、毎日のコピーはやめ、残っているものはごみ箱へ入れる。
// 片づけてよいものだけを片づけること（先生が取ったもの・使われているもの・ほかの先生のものに
// さわらないこと）と、週案のファイルそのものがごみ箱に入ったときに気づけることを、本物の .gs を動かして確かめる。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { callFunction, withRuntime } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL, MONDAY, PLAN } from './helpers/outside-changes.mjs';
import { bootClient } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

const DAY = 86400000;
const META = '_週案_メタ';
const OTHER = 'colleague@example.jp';
const DAILY = '1日1回の自動バックアップ';

function tomorrow(w) {
  w.world.now += DAY;
  w.world.userCache.clear(); // 「きょうの確認は済んだ」という短い記憶
}

/** アプリを開いて、しばらくたったところ。 */
function maintain(w, email = EMAIL) {
  const result = callFunction(w.world, email, 'runDailyMaintenanceFromWeb', []);
  assert.equal(result.ok, true, result.error);
  w.lastFetches = result.fetches;
  return result.value;
}
const openNextDay = (w, email) => { tomorrow(w); return maintain(w, email); };

/** 前の版が作ったコピー。 */
const oldCopy = (w, reason, { email = EMAIL, ...options } = {}) => (
  withRuntime(w.world, email, app => app.p3CreateFullBackup_(reason, options)).id);

const fileOf = (w, id) => w.world.google.files.get(id);
/** ごみ箱に入っていないものだけ。 */
const notTrashed = (w, ids) => ids.filter(id => fileOf(w, id) && !fileOf(w, id).trashed);
const copiesOf = w => [...w.world.google.files.values()]
  .filter(file => /_バックアップ_|_保管用の控え_/.test(file.name) && !file.trashed).map(file => file.id);
const listed = w => w.ok('listBackupsFromWeb').items;
/** 「ごみ箱へ入れて」と頼んだ通信。 */
const trashRequests = w => w.world.google.log.filter(entry => entry.method === 'patch' && /"trashed":true/.test(entry.payload));

/** 一覧（メタ情報のシート）を、じかに書きかえる。 */
function editIndex(w, edit) {
  const row = w.sheet(META).grid.find(cells => cells[0] === 'backupIndex');
  row[1] = JSON.stringify(edit(JSON.parse(row[1])));
}

/** 同僚と1冊を使っているところ。 */
function sharedWorld() {
  const w = outsideWorld();
  fileOf(w, w.teacher.spreadsheetId).sharedWith = [OTHER];
  const linked = callFunction(w.world, OTHER, 'linkMyDatabase', [w.teacher.spreadsheetId]);
  assert.equal(linked.value && linked.value.success, true, JSON.stringify(linked));
  return w;
}

/** match に合う通信の直前に、1回だけ interrupt を割りこませる。 */
function interruptAt(w, match, interrupt) {
  w.world.google.failNext = (url, options) => {
    if (!match.test(`${options.method || 'get'} ${url}`)) return undefined;
    w.world.google.failNext = null;
    return interrupt();
  };
}

// ---------------------------------------------------------------- コピーを作る

test('毎日アプリを開いて使っても、ドライブにコピーは増えない', () => {
  const w = outsideWorld();
  for (let i = 0; i < 5; i++) {
    openNextDay(w);
    w.saveWeek(days => { days[1].event = `${i}日目`; });
  }
  assert.deepEqual(copiesOf(w), []);
  assert.ok(w.lastFetches <= 8, `その日はじめての保存に ${w.lastFetches} 回の通信`);
});

test('写しているあいだでも、週案の保存は待たされない', () => {
  const w = outsideWorld();
  let saved;
  interruptAt(w, /:copyTo/, () => { saved = w.saveWeek(days => { days[1].event = '避難訓練'; }); });
  w.ok('createFullBackupFromWeb', '手動');
  assert.equal(saved.success, true);
  assert.equal(w.get('2026/12/22', '行事'), '避難訓練', '写している最中の保存が、シートに入っていない');
});

test('途中で失敗したら、作りかけのコピーを残さず、もう一度押せば作れる', () => {
  const w = outsideWorld();
  interruptAt(w, /:copyTo/, () => ({ code: 400, body: { error: { message: 'だめです' } } }));
  assert.equal(w.call('createFullBackupFromWeb', '手動').success, false);
  assert.deepEqual([copiesOf(w), listed(w)], [[], []]);

  const { backup } = w.ok('createFullBackupFromWeb', '手動');
  assert.deepEqual([copiesOf(w), listed(w).map(item => item.id)], [[backup.id], [backup.id]]);
});

test('コピーには、全部のシートが、もとの名前で、隠したものは隠したまま入る', () => {
  const w = outsideWorld();
  // 写したシートに付く自動の名前と同じ名前のシートが、もとから（前の方に）ある
  w.world.google.addSheet(w.file, `${PLAN} のコピー`).grid.push(['控え']);
  w.file.sheets.unshift(w.file.sheets.pop());
  const { backup } = w.ok('createFullBackupFromWeb', '手動');

  const copy = w.world.google.spreadsheets.get(backup.id);
  const expected = w.file.sheets.filter(sheet => !sheet.title.startsWith('_週案_控え_'));
  assert.deepEqual(copy.sheets.map(sheet => [sheet.title, !!sheet.hidden]), expected.map(sheet => [sheet.title, !!sheet.hidden]));
  assert.deepEqual(copy.sheets.find(sheet => sheet.title === PLAN).grid, w.sheet(PLAN).grid);
  assert.ok(w.lastFetches <= expected.length + 10, `${expected.length} 枚のコピーに ${w.lastFetches} 回の通信`);
});

test('同時に作ったコピーは、どちらも一覧に出る', () => {
  const w = outsideWorld();
  interruptAt(w, /:copyTo/, () => { w.ok('createFullBackupFromWeb', 'もう1つの画面'); });
  w.ok('createFullBackupFromWeb', '手動');
  assert.deepEqual(listed(w).map(item => item.reason).sort(), ['もう1つの画面', '手動']);
});

// ---------------------------------------------------------------- 片づける

test('前の版が毎日作っていたコピーは、ごみ箱へ入れて、件数を1回だけ知らせる。ほかのコピーは残す', () => {
  const w = outsideWorld();
  const manual = oldCopy(w, '設定画面から手動作成'); // 前の版は、片づけない印を付けていない
  tomorrow(w);
  const yearEnd = oldCopy(w, 'カレンダーの作り直しの直前（前の年度の記録）', { pinned: true, title: '保管用の控え' });
  const daily = [1, 2, 3].map(() => { tomorrow(w); return oldCopy(w, DAILY); });
  // もうごみ箱に入っているものは、数えない（先生が自分で入れたものは一覧に残り、前の版が入れたものは残らない）
  const [byHand, byApp] = [1, 2].map(() => oldCopy(w, DAILY));
  Object.assign(fileOf(w, byHand), { trashed: true });
  Object.assign(fileOf(w, byApp), { trashed: true });
  editIndex(w, list => list.filter(item => item.id !== byApp));
  tomorrow(w);
  const beforeClear = oldCopy(w, 'データベースクリア直前');
  const kept = [beforeClear, yearEnd, manual];
  assert.deepEqual(listed(w).map(item => item.id), kept, '片づける前でも、要らないコピーは一覧に出さない');
  const { counts, lastBackupAt, databaseUrl } = w.ok('getDataProtectionStatusFromWeb');
  assert.deepEqual([counts.backup, lastBackupAt], [3, listed(w)[0].createdAt], '要らないコピーは、数えない');
  assert.ok(databaseUrl.includes(w.teacher.spreadsheetId), databaseUrl);

  assert.equal(openNextDay(w).tidied, 3);
  assert.equal(trashRequests(w).length, 3, '1件につき、通信は1回');
  // はじめの1回だけ、前の版の学級通信が残っていないかを調べる1回が加わる（24_NewsletterStore.gs）
  assert.ok(w.lastFetches <= 12, `3件の片づけに ${w.lastFetches} 回の通信`);
  assert.deepEqual(notTrashed(w, daily), []);
  assert.deepEqual(notTrashed(w, kept), kept);
  assert.deepEqual(listed(w).map(item => [item.id, !!item.pinned, item.expiresOn || '']),
    [[beforeClear, false, '2027/01/29'], [yearEnd, true, ''], [manual, true, '']]);
  assert.equal(w.ok('getDataProtectionStatusFromWeb').counts.backup, 3);
  assert.match(w.ok('listAuditLogFromWeb', 10).items[0].summary, /毎日作っていたコピー 3件を、ドライブのごみ箱へ移動/);

  assert.equal(openNextDay(w).tidied, 0);
  assert.ok(w.lastFetches <= 5, `片づけるものが無い日の手入れに ${w.lastFetches} 回の通信`);
  maintain(w);
  assert.ok(w.lastFetches <= 2, `同じ日にもう一度開いたときの手入れに ${w.lastFetches} 回の通信`);
});

test('名前や中身が変わっているコピーは、使われているかもしれないので残す', () => {
  const w = outsideWorld();
  const [used, renamed, unknown, plain] = [1, 2, 3, 4].map(() => { tomorrow(w); return oldCopy(w, DAILY); });
  fileOf(w, used).modifiedTime = new Date(w.world.now + 3600000).toISOString();
  fileOf(w, renamed).name = '4年生の週案（2学期まで）';
  fileOf(w, unknown).modifiedTime = 'わからない';

  assert.equal(openNextDay(w).tidied, 1);
  assert.deepEqual(notTrashed(w, [used, renamed, unknown, plain]), [used, renamed, unknown]);
  assert.deepEqual(listed(w).map(item => [item.id, item.pinned]), [[unknown, true], [renamed, true], [used, true]]);
  w.world.now += 40 * DAY;
  assert.equal(openNextDay(w).tidied, 0);
  assert.deepEqual(notTrashed(w, [used, renamed, unknown]), [used, renamed, unknown]);
});

test('コピーを週案として使っていても、いまの週案は、ごみ箱へ入れない', () => {
  const w = outsideWorld();
  const copy = oldCopy(w, DAILY);
  w.ok('linkMyDatabase', copy);
  // 一覧と監査ログに、いまの週案そのものが載っている形
  const own = w.world.google.spreadsheets.get(copy);
  const original = w.file;
  for (const title of [META, '_週案_監査ログ']) {
    own.sheets.find(sheet => sheet.title === title).grid = structuredClone(original.sheets.find(sheet => sheet.title === title).grid);
  }
  // 使われた跡（変えた日時）が、まだドライブに出ていないことにする
  w.world.google.failNext = () => { fileOf(w, copy).modifiedTime = fileOf(w, copy).createdTime; };
  assert.equal(openNextDay(w).tidied, 0);
  assert.equal(fileOf(w, copy).trashed, false);
  assert.equal(fileOf(w, w.teacher.spreadsheetId).trashed, false);
});

test('1冊を2人で使っているときは、それぞれのコピーを、作った先生がアプリを開いたときに片づける', () => {
  const w = sharedWorld();
  const mine = oldCopy(w, DAILY);
  const theirs = oldCopy(w, DAILY, { email: OTHER });
  // 前の版は、ほかの先生のコピーをごみ箱へ入れられないまま、一覧からは外していた
  const forgotten = [1, 2].map(() => { tomorrow(w); return oldCopy(w, DAILY, { email: OTHER }); });
  const forgottenManual = oldCopy(w, '設定画面から手動作成', { email: OTHER });
  editIndex(w, list => list.filter(item => ![...forgotten, forgottenManual].includes(item.id)));
  const manual = oldCopy(w, '設定画面から手動作成', { email: OTHER });
  fileOf(w, theirs).sharedWith = [EMAIL]; // 見せてもらっていても、自分のものではない
  // 何のコピーか分からないものには、さわらない（前に使っていた、別の週案のコピーなど）
  const unknown = withRuntime(w.world, OTHER, app => app.sheetsCreate_('前の週案_バックアップ_20260401_080000', 'Asia/Tokyo').getId());

  assert.equal(openNextDay(w).tidied, 1);
  assert.deepEqual(notTrashed(w, [mine, theirs, ...forgotten]), [theirs, ...forgotten], 'ほかの先生のコピーは、片づけられない');
  assert.equal(trashRequests(w).length, 1, 'ほかの先生のコピーは、片づけようともしない');
  assert.equal(openNextDay(w, OTHER).tidied, 3);
  assert.deepEqual(notTrashed(w, [mine, theirs, ...forgotten, forgottenManual, manual, unknown]), [forgottenManual, manual, unknown]);
  assert.deepEqual(listed(w).map(item => item.id), [manual], '自分のドライブに無くても、同僚が取ったコピーは一覧に出す');
});

test('先生がドライブのごみ箱から戻したコピーを、また入れてしまわない', () => {
  const w = sharedWorld();
  const daily = oldCopy(w, DAILY);
  assert.equal(openNextDay(w).tidied, 1);
  fileOf(w, daily).trashed = false;
  assert.equal(openNextDay(w).tidied, 0);
  assert.equal(fileOf(w, daily).trashed, false);

  // ほかの週案を使ってから、戻ってきたとき
  w.ok('createMyDatabase', '別の週案');
  openNextDay(w);
  w.ok('linkMyDatabase', w.teacher.spreadsheetId);
  assert.equal(openNextDay(w).tidied, 0);
  assert.equal(fileOf(w, daily).trashed, false, '週案を切り替えて戻ると、また入れてしまう');
});

test('ごみ箱へ入れられなかったコピーは、つぎに開いたときに、もう一度入れる', () => {
  for (const isListed of [true, false]) {
    const w = outsideWorld();
    const [stuck, other] = [1, 2].map(() => { tomorrow(w); return oldCopy(w, DAILY); });
    if (!isListed) editIndex(w, () => []);
    w.world.google.failNext = (url, { method }) => (
      /patch/i.test(method) && url.includes(stuck) ? { code: 403, body: { error: { message: 'だめです' } } } : undefined);
    const answer = openNextDay(w);
    assert.deepEqual([answer.success, answer.tidied], [true, 1], '1つできなくても、ほかのものは片づける');
    assert.deepEqual([notTrashed(w, [stuck, other]), listed(w)], [[stuck], []], '片づけられなくても、一覧には出さない');
    w.world.google.failNext = null;
    assert.equal(openNextDay(w).tidied, 1);
    assert.equal(fileOf(w, stuck).trashed, true);
  }
});

test('片づけているあいだに、もう1つの画面で取ったコピーも、一覧に出る', () => {
  const w = outsideWorld();
  oldCopy(w, DAILY);
  tomorrow(w);
  let made;
  interruptAt(w, /^patch \S+\/drive\/v3\/files\//i, () => { made = w.ok('createFullBackupFromWeb', '設定画面から手動作成').backup.id; });
  assert.equal(maintain(w).tidied, 1);
  assert.deepEqual(listed(w).map(item => item.id), [made]);
});

test('ドライブの一覧が欠けているときは、コピーを探し終えたことにしない', () => {
  const w = outsideWorld();
  const daily = oldCopy(w, DAILY);
  w.world.google.failNext = url => (/files\?q=/.test(url) ? { code: 200, body: { files: [] } } : undefined);
  assert.equal(openNextDay(w).tidied, 0);
  w.world.google.failNext = null;
  assert.equal(openNextDay(w).tidied, 1);
  assert.equal(fileOf(w, daily).trashed, true);
});

test('操作の直前のコピーは、30日たったらごみ箱へ入れる。自分で取ったコピーは、いつまでも残す', () => {
  const w = outsideWorld();
  const beforeClear = w.ok('clearDatabaseDataProtectedFromWeb').backup.id;
  const manual = w.ok('createFullBackupFromWeb', '2学期の終わり').backup.id;
  assert.deepEqual(listed(w).map(item => [item.id, item.expiresOn || '', !!item.pinned]).sort(),
    [[beforeClear, '2027/01/24', false], [manual, '', true]].sort());

  w.world.now += 28 * DAY;
  openNextDay(w);
  assert.deepEqual(notTrashed(w, [beforeClear, manual]), [beforeClear, manual]);
  tomorrow(w);
  assert.equal(openNextDay(w).tidied, 0, '毎日のコピーではないので、知らせない');
  assert.deepEqual(notTrashed(w, [beforeClear, manual]), [manual]);
  w.world.now += 400 * DAY;
  openNextDay(w);
  assert.deepEqual([notTrashed(w, [manual]), listed(w).map(item => item.id)], [[manual], [manual]]);
});

test('ほかの先生が作った、期限の過ぎたコピーは、その先生がアプリを開くまで、一覧に覚えておく', () => {
  const w = sharedWorld();
  const theirs = oldCopy(w, '学級削除直前: 2組', { email: OTHER });
  w.world.now += 40 * DAY;
  openNextDay(w);
  assert.deepEqual(listed(w), []);
  openNextDay(w, OTHER);
  assert.equal(fileOf(w, theirs).trashed, true);

  const never = oldCopy(w, '学級削除直前: 3組', { email: OTHER });
  w.world.now += 91 * DAY;
  openNextDay(w);
  assert.equal(String(w.sheet(META).grid.find(row => row[0] === 'backupIndex')[1]).includes(never), false);
});

test('先生がドライブで消したコピーは、一覧からも外れる', () => {
  const make = w => w.ok('createFullBackupFromWeb', '設定画面から手動作成').backup.id;
  const w = outsideWorld();
  const [byHand, forever, kept] = [make(w), make(w), make(w)];
  tomorrow(w);
  fileOf(w, byHand).trashed = true;
  w.world.google.files.delete(forever);
  openNextDay(w);
  assert.deepEqual(listed(w).map(item => item.id), [kept]);

  // 作ったばかりのものは、まだドライブの一覧に出ないことがある
  const fresh = make(w);
  w.world.google.files.delete(fresh);
  maintain(w);
  assert.deepEqual(listed(w).map(item => item.id), [fresh, kept]);
});

test('ドライブのスプレッドシートが多くて、一覧が何ページかに分かれても、全部たどる', () => {
  const w = outsideWorld();
  const daily = oldCopy(w, DAILY);
  const [first, second] = [{ ...fileOf(w, w.teacher.spreadsheetId), ownedByMe: true, shared: false }, { ...fileOf(w, daily), ownedByMe: true }]
    .map(file => ({ ...file, modifiedTime: file.createdTime }));
  w.world.google.failNext = url => {
    if (!/files\?q=/.test(url)) return undefined;
    return { code: 200, body: /pageToken=next/.test(url) ? { files: [second] } : { files: [first], nextPageToken: 'next' } };
  };
  assert.equal(openNextDay(w).tidied, 1);
});

test('期限の切れたごみ箱と復元ポイントは、とびとびでも、1回ずつの通信で片づける', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[1].event = '避難訓練'; });
  const width = { _週案_ごみ箱: 8, _週案_復元ポイント: 10 };
  const old = 45000;
  const rows = {
    _週案_ごみ箱: (id, expires) => [id, old, expires, '', 'task', 'x', id, '{}'],
    _週案_復元ポイント: (id, expires) => [id, old, '', 'week', `${PLAN}::${MONDAY}`, '手動: テスト', expires, 1, 1, '{}']
  };
  const later = 60000;
  for (const [title, row] of Object.entries(rows)) {
    const { grid } = w.sheet(title);
    grid.push(row('古い1', old), row('のこる1', later), row('古い2', old), row('古い3', old), row('のこる2', later));
    assert.equal(grid.at(-1).length, width[title]);
  }
  tomorrow(w);
  const mark = w.world.google.log.length;
  assert.equal(maintain(w).success, true);
  for (const title of Object.keys(rows)) {
    const ids = w.sheet(title).grid.map(row => String(row[0]));
    assert.deepEqual(ids.filter(id => /^(古い|のこる)/.test(id)), ['のこる1', 'のこる2'], title);
  }
  const deletions = w.world.google.log.slice(mark).filter(entry => /deleteDimension/.test(entry.payload));
  assert.equal(deletions.length, 2);
});

// ---------------------------------------------------------------- 週案のファイルが、ごみ箱に入ったとき

test('週案のファイルがドライブのごみ箱に入っていたら知らせ、アプリから戻せる', () => {
  const w = outsideWorld();
  assert.deepEqual(openNextDay(w), { success: true, tidied: 0, inTrash: false, canRestore: false });

  fileOf(w, w.teacher.spreadsheetId).trashed = true;
  w.saveWeek(days => { days[1].event = '避難訓練'; }); // 足場では、ごみ箱に入れただけなら読み書きできる
  assert.deepEqual(openNextDay(w), { success: true, tidied: 0, inTrash: true, canRestore: true });
  assert.match(w.ok('restoreDatabaseFromTrashFromWeb').message, /ごみ箱から戻しました/);
  assert.equal(fileOf(w, w.teacher.spreadsheetId).trashed, false);
  assert.equal(w.ok('listAuditLogFromWeb', 10).items[0].action, 'DATABASE_UNTRASH');
  assert.equal(maintain(w).inTrash, false);
});

test('アプリから戻せないとき（持ち主がほかの人・フォルダーごと）は、戻しかたを知らせる', () => {
  const shared = sharedWorld();
  fileOf(shared, shared.teacher.spreadsheetId).trashed = true;
  assert.deepEqual(openNextDay(shared, OTHER), { success: true, tidied: 0, inTrash: true, canRestore: false });
  const refused = callFunction(shared.world, OTHER, 'restoreDatabaseFromTrashFromWeb', []).value;
  assert.equal(refused.success, false);
  assert.match(refused.error, /Google ドライブの「ごみ箱」を開き、「.+」か、それが入っていたフォルダーを選んで、「復元」を押してください/);

  const w = outsideWorld();
  fileOf(w, w.teacher.spreadsheetId).inTrashedFolder = true;
  assert.equal(openNextDay(w).inTrash, true);
  assert.match(w.call('restoreDatabaseFromTrashFromWeb').error, /フォルダーを選んで/);
});

test('ごみ箱に入っていることは、そのあとの片づけができなくても知らせる', () => {
  const w = outsideWorld();
  fileOf(w, w.teacher.spreadsheetId).trashed = true;
  w.world.google.failNext = url => (/sheets\.googleapis\.com/.test(url) ? { code: 403, body: { error: { message: 'だめです' } } } : undefined);
  const { success, inTrash, canRestore } = openNextDay(w);
  assert.deepEqual([success, inTrash, canRestore], [false, true, true]);
});

test('週案が共有ドライブにあるときも、自分のドライブのコピーを片づけ、週案はごみ箱から戻せる', () => {
  const w = outsideWorld();
  const database = fileOf(w, w.teacher.spreadsheetId);
  database.inSharedDrive = true;
  const daily = oldCopy(w, DAILY);
  assert.equal(openNextDay(w).tidied, 1);
  fileOf(w, daily).trashed = false;
  assert.equal(openNextDay(w).tidied, 0, '探し終えたことを、覚えていない');

  database.trashed = true;
  assert.deepEqual(openNextDay(w), { success: true, tidied: 0, inTrash: true, canRestore: true });
  assert.ok(w.lastFetches <= 5, `共有ドライブの週案の手入れに ${w.lastFetches} 回の通信`);
  w.ok('restoreDatabaseFromTrashFromWeb');
  assert.equal(maintain(w).inTrash, false);
});

test('ドライブの一覧に出てこない週案は、1つだけたずねる。たずねられなければ、入っているとは言わない', () => {
  const w = outsideWorld();
  Object.assign(fileOf(w, w.teacher.spreadsheetId), { trashed: true, inSharedDrive: true });
  w.world.google.failNext = url => (/files\?q=/.test(url) ? { code: 200, body: { files: [] } } : undefined);
  assert.equal(openNextDay(w).inTrash, true);
  w.world.google.failNext = url => (/drive\/v3/.test(url) ? { code: 403, body: { error: { message: 'だめです' } } } : undefined);
  const answer = openNextDay(w);
  assert.deepEqual([answer.success, answer.inTrash], [false, undefined]);
  assert.match(answer.error, /だめです/);
});

// ---------------------------------------------------------------- 画面

const PAGE = fs.readFileSync(new URL('../App.html', import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 8; i++) await null; };

/** データ保全の画面のコードと、本物の帯。 */
function boot(...serverMethods) {
  const doc = createDocument(/<div id="trashNotice"[\s\S]*?<\/div>/.exec(PAGE)[0]
    + '<div><div class="integration-section"><div id="maintenanceToast"></div></div></div>'); // 設定のカードは、この前に入る
  const app = bootClient({ document: doc, extraFiles: ['App_Js_15_DataProtection_Core.html'],
    serverMethods: ['runDailyMaintenanceFromWeb', 'restoreDatabaseFromTrashFromWeb', 'getDataProtectionStatusFromWeb', ...serverMethods] });
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.STATE.weekLoading = false;
  app.doc = doc;
  app.asked = name => app.inflight.filter(call => call.name === name);
  /** いちばん古い通信に、答える。 */
  app.reply = async (name, result) => {
    const [call] = app.asked(name);
    assert.ok(call, `${name} が頼まれていません`);
    app.inflight.splice(app.inflight.indexOf(call), 1);
    if (result instanceof Error) call.handlers.fail(result); else call.handlers.ok(result);
    await settle();
  };
  app.notice = () => (doc.getElementById('trashNotice').hidden ? null : {
    text: doc.getElementById('trashNoticeText').textContent, canPress: !doc.getElementById('trashNoticeBtn').hidden });
  app.button = doc.getElementById('trashNoticeBtn');
  app.press = () => app.run(app.button.getAttribute('onclick'));
  app.said = () => app.toasts.splice(0).map(toast => toast.join(': '));
  return app;
}
const MAINTAIN = 'runDailyMaintenanceFromWeb';
const RESTORE = 'restoreDatabaseFromTrashFromWeb';
const IN_TRASH = { success: true, tidied: 0, inTrash: true, canRestore: true };

test('画面：部品を読み込んでいる途中でタイマーが動いても、つまずかない。落ちついてから、手入れを頼む', () => {
  // ブラウザは、ページを読み込んでいる途中でもタイマーを動かす。あとのファイルにある関数は、まだ無い
  const app = bootClient({ wholePage: true, serverMethods: ['getAppBootstrapV2', MAINTAIN] });
  const count = () => app.inflight.filter(call => call.name === MAINTAIN).length;
  app.documentListeners.get('DOMContentLoaded').forEach(fn => fn());
  app.clock.advance(60 * 1000);
  assert.equal(count(), 0, '週案を待っているあいだに頼んでいます');
  app.STATE.weekLoading = false;
  app.run('p2RunCalmJobs_();');
  app.clock.advance(5000);
  assert.equal(count(), 1);
});

test('画面：毎日のコピーを片づけたときだけ、件数を知らせて、設定の件数を読み直す', async () => {
  const app = boot();
  app.run('p3RunMaintenance_(1)');
  await app.reply(MAINTAIN, { success: true, tidied: 0, inTrash: false, canRestore: false });
  assert.deepEqual([app.said(), app.notice()], [[], null]);

  app.run('p3RunMaintenance_(1)');
  await app.reply(MAINTAIN, { success: true, tidied: 4, inTrash: false, canRestore: false });
  assert.deepEqual(app.said(), ['info: 毎日の自動バックアップをやめ、残っていた 4件のコピーを、ドライブのごみ箱へ移しました']);
  assert.equal(app.asked('getDataProtectionStatusFromWeb').length, 0, '設定をまだ開いていないなら、読まない');

  app.STATE.protectionStatusLoaded = true;
  app.run('p3RunMaintenance_(1)');
  await app.reply(MAINTAIN, { success: true, tidied: 1, inTrash: false, canRestore: false });
  assert.equal(app.asked('getDataProtectionStatusFromWeb').length, 1);
});

test('画面：手入れがうまくいかなければ、間をあけて、3回まで頼む', async () => {
  const app = boot();
  app.run('p3RunMaintenance_(1)');
  for (const failure of [new Error('通信できません'), { success: false, error: '混みあっています' }]) {
    await app.reply(MAINTAIN, failure);
    app.clock.advance(2 * 60 * 1000);
    assert.equal(app.asked(MAINTAIN).length, 0);
    app.clock.advance(2 * 60 * 1000);
    assert.equal(app.asked(MAINTAIN).length, 1);
  }
  await app.reply(MAINTAIN, null);
  app.clock.advance(60 * 60 * 1000);
  assert.deepEqual([app.asked(MAINTAIN).length, app.said()], [0, []]);
});

test('画面：週案のファイルがごみ箱に入っていたら、帯で知らせて、押せば戻せる', async () => {
  const app = boot();
  app.run('p3RunMaintenance_(1)');
  await app.reply(MAINTAIN, IN_TRASH);
  assert.match(app.notice().text, /この週案のスプレッドシートが、Google ドライブの「ごみ箱」に入っています。.*30日たつと、週案も変更履歴も、すべて消えます。$/);
  assert.equal(app.notice().canPress, true);

  app.press();
  app.press(); // 2回押しても、頼むのは1回
  assert.deepEqual([app.asked(RESTORE).length, app.button.getAttribute('aria-disabled')], [1, 'true']);
  await app.reply(RESTORE, { success: false, error: 'ドライブで戻してください。' });
  const { title, text } = app.swal.asked.at(-1);
  assert.deepEqual([title, text], ['ごみ箱から戻せませんでした', 'ドライブで戻してください。']);
  assert.equal(app.button.getAttribute('aria-disabled'), 'false');
  assert.ok(app.notice(), '戻せていないのに、帯が消えています');

  app.swal.close();
  app.press();
  await app.reply(RESTORE, new Error('NetworkError'));
  assert.deepEqual([app.button.getAttribute('aria-disabled'), !!app.notice()], ['false', true]);
  app.said();
  app.press();
  await app.reply(RESTORE, { success: true, message: 'ごみ箱から戻しました。' });
  assert.deepEqual([app.notice(), app.said()], [null, ['success: ごみ箱から戻しました。']]);
});

test('画面：自分で戻せないファイルなら、ボタンを出さずに、戻しかたを知らせる', async () => {
  const app = boot();
  app.run('p3RunMaintenance_(1)');
  await app.reply(MAINTAIN, { ...IN_TRASH, canRestore: false });
  assert.equal(app.notice().canPress, false);
  assert.match(app.notice().text, /ドライブの「ごみ箱」から戻すか、ファイルの持ち主に戻してもらってください。$/);
});

test('画面：ドライブで戻してアプリへ帰ってきたら、帯を消す。分からなければ、消さない', async () => {
  const app = boot();
  const comeBack = () => { app.context.document.body.send('visibilitychange'); };
  comeBack();
  assert.equal(app.asked(MAINTAIN).length, 0, '帯が出ていないときは、たずねない');
  app.run('p3RunMaintenance_(1)');
  await app.reply(MAINTAIN, { ...IN_TRASH, success: false, error: 'コピーの片づけだけ、できませんでした' });
  assert.ok(app.notice(), '片づけに失敗しても、ごみ箱に入っていることは知らせる');

  comeBack();
  await app.reply(MAINTAIN, { success: false, error: '通信できません' });
  assert.ok(app.notice());
  comeBack();
  await app.reply(MAINTAIN, { ...IN_TRASH, inTrash: false, canRestore: false });
  assert.equal(app.notice(), null);
});

test('画面：設定のカードから、スプレッドシートを開いて変更履歴を見られる。コピーは、いつ片づくかが分かる', async () => {
  const app = boot('listBackupsFromWeb');
  const load = async answer => {
    app.run('p3LoadProtectionStatus();');
    await app.reply('getDataProtectionStatusFromWeb', { success: true, healthy: true, schemaVersion: 4, warnings: [], ...answer });
    return app.doc.getElementById('p3ProtectionStatus').textContent;
  };
  app.run('p3InjectProtectionCard();');
  const databaseUrl = 'https://docs.google.com/spreadsheets/d/ss_1/edit';
  const counts = { backup: 2, restorePoints: 3, trash: 0, audit: 9 };
  assert.match(await load({ databaseUrl, counts, lastBackupAt: '2026-12-25T03:00:00.000Z' }), /完全バックアップ 2件（最新 2026\/12\/25 .+）/);
  assert.equal(app.doc.getElementById('p3DatabaseLink').href, databaseUrl);
  assert.match(await load({ databaseUrl, counts: { ...counts, backup: 0 }, lastBackupAt: '' }), /完全バックアップ 0件復元ポイント/);

  app.run('p3ShowBackupsUI();');
  await app.reply('listBackupsFromWeb', { success: true, items: [
    { name: '週案_バックアップ_1', createdAt: '2026-12-25T03:00:00.000Z', reason: '設定画面から手動作成', pinned: true },
    { name: '週案_バックアップ_2', createdAt: '2026-12-25T03:00:00.000Z', reason: 'データベースクリア直前', expiresOn: '2027/01/24' }] });
  const text = app.doc.querySelector('.swal2-popup').textContent;
  assert.match(text, /設定画面から手動作成 \/ 自動では片づけません/);
  assert.match(text, /データベースクリア直前 \/ 2027\/01\/24 を過ぎたら、ドライブのごみ箱へ入れます/);
});

test('画面：データ保全の状態を読めなければ、つぎに設定を開いたときに読み直す', async () => {
  const app = bootClient({ wholePage: true, serverMethods: ['getAppBootstrapV2', 'getDataProtectionStatusFromWeb'] });
  const load = async answer => {
    app.run('p3LoadProtectionStatus();');
    assert.equal(app.STATE.protectionStatusLoaded, true, '答えを待つあいだに、もう一度は頼まない');
    answer(app.inflight.at(-1).handlers);
    await settle();
    return app.STATE.protectionStatusLoaded;
  };
  assert.equal(await load(on => on.fail(new Error('通信できません'))), false);
  assert.equal(await load(on => on.ok({ success: false, error: '混みあっています' })), false);
  assert.equal(await load(on => on.ok({ success: true })), true);
});
