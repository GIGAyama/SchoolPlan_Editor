// 保存した学級通信・下書き・テンプレートを開くとき、中に書かれた命令が動かないことの確認。
//
// 通信の本文は、太字や色も使えるように HTML として画面に入れている。保存した通信はドライブの
// JSON ファイルなので、アプリの外（ドライブのファイルを直せる AI など）でも書きかえられる。
// 点検せずに入れると、開いただけで、ファイルに書かれた命令が先生の権限で動いた。
//
// ここで見るのは「どの入口も点検を通るか」「点検でふつうの通信が変わらないか」。
// ブラウザの読みかたの裏をかく書きかたは tiny-dom では試せないので、実ブラウザで確かめてある。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bootClient, clone } from './helpers/webapp-sandbox.mjs';
import { createDocument, TinyDOMParser } from './helpers/tiny-dom.mjs';

const source = fs.readFileSync(new URL('../App_Js_06_Newsletter.html', import.meta.url), 'utf8');
const TYPES = ['heading', 'text', 'image', 'gallery', 'schedule', 'qrcode', 'divider', 'columns', 'masthead', 'article', 'wordart'];
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const MONDAY = '2026/12/21';

// 本文に仕込む命令と、色や数の欄から外へ抜け出す書きかた
const RICH = '字<b onclick="pwn()">太字</b><img src="x" onerror="pwn()"><script>pwn()</script><a href="javascript:pwn()">リンク</a><iframe src="javascript:pwn()"></iframe>';
const VALUE = 'red"><img src="x" onerror="pwn()">';

function boot(stored = {}) {
  const doc = createDocument('<div id="nwEditorPage"></div><span id="nwWeekLabel"></span>');
  const app = bootClient({
    document: doc, extraFiles: ['App_Js_06_Newsletter.html'],
    serverMethods: ['getNewsletterLogo', 'saveNewsletterLogo', 'getNewsletterData', 'loadNewsletterData', 'saveNewsletterData']
  });
  const box = new Map(Object.entries(stored).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]));
  app.context.localStorage = {
    getItem: key => (box.has(key) ? box.get(key) : null),
    setItem: (key, value) => { box.set(key, String(value)); },
    removeItem: key => { box.delete(key); }
  };
  app.context.DOMParser = TinyDOMParser;
  app.asked = [];
  app.context.Swal.fire = options => { app.asked.push(options); return Promise.resolve(app.answer || {}); };
  const reply = (name, value) => {
    const at = app.inflight.findIndex(call => call.name === name);
    assert.notEqual(at, -1, `${name} が呼ばれていない`);
    const [call] = app.inflight.splice(at, 1);
    call.handlers.ok(clone(value));
    return call;
  };
  return Object.assign(app, { doc, box, reply, NW: app.context.NW, page: doc.getElementById('nwEditorPage') });
}

/** 画面に入ったもの・外へ出すものに、仕込んだ命令が「動く形」で残っていないか。 */
function assertHarmless(root, what) {
  for (const el of root.querySelectorAll('*')) {
    assert.ok(!['SCRIPT', 'IFRAME'].includes(el.tagName), `${what}: <${el.tagName}> が入っている`);
    for (const { name, value } of el.attributes) {
      if (/^on/i.test(name)) assert.doesNotMatch(value, /pwn/, `${what}: ${el.tagName} の ${name} に命令が残っている`);
      if (/^(href|src)$/i.test(name)) assert.doesNotMatch(value, /^\s*javascript:|^x$/i, `${what}: ${name} に命令が残っている`);
    }
  }
}
const assertHarmlessHtml = (html, what) => assertHarmless(createDocument(html).body, what);

const week = (text = '国語') => ({
  success: true, grade: '3',
  days: ['月', '火', '水', '木', '金'].map((dayLabel, i) => ({
    date: `2026/12/${21 + i}`, dayLabel, holiday: '', event: text, morning: text, recess1: text, recess2: text,
    afterschool: text, homework: text, items: text, reflection: '先生だけの振り返り', reflectionStatus: '記入済み',
    periods: Array.from({ length: 6 }, () => ({ subject: text, unit: text, content: text }))
  }))
});

/** 全部の種類の、全部の欄に命令を仕込んだ通信 */
const hostileBlocks = () => {
  const common = { id: `x');pwn();('`, role: VALUE, borderColor: VALUE, borderRadius: VALUE, blockBgColor: VALUE };
  const text = { content: RICH, fontSize: VALUE, align: VALUE, bold: VALUE, fontFamily: VALUE, color: VALUE, bgColor: VALUE };
  return [
    { type: 'heading', ...text }, { type: 'text', ...text },
    { type: 'image', src: PNG, float: 'left', width: VALUE, wrapText: RICH, wrapAlign: VALUE, wrapFontSize: VALUE, wrapFontFamily: VALUE, wrapColor: VALUE, caption: RICH },
    { type: 'image', src: PNG + VALUE, float: VALUE, caption: RICH },
    { type: 'gallery', columns: VALUE, images: [{ src: PNG, caption: RICH }, { src: 'javascript:pwn()', caption: RICH }] },
    { type: 'schedule', weekData: week(RICH), cellOverrides: { event_0: RICH, period_0_1: RICH, [VALUE]: RICH }, options: {
      tableStyle: 'letter', displayMode: 'full', showMorning: true, showRecess: true, showHomework: true, showItems: true, closedDays: true,
      headerColor: VALUE, rowHeight: VALUE, dateSize: VALUE, sizes: { subject: VALUE, sub: VALUE, list: VALUE, label: VALUE }, rowLabels: { homework: RICH }, hiddenPeriods: [VALUE] } },
    { type: 'schedule', weekData: week(RICH), cellOverrides: {}, options: { tableStyle: VALUE, displayMode: VALUE } },
    { type: 'qrcode', url: VALUE, qrSize: VALUE, label: RICH }, { type: 'divider' },
    { type: 'columns', columns: 2, colRatio: VALUE, colData: [{ content: RICH, src: PNG + VALUE, caption: RICH }, { content: RICH, src: PNG }] },
    { type: 'masthead', kicker: RICH, title: RICH, info: RICH, titleSize: VALUE, infoSize: VALUE, logoWidth: VALUE, dateAuto: false, dateText: RICH, fontFamily: VALUE },
    { type: 'article', title: RICH, content: RICH, fontSize: VALUE, fontFamily: VALUE },
    { type: 'wordart', content: RICH, fontSize: VALUE, align: VALUE, fontFamily: VALUE, waColor: VALUE, waGradient: true, waGradC1: VALUE, waGradC2: VALUE,
      waGradAngle: VALUE, waGradExtra: VALUE, waStroke: true, waStrokeColor: VALUE, waStrokeWidth: VALUE, waShadow: true, waShadowColor: VALUE,
      waShadowX: VALUE, waShadowY: VALUE, waShadowBlur: VALUE, wa3d: true, wa3dColor: VALUE, wa3dDepth: VALUE, waSpacing: VALUE, preset: VALUE }
  ].map(block => ({ ...common, ...block }));
};

/** 先生がふつうに作った通信。どの欄にも、初めの値とちがうものを入れてある */
const normalBlocks = () => [
  { type: 'masthead', src: PNG, kicker: '3年1組<br>学級通信', title: '<b>なかよし</b>', info: '山田小学校<br>担任', titleSize: 37.33, infoSize: 14.67, logoWidth: 60,
    dateAuto: false, dateText: '12月18日(金)', fontFamily: "'UD デジタル 教科書体 NP-R', 'Klee One', serif" },
  { type: 'schedule', cellOverrides: { homework_1: '音読', period_0_2: '図工\n絵の具', closed_4: '終業式' }, options: {
    showEvent: false, showMorning: true, showRecess: false, showAfterSchool: false, showHomework: true, showItems: true, showSaturday: true, closedDays: true, dateFirst: true, hideHours: false,
    hiddenPeriods: [6], displayMode: 'subjectUnit', dateSize: 'l', headerColor: '#fff2cc', tableStyle: 'letter',
    sizes: { subject: 16, sub: 8, list: 7.5, label: 14 }, rowHeight: 16, rowLabels: { homework: 'かだい' } },
    weekData: { days: week().days.map(({ reflection, reflectionStatus, ...day }) => day) } },
  { type: 'heading', content: 'A &amp; B の<span style="color: rgb(234, 67, 53);">お知らせ</span>', fontSize: 24, align: 'left', bold: false, color: '#1a73e8', bgColor: '#fef7e0', fontFamily: '' },
  { type: 'text', role: 'week-notes', content: `★タブレットは<b>毎日</b><br><font color="#ff0000" size="4">赤い字</font><ul><li>1つ目</li></ul><a href="https://example.com/a?b=1&amp;c=2">学校</a><ruby>漢字<rt>かんじ</rt></ruby> 5 &lt; 6<img src="${PNG}"><img src="https://example.com/a.png" width="120">`,
    fontSize: 16, align: 'right', bold: true, fontFamily: '', color: '', bgColor: '' },
  { type: 'image', src: PNG, width: 40, float: 'right', wrapText: 'となりの<b>字</b>', wrapAlign: 'center', wrapFontSize: 13.33, wrapFontFamily: '', wrapBold: true, wrapColor: '#188038', caption: '説明' },
  { type: 'gallery', images: [{ src: PNG, caption: '1枚目' }, { src: '', caption: '' }], columns: 3 },
  { type: 'columns', columns: 2, colData: [{ content: '左<table border="1"><colgroup><col width="72" span="5"><col width="280"></colgroup><tbody><tr><td style="text-align: center;">表</td></tr></tbody></table>', src: PNG, caption: '' }, { content: '右', src: '', caption: '' }], colRatio: '1:2' },
  { type: 'qrcode', url: 'https://example.com/form?id=1&x=2', qrSize: 300, label: 'アンケート' },
  { type: 'divider' },
  { type: 'article', title: '冬休み', content: '1行目<br>2行目', fontSize: 14, fontFamily: '', underline: false, numbered: false },
  { type: 'wordart', content: 'A<B', fontSize: 64, align: 'left', fontFamily: '', waColor: '#123456', waGradient: true, waGradC1: '#ff8c00', waGradC2: '#ff006e', waGradAngle: 45, waGradExtra: ',#ff8c00,#ffd700',
    waStroke: true, waStrokeColor: '#abcdef', waStrokeWidth: 5, waShadow: true, waShadowColor: '#888888', waShadowX: 7, waShadowY: 0, waShadowBlur: 30, wa3d: true, wa3dColor: '#c0392b', wa3dDepth: 9, waBgDark: true, waSpacing: 4 }
].map((block, i) => ({ id: `nwb-${i + 1}`, ...block, borderColor: '#1a73e8', borderRadius: 8, blockBgColor: '#e8f0fe' }));

test('保存した通信に命令が書いてあっても、開いただけで動く形にはならない', () => {
  const app = boot();
  app.NW._applyLoadedData({ blocks: hostileBlocks(), nextId: VALUE, mondayStr: MONDAY, scheduleData: week(RICH) });
  assert.equal(app.NW.blocks.length, hostileBlocks().length);
  assertHarmless(app.page, '編集画面');
  assert.match(app.page.textContent, /字太字/, '字まで消えている');
  assertHarmlessHtml(app.NW.buildClassroomHTML(), 'Classroom への書き出し');
  // ツールバーと表の onclick に入る番号は、いつもアプリが作ったもの
  assert.ok([...app.NW.blocks].every(block => /^nwb-\d+$/.test(block.id)));

  const wordart = app.NW.blocks.find(block => block.type === 'wordart');
  app.NW.openWordArtSettings(wordart.id);
  app.NW.openDecoration(wordart.id);
  app.NW.editSchedLabels(app.NW.blocks.find(block => block.type === 'schedule').id);
  assert.equal(app.asked.length, 3);
  app.asked.forEach(options => assertHarmlessHtml(options.html, options.title));
});

test('ふつうの通信は、開き直しても1字も変わらない', () => {
  const app = boot();
  const saved = normalBlocks();
  assert.deepEqual([...new Set(saved.map(block => block.type))].sort(), [...TYPES].sort(), '全部の種類を入れていない');
  assert.deepEqual(clone(app.NW.cleanBlocks_(clone(saved))), saved);
  assertHarmless(app.page, '編集画面');
});

test('アプリが作るブロックの欄は、どれも開き直したあとに残る', () => {
  // NW.addBlock に欄を足して NW_BLOCK_FIELDS_ に足し忘れると、ここで落ちる
  const app = boot({ nw_sched_labels_v1: { homework: 'かだい' } });
  for (const type of TYPES) {
    const made = app.NW.addBlock(type, null, type === 'schedule' ? { options: app.NW.schedLetterDefaults_() } : {});
    const { id, ...fields } = clone(made);
    const { id: newId, ...kept } = clone(app.NW.cleanBlocks_([clone(made)])[0]);
    assert.deepEqual(kept, fields, type);
    assert.notEqual(newId, id, '番号を振り直していない');
  }
});

test('古い通信に無い欄は、無いままにする（足りないと描けない欄だけ足す）', () => {
  const { NW } = boot();
  const old = type => clone(NW.cleanBlocks_([{ id: 'nwb-1', type }])[0]);
  assert.deepEqual(old('article'), { id: 'nwb-1', type: 'article' });
  assert.deepEqual(old('text'), { id: 'nwb-2', type: 'text', content: '' });
  assert.deepEqual(old('gallery'), { id: 'nwb-3', type: 'gallery', images: [], columns: 2 });
  assert.deepEqual(old('schedule'), { id: 'nwb-4', type: 'schedule', cellOverrides: {}, options: {} });
});

test('下書き・テンプレート・前の通信の字も、同じ点検を通る', () => {
  const stored = {
    nw_autosave: { blocks: hostileBlocks(), nextId: 50, mondayStr: MONDAY },
    nw_templates: [{ name: 'いつもの', blocks: hostileBlocks() }, { name: 'こわれた', blocks: { length: VALUE } }],
    nw_week_notes_v1: RICH,
    nw_masthead_v1: { kicker: RICH, title: RICH, info: RICH, titleSize: VALUE, infoSize: VALUE, logoWidth: VALUE },
    nw_sched_labels_v1: { homework: RICH, extra: RICH }
  };
  const draft = boot(stored);
  assert.equal(draft.NW.autoRestore(), true);
  assert.equal(draft.NW.blocks.length, hostileBlocks().length);
  assertHarmless(draft.page, '下書き');

  const template = boot(stored);
  template.NW.openTemplates();
  assertHarmlessHtml(template.asked[0].html, 'テンプレート一覧');
  template.NW.applyTemplate(0);
  assert.equal(template.NW.blocks.length, hostileBlocks().length);
  assertHarmless(template.page, 'テンプレート');

  const fresh = boot(stored);
  fresh.NW.buildLetterLayout_(week(RICH));
  assert.equal(fresh.NW.blocks.length, 7);
  assertHarmless(fresh.page, '新しい通信');
  assert.match(fresh.page.textContent, /字太字/, '前の通信の字を引きついでいない');
});

test('ドライブに置いた題字が画像でなければ、使わない', () => {
  const app = boot();
  app.NW.addBlock('masthead');
  app.reply('getNewsletterLogo', { success: true, dataUrl: PNG + VALUE });
  assert.equal(app.NW.blocks[0].src, '');
  assertHarmlessHtml(app.NW.buildClassroomHTML(), 'Classroom への書き出し');

  const usual = boot();
  usual.NW.addBlock('masthead');
  usual.reply('getNewsletterLogo', { success: true, dataUrl: PNG });
  assert.equal(usual.NW.blocks[0].src, PNG);
});

test('中身の読めないファイルを開いても、いま編集しているものは消えない', () => {
  const app = boot();
  app.NW.addBlock('text', null, { content: '書きかけの通信' });
  for (const data of [{}, { blocks: 'x' }, { blocks: [{ type: 'むかしの種類' }] }, 5, []]) {
    app.NW.doLoadFromSheet('file-1');
    app.reply('loadNewsletterData', { success: true, data });
    assert.equal(app.NW.blocks[0].content, '書きかけの通信');
    assert.match(app.toasts.at(-1)[1], /中身が見つかりません/);
  }
  // 一部だけ読めないときは、読めた分を出して、そのことを知らせる
  app.NW.doLoadFromSheet('file-1');
  app.reply('loadNewsletterData', { success: true, jsonString: JSON.stringify({ blocks: [{ type: 'むかしの種類' }, null, { type: 'text', content: '本文' }] }) });
  assert.deepEqual([...app.NW.blocks].map(block => block.content), ['本文']);
  assert.deepEqual([...app.toasts.at(-1)], ['warning', '読み込みました。読めないところが 2 か所あったので、そこは出していません。']);
});

test('本文に貼りつけた写真も、この端末には残さない（字は残す）', () => {
  const photo = '<img src="data:image/jpeg;base64,PHOTO">';
  const app = boot();
  app.NW.addBlock('text', null, { content: '運動会' + photo + 'の写真', role: 'week-notes' });
  app.NW.addBlock('gallery', null, { images: [{ src: PNG, caption: '走る' + photo }] });
  app.NW.addBlock('masthead', null, { title: '通信' + photo });
  app.NW.writeDraft_();
  app.NW.saveMastheadMemory_(app.NW.blocks[2]);
  app.answer = { isConfirmed: true, value: 'いつもの' };
  app.NW.saveAsTemplate();
  return Promise.resolve().then(() => {
    assert.deepEqual([...app.box.keys()].sort(), ['nw_autosave', 'nw_masthead_v1', 'nw_templates', 'nw_week_notes_v1']);
    for (const [key, value] of app.box) assert.doesNotMatch(value, /PHOTO|base64/, `${key} に写真が残っている`);
    assert.equal(app.box.get('nw_week_notes_v1'), '運動会の写真');
    assert.match(app.NW.blocks[0].content, /PHOTO/, '編集中の写真まで消している');

    const again = boot(Object.fromEntries(app.box));
    again.NW.autoRestore();
    assert.equal(again.NW.blocks[0].content, '運動会の写真');
    assert.match(again.toasts.at(-1)[1], /入れ直してください/);
  });
});

test('写真を入れ直してほしいことは、写真を落とした下書きを開いたときに、1回だけ知らせる', () => {
  const draft = blocks => {
    const app = boot();
    blocks.forEach(([type, fields]) => app.NW.addBlock(type, null, fields));
    app.NW.writeDraft_();
    return app;
  };
  const reopen = app => {
    const next = boot(Object.fromEntries(app.box));
    next.NW.autoRestore();
    next.notice = next.toasts.some(toast => /入れ直してください/.test(toast[1]));
    next.NW.writeDraft_();
    return next;
  };
  const pasted = reopen(draft([['text', { content: '運動会<img src="data:image/jpeg;base64,PHOTO">' }]]));
  assert.equal(pasted.notice, true, '本文に貼りつけた写真のことを知らせていない');
  assert.equal(reopen(pasted).notice, false, '開くたびに言っている');
  assert.equal(reopen(draft([['text', { content: '写真の無い通信' }]])).notice, false);

  // 題字の行に貼りつけた写真も同じ。「題字の画像を入れ直して」（ロゴのこと）とは言わない
  const title = reopen(draft([['masthead', { title: '通信<img src="data:image/png;base64,PHOTO">' }]]));
  assert.equal(title.notice, true);
  title.NW.restoreLogo_();
  title.reply('getNewsletterLogo', { success: true, dataUrl: '' });
  assert.ok(!title.toasts.some(toast => /題字の画像/.test(toast[1])));
});

test('知らないタグは外すが、行の切れ目と飾りは残す', () => {
  const { NW } = boot();
  assert.equal(NW.cleanRich_('<details open><summary>雨のときは</summary>体育館</details><x-note style="color: red;" onclick="pwn()">熱：<b>なし</b></x-note>'),
    '<div><div>雨のときは</div>体育館</div><span style="color: red;">熱：<b>なし</b></span>');
});

test('数えきれないほどブロックの入ったファイルを開いても、画面が止まらない（出していない数を知らせる）', () => {
  const app = boot();
  app.NW._applyLoadedData({ blocks: Array.from({ length: 8000 }, () => ({ type: 'divider' })), nextId: 1, mondayStr: MONDAY });
  assert.equal(app.NW.blocks.length, 500);
  assert.match(app.toasts.at(-1)[1], /7500 か所/);
});

test('XML に入れられない字があっても、PDF・画像にできる形になる', () => {
  const app = boot();
  assert.equal(app.run(`nwXmlSafe_('<p>1行目\\u000B2行目<!-- 注--釈 --></p>\\n\\t<b>\\uFFFE字</b>')`), '<p>1行目 2行目</p>\n\t<b> 字</b>');
  // 抜けたまま投稿しない
  assert.match(source, /NW\.captureNewsletter_ = [\s\S]*?querySelector\('img\[src\^="http" i\]'\)\) \{\s+cleanup\(\);\s+reject\(/);
});

test('前の版でテンプレートといっしょに端末へ残った写真は、学級通信を開いたときに落とす', () => {
  const blocks = [{ type: 'text', content: '毎週の<b>お知らせ</b><img src="data:image/jpeg;base64,PHOTO">' }];
  const app = boot({ nw_templates: [{ name: 'いつもの', blocks, createdAt: '2026-04-01' }, { name: '字だけ', blocks: [{ type: 'text', content: '字' }] }] });
  app.NW.dropPhotosFromTemplates_();
  assert.doesNotMatch(app.box.get('nw_templates'), /PHOTO|base64/);
  app.NW.applyTemplate(0);
  assert.equal(app.NW.blocks[0].content, '毎週の<b>お知らせ</b>');
  assert.equal(JSON.parse(app.box.get('nw_templates'))[1].blocks[0].content, '字');
  assert.match(source, /NW\.init = function[\s\S]*?NW\.dropPhotosFromTemplates_\(\);[\s\S]*?NW\.initialized = true;/);

  const broken = boot({ nw_templates: '[{"name":"data:image' }); // 読めない控えがあっても、学級通信は開ける
  broken.NW.dropPhotosFromTemplates_();
});

test('題字の画像が入っていない通信やテンプレートを開いたら、いつもの題字を入れる', () => {
  const blocks = [{ type: 'masthead', src: '', title: 'なかよし' }];
  const opened = boot();
  opened.NW._applyLoadedData({ blocks, nextId: 5, mondayStr: MONDAY });
  const applied = boot({ nw_templates: [{ name: 'いつもの', blocks }] });
  applied.NW.applyTemplate(0);
  for (const app of [opened, applied]) {
    app.reply('getNewsletterLogo', { success: true, dataUrl: PNG });
    assert.equal(app.NW.blocks[0].src, PNG);
  }
});

test('中身の無いテンプレートを選んでも、いま編集しているものは消えない', () => {
  const app = boot({ nw_templates: [{ name: 'こわれた', blocks: null }] });
  app.NW.addBlock('text', null, { content: '書きかけの通信' });
  app.NW.applyTemplate(0);
  assert.equal(app.NW.blocks[0].content, '書きかけの通信');
  assert.equal(app.toasts.at(-1)[0], 'error');
});

test('下書きの対象週が日付でなければ使わない', () => {
  for (const [mondayStr, expected] of [[MONDAY, MONDAY], [VALUE, undefined]]) {
    const app = boot({ nw_autosave: { blocks: [{ type: 'text', content: '字' }], nextId: 2, mondayStr } });
    app.NW.mondayStr = undefined;
    app.NW.autoRestore();
    assert.equal(app.NW.mondayStr, expected);
  }
});

test('1年生の予定を読みこむと、学年を先に読んで、表をひらがなで組む', () => {
  const app = boot();
  app.STATE.mondayStr = MONDAY;
  app.NW.addBlock('schedule', null, { options: app.NW.schedLetterDefaults_() });
  app.NW.loadScheduleData();
  app.reply('getNewsletterData', { ...week(), grade: '1' });
  assert.match(app.page.textContent, /12\/21\(げつ\)[^]*しゅくだい/);
});

test('「予定を読込」は、手元にある週なら待たずに表へ入れ、いまの週案とちがっていたときだけ入れ直す', () => {
  const start = () => {
    const app = boot();
    app.STATE.mondayStr = MONDAY;
    app.STATE.gradeKnown = true;
    app.NW.addBlock('schedule');
    app.run(`p2CacheWeek(${JSON.stringify({ ...week('国語'), mondayDateStr: MONDAY, revision: 'r1' })});`);
    app.NW.loadScheduleData();
    assert.match(app.page.textContent, /国語/);
    app.texts = () => app.toasts.map(([, text]) => text);
    assert.deepEqual(app.texts(), ['週案データを読み込みました']);
    return app;
  };
  const same = start();
  const [table] = same.page.querySelectorAll('table');
  same.reply('getNewsletterData', { ...week('国語'), sheetName: 'データベース' });
  assert.ok(same.page.querySelectorAll('table')[0] === table, '同じなら、作り直さない');
  assert.equal(same.toasts.length, 1);

  const changed = start();
  changed.reply('getNewsletterData', week('算数'));
  assert.doesNotMatch(changed.page.textContent, /国語/);
  assert.match(changed.page.textContent, /算数/);
  assert.equal(changed.texts()[1], '週案が変わっていたので、いまの内容に入れ直しました');

  const moved = start(); // 答えを待つあいだに、ほかの週へ移った
  moved.NW.navWeek(1);
  moved.reply('getNewsletterData', week('算数'));
  assert.match(moved.page.textContent, /国語/);
});

test('週案に書いて、まだ保存できていない・いま保存したばかりの内容は、おそく届いた前の予定で上書きしない', () => {
  const app = boot();
  app.STATE.gradeKnown = true;
  app.NW.addBlock('schedule');
  app.run(`p2ApplyWeekData(${JSON.stringify({ ...week('国語'), mondayDateStr: MONDAY, revision: 'r1' })}); STATE.mondayStr = '${MONDAY}'; toggleEditMode();`);
  app.STATE.weekData.days[0].items = '体操服';
  app.run('saveWeeklyPlan();');
  app.inflight.splice(app.inflight.findIndex(call => call.name === 'saveWeeklyPlanDataProtected'), 1)[0].handlers.fail(new Error('NetworkError'));
  app.toasts.length = 0;
  const texts = () => app.toasts.map(([, text]) => text);

  app.NW.loadScheduleData();
  app.reply('getNewsletterData', week('国語'));
  assert.match(app.page.textContent, /体操服/, '保存できていないあいだ');
  assert.deepEqual(texts(), ['週案データを読み込みました']);

  app.NW.loadScheduleData();
  app.clock.advance(3000); // 読んでいるあいだに、送り直した
  app.reply('saveWeeklyPlanDataProtected', { success: true, updatedCount: 1, message: '保存しました', revision: 'r2', days: app.STATE.weekData.days });
  app.reply('getNewsletterData', week('国語'));
  assert.match(app.page.textContent, /体操服/, '読んでいるあいだに保存した');

  app.NW.loadScheduleData(); // 保存のあとで読んだ
  app.reply('getNewsletterData', week('算数'));
  assert.doesNotMatch(app.page.textContent, /体操服/);
});

test('学年がまだ分からないときは、手元の週を先に入れない（1年生の表が漢字で出てしまう）', () => {
  const app = boot();
  app.STATE.mondayStr = MONDAY;
  app.STATE.gradeKnown = false;
  app.NW.addBlock('schedule');
  app.run(`p2CacheWeek(${JSON.stringify({ ...week('国語'), mondayDateStr: MONDAY, revision: 'r1' })});`);
  app.NW.loadScheduleData();
  assert.doesNotMatch(app.page.textContent, /国語/);
  app.reply('getNewsletterData', week('国語'));
  assert.match(app.page.textContent, /国語/);
});

test('「いつもの学級通信」と、予定の表のある形は、いつも、いまの週案から組む（前の週や学級の予定を使い回さない）', () => {
  for (const preset of ['letter', 'schedule']) {
    const app = boot();
    app.STATE.mondayStr = MONDAY;
    app.STATE.gradeKnown = true;
    app.NW.quickStart(preset);
    app.reply('getNewsletterData', week('国語'));
    assert.match(app.page.textContent, /国語/);
    app.NW.quickStart(preset);
    assert.doesNotMatch(app.page.textContent, /国語/, 'まだ確かめていない予定は、出さない');
    app.reply('getNewsletterData', week('算数'));
    assert.match(app.page.textContent, /算数/);
    app.run(`p2CacheWeek(${JSON.stringify({ ...week('理科'), mondayDateStr: MONDAY, revision: 'r1' })});`);
    app.NW.quickStart(preset);
    assert.match(app.page.textContent, /理科/, '手元にある週なら、待たずに入る');
  }
  const plain = boot();
  plain.STATE.mondayStr = MONDAY;
  plain.NW.quickStart('basic');
  assert.ok(!plain.inflight.some(call => call.name === 'getNewsletterData'), '予定の表が無ければ、読まない');
});

test('ほかの学級の予定は、表に入れない。画面をその学級にそろえてから、読み込み直してもらう', () => {
  const app = boot();
  app.STATE.mondayStr = MONDAY;
  app.STATE.multiClass = { enabled: true, activeSheet: 'データベース', classes: [] };
  app.NW.addBlock('schedule');
  app.NW.loadScheduleData();
  app.reply('getNewsletterData', { ...week('算数'), sheetName: 'データベース_5の1' });
  assert.doesNotMatch(app.page.textContent, /算数/);
  assert.ok(app.inflight.some(call => call.name === 'getMultiClassSettings'));
});

test('先生の振り返りは、下書きにも保存する通信にも入れない', async () => {
  const app = boot();
  app.STATE.mondayStr = MONDAY;
  app.NW.loadScheduleData();
  app.reply('getNewsletterData', week());
  app.answer = { isConfirmed: true, value: '12月' };
  app.NW.saveToSheet();
  await Promise.resolve();
  const saved = app.inflight.find(call => call.name === 'saveNewsletterData').args[2];
  app.NW.writeDraft_();
  for (const text of [saved, app.box.get('nw_autosave')]) {
    assert.match(text, /国語/, '予定が入っていない');
    assert.doesNotMatch(text, /振り返り|記入済み/);
  }
});

test('見出しやラベルの「&」は、保存の題や設定の画面でも「&」と出る', async () => {
  const app = boot();
  app.NW.addBlock('heading', null, { content: 'A &amp; B&nbsp;の<b>お知らせ</b>' });
  app.NW.addBlock('qrcode', null, { url: 'https://example.com', label: 'A &amp; <b>B</b>' });
  app.NW.saveToSheet();
  assert.equal(app.asked[0].inputValue.replace('&nbsp;', ' '), 'A & B のお知らせ'); // &nbsp; は tiny-dom が読めない

  const qr = app.NW.blocks[1];
  const change = async label => { app.answer = { isConfirmed: true, value: { url: qr.url, qrSize: 200, label } }; app.NW.editQrCode(qr.id); await Promise.resolve(); };
  await change('A & B');
  assert.match(app.asked[1].html, /id="swalQrLabel"[^>]* value="A &amp; B"/);
  assert.equal(qr.label, 'A &amp; <b>B</b>', '直していないのに飾りが消えた');
  await change('5 < 6');
  assert.equal(qr.label, '5 &lt; 6', '打った字が HTML として入っている');
});

test('通信の中身を入れかえる所は、どれも点検を通っている', () => {
  const right = [...source.matchAll(/\bNW\.blocks = ([^;]+);/g)].map(match => match[1]);
  const known = /^(\[\]|blocks|snap\.blocks|NW\.blocks\.filter\(.*)$/s; // blocks は NW.cleanBlocks_() の結果
  assert.deepEqual(right.filter(value => !known.test(value)), []);
  assert.equal(right.filter(value => value === 'blocks').length, 3, '開く・下書き・テンプレートの3か所');
  assert.equal((source.match(/var blocks = NW\.cleanBlocks_\(/g) || []).length, 3);
  // 端末に覚えておいた字を、点検せずに使っていない
  for (const line of source.split('\n').filter(text => /localStorage\.getItem\(/.test(text))) {
    // nw_post_format（投稿の形）は、決まった選択肢と比べるだけなので画面には入らない
    assert.match(line, /nwPick_\(|NW\.cleanRich_\(|'nw_autosave'|'nw_templates'|'nw_post_format'/, line.trim());
  }
});
