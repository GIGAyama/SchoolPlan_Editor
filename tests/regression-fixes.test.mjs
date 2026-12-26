import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 監査で修正した不具合の再発防止(静的検査)。
// 対象: V1残骸の削除・保護バイパス経路の封鎖・キャッシュ無効化・クライアント小修正。

const read = file => fs.readFileSync(file, 'utf8');

const core = read('App_Js_01_Core.html');
const plan = read('App_Js_02_Plan.html');
const multiClass = read('App_Js_14_MultiClass.html');
const utils = read('App_Js_09_Utils.html');

test('V1 week-plan client endpoints are gone', () => {
  // V1のdoLoadWeeklyPlanはレースガードが無く、週移動連打で古い応答が新しい週を上書きした
  assert.doesNotMatch(core, /\.getWeeklyPlanData\(/);
  assert.doesNotMatch(core, /\[DEBUG\]/);
  // V1保存はスナップショット無し・数式列破壊のV1サーバーAPIを呼んでいた
  assert.doesNotMatch(plan, /\.saveWeeklyPlanData\(/);
});

test('shared save-state variables remain declared in App_Js_02_Plan', () => {
  // App_Js_14(V2)と App_Js_15(保護版)の保存実装がこれらを参照する。
  // _autoSaving は削除した。beginSaveRequest() を通ったあとにしか立たないので
  // 「保存中なら待つ」の判定は必ず先に isSaveInFlight() が拾っており、
  // 残っていた `if (_autoSaving) return;` は到達しないまま callback だけを
  // 落とす行になっていた（画面の切り替えが黙って起きない不具合の原因）。
  assert.doesNotMatch(plan, /_autoSaving/);
  // 閲覧モードのセル操作用の遅延保存（_viewSaveTimer / scheduleViewSave）も
  // 撤去した。閲覧モードは読むだけになり、保存は「手動保存」「タブ切替などの
  // 自動保存」「保存してから実行」の3本だけになった。
  assert.doesNotMatch(plan, /_viewSaveTimer|scheduleViewSave|persistViewMutation/);
});

test('batch autofill and shift lessons use the protected save and clear the week cache', () => {
  assert.match(plan, /'batch-autofill'/);
  assert.match(plan, /'shift-lessons'/);
  // 複数週を書き換える処理の後は他週のクライアントキャッシュを破棄する
  // (破棄は p2InvalidateWeekCache に集約してある。App_Js_14_MultiClass 参照)
  const clears = plan.match(/p2InvalidateWeekCache\(\)/g) || [];
  assert.ok(clears.length >= 2, `expected weekCache clears after batch operations, got ${clears.length}`);
});

test('only the guarded loadMasterData implementation remains', () => {
  assert.doesNotMatch(core, /function loadMasterData/);
  assert.match(multiClass, /function loadMasterData/);
});

test('unit master mutations invalidate the week-plan suggestion cache', () => {
  // loadMasterData は STATE.masterData が残っていると何もしないため、
  // 変更後は invalidateMasterData で確実に再取得する
  assert.match(multiClass, /function invalidateMasterData/);
  const unitMaster = read('App_Js_12_UnitMaster.html');
  // 行の操作の後始末は umAfterRowOperation に集めてあり、成功したらそこで invalidateMasterData を呼ぶ。
  // どの操作もそこを通ること（追加と挿入は、どちらも umSendInsert_ から）。
  const after = unitMaster.slice(unitMaster.indexOf('function umAfterRowOperation('),
    unitMaster.indexOf('function umOnRowOperationError('));
  assert.match(after, /invalidateMasterData\(\)/, 'umAfterRowOperation must invalidate the suggestion cache');
  for (const [name, next] of [['saveUmEdit', 'umAfterRowOperation('], ['umSendInsert_', 'umAfterRowOperation('],
    ['showAddUnitMasterRow', 'umSendInsert_('], ['insertUmRowAfter', 'umSendInsert_(']]) {
    const body = unitMaster.slice(unitMaster.indexOf('function ' + name + '('));
    assert.ok(body.slice(0, body.indexOf('\n    }\n')).includes(next), `expected ${name} to go through ${next}`);
  }
  assert.match(read('App_Js_07_PdfImport.html'), /invalidateMasterData/);
  // 行の削除（ごみ箱への移動）も同じ後始末を通る
  assert.match(read('App_Js_15_DataProtection_Overrides.html'), /umAfterRowOperation\(/);
});

test('V2 bootstrap syncs settings state (grade / tenant info)', () => {
  const start = multiClass.slice(multiClass.indexOf('function p2Start_('), multiClass.indexOf('function invalidateMasterData('));
  assert.match(start, /applyAppSettings_\(res\.settings\)/);
  assert.match(start, /applyTenantInfo_\(res\.tenant\)/);
});

test('deferred bootstrap failure retries instead of leaving the task panel empty', () => {
  assert.match(multiClass, /deferredRetries/);
  assert.match(multiClass, /showTasksUnread_\(/);
});

test('warning toasts render with the warning icon', () => {
  assert.match(utils, /warning: 'warning'/);
});

test('print options are persistent and the todo list is toggleable and capped', () => {
  const print = read('App_Js_03_Print.html');
  assert.match(print, /weeklyPrintOpts/);
  assert.match(print, /id="po_todo"/);
  assert.match(print, /TODO_PRINT_MAX = 14/);
  assert.match(print, /他' \+ todoOverflow \+ '件/);
});

test('hours tab has a refresh action', () => {
  assert.match(read('App_Js_05_Hours.html'), /function refreshHoursView/);
  assert.match(read('App.html'), /refreshHoursView\(\)/);
});

test('small client fixes stay in place', () => {
  // 設定保存後の再読込は「読み込み中」トーストを出さない
  const settings = read('App_Js_10_Settings.html');
  assert.match(settings, /loadSystemSettings\(\{ silent: true \}\)/);
  // 学級切替は自動保存前にセレクト表示を現在の学級へ戻す
  const switcher = multiClass.slice(multiClass.indexOf('function onClassSwitcherChange'), multiClass.indexOf('function switchMultiClass'));
  assert.match(switcher, /renderClassSwitcher\(\);/);
  // 学級通信の redo は編集中の内容を保存してから履歴を進める
  const newsletter = read('App_Js_06_Newsletter.html');
  const redo = newsletter.slice(newsletter.indexOf('NW.redo ='), newsletter.indexOf('NW._restoreHistory ='));
  assert.match(redo, /NW\.saveEditable\(\)/);
  // 週データが不完全でも印刷・タスクパネルが例外で止まらない
  const print = read('App_Js_03_Print.html');
  assert.match(print, /days\[0\]\.date && days\[6\] && days\[6\]\.date/);
  assert.match(read('App_Js_11_Task.html'), /days\.length < 7/);
});

test('SweetAlert2 dialogs and toasts stack above every in-app overlay', () => {
  // PDFプレビュー(.pdf-preview-overlay: z-index 1200)の上で確認ダイアログを出すと、
  // SweetAlert2デフォルト(1060)のままでは後ろに隠れて操作できなかった
  const css = read('App_Css.html');
  const swalMatch = css.match(/\.swal2-container\s*\{[^}]*?z-index:\s*(\d+)/);
  assert.ok(swalMatch, 'expected a .swal2-container z-index override in App_Css.html');
  const swalZ = parseInt(swalMatch[1], 10);
  const allZ = [...css.matchAll(/z-index:\s*(\d+)/g)].map(m => parseInt(m[1], 10));
  const maxZ = Math.max(...allZ);
  assert.equal(swalZ, maxZ, `.swal2-container (${swalZ}) must be the highest z-index in App_Css.html (max: ${maxZ})`);
  assert.equal(allZ.filter(z => z === maxZ).length, 1,
    'no other element may share the top z-index with .swal2-container');
});

// ===== 保存の競合(楽観ロック)の誤検知対策 =====
// 単独利用でも「保存の競合」が頻発していた。原因は2つ:
//   1) 保存応答のリビジョンをメモリ上の行から算出していた。スプレッドシートは
//      setValues 時に値を解釈し直す("1/3"→日付、"007"→7 など)ため、クライアントの
//      リビジョンがシート実データと恒久的にずれ、以降の保存が毎回競合になった。
//   2) 手動保存と画面切替の自動保存が同時に飛び、後着が保存前のリビジョンを送っていた。

test('save response revision is computed from the sheet after the write', () => {
  const perf = read('12_Performance.gs');
  const fn = perf.slice(perf.indexOf('function saveWeeklyPlanDataV2'), perf.indexOf('function getDbSchemaDiagnosticsFromWeb'));
  const writeAt = fn.indexOf('p2WriteChangedWeekRows_(dbSheet');
  // 読み直すのは書き込んだ行だけでよい（日付と行の対応は書き込み前に分かっている）。
  const rereadAt = fn.indexOf('p2RereadRows_(dbSheet', writeAt);
  const revisionAt = fn.indexOf('const newRevision =');
  // かつては SpreadsheetApp.flush() で確定させてから読み直していた。REST では
  // 書き込みは即時に確定し、読み直しはファサードが「書いたら次の読みで取り直す」
  // 仕組みで保証する（tests/sheets-api.test.mjs）。
  assert.ok(writeAt >= 0 && rereadAt > writeAt,
    'the week rows must be re-read from the sheet after writing');
  assert.ok(revisionAt > rereadAt, 'newRevision must be derived from the re-read rows');
  assert.match(fn.slice(revisionAt, revisionAt + 160), /afterState/);
  // 正規化後の値をクライアントへ返し、手元のデータをシートに揃える
  assert.match(fn, /days: savedDays/);
});

test('a revision mismatch is only a conflict when it would overwrite changes', () => {
  const perf = read('12_Performance.gs');
  const fn = perf.slice(perf.indexOf('function saveWeeklyPlanDataV2'), perf.indexOf('function getDbSchemaDiagnosticsFromWeb'));
  assert.match(fn, /currentRevision !== baseRevision && uniqueChangedRows\.length > 0/);
  // 競合応答には差分提示・上書き再送のための現在値を含める
  assert.match(fn, /current: \{ mondayDateStr, revision: currentRevision, days: beforeDays \}/);
  // 判定は変更適用後に行うが、書き込みより前であること
  assert.ok(fn.indexOf('conflict: true') < fn.indexOf('p2WriteChangedWeekRows_(dbSheet'));
});

test('every client save path goes through the serialization gate', () => {
  assert.match(plan, /function beginSaveRequest/);
  assert.match(plan, /function endSaveRequest/);
  assert.match(plan, /function whenSaveIdle/);
  assert.match(plan, /function adoptSavedWeekDays/);
  for (const [name, source] of [['App_Js_14_MultiClass', multiClass],
                                ['App_Js_15_DataProtection_Overrides', read('App_Js_15_DataProtection_Overrides.html')]]) {
    const begins = source.match(/beginSaveRequest\(\)/g) || [];
    const ends = source.match(/endSaveRequest\(\)/g) || [];
    // 保存の入口は手動保存とタブ切替などの自動保存の2本
    // （閲覧モードのセル操作の自動保存は、閲覧モードを読み取り専用にして無くなった）
    assert.ok(begins.length >= 2, `${name}: expected the gate on manual/auto saves, got ${begins.length}`);
    // 成功・失敗の両ハンドラで解放する(2経路×2)
    assert.ok(ends.length >= 4, `${name}: expected endSaveRequest in both handlers, got ${ends.length}`);
    assert.match(source, /adoptSavedWeekDays\(result, days/);
  }
  // 「保存してから実行」系も同じゲートを通す
  assert.match(plan, /function saveCurrentWeekOnce/);
  assert.match(plan, /await saveCurrentWeekOnce\('batch-autofill'\)/);
  assert.match(plan, /await saveCurrentWeekOnce\('shift-lessons'\)/);
});

test('the conflict dialog shows what differs and offers a non-destructive choice', () => {
  assert.match(plan, /function handleSaveConflict\(result, attemptedDays, overwrite\)/);
  assert.match(plan, /function summarizeWeekDiff/);
  const dialog = plan.slice(plan.indexOf('function handleSaveConflict'), plan.indexOf('// ====='  , plan.indexOf('function handleSaveConflict')));
  assert.match(dialog, /denyButtonText: 'この内容で上書き'/);
  assert.match(dialog, /cancelButtonText: '編集を続ける'/);
});
