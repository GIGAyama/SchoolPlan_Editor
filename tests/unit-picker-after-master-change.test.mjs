import test from 'node:test';
import assert from 'node:assert/strict';

import { bootClient, setWeek, makeDays } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

// 単元を「終了にする」と、単元マスタが変わるので invalidateMasterData() が
// STATE.masterData を空にしてから取り直す。届くまでの間に単元ピッカーを開くと
// マスタが空に見えて「単元マスタデータが見つかりません」になっていた
// （終了にした直後の開き直しで必ず起き、ページを再読み込みするまで直らないように見えた）。
// ピッカーは、マスタが届くのを待ってから開くこと。
// 待つあいだも、押したことが分かるように、ダイアログはすぐに出す。

const MASTER = {
  success: true,
  subjects: ['国語'],
  masterMap: {
    国語: [
      { unitName: 'ごんぎつね', totalHours: 2 },
      { unitName: '大造じいさん', totalHours: 2 }
    ]
  }
};

const PROGRESS = {
  success: true,
  subjects: {
    国語: {
      subjectLabel: '国語',
      nextUnitName: '大造じいさん',
      units: [
        {
          unitName: 'ごんぎつね', order: 0, declaredTotal: 2, masterRowHours: 3,
          effectiveTotal: 2, taughtHour: 2, plannedHour: 2, nextHour: 2,
          status: 'done', isNext: false, overTaught: false, totalMismatch: false
        },
        {
          unitName: '大造じいさん', order: 1, declaredTotal: 2, masterRowHours: 2,
          effectiveTotal: 2, taughtHour: 0, plannedHour: 0, nextHour: 1,
          status: 'untaught', isNext: true, overTaught: false, totalMismatch: false
        }
      ],
      orphans: []
    }
  },
  warnings: []
};

const SUBJECT = '[data-field="subject"][data-day="0"][data-period="0"]';
const UNIT = SUBJECT.replace('subject', 'unit');
const CONTENT = SUBJECT.replace('subject', 'content');
const CELL = ['subject', 'unit', 'content']
  .map(field => `<textarea data-field="${field}" data-day="0" data-period="0"></textarea>`).join('');
const ACTIVITIES = { success: true, byHour: { 1: 'あらすじをつかむ', 2: '山場を読む' }, otherwise: '（見つかりません）' };

/** 編集モードで、月曜1校時の教科欄に「国語」が入っている画面を用意する。 */
function boot() {
  const doc = createDocument(CELL);
  const h = bootClient({
    document: doc,
    extraFiles: ['App_Js_16_UnitProgress.html'],
    serverMethods: ['closeUnitsAtTaughtHours', 'reopenClosedUnits']
  });
  h.swal = h.context.Swal = createSwal(doc, h.clock.setTimeout);
  h.field = selector => doc.querySelector(selector);
  setWeek(h, '2026/08/17', makeDays());
  h.inflight.length = 0;
  h.run(`STATE.masterData = ${JSON.stringify(MASTER)};`);
  h.STATE.editMode = true;
  h.field(SUBJECT).value = '国語';
  return h;
}

const isWaiting = dialog => /spinner/.test(dialog.html || '');
const pickerTitles = h => h.swal.asked.filter(dialog => !isWaiting(dialog)).map(dialog => dialog.title);
const waitingTitles = h => h.swal.asked.filter(isWaiting).map(dialog => dialog.title);
const notFoundToasts = h => h.toasts.filter(([, msg]) => /見つかりません/.test(String(msg)));
const count = (h, name) => h.inflight.filter(call => call.name === name).length;

/** 指定の名前で積まれた google.script.run の呼び出しを、古い順に1つ取り出す。 */
function take(h, name) {
  const i = h.inflight.findIndex(c => c.name === name);
  assert.ok(i !== -1, `${name} が呼ばれていない（呼ばれたもの: ${h.inflight.map(c => c.name).join(', ')}）`);
  return h.inflight.splice(i, 1)[0];
}

/** 「ごんぎつね」を終了にした、というサーバの返事までを進める。 */
function closeGongitsune(h) {
  h.run(`postUnitClosure(0, 0, '国語', [${JSON.stringify(PROGRESS.subjects.国語.units[0])}], 'close', STATE.editBaseline);`);
  take(h, 'closeUnitsAtTaughtHours').handlers.ok({
    success: true, changedCount: 1, message: '「ごんぎつね」を終了にしました。'
  });
}

// ===== 単元マスタを取り直しているあいだ =====

test('終了にした直後に開き直しても「見つかりません」にならず、すぐに開いて、マスタが届くのを待つ', () => {
  const h = boot();
  closeGongitsune(h);

  assert.equal(h.STATE.masterData, null);
  assert.deepEqual([notFoundToasts(h), waitingTitles(h), pickerTitles(h)], [[], ['単元を選択'], []]);
  assert.equal(count(h, 'getUnitProgressIndexFromWeb'), 1, '進み具合も、マスタといっしょに頼む');

  take(h, 'getUnitMasterForSuggest').handlers.ok(MASTER);
  take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  assert.deepEqual([notFoundToasts(h), pickerTitles(h)], [[], ['「国語」の単元を選択']]);
});

test('取り直しの最中に自分で単元ピッカーを開いても、届いてから1回だけ開く', () => {
  const h = boot();
  h.run('invalidateMasterData();');

  // 届く前に2回押す（反応が無いので押し直した、を再現）
  h.run('openUnitPicker(0, 0); openUnitPicker(0, 0);');
  assert.deepEqual(notFoundToasts(h), []);
  assert.equal(count(h, 'getUnitMasterForSuggest'), 1, '取り直しを二重に頼まない');

  take(h, 'getUnitMasterForSuggest').handlers.ok(MASTER);
  take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  assert.deepEqual(pickerTitles(h), ['「国語」の単元を選択']);
});

test('取り直しを頼み直したら、先に頼んだ古い応答では上書きしない', () => {
  const h = boot();
  h.run('invalidateMasterData();');
  const stale = take(h, 'getUnitMasterForSuggest');
  h.run('invalidateMasterData();');
  const fresh = take(h, 'getUnitMasterForSuggest');

  stale.handlers.ok({ success: true, subjects: ['国語'], masterMap: { 国語: [{ unitName: '古い単元', totalHours: 1 }] } });
  assert.equal(h.STATE.masterData, null, '古い応答はまだ届いていないものとして扱う');

  fresh.handlers.ok(MASTER);
  assert.equal(h.STATE.masterData.masterMap.国語[0].unitName, 'ごんぎつね');
});

for (const [name, lose] of Object.entries({
  'サーバの都合': (h, call) => call.handlers.ok({ success: false, error: 'サーバ側の都合' }),
  '通信が切れた': (h, call) => call.handlers.fail(new Error('通信が切れました')),
  '答えが来ない（端末が眠った）': h => { h.clock.advance(60 * 1000); h.inflight.length = 0; }
})) {
  test(`マスタを読めなかったときは読めなかったと言い、次に押したときに読み直す（${name}）`, () => {
    const h = boot();
    h.run('invalidateMasterData();');
    h.run('openUnitPicker(0, 0);');
    lose(h, take(h, 'getUnitMasterForSuggest'));
    assert.deepEqual(notFoundToasts(h), []);
    assert.ok(h.toasts.some(([type, msg]) => type === 'error' && /読み込めませんでした/.test(msg)));
    assert.deepEqual(pickerTitles(h), []);
    h.clock.advance(200);
    assert.equal(h.swal.isVisible(), false, '待つためのダイアログも閉じる');

    // 押し直せば、そのまま放置せず取りに行く
    h.run('openUnitPicker(0, 0);');
    take(h, 'getUnitMasterForSuggest').handlers.ok(MASTER);
    take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
    assert.deepEqual(pickerTitles(h), ['「国語」の単元を選択']);
  });
}

test('待っている間に編集を終えていたら、ピッカーは開かない', () => {
  const h = boot();
  h.run('invalidateMasterData();');
  h.run('openUnitPicker(0, 0);');
  h.STATE.editMode = false;

  take(h, 'getUnitMasterForSuggest').handlers.ok(MASTER);
  h.clock.advance(200);
  assert.deepEqual([pickerTitles(h), h.swal.isVisible()], [[], false]);
});

test('終了にするのを待つあいだに、編集をまた始めていたら、打っている途中にピッカーを開かない', async () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const close = async typed => {
    const h = boot();
    h.STATE.editMode = false;
    h.run('toggleEditMode();');
    if (typed) h.STATE.weekData.days[1].event = typed;
    h.run(`runUnitClosure(0, 0, '国語', [${JSON.stringify(PROGRESS.subjects.国語.units[0])}], 'close');`);
    if (typed) {
      h.run('toggleEditMode();');
      const save = take(h, 'saveWeeklyPlanDataProtected');
      save.handlers.ok({ success: true, updatedCount: 1, message: '1日分を保存しました', days: JSON.parse(JSON.stringify(save.args[1])), revision: 'r2' });
      h.clock.advance(10);
    }
    await settle();
    assert.equal(h.STATE.editMode, true);
    take(h, 'closeUnitsAtTaughtHours').handlers.ok({ success: true, changedCount: 1, message: '終了にしました。' });
    return waitingTitles(h);
  };
  assert.deepEqual(await close(''), ['単元を選択'], '編集を続けているときは、次の単元をえらべるように開き直す');
  assert.deepEqual(await close('避難訓練'), []);
});

test('終了にするのも、指導の再開も、押したときに出ていた学級で頼む（時数は、その学級の週案から数える）', async () => {
  for (const [mode, method] of [['close', 'closeUnitsAtTaughtHours'], ['reopen', 'reopenClosedUnits']]) {
    const h = boot();
    h.STATE.editMode = false;
    h.STATE.multiClass = { enabled: true, activeSheet: 'データベース', classes: [] };
    h.run(`runUnitClosure(0, 0, '国語', [${JSON.stringify(PROGRESS.subjects.国語.units[0])}], '${mode}');
      STATE.multiClass.activeSheet = '2組'; // 週案の保存を待つあいだに、ほかの画面で切り替わった`);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(JSON.parse(JSON.stringify(take(h, method).args)), ['国語', ['ごんぎつね'], 'データベース']);
  }
});

// ===== 進み具合を読んでいるあいだ =====

test('進み具合がまだ届いていなくても、押したらすぐに開く。先に読んであれば、待たずに一覧が出る', () => {
  const h = boot();
  h.run('openUnitPicker(0, 0);');
  assert.deepEqual([waitingTitles(h), pickerTitles(h)], [['「国語」の単元を選択'], []]);
  take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  assert.deepEqual(pickerTitles(h), ['「国語」の単元を選択']);
  h.clock.advance(0);
  assert.match(h.swal.popup.textContent, /次はここから大造じいさん/);

  h.run('Swal.close(); openUnitPicker(0, 0);');
  assert.deepEqual([waitingTitles(h).length, pickerTitles(h).length], [1, 2]);
});

test('待っているあいだに閉じたら、あとから届いても開かない。ほかのダイアログも閉じない', () => {
  const h = boot();
  h.run('openUnitPicker(0, 0); Swal.close();');
  take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  assert.deepEqual(pickerTitles(h), []);

  const other = boot();
  other.run(`openUnitPicker(0, 0); Swal.fire({ title: 'べつの画面' });`);
  take(other, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  assert.deepEqual(pickerTitles(other), ['べつの画面']);
  assert.equal(other.swal.isVisible(), true);
});

test('進み具合を読めなかったら、進み具合なしの一覧を出す。ほかの学級の進み具合も使わない', () => {
  for (const reply of [
    call => call.handlers.fail(new Error('通信が切れました')),
    call => call.handlers.ok({ ...PROGRESS, sheetName: 'データベース_5の1' })
  ]) {
    const h = boot();
    h.STATE.multiClass.activeSheet = 'データベース';
    h.run('openUnitPicker(0, 0);');
    reply(take(h, 'getUnitProgressIndexFromWeb'));
    assert.deepEqual(pickerTitles(h), ['「国語」の単元を選択']);
    assert.match(h.swal.popup.textContent, /ごんぎつね（2時間）/);
  }
});

test('進み具合は、手があいたとき・保存のあと・編集を始めたときに、先に読んでおく。単元マスタが空なら読まない', () => {
  const PROGRESS_CALL = 'getUnitProgressIndexFromWeb';
  const h = boot();
  h.run('p2WhenCalm_(p2PrepareUnitProgress_);');
  h.clock.advance(0);
  take(h, PROGRESS_CALL).handlers.ok(PROGRESS);
  h.run('STATE.editMode = false; setEditMode(true); p2PrepareUnitProgress_();');
  assert.equal(count(h, PROGRESS_CALL), 0, '読んだばかりなら、読み直さない');

  h.run('p2ForgetCounts_(); p2ForgetCounts_();'); // 続けて保存した
  h.clock.advance(1900);
  assert.equal(count(h, PROGRESS_CALL), 0, '保存のすぐあとは、ほかの通信がある');
  h.clock.advance(1000);
  assert.equal(count(h, PROGRESS_CALL), 1);

  const empty = boot();
  empty.run(`STATE.masterData = { success: true, subjects: [], masterMap: {} }; p2PrepareUnitProgress_();`);
  assert.equal(count(empty, PROGRESS_CALL), 0);
});

test('打っている途中の時間も、進み具合に入れて見せる。やめた入力は、あとに残さない', () => {
  const h = boot();
  const nextHour = () => {
    h.run('openUnitPicker(0, 0);');
    h.clock.advance(0);
    return /大造じいさん（全2時間）(.*?)(閉じる|$)/.exec(h.swal.popup.textContent)[1];
  };
  h.run('p2PrepareUnitProgress_();');
  take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  assert.match(nextHour(), /^未指導/);
  const before = JSON.stringify(h.STATE.weekData.days);
  h.run(`Object.assign(STATE.weekData.days[0].periods[1], { subject: '国語', unit: '大造じいさん 1/2' });`);
  assert.match(nextHour(), /^1時間目まで/);
  h.run(`STATE.weekData.days = ${before};`); // 「キャンセル」した
  assert.match(nextHour(), /^未指導/);
});

test('ほかの週に書いて、まだ保存できていない時間も、進み具合に入れて見せる（同じ時間目を、二度えらばせない）', () => {
  const h = boot();
  h.STATE.editMode = false;
  h.run('toggleEditMode();');
  Object.assign(h.STATE.weekData.days[0].periods[1], { subject: '国語', unit: '大造じいさん 1/2' });
  h.run('saveWeeklyPlan();');
  take(h, 'saveWeeklyPlanDataProtected').handlers.fail(new Error('NetworkError'));
  h.inflight.length = 0; // 編集を始めたときに頼んだ分は、保存で古くなった
  setWeek(h, '2026/08/24', makeDays({ firstDay: 24 }));
  h.STATE.editMode = true;
  h.run('openUnitPicker(0, 0);');
  take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  h.clock.advance(0);
  assert.match(h.swal.popup.textContent, /大造じいさん（全2時間）1時間目まで/);

  // その週を開いて直しているところなら、いま打っているほうで数える
  h.swal.close();
  h.clock.advance(0);
  const days = makeDays();
  setWeek(h, '2026/08/17', days);
  h.run('openUnitPicker(0, 0);');
  h.clock.advance(0);
  assert.match(h.swal.popup.textContent, /大造じいさん（全2時間）未指導/);
});

// ===== 学習活動 =====

const ASK = 'getUnitActivitiesFromMaster';
/** 「大造じいさん」の時間目をえらぶところまで進める。 */
function openHours(h) {
  h.run(`openHourPicker(0, 0, '国語', '大造じいさん', 2, 1);`);
  return h;
}
const cell = h => [h.field(UNIT).value, h.field(CONTENT).value];

test('学習活動は、時間目をえらんでいるあいだに読んでおき、えらんだらすぐに入る', () => {
  const h = openHours(boot());
  assert.deepEqual([...take(h, ASK).args], ['国語', '大造じいさん']);

  const ready = openHours(boot());
  take(ready, ASK).handlers.ok(ACTIVITIES);
  ready.swal.confirm('2');
  assert.deepEqual(cell(ready), ['大造じいさん 2/2', '山場を読む']);
  openHours(ready);
  ready.swal.confirm('1');
  assert.deepEqual(cell(ready), ['大造じいさん 1/2', 'あらすじをつかむ']);
  assert.equal(count(ready, ASK), 0, '同じ単元を、何度も読みに行かない');
});

test('行が無い時間目には、サーバーの決めた文が入る。学習活動が空のときは、空になる', () => {
  for (const [byHour, text] of [[{ 1: 'あ' }, '（見つかりません）'], [{ 2: '' }, '']]) {
    const h = openHours(boot());
    h.field(CONTENT).value = 'もとの文';
    take(h, ASK).handlers.ok({ ...ACTIVITIES, byHour });
    h.swal.confirm('2');
    assert.deepEqual(cell(h), ['大造じいさん 2/2', text]);
  }
});

test('学習活動が届く前に決めても、単元名はすぐに入り、届いたところで学習活動が入る', () => {
  const h = openHours(boot());
  h.swal.confirm('1');
  assert.deepEqual(cell(h), ['大造じいさん 1/2', '']);
  take(h, ASK).handlers.ok(ACTIVITIES);
  assert.deepEqual(cell(h), ['大造じいさん 1/2', 'あらすじをつかむ']);
});

test('待つあいだに書き足した・ほかの単元にした・週が変わったなら、届いた学習活動は入れない', () => {
  const cases = {
    '書き足した': h => { h.field(CONTENT).value = '先生のメモ'; return ['大造じいさん 1/2', '先生のメモ']; },
    'ほかの単元にした': h => { h.field(UNIT).value = 'ごんぎつね 1/2'; return ['ごんぎつね 1/2', '']; },
    '週が変わった': h => { h.context.document.body.innerHTML = CELL; return ['', '']; }
  };
  for (const [name, act] of Object.entries(cases)) {
    const h = openHours(boot());
    h.swal.confirm('1');
    const old = h.field(CONTENT);
    const expected = act(h);
    old.isConnected = h.field(CONTENT) === old;
    take(h, ASK).handlers.ok(ACTIVITIES);
    assert.deepEqual(cell(h), expected, name);
    assert.equal(h.toasts.length, old.isConnected ? 0 : 1, name);
  }
});

test('学習活動を読めなかったら、そう伝える。単元名は残し、もう一度えらべば読み直す', () => {
  const h = openHours(boot());
  h.swal.confirm('1');
  take(h, ASK).handlers.fail(new Error('通信が切れました'));
  assert.deepEqual(cell(h), ['大造じいさん 1/2', '']);
  assert.ok(h.toasts.some(([type, text]) => type === 'error' && /学習活動を読み込めませんでした/.test(text)));
  openHours(h);
  assert.equal(count(h, ASK), 1);
});

test('いちばんえらばれやすい「次の単元」の学習活動は、一覧が出たときから読んでおく', () => {
  const h = boot();
  h.run('openUnitPicker(0, 0);');
  take(h, 'getUnitProgressIndexFromWeb').handlers.ok(PROGRESS);
  assert.deepEqual([...take(h, ASK).args], ['国語', '大造じいさん']);
});

test('単元マスタを直したら、読んであった学習活動は使わない', () => {
  const h = openHours(boot());
  take(h, ASK).handlers.ok(ACTIVITIES);
  h.run('invalidateMasterData();');
  openHours(h);
  take(h, ASK).handlers.ok({ ...ACTIVITIES, byHour: { 1: '直したあと' } });
  h.swal.confirm('1');
  assert.deepEqual(cell(h), ['大造じいさん 1/2', '直したあと']);
});
