// 週案の保存（サーバー側）が、先生の書いた学級のシートに入ることと、
// 「待てば書ける」（busy）と「待っても書けない」を、画面に正しく伝えることの検査。
//
// 保存は裏で送るので、学級を切り替えたあとに、前の学級で書いた内容が届く。書いた学級の名前を
// 添えて送り、サーバーはそのシートへ書く。画面は busy なら送り直し、そうでなければ先生に知らせる
// （画面の動きは tests/background-save.test.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { callFunction } from './helpers/gas-runtime.mjs';
import { outsideWorld, copyOf, EMAIL, MONDAY, PLAN } from './helpers/outside-changes.mjs';

const SAVE = 'saveWeeklyPlanDataProtected';
const DAY = '2026/12/24';

/** 学級が2つあり、いまは2組を開いているところ。1組の週は、切り替える前に読んである。 */
function twoClasses() {
  const w = outsideWorld();
  w.ok('setMultiClassEnabledFromWeb', true);
  w.second = w.ok('addClassFromWeb', '2組', 4).classes[1].sheetName;
  w.week = w.ok('getWeeklyPlanDataV2', MONDAY);
  assert.equal(w.week.sheetName, PLAN, '足場の確かめ');
  w.ok('switchActiveClassFromWeb', w.second);
  w.ok('applyTimetableToWeek', MONDAY, w.second);
  return w;
}

/** 「放課後」に書いて、1組の分として送る。 */
const save = (w, text, sheetName = PLAN, revision = w.week.revision) => {
  const days = JSON.parse(JSON.stringify(w.week.days));
  days.find(day => day.date === DAY).afterschool = text;
  return callFunction(w.world, EMAIL, SAVE, [MONDAY, days, revision, 'auto-save', sheetName]).value;
};

test('学級を切り替えたあとに届いた保存も、書いた学級のシートに入る', () => {
  const w = twoClasses();
  const second = w.texts(w.second);
  w.world.now += 60 * 60 * 1000; // 復元ポイントは、間をおいて作る
  const points = w.texts('_週案_復元ポイント').length;
  const saved = save(w, '学年会');
  assert.equal(saved.success, true, saved.error);
  assert.deepEqual([saved.updatedCount, w.get(DAY, '放課後')], [1, '学年会']);
  assert.equal(saved.days.find(day => day.date === DAY).afterschool, '学年会');
  assert.deepEqual(w.texts(w.second), second, 'いま開いている学級のシートまで書きかえています');
  assert.equal(w.ok('getMultiClassSettings').activeSheet, w.second, '開いている学級が変わっています');

  // 続けて送る分も、いま返した版で送れる
  assert.equal(save(w, '学年会 16時', PLAN, saved.revision).success, true);
  // 復元ポイントは、書いた学級のものになる
  const scopes = w.texts('_週案_復元ポイント').slice(points).map(row => row.find(cell => /::2026\/12\/21$/.test(cell)));
  assert.deepEqual(scopes, [`${PLAN}::${MONDAY}`]);
  // アプリの中で書いたことなので、「アプリの外で変わった」とは言わない
  w.ok('switchActiveClassFromWeb', PLAN);
  assert.equal(w.check().count, 0);
});

test('学級によって列の並びがちがっても、それぞれの見出しの所へ書く', () => {
  const w = twoClasses();
  const column = w.column(w.second, '放課後');
  for (const row of w.sheet(w.second).grid) if (row) row.splice(column, 0, row === w.sheet(w.second).grid[0] ? 'メモ' : 'めも');
  w.world.userCache.clear();
  w.ok('getWeeklyPlanDataV2', MONDAY); // 2組の列の並びを覚える
  assert.equal(save(w, '学年会').success, true);
  assert.equal(w.get(DAY, '放課後'), '学年会');
  assert.equal(w.get(DAY, 'メモ', w.second), 'めも');
});

test('その学級が、もう無い・複数学級を使わなくなった、なら、どこにも書かずに、わけを言う', () => {
  const deleted = twoClasses();
  deleted.week = deleted.ok('getWeeklyPlanDataV2', MONDAY);
  deleted.ok('switchActiveClassFromWeb', PLAN);
  deleted.ok('deleteClassProtectedFromWeb', deleted.second);
  const turnedOff = twoClasses();
  turnedOff.week = turnedOff.ok('getWeeklyPlanDataV2', MONDAY);
  turnedOff.ok('setMultiClassEnabledFromWeb', false);

  for (const w of [deleted, turnedOff]) {
    const before = w.texts(PLAN);
    const refused = save(w, '学年会', w.second);
    assert.equal(refused.success, false);
    assert.equal(refused.busy, false, '待っても書けないのに、送り直させています');
    assert.match(refused.error, new RegExp(`^この学級（シート「${w.second}」）は、いまは使われていません。.*元に戻してから、もう一度送ってください。学級を削除したときは、`));
    assert.deepEqual(w.texts(PLAN), before);
  }
  // 知らせに書いてあるとおり、複数学級モードを有効に戻せば、そのまま書ける
  turnedOff.ok('setMultiClassEnabledFromWeb', true);
  assert.equal(save(turnedOff, '学年会', turnedOff.second).success, true);
  assert.equal(turnedOff.get(DAY, '放課後', turnedOff.second), '学年会');
  // ちがうシートの名前を送っても、書かない
  const w = twoClasses();
  const units = w.texts('単元マスタ');
  assert.equal(save(w, '学年会', '単元マスタ').success, false);
  assert.deepEqual(w.texts('単元マスタ'), units);
});

test('複数学級を使わない先生の保存も、いままでどおり書ける（画面は、いつもシートの名前を添える）', () => {
  for (const sheetName of [PLAN, '', undefined]) {
    const w = outsideWorld();
    w.week = w.ok('getWeeklyPlanDataV2', MONDAY);
    assert.equal(w.week.sheetName, PLAN);
    assert.equal(save(w, '学年会', sheetName).success, true);
    assert.equal(w.get(DAY, '放課後'), '学年会');
  }
});

test('混み合って書けなかったときは busy と伝える（画面が、あとで送り直す）', () => {
  const start = outsideWorld();
  start.world.now += 60 * 60 * 1000; // 保存の前に、復元ポイントも作る
  start.week = start.ok('getWeeklyPlanDataV2', MONDAY);

  const locked = copyOf(start);
  locked.week = start.week;
  locked.world.locks.user.set(EMAIL, { exec: 'ほかの処理', depth: 1 });
  assert.deepEqual([save(locked, '学年会').success, save(locked, '学年会').busy], [false, true]);

  // Google が混み合っている（429）・調子がわるい（503）・答えのコードも届かない。どの通信で起きても同じ
  const requests = copyOf(start);
  requests.week = start.week;
  const from = requests.world.google.log.length;
  save(requests, '学年会');
  const count = requests.world.google.log.length - from;
  assert.ok(requests.world.google.log.slice(from).some(call => /復元ポイント/.test(decodeURIComponent(call.url)) && call.method === 'post'), '足場の確かめ');
  let refusals = 0;
  for (const code of [429, 503, 'つながらない']) {
    for (let nth = 0; nth < count; nth++) {
      const w = copyOf(start);
      w.week = start.week;
      const before = w.texts(PLAN);
      let seen = 0;
      let isDown = false;
      w.world.google.failNext = () => {
        if (seen++ >= nth) isDown = true;
        if (!isDown) return null;
        return code === 'つながらない' ? { lost: 'Address unavailable: https://sheets.googleapis.com/v4/' } : { code, body: { error: { message: 'busy' } } };
      };
      const failed = save(w, '学年会');
      w.world.google.failNext = null;
      if (failed.success) continue; // 書いたあとの記録だけが失敗した
      refusals++;
      assert.equal(failed.busy, true, `${code} ${nth + 1}回めの通信: ${failed.error}`);
      assert.match(failed.error, /混み合って|一時的な不調/);
      assert.deepEqual(w.texts(PLAN), before);
      // 送り直せば入る
      assert.equal(save(w, '学年会').success, true);
      assert.equal(w.get(DAY, '放課後'), '学年会');
    }
  }
  assert.ok(refusals >= 6, `足場の確かめ：断られたのが ${refusals} 回だけです`);
});

test('待っても書けないときは busy と言わない（同じものを送り続けさせない）', () => {
  const w = outsideWorld();
  w.week = w.ok('getWeeklyPlanDataV2', MONDAY);
  const days = JSON.parse(JSON.stringify(w.week.days));
  days[0].date = '2026/12/14';
  const otherWeek = callFunction(w.world, EMAIL, SAVE, [MONDAY, days, w.week.revision, 'web', PLAN]).value;
  assert.deepEqual([otherWeek.success, !!otherWeek.busy], [false, false]);

  w.world.google.failNext = () => ({ code: 403, body: { error: { message: 'The caller does not have permission' } } });
  const denied = save(w, '学年会');
  assert.deepEqual([denied.success, !!denied.busy], [false, false]);
  assert.match(denied.error, /^このスプレッドシートを読み書きする権限がありません。.*\n\n元のメッセージ: The caller/, '英語のままでは、先生には分からない');

  for (const reason of ['You do not have permission to call UrlFetchApp.fetch.', 'UrlFetchApp.fetch を呼び出す権限がありません。',
    'Service invoked too many times for one day: urlfetch.', '1 日にサービス urlfetch を実行した回数が多すぎます。']) {
    w.world.google.failNext = () => ({ lost: reason });
    const refused = save(w, '学年会');
    assert.deepEqual([refused.success, !!refused.busy, refused.error], [false, false, reason]);
  }
  w.world.google.failNext = null;

  // 見出しが無くなった。どの見出しを戻せばよいかが、分かること
  const headings = w.sheet(PLAN).grid[0];
  headings[w.column(PLAN, '単元3')] = 'たんげん';
  headings[w.column(PLAN, '放課後')] = '';
  w.world.userCache.clear();
  const missing = save(w, '学年会');
  assert.deepEqual([missing.success, !!missing.busy, missing.error], [false, false,
    `シート「${PLAN}」の1行目に、「単元3」「放課後」の見出しが見つかりません。スプレッドシートを開いて、見出しを元の名前に戻してください。`]);
});

test('もう書けている保存が、もう一度届いても、競合にせず「変わりなし」で返す', () => {
  const w = outsideWorld();
  w.week = w.ok('getWeeklyPlanDataV2', MONDAY);
  const first = save(w, '学年会');
  const again = save(w, '学年会'); // 答えが届かなかった画面が、前と同じ版で送り直した
  assert.deepEqual([again.success, again.updatedCount, again.revision], [true, 0, first.revision]);
  assert.equal(again.days.find(day => day.date === DAY).afterschool, '学年会');
});
