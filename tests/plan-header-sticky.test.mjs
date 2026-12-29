// 週案を縦に送っても曜日と日付の行が上に、横に送っても校時の列が左に残ること（App_Css.html の「週案グリッド」）。
//
// 送られるのは、画面ではなく表の囲み（.week-grid-wrapper）の中。見出しは、この囲みの上の端と左の端にとめる。
// とまっているかどうかはブラウザで測るしかないので、ここでは、とまらなくなる・うしろが見える書きかたを防ぐ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createDocument } from './helpers/tiny-dom.mjs';
import { bootClient, scriptBody } from './helpers/webapp-sandbox.mjs';
import vm from 'node:vm';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const BASE = read('App_Css.html');
const FILES = ['App_Css.html', 'App_Css_07_LowScreen.html', 'App_Css_08_PhonePortrait.html'];
/** セレクターがぴったり同じ規則の中身（@media の中も見る） */
const rules = (css, selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sel]) => sel.trim() === selector).map(([, , body]) => body);
const zIndex = body => Number(body.match(/z-index: (\d+)/)[1]);

test('曜日の行は上の端に、校時の列は左の端にとまり、重なる順は 角 → 曜日 → 校時 → セル', () => {
  const [head] = rules(BASE, '.week-grid > .grid-header');
  const [label] = rules(BASE, '.week-grid > .grid-label');
  const [corner] = rules(BASE, '.week-grid > .grid-header:first-child');
  assert.match(head, /position: sticky;\s*top: 0;/);
  assert.match(label, /position: sticky;\s*left: 0;/);
  assert.match(corner, /left: 0;/);
  const order = [corner, head, label, rules(read('App_Css_04_CellOps.html'), '.cell-action-handle')[0], rules(BASE, '.grid-cell.selected')[0]].map(zIndex);
  assert.deepEqual(order, [...order].sort((a, b) => b - a));
  assert.equal(new Set(order).size, order.length);
});

test('表の囲みの上と左に空きを作らない（とめた見出しの外側に、送ったセルの文字が見えてしまう）', () => {
  for (const file of FILES) {
    const found = rules(read(file), '.week-grid-wrapper');
    assert.ok(found.length, file);
    for (const body of found) {
      const [, padding] = body.match(/(?:^|\s)padding: ([^;]+);/);
      assert.match(padding, /^0 \d+px \d+px 0$/, `${file}: ${padding}`);
    }
  }
});

test('見出し行は、表の直下にあり、曜日ごとに1つずつ出る', () => {
  const doc = createDocument('<div class="week-grid-wrapper"><div id="weekGrid"></div></div>');
  const app = bootClient({ document: doc });
  vm.runInContext(scriptBody('App_Js_02_Plan.html'), app.context);
  const days = Array.from({ length: 7 }, (_, i) => ({ date: `2026/12/${14 + i}`, dayLabel: '月火水木金土日'[i], found: true,
    event: '', preclass: '', morning: '', recess1: '', recess2: '', afterschool: '', homework: '', items: '',
    periods: Array.from({ length: 6 }, () => ({ subject: '', unit: '', content: '' })) }));
  app.run(`dayHasLessons = function () { return false; }; STATE.weekData = { days: ${JSON.stringify(days)} }; renderWeekGrid(STATE.weekData.days);`);
  const heads = doc.querySelectorAll('.grid-header');
  assert.equal(heads.length, 8, '角と7日分');
  const grid = doc.getElementById('weekGrid');
  assert.ok(heads.every(head => head.parentNode === grid));
  assert.equal(grid.children[0], heads[0], '左上の角が、いちばんはじめ');
  // 校時の名前は、コマの中で動かせるように、囲みに入れておく
  const labels = doc.querySelectorAll('.grid-label');
  assert.deepEqual(labels.map(label => label.children[0].textContent).slice(2, 6), ['朝学習', '1校時', '2校時', '中休み']);
});

test('教科の候補は、とめた見出し行のうしろに出さない', () => {
  const plan = fs.readFileSync(new URL('../App_Js_02_Plan.html', import.meta.url), 'utf8');
  const source = plan.match(/function positionSuggestBox\(input, box\) \{[\s\S]*?\n    \}/)[0];
  const rect = (top, bottom) => ({ getBoundingClientRect: () => ({ top, bottom, height: bottom - top }) });
  /** 表は 100〜500、見出し行は 100〜130、候補の高さは 140。教科欄の上の端を変えてためす。 */
  function place(inputTop) {
    const added = [];
    const wrapper = { ...rect(100, 500), querySelector: () => rect(100, 130) };
    const box = { style: {}, classList: { add: name => added.push(name), remove() {} }, closest: () => wrapper, ...rect(480, 620) };
    vm.runInNewContext(`${source}; positionSuggestBox(input, box);`, { box, input: { offsetTop: 0, offsetHeight: 20, ...rect(inputTop, inputTop + 20) } });
    return added;
  }
  assert.deepEqual(place(300), ['suggest-box-above']);
  assert.deepEqual(place(250), [], '見出し行にかかるときは、下に出したままにする');
});
