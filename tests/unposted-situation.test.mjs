// 「今日の様子をつけて投稿」に打った文は、投稿できるまで残す（App_Js_13_SystemTools.html の unpostedSituations_）。
//
// 投稿に失敗するとダイアログは閉じていて、打った文は消えていた。もう一度押すと、AIの新しい下書きが
// 出るだけだった。投稿は取り消せないので、届いたかもしれないときは、先に確かめるように伝える。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

const POST = 'postScheduleToClassroomFromWeb';
const DRAFT = 'proposeTodaySituationFromWeb';
const TYPED = '運動会の練習をがんばりました。<b>';
const NOT_POSTED = { success: false, posted: false, message: 'クラス「<3年1組>」見つからず。' };
const POSTED = { success: true, posted: true, message: '投稿しました。' };
const settle = async () => { for (let i = 0; i < 12; i++) await null; };

function boot() {
  const doc = createDocument('');
  doc.documentElement = doc.createElement('html');
  const app = bootClient({
    document: doc, extraFiles: ['App_Js_19_OutsideChanges.html'], serverMethods: [POST, DRAFT, 'getOutsideChangesFromWeb']
  });
  app.run(scriptBody('App_Js_13_SystemTools.html'));
  app.doc = doc;
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.inflight.length = 0;
  app.calls = name => app.inflight.filter(call => call.name === name);
  app.toastText = () => app.toasts.map(([, text]) => text).join('／');
  app.box = () => doc.getElementById('swalSituation');
  app.note = () => app.swal.asked.at(-1).html;
  app.type = text => {
    app.box().value = text;
    app.box().send('input');
  };
  /** ボタンを押す。AIへ頼んだら、下書きを返す。 */
  app.press = async (draft = 'AIの下書き') => {
    const before = app.calls(DRAFT).length;
    app.run('postScheduleWithSituationWeb(null);');
    await settle();
    const asked = app.calls(DRAFT).length > before;
    if (asked) app.calls(DRAFT).at(-1).handlers.ok({ success: true, available: true, draft });
    await settle();
    app.clock.advance(100);
    return asked;
  };
  /** 「確認したので投稿」（answer が 'deny' なら「今日の様子なしで投稿」）を押し、答えを返す。 */
  app.post = async (reply, answer = 'confirm') => {
    app.swal[answer](answer === 'confirm' ? app.box().value.trim() : undefined);
    await settle();
    app.clock.advance(1000);
    const call = app.calls(POST).at(-1);
    if (reply instanceof Error) call.handlers.fail(reply); else call.handlers.ok(reply);
    await settle();
    app.clock.advance(2000);
    await settle();
    return call.args[0];
  };
  app.close = async () => { app.swal.close(); app.clock.advance(1000); await settle(); };
  return app;
}

test('投稿を断られたら、打った文を、わけといっしょにもう一度出す。そのまま投稿し直せる', async () => {
  const app = boot();
  assert.equal(await app.press(), true);
  assert.equal(app.box().value, 'AIの下書き');
  app.type(TYPED);
  assert.equal(await app.post(NOT_POSTED), TYPED);

  assert.equal(app.swal.isVisible(), true);
  assert.equal(app.box().value, TYPED);
  assert.match(app.note(), /投稿できませんでした（クラス「&lt;3年1組&gt;」見つからず）/);
  assert.doesNotMatch(app.note(), /運動会|先に Google Classroom を見て/, '打った文は、HTMLに埋め込まない');

  // 直してから、もう一度投稿する。届いたら忘れて、次は新しい下書き
  app.type('直した文');
  assert.equal(await app.post(POSTED), '直した文');
  assert.equal(app.swal.isVisible(), false);
  assert.equal(await app.press('次の下書き'), true);
  assert.equal(app.box().value, '次の下書き');
});

test('AIの下書きを直さずに投稿して失敗したときも、同じ文を出す', async () => {
  const app = boot();
  await app.press();
  await app.post(NOT_POSTED);
  assert.equal(app.box().value, 'AIの下書き');
  assert.equal(app.calls(DRAFT).length, 1);
});

test('返事が来なかったときは、届いたかもしれないので、先に確かめるように伝える', async () => {
  const app = boot();
  await app.press();
  app.type(TYPED);
  await app.post(new Error('NetworkError'));
  assert.equal(app.box().value, TYPED);
  assert.match(app.note(), /確かめられませんでした（通信エラー: NetworkError）/);
  assert.match(app.note(), /先に Google Classroom を見て、届いていないときだけ/);
  assert.doesNotMatch(app.note(), /<br>投稿できませんでした/);

  // 閉じて、あとで押しても、同じ注意が出る
  await app.close();
  assert.equal(await app.press(), false);
  assert.match(app.note(), /先に Google Classroom を見て/);
});

test('打ちかけで閉じても、次に押したときに続きから書ける。打っていなければ、新しい下書きを作る', async () => {
  const app = boot();
  await app.press();
  await app.close();
  assert.equal(await app.press(), true, '見ただけの下書きは、残さない');

  app.type(TYPED);
  await app.close();
  assert.equal(await app.press(), false);
  assert.equal(app.box().value, TYPED);
  assert.match(app.note(), /前に打った文です。まだ投稿していません。/);
  assert.match(app.note(), /文を消して閉じると/);

  app.type('  ');
  await app.close();
  assert.equal(await app.press(), true);
  assert.equal(app.calls(POST).length, 0, '閉じただけで投稿しています');
});

test('「今日の様子なしで投稿」では、打った文は送らない。失敗したら出し直し、届いたら忘れる', async () => {
  const app = boot();
  await app.press();
  app.type(TYPED);
  assert.equal(await app.post(NOT_POSTED, 'deny'), '');
  assert.equal(app.box().value, TYPED);
  assert.equal(await app.post(POSTED, 'deny'), '');
  assert.equal(await app.press(), true);

  // 何も打っていなければ、失敗しても、ダイアログは出し直さない
  await app.post(NOT_POSTED, 'deny');
  assert.equal(app.swal.isVisible(), false);
});

test('投稿する予定が無かったときも、打った文は残っていると伝える', async () => {
  const app = boot();
  await app.press();
  app.type(TYPED);
  await app.post({ success: true, posted: false, message: '次の登校日の予定がありません。' });
  assert.equal(app.swal.isVisible(), false);
  assert.match(app.toastText(), /次の登校日の予定がありません。.*打った「今日の様子」は残してあります。もう一度/);
  assert.equal(await app.press(), false);
  assert.equal(app.box().value, TYPED);
});

test('先に保存する週案を保存できなかったら、投稿しない。打った文は残っていると伝える', async () => {
  const app = boot();
  app.run('saveAllFirst_ = async function () { return false; };');
  await app.press();
  app.type(TYPED);
  app.swal.confirm(TYPED);
  await settle();
  app.clock.advance(3000);
  await settle();
  assert.equal(app.calls(POST).length, 0);
  assert.equal(app.swal.isVisible(), false);
  assert.match(app.toastText(), /打った「今日の様子」は残してあります/);
  assert.equal(await app.press(), false);
  assert.equal(app.box().value, TYPED);
});

test('ほかの学級・次の日には出さない。元の学級に戻れば出る', async () => {
  const app = boot();
  const show = sheet => app.run(`STATE.multiClass = Object.assign({}, STATE.multiClass, { enabled: true, activeSheet: '${sheet}' });`);
  show('1組');
  await app.press();
  app.type(TYPED);
  app.swal.confirm(TYPED);
  await settle();
  app.clock.advance(1000);
  show('2組'); // 待つあいだに、学級を切り替えた
  app.calls(POST).at(-1).handlers.ok(NOT_POSTED);
  await settle();
  app.clock.advance(2000);
  assert.equal(app.swal.isVisible(), false, '別の学級の画面に、前の学級の文を出しています');
  assert.match(app.toastText(), /残してあります。元の学級に戻して、もう一度/);

  assert.equal(await app.press('2組の下書き'), true);
  assert.equal(app.box().value, '2組の下書き');
  await app.close();

  show('1組');
  assert.equal(await app.press(), false);
  assert.equal(app.box().value, TYPED);
  await app.close();

  app.run('formatDateLocal = function () { return "2099/01/01"; };');
  assert.equal(await app.press('次の日の下書き'), true);
});

test('打った文は、端末に残さない', async () => {
  const app = boot();
  await app.press();
  app.type(TYPED);
  await app.post(NOT_POSTED);
  const store = app.context.localStorage;
  const saved = Array.from({ length: store.length || 0 }, (_, i) => store.getItem(store.key(i))).join('');
  assert.doesNotMatch(saved + JSON.stringify(store), /運動会/);
});
