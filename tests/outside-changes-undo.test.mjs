// 「元に戻す」で、前とまったく同じ所に戻ることの検査（22_OutsideReview.gs・21_OutsideChanges.gs）。
//
// 「元に戻す」は、先生が最後にたよる操作。次のどれかがあると、押す前より悪くなる:
//   - 消えた行の下が1つずつずれる・先生のメモが、ほかの行のものになる
//   - 途中で通信が切れて、もう一度押しても元どおりにならない
//   - アプリでとなりの欄を直しただけで、まだ見ていない変わった所が「確かめた」ことになる
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { callFunction, withRuntime, serialFromYmd } from './helpers/gas-runtime.mjs';
import { outsideWorld, MONDAY, PLAN, UNITS, TASKS, UNIT_ROWS, EMAIL } from './helpers/outside-changes.mjs';

const THU = '2026/12/24';
const clean = (answer, message) => {
  assert.equal(answer.count, 0, `${message || ''} ${JSON.stringify([answer.days, answer.tables, answer.headings])}`);
};
const undoUnits = w => w.resolve({ scope: 'units', sig: w.check().tables[0].sig, action: 'undo' });
const undoTasks = w => w.resolve({ scope: 'tasks', sig: w.check().tables.find(card => card.kind === 'tasks').sig, action: 'undo' });
const undoDays = w => w.resolve({ scope: 'days', sig: w.check().daysSig, action: 'undo' });
const linesOf = card => card.items.flatMap(item => (item.lines.length > 0
  ? item.lines.map(line => `${item.name} ${line.label}：${line.before} → ${line.after}`) : [`${item.name} ${item.kind}`]));
/** 画面に見えている文字（書式もふくめて、本物のシートで先生の目に入るもの）。 */
const shown = (w, title) => {
  const sheet = w.sheet(title);
  return sheet.grid.map((row, r) => [...(row || [])].map((value, c) => (value === '' || value === undefined || value === null
    ? '' : w.world.google.formatValue(value, w.world.google.cellFormat(sheet, r + 1, c + 1)))))
    .map(row => { while (row.length && row[row.length - 1] === '') row.pop(); return row; });
};
/**
 * 通信を1回だけ失敗させる。{ reached: true } なら、Google には届いたのに、返事が来なかった形。
 * { busy: true } なら、届いて書きかえも済んだのに、「いま応えられない」（503）と返ってきた形。
 */
function breakOnce(w, matches, { reached = false, busy = false } = {}) {
  const google = w.world.google;
  const real = google.fetch;
  const line = { broken: false };
  google.fetch = function (url, options) {
    const text = decodeURIComponent(url) + ' ' + String((options && options.payload) || '');
    if (line.broken || !matches(text)) return real.call(this, url, options);
    line.broken = true;
    if (reached || busy) real.call(this, url, options);
    if (busy) return { getResponseCode: () => 503, getContentText: () => 'The service is currently unavailable.', getHeaders: () => ({}) };
    throw new Error('Exception: Address unavailable');
  };
  line.mend = () => {
    google.fetch = real;
    assert.ok(line.broken, '失敗させる通信がありませんでした。検査になる条件に直してください');
  };
  return line;
}
/** キャッシュの期限が切れたあと（次の日に開いた形）。 */
const nextDay = w => w.world.userCache.clear();

// ===== 単元マスタ・タスクの行 =====

test('単元の行がどこで消えても、1回の「元に戻す」で、行の並びも、右の列のメモも元どおりになる', () => {
  const w = outsideWorld();
  const grid = () => w.sheet(UNITS).grid;
  UNIT_ROWS.forEach((row, index) => { grid()[index + 1][8] = `メモ${index + 1}`; });
  const before = w.texts(UNITS);
  const cases = {
    '単元の1時間目': [1], '単元の途中': [3], '単元の最後': [4], '続いた2行': [2, 3], 'とびとびの3行': [1, 3, 6],
    '単元まるごと': [5, 6, 7], '表のいちばん下': [9], '1行だけ残す': [1, 2, 3, 4, 6, 7, 8, 9]
  };
  for (const [name, gone] of Object.entries(cases)) {
    gone.slice().sort((a, b) => b - a).forEach(row => grid().splice(row, 1));
    clean(undoUnits(w), name);
    // 消えた行のメモは、行ごと無くなっているので戻せない。残っていた行のメモは、その行についたまま
    assert.deepEqual(w.texts(UNITS), before.map((row, index) => (gone.includes(index) ? row.slice(0, 5) : row)), name);
    UNIT_ROWS.forEach((row, index) => { grid()[index + 1][8] = `メモ${index + 1}`; });
    clean(w.check(), name + 'のあと');
  }
});

test('行が並べかえられ、消され、足され、直されていても、メモは自分の行についたまま戻る', () => {
  const w = outsideWorld();
  const grid = () => w.sheet(UNITS).grid;
  UNIT_ROWS.forEach((row, index) => { grid()[index + 1][8] = `メモ${index + 1}`; });
  const before = w.texts(UNITS);
  const [head, ...rows] = grid();
  rows.splice(4, 1);                                     // 小数の1時間目を消す
  rows.reverse();                                        // 上下をさかさまにする
  rows[0][4] = '動きを話し合う';                          // 冬の星の2時間目を直す
  rows.splice(3, 0, ['体育', 'なわとび', 1, 1, '前とび']);  // 知らない単元を足す
  w.sheet(UNITS).grid = [head, ...rows];
  clean(undoUnits(w));
  assert.deepEqual(w.texts(UNITS), before.map((row, index) => (index === 5 ? row.slice(0, 5) : row)));
});

test('足された行を消すとき、その行の右に何か書いてあれば、完全バックアップに残して、そう伝える', () => {
  const w = outsideWorld();
  w.sheet(UNITS).grid.push(['体育', 'なわとび', 1, 1, '前とび']);
  assert.doesNotMatch(undoUnits(w).message, /完全バックアップ/);
  w.sheet(UNITS).grid.push(['体育', 'なわとび', 1, 1, '前とび', '', '', '', '体育館を予約する']);
  const answer = undoUnits(w);
  assert.match(answer.message, /消した行の右に書いてあったものは、完全バックアップに残っています。/);
  const backups = [...w.world.google.spreadsheets.values()].filter(file => file !== w.file);
  assert.ok(backups.some(file => JSON.stringify(file.sheets.map(sheet => sheet.grid)).includes('体育館を予約する')));
});

test('空だったシートに足された行を消すとき、見出しの下に行が1つも無くならない（Google に断られるため）', () => {
  const w = outsideWorld({ prepared: false });
  w.check();
  const sheet = w.sheet(UNITS);
  sheet.rowCount = 3; // 使わない行を消してある
  sheet.grid.push(['体育', 'なわとび', 2, 1, '前とび'], ['体育', 'なわとび', 2, 2, '後ろとび']);
  clean(undoUnits(w));
  assert.deepEqual(w.texts(UNITS).filter(row => row.length > 0), [['教科', '単元名', '総時間数', '何時間目', '時間ごとの学習活動']]);
});

test('下の行がすべて消されて、見出しだけになったシートも、元に戻る（Google に断られる行の足しかたをしない）', () => {
  for (const title of [UNITS, TASKS, PLAN]) {
    const w = outsideWorld({ prepared: false });
    w.sheet(UNITS).grid.push(...UNIT_ROWS.map(row => row.slice()));
    w.ok('saveTasksFromWebApp', [{ content: '通知表の下書き', dueDate: '2026-12-26' }, { content: 'しおり', dueDate: '' }]);
    clean(w.check());
    const before = shown(w, title);
    w.sheet(title).grid.splice(1); // アプリは、消える前のシートの大きさを、まだおぼえている
    w.sheet(title).rowCount = 1;
    clean(title === PLAN ? undoDays(w) : title === UNITS ? undoUnits(w) : undoTasks(w), title);
    assert.deepEqual(shown(w, title), before, title);
  }
});

test('中身だけが消された行は、行を足さずに、その行に戻す', () => {
  const w = outsideWorld();
  for (const [title, undo, rows] of [[UNITS, undoUnits, [3, 4]], [TASKS, undoTasks, [1]]]) {
    const sheet = w.sheet(title);
    rows.forEach(row => { sheet.grid[row][9] = 'メモ' + row; });
    const before = w.texts(title);
    rows.forEach(row => sheet.grid[row].fill('', 0, 8));
    clean(undo(w), title);
    assert.deepEqual(w.texts(title), before, title);
  }
});

test('タスクの行が消えても、期日は日付のまま、もとの場所に戻る', () => {
  const w = outsideWorld();
  w.ok('saveTasksFromWebApp', [{ content: '図工の材料', dueDate: '2027-01-12' }]);
  const before = shown(w, TASKS);
  w.sheet(TASKS).grid.splice(2, 1);
  clean(undoTasks(w));
  assert.deepEqual(shown(w, TASKS), before);
  assert.equal(w.sheet(TASKS).grid[2][3], serialFromYmd(2027, 1, 8));
});

test('何十件のタスクが変えられていても、戻すための通信の回数は変わらない', () => {
  const fetches = [3, 60].map(count => {
    const w = outsideWorld();
    w.ok('saveTasksFromWebApp', Array.from({ length: count }, (_, index) => ({ content: `仕事${index}` })));
    const before = w.texts(TASKS);
    w.sheet(TASKS).grid.slice(3).forEach(row => { row[5] = '完了'; });
    clean(undoTasks(w));
    const used = w.lastFetches;
    assert.deepEqual(w.texts(TASKS), before);
    assert.equal(w.ok('listTrashFromWeb').items.length, count, '戻す前のタスクは、ごみ箱に残る');
    return used;
  });
  assert.equal(fetches[0], fetches[1]);
});

test('行の動かしかた：どんなふうに消され、足され、並べかえられていても、控えの並びに戻る', () => {
  const w = outsideWorld({ prepared: false });
  withRuntime(w.world, EMAIL, ctx => {
    const table = vm.runInContext('ocTables_()', ctx)[UNITS];
    const layoutRows = vm.runInContext('ocLayoutRows_', ctx);
    const changeRows = vm.runInContext(`(steps) => {
      getSs_().refresh_();
      getSs_().getSheetByName(SHEET_NAME_UNIT_MASTER).changeRows_(steps);
    }`, ctx);
    Object.assign(w.sheet(UNITS), { grid: [['見出し'], ['a'], ['b']], rowCount: 3 });
    changeRows([{ remove: 2, count: 1 }, { insert: 2, count: 1, likeBelow: true }]); // 行を消したので、2より下はもう無い
    for (let seed = 1; seed <= 400; seed++) {
      let state = seed * 7919;
      const next = limit => { state = (state * 48271) % 2147483647; return state % limit; };
      const wanted = Array.from({ length: next(8) }, (_, i) => (
        ['国語', ['ごんぎつね', '新聞'][next(2)], '4', String(i + 1), ['読む', '書く', '', '練習'][next(4)]]));
      const sheet = [['見出し'], ...wanted.map(row => row.slice())];
      for (let i = next(5); i > 0; i--) {
        const at = 1 + next(sheet.length);
        const kind = next(5);
        if (kind === 0) sheet.splice(at, 1);
        else if (kind === 1) sheet.splice(at, 0, ['算数', '小数', '3', String(i), 'たし算']);
        else if (kind === 2) sheet.splice(at, 0, []);
        else if (kind === 3 && sheet[at]) sheet.splice(1 + next(sheet.length - 1), 0, ...sheet.splice(at, 1));
        else if (sheet[at]) sheet[at][4] = 'AIの活動';
      }
      const layout = layoutRows(table, sheet, wanted);

      // 決まった手順で、シートを本当に動かしてみる（にせの Google も、本物が断る動かしかたは断る）。
      // 下に空いた行が、1つも無いこともある。右のほうの列に、もとの行の番号をメモしておく
      const units = w.sheet(UNITS);
      units.grid = sheet.map((texts, index) => { const row = texts.slice(); row[8] = 'もと' + index; return row; });
      units.rowCount = sheet.length + [0, 1, 20][seed % 3];
      changeRows(layout.steps);
      assert.equal(units.grid[0][8], 'もと0', '見出しは動かない');
      [...layout.places].forEach((place, index) => {
        const row = units.grid[place.row - 1];
        assert.equal(row[8], place.from < 0 ? undefined : 'もと' + place.from, `seed ${seed}: 書きこむ行がずれています`);
        wanted[index].forEach((text, column) => { row[column] = text; });
      });
      assert.deepEqual(units.grid.slice(1).map(row => row.slice(0, 5)).filter(texts => texts.some(Boolean)), wanted, `seed ${seed}`);
    }
  });
});

// ===== 途中で通信が切れたとき =====

test('「元に戻す」の途中で通信が切れても、もう一度押せば元どおり（行が増えたり、曜日が抜けたりしない）', () => {
  const breaks = {
    '行を動かす前': [/insertDimension|moveDimension/, {}],
    '行を動かして、返事が来ない': [/insertDimension|moveDimension/, { reached: true }],
    '行を動かしたのに、いま応えられないと返ってくる': [/insertDimension|moveDimension/, { busy: true }],
    '中身を書く前': [/values:batchUpdate/, {}],
    '中身を書いて、返事が来ない': [/values:batchUpdate/, { reached: true }]
  };
  const scenes = {
    [UNITS]: { damage: w => { w.sheet(UNITS).grid.splice(4, 1); w.sheet(UNITS).grid.splice(1, 1); }, undo: undoUnits },
    [TASKS]: { damage: w => { w.sheet(TASKS).grid.splice(1, 1); }, undo: undoTasks },
    [PLAN]: { damage: w => { w.sheet(PLAN).grid.splice(w.rowOf('2026/12/23'), 2); w.sheet(PLAN).grid.splice(w.rowOf('2026/12/21'), 1); }, undo: undoDays }
  };
  for (const [title, scene] of Object.entries(scenes)) {
    for (const [name, [pattern, how]] of Object.entries(breaks)) {
      const w = outsideWorld();
      const before = w.texts(title);
      scene.damage(w);
      w.check();
      // 復元ポイントやごみ箱へ書くところではなく、そのシートへ書くところで切る
      const target = pattern.test('values:batchUpdate') ? `'${title}'!` : '';
      const line = breakOnce(w, text => pattern.test(text) && text.includes(target), how);
      assert.throws(() => scene.undo(w), /失敗しました/, `${title} ${name}`);
      line.mend();
      nextDay(w);
      if (w.check().count > 0) clean(scene.undo(w), `${title} ${name}`);
      assert.deepEqual(w.texts(title), before, `${title} ${name}`);
    }
  }
});

test('はじめの用意の途中で通信が切れても、「8:15」や「1/2」が、ただの数に見えるようにならない', () => {
  const breaks = {
    '見えている文字を書くとき': `'${PLAN}'!`, '書式を変えるとき': 'repeatCell', '控えのシートを足すとき': 'addSheet', '控えを書くとき': '_週案_控え_データベース'
  };
  for (const [name, part] of Object.entries(breaks)) {
    for (const reached of [false, true]) {
      const w = outsideWorld({ prepared: false });
      const row = w.rowOf(THU);
      [['時程', '8:15'], ['宿題', '1/2'], ['持ち物', '100']].forEach(([header, text]) => (
        w.world.google.writeValues(w.sheet(PLAN), row + 1, w.column(PLAN, header) + 1, [[text]], 'USER_ENTERED')));
      assert.deepEqual([typeof w.get(THU, '時程'), typeof w.get(THU, '宿題')], ['number', 'number'], '足場の確かめ：時刻や日付に変わっている');
      const before = shown(w, PLAN);
      const line = breakOnce(w, text => /batchUpdate/.test(text) && text.includes(part), { reached });
      w.check();
      line.mend();
      nextDay(w);
      const answer = w.check();
      assert.deepEqual(shown(w, PLAN), before, `${name} ${reached}`);
      clean(answer, name);
      assert.deepEqual(answer.notes, [], '作りかけで止まっただけなので、「使えなくなった」とは言わない');
      assert.equal(w.ok('getWeeklyPlanDataV2', MONDAY).days[3].homework, '1/2', '見えているとおりに、アプリにも出る');
    }
  }
});

test('控えの作り直しは、シートの行が減ったばかりでも終わる（おぼえている行の数で書式を付けない）', () => {
  const w = outsideWorld();
  const flags = w.world.userProps.get(EMAIL);
  const flag = Object.keys(flags).find(key => key.startsWith('oc::') && key.endsWith('::' + PLAN));
  flags[flag] = 'stale';
  const plan = w.sheet(PLAN);
  plan.rowCount = plan.grid.length; // 下の空いた行を、シートの方で消した。アプリは、前の大きさをおぼえている
  clean(w.check());
  assert.equal(flags[flag], 'ready');
});

test('単元の取りこみが途中で止まって単元マスタが空になっても、次に開くと分かり、元に戻せる', () => {
  const w = outsideWorld();
  const before = w.texts(UNITS);
  const line = breakOnce(w, text => text.includes(`/values/'${UNITS}'!`) && !text.includes(':clear') && text.includes('valueInputOption'));
  const result = w.call('applyExtractedUnitsFromWeb', [{ subject: '算数', unitName: '面積', totalHours: 1, hourlyActivities: [{ hour: 1, activity: '広さ' }] }], {});
  line.mend();
  assert.equal(result.success, false);
  assert.notDeepEqual(w.texts(UNITS), before, '足場の確かめ：消してから書くまでのあいだに止まっている');
  assert.equal(w.check().tables[0].items.every(item => item.kind === 'removed'), true);
  clean(undoUnits(w));
  assert.deepEqual(w.texts(UNITS).filter(row => row.length > 0), before);
});

test('控えが読めない・書けない一瞬があっても、まだ確かめていない所の知らせは消えない', () => {
  for (const reached of ['batchGet', 'batchUpdate']) {
    const w = outsideWorld();
    w.sheet(TASKS).grid[1][7] = 'AIが書いたメモ';
    w.put(THU, '持ち物', 'AIが書いた持ち物');
    w.check();
    const line = breakOnce(w, text => text.includes(`values:${reached}`) && text.includes('_週案_控え_タスク'));
    w.ok('updateTaskStatusFromWebApp', w.sheet(TASKS).grid[2][0], '完了');
    line.mend();
    nextDay(w);
    const answer = w.check();
    assert.deepEqual(answer.days.map(day => day.date), [THU]);
    assert.ok(linesOf(answer.tables[0]).includes('通知表の下書き メモ： → AIが書いたメモ'), reached);
  }
});

// ===== アプリの操作と重なったとき =====

test('同じ単元・同じタスクをアプリで直しても、まだ確かめていない所は知らせに残り、そこだけを戻せる', () => {
  const w = outsideWorld();
  const units = w.sheet(UNITS);
  const unit = row => ({ subject: units.grid[row][0], unitName: units.grid[row][1], totalHours: units.grid[row][2], hourNum: units.grid[row][3], activity: units.grid[row][4] });
  units.grid[3][4] = 'AIが書いた活動';
  w.ok('updateUnitMasterRow', 2, { ...unit(1), activity: '全文を音読する' }, unit(1));
  assert.deepEqual(linesOf(w.check().tables[0]), ['国語「ごんぎつね」 3時間目の学習活動：気持ちを考える → AIが書いた活動']);

  w.sheet(TASKS).grid[1][7] = 'AIが書いたメモ';
  w.ok('updateTaskStatusFromWebApp', w.sheet(TASKS).grid[1][0], '完了');
  assert.deepEqual(linesOf(w.check().tables[1]), ['通知表の下書き メモ： → AIが書いたメモ']);

  undoUnits(w);
  clean(undoTasks(w));
  assert.deepEqual([units.grid[1][4], units.grid[3][4]], ['全文を音読する', '気持ちを考える'], 'アプリで直した所はそのまま');
  assert.deepEqual([w.sheet(TASKS).grid[1][5], w.sheet(TASKS).grid[1][7] || ''], ['完了', '']);
});

test('アプリの外で消えた時間・変わった活動は、アプリで単元の名前や時間数を変えても、知らせに残る', () => {
  const units = w => w.sheet(UNITS).grid;
  const names = {
    '単元の名前を直す': w => w.ok('batchUpdateUnitMaster', [1, 2, 3].map(row => ({
      rowIndex: row + 1,
      data: { subject: units(w)[row][0], unitName: 'ごんぎつねを読む', totalHours: units(w)[row][2], hourNum: units(w)[row][3], activity: units(w)[row][4] }
    }))),
    '時間数を増やす': w => w.ok('applyUnitTotalHours', '国語', 'ごんぎつね', 5),
    '別の行を足す': w => {
      const [subject, unitName, totalHours, hourNum, activity] = units(w)[1];
      return w.ok('insertUnitMasterRow', 2, { subject, unitName, totalHours, hourNum: 9, activity: 'アプリで足した時間' }, { subject, unitName, totalHours, hourNum, activity });
    }
  };
  for (const [name, operate] of Object.entries(names)) {
    const w = outsideWorld();
    units(w).splice(4, 1);                    // ごんぎつねの4時間目（感想を書く）が消えた
    units(w)[2][4] = 'AIが書いた活動';         // 2時間目が書きかえられた
    operate(w);
    const lines = w.check().tables.flatMap(linesOf).join('\n');
    assert.match(lines, /場面を分ける → AIが書いた活動/, `${name}\n${lines}`);
    undoUnits(w);
    clean(w.check(), name);
    const activities = units(w).map(row => row[4]);
    assert.ok(activities.includes('場面を分ける') && activities.includes('感想を書く'), `${name}: ${activities}`);
  }
});

test('消えた単元のすぐ上の単元を、アプリで長くしてから戻しても、単元が2つに分かれない', () => {
  const w = outsideWorld();
  const units = w.sheet(UNITS).grid;
  units.splice(5, 3); // 小数（3時間）が、まるごと消えた
  w.ok('applyUnitTotalHours', '国語', 'ごんぎつね', 5);
  clean(undoUnits(w));
  assert.deepEqual(units.slice(1).filter(row => row && row[1]).map(row => `${row[1]}${row[3]}`),
    ['ごんぎつね1', 'ごんぎつね2', 'ごんぎつね3', 'ごんぎつね4', 'ごんぎつね5', '小数1', '小数2', '小数3', '冬の星1', '冬の星2']);
  w.ok('applyUnitTotalHours', '国語', 'ごんぎつね', 6);
});

test('アプリの外で消えた行を、アプリで入れ直したら、もう知らせない（元に戻すと2つになるため）', () => {
  const w = outsideWorld();
  const [subject, unitName, totalHours, hourNum, activity] = w.sheet(UNITS).grid[1];
  const [gone] = w.sheet(UNITS).grid.splice(2, 1);
  assert.equal(w.check().count, 1);
  w.ok('insertUnitMasterRow', 2, { subject, unitName, totalHours, hourNum: 2, activity: gone[4] }, { subject, unitName, totalHours, hourNum, activity });
  clean(w.check());
});

test('アプリの外で足された単元・タスクは、アプリでほかの行を直しても、知らせに残る', () => {
  const w = outsideWorld();
  w.sheet(UNITS).grid.push(['体育', 'なわとび', 1, 1, '前とび']);
  w.sheet(TASKS).grid.push(['tsk_ai000001', 'AIが足したタスク', '', '', '', '未着手', '中', '']);
  const [subject, unitName, totalHours, hourNum, activity] = w.sheet(UNITS).grid[1];
  const unit = { subject, unitName, totalHours, hourNum, activity };
  w.ok('updateUnitMasterRow', 2, { ...unit, activity: '全文を音読する' }, unit);
  w.ok('updateTaskStatusFromWebApp', w.sheet(TASKS).grid[1][0], '完了');
  assert.deepEqual(w.check().tables.flatMap(linesOf), ['体育「なわとび」 added', 'AIが足したタスク added']);
});

test('足されたタスクをアプリで直せば、先生は見ている。もう知らせない', () => {
  const w = outsideWorld();
  w.sheet(TASKS).grid.push(['tsk_ai000001', 'AIが足したタスク', '', '', '', '未着手', '中', '']);
  assert.equal(w.check().count, 1);
  w.ok('updateTaskStatusFromWebApp', 'tsk_ai000001', '進行中');
  clean(w.check());
});

test('控えができる前に始まっていた保存も、控えに写る（自分の保存を「アプリの外」と言わない）', () => {
  const w = outsideWorld({ prepared: false });
  w.saveWeek(days => { days[0].homework = '漢字'; }); // 復元ポイントのシートは、もうある
  const week = w.ok('getWeeklyPlanDataV2', MONDAY);
  w.world.userCache.clear(); // シートの構成を、保存する側が自分で読んだばかりの形（覚えていた構成なら、取り直すきっかけがある）
  withRuntime(w.world, EMAIL, ctx => {
    vm.runInContext(`getSs_().getSheets(); tGetProp_('oc::' + getSs_().getId() + '::データベース')`, ctx); // まだ控えは無い
    w.check(); // ほかの窓で、控えができた
    week.days[3].homework = '音読';
    ctx.__days = JSON.stringify(week.days);
    const saved = vm.runInContext(`saveWeeklyPlanDataProtected('${MONDAY}', JSON.parse(__days), '${week.revision}', 'web', 'データベース')`, ctx);
    assert.equal(saved.success, true, saved.error);
  });
  assert.equal(w.get(THU, '宿題'), '音読');
  clean(w.check());
});

test('同じスプレッドシートを使う別の先生が控えを作った直後の保存も、控えに写る', () => {
  const w = outsideWorld({ prepared: false });
  const colleague = 'colleague@example.jp';
  const call = (name, ...args) => {
    const result = callFunction(w.world, colleague, name, args);
    assert.ok(result.ok && result.value.success !== false, result.error || JSON.stringify(result.value));
    return result.value;
  };
  const save = homework => {
    const week = call('getWeeklyPlanDataV2', MONDAY);
    week.days[1].homework = homework;
    call('saveWeeklyPlanDataProtected', MONDAY, week.days, week.revision, 'web', PLAN);
  };
  call('linkMyDatabase', w.teacher.spreadsheetId);
  save('漢字'); // 復元ポイントなどのシートは、もうある。シートの構成を、5分間おぼえる
  w.check(); // もう一人が新しい版を開き、控えができた。印は、その人のプロパティにだけ付く
  save('音読');
  assert.equal(w.get('2026/12/22', '宿題'), '音読');
  clean(w.check(), '同僚の保存を「アプリの外」と言わない');
});

// ===== 週案の日 =====

test('時程も元に戻る。戻す前の時程は、復元ポイントの見くらべに出て、取り出せる', () => {
  const w = outsideWorld();
  w.put(THU, '時程', '午前5時間');
  clean(undoDays(w));
  assert.equal(w.get(THU, '時程'), '');
  const point = w.ok('listRestorePointsFromWeb', 20).items.find(item => /アプリの外で変わった所を戻す前/.test(item.label));
  const preview = w.ok('previewWeekSnapshotFromWeb', point.id);
  assert.match(JSON.stringify(preview), /時程/);
  w.ok('restoreWeekSnapshotFromWeb', point.id);
  assert.equal(w.get(THU, '時程'), '午前5時間');
  clean(w.check(), 'アプリの操作で戻したので、「アプリの外」ではない');
  assert.doesNotMatch(JSON.stringify(w.ok('previewWeekSnapshotFromWeb', point.id)), /時程/, '戻したあとは、ちがう所が無い');
  // 時程の入っていない、ふだんの復元ポイントでは、時程に手を付けない
  const normal = w.ok('createWeekRestorePointFromWeb', MONDAY, 'テスト');
  assert.doesNotMatch(JSON.stringify(w.ok('previewWeekSnapshotFromWeb', normal.snapshotId)), /時程/);
  w.ok('restoreWeekSnapshotFromWeb', normal.snapshotId);
  assert.equal(w.get(THU, '時程'), '午前5時間');
});

test('見出しが消えているあいだに、その日を確かめても、見出しを戻したときに「変わった」と出ない', () => {
  const w = outsideWorld();
  w.saveWeek(days => { days[3].items = '画用紙'; });
  const column = w.column(PLAN, '持ち物');
  w.sheet(PLAN).grid[0][column] = '';
  w.put(THU, '行事', '避難訓練');
  const answer = w.check();
  w.resolve({ scope: 'day', date: THU, sig: answer.days[0].sig, action: 'accept' });
  w.sheet(PLAN).grid[0][column] = '持ち物';
  clean(w.check());
  assert.equal(w.get(THU, '持ち物'), '画用紙');
});

test('週案の行を1年ぶん全部消されても、曜日・第何週もふくめて元に戻る', () => {
  const w = outsideWorld();
  const before = shown(w, PLAN);
  w.sheet(PLAN).grid.splice(1);
  const answer = w.check();
  assert.ok(answer.totalDays > 300);
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  assert.deepEqual(shown(w, PLAN), before);
});

test('日付の列に数字だけ（20261224 など）が入っていても、週は開ける。読める数字なら日付に直す', () => {
  const w = outsideWorld();
  const column = w.column(PLAN, '日付');
  const before = shown(w, PLAN);
  for (const [typed, repaired] of [[20261224, true], ['20261224', true], [202612241, false], [0, false], [-5, false]]) {
    const row = w.rowOf(THU);
    w.setCell(PLAN, row, column, typed);
    nextDay(w);
    assert.equal(w.ok('getWeeklyPlanDataV2', MONDAY).days[4].event, '終業式', `${typed}: ほかの日は読める`);
    const answer = w.check();
    if (repaired) {
      clean(answer, String(typed));
      assert.deepEqual(answer.notes, ['日付が、アプリの読めない形で入っていた行を直しました（2026/12/24）。']);
    } else {
      assert.deepEqual(answer.days.map(day => [day.date, day.kind]), [[THU, 'missing']], String(typed));
      clean(undoDays(w), String(typed));
    }
    assert.deepEqual(shown(w, PLAN), before, `${typed}: 行は増えず、その行の日付が直る`);
  }
});

test('1マスにおさまる数式があっても、ほかのマスは直して戻せる。数式の結果は戻さず、そう伝える', () => {
  const w = outsideWorld();
  const sheet = w.sheet(PLAN);
  const formula = (dateStr, header, text, value) => {
    const row = w.rowOf(dateStr);
    w.setCell(PLAN, row, w.column(PLAN, header), value);
    sheet.formulas = { ...sheet.formulas, [`${row + 1},${w.column(PLAN, header) + 1}`]: text };
  };
  formula('2026/12/21', '曜日', '=TEXT(B265,"aaa")', '月');            // 曜日を日付から出す（よくある形）
  formula('2026/12/22', '行事', '=IF(C266="火","委員会","")', '委員会'); // 行事を数式で出す
  w.put(THU, '宿題', 42);
  const answer = w.check();
  assert.deepEqual(answer.days.map(day => [day.date, day.cells.map(cell => `${cell.label}：${cell.after}`).join()]),
    [['2026/12/22', '行事：委員会'], [THU, '宿題：42']]);
  assert.equal(w.get(THU, '宿題'), '42', '数は、見えている文字に直っている');
  const undone = undoDays(w);
  assert.match(undone.message, /数式の結果が出ているマスは、戻していません。/);
  assert.deepEqual(undone.days.map(day => day.date), ['2026/12/22']);
  assert.equal(w.get(THU, '宿題'), '漢字ドリル');
  assert.equal(w.get('2026/12/22', '行事'), '委員会');
});

/** アプリを通さずに、その日の行を消す（数式も、いっしょに上へつめる）。 */
function deleteRow(w, dateStr) {
  const sheet = w.sheet(PLAN);
  const row = w.rowOf(dateStr);
  sheet.grid.splice(row, 1);
  sheet.formulas = w.world.google.shiftCells(sheet.formulas || {}, true, row, 1, false, null);
}

test('曜日や第何週を数式で出しているデータベースでも、元に戻せる。1つの数式で下まで出している列には書きこまない', () => {
  const days = '"日","月","火","水","木","金","土"';
  const everyRow = make => row => make(row);
  const firstRow = formula => row => (row === 2 ? formula : '');
  const cases = {
    '1マスずつの TEXT': { 曜日: everyRow(row => `=TEXT(B${row},"ddd")`) },
    '1マスずつの CHOOSE': { 曜日: everyRow(row => `=CHOOSE(WEEKDAY(B${row}),${days})`), 第何週: everyRow(row => `=INT((B${row}-$B$2)/7)+1`) },
    '1つの数式で下まで': {
      曜日: firstRow(`=ARRAYFORMULA(IF($B$2:$B="","",CHOOSE(WEEKDAY($B$2:$B),${days})))`),
      第何週: firstRow('=ARRAYFORMULA(IF(B2:B371="","",WEEKNUM(B2:B371,2)-13))')
    }
  };
  for (const [name, columns] of Object.entries(cases)) {
    const w = outsideWorld();
    const sheet = w.sheet(PLAN);
    const headers = Object.keys(columns);
    headers.forEach(header => sheet.grid.slice(1).forEach((_, index) => {
      const formula = columns[header](index + 2);
      if (formula) (sheet.formulas = sheet.formulas || {})[`${index + 2},${w.column(PLAN, header) + 1}`] = formula;
    }));
    clean(w.check(), name);
    const before = w.texts(PLAN);

    w.put('2026/12/22', '宿題', 'AIの宿題');
    w.put('2026/12/22', '学習内容1', '');
    const changed = undoDays(w);
    clean(changed, `${name}: 直された日`);
    assert.doesNotMatch(changed.message, /数式/, name);
    assert.deepEqual(w.texts(PLAN), before, name);

    // 行ごと消えた日と、日付だけが消えた日
    deleteRow(w, THU);
    const row = w.rowOf('2026/12/22');
    w.setCell(PLAN, row, w.column(PLAN, '日付'), '');
    headers.forEach(header => w.setCell(PLAN, row, w.column(PLAN, header), '')); // 日付が無いので、数式の結果も空
    clean(undoDays(w), `${name}: 消えた日`);
    const isOneFormula = name === '1つの数式で下まで';
    const expected = before.map(texts => texts.slice());
    headers.forEach(header => [THU, '2026/12/22'].forEach(dateStr => {
      // 数式のマスには書かない（本物のシートでは、日付が戻れば結果も戻る）。行ごと消えた日は、もう数式が無いので字で入れる
      if (isOneFormula || dateStr !== THU) expected[w.rowOf(dateStr)][w.column(PLAN, header)] = '';
    }));
    assert.deepEqual(w.texts(PLAN), expected, name);
  }
});

test('どこまで広がるか分からない数式の結果には書かない。1つも戻せないときは、「戻しました」と言わない', () => {
  const w = outsideWorld();
  w.sheet(PLAN).formulas = { [`2,${w.column(PLAN, '時程') + 1}`]: '=QUERY(時程表!A:B,"select B")' };
  w.sheet(UNITS).formulas = { '2,1': '=IMPORTRANGE("ほかのファイル","単元!A2:E")' };
  w.put(THU, '宿題', 'かわった');
  w.setCell(UNITS, 1, 4, 'かわった活動');
  const answer = w.check();
  for (const request of [
    { scope: 'days', sig: answer.daysSig }, { scope: 'units', sig: answer.tables[0].sig }
  ]) {
    const refused = w.call('resolveOutsideChangesFromWeb', { monday: MONDAY, action: 'undo', ...request });
    assert.equal(refused.success, false);
    assert.match(refused.error, /元に戻せませんでした。スプレッドシートの方で、もとの数式をなおしてください。/);
  }
  assert.equal(w.get(THU, '宿題'), 'かわった');
  assert.equal(w.sheet(UNITS).grid[1][4], 'かわった活動');
  const again = w.check();
  assert.deepEqual([again.daysSig, again.tables[0].sig], [answer.daysSig, answer.tables[0].sig], '知らせは残る');
});

test('数式の結果が、どこまで広がりうるか', () => {
  const w = outsideWorld({ prepared: false });
  withRuntime(w.world, EMAIL, ctx => {
    const typedCells = vm.runInContext('ocTypedCells_', ctx);
    const formulaAt = vm.runInContext('ocFormulaAt_', ctx);
    // 3行目の C 列に置く。すぐ下（C4）と、右下（D4）に、じかに打ちこんでよいか
    const reachOf = formula => {
      const isTyped = typedCells([[], [], ['', '', formula, '']]);
      assert.ok(isTyped(2, 3) && isTyped(4, 2) && !isTyped(3, 3), formula);
      return [isTyped(4, 3), isTyped(4, 4)].map(typed => (typed ? '打てる' : '数式')).join('・');
    };
    const cases = {
      '打てる・打てる': ['=TEXT(B3,"ddd")', '=CHOOSE(WEEKDAY(B3),"日","月")', '=IFERROR(INDEX(時程!B:B,MATCH(C3,時程!A:A,0)),"")', '=B3+1'],
      '数式・打てる': ['=ARRAYFORMULA(TEXT(B3:B,"a:b, {ddd}"))', '=arrayformula(if($B$3:$B$371="",,weeknum(B3:B371,2)-13))',
        '=ARRAYFORMULA(MOD(ROW(A3:A371),5))', '=ARRAYFORMULA(IF(B3:B>=DATE(2026,4,1),TRUE,B3))'],
      '数式・数式': ['=ARRAYFORMULA(A3:B371)', '=ARRAYFORMULA(3:3)', '=FILTER(B3:B,A3:A=1)', '=QUERY(A3:B,"select A")', '=INDEX(A3:B371)',
        '=ARRAYFORMULA({A3:A371,B3:B371})', '={"曜日";"月"}', '=CHOOSE(1,A3:B4)', '=ARRAYFORMULA(B3:B&時間割)', '=ARRAYFORMULA(時程!A3:B)',
        '=ARRAYFORMULA(SPLIT(B3:B,","))', '=BYROW(B3:B371,LAMBDA(d,TEXT(d,"ddd")))']
    };
    for (const [reach, formulas] of Object.entries(cases)) {
      formulas.forEach(formula => assert.equal(reachOf(formula), reach, formula));
    }

    // 1つの数式で下まで出している C 列の、上・すぐ下・ずっと下に行を足すとき。途中に別の数式があっても、上の数式の分は変わらない
    const down = '=ARRAYFORMULA(TEXT(B3:B5,"ddd"))';
    const isFormula = formulaAt([['見出し'], ['', '', ''], ['', '', down], ['', '', ''], ['', '', down]]);
    assert.deepEqual([1, 2, 3, 4, 9].map(above => isFormula({ from: -1, above }, 3)), [false, true, true, true, true]);
    assert.deepEqual([1, 2, 3, 4, 9].map(from => isFormula({ from }, 3)), [false, true, true, true, true]);
    assert.equal(isFormula({ from: -1, above: 9 }, 4), false);
  });
});

test('同じ復元ポイントが2回書かれていても（返事が 5xx で、送り直したとき）、一覧には1つだけ出て、開ける', () => {
  const w = outsideWorld();
  w.put(THU, '宿題', '先生がシートで打った宿題');
  const answer = w.check();
  const line = breakOnce(w, text => /_週案_復元ポイント.*:append/.test(text), { busy: true });
  clean(w.resolve({ scope: 'days', sig: answer.daysSig, action: 'undo' }));
  line.mend();
  assert.equal(w.get(THU, '宿題'), '漢字ドリル');
  const mine = w.ok('listRestorePointsFromWeb', 20).items.filter(item => /アプリの外/.test(item.label));
  assert.equal(mine.length, 1);
  assert.equal(w.ok('previewWeekSnapshotFromWeb', mine[0].id).changedDays, 1);
  w.ok('restoreWeekSnapshotFromWeb', mine[0].id);
  assert.equal(w.get(THU, '宿題'), '先生がシートで打った宿題');
});

// ===== 見張りが続けられなくなったとき =====

test('単元マスタやタスクのシートが無くなったら、直しかたを知らせる。戻れば、また見くらべる', () => {
  for (const [title, message] of [[UNITS, /「単元マスタ」が見つかりません/], [TASKS, /「タスク」が見つかりません/]]) {
    const w = outsideWorld();
    w.sheet(title).title = title + 'のコピー';
    nextDay(w);
    const answer = w.check();
    assert.match(answer.warning, message);
    clean(answer);
    w.sheet(title + 'のコピー').title = title;
    const again = w.check();
    assert.equal(again.warning, '');
    clean(again);
  }
});

test('控えのシートがせまくなっていて書けなかったら、次に開いたときに作り直し、そのことを伝える', () => {
  const w = outsideWorld();
  const mirror = w.sheet('_週案_控え_' + PLAN);
  mirror.columnCount = 5; // 隠しシートの列が消された
  mirror.grid.forEach(row => row.splice(5));
  w.saveWeek(days => { days[3].homework = '音読'; });
  assert.equal(w.get(THU, '宿題'), '音読', '先生の保存は止めない');
  const answer = w.check();
  assert.match(answer.notes.join(), /「データベース」の見くらべるための控えが使えなくなっていたので、作り直しました/);
  clean(answer);
});
