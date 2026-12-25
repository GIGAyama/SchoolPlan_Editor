import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 編集モードでもコピー＆ペースト等のセル操作を使えるようにした変更の回帰防止(静的検査)。
// 壊れると「編集中の入力が消える」「古い値がコピーされる」など見つけにくい不具合になるため、
// 要となる呼び出し順・ガードをソース側で固定しておく。

const read = file => fs.readFileSync(file, 'utf8');

const core = read('App_Js_01_Core.html');
const plan = read('App_Js_02_Plan.html');
const css = read('App_Css_04_CellOps.html');
const app = read('App.html');

/** plan から関数 1 つ分の本文を取り出す（次の同インデントの function 宣言まで）。 */
function fnBody(name) {
  const start = plan.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `function ${name} not found`);
  const rest = plan.slice(start + 1);
  const next = rest.search(/\n {4}(?:function |var |const |\/\/ =====)/);
  return rest.slice(0, next === -1 ? undefined : next);
}

test('モードの切り替えは setEditMode ひとつだけが行う', () => {
  // グリッドの中身は renderWeekGrid が STATE.editMode を見て作り分けるので、
  // セルの姿は「描いた瞬間のモード」で固まる。代入だけして描き直さない経路があると、
  // ツールバーは「閲覧モード」なのにグリッドは編集用の入力欄のまま、という
  // 食い違いが残り、そこへ打った文字はどの保存経路にも拾われず消える。
  const files = ['App_Js_01_Core.html', 'App_Js_02_Plan.html', 'App_Js_10_Settings.html',
    'App_Js_14_MultiClass.html', 'App_Js_15_DataProtection_Overrides.html'];
  let total = 0;
  for (const f of files) total += (read(f).match(/STATE\.editMode\s*=[^=]/g) || []).length;
  assert.equal(total, 1, 'STATE.editMode への代入は setEditMode の中の1か所だけにすること');
});

test('モードを切り替えたら、必ずツールバーとグリッドの両方を作り直す', () => {
  const body = fnBody('setEditMode');
  assert.match(body, /STATE\.editMode = !!on/);
  assert.match(body, /updateEditUI\(\)/);
  assert.match(body, /renderWeekGrid\(/);
  assert.ok(body.indexOf('updateEditUI()') < body.indexOf('renderWeekGrid('),
    'ツールバーを整えてからグリッドを描くこと（描画は編集ボタンの表示状態を前提にしない）');
  // 描いた側のモードもDOMに残す（食い違いを画面でもテストでも見つけられるように）
  assert.match(fnBody('renderWeekGrid'), /grid\.dataset\.mode = isEdit \? 'edit' : 'view'/);
  // 閲覧モードなのに入力欄が残っていたら、打たれる前に作り直す（最後の保険）
  assert.match(plan, /e\.target\.blur\(\);\s*\n\s*if \(STATE\.weekData && STATE\.weekData\.days\) renderWeekGrid/);
});

test('編集開始時のスナップショットで未保存判定とキャンセルを行う', () => {
  // 編集モードのセル操作は STATE.weekData.days を書き換えるため、
  // days と比べる未保存判定では「操作したのに変更なし」と誤判定して保存が飛ぶ
  assert.match(core, /editBaseline: null,/);
  assert.doesNotMatch(core, /editBuffer/);
  assert.match(fnBody('savedWeekDays'), /STATE\.editBaseline \|\| STATE\.weekData\.days/);
  assert.match(fnBody('hasUnsavedChanges'), /savedWeekDays\(\)/);
  assert.match(fnBody('exitEditMode'), /STATE\.weekData\.days = baseline/);
  // 巻き戻した途中の状態を指す履歴を残すと、次の「元に戻す」で捨てた変更が復活する
  assert.match(fnBody('exitEditMode'), /STATE\.undoStack = \[\]/);
  assert.match(fnBody('exitEditMode'), /setEditMode\(false\)/);
  assert.match(fnBody('syncEditBaseline'), /STATE\.editBaseline = null/);
  // 出入りの全経路が通る updateEditUI でスナップショットを取り／捨てする
  assert.match(fnBody('updateEditUI'), /syncEditBaseline\(\)/);
  // 保存が通ったら、スナップショットは保存された内容に置き換える（直後の cancelEdit が
  // 保存前へ巻き戻さないように）。動きは week-data-integrity で確かめる
  assert.match(fnBody('adoptSavedWeekDays'), /STATE\.editBaseline = .*JSON\.stringify\(saved\)/);
});

test('セル操作は入力欄の内容を取り込んでから days を読み書きする', () => {
  assert.match(fnBody('syncEditBufferToState'), /STATE\.weekData\.days = current/);
  // 履歴に積む時点で取り込む。取り込まずに積むと入力途中の内容が履歴から抜ける
  assert.match(fnBody('pushUndo'), /syncEditBufferToState\(\)/);
  assert.match(fnBody('copyCellData'), /syncEditBufferToState\(\)/);
  assert.match(fnBody('undo'), /syncEditBufferToState\(\)/);
  assert.match(fnBody('redo'), /syncEditBufferToState\(\)/);
  // D&D は独自に回収せず pushUndo に一本化する
  assert.doesNotMatch(fnBody('handleDrop'), /collectCurrentEditData/);
});

test('sync で days が差し替わるため day は pushUndo の後に取り直す', () => {
  for (const name of ['pasteCellData', 'clearCellData']) {
    const body = fnBody(name);
    const undoAt = body.indexOf('pushUndo()');
    const dayAt = body.indexOf('var day = STATE.weekData.days[s.day]');
    assert.notEqual(undoAt, -1, `${name}: pushUndo not found`);
    assert.notEqual(dayAt, -1, `${name}: day lookup not found`);
    assert.ok(dayAt > undoAt, `${name}: day は pushUndo の後に取り直すこと`);
  }
});

test('週データを書き換える関数は、閲覧モードで素通りしない', () => {
  // 画面からの導線は renderWeekGrid が編集モードのときしか作らないが、
  // キーボードなど別経路から入れてしまうので、関数の入口でも止める。
  for (const name of ['pasteCellData', 'clearCellData', 'undo', 'redo',
                      'handleDrop', 'handleContextAction', 'insertTasksIntoCell',
                      'insertTaskIntoSelectedCell']) {
    assert.match(fnBody(name), /requireEditMode\(\)/, `${name} に閲覧モードのガードが無い`);
  }
  // 案内を出すだけで、勝手に編集モードへは入らない
  const guard = fnBody('requireEditMode');
  assert.match(guard, /if \(STATE\.editMode\) return true;/);
  assert.match(guard, /showToast\('info', VIEW_MODE_HINT\)/);
  assert.doesNotMatch(guard, /setEditMode|toggleEditMode/);
  // ドラッグ中は毎フレーム呼ばれるので、そこでは案内を出さない（無言で止める）
  for (const name of ['handleDragStart', 'handleDragOver', 'handleDragEnter']) {
    assert.match(fnBody(name), /if \(!STATE\.editMode\) return;/, `${name} のガードが無い`);
    assert.doesNotMatch(fnBody(name), /requireEditMode/, `${name} で案内を出すとドラッグ中に連発する`);
  }
});

test('閲覧モードでは、書き込みの配線そのものを作らない', () => {
  const body = fnBody('renderWeekGrid');
  // D&Dの受け取りも、コマの持ち出しも、編集モードのときだけ取り付ける
  // （editable は、編集モードで、しかもシートに行のある日）
  assert.match(body, /var editable = isEdit && !dayHasNoRow_\(day\);/);
  assert.match(body, /if \(editable\) \{\s*\n\s*cell\.addEventListener\('dragover'/);
  assert.match(body, /if \(editable\) \{[\s\S]{0,240}cell\.setAttribute\('draggable', 'true'\)/);
});

test('セル操作後の再描画は編集中のフォーカスとカーソル位置を保つ', () => {
  assert.match(fnBody('rerenderGridPreservingFocus'), /captureGridFocus\(\)[\s\S]*renderWeekGrid[\s\S]*restoreGridFocus/);
  assert.match(fnBody('restoreGridFocus'), /setSelectionRange/);
  for (const name of ['pasteCellData', 'clearCellData', 'undo', 'redo', 'handleDrop', 'handleContextAction']) {
    assert.match(fnBody(name), /rerenderGridPreservingFocus\(\)/, `${name} が素の renderWeekGrid を呼んでいる`);
  }
});

test('編集モードでも選択セルが入力欄のフォーカスに追従する', () => {
  // selectCell は編集モードでフォーカスを奪ってはいけない（入力が中断される）
  assert.match(fnBody('selectCell'), /opts && opts\.keepFocus/);
  assert.match(plan, /addEventListener\('focusin'/);
  assert.match(plan, /selectCellFromElement/);
});

test('編集モードの文字操作を奪わない', () => {
  // 文字を選択している間は、ブラウザ標準のコピー／右クリックメニューを優先する
  assert.match(plan, /if \(hasTextSelection\(e\.target\)\) return;/);
  // セル内のリンクの右クリックはブラウザ標準（新しいタブで開く等）に任せる
  assert.match(plan, /e\.target\.closest\('a'\)\) return;/);
  assert.match(plan, /isGridInput\(e\.target\) && !hasTextSelection\(e\.target\)/);
  // 長押しのメニューは廃した。閲覧モードは読むだけなので、タブレットでも
  // 長押し＝文字選択・コールアウト（コピー）というブラウザ標準のままにする。
  assert.doesNotMatch(plan, /attachTouchLongPress/);
  assert.doesNotMatch(read('App_Css.html'), /-webkit-touch-callout/);
});

test('コピーしたコマの貼り付けだけがセル単位のペーストになる', () => {
  assert.match(fnBody('copyCellData'), /STATE\.clipboardText = plainText/);
  assert.match(fnBody('isCellClipboardText'), /text === STATE\.clipboardText/);
  // 種類違いは静かに文字の貼り付けへ引き返す
  assert.match(plan, /pasteCellData\(\{ silent: true \}\)/);
  assert.match(fnBody('pasteCellData'), /opts && opts\.silent/);
});

test('セル操作メニューは編集モードでだけ、校時以外の行からも開ける', () => {
  // 閲覧モードは読むだけ。メニューの取り付けごと編集モードの中に閉じる
  // （editable は、編集モードで、しかもシートに行のある日）。
  assert.match(plan, /var editable = isEdit && !dayHasNoRow_\(day\);/);
  assert.match(plan, /if \(editable\) \{\s*\n\s*cell\.addEventListener\('contextmenu'/);
  // 別経路から呼ばれたときのために、メニュー自体も閲覧モードでは開かない
  assert.match(fnBody('showContextMenu'), /if \(!STATE\.editMode\) return;/);
  const menu = fnBody('showContextMenu');
  assert.match(menu, /ctxItem\('copy'/);
  assert.match(menu, /ctxItem\('paste'/);
  // 校時限定の操作は校時セルだけに出す
  assert.match(menu, /if \(isPeriod\) \{[\s\S]*clearDay[\s\S]*clearPeriod/);
  // 入力欄では Ctrl+Z が文字取り消しに使われるため、取り消しの入口をメニューにも置く
  assert.match(menu, /ctxItem\('undo'/);
  assert.match(menu, /ctxItem\('redo'/);
  assert.match(fnBody('handleContextAction'), /case 'undo':/);
  // 校時限定の操作を校時以外のセルで実行させない
  assert.match(fnBody('handleContextAction'), /case 'clearDay':\s*\n\s*if \(!isPeriod\) break;/);
});

test('編集モードのタッチ操作用に選択セルのハンドルを1つだけ出す', () => {
  const handle = fnBody('updateCellActionHandle');
  // シートに行の無い日のセルには出さない（選んでも、入れる所が無い）
  assert.match(handle, /if \(!STATE\.editMode \|\| !cell \|\| cell\.classList\.contains\('no-row'\)\) return;/);
  assert.match(handle, /cellActionHandle/);
  // 入力中のフォーカスとカーソル位置を奪わない
  assert.match(handle, /mousedown[\s\S]*preventDefault/);
  // 再描画でセルごと作り直されるため付け直す
  assert.match(fnBody('renderWeekGrid'), /refreshCellActionHandle\(\)/);
  assert.match(css, /\.cell-action-handle \{/);
  // App_Css.html は保守性の警告閾値(5000行)に達しているので追加分は別ファイルに置く
  assert.match(read('App.html'), /include\('App_Css_04_CellOps'\)/);
  // 編集モードの選択セルは背景を塗らない（入力文字が読みにくくなる）。
  // 白で固定もしない（文字の色は表示テーマで変わるので、暗い画面では白地に薄い灰色になる）
  assert.match(css, /\.edit-mode \.grid-cell\.selected \{\s*background: var\(--surface\) !important;/);
  assert.match(read('App_Css.html'), /\.edit-mode \.grid-cell:not\(\.grid-label\):not\(\.grid-header\) \{\s*background: var\(--surface\);/);
});

test('セル上に常時出すボタンは置かず、⋮ のメニューに集約する', () => {
  // 常時表示のボタンが増えて、入力中の文字がその下に隠れていた。
  // セルの中は文字だけにして、入口は選択中セルの ⋮ と右クリックのメニューだけにする。
  assert.doesNotMatch(fnBody('renderWeekGrid'), /link-insert-btn|field-task-btn/);
  assert.doesNotMatch(fnBody('renderPeriodEdit'), /unit-picker-btn|free-slot-btn|period-link-btn/);
  assert.doesNotMatch(read('App_Css.html'), /\.link-insert-btn|\.field-task-btn|\.free-slot-btn|\.period-link-btn/);
  // ⋮ はもう他のボタンを避けて寄る必要がない
  assert.doesNotMatch(fnBody('updateCellActionHandle'), /offset/);

  // 移設先はメニュー。行の種類でどれを出すかが変わるので rowKey を受け取る
  const menu = fnBody('showContextMenu');
  assert.match(menu, /^unction showContextMenu\(e, dayIdx, pIdx, rowKey\)/);
  for (const a of ['link', 'task', 'unit', 'free']) {
    assert.match(menu, new RegExp(`ctxItem\\('${a}'`), `メニューに ${a} が無い`);
  }
  // 閲覧モードには入力欄が無いので出さない
  assert.match(menu, /if \(STATE\.editMode\) \{/);
  // 「タスクから選択」は日課レベルの行だけ（校時セルは単元マスタ側が振り分ける）
  assert.match(menu, /TASK_FIELD_KEYS\.indexOf\(rowKey\) >= 0/);

  const act = fnBody('handleContextAction');
  for (const a of ['link', 'task', 'unit', 'free']) {
    assert.match(act, new RegExp(`case '${a}':`), `handleContextAction に ${a} が無い`);
  }
  // 校時限定 / 校時以外限定の操作を、別の種類のセルで実行させない
  assert.match(act, /case 'unit':\s*\n\s*if \(!isPeriod\) break;/);
  assert.match(act, /case 'free':\s*\n\s*if \(!isPeriod\) break;/);
  assert.match(act, /case 'task':\s*\n\s*if \(isPeriod\) break;/);
});

test('入力欄を直接いじる項目では再描画しない', () => {
  // ダイアログを開くだけ・textarea を書き換えるだけの項目で再描画すると、
  // 入力途中の内容がセルごと作り直されて消える
  const act = fnBody('handleContextAction');
  const tail = act.slice(act.indexOf("case 'link':"), act.indexOf("case 'copy':"));
  assert.doesNotMatch(tail, /rerenderGridPreservingFocus/);
});

test('空き時間の状態はボタンの色ではなくセルの見た目で示す', () => {
  // 「空」ボタンを廃したので、代わりに教科名の帯を塗って状態が分かるようにする
  assert.match(fnBody('renderWeekGrid'), /cell\.classList\.add\('free-slot'\)/);
  const toggle = fnBody('toggleFreeSlot');
  assert.match(toggle, /^unction toggleFreeSlot\(dayIdx, pIdx\)/);
  assert.match(toggle, /classList\.add\('free-slot'\)/);
  assert.match(toggle, /classList\.remove\('free-slot'\)/);
  assert.match(css, /\.edit-mode \.grid-cell\.free-slot \.period-subject-input \{/);
});

test('⋮ の下に文字が潜り込まないよう、上端の入力欄に右余白を常設する', () => {
  // 選択中だけ空けるとセルを選ぶたびに文字がずれるため、編集モード中はずっと空ける
  assert.doesNotMatch(css, /\.edit-mode \.grid-cell\.selected \.period-subject-input/);
  assert.match(css, /\.edit-mode \.grid-cell \.period-subject-input,\s*\n\s*\.edit-mode \.grid-cell > textarea:not\(\[data-period\]\) \{[\s\S]*padding-right: 22px;[\s\S]*box-sizing: border-box;/);
});

test('編集モードの操作ヒントと使い方の説明が実装と揃っている', () => {
  assert.match(app, /id="modeHint"/);
  assert.match(css, /\.mode-hint \{/);
  // ヒントは ⋮ が入口であることを伝える
  assert.match(fnBody('updateEditUI'), /hint\.textContent = '.*⋮.*'/);
  const help = fnBody('showShortcutHelp');
  assert.match(help, /文字を選択していない時にコマ全体のコピー/);
  assert.match(help, /セル操作メニュー（編集モード）/);
  // リンク挿入などがメニューへ移ったことをヘルプでも案内する
  assert.match(help, /リンク挿入・単元マスタから選択・タスクから選択・空き時間の切替も、すべてこのメニュー/);
});
