// 画面の部品（帯・ダイアログ・表のセル）を、ブラウザなしで動かすための小さな DOM。
//
// 支えるのは検査で使う分だけ: 木の組み立て、innerHTML、DOMParser、タグ・クラス・id・属性での検索、
// クリック（親へ伝わる）、フォーカス。見た目（大きさ・重なり）は見られないので、
// そちらは実ブラウザで測る（giga-measure）。

const VOID_TAGS = new Set(['br', 'input', 'img', 'hr', 'col', 'wbr', 'link', 'meta', 'embed']);
const FOCUSABLE_TAGS = new Set(['button', 'input', 'textarea', 'select']);
const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
const decode = text => text.replace(/&(lt|gt|quot|#39|amp);/g, entity => ENTITIES[entity]);
const encode = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** 木を HTML に書き出す（ブラウザの innerHTML と同じ書き方） */
const serialize = nodes => nodes.map(node => {
  if (!node.tagName) return encode(node.textContent);
  const tag = node.tagName.toLowerCase();
  const attributes = node.attributes.map(({ name, value }) => ` ${name}="${value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
  return `<${tag}${attributes}>` + (VOID_TAGS.has(tag) ? '' : serialize(node.childNodes) + `</${tag}>`);
}).join('');

class TinyText {
  constructor(text) { this.textContent = text; this.parentNode = null; }
}

class TinyElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.childNodes = []; // 要素か、文字（TinyText）
    this.parentNode = null;
    this.attrs = new Map();
    this.listeners = new Map();
    this.style = Object.defineProperty({}, 'setProperty', { value(name, value) { this[name] = value; } });
    this.scrollTop = 0;
    this.dataset = new Proxy({}, {
      get: (_, key) => this.getAttribute('data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())) ?? undefined,
      set: (_, key, value) => { this.setAttribute('data-' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), value); return true; }
    });
    const names = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      contains: name => names().includes(name),
      add: (...list) => { this.className = [...new Set([...names(), ...list])].join(' '); },
      remove: (...list) => { this.className = names().filter(name => !list.includes(name)).join(' '); },
      toggle: (name, force) => {
        const on = force === undefined ? !names().includes(name) : force;
        if (on) this.classList.add(name); else this.classList.remove(name);
        return on;
      }
    };
  }

  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  hasAttribute(name) { return this.attrs.has(name); }
  removeAttribute(name) { this.attrs.delete(name); }

  get parentElement() { return this.parentNode; }
  get children() { return this.childNodes.filter(node => node instanceof TinyElement); }
  get firstChild() { return this.childNodes[0] || null; }
  get textContent() { return this.childNodes.map(node => node.textContent).join(''); }
  set textContent(value) { this.html = undefined; this.replaceAll([]); if (String(value ?? '')) this.appendChild(String(value)); }
  get innerHTML() { return this.html ?? serialize(this.childNodes); }
  set innerHTML(value) { this.html = String(value); this.replaceAll([]); parseInto(this, this.html); }
  get outerHTML() { return serialize([this]); }
  insertAdjacentHTML(where, html) {
    if (where !== 'beforeend') throw new Error('tiny-dom が知らない場所です: ' + where);
    parseInto(this, html);
  }

  replaceAll(nodes) {
    this.childNodes.forEach(child => { child.parentNode = null; });
    this.childNodes = nodes;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, before) {
    const node = typeof child === 'string' ? new TinyText(child) : child;
    detach(node);
    node.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    return node;
  }
  remove() { detach(this); }
  removeChild(child) { detach(child); return child; }
  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }

  matches(selector) { return selector.split(',').some(one => matchesPath(this, one.trim().split(/\s+/))); }
  closest(selector) {
    for (let node = this; node; node = node.parentNode) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
  /** 押せないボタンは、本物と同じく何も起こさない。 */
  click() {
    if (this.disabled) return;
    if (FOCUSABLE_TAGS.has(this.tagName.toLowerCase())) this.focus();
    this.send('click');
  }
  /** フォーカスのある要素で、キーを押す。Enter とスペースは、本物のボタンなら click になる。 */
  press(key) {
    const event = this.send('keydown', { key });
    if (!event.isPrevented && this.tagName === 'BUTTON' && (key === 'Enter' || key === ' ')) this.click();
  }
  /** できごとを、この要素から親へ順に伝える。 */
  send(type, detail) {
    const event = { type, target: this, ...detail,
      stopPropagation() { this.stopped = true; }, preventDefault() { this.isPrevented = true; } };
    for (let node = this; node && !event.stopped; node = node.parentNode) {
      (node.listeners.get(type) || []).forEach(fn => fn.call(node, event));
    }
    if (!event.stopped) (this.ownerDocument.listeners.get(type) || []).forEach(fn => fn.call(this.ownerDocument, event));
    return event;
  }

  get isFocusable() {
    if (this.disabled || !this.ownerDocument.body.contains(this)) return false;
    for (let node = this; node; node = node.parentNode) if (node.hidden) return false;
    return FOCUSABLE_TAGS.has(this.tagName.toLowerCase()) || this.hasAttribute('tabindex');
  }
  focus() { if (this.isFocusable) this.ownerDocument.focused = this; }
  blur() { if (this.ownerDocument.focused === this) this.ownerDocument.focused = null; }
}

/** いまの親から外す */
function detach(node) {
  if (node.parentNode) node.parentNode.childNodes = node.parentNode.childNodes.filter(other => other !== node);
  node.parentNode = null;
}

for (const name of ['id', 'title', 'type', 'name', 'src']) {
  Object.defineProperty(TinyElement.prototype, name, {
    get() { return this.getAttribute(name) || ''; }, set(value) { this.setAttribute(name, value); }
  });
}
Object.defineProperty(TinyElement.prototype, 'className', {
  get() { return this.getAttribute('class') || ''; }, set(value) { this.setAttribute('class', value); }
});
Object.defineProperty(TinyElement.prototype, 'tabIndex', {
  get() { return Number(this.getAttribute('tabindex') ?? -1); }, set(value) { this.setAttribute('tabindex', value); }
});
Object.defineProperty(TinyElement.prototype, 'contentEditable', {
  get() { return this.getAttribute('contenteditable') || 'inherit'; }, set(value) { this.setAttribute('contenteditable', value); }
});
for (const name of ['hidden', 'disabled', 'checked']) {
  Object.defineProperty(TinyElement.prototype, name, {
    get() { return this.hasAttribute(name); },
    set(value) { if (value) this.setAttribute(name, ''); else this.removeAttribute(name); }
  });
}
Object.defineProperty(TinyElement.prototype, 'defaultValue', {
  get() { return this.getAttribute('value') ?? (this.tagName === 'TEXTAREA' ? this.textContent : ''); }
});
Object.defineProperty(TinyElement.prototype, 'value', {
  get() { return this.ownValue ?? this.defaultValue; },
  set(value) { this.ownValue = String(value); }
});

/** 「div .card button[data-x="1"]」のような、空白でつないだ並びに合うか。 */
function matchesPath(element, path) {
  if (!matchesOne(element, path[path.length - 1])) return false;
  if (path.length === 1) return true;
  for (let node = element.parentNode; node; node = node.parentNode) {
    if (matchesPath(node, path.slice(0, -1))) return true;
  }
  return false;
}

function matchesOne(element, selector) {
  if (selector === '*') return true;
  const parts = selector.match(/^[a-z][a-z0-9-]*|[.#][\w-]+|\[[^\]]+\]|:not\([^)]+\)/gi) || [];
  if (parts.join('') !== selector) throw new Error('tiny-dom が知らないセレクタです: ' + selector);
  return parts.every(part => {
    if (part[0] === '.') return element.classList.contains(part.slice(1));
    if (part[0] === '#') return element.id === part.slice(1);
    if (part[0] === ':') return !matchesOne(element, part.slice(':not('.length, -1));
    if (part[0] !== '[') return element.tagName === part.toUpperCase();
    const [, name, , value] = /^\[([\w-]+)(="?([^"\]]*)"?)?\]$/.exec(part);
    return value === undefined ? element.hasAttribute(name) : element.getAttribute(name) === value;
  });
}

function parseInto(root, html) {
  let current = root;
  html = html.replace(/(<textarea\b[^>]*>)\n/gi, '$1'); // すぐ後ろの改行は、中身に数えない（本物と同じ）
  for (const [, comment, close, tag, attributes, text] of html.matchAll(/(<!--[\s\S]*?-->)|<(\/?)([a-z][\w:-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
    if (comment) continue;
    if (text !== undefined) { current.appendChild(decode(text)); continue; }
    if (close) {
      if (current.tagName !== tag.toUpperCase()) throw new Error(`tiny-dom: <${current.tagName}> を閉じる前に </${tag}> があります`);
      current = current.parentNode;
      continue;
    }
    const element = new TinyElement(tag, root.ownerDocument);
    for (const [, name, , value] of attributes.matchAll(/([\w:-]+)(="([^"]*)")?/g)) element.setAttribute(name, decode(value ?? ''));
    current.appendChild(element);
    if (!VOID_TAGS.has(tag.toLowerCase())) current = element;
  }
  if (current !== root) throw new Error(`tiny-dom: <${current.tagName}> が閉じていません`);
}

/**
 * 空の document を作ります。
 * @param {string} [html] body の中身
 */
export function createDocument(html = '') {
  const doc = {
    hidden: false, focused: null, listeners: new Map(),
    addEventListener(type, fn) { doc.listeners.set(type, [...(doc.listeners.get(type) || []), fn]); },
    createElement: tag => new TinyElement(tag, doc),
    getElementById: id => doc.body.querySelector('#' + id),
    querySelector: selector => doc.body.querySelector(selector),
    querySelectorAll: selector => doc.body.querySelectorAll(selector),
    // 押せなくなったボタンや、描き直しで消えた要素は、フォーカスを失う（本物と同じ）
    get activeElement() { return doc.focused && doc.focused.isFocusable ? doc.focused : doc.body; }
  };
  doc.body = new TinyElement('body', doc);
  doc.body.innerHTML = html;
  return doc;
}

/** 読むだけの入れ物に HTML を入れる DOMParser。中の画像やプログラムは動かない（本物と同じ） */
export class TinyDOMParser {
  parseFromString(html) {
    const doc = createDocument();
    doc.body.html = undefined;
    parseInto(doc.body, html.replace(/^(<!DOCTYPE html>)?<body>/i, ''));
    return doc;
  }
}

const CLOSING_MS = 150;

/**
 * SweetAlert2 のうち、検査で使う分。ダイアログは1つだけで、次を開くと前のものは消える。
 * @param {Object} doc createDocument() の結果
 * @param {function(Function, number)} setTimer setTimeout（didOpen は、本物と同じく少しあとに呼ばれる）
 */
export function createSwal(doc, setTimer) {
  const swal = { asked: [], popup: null, answer: null, confirmButton: doc.createElement('button') };
  /** 答えはすぐに届き、箱は閉じる動きが終わってから消える（それまでは開いていることになっている）。 */
  const finish = result => {
    const { popup, answer } = swal;
    swal.answer = null;
    if (popup) {
      popup.classList.add('swal2-hide');
      setTimer(() => { if (swal.popup === popup) { popup.remove(); swal.popup = null; } }, CLOSING_MS);
    }
    if (answer) answer(result);
  };
  swal.isVisible = () => !!swal.popup;
  swal.getPopup = swal.getHtmlContainer = () => swal.popup;
  swal.getConfirmButton = () => swal.confirmButton;
  swal.close = () => finish({ isConfirmed: false, isDismissed: true });
  /** 外側を触る（'backdrop'）か、Esc を押す（'esc'）。閉じてよいかは、ダイアログが決める */
  swal.leave = how => {
    const { allowEscapeKey = true, allowOutsideClick = true } = swal.asked.at(-1);
    const canLeave = how === 'esc' ? allowEscapeKey : allowOutsideClick;
    if (typeof canLeave === 'function' ? canLeave() : canLeave) finish({ isConfirmed: false, isDismissed: true, dismiss: how });
  };
  /** 決定のボタンを押す（押せなくしてあれば、何も起きない）。value は、選んだもの・打ったもの */
  swal.confirm = value => { if (!swal.confirmButton.disabled) finish({ isConfirmed: true, isDismissed: false, value }); };
  /** もう1つのボタン（denyButtonText）を押す。value は、preDeny の答え */
  swal.deny = (value = false) => finish({ isConfirmed: false, isDenied: true, isDismissed: false, value });
  swal.fire = options => {
    const replaced = swal.answer; // 置きかえられる箱の答えは、次の箱が出てから届く
    if (swal.popup) swal.popup.remove();
    swal.asked.push(options);
    const popup = doc.createElement('div');
    popup.className = 'swal2-popup';
    popup.setAttribute('tabindex', '-1');
    popup.innerHTML = options.html || '';
    doc.body.appendChild(popup);
    swal.popup = popup;
    swal.confirmButton = doc.createElement('button'); // ダイアログごとに、新しいボタンになる
    if (options.willOpen) options.willOpen(popup);
    popup.focus();
    if (options.didOpen) setTimer(() => options.didOpen(popup), 0);
    // すぐ続きへ進む約束（本物は次の機会に進む。検査を読みやすくするため）
    const waiting = [];
    swal.answer = result => waiting.forEach(fn => fn(result));
    if (replaced) replaced({ isConfirmed: false, isDismissed: true });
    return { then: fn => { waiting.push(fn); return Promise.resolve(); } };
  };
  swal.mixin = () => ({ fire: () => Promise.resolve({}) });
  return swal;
}
