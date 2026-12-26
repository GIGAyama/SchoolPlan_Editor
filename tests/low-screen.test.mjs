// 低い画面（横向きのスマホなど）で、週案の表に高さをゆずる（App_Css_07_LowScreen.html）。
//
// 横向きのスマホ（667×375）では、上下の帯だけで画面がうまり、週案の表は 20px しか見えなかった。
// 実際の見え方はブラウザで測るしかないので、ここでは、どの大きさの画面で、どちらの組みかたになるかと、
// 下の帯まで送ったあとの画面の切り替えだけを見る。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bootClient } from './helpers/webapp-sandbox.mjs';
import { createDocument } from './helpers/tiny-dom.mjs';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const LOW = read('App_Css_07_LowScreen.html').match(/@media ([^{]+) \{/)[1];
const STACKED = read('App_Css.html').match(/@media ([^{]+) \{\s*\/\* 週案レイアウト: 縦方向 \*\//)[1];

/** 幅 w・高さ h の画面で、その @media が当たるか。知らない条件が増えたら、ここで止まる。 */
function matches(query, w, h, medium = 'screen') {
  return query.split(',').some(part => part.trim().split(' and ').every(condition => {
    if (condition === 'screen') return medium === 'screen';
    const [, bound, side, px] = condition.match(/^\((min|max)-(width|height): ([\d.]+)px\)$/);
    const size = side === 'width' ? w : h;
    return bound === 'min' ? size >= Number(px) : size <= Number(px);
  }));
}

test('横向きのスマホでは、表に高さをゆずる', () => {
  for (const [w, h] of [[568, 320], [640, 280], [667, 375], [667, 331], [740, 360], [844, 390], [932, 430]]) {
    assert.ok(matches(LOW, w, h), `${w}×${h}`);
    assert.ok(!matches(STACKED, w, h), `${w}×${h} で、タスクの欄を表の下に積むと、表がつぶれる`);
  }
});

test('縦向きのスマホ・タブレット・パソコンは、いままでどおり', () => {
  for (const [w, h] of [[320, 568], [375, 667], [414, 896], [768, 1024], [1024, 768], [1366, 768], [1366, 607]]) {
    assert.ok(!matches(LOW, w, h), `${w}×${h}`);
    assert.equal(matches(STACKED, w, h), w <= 768, `${w}×${h}`);
  }
  // 縦向きのまま文字を打つと、キーボードの分だけ低くなる端末がある。打っている途中で形を変えない
  for (const [w, h] of [[320, 250], [375, 330], [414, 480]]) {
    assert.ok(!matches(LOW, w, h) && matches(STACKED, w, h), `${w}×${h}`);
  }
});

test('せまい画面の組みかたは、いつも、どちらか1つだけ', () => {
  for (let w = 300; w <= 768; w += 4) {
    for (let h = 200; h <= 700; h += 4) {
      assert.notEqual(matches(LOW, w, h), matches(STACKED, w, h), `${w}×${h}`);
    }
  }
});

test('印刷には当てず、App_Css.html のあとに読み込む', () => {
  assert.ok(!matches(LOW, 667, 375, 'print'));
  const app = read('App.html');
  const at = name => app.indexOf(`include('${name}')`);
  assert.ok(at('App_Css') !== -1 && at('App_Css') < at('App_Css_07_LowScreen'));
});

test('下の帯まで送ったあとで画面を切り替えても、上の端から見せる', () => {
  const document = createDocument(`<div id="app"><button class="nav-btn" data-view="plan"></button>
    <div id="view-plan" class="view"></div></div>`);
  const app = bootClient({ document });
  document.getElementById('app').scrollTop = 48;
  app.run('switchView("plan");');
  assert.equal(document.getElementById('app').scrollTop, 0);
});
