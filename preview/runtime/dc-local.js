/*
 * dc-local.js: a small runtime for offline preview only.
 * It plays the .dc.html screens in an ordinary browser after the ZIP is extracted, with no server.
 * It covers the subset these files use: {{ path }} bindings, <sc-if>, <sc-for>, <dc-import>, <helmet>,
 * onClick/onInput events, and a DCLogic class with state/props/setState/renderVals.
 * It does not replace the design board's support.js, and it is never uploaded to the board.
 */
(function () {
  'use strict';
  var DEFS = {};
  var HELMETS = {};
  var BOOL = { disabled: 1, checked: 1, hidden: 1, readonly: 1, selected: 1, open: 1, required: 1, autofocus: 1 };

  function DCLogic(props) { this.props = props || {}; this.state = {}; }
  DCLogic.prototype.setState = function (patch) {
    if (typeof patch === 'function') patch = patch(this.state, this.props);
    if (!patch) return;
    this.state = Object.assign({}, this.state, patch);
    if (this.__host) this.__host.schedule();
  };
  DCLogic.prototype.renderVals = function () { return {}; };
  window.DCLogic = DCLogic;

  window.DC_DEF = function (name, def) { DEFS[name] = def; };

  // ---------- template helpers ----------
  var ONE = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/;
  var ANY = /\{\{\s*([^}]+?)\s*\}\}/g;
  function lookup(expr, scope) {
    if (expr === 'true') return true;
    if (expr === 'false') return false;
    if (expr === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(expr)) return +expr;
    var parts = expr.split('.'), v = scope;
    for (var i = 0; i < parts.length; i++) { if (v == null) return undefined; v = v[parts[i]]; }
    return v;
  }
  function evalAttr(raw, scope) {
    var m = ONE.exec(raw);
    if (m) return lookup(m[1], scope);
    if (raw.indexOf('{{') < 0) return raw;
    return raw.replace(ANY, function (_, e) { var v = lookup(e, scope); return v == null || v === false ? '' : String(v); });
  }
  function child(scope, name, val) { var s = Object.create(scope); s[name] = val; return s; }

  // Build a list of "vnodes" from template nodes. Each vnode is keyed by template position + loop index,
  // so conditional inserts do not rebuild their siblings (animations and focus are kept).
  var tid = 0;
  function stamp(node) { if (!node.__tid) node.__tid = 't' + (++tid); return node.__tid; }

  function build(nodes, scope, keyPrefix, out) {
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i], key = keyPrefix + stamp(n);
      if (n.nodeType === 3) {
        var t = n.data;
        if (t.indexOf('{{') >= 0) t = t.replace(ANY, function (_, e) { var v = lookup(e, scope); return v == null || v === false ? '' : String(v); });
        out.push({ text: t, key: key });
        continue;
      }
      if (n.nodeType !== 1) continue;
      var tag = n.localName;
      if (tag === 'helmet') continue;
      if (tag === 'sc-if') {
        if (evalAttr(n.getAttribute('value') || '', scope)) build(n.childNodes, scope, key + '/', out);
        continue;
      }
      if (tag === 'sc-for') {
        var list = evalAttr(n.getAttribute('list') || '', scope) || [], as = n.getAttribute('as') || 'item';
        for (var j = 0; j < list.length; j++) build(n.childNodes, child(scope, as, list[j]), key + '#' + j + '/', out);
        continue;
      }
      var vn = { tag: tag, ns: n.namespaceURI, key: key, attrs: {}, on: {}, kids: [] };
      for (var a = 0; a < n.attributes.length; a++) {
        var at = n.attributes[a], nm = at.name;
        if (nm.indexOf('hint-') === 0) continue;
        var val = evalAttr(at.value, scope);
        if (nm.length > 2 && nm.indexOf('on') === 0 && typeof val === 'function') { vn.on[nm.slice(2)] = val; continue; }
        if (tag === 'dc-import') { vn.attrs[nm] = val; continue; }
        if (val == null || val === false) continue;
        vn.attrs[nm] = val === true ? (BOOL[nm] ? '' : 'true') : String(val);
      }
      if (tag !== 'dc-import') build(n.childNodes, scope, key + '/', vn.kids);
      out.push(vn);
    }
    return out;
  }

  // ---------- DOM patching ----------
  function create(vn) {
    if (vn.text !== undefined) { var t = document.createTextNode(vn.text); t.__key = vn.key; return t; }
    var el = vn.ns && vn.ns !== 'http://www.w3.org/1999/xhtml' ? document.createElementNS(vn.ns, vn.tag) : document.createElement(vn.tag);
    el.__key = vn.key; el.__attrs = {}; el.__on = {};
    if (vn.tag === 'dc-import') { el.style.display = 'contents'; mountInto(el, vn.attrs.name, vn.attrs); return el; }
    update(el, vn);
    return el;
  }
  function update(el, vn) {
    if (vn.tag === 'dc-import') return;
    var old = el.__attrs, k;
    for (k in old) if (!(k in vn.attrs)) el.removeAttribute(k);
    for (k in vn.attrs) if (old[k] !== vn.attrs[k]) el.setAttribute(k, vn.attrs[k]);
    el.__attrs = vn.attrs;
    var prevOn = el.__on;
    for (k in prevOn) if (!vn.on[k]) el.removeEventListener(k, el['__h_' + k]);
    for (k in vn.on) {
      if (!prevOn[k]) {
        el['__h_' + k] = (function (type, node) { return function (e) { var f = node.__on[type]; if (f) f(e); }; })(k, el);
        el.addEventListener(k, el['__h_' + k]);
      }
    }
    el.__on = vn.on;
    patchKids(el, vn.kids);
  }
  function patchKids(parent, vns) {
    var pool = {}, cur = parent.firstChild;
    while (cur) { var nx = cur.nextSibling; if (cur.__key) pool[cur.__key] = cur; else parent.removeChild(cur); cur = nx; }
    for (var i = 0; i < vns.length; i++) {
      var vn = vns[i], dom = pool[vn.key];
      if (dom && vn.text === undefined && (dom.nodeType !== 1 || dom.localName !== vn.tag)) dom = null;
      if (dom && vn.text !== undefined && dom.nodeType !== 3) dom = null;
      if (dom) {
        delete pool[vn.key];
        if (vn.text !== undefined) { if (dom.data !== vn.text) dom.data = vn.text; } else update(dom, vn);
      } else dom = create(vn);
      var at = parent.childNodes[i] || null;
      if (at !== dom) parent.insertBefore(dom, at);
    }
    for (var k in pool) if (pool[k].parentNode === parent) parent.removeChild(pool[k]);
  }

  // ---------- components ----------
  function compile(def) {
    if (def.__tpl) return;
    var t = document.createElement('template');
    t.innerHTML = def.template;
    def.__tpl = t.content;
    def.__cls = new Function('DCLogic', def.logic + '\nreturn Component;')(DCLogic);
    var h = def.__tpl.querySelector('helmet');
    def.__helmet = h ? h.innerHTML : '';
  }
  function mountInto(el, name, attrs) {
    var def = DEFS[name];
    if (!def) { el.textContent = 'Missing component: ' + name; return; }
    compile(def);
    if (!HELMETS[name] && def.__helmet) { HELMETS[name] = 1; document.head.insertAdjacentHTML('beforeend', def.__helmet); }
    var props = {}, spec = def.props || {};
    for (var k in spec) if (k.charAt(0) !== '$' && spec[k] && 'default' in spec[k]) props[k] = spec[k]['default'];
    for (k in attrs) if (k !== 'name') props[k] = attrs[k];
    var inst = new def.__cls(props);
    inst.props = props;
    var queued = false;
    var host = {
      render: function () { queued = false; patchKids(el, build(def.__tpl.childNodes, inst.renderVals() || {}, name + ':', [])); },
      schedule: function () { if (!queued) { queued = true; Promise.resolve().then(host.render); } }
    };
    inst.__host = host;
    host.render();
  }
  window.DC_MOUNT = function (name, el) { mountInto(el, name, {}); };
})();
