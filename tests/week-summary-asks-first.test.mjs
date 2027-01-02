// 週まとめを、先生が頼むまでAIへ送らないことの検査。
//
// その週の最後の振り返りを保存しただけで、行事・授業の内容・5日分の振り返りを Gemini へ送り、週まとめを
// 作っていた。振り返りには子どものことが書いてあるので、送ってよいかは、先生がそのつど決める。
// プライバシーポリシーも、Gemini へ送るのは「利用者が明示的に操作したとき」だけだと約束している。
//
// 画面（App_Js_04_Reflection.html）とサーバー（09_Reflection.gs）の実物をつないで動かす。替え玉は Gemini だけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bootClient, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';
import { callFunction } from './helpers/gas-runtime.mjs';
import { outsideWorld, EMAIL, MONDAY, PLAN } from './helpers/outside-changes.mjs';

const DAYS = [21, 22, 23, 24, 25].map(day => `2026/12/${day}`);
const NEXT_MONDAY = '2026/12/28';
const NEXT_DAYS = [NEXT_MONDAY, '2026/12/29', '2026/12/30', '2026/12/31', '2027/01/01'];
const SUNDAY = '2026/12/27';
const AI_TEXT = 'AIが書いたまとめ';
const ALL_BUTTONS = ['AIで下書きする', '自分で書く', 'あとで'];
const TO_OTHER_CLASS = `STATE.multiClass = { enabled: true, activeSheet: '2組', classes: [] };`;
const copy = value => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

/** 先生を1人つくる。12/21 の週の振り返りを、はじめから done 日分だけ書いてある。 */
function teacher({ done = 0, key = 'KEY-FOR-TEST' } = {}) {
  const w = outsideWorld();
  w.setKey = value => Object.assign(w.world.userProps.get(EMAIL), { sp_geminiApiKey: value });
  if (key) w.setKey(key);
  w.world.google.geminiResponder = () => AI_TEXT;
  /** Gemini へ送った文（送った順） */
  w.sent = () => w.world.google.geminiCalls.filter(call => call.kind === 'generate').map(call => JSON.stringify(call.body));
  w.summary = () => w.ok('getWeeklyPlanDataV2', MONDAY).weekSummary;
  w.write = date => w.ok('saveDailyReflection', date, `${date} の振り返り`, '完了', PLAN, ['']);
  DAYS.slice(0, done).forEach(date => w.write(date));
  return w;
}

/** その先生の画面（12/21 の週が出ている）。画面が頼んだことには、サーバーの実物が答える。 */
function open(w) {
  const doc = createDocument('<div id="view-plan"></div>');
  const app = bootClient({
    document: doc, protectedOverrides: true, extraFiles: ['App_Js_04_Reflection.html'],
    serverMethods: ['getTodayReflectionStatus', 'saveDailyReflection', 'saveWeeklySummary', 'generateWeeklySummary']
  });
  app.run(scriptBody('App_Js_04_Reflection.html')); // 足場が止めている refreshReflectionBadge を、実物に戻す
  const swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.run(`STATE.multiClass = ${JSON.stringify({ enabled: false, activeSheet: PLAN, classes: [] })};
    p2ApplyWeekData(${JSON.stringify(w.ok('getWeeklyPlanDataV2', MONDAY))}); STATE.mondayStr = '${MONDAY}';
    takeReflectionStatus_(${JSON.stringify(w.ok('getTodayReflectionStatus'))});`);

  app.calls = []; // 画面が頼んだこと（[名前, ...添えたもの]）
  /** いちばん先に頼まれたことに、サーバーの実物が答える。reason があれば、その理由で通信が切れる。 */
  app.answer = reason => {
    const call = app.inflight.shift();
    app.calls.push([call.name, ...call.args]);
    if (reason) call.handlers.fail(new Error(reason));
    else call.handlers.ok(copy(callFunction(w.world, EMAIL, call.name, copy([...call.args])).value));
  };
  app.waiting = () => app.inflight.map(call => call.name);
  /** ダイアログの閉じる動きと順番待ちを進めて、頼まれたことに全部答える。cut(名前) が文字なら、その理由で通信が切れる。 */
  app.serve = async (cut = () => '') => {
    for (;;) {
      await settle(); // ブラウザーと同じで、ボタンの答えが届いてから、時計が進む
      app.clock.advance(2000);
      await settle();
      if (!app.inflight.length) return;
      app.answer(cut(app.inflight[0].name));
    }
  };
  /** いま出ているダイアログ。無ければ null */
  app.dialog = () => (swal.popup && !swal.popup.classList.contains('swal2-hide') ? swal.asked.at(-1) : null);
  app.titles = () => swal.asked.map(asked => asked.title);
  app.text = () => swal.popup.textContent;
  const buttons = () => {
    const now = app.dialog();
    return [
      [now.showConfirmButton !== false, now.confirmButtonText, () => swal.confirm(now.preConfirm && now.preConfirm())],
      [now.showDenyButton, now.denyButtonText, () => swal.deny(now.preDeny && now.preDeny())],
      [now.showCancelButton, now.cancelButtonText, () => swal.close()]
    ].filter(([isShown]) => isShown);
  };
  app.buttons = () => buttons().map(([, label]) => label);
  /** ダイアログのボタンを、書いてある名前で押す。頼まれたことには、まだ答えない。 */
  app.tap = label => {
    const button = buttons().find(([, name]) => name === label);
    assert.ok(button, `「${label}」のボタンがありません: ${app.buttons()}`);
    button[2]();
  };
  app.press = async (label, cut) => { app.tap(label); await app.serve(cut); };
  /** ダイアログの外側を触る（'backdrop'）か、Esc を押す（'esc'）。 */
  app.leave = async how => { swal.leave(how); await app.serve(); };
  /** その日の振り返りを開いて、text に直して保存する。send は、答えを待たない。 */
  app.send = (date, text = `${date} の振り返り`) => {
    const known = w.ok('getReflectionContext', date, PLAN).reflection;
    app.run(`saveReflectionAndFollowUp("${date}", "${text}", "完了", expectedClassSheetName(), ["${known}"]);`);
  };
  app.write = async (date, text) => { app.send(date, text); await app.serve(); };
  /** 「振り返り」の画面を開いて、週まとめのボタンを押す。 */
  app.openFromHub = async () => {
    app.run('openReflectionHub();');
    await app.serve();
    doc.getElementById('reflHubSummaryBtn').click();
    await app.serve();
  };
  app.editor = () => doc.getElementById('weekSummaryEdit');
  return app;
}

// ===== サーバー =====

test('振り返りが5日分そろっても、保存しただけでは、Gemini へ送らない。そろったことと、まだ週まとめが無いことを知らせる', () => {
  const w = teacher();
  const answers = DAYS.map(date => w.write(date));
  assert.deepEqual(w.world.google.geminiCalls, [], '先生に聞かずに、AIへ送っています');
  assert.equal(w.summary(), '');
  assert.deepEqual(answers.map(answer => answer.weekComplete), [false, false, false, false, true]);
  const last = answers.at(-1);
  assert.deepEqual([last.mondayStr, last.summaryMissing, last.lessonDays, last.hasApiKey], [MONDAY, true, 5, true]);
  // アプリが新しくなる前に開いた画面は、この3つを見て、週まとめを開いたり、失敗を知らせたりする。どれも無ければ、何もしない
  assert.deepEqual([last.summaryGenerated, last.summaryError, last.summary], [undefined, undefined, '']);
});

test('週まとめがもうあるとき・入れる行が無いときは、まだ無いとは知らせない（書いてあるまとめは、そのまま）', () => {
  const written = teacher({ done: 4 });
  written.ok('saveWeeklySummary', MONDAY, '手で書いたまとめ', PLAN);
  const answer = written.write(DAYS[4]);
  assert.deepEqual([answer.weekComplete, answer.summary, answer.summaryMissing], [true, '手で書いたまとめ', undefined]);
  assert.equal(written.summary(), '手で書いたまとめ');

  const noSunday = teacher({ done: 4 });
  noSunday.sheet(PLAN).grid.splice(noSunday.rowOf(SUNDAY), 1);
  const { weekComplete, summaryMissing } = noSunday.write(DAYS[4]);
  assert.deepEqual([weekComplete, summaryMissing], [true, undefined]);
  assert.deepEqual([...written.sent(), ...noSunday.sent()], []);
});

// ===== そろったとき =====

test('最後の1日を保存すると、何を・どこへ送るかを知らせて、たずねる。「AIで下書きする」で、はじめて1回だけ送る', async () => {
  const w = teacher({ done: 4 });
  const app = open(w);
  await app.write(DAYS[4]);
  assert.deepEqual(app.titles(), ['週のまとめを作りますか？']);
  assert.match(app.text(), /12\/21 の週は、5日分の振り返りがそろっています。/);
  assert.match(app.text(), /行事・授業の内容・5日分の振り返りを、Google の AI（Gemini）へ送ります。/);
  assert.match(app.text(), /子どもの名前や、だれのことか分かる書き方があれば、先に消してください。/);
  assert.match(app.text(), /「あとで」を押しても、この週を表示して「振り返り」のボタンを押せば、いつでも作れます。/, '「振り返り」の画面で作れるのは、表示中の週だけです');
  assert.deepEqual(app.buttons(), ALL_BUTTONS);
  assert.equal(app.dialog().focusCancel, true, 'うっかり Enter を押すと、送ってしまいます');
  assert.deepEqual(w.sent(), [], 'まだ、たずねただけです');

  await app.press('AIで下書きする');
  assert.equal(w.sent().length, 1);
  DAYS.forEach(date => assert.ok(w.sent()[0].includes(`${date} の振り返り`), date));
  assert.equal(w.summary(), AI_TEXT);
  assert.deepEqual(app.titles().slice(1), ['週の報告が完成しました']);
  assert.equal(app.editor().value, AI_TEXT);
  assert.equal(app.STATE.weekData.weekSummary, AI_TEXT);
});

test('「AIで下書きする」は、たずねる画面が開いた直後には押せない（押しているところへ、ひとりでに開いても・2回続けて押しても、送らない）', async () => {
  const comes = {
    '保存の答えが届いた': app => { app.send(DAYS[4]); app.answer(); },
    '「振り返り」の画面のボタンを押した': async app => {
      app.run('openReflectionHub();');
      await app.serve();
      app.context.document.getElementById('reflHubSummaryBtn').click();
    }
  };
  for (const [how, come] of Object.entries(comes)) {
    const w = teacher({ done: 4 });
    const app = open(w);
    await come(app);
    for (const wait of [0, 600]) {
      app.clock.advance(wait);
      app.tap('AIで下書きする');
      assert.equal(app.dialog() && app.dialog().title, '週のまとめを作りますか？', `${how}（${wait}ミリ秒あと）`);
    }
    await app.serve();
    assert.deepEqual(w.sent(), [], how);
    await app.press('AIで下書きする'); // 読んでから押せば、送る
    assert.equal(w.sent().length, 1, how);
  }
});

test('保存してすぐにたずねるときは、保存できたことも、その画面で知らせる（小さい画面では、上に出る知らせが、たずねる文にかぶる）', async () => {
  const app = open(teacher({ done: 3 }));
  app.run(scriptBody('App_Js_09_Utils.html')); // 足場が止めている showToast を、実物に戻す
  const notices = () => app.context.document.querySelectorAll('.toast-item:not(.toast-leave) .toast-text').map(notice => notice.textContent);
  app.send(DAYS[3]);
  app.answer();
  assert.deepEqual(notices(), ['振り返りを保存しています...', '振り返りを保存しました'], 'たずねないときは、いままでどおり');
  await app.serve();

  app.send(DAYS[4]);
  app.answer();
  assert.deepEqual(notices(), []);
  assert.match(app.text(), /^保存しました。12\/21 の週は、5日分の振り返りがそろっています。/);

  const later = open(teacher({ done: 4 })); // ほかのことを書いていれば、あとでたずねる。保存できたことは、先に知らせる
  later.run(`Swal.fire({ title: '書いているところ', showCancelButton: true, cancelButtonText: '閉じる' });`);
  await later.write(DAYS[4]);
  assert.equal(later.toasts.at(-1)[1], '振り返りを保存しました');
  await later.press('閉じる');
  assert.match(later.text(), /^12\/21 の週は/);
});

test('「あとで」なら、何も送らない。その週のことは、もうたずねない。「振り返り」の画面からは、いつでも作れる', async () => {
  const w = teacher({ done: 4 });
  const app = open(w);
  await app.write(DAYS[4]);
  await app.press('あとで');
  assert.equal(app.dialog(), null);
  await app.write(DAYS[1], '名前を消した振り返り'); // たずねられて、直しに行った
  assert.equal(app.titles().length, 1, '「あとで」と答えた週のことを、またたずねています');
  assert.deepEqual([w.sent(), w.summary()], [[], '']);

  await app.openFromHub();
  assert.deepEqual(app.titles().slice(1), ['振り返りと週報', '週のまとめを作りますか？']);
  await app.press('あとで');
  await app.write(DAYS[1], 'もう一度直した振り返り');
  assert.equal(app.titles().length, 3);

  NEXT_DAYS.slice(0, 4).forEach(date => w.write(date));
  await app.write(NEXT_DAYS[4]); // ほかの週は、その週がそろったときに、たずねる
  assert.deepEqual(app.titles().slice(3), ['週のまとめを作りますか？']);
  assert.match(app.text(), /12\/28 の週は、5日分/);
  assert.deepEqual(w.sent(), []);
});

test('「自分で書く」なら、空の画面に書いて保存できる。何も送らない', async () => {
  const w = teacher({ done: 4 });
  const app = open(w);
  await app.write(DAYS[4]);
  await app.press('自分で書く');
  assert.equal(app.dialog().title, '週のまとめ（報告）');
  assert.equal(app.editor().value, '');
  assert.equal(app.context.document.activeElement, app.editor(), 'すぐに書きはじめられません');
  app.editor().value = '自分で書いたまとめ';
  await app.press('保存する');
  assert.deepEqual([w.summary(), w.sent()], ['自分で書いたまとめ', []]);
  assert.equal(app.STATE.weekData.weekSummary, '自分で書いたまとめ');
  assert.equal(app.titles().length, 2);
});

test('APIキーが無ければ、AIは勧めない。入れたあとは、開き直さなくても勧める', async () => {
  const w = teacher({ done: 4, key: '' });
  const app = open(w);
  await app.write(DAYS[4]);
  assert.deepEqual(app.buttons(), ['自分で書く', 'あとで']);
  assert.match(app.text(), /「設定」で Gemini APIキーを入れると使えます/);
  assert.doesNotMatch(app.text(), /送ります/);
  await app.press('自分で書く');
  assert.deepEqual(app.buttons(), ['保存する', '閉じる']);
  await app.press('閉じる');
  await app.openFromHub();
  assert.deepEqual(app.buttons(), ['自分で書く', 'あとで']);
  await app.press('あとで');
  assert.deepEqual(w.world.google.geminiCalls, []);

  w.setKey('KEY-FOR-TEST');
  NEXT_DAYS.slice(0, 4).forEach(date => w.write(date));
  await app.write(NEXT_DAYS[4]);
  assert.deepEqual(app.buttons(), ALL_BUTTONS);
});

test('答えを待つあいだに「振り返り」の画面から作りはじめていたら、あとから重ねてたずねない', async () => {
  for (const [choice, next] of [['AIで下書きする', '閉じる'], ['自分で書く', '保存する']]) {
    const w = teacher({ done: 4 });
    const app = open(w);
    app.run(`saveReflectionAndFollowUp("${DAYS[4]}", "最後の振り返り", "完了", expectedClassSheetName(), [""]); openReflectionHub();`);
    app.clock.advance(0);
    app.context.document.getElementById('reflHubSummaryBtn').click();
    await app.serve(); // ここで、保存の答えが届く
    assert.match(app.text(), /5日のうち4日です/, '保存の答えより前に開いた');
    await app.press(choice);
    if (choice === '自分で書く') app.editor().value = '自分で書いたまとめ';
    await app.press(next);
    assert.deepEqual(app.titles().filter(title => title === '週のまとめを作りますか？').length, 1, choice);
    assert.equal(w.summary(), choice === '自分で書く' ? '自分で書いたまとめ' : AI_TEXT);
  }
});

test('出ていない週でも、たずねたときの週と学級で頼む。待つあいだに学級を切り替えたら、たずねない', async () => {
  const w = teacher();
  NEXT_DAYS.slice(0, 4).forEach(date => w.write(date));
  const app = open(w);
  app.run(`p2CacheWeek(${JSON.stringify(w.ok('getWeeklyPlanDataV2', NEXT_MONDAY))});`);
  await app.write(NEXT_DAYS[4]);
  await app.press('自分で書く');
  await app.press('AIで下書きする');
  assert.match(app.text(), /12\/28 の週は、5日分の振り返りがそろっています。/);
  app.run(TO_OTHER_CLASS);
  await app.press('戻る');
  app.editor().value = '1組のまとめ';
  await app.press('保存する');
  assert.deepEqual(app.calls.at(-1), ['saveWeeklySummary', NEXT_MONDAY, '1組のまとめ', PLAN], 'ほかの学級の週まとめに書いています');

  const asked = open(teacher({ done: 4 })); // たずねているあいだに切り替えて、「自分で書く」を選んだときも
  await asked.write(DAYS[4]);
  asked.run(TO_OTHER_CLASS);
  await asked.press('自分で書く');
  asked.editor().value = '1組のまとめ';
  await asked.press('保存する');
  assert.deepEqual(asked.calls.at(-1), ['saveWeeklySummary', MONDAY, '1組のまとめ', PLAN]);

  const waiting = open(teacher({ done: 4 }));
  waiting.run(`Swal.fire({ title: '書いているところ', showCancelButton: true, cancelButtonText: '閉じる' });`);
  await waiting.write(DAYS[4]);
  waiting.run(TO_OTHER_CLASS);
  await waiting.press('閉じる');
  assert.deepEqual(waiting.titles(), ['書いているところ']);
});

// ===== 送るのは、先生が直したあとの文 =====

/** 火曜日の振り返りに名前を書いてしまった先生の画面。金曜日を保存し、火曜日の名前も消して保存した。答えが届いたのは、金曜日の分だけ。 */
async function correcting() {
  const w = teacher({ done: 4 });
  w.ok('saveDailyReflection', DAYS[1], '児童Aとけんかの話をした', '完了', PLAN, [`${DAYS[1]} の振り返り`]);
  const app = open(w);
  app.send(DAYS[4]);
  app.send(DAYS[1], 'けんかの話をした');
  app.answer();
  assert.equal(app.dialog().title, '週のまとめを作りますか？');
  app.clock.advance(1000);
  return { w, app };
}
const assertSentOnce = (w, text) => {
  assert.equal(w.sent().length, 1);
  assert.ok(w.sent()[0].includes(text));
  assert.doesNotMatch(w.sent()[0], /児童A/, '消したはずの名前を、AIへ送っています');
};

test('直した振り返りを保存している途中なら、シートに入るのを待ってから、AIへ送る', async () => {
  const { w, app } = await correcting();
  app.tap('AIで下書きする');
  await app.clock.flow(5000);
  assert.ok(!app.waiting().includes('generateWeeklySummary'), '保存の答えを待たずに、AIへ頼んでいます');
  await app.serve();
  assertSentOnce(w, 'けんかの話をした');
  assert.equal(app.dialog().title, '週の報告が完成しました');
});

test('直した振り返りを保存できていなければ、AIへ送らずに、わけを知らせる。保存できたら、もう一度たずねる', async () => {
  const failures = { '切れた': app => app.answer('切れました'), '答えが来ない': app => { app.inflight.shift(); app.clock.advance(90 * 1000); } };
  for (const [how, fail] of Object.entries(failures)) {
    const { w, app } = await correcting();
    fail(app);
    assert.match(app.toasts.at(-1)[1], /12\/22 の振り返りを保存できませんでした/, how);
    await app.press('AIで下書きする');
    assert.deepEqual(w.sent(), [], how);
    assert.match(app.toasts.at(-1)[1], /まだ保存できていない文があるため、AIへ送りませんでした。/, how);
    assert.match(app.dialog().title, /12\/22 の振り返りを保存できませんでした/, how);
    await app.press('もう一度保存する');
    assert.equal(app.dialog().title, '週のまとめを作りますか？', how);
    await app.press('AIで下書きする');
    assertSentOnce(w, 'けんかの話をした');
  }
});

test('編集中の週案は、保存してから、AIへ送る。保存できなければ、送らずに、打った文のまま、もとの画面に戻る', async () => {
  const w = teacher({ done: 5 });
  w.saveWeek(days => { days[0].event = '児童Aが転入'; });
  const app = open(w);
  app.run('toggleEditMode();');
  app.STATE.weekData.days[0].event = '転入生をむかえる'; // 名前を消して、まだ保存していない
  await app.openFromHub();
  await app.press('自分で書く');
  app.editor().value = '打った文';
  await app.press('AIで下書きする');
  assert.match(app.text(), /「AIで下書きする」を押すと、編集中の週案を保存してから、この週の/);
  await app.press('AIで下書きする', name => (name === 'saveWeeklyPlanDataProtected' ? '切れました' : ''));
  assert.deepEqual(w.sent(), []);
  assert.match(app.toasts.at(-1)[1], /まだ保存できていない週案があるため、始められませんでした/);
  assert.equal(app.editor().value, '打った文');

  await app.press('AIで再生成');
  await app.press('AIで下書きする');
  assertSentOnce(w, '転入生をむかえる');
  assert.equal(app.editor().value, AI_TEXT);
});

// ===== 「振り返り」の画面から・作り直すとき =====

test('振り返りがそろっていない週は、そのことと、送ることの確かめを、1つの画面でたずねる', async () => {
  const w = teacher({ done: 3 });
  const app = open(w);
  await app.openFromHub();
  assert.match(app.text(), /12\/21 の週で振り返りが終わっているのは、5日のうち3日です。/);
  assert.match(app.text(), /行事・授業の内容・いままでに書いた振り返りを、Google の AI（Gemini）へ送ります。/);
  assert.deepEqual(app.buttons(), ALL_BUTTONS);
  await app.press('AIで下書きする');
  assert.deepEqual(app.titles(), ['振り返りと週報', '週のまとめを作りますか？', '週の報告が完成しました'], '続けて2回たずねています');
  assert.deepEqual([w.sent().length, w.summary()], [1, AI_TEXT]);

  // そろう前に「あとで」と答えた週・作れなかった週は、そろったときに、あらためてたずねる
  for (const [choice, cut] of [['あとで'], ['AIで下書きする', name => (name === 'generateWeeklySummary' ? '切れました' : '')]]) {
    const later = teacher({ done: 3 });
    const waiting = open(later);
    await waiting.openFromHub();
    await waiting.press(choice, cut);
    await waiting.write(DAYS[3]);
    assert.equal(waiting.titles().length, 2);
    await waiting.write(DAYS[4]);
    assert.equal(waiting.titles().length, 3, choice);
    assert.match(waiting.text(), /5日分の振り返りがそろっています/);
    assert.deepEqual(later.sent(), []);
  }
});

test('そろったと知らせたあとで、ほかの端末が「あとで書く」に戻していたら、送らずに、いまの進みぐあいで、たずね直す', async () => {
  const w = teacher({ done: 5 });
  const app = open(w);
  w.ok('deferReflection', DAYS[1], PLAN);
  await app.openFromHub();
  assert.match(app.text(), /5日分の振り返りがそろっています/);
  await app.press('AIで下書きする');
  assert.match(app.text(), /5日のうち4日です/);
  assert.deepEqual(w.sent(), []);
  await app.press('AIで下書きする');
  assert.equal(w.sent().length, 1);
});

test('作り直すときも、送る前に確かめる。やめたとき・作れなかったときは、打った文のまま、もとの画面に戻る', async () => {
  const w = teacher({ done: 5 });
  w.ok('saveWeeklySummary', MONDAY, '前のまとめ', PLAN);
  const app = open(w);
  await app.openFromHub();
  app.editor().value = '20分かけて直したまとめ';
  await app.press('AIで再生成');
  assert.equal(app.dialog().title, 'AIで下書きしますか？');
  assert.match(app.text(), /5日分の振り返りを、Google の AI（Gemini）へ送ります。いまの文は、AIの下書きに置きかわります。/);
  assert.match(app.text(), /先に消してください/);
  assert.deepEqual(app.buttons(), ['AIで下書きする', '戻る']);
  assert.equal(app.dialog().focusCancel, true);
  await app.press('戻る');
  assert.equal(app.editor().value, '20分かけて直したまとめ');
  assert.deepEqual(w.sent(), []);

  const cut = name => (name === 'generateWeeklySummary' ? '切れました' : '');
  await app.press('AIで再生成');
  await app.press('AIで下書きする', cut);
  assert.match(app.toasts.at(-1)[1], /切れました/);
  assert.equal(app.editor().value, '20分かけて直したまとめ');
  assert.equal(w.summary(), '前のまとめ');

  w.ok('deferReflection', DAYS[1], PLAN); // ほかの端末が「あとで書く」に戻していて、たずね直したときも
  await app.press('AIで再生成');
  await app.press('AIで下書きする');
  assert.match(app.text(), /5日のうち4日です/);
  await app.press('戻る');
  assert.equal(app.editor().value, '20分かけて直したまとめ');
  w.write(DAYS[1]);

  await app.press('AIで再生成');
  await app.press('AIで下書きする');
  assert.equal(w.sent().length, 1);
  assert.deepEqual([app.editor().value, w.summary()], [AI_TEXT, AI_TEXT]);
});

test('打った文があるあいだは、外側を触っても Esc を押しても、週まとめの画面は閉じない。何も打っていなければ閉じる', async () => {
  const app = open(teacher({ done: 4 }));
  await app.write(DAYS[4]);
  const stays = async (when, text) => {
    for (const how of ['backdrop', 'esc']) {
      await app.leave(how);
      assert.equal(app.dialog() && app.editor().value, text, `${when}（${how}）`);
    }
  };
  await app.press('自分で書く');
  app.editor().value = '10分かけて書いたまとめ';
  await stays('打ったとき', '10分かけて書いたまとめ');
  await app.press('AIで下書きする');
  await app.press('戻る');
  await stays('戻ってきたとき', '10分かけて書いたまとめ');
  await app.press('保存する');

  await app.openFromHub();
  assert.equal(app.editor().value, '10分かけて書いたまとめ');
  await app.leave('backdrop');
  assert.equal(app.dialog(), null);
  await app.openFromHub();
  app.editor().value = '';
  await app.press('AIで再生成');
  await app.press('戻る');
  await app.leave('esc');
  assert.equal(app.dialog(), null);
});

test('待つあいだに学級を切り替えても、作れなかったなら、そのわけを知らせて、打った文を出す。保存するのは、もとの学級', async () => {
  const w = teacher({ done: 5 });
  const app = open(w);
  await app.openFromHub();
  await app.press('自分で書く');
  app.editor().value = '1組のまとめ';
  await app.press('AIで下書きする');
  app.tap('AIで下書きする');
  await settle();
  w.world.google.geminiResponder = () => ({ code: 429, body: { error: { code: 429, message: 'x', status: 'RESOURCE_EXHAUSTED' } } });
  app.run(TO_OTHER_CLASS);
  await app.serve();
  assert.match(app.toasts.at(-1)[1], /週まとめの生成に失敗/);
  assert.doesNotMatch(app.toasts.map(toast => toast[1]).join(), /作成した週まとめは開きませんでした/, '作れていないのに、作ったと知らせています');
  assert.equal(app.editor().value, '1組のまとめ');
  await app.press('保存する');
  assert.deepEqual(app.calls.at(-1), ['saveWeeklySummary', MONDAY, '1組のまとめ', PLAN]);
});

test('AIへ頼む道は、確かめの画面を通る1本だけ', () => {
  const files = fs.readdirSync(new URL('..', import.meta.url)).filter(name => /^App_Js_.*\.html$|\.gs$/.test(name));
  const places = name => files.flatMap(file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8').split('\n')
    .filter(line => line.includes(name + '(') && !/^\s*(\*|\/\/)/.test(line)).map(line => `${file}: ${line.split('(')[0].trim()}`));
  assert.deepEqual(places('regenerateWeeklySummary'), [
    'App_Js_04_Reflection.html: if', 'App_Js_04_Reflection.html: function regenerateWeeklySummary']);
  assert.deepEqual(places('.generateWeeklySummary'), ['App_Js_04_Reflection.html: .generateWeeklySummary']);
  assert.deepEqual(places('generateWeeklySummaryCore_'), [
    '09_Reflection.gs: function generateWeeklySummaryCore_', '09_Reflection.gs: const summary = generateWeeklySummaryCore_']);
});
