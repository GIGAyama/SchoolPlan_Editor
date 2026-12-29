/**
 * @fileoverview 学級通信の中身（ブロックのデータ）を、週案のスプレッドシートの中に置きます。
 *
 * 前の版は、中身を1件ずつドライブのファイルに置いていました。アプリに見えるのは「そのアカウントが
 * 自分で作ったファイル」だけ（drive.file）なので、1冊の週案を2つのアカウントで使っていると、
 * 一覧には出るのに、保存した側のアカウントでしか開けませんでした。スプレッドシートの中に置けば、
 * 週案を開ける人は、だれでも開けます。
 *
 * - 一覧（「学級通信データ」シート）の FileId の列には、ここでの番号（nw_…）を入れます。
 * - 前の版で保存したものは、FileId がドライブのファイルのIDのまま、中身だけをここへ写します
 *   （`nwMoveOldBodies_` と、開いたとき）。写したあとも、ドライブのファイルには手を付けません。
 * - 中身は、保存したら書きかえません。同じ番号の行が2組あっても（書いた返事が届かずに送りなおした
 *   ときなど）、どちらも同じ中身です。
 */

const NW_BODY_SHEET_ = '_週案_学級通信';
const NW_BODY_HEADERS_ = ['NewsletterID', 'SavedAt', 'ChunkIndex', 'ChunkCount', 'Payload'];
// Payload を除いた見出しの数。どの行を読むかは、この範囲だけで決める（中身は写真が入ると1件で2MBある）
const NW_BODY_META_WIDTH_ = NW_BODY_HEADERS_.length - 1;
const NW_BODY_DATE_COLUMNS_ = [2]; // SavedAt
const NW_BODY_MAX_LENGTH_ = 2000000;

// 前の版の中身を写し終えたスプレッドシートのID（アカウントごと。カンマ区切り）
const UP_KEY_NEWSLETTERS_MOVED = 'up_newslettersMoved';
const NW_MOVE_MAX_MS_ = 60000;

/** 中身がスプレッドシートにしか無い番号か（false なら、ドライブのファイルのID）。 */
function nwIsSheetKey_(key) {
  return /^nw_/.test(String(key || ''));
}

/**
 * 中身を書きます。
 * @param {Object} ss スプレッドシート
 * @param {string} key 一覧の FileId の列に入れる番号
 * @param {string} json 中身
 */
function nwWriteBody_(ss, key, json) {
  const sheet = p3EnsureSheet_(ss, NW_BODY_SHEET_, NW_BODY_HEADERS_,
    { trustExisting: true, dateColumns: NW_BODY_DATE_COLUMNS_ });
  const savedAt = new Date();
  const chunks = p3SplitChunks_(json);
  sheet.appendRows(chunks.map((chunk, index) => [key, savedAt, index + 1, chunks.length, chunk]),
    { knownDateColumns: NW_BODY_DATE_COLUMNS_ });
}

/**
 * 中身を読みます。
 * @param {Object} ss スプレッドシート
 * @param {string} key 一覧の FileId の列の番号
 * @returns {string|null} 中身。ここに無ければ null
 */
function nwReadBody_(ss, key) {
  const sheet = ss.getSheetByName(NW_BODY_SHEET_);
  if (!sheet) return null;
  const rowNumbers = nwBodyRows_(sheet, [key], false);
  if (rowNumbers.length === 0) return null;

  const chunks = [];
  let count = 0;
  p2GroupConsecutiveNumbers_(rowNumbers).forEach(group => {
    sheet.getRange(group[0], 1, group.length, NW_BODY_HEADERS_.length)
      .getValues({ dateColumns: NW_BODY_DATE_COLUMNS_ })
      .forEach(row => {
        // 行を調べたあとに、ほかの画面が上の行を消すと、行がずれる。ほかの通信の中身をまぜない
        if (String(row[0]) !== String(key)) return;
        count = Number(row[3]);
        chunks[Number(row[2]) - 1] = String(row[4]);
      });
  });
  for (let i = 0; i < Math.max(1, count); i++) {
    if (chunks[i] === undefined) {
      throw new Error('学級通信の中身を、最後まで読めませんでした。少し待ってから、もう一度お試しください。');
    }
  }
  return chunks.join('');
}

/** その番号の中身が入っている行（1始まり）。reuse は、この実行の中でもう読んだもので足りるか。 */
function nwBodyRows_(sheet, keys, reuse) {
  const wanted = new Set(keys.map(String));
  const rowNumbers = [];
  sheet.getValuesToEnd(2, 1, NW_BODY_META_WIDTH_, { dateColumns: NW_BODY_DATE_COLUMNS_, reuse: reuse })
    .forEach((row, index) => { if (wanted.has(String(row[0]))) rowNumbers.push(index + 2); });
  return rowNumbers;
}

/** 一覧の FileId の列（新しい形も、前の4列の形も、4列目）。 */
function nwListedKeys_(ss, reuse) {
  const sheet = ss.getSheetByName(SHEET_NAME_NEWSLETTER_DATA);
  if (!sheet) return [];
  return sheet.getValuesToEnd(2, 4, 1, { dateColumns: [], reuse: reuse }).map(row => String(row[0]));
}

/**
 * 中身を消します。ごみ箱からも無くなるときに呼びます。一覧に出ているものは消しません。
 * ほかの操作の最中で鍵が取れなければ、例外になります。
 * @param {Object} ss スプレッドシート
 * @param {string[]} keys
 */
function nwRemoveBodies_(ss, keys) {
  const wanted = keys.filter(Boolean);
  const sheet = wanted.length ? ss.getSheetByName(NW_BODY_SHEET_) : null;
  if (!sheet || nwBodyRows_(sheet, wanted, false).length === 0) return;
  ocWithLocks_(1000, () => {
    const listed = new Set(nwListedKeys_(ss, false));
    // 行番号は、鍵を取ってから読みなおす（p3CleanupRows_ と同じ理由）
    p3DeleteRows_(sheet, nwBodyRows_(sheet, wanted.filter(key => !listed.has(String(key))), false));
  });
}

/**
 * 保存してある中身を返します。前の版がドライブに置いたものは、ここで開けたら、中身を写しておきます。
 * @param {string} key 一覧の FileId の列の番号
 * @returns {string} 中身
 */
function nwLoadBody_(key) {
  const ss = getSs_();
  const body = nwReadBody_(ss, key);
  if (body !== null) return body;
  if (nwIsSheetKey_(key)) {
    throw new Error('この学級通信の中身が、週案のスプレッドシートに見つかりませんでした。');
  }
  let json;
  try {
    json = driveGetBlob_(key).getDataAsString();
  } catch (e) {
    if (!nwIsNotFound_(e)) throw e;
    // アプリからは「ほかのアカウントのファイル」と「もう無いファイル」の見分けがつかない
    throw new Error('この学級通信は、いまの Google アカウントでは開けませんでした。'
      + '前の版で保存したものは、保存したときのアカウントで一度開くと、ほかのアカウントでも開けるようになります。'
      + '（保存したときのアカウントでも開けないときは、ドライブからファイルが消えています。）');
  }
  try {
    if (json.length <= NW_BODY_MAX_LENGTH_) nwWriteBody_(ss, key, json);
  } catch (e) {
    logError('nwLoadBody_', e); // 写せなくても、開くことはできる
  }
  return json;
}

/** ドライブが「見つからない」と答えたエラーか（driveFetch_ の文面）。 */
function nwIsNotFound_(error) {
  return /\(404\)/.test(String(error && error.message));
}

/**
 * 前の版がドライブに置いた中身を、スプレッドシートへ写します。アプリを開いたあとの手入れで呼びます。
 *
 * 写せるのは、このアカウントが保存したものだけです。ほかのアカウントのものは、そのアカウントで
 * 開いたときに写ります。新しく保存するものはドライブに置かないので、写し終えたら、もう調べません。
 * @param {Object} ss スプレッドシート
 * @returns {number} 写した数
 */
function nwMoveOldBodies_(ss) {
  const finished = (tGetUserProp_(UP_KEY_NEWSLETTERS_MOVED) || '').split(',').filter(Boolean);
  if (finished.includes(ss.getId()) || !ss.peekSheet_(SHEET_NAME_NEWSLETTER_DATA)) return 0;
  const bodies = ss.peekSheet_(NW_BODY_SHEET_);
  ss.prefetchRanges_([{ sheetName: SHEET_NAME_NEWSLETTER_DATA, row: 2, column: 4, numColumns: 1 }].concat(
    bodies ? [{ sheetName: NW_BODY_SHEET_, row: 2, column: 1, numColumns: NW_BODY_META_WIDTH_ }] : []));
  const moved = new Set(bodies ? bodies.getValuesToEnd(2, 1, NW_BODY_META_WIDTH_,
    { dateColumns: NW_BODY_DATE_COLUMNS_, reuse: true }).map(row => String(row[0])) : []);
  // この列には、手で書きかえた字が入っていることもある。ファイルのIDの形のものだけを見る
  const old = [...new Set(nwListedKeys_(ss, true))]
    .filter(key => /^[\w-]{20,}$/.test(key) && !nwIsSheetKey_(key) && !moved.has(key));

  const startedAt = Date.now();
  let count = 0;
  let left = false;
  old.reverse().forEach(key => { // 新しいものから
    if (Date.now() - startedAt > NW_MOVE_MAX_MS_) {
      left = true; // 残りは、次に開いたとき
      return;
    }
    try {
      const json = driveGetBlob_(key).getDataAsString();
      if (json.length > NW_BODY_MAX_LENGTH_) return;
      nwWriteBody_(ss, key, json);
      count++;
    } catch (e) {
      if (nwIsNotFound_(e)) return; // ほかのアカウントのもの
      logError('nwMoveOldBodies_', e);
      left = true;
    }
  });
  if (!left) tSetProp_(UP_KEY_NEWSLETTERS_MOVED, finished.concat(ss.getId()).join(','));
  if (count) logInfo(`前の版の学級通信を、スプレッドシートへ写しました: ${count}件`);
  return count;
}
