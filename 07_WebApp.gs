/**
 * @fileoverview Webアプリケーションのエントリポイントとデータ送受信API (Phase 3)
 *
 * 重要: スプレッドシートは必ず getSs_() 経由で取得する。
 * 中身は 18_SheetsApi.gs の REST ファサードで、SpreadsheetApp は使わない
 * （spreadsheets スコープを要求してしまうため。docs/B5_SHEETS_SCOPE_AUDIT.md）。
 */

/** このユーザーのデータベース（スプレッドシート）を取得するヘルパー */
function getSs_() {
  // 優先: ユーザー個別(UserProperties) → 従来のグローバル(ScriptProperties)。詳細は 11_Tenant.gs 参照。
  const id = resolveSpreadsheetId_();
  if (id) return sheetsOpenById_(id);
  throw new Error('使用するスプレッドシート（データベース）が設定されていません。ログイン後の初期設定でデータベースを作成または紐付けしてください。');
}

/**
 * WebアプリのエントリポイントSPAのメインHTMLを返します。
 * 初回アクセス時に SPREADSHEET_ID をスクリプトプロパティへ自動保存する。
 */
function doGet(e) {
  // かつてはここでバインド先スプレッドシートを記録していたが、配布形態は
  // スタンドアロン（docs/D1）に一本化され、SpreadsheetApp も使わなくなったため廃止した。
  // 過去にバインドで使っていた利用者は、記録済みの SPREADSHEET_ID を
  // resolveSpreadsheetId_() が拾うので、これまでどおり開ける。
  //
  // 祝日データの定期取得は onOpen が担っていたので、ここへ移した。
  // 更新間隔内なら中で早々に返るため、毎回の起動が重くなることはない。
  // デプロイ設定の取り違えを、先生のデータが混ざる前に止める。
  // 「次のユーザーとして実行」を「自分（オーナー）」にしてしまうと、全員がオーナーの
  // 権限で動き、UserProperties もオーナーのものになる。結果、**全員が同じ1つの
  // データベースを共有し、他学級の児童に関する記述が相互に見える**
  // （docs/LEGAL_RISK_AUDIT_JP.md の C-2）。README と docs/D1 で警告しているが、
  // 設定を間違えたことに気づく手立てがコード側に無かった。
  const deployWarning = describeWrongExecuteAsDeployment_();
  if (deployWarning) return renderDeploymentErrorPage_(deployWarning);

  try { fetchAndStoreHolidays(); } catch (ignore) { /* 祝日が無くても週案は開ける */ }

  return HtmlService.createTemplateFromFile('App')
    .evaluate()
    .setTitle('週案エディタ')
    // セキュリティ（B3）: GitHub Pages の PWA シェルが exec URL を <iframe> で埋め込むため、
    // 埋め込みを許可する必要がある。GAS の XFrameOptionsMode は DEFAULT（google 系のみ許可）か
    // ALLOWALL（全許可）の2値のみで、特定オリジン（GitHub Pages ドメイン）への限定はできない。
    // そのため PWA シェル運用では ALLOWALL が必須。詳細と緩和策は docs/B3_TOKEN_IFRAME_HARDENING.md 参照。
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    // viewport-fit=cover … GAS は画面を iframe で包むため、App.html 側の <meta> だけでは
    // 安全領域（ノッチ・ホームバー）が使えるようにならない。両方に要る。
    // 拡大の禁止（user-scalable=no / maximum-scale）は入れない。見えづらい人が拡大できなくなる害のほうが大きい。
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0, viewport-fit=cover')
    .setFaviconUrl('https://drive.google.com/uc?id=1zNSkBUKrzxX4TDeDpcXZ-jKtDtv0c4Yn&.png');
}

/**
 * ウェブアプリが「自分（オーナー）として実行」でデプロイされていないかを調べます。
 *
 * 正しい設定（「ウェブアプリケーションにアクセスしているユーザー」）なら、
 * 実行ユーザーとアクセスユーザーは同じ人になります。食い違っていれば、
 * オーナーの権限で全員が動いている＝データが混ざる状態です。
 *
 * **判定できないときは通す。** 別ドメインの利用者や権限未付与では
 * getActiveUser() が空文字を返すため、そこで止めると正しく設定されている人まで
 * アプリを開けなくなります。誤検知で締め出すほうが害が大きいので、確実なときだけ止めます。
 * @returns {string} 問題があるときの説明文。問題なし・判定できないときは空文字
 */
function describeWrongExecuteAsDeployment_() {
  try {
    const effective = Session.getEffectiveUser().getEmail() || '';
    const active = Session.getActiveUser().getEmail() || '';
    // どちらかが取れないときは判定しない（別ドメイン利用時など）
    if (!effective || !active) return '';
    if (effective === active) return '';
    return `いま開いている方（${active}）と、実際に動いている権限（${effective}）が違います。`;
  } catch (e) {
    // 権限の付与状況によっては例外になる。ここで止めない。
    return '';
  }
}

/**
 * デプロイ設定が誤っているときに出す案内ページを返します。
 * 週案の画面は出しません（出すと、その時点で他の先生のデータへ書き込みうるため）。
 * @param {string} detail 検知した内容の説明
 * @returns {HtmlOutput}
 */
function renderDeploymentErrorPage_(detail) {
  const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<style>
  :root { color-scheme: light dark; --bg:#fff; --text:#1b2430; --accent:#124a94; --border:#c9d2dd; --surface:#f4f7fb; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#14171b; --text:#e8ebef; --accent:#8ab4f8; --border:#3a424c; --surface:#1e232a; }
  }
  body { margin:0; padding:24px; background:var(--bg); color:var(--text); line-height:1.9;
    font-family:"Hiragino Sans","Noto Sans JP","Yu Gothic UI","Meiryo",-apple-system,"Segoe UI",sans-serif; }
  .box { max-width:640px; margin:0 auto; }
  h1 { font-size:1.3rem; color:var(--accent); border-bottom:3px solid var(--accent); padding-bottom:8px; }
  ol { padding-left:1.4em; }
  li { margin-bottom:.5em; }
  .note { background:var(--surface); border:1px solid var(--border); border-left:5px solid var(--accent);
    border-radius:8px; padding:14px 18px; margin:18px 0; }
  code { background:var(--surface); border:1px solid var(--border); border-radius:4px; padding:2px 6px; }
</style></head><body><div class="box">
<h1>デプロイの設定を直してください</h1>
<p>このウェブアプリは「<strong>自分（オーナー）として実行</strong>」で公開されています。
${escapeHtmlForPage_(detail)}</p>
<div class="note"><strong>このままだと、先生方のデータが混ざります。</strong>
全員がオーナーの権限で動くため、同じ1つのデータベースを共有してしまい、
他の学級の児童に関する記述が相互に見える状態になります。
そのため、週案の画面は開かないようにしています。</div>
<p>Apps Script の「デプロイ」→「デプロイを管理」→ 鉛筆アイコンから、次のように直してください。</p>
<ol>
  <li><strong>次のユーザーとして実行</strong>：<code>ウェブアプリケーションにアクセスしているユーザー</code></li>
  <li><strong>アクセスできるユーザー</strong>：配布先に合わせて設定</li>
  <li>「デプロイ」を押して、新しい版として反映</li>
</ol>
<p>手順の詳細は <code>docs/D1_STANDALONE_DEPLOY.md</code> と README にあります。</p>
</div></body></html>`;
  return HtmlService.createHtmlOutput(html)
    .setTitle('週案エディタ｜デプロイ設定の確認')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0, viewport-fit=cover');
}

/** 案内ページに差し込む文字列を安全にします（メールアドレスを含むため）。 */
function escapeHtmlForPage_(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * HTMLファイルの内容を <include> で読み込むためのユーティリティ関数
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}


// ===================================================
// ===== 週案・データ取得 API =====
// ===================================================

/**
 * 指定された週（月曜日の日付文字列 "yyyy/MM/dd"）の週案データをDBから取得します。
 * @param {string} mondayDateStr "yyyy/MM/dd" 形式の月曜日の日付
 * @returns {Object} { dates: string[], rows: Object[], found: number }
 */
function getWeeklyPlanData(mondayDateStr) {
  try {
    validateParams_({ mondayDateStr }, {
      mondayDateStr: { type: 'string', required: true, pattern: /^\d{4}\/\d{1,2}\/\d{1,2}$/ }
    });
    const ss = getSs_();
    const dbSheet = getDbSheet_(ss);
    if (!dbSheet) throw new Error('データベースシートが見つかりません');

    // 振り返り・週まとめ列を保証（追加失敗時も週案表示は継続する）
    let dbCols;
    try {
      dbCols = ensureReflectionColumns_();
    } catch (colErr) {
      logError('getWeeklyPlanData: 振り返り列の確認', colErr);
      dbCols = getDbColumns();
    }
    const dbData = dbSheet.getDataRange().getValues();

    // 月曜日を起点に月～日の7日間を準備
    const monday = parseDate_(mondayDateStr);
    const weekDates = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      return d;
    });

    // DB全行をMapに変換 (key: "yyyy/MM/dd") および該当週の週番号を取得
    const dbMap = new Map();
    let weekNum = '?';

    for (const row of dbData) {
      if (row[dbCols.DATE - 1] instanceof Date) {
        const dateStr = formatDate(row[dbCols.DATE - 1]);
        dbMap.set(dateStr, row);
        // 今回リクエストされた月曜日のデータをもとに週番号を取得
        if (dateStr === formatDate(monday)) {
          weekNum = row[dbCols.WEEK_NUM - 1] || '?';
        }
      }
    }

    // 祝日データ（yyyy/MM/dd → 祝日名）。各日に祝日名を付与し、UI・印刷で明示できるようにする。
    const holidayMap = getHolidayMap_();

    const DAY_LABELS = ['月', '火', '水', '木', '金', '土', '日'];
    const days = weekDates.map((date, i) => {
      const dateStr = formatDate(date);
      const row = dbMap.get(dateStr);
      return {
        date: dateStr,
        dayLabel: DAY_LABELS[i],
        holiday: holidayMap[dateStr] || '',
        event: row ? (row[dbCols.EVENT - 1] || '') : '',
        preclass: (row && dbCols.PRECLASS) ? (row[dbCols.PRECLASS - 1] || '') : '',
        morning: row ? (row[dbCols.MORNING - 1] || '') : '',
        periods: row
          ? [1, 2, 3, 4, 5, 6].map(n => ({
              subject: row[dbCols['PERIOD' + n] - 1] || '',
              unit: row[dbCols['UNIT' + n] - 1] || '',
              content: row[dbCols['CONTENT' + n] - 1] || ''
            }))
          : [1, 2, 3, 4, 5, 6].map(() => ({ subject: '', unit: '', content: '' })),
        recess1: row ? (row[dbCols.RECESS1 - 1] || '') : '',
        recess2: row ? (row[dbCols.RECESS2 - 1] || '') : '',
        afterschool: row ? (row[dbCols.AFTERSCHOOL - 1] || '') : '',
        homework: row ? (row[dbCols.HOMEWORK - 1] || '') : '',
        items: row ? (row[dbCols.ITEMS - 1] || '') : '',
        reflection: (row && dbCols.REFLECTION) ? String(row[dbCols.REFLECTION - 1] || '') : '',
        reflectionStatus: (row && dbCols.REFLECTION_STATUS) ? String(row[dbCols.REFLECTION_STATUS - 1] || '').trim() : '',
        found: !!row
      };
    });

    // 週まとめ（同一週番号の日曜日の行の振り返りセルに保存）を取得
    let weekSummary = '';
    if (dbCols.REFLECTION) {
      const sundayIdx = findSundayRowIndexByWeek_(dbData, dbCols, mondayDateStr);
      if (sundayIdx !== -1) weekSummary = readWeekSummaryFromRow_(dbData[sundayIdx], dbCols);
    }

    // 楽観ロック用リビジョン（この週の現在のDB内容のハッシュ）。保存時に競合検知に用いる。
    const weekDateStrs = weekDates.map(d => formatDate(d));
    const revision = computeWeekRevision_(dbData, dbCols, weekDateStrs);

    return { success: true, days, mondayDateStr, weekNum, revision, weekSummary };
  } catch (e) {
    logError('getWeeklyPlanData', e);
    return { success: false, error: e.message };
  }
}


/**
 * 週番号からその週の月曜日の日付文字列を取得します。
 * @param {number|string} weekNum 週番号
 * @returns {string|null} "yyyy/MM/dd" 形式の月曜日の日付文字列（見つからなければ null）
 */
function getMondayStrByWeekNumber(weekNum) {
  try {
    const ss = getSs_();
    const dbSheet = getDbSheet_(ss);
    if (!dbSheet) throw new Error('データベースシートが見つかりません');

    const dbCols = getDbColumns();
    const dbData = dbSheet.getDataRange().getValues();
    dbData.shift(); // ヘッダー行を除外

    for (const row of dbData) {
      if (row[dbCols.WEEK_NUM - 1] == weekNum) {
        const dateObj = row[dbCols.DATE - 1];
        if (dateObj instanceof Date) {
          const m = getMondayOfWeek(dateObj);
          return Utilities.formatDate(m, Session.getScriptTimeZone(), 'yyyy/MM/dd');
        }
      }
    }
    return null; // 見つからなかった場合
  } catch (e) {
    // 他のWeb APIと同様、生の例外をクライアントへ投げず「見つからない」扱いに揃える
    logError('getMondayStrByWeekNumber', e);
    return null;
  }
}

/**
 * Webアプリから受け取った週案データをDBに一括保存します。
 * @param {string} mondayDateStr "yyyy/MM/dd" 形式の月曜日の日付
 * @param {Object[]} days 保存するデータの配列（getWeeklyPlanDataと同じ形式）
 * @param {string} [baseRevision] 読み込み時に受け取ったリビジョン。指定時は楽観ロックで競合を検知する。
 * @returns {Object} { success: boolean, message?: string, revision?: string, conflict?: boolean, error?: string }
 */
function saveWeeklyPlanData(mondayDateStr, days, baseRevision) {
  // 旧クライアント互換のために残している委譲エンドポイント。
  // 旧実装はシート全体を書き戻すため、曜日・週番号・時程などの数式列を静的な値に
  // 置き換えてしまい、保存前スナップショットも作られなかった。
  // V2は対象週の入力列のみを書き込み、保存前スナップショットと監査ログを常時作成する。
  return saveWeeklyPlanDataV2(mondayDateStr, days, baseRevision);
}

/**
 * 単元マスタから教科一覧と単元リストを取得します（サジェスト用）。
 * @returns {Object} { subjects: string[], masterMap: Object }
 */
function getUnitMasterForSuggest() {
  try {
    const ss = getSs_();
    const masterSheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!masterSheet) return { success: true, subjects: [], masterMap: {} };

    // 性能: サジェストに必要なのは 教科/単元名/総時間数 の3列だけ。
    // 最も重い「時間ごとの学習活動」列まで読むと起動時の転送量が無駄に増えるため範囲を絞る。
    const lastRow = masterSheet.getLastRow();
    if (lastRow < 2) return { success: true, subjects: [], masterMap: {} };
    const data = umReadRows_(masterSheet.getRange(1, 1, lastRow, MASTER_COL_TOTAL_HOURS));

    const subjects = [...new Set(data.slice(1).map(r => r[MASTER_COL_SUBJECT - 1]).filter(Boolean))];
    const masterMap = {};
    for (const row of data.slice(1)) {
      const subject = row[MASTER_COL_SUBJECT - 1];
      const unit = row[MASTER_COL_UNIT_NAME - 1];
      const totalHours = row[MASTER_COL_TOTAL_HOURS - 1];
      if (subject && unit) {
        if (!masterMap[subject]) masterMap[subject] = [];
        // 同一単元が未登録の場合のみ追加
        if (!masterMap[subject].some(u => u.unitName === unit)) {
          masterMap[subject].push({ unitName: unit, totalHours: totalHours || 1 });
        }
      }
    }

    return { success: true, subjects, masterMap };
  } catch (e) {
    logError('getUnitMasterForSuggest', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] 指定された教科・単元名・時間目の学習活動を返します。
 * 手動編集時の単元マスタピッカーで使用されます。
 */
function getActivityFromMaster(subject, unitName, hourNum) {
  try {
    const ss = getSs_();
    const masterSheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!masterSheet) return { success: false, error: '単元マスタシートが見つかりません。' };

    const masterData = umReadRows_(masterSheet.getDataRange());
    const activity = findActivityFromMaster_(masterData, subject, unitName, hourNum);
    return { success: true, activity: activity };
  } catch (e) {
    logError('getActivityFromMaster', e);
    return { success: false, error: e.message };
  }
}

/**
 * 月別・教科別の実施時数を集計して返します。
 * @param {number} year 対象年（西暦）
 * @param {number} month 対象月（1〜12）
 * @returns {Object} 教科別時数オブジェクト
 */
function getMonthlyHoursData(year, month) {
  try {
    validateParams_({ year, month }, {
      year: { type: 'number', required: true, min: 2000, max: 2100 },
      month: { type: 'number', required: true, min: 1, max: 12 }
    });
    const ss = getSs_();
    const dbSheet = getDbSheet_(ss);
    if (!dbSheet) throw new Error('データベースシートが見つかりません');

    const dbCols = getDbColumns();
    const dbData = dbSheet.getDataRange().getValues();

    // モジュール学習設定（朝学習の1/3時間加算。週・年間の集計と同じルール）
    const moduleEnabled = tGetProp_('moduleEnabled') === 'true';
    const moduleSubjects = moduleEnabled ? getModuleCountableSubjects_() : null;

    const hoursBySubject = {};
    const periodCols = [dbCols.PERIOD1, dbCols.PERIOD2, dbCols.PERIOD3, dbCols.PERIOD4, dbCols.PERIOD5, dbCols.PERIOD6].filter(c => c);

    for (const row of dbData.slice(1)) {
      const date = row[dbCols.DATE - 1];
      if (!(date instanceof Date)) continue;
      if (date.getFullYear() !== year || date.getMonth() + 1 !== month) continue;

      for (const col of periodCols) {
        // 「国語1/3行事2/3」のような分数付き入力も他の集計APIと同様に分解して加算する
        const parsed = parseSubjectHours_(row[col - 1]);
        for (const { subject, fraction } of parsed) {
          hoursBySubject[subject] = (hoursBySubject[subject] || 0) + fraction;
        }
      }

      // モジュール学習: 朝学習に教科名（標準時数の教科＋行事のみ）が入っていれば 1/3 時間を加算
      if (moduleEnabled && dbCols.MORNING) {
        const morningSubject = getModuleSubjectFromMorningCell_(row[dbCols.MORNING - 1], moduleSubjects);
        if (morningSubject) {
          hoursBySubject[morningSubject] = (hoursBySubject[morningSubject] || 0) + 1 / 3;
        }
      }
    }

    // 他の集計APIと同じ教科名集約（学活→特活、図書・書写→国語 等）を適用
    aggregateSubjectCounts_(hoursBySubject);

    return { success: true, year, month, hoursBySubject };
  } catch (e) {
    logError('getMonthlyHoursData', e);
    return { success: false, error: e.message };
  }
}

/**
 * 年間（4月〜翌年3月）の教科別・月別実施時数を集計して返します。
 * @param {number} academicYear 対象年度（例: 2024 なら 2024年4月〜2025年3月）
 * @returns {Object} 教科別・月別時数オブジェクト
 */
function getAnnualHoursData(academicYear) {
  try {
    const ss = getSs_();
    const dbSheet = getDbSheet_(ss);
    if (!dbSheet) throw new Error('データベースシートが見つかりません');

    const dbCols = getDbColumns();
    const dbData = dbSheet.getDataRange().getValues();

    // モジュール学習設定（朝学習の1/3時間加算。週・月別の集計と同じルール）
    const moduleEnabled = tGetProp_('moduleEnabled') === 'true';
    const moduleSubjects = moduleEnabled ? getModuleCountableSubjects_() : null;

    // hoursData: { "国語": { "4": 15.333, "5": 20, ... }, "算数": ... }
    const hoursData = {};

    const periodCols = [dbCols.PERIOD1, dbCols.PERIOD2, dbCols.PERIOD3, dbCols.PERIOD4, dbCols.PERIOD5, dbCols.PERIOD6].filter(c => c);

    for (const row of dbData.slice(1)) {
      const date = row[dbCols.DATE - 1];
      if (!(date instanceof Date)) continue;

      const year = date.getFullYear();
      const month = date.getMonth() + 1;

      let rowAcademicYear = year;
      if (month <= 3) rowAcademicYear -= 1;

      if (rowAcademicYear !== academicYear) continue;

      for (const col of periodCols) {
        const parsed = parseSubjectHours_(row[col - 1]);
        for (const { subject, fraction } of parsed) {
          if (!hoursData[subject]) hoursData[subject] = {};
          if (!hoursData[subject][month]) hoursData[subject][month] = 0;
          hoursData[subject][month] += fraction;
        }
      }

      // モジュール学習: 朝学習に教科名（標準時数の教科＋行事のみ）が入っていれば 1/3 時間を加算
      if (moduleEnabled && dbCols.MORNING) {
        const morningSubject = getModuleSubjectFromMorningCell_(row[dbCols.MORNING - 1], moduleSubjects);
        if (morningSubject) {
          if (!hoursData[morningSubject]) hoursData[morningSubject] = {};
          hoursData[morningSubject][month] = (hoursData[morningSubject][month] || 0) + 1 / 3;
        }
      }
    }

    // 表示用の教科名集約: 学活→特活、図書・書写→国語に合算
    aggregateHoursData_(hoursData);

    return { success: true, academicYear, hoursData };
  } catch (e) {
    logError('getAnnualHoursData', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== ユーティリティ =====
// ===================================================

/**
 * "yyyy/MM/dd" 形式の文字列をDateオブジェクトに変換します。
 * @param {string} dateStr
 * @returns {Date}
 * @throws {Error} 形式が不正な場合
 */
function parseDate_(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(dateStr)) {
    throw new Error(`日付形式が不正です: "${dateStr}"（yyyy/MM/dd形式を使用してください）`);
  }
  const parts = dateStr.split('/');
  const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
  if (isNaN(d.getTime())) {
    throw new Error(`無効な日付です: "${dateStr}"`);
  }
  return d;
}

/**
 * 教科セルの値を解析し、教科ごとの分数を正確な有理数（分子/分母）として返します。
 * 対応形式:
 *  - 単一教科: "国語"（分数なし = 1時間）
 *  - 教科名+分数: "国語1/3行事2/3", "理科 1/2 図工 1/2"
 *  - 教科名+小数: "国語0.5社会0.5"（内部では 5/10 のような分数として扱う）
 * @param {*} cellValue セルの教科名テキスト
 * @returns {{entries: Array<{subject: string, fraction: number, num: number, den: number, explicit: boolean}>, unparsedText: string}}
 *   entries: 解析結果（explicit は分数が明示されていたか）
 *   unparsedText: 解析できなかった非空白文字（例: "国語 2" の "2"）。不正入力の検知に使用。
 */
function parseSubjectCell_(cellValue) {
  // 解析ルールの正本は 99_Utils.gs の parseSubjectCellEntries_（単元マスタ照合でも同じ
  // 分解が要るため、時数集計だけの関数から共通ユーティリティへ移した）。
  return parseSubjectCellEntries_(cellValue);
}

/**
 * 教科セルの値（例: "国語", "国語1/3行事2/3"）を解析し、
 * [{subject, fraction}] の配列を返します。
 * getAnnualHoursData と getHoursSummary で共通利用されます。
 * 分母0などの不正な分数は集計を汚染しないよう除外します。
 * @param {string} cellValue セルの教科名テキスト
 * @returns {Array<{subject: string, fraction: number}>}
 */
function parseSubjectHours_(cellValue) {
  return parseSubjectCell_(cellValue).entries
    .filter(e => isFinite(e.fraction))
    .map(e => ({ subject: e.subject, fraction: e.fraction }));
}

/**
 * 分数を約分して "n/d" 形式（整数なら整数）の文字列にします。
 */
function formatRational_(num, den) {
  const gcd = function (a, b) { return b === 0 ? a : gcd(b, a % b); };
  const g = gcd(Math.abs(num), Math.abs(den)) || 1;
  num /= g; den /= g;
  return den === 1 ? String(num) : num + '/' + den;
}

/**
 * 教科セルの入力値を検証します。
 * ルール:
 *  - 空欄 → 有効
 *  - 単一の教科名のみ（分数なし） → 有効
 *  - 「教科名+分数」形式 → 全ての教科に分数が付いており、かつ分数の合計が正確に1であること
 * 分数の合計判定は浮動小数点誤差を避けるため有理数演算で行います。
 * @param {*} cellValue セルの教科名テキスト
 * @returns {{valid: boolean, message?: string}}
 */
function validateSubjectCellValue_(cellValue) {
  const parsed = parseSubjectCell_(cellValue);
  const entries = parsed.entries;
  // 「国語１／３　行事２／３」は、見た目では分数が付いている。全角だと言わないと直せない
  const halfWidth = /[０-９／．]/.test(String(cellValue))
    ? '数字と「/」は半角で入力してください（例: 国語1/3 行事2/3）。' : '';
  if (parsed.unparsedText) {
    return { valid: false, message: halfWidth || '解釈できない文字「' + parsed.unparsedText + '」が含まれています。「国語」または「国語1/3行事2/3」の形式で入力してください。' };
  }
  if (entries.length === 0) return { valid: true };
  // 単一教科名のみ（分数なし）は1時間として有効
  if (entries.length === 1 && !entries[0].explicit) return { valid: true };

  // ここからは「教科名+分数」形式: 全教科に分数が必要
  const noFraction = entries.filter(e => !e.explicit).map(e => e.subject);
  if (noFraction.length > 0) {
    return { valid: false, message: halfWidth || '「' + noFraction.join('」「') + '」に分数がありません。複数教科を入力する場合は各教科に分数を付けてください（例: 国語1/3行事2/3）。' };
  }
  if (entries.some(e => e.den === 0)) {
    return { valid: false, message: '分母が0の分数は入力できません。' };
  }
  // 有理数で正確に合計し、合計が1かどうかを判定
  let num = 0, den = 1;
  for (const e of entries) {
    num = num * e.den + e.num * den;
    den = den * e.den;
  }
  if (num !== den) {
    return { valid: false, message: '分数の合計が1になっていません（合計: ' + formatRational_(num, den) + '）。セル内の分数の合計は必ず1にしてください。' };
  }
  return { valid: true };
}

/**
 * 週案データ（days配列）の全教科セルを検証し、エラーメッセージの配列を返します。
 *
 * currentDays（同じ週の、いまシートに入っている内容）を渡すと、そこに**もう書いてある**
 * 文字は、読めない書きかたでも誤りとして返しません。教科の欄は、先生やAIが
 * スプレッドシートへ直接書くこともある。そこに「道徳/学級活動」のような書きかたが
 * 1つあるだけで、直すまでその週のどの日も保存できなくなっていた。
 * 読めないマスは画面に印を出して知らせ、ほかの欄の保存は止めない。
 * 週の中でコマを入れかえても止まらないよう、どのマスにあった文字かは問わない。
 * クライアント側の validateDaysSubjects（App_Js_02_Plan.html）と対で直すこと。
 * @param {Array} days saveWeeklyPlanData に渡される週データ
 * @param {Array} [currentDays] 同じ週の、いまシートに入っている内容
 * @returns {string[]} エラーメッセージ（問題なければ空配列）
 */
function validateDaysSubjects_(days, currentDays) {
  const onSheet = new Set();
  (currentDays || []).forEach(day => {
    ((day && day.periods) || []).forEach(p => {
      if (p && p.subject) onSheet.add(String(p.subject));
    });
  });

  const errors = [];
  for (const day of days) {
    if (!day || !Array.isArray(day.periods)) continue;
    day.periods.forEach((p, idx) => {
      const value = p && p.subject;
      if (!value || onSheet.has(String(value))) return;
      const check = validateSubjectCellValue_(value);
      if (!check.valid) {
        errors.push((day.date || '') + ' ' + (idx + 1) + '校時「' + value + '」: ' + check.message);
      }
    });
  }
  return errors;
}

/**
 * 教科名の集約ルール（入力名 → 表示／合算先）。
 * - 学活 → 特活（リネーム）
 * - 図書・書写 → 国語（合算）
 * - 中体育・外体育 → 体育（合算）
 * - 図工 → 図画工作（同一教科の表記ゆれを合算）
 */
const SUBJECT_AGGREGATION_RULES_ = [
  { from: '学活', to: '特活' },
  { from: '図書', to: '国語' },
  { from: '書写', to: '国語' },
  { from: '中体育', to: '体育' },
  { from: '外体育', to: '体育' },
  { from: '図工', to: '図画工作' }
];

/**
 * 教科別データの教科名を SUBJECT_AGGREGATION_RULES_ に従って集約します。
 * @param {Object} data 教科名をキーとするオブジェクト
 * @param {boolean} nested true なら値が { month: hours } のネスト構造、
 *   false なら値が数値（単純カウント）として扱います。
 */
function aggregateSubjects_(data, nested) {
  SUBJECT_AGGREGATION_RULES_.forEach(function(rule) {
    const from = rule.from, to = rule.to;
    if (!data[from]) return;
    if (nested) {
      if (!data[to]) data[to] = {};
      for (const m in data[from]) {
        data[to][m] = (data[to][m] || 0) + data[from][m];
      }
    } else {
      data[to] = (data[to] || 0) + data[from];
    }
    delete data[from];
  });
}

/**
 * 月別時数データ（{ 教科名: { month: hours, ... }, ... }）の教科名を集約します。
 * @param {Object} hoursData
 */
function aggregateHoursData_(hoursData) {
  aggregateSubjects_(hoursData, true);
}

/**
 * 単純カウントオブジェクト（{ 教科名: number, ... }）の教科名を集約します。
 * @param {Object} counts
 */
function aggregateSubjectCounts_(counts) {
  aggregateSubjects_(counts, false);
}

/**
 * 教科名に集約ルール（学活→特活、図書→国語 等）と正規化（図工→図画工作 等）を
 * 適用した、集計後の最終的な教科名を返します。
 * @param {*} name 教科名
 * @returns {string}
 */
function resolveAggregatedSubjectName_(name) {
  let s = (name === null || name === undefined) ? '' : String(name).trim();
  const rule = SUBJECT_AGGREGATION_RULES_.find(function(r) { return r.from === s; });
  if (rule) s = rule.to;
  return normalizeSubjectName_(s);
}

/**
 * モジュール学習（朝学習）で時数カウントの対象とする教科名セットを返します。
 * カウント対象は標準時数マスタに登録されている教科と「行事」のみです。
 * キーは集約・正規化後の教科名（resolveAggregatedSubjectName_）で保持します。
 * @param {Array<{subject: string}>} [standardHours] 取得済みの標準時数データ（省略時は内部で取得）
 * @returns {Object} 教科名をキーとするセット
 */
function getModuleCountableSubjects_(standardHours) {
  if (!standardHours) {
    const stdResult = getStandardHours();
    standardHours = (stdResult.success && stdResult.data) ? stdResult.data : [];
  }
  const set = {};
  standardHours.forEach(function(sh) {
    const key = resolveAggregatedSubjectName_(sh.subject);
    if (key) set[key] = true;
  });
  set['行事'] = true;
  return set;
}

/**
 * 朝学習セルの値から、モジュール学習として1/3時間をカウントする教科名を返します。
 * ルール:
 *  - 空欄・数字始まり（時刻などのメモ書き）はカウント対象外
 *  - セル先頭の教科名のみを対象とする（分数付き入力でも固定1/3時間）
 *  - 標準時数マスタに登録された教科と「行事」以外（「読書」などのメモ書き）はカウント対象外
 * @param {*} cellValue 朝学習セルの値
 * @param {Object} countableSubjects getModuleCountableSubjects_() が返す教科名セット
 * @returns {string} カウント対象の教科名（対象外なら空文字）
 */
function getModuleSubjectFromMorningCell_(cellValue, countableSubjects) {
  const val = (cellValue === null || cellValue === undefined) ? '' : cellValue.toString().trim();
  if (!val || /^\d/.test(val)) return '';
  const entries = parseSubjectCell_(val).entries;
  const subject = entries.length > 0 ? entries[0].subject : '';
  if (!subject || !countableSubjects[resolveAggregatedSubjectName_(subject)]) return '';
  return subject;
}

/**
 * 今日が含まれる週の月曜日の日付文字列を返します。
 * @returns {string} "yyyy/MM/dd"
 */
function getTodaysMondayStr() {
  return formatDate(getMondayOfWeek(new Date()));
}


// ===================================================
// ===== PDF帳票生成エンジン API (Phase 3 Step 3) =====
// ===================================================




// ===================================================
// ===== 学級通信ジェネレーター API (Phase 3 Step 3) =====
// ===================================================

/**
 * [Webアプリ API] 指定週のDBデータから学級通信の原稿データを生成して返します。
 * フロントエンドでプレビュー&編集し、`postNewsletterToClassroom()` で投稿します。
 * @param {string} mondayDateStr "yyyy/MM/dd"
 * @returns {Object} 学級通信の構成データ
 */
function getNewsletterData(mondayDateStr) {
  try {
    const result = getWeeklyPlanData(mondayDateStr);
    if (!result.success) return result;

    const days = result.days;
    const monday = parseDate_(mondayDateStr);

    const scheduleSummary = days.slice(0, 5).map(day => {
      const subjects = day.periods.filter(p => p.subject).map(p => p.subject).join('・');
      const event = day.event ? `【${day.event}】` : '';
      return `${day.dayLabel}（${day.date.slice(5)}）${event} ${subjects}`;
    }).join('\n');

    return {
      success: true,
      // 学級通信の表を1年生向けのひらがなにするかは学年で決める。
      // 起動時の設定の読み込み（getAppSettings）を待たずに、予定と一緒に渡しておく
      grade: tGetProp_(SCRIPT_PROP_GRADE) || '3',
      title: `今週のがんばり & 来週の予定`,
      date: Utilities.formatDate(monday, 'JST', 'yyyy年M月d日'),
      scheduleSummary: scheduleSummary,
      days: days
    };
  } catch (e) {
    logError('getNewsletterData', e);
    return { success: false, error: e.message };
  }
}

// Classroom へ添付できる学級通信の形（postNewsletterToClassroomFromWeb）
const NEWSLETTER_POST_FORMATS_ = {
  doc: { ext: '', mime: 'application/vnd.google-apps.document' },
  pdf: { ext: '.pdf', mime: 'application/pdf' },
  png: { ext: '.png', mime: 'image/png' }
};

/**
 * [Webアプリ API] 学級通信をClassroomへ投稿します。
 *
 * 添付の形は3つ。どれも drive.file のまま（アプリが作ったファイルだけを扱う）で作れる。
 *   'doc' … HTMLをGoogleドキュメントに変換して添付（今まで。受け取った側で直せる）
 *   'pdf' … 画面で刷ったものと同じ見た目のPDF（端末で作ったものを受け取ってそのまま置く）
 *   'png' … 同じ見た目の画像
 * PDF と画像は、Googleドキュメントへの変換で表や余白の形が崩れるのを避けたい先生向け。
 *
 * 添付ファイルはクラスの参加者だけが開けるように共有します（shareFileWithCourse_）。
 * 共有できなかった場合も投稿は行い、warning に注意文を入れて返します。
 * @param {string} customMessage Classroomへの付加メッセージ
 * @param {string} content 'doc' のときは学級通信のHTML、'pdf'/'png' のときは中身の base64
 * @param {string} [format] 'doc'（既定）| 'pdf' | 'png'
 * @returns {Object} { success, message, warning }
 */
function postNewsletterToClassroomFromWeb(customMessage, content, format) {
  try {
    const kind = NEWSLETTER_POST_FORMATS_[format] ? format : 'doc';
    const courseName = getCourseNameSafe_();
    const formattedDate = Utilities.formatDate(new Date(), 'JST', 'yyyyMMdd_HHmm');
    const fileName = '学級通信_' + formattedDate + NEWSLETTER_POST_FORMATS_[kind].ext;

    const courseId = getCourseIdByName(courseName);

    // drive.file 運用: DriveApp はフル drive スコープを要求するため使わない（17_DriveApi.gs 参照）。
    // parents も指定しない（既定でマイドライブ直下。フォルダ作成はフル drive が必要）。
    let classroomFile;
    if (kind === 'doc') {
      classroomFile = driveCreateConverted_(
        fileName, content, 'text/html', 'application/vnd.google-apps.document');
    } else {
      const mime = NEWSLETTER_POST_FORMATS_[kind].mime;
      const bytes = Utilities.base64Decode(String(content || '').replace(/^data:[^,]*,/, ''));
      if (!bytes.length) throw new Error('添付するファイルの中身がありません。');
      classroomFile = driveCreateFile_(fileName, Utilities.newBlob(bytes, mime, fileName));
    }

    // 学級通信には児童の氏名や写真が入る。以前は「リンクを知っている全員が閲覧可」に
    // していたが、URLが出回れば誰でも開ける状態だった（docs/LEGAL_RISK_AUDIT_JP.md の A-1）。
    // クラスの参加者だけに絞る。失敗しても投稿は止めず、注意文を添えて教員へ伝える。
    const warning = shareFileWithCourse_(classroomFile.id, courseId);

    const announcement = {
      text: customMessage || '学級通信をお届けします。',
      materials: [{ driveFile: { driveFile: { id: classroomFile.id } } }]
    };
    Classroom.Courses.Announcements.create(announcement, courseId);

    logInfo(`学級通信をClassroom「${courseName}」に投稿完了: ${classroomFile.name}`);
    const message = `「${courseName}」に学級通信を投稿しました！`;
    return {
      success: true,
      message: warning ? `${message}\n※ ${warning}` : message,
      warning: warning
    };
  } catch (e) {
    logError('postNewsletterToClassroomFromWeb', e);
    return { success: false, error: describeAuthError_(e, 'Google Classroom 連携') };
  }
}

// ===================================================
// ===== 学級通信データ 保存/読込 API =====
// ===================================================

/**
 * 「学級通信データ」シートが無ければ作ります。
 *
 * このシートは、配布用テンプレートを複製してデータベースを作っていた頃の名残で、
 * どこにも作る処理がありませんでした。いまはテンプレートが無くても
 * アプリがデータベースを組み立てられる（11_Tenant.gs の initializeNewDatabase_）ため、
 * その方法で作ったデータベースにはこのシートがありません。
 * その状態で学級通信を保存しようとすると
 *   「学級通信データ」シートが見つかりません
 * と出て保存できませんでした（実際にこの報告がありました）。
 *
 * タスクシート（02_Database.gs の initTaskSheet_）と同じく、使うときに作ります。
 * @param {Object} ss スプレッドシート（18_SheetsApi.gs のファサード）
 * @returns {Object} 「学級通信データ」シート
 */
function initNewsletterSheet_(ss) {
  let sheet = ss.getSheetByName(SHEET_NAME_NEWSLETTER_DATA);
  if (sheet) return sheet;

  sheet = ss.insertSheet(SHEET_NAME_NEWSLETTER_DATA);
  // 5列構成。getNewsletterSaveList() は先頭の見出しが ID かどうかで新旧の形式を見分ける。
  const headers = ['ID', 'Title', 'Date', 'FileId', 'TargetWeek'];
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(1, 1, 1, headers.length).setBackground('#1a73e8').setFontColor('white').setFontWeight('bold');
  sheet.setFrozenRows(1);
  logInfo(`「${SHEET_NAME_NEWSLETTER_DATA}」シートを新規作成しました。`);
  return sheet;
}

/**
 * [Web API] 学級通信のブロックデータをDrive+シートに保存します。
 * シート列構成: ID | Title | Date | FileId | TargetWeek (5列)
 * @param {string} title タイトル
 * @param {string} mondayStr 対象週
 * @param {string} jsonString ブロックデータJSON
 * @returns {Object} { success, message }
 */
function saveNewsletterData(title, mondayStr, jsonString) {
  try {
    validateParams_({ title, jsonString }, {
      title: { type: 'string', maxLength: 200 },
      jsonString: { type: 'string', required: true, maxLength: 2000000 }
    });
    const ss = getSs_();
    // 無ければ作る。テンプレートを使わずに作ったデータベースには最初から無いため。
    const sheet = initNewsletterSheet_(ss);

    // drive.file 運用: DriveApp はフル drive スコープを要求するため使わない（17_DriveApi.gs 参照）。
    // フォルダも作らず、マイドライブ直下にアプリ所有ファイルとして作る
    // （場所はシートに記録したファイルIDで引くので問題ない）。
    const fileName = 'nw_' + new Date().getTime() + '.json';
    const file = driveCreateFile_(fileName, jsonString, 'application/json');

    // 5列構成: ID(タイムスタンプ), Title, Date, FileId, TargetWeek
    sheet.appendRow([
      new Date().getTime(),
      title || '無題',
      new Date(),
      file.id,
      mondayStr || ''
    ]);

    logInfo(`学級通信保存: ${title} (${mondayStr})`);
    return { success: true, message: '保存しました' };
  } catch (e) {
    logError('saveNewsletterData', e);
    return { success: false, error: e.message };
  }
}

// 学級通信の題字の画像を置いたドライブのファイル（ユーザーごと）
const NW_LOGO_PROP_ = 'nwLogoFileId';

/**
 * [Web API] 学級通信の題字の画像を、先生のドライブに置きます（次の通信・ほかの端末でも使うため）。
 *
 * 題字の画像は端末（localStorage）に残さない約束なので、アプリを開き直すたびに消えていた。
 * 毎週同じものなので、アプリが作るファイル（drive.file）として1つだけ置き、差し替えたら古いものはごみ箱へ移す。
 * @param {string} dataUrl 画像の data URI。空文字なら置いた題字を消す
 * @returns {Object} { success }
 */
function saveNewsletterLogo(dataUrl) {
  try {
    validateParams_({ dataUrl: dataUrl || '' }, {
      dataUrl: { type: 'string', maxLength: 3000000 }
    });
    if (dataUrl && !/^data:image\/(png|jpeg|gif|webp);base64,/.test(dataUrl)) {
      throw new Error('題字の画像の形式が読めません。');
    }
    const oldId = tGetProp_(NW_LOGO_PROP_);
    if (dataUrl) {
      const file = driveCreateFile_('nw_logo_' + new Date().getTime() + '.txt', dataUrl, 'text/plain');
      tSetProp_(NW_LOGO_PROP_, file.id);
    } else {
      tDeleteProp_(NW_LOGO_PROP_);
    }
    if (oldId) {
      // 古い題字は消さずにごみ箱へ（30日のあいだは戻せる）。失敗しても新しい題字は使える
      try { driveSetTrashed_(oldId, true); } catch (ignore) { }
    }
    return { success: true };
  } catch (e) {
    logError('saveNewsletterLogo', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Web API] 置いてある学級通信の題字の画像を返します。無ければ空文字。
 * @returns {Object} { success, dataUrl }
 */
function getNewsletterLogo() {
  try {
    const id = tGetProp_(NW_LOGO_PROP_);
    if (!id) return { success: true, dataUrl: '' };
    const dataUrl = driveGetBlob_(String(id)).getDataAsString();
    return { success: true, dataUrl: /^data:image\//.test(dataUrl) ? dataUrl : '' };
  } catch (e) {
    // ファイルが消されていた（ごみ箱を空にした等）ときは、題字なしとして扱う
    logError('getNewsletterLogo', e);
    return { success: true, dataUrl: '' };
  }
}

/** 保存日時のマスを表示用にします。日付として読めないもの（手で書きかえた字など）は、書いてあるとおりに出します。 */
function newsletterSavedAt_(value) {
  const date = value instanceof Date ? value : new Date(value || NaN);
  return isNaN(date.getTime()) ? cellText_(value) : cellText_(date, 'yyyy/MM/dd HH:mm');
}

/**
 * [Web API] 保存済み学級通信の一覧を取得します。
 * シート列構成: A=ID | B=Title | C=Date | D=FileId | E=TargetWeek
 * 旧4列形式 (Title|MondayStr|Date|FileId) にも対応
 * @returns {Object} { success, list: [{rowIndex, title, mondayStr, savedAt, fileId}] }
 */
function getNewsletterSaveList() {
  try {
    const ss = getSs_();
    const sheet = ss.getSheetByName(SHEET_NAME_NEWSLETTER_DATA);
    if (!sheet || sheet.getLastRow() < 2) return { success: true, list: [] };

    const lastCol = Math.min(Math.max(sheet.getLastColumn(), 4), 5);
    const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, lastCol).getValues();

    // ヘッダー行で形式を判定
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    const firstHeader = String(headers[0] || '').trim().toUpperCase();
    const is5col = (firstHeader === 'ID' || lastCol >= 5);

    const list = data.map(function(row, i) {
      if (is5col) {
        // 新5列形式: ID | Title | Date | FileId | TargetWeek
        return {
          rowIndex: i + 2,
          title: String(row[1] || '無題'),
          mondayStr: cellText_(row[4]),
          savedAt: newsletterSavedAt_(row[2]),
          fileId: String(row[3] || '')
        };
      } else {
        // 旧4列形式: Title | MondayStr | Date | FileId
        return {
          rowIndex: i + 2,
          title: String(row[0] || '無題'),
          mondayStr: cellText_(row[1]),
          savedAt: newsletterSavedAt_(row[2]),
          fileId: String(row[3] || '')
        };
      }
    }).filter(function(item) {
      // fileIdが空の行は除外
      return item.fileId && item.fileId.length > 5;
    }).reverse();

    return { success: true, list: list };
  } catch (e) {
    logError('getNewsletterSaveList', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Web API] 保存済み学級通信のデータを読み込みます。
 * @param {string} fileId Google DriveのファイルID
 * @returns {Object} { success, data: {blocks, nextId, mondayStr} }
 */
function loadNewsletterData(fileId) {
  try {
    if (!fileId || String(fileId).length < 5) {
      return { success: false, error: 'ファイルIDが無効です' };
    }
    const json = driveGetBlob_(String(fileId)).getDataAsString();
    const parsed = JSON.parse(json);
    // GASの google.script.run 転送サイズ上限対策:
    // 画像データ(base64)が含まれると巨大になるため、サイズチェック
    const resultStr = JSON.stringify(parsed);
    if (resultStr.length > 500000) {
      // 大きすぎる場合は直接JSONテキストを返し、クライアント側でパース
      return { success: true, jsonString: resultStr };
    }
    return { success: true, data: parsed };
  } catch (e) {
    logError('loadNewsletterData', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Web API] 保存済み学級通信を削除します。
 * @param {number} rowIndex シートの行番号
 * @param {string} fileId Google DriveのファイルID
 * @returns {Object} { success }
 */
function deleteNewsletterData(rowIndex, fileId) {
  // 旧クライアント互換の委譲エンドポイント。行とファイルをいきなり消さず、
  // ごみ箱移動(30日間復元可能)として扱う。行とファイルIDの照合もそちらで行う。
  return trashNewsletterDataFromWeb(rowIndex, fileId);
}

// ===================================================
// ===== 固定時間割エディタ API (Phase 4 Step 1-2) =====
// ===================================================

const SP_KEY_TIMETABLE = 'fixedTimetableData';

/**
 * 保存済みの固定時間割を現在のスキーマへそろえます。
 *
 * freePeriods（空きコマ指定）は後から足したキーなので、古い保存データには無い。
 * 読み出しと保存の両方をここに通し、以降のコードが「必ず5日×6校時の真偽値がある」
 * 前提で書けるようにする（読み手ごとに防御を書くと、いつか片方を忘れる）。
 * @param {*} raw JSON.parse した保存内容、または null
 * @returns {Array} 5要素の固定時間割データ
 */
function normalizeTimetableData_(raw) {
  const src = Array.isArray(raw) ? raw : [];
  return [0, 1, 2, 3, 4].map(d => {
    const day = src[d] || {};
    const periods = Array.isArray(day.periods) ? day.periods : [];
    const free = Array.isArray(day.freePeriods) ? day.freePeriods : [];
    return {
      day: d,
      time: day.time || '',
      morning: day.morning || '',
      periods: [0, 1, 2, 3, 4, 5].map(p => periods[p] || ''),
      // 真偽値へ正規化する。壊れた値が来ても保存内容を汚さない
      freePeriods: [0, 1, 2, 3, 4, 5].map(p => free[p] === true)
    };
  });
}

/**
 * [エディタ API] 固定時間割データを取得します。
 */
function getTimetableForEditor() {
  try {
    const savedJson = tGetProp_(SP_KEY_TIMETABLE);

    if (savedJson) {
      return { success: true, data: normalizeTimetableData_(JSON.parse(savedJson)) };
    }

    // デフォルト空データ
    return { success: true, data: normalizeTimetableData_(null) };
  } catch (e) {
    logError('getTimetableForEditor', e);
    return { success: false, error: e.message };
  }
}

/**
 * [エディタ API] 固定時間割データをスクリプトプロパティに保存します。
 * @param {Array} timetableData - エディタから送られる固定時間割データ (5要素の配列)
 */
function saveTimetableFromEditor(timetableData) {
  try {
    if (!timetableData || !Array.isArray(timetableData) || timetableData.length !== 5) {
      throw new Error('無効な時間割データです。');
    }

    // 教科セルの検証: 転記によってデータベースの教科セルに入るため、ここでも分数合計=1を強制する
    const DAY_LABELS = ['月', '火', '水', '木', '金'];
    const errors = [];
    timetableData.forEach((dayData, d) => {
      const periods = (dayData && Array.isArray(dayData.periods)) ? dayData.periods : [];
      periods.forEach((value, p) => {
        if (!value) return;
        const check = validateSubjectCellValue_(value);
        if (!check.valid) {
          errors.push((DAY_LABELS[d] || d) + '曜 ' + (p + 1) + '校時「' + value + '」: ' + check.message);
        }
      });
    });
    if (errors.length > 0) {
      throw new Error('教科名の入力に誤りがあるため保存できません。\n' + errors.join('\n'));
    }

    // 空きコマ指定は「あるかないか」だけなので、壊れた値は弾かずに正規化して受け入れる。
    // 「空きなのに教科名が空」は正当（本当に自分の授業が無いコマ）なので検証しない。
    tSetProp_(SP_KEY_TIMETABLE, JSON.stringify(normalizeTimetableData_(timetableData)));

    return { success: true, message: '固定時間割を保存しました。' };
  } catch (e) {
    logError('saveTimetableFromEditor', e);
    return { success: false, error: e.message };
  }
}

/**
 * [エディタ API] 指定された週に固定時間割を転記します。
 * @param {string} mondayStr - 転記先の月曜日の日付文字列
 * @param {string} [shownSheetName] 画面に出ている学級のシート名（requireShownClass_）
 */
function applyTimetableToWeek(mondayStr, shownSheetName) {
  try {
    if (!mondayStr) throw new Error('対象週が指定されていません。');
    const targetDate = new Date(mondayStr.replace(/-/g, '/'));
    const result = transferWeeklyTimetable(targetDate, shownSheetName) || { updatedRows: 0, missingDates: [] };
    // DBに行が無い日は転記できない。黙って成功にすると「転記したのに入らない」ことになる。
    const missing = (result.missingDates && result.missingDates.length)
      ? `（DB未登録日: ${result.missingDates.join(', ')}）` : '';
    return {
      success: true,
      message: `${mondayStr} 週に固定時間割を転記しました（${result.updatedRows}日分）${missing}`
    };
  } catch (e) {
    logError('applyTimetableToWeek', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== Phase 5: シート削除・保護 =====
// ===================================================

/**
 * 主要シートを保護するコアロジック。UI非依存。処理結果メッセージの配列を返します。
 * @returns {string[]}
 */
function protectSheets_core_() {
  const ss = getSs_();
  const results = [];

  const sheetsToProtect = [
    SHEET_NAME_DATABASE, SHEET_NAME_UNIT_MASTER, SHEET_NAME_LOG
  ];
  // 複数学級モードの学級シートも保護対象に含める
  getClassList_().forEach(c => {
    if (c.sheetName && sheetsToProtect.indexOf(c.sheetName) === -1) {
      sheetsToProtect.push(c.sheetName);
    }
  });
  const ownerEmail = Session.getEffectiveUser().getEmail();

  sheetsToProtect.forEach(name => {
    try {
      const sheet = ss.getSheetByName(name);
      if (sheet) {
        // 既存のシート保護を外し、編集できるのを本人だけにした保護を1つ付け直す。
        // SpreadsheetApp では protect().addEditor().removeEditors()... と連ねる操作だが、
        // REST では 1 回の batchUpdate で済むのでファサード側にまとめてある。
        sheet.protectWholeSheet(`${name} (自動保護)`, ownerEmail);
        results.push(`「${name}」シートを保護しました。`);
        logInfo(`「${name}」シートを保護しました。`);
      } else {
        results.push(`「${name}」シートが見つかりません（スキップ）。`);
      }
    } catch (e) {
      results.push(`「${name}」シートの保護に失敗: ${e.message}`);
      logError(`シート保護失敗 (${name})`, e);
    }
  });

  return results;
}

/**
 * [Webアプリ API] 主要シートを保護します（確認はフロント側で実施・結果を返す）。
 * @returns {{success: boolean, message: string}}
 */
function protectSheetsFromWeb() {
  try {
    const results = protectSheets_core_();
    logInfo('シート保護完了(Web):\n' + results.join('\n'));
    return { success: true, message: results.join('\n') };
  } catch (e) {
    logError("protectSheetsFromWeb", e);
    return { success: false, message: `シート保護エラー: ${e.message}` };
  }
}

/**
 * [Webアプリ API] データベース列構成等のキャッシュをクリアします（結果を返す）。
 * @returns {{success: boolean, message: string}}
 */
function clearDbColumnsCacheFromWeb() {
  try {
    clearDbColumnsCache();
    return { success: true, message: 'DB列等のキャッシュをクリアしました。' };
  } catch (e) {
    logError("clearDbColumnsCacheFromWeb", e);
    return { success: false, message: `キャッシュクリアエラー: ${e.message}` };
  }
}

// ===================================================
// ===== 祝日データ管理 =====
// ===================================================

const SP_KEY_HOLIDAYS = 'holidayDates';
const SP_KEY_HOLIDAYS_UPDATED = 'holidayDatesUpdatedAt';
// 祝日データの自動更新間隔（日）。この日数を超えていれば doGet で再取得する。
const HOLIDAY_REFRESH_INTERVAL_DAYS = 25;

/**
 * 日付文字列を「yyyy/MM/dd」（ゼロ埋め）形式に正規化します。
 * 内閣府CSVは「2025/1/1」のような非ゼロ埋め表記のため、DBの日付表記と揃えます。
 * @param {string} s 日付文字列
 * @returns {string} 正規化した日付文字列（形式不明ならそのまま返す）
 */
function normalizeDateStr_(s) {
  const m = String(s == null ? '' : s).trim().match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return String(s == null ? '' : s).trim();
  return m[1] + '/' + ('0' + m[2]).slice(-2) + '/' + ('0' + m[3]).slice(-2);
}

/**
 * 内閣府CSVから祝日データを取得し、スクリプトプロパティに保存します。
 * Webアプリの起動（doGet）や設定画面から呼び出します。
 * @param {boolean} [force] true の場合、更新間隔に関わらず強制的に再取得します。
 * @returns {boolean} 取得（更新）を行った場合 true、間隔内でスキップした場合 false
 */
function fetchAndStoreHolidays(force) {
  try {
    const props = PropertiesService.getScriptProperties();
    // 更新間隔内なら（かつデータが存在すれば）ネットワーク取得をスキップして負荷を抑える
    if (!force) {
      // 読みは覚えてある内容から（PropertiesService の1件読みは毎回リモート呼び出し）
      const has = tGetScriptProp_(SP_KEY_HOLIDAYS);
      const updatedAt = tGetScriptProp_(SP_KEY_HOLIDAYS_UPDATED);
      if (has && updatedAt) {
        const ageMs = Date.now() - new Date(updatedAt).getTime();
        if (ageMs >= 0 && ageMs < HOLIDAY_REFRESH_INTERVAL_DAYS * 24 * 60 * 60 * 1000) {
          return false;
        }
      }
    }

    const url = 'https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv';
    const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) {
      logInfo('祝日CSVの取得に失敗 (HTTP ' + response.getResponseCode() + ')');
      return false;
    }
    const csvText = response.getContentText('Shift_JIS');
    const lines = csvText.split('\n');
    const holidays = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const parts = line.split(',');
      if (parts.length >= 2) {
        // DBの日付表記（ゼロ埋め yyyy/MM/dd）と一致させるため正規化して保存する
        holidays.push({ date: normalizeDateStr_(parts[0]), name: parts[1].trim() });
      }
    }
    const holidaysJson = JSON.stringify(holidays);
    const updatedAtIso = new Date().toISOString();
    props.setProperty(SP_KEY_HOLIDAYS, holidaysJson);
    props.setProperty(SP_KEY_HOLIDAYS_UPDATED, updatedAtIso);
    // 覚えてある内容も合わせる
    tScriptProps_()[SP_KEY_HOLIDAYS] = holidaysJson;
    tScriptProps_()[SP_KEY_HOLIDAYS_UPDATED] = updatedAtIso;
    logInfo('祝日データを更新しました (' + holidays.length + '件)');
    return true;
  } catch (e) {
    logError('fetchAndStoreHolidays', e);
    return false;
  }
}

/**
 * 保存済みの祝日データを「yyyy/MM/dd」→ 祝日名 の連想配列（Map的オブジェクト）で返します。
 * データが未取得の場合は取得を試みます。週案データ生成などサーバー内部で利用します。
 * @returns {Object} { 'yyyy/MM/dd': '祝日名', ... }
 */
function getHolidayMap_() {
  try {
    let json = tGetScriptProp_(SP_KEY_HOLIDAYS);
    if (!json) {
      fetchAndStoreHolidays(true);
      json = tGetScriptProp_(SP_KEY_HOLIDAYS);
    }
    const list = json ? JSON.parse(json) : [];
    const map = {};
    list.forEach(function (h) {
      if (h && h.date) map[normalizeDateStr_(h.date)] = h.name || '祝日';
    });
    return map;
  } catch (e) {
    logError('getHolidayMap_', e);
    return {};
  }
}

/**
 * [Webアプリ API] 保存済みの祝日データを返します。
 */
function getHolidays() {
  try {
    const json = tGetScriptProp_(SP_KEY_HOLIDAYS);
    if (json) return { success: true, data: JSON.parse(json) };
    // まだ取得していなければ取得して返す
    fetchAndStoreHolidays(true);
    const json2 = tGetScriptProp_(SP_KEY_HOLIDAYS);
    return { success: true, data: json2 ? JSON.parse(json2) : [] };
  } catch (e) {
    logError('getHolidays', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== 教科別標準時数管理 =====
// ===================================================

const SP_KEY_STANDARD_HOURS = 'standardHoursBySubject';

/**
 * 学年別の標準時数マスタデータを取得します。
 */
function getStandardHoursMaster(grade) {
  const master = {
    1: [
      { subject: '国語', hours: 306 }, { subject: '算数', hours: 136 },
      { subject: '生活', hours: 102 }, { subject: '音楽', hours: 68 },
      { subject: '図画工作', hours: 68 }, { subject: '体育', hours: 102 },
      { subject: '道徳', hours: 34 }, { subject: '特活', hours: 34 }
    ],
    2: [
      { subject: '国語', hours: 315 }, { subject: '算数', hours: 175 },
      { subject: '生活', hours: 105 }, { subject: '音楽', hours: 70 },
      { subject: '図画工作', hours: 70 }, { subject: '体育', hours: 105 },
      { subject: '道徳', hours: 35 }, { subject: '特活', hours: 35 }
    ],
    3: [
      { subject: '国語', hours: 245 }, { subject: '社会', hours: 70 },
      { subject: '算数', hours: 175 }, { subject: '理科', hours: 90 },
      { subject: '音楽', hours: 60 }, { subject: '図画工作', hours: 60 },
      { subject: '体育', hours: 105 }, { subject: '道徳', hours: 35 },
      { subject: '外国語活動', hours: 35 }, { subject: '総合', hours: 70 },
      { subject: '特活', hours: 35 }
    ],
    4: [
      { subject: '国語', hours: 245 }, { subject: '社会', hours: 90 },
      { subject: '算数', hours: 175 }, { subject: '理科', hours: 105 },
      { subject: '音楽', hours: 60 }, { subject: '図画工作', hours: 60 },
      { subject: '体育', hours: 105 }, { subject: '道徳', hours: 35 },
      { subject: '外国語活動', hours: 35 }, { subject: '総合', hours: 70 },
      { subject: '特活', hours: 35 }
    ],
    5: [
      { subject: '国語', hours: 175 }, { subject: '社会', hours: 100 },
      { subject: '算数', hours: 175 }, { subject: '理科', hours: 105 },
      { subject: '音楽', hours: 50 }, { subject: '図画工作', hours: 50 },
      { subject: '家庭', hours: 60 }, { subject: '体育', hours: 90 },
      { subject: '道徳', hours: 35 }, { subject: '外国語', hours: 70 },
      { subject: '総合', hours: 70 }, { subject: '特活', hours: 35 }
    ],
    6: [
      { subject: '国語', hours: 175 }, { subject: '社会', hours: 105 },
      { subject: '算数', hours: 175 }, { subject: '理科', hours: 105 },
      { subject: '音楽', hours: 50 }, { subject: '図画工作', hours: 50 },
      { subject: '家庭', hours: 55 }, { subject: '体育', hours: 90 },
      { subject: '道徳', hours: 35 }, { subject: '外国語', hours: 70 },
      { subject: '総合', hours: 70 }, { subject: '特活', hours: 35 }
    ]
  };
  return master[grade] || master[3];
}

/**
 * [Webアプリ API] 担当学年を設定し、標準時数を初期化します。
 */
function saveGrade(gradeNum) {
  try {
    tSetProp_(SCRIPT_PROP_GRADE, gradeNum.toString());

    // 学年変更に伴い、標準時数をその学年のマスタで上書きする
    const newStandardHours = getStandardHoursMaster(gradeNum);
    tSetProp_(SP_KEY_STANDARD_HOURS, JSON.stringify(newStandardHours));

    // 複数学級モードでは、アクティブ学級のエントリにも学年・標準時数を保存する
    if (isMultiClassEnabled_()) {
      updateActiveClassEntry_({ grade: gradeNum.toString(), standardHours: newStandardHours });
    }

    return { success: true, message: gradeNum + '年生の設定を適用しました。', data: newStandardHours };
  } catch (e) {
    logError('saveGrade', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] 現在の担当学年を取得します。
 */
function getGrade() {
  try {
    const grade = tGetProp_(SCRIPT_PROP_GRADE) || "3"; // デフォルト3年
    return { success: true, grade: parseInt(grade, 10) };
  } catch (e) {
    logError('getGrade', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] 教科別標準時数データを取得します。
 */
function getStandardHours() {
  try {
    const saved = tGetProp_(SP_KEY_STANDARD_HOURS);
    if (saved) return { success: true, data: JSON.parse(saved) };

    const grade = tGetProp_(SCRIPT_PROP_GRADE) || "3";
    const defaults = getStandardHoursMaster(grade);
    
    return { success: true, data: defaults };
  } catch (e) {
    logError('getStandardHours', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] 教科別標準時数データを保存します。
 */
function saveStandardHours(data) {
  try {
    if (!data || !Array.isArray(data)) throw new Error('無効なデータ');
    tSetProp_(SP_KEY_STANDARD_HOURS, JSON.stringify(data));

    // 複数学級モードでは、アクティブ学級のエントリにも標準時数を保存する
    if (isMultiClassEnabled_()) {
      updateActiveClassEntry_({ standardHours: data });
    }

    return { success: true, message: '標準時数を保存しました。' };
  } catch (e) {
    logError('saveStandardHours', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== 時数集計 API =====
// ===================================================

/**
 * [Webアプリ API] 指定週までの時数集計を返します。
 * 週案シートのCOUNTIF+QUERY数式を再現（1/3, 2/3対応）。
 * @param {string} mondayStr - 対象週の月曜日
 */
function getHoursSummary(mondayStr) {
  try {
    const ss = getSs_();
    const dbSheet = getDbSheet_(ss);
    if (!dbSheet) throw new Error('データベースシートが見つかりません');

    const dbCols = getDbColumns();
    // 集計に使うのは日付・各校時・朝学習だけ。学習内容などの長い列まで読むと、
    // 年度が進んで行が増えるほど週移動のたびの待ち時間が延びる。
    const dbData = p2ReadColumnsForAllRows_(dbSheet, dbCols,
      ['DATE', 'PERIOD1', 'PERIOD2', 'PERIOD3', 'PERIOD4', 'PERIOD5', 'PERIOD6', 'MORNING']);

    // モジュール学習設定
    const moduleEnabled = tGetProp_('moduleEnabled') === 'true';

    // 標準時数を取得（集計結果の表示と、モジュール学習のカウント対象判定に使用）
    const stdResult = getStandardHours();
    const standardHours = (stdResult.success && stdResult.data) ? stdResult.data : [];
    const moduleSubjects = moduleEnabled ? getModuleCountableSubjects_(standardHours) : null;

    // 対象週の月曜日
    const targetMonday = new Date(mondayStr.replace(/-/g, '/'));
    targetMonday.setHours(0,0,0,0);
    const targetFriday = new Date(targetMonday);
    targetFriday.setDate(targetFriday.getDate() + 4);

    // 教科列のインデックス（1校時〜6校時）
    const periodCols = [dbCols.PERIOD1, dbCols.PERIOD2, dbCols.PERIOD3, dbCols.PERIOD4, dbCols.PERIOD5, dbCols.PERIOD6].filter(c => c);

    // 当週と累計を集計
    const weeklyCount = {};
    const cumulativeCount = {};

    for (let i = 1; i < dbData.length; i++) {
      const rowDate = dbData[i][dbCols.DATE - 1];
      if (!(rowDate instanceof Date)) continue;
      const d = new Date(rowDate);
      d.setHours(0,0,0,0);

      // 累計: 最初〜対象週の金曜まで
      const isCumulative = d <= targetFriday;
      // 当週: 月曜〜金曜
      const isThisWeek = d >= targetMonday && d <= targetFriday;

      if (!isCumulative) continue;

      periodCols.forEach(col => {
        const parsed = parseSubjectHours_(dbData[i][col - 1]);
        for (const { subject, fraction } of parsed) {
          if (!cumulativeCount[subject]) cumulativeCount[subject] = 0;
          cumulativeCount[subject] += fraction;

          if (isThisWeek) {
            if (!weeklyCount[subject]) weeklyCount[subject] = 0;
            weeklyCount[subject] += fraction;
          }
        }
      });

      // モジュール学習: 朝学習に教科名（標準時数の教科＋行事のみ）が入っていれば 1/3 時間を加算
      if (moduleEnabled && dbCols.MORNING) {
        const morningSubject = getModuleSubjectFromMorningCell_(dbData[i][dbCols.MORNING - 1], moduleSubjects);
        if (morningSubject) {
          const moduleFraction = 1 / 3;
          cumulativeCount[morningSubject] = (cumulativeCount[morningSubject] || 0) + moduleFraction;
          if (isThisWeek) {
            weeklyCount[morningSubject] = (weeklyCount[morningSubject] || 0) + moduleFraction;
          }
        }
      }
    }

    // 表示用の教科名集約: 学活→特活、図書・書写→国語に合算
    aggregateSubjectCounts_(weeklyCount);
    aggregateSubjectCounts_(cumulativeCount);

    // 結果を構築
    const summary = standardHours.map(sh => {
      const subj = sh.subject;
      // 標準時数側が「図工」等の別名で保存されていても集計結果（正式名キー）と突合できるよう正規化する
      const key = normalizeSubjectName_(subj);
      const std = sh.hours || 0;
      const weekly = Math.round((weeklyCount[key] || 0) * 10) / 10;
      const cumulative = Math.round((cumulativeCount[key] || 0) * 10) / 10;
      const pct = std > 0 ? Math.round(cumulative / std * 100) : 0;
      return { subject: subj, standard: std, weekly: weekly, cumulative: cumulative, percent: pct };
    });

    // 「行事」は標準時数マスタに行がないが集計対象（校時セルの分数入力・朝学習）のため、
    // 実績がある場合のみ標準時数0の行として末尾に追加する
    const hasGyojiRow = standardHours.some(sh => resolveAggregatedSubjectName_(sh.subject) === '行事');
    if (!hasGyojiRow) {
      const gyojiWeekly = Math.round((weeklyCount['行事'] || 0) * 10) / 10;
      const gyojiCumulative = Math.round((cumulativeCount['行事'] || 0) * 10) / 10;
      if (gyojiWeekly > 0 || gyojiCumulative > 0) {
        summary.push({ subject: '行事', standard: 0, weekly: gyojiWeekly, cumulative: gyojiCumulative, percent: 0 });
      }
    }

    return { success: true, data: summary };
  } catch (e) {
    logError('getHoursSummary', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== 年間カレンダー自動生成 API =====
// ===================================================

// カレンダーは 365 日に少し余裕を持たせて作る
const CALENDAR_TOTAL_DAYS_ = 370;

/**
 * 「第1週目の月曜日」を日付にします。
 * @param {string} startMondayStr YYYY-MM-DD または YYYY/MM/DD
 * @returns {Date} その日の 0 時
 */
function calParseStart_(startMondayStr) {
  const text = String(startMondayStr || '').trim();
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(text)) {
    throw new Error('第1週目の月曜日を、日付で指定してください。');
  }
  const start = new Date(text.replace(/-/g, '/'));
  if (isNaN(start.getTime())) throw new Error('第1週目の月曜日を、日付で指定してください。');
  start.setHours(0, 0, 0, 0);
  return start;
}

/**
 * カレンダーを作り直す対象のシートを返します。
 * @param {Object} ss スプレッドシート
 * @param {boolean} allClasses すべての学級のシートを対象にするか（複数学級モードのとき）
 * @returns {Object[]} シートの配列（重複なし）
 */
function calTargetSheets_(ss, allClasses) {
  const active = getDbSheet_(ss);
  if (!active) throw new Error('データベースシートが見つかりません');
  if (!allClasses || !isMultiClassEnabled_()) return [active];
  const names = [SHEET_NAME_DATABASE].concat(getClassList_().map(c => c.sheetName));
  const seen = {};
  const sheets = [];
  names.forEach(name => {
    if (!name || seen[name]) return;
    seen[name] = true;
    const sheet = ss.getSheetByName(name);
    if (sheet) sheets.push(sheet);
  });
  return sheets.length ? sheets : [active];
}

/**
 * 1枚のシートについて、カレンダーを作り直したあとの中身を組み立てます（書きこみません）。
 *
 * **入力は、行の位置ではなく日付で引き継ぎます。** 以前は「日付・曜日・週番号」の列だけを
 * 上から書き直し、ほかの列は行の位置のまま残していた。起点が変わると、入力は同じ行に
 * 残ったまま日付だけが入れ替わる。前年度の入力を消さずに新年度の起点で作り直すと、
 * 前年度の授業や宿題がそのまま新年度の日付に出て、新年度の時数にも数えられていた。
 * 起点を1週間直しただけでも、すべての入力が1週間ずれていた。
 *
 * ここでは、新しいカレンダーの各日について、同じ日付を持つ行の中身を移します。
 * 新しい範囲に入らない日の入力は移せないので、件数と範囲を数えて返します
 * （書く側は、控えを取り、先生に確かめてから進みます）。
 *
 * @param {Object} dbSheet 対象のシート
 * @param {Date} start 第1週目の月曜日
 * @returns {{sheetName: string, lastCol: number, existingRows: number, newData: Array[],
 *            summary: Object}}
 */
function calPlanSheet_(dbSheet, start) {
  const cols = scanDbHeaderForSheet_(dbSheet);
  if (!cols.DATE || !cols.DAY_OF_WEEK || !cols.WEEK_NUM) {
    throw new Error(`シート「${dbSheet.getName()}」に必要な列（日付、曜日、週番号）が見つかりません`);
  }
  const lastRow = dbSheet.getLastRow();
  const lastCol = dbSheet.getLastColumn();
  const existing = lastRow >= 2
    ? dbSheet.getRange(2, 1, lastRow - 1, lastCol).getValues({ dateColumns: [cols.DATE] })
    : [];

  const calendarColumns = [cols.DATE, cols.DAY_OF_WEEK, cols.WEEK_NUM];
  const hasContent = row => row.some((value, index) =>
    calendarColumns.indexOf(index + 1) < 0
    && value !== '' && value !== null && value !== undefined && String(value).trim() !== '');

  // いまの行を日付で引けるようにする
  const byDate = new Map();
  const leftovers = [];   // 日付を持たない・日付が重なっている行のうち、入力のあるもの
  let currentFrom = '';
  let currentTo = '';
  existing.forEach(row => {
    const date = row[cols.DATE - 1];
    if (!(date instanceof Date) || isNaN(date.getTime())) {
      if (hasContent(row)) leftovers.push('');
      return;
    }
    const key = formatDate(date);
    if (!currentFrom || key < currentFrom) currentFrom = key;
    if (!currentTo || key > currentTo) currentTo = key;
    const held = byDate.get(key);
    if (!held) { byDate.set(key, row); return; }
    // 同じ日付の行が2つある。入力のあるほうを残し、両方にあれば先のほうを残す
    if (!hasContent(held)) byDate.set(key, row);
    else if (hasContent(row)) leftovers.push(key);
  });

  const DAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];
  const newData = [];
  const dateStrs = [];
  const used = {};
  let keptDays = 0;
  let weekNum = 1;
  let newFrom = '';
  let newTo = '';
  const cursor = new Date(start.getTime());
  for (let i = 0; i < CALENDAR_TOTAL_DAYS_; i++) {
    const day = new Date(cursor.getTime());
    if (i > 0 && day.getDay() === 1) weekNum++;
    const key = formatDate(day);
    if (i === 0) newFrom = key;
    newTo = key;

    const source = byDate.get(key);
    const row = source ? source.slice() : new Array(lastCol).fill('');
    while (row.length < lastCol) row.push('');
    if (source) {
      used[key] = true;
      if (hasContent(source)) keptDays++;
    }
    row[cols.DATE - 1] = day;
    row[cols.DAY_OF_WEEK - 1] = DAY_LABELS[day.getDay()];
    row[cols.WEEK_NUM - 1] = weekNum;
    newData.push(row);
    dateStrs.push(key);
    cursor.setDate(cursor.getDate() + 1);
  }
  // 以前の行が 370 行より多ければ、残りは空にする（中身は上で日付ごとに移してある）
  for (let i = newData.length; i < existing.length; i++) newData.push(new Array(lastCol).fill(''));

  // 新しい範囲に入らなかった入力
  const dropped = leftovers.filter(Boolean);
  byDate.forEach((row, key) => { if (!used[key] && hasContent(row)) dropped.push(key); });
  dropped.sort();
  const undatedRows = leftovers.length - leftovers.filter(Boolean).length;

  return {
    sheetName: dbSheet.getName(),
    lastCol: lastCol,
    existingRows: existing.length,
    newData: newData,
    dateStrs: dateStrs,
    summary: {
      sheetName: dbSheet.getName(),
      currentFrom: currentFrom,
      currentTo: currentTo,
      newFrom: newFrom,
      newTo: newTo,
      keptDays: keptDays,
      droppedDays: dropped.length + undatedRows,
      droppedFrom: dropped.length ? dropped[0] : '',
      droppedTo: dropped.length ? dropped[dropped.length - 1] : '',
      undatedRows: undatedRows,
      hasContent: keptDays > 0 || dropped.length > 0 || undatedRows > 0
    }
  };
}

/** 複数のシートぶんの見込みを、画面に返す形にまとめます。 */
function calSummarize_(plans) {
  const sheets = plans.map(plan => plan.summary);
  return {
    sheets: sheets,
    droppedDays: sheets.reduce((sum, sheet) => sum + sheet.droppedDays, 0),
    keptDays: sheets.reduce((sum, sheet) => sum + sheet.keptDays, 0),
    hasContent: sheets.some(sheet => sheet.hasContent)
  };
}

/**
 * [Webアプリ API] カレンダーを作り直すと何が起きるかを、書きこまずに返します。
 * 画面はこれを先生に見せてから generateAnnualCalendar を呼びます。
 * @param {string} startMondayStr 第1週目の月曜日 (YYYY-MM-DD)
 * @param {Object} [options] { allClasses: boolean }
 * @returns {Object} { success, sheets: [{sheetName, currentFrom, currentTo, newFrom, newTo,
 *   keptDays, droppedDays, droppedFrom, droppedTo}], keptDays, droppedDays, hasContent, multiClass }
 */
function previewAnnualCalendarFromWeb(startMondayStr, options) {
  try {
    const start = calParseStart_(startMondayStr);
    const ss = getSs_();
    const plans = calTargetSheets_(ss, !!(options && options.allClasses))
      .map(sheet => calPlanSheet_(sheet, start));
    return Object.assign({ success: true, multiClass: isMultiClassEnabled_() }, calSummarize_(plans));
  } catch (e) {
    logError('previewAnnualCalendarFromWeb', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] データベースシートの「日付」「曜日」「第何週/週番号」列を1年間分作り直します。
 *
 * 入力は日付ごとに引き継ぎます（calPlanSheet_）。新しい範囲に入らない日に入力があるときは、
 * options.allowDrop が無ければ何も書かずに needsConfirm を返します。年度更新のように
 * 前年度の入力がすべて範囲の外になる場合に、黙って消さないためです。
 * 入力のあるシートを書き直す前には、必ず完全バックアップを作ります。
 *
 * @param {string|number} year - 対象年度 (例: 2025)。知らせの文に使うだけで、範囲は起点で決まる
 * @param {string} startMondayStr - 第1週目の月曜日 (YYYY-MM-DD)
 * @param {Object} [options] { allowDrop: boolean, allClasses: boolean }
 * @returns {Object} { success, message, backup?, sheets, keptDays, droppedDays } /
 *   { success: false, needsConfirm: true, error, sheets, droppedDays }
 */
function generateAnnualCalendar(year, startMondayStr, options) {
  // 週案の保存・一括転記と同じロックで並べる。作り直しはシート全体を書き直すので、
  // 途中に保存が入ると、その保存が古い内容で上書きされる。
  const lock = tDataLock_();
  try {
    lock.waitLock(30000);
  } catch (lockErr) {
    return { success: false, error: '他の保存処理が進行中です。少し待ってから再度お試しください。' };
  }
  try {
    const start = calParseStart_(startMondayStr);
    const ss = getSs_();
    const sheets = calTargetSheets_(ss, !!(options && options.allClasses));
    const plans = sheets.map(sheet => calPlanSheet_(sheet, start));
    const summary = calSummarize_(plans);

    if (summary.droppedDays > 0 && !(options && options.allowDrop)) {
      return Object.assign({
        success: false,
        needsConfirm: true,
        error: `入力のある ${summary.droppedDays} 日ぶんが、新しいカレンダーの範囲に入りません。`
          + '内容を確かめてから作り直してください（画面を読みこみ直すと、確認の画面が出ます）。'
      }, summary);
    }

    // 入力のあるシートを書き直すので、直前の状態を丸ごと控える。
    // 控えを作れなかったら進まない（例外になり、下の catch が何も書かずに返す）。
    let backup = null;
    if (summary.hasContent) {
      ensureDataProtectionReady_();
      // 範囲の外になる入力がある（＝前の年度の記録がここにしか残らない）ときは、
      // 世代の整理で片づけられない「保管用の控え」にする。
      backup = p3CreateFullBackup_(summary.droppedDays > 0
        ? 'カレンダーの作り直しの直前（前の年度の記録）'
        : 'カレンダーの作り直しの直前', { pinned: summary.droppedDays > 0 });
    }

    plans.forEach((plan, index) => {
      const sheet = sheets[index];
      sheet.getRange(2, 1, plan.newData.length, plan.lastCol).setValues(plan.newData);
      // 日付の並びが変わったので、覚えている「日付→行番号」を捨てる
      p2ForgetCalendar_(sheet);
      ocSyncPlanDates_(sheet, plan.dateStrs);
    });
    // 範囲の外になった入力は単元の進み具合にも数えられていたので、取り直させる
    invalidateUnitProgressCache_();

    if (summary.hasContent) {
      p3RecordAudit_(
        'CALENDAR_REGENERATE', 'database', plans.map(plan => plan.sheetName).join(' / '),
        'カレンダーを作り直し',
        { ranges: summary.sheets.map(sheet => `${sheet.sheetName}: ${sheet.currentFrom}〜${sheet.currentTo}`).join(' / ') },
        {
          ranges: summary.sheets.map(sheet => `${sheet.sheetName}: ${sheet.newFrom}〜${sheet.newTo}`).join(' / '),
          keptDays: summary.keptDays, droppedDays: summary.droppedDays, backupId: backup ? backup.id : ''
        },
        'calendar_' + Utilities.getUuid()
      );
    }

    let message = `${year}年度のカレンダー（${CALENDAR_TOTAL_DAYS_}日分）を生成しました。`;
    if (summary.keptDays > 0) message += `入力のある ${summary.keptDays} 日ぶんは、同じ日付に引き継ぎました。`;
    if (summary.droppedDays > 0) {
      message += `新しい範囲に入らない ${summary.droppedDays} 日ぶんの入力は週案から外しました。`
        + '直前の状態は「保管用の控え」に残っています（自動では片づけられません）。';
    }
    return Object.assign({ success: true, message: message, backup: backup }, summary);
  } catch (e) {
    logError('generateAnnualCalendar', e);
    return { success: false, error: e.message };
  } finally {
    lock.releaseLock();
  }
}

// ===================================================
// ===== タスク管理（TODO自動抽出） WebApp API (Phase 6)
// ===================================================

/**
 * [Webアプリ API] タスク一覧を取得します
 * @returns {Object} { success: boolean, tasks: Object[] }
 */
function getTasksFromWebApp() {
  try {
    const tasks = getTaskData();
    return { success: true, tasks: tasks };
  } catch (e) {
    logError('getTasksFromWebApp', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] 新しいタスク（複数可）を一括保存します
 * @param {Object[]} tasks 保存するタスクの配列
 * @returns {Object} { success: boolean, message: string, savedTasks: Object[] }
 */
function saveTasksFromWebApp(tasks) {
  try {
    // ID未設定のタスクにIDを事前付与（フロントに返却するため）
    var savedTasks = tasks.map(function(t) {
      return {
        id: t.id || 'tsk_' + Utilities.getUuid().split('-')[0],
        content: t.content || '',
        resource: t.resource || '',
        dueDate: t.dueDate || '',
        source: t.source || '',
        status: ['未着手', '進行中', '完了'].indexOf(t.status) >= 0 ? t.status : '未着手',
        priority: ['高', '中', '低'].indexOf(t.priority) >= 0 ? t.priority : '中',
        memo: t.memo || ''
      };
    });
    var isSuccess = saveTasksBulk(savedTasks);
    if (isSuccess) {
      return { success: true, message: savedTasks.length + '件のタスクを保存しました', savedTasks: savedTasks };
    } else {
      throw new Error('タスクの保存に失敗しました');
    }
  } catch (e) {
    logError('saveTasksFromWebApp', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] タスクのフィールド（内容・準備物・期日・優先度・メモ）を更新します
 * @param {string} taskId
 * @param {Object} updates { content, resource, dueDate, priority, memo }
 * @returns {Object} { success: boolean }
 */
function updateTaskFromWebApp(taskId, updates) {
  try {
    validateParams_({ taskId }, {
      taskId: { type: 'string', required: true, maxLength: 100 }
    });
    var isSuccess = updateTask(taskId, updates);
    if (isSuccess) return { success: true };
    return { success: false, error: '対象のタスクが見つかりませんでした（すでに削除された可能性があります）。' };
  } catch (e) {
    logError('updateTaskFromWebApp', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] タスクのステータス（未着手/進行中/完了）を更新します
 * @param {string} taskId
 * @param {string} newStatus
 * @returns {Object} { success: boolean }
 */
function updateTaskStatusFromWebApp(taskId, newStatus) {
  try {
    validateParams_({ taskId, newStatus }, {
      taskId: { type: 'string', required: true, maxLength: 100 },
      newStatus: { type: 'string', required: true, pattern: /^(未着手|進行中|完了)$/ }
    });
    const isSuccess = updateTaskStatus(taskId, newStatus);
    if (isSuccess) return { success: true };
    return { success: false, error: '対象のタスクが見つかりませんでした（すでに削除された可能性があります）。' };
  } catch (e) {
    logError('updateTaskStatusFromWebApp', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] タスクを削除します
 * @param {string} taskId 
 * @returns {Object} { success: boolean }
 */
function deleteTaskFromWebApp(taskId) {
  // 旧クライアント互換の委譲エンドポイント。完全削除ではなく
  // ごみ箱移動(30日間復元可能)として扱い、意図しない恒久削除を防ぐ。
  return trashTaskFromWebApp(taskId);
}

// ===== タスクリマインダー（毎朝メール通知） =====

const SP_KEY_TASK_REMINDER_ENABLED = 'sp_taskReminderEnabled';
const SP_KEY_TASK_REMINDER_HOUR    = 'sp_taskReminderHour';

/**
 * [Webアプリ API] タスクリマインダーの設定を取得します
 * @returns {Object} { success: boolean, enabled: boolean, hour: number }
 */
function getTaskReminderSettings() {
  try {
    return {
      success: true,
      enabled: tGetProp_(SP_KEY_TASK_REMINDER_ENABLED) === 'true',
      hour: parseInt(tGetProp_(SP_KEY_TASK_REMINDER_HOUR), 10) || 7
    };
  } catch (e) {
    logError('getTaskReminderSettings', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] タスクリマインダーの設定を保存し、トリガーを更新します
 * @param {boolean} enabled 有効/無効
 * @param {number} hour 送信時刻（0〜23時）
 * @returns {Object} { success: boolean, message: string }
 */
function saveTaskReminderSettings(enabled, hour) {
  try {
    const h = parseInt(hour, 10);
    if (isNaN(h) || h < 0 || h > 23) {
      throw new Error('送信時刻は0〜23の整数で指定してください。');
    }
    tSetProp_(SP_KEY_TASK_REMINDER_ENABLED, enabled ? 'true' : 'false');
    tSetProp_(SP_KEY_TASK_REMINDER_HOUR, String(h));

    deleteTriggers_('sendTaskReminderMail');
    if (enabled) {
      // メール送信権限（script.send_mail / userinfo.email）を有効化時に事前確認する。
      // ここで権限が付与されていないと、後日トリガーが「権限不足」で無言失敗するため、
      // 設定操作の中で明示的にチェックして分かりやすいエラーを返す。
      try {
        MailApp.getRemainingDailyQuota();      // 未承認なら例外（script.send_mail）
        Session.getEffectiveUser().getEmail(); // 送信先取得の権限確認（userinfo.email）
      } catch (permErr) {
        logError('saveTaskReminderSettings.permissionCheck', permErr);
        throw new Error('メール送信の権限が不足しています。アプリを開き直して表示される権限リクエストを承認してから、もう一度お試しください。');
      }
      ScriptApp.newTrigger('sendTaskReminderMail').timeBased().everyDays(1).atHour(h).create();
      logInfo(`タスクリマインダーを設定: 毎日${h}時`);
      return { success: true, message: `リマインダーを有効化しました（毎日${h}時ごろに送信）` };
    } else {
      logInfo('タスクリマインダーを解除しました');
      return { success: true, message: 'リマインダーを無効化しました' };
    }
  } catch (e) {
    logError('saveTaskReminderSettings', e);
    return { success: false, error: e.message };
  }
}

/**
 * 自動実行（トリガー）の表示名。`script.scriptapp` で作るトリガーは
 * すべてここに列挙し、利用者が設定画面で中身を確認・削除できるようにする。
 * 「何が自分のアカウントに登録されたのか分からない」状態を作らないための一覧。
 */
const TRIGGER_LABELS_ = {
  sendTaskReminderMail: {
    label: 'タスクのリマインダーメール',
    detail: '毎日1回、未完了のタスクを自分あてにメールで通知します。'
  },
  postScheduleToClassroom: {
    label: 'Classroom への予定の自動投稿',
    detail: '毎日1回、次の登校日の時間割・持ち物と、投稿した日の宿題を、連携中のクラスへ投稿します。'
      + 'AI が書いた文章は含みません。アプリの外で予定が変わっていたときは、先生が確かめるまで待ちます。'
  },
  createUnitMasterFromPdfs: {
    label: '指導計画 PDF の読み取り（バックグラウンド）',
    detail: '取り込み中だけ動き、読み取りが終わると自動で消えます。'
  },
  processNextEventPdf: {
    label: '行事予定 PDF の読み取り（バックグラウンド）',
    detail: '取り込み中だけ動き、読み取りが終わると自動で消えます。'
  },
  cleanupOrphanedTriggers: {
    label: '不要な自動実行の自動整理',
    detail: '毎晩、役目を終えた自動実行が残っていないか点検して片づけます。'
  }
};

/**
 * [Web API] このアカウントに登録されている、本アプリの自動実行（トリガー）を一覧します。
 * `ScriptApp.getProjectTriggers()` は実行中の利用者本人のトリガーだけを返すため、
 * 他の利用者の設定が見えることはありません。
 * @returns {Object} { success: boolean, triggers: Array<Object>, error?: string }
 */
function getMyTriggersForWebApp() {
  try {
    const reminderHour = tGetProp_(SP_KEY_TASK_REMINDER_HOUR);
    const postHour = getSetting(SP_KEY_POST_HOUR);

    const triggers = ScriptApp.getProjectTriggers().map(function (trigger) {
      const handler = trigger.getHandlerFunction();
      const known = TRIGGER_LABELS_[handler] || { label: handler, detail: '' };
      let schedule = '';
      if (handler === 'sendTaskReminderMail' && reminderHour) schedule = `毎日 ${reminderHour} 時ごろ`;
      if (handler === 'postScheduleToClassroom' && postHour) schedule = `毎日 ${postHour} 時ごろ`;
      return {
        id: trigger.getUniqueId(),
        handler: handler,
        label: known.label,
        detail: known.detail,
        schedule: schedule
      };
    });

    return { success: true, triggers: triggers };
  } catch (e) {
    logError('getMyTriggersForWebApp', e);
    return { success: false, error: describeAuthError_(e, '自動実行（トリガー）の確認') };
  }
}

/**
 * [Web API] 指定した自動実行（トリガー）を削除します。
 * 設定に紐づくもの（リマインダー・Classroom 投稿）は、設定側のフラグも合わせて落とし、
 * 「消したのに翌日また作られる」ことがないようにします。
 * @param {string} triggerId 削除するトリガーの一意 ID
 * @returns {Object} { success: boolean, message?: string, error?: string }
 */
function deleteMyTriggerForWebApp(triggerId) {
  try {
    if (!triggerId) throw new Error('削除する自動実行が指定されていません。');

    const target = ScriptApp.getProjectTriggers().filter(function (trigger) {
      return trigger.getUniqueId() === triggerId;
    })[0];
    if (!target) return { success: true, message: 'その自動実行はすでに解除されています。' };

    const handler = target.getHandlerFunction();
    ScriptApp.deleteTrigger(target);

    if (handler === 'sendTaskReminderMail') {
      tSetProp_(SP_KEY_TASK_REMINDER_ENABLED, 'false');
    } else if (handler === 'postScheduleToClassroom') {
      tSetProp_(SP_KEY_POST_HOUR, '');
    }

    const known = TRIGGER_LABELS_[handler];
    logInfo(`自動実行を解除しました: ${handler}`);
    return { success: true, message: `「${known ? known.label : handler}」を解除しました。` };
  } catch (e) {
    logError('deleteMyTriggerForWebApp', e);
    return { success: false, error: describeAuthError_(e, '自動実行（トリガー）の解除') };
  }
}

/**
 * [トリガー実行] 期限切れ・今日・直近1週間の未完了タスクをメールで通知します。
 * 対象タスクが1件もない場合は送信をスキップします。
 * @returns {Object} { success: boolean, sent: boolean, message: string }
 */
function sendTaskReminderMail() {
  try {
    const tasks = getTaskData().filter(t => t.status !== '完了');
    const todayStr = Utilities.formatDate(new Date(), 'JST', 'yyyy-MM-dd');
    const weekLater = new Date();
    weekLater.setDate(weekLater.getDate() + 7);
    const weekLaterStr = Utilities.formatDate(weekLater, 'JST', 'yyyy-MM-dd');

    const overdue  = tasks.filter(t => t.dueDate && t.dueDate < todayStr);
    const today    = tasks.filter(t => t.dueDate === todayStr);
    const upcoming = tasks.filter(t => t.dueDate && t.dueDate > todayStr && t.dueDate <= weekLaterStr);

    if (overdue.length === 0 && today.length === 0 && upcoming.length === 0) {
      return { success: true, sent: false, message: '通知対象のタスクがないため送信をスキップしました' };
    }

    const line = t => {
      let s = `・${t.content}`;
      if (t.priority === '高') s += '【優先度:高】';
      if (t.dueDate) s += `（期日: ${t.dueDate}）`;
      if (t.resource) s += ` 準備物: ${t.resource}`;
      if (t.status === '進行中') s += ' [進行中]';
      return s;
    };
    const section = (title, arr) => arr.length ? `■ ${title}（${arr.length}件）\n${arr.map(line).join('\n')}\n\n` : '';

    let body = `おはようございます。今日のタスク状況をお知らせします。\n\n`;
    body += section('期限切れ', overdue);
    body += section('今日が期日', today);
    body += section('今後1週間', upcoming);
    body += `----\n週案エディタ（School Plan Note） タスクリマインダー\n（設定はWebアプリの「タスク」画面から変更できます）`;

    const subjectParts = [];
    if (overdue.length) subjectParts.push(`期限切れ${overdue.length}件`);
    if (today.length) subjectParts.push(`今日${today.length}件`);
    if (upcoming.length) subjectParts.push(`今週${upcoming.length}件`);
    const subject = `【タスクリマインダー】${subjectParts.join(' / ')}`;

    const email = Session.getEffectiveUser().getEmail();
    if (!email) throw new Error('送信先メールアドレスを取得できませんでした。');
    MailApp.sendEmail(email, subject, body);
    logInfo(`タスクリマインダーを送信しました: ${email}`);
    return { success: true, sent: true, message: email + ' 宛にリマインダーを送信しました' };
  } catch (e) {
    logError('sendTaskReminderMail', e);
    return { success: false, sent: false, error: e.message };
  }
}

/**
 * [Webアプリ API] リマインダーメールを今すぐテスト送信します
 * @returns {Object} { success: boolean, message: string }
 */
function sendTaskReminderTestFromWebApp() {
  try {
    const res = sendTaskReminderMail();
    if (!res.success) throw new Error(res.error || '送信に失敗しました');
    return { success: true, message: res.message };
  } catch (e) {
    logError('sendTaskReminderTestFromWebApp', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== 単元マスタ管理 WebApp API =====
// ===================================================

/**
 * 単元マスタの「総時間数」セルを画面用に整えます。
 *
 * `値 || ''` で済ませられないのは、**0 が意味を持つ**ためです。総時数 0 は
 * 「今年はこの単元を指導しない（終了扱い）」の印で、空欄（未設定）とは別物です
 * （04_AutoFill.gs の isMasterUnitSkipped_）。0 を空にして返すと、単元タブの表で
 * 総時数が空に見え、その行を1文字直して保存しただけで印が消えます。
 */
function umTotalHoursValue_(v) {
  if (v === 0 || v === '0') return 0;
  return v || '';
}

/**
 * 単元マスタの範囲を読む。日付になっているマス（「1-2」「10/15」など）は、シートに見えているとおりの文字で返す。
 * 日付のまま画面へ返すと google.script.run の戻り値が全体で null になり、単元タブが読み込み中のまま止まる。
 */
function umReadRows_(range) {
  const values = range.getValues();
  if (!values.some(row => row.some(v => v instanceof Date))) return values;
  const shown = range.getDisplayValues();
  return values.map((row, r) => row.map((v, c) => (v instanceof Date ? shown[r][c] : v)));
}

/**
 * [Webアプリ API] 単元マスタの全データを取得します
 * @returns {Object} { success, rows: [{subject, unitName, totalHours, hourNum, activity, rowIndex}], subjects: string[] }
 */
function getUnitMasterData() {
  try {
    const ss = getSs_();
    const sheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!sheet) return { success: true, rows: [], subjects: [] };

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { success: true, rows: [], subjects: [] };

    const data = umReadRows_(sheet.getRange(2, 1, lastRow - 1, 5));
    const subjectSet = new Set();
    const rows = [];

    for (let i = 0; i < data.length; i++) {
      const r = data[i];
      const subject = r[MASTER_COL_SUBJECT - 1] || '';
      if (subject) subjectSet.add(subject);
      rows.push({
        rowIndex: i + 2, // シート上の実際の行番号(1-based)
        subject: subject,
        unitName: String(r[MASTER_COL_UNIT_NAME - 1] || ''),
        totalHours: umTotalHoursValue_(r[MASTER_COL_TOTAL_HOURS - 1]),
        hourNum: r[MASTER_COL_HOUR_NUM - 1] || '',
        activity: r[MASTER_COL_ACTIVITY - 1] || ''
      });
    }

    return { success: true, rows: rows, subjects: [...subjectSet] };
  } catch (e) {
    logError('getUnitMasterData', e);
    return { success: false, error: e.message };
  }
}

/**
 * 単元マスタの1行を、照合に使う形にします（教科・単元名・何時間目・学習活動）。
 * 画面が持っている値とシートの値を、同じ規則で比べるためのもの。
 * 総時数は入れない（「◯時間で終了」などで、同じ単元の全行がまとめて書き換わるため）。
 */
function umRowKey_(subject, unitName, hourNum, activity) {
  const text = v => (v === null || v === undefined ? '' : String(v)).trim();
  return [text(subject), text(unitName), text(hourNum), text(activity)].join('\u0001');
}

/**
 * 画面が指した行が、いまもその行かを確かめ、実際の行番号を返します。
 *
 * 単元タブは行番号で行を指す。ところが行番号は、別の行を足したり消したりした
 * 瞬間にずれる。実際に、3時間目と4時間目を続けて消すと、確認の画面には
 * 「4時間目を移動します」と出ているのに、消えるのは5時間目だった
 * （1件目の削除で1行ずつ繰り上がったあとも、画面は古い番号を送ってくるため）。
 * 別のタブ・別の端末で編集していたときも同じことが起きる。
 *
 * そこで、画面に出ていた中身を一緒に受け取り、その行の中身と照らす。
 * 合わなければ同じ中身の行を探し、**ちょうど1つ**ならそれを相手にする。
 * 見つからない・2つ以上あるときは、何も変えずに読み直しを求める。
 *
 * @param {Object} sheet 単元マスタのシート
 * @param {number} rowIndex 画面が持っている行番号（1始まり）
 * @param {?Object} expected 画面に出ていた中身 { subject, unitName, hourNum, activity }。
 *   渡されなければ照合しない（更新前の画面が開いたままの先生のため）
 * @returns {number} 実際の行番号
 * @throws {Error} 行を1つに決められないとき（error.umStale が true）
 */
function umResolveRow_(sheet, rowIndex, expected) {
  if (!expected || typeof expected !== 'object') return rowIndex;
  const want = umRowKey_(expected.subject, expected.unitName, expected.hourNum, expected.activity);
  const keyOf = r => umRowKey_(r[MASTER_COL_SUBJECT - 1], r[MASTER_COL_UNIT_NAME - 1],
    r[MASTER_COL_HOUR_NUM - 1], r[MASTER_COL_ACTIVITY - 1]);

  const lastRow = sheet.getLastRow();
  const rows = lastRow >= 2 ? umReadRows_(sheet.getRange(2, 1, lastRow - 1, 5)) : [];
  if (rowIndex >= 2 && rowIndex <= lastRow && keyOf(rows[rowIndex - 2]) === want) return rowIndex;

  const hits = [];
  rows.forEach((r, i) => { if (keyOf(r) === want) hits.push(i + 2); });
  if (hits.length === 1) return hits[0];

  const error = new Error('単元マスタが、ほかの操作や別の画面で変わっています。一覧を読み直しましたので、もう一度お試しください。');
  error.umStale = true;
  throw error;
}

/** 単元マスタの行操作の失敗を、画面に返す形にします（一覧が古いときは stale を立てる）。 */
function umFailure_(name, e) {
  logError(name, e);
  if (e && e.umStale) return { success: false, stale: true, error: e.message };
  // ロックを取れなかったときの GAS の文は英語（Lock timeout: another process was holding…）。
  // 先生には何が起きたのか分からないので、言い直す。
  const message = /lock timeout/i.test(String(e && e.message))
    ? '前の操作がまだ終わっていません。少し待ってから、もう一度お試しください。'
    : (e && e.message) || String(e);
  return { success: false, error: message };
}

/**
 * [Webアプリ API] 単元マスタの指定行を更新します
 * @param {number} rowIndex シート上の行番号 (1-based)
 * @param {Object} data {subject, unitName, totalHours, hourNum, activity}
 * @param {Object} [expected] 画面に出ていた（書き換える前の）中身。行がずれていないかの照合に使う
 * @returns {Object} { success: boolean, rowIndex?: number, stale?: boolean }
 */
function updateUnitMasterRow(rowIndex, data, expected) {
  try {
    validateParams_({ rowIndex }, {
      rowIndex: { type: 'number', required: true, min: 2 }
    });
    const ss = getSs_();
    const sheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!sheet) throw new Error('単元マスタシートが見つかりません');

    // 照合と書き込みのあいだに、同じ先生の別の操作が割りこまないようにする
    return ocWithUnitMaster_(10000, () => {
      const target = umResolveRow_(sheet, rowIndex, expected);
      sheet.getRange(target, 1, 1, 5).setValues([[
        data.subject || '',
        data.unitName || '',
        umTotalHoursValue_(data.totalHours),
        data.hourNum || '',
        data.activity || ''
      ]]);
      invalidateUnitProgressCache_();
      return { success: true, rowIndex: target };
    });
  } catch (e) {
    return umFailure_('updateUnitMasterRow', e);
  }
}

/**
 * [Webアプリ API] 単元マスタの指定位置に新しい行を挿入します
 * @param {number} afterRowIndex この行の後に挿入 (1-based)。0の場合はヘッダー直後(2行目)に挿入
 * @param {Object} data {subject, unitName, totalHours, hourNum, activity}
 * @param {Object} [expectedAfter] 画面に出ていた「この行」の中身。行がずれていないかの照合に使う
 * @returns {Object} { success: boolean, newRowIndex: number, stale?: boolean }
 */
function insertUnitMasterRow(afterRowIndex, data, expectedAfter) {
  try {
    const ss = getSs_();
    const sheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!sheet) throw new Error('単元マスタシートが見つかりません');

    return ocWithUnitMaster_(10000, () => {
      const anchor = afterRowIndex >= 2 ? umResolveRow_(sheet, afterRowIndex, expectedAfter) : afterRowIndex;
      const insertAt = anchor > 0 ? anchor + 1 : 2;
      sheet.insertRowBefore(insertAt);
      sheet.getRange(insertAt, 1, 1, 5).setValues([[
        data.subject || '',
        data.unitName || '',
        umTotalHoursValue_(data.totalHours),
        data.hourNum || '',
        data.activity || ''
      ]]);
      invalidateUnitProgressCache_();
      return { success: true, newRowIndex: insertAt };
    });
  } catch (e) {
    return umFailure_('insertUnitMasterRow', e);
  }
}

/**
 * [Webアプリ API] 単元マスタの指定行を削除します
 * @param {number} rowIndex シート上の行番号 (1-based)
 * @param {Object} [expected] 画面に出ていた中身。行がずれていないかの照合に使う
 * @returns {Object} { success: boolean }
 */
function deleteUnitMasterRow(rowIndex, expected) {
  // 旧クライアント互換の委譲エンドポイント。行をいきなり消さず、
  // ごみ箱移動(30日間復元可能)として扱う（タスク・学級通信と同じ扱い）。
  return trashUnitMasterRowFromWeb(rowIndex, expected);
}

/**
 * [Webアプリ API] 単元マスタの複数行を一括更新します
 * @param {Object[]} updates [{rowIndex, data: {subject, unitName, totalHours, hourNum, activity}}]
 * @returns {Object} { success: boolean, count: number }
 */
function batchUpdateUnitMaster(updates) {
  try {
    validateParams_({ updates }, { updates: { required: true, isArray: true } });
    const ss = getSs_();
    const sheet = ss.getSheetByName(SHEET_NAME_UNIT_MASTER);
    if (!sheet) throw new Error('単元マスタシートが見つかりません');

    if (updates.length === 0) return { success: true, count: 0 };

    return ocWithUnitMaster_(10000, () => {
      // パフォーマンス: シート全体を一括読み込み→メモリ上で更新→一括書き込み
      const lastRow = sheet.getLastRow();
      if (lastRow < 2) return { success: true, count: 0 };
      const allData = sheet.getRange(1, 1, lastRow, 5).getValues();

      let count = 0;
      for (const u of updates) {
        if (u.rowIndex >= 2 && u.rowIndex <= lastRow) {
          const rowIdx = u.rowIndex - 1;
          allData[rowIdx] = [
            u.data.subject || '',
            u.data.unitName || '',
            umTotalHoursValue_(u.data.totalHours),
            u.data.hourNum || '',
            u.data.activity || ''
          ];
          count++;
        }
      }

      if (count > 0) {
        sheet.getRange(1, 1, lastRow, 5).setValues(allData);
        invalidateUnitProgressCache_();
      }

      return { success: true, count: count };
    });
  } catch (e) {
    logError('batchUpdateUnitMaster', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== 週案 全文検索 API =====
// ===================================================

/**
 * [Webアプリ API] データベースシート全体（全週）をキーワード検索します。
 * 行事・朝学習・各校時（教科/単元/学習内容）・宿題・持ち物・振り返りなどの
 * テキスト列を対象に部分一致（大文字小文字・全角半角スペースは区別しない）で検索し、
 * 該当したセルの日付・項目名・内容の抜粋を日付順に返します。
 * @param {string} keyword 検索キーワード
 * @returns {Object} { success, keyword, total, limited, results: [{date, dayLabel, weekNum, field, snippet}] }
 */
function searchWeeklyPlans(keyword) {
  try {
    validateParams_({ keyword }, {
      keyword: { type: 'string', required: true, maxLength: 100 }
    });
    const query = String(keyword).trim().toLowerCase();
    if (!query) throw new Error('検索キーワードを入力してください。');

    const ss = getSs_();
    const dbSheet = getDbSheet_(ss);
    if (!dbSheet) throw new Error('データベースシートが見つかりません');

    const dbCols = getDbColumns();
    const dbData = dbSheet.getDataRange().getValues();

    // 検索対象の列（存在する列のみ）。ラベルは結果表示用。
    const searchFields = [
      { key: 'EVENT', label: '行事' },
      { key: 'PRECLASS', label: '登校前' },
      { key: 'MORNING', label: '朝学習' }
    ];
    for (let n = 1; n <= 6; n++) {
      searchFields.push({ key: 'PERIOD' + n, label: n + '校時（教科）' });
      searchFields.push({ key: 'UNIT' + n, label: n + '校時（単元）' });
      searchFields.push({ key: 'CONTENT' + n, label: n + '校時（内容）' });
    }
    searchFields.push(
      { key: 'RECESS1', label: '中休み' },
      { key: 'RECESS2', label: '昼休み' },
      { key: 'AFTERSCHOOL', label: '放課後' },
      { key: 'HOMEWORK', label: '宿題' },
      { key: 'ITEMS', label: '持ち物' },
      { key: 'REFLECTION', label: '振り返り' }
    );
    const activeFields = searchFields.filter(f => dbCols[f.key]);

    const DAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];
    const MAX_RESULTS = 100;
    const results = [];
    let total = 0;

    for (let i = 1; i < dbData.length; i++) {
      const row = dbData[i];
      const date = row[dbCols.DATE - 1];
      if (!(date instanceof Date)) continue;

      for (const field of activeFields) {
        const raw = row[dbCols[field.key] - 1];
        if (raw === null || raw === undefined || raw === '') continue;
        const text = String(raw);
        const idx = text.toLowerCase().indexOf(query);
        if (idx === -1) continue;

        total++;
        if (results.length < MAX_RESULTS) {
          // ヒット位置の前後を含む抜粋（前20文字・後40文字程度）を作る
          const start = Math.max(0, idx - 20);
          const end = Math.min(text.length, idx + query.length + 40);
          let snippet = text.substring(start, end).replace(/\n/g, ' ');
          if (start > 0) snippet = '…' + snippet;
          if (end < text.length) snippet += '…';

          results.push({
            date: formatDate(date),
            dayLabel: DAY_LABELS[date.getDay()],
            weekNum: dbCols.WEEK_NUM ? (row[dbCols.WEEK_NUM - 1] || '') : '',
            field: field.label,
            snippet: snippet
          });
        }
      }
    }

    // 日付順（昇順）に整列
    results.sort((a, b) => a.date < b.date ? -1 : (a.date > b.date ? 1 : 0));

    return { success: true, keyword: keyword, total: total, limited: total > MAX_RESULTS, results: results };
  } catch (e) {
    logError('searchWeeklyPlans', e);
    return { success: false, error: e.message };
  }
}

// ===================================================
// ===== 時数シミュレーション（年度末着地予測） API =====
// ===================================================

/**
 * [Webアプリ API] 年度末の時数の過不足を予測します。
 * 「今日までに実施済みの時数」と「明日以降に入力済みの予定時数」を教科別に集計し、
 * 現在の年間予定をすべて実施した場合の年度末見込みと標準時数との差を返します。
 * @param {number} academicYear 対象年度（例: 2025 なら 2025年4月〜2026年3月）
 * @returns {Object} { success, academicYear, asOf, remainingWeeks, rows }
 */
function getHoursSimulation(academicYear) {
  try {
    validateParams_({ academicYear }, {
      academicYear: { type: 'number', required: true, min: 2000, max: 2100 }
    });
    const ss = getSs_();
    const dbSheet = getDbSheet_(ss);
    if (!dbSheet) throw new Error('データベースシートが見つかりません');

    const dbCols = getDbColumns();
    const dbData = dbSheet.getDataRange().getValues();

    // 標準時数（%と過不足の基準）
    const stdResult = getStandardHours();
    const standardHours = (stdResult.success && stdResult.data) ? stdResult.data : [];
    if (standardHours.length === 0) {
      return { success: false, error: '標準時数が設定されていません。設定タブの「教科別 年間標準時数」を確認してください。' };
    }

    // モジュール学習設定（他の時数集計APIと同じルールで朝学習の1/3時間を加算）
    const moduleEnabled = tGetProp_('moduleEnabled') === 'true';
    const moduleSubjects = moduleEnabled ? getModuleCountableSubjects_(standardHours) : null;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const doneCount = {};     // 今日までの実施済み時数
    const plannedCount = {};  // 明日以降に入力されている予定時数
    const futureWeekSet = {}; // 予定が入っている今後の週（月曜日文字列）の集合

    const periodCols = [dbCols.PERIOD1, dbCols.PERIOD2, dbCols.PERIOD3, dbCols.PERIOD4, dbCols.PERIOD5, dbCols.PERIOD6].filter(c => c);

    for (let i = 1; i < dbData.length; i++) {
      const row = dbData[i];
      const date = row[dbCols.DATE - 1];
      if (!(date instanceof Date)) continue;

      const month = date.getMonth() + 1;
      let rowAcademicYear = date.getFullYear();
      if (month <= 3) rowAcademicYear -= 1;
      if (rowAcademicYear !== academicYear) continue;

      const d = new Date(date);
      d.setHours(0, 0, 0, 0);
      const isDone = d <= today;
      const target = isDone ? doneCount : plannedCount;
      let rowHasLesson = false;

      for (const col of periodCols) {
        const parsed = parseSubjectHours_(row[col - 1]);
        for (const { subject, fraction } of parsed) {
          target[subject] = (target[subject] || 0) + fraction;
          rowHasLesson = true;
        }
      }

      // モジュール学習: 朝学習に教科名（標準時数の教科＋行事のみ）が入っていれば 1/3 時間を加算
      if (moduleEnabled && dbCols.MORNING) {
        const morningSubject = getModuleSubjectFromMorningCell_(row[dbCols.MORNING - 1], moduleSubjects);
        if (morningSubject) {
          target[morningSubject] = (target[morningSubject] || 0) + 1 / 3;
          rowHasLesson = true;
        }
      }

      if (!isDone && rowHasLesson) {
        futureWeekSet[formatDate(getMondayOfWeek(d))] = true;
      }
    }

    // 表示用の教科名集約: 学活→特活、図書・書写→国語 等（他の集計APIと同一ルール）
    aggregateSubjectCounts_(doneCount);
    aggregateSubjectCounts_(plannedCount);

    const remainingWeeks = Object.keys(futureWeekSet).length;

    const rows = standardHours.map(sh => {
      const key = normalizeSubjectName_(sh.subject);
      const std = sh.hours || 0;
      const done = Math.round((doneCount[key] || 0) * 10) / 10;
      const planned = Math.round((plannedCount[key] || 0) * 10) / 10;
      const projected = Math.round((done + planned) * 10) / 10;
      const diff = Math.round((projected - std) * 10) / 10;
      // 残り必要ペース: 標準時数に到達するために今後1週あたり必要な時数
      const neededPerWeek = (remainingWeeks > 0 && std > done)
        ? Math.round((std - done) / remainingWeeks * 10) / 10
        : 0;
      return {
        subject: sh.subject,
        standard: std,
        done: done,
        planned: planned,
        projected: projected,
        diff: diff,
        neededPerWeek: neededPerWeek
      };
    });

    return {
      success: true,
      academicYear: academicYear,
      asOf: formatDate(today),
      remainingWeeks: remainingWeeks,
      rows: rows
    };
  } catch (e) {
    logError('getHoursSimulation', e);
    return { success: false, error: e.message };
  }
}
