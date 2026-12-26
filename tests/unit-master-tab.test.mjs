// 「単元」の画面（App_Js_12_UnitMaster.html）は、開いたらすぐに一覧を出す。
//
// 手のあいたときに読んでおき、開いたら出して、変わっていないかを裏で確かめる。
// 行を足す・消すときは、結果を一覧へ写すだけにして、全部を読み直さない（表が消えて、見ていた所へ戻れなくなる）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient } from './helpers/webapp-sandbox.mjs';
import { createDocument, createSwal } from './helpers/tiny-dom.mjs';

const ROWS = 'getUnitMasterData';
const EDIT = 'updateUnitMasterRow';
const INSERT = 'insertUnitMasterRow';
const TRASH = 'trashUnitMasterRowFromWeb';

const row = (rowIndex, unitName, hourNum, patch = {}) => ({ rowIndex, subject: '国語', unitName, totalHours: 2, hourNum, activity: `${unitName}${hourNum}`, ...patch });
const units = () => [row(2, 'ごんぎつね', 1), row(3, 'ごんぎつね', 2), row(4, '折れ線グラフ', 1, { subject: '算数' })];
const answer = rows => ({ success: true, rows, subjects: [] });
const settle = async () => { for (let i = 0; i < 6; i++) await null; };

function boot() {
  const doc = createDocument(`<div id="app"></div>
    <button class="nav-btn" data-view="plan"></button><button class="nav-btn" data-view="unitmaster"></button>
    <div id="view-plan" class="view"></div><div id="view-unitmaster" class="view"></div>
    <select id="umFilterSubject"></select><input id="umFilterUnit"><span id="umRowCount"></span>
    <div class="um-table-wrapper"><table><tbody id="umTableBody"></tbody></table></div>`);
  const app = bootClient({
    document: doc, protectedOverrides: true, extraFiles: ['App_Js_12_UnitMaster.html', 'App_Js_04_Reflection.html'],
    serverMethods: [EDIT, INSERT, TRASH]
  });
  app.swal = app.context.Swal = createSwal(doc, app.clock.setTimeout);
  app.context.Date = class extends Date { static now() { return 1e12 + app.clock.now; } };
  app.STATE.masterData = { subjects: [], masterMap: {} };
  app.STATE.umAllRows = [];
  app.inflight.length = 0;
  app.count = name => app.inflight.filter(call => call.name === name).length;
  app.take = name => {
    const index = app.inflight.findIndex(call => call.name === name);
    assert.ok(index >= 0, `${name} が呼ばれていません（${app.inflight.map(call => call.name)}）`);
    return app.inflight.splice(index, 1)[0];
  };
  app.reply = (name, value) => { const call = app.take(name); call.handlers.ok(value); return call; };
  app.open = () => app.run('switchView("unitmaster")');
  app.close = () => app.run('switchView("plan")');
  app.body = () => doc.getElementById('umTableBody');
  app.isBusy = () => app.body().closest('table').classList.contains('um-table-busy');
  /** 出ている行。[行番号, 学習活動] */
  app.shown = () => app.body().querySelectorAll('tr[data-row]').map(tr => [Number(tr.dataset.row), tr.querySelectorAll('td')[4].textContent]);
  app.subjects = () => doc.getElementById('umFilterSubject').querySelectorAll('option').map(option => option.value);
  app.toastText = () => app.toasts.map(([, text]) => text).join('／');
  /** 行を直している欄。[行番号, 学習活動]。開いていなければ null */
  app.editing = () => {
    const tr = app.body().querySelector('tr.um-editing');
    return tr && [Number(tr.dataset.row), doc.getElementById('umEditActivity').value];
  };
  /** 行を直しはじめて、学習活動の欄に打つ。 */
  app.type = (rowIndex, text) => {
    app.run(`startUmEdit(${rowIndex})`);
    doc.getElementById('umEditActivity').value = text;
  };
  /** 開いて、一覧が出たところ。 */
  app.openWith = rows => { app.open(); app.reply(ROWS, answer(rows)); app.toasts.length = 0; };
  return app;
}

// ===== 開く =====

test('先に読んであれば、開いたらすぐに出す。読んだばかりなら、読み直さない', () => {
  const app = boot();
  app.run('p2PrepareUnitRows_()');
  app.reply(ROWS, answer(units()));
  assert.deepEqual(app.shown(), [], '読んだだけでは、画面を作らない');
  app.open();
  assert.deepEqual(app.shown().map(([index]) => index), [2, 3, 4]);
  assert.equal(app.isBusy(), false);
  assert.equal(app.count(ROWS), 0);
  assert.deepEqual(app.subjects(), ['', '国語', '算数']);
});

test('読んでから時間がたっていれば、出したうえで裏で確かめ、変わっていたときだけ入れかえる', () => {
  const app = boot();
  app.openWith(units());
  const [first] = app.body().querySelectorAll('tr');
  app.close();
  app.clock.advance(11 * 1000);
  app.open();
  assert.equal(app.isBusy(), false, '確かめているあいだも、直せる');
  app.reply(ROWS, answer(units()));
  assert.ok(app.body().querySelectorAll('tr')[0] === first, '同じなら、作り直さない');

  app.clock.advance(11 * 1000);
  app.close();
  app.open();
  app.reply(ROWS, answer([...units(), row(5, '折れ線グラフ', 2, { subject: '算数' })]));
  assert.equal(app.shown().length, 4);
});

test('先に読んでいる途中に開いたら、その答えをいっしょに待つ', () => {
  const app = boot();
  app.run('p2PrepareUnitRows_()');
  app.open();
  assert.match(app.body().textContent, /読み込み中/);
  assert.deepEqual([app.isBusy(), app.count(ROWS)], [true, 1]);
  app.reply(ROWS, answer(units()));
  assert.equal(app.shown().length, 3);
  assert.equal(app.count(ROWS), 0);
});

test('読めなければ知らせ、「もう一度読み込む」で読み直せる', () => {
  const app = boot();
  app.open();
  app.take(ROWS).handlers.fail(new Error('通信できません'));
  assert.match(app.body().textContent, /単元マスタを読み込めませんでした。/);
  assert.equal(app.isBusy(), false);
  app.run(app.body().querySelectorAll('button')[0].getAttribute('onclick'));
  assert.match(app.body().textContent, /読み込み中/);
  app.reply(ROWS, answer(units()));
  assert.equal(app.shown().length, 3);
});

test('確かめているあいだに行を直しはじめたら、打った文字を消さない。直し終わってから読み直す', () => {
  const app = boot();
  app.openWith(units());
  app.close();
  app.clock.advance(11 * 1000);
  app.open();
  app.run('startUmEdit(3)');
  app.context.document.getElementById('umEditActivity').value = '打っている途中';
  app.reply(ROWS, answer(units().slice(1)));
  assert.equal(app.context.document.getElementById('umEditActivity').value, '打っている途中');
  app.run('cancelUmEdit()');
  app.reply(ROWS, answer(units().slice(1)));
  assert.equal(app.shown().length, 2);
});

test('単元マスタを取りこんだら、開く前に読み直しておく。開いているときは、その場で読み直す', () => {
  const app = boot();
  app.openWith(units());
  app.close();
  const change = () => app.run('invalidateMasterData(); umReloadWhenFree();');
  change();
  app.clock.advance(3000);
  app.reply(ROWS, answer(units().slice(1)));
  app.open();
  assert.equal(app.shown().length, 2);

  change();
  assert.match(app.body().textContent, /読み込み中/);
  app.clock.advance(3000);
  app.reply(ROWS, answer(units()));
  assert.equal(app.shown().length, 3);
  assert.equal(app.count(ROWS), 0, '直しているところでは、先に読んでおくことはしない');
});

// ===== 行を足す・消す =====

test('行を消したら、下の行の番号をくり上げて、読み直さずに続けられる', async () => {
  const app = boot();
  app.openWith(units());
  app.run('deleteUmRow(3)');
  await settle();
  app.swal.confirm();
  await settle();
  assert.equal(app.isBusy(), true);
  app.run('startUmEdit(4); insertUmRowAfter(4);');
  assert.deepEqual([app.editing(), app.count(INSERT)], [null, 0], '終わるまで、次の行の操作は受けつけない');
  app.reply(TRASH, { success: true, rowIndex: 3 });
  assert.deepEqual(app.shown(), [[2, 'ごんぎつね1'], [3, '折れ線グラフ1']]);
  app.clock.advance(3000);
  assert.deepEqual([app.isBusy(), app.count(ROWS)], [false, 0]);
  assert.match(app.toastText(), /ごみ箱へ移動しました/);
});

test('行を足したら、すぐ下に入れて、下の行の番号をくり下げる。新しい教科は、絞りこみにも出る', async () => {
  const app = boot();
  app.openWith(units());
  app.context.document.getElementById('umFilterSubject').value = '国語';
  app.run('insertUmRowAfter(2)');
  app.reply(INSERT, { success: true, newRowIndex: 3 });
  assert.deepEqual(app.shown(), [[2, 'ごんぎつね1'], [3, ''], [4, 'ごんぎつね2']], '選んである教科は、そのまま');
  app.context.document.getElementById('umFilterSubject').value = '';

  app.run('showAddUnitMasterRow()');
  await settle();
  app.swal.confirm({ subject: '理科', unitName: '電池', totalHours: '1', hourNum: '1', activity: '回路を作る' });
  await settle();
  const { args } = app.reply(INSERT, { success: true, newRowIndex: 6 });
  assert.equal(args[0], 5);
  assert.deepEqual(app.shown().slice(-2), [[5, '折れ線グラフ1'], [6, '回路を作る']]);
  assert.deepEqual(app.subjects(), ['', '国語', '算数', '理科']);
  assert.deepEqual([app.isBusy(), app.count(ROWS)], [false, 0]);
});

// ===== 「行追加」に打った行 =====

const TYPED = { subject: '理科', unitName: '電池の"はたらき"', totalHours: '4', hourNum: '2', activity: '<b>回路を"作る"' };
const FIELDS = { subject: 'swalUmSubject', unitName: 'swalUmUnit', totalHours: 'swalUmTotal', hourNum: 'swalUmHour', activity: 'swalUmActivity' };
/** 「行追加」の画面に入っている文字。 */
const inDialog = app => Object.fromEntries(Object.entries(FIELDS).map(([name, id]) => [name, app.context.document.getElementById(id).value]));
/** 「行追加」に打って「追加」を押し、送られたところ。 */
async function addTyped(app, data = TYPED) {
  app.run('showAddUnitMasterRow()');
  await settle();
  app.swal.confirm({ ...data });
  await settle();
  app.clock.advance(1000);
}
const asked = app => app.swal.asked.at(-1);

test('「行追加」を断られたら、一覧を読み直してから、打った行をわけといっしょにもう一度出す', async () => {
  for (const [refusal, reason] of [
    [{ success: false, error: 'ほかの処理が動いています。' }, /（ほかの処理が動いています）。/],
    [{ success: false, stale: true, error: '一覧を読み直しました' }, /一覧を読み直しました/],
    [null, /応答がありません/],
    [{ success: false }, /応答がありません/]
  ]) {
    const app = boot();
    app.openWith(units());
    await addTyped(app);
    app.reply(INSERT, refusal);
    assert.equal(app.swal.isVisible(), false, '読み直して確かめるまでは、出さない');
    app.reply(ROWS, answer(units()));
    await settle();
    assert.equal(app.swal.isVisible(), true);
    assert.deepEqual(inDialog(app), TYPED);
    assert.match(asked(app).html, reason);
    assert.match(asked(app).html, /まだ追加できていません/);

    // そのまま「追加」を押せば、足される。次に開く「行追加」は、空の欄
    app.swal.confirm({ ...TYPED });
    await settle();
    app.clock.advance(1000);
    app.reply(INSERT, { success: true, newRowIndex: 5 });
    assert.deepEqual(app.shown().at(-1), [5, TYPED.activity]);
    app.run('showAddUnitMasterRow()');
    await settle();
    assert.deepEqual(inDialog(app), { subject: '', unitName: '', totalHours: '1', hourNum: '1', activity: '' });
    assert.doesNotMatch(asked(app).html, /まだ追加できていません/);
  }
});

test('返事が来なかった「行追加」は、読み直した一覧に入っていれば、もう一度は出さない', async () => {
  const app = boot();
  app.openWith(units());
  await addTyped(app);
  app.take(INSERT).handlers.fail(new Error('NetworkError'));
  app.reply(ROWS, answer([...units(), { rowIndex: 5, ...TYPED, totalHours: 4, hourNum: 2 }]));
  await settle();
  assert.equal(app.swal.isVisible(), false, '足した行を、もう一度足させようとしています');
  assert.match(app.toastText(), /行は、追加できていました/);

  // 前から同じ中身の行があっただけなら、入っていない
  const twin = boot();
  twin.openWith([...units(), { rowIndex: 5, ...TYPED }]);
  await addTyped(twin);
  twin.take(INSERT).handlers.fail(new Error('NetworkError'));
  twin.reply(ROWS, answer([...units(), { rowIndex: 5, ...TYPED }]));
  await settle();
  assert.deepEqual(inDialog(twin), TYPED);
  assert.match(asked(twin).html, /通信エラー: NetworkError/);
});

test('一覧も読み直せなかったら、読めたときに、打った行を出す。「行追加」を押したときも、先に確かめる', async () => {
  for (const again of ['loadUnitMasterData()', 'showAddUnitMasterRow()']) {
    const app = boot();
    app.openWith(units());
    await addTyped(app);
    app.take(INSERT).handlers.fail(new Error('NetworkError'));
    app.take(ROWS).handlers.fail(new Error('NetworkError'));
    await settle();
    assert.equal(app.swal.isVisible(), false);
    app.run(again);
    await settle();
    assert.equal(app.swal.isVisible(), false);
    app.reply(ROWS, answer(units()));
    await settle();
    assert.deepEqual(inDialog(app), TYPED, again);
  }
});

test('ほかのダイアログに書いているあいだは、打った行を出すのを待つ', async () => {
  const app = boot();
  app.openWith(units());
  await addTyped(app);
  app.reply(INSERT, { success: false, error: '混みあっています' });
  app.run('Swal.fire({ title: "書いているところ" });');
  app.reply(ROWS, answer(units()));
  await settle();
  assert.equal(asked(app).title, '書いているところ');
  app.swal.close();
  app.clock.advance(3000);
  await settle();
  assert.deepEqual(inDialog(app), TYPED);
});

test('前の操作を反映しているあいだに「追加」を押しても、画面を閉じず、打った行を消さない', async () => {
  const app = boot();
  app.openWith(units());
  app.run('insertUmRowAfter(2); showAddUnitMasterRow();');
  await settle();
  let shown = '';
  app.swal.showValidationMessage = text => { shown = text; };
  app.context.document.getElementById('swalUmSubject').value = '理科';
  assert.equal(asked(app).preConfirm(), false);
  assert.match(shown, /前の操作を反映しています/);
  app.reply(INSERT, { success: true, newRowIndex: 3 });
  assert.equal(asked(app).preConfirm().subject, '理科');
  assert.equal(asked(app).allowOutsideClick, false);
});

test('1行も無いところへも足せる', async () => {
  const app = boot();
  app.openWith([]);
  app.run('showAddUnitMasterRow()');
  await settle();
  app.swal.confirm({ subject: '理科', unitName: '電池', totalHours: '1', hourNum: '1', activity: '回路を作る' });
  await settle();
  assert.deepEqual([...app.reply(INSERT, { success: true, newRowIndex: 2 }).args].slice(0, 1), [1]);
  assert.deepEqual(app.shown(), [[2, '回路を作る']]);
});

test('相手の行がずれていた・できなかったときは、一覧を読み直す。届くまで、前の一覧を押せないようにして出しておく', () => {
  const cases = [
    [EDIT, { success: true, rowIndex: 4 }, '保存しました'],
    [INSERT, { success: true, newRowIndex: 5 }, '行を挿入しました'],
    [INSERT, { success: false, stale: true, error: '一覧を読み直しました' }, '一覧を読み直しました'],
    [INSERT, { success: false, error: '混みあっています' }, '挿入エラー: 混みあっています'],
    [INSERT, null, '挿入エラー: 応答がありません']
  ];
  for (const [name, value, message] of cases) {
    const app = boot();
    app.openWith(units());
    app.run(name === EDIT ? 'startUmEdit(3); saveUmEdit(3);' : 'insertUmRowAfter(3)');
    app.reply(name, value);
    assert.ok(app.toastText().includes(message), `${message}（${app.toastText()}）`);
    assert.equal(app.isBusy(), true, message);
    assert.equal(app.shown().length, 3, message);
    app.reply(ROWS, answer(units().slice(1)));
    assert.deepEqual([app.isBusy(), app.shown().length], [false, 2], message);
  }
});

test('行を直したら、思っていた行なら、読み直さずに続けられる', () => {
  const app = boot();
  app.openWith(units());
  app.run('startUmEdit(3)');
  app.context.document.getElementById('umEditActivity').value = '場面を分ける';
  app.run('saveUmEdit(3)');
  app.reply(EDIT, { success: true, rowIndex: 3 });
  assert.deepEqual(app.shown()[1], [3, '場面を分ける']);
  assert.deepEqual([app.isBusy(), app.count(ROWS)], [false, 0]);
});

// ===== 行を直しているあいだ =====

test('直しているあいだに、ほかの行を足しても消しても、直しているのは同じ行のまま。打った文字も消えない', async () => {
  const app = boot();
  app.openWith(units());
  app.type(3, '打ちかけ');
  app.run('insertUmRowAfter(2)');
  assert.deepEqual(app.editing(), [3, '打ちかけ']);
  app.reply(INSERT, { success: true, newRowIndex: 3 });
  assert.deepEqual(app.editing(), [4, '打ちかけ'], '上に1行足したので、1つ下へずれる');
  app.run('insertUmRowAfter(4)');
  app.reply(INSERT, { success: true, newRowIndex: 5 });
  assert.deepEqual(app.editing(), [4, '打ちかけ'], '下に足しても、ずれない');
  app.run('deleteUmRow(2)');
  await settle();
  app.swal.confirm();
  await settle();
  app.reply(TRASH, { success: true, rowIndex: 2 });
  assert.deepEqual(app.editing(), [3, '打ちかけ']);
  app.run(app.body().querySelector('.um-btn-save').getAttribute('onclick'));
  const [rowIndex, data, expected] = app.take(EDIT).args;
  assert.deepEqual([rowIndex, data.activity, expected.activity], [3, '打ちかけ', 'ごんぎつね2']);
});

test('直している行を消したら、編集をやめる', async () => {
  const app = boot();
  app.openWith(units());
  app.type(3, '打ちかけ');
  app.run('deleteUmRow(3)');
  await settle();
  app.swal.confirm();
  await settle();
  app.reply(TRASH, { success: true, rowIndex: 3 });
  assert.equal(app.editing(), null);
  app.run('startUmEdit(3)');
  assert.deepEqual(app.editing(), [3, '折れ線グラフ1'], 'つぎに開いた行に、前の文字が残らない');
});

/** 1つの単元の行。[何時間目, 学習活動] を並べる。番号は2行目から。 */
const hours = list => list.map(([hourNum, activity], i) => row(i + 2, 'ごんぎつね', hourNum, { activity, totalHours: list.length }));
/** 直しているあいだに、一覧が rows に変わる。 */
function rereadAs(app, rows) {
  app.run('loadUnitMasterData()');
  app.reply(ROWS, answer(rows));
}
const patched = (rows, rowIndex, patch) => rows.map(unit => (unit.rowIndex === rowIndex ? { ...unit, ...patch } : unit));
/** 編集欄の下に出ている、いまの中身の知らせ。 */
const changedNote = app => (app.body().querySelector('.um-changed') || { textContent: '' }).textContent;

test('直しているあいだに一覧を読み直しても、同じ行を中身で探して、打った文字を残す', () => {
  const app = boot();
  const field = id => app.context.document.getElementById(id).value;
  app.openWith(units());
  app.type(3, '打ちかけ');
  rereadAs(app, [row(2, 'お手紙', 1), ...patched(units(), 3, { totalHours: 8 }).map(unit => ({ ...unit, rowIndex: unit.rowIndex + 1 }))]);
  assert.deepEqual([app.editing(), changedNote(app)], [[4, '打ちかけ'], '']);
  assert.equal(field('umEditTotal'), '8', 'さわっていない欄は、いまの中身に合わせる（古い総時数を書きもどしてしまう）');
});

test('直している行が、ほかの画面で変わっていたら、いまの中身を見せてから、書きかえてもらう', () => {
  const theirs = 'ほかの画面で直した<b>文</b>';
  const app = boot();
  app.openWith(units());
  app.type(3, '打ちかけ');
  app.run('saveUmEdit(3)'); // そのまま保存しようとしたときも、先に「更新」を押したときも、同じ道を通る
  app.reply(EDIT, { success: false, stale: true, error: '一覧を読み直しました' });
  app.reply(ROWS, answer(patched(units(), 3, { activity: theirs })));
  assert.deepEqual(app.editing(), [3, '打ちかけ']);
  assert.ok(changedNote(app).includes('この行が変わりました'), changedNote(app));
  assert.ok(changedNote(app).includes('2時間目 ' + theirs), changedNote(app));
  app.run('insertUmRowAfter(2)');
  app.reply(INSERT, { success: true, newRowIndex: 3 });
  assert.ok(changedNote(app).includes(theirs), 'ほかの行を足して描き直しても、残っていること');
  rereadAs(app, app.STATE.umAllRows);
  assert.ok(changedNote(app).includes(theirs), '「更新」をつづけて押しても、残っていること');

  app.run('saveUmEdit(4)');
  assert.equal(app.take(EDIT).args[2].activity, theirs, '見せた中身のままかを、サーバーで確かめる');

  const other = boot(); // 何も打っていなければ、いまの中身を出すだけ
  other.openWith(units());
  other.run('startUmEdit(3)');
  rereadAs(other, patched(units(), 3, { activity: theirs }));
  assert.deepEqual([other.editing(), changedNote(other)], [[3, theirs], '']);
  other.run('cancelUmEdit(); startUmEdit(2)');
  assert.equal(changedNote(other), '');
});

test('「整合性チェック」の修復で時数がつけ直されても、同じ学習活動の行を直しつづける。となりの行に付けかわらない', () => {
  const cases = [
    [[1, 'ア'], [2, 'イ'], [4, 'ウ'], [5, 'エ']], // 3がぬけていた
    [[1, 'ア'], [2, 'イ'], [2, 'ウ'], [3, 'エ']], // 2が重なっていた
    [[1, 'ア'], [2, 'ウ'], [5, 'ウ'], [7, 'ウ']], // 同じ学習活動が、3回ある
    [[1, 'ア'], [2, 'イ'], [4, ''], [5, 'エ']] // 足したばかりの、学習活動が空の行
  ];
  for (const before of cases) {
    const app = boot();
    app.openWith(hours(before));
    app.type(4, '打ちかけ');
    rereadAs(app, hours(before.map(([, activity], i) => [i + 1, activity])));
    assert.deepEqual(app.editing(), [4, '打ちかけ']);
    assert.equal(app.context.document.getElementById('umEditHour').value, '3', 'つけ直された時数にする');
    const activity = before[2][1];
    assert.ok(changedNote(app).includes('3時間目 ' + (activity || '（学習活動は空）')), changedNote(app));
    app.run('saveUmEdit(4)');
    const { args } = app.reply(EDIT, { success: true, rowIndex: 4 });
    assert.deepEqual([args[1].activity, args[1].hourNum, args[2].activity], ['打ちかけ', '3', activity]);
  }
});

test('直していた行が見つからない・どれか決められないときは、ほかの行に付けかえずに、打った文を返す', async () => {
  const same = hourNum => [row(2, '読書', hourNum, { activity: '本をえらぶ' }), row(3, '読書', hourNum, { activity: '本を読む' }), row(4, '読書', hourNum, { activity: '感想を書く' })];
  const without = (rows, rowIndex) => rows.filter(unit => unit.rowIndex !== rowIndex).map((unit, i) => ({ ...unit, rowIndex: i + 2 }));
  const cases = [
    [units(), units().slice(0, 1)], [same(''), without(same(''), 3)], [same(1), without(same(1), 3)], [same('').slice(1), same('').slice(2)],
    [hours([[1, 'ア'], [2, 'ウ'], [5, 'ウ']]), hours([[1, 'ア'], [5, 'ウ']])], // 同じ学習活動の行が、ほかにも残っている
    [hours([[1, 'ア'], [2, 'イ'], [3, 'ウ']]), hours([[1, 'ア'], [2, 'ウ']])], // 消されたうえに、時数がつけ直された
    [hours([['', 'ア'], ['', 'イ'], ['', 'ウ']]), hours([['', 'ア'], ['', 'イの1'], ['', 'イの2'], ['', 'ウ']])] // どちらが、直していた行か分からない
  ];
  for (const [before, after] of cases) {
    const app = boot();
    app.openWith(before);
    app.type(3, '打ちかけ <1>');
    rereadAs(app, after);
    assert.equal(app.editing(), null);
    await settle();
    const dialog = app.swal.asked.at(-1);
    assert.match(dialog.title, /の行を保存できませんでした/);
    assert.match(dialog.html, /直していた行が、見つかりません/);
    assert.equal(dialog.showConfirmButton, false, '保存する先が無い');
    assert.equal(app.context.document.getElementById('unsavedText').value, '打ちかけ <1>');
  }

  const app = boot(); // 何も打っていなければ、知らせるだけ
  app.openWith(units());
  app.run('startUmEdit(3)');
  rereadAs(app, units().slice(0, 1));
  await settle();
  assert.deepEqual([app.editing(), app.swal.asked.length], [null, 0]);
  assert.match(app.toastText(), /直していた行が、見つかりません/);
});

test('行を保存できなければ、打った文字を入れたまま、編集欄をもう一度開く', () => {
  const fails = [
    app => app.reply(EDIT, { success: false, error: '混みあっています' }),
    app => app.take(EDIT).handlers.fail(new Error('通信できません'))
  ];
  for (const fail of fails) {
    const app = boot();
    app.openWith(units());
    app.type(3, '場面を分ける');
    app.run('saveUmEdit(3)');
    fail(app);
    app.reply(ROWS, answer(units()));
    assert.deepEqual(app.editing(), [3, '場面を分ける']);
    app.run('saveUmEdit(3)');
    const { args } = app.reply(EDIT, { success: true, rowIndex: 3 });
    assert.deepEqual([args[1].activity, args[2].activity], ['場面を分ける', 'ごんぎつね2']);
    assert.deepEqual([app.editing(), app.shown()[1]], [null, [3, '場面を分ける']]);
  }

  const app = boot(); // じつは保存できていて、答えだけが届かなかった
  app.openWith(units());
  app.type(3, '場面を分ける');
  app.run('saveUmEdit(3)');
  app.take(EDIT).handlers.fail(new Error('通信できません'));
  app.reply(ROWS, answer(units().map(unit => (unit.rowIndex === 3 ? { ...unit, activity: '場面を分ける' } : unit))));
  assert.deepEqual([app.editing(), app.shown()[1]], [null, [3, '場面を分ける']]);
});

test('保存も読み直しも届かないあいだに絞りこんでも、打った文字は残り、つながったら保存できる', () => {
  const app = boot();
  app.openWith(units());
  app.type(3, '打ちかけ');
  app.run('saveUmEdit(3)');
  for (const name of [EDIT, ROWS]) app.take(name).handlers.fail(new Error('通信できません'));
  app.run('filterUnitMasterTable()');
  assert.deepEqual(app.editing(), [3, '打ちかけ']);
  app.run('saveUmEdit(3)');
  assert.equal(app.reply(EDIT, { success: true, rowIndex: 3 }).args[2].activity, 'ごんぎつね2', '直す前の中身で、行を確かめる');
  app.reply(ROWS, answer(patched(units(), 3, { activity: '打ちかけ' })));
  assert.deepEqual([app.editing(), app.shown()[1]], [null, [3, '打ちかけ']]);
});

// ===== 行の多い表 =====

/** 1つの単元が7時間。番号は2行目から。 */
const manyUnits = count => Array.from({ length: count }, (_, i) => row(i + 2, `単元${Math.floor(i / 7) + 1}`, i % 7 + 1));

test('行が多いときは、はじめの100行だけを出し、下へめくると続きを足す。直している行の文字は消えない', () => {
  const app = boot();
  const doc = app.context.document;
  app.context.innerHeight = 800;
  const more = () => doc.getElementById('umMoreRows');
  const scroll = rowsBelow => {
    if (more()) more().getBoundingClientRect = () => ({ top: rowsBelow * 40 });
    doc.listeners.get('scroll').forEach(fn => fn());
  };
  app.openWith(manyUnits(250));
  assert.equal(app.shown().length, 100);
  assert.match(more().textContent, /あと150件/);
  assert.equal(doc.getElementById('umRowCount').textContent, '250 / 250 件');

  app.run('startUmEdit(5)');
  assert.equal(app.shown().length, 100);
  doc.getElementById('umEditActivity').value = '打ちかけ';
  scroll(80);
  assert.equal(app.shown().length, 100, 'まだ、ずっと下に続いている');
  scroll(30);
  assert.equal(app.shown().length, 200);
  assert.equal(doc.getElementById('umEditActivity').value, '打ちかけ');
  scroll(10);
  assert.deepEqual([app.shown().length, more()], [250, null]);
  scroll();
  assert.deepEqual(app.shown().map(([index]) => index), manyUnits(250).map(unit => unit.rowIndex), '重なりも、ぬけも無い');
  const heads = app.body().querySelectorAll('tr.um-unit-first').map(tr => Number(tr.dataset.row));
  assert.deepEqual(heads, manyUnits(250).filter(unit => unit.hourNum === 1).map(unit => unit.rowIndex), '続きのはじめも、単元の途中なら先頭行にしない');

  app.run('cancelUmEdit()');
  assert.equal(app.shown().length, 250, '見ていた所が消えない');
  const wrapper = doc.querySelector('.um-table-wrapper');
  wrapper.scrollTop = 9000;
  app.run('filterUnitMasterTable()');
  assert.deepEqual([app.shown().length, wrapper.scrollTop], [100, 0], '絞りこんだら、上から見せる');
});

test('いちばん下に出ている行の下に足した行も、直している行も、かならず出す', () => {
  const app = boot();
  app.openWith(manyUnits(100));
  app.run('insertUmRowAfter(101)');
  app.reply(INSERT, { success: true, newRowIndex: 102 });
  assert.deepEqual([app.shown().length, app.shown().at(-1)], [101, [102, '']]);

  const other = boot();
  const search = words => {
    other.context.document.getElementById('umFilterUnit').value = words;
    other.run('filterUnitMasterTable()');
  };
  other.openWith(manyUnits(250));
  search('単元20');
  other.type(135, '打ちかけ');
  search('');
  assert.deepEqual([other.editing(), other.shown().length], [[135, '打ちかけ'], 134]);
  search('単元1');
  assert.equal(other.editing(), null, '絞りこみに合わなければ、出さない');
  search('');
  assert.deepEqual(other.editing(), [135, '打ちかけ'], '戻したら、打った文字のまま出す');
});

test('続きは、ボタンでも出せる。言葉で探すと、単元名と学習活動のどちらに入っていても見つかる', () => {
  const app = boot();
  const doc = app.context.document;
  app.openWith([...manyUnits(150), row(152, 'お手紙', 1), row(153, '読書', 1, { activity: '「お手紙」のつづきを読む' })]);
  app.run(doc.getElementById('umMoreRows').querySelector('button').getAttribute('onclick'));
  assert.equal(app.shown().length, 152);
  doc.getElementById('umFilterUnit').value = ' お手紙 ';
  app.run('filterUnitMasterTable()');
  assert.deepEqual(app.shown().map(([index]) => index), [152, 153]);
  assert.equal(doc.getElementById('umRowCount').textContent, '2 / 152 件');
});
