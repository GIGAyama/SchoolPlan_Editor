// 1日1回の自動バックアップと、その日はじめての保存の確認。
//
// 以前は、その日はじめてアプリを開くと、裏のバックアップが100回ちかく Google と通信し、
// そのあいだ（20秒以上）ずっと、週案の保存と同じ鍵を握っていた。開いてすぐに直して
// 「保存する」を押すと、10秒待たされたうえ「他の保存処理が進行中です」で失敗していた。
//
// いまは、鍵の中では「いま作っている」という印を付けるだけにして、写すのは鍵の外で行う。
// 本物の .gs を動かし、写している最中に別の実行を割りこませて確かめる。

import test from 'node:test';
import assert from 'node:assert/strict';
import { outsideWorld, EMAIL, MONDAY, PLAN } from './helpers/outside-changes.mjs';
import { bootClient } from './helpers/webapp-sandbox.mjs';

const DAY = 86400000;
const META = '_週案_メタ';

/** 入力ずみの先生。翌日にして、「きょうの確認は済んだ」という短い記憶（キャッシュ）も消す。 */
function nextMorning() {
  const w = outsideWorld();
  tomorrow(w);
  return w;
}

function tomorrow(w) {
  w.world.now += DAY;
  w.world.userCache.get(EMAIL)?.clear();
}

/** ドライブにある、ごみ箱に入っていない控え。 */
const backupsOf = w => [...w.world.google.files.values()].filter(f => /_バックアップ_/.test(f.name) && !f.trashed);
const metaOf = (w, key) => (w.sheet(META).grid.find(row => row[0] === key) || [])[1];

/** match に合う通信の直前に、1回だけ interrupt を割りこませる。 */
function interruptAt(w, match, interrupt) {
  w.world.google.failNext = url => {
    if (!match.test(url)) return undefined;
    w.world.google.failNext = null;
    return interrupt();
  };
}

test('写しているあいだでも、週案の保存は待たされない。控えも1つしか作らない', () => {
  const w = nextMorning();
  const seen = {};
  interruptAt(w, /:copyTo/, () => {
    seen.saved = w.saveWeek(days => { days[1].event = '避難訓練'; });
    seen.again = w.ok('runDailyMaintenanceFromWeb');
  });
  const first = w.ok('runDailyMaintenanceFromWeb');
  assert.equal(first.created, true, JSON.stringify(first));
  assert.equal(seen.saved.success, true);
  assert.equal(w.get('2026/12/22', '行事'), '避難訓練', '写している最中の保存が、シートに入っていない');
  assert.deepEqual([seen.again.created, seen.again.reason], [false, 'busy']);
  assert.equal(backupsOf(w).length, 1, '同じ日の控えが重複している');
});

test('1日に1つだけ作る。済んだ日は、1回読むだけで終わる', () => {
  const w = nextMorning();
  assert.equal(w.ok('runDailyMaintenanceFromWeb').created, true);
  const again = w.ok('runDailyMaintenanceFromWeb');
  assert.deepEqual([again.created, again.reason], [false, 'already']);
  assert.ok(w.lastFetches <= 1, `済んだ日の手入れに ${w.lastFetches} 回の通信`);
  tomorrow(w);
  assert.equal(w.ok('runDailyMaintenanceFromWeb').created, true);
  assert.equal(backupsOf(w).length, 2);
});

test('鍵を待つあいだに、ほかの画面が作り終えていたら、作らない', () => {
  const w = nextMorning();
  // きょうの点検は済んでいる形にして、最初の鍵が「作るかどうか」の鍵になるようにする
  w.ok('getDataProtectionStatusFromWeb', false);
  w.world.beforeAcquire = () => { assert.equal(w.ok('runDailyMaintenanceFromWeb').created, true); };
  const late = w.ok('runDailyMaintenanceFromWeb');
  assert.deepEqual([late.created, late.reason], [false, 'already']);
  assert.equal(backupsOf(w).length, 1);
});

test('途中で失敗したら、作りかけの控えを残さず、次に開いたときにやり直す', () => {
  const w = nextMorning();
  interruptAt(w, /:copyTo/, () => ({ code: 400, body: { error: { message: 'だめです' } } }));
  const failed = w.call('runDailyMaintenanceFromWeb');
  assert.equal(failed.success, false);
  assert.deepEqual(backupsOf(w), [], '作りかけの控えが、ドライブに残っている');
  assert.equal(JSON.parse(metaOf(w, 'backupIndex') || '[]').length, 0);

  assert.equal(w.ok('runDailyMaintenanceFromWeb').created, true, 'やり直せない');
  assert.equal(backupsOf(w).length, 1);
});

test('作っている途中で実行が打ち切られても、10分たてば、作りなおせる', () => {
  const w = nextMorning();
  // 打ち切り（後片づけも動かない）の代わりに、印だけが残った形をつくる
  w.ok('getDataProtectionStatusFromWeb', false);
  w.sheet(META).grid.push(['dailyBackupStartedAt', new Date(w.world.now).toISOString(), 46000]);
  assert.equal(w.ok('runDailyMaintenanceFromWeb').reason, 'busy');
  w.world.now += 11 * 60000;
  assert.equal(w.ok('runDailyMaintenanceFromWeb').created, true);
});

test('控えには、全部のシートが、もとの名前で、隠したものは隠したまま入る', () => {
  const w = nextMorning();
  // 写したシートに付く自動の名前と同じ名前のシートが、もとから（前の方に）ある
  w.world.google.addSheet(w.file, `${PLAN} のコピー`).grid.push(['控え']);
  w.file.sheets.unshift(w.file.sheets.pop());
  const { backup } = w.ok('createFullBackupFromWeb', '手動');

  const copy = w.world.google.spreadsheets.get(backup.id);
  const expected = w.file.sheets.filter(sheet => !sheet.title.startsWith('_週案_控え_'));
  assert.deepEqual(copy.sheets.map(sheet => [sheet.title, !!sheet.hidden]), expected.map(sheet => [sheet.title, !!sheet.hidden]));
  assert.deepEqual(copy.sheets.find(sheet => sheet.title === PLAN).grid, w.sheet(PLAN).grid);
});

test('同時に作った控えは、どちらも一覧に出る', () => {
  const w = nextMorning();
  w.ok('getDataProtectionStatusFromWeb', false);
  interruptAt(w, /:copyTo/, () => { w.ok('createFullBackupFromWeb', 'もう1つの画面'); });
  w.ok('createFullBackupFromWeb', '手動');
  const { items } = w.ok('listBackupsFromWeb');
  assert.deepEqual(items.map(item => item.reason).sort(), ['もう1つの画面', '手動']);
});

test('控えは新しいものから4つまで残し、あふれたものはごみ箱へ入れる', () => {
  const w = nextMorning();
  for (let i = 0; i < 6; i++) { w.ok('runDailyMaintenanceFromWeb'); tomorrow(w); }
  const { items } = w.ok('listBackupsFromWeb');
  assert.equal(items.length, 4);
  assert.deepEqual(new Set(backupsOf(w).map(file => file.id)), new Set(items.map(item => item.id)));
});

test('その日はじめての保存と、自動バックアップの通信の回数が、増えていない', () => {
  const w = nextMorning();
  w.saveWeek(days => { days[1].event = '避難訓練'; });
  assert.ok(w.lastFetches <= 8, `その日はじめての保存に ${w.lastFetches} 回の通信`);
  w.saveWeek(days => { days[1].event = '遠足'; });
  assert.ok(w.lastFetches <= 3, `2回目の保存に ${w.lastFetches} 回の通信`);

  tomorrow(w);
  w.ok('runDailyMaintenanceFromWeb');
  const sheets = w.file.sheets.filter(sheet => !sheet.title.startsWith('_週案_控え_')).length;
  assert.ok(w.lastFetches <= sheets + 14, `${sheets} 枚の控えに ${w.lastFetches} 回の通信`);
});

test('期限の切れたごみ箱と復元ポイントは、とびとびでも、1回ずつの通信で片づける', () => {
  const w = nextMorning();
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
  w.ok('getDataProtectionStatusFromWeb', false);
  for (const title of Object.keys(rows)) {
    const ids = w.sheet(title).grid.map(row => String(row[0]));
    assert.deepEqual(ids.filter(id => /^(古い|のこる)/.test(id)), ['のこる1', 'のこる2'], title);
  }
  const deletions = w.world.google.log.slice(mark).filter(entry => /deleteDimension/.test(entry.payload));
  assert.equal(deletions.length, 2);
});

test('画面：部品を読み込んでいる途中でタイマーが動いても、つまずかない。落ちついてから、1日1回の手入れを頼む', () => {
  // ブラウザは、ページを読み込んでいる途中でもタイマーを動かす。あとのファイルにある関数は、まだ無い
  const app = bootClient({ wholePage: true, serverMethods: ['getAppBootstrapV2', 'runDailyMaintenanceFromWeb'] });
  const count = () => app.inflight.filter(call => call.name === 'runDailyMaintenanceFromWeb').length;
  app.documentListeners.get('DOMContentLoaded').forEach(fn => fn());
  app.clock.advance(60 * 1000);
  assert.equal(count(), 0, '週案を待っているあいだに頼んでいます');
  app.STATE.weekLoading = false;
  app.run('p2RunCalmJobs_();');
  app.clock.advance(5000);
  assert.equal(count(), 1);
});

test('画面：データ保全の状態を読めなければ、つぎに設定を開いたときに読み直す', async () => {
  const app = bootClient({ wholePage: true, serverMethods: ['getAppBootstrapV2', 'getDataProtectionStatusFromWeb'] });
  const load = async answer => {
    app.run('p3LoadProtectionStatus(false);');
    assert.equal(app.STATE.protectionStatusLoaded, true, '答えを待つあいだに、もう一度は頼まない');
    answer(app.inflight.at(-1).handlers);
    for (let i = 0; i < 6; i++) await null;
    return app.STATE.protectionStatusLoaded;
  };
  assert.equal(await load(on => on.fail(new Error('通信できません'))), false);
  assert.equal(await load(on => on.ok({ success: false, error: '混みあっています' })), false);
  assert.equal(await load(on => on.ok({ success: true })), true);
});
