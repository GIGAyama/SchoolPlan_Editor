/** 長い文を、1マスに入る長さに分けます。絵文字など、2つで1字の文字の途中では分けません（半分だけでは書けない）。 */
function p3SplitChunks_(text) {
  const chunks = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + P3_CHUNK_SIZE_, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    chunks.push(text.substring(i, end));
    i = end;
  }
  return chunks.length ? chunks : [''];
}

function p3ListSnapshotFirstRows_(ss) {
  const sheet = p3EnsureInternalSheets_(ss).snapshots;
  // 末尾を開けて、Payload を除いた列だけ読む。getLastRow() を呼ぶと
  // Payload 込みでシート全体を読むことになり、絞り込んだ意味が無くなる。
  //
  // 日付列は渡して読む。渡さないと「どの列が日付か」を調べるために
  // シートの表示形式を取りに行き、それだけで往復1回ぶん増える（実測で約31KB）。
  // この列構成はシート作成時にこちらで決めているので、調べるまでもない。
  return sheet.getValuesToEnd(2, 1, P3_SNAPSHOT_META_WIDTH_,
    { dateColumns: P3_SNAPSHOT_DATE_COLUMNS_, reuse: true })
    .map((row, index) => ({ row, sheetRow: index + 2 }))
    .filter(item => Number(item.row[7]) === 1);
}

// 週スナップショットの scope は「学級シート名::週の月曜日」。学級を含めないと、
// 同じ週に複数学級を保存したとき他学級のスナップショットで作成が抑止されたり、
// prune が他学級の復元ポイントを消してしまう。
function p3WeekScope_(mondayDateStr, dbSheet) {
  const sheet = dbSheet || getDbSheet_(getSs_());
  return (sheet ? sheet.getName() : 'default') + '::' + mondayDateStr;
}

// 旧形式 scope(週のみ)と新形式(シート名::週)の両方から週の月曜日を取り出す。
function p3ScopeMonday_(scope) {
  return String(scope || '').split('::').pop();
}

// 復元ポイント一覧向けの表示用 scope。既定シートなら週のみ、学級シートなら「週(学級)」。
// 単元マスタの復元ポイント（unit::教科::単元名 / sheet::単元マスタ）も読める形にする。
function p3ScopeDisplay_(scope) {
  const raw = String(scope || '');
  if (raw.indexOf('unit::') === 0) {
    const parts = raw.split('::');
    return parts.length >= 3 ? parts[1] + ' / ' + parts.slice(2).join('::') : raw;
  }
  if (raw.indexOf('sheet::') === 0) return raw.substring('sheet::'.length) + ' 全体';
  const idx = raw.lastIndexOf('::');
  if (idx < 0) return raw;
  const sheetName = raw.substring(0, idx);
  const monday = raw.substring(idx + 2);
  return sheetName === SHEET_NAME_DATABASE ? monday : monday + '（' + sheetName + '）';
}

// 復元ポイントが現在のアクティブ学級シートのものかを確認する。
// 別学級のものならエラーメッセージ、判定可能で一致なら null を返す。
// activeSheet を持たない旧形式スナップショットは従来どおり許可する。
function p3SnapshotSheetMismatch_(snapshot) {
  const stored = snapshot && snapshot.payload ? String(snapshot.payload.activeSheet || '') : '';
  if (!stored) return null;
  const current = getDbSheet_(getSs_());
  const currentName = current ? current.getName() : '';
  if (stored === currentName) return null;
  return 'この復元ポイントは学級シート「' + stored + '」のものです。学級を切り替えてから復元してください。';
}

/** 直近に自動の復元ポイントを作った時刻を覚えておくキー。 */
function p3AutoSnapshotCacheKey_(scope) {
  return 'p3AutoSnap::' + String(scope);
}

/**
 * 「この週の自動の復元ポイントを、さっき作ったばかりか」を覚えておきます。
 *
 * 間隔の判定のためだけに復元ポイント一覧を読むと、保存のたびに件数ぶんの
 * 通信が発生します（保持上限の300件で約45KB）。作った時刻を覚えておけば、
 * 間隔の内側にいる間はシートを読まずに済みます。
 *
 * 覚えている時刻が消えても、シートを読んで判定し直すだけで結果は変わりません。
 * @param {string} scope
 */
function p3RememberAutoSnapshot_(scope) {
  tCachePut_(
    p3AutoSnapshotCacheKey_(scope), String(Date.now()),
    P3_AUTO_SNAPSHOT_INTERVAL_MINUTES_ * 60);
}

function p3ShouldCreateAutoSnapshot_(scope) {
  // さっき作ったばかりなら、一覧を読まずに「作らない」と答える。
  try {
    const rememberedAt = Number(tCacheGet_(p3AutoSnapshotCacheKey_(scope)));
    if (rememberedAt && Date.now() - rememberedAt < P3_AUTO_SNAPSHOT_INTERVAL_MINUTES_ * 60000) {
      return false;
    }
  } catch (e) { /* キャッシュが使えなければ、下でシートを読む */ }

  const ss = getSs_();
  const rows = p3ListSnapshotFirstRows_(ss)
    .filter(item => String(item.row[3]) === 'week'
      && String(item.row[4]) === String(scope)
      && String(item.row[5]).indexOf('自動: 週案保存前') === 0)
    .sort((a, b) => new Date(b.row[1]).getTime() - new Date(a.row[1]).getTime());
  if (!rows.length) return true;
  const latestAt = new Date(rows[0].row[1]).getTime();
  return !latestAt || Date.now() - latestAt >= P3_AUTO_SNAPSHOT_INTERVAL_MINUTES_ * 60000;
}

function p3CleanupAutoSnapshotsForScope_(ss, scope) {
  const sheet = p3EnsureInternalSheets_(ss).snapshots;
  const firstRows = p3ListSnapshotFirstRows_(ss)
    .filter(item => String(item.row[3]) === 'week'
      && String(item.row[4]) === String(scope)
      && String(item.row[5]).indexOf('自動: 週案保存前') === 0)
    .sort((a, b) => new Date(b.row[1]).getTime() - new Date(a.row[1]).getTime());
  const removeIds = new Set(firstRows.slice(P3_AUTO_SNAPSHOT_MAX_PER_SCOPE_).map(item => String(item.row[0])));
  if (!removeIds.size) return 0;
  p3DeleteSnapshotRows_(sheet, removeIds);
  return removeIds.size;
}

/** 復元ポイントを ID で消します（ロックの中で呼ぶこと。いくつあっても、まとめて1回の通信）。 */
function p3DeleteSnapshotRows_(sheet, ids) {
  const values = sheet.getValuesToEnd(2, 1, P3_SNAPSHOT_META_WIDTH_,
    { dateColumns: P3_SNAPSHOT_DATE_COLUMNS_, reuse: true });
  p3DeleteRows_(sheet, p3RowNumbersOfSnapshots_(values, ids));
}

function p3CreateSnapshot_(type, scope, label, payload) {
  const ss = getSs_();
  const sheet = p3EnsureInternalSheets_(ss).snapshots;
  const snapshotId = 'snap_' + Utilities.getUuid();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + P3_SNAPSHOT_RETENTION_DAYS_ * 86400000);
  const chunks = p3SplitChunks_(JSON.stringify(p3Redact_(payload)));
  const rows = chunks.map((chunk, index) => [
    snapshotId,
    createdAt,
    p3Actor_(),
    type,
    scope,
    String(label || '').substring(0, 500),
    expiresAt,
    index + 1,
    chunks.length,
    chunk
  ]);
  // 末尾に足すだけなので getLastRow() は使わない。呼ぶと Payload 込みで
  // シート全体を読むことになり、復元ポイントがたまるほど作成が重くなる。
  sheet.appendRows(rows, { knownDateColumns: P3_SNAPSHOT_DATE_COLUMNS_ });
  p3CleanupSnapshots_(ss);
  if (type === 'week' && String(label || '').indexOf('自動: 週案保存前') === 0) {
    p3RememberAutoSnapshot_(scope);
    p3CleanupAutoSnapshotsForScope_(ss, scope);
  }
  return snapshotId;
}

/** 何週ぶんかをまとめて書きかえる前に、週ごとの復元ポイントを作る上限です。 */
const P3_SNAPSHOT_MAX_WEEKS_ = 6;

/**
 * 週案の1週ぶんの、いまシートにある内容を、復元ポイントに残します（時程も入れます）。
 * @param {Sheet} sheet 週案のシート
 * @param {Object} cols 列マップ
 * @param {string} monday 週の月曜日（"yyyy/MM/dd"）
 * @param {Map<string, Array>} rowByDate 「日付 → 行」。その週の日が入っていること
 * @param {string} label 復元ポイントの名前
 * @returns {string} 復元ポイントの ID
 */
function p3SnapshotWeekRows_(sheet, cols, monday, rowByDate, label) {
  const dates = p2WeekDateStrings_(monday);
  const days = p3AddTimes_(p2BuildWeekDays_({ rowByDate }, cols, dates, {}), { rowByDate }, cols);
  return p3CreateSnapshot_('week', sheet.getName() + '::' + monday, label, {
    schemaVersion: P3_SCHEMA_VERSION_,
    spreadsheetId: getSs_().getId(),
    activeSheet: sheet.getName(),
    week: { success: true, mondayDateStr: monday, days }
  });
}

function p3CleanupSnapshots_(ss) {
  const sheet = p3EnsureInternalSheets_(ss).snapshots;
  return p3CleanupRows_(sheet, reuse => {
    // 日付列を渡す理由は p3ListSnapshotFirstRows_ と同じ（表示形式の調査を省く）
    const values = sheet.getValuesToEnd(2, 1, P3_SNAPSHOT_META_WIDTH_,
      { dateColumns: P3_SNAPSHOT_DATE_COLUMNS_, reuse: reuse });
    return p3RowNumbersOfSnapshots_(values, p3UnneededSnapshotIds_(values));
  });
}

/**
 * 期限の切れた復元ポイントと、件数の上限をこえた古い自動の復元ポイントを選びます。
 * @param {Array[]} values 復元ポイントのシートの2行目から（内容の手前まで）
 * @returns {Set<string>} 復元ポイントのID
 */
function p3UnneededSnapshotIds_(values) {
  const now = Date.now();
  const firstRows = values
    .map(row => ({ row }))
    .filter(item => Number(item.row[7]) === 1)
    .sort((a, b) => new Date(b.row[1]).getTime() - new Date(a.row[1]).getTime());

  // 「手動」で始まる復元ポイントは件数上限による自動削除の対象にしない
  // (自動スナップショットの大量発生でユーザーの手動復元ポイントが消えるのを防ぐ)。
  // 期限切れ削除は種別を問わず行う。
  //
  // 件数上限は種別ごとに数える。単元マスタの復元ポイントが増えても週案の
  // 復元ポイントを押し出さないようにするため。
  const keepIds = new Set();
  const autoByType = {};
  firstRows.forEach(item => {
    if (String(item.row[5]).indexOf('手動') === 0) return;
    const type = String(item.row[3] || '');
    (autoByType[type] = autoByType[type] || []).push(item);
  });
  Object.keys(autoByType).forEach(type => {
    autoByType[type].slice(0, P3_SNAPSHOT_MAX_COUNT_)
      .forEach(item => keepIds.add(String(item.row[0])));
  });
  const expiredIds = new Set();
  firstRows.forEach(item => {
    const isManual = String(item.row[5]).indexOf('手動') === 0;
    const expires = item.row[6] instanceof Date ? item.row[6].getTime() : new Date(item.row[6]).getTime();
    if ((expires && expires < now) || (!isManual && !keepIds.has(String(item.row[0])))) {
      expiredIds.add(String(item.row[0]));
    }
  });
  return expiredIds;
}

/** 復元ポイントの行番号（1つが何行かに分かれていることもある）。 */
function p3RowNumbersOfSnapshots_(values, ids) {
  const rows = [];
  values.forEach((row, index) => { if (ids.has(String(row[0]))) rows.push(index + 2); });
  return rows;
}

function p3ReadSnapshot_(snapshotId) {
  const ss = getSs_();
  const sheet = p3EnsureInternalSheets_(ss).snapshots;
  if (sheet.getLastRow() < 2) return null;
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, P3_SNAPSHOT_HEADERS_.length).getValues();
  const rows = values.filter(row => String(row[0]) === String(snapshotId))
    .sort((a, b) => Number(a[7]) - Number(b[7]))
    // 書いた返事が 5xx だと、もう一度送る。どちらも届いていれば、同じ行が2つある
    .filter((row, index, all) => index === 0 || Number(row[7]) !== Number(all[index - 1][7]));
  if (!rows.length) return null;
  const payloadText = rows.map(row => String(row[9] || '')).join('');
  return {
    id: snapshotId,
    createdAt: rows[0][1],
    actor: rows[0][2],
    type: rows[0][3],
    scope: rows[0][4],
    label: rows[0][5],
    expiresAt: rows[0][6],
    payload: JSON.parse(payloadText)
  };
}

function listRestorePointsFromWeb(limit) {
  try {
    ensureDataProtectionReady_();
    const ss = getSs_();
    const sheet = p3EnsureInternalSheets_(ss).snapshots;
    const max = Math.max(1, Math.min(parseInt(limit, 10) || 50, 200));
    const values = sheet.getValuesToEnd(2, 1, P3_SNAPSHOT_META_WIDTH_,
      { dateColumns: P3_SNAPSHOT_DATE_COLUMNS_ });
    if (values.length === 0) return { success: true, items: [] };
    const heads = new Map(); // 同じ復元ポイントが2回書かれていても、1つだけ出す（p3ReadSnapshot_）
    values.forEach(row => { if (Number(row[7]) === 1) heads.set(String(row[0]), row); });
    const items = [...heads.values()]
      .map(row => ({
        id: String(row[0]),
        createdAt: row[1] instanceof Date
          ? Utilities.formatDate(row[1], 'JST', 'yyyy/MM/dd HH:mm:ss')
          : String(row[1] || ''),
        type: String(row[3] || ''),
        scope: p3ScopeDisplay_(row[4]),
        label: String(row[5] || ''),
        expiresAt: row[6] instanceof Date
          ? Utilities.formatDate(row[6], 'JST', 'yyyy/MM/dd')
          : String(row[6] || ''),
        actor: String(row[2] || '')
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, max);
    return { success: true, items };
  } catch (e) {
    logError('listRestorePointsFromWeb', e);
    return { success: false, error: e.message };
  }
}

/**
 * 週の復元ポイントを作ります。
 * @param {string} mondayDateStr その週の月曜日
 * @param {string} [label] 一覧に出す名前
 * @param {string} [shownSheetName] 画面に出ている学級のシート名（requireShownClass_）
 */
function createWeekRestorePointFromWeb(mondayDateStr, label, shownSheetName) {
  try {
    requireShownClass_(shownSheetName);
    ensureDataProtectionReady_();
    const week = getWeeklyPlanDataV2(mondayDateStr);
    if (!week || !week.success) throw new Error((week && week.error) || '週案を取得できませんでした');
    const id = p3CreateSnapshot_(
      'week',
      p3WeekScope_(mondayDateStr),
      label || '手動復元ポイント',
      {
        schemaVersion: P3_SCHEMA_VERSION_,
        spreadsheetId: getSs_().getId(),
        activeSheet: getDbSheet_(getSs_()).getName(),
        week
      }
    );
    p3RecordAudit_(
      'SNAPSHOT_CREATE',
      'week',
      mondayDateStr,
      '週案の復元ポイントを作成',
      null,
      { snapshotId: id, label: label || '手動復元ポイント' },
      id
    );
    return { success: true, snapshotId: id, message: 'この週の復元ポイントを作成しました。' };
  } catch (e) {
    logError('createWeekRestorePointFromWeb', e);
    return { success: false, error: e.message };
  }
}

function saveWeeklyPlanDataProtected(mondayDateStr, days, baseRevision, source, expectedSheetName) {
  // 保存前スナップショットと監査ログは保存本体で常時実施される。
  // ここは監査ログの操作元と、保存する学級を渡すための入口。
  return saveWeeklyPlanWeek_(mondayDateStr, days, baseRevision, {
    source: source || 'web',
    expectedSheetName: expectedSheetName
  });
}

/** 週案の保存では書かない欄（振り返りと、控えに入っていれば時程）を、復元ポイントの内容に戻します。 */
function p3RestoreReflections_(mondayDateStr, snapshotDays) {
  const ss = getSs_();
  const sheet = getDbSheet_(ss);
  const cols = getDbColumns();
  if (!sheet || (!cols.REFLECTION && !cols.REFLECTION_STATUS && !cols.TIME)) return;

  const dateStrs = p2WeekDateStrings_(mondayDateStr);
  const rowState = p2ReadRowsForDates_(sheet, cols, dateStrs);
  const changedRowNumbers = [];
  (snapshotDays || []).forEach(day => {
    const row = rowState.rowByDate.get(day.date);
    if (!row) return;
    const changed = [
      p2SetRowValue_(row, cols, 'REFLECTION', day.reflection || ''),
      p2SetRowValue_(row, cols, 'REFLECTION_STATUS', day.reflectionStatus || ''),
      day.time !== undefined && p2SetRowValue_(row, cols, 'TIME', day.time)
    ];
    if (changed.some(Boolean)) changedRowNumbers.push(rowState.rowNumberByDate.get(day.date));
  });
  p2WriteChangedWeekRows_(sheet, cols, rowState, changedRowNumbers, ['REFLECTION', 'REFLECTION_STATUS', 'TIME']);
}

/**
 * 週案の各日に、時程を書き足します。
 *
 * 時程は画面に出ない欄なので、ふだんの復元ポイントには入っていません。「アプリの外で変わった所」を
 * 元に戻すと時程も戻るため、その前に作る復元ポイントにだけ入れます（22_OutsideReview.gs）。
 * @param {Object[]} days p2BuildWeekDays_ の結果
 * @param {Object} rowState 同じ週の行
 * @param {Object} cols 列マップ
 * @returns {Object[]} days
 */
function p3AddTimes_(days, rowState, cols) {
  days.forEach(day => { day.time = p2Text_(p2Cell_(rowState.rowByDate.get(day.date), cols, 'TIME')); });
  return days;
}

/** 復元ポイントとくらべるための、いまの週案。復元ポイントに時程があるときは、時程も入れます。 */
function p3CurrentWeek_(mondayDateStr, targetDays) {
  const current = getWeeklyPlanDataV2(mondayDateStr);
  if (!current || !current.success) throw new Error((current && current.error) || '現在の週案を取得できません');
  if ((targetDays || []).some(day => day.time !== undefined)) {
    const cols = getDbColumns();
    p3AddTimes_(current.days, p2LoadWeekRows_(getDbSheet_(getSs_()), cols, p2WeekDateStrings_(mondayDateStr)), cols);
  }
  return current;
}

function p3SummarizeWeekDiff_(currentDays, targetDays) {
  const fieldLabels = {
    time: '時程', event: '行事', preclass: '登校前', morning: '朝学習', recess1: '中休み',
    recess2: '昼休み', afterschool: '放課後', homework: '宿題', items: '持ち物',
    reflection: '振り返り', reflectionStatus: '振り返り状態'
  };
  const currentByDate = {};
  (currentDays || []).forEach(day => { currentByDate[day.date] = day; });
  const changes = [];
  (targetDays || []).forEach(target => {
    const current = currentByDate[target.date] || {};
    const fields = [];
    Object.keys(fieldLabels).forEach(key => {
      if (String(current[key] || '') !== String(target[key] || '')) fields.push(fieldLabels[key]);
    });
    for (let n = 0; n < 6; n++) {
      const a = (current.periods && current.periods[n]) || {};
      const b = (target.periods && target.periods[n]) || {};
      if (String(a.subject || '') !== String(b.subject || '')
        || String(a.unit || '') !== String(b.unit || '')
        || String(a.content || '') !== String(b.content || '')) {
        fields.push((n + 1) + '校時');
      }
    }
    if (fields.length) changes.push({ date: target.date, dayLabel: target.dayLabel || '', fields });
  });
  return changes;
}

function previewWeekSnapshotFromWeb(snapshotId) {
  try {
    ensureDataProtectionReady_();
    const snapshot = p3ReadSnapshot_(snapshotId);
    if (!snapshot || snapshot.type !== 'week' || !snapshot.payload.week) {
      throw new Error('週案の復元ポイントが見つかりません。');
    }
    const mismatch = p3SnapshotSheetMismatch_(snapshot);
    if (mismatch) throw new Error(mismatch);
    const target = snapshot.payload.week;
    const mondayDateStr = target.mondayDateStr || p3ScopeMonday_(snapshot.scope);
    const current = p3CurrentWeek_(mondayDateStr, target.days);
    const changes = p3SummarizeWeekDiff_(current.days, target.days || []);
    return {
      success: true, snapshotId, mondayDateStr, label: snapshot.label,
      createdAt: snapshot.createdAt instanceof Date
        ? Utilities.formatDate(snapshot.createdAt, 'JST', 'yyyy/MM/dd HH:mm:ss')
        : String(snapshot.createdAt || ''),
      changedDays: changes.length, changes, noChanges: changes.length === 0
    };
  } catch (e) {
    logError('previewWeekSnapshotFromWeb', e);
    return { success: false, error: e.message };
  }
}

function restoreWeekSnapshotFromWeb(snapshotId) {
  const correlationId = 'restore_' + Utilities.getUuid();
  // いまの行を読むところから、書き終わるまで握る。あいだに「年間カレンダー生成」などで行が動くと、
  // 読んだときの行番号のまま、ほかの日へ振り返りを戻してしまう
  const lock = tDataLock_();
  if (!lock.tryLock(10000)) {
    return { success: false, error: '他の保存処理が進行中です。少し待ってから再度お試しください。' };
  }
  try {
    ensureDataProtectionReady_();
    const snapshot = p3ReadSnapshot_(snapshotId);
    if (!snapshot) throw new Error('復元ポイントが見つかりません。');
    if (snapshot.type !== 'week' || !snapshot.payload.week) {
      throw new Error('この復元ポイントは週案復元に対応していません。');
    }

    const mismatch = p3SnapshotSheetMismatch_(snapshot);
    if (mismatch) throw new Error(mismatch);

    const week = snapshot.payload.week;
    const mondayDateStr = week.mondayDateStr || p3ScopeMonday_(snapshot.scope);
    const current = p3CurrentWeek_(mondayDateStr, week.days);

    const safetySnapshotId = p3CreateSnapshot_(
      'week',
      p3WeekScope_(mondayDateStr),
      '自動: 復元直前',
      {
        schemaVersion: P3_SCHEMA_VERSION_,
        spreadsheetId: getSs_().getId(),
        activeSheet: getDbSheet_(getSs_()).getName(),
        week: current
      }
    );

    // 復元直前スナップショットは上で作成済みのため、保存側の自動スナップショットは省略する
    const result = saveWeeklyPlanWeek_(mondayDateStr, week.days || [], current.revision, { protect: false, source: 'restore' });
    if (!result || !result.success) {
      throw new Error((result && result.error) || '週案の復元に失敗しました');
    }
    p3RestoreReflections_(mondayDateStr, week.days || []);

    p3RecordAudit_(
      'WEEK_RESTORE',
      'week',
      mondayDateStr,
      '復元ポイントから週案を復元',
      { currentRevision: current.revision, safetySnapshotId },
      { restoredSnapshotId: snapshotId, restoredRevision: result.revision },
      correlationId
    );

    const noRowDates = result.noRowDates || [];
    return {
      success: true,
      message: '週案を復元しました。復元直前の状態も新しい復元ポイントとして保存されています。'
        + (noRowDates.length > 0
          ? `（${p2DateLabels_(noRowDates)} は、いまの週案のシートに行が無いため戻していません）` : ''),
      mondayDateStr,
      safetySnapshotId,
      result
    };
  } catch (e) {
    logError('restoreWeekSnapshotFromWeb', e);
    return { success: false, error: e.message };
  } finally {
    lock.releaseLock();
  }
}

/**
 * [Webアプリ API] 単元マスタの復元ポイントから復元します。
 *
 * 単元単位（unit::教科::単元名）は該当単元の行だけを、
 * シート全体（sheet::単元マスタ）は全データ行を差し戻します。
 * 復元の直前にも安全用スナップショットを作成します。
 */
function restoreUnitMasterSnapshotFromWeb(snapshotId) {
  const correlationId = 'restore_unit_' + Utilities.getUuid();
  try {
    ensureDataProtectionReady_();
    const snapshot = p3ReadSnapshot_(snapshotId);
    if (!snapshot) throw new Error('復元ポイントが見つかりません。');
    if (snapshot.type !== 'unitMaster' || !snapshot.payload) {
      throw new Error('この復元ポイントは単元マスタの復元に対応していません。');
    }
    // rowPages（現行）と rows（旧形式）の両方を受け付ける
    const storedRows = p4UnpageRows_(snapshot.payload);
    if (storedRows.length === 0) {
      throw new Error('この復元ポイントには単元マスタの行が含まれていません。');
    }

    return ocWithUnitMaster_(20000, function () {
      const ss = getSs_();
      const sheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
      if (!sheet) throw new Error('単元マスタシートが見つかりません。');

      const width = P4_MASTER_WIDTH_;
      const rows = storedRows.map(function (r) {
        const out = [];
        for (let i = 0; i < width; i++) out.push(r[i] === undefined ? '' : r[i]);
        return out;
      });
      const lastRow = sheet.getLastRow();

      if (snapshot.payload.scopeType === 'sheet') {
        // シート全体の差し戻し
        const safetyId = p3CreateSnapshot_(
          'unitMaster', 'sheet::' + SHEET_NAME_UNIT_MASTER, '自動: 復元直前',
          {
            schemaVersion: P3_SCHEMA_VERSION_, spreadsheetId: ss.getId(), scopeType: 'sheet',
            // 復元直前の退避も200行で切り詰められないようページに分ける
            rowPages: p4PageRows_(lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, width).getValues() : [])
          }
        );
        if (rows.length > 0) {
          p4EnsureRowCapacity_(sheet, rows.length + 1);
          sheet.getRange(2, 1, rows.length, width).setValues(rows);
        }
        const excess = (lastRow - 1) - rows.length;
        if (excess > 0) sheet.deleteRows(2 + rows.length, excess);
        invalidateUnitProgressCache_();
        p3RecordAudit_('UNIT_MASTER_RESTORE', 'unitMaster', SHEET_NAME_UNIT_MASTER,
          '単元マスタ全体を復元', { safetySnapshotId: safetyId }, { restoredSnapshotId: snapshotId }, correlationId);
        return { success: true, safetySnapshotId: safetyId, message: '単元マスタを復元しました。' };
      }

      // 単元単位の差し戻し。単元名は変わっていない前提で現在の行を探し直す。
      const subject = String(snapshot.payload.subject || '');
      const unitName = String(snapshot.payload.unitName || '');
      if (!unitName) throw new Error('復元ポイントに単元情報がありません。');

      const hours = rows.map(function (r, i) {
        return { hour: i + 1, activity: r[MASTER_COL_ACTIVITY - 1] };
      });
      const declared = rows.map(function (r) { return parseInt(r[MASTER_COL_TOTAL_HOURS - 1], 10); })
        .filter(function (v) { return !isNaN(v) && v > 0; });

      const result = p4WriteUnitRows_(subject, unitName, hours, {
        totalHours: declared.length ? Math.max.apply(null, declared) : rows.length,
        auditAction: 'UNIT_RESTORE',
        label: '自動: 復元直前'
      });

      p3RecordAudit_('UNIT_MASTER_RESTORE', 'unitMaster', subject + '/' + unitName,
        '単元「' + unitName + '」を復元',
        { safetySnapshotId: result.snapshotId }, { restoredSnapshotId: snapshotId }, correlationId);

      return {
        success: true,
        safetySnapshotId: result.snapshotId,
        message: '単元「' + unitName + '」を復元しました。'
      };
    });
  } catch (e) {
    logError('restoreUnitMasterSnapshotFromWeb', e);
    return { success: false, error: e.message };
  }
}
