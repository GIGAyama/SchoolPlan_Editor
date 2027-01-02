// 「次の週の下準備」の設定のカード（App.html と App_Js_22_WeeklyPrep.html）の検査。
// 画面のコードを、本物のサーバーのコード（疑似の Google の上で動く）につないで動かす。入れる中身は tests/weekly-prep.test.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bootClient, makeDays, scriptBody, setWeek } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';
import { outsideWorld, EMAIL, PLAN } from './helpers/outside-changes.mjs';

const page = fs.readFileSync('App.html', 'utf8');
const between = (from, to) => page.slice(page.indexOf(from), page.indexOf(to));
const CARD = between('<!-- 次の週の下準備（画面は', '<!-- 自動実行（トリガー）の状況。');
const VACATIONS = between('<!-- 長期休業期間設定 & 年間一括転記 -->', '<!-- 教科別標準時数エディタ -->');

/** きょうは 1/15(金)。設定の画面を開いて、サーバーの答えを待っているところ。 */
function boot() {
  const w = outsideWorld();
  w.world.now = new Date(2027, 0, 15, 9, 0).getTime();
  const doc = createDocument(`<div id="view-plan"></div><button id="saveBtn"></button>${CARD}${VACATIONS}<div id="triggerList"></div>`);
  doc.documentElement = doc.createElement('html');
  const app = bootClient({
    document: doc, protectedOverrides: true, extraFiles: ['App_Js_10_Settings.html', 'App_Js_13_SystemTools.html'],
    serverMethods: ['getWeeklyPrepSettings', 'saveWeeklyPrepSettings', 'prepareNextWeekFromWeb', 'getMyTriggersForWebApp',
      'deleteMyTriggerForWebApp', 'getDefaultExclusionDates', 'saveVacationDatesFromWeb']
  });
  app.run(scriptBody('App_Js_22_WeeklyPrep.html')); // 足場が止めている loadWeeklyPrep を、本物に戻す
  app.run(`STATE.multiClass.activeSheet = ${JSON.stringify(PLAN)};`);
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  setWeek(app, '2026/08/17', makeDays());
  app.inflight.length = 0;
  Object.assign(app, { w, doc, $: id => doc.getElementById(id), asked: [] });
  /** たまっている頼みごとに、本物のサーバーが答える。 */
  app.answer = async () => {
    await app.clock.flow();
    while (app.inflight.length > 0) {
      const call = app.inflight.shift();
      app.asked.push(call.name);
      call.handlers.ok(w.call(call.name, ...JSON.parse(JSON.stringify(call.args))));
      await app.clock.flow();
    }
  };
  app.press = async label => {
    const button = doc.querySelectorAll('button').find(item => item.textContent.includes(label));
    assert.ok(button, `「${label}」のボタンがありません`);
    app.context.__button = button;
    app.run(button.getAttribute('onclick').replace('this', '__button'));
    await app.clock.flow();
  };
  app.toast = () => [...app.toasts.at(-1)];
  app.closing = () => {
    const event = { preventDefault() { this.isPrevented = true; } };
    app.windowListeners.get('beforeunload').forEach(fn => fn(event));
    return !!event.isPrevented;
  };
  app.run('hasUnsavedTimetableChanges = function () { return false; }; loadWeeklyPrep();');
  return app;
}

test('読みこむまでは押せない。どの欄にも名前がついている', async () => {
  const app = boot();
  assert.equal(app.$('wpForm').disabled, true);
  await app.answer();
  assert.equal(app.$('wpForm').disabled, false);
  const fields = app.$('wpForm').querySelectorAll('input,select,textarea');
  assert.equal(fields.length, 5 + 2 + 15);
  for (const field of fields) assert.match(field.closest('label').textContent.trim(), /\S/, field.id);
  const days = app.$('wpUsualTexts').querySelectorAll('fieldset').map(group => group.querySelector('legend').textContent);
  assert.deepEqual(days, ['月曜日', '火曜日', '水曜日', '木曜日', '金曜日']);
  assert.match(app.$('wpResult').textContent, /まだ一度も動いていません/);
  assert.match(app.$('wpVacations').textContent, /^入れない長期休業: 春休み 3\/26〜3\/31。/);
  assert.equal(app.$('wpClassNote').hidden, true);
  app.run('STATE.multiClass.enabled = true; loadWeeklyPrep();');
  assert.equal(app.$('wpClassNote').hidden, false);
});

test('はじめはオフ。直して「保存」を押すと、そのとおり覚えて、自動実行の一覧にも出る', async () => {
  const app = boot();
  await app.answer();
  assert.deepEqual(['wpEnabled', 'wpTimetable', 'wpUnits', 'wpUsual', 'wpMail'].map(id => app.$(id).checked), [false, true, true, true, true]);
  assert.deepEqual([app.$('wpWeekday').value, app.$('wpHour').value], ['5', '6']);
  assert.equal(app.closing(), false);

  app.$('wpEnabled').checked = true;
  app.$('wpWeekday').value = '0';
  app.$('wpUnits').checked = false;
  app.$('wpUsual_2_1').value = '計算ドリル\n音読';
  assert.equal(app.closing(), true, '打ちかけのまま閉じようとしたら、引き止める');
  await app.press('今すぐ次の週を準備する');
  assert.match(app.toast()[1], /先に「保存」を押してください/);
  app.run('loadWeeklyPrep();');
  await app.answer();
  assert.equal(app.$('wpUsual_2_1').value, '計算ドリル\n音読', '読み直したら、打ちかけの文字が消えました');

  await app.press(' 保存');
  await app.answer();
  assert.equal(app.toast()[0], 'success');
  assert.equal(app.closing(), false);
  const saved = app.w.ok('getWeeklyPrepSettings');
  assert.deepEqual([saved.enabled, saved.weekday, saved.hour, saved.units, saved.usualTexts[2]], [true, 0, 6, false, ['', '計算ドリル\n音読', '']]);
  assert.match(app.$('triggerList').textContent, /次の週の下準備/);

  // 「自動実行の状況」で解除すると、カードもオフになる
  const trigger = app.w.world.triggers.find(item => item.handler === 'prepareNextWeek');
  app.run(`deleteMyTrigger(${JSON.stringify(trigger.id)})`);
  await app.clock.flow();
  app.swal.confirm();
  await app.answer();
  assert.equal(app.$('wpEnabled').checked, false);
});

test('直してまだ保存していないあいだは、「保存」のとなりに、そう出す', async () => {
  const app = boot();
  await app.answer();
  const form = app.$('wpForm');
  assert.match(app.$('wpUnsaved').parentElement.querySelectorAll('button').at(-1).textContent, /保存$/, '「保存」のとなりにありません');
  const change = (id, checked) => { // 先生がチェックをさわる（input と change が出る）
    app.$(id).checked = checked;
    app.run(form.getAttribute('oninput'));
    app.run(form.getAttribute('onchange'));
    return app.$('wpUnsaved').textContent;
  };
  assert.equal(app.$('wpUnsaved').textContent, '');
  assert.equal(change('wpEnabled', true), 'まだ保存していません');
  assert.equal(change('wpEnabled', false), '', '元に戻したら、消える');
  change('wpEnabled', true);
  await app.press(' 保存');
  assert.equal(app.$('wpUnsaved').textContent, 'まだ保存していません', '保存が終わるまでは、まだ保存していない');
  await app.answer();
  assert.equal(app.$('wpUnsaved').textContent, '');
  // チェックを外しただけでは、毎週の下準備は止まらない。そのことが分かるように出す
  assert.equal(change('wpEnabled', false), 'まだ保存していません');
  assert.equal(app.w.world.triggers.filter(item => item.handler === 'prepareNextWeek').length, 1);
});

test('「今すぐ…」は、出ている学級を添えて頼み、結果をカードに出す', async () => {
  const app = boot();
  await app.answer();
  app.w.put('2027/01/18', '1校時', '<b>国語</b>');
  await app.press('今すぐ次の週を準備する');
  assert.equal(app.inflight.length, 0, '確かめる前に頼んでいます');
  app.swal.confirm();
  await app.clock.flow();
  assert.deepEqual(app.inflight.map(call => [call.name, ...call.args]), [['prepareNextWeekFromWeb', PLAN]]);
  await app.answer();
  const text = app.$('wpResult').textContent;
  assert.match(text, /さいごの結果: 1\/15\(金\) 9:00（ボタン）　1\/18\(月\) からの週に、4日分を入れました。入れた所1\/19\(火\) 固定時間割/);
  assert.match(text, /まだ空いている所1\/18\(月\) 単元（1校時）、宿題、持ち物/);
  assert.match(text, /「復元ポイント一覧」で「次の週の下準備の前」を選びます/);
  assert.equal(app.w.get('2027/01/19', '1校時'), '国語');
  assert.ok(app.asked.slice(app.asked.indexOf('prepareNextWeekFromWeb')).includes('getWeeklyPlanDataV2'), '出ている週案を読み直していません');
});

test('できなかったときは、わけをカードに出す', async () => {
  const app = boot();
  await app.answer();
  app.w.world.locks.user.set(EMAIL, 'ほかの画面');
  await app.press('今すぐ次の週を準備する');
  app.swal.confirm();
  await app.answer();
  assert.equal(app.toast()[0], 'error');
  assert.match(app.$('wpResult').textContent, /（ボタン）　ほかの保存や書きこみが終わらなかったので、できませんでした/);

  const broken = boot();
  broken.inflight.shift().handlers.fail(new Error('通信が切れました'));
  assert.match(broken.$('wpResult').textContent, /読み込めませんでした。設定の画面を開き直してください。（通信が切れました）/);
  assert.equal(broken.$('wpForm').disabled, true, '読みこめていないのに、保存できます');
});

test('長期休業は、日付だけでも保存できる。下準備のカードの日付も変わる', async () => {
  const app = boot();
  app.run('loadVacationDates();');
  await app.answer();
  assert.equal(app.$('vacWinterEnd').value, '2027-01-07');
  app.$('vacWinterEnd').value = '2027-01-19';
  const before = app.w.texts(PLAN);
  await app.press('期間を保存');
  await app.answer();
  assert.deepEqual(app.toast(), ['success', '長期休業の期間を保存しました。']);
  assert.deepEqual(app.w.texts(PLAN), before);
  assert.match(app.$('wpVacations').textContent, /冬休み 12\/26〜1\/19、春休み 3\/26〜/);
  app.$('vacWinterEnd').value = '2026-12-01';
  await app.press('期間を保存');
  await app.answer();
  assert.match(app.toast()[1], /冬休みは、始まりの日と終わりの日を/);
  app.run('renderWeeklyPrepVacations_([]);'); // 春休みも終わって、年度のおわりまで休みが無いとき
  assert.match(app.$('wpVacations').textContent, /^入れない長期休業: なし。/);
});
