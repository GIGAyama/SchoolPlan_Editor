// スプレッドシートのマスに書かれた文字が、画面でプログラムとして動かないことの確認。
//
// マスには先生のほかに、AIや共有している相手も文字を書ける。タスクの「優先度」「期日」や
// 単元マスタの「教科」は、書かれた文字がそのまま画面の HTML に入っていて、
// <img src=x onerror="…"> と書くと、開いた先生の権限でその中身が動いた。
//
// onclick="…" の中は特に落とし穴で、&#39; に直しても守られない。ブラウザが属性を
// 読むときに ' へ戻してから、JavaScript として読むため。escJsArg を使うこと。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bootClient, makeDays, setWeek, scriptBody } from './helpers/webapp-sandbox.mjs';
import { createWorld, callFunction, createTeacher, serialFromYmd } from './helpers/gas-runtime.mjs';

const CLIENT_FILES = fs.readdirSync('.').filter(f => /^App_Js_.*\.html$/.test(f));

const HOSTILE = [
  `<img src=x onerror="pwn()">`,
  `'); pwn(); ('`,
  `"); pwn(); ("`,
  `&quot;); pwn(); (&quot;`,
  `&#39;); pwn(); (&#39;`,
  `\\'); pwn(); //`,
  `\\"); pwn(); //`,
  `</script><script>pwn()</script>`,
  '改行\nを含む\r\n文',
  '\u2028と\u2029',
  '`${pwn()}`',
  'ふつうの文字 A&B 1<2'
];

/** ブラウザが属性の値を読むときの、文字参照の戻しかた。 */
const decodeAttribute = value => value.replace(/&(amp|lt|gt|quot|#39);/g,
  (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name]);

/** 開始タグの属性を、HTML の決まりどおりに読む（"…" の中の > や ' では区切らない）。 */
function startTags(html) {
  const tags = [];
  const re = /<([a-zA-Z][^\s/>]*)((?:\s+[^\s=>"'/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?|\s*\/)*)\s*>/g;
  for (const m of html.matchAll(re)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([^\s=>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[a[1].toLowerCase()] = decodeAttribute(a[2] ?? a[3] ?? a[4]);
    }
    tags.push({ name: m[1].toLowerCase(), attrs });
  }
  return tags;
}

/** タグを除いて、画面に見える文字にする。 */
const visibleText = html => decodeAttribute(html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' '));

test('escAttr / escJsArg は、どんな文字も「ただの文字」のまま渡す', () => {
  const c = bootClient();
  const { escAttr, escJsArg } = c.context;
  for (const text of HOSTILE) {
    assert.doesNotMatch(escAttr(text), /["'<>]/);
    assert.equal(decodeAttribute(escAttr(text)), text);

    const tags = startTags(`<button onclick="open(${escJsArg(text)}, 1)">`);
    assert.equal(tags.length, 1);
    const got = [];
    new Function('open', 'pwn', tags[0].attrs.onclick)((...args) => got.push(args), () => assert.fail('動いた: ' + text));
    assert.deepEqual(got, [[text, 1]]);
  }
  assert.equal(escJsArg(null), escJsArg(''));
  assert.equal(escJsArg(undefined), escJsArg(''));
});

test('タスクの一覧とサイドバーは、マスの文字を文字として出す', () => {
  for (const text of HOSTILE) {
    const c = bootClient();
    setWeek(c, '2026/08/17', makeDays());
    c.run(scriptBody('App_Js_11_Task.html')); // 足場が空にしている renderWeeklyTaskPanel も、本物に戻る
    const nodes = {};
    c.context.document.getElementById = id => (nodes[id] = nodes[id] || {
      style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
      innerHTML: '', textContent: '', className: '', checked: true
    });
    const task = {
      id: text, content: text, resource: text, dueDate: text, source: text,
      status: '未着手', priority: text, memo: text
    };
    c.STATE.allTaskData = [task, { ...task, status: '進行中' }, { ...task, status: '完了' }];
    c.STATE.taskDataLoaded = true;

    for (const mode of ['list', 'card']) {
      c.STATE.taskViewMode = mode;
      c.run('renderTaskList()');
      check(nodes.taskListContainer.innerHTML, `一覧（${mode}）`);
    }
    c.run('renderWeeklyTaskPanel()');
    check(nodes.sidebarTaskList.innerHTML, 'サイドバー');

    function check(html, where) {
      assert.ok(html.length > 100, `${where}: 描かれていません`);
      const tags = startTags(html);
      assert.ok(!tags.some(t => t.name === 'img' || t.name === 'script'), `${where}: 「${text}」がタグになっています`);
      assert.ok(visibleText(html).includes(text), `${where}: 「${text}」が文字として見えません`);
      const calls = tags.filter(t => t.attrs.onclick).map(t => t.attrs.onclick);
      assert.ok(calls.length > 0);
      for (const js of calls) {
        const got = [];
        const spy = name => (...args) => got.push([name, args[0]]);
        const names = ['cycleTaskStatus', 'postponeTask', 'showEditTaskInput', 'deleteTaskById', 'insertTaskIntoSelectedCell'];
        new Function(...names, 'pwn', js)(...names.map(spy), () => assert.fail(`${where}: 「${text}」が動きました`));
        assert.equal(got.length, 1);
        assert.equal(got[0][1], text, `${where}: ${got[0][0]} に渡る番号が変わっています`);
      }
    }
  }
});

// 週案のマスに、リンクとして書ける形で書かれたもの。[資料](https://a/https://b/…) は、
// URL の中の URL がもう一度リンクになり、href の途中で属性が終わっていた。
const HOSTILE_LINKS = [
  `[資料](https://a/https://b/onpointerover=pwn()//)`,
  `[予定表](https://a/https://b/style='animation-name:spin;animation-duration:1s'onanimationstart='pwn()'/)`,
  `[https://a/onclick=pwn()](https://b/https://c/onclick=pwn())`,
  `https://a/"onclick="pwn()"x="`,
  `[資料](https://a/"onclick="pwn()"x=")`,
  `https://a/[資料](https://b/https://c/onclick=pwn())`
];

test('週案のマスの文字は、リンクにしてもプログラムにならない', () => {
  const c = bootClient();
  const { linkify, escHtml, renderPeriodView } = c.context;
  for (const text of [...HOSTILE, ...HOSTILE_LINKS]) {
    for (const html of [
      linkify(escHtml(text).replace(/\n/g, '<br>')),
      renderPeriodView({ subject: text, unit: text, content: text }),
      renderPeriodView({ subject: text, unit: text, content: `${text}\n─── タスク ───\n${text}` })
    ]) {
      for (const { name, attrs } of startTags(html)) {
        assert.ok(['a', 'span', 'br', 'div'].includes(name), `「${text}」が <${name}> になっています`);
        for (const [key, value] of Object.entries(attrs)) {
          assert.ok(['href', 'target', 'rel', 'class', 'onclick', 'title', 'aria-hidden'].includes(key),
            `「${text}」から属性 ${key} が生まれています`);
          if (key === 'onclick') assert.equal(value, 'event.stopPropagation()');
          if (key === 'href') assert.match(value, /^https?:\/\//);
        }
      }
      // 属性の外に、引用符の余りが残っていない（タグの読みちがいを見のがさないため）
      assert.doesNotMatch(html.replace(/="[^"]*"/g, ''), /"/, `「${text}」で属性が途中で終わっています`);
    }
  }
});

test('ふつうのリンクは、今までどおりに出る', () => {
  const { linkify } = bootClient().context;
  const a = (url, text) => `<a href="${url}" target="_blank" rel="noopener noreferrer" class="cell-link" onclick="event.stopPropagation()">`
    + `${text}<span class="material-symbols-outlined cell-link-icon">open_in_new</span></a>`;
  const u = 'https://example.com/a?x=1&amp;y=2';
  assert.equal(linkify(''), '');
  assert.equal(linkify('文字だけ'), '文字だけ');
  assert.equal(linkify(u), a(u, u));
  assert.equal(linkify(`資料 ${u} を見る<br>${u}`), `資料 ${a(u, u)} を見る<br>${a(u, u)}`);
  assert.equal(linkify(`前[資料](${u})後`), `前${a(u, '資料')}後`);
  assert.equal(linkify(`[資料1](${u})[資料2](${u})${u}`), a(u, '資料1') + a(u, '資料2') + a(u, u));
  assert.equal(linkify(`src=${u}`), `src=${u}`, '「=」のすぐ後ろは、今までもリンクにしていない');
  // 表示テキストが URL のときや、URL の中に URL があるときも、リンクは1つ
  assert.equal(linkify(`[${u}](${u})`), a(u, u));
  assert.equal(linkify('[控え](https://web.archive.org/web/2026/https://example.com/)'),
    a('https://web.archive.org/web/2026/https://example.com/', '控え'));
});

test('印刷する紙にも、マスの文字は文字として出る', () => {
  for (const layout of ['standard', 'compact']) {
    for (const text of HOSTILE) {
      const c = bootClient({ extraFiles: ['App_Js_03_Print.html'] });
      const days = makeDays();
      for (const day of days) {
        for (const key of ['holiday', 'event', 'preclass', 'morning', 'recess1', 'recess2', 'afterschool', 'homework', 'items']) day[key] = text;
        day.periods = day.periods.map(() => ({ subject: text, unit: text, content: text }));
      }
      setWeek(c, '2026/08/17', days);
      Object.assign(c.STATE.weekData, { weekNum: text, weekSummary: text });
      c.STATE.allTaskData = [{ id: text, content: text, resource: text, dueDate: '', source: text, status: '未着手', priority: text, memo: text }];
      c.STATE.hoursSummaryData = [{ subject: text, weekly: 1, cumulative: 1, standard: 1, percent: 1 }];

      let written = '';
      const element = c.context.document.createElement('div');
      const frameDocument = { open() {}, close() {}, write(html) { written += html; } };
      c.context.document.getElementById = id => (id !== 'printFrame' ? null
        : Object.assign(Object.create(element), { style: {}, contentWindow: { document: frameDocument } }));
      c.context.document.createElement = () => Object.assign(Object.create(element), { style: {} });
      c.run(`printWeeklyPlanExec({ layout: '${layout}', todo: true, hours: true, summary: true })`);

      assert.ok(written.includes('週間指導計画簿'), `${layout}: 印刷の文書が作られていません`);
      const body = written.slice(written.indexOf('<body>'));
      assert.ok(visibleText(body).includes(`第${text}週`), `${layout}: 週番号の「${text}」が文字として見えません`);
      const names = new Set(startTags(body).map(t => t.name));
      assert.ok(!names.has('img') && !names.has('script'), `${layout}: 「${text}」がタグになっています`);
    }
  }
});

test('単元を選ぶ画面も、単元マスタのマスの文字を文字として出す', () => {
  for (const text of HOSTILE) {
    const c = bootClient();
    setWeek(c, '2026/08/17', makeDays());
    c.context.document.querySelector = () => ({ value: '国語' });
    c.STATE.masterData = { subjects: ['国語'], masterMap: { 国語: [{ unitName: text, totalHours: text }] } };
    const shown = [];
    c.context.Swal.fire = options => { shown.push(options); return Promise.resolve({}); };
    c.run('openUnitPickerBasic(0, 0)');
    assert.equal(shown.length, 1);
    const tags = startTags(shown[0].html);
    assert.ok(!tags.some(t => t.name === 'img' || t.name === 'script'), `「${text}」がタグになっています`);
    assert.ok(visibleText(shown[0].html).includes(`${text}（${text}時間）`), `「${text}」が文字として見えません`);
  }
});

test('教科や学習活動のマスが数だけでも、画面は止まらない', () => {
  const c = bootClient();
  const box = { style: {}, innerHTML: '' };
  c.context.document.getElementById = () => box;
  c.run('positionSuggestBox = function () {};');
  c.STATE.masterData = { subjects: ['国語', 5, '算数'], masterMap: {} };
  c.context.onSubjectInput({ value: '5', dataset: { day: '0', period: '0' }, classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {}, getAttribute: () => null });
  assert.equal(visibleText(box.innerHTML), '5');
  assert.equal(c.context.isFreeContent(12), false);
  assert.match(c.context.renderPeriodView({ subject: '国語', unit: 3, content: 12 }), />12</);
});

test('保存した学級通信の一覧は、対象週を日付の文字で返す', () => {
  const world = createWorld({ scriptProps: { sp_sharedDeployment: 'true' } });
  world.now = Date.parse('2026-11-18T10:30:00+09:00');
  const teacher = createTeacher(world, 'teacher-a@example.com');
  callFunction(world, teacher.email, 'saveNewsletterData', ['11月の通信', '2026/11/16', JSON.stringify({ blocks: [], nextId: 1 })]);
  const { value } = callFunction(world, teacher.email, 'getNewsletterSaveList', []);
  assert.deepEqual(value.list.map(item => [item.title, item.mondayStr]), [['11月の通信', '2026/11/16']]);

  // 保存した日のマスが日付として読めなくても、ほかの通信まで出なくなることはない
  callFunction(world, teacher.email, 'saveNewsletterData', ['12月の通信', '2026/12/14', JSON.stringify({ blocks: [], nextId: 1 })]);
  const { grid } = teacher.sheet('学級通信データ');
  grid[1][2] = 'きのう';
  assert.deepEqual(callFunction(world, teacher.email, 'getNewsletterSaveList', []).value.list.map(item => [item.title, item.savedAt]),
    [['12月の通信', '2026/11/18 10:30'], ['11月の通信', 'きのう']]);
});

test('onclick などの中に、引用符で囲んだ値をじかに書いていない', () => {
  // 画面側の番号（曜日・校時・通信のブロック番号）だけは、アプリが作るので引用符のままでよい
  const APP_MADE = /^(dayIdx|pIdx|targetId|block\.id|bid|field|kv\[0\])$/;
  const offenders = [];
  let handlers = 0;
  for (const file of CLIENT_FILES) {
    const source = fs.readFileSync(file, 'utf8');
    for (const [i, line] of source.split('\n').entries()) {
      if (/^\s*(\*|\/\/)/.test(line)) continue; // 説明文の中の悪い例は数えない
      for (const m of line.matchAll(/\bon[a-z]+="(.*)$/g)) {
        handlers++;
        const rest = m[1];
        // 文字列の連結: \'' + 値 + '\'   ／   テンプレート: '${値}'
        const values = [...rest.matchAll(/\\'' \+ (.+?) \+ '\\'/g), ...rest.matchAll(/'\$\{(.+?)\}'/g)].map(v => v[1]);
        for (const value of values) {
          if (!APP_MADE.test(value.trim())) offenders.push(`${file}:${i + 1}  ${value}`);
        }
      }
    }
  }
  assert.ok(handlers > 100, '検査が onclick を見つけられていません');
  assert.deepEqual(offenders, [], 'escJsArg() を使ってください（引用符はいらない）');
});

test('サーバーのエラー文を、HTML としてじかに入れていない', () => {
  // エラー文には、読めなかったマスの文字が入ることがある（showToast は textContent なので安全）
  const offenders = [];
  for (const file of CLIENT_FILES) {
    for (const [i, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
      if (!/innerHTML|html:|html \+=/.test(line)) continue;
      for (const m of line.matchAll(/\+\s*\(?\s*((?:res|data|e|result|preview)\.(?:error|message))\b/g)) {
        offenders.push(`${file}:${i + 1}  ${m[1]}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'escHtml() を通してください');
});

test('タスクのマスに日付や数値が入っていても、文字で届く', () => {
  const world = createWorld({ scriptProps: { sp_sharedDeployment: 'true' } });
  world.now = Date.parse('2026-11-18T10:30:00+09:00');
  const teacher = createTeacher(world, 'teacher-a@example.com');
  callFunction(world, teacher.email, 'getTasksFromWebApp', []); // シートを用意させる
  const sheet = teacher.sheet('タスク');
  const date = serialFromYmd(2026, 11, 20);
  // シートで直接打つと、「10/15」は日付、「3」は数値になる
  world.google.writeValues(sheet, 2, 1, [
    ['tsk_1', 'ふつうのタスク', '画用紙', '2026-11-20', '手動追加', '未着手', '高', 'メモ'],
    ['7', '10/15', '3', '11/20', '2', '進行中', '1', '9:00']
  ], 'USER_ENTERED');
  assert.equal(typeof sheet.grid[2][0], 'number', '前提: 番号が数値になっている');
  assert.equal(typeof sheet.grid[2][1], 'number', '前提: 内容が日付になっている');

  const res = callFunction(world, teacher.email, 'getTasksFromWebApp', []);
  assert.equal(res.dateInReturn, false, '日付のまま返すと、画面には null が届きます');
  assert.equal(res.value.tasks.length, 2);
  for (const task of res.value.tasks) {
    for (const [key, value] of Object.entries(task)) assert.equal(typeof value, 'string', `${key} が文字ではありません`);
  }
  assert.equal(res.value.tasks[0].dueDate, '2026-11-20');
  assert.equal(res.value.tasks[1].dueDate, '2026-11-20');
  assert.equal(res.value.tasks[1].id, '7');
  assert.equal(sheet.grid[2][3], date, '読んだだけでマスを書きかえています');

  // 数値の番号のタスクも、画面のボタンから動かせる
  assert.equal(callFunction(world, teacher.email, 'updateTaskStatusFromWebApp', ['7', '完了']).value.success, true);
  assert.equal(sheet.grid[2][5], '完了');
});

test('数や日付に見えるメモも、見えているとおりに出て、ほかの欄を直しても変わらない', () => {
  // シートは「1/15」を日付、「30」を数として持つ。列に日付が1つあると「30」まで
  // 「1900/01/29」と出て、優先度を直しただけで、その文字がシートに書かれていた。
  const world = createWorld({ scriptProps: { sp_sharedDeployment: 'true' } });
  world.now = Date.parse('2026-11-18T10:30:00+09:00');
  const teacher = createTeacher(world, 'teacher-a@example.com');
  const call = (name, ...args) => callFunction(world, teacher.email, name, args).value;
  call('getTasksFromWebApp'); // シートを用意させる
  const sheet = teacher.sheet('タスク');
  const row = (id, memo) => [id, 'ようす', '', '2026-11-20', '手動追加', '未着手', '中', memo];
  world.google.writeValues(sheet, 2, 1,
    [row('tsk_1', '1/15'), row('tsk_2', '30'), row('tsk_3', '8:15'), row('tsk_4', '')], 'USER_ENTERED');
  // 時刻まで入った日付（「2027/1/15 16:00」と打ったマス）
  sheet.grid[4][7] = serialFromYmd(2027, 1, 15) + 16 / 24;
  world.google.setCellFormat(sheet, 5, 8, { type: 'DATE_TIME' });
  const stored = JSON.stringify(sheet.grid.map(line => line[7]));

  const tasks = call('getTasksFromWebApp').tasks;
  assert.deepEqual(tasks.map(task => task.memo), ['1/15', '30', '8:15', '2027/01/15 16:00:00']);

  // 編集の画面は、さわっていない欄も今の文字のまま送ってくる
  for (const task of tasks) {
    const { content, resource, dueDate, memo } = task;
    assert.equal(call('updateTaskFromWebApp', task.id, { content, resource, dueDate, priority: '高', memo }).success, true);
  }
  assert.equal(JSON.stringify(sheet.grid.map(line => line[7])), stored, 'さわっていないメモが、シートで変わっています');
  assert.deepEqual(call('getTasksFromWebApp').tasks.map(task => [task.memo, task.priority]),
    [['1/15', '高'], ['30', '高'], ['8:15', '高'], ['2027/01/15 16:00:00', '高']]);

  // 直した欄は、書きかわる
  call('updateTaskFromWebApp', 'tsk_2', { content: '画用紙を注文', memo: '30枚' });
  assert.deepEqual(sheet.grid[2].slice(1, 8), ['画用紙を注文', '', serialFromYmd(2026, 11, 20), '手動追加', '未着手', '高', '30枚']);
});

test('番号が日付や数に変わっているタスクも、画面のボタンから動かせる', () => {
  // AI や先生がシートに「1-1」と書いた番号は、日付になる。一覧には出るのに
  // 「対象のタスクが見つかりませんでした」となり、どのボタンも効かなかった。
  for (const order of [['1-1', '3', 'TRUE', 'tsk_a'], ['tsk_a', 'TRUE', '3', '1-1']]) {
    const world = createWorld({ scriptProps: { sp_sharedDeployment: 'true' } });
    world.now = Date.parse('2026-11-18T10:30:00+09:00');
    const teacher = createTeacher(world, 'teacher-a@example.com');
    const call = (name, ...args) => callFunction(world, teacher.email, name, args).value;
    call('getTasksFromWebApp');
    const sheet = teacher.sheet('タスク');
    world.google.writeValues(sheet, 2, 1,
      order.map(id => [id, id + 'のタスク', '', '', '', '未着手', '中', '']), 'USER_ENTERED');
    const ids = call('getTasksFromWebApp').tasks.map(task => task.id);
    assert.equal(ids.length, 4);

    ids.forEach(id => assert.equal(call('updateTaskStatusFromWebApp', id, '進行中').success, true, id));
    ids.forEach(id => assert.equal(call('updateTaskFromWebApp', id, { memo: '見た' }).success, true, id));
    assert.deepEqual(call('getTasksFromWebApp').tasks.map(task => [task.id, task.status, task.memo]),
      ids.map(id => [id, '進行中', '見た']));
    // 画面は一覧を開いたときの番号を持ったまま、つづけて削除する
    ids.forEach((id, index) => {
      assert.equal(call('trashTaskFromWebApp', id).success, true, id);
      assert.deepEqual(call('getTasksFromWebApp').tasks.map(task => task.content),
        order.slice(index + 1).map(name => name + 'のタスク'));
    });
  }
});

test('日付の入った行をごみ箱から戻しても、日付はそのまま', () => {
  // 日付のまま控えると、JSON で世界標準時の文字になる。学級通信の対象週が
  // 「2026-11-15T15:00:00.000Z」と、1日前の日付で戻っていた。
  const world = createWorld({ scriptProps: { sp_sharedDeployment: 'true' } });
  world.now = Date.parse('2026-11-18T10:30:00+09:00');
  const teacher = createTeacher(world, 'teacher-a@example.com');
  const call = (name, ...args) => callFunction(world, teacher.email, name, args).value;
  const trashThenRestore = (label) => {
    const items = call('listTrashFromWeb', 10).items;
    assert.deepEqual(items.map(item => item.label), [label]);
    assert.equal(call('restoreTrashItemFromWeb', items[0].id).success, true);
  };

  call('saveNewsletterData', '11月の通信', '2026/11/16', JSON.stringify({ blocks: [], nextId: 1 }));
  const [saved] = call('getNewsletterSaveList').list;
  assert.equal(call('trashNewsletterDataFromWeb', saved.rowIndex, saved.fileId).success, true);
  trashThenRestore('11月の通信');
  assert.deepEqual(call('getNewsletterSaveList').list, [saved]);

  call('saveTasksFromWebApp', [{ content: '12/25', resource: '', dueDate: '2026-12-24', source: '手動追加', memo: '1/15' }]);
  const [task] = call('getTasksFromWebApp').tasks;
  assert.deepEqual([task.content, task.memo], ['12/25', '1/15']);
  assert.equal(call('trashTaskFromWebApp', task.id).success, true);
  trashThenRestore('12/25');
  assert.deepEqual(call('getTasksFromWebApp').tasks, [task]);

  const master = teacher.sheet('単元マスタ');
  const at = master.grid.length + 1;
  world.google.writeValues(master, at, 1, [['国語', '4/10', '8', '2', '10/15']], 'USER_ENTERED');
  const before = JSON.stringify(master.grid[at - 1]);
  assert.equal(call('trashUnitMasterRowFromWeb', at).success, true);
  trashThenRestore('国語 / 4/10 / 2時間目');
  assert.equal(JSON.stringify(master.grid[at - 1]), before);
});
