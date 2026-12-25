import test from 'node:test';
import assert from 'node:assert/strict';
import { serialFromYmd } from './helpers/gas-runtime.mjs';
import { outsideWorld, UNITS, UNIT_ROWS, EMAIL } from './helpers/outside-changes.mjs';

// 指導計画の取りこみ（画面で確かめてから反映・裏で動く読みとり）で、単元マスタが消えないことの検査。
//
// 前は「全部消す → 残す行を書く → 新しい行を足す」の3回に分けて書いていた。
// あいだで通信が切れると、単元マスタが空のまま残り、ほかの教科の行まで消えていた。

const NEW_UNITS = [{ subject: '算数', unitName: '面積', totalHours: 2, hourlyActivities: [{ hour: 1, activity: '広さを比べる' }, { hour: 2, activity: '公式を使う' }] }];
const NEW_ROWS = [['算数', '面積', '2', '1', '広さを比べる'], ['算数', '面積', '2', '2', '公式を使う']];
const HEADING = ['教科', '単元名', '総時間数', '何時間目', '時間ごとの学習活動'];
const text = rows => rows.map(row => row.map(String));
const others = text(UNIT_ROWS.filter(row => row[0] !== '算数'));

const WAYS = {
  '画面で確かめて反映する': {
    prepare() {},
    run: w => w.call('applyExtractedUnitsFromWeb', NEW_UNITS, { addSummaryRows: false }).success,
    rows: NEW_ROWS
  },
  '裏で読みとる': {
    prepare(w) {
      w.world.google.files.set('pdf_1', { id: 'pdf_1', name: '資料.pdf', mimeType: 'application/pdf', content: '%PDF-1.4', trashed: false });
      Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: 'KEY-FOR-TEST' });
      w.world.google.geminiResponder = () => JSON.stringify(NEW_UNITS);
      w.ok('startUnitMasterProcessingFromWebApp', ['pdf_1']);
    },
    run(w) {
      const failures = w.world.google.log.filter(entry => entry.code >= 400).length;
      w.call('createUnitMasterFromPdfs');
      return w.world.google.log.filter(entry => entry.code >= 400).length === failures;
    },
    rows: [...NEW_ROWS, ['算数', '面積 のまとめ', '1', '1', 'めあて：単元の学習を振り返ろう\n・学習内容の要点を確認する\n・まとめテストやふり返りカードに取り組む']]
  }
};

for (const [name, way] of Object.entries(WAYS)) {
  test(`${name}：同じ教科の行だけが入れかわり、ほかの教科の行は残る`, () => {
    const w = outsideWorld();
    w.sheet(UNITS).grid[1][8] = '先生のメモ';
    way.prepare(w);
    assert.equal(way.run(w), true);
    const table = w.texts(UNITS).filter(row => row.length > 0);
    assert.equal(table[1][8], '先生のメモ');
    assert.deepEqual(table.map(row => row.slice(0, 5)), [HEADING, ...others, ...way.rows]);
    assert.equal(w.check().count, 0, 'アプリで取りこんだのに「アプリの外で変わった」と出ています');
  });

  test(`${name}：どの通信が失敗しても、単元マスタは、前のままか、できあがりのどちらか`, () => {
    const probe = outsideWorld();
    way.prepare(probe);
    const before = probe.texts(UNITS);
    const start = probe.world.google.log.length;
    way.run(probe);
    const after = probe.texts(UNITS);
    const requests = probe.world.google.log.slice(start).filter(entry => entry.url.includes('sheets.googleapis.com')).length;
    assert.ok(requests >= 3, '足場の確かめ：通信の数');
    assert.notDeepEqual(after, before);

    const seen = new Set();
    for (let broken = 1; broken <= requests; broken++) {
      const w = outsideWorld();
      way.prepare(w);
      let count = 0;
      w.world.google.failNext = url => (url.includes('sheets.googleapis.com') && ++count >= broken
        ? { code: 400, body: { error: { message: '試しの失敗' } } } : null);
      way.run(w);
      w.world.google.failNext = null;
      const now = JSON.stringify(w.texts(UNITS));
      assert.ok(now === JSON.stringify(before) || now === JSON.stringify(after), `${broken}回目からの通信が失敗したとき: ${now}`);
      seen.add(now === JSON.stringify(before) ? '前のまま' : 'できあがり');
    }
    assert.ok(seen.has('前のまま'));
  });
}

test('「図工」で入っている単元は、「図画工作」の指導計画を取りこむと入れかわる', () => {
  const w = outsideWorld();
  w.sheet(UNITS).grid.push(['図工', 'むかしの単元', 1, 1, 'ねんど']);
  w.world.userCache.clear();
  w.ok('applyExtractedUnitsFromWeb', [{ subject: '図画工作', unitName: '版画', totalHours: 1, hourlyActivities: [{ hour: 1, activity: 'ほる' }] }], { addSummaryRows: false });
  assert.deepEqual(w.texts(UNITS).filter(row => /図/.test(row[0])).map(row => row.slice(0, 5)), [['図画工作', '版画', '1', '1', 'ほる']]);
});

test('ほかの教科の「10/15」や「8:15」（日付や時刻になっているマス）は、見えているとおりに残る', () => {
  // 別の表から貼りつけた行のマスは、日付や時刻のことがある。そのまま書き直すと 46310 や 0.34375 になっていた
  const w = outsideWorld();
  const { grid, formats } = w.sheet(UNITS);
  [['社会', '県の様子', 3, 1, serialFromYmd(2026, 10, 15), { type: 'DATE', shown: 'md' }],
    ['社会', '県の様子', 3, 2, 0.34375, { type: 'TIME' }]].forEach(row => {
    grid.push(row.slice(0, 5));
    formats[`${grid.length},5`] = row[5];
  });
  w.world.userCache.clear();
  const shown = () => w.ok('getUnitMasterData').rows.filter(row => row.subject === '社会').map(row => row.activity);
  const before = shown();
  assert.ok(before.every(text => /[/:]/.test(text)), '足場の確かめ：' + before);
  w.ok('applyExtractedUnitsFromWeb', NEW_UNITS, { addSummaryRows: false });
  assert.deepEqual(shown(), before);
});

test('シートの終わり（1000行目）をこえる単元も、取りこめる', () => {
  const w = outsideWorld();
  const sheet = w.sheet(UNITS);
  const many = Array.from({ length: 990 }, (_, i) => ['社会', `単元${Math.floor(i / 10)}`, 10, (i % 10) + 1, `活動${i}`]);
  many.forEach(row => sheet.grid.push(row));
  w.world.userCache.clear();
  assert.equal(sheet.rowCount, 1000, '足場の確かめ：シートの行の数');
  const units = Array.from({ length: 10 }, (_, u) => ({ subject: '算数', unitName: `新しい単元${u}`, totalHours: 5,
    hourlyActivities: Array.from({ length: 5 }, (_unused, h) => ({ hour: h + 1, activity: `${u}の${h + 1}` })) }));
  w.ok('applyExtractedUnitsFromWeb', units, { addSummaryRows: false });
  const table = w.texts(UNITS).filter(row => row.length > 0);
  assert.deepEqual(table.map(row => row[0]).reduce((n, subject) => ({ ...n, [subject]: (n[subject] || 0) + 1 }), {}),
    { '教科': 1, '国語': 4, '理科': 2, '社会': 990, '算数': 50 });
  assert.deepEqual(table.at(-1), ['算数', '新しい単元9', '5', '5', '9の5']);
});

test('学習活動が1つも無い単元だけなら、いまある行を消さずに断る', () => {
  const w = outsideWorld();
  const before = w.texts(UNITS);
  const answer = w.call('applyExtractedUnitsFromWeb', [{ subject: '算数', unitName: '面積', totalHours: 2, hourlyActivities: [{ hour: 1, activity: '' }] }], {});
  assert.equal(answer.success, false);
  assert.deepEqual(w.texts(UNITS), before);
});
