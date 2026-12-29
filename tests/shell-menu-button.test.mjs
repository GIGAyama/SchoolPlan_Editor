// 入口ページの丸い歯車（左下のメニュー）を、週案の表に重ねない約束を固定する。
//
// 歯車は入口ページ（docs/）、週案はその中の別のドメインの iframe にある。たがいの画面は読めないので、
// アプリ本体が「左下に空いている高さ」を便りで知らせ、入口ページがそれに合わせて歯車を置く。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const core = read('App_Js_01_Core.html');
const shell = read('docs/app-url.js');
const shellPage = read('docs/index.html');

/** 関数1つ分を切り出す（閉じかっこの字下げが、はじまりと同じ行まで） */
function extractFn(source, name) {
  const found = new RegExp(`\\n( *)function ${name}\\([\\s\\S]*?\\n\\1\\}`).exec(source);
  assert.ok(found, `function ${name} not found`);
  return found[0];
}

// ===== 入口ページ：便りの検算 =====

const readMenuRoomMessage = new Function(`${extractFn(shell, 'readMenuRoomMessage')}\nreturn readMenuRoomMessage;`)();
const GAS = 'https://n-abc123-0lu-script.googleusercontent.com';
const room = value => ({ type: 'schoolPlanNote:menuRoom', room: value });

test('GAS から来た高さだけを受けつける', () => {
  assert.equal(readMenuRoomMessage(GAS, room(59)), 59);
  assert.equal(readMenuRoomMessage('https://script.google.com', room(0)), 0);
  assert.equal(readMenuRoomMessage(GAS, room(null)), null);
  for (const origin of ['https://example.com', 'https://googleusercontent.com.example.com', 'https://evilgoogleusercontent.com', 'null', '']) {
    assert.equal(readMenuRoomMessage(origin, room(0)), undefined, origin);
  }
});

test('ほかの便りや、おかしな高さは受けつけない', () => {
  for (const data of [null, 'x', {}, { type: 'schoolPlanNote:ready' }, room(undefined), room('59'), room('0;x'), room(-1), room(201), room(NaN), room(Infinity)]) {
    assert.equal(readMenuRoomMessage(GAS, data), undefined, JSON.stringify(data));
  }
});

// ===== 入口ページ：歯車の置き場所 =====

function createShell() {
  const classes = new Set();
  const menuBtn = {
    style: { display: 'none', setProperty(key, value) { this[key] = value; } },
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), contains: name => classes.has(name) },
  };
  const menuPanel = { style: { display: 'none' } };
  const placeMenuBtn = new Function('menuBtn', 'menuPanel',
    `${extractFn(shell, 'placeMenuBtn')}\nreturn placeMenuBtn;`)(menuBtn, menuPanel);
  return { menuBtn, menuPanel, placeMenuBtn };
}

test('帯があれば帯の中、空きが無ければしまい、どちらでもなければ今までどおり浮かべる', () => {
  const { menuBtn, placeMenuBtn } = createShell();
  const at = () => [menuBtn.style.display, menuBtn.classList.contains('in-footer'), menuBtn.style['--menu-room']];
  placeMenuBtn(59);
  assert.deepEqual(at(), ['flex', true, '59px']);
  placeMenuBtn(0);
  assert.deepEqual(at(), ['none', false, '0px']);
  placeMenuBtn(null);
  assert.deepEqual(at(), ['flex', false, '0px']);
});

test('歯車をしまうときは、開いていたメニューも閉じる', () => {
  const { menuPanel, placeMenuBtn } = createShell();
  menuPanel.style.display = 'block';
  placeMenuBtn(59);
  assert.equal(menuPanel.style.display, 'block');
  placeMenuBtn(0);
  assert.equal(menuPanel.style.display, 'none');
});

test('アプリを出した直後は、便りを待たずに歯車を出す（前の版のアプリや、表示できなかったときのため）', () => {
  assert.match(extractFn(shell, 'showFrame'), /placeMenuBtn\(null\);/);
  assert.match(shell, /if \(appReady\) placeMenuBtn\(menuRoom\);/);
  assert.match(shellPage, /#menuBtn\.in-footer \{[^}]*var\(--menu-room\)/);
});

// ===== アプリ本体：空いている高さの知らせ方 =====

/** footer は帯の [上, 下]。table は、週案の表が出ているか */
function createApp({ footer, table = true, origin = 'https://schoolplan-editor.giga-school.com', height = 842 }) {
  const state = { footer, table, sent: [], classes: [] };
  const document = {
    querySelector: selector => (selector === 'footer.giga-footer'
      ? { getBoundingClientRect: () => ({ height: state.footer[1] - state.footer[0], bottom: state.footer[1] }) }
      : (state.table ? {} : null)),
    documentElement: { classList: { add: name => state.classes.push(name) } },
  };
  const window = { innerHeight: height, __shellOrigin: origin, top: { postMessage: (data, to) => state.sent.push([data, to]) } };
  const tell = new Function('window', 'document', `var _sentMenuRoom;${extractFn(core, 'shellMenuRoom_')}
    ${extractFn(core, 'tellShellMenuRoom_')}\nreturn tellShellMenuRoom_;`)(window, document);
  return { state, tell, rooms: () => state.sent.map(([data]) => data.room) };
}

test('帯が見えていれば帯の高さ、週案の表だけなら空き無し、表も無ければ今までどおり', () => {
  const app = createApp({ footer: [783, 842] });
  app.tell();
  app.state.footer = [0, 0]; // 縦画面で「⋯」を閉じている
  app.tell();
  app.state.footer = [842, 890]; // 横向きのスマホで、帯が画面の下の外にある
  app.tell(true);
  app.state.footer = [794.6, 842.6]; // 下まで送った（端数が出る）
  app.tell();
  Object.assign(app.state, { footer: [842, 890], table: false });
  app.tell();
  assert.deepEqual(app.rooms(), [59, 0, 0, 48, null]);
});

test('同じ高さは送り直さないが、入口ページから返事が来たときは送り直す', () => {
  const app = createApp({ footer: [0, 0] });
  app.tell(); app.tell(); app.tell(true);
  assert.deepEqual(app.rooms(), [0, 0]);
  assert.equal(app.state.sent[0][1], 'https://schoolplan-editor.giga-school.com');
  assert.match(core, /'schoolPlanNote:shellAck'\) tellShellMenuRoom_\(true\)/);
});

test('入口ページの外で開いたときは、何も送らず、見た目も変えない', () => {
  const app = createApp({ footer: [783, 842], origin: '' });
  app.tell(true);
  assert.deepEqual([app.state.sent, app.state.classes], [[], []]);
});

test('帯の出入りや、画面・表が変わるところで知らせる', () => {
  for (const name of ['togglePlanMore', 'switchView']) assert.match(extractFn(core, name), /tellShellMenuRoom_\(\);/, name);
  assert.match(extractFn(read('App_Js_02_Plan.html'), 'renderWeekGrid'), /tellShellMenuRoom_\(\);/);
  assert.match(core, /addEventListener\('resize', function \(\) \{ tellShellMenuRoom_\(\); \}\)/);
  assert.match(core, /appScroller\.addEventListener\('scroll', function \(\) \{ tellShellMenuRoom_\(\); \}/);
});
