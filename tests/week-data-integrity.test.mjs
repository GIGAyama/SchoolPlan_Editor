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

/** 答えを待っている、週案の読み書き（手のあいたときに裏で読む、単元の進み具合などは数えない）。 */
const weekCalls = c => c.inflight.filter(call => /WeeklyPlan/.test(call.name));

/** そのうち、いちばん先に送ったもの。 */
function takeWeekCall(c) {
  const [call] = weekCalls(c);
  if (call) c.inflight.splice(c.inflight.indexOf(call), 1);
  return call;
}

/** 送信済みの保存を1件、成功として返す。 */
function respondSave(c, revision) {
  const call = takeWeekCall(c);
  assert.ok(call && /^saveWeeklyPlanData/.test(call.name), '保存が送られていること');
  call.handlers.ok({
    success: true, message: 'saved', revision: revision || 'r2', days: clone(call.args[1])
  });
  c.clock.advance();
  return call;
}

for (const variant of [
  { label: 'V2保存', options: {} },
  { label: '保護版保存', options: { protectedOverrides: true } }
]) {

  test(`週を移動したあとの「元に戻す」が前の週の内容を持ち込まない（${variant.label}）`, () => {
    const c = bootClient(variant.options);
    setWeek(c, '2026/08/17', makeDays({ tag: 'A', month: 8, firstDay: 17 }));

    // 8月の週でセル操作 → 履歴が積まれる
    c.run('setEditMode(true)');
    c.run(`handleContextAction('clearDay', 0, 0)`);
    assert.ok(c.STATE.undoStack.length > 0);

    // 週を移動する。編集モードなら、まず自動保存を挟んでから移る。
    c.run('__moved = false; autoSaveAndThen(function () { __moved = true; });');
    respondSave(c);
    assert.equal(c.run('__moved'), true, '保存が通ったら移動へ進むこと');
    assert.equal(c.STATE.editMode, false, '保存できたら閲覧モードへ戻すこと');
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

  test(`学級を切り替えたあとの「元に戻す」が前の学級の内容を持ち込まない（${variant.label}）`, () => {
    const c = bootClient(variant.options);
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

  test(`編集中の未保存入力を、あとから届いた読み込み結果で消さない（${variant.label}）`, () => {
    const c = bootClient(variant.options);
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

  test(`閲覧モードには手元だけの変更が無いので、読み込み結果をそのまま反映する（${variant.label}）`, () => {
    // 閲覧モードを読み取り専用にしたことで得られた性質。以前は閲覧モードのセル操作が
    // STATE.weekData.days にしか無く、あとから届く読み込み応答と重なると
    //   1) 動かしたコマが消える
    //   2) 手元のリビジョンが保存前へ巻き戻り、以降の保存が競合で弾かれ続ける
    // という壊れ方をしたため、週ごとに「未確定」を控える仕掛けが要っていた。
    // いまは書き換えが編集モードにしか無いので、その仕掛けごと不要になった。
    const c = bootClient(variant.options);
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

  test(`編集を押したあとに届いた内容を、「キャンセル」で前の内容へ戻さない（${variant.label}）`, () => {
    // 手元の控えを先に見せて、あとから届いた最新に差し替える（二段階描画）。そのあいだに
    // 「編集」を押すと「編集を始めた時の内容」が古いまま残り、「キャンセル」で古い中身に
    // 戻って、リビジョンだけが新しくなる。次の保存は競合にならず、ほかで直された内容を
    // 黙って戻していた。
    const c = bootClient(variant.options);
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

  test(`別の週を読み込んでいるあいだは、編集を始めない（${variant.label}）`, () => {
    // 読み込み中の STATE.weekData はまだ前の週。編集を始めると前の週のグリッドが開き、
    // 移動先の週のつもりで打った文字が前の週に入っていた。
    const c = bootClient(variant.options);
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

  test(`移動先を読み込めなかったら、画面に出ていた週へ戻る（${variant.label}）`, () => {
    const c = bootClient(variant.options);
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

  test(`戻る週が無い・もう古いときは、「読み込み中」で固まらず、読み直すボタンを出す（${variant.label}）`, () => {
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
      const c = bootClient(variant.options);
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

  test(`保存の応答を待つあいだに打ち続けても、打った分はすべて保存される（${variant.label}）`, async () => {
    // 1回だけ保存し直していたころは、2回目の往復のあいだに打った文字が、
    // 「保存しました」と出たあとに消えていた。
    for (const start of ['saveWeeklyPlan();', 'autoSaveAndThen(function () { __done = true; });',
      'saveCurrentWeekOnce("test").then(function (ok) { __done = ok; });']) {
      const c = bootClient(variant.options);
      setWeek(c, '2026/08/17', makeDays());
      c.run(`setEditMode(true);
        __typed = ''; __done = false;
        collectCurrentEditData = function () {
          var days = JSON.parse(JSON.stringify(STATE.weekData.days));
          days[0].homework = __typed;
          return days;
        };`);
      const text = '音読と計算ドリル';
      const type = n => c.run(`__typed = ${JSON.stringify(text.slice(0, n))};`);

      type(2);
      c.run(start);
      let sent = '';
      for (const n of [4, 6, 8, 8]) {
        type(n);                                    // 応答が返る前に打ち足す（最後は打ち足さない）
        assert.equal(c.STATE.editMode, true, `${start} 「${sent}」までで閉じています`);
        sent = respondSave(c).args[1][0].homework;
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(sent, text, start);
      assert.equal(c.STATE.weekData.days[0].homework, text);
      assert.equal(c.STATE.editMode, false, start);
      assert.equal(weekCalls(c).length, 0, `${start} 打ち終わっても保存を送り続けています`);
    }
  });

  test(`保存を待つあいだにマスを動かし、そのあと打った誤りも、送る前に止める（${variant.label}）`, () => {
    const c = bootClient(variant.options);
    setWeek(c, '2026/08/17', makeDays());
    c.run('setEditMode(true); STATE.weekData.days[0].event = "避難訓練"; saveWeeklyPlan();');
    c.run(`handleContextAction('clearDay', 3, 0);`);
    c.STATE.weekData.days[1].periods[0].subject = '国語 算数';
    respondSave(c);

    assert.equal(weekCalls(c).length, 0, '読めない教科をサーバーへ送っています');
    assert.match(c.toasts[c.toasts.length - 1][1], /国語 算数/);
    assert.equal(c.run('hasUnsavedChanges()'), true, '残っている変更が「保存済み」と見なされています');
    c.run('cancelEdit()');
    assert.equal(c.STATE.weekData.days[0].event, '避難訓練', '保存できた分まで戻しています');
    assert.notEqual(c.STATE.weekData.days[1].periods[0].subject, '国語 算数');
  });

  test(`打ち足した分の保存に失敗しても、そのあとのセル操作で「保存済み」にならない（${variant.label}）`, () => {
    const c = bootClient(variant.options);
    setWeek(c, '2026/08/17', makeDays());
    c.run('setEditMode(true); STATE.weekData.days[0].event = "避難訓練"; saveWeeklyPlan();');
    // 応答を待つあいだに打った分（入力欄にだけある）。その保存し直しが、通信の失敗で終わる
    c.run(`__typed = JSON.parse(JSON.stringify(STATE.weekData.days)); __typed[1].homework = '音読';
      __plain = collectCurrentEditData;
      collectCurrentEditData = function () { return JSON.parse(JSON.stringify(__typed)); };`);
    respondSave(c);
    c.inflight.shift().handlers.fail(new Error('つながりません'));
    c.run('collectCurrentEditData = __plain; STATE.weekData.days = __typed; markWeekDaysMutated();'); // セル操作は、入力欄の内容を days へ取り込む

    assert.equal(c.run('hasUnsavedChanges()'), true, 'まだ保存されていない「音読」が、保存済みと見なされています');
    c.run('cancelEdit()');
    assert.equal(c.STATE.weekData.days[1].homework, '');
    assert.equal(c.STATE.weekData.days[0].event, '避難訓練');
  });

  test(`週の控えには、まだ保存されていない変更を入れない（${variant.label}）`, () => {
    const c = bootClient(variant.options);
    setWeek(c, '2026/08/17', makeDays());
    c.run('setEditMode(true); STATE.weekData.days[0].event = "避難訓練"; saveWeeklyPlan();');
    c.run(`handleContextAction('clearDay', 3, 0);`);
    respondSave(c);

    const kept = c.run(`p2GetCachedWeek('2026/08/17')`);
    assert.equal(kept.days[0].event, '避難訓練');
    assert.notEqual(kept.days[3].periods[0].subject, '', '保存できていないクリアが、控えに入っています');

    c.inflight.shift().handlers.fail(new Error('つながりません'));
    const later = c.run(`p2GetCachedWeek('2026/08/17')`); // 保護版は、書けたかもしれないので控えを捨てる
    assert.ok(!later || later.days[3].periods[0].subject !== '', '返事の無かったクリアが、控えに入っています');
  });

  test(`「この内容で上書き」に失敗したら、次の保存も競合として確かめる（${variant.label}）`, async () => {
    // 先に新しいリビジョンへ替えてしまうと、「キャンセル」で前の内容に戻したあとの保存が
    // 競合と見なされず、ほかの端末で直された内容を黙って戻していた。
    for (const start of ['saveWeeklyPlan();', 'autoSaveAndThen(function () {});']) {
      const c = bootClient(variant.options);
      c.context.Swal.fire = () => Promise.resolve({ isDenied: true });
      setWeek(c, '2026/08/17', makeDays(), 'r1');
      c.run(`setEditMode(true); STATE.weekData.days[0].homework = '漢字'; ${start}`);
      const answer = result => { takeWeekCall(c).handlers.ok(result); c.clock.advance(); };
      const conflict = { success: false, conflict: true, current: { days: makeDays({ tag: '別' }), revision: 'r9' } };

      answer(conflict);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(weekCalls(c)[0].args[2], 'r9', '「上書き」は、シートの最新のリビジョンで送る');
      takeWeekCall(c).handlers.fail(new Error('つながりません'));
      c.clock.advance();
      c.run('cancelEdit();');
      let base = 'r1';
      if (weekCalls(c).length) { // 保護版は、「上書き」が書けていたかもしれないので、読み直す
        base = 'r9';
        assert.equal(weekCalls(c)[0].name, 'getWeeklyPlanDataV2');
        answer({ success: true, mondayDateStr: '2026/08/17', days: makeDays({ tag: '別' }), revision: 'r9' });
        assert.match(c.STATE.weekData.days[0].periods[0].subject, /別/);
      }
      c.run('setEditMode(true); STATE.weekData.days[1].homework = "音読"; saveWeeklyPlan();');
      const next = c.inflight.find(call => /^saveWeeklyPlanData/.test(call.name));
      assert.equal(next.args[2], base, start);
      if (base === 'r9') assert.match(next.args[1][0].periods[0].subject, /別/, 'ほかの端末で直された内容を、前の内容へ戻しています');

      // 上書きが通れば、そのリビジョンで続けられる
      c.clock.advance();
      const d = bootClient(variant.options);
      d.context.Swal.fire = () => Promise.resolve({ isDenied: true });
      setWeek(d, '2026/08/17', makeDays(), 'r1');
      d.run(`setEditMode(true); STATE.weekData.days[0].homework = '漢字'; ${start}`);
      d.inflight.shift().handlers.ok(conflict);
      await new Promise(resolve => setImmediate(resolve));
      respondSave(d, 'r10');
      assert.equal(d.STATE.weekData.revision, 'r10');
      assert.equal(d.STATE.editMode, false);
    }
  });

  test(`サーバ側を書き換えた直後の読み直しは手元の編集より優先される（${variant.label}）`, () => {
    const c = bootClient(variant.options);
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

  test(`画面切替の前に、編集中の未保存を送る（${variant.label}）`, () => {
    const c = bootClient(variant.options);
    setWeek(c, '2026/08/17', makeDays({ tag: 'A' }));

    c.run('setEditMode(true)');
    c.run(`handleContextAction('clearDay', 0, 0)`);
    assert.equal(c.inflight.length, 0, 'セル操作だけでは送らないこと');

    // 画面切替・週移動・学級切替の共通入口を通ると、先に送られる
    c.run(`autoSaveAndThen(function () {})`);
    assert.equal(c.inflight.length, 1, '切替の前に保存を送ること');
    assert.equal(c.inflight[0].args[0], '2026/08/17');
  });

  test(`保存が通ったら、その週のキャッシュも保存後の内容になる（${variant.label}）`, () => {
    const c = bootClient(variant.options);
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

  test(`週移動の読み込み中に保存が通っても、移動元の内容が移動先の週にならない（${variant.label}）`, () => {
    const c = bootClient(variant.options);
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

  test(`保存を送っている間は、週の読み込みを待たせる（${variant.label}）`, () => {
    const c = bootClient(variant.options);
    setWeek(c, '2026/08/17', makeDays({ tag: 'A' }), 'r1');

    // 編集したまま週を移動する（移動の前に自動保存が走る）
    c.run('setEditMode(true)');
    c.run(`handleContextAction('clearDay', 0, 0)`);
    c.run(`navigateWeek(1)`);
    c.clock.advance();

    assert.equal(c.inflight.filter(x => /^saveWeeklyPlanData/.test(x.name)).length, 1,
      '移動の前に、編集中の内容を送ること');
    assert.equal(c.inflight.filter(x => x.name === 'getWeeklyPlanDataV2').length, 0,
      '保存がシートへ入る前に読み込むと、変更が消えた内容をキャッシュに残してしまう');

    respondSave(c, 'r2');

    const loads = c.inflight.filter(x => x.name === 'getWeeklyPlanDataV2');
    assert.equal(loads.length, 1, '保存が済んでから読み込むこと');
    assert.equal(loads[0].args[0], '2026/08/24');
  });

  test(`保存要求には表示中の学級シート名を添える（${variant.label}）`, () => {
    const c = bootClient(variant.options);
    c.STATE.multiClass = { enabled: true, activeSheet: '1組', classes: [] };
    setWeek(c, '2026/08/17', makeDays({ tag: '甲組' }));

    c.run('setEditMode(true)');
    c.run(`handleContextAction('clearDay', 0, 0)`);
    c.run('saveWeeklyPlan()');
    assert.equal(c.inflight.length, 1);
    // サーバ側は「いまアクティブな学級」へ書くため、意図した学級名を照合させる
    assert.ok(c.inflight[0].args.indexOf('1組') >= 0,
      `保存要求に学級シート名が含まれること: ${JSON.stringify(c.inflight[0].args.slice(3))}`);
  });
}

test('複数学級モードが無効でも、保存にはシート名を添える（ほかの画面で有効にして、切り替えているかもしれない）', () => {
  const c = bootClient();
  c.STATE.multiClass = { enabled: false, activeSheet: 'データベース', classes: [] }; // サーバーの答えの形
  assert.equal(c.run(`expectedClassSheetName()`), 'データベース');
});
