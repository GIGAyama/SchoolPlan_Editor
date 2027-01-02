import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 裏で保存しているあいだに、週案を読む・書きかえる処理を、先に頼まないことの検査。
//
// 「保存する」を押すと、サーバーの答えを待たずに次へ進める。そのあいだに週案を読む処理を頼むと、
// 書く前の内容が返ってきて、お便り・時数・投稿に、書いたばかりの文字が入らない。書きかえる処理を頼むと、
// あとから入る保存とぶつかる。だから画面は、週案にさわるサーバーの関数を、runAfterSave_()（書いた内容を
// 送ってから頼む）か saveAllFirst_()（書いたものをすべて保存してから始める）を通して呼ぶ。
// 週案から数えたものの入れ物（p2Store_）は、fromPlan をつけて作れば、入れ物のほうが待つ。

/** 待たずに頼んでよい所（画面の関数 → サーバーの関数）。わけのないものを足さないこと。 */
const DIRECT = {
  ' → getAppBootstrapV2': '起動のとき。まだ何も書いていない（App.html の頭で頼む）',
  'p2ReceiveBootstrap_ → getAppBootstrapV2': '起動のとき',
  'p2LoadDeferredBootstrap → getDeferredBootstrapV2': '起動のすぐあと。週案の中身は入っていない',
  'checkAutoReflection → getTodayReflectionStatus': '起動のとき',
  'maybeOfferSetupWizard → getSetupStatus': '導入の案内。設定が済んでいるかだけを見る',
  'openSetupWizard → getSetupStatus': '導入の案内。設定が済んでいるかだけを見る',
  'loadVacationDates → getDefaultExclusionDates': '休業日の一覧。週案に書いた文字は使わない',
  'doLoadWeeklyPlan → getWeeklyPlanDataV2': '保存を待っている週の答えは、p2CacheWeek がはじく',
  'jumpToWeek → getWeekByNumberV2': '保存を待っている週の答えは、p2CacheWeek がはじく',
  'p2PrepareWeeks_ → getWeeklyPlansV2': '保存を待っている週の答えは、p2CacheWeek がはじく',
  'loadMultiClassState → getMultiClassSettings': '学級の一覧だけ',
  'requestClassChange_ → getMultiClassSettings': '学級の一覧だけ',
  'p2FollowClass_ → getMultiClassSettings': '学級の一覧だけ',
  'switchMultiClass → switchActiveClassFromWeb': '保存は、書いた学級の名前をつけて送る',
  'showReauthorizeChoice → linkMyDatabase': 'はじめてデータベースを決めるとき。まだ週案が無い',
  'onboardingCreate → createMyDatabase': 'はじめてデータベースを決めるとき。まだ週案が無い',
  'onboardingLink → linkMyDatabase': 'はじめてデータベースを決めるとき。まだ週案が無い',
  'sendNextWeek_ → saveWeeklyPlanDataProtected': '保存そのもの'
};

/** 書いたものがすべて入ってからでないと、始めてはいけないもの（まとめて書きかえる・投稿する・シートごと替える）。 */
const NEEDS_ALL_SAVED = ['calculateAutoFillForWebApp', 'batchAutoFillFromWeek', 'shiftSubjectLessons', 'applyTimetableToWeek', 'processBulkTransferWithExclusion',
  'generateAnnualCalendar', 'applyExtractedEventsFromWeb', 'restoreWeekSnapshotFromWeb', 'clearDatabaseDataProtectedFromWeb',
  'deleteClassProtectedFromWeb', 'setMultiClassEnabledFromWeb', 'linkMyDatabase', 'createMyDatabase', 'unlinkMyDatabase',
  'postScheduleToClassroomFromWeb', 'postHeldScheduleFromWeb', 'closeUnitsAtTaughtHours', 'reopenClosedUnits',
  'applyUnitRecomposition', 'applyUnitTotalHours', 'repairUnitMasterConsistency', 'prepareNextWeekFromWeb'];

/** 週案のシートを名前で開かないので、たどっては見つからないもの（シートごと替える・写しをとる）。 */
const ON_ALL_SHEETS = ['createFullBackupFromWeb', 'runDailyMaintenanceFromWeb', 'restoreTrashItemFromWeb', 'getMultiClassSettings',
  'deleteClassProtectedFromWeb', 'setMultiClassEnabledFromWeb', 'linkMyDatabase', 'createMyDatabase', 'unlinkMyDatabase'];

/** 週案のシートを開く関数（resolveDbSheet_）へ、たどりつくサーバーの関数の名前。 */
function serverFunctionsOnPlan() {
  const calls = new Map();
  for (const file of fs.readdirSync('.').filter(name => name.endsWith('.gs'))) {
    const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const [body, name] of code.matchAll(/^function (\w+)\([\s\S]*?^}/gm)) {
      calls.set(name, [...body.matchAll(/\b(\w+)\s*\(/g)].map(match => match[1]));
    }
  }
  const found = new Set(['resolveDbSheet_']);
  for (let before = 0; before !== found.size;) {
    before = found.size;
    calls.forEach((names, name) => { if (names.some(called => found.has(called))) found.add(name); });
  }
  return found;
}

/**
 * 画面が、その名前の関数を呼んでいる所。caller は囲んでいる関数、code はその関数の、呼ぶところまでの文字、
 * next はそのすぐあと。waits は、書いた内容を送るのを待つ入れ物（p2Store_ の fromPlan）の中か。
 */
function clientCalls(names) {
  const sites = [];
  for (const file of fs.readdirSync('.').filter(name => /^App.*\.html$/.test(name))) {
    const code = fs.readFileSync(file, 'utf8').replace(/^\s*(\/\/|\/?\*).*$/gm, '');
    const starts = [...code.matchAll(/^    (?:async )?function (\w+)|^        window\.(\w+) = |^    NW\.(\w+) = |^    var (\w+) = p2Store_\(/gm)];
    for (const match of code.matchAll(/(?<!function )\b(\w+)\(|'(\w+)'/g)) {
      const name = match[1] || match[2];
      if (!names.has(name)) continue;
      const start = starts.filter(item => item.index < match.index).at(-1) || ['', '', '', '', ''];
      const caller = start[1] || start[2] || start[3] || start[4] || '';
      const waits = !!start[4] && /^    \}.*/m.exec(code.slice(start.index))[0] === '    }, { fromPlan: true });';
      sites.push({ file, name, caller, waits, code: code.slice(start.index || 0, match.index), next: code.slice(match.index, match.index + 80) });
    }
  }
  return sites;
}
const place = site => `${site.file} の ${site.caller || '関数の外'} が、${site.name}`;

test('週案にさわるサーバーの関数は、書いたものの保存が済んでから頼む', () => {
  const sites = clientCalls(new Set([...serverFunctionsOnPlan(), ...ON_ALL_SHEETS]));
  assert.ok(sites.length > 60, `足場の確かめ：${sites.length} か所しか見つかりません`);

  const direct = new Set();
  for (const site of sites) {
    // いちばん近い「頼みはじめ」。関数の名前を渡して頼む道具は、下の検査で runAfterSave_ を使っていることを見る
    const way = site.code.match(/google\.script\.run|runAfterSave_\(\)|p3CallServer\(|_callServerAsync\(|_runToolAction\(|pdfRunServer_\(|ocSend_\(/g) || [];
    if (way.length > 0 && way.at(-1) !== 'google.script.run') continue;
    if (site.waits || /saveAllFirst_\(/.test(site.code)) continue;
    const key = `${site.caller} → ${site.name}`;
    assert.ok(DIRECT[key], `${place(site)} を、保存を待たずに頼んでいます。`);
    direct.add(key);
  }
  assert.deepEqual(Object.keys(DIRECT).filter(key => !direct.has(key)), [], '待たずに頼んでいる所がもう無いのに、DIRECT に残っています');
});

test('関数の名前を渡して頼む道具は、どれも保存が済んでから頼む', () => {
  for (const [file, name] of [
    ['App_Js_15_DataProtection_Core.html', 'p3CallServer'], ['App_Js_13_SystemTools.html', '_callServerAsync'],
    ['App_Js_07_PdfImport.html', 'pdfRunServer_'], ['App_Js_19_OutsideChanges.html', 'ocSend_']
  ]) {
    const body = new RegExp(`^    function ${name}\\([\\s\\S]*?^    }`, 'm').exec(fs.readFileSync(file, 'utf8'))[0];
    assert.match(body, /runAfterSave_\(\)/, name);
    assert.doesNotMatch(body, /google\.script\.run/, name);
  }
});

test('出ている週を画面から消す処理は、保存を待つあいだに打った文字も、先に入れる', () => {
  const closing = /\b(holdWeek_|requestClassChange_|afterClassContextChanged|reloadApp)\(/;
  let found = 0;
  for (const file of fs.readdirSync('.').filter(name => /^App.*\.html$/.test(name))) {
    const code = fs.readFileSync(file, 'utf8');
    for (const [body] of code.matchAll(/^    (?:async )?function \w+\([\s\S]*?^    }|^        window\.\w+ = [\s\S]*?^        };/gm)) {
      const lastSave = [...body.matchAll(/saveAllFirst_\('[^)]*\)/g)].at(-1);
      if (!lastSave || !closing.test(body.slice(lastSave.index))) continue;
      assert.match(lastSave[0], /closesWeek: /, `${file} の ${body.split('\n')[0].trim()}`);
      found++;
    }
  }
  assert.equal(found, 8, '足場の確かめ：週や学級を入れかえる処理の数');
});

test('まとめて書きかえる・投稿する・シートごと替える処理は、書いたものがすべて入ってから始める', () => {
  const savesFirst = site => /(save|send)AllFirst_\(/.test(site.code) || /saveFirst: '/.test(site.next) || !!DIRECT[`${site.caller} → ${site.name}`];
  for (const name of NEEDS_ALL_SAVED) {
    const sites = clientCalls(new Set([name]));
    assert.ok(sites.length > 0, `${name} を呼ぶ所が見つかりません`);
    for (const site of sites) {
      if (savesFirst(site)) continue;
      const callers = clientCalls(new Set([site.caller])); // 頼む所だけを分けた関数なら、それを呼ぶ所で済ませている
      assert.ok(callers.length > 0 && callers.every(savesFirst), `${place(site)} を、保存できていない週案があっても始めます。`);
    }
  }
});
