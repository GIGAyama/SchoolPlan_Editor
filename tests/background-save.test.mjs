// 週案の保存を裏で送るしくみ（App_Js_21_Saving.html）の検査。
//
// 「保存する」を押したら待たずに次へ進めること、そのかわり、送れなかったとき・答えが来なかったとき・
// ほかの画面で直されていたときに、書いた内容を失わず、知らせることを見る。
// どの順に答えが届いても文字が消えないことは、tests/weeks-ahead.test.mjs が乱数で確かめる。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { bootClient, clone, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';
import { PlanSheet, SHEET, OTHER_SHEET } from './helpers/plan-simulation.mjs';

const MONDAY = '2026/08/17';
const NEXT = '2026/08/24';
const SAVE = 'saveWeeklyPlanDataProtected';

/** 保存の表示と帯は、本物の App.html に書いてあるものを使う。 */
const PAGE = fs.readFileSync(new URL('../App.html', import.meta.url), 'utf8');
const MARKUP = [/<div id="saveNotice"[\s\S]*?<\/div>/, /<span id="saveStatus"[\s\S]*?<\/span>\s*<span[\s\S]*?<\/span><\/span>/]
  .map(pattern => pattern.exec(PAGE)[0]).join('');

const settle = async () => { for (let i = 0; i < 8; i++) await null; };

/** 週を1つ開いたところ。サーバーの役は、週案のシートの役（PlanSheet）がする。 */
function boot(serverMethods = []) {
  const doc = createDocument(MARKUP + '<div id="weekGrid" tabindex="0"></div>');
  const app = bootClient({ document: doc, serverMethods });
  const start = Date.UTC(2026, 7, 17);
  app.context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [start + app.clock.now])); }
    static now() { return start + app.clock.now; }
  };
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.run(`
    p2PrepareWeeks_ = function () {};        // 前後の週の用意は、tests/weeks-ahead.test.mjs で見る
    p2PrepareUnitProgress_ = function () {}; // 単元えらびの用意は、tests/unit-picker-after-master-change.test.mjs で見る
    ocRecheckNotice_ = function () {};          // 保存のあとの調べ直しは、tests/outside-changes-client.test.mjs で見る
    p2FollowClass_ = function () {};         // ほかの画面での切り替えは、tests/class-switched-elsewhere.test.mjs で見る
  `);
  app.doc = doc;
  app.sheet = new PlanSheet();
  app.run(`applyMultiClassState(${JSON.stringify(app.sheet.classes())}); STATE.mondayStr = ${JSON.stringify(MONDAY)}; doLoadWeeklyPlan();`);
  app.inflight.pop().handlers.ok(app.sheet.read(MONDAY));

  /** 送ってある保存のうち、いちばん古いもの。 */
  app.sent = () => app.inflight.filter(call => call.name === SAVE);
  const take = () => {
    const [call] = app.sent();
    assert.ok(call, '保存が送られていません');
    app.inflight.splice(app.inflight.indexOf(call), 1);
    return call;
  };
  /** サーバーが保存して、答えが届く。 */
  app.answer = async (result) => {
    const call = take();
    call.handlers.ok(clone(result || app.sheet.call(SAVE, clone(call.args))));
    await settle();
    return call;
  };
  /** 通信が切れる。how が '帰り' なら、シートには書けている。 */
  app.cut = (how = '行き') => {
    const call = take();
    if (how === '帰り') app.sheet.call(SAVE, clone(call.args));
    call.handlers.fail(new Error('NetworkError: 接続エラー'));
    return call;
  };
  /** 編集を始めて、マスに打つ（打つだけで、保存はしない）。 */
  app.type = (day, field, text) => {
    if (!app.STATE.editMode) app.run('toggleEditMode()');
    assert.equal(app.STATE.editMode, true, '編集に入れません');
    app.STATE.weekData.days[day][field] = text;
  };
  /** 打って「保存する」。 */
  app.save = (day, field, text) => { app.type(day, field, text); app.run('saveWeeklyPlan()'); };
  /** シートに入っている中身。 */
  app.inSheet = (day, field, monday = MONDAY, sheet = SHEET) => app.sheet.days(sheet, monday)[day][field];
  /** ほかの端末で、シートを直す。 */
  app.elsewhere = (day, field, text, monday = MONDAY) => { app.sheet.days(app.sheet.active, monday)[day][field] = text; };
  /** 画面に出ている中身。 */
  app.onScreen = (day, field) => app.STATE.weekData.days[day][field];
  const visible = id => !doc.getElementById(id).hidden;
  /** いちばん上の帯。出ていなければ null。 */
  app.notice = () => (visible('saveNotice') ? {
    text: doc.getElementById('saveNoticeText').textContent,
    buttons: ['saveNoticeBtn', 'saveNoticeDropBtn'].filter(visible).map(id => doc.getElementById(id).textContent)
  } : null);
  /** 帯のボタンを押す。 */
  app.press = label => {
    const button = app.doc.querySelectorAll('#saveNotice button').find(item => !item.hidden && item.textContent === label);
    assert.ok(button, `帯に「${label}」がありません`);
    app.run(button.getAttribute('onclick'));
  };
  /** モードの横の小さな表示。出ていなければ ''。 */
  app.chip = () => (doc.getElementById('saveStatus').style.display === 'inline-flex'
    ? doc.getElementById('saveStatusText').textContent : '');
  app.said = () => app.toasts.splice(0).map(([type, text]) => `${type}: ${text}`);
  app.said();
  return app;
}

/** ダイアログのボタンを押したことにする。 */
async function choose(app, button) {
  const popup = app.swal.popup;
  assert.ok(popup, 'ダイアログが出ていません');
  const { answer } = app.swal;
  app.swal.answer = null;
  answer({ isConfirmed: button === 'confirm', isDenied: button === 'deny', isDismissed: button === 'cancel' });
  popup.remove();
  app.swal.popup = null;
  await settle();
}

// ---------- 待たせない ----------

test('「保存する」を押すと、待たずに閲覧モードへ戻り、書いた内容を出したまま、裏で送る', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  assert.equal(app.STATE.editMode, false);
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
  assert.equal(app.renders.at(-1)[0].event, '避難訓練', '画面の表に、書いた内容が出ていません');
  assert.equal(app.chip(), '保存中...');
  assert.equal(app.inSheet(0, 'event'), '');

  const call = await app.answer();
  assert.deepEqual([call.args[0], call.args[3], call.args[4]], [MONDAY, 'manual-save', SHEET]);
  assert.equal(app.inSheet(0, 'event'), '避難訓練');
  assert.deepEqual(app.said(), ['success: 1日分を保存しました']);
  assert.equal(app.chip(), '保存しました');
  app.clock.advance(5000);
  assert.equal(app.chip(), '', '「保存しました」は、少ししたら消す');
  assert.equal(app.notice(), null);
  assert.equal(app.run('hasUnsavedWeeks_()'), false);
});

test('編集したまま週を移っても、保存を待たずに移る。書いた週に戻れば、書いた内容が出る', async () => {
  const app = boot();
  app.type(0, 'event', '避難訓練');
  app.run('navigateWeek(1)');
  assert.equal(app.STATE.mondayStr, NEXT);
  const read = app.inflight.find(call => call.name === 'getWeeklyPlanDataV2');
  assert.equal(read.args[0], NEXT, '保存の答えを待っています');
  read.handlers.ok(app.sheet.read(NEXT));
  assert.equal(app.STATE.weekData.mondayDateStr, NEXT);
  assert.equal(app.STATE.editMode, false);
  assert.equal(app.onScreen(0, 'event'), '', '前の週の内容が、移った先に入っています');

  app.run('navigateWeek(-1)');
  assert.equal(app.onScreen(0, 'event'), '避難訓練', '保存の終わっていない週に戻ると、書いた内容が消えて見えます');
  const call = await app.answer();
  assert.deepEqual([call.args[0], call.args[3]], [MONDAY, 'auto-save']);
  assert.deepEqual(app.said(), ['success: 自動保存しました']);
});

test('教科名に誤りがあれば送らず、編集モードのままにして、週も移らない', () => {
  for (const action of ['saveWeeklyPlan()', 'navigateWeek(1)']) {
    const app = boot();
    app.type(0, 'event', '避難訓練');
    app.STATE.weekData.days[1].periods[0].subject = '国語 算数';
    app.run(action);
    assert.equal(app.sent().length, 0);
    assert.equal(app.STATE.editMode, true);
    assert.equal(app.STATE.mondayStr, MONDAY);
    const [message] = app.said();
    assert.match(message, /^error: 教科名の入力に誤りがあるため、保存できません.*国語 算数/);
    assert.equal(/画面の切り替えは、やめました/.test(message), action !== 'saveWeeklyPlan()');
  }
});

test('何も変えていなければ、何も送らない', () => {
  const app = boot();
  app.run('toggleEditMode(); saveWeeklyPlan();');
  assert.equal(app.STATE.editMode, false);
  assert.deepEqual(app.said(), ['info: 変更はありませんでした']);
  app.run('toggleEditMode(); navigateWeek(1);');
  assert.equal(app.sent().length, 0);
  assert.deepEqual(app.said(), []);
});

// ---------- 送っているあいだに、また書く ----------

test('送っているあいだに、また書いて保存しても、書いた分がすべて入る。送るのは1つずつ', async () => {
  const app = boot();
  app.save(0, 'homework', '音読');
  app.save(0, 'homework', '音読と計算ドリル');
  app.save(3, 'items', '習字道具');
  assert.equal(app.sent().length, 1, '前の答えを待たずに、重ねて送っています');
  assert.equal(app.onScreen(0, 'homework'), '音読と計算ドリル');

  await app.answer();
  assert.deepEqual([app.onScreen(0, 'homework'), app.onScreen(3, 'items')], ['音読と計算ドリル', '習字道具'],
    'あとから書いた分が、前の保存の答えで消えています');
  assert.deepEqual(app.said(), [], 'まだ残っているのに「保存しました」と出しています');
  assert.equal(app.chip(), '保存中...');

  const revision = app.sheet.revision(SHEET, MONDAY);
  const call = await app.answer();
  assert.equal(call.args[2], revision, '前の保存のあとの版で送っていません（ほかの人が直したことになってしまう）');
  assert.deepEqual([app.inSheet(0, 'homework'), app.inSheet(3, 'items')], ['音読と計算ドリル', '習字道具']);
  assert.equal(app.said().length, 1);
  assert.equal(app.sent().length, 0);
});

test('打っている途中に保存の答えが届いても、打ちかけの文字は消えず、まだ送らない', async () => {
  const app = boot();
  app.save(0, 'homework', '音読');
  app.type(1, 'homework', '計算ドリ');
  await app.answer();
  assert.equal(app.onScreen(1, 'homework'), '計算ドリ');
  assert.equal(app.STATE.editMode, true);
  assert.equal(app.sent().length, 0, '「保存する」を押していないのに送っています');
  assert.equal(app.run(`p2GetCachedWeek('${MONDAY}')`).days[1].homework, '', '打ちかけの文字が、週の控えに入っています');

  app.STATE.weekData.days[1].homework = '計算ドリル';
  app.run('saveWeeklyPlan()');
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'homework'), app.inSheet(1, 'homework')], ['音読', '計算ドリル']);
});

test('打っている途中に、ほかの画面の直しと合わせていたら、「キャンセル」したときに、合わせた中身が出る', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.elsewhere(1, 'items', '習字道具');
  app.type(2, 'event', '打ちかけ');
  await app.answer(); // 競合
  await app.answer();
  assert.deepEqual([app.onScreen(2, 'event'), app.onScreen(1, 'items')], ['打ちかけ', '']);
  app.run('cancelEdit()');
  assert.deepEqual([app.onScreen(0, 'event'), app.onScreen(1, 'items'), app.onScreen(2, 'event')], ['避難訓練', '習字道具', '']);
});

test('学習内容だけを直しても、送る。サーバーが書き方をそろえて入れても、自分の書いたものとして扱う', async () => {
  const app = boot();
  const lesson = () => app.STATE.weekData.days[0].periods[0];
  app.run('toggleEditMode()');
  lesson().content = '音読を聞き合う';
  app.run('saveWeeklyPlan()');
  assert.equal(app.sent().length, 1);
  app.run('toggleEditMode()');
  lesson().content = '音読を聞き合い、感想を書く';
  app.run('saveWeeklyPlan()');
  const result = app.sheet.call(SAVE, clone(app.sent()[0].args));
  app.sheet.days(SHEET, MONDAY)[0].periods[0].content = result.days[0].periods[0].content = '音読を 聞き合う';
  await app.answer({ ...result, revision: app.sheet.revision(SHEET, MONDAY) });
  await app.answer();
  assert.equal(app.swal.asked.length, 0, '自分の書いた内容どうしで、どちらを残すかをたずねています');
  assert.equal(app.sheet.days(SHEET, MONDAY)[0].periods[0].content, '音読を聞き合い、感想を書く');
});

test('送っているあいだの「キャンセル」は、先に保存した分を消さず、打ちかけの分だけを捨てる', async () => {
  const app = boot();
  app.save(0, 'homework', '音読');
  app.type(0, 'homework', '音読と計算');
  app.STATE.weekData.days[1].homework = '漢字';
  app.run('cancelEdit()');
  assert.deepEqual([app.onScreen(0, 'homework'), app.onScreen(1, 'homework')], ['音読', '']);
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'homework'), app.inSheet(1, 'homework')], ['音読', '']);
  assert.equal(app.sent().length, 0);
});

test('いくつもの週を続けて直しても、書いた順に1つずつ送る。読めた週から先に見せる', async () => {
  const app = boot();
  app.type(0, 'event', '1週め');
  app.run('navigateWeek(1)');
  app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
  app.save(0, 'event', '2週め');
  assert.deepEqual(app.sent().map(call => call.args[0]), [MONDAY]);
  await app.answer();
  assert.deepEqual(app.sent().map(call => call.args[0]), [NEXT]);
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(0, 'event', NEXT)], ['1週め', '2週め']);
});

// ---------- 送れなかったとき ----------

test('送れなければ、間をあけて送り直す。続けて送れなかったら、帯で知らせる', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.cut();
  assert.equal(app.chip(), '保存できていません');
  assert.equal(app.notice(), null, '1回めの送り直しで済むことが多いので、まださわがない');
  assert.equal(app.sent().length, 0);
  app.clock.advance(3000);
  assert.equal(app.chip(), '保存中...');

  app.cut();
  assert.match(app.notice().text, /まだ保存できていません。自動で送り直すので、保存できるまで、この画面を閉じないでください。（通信がつながりません）$/);
  assert.deepEqual(app.notice().buttons, ['いま送る']);
  app.clock.advance(3000);
  assert.equal(app.sent().length, 0, 'つながらないのに、同じ間で送り続けています');
  app.press('いま送る');
  assert.equal(app.sent().length, 1);
  const isBusy = () => app.doc.getElementById('saveNoticeBtn').getAttribute('aria-disabled');
  assert.deepEqual([...app.notice().buttons, isBusy()], ['いま送る', 'true'], '送るたびに消えると、帯の高さが変わって、下の表が動く');
  app.press('いま送る');
  assert.equal(app.sent().length, 1);
  app.cut();
  assert.equal(isBusy(), 'false');
  app.press('いま送る');

  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.notice(), app.chip()], ['避難訓練', null, '保存しました']);

  // 一度送れたら、数え直す
  app.save(0, 'event', '避難訓練（2校時）');
  app.cut();
  assert.equal(app.notice(), null);
  app.clock.advance(3000);
  assert.equal(app.sent().length, 1);

  // 答えが来ないままなら、1回めでも知らせる。帯は、保存できるまで出したままにする
  app.inflight.length = 0;
  app.clock.advance(19 * 1000);
  assert.equal(app.notice(), null);
  app.clock.advance(2000);
  assert.match(app.notice().text, /まだ保存できていません/);
  app.clock.advance(70 * 1000);
  assert.match(app.notice().text, /（サーバーから返事がありません）$/);
  assert.deepEqual([...app.notice().buttons, isBusy()], ['いま送る', 'false']);
  app.clock.advance(10 * 1000);
  await app.answer();
  assert.equal(app.notice(), null);

  app.save(0, 'event', '避難訓練（3校時）');
  assert.equal(app.notice(), null, 'もう保存できたのに、前の知らせが出ています');
});

test('帯のわけは、短く書く。サーバーの長い文や、英語の原文は出さない', async () => {
  const reason = async result => {
    const app = boot();
    app.save(0, 'event', '避難訓練');
    for (let i = 0; i < 2; i++) {
      if (result instanceof Error) app.sent().at(-1).handlers.fail(app.inflight.splice(0) && result);
      else await app.answer(result);
      app.clock.advance(3000);
    }
    return /閉じないでください。(.*)$/.exec(app.notice().text)[1];
  };
  assert.equal(await reason(new Error('networkerror: 次の原因のため接続できませんでした: HTTP 0')), '（通信がつながりません）');
  assert.equal(await reason(new Error("We're sorry, a server error occurred.")), '（サーバーで問題が起きています）');
  assert.equal(await reason(new Error('サーバー エラーが発生しました。しばらくしてからもう一度お試しください。')),
    '（サーバー エラーが発生しました。しばらくしてからもう一度お試しください。）');

  const app = boot();
  const long = 'Google Sheets API への読み書きが一時的に混み合っています。**1分ほど待ってから、もう一度お試しください。**\n\n元のメッセージ: Quota exceeded for quota metric';
  app.save(0, 'event', '避難訓練');
  await app.answer({ success: false, busy: true, error: long });
  app.clock.advance(3000);
  await app.answer({ success: false, busy: true, error: long });
  assert.match(app.notice().text, /閉じないでください。（サーバーが混み合っています）$/);
  app.press('いま送る');
  await app.answer({ success: false, error: 'シートが見つかりませんでした。もう一度お試しください。\n\n元のメッセージ: Unable to parse range' });
  assert.match(app.notice().text, /週案を保存できませんでした。シートが見つかりませんでした。もう一度お試しください。$/);
});

test('ほかの週を送っているあいだも、帯のボタンを押せば、帯が変わる', async () => {
  const refused = async () => {
    const app = boot();
    app.save(0, 'event', '避難訓練');
    await app.answer({ success: false, error: 'だめでした' });
    app.run('navigateWeek(1)');
    app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
    app.save(0, 'event', '次の週');
    assert.match(app.notice().text, /8\/17\(月\)からの週の週案を保存できませんでした/);
    assert.equal(app.doc.getElementById('saveNoticeBtn').getAttribute('aria-disabled'), 'false', '押せるのに、押せない見た目です');
    return app;
  };
  for (const again of [
    app => app.press('もう一度送る'),
    app => { app.run('navigateWeek(-1)'); app.save(1, 'event', '直した'); }
  ]) {
    const app = await refused();
    again(app);
    assert.equal(app.notice(), null, 'もう送ることになったのに、押す前のままです');
    await app.answer();
    assert.deepEqual(app.sent().map(call => call.args[0]), [MONDAY]);
    await app.answer();
    assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(0, 'event', NEXT)], ['避難訓練', '次の週']);
  }

  // ほかの週を編集しているところなら、打ちかけの文字はそのままにして、断られた週だけを送る
  const app = await refused();
  await app.answer();
  app.type(1, 'event', '打ちかけ');
  app.press('もう一度送る');
  assert.deepEqual([app.STATE.editMode, app.sent().map(call => call.args[0])], [true, [MONDAY]]);
});

test('いくつもの週を書いてほかのタブへ移ったら、「自動保存しました」は、ぜんぶ入ってから1回だけ言う', async () => {
  const app = boot();
  for (const text of ['1週め', '2週め']) {
    app.type(0, 'event', text);
    app.run('navigateWeek(1)');
    const read = app.inflight.filter(call => call.name === 'getWeeklyPlanDataV2').at(-1);
    read.handlers.ok(app.sheet.read(read.args[0]));
  }
  app.type(0, 'event', '3週め');
  app.run(`autoSaveAndThen(function () { STATE.view = 'task'; })`);
  for (const said of [[], [], ['success: 自動保存しました']]) {
    await app.answer();
    assert.deepEqual(app.said(), said);
  }
  assert.equal(app.sent().length, 0);

  // 先生に決めてもらう週が残っていても、ほかの週が入ったことは言う（帯は、残っている週のことを言っている）
  const other = boot();
  other.save(0, 'event', '避難訓練');
  await other.answer({ success: false, error: 'だめでした' });
  other.run('navigateWeek(1)');
  other.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(other.sheet.read(NEXT));
  other.save(0, 'event', '次の週');
  await other.answer();
  assert.deepEqual(other.said(), ['success: 1日分を保存しました']);
  assert.match(other.notice().text, /^8\/17\(月\)からの週の週案を保存できませんでした。だめでした$/);
});

test('知らせは、送る週がぜんぶ入るか、無くなるまで、出しておく', async () => {
  const failTwice = app => { app.cut(); app.clock.advance(3000); app.cut(); };
  // 週が2つ残っていて、1つが保存できた。つながったので、わけは消す。まだ閉じてもらっては困るので、知らせは残す
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.run('navigateWeek(1)');
  app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
  app.save(0, 'event', '次の週');
  failTwice(app);
  assert.match(app.notice().text, /^週案を、まだ保存できていません.*（通信がつながりません）$/);
  app.clock.advance(10 * 1000);
  await app.answer();
  assert.deepEqual([app.sent().length, app.chip(), app.said()], [1, '保存中...', []]);
  assert.match(app.notice().text, /^週案を、まだ保存できていません.*閉じないでください。$/);
  // また送れなくても、1つ入ったあとなので、すぐ（3秒で）送り直す
  app.cut();
  app.clock.advance(3000);
  await app.answer();
  assert.deepEqual([app.sent().length, app.notice(), app.said().length], [0, null, 1]);

  // 続けて送れなかった週を、断られて捨てた。次の保存は、はじめから数え直し、済んだことのわけは書かない
  for (const next of ['1回送れない', '答えがなかなか来ない']) {
    const dropped = boot();
    dropped.save(0, 'event', '避難訓練');
    failTwice(dropped);
    dropped.clock.advance(10 * 1000);
    await dropped.answer({ success: false, error: 'だめでした' });
    dropped.press('書いた内容を捨てる');
    await choose(dropped, 'confirm');
    dropped.inflight.filter(call => call.name === 'getWeeklyPlanDataV2').at(-1).handlers.ok(dropped.sheet.read(MONDAY));
    dropped.save(0, 'event', '遠足');
    assert.deepEqual([dropped.sent().length, dropped.notice()], [1, null]);
    if (next === '1回送れない') {
      dropped.cut();
      assert.equal(dropped.notice(), null);
    } else {
      dropped.clock.advance(20 * 1000);
      assert.match(dropped.notice().text, /閉じないでください。$/);
    }
  }

  // 保存できたあとで、次の保存の答えがなかなか来ない。済んだことのわけは、もう書かない
  const slow = boot();
  slow.save(0, 'event', '避難訓練');
  slow.cut();
  slow.clock.advance(3000);
  await slow.answer();
  slow.save(1, 'event', '遠足');
  slow.clock.advance(20 * 1000);
  assert.match(slow.notice().text, /閉じないでください。$/);
});

test('時数の画面にいるあいだに、いくつもの週を保存したら、すべて済んでから、1回だけ数え直す', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.run('navigateWeek(1)');
  app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
  app.save(0, 'event', '次の週');
  app.run(`__counted = 0; refreshHoursView = function () { __counted++; }; STATE.view = 'hours';`);
  await app.answer();
  app.clock.advance(0);
  assert.equal(app.run('__counted'), 0);
  await app.answer();
  app.clock.advance(0);
  assert.equal(app.run('__counted'), 1);
});

test('帯が出たり消えたりしても、いま打っている欄は、見えていた所から動かない', async () => {
  const app = boot();
  app.doc.body.insertAdjacentHTML('beforeend', '<div class="view"><div id="box"><div id="inner"><input id="field"></div></div></div>');
  const [box, field, bar] = ['box', 'field', 'saveNotice'].map(id => app.doc.getElementById(id));
  const BAR = 60;
  let place = 300;
  const topOf = () => place + (bar.hidden ? 0 : BAR) - box.scrollTop;
  field.getBoundingClientRect = () => ({ top: topOf(), bottom: topOf() + 30 });
  field.scrollIntoView = () => { field.isSeen = true; };
  app.context.innerHeight = 600;
  app.context.getComputedStyle = el => ({ overflowY: el === box ? 'auto' : 'visible' });

  const toggle = () => {
    field.isSeen = false;
    if (bar.hidden) { app.save(0, 'event', `${app.clock.now}`); app.inflight.length = 0; app.clock.advance(21 * 1000); return; }
    app.clock.advance(80 * 1000); // 答えが来ないまま、送り直す
  };
  box.scrollTop = 100;
  field.focus();
  toggle();
  assert.ok(app.notice());
  assert.deepEqual([topOf(), field.isSeen], [200, true]);
  toggle();
  await app.answer();
  assert.equal(app.notice(), null);
  assert.deepEqual([topOf(), box.scrollTop], [200, 100]);

  // 打っている欄が、画面の外にあるときは、動かさない
  place = 2000;
  toggle();
  assert.ok(app.notice());
  assert.deepEqual([box.scrollTop, field.isSeen], [100, false]);
  toggle();
  await app.answer();
  field.blur();
  place = 300;
  toggle();
  assert.deepEqual([box.scrollTop, field.isSeen], [100, false], '打っていないのに、表を動かしています');
});

test('マスを選んであっても、帯のボタンの上で Enter を押したら、編集に入らず、そのボタンを押す', () => {
  const app = boot();
  app.run('onSaveNoticeClick = function () { __pressed++; }; __pressed = 0; STATE.view = "plan";');
  app.doc.getElementById('saveNotice').hidden = false;
  const button = app.doc.getElementById('saveNoticeBtn');
  button.hidden = false;
  button.addEventListener('click', () => app.run(button.getAttribute('onclick')));
  const press = element => {
    app.STATE.selectedCell = { day: 0, row: 0, key: 'event' };
    element.focus();
    element.press('Enter');
    return [app.run('__pressed'), app.STATE.editMode];
  };
  assert.deepEqual(press(button), [1, false]);
  assert.deepEqual(press(app.doc.getElementById('weekGrid')), [1, true]);
});

test('混み合って断られたとき（busy）も、送り直す。何度でも、書いた内容は残る', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  for (let i = 0; i < 8; i++) {
    await app.answer({ success: false, busy: true, error: 'ほかの処理が進行中です' });
    assert.equal(app.onScreen(0, 'event'), '避難訓練');
    app.clock.advance(60 * 1000);
    assert.equal(app.sent().length, 1, `${i + 1}回めのあと、1分たっても送り直していません`);
  }
  await app.answer();
  assert.equal(app.inSheet(0, 'event'), '避難訓練');
});

test('書けていて答えだけが来なかったときは、送り直しで「保存しました」になる（ほかの人が直したことにしない）', async () => {
  for (const lose of [app => app.cut('帰り'), app => {
    app.sheet.call(SAVE, clone(app.sent()[0].args));
    app.inflight.length = 0; // 答えは、もう来ない
    app.clock.advance(60 * 1000);
    assert.equal(app.sent().length, 0, 'サーバーがねばっているかもしれないうちに、送り直しています');
    app.clock.advance(31 * 1000);
  }]) {
    const app = boot();
    app.save(0, 'event', '避難訓練');
    lose(app);
    app.clock.advance(3000);
    await app.answer();
    assert.deepEqual(app.said(), ['success: 保存しました']);
    assert.equal(app.swal.asked.length, 0);
    assert.equal(app.run('hasUnsavedWeeks_()'), false);
  }
});

test('答えが来ないあいだに、書いた所をまた直しても、自分の前の保存とぶつかったことにはしない', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.cut('帰り');
  app.save(0, 'event', '避難訓練（2校時）');
  const first = await app.answer(); // 保存し直すと、シートの版が変わっている
  assert.equal(first.args[2] === app.sheet.revision(SHEET, MONDAY), false);
  await app.answer();
  assert.equal(app.swal.asked.length, 0, '自分の書いた内容どうしで、どちらを残すかをたずねています');
  assert.equal(app.inSheet(0, 'event'), '避難訓練（2校時）');
});

test('同じ週だけが送れなくても、ほかの週の保存は進む', async () => {
  const app = boot();
  app.type(0, 'event', '1週め');
  app.run('navigateWeek(1)');
  app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
  app.save(0, 'event', '2週め');
  app.cut();
  app.clock.advance(3000);
  assert.deepEqual(app.sent().map(call => call.args[0]), [NEXT]);
  await app.answer();
  assert.deepEqual(app.sent().map(call => call.args[0]), [MONDAY]);
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(0, 'event', NEXT)], ['1週め', '2週め']);
});

test('ほかの画面から戻ったとき・つながりが戻ったときは、待たずに送り直す', async () => {
  const wake = app => app.doc.listeners.get('visibilitychange').forEach(fn => fn());
  const online = app => app.windowListeners.get('online').forEach(fn => fn());
  for (const back of [wake, online]) {
    const app = boot();
    app.save(0, 'event', '避難訓練');
    app.cut();
    back(app);
    assert.equal(app.sent().length, 1);
    back(app);
    assert.equal(app.sent().length, 1, '送ったばかりなのに、重ねて送っています');

    // 端末が眠っていたあいだに、答えが失われた
    app.inflight.length = 0;
    app.clock.advance(25 * 1000);
    assert.equal(app.sent().length, 0);
    back(app);
    assert.equal(app.sent().length, 1);
    await app.answer();
    assert.equal(app.inSheet(0, 'event'), '避難訓練');
  }
  // 画面を見ていないあいだは、いつもの間で送る
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.cut();
  app.doc.hidden = true;
  wake(app);
  assert.equal(app.sent().length, 0);
});

test('送り直したあとで、前の答えがおそく届いても、使わない', async () => {
  const lose = {
    '待ちきった': app => app.clock.advance(91 * 1000),
    '端末が眠って、起きた': app => { app.clock.advance(21 * 1000); app.doc.listeners.get('visibilitychange').forEach(fn => fn()); app.inflight.length = 0; }
  };
  for (const [how, wait] of Object.entries(lose)) {
    const app = boot();
    app.save(0, 'event', '避難訓練');
    const [late] = app.sent();
    app.inflight.length = 0;
    wait(app);
    assert.equal(app.run('lostAnswers_'), 1, `${how}: 来ていない答えとして、数えていません`);
    app.clock.advance(91 * 1000);
    app.save(0, 'event', '避難訓練（中止）');
    while (app.sent().length) await app.answer();
    assert.equal(app.inSheet(0, 'event'), '避難訓練（中止）', how);
    late.handlers.ok({ success: true, updatedCount: 1, message: '1日分を保存しました', revision: 'ふるい',
      days: clone(late.args[1]) });
    assert.equal(app.onScreen(0, 'event'), '避難訓練（中止）', how);
    assert.notEqual(app.STATE.weekData.revision, 'ふるい', how);
  }
});

test('サーバーに断られたら、わけを帯で知らせ、「もう一度送る」か「書いた内容を捨てる」を選べる', async () => {
  const refuse = { success: false, error: 'この週は、週案のシートに行がありません。' };
  const app = boot();
  app.save(0, 'event', '避難訓練');
  await app.answer(refuse);
  assert.equal(app.notice().text, '8/17(月)からの週の週案を保存できませんでした。この週は、週案のシートに行がありません。');
  assert.deepEqual(app.notice().buttons, ['もう一度送る', '書いた内容を捨てる']);
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
  app.clock.advance(10 * 60 * 1000);
  assert.equal(app.sent().length, 0, '断られたものを、勝手に送り続けています');

  app.press('もう一度送る');
  assert.equal(app.notice(), null);
  await app.answer(refuse);

  app.press('書いた内容を捨てる');
  assert.match(app.swal.popup.textContent, /8\/17\(月\) 行事避難訓練/, '捨てる内容が、見えません');
  await choose(app, 'cancel');
  app.type(1, 'homework', '打ちかけの宿題');
  app.press('書いた内容を捨てる');
  assert.match(app.swal.popup.textContent, /8\/17\(月\) 行事避難訓練.*8\/18\(火\) 宿題打ちかけの宿題/, '打ちかけの文字も消えることが、分かりません');
  await choose(app, 'cancel');
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
  app.press('書いた内容を捨てる');
  await choose(app, 'confirm');
  assert.deepEqual([app.notice(), app.chip(), app.run('hasUnsavedWeeks_()')], [null, '', false]);
  app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(MONDAY));
  assert.equal(app.onScreen(0, 'event'), '');
});

test('ほかの週を読んでいるあいだに捨てても、その週を読めなかったとき、捨てた内容は出てこない', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  await app.answer({ success: false, error: 'だめでした' });
  app.run('navigateWeek(1)');
  assert.equal(app.STATE.weekLoading, true, '足場の確かめ：もう読めています');
  app.press('書いた内容を捨てる');
  await choose(app, 'confirm');
  const [reading, ...others] = app.inflight.filter(call => call.name === 'getWeeklyPlanDataV2');
  assert.deepEqual([reading.args[0], others.length], [NEXT, 0], '移る先の週だけを読む');
  reading.handlers.fail(new Error('NetworkError'));
  assert.doesNotMatch(app.run('document.getElementById("weekGrid").textContent'), /避難訓練/);
  assert.match(app.run('document.getElementById("weekGrid").textContent'), /週案を読み込めませんでした。もう一度読み込む/);

  app.run('navigateWeek(-1)');
  app.inflight.filter(call => call.name === 'getWeeklyPlanDataV2').at(-1).handlers.ok(app.sheet.read(MONDAY));
  assert.equal(app.onScreen(0, 'event'), '');
});

test('断られた週も、直して保存し直せば送る', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  await app.answer({ success: false, error: 'だめでした' });
  app.save(0, 'event', '避難訓練（体育館）');
  assert.equal(app.notice(), null);
  await app.answer();
  assert.equal(app.inSheet(0, 'event'), '避難訓練（体育館）');
});

test('まだ保存できていない週があるうちに閉じようとしたら、引き止める', async () => {
  const app = boot();
  app.run('hasUnsavedTimetableChanges = hasUnsavedTasks_ = function () { return false; };');
  const closing = () => {
    const event = { preventDefault() { this.isPrevented = true; } };
    app.windowListeners.get('beforeunload').forEach(fn => fn(event));
    return !!event.isPrevented;
  };
  assert.equal(closing(), false);
  app.type(0, 'event', '避難訓練');
  assert.equal(closing(), true, '打ちかけ');
  app.run('saveWeeklyPlan()');
  assert.equal(closing(), true, '送っている途中');
  app.cut();
  assert.equal(closing(), true, '送り直すまでの間');
  app.clock.advance(3000);
  await app.answer();
  assert.equal(closing(), false);
});

// ---------- ほかの画面でも直されていたとき ----------

test('ほかの画面で、ほかのマスが直されていたら、両方を合わせて送り直し、そのことを知らせる', async () => {
  const app = boot();
  app.elsewhere(1, 'items', '絵の具');
  app.elsewhere(2, 'homework', '日記');
  app.save(0, 'event', '避難訓練');
  await app.answer();
  assert.deepEqual([app.onScreen(1, 'items'), app.onScreen(0, 'event')], ['絵の具', '避難訓練'], '画面に、両方が出ていません');
  assert.equal(app.chip(), '保存中...', '合わせた内容を、すぐ送り直す');
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'items'), app.inSheet(2, 'homework')], ['避難訓練', '絵の具', '日記']);
  assert.deepEqual(app.said(), ['success: 1日分を保存しました',
    'info: ほかの画面で直された所（8/18(火) 持ち物、8/19(水) 宿題）は、そのまま残しました。']);
  assert.equal(app.swal.asked.length, 0);
});

test('同じマスに、同じ内容が入っていたら、保存できたことにする', async () => {
  const app = boot();
  app.elsewhere(0, 'event', '避難訓練');
  app.save(0, 'event', '避難訓練');
  await app.answer();
  assert.equal(app.run('hasUnsavedWeeks_()'), false);
  assert.equal(app.sent().length, 0);
  assert.deepEqual(app.said(), ['success: 保存しました']);
});

test('1つのコマは、教科・単元・学習内容をひとまとまりで見る（別々に直された内容を、混ぜない）', async () => {
  const app = boot();
  app.sheet.days(SHEET, MONDAY)[0].periods[2].unit = '詩を楽しもう 1/3';
  app.type(0, 'event', '');
  app.STATE.weekData.days[0].periods[2].subject = '算数';
  app.run('saveWeeklyPlan()');
  await app.answer();
  app.clock.advance(2000);
  assert.equal(app.swal.asked.length, 1, '「算数」に「詩を楽しもう」が、だまって入ります');
  assert.match(app.swal.popup.textContent, /3校時.*算数.*国語/s);
});

test('同じマスが両方で直されていたら、どちらを残すかをたずねる。決めるまで、書いた内容は残る', async () => {
  const start = async () => {
    const app = boot();
    app.elsewhere(0, 'event', '全校朝会<b>');
    app.elsewhere(1, 'items', '絵の具');
    app.type(0, 'event', '避難訓練');
    app.STATE.weekData.days[3].homework = '日記';
    app.run('saveWeeklyPlan()');
    await app.answer();
    app.clock.advance(2000);
    return app;
  };

  // この画面の内容を残す
  let app = await start();
  const [dialog] = app.swal.asked;
  assert.equal(dialog.title, '同じ所が、ほかの画面でも直されていました');
  assert.deepEqual([dialog.confirmButtonText, dialog.denyButtonText, dialog.cancelButtonText],
    ['この画面の内容を残す', 'ほかの画面の内容を残す', 'あとで決める']);
  assert.equal(app.swal.popup.querySelectorAll('h3').length, 1, '両方が残せるマスまで、たずねています');
  assert.match(app.swal.popup.textContent, /8\/17\(月\) 行事この画面の内容避難訓練ほかの画面の内容全校朝会<b>/);
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
  await choose(app, 'confirm');
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'items'), app.inSheet(3, 'homework')], ['避難訓練', '絵の具', '日記']);

  // ほかの画面の内容を残す（ほかのマスに書いた分は、入れる）
  app = await start();
  app.said();
  await choose(app, 'deny');
  assert.equal(app.onScreen(0, 'event'), '全校朝会<b>');
  assert.deepEqual(app.said(), [], 'まだ送っているのに、済んだように言っています');
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'items'), app.inSheet(3, 'homework')], ['全校朝会<b>', '絵の具', '日記']);
  assert.deepEqual([app.run('hasUnsavedWeeks_()'), app.chip()], [false, '保存しました']);

  // 書いた所が、ほかの画面の内容を残すマスだけなら、何も保存していない。「保存しました」とは言わない
  app = boot();
  app.elsewhere(0, 'event', '全校朝会');
  app.save(0, 'event', '避難訓練');
  await app.answer();
  app.clock.advance(2000);
  app.said();
  await choose(app, 'deny');
  assert.deepEqual([app.said(), app.chip(), app.sent().length, app.run('hasUnsavedWeeks_()')],
    [['info: ほかの画面の内容を残しました'], '', 0, false]);
  assert.deepEqual([app.onScreen(0, 'event'), app.inSheet(0, 'event')], ['全校朝会', '全校朝会']);

  // あとで決める → 帯から、また開ける
  app = await start();
  await choose(app, 'cancel');
  assert.equal(app.sent().length, 0);
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
  assert.equal(app.notice().text, '8/17(月)からの週の週案は、同じ所がほかの画面でも直されていたので、まだ保存していません。');
  assert.deepEqual(app.notice().buttons, ['確かめる']);
  app.press('確かめる');
  await choose(app, 'confirm');
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.notice()], ['避難訓練', null]);
});

test('決めているあいだに、また同じ所が直されたら、もう一度たずねる', async () => {
  const app = boot();
  app.elsewhere(0, 'event', '全校朝会');
  app.save(0, 'event', '避難訓練');
  await app.answer();
  app.clock.advance(2000);
  app.elsewhere(0, 'event', '児童集会');
  await choose(app, 'confirm');
  await app.answer();
  app.clock.advance(2000);
  assert.equal(app.inSheet(0, 'event'), '児童集会', '見せていない内容を、上書きしています');
  assert.match(app.swal.popup.textContent, /児童集会/);
  await choose(app, 'confirm');
  await app.answer();
  assert.equal(app.inSheet(0, 'event'), '避難訓練');
});

test('ほかの週を見ている・編集しているあいだは、たずねるダイアログをかぶせず、帯だけを出す', async () => {
  for (const away of [
    app => {
      app.run('navigateWeek(1)');
      app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
    },
    app => app.type(4, 'homework', '打ちかけ'),
    app => { app.STATE.view = 'tasks'; }
  ]) {
    const app = boot();
    app.elsewhere(0, 'event', '全校朝会');
    app.save(0, 'event', '避難訓練');
    away(app);
    await app.answer();
    app.clock.advance(5000);
    assert.equal(app.swal.asked.length, 0);
    assert.deepEqual(app.notice().buttons, ['確かめる']);
    if (app.STATE.editMode) assert.equal(app.onScreen(4, 'homework'), '打ちかけ');
  }
});

test('その週をまた編集しているところで「確かめる」を押したら、打った文字も送ってから、たずねる', async () => {
  const app = boot();
  app.elsewhere(0, 'event', '全校朝会');
  app.save(0, 'event', '避難訓練');
  app.type(1, 'items', '絵の具');
  await app.answer();
  assert.deepEqual([app.notice().buttons, app.swal.asked.length], [['確かめる'], 0]);
  app.press('確かめる');
  await settle();
  assert.equal(app.STATE.editMode, false, '編集モードのまま選ぶと、残さなかった中身が、入力欄に残る');
  await choose(app, 'deny');
  assert.deepEqual([app.onScreen(0, 'event'), app.onScreen(1, 'items')], ['全校朝会', '絵の具']);
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'items'), app.notice()], ['全校朝会', '絵の具', null]);

  // 断られた週も同じ
  const refused = boot();
  refused.save(0, 'event', '避難訓練');
  await refused.answer({ success: false, error: 'だめでした' });
  refused.type(1, 'items', '絵の具');
  refused.press('もう一度送る');
  await refused.answer();
  assert.deepEqual([refused.inSheet(0, 'event'), refused.inSheet(1, 'items')], ['避難訓練', '絵の具']);
});

test('ほかの画面で直され続けているときは、間をあけて送る', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  let tries = 0;
  while (app.sent().length) {
    app.elsewhere(1, 'items', `絵の具${++tries}`);
    await app.answer();
    assert.ok(tries < 10, '止まらずに送り続けています');
  }
  app.clock.advance(3000);
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'items')], ['避難訓練', `絵の具${tries}`]);
});

// ---------- 学級 ----------

test('送る前に学級を切り替えても、書いた学級に入る。帯には、学級の名前を添える', async () => {
  const app = boot();
  app.type(0, 'event', '避難訓練');
  app.run(`onClassSwitcherChange(${JSON.stringify(OTHER_SHEET)})`);
  const change = app.inflight.find(call => call.name === 'switchActiveClassFromWeb');
  assert.ok(change, '保存の答えを待っています');
  change.handlers.ok(clone(app.sheet.call(change.name, clone(change.args))));
  assert.equal(app.STATE.multiClass.activeSheet, OTHER_SHEET);
  assert.equal(app.onScreen(0, 'event'), '', '前の学級の内容が出ています');

  await app.answer({ success: false, error: 'だめでした' });
  assert.match(app.notice().text, /^「4の2」の、8\/17\(月\)からの週の週案を保存できませんでした。/);
  app.press('もう一度送る');
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(0, 'event', MONDAY, OTHER_SHEET)], ['避難訓練', '']);
  assert.equal(app.onScreen(0, 'event'), '');

  // 帯が出ているところで切り替えても、名前を添え直す
  app.save(0, 'event', '遠足');
  await app.answer({ success: false, error: 'だめでした' });
  assert.match(app.notice().text, /^8\/17\(月\)からの週の/);
  for (const [sheet, name] of [[SHEET, /^「5の1」の、8\/17/], [OTHER_SHEET, /^8\/17/]]) {
    app.run(`switchMultiClass(${JSON.stringify(sheet)})`);
    const call = app.inflight.filter(item => item.name === 'switchActiveClassFromWeb').at(-1);
    call.handlers.ok(clone(app.sheet.call(call.name, clone(call.args))));
    assert.match(app.notice().text, name);
  }
});

test('学級の切り替えは、保存が済むのを待っている振り返りなどを、追いこさない', async () => {
  const REFLECTION = 'saveDailyReflection';
  const app = boot([REFLECTION]);
  const names = () => app.inflight.map(call => call.name).filter(name => [SAVE, REFLECTION, 'switchActiveClassFromWeb'].includes(name));
  app.save(0, 'event', '避難訓練');
  app.run(`runAfterSave_().saveDailyReflection('2026/08/17', 'よくできた', '完了', ${JSON.stringify(SHEET)}, []);
    switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
  assert.deepEqual(names(), [SAVE], '追いこすと、サーバーは「学級がちがう」と、振り返りを断る');
  await app.answer();
  app.clock.advance(0);
  assert.deepEqual(names(), [REFLECTION], '続けて送ると、サーバーで、切り替えのほうが先に始まることがある');
  app.clock.advance(2000);
  assert.deepEqual(names(), [REFLECTION, 'switchActiveClassFromWeb']);

  // 送ったあとは、また、保存を待たずに切り替える
  const [change] = app.inflight.splice(0).filter(call => call.name === 'switchActiveClassFromWeb');
  change.handlers.ok(clone(app.sheet.call(change.name, clone(change.args))));
  app.save(0, 'event', '遠足');
  app.run(`switchMultiClass(${JSON.stringify(SHEET)});`);
  assert.deepEqual(names(), [SAVE, 'switchActiveClassFromWeb']);
});

test('学級の切り替えは、保存が済んでから始める処理（単元を終了にする・一括自動入力など）も、追いこさない', async () => {
  const CLOSE = 'closeUnitsAtTaughtHours', CHANGE = 'switchActiveClassFromWeb';
  const press = opts => {
    const app = boot([CLOSE]);
    app.names = () => app.inflight.map(call => call.name).filter(name => [SAVE, CLOSE, CHANGE].includes(name));
    app.save(0, 'event', '避難訓練');
    app.run(`saveAllFirst_('close-units', ${opts}).then(function (ok) {
        if (ok) google.script.run.closeUnitsAtTaughtHours('国語', ['ごんぎつね'], ${JSON.stringify(SHEET)});
      });
      switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
    return app;
  };
  for (const opts of ['undefined', '{ closesWeek: true }']) {
    const app = press(opts);
    await app.clock.flow();
    assert.deepEqual(app.names(), [SAVE], '追いこすと、切り替わったあとの学級の週案から、時数を数えてしまう');
    await app.answer();
    await app.clock.flow();
    assert.deepEqual(app.names(), [CLOSE], opts);
    await app.clock.flow(2000);
    assert.deepEqual(app.names(), [CLOSE, CHANGE], opts);
  }

  // ダイアログが閉じるのを待っている処理は、学級の切り替えを頼まれたら、もう待たずに始める
  const asked = press('{ closesWeek: true }');
  asked.run('Swal.fire({ title: "キーボードショートカット" });');
  await asked.answer();
  await asked.clock.flow();
  assert.deepEqual(asked.names(), [CLOSE], 'ダイアログを閉じるまで、学級も切り替わりません');
  await asked.clock.flow(2000);
  assert.deepEqual(asked.names(), [CLOSE, CHANGE]);

  // 前の処理が始まるのを待っている処理も、そのあいだに頼んだ振り返りも、送ってから
  const SHIFT = 'shiftSubjectLessons', REFLECTION = 'saveDailyReflection';
  for (const isTyping of [false, true]) {
    const app = boot([CLOSE, SHIFT, REFLECTION]);
    app.names = () => app.inflight.map(call => call.name).filter(name => [SHIFT, CLOSE, REFLECTION, CHANGE].includes(name));
    app.save(0, 'event', '避難訓練');
    app.run(`saveAllFirst_('shift-lessons').then(function () { google.script.run.shiftSubjectLessons('国語'); });
      saveAllFirst_('close-units').then(function () { google.script.run.closeUnitsAtTaughtHours('国語', ['ごんぎつね']); });`);
    await app.answer();
    await app.clock.flow(1000);
    if (isTyping) {
      app.save(1, 'event', '遠足');
      app.run(`runAfterSave_().saveDailyReflection('2026/08/17', 'よくできた', '完了', ${JSON.stringify(SHEET)}, []);`);
    }
    app.run(`switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
    await app.clock.flow(2999);
    assert.deepEqual(app.names(), [SHIFT, CLOSE]);
    if (isTyping) {
      await app.clock.flow(5000);
      assert.deepEqual(app.names(), [SHIFT, CLOSE], '振り返りが、「学級がちがう」と断られます');
      await app.answer();
      await app.clock.flow(1999);
      assert.deepEqual(app.names(), [SHIFT, CLOSE, REFLECTION]);
    }
    await app.clock.flow(1);
    assert.equal(app.names().at(-1), CHANGE);
  }

  // 保存できなければ、処理は始めない。学級は切り替える（書いた内容は、書いた学級へ送り直す）
  const cut = press('undefined');
  cut.cut();
  await cut.clock.flow(2000);
  assert.deepEqual(cut.names(), [CHANGE]);

  // 週が2つ残っていれば、両方とも送れてから
  const two = boot([CLOSE]);
  two.names = () => two.inflight.map(call => call.name).filter(name => [SAVE, CLOSE, CHANGE].includes(name));
  two.save(0, 'event', '避難訓練');
  two.run('navigateWeek(1)');
  two.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(two.sheet.read(NEXT));
  two.save(0, 'event', '次の週');
  two.run(`saveAllFirst_('close-units').then(function () { google.script.run.closeUnitsAtTaughtHours('国語', ['ごんぎつね']); });
    switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
  for (const waiting of [[SAVE], [CLOSE, CHANGE]]) {
    await two.answer();
    await two.clock.flow(2000);
    assert.deepEqual(two.names(), waiting);
  }
});

test('学級の切り替えの答えを待つかぎりは、頼んだところから数える。まだ保存できていない週案があれば、アプリを開き直す前に、保存を待ってもらう', async () => {
  const REFLECTION = 'saveDailyReflection';
  const GAVE_UP = '終わったかどうかを確かめられませんでした。';
  const errors = app => app.said().filter(text => /^error/.test(text));
  const app = boot([REFLECTION, 'getOutsideChangesFromWeb']);
  app.save(0, 'event', '避難訓練');
  app.run(`runAfterSave_().saveDailyReflection('2026/08/17', 'よくできた', '完了', ${JSON.stringify(SHEET)}, []);
    switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
  app.clock.advance(80 * 1000);
  await app.answer();
  app.clock.advance(110 * 1000);
  assert.deepEqual(errors(app), [], '保存を待っていた時間まで、切り替えにかかった時間に数えています');
  app.clock.advance(12 * 1000);
  assert.deepEqual(errors(app), [`error: ${GAVE_UP}アプリを開き直してください。`]);
  assert.equal(app.STATE.weekLoading, false, '画面が、読み込み中のままです');

  app.run(`switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
  const change = app.inflight.filter(call => call.name === 'switchActiveClassFromWeb').at(-1);
  change.handlers.ok(clone(app.sheet.call(change.name, clone(change.args))));
  app.clock.advance(300 * 1000);
  assert.deepEqual([errors(app), app.STATE.multiClass.activeSheet], [[], OTHER_SHEET], '切り替わったのに、あとから「確かめられませんでした」と言っています');

  const cut = boot(); // 保存も切り替えも、答えが来ない
  cut.save(0, 'event', '避難訓練');
  cut.run(`switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
  cut.clock.advance(120 * 1000);
  assert.deepEqual(errors(cut), [`error: ${GAVE_UP}まだ保存できていない週案があります。保存できてから、アプリを開き直してください。`]);
});

test('ほかの画面で数えるときに足すのは、いまの学級の、出ていない週の分だけ', async () => {
  const app = boot();
  const added = () => app.run('otherUnsavedDays_().map(function (day) { return day.date + day.event; }).slice(0, 1).join()');
  const move = (weeks, monday) => {
    app.run(`navigateWeek(${weeks})`);
    const call = app.inflight.filter(item => item.name === 'getWeeklyPlanDataV2').at(-1);
    if (call && call.args[0] === monday) call.handlers.ok(app.sheet.read(monday));
  };
  app.save(0, 'event', '避難訓練');
  app.cut();
  assert.equal(added(), '', '出ている週は、画面から数える');
  move(1, NEXT);
  assert.equal(added(), `${MONDAY}避難訓練`);
  app.run(`switchMultiClass(${JSON.stringify(OTHER_SHEET)})`);
  const change = app.inflight.filter(item => item.name === 'switchActiveClassFromWeb').at(-1);
  change.handlers.ok(clone(app.sheet.call(change.name, clone(change.args))));
  assert.equal(added(), '', 'ほかの学級で書いた分まで数えています');
});

test('学級を切り替えてすぐに戻しても、待つあいだに保存した週が、書く前の中身に戻らない', async () => {
  const app = boot();
  const switchTo = sheet => {
    app.run(`switchMultiClass(${JSON.stringify(sheet)})`);
    const call = app.inflight.filter(item => item.name === 'switchActiveClassFromWeb').at(-1);
    const read = clone(app.sheet.call(call.name, clone(call.args)));
    return () => call.handlers.ok(read);
  };
  app.save(0, 'event', '避難訓練');
  const away = switchTo(OTHER_SHEET);
  const back = switchTo(SHEET); // サーバーは、保存を入れる前に読んだ
  await app.answer();
  away();
  back();
  assert.deepEqual([app.STATE.multiClass.activeSheet, app.onScreen(0, 'event')], [SHEET, '避難訓練']);
  assert.equal(app.onScreen(1, 'event'), app.inSheet(1, 'event'));
});

// ---------- 週案を使う、ほかの処理 ----------

test('週案を読む処理は、保存が済んでから頼む', async () => {
  const app = boot();
  const ask = () => app.run(`runAfterSave_().withSuccessHandler(function (r) { __got = r; }).withFailureHandler(function () {}).getHoursViewFromWeb('2026')`);
  const asked = () => app.inflight.filter(call => call.name === 'getHoursViewFromWeb');
  ask();
  assert.equal(asked().length, 1, '保存を送っていないのに、待たせています');
  asked()[0].handlers.ok('届いた');
  assert.equal(app.run('__got'), '届いた');
  app.inflight.length = 0;

  app.save(0, 'event', '避難訓練');
  ask();
  assert.equal(asked().length, 0, '書いた内容が入っていない答えになります');
  app.cut(); // 送れないあいだは、読むだけの処理は止めない
  app.clock.advance(0);
  assert.equal(asked().length, 1);
  assert.deepEqual([...asked()[0].args], ['2026']);

  // 待っている処理が続けて2つあり、1つめが次の保存を始めたら、2つめは、それも待つ
  app.save(0, 'event', '1回め');
  app.run(`__called = [];
    whenSaveIdle(function () { __called.push('1つめ'); toggleEditMode(); STATE.weekData.days[1].event = '2回め'; saveWeeklyPlan(); });
    whenSaveIdle(function () { __called.push('2つめ'); });`);
  await app.answer();
  app.clock.advance(0);
  assert.deepEqual([...app.run('__called')], ['1つめ']);
  await app.answer();
  app.clock.advance(0);
  assert.deepEqual([...app.run('__called')], ['1つめ', '2つめ']);
});

test('送り直すのを待っているところへ、週案を読む処理を頼まれたら、いま送ってから読む', async () => {
  const app = boot();
  const asked = () => app.inflight.filter(call => call.name === 'getHoursViewFromWeb').length;
  const ask = () => app.run(`runAfterSave_().getHoursViewFromWeb('2026')`);
  app.save(0, 'event', '避難訓練');
  app.cut();
  app.clock.advance(1500);
  ask();
  assert.deepEqual([app.sent().length, asked()], [1, 0], '書いた内容の入っていない答えになる');
  await app.answer();
  app.clock.advance(0);
  assert.deepEqual([asked(), app.inSheet(0, 'event')], [1, '避難訓練']);

  // また送れなければ、そのまま読む。続けて頼まれても、送ってみるのは1回だけ
  app.inflight.length = 0;
  app.save(0, 'event', '避難訓練（2校時）');
  app.cut();
  app.clock.advance(1500);
  ask();
  ask();
  app.cut();
  app.clock.advance(0);
  ask();
  assert.deepEqual([app.sent().length, asked()], [0, 3]);
});

test('急がない読み込みは、書いた内容を送り終わるまで始めない。先生が決めるまで送れない週は、待たない', async () => {
  const app = boot();
  const start = () => app.run('__done = []; p2WhenCalm_(function () { __done.push(1); });');
  const done = () => app.run('__done.length');
  app.save(0, 'event', '避難訓練');
  start();
  app.clock.advance(0);
  app.cut();
  app.clock.advance(2000);
  assert.equal(done(), 0);
  app.clock.advance(1000);
  app.cut();
  app.clock.advance(10 * 1000);
  assert.equal(done(), 0);
  await app.answer();
  app.clock.advance(1000);
  assert.equal(done(), 1);

  app.save(0, 'event', '避難訓練（2校時）');
  await app.answer({ success: false, error: 'だめでした' });
  start();
  app.clock.advance(1000);
  assert.equal(done(), 1);
});

test('単元自動入力は、ほかの週に書いた内容がシートに入ってから計算する。入れられなければ、始めない', async () => {
  const FILL = 'calculateAutoFillForWebApp';
  const press = async () => {
    const app = boot([FILL]);
    app.doc.body.insertAdjacentHTML('beforeend', '<button id="autoFillBtn">単元自動入力</button>');
    app.button = () => app.doc.getElementById('autoFillBtn');
    app.save(0, 'event', '避難訓練');
    app.cut();
    app.run('navigateWeek(1)');
    app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
    app.type(0, 'event', '打ちかけ');
    app.clock.advance(1500);
    app.run('runAutoFillRequest({});');
    await settle();
    app.fills = () => app.inflight.filter(call => call.name === FILL);
    assert.deepEqual([app.sent().length, app.fills().length], [1, 0], '前の週に入れた時間目を、もう一度入れてしまう');
    assert.equal(app.button().disabled, true);
    return app;
  };
  const wait = async app => { app.clock.advance(0); await settle(); };

  const app = await press();
  app.STATE.weekData.days[1].event = '待つあいだに打った';
  await app.answer();
  await wait(app);
  const [monday, days] = app.fills()[0].args;
  assert.deepEqual([monday, days[0].event, days[1].event], [NEXT, '打ちかけ', '待つあいだに打った']);

  const cut = await press();
  cut.cut();
  await wait(cut);
  assert.equal(cut.fills().length, 0);
  assert.match(cut.said().at(-1), /まだ保存できていない週案があるため、始められませんでした/);
  assert.deepEqual([cut.STATE.editMode, cut.onScreen(0, 'event'), cut.button().disabled], [true, '打ちかけ', false]);

  const left = await press();
  left.run('cancelEdit()'); // 待つあいだに、編集をやめた
  await left.answer();
  await wait(left);
  assert.equal(left.fills().length, 0);
  assert.match(left.said().at(-1), /編集を終えたか、別の週へ移ったため/);
});

test('まとめて書きかえる処理の前には、打ちかけの文字も、送れていない分も、すべて入れておく', async () => {
  const app = boot();
  const start = () => app.run(`__ready = null; saveAllFirst_('batch-autofill').then(function (ok) { __ready = ok; });`);
  start();
  await settle();
  assert.equal(app.run('__ready'), true, '書いたものが無ければ、すぐ始める');

  app.save(0, 'event', '避難訓練');
  app.type(1, 'event', '打ちかけ');
  start();
  await settle();
  assert.equal(app.run('__ready'), null);
  assert.match(app.said().at(-1), /書いた内容を、先に保存しています/);
  await app.answer();
  app.clock.advance(0);
  await settle();
  assert.equal(app.run('__ready'), null, '打ちかけの分が入る前に、始めています');
  await app.answer();
  app.clock.advance(0);
  await settle();
  assert.equal(app.run('__ready'), true);
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'event')], ['避難訓練', '打ちかけ']);
});

test('まとめて書きかえる処理の前の保存を待つあいだに打ちはじめた文字は、打ちかけのまま残す。出ている週を画面から消すときだけ、先に入れる', async () => {
  const press = async opts => {
    const app = boot();
    app.save(0, 'event', '避難訓練');
    app.run(`__ready = null; saveAllFirst_('batch-autofill', ${opts}).then(function (ok) { __ready = ok; });`);
    app.type(1, 'event', '待つあいだに打った');
    await app.answer();
    app.clock.advance(0);
    await settle();
    return app;
  };
  const stays = await press('undefined');
  assert.deepEqual([stays.run('__ready'), stays.STATE.editMode, stays.onScreen(1, 'event'), stays.sent().length],
    [true, true, '待つあいだに打った', 0]);

  const closes = await press('{ closesWeek: true }');
  for (const more of ['もう一度打った', null]) {
    assert.deepEqual([closes.run('__ready'), closes.STATE.editMode], [null, false], '打った分が入る前に、始めています');
    if (more) closes.type(2, 'event', more);
    await closes.answer();
    closes.clock.advance(0);
    await settle();
  }
  assert.deepEqual([closes.run('__ready'), closes.inSheet(1, 'event'), closes.inSheet(2, 'event')], [true, '待つあいだに打った', 'もう一度打った']);
});

test('出ている週を画面から消す処理は、待つあいだに開いたダイアログが閉じるまで始めない。そこで入れた文字も、先に保存する', async () => {
  const press = opts => {
    const app = boot();
    app.save(0, 'event', '避難訓練');
    app.run(`__ready = null; saveAllFirst_('batch-autofill', ${opts}).then(function (ok) { __ready = ok; });`);
    app.next = async () => { app.clock.advance(0); await settle(); };
    return app;
  };
  const app = press('{ closesWeek: true }');
  app.type(1, 'event', '');
  app.run('Swal.fire({ title: "リンクを挿入" });');
  await app.answer();
  await app.next();
  app.clock.advance(5000);
  await settle();
  assert.equal(app.run('__ready'), null, 'ダイアログに書いている途中の文が、消えます');
  app.STATE.weekData.days[1].event = 'ダイアログから入れたリンク';
  app.swal.confirm();
  app.clock.advance(1000);
  await settle();
  assert.deepEqual([app.run('__ready'), app.STATE.editMode, app.sent().length], [null, false, 1]);
  await app.answer();
  await app.next();
  assert.deepEqual([app.run('__ready'), app.inSheet(1, 'event')], [true, 'ダイアログから入れたリンク']);

  // ボタンを押して閉じているところのダイアログは、待たない（確かめに答えてから、1秒おくれて始まってしまう）
  const closing = press('{ closesWeek: true }');
  closing.run('Swal.fire({ title: "始めますか？" });');
  closing.swal.confirm();
  await closing.answer();
  await closing.next();
  assert.deepEqual([closing.swal.isVisible(), closing.run('__ready')], [true, true]);

  // 出ている週をそのままにする処理は、ダイアログを待たない
  const stays = press('undefined');
  stays.run('Swal.fire({ title: "リンクを挿入" });');
  await stays.answer();
  await stays.next();
  assert.equal(stays.run('__ready'), true);
});

test('まとめて書きかえる処理は、頼まれた順に、間をあけて始める。ダイアログが閉じるのを待っている処理も、あとから頼まれた処理に追いこさせない', async () => {
  const CLOSES = '{ closesWeek: true }';
  const press = (...asked) => {
    const app = boot();
    const started = [];
    app.context.__start = name => started.push([name, app.clock.now]);
    app.ask = (name, opts) => app.run(`saveAllFirst_('events', ${opts}).then(function (ok) { if (ok) __start('${name}'); });`);
    /** 始まった処理と、はじめの処理から何ミリ秒あとだったか。 */
    app.starts = () => started.map(([name, at]) => `${name} ${at - started[0][1]}`).join(' → ');
    app.save(0, 'event', '避難訓練');
    asked.forEach(args => app.ask(...args));
    return app;
  };

  // 同じ保存を待っていた処理。同じときに送ると、サーバーで、あとのほうが先に始まることがある
  const app = press(['転記', CLOSES], ['一括自動入力'], ['投稿']);
  await app.answer();
  await app.clock.flow();
  assert.equal(app.starts(), '転記 0');
  await app.clock.flow(4000);
  assert.equal(app.starts(), '転記 0 → 一括自動入力 2000 → 投稿 4000');
  app.ask('単元を終了にする');
  await app.clock.flow();
  assert.match(app.starts(), / → 単元を終了にする 4000$/, '待っている処理が無いのに、待たせています');

  // 確かめのダイアログが閉じるのを待っていた転記と、そのダイアログで決めた一括自動入力
  const asked = press(['転記', CLOSES]);
  asked.run('Swal.fire({ title: "翌週以降を一括自動入力" });');
  await asked.answer();
  await asked.clock.flow(5000);
  assert.equal(asked.starts(), '');
  asked.swal.confirm();
  asked.ask('一括自動入力');
  await asked.clock.flow(5000);
  assert.equal(asked.starts(), '転記 0 → 一括自動入力 2000', '転記する前の週の、続きを入れてしまいます');

  // ダイアログを出したまま頼む処理とは、待ち合って止まらない
  const inside = press(['転記', CLOSES]);
  inside.run('Swal.fire({ title: "復元内容を比較中..." });');
  inside.ask('復元');
  await inside.answer();
  await inside.clock.flow(2000);
  assert.deepEqual([inside.starts(), inside.swal.isVisible()], ['転記 0 → 復元 2000', true]);

  // 始められなかった処理があっても、前の処理は、閉じるのを待ったまま
  const wrong = press(['転記', CLOSES]);
  wrong.type(1, 'event', '');
  wrong.STATE.weekData.days[1].periods[0].subject = '国語 算数';
  wrong.ask('一括自動入力');
  wrong.run('cancelEdit(); Swal.fire({ title: "リンクを挿入" });');
  await wrong.answer();
  await wrong.clock.flow(5000);
  assert.equal(wrong.starts(), '', 'ダイアログに書いている途中の文が、消えます');
  wrong.swal.close();
  await wrong.clock.flow(1000);
  assert.equal(wrong.starts(), '転記 0');
});

test('Classroom への投稿は、書いた予定をすべて保存してから頼む。保存できなければ、書く前の予定で投稿しない', async () => {
  const POST = 'postScheduleToClassroomFromWeb';
  const press = async () => {
    const app = boot([POST]);
    app.doc.documentElement = app.doc.createElement('html'); // このファイルは、読み込むとすぐに表示テーマを当てる
    app.run(scriptBody('App_Js_13_SystemTools.html'));
    app.type(0, 'event', '避難訓練');
    app.run('postScheduleToClassroomWeb(null);');
    await choose(app, 'confirm');
    app.posts = () => app.inflight.filter(call => call.name === POST).length;
    return app;
  };
  const app = await press();
  assert.deepEqual([app.sent().length, app.posts()], [1, 0]);
  await app.answer();
  app.clock.advance(0);
  await settle();
  assert.deepEqual([app.inSheet(0, 'event'), app.posts()], ['避難訓練', 1]);

  const typing = await press();
  typing.type(1, 'items', 'たいそうふ'); // 待つあいだに、週案へ戻って打ちはじめた
  await typing.answer();
  typing.clock.advance(0);
  await settle();
  assert.deepEqual([typing.posts(), typing.STATE.editMode, typing.onScreen(1, 'items'), typing.inSheet(1, 'items')],
    [1, true, 'たいそうふ', ''], '打っている途中の言葉を、保存して投稿しています');

  const cut = await press();
  cut.cut();
  cut.clock.advance(0);
  await settle();
  assert.equal(cut.posts(), 0);
  assert.match(cut.said().join('／'), /まだ保存できていない週案があるため、始められませんでした/);
});

test('バックアップと復元ポイントは、書いた内容を送ってから作る。送れなければ、入っていないと知らせる', async () => {
  for (const [name, start, what] of [
    ['createFullBackupFromWeb', 'p3CreateBackupUI(null)', 'バックアップ'],
    ['createWeekRestorePointFromWeb', 'p3CreateWeekRestorePointUI(null)', '復元ポイント']]) {
    const press = async () => {
      const app = boot([name]);
      app.run(scriptBody('App_Js_15_DataProtection_Core.html') + 'p3LoadProtectionStatus = function () {};');
      app.save(0, 'event', '避難訓練');
      app.cut();
      app.run(start);
      await settle();
      app.made = async () => {
        app.clock.advance(0);
        await settle();
        const [call] = app.inflight.filter(item => item.name === name);
        app.clock.advance(5000); // 作っているあいだに、送り直しが済むことがある
        if (app.sent().length) await app.answer();
        app.said();
        call.handlers.ok({ success: true, message: '作りました' });
        await settle();
        return app.said();
      };
      assert.deepEqual([app.sent().length, app.inflight.filter(item => item.name === name).length], [1, 0], name);
      return app;
    };
    const app = await press();
    await app.answer();
    assert.deepEqual(await app.made(), ['success: 作りました']);
    const cut = await press();
    cut.cut();
    assert.deepEqual(await cut.made(), ['success: 作りました',
      `warning: まだ保存できていない週案があります。その分は、${what}に入っていません。`]);
  }
});

test('復元ポイントは、保存を待つあいだにほかの週や学級へ移っても、押したときに出ていた週と学級で作る', async () => {
  const POINT = 'createWeekRestorePointFromWeb';
  const app = boot([POINT]);
  app.run(scriptBody('App_Js_15_DataProtection_Core.html') + 'p3LoadProtectionStatus = function () {};');
  app.save(0, 'event', '避難訓練');
  app.run(`p3CreateWeekRestorePointUI(null); navigateWeek(1); switchMultiClass(${JSON.stringify(OTHER_SHEET)});`);
  assert.equal(app.STATE.mondayStr, NEXT);
  await app.answer();
  app.clock.advance(0);
  await settle();
  const [point] = app.inflight.filter(call => call.name === POINT);
  assert.deepEqual([...point.args], [MONDAY, '手動: 設定画面から作成', SHEET]);
  assert.equal(app.inflight.filter(call => call.name === 'switchActiveClassFromWeb').length, 0, '先に切り替えると、「学級がちがう」と断られます');
});

test('復元ポイントとくらべる前に、書いた内容を送る。送れなければ、くらべずに知らせる', async () => {
  const press = async () => {
    const app = boot(['previewWeekSnapshotFromWeb']);
    app.run(scriptBody('App_Js_15_DataProtection_Core.html'));
    app.save(0, 'event', '避難訓練');
    app.run('p3RestoreWeekUI("snap_1")');
    app.previews = async () => {
      app.clock.advance(0);
      await settle();
      return app.inflight.filter(call => call.name === 'previewWeekSnapshotFromWeb').length;
    };
    assert.equal(await app.previews(), 0, '復元で消える内容が、一覧に出ません');
    return app;
  };
  const app = await press();
  await app.answer();
  assert.equal(await app.previews(), 1);

  const cut = await press();
  cut.cut();
  assert.equal(await cut.previews(), 0);
  const { title, text } = cut.swal.asked.at(-1);
  assert.deepEqual([title, text], ['まだ復元できません', 'まだ保存できていない週案があります。保存できてから、もう一度お試しください。']);
});

test('PDF から読んだ行事は、保存を待つあいだに別の PDF を開いても、押したときの学級へ入れる', async () => {
  const app = boot(['applyExtractedEventsFromWeb']);
  const button = app.doc.createElement('button');
  button.setAttribute('id', 'pdfPreviewApplyBtn');
  app.doc.body.appendChild(button);
  app.run(scriptBody('App_Js_07_PdfImport.html'));
  app.save(0, 'event', '避難訓練');
  app.run(`PDF_PREVIEW.type = 'event';
    PDF_PREVIEW.sheetName = ${JSON.stringify(SHEET)};
    PDF_PREVIEW.groups = [{ items: [{ checked: true, date: '2026-08-18', content: '始業式', type: 'event' }] }];
    applyPdfPreview();
    PDF_PREVIEW.sheetName = ${JSON.stringify(OTHER_SHEET)};`);
  await app.answer();
  await app.clock.flow();
  const [apply] = app.inflight.filter(call => call.name === 'applyExtractedEventsFromWeb');
  assert.deepEqual([apply.args[0][0].content, apply.args[1]], ['始業式', SHEET]);
});

test('時数の再配分は、保存を待つあいだに開いたダイアログが閉じてから始める（置きかえると、書いている途中の文が消える）', async () => {
  const app = boot();
  app.run(scriptBody('App_Js_17_UnitMasterAI.html'));
  app.run('__applied = ""; applyReallocationSequentially = function (subject) { __applied = subject; };');
  app.save(0, 'event', '避難訓練');
  app.run(`showReallocationPreview({
    subject: '国語', simulation: { standard: 245, done: 100, projected: 246, diff: 1 }, currentRemaining: 20, targetRemaining: 19,
    allocation: [{ unitName: 'ごんぎつね', currentTotal: 8, proposedTotal: 7, delta: -1 }]
  });`);
  app.swal.confirm();
  await app.clock.flow(1000);
  assert.deepEqual([app.run('__applied'), app.swal.isVisible()], ['', false]);
  app.run('Swal.fire({ title: "リンクを挿入" });');
  await app.answer();
  await app.clock.flow(5000);
  assert.deepEqual([app.run('__applied'), app.swal.isVisible()], ['', true]);
  app.swal.confirm();
  await app.clock.flow(1000);
  assert.equal(app.run('__applied'), '国語');
});

test('検索に、まだ保存できていない週案が入っていなければ、そう知らせる', async () => {
  const search = async lose => {
    const app = boot(['searchWeeklyPlans']);
    app.run('openPlanSearch()');
    app.doc.getElementById('planSearchInput').value = '避難訓練';
    app.save(0, 'event', '避難訓練');
    app.run('runPlanSearch()');
    await lose(app);
    app.clock.advance(0);
    app.inflight.filter(call => call.name === 'searchWeeklyPlans').at(-1).handlers.ok({ success: true, keyword: '避難訓練', results: [] });
    return app.doc.getElementById('planSearchStatus').textContent;
  };
  assert.equal(await search(app => app.answer()), '「避難訓練」に一致する内容は見つかりませんでした。');
  assert.match(await search(app => app.cut()), /まだ保存できていない週案は、検索に入っていません。$/);
});

test('保存できないまま、週案をまとめて書きかえない', async () => {
  const start = app => app.run(`__ready = null; saveAllFirst_('batch-autofill').then(function (ok) { __ready = ok; });`);

  let app = boot();
  app.type(0, 'event', '避難訓練');
  app.STATE.weekData.days[1].periods[0].subject = '国語 算数';
  start(app);
  await settle();
  assert.equal(app.run('__ready'), false);
  assert.match(app.said()[0], /教科名の入力に誤り/);

  app = boot();
  app.type(0, 'event', '避難訓練');
  start(app);
  app.cut();
  app.clock.advance(0);
  await settle();
  assert.equal(app.run('__ready'), false);
  assert.match(app.said().at(-1), /^error: まだ保存できていない週案があるため、始められませんでした/);
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
});

// ---------- 裏の読み込みとの重なり ----------

test('保存の前に頼んだ読み込みが、保存のあとで届いても、書く前の中身に戻らない', async () => {
  const app = boot();
  app.run(`__read = ++STATE.performance.readSeq;`); // 裏の読み込みを頼んだところ
  const before = app.sheet.read(MONDAY);
  app.save(0, 'event', '避難訓練');
  await app.answer();
  app.run(`p2CacheWeek(${JSON.stringify(before)}, __read); navigateWeek(1); navigateWeek(-1);`);
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
});

test('編集しているあいだに、ほかの端末の直しが裏で届いていたら、それに書き足して送る（ぶつかって送り直さない）', async () => {
  const app = boot();
  app.type(0, 'event', '避難訓練');
  app.elsewhere(1, 'items', '習字道具');
  app.run(`p2ApplyWeekData(${JSON.stringify(app.sheet.read(MONDAY))}, { read: ++STATE.performance.readSeq })`);
  app.run('saveWeeklyPlan()');
  assert.deepEqual([app.onScreen(0, 'event'), app.onScreen(1, 'items')], ['避難訓練', '習字道具']);
  await app.answer();
  assert.deepEqual([app.sent().length, app.said()], [0, ['success: 1日分を保存しました']]);
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'items')], ['避難訓練', '習字道具']);
});

test('つながらないあいだも、保存待ちの週へ戻れば、書いた内容をすぐに出す', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.cut();
  app.run('navigateWeek(1)');
  app.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers.ok(app.sheet.read(NEXT));
  app.run('lostInRow_ = P2_LOST_MAX;');
  app.clock.advance(6 * 60 * 1000);
  app.run('navigateWeek(-1)');
  assert.deepEqual([app.STATE.weekLoading, app.onScreen(0, 'event')], [false, '避難訓練']);
});

test('保存待ちの週は、裏の読み込みで届いた中身で上書きしない', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.run(`p2CacheWeek(${JSON.stringify(app.sheet.read(MONDAY))}, ++STATE.performance.readSeq)`); // 保存の前の中身が届いた
  assert.equal(app.run(`p2GetCachedWeek('${MONDAY}')`).days[0].event, '避難訓練');
  app.run('doLoadWeeklyPlan()');
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
  assert.deepEqual([...app.run(`p2WeeksToRead_('${MONDAY}', 0)`)].includes(MONDAY), false, '保存待ちの週を、読みに行っています');
  await app.answer();
  app.clock.advance(1000);
  assert.deepEqual([...app.run(`p2WeeksToRead_('${MONDAY}', 0)`)].includes(MONDAY), true);
});

test('打っているあいだに、週の控えを捨てていたら（一括転記など）、保存のあとで、その週を読み直す', async () => {
  for (const isForgotten of [true, false]) {
    const app = boot();
    app.type(0, 'event', '避難訓練');
    if (isForgotten) app.run('p2InvalidateWeekCache(true)');
    app.run('saveWeeklyPlan()');
    await app.answer();
    assert.equal(app.run(`p2WeeksToRead_('${MONDAY}', 60 * 1000).indexOf('${MONDAY}') >= 0`), isForgotten);
    assert.equal(app.onScreen(0, 'event'), '避難訓練');
  }
});

test('保存する学級は、学級の欄ではなく、出ている週案のもの', () => {
  const app = boot();
  app.type(0, 'event', '避難訓練');
  app.STATE.multiClass.activeSheet = OTHER_SHEET;
  app.run('saveWeeklyPlan()');
  assert.equal(app.sent()[0].args[4], SHEET);
});

test('まとめて書きかえたあと（週の控えを捨てたとき）も、保存待ちの内容は残る', async () => {
  const app = boot();
  app.save(0, 'event', '避難訓練');
  app.elsewhere(1, 'items', '絵の具'); // 一括転記などで、シートが書きかわった
  app.run('p2InvalidateWeekCache(true)');
  assert.equal(app.onScreen(0, 'event'), '避難訓練');
  await app.answer();
  await app.answer();
  assert.deepEqual([app.inSheet(0, 'event'), app.inSheet(1, 'items')], ['避難訓練', '絵の具']);
});
