// 祝日の一覧を、覚えておけることの確認。
//
// 内閣府の一覧は1955年から載っていて、全部で1000件（約40KB）をこえる。プロパティに入るのは
// 1つ9KBまでなので、そのまま覚えようとすると断られ、祝日の名前が出ないうえ、週を開くたびに
// 一覧を取り直していた。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, createTeacher, callFunction } from './helpers/gas-runtime.mjs';

const EMAIL = 'teacher@example.jp';
const NAMES = ['元日', '成人の日', '建国記念の日', '天皇誕生日', '春分の日', '昭和の日', '憲法記念日', 'みどりの日',
  'こどもの日', '海の日', '山の日', '敬老の日', '秋分の日', 'スポーツの日', '勤労感謝の日'];

/** 本物と同じ大きさの一覧（1955年から2027年まで）。2026/11/3 は文化の日。 */
const CSV = ['国民の祝日・休日月日,国民の祝日・休日名称',
  ...Array.from({ length: 73 }, (_, i) => NAMES.map((name, m) => `${1955 + i}/${m % 12 + 1}/${20 + (m % 5)},${name}`)).flat(),
  '2026/11/3,文化の日'].join('\r\n');

function world(answer) {
  const w = createWorld();
  w.now = Date.parse('2026-11-18T10:30:00+09:00');
  createTeacher(w, EMAIL);
  // 先生を作るまでに覚えたものは消して、はじめてのアプリの起動にする
  Object.keys(w.scriptProps).filter(key => /^holiday/.test(key)).forEach(key => { delete w.scriptProps[key]; });
  const asked = [];
  w.google.failNext = url => (url.includes('syukujitsu.csv') ? (asked.push(url), answer()) : undefined);
  const week = () => {
    const res = callFunction(w, EMAIL, 'getWeeklyPlanDataV2', ['2026/11/02']);
    assert.equal(res.ok && res.value.success, true, res.error || res.value.error);
    return res.value;
  };
  return { w, asked, week };
}

test('一覧が1955年からあっても覚えられて、週案に祝日の名前が出る', () => {
  assert.ok(Buffer.byteLength(CSV) > 20000);
  const { w, asked, week } = world(() => ({ code: 200, text: CSV }));
  assert.equal(week().days[1].holiday, '文化の日');
  assert.equal(week().days[1].holiday, '文化の日');
  assert.equal(asked.length, 1, '週を開くたびに、一覧を取り直している');
  const kept = JSON.parse(w.scriptProps.holidayDates).map(item => item.date.slice(0, 4));
  assert.deepEqual([...new Set(kept)].sort(), ['2024', '2025', '2026', '2027']);
});

test('一覧が取れなくても、週案は開ける。取り直しに行くのは1時間あと', () => {
  const { w, asked, week } = world(() => ({ code: 503, text: 'お待ちください' }));
  assert.equal(week().days.length, 7);
  week();
  assert.equal(asked.length, 1, '取れない一覧を、週を開くたびに取りに行っている');
  w.userCache.get(EMAIL).delete([...w.userCache.get(EMAIL).keys()].find(key => key.includes('holidayFetchFailed')));
  week();
  assert.equal(asked.length, 2);
});
