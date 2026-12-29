// 学級通信の中身の置き場所（24_NewsletterStore.gs）の確認。
//
// 前の版は、中身をドライブのファイルに置いていた。アプリに見えるのは、そのアカウントが自分で作った
// ファイルだけなので、1冊の週案を2つのアカウントで使っていると、保存した側でしか開けなかった。
// どちらのアカウントでも開けることと、前の版で保存したものを失わないことを、本物の .gs を動かして確かめる。

import test from 'node:test';
import assert from 'node:assert/strict';
import { callFunction, withRuntime } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL } from './helpers/outside-changes.mjs';

const OTHER = 'other-account@example.jp';
const BODIES = '_週案_学級通信';
const DAY = 86400000;

const newsletter = content => JSON.stringify({ blocks: [{ id: 'b1', type: 'text', content }], nextId: 2, mondayStr: '2026/12/21' });

/** 1冊の週案を、2つのアカウントで使っているところ。 */
function twoAccounts() {
  const w = outsideWorld();
  w.world.google.files.get(w.teacher.spreadsheetId).sharedWith = [OTHER];
  w.as = (email, name, ...args) => {
    const result = callFunction(w.world, email, name, args);
    assert.equal(result.ok, true, `${name}: ${result.error}`);
    w.lastFetches = result.fetches;
    return result.value;
  };
  assert.equal(w.as(OTHER, 'linkMyDatabase', w.teacher.spreadsheetId).success, true);
  w.save = (email, title, json = newsletter(title)) => {
    const saved = w.as(email, 'saveNewsletterData', title, '2026/12/21', json);
    assert.equal(saved.success, true, saved.error);
    return w.item(title);
  };
  /** 前の版の保存。中身はドライブのファイルに置き、一覧にはそのIDを書く。 */
  w.saveByOldApp = (email, title, json = newsletter(title)) => {
    withRuntime(w.world, email, app => {
      const file = app.driveCreateFile_('nw_1.json', json, 'application/json');
      app.initNewsletterSheet_(app.getSs_()).appendRow([w.world.now, title, new Date(w.world.now), file.id, '2026/12/21']);
    });
    return w.item(title);
  };
  w.item = title => w.as(EMAIL, 'getNewsletterSaveList').list.find(item => item.title === title);
  w.open = (email, item) => w.as(email, 'loadNewsletterData', item.fileId);
  w.contentFor = (email, item) => {
    const loaded = w.open(email, item);
    assert.equal(loaded.success, true, loaded.error);
    return (loaded.data || JSON.parse(loaded.jsonString)).blocks[0].content;
  };
  w.trash = (email, item) => assert.equal(w.as(email, 'trashNewsletterDataFromWeb', item.rowIndex, item.fileId).success, true);
  w.trashed = title => w.as(EMAIL, 'listTrashFromWeb', 50).items.find(entry => entry.label === title);
  w.bodies = () => (w.sheet(BODIES) ? w.sheet(BODIES).grid.slice(1).map(row => row[0]) : []);
  w.driveFiles = () => [...w.world.google.files.values()].filter(file => /^nw_/.test(file.name));
  w.nextDay = email => {
    w.world.now += DAY;
    w.world.userCache.clear();
    const answer = w.as(email, 'runDailyMaintenanceFromWeb');
    assert.equal(answer.success, true, answer.error);
  };
  return w;
}

test('どちらのアカウントで保存しても、両方のアカウントで開ける', () => {
  const w = twoAccounts();
  const mine = w.save(EMAIL, '第10号');
  const theirs = w.save(OTHER, '第11号');
  for (const email of [EMAIL, OTHER]) {
    assert.deepEqual([w.contentFor(email, mine), w.contentFor(email, theirs)], ['第10号', '第11号'], email);
  }
  assert.equal(w.sheet(BODIES).hidden, true, '中身のシートは、かくしておく');
  assert.deepEqual(w.driveFiles(), [], 'ドライブにファイルを増やさない');
});

test('写真の入った長いものも、切れ目に絵文字や記号が来るものも、1文字も変わらない', () => {
  const w = twoAccounts();
  const head = newsletter('').indexOf('"content":"') + '"content":"'.length;
  // 1マスに入るのは42000字。切れ目のすぐ後ろに、数式やかくれる記号と読みちがえられる字が来るようにする
  const upTo = 'あ'.repeat(42000 - head);
  for (const [name, content] of [
    ['絵文字', upTo.slice(1) + '😀のこり'], ['等号', upTo + '=1+1'], ['引用符', upTo + "'のこり"], ['数字', upTo + '0123'],
    ['空白', upTo + '  のこり'], ['写真', 'data:image/png;base64,' + 'iVBORw0KGgo='.repeat(50000)]
  ]) {
    assert.equal(w.contentFor(OTHER, w.save(EMAIL, name, newsletter(content))), content, name);
  }
  assert.ok(w.sheet(BODIES).grid.every(row => row.every(cell => String(cell ?? '').length <= 50000)), '1マスの上限をこえない');
});

test('前の版で保存したものは、保存した側でアプリを開くと、ほかのアカウントでも開けるようになる', () => {
  const w = twoAccounts();
  const old = [w.saveByOldApp(EMAIL, '第1号'), w.saveByOldApp(EMAIL, '第2号')];
  const theirs = w.saveByOldApp(OTHER, '第3号');

  const refused = w.open(OTHER, old[0]);
  assert.equal(refused.success, false);
  assert.match(refused.error, /保存したときのアカウントで一度開くと、ほかのアカウントでも開けるようになります/);
  assert.doesNotMatch(refused.error, /not found/i);

  w.nextDay(EMAIL);
  assert.deepEqual(old.map(item => w.contentFor(OTHER, item)), ['第1号', '第2号']);
  assert.equal(w.open(EMAIL, theirs).success, false);
  w.nextDay(OTHER);
  assert.equal(w.contentFor(EMAIL, theirs), '第3号');

  assert.equal(w.driveFiles().filter(file => file.trashed).length, 0, 'ドライブのファイルには、手を付けない');
  assert.equal(w.bodies().length, 3, '同じものを、2回は写さない');
  const moved = w.bodies().length;
  w.nextDay(EMAIL);
  w.nextDay(OTHER);
  assert.equal(w.bodies().length, moved);
});

test('前の版で保存したものは、保存した側で開いただけでも写る', () => {
  const w = twoAccounts();
  const old = w.saveByOldApp(EMAIL, '第1号');
  assert.equal(w.contentFor(EMAIL, old), '第1号');
  assert.equal(w.contentFor(OTHER, old), '第1号');
  assert.equal(w.contentFor(EMAIL, old), '第1号');
  assert.equal(w.bodies().length, 1);
});

test('写し終えたら、ほかのアカウントのものが残っていても、もう調べない', () => {
  const w = twoAccounts();
  w.saveByOldApp(EMAIL, '第1号');
  w.saveByOldApp(OTHER, '第2号');
  w.nextDay(EMAIL);
  const mark = w.world.google.log.length;
  w.nextDay(EMAIL);
  const urls = w.world.google.log.slice(mark).map(entry => decodeURIComponent(entry.url));
  assert.deepEqual(urls.filter(url => /alt=media|学級通信/.test(url)), []);
});

test('前の版で保存したものを、ごみ箱から戻したときも、両方のアカウントで開ける', () => {
  const w = twoAccounts();
  w.trash(EMAIL, w.saveByOldApp(EMAIL, '第1号'));
  w.nextDay(EMAIL);
  assert.equal(w.as(EMAIL, 'restoreTrashItemFromWeb', w.trashed('第1号').id).success, true);
  assert.equal(w.contentFor(OTHER, w.item('第1号')), '第1号');
  assert.equal(w.driveFiles()[0].trashed, false);
});

test('ドライブやシートの調子が悪くて写せなくても、手入れは続き、次の日に写す', () => {
  const w = twoAccounts();
  const old = w.saveByOldApp(EMAIL, '第1号');
  w.world.google.failNext = url => (/alt=media/.test(url) ? { code: 403, body: { error: { message: 'だめです' } } } : undefined);
  w.nextDay(EMAIL);
  assert.deepEqual(w.bodies(), []);
  w.world.google.failNext = null;
  w.nextDay(EMAIL);
  assert.equal(w.contentFor(OTHER, old), '第1号');
});

test('ごみ箱にあるあいだは、どちらのアカウントからでも戻せる。完全に消すと、中身も消える', () => {
  const w = twoAccounts();
  const kept = w.save(EMAIL, 'のこす号');
  w.trash(OTHER, w.save(EMAIL, '第10号'));
  assert.equal(w.item('第10号'), undefined);
  assert.equal(w.as(EMAIL, 'restoreTrashItemFromWeb', w.trashed('第10号').id).success, true);
  const back = w.item('第10号');
  assert.equal(w.contentFor(OTHER, back), '第10号');

  w.trash(EMAIL, back);
  assert.equal(w.as(OTHER, 'purgeTrashItemFromWeb', w.trashed('第10号').id).success, true);
  assert.deepEqual(w.bodies(), [kept.fileId], '消えるのは、その通信の中身だけ');
  assert.equal(w.contentFor(OTHER, kept), 'のこす号');
  const gone = w.open(EMAIL, back);
  assert.equal(gone.success, false);
  assert.match(gone.error, /見つかりませんでした/);
});

test('30日たって、ごみ箱から消えるときに、中身も消える', () => {
  const w = twoAccounts();
  const long = 'data:image/png;base64,' + 'iVBORw0KGgo='.repeat(10000);
  w.trash(EMAIL, w.save(EMAIL, '第10号', newsletter(long)));
  const kept = w.save(EMAIL, 'のこす号');
  w.trash(EMAIL, w.save(EMAIL, '第11号'));
  w.world.now += 29 * DAY;
  w.world.userCache.clear();
  w.nextDay(EMAIL);
  w.world.now += DAY;
  w.nextDay(EMAIL);
  assert.equal(w.trashed('第10号'), undefined);
  assert.deepEqual(w.bodies(), [kept.fileId]);
  assert.equal(w.contentFor(OTHER, kept), 'のこす号');
});

test('中身を消せなかったときは、ごみ箱の行も残して、次のときに片づける', () => {
  const w = twoAccounts();
  w.trash(EMAIL, w.save(EMAIL, '第10号'));
  const rows = () => w.sheet('_週案_ごみ箱').grid.filter(row => row[4] === 'newsletter').length;
  w.world.now += 40 * DAY;
  w.world.userCache.clear();
  const inBodies = new RegExp(`deleteDimension.*"sheetId":${w.sheet(BODIES).sheetId}\\b`);
  w.world.google.failNext = (url, options) => (
    inBodies.test(options.payload || '') ? { code: 400, body: { error: { message: 'だめです' } } } : undefined);
  w.as(EMAIL, 'listTrashFromWeb', 50);
  assert.deepEqual([rows(), w.bodies().length], [1, 1]);
  w.world.google.failNext = null;
  w.as(EMAIL, 'listTrashFromWeb', 50);
  assert.deepEqual([rows(), w.bodies().length], [0, 0]);
});

test('復元したのにごみ箱にも残ったものを完全に消しても、一覧にある学級通信の中身は消えない', () => {
  const w = twoAccounts();
  w.trash(EMAIL, w.save(EMAIL, '第10号'));
  const { grid } = w.sheet('_週案_ごみ箱');
  const row = structuredClone(grid.find(cells => cells[4] === 'newsletter'));
  assert.equal(w.as(EMAIL, 'restoreTrashItemFromWeb', row[0]).success, true);
  grid.push(row);
  assert.equal(w.as(EMAIL, 'purgeTrashItemFromWeb', row[0]).success, true);
  assert.equal(w.contentFor(OTHER, w.item('第10号')), '第10号');
});

test('書いた返事が届かずに、同じ中身が2組書かれていても、開ける', () => {
  const w = twoAccounts();
  const long = 'い'.repeat(100000);
  const item = w.save(EMAIL, '第10号', newsletter(long));
  const { grid } = w.sheet(BODIES);
  grid.push(...grid.slice(1).map(row => [...row]));
  assert.equal(w.contentFor(OTHER, item), long);
  grid.splice(2, 1);
  assert.equal(w.contentFor(OTHER, item), long);
  grid.splice(2); // 1つ目の切れはしだけ
  const broken = w.open(OTHER, item);
  assert.equal(broken.success, false, '途中までの中身を、開けたことにしない');
  assert.match(broken.error, /最後まで読めませんでした/);
});

test('完全バックアップには、学級通信の中身も入る', () => {
  const w = twoAccounts();
  w.save(EMAIL, '第10号');
  const { backup } = w.ok('createFullBackupFromWeb', '手動');
  const copy = w.world.google.spreadsheets.get(backup.id);
  assert.deepEqual(copy.sheets.find(sheet => sheet.title === BODIES).grid, w.sheet(BODIES).grid);
});
