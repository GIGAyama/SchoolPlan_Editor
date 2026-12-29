function p3AppendTrash_(entityType, entityId, label, payload) {
  return p3AppendTrashItems_([{ type: entityType, id: entityId, label: label, payload: payload }])[0];
}

/**
 * ごみ箱へ、まとめて控えます（何件あっても1回の通信）。
 * @param {Array<{type: string, id: string, label: string, payload: Object}>} items
 * @returns {string[]} ごみ箱での番号
 */
function p3AppendTrashItems_(items) {
  if (items.length === 0) return [];
  const sheet = p3EnsureInternalSheets_(getSs_()).trash;
  const deletedAt = new Date();
  const expiresAt = new Date(deletedAt.getTime() + P3_TRASH_RETENTION_DAYS_ * 86400000);
  const actor = p3Actor_();
  const rows = items.map(item => {
    const json = JSON.stringify(p3Redact_(item.payload));
    if (json.length > P3_CHUNK_SIZE_) throw new Error('削除対象が大きすぎるため、ごみ箱へ移動できません。');
    return [
      'trash_' + Utilities.getUuid(), deletedAt, expiresAt, actor, item.type,
      String(item.id || ''), String(item.label || '').substring(0, 500), json
    ];
  });
  sheet.appendRows(rows, { knownDateColumns: P3_TRASH_DATE_COLUMNS_ });
  return rows.map(row => row[0]);
}

function p3CleanupExpiredTrash_(ss) {
  const sheet = p3EnsureInternalSheets_(ss).trash;
  const findExpired = reuse => {
    const now = Date.now();
    const expired = [];
    sheet.getValuesToEnd(2, 1, P3_TRASH_META_WIDTH_, { dateColumns: P3_TRASH_DATE_COLUMNS_, reuse: reuse })
      .forEach((row, index) => {
        const expires = new Date(row[2]).getTime();
        if (expires && expires < now) expired.push({ rowNumber: index + 2, type: String(row[4]), id: String(row[5]) });
      });
    return expired;
  };
  // 学級通信は、中身を先に消す。ごみ箱の行を先に消すと、途中で止まったときに、中身だけが残りつづける
  const newsletters = findExpired(true).filter(item => item.type === 'newsletter');
  try {
    nwRemoveBodies_(ss, newsletters.map(item => item.id));
  } catch (e) {
    logError('p3CleanupExpiredTrash_', e);
    return 0; // 急がないので、次のときでよい
  }
  return p3CleanupRows_(sheet, reuse => findExpired(reuse).map(item => item.rowNumber));
}

/**
 * 要らなくなった行を片づけます。要らない行が無ければ、鍵も取らず、何も書きません。
 *
 * 消す行は番号で言うので、読んでから消すまでのあいだに、ほかの画面が上の行を消していると、
 * まだ要る行が消えてしまう。鍵（2つある決まりは ocWithLocks_）を取り、読み直した番号で消す。
 * 取れなければ（ほかの操作の最中なら）、今回は片づけない。急がないので、次のときでよい。
 * @param {Object} sheet
 * @param {function(boolean): number[]} find 消してよい行の番号を選ぶ。引数は、この実行の中で
 *   もう読んだもので足りるか（false なら読み直すこと）
 * @returns {number} 消した行の数
 */
function p3CleanupRows_(sheet, find) {
  if (find(true).length === 0) return 0;
  const lock = tDataLock_();
  if (!lock.tryLock(1000)) return 0;
  try {
    return p3TryWithUserLock_(1000, () => {
      const rowNumbers = find(false);
      p3DeleteRows_(sheet, rowNumbers);
      return rowNumbers.length;
    }, 0);
  } finally {
    lock.releaseLock();
  }
}

/**
 * とびとびの行を、まとめて消します（何行でも1回の通信）。
 * @param {Object} sheet
 * @param {number[]} rowNumbers 1始まりの行番号
 */
function p3DeleteRows_(sheet, rowNumbers) {
  // 下から消す。上から消すと、その下の行番号がずれる
  const groups = p2GroupConsecutiveNumbers_(rowNumbers.slice().sort((a, b) => a - b)).reverse();
  sheet.changeRows_(groups.map(group => ({ remove: group[0] - 1, count: group.length })));
}

function listTrashFromWeb(limit) {
  try {
    ensureDataProtectionReady_();
    const ss = getSs_();
    p3CleanupExpiredTrash_(ss);
    const sheet = p3EnsureInternalSheets_(ss).trash;
    if (sheet.getLastRow() < 2) return { success: true, items: [] };
    const max = Math.max(1, Math.min(parseInt(limit, 10) || 100, 300));
    const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, P3_TRASH_HEADERS_.length);
    const values = range.getValues({ dateColumns: P3_TRASH_DATE_COLUMNS_ });
    // 「12/25」という名前のタスクなどは、ここのマスでも日付に変わっている。見えている文字で出す
    const seen = range.getDisplayValues();
    const items = values.map((row, index) => ({
      id: String(row[0]),
      deletedAt: row[1] instanceof Date ? Utilities.formatDate(row[1], 'JST', 'yyyy/MM/dd HH:mm:ss') : String(row[1]),
      expiresAt: row[2] instanceof Date ? Utilities.formatDate(row[2], 'JST', 'yyyy/MM/dd') : String(row[2]),
      actor: String(row[3] || ''),
      entityType: String(row[4] || ''),
      entityId: seen[index][5],
      label: seen[index][6]
    })).reverse().slice(0, max);
    return { success: true, items };
  } catch (e) {
    logError('listTrashFromWeb', e);
    return { success: false, error: e.message };
  }
}

/**
 * ごみ箱の1件を探し、渡された処理をしてから、ごみ箱から消します。
 *
 * 探すところから消すところまで、ほかの操作と重ねません。重なると、［復元］を続けて2回押したときに
 * 同じものが2つ戻ったり、行がつまったあとの古い番号で、となりの項目を消したりします。
 * @param {string} trashId
 * @param {function({row: Array, payload: Object})} [use] ごみ箱から消す前にすること
 * @returns {{row: Array, payload: Object, left: boolean}} ごみ箱から消した項目。left は、use は済んだのに消せなかったか
 */
function p3TakeFromTrash_(trashId, use) {
  return ocWithLocks_(10000, () => {
    const sheet = p3EnsureInternalSheets_(getSs_()).trash;
    const rows = sheet.getValuesToEnd(2, 1, P3_TRASH_HEADERS_.length, { dateColumns: P3_TRASH_DATE_COLUMNS_ });
    const index = rows.findIndex(row => String(row[0]) === String(trashId));
    if (index < 0) throw new Error('この項目は、もうごみ箱にありません（復元したか、完全に削除したあとです）。');
    const found = { row: rows[index], payload: JSON.parse(String(rows[index][7] || '{}')), left: false };
    if (use) use(found);
    try {
      sheet.deleteRow(index + 2);
    } catch (e) {
      if (!use) throw e;
      // もう元の場所へ戻してある。失敗したと伝えると、もう一度押して、同じものが2つ戻る
      logError('p3TakeFromTrash_', e);
      found.left = true;
    }
    return found;
  });
}

function trashTaskFromWebApp(taskId) {
  try {
    ensureDataProtectionReady_();
    validateParams_({ taskId }, { taskId: { type: 'string', required: true, maxLength: 100 } });
    return ocTracked_(SHEET_NAME_TASK, () => {
      const sheet = initTaskSheet_(getSs_());
      const found = findTaskRow_(sheet, taskId);
      if (!found) return { success: false, error: '対象のタスクが見つかりませんでした。' };

      const texts = found.texts;
      const task = {
        id: texts[0],
        content: texts[1],
        resource: texts[2],
        dueDate: texts[3],
        source: texts[4],
        status: texts[5] || '未着手',
        priority: texts[6] || '中',
        memo: texts[7],
        originalRow: found.rowNumber
      };
      const trashId = p3AppendTrash_('task', task.id, task.content, task);
      sheet.deleteRow(found.rowNumber);
      p3RecordAudit_('TRASH', 'task', task.id, 'タスクをごみ箱へ移動', task, { trashId }, trashId);
      return { success: true, trashId, message: 'タスクをごみ箱へ移動しました。30日以内は復元できます。' };
    });
  } catch (e) {
    logError('trashTaskFromWebApp', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] 単元マスタの1行をごみ箱へ移します。
 * @param {number} rowIndex 画面が持っている行番号（1始まり）
 * @param {Object} [expected] 画面に出ていた中身 { subject, unitName, hourNum, activity }。
 *   行番号は別の行を消した瞬間にずれるので、中身で照らして相手の行を確かめる（umResolveRow_）
 * @returns {Object} { success, rowIndex（実際に消した行）, trashId, message, stale? }
 */
function trashUnitMasterRowFromWeb(rowIndex, expected) {
  try {
    ensureDataProtectionReady_();
    const index = parseInt(rowIndex, 10);
    if (!Number.isFinite(index) || index < 2) throw new Error('行番号が不正です。');
    const ss = getSs_();
    const sheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!sheet) throw new Error('対象行が見つかりません。');

    // 「中身を読む → ごみ箱へ控える → 行を消す」を、同じ先生のほかの操作と重ねない。
    // 重なると、控えた中身と実際に消えた行が食い違い、ごみ箱から戻せない行ができる。
    return ocWithUnitMaster_(10000, () => {
      const target = umResolveRow_(sheet, index, expected);
      if (target > sheet.getLastRow()) throw new Error('対象行が見つかりません。');
      // 見えているとおりの文字で控える。日付のマスを値のまま控えると、JSON で世界標準時の
      // 文字になり、復元したときに1日前の「2026-12-24T15:00:00.000Z」が入ってしまう
      const row = sheet.getRange(target, 1, 1, 5).getDisplayValues()[0];
      const payload = {
        originalRow: target,
        values: row,
        subject: row[0] || '',
        unitName: row[1] || '',
        hourNum: row[3] || ''
      };
      const label = [payload.subject, payload.unitName, payload.hourNum ? payload.hourNum + '時間目' : '']
        .filter(Boolean).join(' / ');
      const trashId = p3AppendTrash_('unitMaster', String(target), label, payload);
      sheet.deleteRow(target);
      p3RecordAudit_('TRASH', 'unitMaster', String(target), '単元マスタ行をごみ箱へ移動', payload, { trashId }, trashId);
      invalidateUnitProgressCache_();
      return { success: true, rowIndex: target, trashId, message: '単元マスタ行をごみ箱へ移動しました。' };
    });
  } catch (e) {
    return umFailure_('trashUnitMasterRowFromWeb', e);
  }
}

/**
 * [Webアプリ API] 保存済みの学級通信をごみ箱へ移します。
 * @param {number} rowIndex 一覧が持っている行番号（1始まり）
 * @param {string} fileId 一覧の fileId（中身の番号。前の版で保存したものは、ドライブのファイルのID）
 * @returns {Object} { success, trashId, message, stale? }
 */
function trashNewsletterDataFromWeb(rowIndex, fileId) {
  try {
    ensureDataProtectionReady_();
    const ss = getSs_();
    const sheet = ss.getSheetByName(SHEET_NAME_NEWSLETTER_DATA);
    let index = parseInt(rowIndex, 10);
    if (!sheet || !Number.isFinite(index) || index < 2) {
      throw new Error('保存済み学級通信が見つかりません。');
    }

    return p3WithUserLock_(10000, () => {
      const lastRow = sheet.getLastRow();
      const width = Math.max(4, Math.min(5, sheet.getLastColumn()));
      const wanted = String(fileId || '');
      // 一覧の行番号は、別の通信を消すとずれる。行のファイルIDと照らし、
      // 違っていたら同じファイルIDの行を探す。行だけ消えてファイルは別、という
      // 食い違い（一覧からは消えたのに別の通信が開けなくなる）を起こさない。
      if (wanted) {
        const ids = lastRow >= 2
          ? sheet.getRange(2, 4, lastRow - 1, 1).getDisplayValues().map(r => String(r[0]))
          : [];
        if (ids[index - 2] !== wanted) {
          const found = ids.indexOf(wanted);
          if (found < 0) {
            const stale = new Error('保存済みの学級通信の一覧が変わっています。一覧を開き直してから、もう一度お試しください。');
            stale.umStale = true;
            throw stale;
          }
          index = found + 2;
        }
      } else if (index > lastRow) {
        throw new Error('保存済み学級通信が見つかりません。');
      }

      const values = sheet.getRange(index, 1, 1, width).getDisplayValues()[0]; // 日付を値のまま控えない（上と同じ）
      const payload = { originalRow: index, width, values, fileId: wanted };
      const label = String(values[1] || values[0] || '学級通信');
      const trashId = p3AppendTrash_('newsletter', String(fileId || index), label, payload);
      sheet.deleteRow(index);
      // 中身は、ごみ箱から消えるまで、スプレッドシートに残しておく（24_NewsletterStore.gs）
      try { if (fileId && !nwIsSheetKey_(fileId)) driveSetTrashed_(String(fileId), true); } catch (e) {}
      p3RecordAudit_('TRASH', 'newsletter', String(fileId || index), '学級通信をごみ箱へ移動', payload, { trashId }, trashId);
      return { success: true, trashId, message: '学級通信をごみ箱へ移動しました。' };
    });
  } catch (e) {
    return umFailure_('trashNewsletterDataFromWeb', e);
  }
}

/** ごみ箱の中身を、もとのシートへ戻します（ロックの中で呼ぶこと）。 */
function p3PutBack_(type, payload) {
  const ss = getSs_();

  if (type === 'task') {
    ocTracked_(SHEET_NAME_TASK, () => {
      const sheet = initTaskSheet_(ss);
      const existingIds = readTaskRows_(sheet).map(texts => texts[0]);
      let id = String(payload.id || 'tsk_' + Utilities.getUuid().split('-')[0]);
      if (existingIds.some(existing => isSameTaskId_(existing, id))) {
        id = id + '_restored_' + Utilities.formatDate(new Date(), 'JST', 'yyyyMMddHHmmss');
      }
      const row = [
        id, payload.content || '', payload.resource || '', payload.dueDate || '',
        payload.source || '', payload.status || '未着手', payload.priority || '中', payload.memo || ''
      ];
      sheet.getRange(sheet.getLastRow() + 1, 1, 1, 8).setValues([row]);
    });
  } else if (type === 'unitMaster') {
    const sheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!sheet) throw new Error('単元マスタシートが見つかりません。');
    ocWithUnitMaster_(10000, () => {
      const appendRow = sheet.getLastRow() + 1;
      const desiredRow = parseInt(payload.originalRow, 10);
      const targetRow = Number.isFinite(desiredRow)
        ? Math.max(2, Math.min(desiredRow, appendRow))
        : appendRow;
      if (targetRow < appendRow) sheet.insertRowBefore(targetRow);
      sheet.getRange(targetRow, 1, 1, 5).setValues([payload.values || ['', '', '', '', '']]);
    });
    invalidateUnitProgressCache_();
  } else if (type === 'newsletter') {
    // シートごと消えていても戻せるように、無ければ作る（07_WebApp.gs 参照）。
    const sheet = (typeof initNewsletterSheet_ === 'function')
      ? initNewsletterSheet_(ss)
      : ss.getSheetByName(SHEET_NAME_NEWSLETTER_DATA);
    if (!sheet) throw new Error('学級通信データシートが見つかりません。');
    const appendRow = sheet.getLastRow() + 1;
    const desiredRow = parseInt(payload.originalRow, 10);
    const targetRow = Number.isFinite(desiredRow)
      ? Math.max(2, Math.min(desiredRow, appendRow))
      : appendRow;
    if (targetRow < appendRow) sheet.insertRowBefore(targetRow);
    const width = Math.max(4, Math.min(parseInt(payload.width, 10) || 5, Math.max(5, sheet.getLastColumn())));
    const values = Array.isArray(payload.values) ? payload.values.slice(0, width) : [];
    while (values.length < width) values.push('');
    sheet.getRange(targetRow, 1, 1, width).setValues([values]);
    try {
      if (payload.fileId && !nwIsSheetKey_(payload.fileId)) {
        driveSetTrashed_(payload.fileId, false);
        nwLoadBody_(String(payload.fileId)); // 前の版で保存したものなら、ここで中身を写しておく
      }
    } catch (e) {}
  } else {
    throw new Error('この項目の復元方式が定義されていません: ' + type);
  }
}

function restoreTrashItemFromWeb(trashId) {
  try {
    ensureDataProtectionReady_();
    const { row, payload, left } = p3TakeFromTrash_(trashId, found => p3PutBack_(String(found.row[4]), found.payload));
    const type = String(row[4]);
    p3RecordAudit_('RESTORE_TRASH', type, String(row[5] || ''), 'ごみ箱から復元', { trashId }, payload, trashId);
    return {
      success: true,
      entityType: type,
      message: 'ごみ箱から復元しました。' + (left ? 'ごみ箱の一覧にも残っていますが、もう一度復元する必要はありません。' : '')
    };
  } catch (e) {
    return umFailure_('restoreTrashItemFromWeb', e);
  }
}

function purgeTrashItemFromWeb(trashId) {
  try {
    ensureDataProtectionReady_();
    // 学級通信は、中身も消す（先に消す理由は p3CleanupExpiredTrash_）
    const { row, left } = p3TakeFromTrash_(trashId, found => {
      if (String(found.row[4]) === 'newsletter') nwRemoveBodies_(getSs_(), [String(found.payload.fileId || '')]);
    });
    if (left) throw new Error('ごみ箱から消せませんでした。もう一度お試しください。');
    p3RecordAudit_(
      'PURGE_TRASH',
      String(row[4] || ''),
      String(row[5] || ''),
      'ごみ箱から完全削除',
      { trashId, label: row[6] },
      null,
      trashId
    );
    return { success: true, message: '完全に削除しました。' };
  } catch (e) {
    return umFailure_('purgeTrashItemFromWeb', e);
  }
}
