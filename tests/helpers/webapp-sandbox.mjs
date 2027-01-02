import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Webアプリのクライアントコードを、実物のまま Node 上で動かすための足場。
// DOM と google.script.run と setTimeout だけを差し替え、
// 週データの読み書き・履歴・保存のロジックはソースそのものを実行する。

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

/** include ファイルの <script> ブロックを連結して取り出す。 */
export function scriptBody(file) {
  const blocks = [...read(file).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(blocks.length > 0, `${file}: <script> block not found`);
  return blocks.join('\n');
}

/** App.html が読み込む、画面のコードのファイル（読み込む順）。 */
const pageScripts = () => [...read('App.html').matchAll(/include\('(App_Js_\w+)'\)/g)].map(m => m[1] + '.html');

/** setTimeout を手で進められる時計に差し替える(GASの往復待ちを再現するため)。 */
export function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  /** until までに期限の来るタイマーを、早いほうから1つ実行する。無ければ false。 */
  const runNext = until => {
    let next = null;
    for (const [id, t] of timers) {
      if (t.at > until) continue;
      if (!next || t.at < next.t.at || (t.at === next.t.at && id < next.id)) next = { id, t };
    }
    if (!next) return false;
    timers.delete(next.id);
    now = Math.max(now, next.t.at);
    next.t.fn();
    return true;
  };
  return {
    setTimeout(fn, delay) {
      const id = ++seq;
      timers.set(id, { at: now + (delay || 0), fn });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    /** 時間を進めて、期限の来たタイマーを実行する。省略時は、答えを待つ時間切れ（1分）が来ない長さだけ進める。 */
    advance(ms = 30 * 1000) {
      const until = now + ms;
      while (runNext(until));
      now = until;
    },
    /** advance と同じ。ただし本物のブラウザのように、タイマーとタイマーのあいだに、Promise の続きを進める。 */
    async flow(ms = 0) {
      const until = now + ms;
      do await new Promise(resolve => setImmediate(resolve)); while (runNext(until));
      now = until;
    },
    get pending() { return timers.size; },
    /** いまの時刻（ms）。Date.now() を差し替えて、経過時間を見るコードを動かすのに使う。 */
    get now() { return now; }
  };
}

export const clone = v => JSON.parse(JSON.stringify(v));

/** 週データを1つ作る。全曜日・全校時に内容が入った状態から始める。 */
export function makeDays(opts = {}) {
  const tag = opts.tag || '';
  const month = opts.month || 8;
  const firstDay = opts.firstDay || 17;
  return Array.from({ length: 7 }, (_, d) => ({
    date: `2026/${month < 10 ? '0' + month : month}/${firstDay + d}`,
    dayLabel: '月火水木金土日'[d],
    found: true,
    event: '', preclass: '', morning: '', recess1: '', recess2: '',
    afterschool: '', homework: '', items: '',
    // 教科名は「単一教科名」でなければ保存時の検証に弾かれるため数字を入れない
    periods: Array.from({ length: 6 }, (_, p) => ({
      subject: `${tag}教科${'月火水木金土日'[d]}${'一二三四五六'[p]}`,
      unit: `${tag}単元${d}${p}`, content: ''
    }))
  }));
}

/**
 * クライアントを起動したサンドボックスを返します。
 * @param {Object} [options] options.protectedOverrides=true で App_Js_15 の保護版を有効にする。
 *   options.extraFiles に include ファイル名を足すと、既定の読み込みのあとに続けて読む。
 *   options.gridInputs=true で document.querySelector が同じセレクタに同じ要素を返す
 *   （編集モードのグリッドの入力欄に書き込んだ結果を読み取るために使う）。
 *   options.serverMethods に google.script.run のメソッド名を足すと、その呼び出しも
 *   inflight に積む（既定の一覧に無いものは呼ぶと TypeError になる）。
 *   options.document に tiny-dom.mjs の document を渡すと、画面の部品も本当に組み立てる。
 *   options.wholePage=true で、App.html が読み込む順に全部のファイルを読む。1つ読むたびに、
 *   期限の来たタイマーを動かす（ブラウザは、読み込みの途中でもタイマーを動かす）。
 */
export function bootClient(options = {}) {
  const clock = makeClock();
  const toasts = [];
  const renders = [];
  const inflight = [];
  const windowListeners = new Map(); // window.addEventListener で頼まれたもの
  const documentListeners = new Map(); // document.addEventListener で頼まれたもの（options.document が無いとき）
  const listenTo = listeners => (type, fn) => { listeners.set(type, [...(listeners.get(type) || []), fn]); };

  const noop = () => {};
  const elementStub = {
    style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop, removeAttribute: noop, appendChild: noop, remove: noop,
    addEventListener: noop, focus: noop, blur: noop, contains: () => false,
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    value: '', dataset: {}, innerHTML: '', textContent: ''
  };

  // options.gridInputs=true で、同じセレクタに毎回同じ要素を返す。
  // 編集モードのグリッドは「本当の値」が入力欄の中にあるので、
  // 書き込んだ結果を読み取るにはセレクタごとに実体が要る。
  const inputs = new Map();
  const queryOne = (selector) => {
    if (!options.gridInputs) return Object.create(elementStub);
    if (!inputs.has(selector)) {
      const el = Object.create(elementStub);
      el.value = '';
      el.style = {};
      inputs.set(selector, el);
    }
    return inputs.get(selector);
  };

  const sandbox = {
    console,
    JSON, Math, Date, Promise, Array, Object, String, Number, Boolean, RegExp, Error, Set, Map,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    requestAnimationFrame: noop, removeEventListener: noop,
    addEventListener: listenTo(windowListeners),
    navigator: {},
    localStorage: { getItem: () => null, setItem: noop },
    Swal: {
      fire: () => Promise.resolve({}), close: noop, getHtmlContainer: () => elementStub, getPopup: () => elementStub, isVisible: () => false,
      // App_Js_09_Utils がトースト用に Swal.mixin() を呼ぶ
      mixin: () => ({ fire: () => Promise.resolve({}) })
    },
    document: options.document || {
      addEventListener: listenTo(documentListeners), body: elementStub, documentElement: elementStub, activeElement: null,
      getElementById: () => Object.create(elementStub),
      querySelector: (selector) => queryOne(selector),
      querySelectorAll: () => [],
      createElement: () => Object.create(elementStub)
    },
    google: {
      script: {
        run: (function makeRunner(handlers) {
          const api = {
            withSuccessHandler(fn) { return makeRunner({ ...handlers, ok: fn }); },
            withFailureHandler(fn) { return makeRunner({ ...handlers, fail: fn }); }
          };
          const methods = ['saveWeeklyPlanDataV2', 'saveWeeklyPlanDataProtected',
            'getWeeklyPlanDataV2', 'getWeeklyPlansV2', 'switchActiveClassFromWeb',
            'getMultiClassSettings', 'getHoursSummaries', 'getHoursViewFromWeb',
            'getUnitMasterForSuggest', 'getUnitProgressIndexFromWeb', 'getUnitActivitiesFromMaster', 'getUnitMasterData',
            'createMyDatabase', 'getTenantStatus',
            'updateTaskStatusFromWebApp', ...(options.serverMethods || [])];
          methods.forEach(name => {
            api[name] = (...args) => { inflight.push({ name, args, handlers }); };
          });
          return api;
        })({})
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const context = vm.createContext(sandbox);
  // 09_Utils は formatDateLocal など、01_Core が呼ぶ土台の関数を持つ。
  // 週移動（navigateWeek）が formatDateLocal を使うので、先に読み込む。
  const files = options.wholePage ? pageScripts() : ['App_Js_09_Utils.html', 'App_Js_01_Core.html', 'App_Js_02_Plan.html',
    'App_Js_11_Task.html', 'App_Js_14_MultiClass.html', 'App_Js_19_OutsideChanges.html',
    'App_Js_20_Background.html', 'App_Js_21_Saving.html'];
  // 本番では App_Js_15 の保護版が最終実装になる。
  if (options.protectedOverrides) files.push('App_Js_15_DataProtection_Overrides.html');
  for (const extra of (options.extraFiles || [])) if (!files.includes(extra)) files.push(extra);
  for (const file of files) {
    vm.runInContext(scriptBody(file), context, { filename: file });
    if (options.wholePage) clock.advance(0);
  }
  if (options.protectedOverrides) {
    vm.runInContext('p3InjectProtectionCard = p3LoadProtectionStatus = p3RunMaintenance_ = function () {};', context);
    vm.runInContext('p3InstallProtectedOverrides();', context);
  }

  sandbox.__toasts = toasts;
  sandbox.__renders = renders;
  // DOM を触る部分だけ差し替える。保存・履歴・取り込みのロジックは実物のまま動かす。
  vm.runInContext(`
    showToast = function (type, msg) { __toasts.push([type, msg]); };
    renderWeekGrid = function (days) { __renders.push(JSON.parse(JSON.stringify(days))); };
    rerenderGridPreservingFocus = function () { renderWeekGrid(STATE.weekData.days); };
    // 入力欄との照らし合わせそのものを確かめるテストのために、本物も名前を変えて残す
    // （使うときは gridInputs: true を渡す）。
    realCollectCurrentEditData = collectCurrentEditData;
    // 実物は入力欄の値からその都度組み立て直す（days とは別の配列になる）。
    // 同じ配列を返してしまうと gridDiffersFromSaved が常に「差なし」になり、
    // 保存の往復中に増えた変更を拾い直す仕組みが検査できない。
    collectCurrentEditData = function () {
        return STATE.weekData ? JSON.parse(JSON.stringify(STATE.weekData.days)) : null;
    };
    // 見出しそのものを確かめるテストのために、本物も名前を変えて残す
    realUpdateWeekHeader = updateWeekHeader;
    updateWeekHeader = function () {};
    renderWeeklyTaskPanel = function () {};
    updateEditUI = function () { syncEditBaseline(); };
    loadHoursSummary = function () {};
    renderClassSwitcher = function () {};
    refreshReflectionBadge = function () {};
    loadAnnualHoursView = function () {};
    loadStandardHours = function () {};
    loadSystemSettings = function () {};
    loadWeeklyPrep = hasUnsavedWeeklyPrep = function () {};
    goToToday = function () {};
  `, context);

  const run = code => vm.runInContext(code, context);
  const STATE = run('STATE');

  /** options.gridInputs=true のとき、そのセレクタが指す入力欄の実体。 */
  const gridInput = (selector) => queryOne(selector);

  return { STATE, clock, inflight, toasts, renders, run, context, gridInput, windowListeners, documentListeners };
}

/** 表示中の週を1つ設定します（サーバから読み込んだ直後の状態）。 */
export function setWeek(harness, mondayStr, days, revision) {
  harness.run(`p2ApplyWeekData(${JSON.stringify({
    success: true, mondayDateStr: mondayStr, days, revision: revision || 'r1', weekNum: 1
  })})`);
  harness.STATE.mondayStr = mondayStr;
}
