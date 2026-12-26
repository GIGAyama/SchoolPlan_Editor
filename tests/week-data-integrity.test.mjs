import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, setWeek, makeDays, clone } from './helpers/webapp-sandbox.mjs';

// 週データの読み書きで「別のデータが混ざる」「入力が消える」経路の回帰防止。
//
// このアプリはスプレッドシートが唯一の保存先で、画面の状態がそのまま保存される。
// そのため、画面上のデータが別の週・別の学級のものに入れ替わると、
// そのまま保存されて利用者のデータが失われる。
//
// 週データを書き換えるのは編集モードだけ（閲覧モードは読むだけ）なので、
// ここでの筋書きも編集モードから始める。

const subjectsOf = days => days.map(d => d.periods[0].subject).join(',');

/** 送ってある保存を1件、成功として返す。 */
function respondSave(c, revision) {
  const at = c.inflight.findIndex(call => call.name === 'saveWeeklyPlanDataProtected');
  assert.ok(at >= 0, '保存が送られていること');
  const [call] = c.inflight.splice(at, 1);
  call.handlers.ok({
    success: true, message: 'saved', updatedCount: 1, revision: revision || 'r2', days: clone(call.args[1])
  });
  c.clock.advance();
  return call;
}

test('週を移動したあとの「元に戻す」が前の週の内容を持ち込まない', () => {
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A', month: 8, firstDay: 17 }));

  // 8月の週でセル操作 → 履歴が積まれる
  c.run('setEditMode(true)');
  c.run(`handleContextAction('clearDay', 0, 0)`);
  assert.ok(c.STATE.undoStack.length > 0);

  // 週を移動する。編集モードなら、書いた内容を裏で送りはじめてから移る。
  c.run('__moved = false; autoSaveAndThen(function () { __moved = true; });');
  respondSave(c);
  assert.equal(c.run('__moved'), true);
  assert.equal(c.STATE.editMode, false, '閲覧モードへ戻すこと');
  assert.equal(c.STATE.undoStack.length, 0, '編集モードを抜けたら履歴は捨てること');

  // 9月の週へ
  setWeek(c, '2026/09/14', makeDays({ tag: 'B', month: 9, firstDay: 14 }), 'r9');

  const before = subjectsOf(c.STATE.weekData.days);
  c.run('setEditMode(true); undo();');
  assert.equal(subjectsOf(c.STATE.weekData.days), before,
    '前の週の内容が9月の週に入ってはいけない');
  assert.equal(c.STATE.weekData.days[0].date, '2026/09/14');
  // vm 側の配列はホスト側へ移してから比べる
  assert.deepEqual([...c.toasts[c.toasts.length - 1]], ['info', '元に戻せる操作がありません']);
});

test('学級を切り替えたあとの「元に戻す」が前の学級の内容を持ち込まない', () => {
  const c = bootClient();
  c.STATE.multiClass = { enabled: true, activeSheet: '1組', classes: [] };
  setWeek(c, '2026/08/17', makeDays({ tag: '甲組' }));
  c.run('setEditMode(true)');
  c.run(`handleContextAction('clearDay', 0, 0)`);
  assert.ok(c.STATE.undoStack.length > 0);

  c.run('__moved = false; autoSaveAndThen(function () { __moved = true; });');
  respondSave(c);
  assert.equal(c.run('__moved'), true);

  // 同じ週のまま2組へ。日付が一致するため、履歴を使うと本当に書き込めてしまう。
  // （教科名は「数字を含まない単一の教科名」でないと保存時の検証に弾かれるので、
  //   学級の目印には数字を使わない）
  c.STATE.multiClass.activeSheet = '2組';
  setWeek(c, '2026/08/17', makeDays({ tag: '乙組' }), 'r2');
  assert.equal(c.STATE.undoStack.length, 0, '別の学級へ移ったら履歴は捨てること');

  c.run('setEditMode(true); undo();');
  assert.match(subjectsOf(c.STATE.weekData.days), /乙組/);
  assert.doesNotMatch(subjectsOf(c.STATE.weekData.days), /甲組/);
});

test('編集中の未保存入力を、あとから届いた読み込み結果で消さない', () => {
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }));

  // 編集モードに入り、入力を変える（collectCurrentEditData は days から作るスタブなので
  // days を直接書き換えることが「入力欄をいじった」ことに相当する）
  c.run('setEditMode(true)');
  c.STATE.weekData.days[0].periods[0].subject = '入力中';
  assert.equal(c.run(`hasUnsavedChanges()`), true);

  // 同じ週の読み込み結果が遅れて届く（キャッシュ表示 → サーバ応答の二段階描画）
  const rendersBefore = c.renders.length;
  const fresh = makeDays({ tag: 'A' });
  c.run(`p2ApplyWeekData(${JSON.stringify({ success: true, mondayDateStr: '2026/08/17', days: fresh, revision: 'r2' })})`);

  assert.equal(c.STATE.weekData.days[0].periods[0].subject, '入力中',
    '編集中の入力が読み込み結果で消えてはいけない');
  assert.equal(c.renders.length, rendersBefore, '編集中のグリッドを描き直さないこと');
});

test('閲覧モードには手元だけの変更が無いので、読み込み結果をそのまま反映する', () => {
  // 閲覧モードを読み取り専用にしたことで得られた性質。以前は閲覧モードのセル操作が
  // STATE.weekData.days にしか無く、あとから届く読み込み応答と重なると
  //   1) 動かしたコマが消える
  //   2) 手元のリビジョンが保存前へ巻き戻り、以降の保存が競合で弾かれ続ける
  // という壊れ方をしたため、週ごとに「未確定」を控える仕掛けが要っていた。
  // いまは書き換えが編集モードにしか無いので、その仕掛けごと不要になった。
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }), 'r1');
  assert.equal(c.STATE.editMode, false);

  // 閲覧モードでセル操作を試みても、週データは変わらない
  c.run(`handleContextAction('clearDay', 0, 0)`);
  assert.match(subjectsOf(c.STATE.weekData.days), /A教科/);
  c.clock.advance();
  assert.equal(c.inflight.length, 0, '閲覧モードから保存を送らないこと');

  // だから、あとから届いた読み込み応答はためらわず当てられる
  c.run(`p2ApplyWeekData(${JSON.stringify({
    success: true, mondayDateStr: '2026/08/17', days: makeDays({ tag: '他端末' }), revision: 'r3'
  })})`);
  assert.match(subjectsOf(c.STATE.weekData.days), /他端末/);
  assert.equal(c.STATE.weekData.revision, 'r3');
});

test('編集を押したあとに届いた内容を、「キャンセル」で前の内容へ戻さない', () => {
  // 手元の控えを先に見せて、あとから届いた最新に差し替える（二段階描画）。そのあいだに
  // 「編集」を押すと「編集を始めた時の内容」が古いまま残り、「キャンセル」で古い中身に
  // 戻って、リビジョンだけが新しくなる。次の保存は競合にならず、ほかで直された内容を
  // 黙って戻していた。
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: '前の' }), 'r1');
  c.run('setEditMode(true)');
  c.run(`p2ApplyWeekData(${JSON.stringify({
    success: true, mondayDateStr: '2026/08/17', days: makeDays({ tag: '新しい' }), revision: 'r2'
  })})`);
  assert.equal(c.run('hasUnsavedChanges()'), false, '何も打っていないのに「変更あり」になっています');

  // 「編集を始めた時の内容」は新しいほうで取り直してある（空だと、セル操作が変更と見なされない）
  c.run(`handleContextAction('clearDay', 3, 0);`);
  assert.equal(c.run('hasUnsavedChanges()'), true);
  c.run('cancelEdit()');
  assert.match(c.STATE.weekData.days[3].periods[0].subject, /新しい/);
  assert.match(subjectsOf(c.STATE.weekData.days), /新しい/);
  assert.doesNotMatch(subjectsOf(c.STATE.weekData.days), /前の/);
  assert.equal(c.STATE.weekData.revision, 'r2');
});

test('別の週を読み込んでいるあいだは、編集を始めない', () => {
  // 読み込み中の STATE.weekData はまだ前の週。編集を始めると前の週のグリッドが開き、
  // 移動先の週のつもりで打った文字が前の週に入っていた。
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }));
  c.run('navigateWeek(1); toggleEditMode();');
  assert.equal(c.STATE.editMode, false);
  assert.match(c.toasts[c.toasts.length - 1][1], /読み込んでいます/);
  // ダブルクリック・Enter からも始まらない（「編集モードにしました」とも言わない）
  c.run('STATE.selectedCell = { day: 0, row: 0 }; startEditAtSelectedCell();');
  assert.equal(c.STATE.editMode, false);
  assert.match(c.toasts[c.toasts.length - 1][1], /読み込んでいます/);

  const load = c.inflight.find(call => call.name === 'getWeeklyPlanDataV2');
  load.handlers.ok({
    success: true, mondayDateStr: '2026/08/24', days: makeDays({ tag: 'B', firstDay: 24 }), revision: 'r2'
  });
  c.run('toggleEditMode();');
  assert.equal(c.STATE.editMode, true, '届いたあとは編集できること');
  assert.match(subjectsOf(c.STATE.weekData.days), /B/);
});

test('移動先を読み込めなかったら、画面に出ていた週へ戻る', () => {
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }));
  c.run('__headers = []; updateWeekHeader = function (days) { __headers.push(days[0].date); };');
  for (const fail of [
    h => h.fail(new Error('つながりません')),
    h => h.ok({ success: false, error: '読めません' })
  ]) {
    c.inflight.length = 0;
    c.run('navigateWeek(1);');
    const before = c.renders.length;
    fail(c.inflight.find(call => call.name === 'getWeeklyPlanDataV2').handlers);
    assert.equal(c.STATE.mondayStr, '2026/08/17');
    assert.equal(c.renders.length, before + 1, '「読み込み中...」のまま残っています');
    assert.equal(c.run('__headers.pop()'), '2026/08/17', '見出しが「読み込み中...」のまま残っています');
    assert.equal(c.toasts[c.toasts.length - 1][0], 'error');
    c.run('toggleEditMode(); toggleEditMode();');
    assert.equal(c.STATE.weekLoading, false);
  }
});

test('戻る週が無い・もう古いときは、「読み込み中」で固まらず、読み直すボタンを出す', () => {
  // 転記や復元のあとは、画面に出ていた内容がもう古い。古い内容へ戻すと「転記できていない」
  // ように見え、何も出さないと「読み込み中...」のまま止まって、待っても何も起きない。
  const situations = {
    起動直後: c => c.run('STATE.mondayStr = "2026/08/17"; doLoadWeeklyPlan();'),
    転記のあと: c => {
      setWeek(c, '2026/08/17', makeDays({ tag: '転記前' }));
      c.run('p2InvalidateWeekCache(); doLoadWeeklyPlan();');
    },
    競合の読み直し: c => {
      setWeek(c, '2026/08/17', makeDays({ tag: '古い' }));
      c.run('doLoadWeeklyPlan({ force: true });');
    }
  };
  for (const [name, start] of Object.entries(situations)) {
    const c = bootClient();
    const nodes = {};
    const getElementById = c.context.document.getElementById;
    c.context.document.getElementById = id => (nodes[id] = nodes[id] || getElementById(id));
    start(c);
    const renders = c.renders.length;
    c.inflight.pop().handlers.fail(new Error('つながりません'));

    assert.equal(c.renders.length, renders, `${name}: 古い内容を描き直しています`);
    assert.match(nodes.weekGrid.innerHTML, /onclick="retryLoadWeek\(\)">もう一度読み込む</, name);
    c.run('toggleEditMode();');
    assert.equal(c.STATE.editMode, false, name);
    assert.match(c.toasts[c.toasts.length - 1][1], /もう一度読み込む/, name);

    // ボタンを押して届けば、ふつうに編集できる
    c.run('retryLoadWeek();');
    const load = c.inflight.pop();
    assert.equal(load.args[0], '2026/08/17', name);
    load.handlers.ok({ success: true, mondayDateStr: '2026/08/17', days: makeDays({ tag: '新' }), revision: 'r2' });
    c.run('toggleEditMode();');
    assert.equal(c.STATE.editMode, true, name);
  }
});

test('サーバ側を書き換えた直後の読み直しは手元の編集より優先される', () => {
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }));
  c.run('setEditMode(true)');
  c.STATE.weekData.days[0].periods[0].subject = '入力中';

  // 固定時間割の転記・復元・DBクリアの直後は、手元の内容はもう意味を持たない
  const fresh = makeDays({ tag: '転記後' });
  c.run(`p2DiscardLocalEdits(); p2ApplyWeekData(${JSON.stringify({
    success: true, mondayDateStr: '2026/08/17', days: fresh, revision: 'r2'
  })}, { force: true })`);

  assert.match(c.STATE.weekData.days[0].periods[0].subject, /転記後/);
  assert.equal(c.STATE.editMode, false);
});

test('画面切替の前に、編集中の未保存を送る', () => {
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }));

  c.run('setEditMode(true)');
  c.run(`handleContextAction('clearDay', 0, 0)`);
  assert.equal(c.inflight.length, 0, 'セル操作だけでは送らないこと');

  // 画面切替・週移動・学級切替の共通入口を通ると、先に送られる
  c.run(`autoSaveAndThen(function () {})`);
  assert.equal(c.inflight.length, 1, '切替の前に保存を送ること');
  assert.equal(c.inflight[0].args[0], '2026/08/17');
});

test('保存が通ったら、その週のキャッシュも保存後の内容になる', () => {
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }));

  c.run('setEditMode(true)');
  c.run(`handleContextAction('clearDay', 0, 0)`);
  c.run('saveWeeklyPlan()');
  respondSave(c, 'r2');

  // 週を移動して戻ったときに、保存前の内容が出ないこと
  const cached = c.run(`p2GetCachedWeek('2026/08/17')`);
  assert.ok(cached, 'その週のキャッシュが残っていること');
  assert.ok(cached.days[0].periods.every(p => !p.subject),
    'キャッシュが保存後の内容になっていること');
  assert.equal(cached.revision, 'r2', 'キャッシュのリビジョンも更新すること');
});

test('週移動の読み込み中に保存が通っても、移動元の内容が移動先の週にならない', () => {
  const c = bootClient();
  setWeek(c, '2026/08/17', makeDays({ tag: 'A' }), 'r1');

  c.run('setEditMode(true)');
  c.run(`handleContextAction('clearDay', 0, 0)`);
  c.run('saveWeeklyPlan()');
  assert.equal(c.inflight.length, 1);

  // 翌週へ移動する。読み込みが終わるまで、画面に出ているのは移動元の週のまま。
  c.STATE.mondayStr = '2026/08/24';
  respondSave(c, 'r2');

  assert.equal(c.STATE.weekData.mondayDateStr, '2026/08/17',
    '画面に出ているデータの週を、移動先の週で上書きしてはいけない');
  assert.equal(c.run(`displayedWeekMondayStr()`), '2026/08/17',
    '次の保存の送り先を取り違えないこと');
  assert.equal(c.run(`p2GetCachedWeek('2026/08/24')`), null,
    '移動元の内容を移動先の週としてキャッシュしないこと');
});

test('保存要求には表示中の学級シート名を添える', () => {
  const c = bootClient();
  c.STATE.multiClass = { enabled: true, activeSheet: '1組', classes: [] };
  setWeek(c, '2026/08/17', makeDays({ tag: '甲組' }));

  c.run('setEditMode(true)');
  c.run(`handleContextAction('clearDay', 0, 0)`);
  c.run('saveWeeklyPlan()');
  assert.equal(c.inflight.length, 1);
  // サーバーは、添えた学級のシートへ書く（送るまでに、学級が切り替えられているかもしれない）
  assert.ok(c.inflight[0].args.indexOf('1組') >= 0,
    `保存要求に学級シート名が含まれること: ${JSON.stringify(c.inflight[0].args.slice(3))}`);
});

test('複数学級モードが無効でも、保存にはシート名を添える（ほかの画面で有効にして、切り替えているかもしれない）', () => {
  const c = bootClient();
  c.STATE.multiClass = { enabled: false, activeSheet: 'データベース', classes: [] }; // サーバーの答えの形
  assert.equal(c.run(`expectedClassSheetName()`), 'データベース');
});
