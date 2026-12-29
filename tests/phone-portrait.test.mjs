// スマホの縦画面：上のボタンを1行にまとめる（App_Css_08_PhonePortrait.html）ことと、1日だけの表示（App_Js_01_Core.html）。
//
// 1日だけの表示は、出す列を減らすだけで、手元の中身はいつも1週間分ある。出ていない日の文字が、
// 描き直しや保存で消えないこと、見せる日と読みこむ週が食いちがわないことを、本物の関数で確かめる。
// 1行に入っているかなどの見え方は、ブラウザで測るしかない。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { bootClient, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const CSS = read('App_Css_08_PhonePortrait.html');
const CORE = read('App_Js_01_Core.html');

const pad = n => String(n).padStart(2, '0');
/** その月曜からの1週間。どの日にも、日付の入った文字を入れておく。 */
function weekFrom(monday) {
  const [y, m, d] = monday.split('/').map(Number);
  return Array.from({ length: 7 }, (_, i) => {
    const at = new Date(y, m - 1, d + i);
    const date = `${at.getFullYear()}/${pad(at.getMonth() + 1)}/${pad(at.getDate())}`;
    return { date, dayLabel: '月火水木金土日'[i], found: true, event: `${date}の行事`, preclass: '', morning: '', recess1: '', recess2: '',
      afterschool: '', homework: '', items: '',
      periods: Array.from({ length: 6 }, () => ({ subject: '国語', unit: '', content: '' })) };
  });
}

/** 縦画面のスマホで、週案を開いたところ。today はきょうの日付。 */
function openPhone({ monday = '2026/12/14', today = '2026/12/16', isPhone = true, saved = {} } = {}) {
  const doc = createDocument(`<div id="view-plan">
    <button id="prevWeekBtn"></button><div id="weekLabel"></div><div id="weekRange"></div><button id="nextWeekBtn"></button>
    <button id="todayBtn"></button><button id="planRangeDayBtn"></button><button id="planRangeWeekBtn"></button>
    <button id="toggleSatBtn"></button><button id="toggleSunBtn"></button><span id="headerSubtitle"></span>
    <button id="planMoreBtn"></button><button id="printBtn"></button><input id="jumpDateInput">
    <div class="week-grid-wrapper"><div id="weekGrid" tabindex="0"></div></div></div>`);
  const app = bootClient({ document: doc, protectedOverrides: true });
  app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.context.localStorage = { getItem: key => saved[key] ?? null, setItem: (key, value) => { saved[key] = value; } };
  const media = { matches: isPhone, listeners: [], addEventListener: (_type, fn) => media.listeners.push(fn) };
  app.context.window.matchMedia = () => media;
  const [y, m, d] = today.split('/').map(Number);
  app.context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [new Date(y, m - 1, d, 9).getTime()])); }
    static now() { return new Date(y, m - 1, d, 9).getTime() + app.clock.now; }
  };
  // 表と見出しは、本物の関数で描く（bootClient は空の関数にしている）
  vm.runInContext(scriptBody('App_Js_02_Plan.html'), app.context);
  app.run(`updateWeekHeader = realUpdateWeekHeader; phonePortrait_ = window.matchMedia();
    phonePortrait_.addEventListener('change', redrawPlanDays_);
    autoResizeTextarea = updateSubjectInputValidity = function () {}; updateEditUI = function () { syncEditBaseline(); };
    dayHasLessons = function () { return false; }; initWeekendVisibility();`);
  const show = at => app.run(`STATE.mondayStr = '${at}'; p2ApplyWeekData(${JSON.stringify({
    success: true, mondayDateStr: at, sheetName: '', days: weekFrom(at), revision: 'r1', weekNum: 38 })});`);
  show(monday);
  return {
    ...app, doc, saved,
    /** 出ている列の日付 */
    get shown() {
      return doc.querySelectorAll('.grid-header').filter(h => h.getAttribute('data-day') !== null)
        .map(h => app.STATE.weekData.days[h.getAttribute('data-day')].date.slice(5));
    },
    get label() { return doc.getElementById('weekLabel').textContent; },
    field: (day, name = 'event') => doc.querySelector(`[data-field="${name}"][data-day="${day}"]`),
    /** 頼んだ週が届く */
    arrive() {
      const call = app.inflight.filter(c => c.name === 'getWeeklyPlanDataV2').at(-1);
      const at = call.args[0];
      call.handlers.ok({ success: true, mondayDateStr: at, sheetName: '', days: weekFrom(at), revision: 'r1', weekNum: 39 });
    },
    turn(toPhone) { media.matches = toPhone; media.listeners.forEach(fn => fn()); }
  };
}

test('縦画面の組みかたは、横向きのスマホの組みかたと重ならず、画面の判定も同じ幅を見る', () => {
  const [, width] = CSS.match(/@media screen and \(max-width: ([\d.]+)px\) \{\s*\.phone-only/);
  const [, low] = read('App_Css_07_LowScreen.html').match(/min-width: ([\d.]+)px/);
  assert.ok(Number(width) < Number(low), `${width} / ${low}`);
  assert.ok(CORE.includes(`window.matchMedia('(max-width: ${width}px)')`));
  const app = read('App.html');
  const at = name => app.indexOf(`include('${name}')`);
  assert.ok(at('App_Css_07_LowScreen') !== -1 && at('App_Css_07_LowScreen') < at('App_Css_08_PhonePortrait'));
});

test('ほかの大きさの画面では、縦画面だけの部品は出ず、囲みも並びを変えない', () => {
  const outside = CSS.slice(0, CSS.indexOf('@media'));
  assert.match(outside, /\.phone-only \{\s*display: none !important;/);
  assert.match(outside, /\.toolbar-more \{\s*display: contents;/);
  const app = openPhone({ isPhone: false, saved: { planDayView: '1' } });
  assert.equal(app.shown.length, 7);
  assert.equal(app.label, '2026年 第38週');
  assert.equal(app.doc.getElementById('weekRange').textContent, '2026/12/14（月）〜 2026/12/20（日）');
});

test('「日」で1日だけになり、「週」でもどる。選んだほうは、次に開いたときも残る', () => {
  const app = openPhone();
  assert.equal(app.shown.length, 7);
  assert.equal(app.label, '12/14〜12/20');
  app.run('setDayView(true)');
  assert.deepEqual(app.shown, ['12/16'], 'きょうを見せる');
  assert.equal(app.label, '12/16（水）');
  assert.equal(app.doc.getElementById('todayBtn').textContent, '今日');
  assert.equal(app.doc.getElementById('planRangeDayBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(app.saved.planDayView, '1');
  assert.deepEqual(openPhone({ saved: app.saved }).shown, ['12/16']);
  app.run('setDayView(false)');
  assert.equal(app.shown.length, 7);
  assert.equal(app.saved.planDayView, '0');
});

test('見せる日：選んだセルの日、なければきょう、きょうの無い週なら月曜', () => {
  const picked = openPhone();
  picked.run(`selectCell(4, 0, 'event'); setDayView(true);`);
  assert.deepEqual(picked.shown, ['12/18']);
  const far = openPhone({ today: '2026/12/29' });
  far.run('setDayView(true)');
  assert.deepEqual(far.shown, ['12/14']);
});

test('「‹」「›」は、週の表示なら週、1日だけなら日を移る。消してある土日は飛ばす', () => {
  const app = openPhone();
  app.run('setDayView(true); movePlan(1);');
  assert.deepEqual(app.shown, ['12/17']);
  app.run('movePlan(1); movePlan(1);');
  assert.deepEqual(app.shown, ['12/19']);
  app.run(`toggleWeekendDay('sat'); toggleWeekendDay('sun'); movePlan(-1);`);
  assert.deepEqual(app.shown, ['12/18']);
  assert.equal(app.STATE.mondayStr, '2026/12/14');
  app.run('movePlan(1)');
  assert.equal(app.STATE.mondayStr, '2026/12/21');
  app.arrive();
  assert.deepEqual(app.shown, ['12/21']);
  app.run('movePlan(-1)');
  assert.deepEqual(app.shown, ['12/18']);

  app.run('setDayView(false); movePlan(1);');
  assert.equal(app.STATE.mondayStr, '2026/12/21');
  assert.equal(app.shown.length, 5);
});

test('となりの週を読んでいるあいだに続けて押すと、その先の日へ進む', () => {
  const app = openPhone({ today: '2026/12/20' });
  app.run('setDayView(true); movePlan(1); movePlan(1); movePlan(1);');
  assert.equal(app.STATE.mondayStr, '2026/12/21');
  app.arrive();
  assert.deepEqual(app.shown, ['12/23']);
});

test('となりの週を読めなかったら、もとの週の端の日を見せたままにする', () => {
  const app = openPhone({ today: '2026/12/20' });
  app.run('setDayView(true); movePlan(1);');
  app.inflight.at(-1).handlers.fail(new Error('つながりません'));
  assert.equal(app.STATE.mondayStr, '2026/12/14');
  assert.deepEqual(app.shown, ['12/20']);
});

test('「今日」と日付での移動は、同じ週の中でも、その日を見せる', () => {
  const app = openPhone();
  app.run(scriptBody('App_Js_01_Core.html').match(/function goToToday\(\) \{[\s\S]*?\n    \}/)[0]); // bootClient が空にした本物
  app.run('STATE.performance.isClockRight = true; setDayView(true); movePlan(1); goToToday();');
  assert.deepEqual(app.shown, ['12/16']);
  app.run(`jumpToDate('2026-12-15')`);
  assert.deepEqual(app.shown, ['12/15']);
  app.run(`jumpToDate('2027-01-13')`);
  app.arrive();
  assert.deepEqual(app.shown, ['01/13']);
});

test('編集したまま日を移っても、向きを変えても、打った文字は残り、出ていない日の中身も消えない', () => {
  const app = openPhone();
  app.run('setDayView(true); setEditMode(true);');
  app.field(2).value = '水曜に打った';
  app.run('movePlan(1)');
  assert.equal(app.field(2), null);
  app.field(3).value = '木曜に打った';
  app.run('movePlan(-1)');
  assert.equal(app.field(2).value, '水曜に打った');
  app.turn(false);
  assert.equal(app.shown.length, 7);
  assert.equal(app.field(3).value, '木曜に打った');
  app.turn(true);
  assert.deepEqual(app.shown, ['12/16']);

  app.run('saveWeeklyPlan()');
  app.clock.advance(10);
  const sent = app.inflight.find(call => call.name === 'saveWeeklyPlanDataProtected').args[1];
  assert.deepEqual([...sent].map(day => day.event), weekFrom('2026/12/14').map((day, i) =>
    (i === 2 ? '水曜に打った' : i === 3 ? '木曜に打った' : day.event)));
});

test('教科名の誤りで次の週へ移れなかったら、いまの日のまま、編集を続けられる', () => {
  const app = openPhone({ today: '2026/12/20' });
  app.run('setDayView(true); setEditMode(true);');
  app.field(6, 'subject').value = '国語 算数';
  app.run('movePlan(1)');
  assert.equal(app.STATE.mondayStr, '2026/12/14');
  assert.equal(app.STATE.editMode, true);
  assert.deepEqual(app.shown, ['12/20']);
  assert.equal(app.field(6, 'subject').value, '国語 算数');
});

test('矢印キーで、出ていない日のセルを選ばない', () => {
  const app = openPhone();
  app.run('setDayView(true); moveSelection(0, 1);');
  assert.equal(app.STATE.selectedCell.day, 2);
  app.run('moveSelection(1, 0)');
  assert.equal(app.STATE.selectedCell.day, 2);
  app.run('movePlan(1)');
  assert.equal(app.STATE.selectedCell, null, '見えなくなったセルを選んだままにしない');
});

test('印刷の対象は、1日だけの表示でも変わらない（土日の設定だけを見る）', () => {
  assert.doesNotMatch(read('App_Js_03_Print.html'), /isDayVisible|dayView/);
});
