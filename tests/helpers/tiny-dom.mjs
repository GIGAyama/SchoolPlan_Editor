// 画面の部品（帯・ダイアログ・表のセル）を、ブラウザなしで動かすための小さな DOM。
//
// 支えるのは検査で使う分だけ: 木の組み立て、innerHTML、タグ・クラス・id・属性での検索、
// クリック（親へ伝わる）、フォーカス。見た目（大きさ・重なり）は見られないので、
// そちらは実ブラウザで測る（giga-measure）。

const VOID_TAGS = new Set(['br', 'input', 'img', 'hr']);
const FOCUSABLE_TAGS = new Set(['button', 'input', 'textarea', 'select']);
const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
const decode = text => text.replace(/&(lt|gt|quot|#39|amp);/g, entity => ENTITIES[entity]);

class TinyElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.childNodes = []; // 要素か、文字列
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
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

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }

  get children() { return this.childNodes.filter(node => typeof node !== 'string'); }
  get firstChild() { return this.childNodes[0] || null; }
  get textContent() { return this.childNodes.map(node => (typeof node === 'string' ? node : node.textContent)).join(''); }
  set textContent(value) { this.replaceAll([String(value ?? '')].filter(Boolean)); }
  get innerHTML() { return this.html ?? ''; }
  set innerHTML(value) { this.html = String(value); this.replaceAll([]); parseInto(this, this.html); }

  replaceAll(nodes) {
    this.children.forEach(child => { child.parentNode = null; });
    this.childNodes = nodes;
  }
  appendChild(child) {
    if (typeof child !== 'string') { if (child.parentNode) child.remove(); child.parentNode = this; }
    this.childNodes.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter(node => node !== this);
    this.parentNode = null;
  }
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
    const event = { type: 'click', target: this, stopPropagation() { this.stopped = true; }, preventDefault() {} };
    for (let node = this; node && !event.stopped; node = node.parentNode) {
      (node.listeners.get('click') || []).forEach(fn => fn.call(node, event));
    }
  }

  get isFocusable() {
    if (this.disabled || !this.ownerDocument.body.contains(this)) return false;
    for (let node = this; node; node = node.parentNode) if (node.hidden) return false;
    return FOCUSABLE_TAGS.has(this.tagName.toLowerCase()) || this.hasAttribute('tabindex');
  }
  focus() { if (this.isFocusable) this.ownerDocument.focused = this; }
  blur() { if (this.ownerDocument.focused === this) this.ownerDocument.focused = null; }
}

for (const name of ['id', 'title', 'type', 'name']) {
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
for (const name of ['hidden', 'disabled', 'checked']) {
  Object.defineProperty(TinyElement.prototype, name, {
    get() { return this.hasAttribute(name); },
    set(value) { if (value) this.setAttribute(name, ''); else this.removeAttribute(name); }
  });
}
Object.defineProperty(TinyElement.prototype, 'value', {
  get() { return this.ownValue ?? this.getAttribute('value') ?? (this.tagName === 'TEXTAREA' ? this.textContent : ''); },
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
  const parts = selector.match(/^[a-z][a-z0-9-]*|[.#][\w-]+|\[[^\]]+\]/gi) || [];
  if (parts.join('') !== selector) throw new Error('tiny-dom が知らないセレクタです: ' + selector);
  return parts.every(part => {
    if (part[0] === '.') return element.classList.contains(part.slice(1));
    if (part[0] === '#') return element.id === part.slice(1);
    if (part[0] !== '[') return element.tagName === part.toUpperCase();
    const [, name, , value] = /^\[([\w-]+)(="?([^"\]]*)"?)?\]$/.exec(part);
    return value === undefined ? element.hasAttribute(name) : element.getAttribute(name) === value;
  });
}

function parseInto(root, html) {
  let current = root;
  for (const [, comment, close, tag, attributes, text] of html.matchAll(/(<!--[\s\S]*?-->)|<(\/?)([a-z][a-z0-9]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
    if (comment) continue;
    if (text !== undefined) { current.appendChild(decode(text)); continue; }
    if (close) {
      if (current.tagName !== tag.toUpperCase()) throw new Error(`tiny-dom: <${current.tagName}> を閉じる前に </${tag}> があります`);
      current = current.parentNode;
      continue;
    }
    const element = new TinyElement(tag, root.ownerDocument);
    for (const [, name, , value] of attributes.matchAll(/([\w-]+)(="([^"]*)")?/g)) element.setAttribute(name, decode(value ?? ''));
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

const CLOSING_MS = 150;

/**
 * SweetAlert2 のうち、検査で使う分。ダイアログは1つだけで、次を開くと前のものは消える。
 * @param {Object} doc createDocument() の結果
 * @param {function(Function, number)} setTimer setTimeout（didOpen は、本物と同じく少しあとに呼ばれる）
 */
export function createSwal(doc, setTimer) {
  const swal = { asked: [], popup: null, answer: null };
  /** 答えはすぐに届き、箱は閉じる動きが終わってから消える（それまでは開いていることになっている）。 */
  const finish = result => {
    const { popup, answer } = swal;
    swal.answer = null;
    if (popup) setTimer(() => { if (swal.popup === popup) { popup.remove(); swal.popup = null; } }, CLOSING_MS);
    if (answer) answer(result);
  };
  swal.isVisible = () => !!swal.popup;
  swal.getPopup = () => swal.popup;
  swal.close = () => finish({ isConfirmed: false, isDismissed: true });
  swal.confirm = () => finish({ isConfirmed: true, isDismissed: false });
  swal.fire = options => {
    finish({ isConfirmed: false, isDismissed: true });
    if (swal.popup) swal.popup.remove();
    swal.asked.push(options);
    const popup = doc.createElement('div');
    popup.className = 'swal2-popup';
    popup.setAttribute('tabindex', '-1');
    popup.innerHTML = options.html || '';
    doc.body.appendChild(popup);
    swal.popup = popup;
    popup.focus();
    if (options.didOpen) setTimer(() => options.didOpen(popup), 0);
    // すぐ続きへ進む約束（本物は次の機会に進む。検査を読みやすくするため）
    const waiting = [];
    swal.answer = result => waiting.forEach(fn => fn(result));
    return { then: fn => { waiting.push(fn); return Promise.resolve(); } };
  };
  swal.mixin = () => ({ fire: () => Promise.resolve({}) });
  return swal;
}
