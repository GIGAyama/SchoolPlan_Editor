// 「アプリの外で変わった所」を確かめるテストの足場。
//
// 週案・単元マスタ・タスクが一とおり入った先生を1人つくり、アプリの操作（API）と、
// アプリを通さない書きこみ（シートを直接なおした先生やAIの役）の両方をできるようにする。
import { copyWorld, createWorld, createTeacher, callFunction, serialFromYmd, formatDate } from './gas-runtime.mjs';

export const EMAIL = 'teacher@example.jp';
export const MONDAY = '2026/12/21';
export const PLAN = 'データベース';
export const UNITS = '単元マスタ';
export const TASKS = 'タスク';

const TIMETABLE = [
  ['国語', '算数', '社会', '体育', '音楽', ''],
  ['国語', '算数', '理科', '理科', '図工', '図工'],
  ['算数', '国語', '体育', '社会', '音楽', ''],
  ['国語', '国語', '算数', '外国語活動', '総合', ''],
  ['算数', '国語', '理科', '社会', '道徳', '体育']
];

export const UNIT_ROWS = [
  ['国語', 'ごんぎつね', 4, 1, '全文を読む'], ['国語', 'ごんぎつね', 4, 2, '場面を分ける'],
  ['国語', 'ごんぎつね', 4, 3, '気持ちを考える'], ['国語', 'ごんぎつね', 4, 4, '感想を書く'],
  ['算数', '小数', 3, 1, '小数の意味'], ['算数', '小数', 3, 2, '小数のたし算'], ['算数', '小数', 3, 3, '小数のひき算'],
  ['理科', '冬の星', 2, 1, '星をさがす'], ['理科', '冬の星', 2, 2, '動きを調べる']
];

/**
 * 先生を1人つくる。{ prepared: true } なら、入力ずみで、控えも作ってある。
 * { oldZone: 'Etc/GMT' } なら、入力ずみのデータベースを、前の版がその時間帯のスプレッドシートに
 * 書いた状態にする（控えはまだ無い）。
 */
export function outsideWorld({ prepared = true, oldZone = '' } = {}) {
  const world = createWorld();
  world.now = new Date(2026, 11, 25, 9, 0, 0).getTime();
  world.google.geminiResponder = () => ({ text: '{"summary":"今週のまとめ"}' });
  const w = handleOf(world, createTeacher(world, EMAIL));

  if (prepared) prepare(w);
  if (oldZone) writtenByOldApp(w, oldZone);
  else if (prepared) w.check();
  return w;
}

/** いまの場面を写した、もう1つの世界。片方をさわっても、もう片方は変わらない。 */
export const copyOf = w => handleOf(copyWorld(w.world), w.teacher);

/** 世界を動かす取っ手（アプリの操作・アプリを通さない書きこみ・シートの中身の読み取り）。 */
function handleOf(world, teacher) {
  const file = world.google.spreadsheets.get(teacher.spreadsheetId);
  const w = { world, teacher, file, lastFetches: 0 };
  w.sheet = title => file.sheets.find(sheet => sheet.title === title);
  w.titles = () => file.sheets.map(sheet => sheet.title);

  /** アプリの操作（画面から呼ぶ API）。例外と Date の混ざった返事は失敗にする。 */
  w.call = (name, ...args) => {
    const result = callFunction(world, EMAIL, name, args);
    w.lastFetches = result.fetches;
    if (!result.ok) throw new Error(`${name}: ${result.error}\n${result.stack}`);
    if (result.dateInReturn) throw new Error(`${name} の返事に Date が混ざっています（画面には null で届く）`);
    return result.value;
  };
  /** うまくいったことまで確かめる操作。 */
  w.ok = (name, ...args) => {
    const value = w.call(name, ...args);
    if (!value || value.success === false) throw new Error(`${name} が失敗しました: ${JSON.stringify(value)}`);
    return value;
  };
  /** 変わった所を調べる。控えを作っている途中なら、画面と同じように、続けて呼ぶ。 */
  w.check = (monday = MONDAY, sheetName) => {
    const notes = [];
    for (let i = 0; i < 15; i++) {
      const answer = w.ok('getOutsideChangesFromWeb', monday, sheetName);
      notes.push(...(answer.notes || []));
      if (!answer.more) return { ...answer, notes };
    }
    throw new Error('控えの用意が終わりません');
  };
  w.resolve = request => w.ok('resolveOutsideChangesFromWeb', { monday: MONDAY, ...request });

  // ----- アプリを通さない書きこみ -----
  w.column = (title, header) => {
    const index = w.sheet(title).grid[0].indexOf(header);
    if (index < 0) throw new Error(`見出しがありません: ${title} / ${header}`);
    return index;
  };
  w.rowOf = (dateStr, title = PLAN) => {
    const [y, m, d] = dateStr.split('/').map(Number);
    const column = w.column(title, '日付');
    return w.sheet(title).grid.findIndex(row => row && row[column] === serialFromYmd(y, m, d));
  };
  w.setCell = (title, row, column, value) => {
    const grid = w.sheet(title).grid;
    while (grid.length <= row) grid.push([]);
    while (grid[row].length <= column) grid[row].push('');
    grid[row][column] = value;
  };
  w.put = (dateStr, header, value, title = PLAN) => {
    const row = w.rowOf(dateStr, title);
    if (row < 0) throw new Error('その日の行がありません: ' + dateStr);
    w.setCell(title, row, w.column(title, header), value);
  };
  w.get = (dateStr, header, title = PLAN) => {
    const row = w.rowOf(dateStr, title);
    return row < 0 ? undefined : (w.sheet(title).grid[row][w.column(title, header)] ?? '');
  };
  w.texts = title => w.sheet(title).grid.map(row => [...(row || [])].map(value => String(value ?? '')))
    .map(row => { while (row.length && row[row.length - 1] === '') row.pop(); return row; });
  /** アプリの保存を通して、週の一部を書きかえる。edit(days) で画面の中身を直す。 */
  w.saveWeek = (edit, monday = MONDAY) => {
    const week = w.ok('getWeeklyPlanDataV2', monday);
    edit(week.days);
    return w.ok('saveWeeklyPlanDataProtected', monday, week.days, week.revision, 'web', PLAN);
  };
  return w;
}

/** 前の版は「日本の0時」を、スプレッドシートの時間帯の壁時計で書いていた（日付が半端な値になる）。 */
export function oldSerial(serial, timeZone) {
  const midnight = new Date((serial - 25569) * 86400000 - 9 * 3600000);
  const [date, time] = formatDate(midnight, timeZone, 'yyyy/MM/dd HH:mm').split(' ');
  const [hours, minutes] = time.split(':').map(Number);
  return serialFromYmd(...date.split('/').map(Number)) + (hours * 60 + minutes) / 1440;
}

function writtenByOldApp(w, timeZone) {
  w.file.timeZone = timeZone;
  w.world.userCache.clear(); // 前の時間帯を覚えている分
  const column = w.column(PLAN, '日付');
  w.sheet(PLAN).grid.slice(1).forEach(row => {
    if (typeof row[column] === 'number') row[column] = oldSerial(row[column], timeZone);
  });
}

function prepare(w) {
  w.ok('saveGrade', '4');
  w.ok('saveTimetableFromEditor', TIMETABLE.map((periods, day) => (
    { day, time: '', morning: '読書', periods, freePeriods: [false, false, false, false, false, false] })));
  w.sheet(UNITS).grid.push(...UNIT_ROWS.map(row => row.slice()));
  w.ok('applyTimetableToWeek', MONDAY);
  w.ok('applyTimetableToWeek', '2026/12/28');
  w.saveWeek(days => {
    days[0].periods[0].unit = 'ごんぎつね 1/4'; days[0].periods[0].content = '全文を読む';
    days[1].periods[0].unit = 'ごんぎつね 2/4'; days[1].periods[0].content = '場面を分ける';
    days[0].periods[1].unit = '小数 1/3'; days[0].periods[1].content = '小数の意味';
    days[3].homework = '漢字ドリル'; days[4].event = '終業式';
  });
  w.ok('saveTasksFromWebApp', [
    { content: '通知表の下書き', dueDate: '2026-12-26', priority: '高' },
    { content: '学年だより', dueDate: '2027-01-08', memo: '1/2は学年主任へ' }
  ]);
}
