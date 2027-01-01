// ==UserScript==
// @name         Steam文本编辑器
// @namespace    Steam Text Editing Enhancer
// @author       beerlee
// @license      MIT
// @version      1.5.0
// @description  适用于 steam 评测、steam 指南、steam 动态、个人资料的文本编辑，在输入框内按Steam官方样式进行实时渲染，提供便捷的写作辅助体验。
// @icon         https://raw.githubusercontent.com/beerleexc/Steam-Text-Editing-Enhancer/refs/heads/main/assets/icon.svg
// @supportURL   https://github.com/beerleexc/Steam-Text-Editing-Enhancer/issues/
// @match        https://store.steampowered.com/app/*
// @match        https://steamcommunity.com/id/*/recommended/*
// @match        https://steamcommunity.com/profiles/*/recommended/*
// @match        https://steamcommunity.com/sharedfiles/editguidesubsection/*
// @match        https://steamcommunity.com/*/home/*
// @match        https://steamcommunity.com/*/home
// @match        https://steamcommunity.com/*/edit/info
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  // 同一页面只运行一次，避免重复注入导致重复挂载
  if (document.documentElement && document.documentElement.hasAttribute('data-sre-booted')) return;
  if (document.documentElement) document.documentElement.setAttribute('data-sre-booted', '1');

  var ALIAS = { s: 'strike', sp: 'spoiler', q: 'quote', ul: 'list', ol: 'olist' };
  var KNOWN = {
    h1: 1, h2: 1, h3: 1, b: 1, i: 1, u: 1, strike: 1, spoiler: 1,
    url: 1, quote: 1, code: 1, noparse: 1, list: 1, olist: 1, '*': 1,
    table: 1, tr: 1, th: 1, td: 1, hr: 1
  };
  var RAW = { noparse: 1, code: 1 };
  var VOID = { hr: 1 };
  var AUTO_CLOSE = { '*': { '*': 1 }, tr: { td: 1, th: 1, tr: 1 }, td: { td: 1, th: 1 }, th: { td: 1, th: 1 } };
  var GUIDE_ICON_BASE = 'https://community.steamstatic.com/public/images/sharedfiles/guides/';
  var ZW = '\u200B';
  var ZW_RE = /\u200B/g;
  var NL_RE = /\n/g;
  var TAIL_NL_RE = /\n+$/;
  var LI_AFTER_TEXT = /([^\n])(\[\/?(?:o)?list\])/g;
  var LI_BEFORE_TEXT = /(\[\/?(?:o)?list\])([^\n])/g;
  var PAGE_LANG = (document.cookie.match(/Steam_Language=([^;]+)/) || [])[1] || '';
  var ZH = PAGE_LANG ? isZhLang(PAGE_LANG) : isZhLang(navigator.language || document.documentElement.lang || '');

  function isZhLang(v) {
    return /^(zh|schinese|tchinese)/i.test(v);
  }

  function L(zh, en) {
    return ZH ? zh : en;
  }

  function noZw(s) {
    return s.replace(ZW_RE, '');
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escBr(s) {
    return esc(s).replace(NL_RE, '<br>');
  }

  function toArray(list) {
    return Array.prototype.slice.call(list);
  }

  function idxOf(siblings, node) {
    return Array.prototype.indexOf.call(siblings, node);
  }

  function hasCls(n, name) {
    if (!n || n.nodeType !== 1) return false;
    var c = n.classList;
    return c ? c.contains(name) : (' ' + (n.className || '') + ' ').indexOf(' ' + name + ' ') >= 0;
  }

  function lineEl() {
    var d = document.createElement('div');
    d.className = 'sre-line';
    return d;
  }

  function firstItem(lst) {
    var f = lst.firstElementChild;
    return f && f.tagName === 'LI' ? f : lst;
  }

  function wrapBB(tag, kids) {
    return kids ? '[' + tag + ']' + kids + '[/' + tag + ']' : '';
  }

  // BBCode → Markdown 转换（复制为 Markdown/纯文本功能）

  function bbSerialize(n) {
    if (n.t === 'text') return n.v;
    var kids = '';
    for (var i = 0; i < n.children.length; i++) kids += bbSerialize(n.children[i]);
    if (VOID[n.name]) return '[hr][/hr]';
    var open = '[' + n.name;
    if (n.arg != null) open += '=' + n.arg;
    if (n.attrs) open += ' ' + n.attrs;
    open += ']';
    return open + kids + '[/' + n.name + ']';
  }

  function mdNode(n) {
    if (n.t === 'text') return n.v.replace(/([\\`*_{}\[\]()#+\-.!|])/g, '\\$1');
    var kids = mdChildren(n.children);
    switch (n.name) {
      case 'b': return '**' + kids + '**';
      case 'i': return '_' + kids + '_';
      case 'strike': return '~~' + kids + '~~';
      case 'url': {
        var href = safeUrl(n.arg != null ? n.arg : rawInner(n));
        if (!href) return kids || '';
        var label = kids || href;
        return label === href ? ('<' + href + '>') : ('[' + label + '](' + href + ')');
      }
      case 'code': return '`' + rawInner(n).replace(/`/g, '\\`') + '`';
      case '*':
      case 'td':
      case 'th':
      case 'tr': return kids;
      case 'u':
      case 'spoiler':
      case 'noparse':
      default: return bbSerialize(n);
    }
  }

  function mdChildren(children) {
    var s = '';
    for (var i = 0; i < children.length; i++) s += mdNode(children[i]);
    return s;
  }

  function mdBlocks(root) {
    var out = '', pending = '';
    function flush() { if (pending) { out += pending.trim() + '\n\n'; pending = ''; } }
    for (var i = 0; i < root.children.length; i++) {
      var ch = root.children[i];
      if (ch.t === 'text') {
        var lines = ch.v.split('\n');
        for (var li = 0; li < lines.length; li++) {
          if (li === 0) pending += lines[li];
          else if (lines[li] === '') flush();
          else { flush(); pending = lines[li]; }
        }
      } else if (BLOCK_TAGS[ch.name]) { flush(); out += mdBlock(ch); }
      else pending += mdNode(ch);
    }
    flush();
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }

  function mdBlock(n) {
    switch (n.name) {
      case 'h1':
      case 'h2':
      case 'h3': {
        var lvl = parseInt(n.name.charAt(1), 10);
        return '#'.repeat(lvl) + ' ' + mdChildren(n.children).replace(/^#{1,6}\s*/, '').trim() + '\n\n';
      }
      case 'hr': return '---\n\n';
      case 'code': {
        var cbody = rawInner(n).replace(/^\n/, '').replace(/\n$/, '');
        var fence = '```';
        while (cbody.indexOf(fence) >= 0) fence += '`';
        return fence + '\n' + cbody + '\n' + fence + '\n\n';
      }
      case 'quote': {
        var qlines = mdBlocks(n).split('\n'), out = '';
        for (var i = 0; i < qlines.length; i++) out += '> ' + qlines[i] + '\n';
        return out + '\n';
      }
      case 'list':
      case 'olist': return mdList(n, 0);
      case 'table': return mdTable(n) + '\n\n';
    }
  }

  function mdList(n, depth) {
    var ordered = n.name === 'olist', indent = '  '.repeat(depth);
    var items = [], cur = null;
    for (var i = 0; i < n.children.length; i++) {
      var ch = n.children[i];
      if (ch.t === 'text') { if (!ch.v.trim()) continue; if (cur) cur.push(ch); else items.push([ch]); }
      else if (ch.name === '*') { cur = [ch]; items.push(cur); }
      else if (ch.name === 'list' || ch.name === 'olist') { if (cur) cur.push(ch); else items.push([ch]); }
      else if (cur) cur.push(ch);
    }
    var out = '';
    for (var j = 0; j < items.length; j++) {
      var first = '', sub = '';
      for (var k = 0; k < items[j].length; k++) {
        var ik = items[j][k];
        if (ik.t === 'el' && (ik.name === 'list' || ik.name === 'olist')) sub += mdList(ik, depth + 1);
        else first += mdNode(ik);
      }
      var label = ordered ? ((j + 1) + '.') : '-';
      var contentLines = first.split('\n');
      for (var l = 0; l < contentLines.length; l++) {
        out += indent + label + ' ' + contentLines[l] + '\n';
        label = '  ';
      }
      if (sub) out += sub;
    }
    return out;
  }

  function mdTable(n) {
    var rows = [];
    for (var i = 0; i < n.children.length; i++) {
      var ch = n.children[i];
      if (ch.t === 'el' && ch.name === 'tr') {
        var cur = [];
        for (var j = 0; j < ch.children.length; j++) {
          var cc = ch.children[j];
          if (cc.t === 'el' && (cc.name === 'td' || cc.name === 'th')) cur.push({ text: mdChildren(cc.children) });
        }
        if (cur.length) rows.push(cur);
      }
    }
    if (!rows.length) return '';
    var colCount = Math.max.apply(null, rows.map(function (r) { return r.length; }));
    rows.forEach(function (r) { while (r.length < colCount) r.push({ text: '' }); });
    var hRow = rows[0].map(function (c) { return c.text || ' '; });
    var sep = rows[0].map(function () { return '---'; });
    var bodyRows = rows.slice(1).map(function (r) { return r.map(function (c) { return c.text; }); });
    var ep = function (s) { return String(s).replace(/\\.|\|/g, function (m) { return m === '|' ? '\\|' : m; }).replace(/\n/g, '<br>'); };
    var out = '| ' + hRow.map(ep).join(' | ') + ' |\n| ' + sep.join(' | ') + ' |\n';
    for (var bi = 0; bi < bodyRows.length; bi++) out += '| ' + bodyRows[bi].map(ep).join(' | ') + ' |\n';
    return out;
  }

  // 游戏名/商店链接提取（Markdown/纯文本输出时的头部）

  function withGameHeader(text, isMd) {
    var m = location.pathname.match(/\/app\/(\d+)/);
    var url = m ? 'https://store.steampowered.com/app/' + m[1] + '/' : '';
    var el = document.querySelector('.apphub_AppName');
    var name = el ? el.textContent.trim() : document.title.replace(/ on Steam$/, '');

    var prefix = '';
    if (name) prefix += (isMd ? '# ' : '') + name + '\n';
    if (url) prefix += url + '\n\n';
    return prefix + text;
  }

  function bbToMarkdown(src) {
    if (!src || !src.trim()) return '';
    return withGameHeader(mdBlocks(parseBB(src)), true);
  }

  function bbToPlainText(src) {
    if (!src) return '';
    var body = String(src).replace(/\[\/?[a-zA-Z0-9*]+[^\]]*\]/g, '').replace(/\n{3,}/g, '\n\n').trim();
    return withGameHeader(body, false);
  }


  function copyToClipboard(text) {
    return new Promise(function (resolve) {
      var done = function (ok) { resolve(ok); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { tryFallback(text, done); });
      } else tryFallback(text, done);
    });
  }

  function tryFallback(text, cb) {
    var ta = document.createElement('textarea');
    try {
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
      cb(document.execCommand('copy'));
    } catch (e) { cb(false); }
    finally { if (ta.parentNode) ta.parentNode.removeChild(ta); }
  }

  function hintTip(anchor, text) {
    var old = document.querySelector('.sre-hint');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var tip = document.createElement('div');
    tip.className = 'jsTooltip sre-hint';
    tip.textContent = text;
    document.body.appendChild(tip);
    var box = (anchor || document.body).getBoundingClientRect();
    var left = box.left + box.width / 2 - tip.offsetWidth / 2;
    tip.style.left = Math.max(8, Math.min(left, window.innerWidth - tip.offsetWidth - 8)) + 'px';
    tip.style.top = (box.bottom + 6) + 'px';
    setTimeout(function () { if (tip.parentNode) tip.parentNode.removeChild(tip); }, 1400);
  }

  // BBCode 解析 → 预览渲染 → 回写序列化（核心管线）
  function safeUrl(u) {
    u = String(u || '').trim();
    if (/^(https?:\/\/|steam:\/\/)/i.test(u)) return u.replace(/]/g, '%5D');
    if (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(u)) return ('https://' + u).replace(/]/g, '%5D');
    return '';
  }

  var BB_PAIR = /\[\/(b|i|u|s|strike|spoiler|code|quote|url|list|olist|li|table|tr|td|th|h1|h2|h3|noparse|img|previewimg|previewicon|screenshot|previewyoutube|previewflash|gpp|center|font|size|color|free)\]/i;
  var BB_PAIR_OPEN = /\[(b|i|u|s|strike|spoiler|code|quote|url|list|olist|li|table|tr|td|th|h1|h2|h3|noparse|img|previewimg|previewicon|screenshot|previewyoutube|previewflash|gpp|center|font|size|color|free)([=\s][^\]]*)?\]/i;
  var BB_STANDALONE = /\[(hr|previewimg[=\]]|screenshot[=\]]|previewyoutube[=\]]|previewflash[=\]]|gpp[=\]])/i;

  function isBBSource(s) {
    if (!s || s.indexOf('[') === -1) return false;
    if (BB_STANDALONE.test(s)) return true;
    return BB_PAIR_OPEN.test(s) && BB_PAIR.test(s);
  }

  function tableBB(rows, cols) {
    var s = '[table]\n';
    for (var r = 0; r < rows; r++) {
      var tag = r === 0 ? 'th' : 'td';
      s += '[tr]';
      for (var c = 0; c < cols; c++) s += '[' + tag + ']' + (r === 0 ? L('标题', 'Header') : L('内容', 'Cell')) + (c + 1) + '[/' + tag + ']';
      s += '[/tr]\n';
    }
    return s + '[/table]';
  }

  function rawToken(tk) {
    if (tk.raw) return tk.raw;
    return '[' + (tk.close ? '/' : '') + tk.name +
      (tk.arg != null ? '=' + tk.arg : (tk.attrs ? ' ' + tk.attrs : '')) + ']';
  }

  var TAG_RE = /\[(\/?)([a-zA-Z0-9*]+)([^\]\n]*)\]/g;

  function parseBB(src) {
    var tokens = [];
    var re = TAG_RE;
    re.lastIndex = 0;
    var last = 0, m;
    while ((m = re.exec(src))) {
      if (m.index > last) tokens.push({ t: 'text', v: src.slice(last, m.index) });
      var rest = m[3];
      tokens.push({
        t: 'tag', close: m[1] === '/', name: m[2].toLowerCase(),
        arg: rest.charAt(0) === '=' ? rest.slice(1) : undefined,
        attrs: rest.charAt(0) === '=' ? '' : rest.trim(),
        raw: m[0]
      });
      last = re.lastIndex;
    }
    if (last < src.length) tokens.push({ t: 'text', v: src.slice(last) });

    var root = { name: 'root', children: [] };
    var stack = [root];
    function top() { return stack[stack.length - 1]; }
    function autoClose(names) {
      while (stack.length > 1 && names[top().name]) stack.pop();
    }
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (ALIAS[tk.name]) tk.name = ALIAS[tk.name];
      if (tk.t === 'text') { top().children.push({ t: 'text', v: tk.v }); continue; }
      if (RAW[top().name]) {
        if (tk.close && tk.name === top().name) stack.pop();
        else top().children.push({ t: 'text', v: rawToken(tk) });
        continue;
      }
      if (!tk.close && KNOWN[tk.name]) {
        if (AUTO_CLOSE[tk.name]) autoClose(AUTO_CLOSE[tk.name]);
        var node = { t: 'el', name: tk.name, arg: tk.arg, attrs: tk.attrs, children: [] };
        top().children.push(node);
        if (!VOID[tk.name]) stack.push(node);
      } else if (tk.close) {
        var idx = -1;
        for (var s = stack.length - 1; s > 0; s--) if (stack[s].name === tk.name) { idx = s; break; }
        if (idx > 0) stack.length = idx;
        else if (tk.name !== 'hr') top().children.push({ t: 'text', v: rawToken(tk) });
      } else {
        top().children.push({ t: 'text', v: rawToken(tk) });
      }
    }
    groupListItems(root);
    return root;
  }

  function groupListItems(node) {
    if (!node.children) return;
    for (var i = 0; i < node.children.length; i++) {
      var ch = node.children[i];
      if (ch.t !== 'el') continue;
      if (ch.name === 'list' || ch.name === 'olist') {
        var kept = [], group = null;
        for (var k = 0; k < ch.children.length; k++) {
          var sub = ch.children[k];
          var own = sub.t === 'el' && (sub.name === '*' || sub.name === 'list' || sub.name === 'olist');
          var blank = sub.t === 'text' && /^\n+$/.test(sub.v);
          if (own || blank) { if (!blank) group = null; kept.push(sub); continue; }
          if (!group) { group = { t: 'el', name: '*', arg: null, attrs: '', children: [] }; kept.push(group); }
          group.children.push(sub);
        }
        ch.children = kept;
      }
      groupListItems(ch);
    }
  }

  function rawInner(n) {
    var out = '';
    for (var c = 0; c < n.children.length; c++) {
      var ch = n.children[c];
      out += ch.t === 'text' ? ch.v : rawToken(ch) + rawInner(ch) + (ch.name === 'hr' ? '' : '[/' + ch.name + ']');
    }
    return out;
  }

  var BLOCK_TAGS = { h1: 1, h2: 1, h3: 1, quote: 1, code: 1, list: 1, olist: 1, table: 1, hr: 1 };
  var INLINE_TAGS = { SPAN: 1, B: 1, I: 1, A: 1, U: 1, S: 1, STRONG: 1, EM: 1, DEL: 1 };
  var CLIP_CLASS = 'sre-clip';
  var CLIP_KEY = 'sre-clip-v1';
  var CLIP_TTL = 120000;
  var OUR_MARKUP = /class=["']?[^"'\s>]*bb_/i;
  var FMT_MARKUP = /<(?:b|strong|i|em|u|s|strike|del|a|h[1-3]|ul|ol|blockquote|pre|table|hr)\b/i;

  var CLIP_RING = 8;
  var localClip = { bb: '', text: '', at: 0, pending: false, swallowPaste: false, plainKey: false };

  // 剪贴板镜像：脚本内复制/粘贴时样式保真
  function clipNorm(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function clipMirror(bb, plain) {
    try {
      var list = clipMirrorList();
      list.unshift({ bb: bb, text: plain || '', norm: clipNorm(plain), ts: Date.now() });
      localStorage.setItem(CLIP_KEY, JSON.stringify(list.slice(0, CLIP_RING)));
    } catch (err) {}
  }

  function clipMirrorList() {
    try {
      var o = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null');
      if (!o) return [];
      if (Array.isArray(o)) return o;
      return o.bb ? [{ bb: o.bb, text: o.text || '', norm: clipNorm(o.text), ts: o.ts }] : [];
    } catch (err) {
      return [];
    }
  }

  function clipMirrorGet(plain) {
    var list = clipMirrorList();
    var n = clipNorm(plain);
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (!o || !o.bb || Date.now() - (o.ts || 0) > CLIP_TTL) continue;
      if (plain && o.bb === plain) return o.bb;
      if (plain && o.text === plain) return o.bb;
      if (n && o.norm === n) return o.bb;
    }
    return '';
  }

  // 全局事件单例：多编辑框共用一组监听
  var instances = [];
  var activeInst = null;

  function setActive(inst) { activeInst = inst; }

  function instForRange(r) {
    if (activeInst && activeInst.live && activeInst.live.contains(r.commonAncestorContainer)) return activeInst;
    for (var i = instances.length - 1; i >= 0; i--) {
      var it = instances[i];
      if (!it.live || !it.ta.isConnected) { instances.splice(i, 1); continue; }
      if (it.live.contains(r.commonAncestorContainer)) { activeInst = it; return it; }
    }
    return null;
  }

  var selRaf = 0;

  document.addEventListener('selectionchange', function () {
    var curSel = window.getSelection();
    if (curSel && curSel.rangeCount) {
      var curRange = curSel.getRangeAt(0);
      var curInst = instForRange(curRange);
      // 同步 textarea 光标不能等 rAF：后台标签页 rAF 会被挂起，原生控件会按旧光标插入
      if (curInst && curInst.mode === 'live') curInst.syncNativeCaret();
    }
    if (selRaf) return;
    selRaf = requestAnimationFrame(function () {
      selRaf = 0;
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      var lr = sel.getRangeAt(0);
      var self = instForRange(lr);
      if (!self) return;
      self.refreshBlockState();
      self.lastRange = lr.cloneRange();
      if (!lr.collapsed) {
        clearTimeout(self.clipTimer);
        self.clipTimer = setTimeout(function () {
          try {
            var sf = self.selFragment(lr);
            if (sf.bb) {
              self.clipBB = sf.bb;
              self.clipText = lr.toString();
              clipMirror(sf.bb, self.clipText);
            }
          } catch (err) {}
        }, 120);
      }
    });
  });

  window.addEventListener('blur', function () { localClip.pending = false; });

  function dropClipPending(e) { if (!e.__sreOwnClip) localClip.pending = false; }
  document.addEventListener('copy', dropClipPending);
  document.addEventListener('cut', dropClipPending);

  function bbFromHTML(html) {
    if (!html) return '';
    var host;
    try { host = new DOMParser().parseFromString(html, 'text/html').body; } catch (err) { return ''; }
    if (!host) return '';
    var marked = host.querySelector('.' + CLIP_CLASS);
    if (marked) host = marked;
    if (!host.querySelector('b,i,u,s,strike,del,strong,em,div,p,blockquote,pre,ul,ol,li,table,hr,a,span')) return '';
    var all = host.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      if (isBlockEl(all[i])) return serBlocks(host, false).replace(TAIL_NL_RE, '');
    }
    var bb = '';
    for (var j = 0; j < host.childNodes.length; j++) bb += serInline(host.childNodes[j]);
    return noZw(bb).replace(TAIL_NL_RE, '');
  }

  function resolveClip(self, t, html, own) {
    var m;
    if (own) return { bb: own, verbatim: '' };
    if (html) {
      var encoded = /<!--sre-bb:([^>]+)-->/.exec(html);
      if (encoded) {
        try { return { bb: decodeURIComponent(encoded[1]), verbatim: '' }; } catch (err) {}
      }
    }
    if (html && html.indexOf(CLIP_CLASS) !== -1) return { bb: bbFromHTML(html) || t, verbatim: '' };
    if (t && self.copied && t === self.clipBB) { self.copied = false; return { bb: t, verbatim: '' }; }
    if (t && self.copied && self.clipText && (t === self.clipText || clipNorm(t) === clipNorm(self.clipText))) {
      self.copied = false;
      return { bb: self.clipBB, verbatim: '' };
    }
    if (t && ((m = clipMirrorGet(t)) || isBBSource(t))) return { bb: m || t, verbatim: m ? '' : t };
    if (html && (OUR_MARKUP.test(html) || FMT_MARKUP.test(html))) {
      var h = bbFromHTML(html);
      if (h) return { bb: h, verbatim: '' };
    }
    return null;
  }


  function codeLinesHtml(txt) {
    var lines = txt.split('\n'), html = '';
    for (var i = 0; i < lines.length; i++) {
      html += '<div class="sre-line">' + (esc(lines[i]) || '<br>') + '</div>';
    }
    return html;
  }

  function makeCodeBox(txt) {
    var box = document.createElement('div');
    box.className = 'bb_code';
    box.innerHTML = codeLinesHtml(txt);
    return box;
  }

  function renderLive(src) {
    var root = parseBB(src);
    var stack = [{ p: [], open: false }];
    function cur() { return stack[stack.length - 1]; }
    function openLine() { var t = cur(); if (!t.open) { t.p.push('<div class="sre-line">'); t.open = true; } }
    function closeLine() { var t = cur(); if (t.open) { t.p.push('</div>'); t.open = false; } }
    function plainText(v) {
      var parts = v.split('\n');
      for (var i = 0; i < parts.length; i++) {
        if (i > 0) closeLine();
        if (i === parts.length - 1 && parts[i] === '') break;
        openLine();
        cur().p.push(esc(parts[i]));
      }
    }
    function adjList(n, i) {
      var p = n.children[i - 1], nx = n.children[i + 1];
      return (p && p.t === 'el' && (p.name === 'list' || p.name === 'olist')) ||
             (nx && nx.t === 'el' && (nx.name === 'list' || nx.name === 'olist'));
    }
    function renderListNode(n) {
      var ordered = n.name === 'olist' || n.arg === '1';
      return (ordered ? '<ol class="bb_ol">' : '<ul class="bb_ul">') + inlineKids(n) + (ordered ? '</ol>' : '</ul>');
    }
    function inlineKids(n) {
      var s = '';
      var skipNl = n.name === 'list' || n.name === 'olist' || n.name === 'tr' || n.name === 'table';
      for (var c = 0; c < n.children.length; c++) {
        var ch = n.children[c];
        if (ch.t === 'text') {
          if (skipNl && /^\n+$/.test(ch.v)) continue;
          var v = ch.v;
          if (adjList(n, c)) v = v.replace(/^\n+/, '').replace(TAIL_NL_RE, '');
          if (v === '') continue;
          s += escBr(v);
          continue;
        }
        s += inline(ch);
      }
      return s;
    }
    function inline(n) {
      if (n.name === 'list' || n.name === 'olist') return renderListNode(n);
      var kids = inlineKids(n);
      switch (n.name) {
        case 'b': return '<b>' + kids + '</b>';
        case 'i': return '<i>' + kids + '</i>';
        case 'u': return '<u class="bb_underline">' + kids + '</u>';
        case 'strike': return '<span class="bb_strike">' + kids + '</span>';
        case 'spoiler': return '<span class="bb_spoiler">' + kids + '</span>';
        case 'noparse': return '<span class="bb_noparse">' + escBr(rawInner(n)) + '</span>';
        case 'url': {
          var href = safeUrl(n.arg != null ? n.arg : rawInner(n));
          if (!href) return kids || esc(n.arg || '');
          return '<a class="bb_link" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + (kids || esc(href)) + '</a>';
        }
        case '*': return '<li>' + kids + '</li>';
        case 'tr': return '<tr>' + kids + '</tr>';
        case 'th': return '<th class="bb_table_th">' + (kids || '<br>') + '</th>';
        case 'td': return '<td class="bb_table_td">' + (kids || '<br>') + '</td>';
        default: return kids;
      }
    }
    function renderChildren(kids) {
      stack.push({ p: [], open: false });
      var prevBlock = false;
      for (var c = 0; c < kids.length; c++) {
        var ch = kids[c];
        if (ch.t === 'text') {
          var v = ch.v;
          if (prevBlock && v.charAt(0) === '\n') v = v.slice(1);
          prevBlock = false;
          if (v) plainText(v);
        } else if (BLOCK_TAGS[ch.name]) { closeLine(); cur().p.push(block(ch)); prevBlock = true; }
        else { openLine(); cur().p.push(inline(ch)); prevBlock = false; }
      }
      closeLine();
      return stack.pop().p.join('');
    }
    function blockKids(n) {
      var kids = n.children.slice();
      if (kids.length && kids[0].t === 'text' && kids[0].v.charAt(0) === '\n') {
        kids[0] = { t: 'text', v: kids[0].v.slice(1) };
      }
      var lastK = kids[kids.length - 1];
      if (kids.length && lastK.t === 'text' && lastK.v.charAt(lastK.v.length - 1) === '\n') {
        kids[kids.length - 1] = { t: 'text', v: lastK.v.slice(0, -1) };
      }
      return renderChildren(kids);
    }
    function block(n) {
      switch (n.name) {
        case 'h1': return '<div class="bb_h1">' + blockKids(n) + '</div>';
        case 'h2': return '<div class="bb_h2">' + blockKids(n) + '</div>';
        case 'h3': return '<div class="bb_h3">' + blockKids(n) + '</div>';
        case 'quote':
          return '<blockquote class="bb_blockquote"' + (n.arg ? ' data-author="' + esc(n.arg) + '"' : '') + '>' +
            (n.arg ? '<div class="bb_quoteauthor">' + esc(L('引用自 ' + n.arg + '：', 'Originally posted by ' + n.arg + ':')) + '</div>' : '') +
            blockKids(n) + '</blockquote>';
        case 'code': {
          var innerCode = blockKids(n);
          if (!innerCode) innerCode = '<div class="sre-line"><br></div>';
          return '<div class="bb_code">' + innerCode + '</div>';
        }
        case 'list':
        case 'olist':
          return renderListNode(n);
        case 'table': {
          var at = n.attrs || '';
          var nb = /noborder=1/.test(at);
          var eq = /equalcells=1/.test(at);
          var cells = inlineKids(n);
          if (nb) cells = cells.replace(/class="bb_table_(th|td)"/g, 'class="bb_table_$1" style="border:none;"');
          return '<table class="bb_table"' + (at ? ' data-sre-attrs="' + esc(at) + '"' : '') +
            (eq ? ' style="width:100%;table-layout:fixed;"' : '') + '><tbody>' + cells + '</tbody></table>';
        }
        case 'hr': return '<hr class="bb_hr">';
        default: return inlineKids(n);
      }
    }
    return renderChildren(root.children) || '<div class="sre-line"><br></div>';
  }

  var BLOCK_ELEMENT = { DIV: 1, P: 1, BLOCKQUOTE: 1, UL: 1, OL: 1, TABLE: 1, HR: 1, TD: 1, TH: 1, PRE: 1, H1: 1, H2: 1, H3: 1 };
  var HEADING_CLASS = ['bb_h1', 'bb_h2', 'bb_h3'];
  var BLOCK_CLASS = HEADING_CLASS.concat(['bb_code', 'sre-line']);
  var STYLE_ELEMENT = {
    B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, STRIKE: 1, DEL: 1,
    BLOCKQUOTE: 1, LI: 1, UL: 1, OL: 1, TABLE: 1, TBODY: 1, TR: 1, TD: 1, TH: 1
  };
  var STYLE_CLASS = ['bb_underline', 'bb_strike', 'bb_spoiler', 'bb_noparse', 'bb_blockquote']
    .concat(HEADING_CLASS, ['bb_code']);

  var INLINE_SEL = { b: 'b,strong', i: 'i,em', u: 'u,.bb_underline', strike: 's,strike,del,.bb_strike', spoiler: '.bb_spoiler' };
  var LINE_SEL = '.sre-line, li, td, th';
  var HEAD_SEL = '.sre-line, div.bb_h1, div.bb_h2, div.bb_h3';
  var REPAIR_SEL = HEAD_SEL + ', .bb_blockquote, table.bb_table, .bb_ul, .bb_ol, .bb_code';

  function hasAnyCls(e, names) {
    for (var i = 0; i < names.length; i++) if (hasCls(e, names[i])) return true;
    return false;
  }

  function isEmptyBox(e) {
    return noZw(e.textContent) === '';
  }

  function isBlockEl(e) {
    return !!e && e.nodeType === 1 && (BLOCK_ELEMENT[e.tagName] === 1 || hasAnyCls(e, BLOCK_CLASS));
  }

  function isStyleCarrier(e) {
    if (!e || e.nodeType !== 1) return false;
    if (STYLE_ELEMENT[e.tagName] === 1) return true;
    if (e.tagName === 'A') return hasCls(e, 'bb_link');
    return hasAnyCls(e, STYLE_CLASS);
  }

  function styleChain(r, live) {
    var chain = [];
    var n = r.commonAncestorContainer;
    if (n && n.nodeType === 3) n = n.parentNode;
    while (n && n !== live) {
      if (isStyleCarrier(n)) chain.push(n);
      n = n.parentNode;
    }
    return chain;
  }

  function emptyLine(gap) {
    var d = lineEl();
    if (gap) d.className = 'sre-line sre-gap';
    d.innerHTML = '<br>';
    return d;
  }

  function ensureBr(el) {
    if (!el.childNodes.length || isEmptyBox(el)) el.innerHTML = '<br>';
  }

  function applySel(r) {
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function fitLimit(ta, t, sel) {
    if (!(ta.maxLength > 0)) return t;
    var room = ta.maxLength - (ta.value.length - (sel || 0));
    return room > 0 ? t.slice(0, room) : '';
  }

  function isLine(n) {
    return hasCls(n, 'sre-line');
  }

  function isHeadingBox(n) {
    if (!n || n.nodeType !== 1 || styledKind(n)) return hasAnyCls(n, HEADING_CLASS);
    return n.tagName === 'DIV' || n.tagName === 'P';
  }

  function styledKind(b) {
    if (!b || b.nodeType !== 1) return '';
    var tag = b.tagName;
    if (tag === 'BLOCKQUOTE' || hasCls(b, 'bb_blockquote')) return 'quote';
    if (hasCls(b, 'bb_code')) return 'code';
    if (hasAnyCls(b, HEADING_CLASS)) return 'heading';
    if (tag === 'UL' || tag === 'OL') return 'list';
    return '';
  }

  function isBlankLine(n) {
    if (!n || n.nodeType !== 1) return false;
    var tag = n.tagName;
    return tag === 'BR' || tag === 'DIV' || tag === 'P' || tag === 'LI' || hasCls(n, 'sre-line');
  }

  function serInline(node) {
    if (node.nodeType === 3) return noZw(node.nodeValue);
    if (node.nodeType !== 1) return '';
    var e = node, tag = e.tagName;
    if (tag === 'BR') {
      var p = e.parentNode;
      if (p && p.childNodes.length === 1) return '';
      if (p && isBlockEl(p) && (!e.previousSibling || !e.nextSibling)) return '';
      return '\n';
    }
    var kids = '';
    for (var i = 0; i < e.childNodes.length; i++) kids += serInline(e.childNodes[i]);
    if (tag === 'B' || tag === 'STRONG') return wrapBB('b', kids);
    if (tag === 'I' || tag === 'EM') return wrapBB('i', kids);
    if (tag === 'U' || hasCls(e, 'bb_underline')) return wrapBB('u', kids);
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || hasCls(e, 'bb_strike')) return wrapBB('strike', kids);
    if (hasCls(e, 'bb_spoiler')) return wrapBB('spoiler', kids);
    if (hasCls(e, 'bb_noparse')) return '[noparse]' + e.innerText + '[/noparse]';
    if (tag === 'A' && kids) {
      var href = safeUrl(e.getAttribute('href') || '');
      if (href) return '[url=' + href + ']' + kids + '[/url]';
    }
    if (tag === 'DIV' || tag === 'P') return kids + '\n';
    return kids;
  }

  function serBlocks(container, skipTrailingEmpty) {
    var out = '';
    var count = container.childNodes.length;
    if (skipTrailingEmpty && count) {
      var tail = container.childNodes[count - 1];
      if (isLine(tail) && isEmptyBox(tail)) count--;
    }
    for (var i = 0; i < count; i++) {
      var n = container.childNodes[i];
      if (n.nodeType === 3) { out += n.nodeValue + '\n'; continue; }
      if (n.nodeType !== 1) continue;
      if (hasCls(n, 'bb_quoteauthor')) continue;
      if (hasCls(n, 'sre-gap') && isEmptyBox(n)) continue;
      if (n.tagName === 'BR') {
        if (n.previousSibling && n.nextSibling) out += '\n';
        continue;
      }
      out += serBlock(n);
    }
    return out;
  }

  function serBlock(e) {
    var tag = e.tagName;
    if (tag === 'HR' || hasCls(e, 'bb_hr')) return '[hr][/hr]\n';
    var h = hasCls(e, 'bb_h1') ? 1 : hasCls(e, 'bb_h2') ? 2 : hasCls(e, 'bb_h3') ? 3 : 0;
    if (!h && /^H[1-3]$/.test(tag)) h = +tag.charAt(1);
    if (h) return '[h' + h + ']' + serBlocks(e).replace(/\n$/, '') + '[/h' + h + ']\n';
    if (tag === 'BLOCKQUOTE' || hasCls(e, 'bb_blockquote')) {
      var au = e.getAttribute('data-author');
      return '[quote' + (au ? '=' + au : '') + ']' + serBlocks(e).replace(/\n$/, '') + '[/quote]\n';
    }
    if (hasCls(e, 'bb_code') || tag === 'PRE') {
      var ls = e.children.length ? e.children : [e];
      var lines = [];
      for (var ci = 0; ci < ls.length; ci++) {
        var cln = ls[ci];
        if (cln.tagName === 'BR') continue;
        var lineStr = '';
        for (var cj = 0; cj < cln.childNodes.length; cj++) lineStr += serInline(cln.childNodes[cj]);
        lines.push(lineStr);
      }
      while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      return '[code]' + lines.join('\n') + '[/code]\n';
    }
    function serLiContent(li) {
      var out = '';
      for (var j = 0; j < li.childNodes.length; j++) {
        var cn = li.childNodes[j];
        if (cn.nodeType === 1 && (cn.tagName === 'UL' || cn.tagName === 'OL')) out += serBlock(cn);
        else out += serInline(cn);
      }
      out = out.replace(TAIL_NL_RE, '');
      return out.replace(LI_AFTER_TEXT, '$1\n$2').replace(LI_BEFORE_TEXT, '$1\n$2');
    }
    if (tag === 'UL' || tag === 'OL') {
      var lt = tag === 'OL' ? 'olist' : 'list';
      var s = '[' + lt + ']\n';
      for (var i = 0; i < e.children.length; i++) {
        var li = e.children[i];
        if (li.tagName !== 'LI') continue;
        s += '[*]' + serLiContent(li) + '\n';
      }
      return s + '[/' + lt + ']\n';
    }
    if (tag === 'TABLE') {
      var at = e.getAttribute('data-sre-attrs') || '';
      var s2 = '[table' + (at ? ' ' + at : '') + ']\n';
      var rows = e.querySelectorAll('tr');
      for (var r = 0; r < rows.length; r++) {
        s2 += '[tr]';
        var cells = rows[r].children;
        for (var k = 0; k < cells.length; k++) {
          var cell = cells[k];
          var ct = cell.tagName === 'TH' ? 'th' : 'td';
          var ci = '';
          for (var q = 0; q < cell.childNodes.length; q++) ci += serInline(cell.childNodes[q]);
          s2 += '[' + ct + ']' + ci + '[/' + ct + ']';
        }
        s2 += '[/tr]\n';
      }
      return s2 + '[/table]\n';
    }
    if (tag === 'DIV' && e.querySelector('div')) return serBlocks(e);
    if (INLINE_TAGS[tag]) return serInline(e) + '\n';
    var inner2 = '';
    for (var m = 0; m < e.childNodes.length; m++) inner2 += serInline(e.childNodes[m]);
    return inner2 + '\n';
  }

  // ---- live 光标 ↔ textarea 源码光标映射（原生对话框按其 selectionStart 插入内容） ----
  var CLOSE_MARKS = { B: 4, STRONG: 4, I: 4, EM: 4, U: 4, BLOCKQUOTE: 8, H1: 5, H2: 5, H3: 5, PRE: 7, UL: 7, OL: 8, TABLE: 8 };

  function closeMarkLen(el) {
    if (hasCls(el, 'bb_strike')) return 9;
    if (hasCls(el, 'bb_spoiler')) return 10;
    if (hasCls(el, 'bb_underline')) return 4;
    return CLOSE_MARKS[el.tagName] || 0;
  }

  function blockHasStuff(n) {
    if (!n) return false;
    if (n.nodeType === 3) return noZw(n.nodeValue).trim() !== '';
    if (n.nodeType !== 1) return false;
    if (hasCls(n, 'sre-gap') || hasCls(n, 'bb_quoteauthor')) return false;
    if (n.tagName === 'BR') return false;
    if (n.tagName === 'HR' || hasCls(n, 'bb_hr')) return true;
    if (n.querySelector && n.querySelector('hr,img,table,ul,ol,blockquote,.bb_code')) return true;
    return noZw(n.textContent || '').trim() !== '';
  }

  // 两版源码的最小差异：插入位置与插入文本
  function diffInsert(a, b) {
    if (a === b) return null;
    var max = Math.min(a.length, b.length), p = 0;
    while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
    var s = 0;
    while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
    return { at: p, text: b.slice(p, b.length - s) };
  }

  // 注入样式：工具条、弹窗、表格选择器、预览渲染的 CSS
  var ACCENT_BLUE = '#1a9fff';
  var PANEL_BG = '#25282d';
  var PANEL_SHADOW = '0 16px 48px rgba(0,0,0,.7)';
  var PANEL_MUTED = '#8b929a';
  var FIELD_BG = 'rgba(0,0,0,.2)';
  var FIELD_BEVEL = '1px 1px 0 0 rgba(91,133,170,.35)';

  var SVG_OPEN = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">';
  var ICON_SPOILER = SVG_OPEN + '<path d="M0.9 8S3.6 4.2 8 4.2 15.1 8 15.1 8s-3.1 3.8-7.1 3.8S0.9 8 0.9 8z"/><circle cx="8" cy="8" r="1.8"/><line x1="2.4" y1="13.4" x2="13.6" y2="2.6"/></svg>';
  var ICON_HR = SVG_OPEN + '<line x1="0.9" y1="8" x2="15.1" y2="8"/></svg>';
  var ICON_UL = SVG_OPEN + '<circle cx="1.9" cy="2" r="1.7" fill="currentColor" stroke="none"/><circle cx="1.9" cy="8" r="1.7" fill="currentColor" stroke="none"/><circle cx="1.9" cy="14" r="1.7" fill="currentColor" stroke="none"/><line x1="5.9" y1="2" x2="15.1" y2="2"/><line x1="5.9" y1="8" x2="15.1" y2="8"/><line x1="5.9" y1="14" x2="15.1" y2="14"/></svg>';
  var ICON_OL = SVG_OPEN + '<text x="0.4" y="4.6" font-size="6.2" font-weight="600" fill="currentColor" stroke="none" font-family="Helvetica,Arial,sans-serif">1</text><text x="0.4" y="10.2" font-size="6.2" font-weight="600" fill="currentColor" stroke="none" font-family="Helvetica,Arial,sans-serif">2</text><text x="0.4" y="15.8" font-size="6.2" font-weight="600" fill="currentColor" stroke="none" font-family="Helvetica,Arial,sans-serif">3</text><line x1="5.9" y1="2.4" x2="15.1" y2="2.4"/><line x1="5.9" y1="8" x2="15.1" y2="8"/><line x1="5.9" y1="13.6" x2="15.1" y2="13.6"/></svg>';
  var ICON_QUOTE = SVG_OPEN + '<rect x="0.9" y="2.9" width="14.2" height="10.2" rx="1.5"/><line x1="4.2" y1="6.2" x2="4.2" y2="9.8"/><line x1="7" y1="6.2" x2="12.6" y2="6.2"/><line x1="7" y1="9.8" x2="12.6" y2="9.8"/></svg>';
  var ICON_TABLE = SVG_OPEN + '<rect x="0.9" y="2.9" width="14.2" height="10.2" rx="1"/><line x1="0.9" y1="7" x2="15.1" y2="7"/><line x1="5.6" y1="7" x2="5.6" y2="13.1"/><line x1="10.4" y1="7" x2="10.4" y2="13.1"/></svg>';
  var ICON_LINK = SVG_OPEN + '<line x1="6.2" y1="8" x2="9.8" y2="8"/><path d="M9.8 4.5h1.6a3.5 3.5 0 0 1 0 7H9.8"/><path d="M6.2 4.5H4.6a3.5 3.5 0 0 0 0 7h1.6"/></svg>';
  var ICON_CODE = SVG_OPEN + '<path d="M5.6 2.6 1 8l4.6 5.4"/><path d="M10.4 2.6 15 8l-4.6 5.4"/></svg>';
  function steamChevron(down) {
    var d = down
      ? 'M3.5 4.5 L8 9 L12.5 4.5 M3.5 9.5 L8 14 L12.5 9.5'
      : 'M3.5 11.5 L8 7 L12.5 11.5 M3.5 6.5 L8 2 L12.5 6.5';
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + d + '"/></svg>';
  }
  var ICON_EXPAND = steamChevron(true);
  var ICON_COLLAPSE = steamChevron(false);
  var EXPAND_TITLES = [L('展开编辑（Esc 退出）', 'Expand editor (Esc to exit)'), L('收起编辑（Esc）', 'Collapse editor (Esc)')];

  // 社区页（评测与指南同域）的预览/撰写按钮沿用指南区样式，商店页保留原来的深蓝标签
  var COMMUNITY_UI = location.hostname === 'steamcommunity.com';

  var CHROME_CSS = [
    '.sre-col{box-sizing:border-box;position:relative;}',
    '.sre-wrap{position:relative;margin-top:6px;}',
    // 状态发布页：编辑栏放到 .blotter_status_submit_ctn 左侧，与原生控件同排居中对齐
    '.blotter_status_submit_ctn.sre-status-ctn{display:flex !important;flex-direction:row-reverse;align-items:center;flex-wrap:nowrap;}',
    '.blotter_status_submit_ctn.sre-status-ctn>*:not(.sre-status-wrap){float:none !important;flex:0 0 auto;}',
    '.sre-status-wrap{flex:1 1 auto;min-width:0;margin-top:0;margin-right:8px;box-sizing:border-box;overflow:hidden;}',
    // 按钮行与「添加游戏标签」同高；经典滚动条会占高度，向下溢出显示在按钮行下方，不挤压按钮也不撑高底行
    '.sre-status-wrap .sre-bar{height:24px;position:relative;overflow-x:auto;overflow-y:hidden;}',
    '.sre-status-wrap .sre-bar a.btnv6_blue_hoverfade:not(.sre-tab):not(.sre-mode){flex:0 0 24px;min-width:24px;width:24px;height:100%;}',
    '.sre-status-wrap .sre-tabs{height:100%;flex:0 0 auto;}',
    '.sre-bar{display:flex;align-items:center;flex-wrap:nowrap;gap:2px;overflow-x:auto;}',
    '.sre-bar a.btnv6_blue_hoverfade:not(.sre-tab):not(.sre-mode){flex:1 1 0;min-width:34px;height:24px;padding:0;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;}',
    '.sre-bar a.btnv6_blue_hoverfade:not(.sre-tab):not(.sre-mode) span{display:flex;align-items:center;justify-content:center;width:16px;height:16px;padding:0;font-size:13px;line-height:1;}',
    '.sre-bar a.sre-btn[data-sre-block].sre-off{opacity:.35;cursor:default;}',
    '.sre-tabs,.sre-modes{display:inline-flex;align-items:stretch;box-sizing:border-box;border-radius:2px;overflow:hidden;}',
    '.sre-tabs{height:24px;margin-right:0;flex:0 0 auto;}',
    '.sre-modes{height:30px;gap:0;flex:0 0 auto;max-width:220px;}',
    '.sre-bar:not(.sre-guide) .sre-modes{height:24px;}',
    '.sre-bar a.sre-tab,.sre-bar a.sre-mode{position:relative;margin:0;border:0;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;cursor:pointer;text-decoration:none;}',
    '.sre-bar a.sre-tab{flex:0 0 auto;height:100%;padding:0 13px;font-size:13px;line-height:1;}',
    '.sre-bar a.sre-tab > span{display:inline-flex;align-items:center;justify-content:center;}',
    '.sre-bar a.sre-tab:not(.sre-active){color:#67c1f5;background:#243a4f;}',
    '.sre-bar a.sre-tab:not(.sre-active):hover{color:#fff;background:#417a9b;background:linear-gradient(-60deg,#417a9b 5%,#67c1f5 95%);}',
    '.sre-bar a.sre-tab.sre-active{color:#67c1f5;background:rgba(103,193,245,.2);}',
    '.sre-bar a.sre-mode{flex:0 0 auto;padding:1px;border-radius:2px;color:#67c1f5;background:rgba(0,0,0,.5);}',
    '.sre-bar a.sre-mode > span{padding:0 5px;font-size:12px;line-height:20px;border-radius:2px;background:transparent;}',
    '.sre-bar:not(.sre-guide) a.sre-mode{height:24px;padding:0 13px;border-radius:0;}',
    '.sre-bar:not(.sre-guide) a.sre-mode > span{padding:0;font-size:13px;line-height:1;border-radius:0;}',
    '.sre-bar a.sre-mode:not(.sre-active):hover{color:#fff;background:rgba(102,192,244,.4);}',
    '.sre-bar:not(.sre-guide) a.sre-mode:not(.sre-active):hover{color:#fff !important;background:#417a9b;background:linear-gradient(-60deg,#417a9b 5%,#67c1f5 95%);}',
    '.sre-bar a.sre-mode.sre-active{color:#fff !important;background:rgba(102,192,244,.2);}',
    '.sre-bar a.sre-tab.sre-active::after,.sre-bar a.sre-mode.sre-active::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;background:' + ACCENT_BLUE + ';pointer-events:none;}',
    // 个人资料编辑页概要框：按钮等分撑满表情按钮所在行，并与表情按钮同高（高度由 alignStatusBar 对齐）
    '.sre-summary-ctn{display:flex !important;flex-direction:row-reverse;align-items:center;flex-wrap:nowrap;}',
    '.sre-summary-ctn>*:not(.sre-status-wrap){flex:0 0 auto;}',
    '.sre-summary-ctn .sre-bar{height:auto;}',
    '.sre-summary-ctn .sre-bar a.btnv6_blue_hoverfade:not(.sre-tab):not(.sre-mode){flex:1 1 0;min-width:28px;width:auto;height:100%;border-radius:2px;}',
    '.sre-summary-ctn .sre-bar .sre-tabs,.sre-summary-ctn .sre-bar .sre-modes{height:100%;flex:0 0 auto;max-width:none;}',
    '.sre-summary-ctn .sre-bar .sre-modes a.sre-mode{height:100%;padding:0 12px;border-radius:2px;}',
    '.sre-summary-ctn .sre-bar .sre-modes a.sre-mode > span{padding:0;font-size:13px;line-height:1;border-radius:0;}',
    '.sre-bar a.sre-btn svg,.sre-bar a.sre-btn img{display:block;width:16px;height:16px;flex:0 0 auto;}',
    '.sre-bar a.sre-btn .sre-mask{display:block;width:16px;height:16px;flex:0 0 auto;font-style:normal;background-color:currentColor;}',
    '.sre-bar.sre-guide{flex:1 1 auto;flex-wrap:nowrap;gap:4px 3.5px;overflow-x:visible;}',
    '.sre-bar.sre-guide>a{flex:0 0 auto;}',
    '.sre-bar.sre-guide a.sre-btn{display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:24px;height:30px;padding:4px;}',
    '.sre-bar.sre-guide a.sre-btn > span{color:#acacac;display:flex;align-items:center;justify-content:center;width:16px;height:16px;padding:0;font-size:13px;line-height:1;}',
    '.sre-live{outline:none;overflow:auto;word-wrap:break-word;white-space:pre-wrap;cursor:text;}',
    '.sre-live .sre-line{min-height:1em;}',
    '.sre-live .sre-gap{min-height:.55em;line-height:.55em;}',
    '.sre-live .bb_ul,.sre-live .bb_ol{margin:6px 0;padding-left:22px;}',
    '.sre-live .bb_code{white-space:pre-wrap;}',
    '.sre-live .bb_table{border-collapse:collapse;margin:6px 0;}',
    '.sre-live .bb_table_th,.sre-live .bb_table_td{border:1px solid #4c5c68;padding:4px 8px;}',
    '.sre-live .bb_link{cursor:text;}',
    '.sre-live .bb_blockquote{display:block;width:-webkit-fit-content;width:fit-content;min-width:6em;max-width:100%;box-sizing:border-box;cursor:text;-webkit-user-select:text;user-select:text;}',
    '.sre-expanded .sre-live{height:auto !important;}',
    '.sre-hint{position:fixed;z-index:2147483000;white-space:nowrap;pointer-events:none;animation:sre-hint-out .35s ease 1.05s forwards;}',
    '@keyframes sre-hint-out{to{opacity:0;transform:translateY(-2px);}}',
    '.sre-dlg-mask{position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.75);}',
    '.sre-dlg{width:400px;max-width:calc(100% - 32px);box-sizing:border-box;padding:24px 24px 20px;background:' + PANEL_BG + ';border-radius:2px;box-shadow:' + PANEL_SHADOW + ';}',
    '.sre-dlg-field{margin-top:18px;}',
    '.sre-dlg-field:first-child{margin-top:0;}',
    '.sre-dlg-label{display:block;margin-bottom:8px;color:' + PANEL_MUTED + ';font-size:12px;font-weight:600;letter-spacing:.5px;text-transform:uppercase;}',
    '.sre-dlg-input{display:block;width:100%;height:32px;box-sizing:border-box;padding:0 10px;background:' + FIELD_BG + ';border:1px solid #000;border-radius:3px;outline:none;color:#c6d4df;font-size:13px;font-family:inherit;box-shadow:' + FIELD_BEVEL + ';}',
    '.sre-dlg-input:focus{border-color:#67c1f5;box-shadow:1px 1px 0 0 rgba(103,193,245,.6);}',
    '.sre-dlg-err{display:none;margin-top:8px;color:#ff7b51;font-size:12px;}',
    '.sre-dlg-err-on{display:block;}',
    '.sre-dlg-btns{display:flex;align-items:center;justify-content:flex-end;gap:12px;margin-top:28px;}',
    '.sre-dlg-btn{display:inline-flex;align-items:center;justify-content:center;min-width:110px;height:32px;padding:0 18px;box-sizing:border-box;border:none;border-radius:2px;color:#fff;font-size:14px;font-weight:500;font-family:inherit;cursor:pointer;text-decoration:none;line-height:1;}',
    '.sre-dlg-btn span{padding:0;}',
    '.sre-dlg-cancel{background:#3d4450;}',
    '.sre-dlg-cancel:hover{background:#4a525f;}',
    '.sre-dlg-cancel:active{background:#333a44;}',
    '.sre-dlg-ok{background:' + ACCENT_BLUE + ';}',
    '.sre-dlg-ok:hover{background:#4db2ff;}',
    '.sre-dlg-ok:active{background:#0f8ae8;}',
    '.sre-grid-pop{position:absolute;z-index:2147483001;background:' + PANEL_BG + ';border-radius:2px;box-shadow:' + PANEL_SHADOW + ';}',
    '.sre-grid-body{padding:10px 10px 6px;}',
    '.sre-grid{display:grid;gap:2px;}',
    '.sre-grid-cell{width:14px;height:14px;box-sizing:border-box;background:' + FIELD_BG + ';border:1px solid #000;box-shadow:' + FIELD_BEVEL + ';cursor:pointer;}',
    '.sre-grid-cell.sre-grid-on{background:' + ACCENT_BLUE + ';border-color:' + ACCENT_BLUE + ';box-shadow:none;}',
    '.sre-grid-size{margin-top:6px;line-height:1;text-align:center;color:' + PANEL_MUTED + ';font-size:12px;}',
  ];

  var BB_FALLBACK_CSS = [
    'div.bb_h1{display:block;font-size:20px;line-height:23px;color:#5aa9d6;font-weight:normal;margin-bottom:10px;clear:both;}',
    'div.bb_h2{display:block;font-size:18px;line-height:21px;color:#5aa9d6;font-weight:400;margin:8px 0 6px;clear:both;}',
    'div.bb_h3{display:block;font-size:16px;line-height:19px;color:#5aa9d6;font-weight:300;margin:8px 0 6px;clear:both;}',
    'div.bb_quoteauthor{font-size:92%;font-style:italic;}',
    'blockquote.bb_blockquote{border:1px solid #56707f;border-radius:3px;padding:12px;margin:8px;font-size:92%;word-break:break-word;}',
    'div.bb_code{border:1px solid #535354;border-radius:3px;padding:12px;margin:8px;font-size:11px;font-family:Consolas,monospace;white-space:pre-wrap;overflow-x:auto;}',
    'span.bb_spoiler{color:#000;background-color:#000;padding:0 8px;}',
    'span.bb_spoiler:hover{color:#fff;}',
    'span.bb_strike{text-decoration:line-through;}',
    '.bb_ul > li{list-style-position:outside;list-style-type:disc;}',
    '.bb_ul,.bb_ol{margin:6px 0;padding-left:22px;}',
    '.bb_link{color:#67c1f5;text-decoration:none;}',
    '.bb_link:hover{text-decoration:underline;}',
  ];

  function injectCss(text, id) {
    if (document.getElementById(id)) return;
    var s = document.createElement('style');
    s.id = id;
    s.textContent = text;
    (document.head || document.documentElement).appendChild(s);
  }

  function pageHasBBCss() {
    var p = document.createElement('span');
    p.className = 'bb_spoiler';
    p.style.cssText = 'position:absolute;visibility:hidden;';
    document.body.appendChild(p);
    var bg = '';
    try { bg = getComputedStyle(p).backgroundColor; } catch (e) {}
    p.remove();
    return bg === 'rgb(0, 0, 0)';
  }

  // 样式按需注入
  var cssReady = false;
  function ensureCss() {
    if (cssReady) return;
    cssReady = true;
    injectCss(CHROME_CSS.join('\n'), 'sre-chrome-css');
    if (!pageHasBBCss()) injectCss(BB_FALLBACK_CSS.join('\n'), 'sre-bb-css');
  }

  // 指南章节编辑页适配（图标、原生控件替换等）

  var NATIVE_REPLACED = /BBCode_|ShowURLDialog|FormattingHelpPopup/;
  var ICON_PX = 16;
  var GUIDE_ICON = {
    h1: 'format_header1.png',
    h2: 'format_header2.png',
    h3: 'format_header3.png',
    b: 'format_bold.png',
    u: 'format_underline.png',
    i: 'format_italic.png',
    strike: 'format_strike.png',
    link: 'format_link.png',
    list: 'format_bullet.png'
  };

  var TINT_BOX = { b: 14, u: 14 };

  function guideIcon(key, tint) {
    var url = GUIDE_ICON_BASE + GUIDE_ICON[key];
    if (!tint) return '<img src="' + url + '">';
    var box = TINT_BOX[key] || ICON_PX;
    var mask = 'url(' + url + ') no-repeat center/' + box + 'px ' + box + 'px';
    return '<i class="sre-mask" style="-webkit-mask:' + mask + ';mask:' + mask + '"></i>';
  }

  function guideControls(ta) {
    var box = ta.closest ? ta.closest('#EditGuideSubSectionContents') : null;
    return box ? box.querySelector('.editGuideSubSectionControls') : null;
  }


  var CACHE_PREFIX = 'sre_draft_';
  var DRAFT_TTL = 7 * 24 * 3600 * 1000;

  function cacheKey(ta) {
    var id = ta.id || 'i' + Math.max(0, idxOf(document.querySelectorAll('.editGuideSubSectionDescField'), ta));
    var scope = guideControls(ta) ? location.search : '';
    return CACHE_PREFIX + location.hostname + location.pathname + scope + '#' + id;
  }

  function shown(el) {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    var cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  function boxOpen(ta) {
    return shown(ta) || shown(ta.__sre && ta.__sre.live);
  }

  function dropDraft(key) {
    try {
      if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
      else GM_setValue(key, '');
    } catch (e) {}
  }

  function draftFresh(raw) {
    if (!raw) return false;
    try {
      var o = JSON.parse(raw);
      return !!(o && o.v && Date.now() - (o.t || 0) <= DRAFT_TTL);
    } catch (e) {
      return false;
    }
  }

  function saveDraft(ta) {
    try {
      if (!boxOpen(ta)) return;
      if (document.querySelector('.review_posted_ctn')) return;
      var v = ta.value;
      if (!v || !v.trim()) {
        dropDraft(cacheKey(ta));
        return;
      }
      GM_setValue(cacheKey(ta), JSON.stringify({ v: v, t: Date.now() }));
    } catch (e) {}
  }

  function discardDraft(ta) {
    try { dropDraft(cacheKey(ta)); } catch (e) {}
    ta.__srePendingDraft = '';
  }

  function loadDraft(ta) {
    try {
      var raw = GM_getValue(cacheKey(ta), '');
      if (!raw) return null;
      var obj = null;
      try { obj = JSON.parse(raw); } catch (err) { obj = null; }
      if (!obj || !obj.v) { dropDraft(cacheKey(ta)); return null; }
      if (Date.now() - (obj.t || 0) > DRAFT_TTL) { dropDraft(cacheKey(ta)); return null; }
      return obj.v;
    } catch (e) {
      return null;
    }
  }

  // 启动时清掉过期/损坏的草稿，避免存储只增不减
  function gcDrafts() {
    try {
      if (typeof GM_listValues !== 'function') return;
      var keys = GM_listValues();
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].indexOf(CACHE_PREFIX) !== 0) continue;
        if (!draftFresh(GM_getValue(keys[i], ''))) dropDraft(keys[i]);
      }
    } catch (e) {}
  }

  Enhancer.prototype.notifyRestored = function (before) {
    this.baseline = before;
    this.notifyChanged(this.ta.value);
    try { this.ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
  };

  function flushPending(ta) {
    var d = ta.__srePendingDraft;
    if (!d || !ta.__sre || ta.value.trim()) return;
    if (!boxOpen(ta)) return;
    ta.value = d;
    ta.__srePendingDraft = '';
    ta.__sre.notifyRestored('');
  }

  function flushDrafts() {
    for (var i = instances.length - 1; i >= 0; i--) {
      var t = instances[i].ta;
      if (t && t.isConnected && t.__sreFlush) t.__sreFlush();
    }
  }

  // 状态发布页底部的操作行（与「添加游戏标签 / 表情 / 发布」同行）
  function findStatusSubmitCtn(ta) {
    if (!ta || !ta.parentElement) return null;
    if (ta.id !== 'blotter_statuspost_textarea' && ta.getAttribute('name') !== 'status_text') return null;
    var n = ta.parentElement;
    for (var d = 0; n && d < 6; d++, n = n.parentElement) {
      if (n.id === 'modalContent') return null;
      if (n.classList && n.classList.contains('blotter_status_submit_ctn')) return n;
      var c = n.querySelector && n.querySelector('.blotter_status_submit_ctn');
      if (c) return c;
    }
    return null;
  }

  // 个人资料编辑页（/profiles|/id/xxx/edit/info）的「概要」框：React 受控 textarea + 行内表情按钮
  // 结构：div > textarea[name="summary"] + div(row-reverse flex，内含表情按钮)
  function isProfileSummary(ta) {
    return !!(ta && ta.tagName === 'TEXTAREA' && ta.getAttribute('name') === 'summary' &&
      /\/edit\/info\/?$/i.test(location.pathname));
  }

  function findSummaryRow(ta) {
    if (!isProfileSummary(ta) || !ta.parentElement) return null;
    var kids = ta.parentElement.children;
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (c === ta || c.tagName !== 'DIV') continue;
      if (c.querySelector('button')) return c;
    }
    return null;
  }

  // Enhancer 编辑器实例：接管 textarea，构建工具条与实时预览区
  function Enhancer(textarea) {
    this.ta = textarea;
    this.mode = 'live';
    this.composing = false;
    this.clipBB = '';
    this.clipText = '';
    this.controls = guideControls(textarea);
    this.guide = !!this.controls;
    this.profileSummary = isProfileSummary(textarea);
    this.baseline = textarea.value;
    this.syncing = false;
    this.inRule = false;
    this.lastRange = null;
    this.build();
  }

  Enhancer.prototype.build = function () {
    var self = this;
    var ta = this.ta;
    var guide = this.guide;
    var controls = this.controls;
    var summaryRow = this.profileSummary ? findSummaryRow(ta) : null;
    instances.push(self);

    var bar = document.createElement('div');
    bar.className = guide ? 'sre-bar sre-guide' : 'sre-bar';

    function btn(label, title, fn) {
      var a = document.createElement('a');
      a.className = (guide ? 'btn_grey_black' : 'btnv6_blue_hoverfade') + ' btn_small_thin sre-btn';
      a.href = 'javascript:void(0)';
      if (fn && fn.block) a.setAttribute('data-sre-block', '1');
      var s = document.createElement('span');
      s.innerHTML = label;
      a.appendChild(s);
      if (title) { a.title = title; a.setAttribute('aria-label', title); }
      a.addEventListener('mousedown', function (e) { e.preventDefault(); });
      a.addEventListener('click', function (e) { e.preventDefault(); fn(); });
      return a;
    }
    function cmd(src, live, arg) {
      var f = function () { self[self.mode === 'source' ? src : live](arg); };
      f.block = live !== 'liveInline' && live !== 'liveLink';
      return f;
    }
    function ic(key, alt) {
      if (!GUIDE_ICON[key]) return alt;
      return guide ? guideIcon(key) : (alt === undefined ? guideIcon(key, true) : alt);
    }

    var tabs = document.createElement('div');
    tabs.className = COMMUNITY_UI ? 'sre-modes' : 'sre-tabs';
    function tab(label, title, mode) {
      var a = document.createElement('a');
      a.className = COMMUNITY_UI ? 'sre-mode btn_grey_black btn_small_thin' : 'sre-tab';
      a.href = 'javascript:void(0)';
      var s = document.createElement('span');
      s.textContent = label;
      a.appendChild(s);
      if (title) { a.title = title; a.setAttribute('aria-label', title); }
      a.addEventListener('mousedown', function (e) { e.preventDefault(); });
      a.addEventListener('click', function (e) { e.preventDefault(); self.setMode(mode); });
      return a;
    }
    this.tabWrite = tab(L('撰写', 'Write'), L('撰写模式（编辑源码）', 'Write mode (edit source)'), 'source');
    this.tabPreview = tab(L('预览', 'Preview'), L('预览模式（即时渲染）', 'Preview mode (live rendering)'), 'live');
    tabs.appendChild(this.tabWrite);
    tabs.appendChild(this.tabPreview);
    this.bar = bar;
    this.updateTabs();

    var defs = [
      ['h1', ic('h1', 'H1'), L('一级标题 [h1]（Ctrl+Alt+1）', 'Heading 1 [h1] (Ctrl+Alt+1)'), cmd('blockCmd', 'liveHeading', 'h1')],
      ['h2', ic('h2', 'H2'), L('二级标题 [h2]（Ctrl+Alt+2）', 'Heading 2 [h2] (Ctrl+Alt+2)'), cmd('blockCmd', 'liveHeading', 'h2')],
      ['h3', ic('h3', 'H3'), L('三级标题 [h3]（Ctrl+Alt+3）', 'Heading 3 [h3] (Ctrl+Alt+3)'), cmd('blockCmd', 'liveHeading', 'h3')],
      ['b', ic('b'), L('粗体 [b]（Ctrl+B）', 'Bold [b] (Ctrl+B)'), cmd('inlineCmd', 'liveInline', 'b')],
      ['u', ic('u'), L('下划线 [u]（Ctrl+U）', 'Underline [u] (Ctrl+U)'), cmd('inlineCmd', 'liveInline', 'u')],
      ['i', ic('i'), L('斜体 [i]（Ctrl+I）', 'Italic [i] (Ctrl+I)'), cmd('inlineCmd', 'liveInline', 'i')],
      ['strike', ic('strike'), L('删除线 [strike]', 'Strikethrough [strike]'), cmd('inlineCmd', 'liveInline', 'strike')],
      ['spoiler', ic('spoiler', ICON_SPOILER), L('剧透 [spoiler]（Ctrl+Shift+S）', 'Spoiler [spoiler] (Ctrl+Shift+S)'), cmd('inlineCmd', 'liveInline', 'spoiler')],
      ['link', ic('link', ICON_LINK), L('超链接 [url=...]（Ctrl+K）', 'Hyperlink [url=...] (Ctrl+K)'), cmd('linkCmd', 'liveLink')],
      ['hr', ic('hr', ICON_HR), L('分割线 [hr][/hr]', 'Horizontal rule [hr][/hr]'), cmd('hrCmd', 'liveHr')],
      ['list', ic('list', ICON_UL), L('无序列表 [list]', 'Bulleted list [list]'), cmd('listCmd', 'liveList', false)],
      ['olist', ic('olist', ICON_OL), L('有序列表 [olist]', 'Numbered list [olist]'), cmd('listCmd', 'liveList', true)],
      ['quote', ic('quote', ICON_QUOTE), L('引用 [quote]', 'Quote [quote]'), cmd('blockCmd', 'liveQuote', 'quote')],
      ['code', ic('code', ICON_CODE), L('代码块 [code]', 'Code block [code]'), cmd('blockCmd', 'liveCode', 'code')]
    ];
    var tableBtn = btn(ICON_TABLE, L('表格 [table]', 'Table [table]'), function () { self.tablePicker(tableBtn); });
    tableBtn.setAttribute('data-sre-block', '1');
    var items = [];
    for (var di = 0; di < defs.length; di++) items.push([defs[di][0], btn(defs[di][1], defs[di][2], defs[di][3])]);
    items.push(['table', tableBtn]);
    var order = ['b', 'u', 'i', 'strike', 'link', 'list', 'h1', 'h2', 'h3', 'spoiler', 'hr', 'olist', 'quote', 'code', 'table'];
    items.sort(function (x, y) { return order.indexOf(x[0]) - order.indexOf(y[0]); });
    if (!guide) bar.appendChild(tabs);
    for (var ii = 0; ii < items.length; ii++) bar.appendChild(items[ii][1]);
    var expandBtn = null;
    if (!guide) {
      expandBtn = btn(ICON_EXPAND, EXPAND_TITLES[0], function () { self.toggleExpand(); });
      bar.appendChild(expandBtn);
    }
    this.expandBtn = expandBtn;

    var live = document.createElement('div');
    live.className = 'sre-live';
    live.contentEditable = 'true';
    live.spellcheck = false;
    var cs = getComputedStyle(ta);
    var taH = ta.offsetHeight || 160;
    this.baseH = taH;

    live.style.cssText = 'width:100%;' +
      'box-sizing:border-box;' +
      'background-color:' + cs.backgroundColor + ';' +
      'border:' + cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor + ';' +
      'border-radius:' + cs.borderRadius + ';' +
      'color:' + cs.color + ';' +
      'font-family:' + cs.fontFamily + ';' +
      'font-size:' + cs.fontSize + ';' +
      'line-height:' + cs.lineHeight + ';' +
      'padding:' + cs.padding + ';' +
      'margin:0;' +
      'box-shadow:' + cs.boxShadow + ';' +
      'min-height:' + taH + 'px;' +
      'height:' + taH + 'px;';
    this.live = live;
    this.reloadLive();

    var originalWidth = ta.offsetWidth || 600;
    // 原生输入框宽度由父容器决定时（如动态页的响应式布局），编辑容器改为跟随父容器宽度，
    // 窗口尺寸变化后输入框能同步伸缩；否则保留原始固定宽度（评测弹窗、指南页等）
    var hostEl = ta.parentElement;
    this.hostEl = hostEl;
    var hostCs = hostEl ? getComputedStyle(hostEl) : null;
    var hostInner = hostEl && hostCs
      ? hostEl.clientWidth - (parseFloat(hostCs.paddingLeft) || 0) - (parseFloat(hostCs.paddingRight) || 0)
      : 0;
    var fluidWidth = hostInner > 0 && Math.abs(originalWidth - hostInner) <= 12;

    var col = document.createElement('div');
    col.className = 'sre-col';
    col.style.width = fluidWidth ? '100%' : originalWidth + 'px';
    col.style.maxWidth = '100%';
    col.style.boxSizing = 'border-box';

    ta.parentElement.insertBefore(col, ta);
    col.appendChild(live);
    col.appendChild(ta);

    ta.style.width = '100%';
    ta.style.boxSizing = 'border-box';
    ta.style.height = taH + 'px';
    ta.style.display = 'none';

    if (guide) {
      var natives = toArray(controls.children);
      for (var ni = 0; ni < natives.length; ni++) {
        var el = natives[ni];
        if (el.classList && el.classList.contains('sre-bar')) continue;
        var nh = el.getAttribute ? (el.getAttribute('href') || '') : '';
        if (NATIVE_REPLACED.test(nh)) { el.style.display = 'none'; continue; }
        bar.appendChild(el);
      }
      bar.appendChild(tabs);
      controls.appendChild(bar);
    } else {
      var wrap = document.createElement('div');
      wrap.className = 'sre-wrap';
      wrap.appendChild(bar);
      var statusCtn = findStatusSubmitCtn(ta);
      var rowCtn = statusCtn || summaryRow;
      if (rowCtn) {
        // 状态发布页底行 / 概要框表情行（row-reverse flex）：追加在末尾即显示于最左侧
        rowCtn.classList.add(statusCtn ? 'sre-status-ctn' : 'sre-summary-ctn');
        wrap.classList.add('sre-status-wrap');
        this.statusWrap = wrap;
        this.statusCtn = rowCtn;
        this.statusBar = bar;
        rowCtn.appendChild(wrap);
        this.watchRow();
      } else {
        col.appendChild(wrap);
      }
    }
    self.autoGrow();

    live.addEventListener('compositionstart', function () { self.composing = true; });
    live.addEventListener('compositionend', function () {
      self.composing = false;
      self.syncFromLive();
      self.liveMarkdown();
    });
    live.addEventListener('input', function () {
      if (self.composing) return;
      self.inInput = true;
      self.syncFromLive();
      self.liveMarkdown();
      self.inInput = false;
      self.pushHistory(self.ta.value, 'type');
    });
    live.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      var mod = e.metaKey || e.ctrlKey;
      var k = String(e.key || '').toLowerCase();
      localClip.plainKey = false;
      if (mod && !e.altKey && (k === 'z' || k === 'y')) {
        e.preventDefault();
        e.stopPropagation();
        self.stepHistory(k === 'y' || e.shiftKey);
        return;
      }
      if (!mod && !e.altKey && e.key && (e.key.length === 1 || e.key === 'Enter') && self.refuseAdd(1)) {
        e.preventDefault();
        return;
      }
      if (mod && !e.altKey && (k === 'c' || k === 'x')) {
        var cr = self.liveRange();
        if (cr && !cr.collapsed) {
          try {
            var cf = self.selFragment(cr);
            if (cf.bb) {
              localClip.bb = self.clipBB = cf.bb;
              localClip.text = self.clipText = cr.toString();
              localClip.at = Date.now();
              localClip.pending = true;
              self.copied = true;
              clipMirror(cf.bb, self.clipText);
            }
          } catch (err) {}
        }
      } else if (mod && !e.altKey && k === 'v') {
        if (e.shiftKey) { localClip.plainKey = true; return; }
        if (!(localClip.pending && localClip.bb && Date.now() - localClip.at < 120000)) { self.onKey(e, 'live'); return; }
        localClip.pending = false;
        self.copied = false;
        localClip.swallowPaste = true;
        setTimeout(function () { localClip.swallowPaste = false; }, 400);
        e.preventDefault();
        e.stopPropagation();
        if (self.refuseAdd(localClip.bb.length)) return;
        if (!self.liveRange()) self.restoreEditRange();
        if (!self.pasteBB(localClip.bb, '')) {
          document.execCommand('insertText', false, fitLimit(ta, localClip.text || localClip.bb, self.selLen()));
        }
        return;
      }
      self.onKey(e, 'live');
    });
    live.addEventListener('beforeinput', function (e) {
      var it = e.inputType || '';
      if (it === 'historyUndo' || it === 'historyRedo') {
        e.preventDefault();
        self.stepHistory(it === 'historyRedo');
        return;
      }
      if (/^insert/.test(it) && !e.isComposing && (e.data != null ? self.overLimit(e.data.length) : self.atLimit())) e.preventDefault();
    });
    live.addEventListener('focus', function () { setActive(self); });
    ta.addEventListener('focus', function () { setActive(self); });
    live.addEventListener('click', function (e) {
      if (e.target.closest('a.bb_link')) { e.preventDefault(); return; }
      var sPre = window.getSelection();
      if (sPre && !sPre.isCollapsed) return;
      if (self.caretOutOfSpoilerTail()) return;
      var hit = null;
      if (document.caretRangeFromPoint) {
        var cr = document.caretRangeFromPoint(e.clientX, e.clientY);
        if (cr) hit = cr.startContainer;
      }
      if (!hit || hit === live || !live.contains(hit)) {
        var ef = document.elementFromPoint(e.clientX, e.clientY);
        if (ef && ef !== live && live.contains(ef)) hit = ef;
      }
      var bq = null;
      for (var hn = hit; hn && hn !== live; hn = hn.parentNode) {
        if (hn.nodeType === 1 && (hn.tagName === 'BLOCKQUOTE' || hasCls(hn, 'bb_code'))) {
          var hr = hn.getBoundingClientRect();
          if (e.clientY >= hr.top && e.clientY <= hr.bottom && e.clientX >= hr.left && e.clientX <= hr.right) {
            bq = hn; break;
          }
        }
      }
      if (bq) {
        var sBox = window.getSelection();
        var anc = sBox && sBox.rangeCount ? sBox.anchorNode : null;
        var landed = false;
        for (var cn = anc; cn && cn !== live; cn = cn.parentNode) {
          if (isLine(cn) || cn.tagName === 'TD' || cn.tagName === 'TH') {
            if (bq.contains(cn)) {
              var nested = false;
              for (var k2 = cn.parentNode; k2 && k2 !== bq; k2 = k2.parentNode) {
                if (k2.nodeType === 1 && styledKind(k2)) { nested = true; break; }
              }
              landed = !nested;
            }
            break;
          }
        }
        if (!landed) self.caretIntoBlock(bq, e.clientY);
        return;
      }
      if (e.target !== live) return;
      var cb2 = self.caretBlock();
      if (cb2 && !isLine(cb2)) {
        self.ensureTrailingLine();
        self.setCaret(self.live.lastElementChild, false);
        self.syncFromLive();
      }
    });
    function handlePaste(e) {
      if (e.__srePasteHandled) return;
      e.__srePasteHandled = true;
      e.preventDefault();
      e.stopPropagation();
      if (localClip.swallowPaste) return;
      if (self.atLimit()) return;
      var plain = localClip.plainKey;
      localClip.plainKey = false;
      var cd = e.clipboardData || window.clipboardData;
      var t = '', html = '', own = '';
      if (cd) {
        try { t = cd.getData('text/plain') || ''; } catch (err1) {}
        try { html = cd.getData('text/html') || ''; } catch (err2) {}
        try { own = cd.getData('text/x-sre-bb') || ''; } catch (err3) {}
      }
      if (!self.liveRange()) self.restoreEditRange();
      var res = null;
      var fresh = localClip.at && Date.now() - localClip.at < 120000;
      var sameText = !!t && (t === localClip.text || clipNorm(t) === clipNorm(localClip.text) || t === localClip.bb);
      if (!plain && localClip.bb && fresh && (sameText || (!t && localClip.pending))) {
        res = { bb: localClip.bb, verbatim: '' };
        localClip.pending = false;
        self.copied = false;
      }
      if (!res && !plain) res = resolveClip(self, t, html, own);
      if (res && res.bb) {
        if (self.refuseAdd(res.bb.length)) return;
        if (!self.liveRange()) self.restoreEditRange();
        if (self.pasteBB(res.bb, res.verbatim)) return;
      }
      var r = self.liveRange();
      var url = (!plain && t) ? safeUrl(t) : '';
      if (url && r && !r.collapsed) {
        var a = document.createElement('a');
        a.className = 'bb_link';
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        try { r.surroundContents(a); }
        catch (err) { a.appendChild(r.extractContents()); r.insertNode(a); }
        self.setCaret(a, true);
        self.afterCommand();
      } else {
        document.execCommand('insertText', false, fitLimit(ta, t, self.selLen()));
      }
    }
    live.addEventListener('paste', handlePaste, true);
    live.addEventListener('copy', function (e) { self.onCopyCut(e, false); });
    live.addEventListener('cut', function (e) { self.onCopyCut(e, true); });
    function fromOutsideLive(e) {
      return self.mode === 'live' && !e.defaultPrevented && !live.contains(e.target);
    }
    col.addEventListener('paste', function (e) { if (fromOutsideLive(e)) handlePaste(e); }, true);
    col.addEventListener('copy', function (e) { if (fromOutsideLive(e)) self.onCopyCut(e, false); }, true);
    col.addEventListener('cut', function (e) { if (fromOutsideLive(e)) self.onCopyCut(e, true); }, true);
    ta.addEventListener('input', function () {
      if (self.reactSyncing) return;
      if (!self.inRule) {
        self.inRule = true;
        try { self.markdownRules(); } finally { self.inRule = false; }
      }
      if (ta.__sreSave) ta.__sreSave();
      self.growExpanded();
      self.fitEditor();
    });
    ta.addEventListener('keydown', function (e) { self.onKey(e, 'source'); });

    this.blockBtns = bar.querySelectorAll('[data-sre-block]');
    this.resetHistory();
    this.blockOff = null;

    if (guide) this.installNativeTextArea();
  };

  // g_textarea 代理：供 Steam 原生插图/媒体面板调用，转发到当前激活的 Enhancer 实例
  var nativeOwners = [];

  function nativeActive() {
    for (var i = nativeOwners.length - 1; i >= 0; i--) {
      if (nativeOwners[i].ta.isConnected) return nativeOwners[i];
      nativeOwners.splice(i, 1);
    }
    return null;
  }

  function nativeFocus(inst) {
    var idx = nativeOwners.indexOf(inst);
    if (idx >= 0) nativeOwners.splice(idx, 1);
    nativeOwners.push(inst);
  }

  document.addEventListener('paste', function (e) {
    var inst = nativeActive();
    if (!inst || inst.mode !== 'live') return;
    if (e.__srePasteHandled || inst.live.contains(e.target)) return;
    var ae = document.activeElement;
    if (ae && ae !== document.body && ae !== inst.live && !inst.live.contains(ae)) return;
    if (!ae || ae === document.body) {
      var sel = window.getSelection();
      var anc = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
      if (!anc || !inst.live.contains(anc)) return;
    }
    e.stopImmediatePropagation();
    inst.live.focus();
    if (!inst.liveRange()) inst.restoreEditRange();
    var ev = new Event('paste', { bubbles: false, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: e.clipboardData });
    inst.live.dispatchEvent(ev);
    e.preventDefault();
  }, true);

  Enhancer.prototype.nativeSelection = function () {
    if (this.mode === 'source') return this.ta.value.substring(this.ta.selectionStart, this.ta.selectionEnd);
    var r = this.liveRange();
    return r && !r.collapsed ? this.selFragment(r, false).bb : '';
  };

  Enhancer.prototype.nativeReplace = function (text) {
    var ta = this.ta;
    if (this.mode === 'source') {
      var s = ta.selectionStart, e = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
      ta.selectionStart = ta.selectionEnd = s + text.length;
      ta.focus();
      if (ta.__sreSave) ta.__sreSave();
      this.notifyChanged(ta.value);
    } else {
      this.insertBB(text);
    }
  };

  function nativeForward(native, key) {
    return function () {
      var o = nativeActive();
      var el = native.element;
      if (o && el && o.ta !== el) native.element = o.ta;
      try { return native[key].apply(native, arguments); } finally { if (native.element !== el) native.element = el; }
    };
  }

  Enhancer.prototype.installNativeTextArea = function () {
    var self = this;
    nativeFocus(this);
    this.ta.addEventListener('focus', function () { nativeFocus(self); });
    this.live.addEventListener('focus', function () { nativeFocus(self); });
    if (window.g_textarea && window.g_textarea.__sreNative) return;
    var native = window.g_textarea && typeof window.g_textarea === 'object' ? window.g_textarea : null;

    var shim = {
      __sreNative: true,
      get element() { var o = nativeActive(); return o ? o.ta : null; },
      getValue: function () { var o = nativeActive(); return o ? o.ta.value : ''; },
      getSelection: function () { var o = nativeActive(); return o ? o.nativeSelection() : ''; },
      replaceSelection: function (text) { var o = nativeActive(); if (o) o.nativeReplace(text); },
      wrapSelection: function (before, after) {
        var o = nativeActive();
        if (!o) return;
        var s = o.nativeSelection();
        if (s.indexOf(before) === 0 && s.lastIndexOf(after) === s.length - after.length) {
          o.nativeReplace(s.substring(before.length, s.length - after.length));
        } else {
          o.nativeReplace(before + s + after);
        }
      },
      insertBeforeSelection: function (text) { var o = nativeActive(); if (o) o.nativeReplace(text + o.nativeSelection()); },
      insertAfterSelection: function (text) { var o = nativeActive(); if (o) o.nativeReplace(o.nativeSelection() + text); },
      collectFromEachSelectedLine: function (cb, before, after) {
        var o = nativeActive();
        if (!o) return;
        o.nativeReplace((before || '') + o.nativeSelection().split('\n').map(cb).join('\n') + (after || ''));
      }
    };

    if (native) {
      for (var k in native) {
        if (typeof native[k] !== 'function' || shim[k] || k === 'initialize') continue;
        shim[k] = nativeForward(native, k);
      }
    }
    window.g_textarea = shim;
  };

  Enhancer.prototype.selFragment = function (r, withChain) {
    var tmp = document.createElement('div');
    tmp.appendChild(r.cloneContents());
    var chain = withChain === false ? [] : styleChain(r, this.live);
    for (var c = 0; c < chain.length; c++) {
      var shell = chain[c].cloneNode(false);
      while (tmp.firstChild) shell.appendChild(tmp.firstChild);
      tmp.appendChild(shell);
    }

    var hasBlock = false;
    var all = tmp.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      if (isBlockEl(all[i])) { hasBlock = true; break; }
    }

    var bb;
    if (hasBlock) {
      bb = serBlocks(tmp, false).replace(TAIL_NL_RE, '');
    } else {
      bb = '';
      for (var j = 0; j < tmp.childNodes.length; j++) bb += serInline(tmp.childNodes[j]);
      bb = noZw(bb).replace(TAIL_NL_RE, '');
    }
    return { tmp: tmp, bb: bb };
  };

  Enhancer.prototype.insertBB = function (bb) {
    if (this.refuseAdd(bb.length)) return false;
    if (!this.liveRange()) this.restoreEditRange();
    return this.pasteBB(bb);
  };

  Enhancer.prototype.restoreEditRange = function () {
    this.live.focus();
    var r = this.lastRange;
    if (r && this.live.contains(r.commonAncestorContainer)) {
      applySel(r);
      return;
    }
    this.ensureTrailingLine();
    this.setCaret(this.live.lastElementChild || this.live, true);
  };

  Enhancer.prototype.selLen = function () {
    var r = this.liveRange();
    return r && !r.collapsed ? r.toString().length : 0;
  };

  Enhancer.prototype.overLimit = function (add) {
    var ta = this.ta;
    if (!(ta.maxLength > 0)) return false;
    return ta.value.length - this.selLen() + add > ta.maxLength;
  };

  Enhancer.prototype.atLimit = function () {
    return this.overLimit(0);
  };

  Enhancer.prototype.refuseAdd = function (add) {
    if (!this.overLimit(add)) return false;
    hintTip(this.live, L('超出字数上限', 'Character limit reached'));
    return true;
  };

  Enhancer.prototype.notifyChanged = function (v) {
    if (this.guide && v !== this.baseline && typeof window.OnContentChanged === 'function') {
      window.OnContentChanged();
    }
  };

  Enhancer.prototype.onCopyCut = function (e, isCut) {
    var sel = window.getSelection();
    var r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!r || r.collapsed || !this.live.contains(r.commonAncestorContainer)) {
      r = this.lastRange;
      if (!r || r.collapsed || !this.live.contains(r.commonAncestorContainer)) return;
      this.live.focus();
      applySel(r);
    }

    var frag = this.selFragment(r);
    var bb = frag.bb;
    if (!bb) return;

    this.clipBB = bb;
    this.clipText = r.toString();
    localClip.bb = bb;
    localClip.text = this.clipText;
    localClip.at = Date.now();
    localClip.pending = true;
    localClip.plainKey = false;
    this.copied = true;
    e.__sreOwnClip = true;
    clipMirror(bb, this.clipText);

    var wrote = false;
    try { e.clipboardData.setData('text/plain', this.clipText || bb); wrote = true; } catch (err1) {}
    try { e.clipboardData.setData('text/x-sre-bb', bb); wrote = true; } catch (err0) {}
    try {
      e.clipboardData.setData('text/html', '<!--sre-bb:' + encodeURIComponent(bb) + '--><div class="' + CLIP_CLASS + '">' + frag.tmp.innerHTML + '</div>');
      wrote = true;
    } catch (err2) {}
    if (!wrote) return;
    try { e.preventDefault(); } catch (err3) {}
    e.stopPropagation();

    if (isCut) {
      if (!this.liveRange()) { this.live.focus(); applySel(r); }
      document.execCommand('delete');
    }
  };

  Enhancer.prototype.pasteBB = function (bb, verbatim) {
    var r = this.liveRange();
    if (!r) return false;

    var box = document.createElement('div');
    box.innerHTML = renderLive(bb);
    var nodes = toArray(box.childNodes).filter(function (n) {
      return n.nodeType === 1 || (n.nodeType === 3 && n.nodeValue !== '');
    });
    if (!nodes.length) return false;

    var inCode = false;
    for (var n = this.caretEl(); n && n !== this.live; n = n.parentNode) {
      if (hasCls(n, 'bb_code')) { inCode = true; break; }
    }
    var single = nodes.length === 1 && isLine(nodes[0]) &&
      !nodes[0].querySelector('div,blockquote,ul,ol,table,hr');
    if (inCode || (!single && this.caretCell())) {
      var plain = noZw(verbatim ? bb : nodes.map(function (x) { return x.textContent; }).join('\n'));
      document.execCommand('insertText', false, fitLimit(this.ta, plain, this.selLen()));
      return true;
    }

    if (single) {
      var kids = toArray(nodes[0].childNodes);
      if (!kids.length) return false;
      var frag = document.createDocumentFragment();
      for (var i = 0; i < kids.length; i++) frag.appendChild(kids[i]);
      var lastKid = kids[kids.length - 1];
      if (!r.collapsed) r.deleteContents();
      r.insertNode(frag);
      if (lastKid.nodeType === 1 && lastKid.tagName === 'BR') {
        var br = document.createRange();
        br.setStartAfter(lastKid);
        br.collapse(true);
        applySel(br);
      } else this.setCaret(lastKid, true);
      this.afterCommand();
      return true;
    }

    if (!r.collapsed) r.deleteContents();
    var host = this.caretBlock();
    var last = nodes[nodes.length - 1];
    var frag2 = document.createDocumentFragment();
    for (var j = 0; j < nodes.length; j++) frag2.appendChild(nodes[j]);
    var after = null;
    if (host) {
      var tail = document.createRange();
      tail.selectNodeContents(host);
      tail.setStart(r.startContainer, r.startOffset);
      var tailFrag = tail.extractContents();
      if (tailFrag.childNodes.length) {
        after = host.cloneNode(false);
        after.appendChild(tailFrag);
        host.parentNode.insertBefore(after, host.nextSibling);
      }
      host.parentNode.insertBefore(frag2, after || host.nextSibling);
      if (isEmptyBox(host) && !host.querySelector('hr, table')) {
        host.parentNode.removeChild(host);
      }
    } else {
      r.insertNode(frag2);
    }

    var lines = last.querySelectorAll(LINE_SEL);
    var target = lines.length ? lines[lines.length - 1] : (isLine(last) ? last : null);
    if (target) this.setCaret(target, true);
    else if (after && after.parentNode) this.setCaret(after, false);
    else {
      this.ensureTrailingLine();
      this.setCaret(this.live.lastElementChild || this.live, false);
    }
    this.afterCommand();
    return true;
  };

  Enhancer.prototype.ensureTrailingLine = function () {
    var last = this.live.lastElementChild;
    if (isLine(last)) return;
    this.live.appendChild(emptyLine());
  };

  Enhancer.prototype.repairEmptyBlocks = function () {
    var live = this.live;
    var all = live.querySelectorAll(REPAIR_SEL);
    for (var i = 0; i < all.length; i++) {
      var el = all[i], tag = el.tagName;
      if (tag === 'UL' || tag === 'OL') {
        var lis = el.querySelectorAll('li');
        if (!lis.length) {
          var li0 = document.createElement('li');
          li0.innerHTML = '<br>';
          el.appendChild(li0);
        } else {
          for (var ki = 0; ki < lis.length; ki++) {
            if (isEmptyBox(lis[ki]) && !lis[ki].querySelector('br')) lis[ki].innerHTML = '<br>';
          }
        }
        continue;
      }
      if (tag === 'TABLE') {
        var host = el.parentNode;
        if (host && (host.tagName === 'BLOCKQUOTE' || host === live)) {
          if (!isLine(el.previousSibling)) host.insertBefore(emptyLine(true), el);
          if (!isLine(el.nextSibling)) host.insertBefore(emptyLine(true), el.nextSibling);
        }
        continue;
      }
      if (hasCls(el, 'bb_blockquote')) {
        if (!el.querySelector(LINE_SEL)) el.appendChild(emptyLine());
        continue;
      }
      if (hasCls(el, 'bb_code')) {
        if (!el.querySelector('.sre-line') && !el.children.length) el.appendChild(emptyLine());
        continue;
      }
      if (isEmptyBox(el) && !el.querySelector('br')) el.innerHTML = '<br>';
      if (hasCls(el, 'sre-gap') && noZw(el.textContent) !== '') el.className = 'sre-line';
    }
  };

  Enhancer.prototype.insertBlock = function (node) {
    var host = null;
    for (var hn = this.caretEl(); hn && hn !== this.live; hn = hn.parentNode) {
      if (hn.tagName === 'BLOCKQUOTE') { host = hn; break; }
    }
    if (host) {
      var hl = this.caretLine(host);
      if (hl && hl.parentNode === host && isEmptyBox(hl)) host.replaceChild(node, hl);
      else if (hl && hl.parentNode === host) host.insertBefore(node, hl.nextSibling);
      else host.appendChild(node);
      return;
    }
    var cb = this.caretBlock();
    if (cb && cb.parentNode === this.live && isLine(cb) && isEmptyBox(cb)) {
      cb.parentNode.replaceChild(node, cb);
    } else if (cb && cb.parentNode === this.live) {
      cb.parentNode.insertBefore(node, cb.nextSibling);
    } else {
      this.live.appendChild(node);
    }
  };

  Enhancer.prototype.externalWrite = function (v, prev) {
    if (this.mode !== 'live') return;
    var target = -1;
    if (typeof prev === 'string' && prev !== v) {
      var info = diffInsert(prev, v);
      if (info) {
        // 原生对话框（如图片）常写到 textarea 的旧光标（多为开头/末尾）：改放到实时编辑区光标处
        var lr = this.liveRange();
        var q = lr ? this.sourceOffsetOf(lr.startContainer, lr.startOffset) :
          (this.liveCaretSource == null ? -1 : this.liveCaretSource);
        if (q >= 0 && q !== info.at && info.text && (info.at === prev.length || info.at === 0)) {
          var fixed = prev.slice(0, q) + info.text + prev.slice(q);
          if (fixed !== v) {
            v = fixed;
            this.syncing = true;
            try { this.ta.value = v; } catch (e) {}
            this.syncing = false;
          }
          target = q + info.text.length;
        } else {
          target = info.at + info.text.length;
        }
      }
    }
    this.reloadLive();
    var active = this === activeInst || document.activeElement === this.live;
    if (active) {
      if (target >= 0) this.setCaretBySourceOffset(target);
      else if (this.live.lastElementChild) this.setCaret(this.live.lastElementChild, true);
      this.syncNativeCaret();
    }
    if (this.ta.__sreSave) this.ta.__sreSave();
    this.notifyChanged(v);
    this.refreshBlockState();
  };

  Enhancer.prototype.reloadLive = function () {
    this.live.innerHTML = renderLive(this.ta.value);
    this.repairEmptyBlocks();
    this.ensureTrailingLine();
    this.ensureSpoilerEscapes();
    if (!this.skipHistory) this.resetHistory();
    this.autoGrow();
  };

  // 概要框：原生 textarea 随内容撑高，实时编辑区保持一致
  Enhancer.prototype.autoGrow = function () {
    var live = this.live;
    if (!live || this.mode !== 'live' || this.expanded || !this.profileSummary) return;
    if (!live.getClientRects().length) return;
    var minH = this.baseH || 96;
    var maxH = 480;
    live.style.height = 'auto';
    var cs = getComputedStyle(live);
    var need = live.scrollHeight + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    var h = Math.max(minH, Math.min(need, maxH));
    live.style.height = h + 'px';
    live.style.overflowY = need > maxH ? 'auto' : 'hidden';
  };

  // 撤销历史：自建记账，避免 Cmd+Z 跳回上一篇文档
  var UNDO_MAX = 120;

  Enhancer.prototype.resetHistory = function () {
    this.undoStack = [];
    this.redoStack = [];
    this.lastSnap = { v: this.ta.value, off: -1, at: Date.now() };
    this.lastKind = '';
    this.typeStart = 0;
  };

  // 实时编辑区光标 → 源码（BBCode）偏移：与 syncFromLive 走同一序列化路径
  Enhancer.prototype.sourceOffsetOf = function (node, off) {
    var live = this.live;
    if (!live) return -1;
    var r = document.createRange();
    try { r.setStart(live, 0); r.setEnd(node, off); } catch (e) { return -1; }
    var blk = node === live ? null : node;
    while (blk && blk.parentNode !== live) blk = blk.parentNode;
    if (blk && blk.nodeType !== 1) blk = null;
    var tmp = document.createElement('div');
    tmp.appendChild(r.cloneContents());
    var bb = serBlocks(tmp, false);
    var hadNl = bb.charCodeAt(bb.length - 1) === 10;
    if (hadNl) bb = bb.slice(0, -1);
    // cloneContents 会给跨越光标的祖先补上闭合标记，光标在其内部时要扣掉
    var p = node.nodeType === 1 ? node : node.parentNode;
    while (p && p !== live) {
      var chk = document.createRange();
      try { chk.setStart(node, off); chk.setEnd(p, p.childNodes.length); } catch (e2) { break; }
      if (!chk.collapsed) bb = bb.slice(0, Math.max(0, bb.length - closeMarkLen(p)));
      p = p.parentNode;
    }
    if (hadNl) {
      // 末尾换行是序列化器按块补的：只有光标在该块开头、且后面还有内容（含后续块）时，
      // 它才是块分隔换行需要保留；块内/块尾/文档尾都不应计入
      var atBlockStart = false, afterAny = false;
      if (blk) {
        try {
          var before = document.createRange();
          before.setStart(blk, 0);
          before.setEnd(node, off);
          atBlockStart = before.collapsed;
          var after = document.createRange();
          after.setStart(node, off);
          after.setEnd(blk, blk.childNodes.length);
          if (noZw(after.toString()).trim() !== '' || after.cloneContents().querySelector('hr,img')) afterAny = true;
        } catch (e3) {}
        for (var sib = blk.nextSibling; sib; sib = sib.nextSibling) {
          if (blockHasStuff(sib)) { afterAny = true; break; }
        }
      }
      if (atBlockStart && afterAny) bb += '\n';
    }
    return bb.length;
  };

  // 把实时编辑区光标同步到隐藏 textarea 的 selectionStart/End，供原生控件（图片对话框等）按光标插入
  Enhancer.prototype.syncNativeCaret = function () {
    var ta = this.ta, r = this.liveRange();
    if (!r || this.mode !== 'live') return;
    var s = this.sourceOffsetOf(r.startContainer, r.startOffset);
    if (s < 0) return;
    var e = r.collapsed ? s : this.sourceOffsetOf(r.endContainer, r.endOffset);
    if (e < 0) e = s;
    var max = ta.value.length;
    this.liveCaretSource = s;
    try {
      ta.selectionStart = Math.min(s, max);
      ta.selectionEnd = Math.min(e, max);
    } catch (err) {}
  };

  // 源码偏移 → 实时编辑区光标
  Enhancer.prototype.setCaretBySourceOffset = function (target) {
    var live = this.live, acc = 0;
    if (!live) return false;
    var kids = live.childNodes;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i], bb = '';
      if (n.nodeType === 3) bb = n.nodeValue + '\n';
      else if (n.nodeType === 1) {
        if (hasCls(n, 'bb_quoteauthor') || (hasCls(n, 'sre-gap') && isEmptyBox(n))) continue;
        if (n.tagName === 'BR') {
          if (n.previousSibling && n.nextSibling) bb = '\n'; else continue;
        } else bb = serBlock(n);
      } else continue;
      if (target <= acc) return this.setCaret(n, false);
      if (target < acc + bb.length) {
        var inner = target - acc;
        if (n.nodeType === 3) return this.restoreCaret(n, inner);
        if (n.tagName === 'BR') return this.setCaret(n, false);
        return this.caretInsideBlock(n, inner);
      }
      acc += bb.length;
    }
    this.setCaret(live.lastElementChild || live, true);
    return false;
  };

  function openMarkLen(el) {
    var tag = el.tagName;
    if (tag === 'B' || tag === 'STRONG' || tag === 'I' || tag === 'EM' || tag === 'U' || hasCls(el, 'bb_underline')) return 3;
    if (hasCls(el, 'bb_strike')) return 8;
    if (hasCls(el, 'bb_spoiler')) return 9;
    if (hasCls(el, 'bb_noparse')) return 9;
    if (tag === 'A') {
      var u = safeUrl(el.getAttribute('href') || '');
      return u ? ('[url=' + u + ']').length : 0;
    }
    return 0;
  }

  Enhancer.prototype.caretInsideBlock = function (el, off) {
    var self = this;
    function walk(parent, target) {
      var acc = 0;
      for (var i = 0; i < parent.childNodes.length; i++) {
        var n = parent.childNodes[i];
        if (n.nodeType === 3) {
          var len = noZw(n.nodeValue).length;
          if (target <= acc + len) {
            var want = target - acc, domOff = 0, seen = 0, v = n.nodeValue;
            while (domOff < v.length && seen < want) {
              if (v.charCodeAt(domOff) !== 0x200b) seen++;
              domOff++;
            }
            var r = document.createRange();
            r.setStart(n, domOff);
            r.collapse(true);
            applySel(r);
            return true;
          }
          acc += len;
        } else if (n.nodeType === 1) {
          if (n.tagName === 'BR') {
            var bl = serInline(n).length;
            if (target <= acc + bl) { self.setCaret(n, false); return true; }
            acc += bl;
            continue;
          }
          var full = serInline(n).length;
          if (target <= acc) { self.setCaret(n, false); return true; }
          if (target < acc + full) {
            walk(n, Math.max(0, target - acc - openMarkLen(n)));
            return true;
          }
          acc += full;
        }
      }
      self.setCaret(parent, true);
      return true;
    }
    walk(el, off);
    return true;
  };

  Enhancer.prototype.caretOffset = function () {
    var r = this.liveRange();
    if (!r) return -1;
    var pre = document.createRange();
    pre.selectNodeContents(this.live);
    pre.setEnd(r.startContainer, r.startOffset);
    return pre.toString().length;
  };

  Enhancer.prototype.restoreOffset = function (off) {
    if (!(off >= 0)) return false;
    var w = document.createTreeWalker(this.live, NodeFilter.SHOW_TEXT, null);
    var n, acc = 0, last = null;
    while ((n = w.nextNode())) {
      var len = n.nodeValue.length;
      if (off <= acc + len) {
        var r = document.createRange();
        r.setStart(n, off - acc);
        r.collapse(true);
        applySel(r);
        return true;
      }
      acc += len;
      last = n;
    }
    if (!last) return false;
    var rr = document.createRange();
    rr.setStart(last, last.nodeValue.length);
    rr.collapse(true);
    applySel(rr);
    return true;
  };

  Enhancer.prototype.pushHistory = function (v, kind) {
    if (this.skipHistory || !this.undoStack) return;
    var cur = { v: v, off: this.caretOffset(), at: Date.now() };
    var last = this.lastSnap;
    if (last && last.v === cur.v && last.off === cur.off) return;
    var merge = kind === 'type' && this.lastKind === 'type' &&
      cur.at - last.at < 700 && cur.at - this.typeStart < 2000;
    if (!merge) {
      this.undoStack.push(last);
      if (this.undoStack.length > UNDO_MAX) this.undoStack.shift();
      this.redoStack.length = 0;
      this.typeStart = cur.at;
    }
    this.lastSnap = cur;
    this.lastKind = kind;
  };

  Enhancer.prototype.stepHistory = function (redo) {
    var from = redo ? this.redoStack : this.undoStack;
    var to = redo ? this.undoStack : this.redoStack;
    if (!from.length) return false;
    var cur = { v: this.ta.value, off: this.caretOffset(), at: Date.now() };
    var s = from.pop();
    to.push(cur);
    this.skipHistory = true;
    try { this.ta.value = s.v; } finally { this.skipHistory = false; }
    this.lastSnap = { v: s.v, off: s.off, at: Date.now() };
    this.lastKind = 'cmd';
    this.live.focus();
    this.restoreOffset(s.off);
    return true;
  };

  // React 受控输入框（如「分享到动态」弹窗）需要通过 input 事件回写组件 state
  function isReactField(el) {
    if (!el) return false;
    try {
      var keys = Object.keys(el);
      for (var i = 0; i < keys.length; i++) {
        if (/^__react(Fiber\$|Props\$|InternalInstance\$)/.test(keys[i])) return true;
      }
    } catch (e) {}
    return false;
  }

  Enhancer.prototype.syncFromLive = function () {
    this.sanitizeLive();
    this.ensureSpoilerEscapes();
    this.repairEmptyBlocks();
    this.ensureTrailingLine();
    var v = serBlocks(this.live, true).replace(/\n$/, '');
    this.pushHistory(v, this.inInput ? 'type' : 'cmd');
    if (v === this.ta.value) return;
    this.syncing = true;
    this.ta.value = v;
    this.syncing = false;
    if (isReactField(this.ta)) {
      this.reactSyncing = true;
      try { this.ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
      this.reactSyncing = false;
    }
    if (this.ta.__sreSave) this.ta.__sreSave();
    this.notifyChanged(v);
    this.autoGrow();
    this.syncNativeCaret();
  };

  var SPAN_STYLE_CLS = ['bb_spoiler', 'bb_noparse', 'bb_underline', 'bb_strike'];
  var MARK_TAG = { B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1 };
  var SANITIZE_SEL = 'font, span:not([class]), .bb_spoiler, .bb_noparse, .bb_underline, .bb_strike, b, strong, i, em, u, s';

  Enhancer.prototype.sanitizeLive = function () {
    var all = this.live.querySelectorAll(SANITIZE_SEL);
    var junk = [], styled = [], marks = [];
    for (var i = 0; i < all.length; i++) {
      var e = all[i], tag = e.tagName;
      if (tag === 'FONT' || (tag === 'SPAN' && !e.hasAttribute('class'))) { junk.push(e); continue; }
      if (hasAnyCls(e, SPAN_STYLE_CLS)) styled.push(e);
      if (MARK_TAG[tag]) marks.push(e);
    }
    for (var j = 0; j < junk.length; j++) {
      var k = junk[j];
      if (!k.parentNode) continue;
      while (k.firstChild) k.parentNode.insertBefore(k.firstChild, k);
      k.parentNode.removeChild(k);
    }
    var sel = window.getSelection();
    var anchor = sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    for (var m = 0; m < styled.length; m++) {
      var w = styled[m];
      if (!w.parentNode) continue;
      var cls = (w.className || '').trim().split(/\s+/)[0];
      var inner = cls ? w.querySelector('.' + cls) : null;
      if (inner) {
        while (inner.firstChild) w.insertBefore(inner.firstChild, inner);
        w.removeChild(inner);
      }
      if (isEmptyBox(w) && !(anchor && (w === anchor || w.contains(anchor)))) {
        w.parentNode.removeChild(w);
      }
    }
    for (var n = 0; n < marks.length; n++) {
      var mk = marks[n];
      if (!mk.parentNode) continue;
      if (noZw(mk.textContent) !== '') continue;
      if (anchor && (mk === anchor || mk.contains(anchor))) continue;
      mk.parentNode.removeChild(mk);
    }
  };

  Enhancer.prototype.ensureSpoilerEscapes = function () {
    function tailEsc(n) { return n && n.nodeType === 3 && n.nodeValue.charAt(0) === ZW; }
    function headEsc(n) { return n && n.nodeType === 3 && n.nodeValue.charAt(n.nodeValue.length - 1) === ZW; }
    var sps = this.live.querySelectorAll('.bb_spoiler');
    for (var i = 0; i < sps.length; i++) {
      var sp = sps[i];
      if (!tailEsc(sp.nextSibling)) sp.parentNode.insertBefore(document.createTextNode(ZW), sp.nextSibling);
      if (!headEsc(sp.previousSibling)) sp.parentNode.insertBefore(document.createTextNode(ZW), sp);
    }
  };

  Enhancer.prototype.caretOutOfSpoilerTail = function () {
    var r = this.liveRange();
    if (!r || !r.collapsed) return false;
    var n = r.startContainer;
    if (n.nodeType === 3) n = n.parentNode;
    var sp = null;
    while (n && n !== this.live) {
      if (hasCls(n, 'bb_spoiler')) { sp = n; break; }
      n = n.parentNode;
    }
    if (!sp || isEmptyBox(sp)) return false;
    var tail = document.createRange();
    tail.setStart(r.startContainer, r.startOffset);
    tail.setEnd(sp, sp.childNodes.length);
    if (noZw(tail.toString()) !== '') return false;
    this.ensureSpoilerEscapes();
    var rr = document.createRange();
    rr.setStart(sp.nextSibling, 1);
    rr.collapse(true);
    applySel(rr);
    return true;
  };

  Enhancer.prototype.setMode = function (mode) {
    if (this.mode === mode) return;
    if (mode === 'source') {
      this.syncFromLive();
      this.mode = 'source';
      this.live.style.display = 'none';
      this.ta.style.display = '';
      this.ta.focus();
      this.growExpanded();
    } else {
      if (!this.expanded && this.ta.offsetHeight > 0) {
        this.live.style.minHeight = this.ta.offsetHeight + 'px';
        this.live.style.height = this.ta.offsetHeight + 'px';
      }
      this.mode = 'live';
      this.reloadLive();
      this.ta.style.display = 'none';
      this.live.style.display = '';
      this.autoGrow();
      this.live.focus();
      this.growExpanded();
    }
    this.fitEditor();
    this.updateTabs();
  };

  Enhancer.prototype.toggleExpand = function () {
    var col = this.live.parentNode;
    if (!col || !col.classList) return;
    var self = this;
    var on = !this.expanded;
    if (on) {
      this.taH = this.ta.style.height;
      this.expanded = true;
      col.classList.add('sre-expanded');
      if (!this.onExpandEsc) {
        this.onExpandEsc = function (e) {
          if (e.key !== 'Escape' || closeGridPop) return;
          e.preventDefault();
          e.stopPropagation();
          self.toggleExpand();
        };
      }
      document.addEventListener('keydown', this.onExpandEsc, true);
    } else {
      this.expanded = false;
      col.classList.remove('sre-expanded');
      document.removeEventListener('keydown', this.onExpandEsc, true);
      var base = this.baseH || 160;
      this.live.style.height = base + 'px';
      this.live.style.minHeight = base + 'px';
      this.taH = '';
      this.fitEditor();
    }
    this.growExpanded();
    this.autoGrow();
    var b = this.expandBtn;
    if (b) {
      var s = b.querySelector('span');
      if (s) s.innerHTML = on ? ICON_COLLAPSE : ICON_EXPAND;
      b.title = EXPAND_TITLES[on ? 1 : 0];
      b.setAttribute('aria-label', EXPAND_TITLES[on ? 1 : 0]);
    }
  };

  // 展开态：编辑框与预览框共用同一个内容高度，行数增减时一起涨落
  Enhancer.prototype.growExpanded = function () {
    if (!this.expanded) return;
    var ta = this.ta, h;
    if (this.mode === 'source') {
      ta.style.height = '0px';
      h = ta.scrollHeight;
    } else {
      h = this.live.offsetHeight;
    }
    ta.style.height = Math.max(h + 4, 60) + 'px';
  };

  // 状态发布页：编辑栏左边缘对齐输入框外框，高度与「添加游戏标签」按钮一致
  // 工具栏所在行的对齐与尺寸监听（挂载与行迟到后的迁移共用）
  Enhancer.prototype.watchRow = function () {
    var self = this, rowCtn = this.statusCtn;
    if (!rowCtn) return;
    this.alignStatusBar();
    requestAnimationFrame(function () { self.alignStatusBar(); });
    if (this.statusRO) { this.statusRO.disconnect(); this.statusRO = null; }
    if (!window.ResizeObserver) return;
    var ro = new ResizeObserver(function () {
      if (!rowCtn.isConnected) { ro.disconnect(); return; }
      if (self._alignRaf) return;
      self._alignRaf = requestAnimationFrame(function () {
        self._alignRaf = 0;
        self.alignStatusBar();
      });
    });
    ro.observe(rowCtn);
    if (this.hostEl) ro.observe(this.hostEl);
    this.statusRO = ro;
  };

  Enhancer.prototype.alignStatusBar = function () {
    var wrap = this.statusWrap, ctn = this.statusCtn, bar = this.statusBar;
    if (!wrap || !ctn || !ctn.isConnected) return;
    if (ctn.style.paddingLeft) ctn.style.paddingLeft = '';
    // 输入框可见外框是 .sre-col 的父容器（.commentthread_entry_quotebox），左边缘取它的 border-box
    var col = this.live && this.live.parentElement;
    var box = col && col.parentElement;
    var target = (box && box !== document.body ? box.getBoundingClientRect().left : this.live.getBoundingClientRect().left);
    var anchorEl = (bar && bar.querySelector('.sre-modes, .sre-tabs')) || (bar && bar.firstElementChild) || wrap;
    // 闭环校正到第一个按钮（撰写/预览）与输入框外框左边缘精确对齐
    for (var k = 0; k < 4; k++) {
      var diff = Math.round(target - anchorEl.getBoundingClientRect().left);
      if (!diff) break;
      wrap.style.marginLeft = ((parseFloat(wrap.style.marginLeft) || 0) + diff) + 'px';
    }
    var ref = ctn.querySelector('.blotter_appselect') ||
      ctn.querySelector('#blotter_statuspost_submit') ||
      ctn.querySelector('.emoticon_button') ||
      ctn.querySelector('button');
    var h = ref ? ref.offsetHeight : 0;
    if (!h || !bar) return;
    // 概要框：表情按钮自带 margin-top（如 5px），工具栏补齐同样的上边距，两者顶边与高度完全齐平
    if (this.profileSummary && ref) {
      wrap.style.marginTop = (parseFloat(getComputedStyle(ref).marginTop) || 0) + 'px';
    }
    // 先按未处理状态测量当前环境原生横向滚动条的实际高度（overlay 滚动条为 0）
    wrap.style.overflow = '';
    wrap.style.height = h + 'px';
    bar.style.top = '';
    bar.style.height = h + 'px';
    void bar.offsetHeight;
    var sb = Math.max(0, bar.offsetHeight - bar.clientHeight);
    if (sb > 0) {
      // 经典滚动条会占高度：把 bar 向下加高 sb，按钮行内容区仍为 h（按钮占满 24px），滚动条显示在按钮行下方；
      // wrap 布局高度保持 h，不影响底行原生控件位置
      wrap.style.overflow = 'visible';
      bar.style.height = (h + sb) + 'px';
    }
  };

  // 编辑框不可滚动时（商店页 textarea 是 overflow:hidden）按内容撑开，否则文字被裁掉
  Enhancer.prototype.fitEditor = function () {
    var ta = this.ta;
    if (!ta || this.mode !== 'source' || this.expanded) return;
    var base = this.baseH || 160;
    var ov = getComputedStyle(ta).overflowY;
    if (ov !== 'hidden' && ov !== 'clip') { ta.style.height = base + 'px'; return; }
    ta.style.height = '0px';
    ta.style.height = Math.max(ta.scrollHeight + 4, base) + 'px';
  };

  Enhancer.prototype.updateTabs = function () {
    var on = this.mode === 'source' ? this.tabWrite : this.tabPreview;
    var off = this.mode === 'source' ? this.tabPreview : this.tabWrite;
    if (on) { on.classList.add('sre-active'); if (COMMUNITY_UI) on.classList.add('btn_active'); }
    if (off) { off.classList.remove('sre-active', 'btn_active'); }
    this.refreshBlockState();
  };

  Enhancer.prototype.liveRange = function () {
    if (!this.live) return null;
    var sel = window.getSelection();
    if (!sel.rangeCount) return null;
    var r = sel.getRangeAt(0);
    if (!this.live.contains(r.commonAncestorContainer)) return null;
    return r;
  };

  Enhancer.prototype.caretEl = function () {
    var r = this.liveRange();
    if (!r) return null;
    var n = r.startContainer;
    return n.nodeType === 3 ? n.parentNode : n;
  };

  Enhancer.prototype.caretBlock = function () {
    var n = this.caretEl();
    while (n && n.parentNode !== this.live) n = n.parentNode;
    return n && n.parentNode === this.live ? n : null;
  };

  Enhancer.prototype.caretCell = function () {
    var n = this.caretEl();
    while (n && n !== this.live && n.tagName !== 'TD' && n.tagName !== 'TH') n = n.parentNode;
    return n && n !== this.live ? n : null;
  };

  Enhancer.prototype.caretTable = function () {
    for (var n = this.caretEl(); n && n !== this.live; n = n.parentNode) {
      if (n.tagName === 'TABLE' && hasCls(n, 'bb_table')) return n;
    }
    return null;
  };

  Enhancer.prototype.tableEmpty = function (tbl) {
    var cells = tbl.querySelectorAll('td, th');
    for (var i = 0; i < cells.length; i++) {
      if (noZw(cells[i].textContent || '') !== '') return false;
    }
    return true;
  };

  Enhancer.prototype.selectedBlocks = function () {
    var r = this.liveRange();
    if (!r) return [];
    var blocks = [];
    for (var i = 0; i < this.live.children.length; i++) {
      var b = this.live.children[i];
      if (r.intersectsNode(b)) blocks.push(b);
    }
    if (!blocks.length) {
      var cb = this.caretBlock();
      if (cb) blocks.push(cb);
    }
    return blocks;
  };

  Enhancer.prototype.setCaret = function (node, atEnd) {
    var r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(!atEnd);
    applySel(r);
  };

  Enhancer.prototype.restoreCaret = function (node, off) {
    if (!node || !this.live.contains(node)) return false;
    var lim = node.nodeType === 3 ? node.nodeValue.length : node.childNodes.length;
    var r = document.createRange();
    try { r.setStart(node, Math.min(off, lim)); }
    catch (err) { return false; }
    r.collapse(true);
    applySel(r);
    return true;
  };

  Enhancer.prototype.restoreAfter = function (sc, so, moved) {
    if (sc && this.restoreCaret(sc, so)) return;
    if (moved && moved.length) this.setCaret(moved[0], false);
  };

  Enhancer.prototype.selectInline = function (first, last) {
    var a = document.createTreeWalker(first, NodeFilter.SHOW_TEXT, null).nextNode();
    var w = document.createTreeWalker(last, NodeFilter.SHOW_TEXT, null), n, b = null;
    while ((n = w.nextNode())) b = n;
    if (!a || !b) return;
    var rr = document.createRange();
    rr.setStart(a, 0);
    rr.setEnd(b, b.nodeValue.length);
    applySel(rr);
  };

  Enhancer.prototype.caretAfterInline = function (el) {
    var next = el.nextSibling;
    var landing = next && next.nodeType === 3 && noZw(next.nodeValue) === '' ? next : null;
    if (landing) {
      if (landing.nodeValue.indexOf(ZW) < 0) landing.nodeValue = ZW;
    } else {
      landing = document.createTextNode(ZW);
      el.parentNode.insertBefore(landing, next);
    }
    this.restoreCaret(landing, landing.nodeValue.length);
  };

  Enhancer.prototype.caretIntoBlock = function (bq, y) {
    var line = null;
    var kids = [];
    for (var c = bq.firstElementChild; c; c = c.nextElementSibling) kids.push(c);

    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (!isLine(k) && k.tagName !== 'TD' && k.tagName !== 'TH') continue;
      var r = k.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom) { line = k; break; }
    }
    if (!line) {
      var bestGap = null, bestD = 12;
      for (var g = 0; g < kids.length; g++) {
        var gk = kids[g];
        if (!isLine(gk) || noZw(gk.textContent) !== '') continue;
        var gkr = gk.getBoundingClientRect();
        var gd = Math.abs((gkr.top + gkr.bottom) / 2 - y);
        if (gd < bestD) { bestD = gd; bestGap = gk; }
      }
      if (bestGap) {
        line = bestGap;
      } else {
        var nl = emptyLine();
        var inserted = false;
        for (var j = 0; j < kids.length; j++) {
          var cr = kids[j].getBoundingClientRect();
          if (y < cr.top + cr.height / 2) { bq.insertBefore(nl, kids[j]); inserted = true; break; }
        }
        if (!inserted) bq.appendChild(nl);
        line = nl;
      }
    }

    ensureBr(line);
    this.setCaret(line, false);
    return true;
  };

  Enhancer.prototype.afterCommand = function () {
    this.syncFromLive();
    this.live.focus();
    this.refreshBlockState();
  };

  Enhancer.prototype.refreshBlockState = function () {
    if (!this.bar) return;
    var off = this.mode === 'live' && !!this.caretCell();
    if (off === this.blockOff) return;
    this.blockOff = off;
    var els = this.blockBtns || (this.blockBtns = this.bar.querySelectorAll('[data-sre-block]'));
    for (var i = 0; i < els.length; i++) els[i].classList.toggle('sre-off', off);
  };

  Enhancer.prototype.blockEdge = function (top, r) {
    var node, stop;
    if (r.startContainer.nodeType === 3) {
      if (noZw(r.startContainer.nodeValue.slice(0, r.startOffset)) !== '') return null;
      node = r.startContainer.parentNode;
      stop = idxOf(node.childNodes, r.startContainer);
    } else {
      node = r.startContainer;
      stop = r.startOffset;
    }
    var blank = null;
    while (node) {
      var kids = node.childNodes;
      var levelBlank = null;
      for (var i = 0; i < stop && i < kids.length; i++) {
        var s = kids[i];
        if (noZw(s.textContent || '') !== '') return null;
        if (isBlankLine(s)) levelBlank = s;
      }
      if (!blank) blank = levelBlank;
      if (node === top) break;
      var par = node.parentNode;
      if (!par) return null;
      stop = idxOf(par.childNodes, node);
      node = par;
    }
    return blank ? { kind: 'blank', node: blank } : { kind: 'start' };
  };

  Enhancer.prototype.caretLine = function (top) {
    var r = this.liveRange();
    var n = r ? r.startContainer : top;
    if (n && n.nodeType === 3) n = n.parentNode;
    while (n && n !== top) {
      if (n.nodeType === 1 && (isLine(n) || n.tagName === 'LI' || n.tagName === 'TD' || n.tagName === 'TH')) return n;
      n = n.parentNode;
    }
    if (top) {
      var first = top.querySelector(LINE_SEL);
      return first || top;
    }
    return top;
  };

  Enhancer.prototype.unwrapBlock = function (b) {
    var kind = styledKind(b);
    if (!kind) return [];
    if (kind === 'list') return this.unwrapList(b);
    var par = b.parentNode;
    if (!par) return [];
    var moved = [];
    var run = null;
    function putInline(n) {
      if (!run) {
        run = lineEl();
        par.insertBefore(run, b);
        moved.push(run);
      }
      run.appendChild(n);
    }
    var kids = toArray(b.childNodes);
    for (var i = 0; i < kids.length; i++) {
      var ch = kids[i];
      if (ch.nodeType === 3) {
        if (noZw(ch.nodeValue) === '') b.removeChild(ch);
        else putInline(ch);
        continue;
      }
      if (ch.nodeType !== 1) { b.removeChild(ch); continue; }
      if (hasCls(ch, 'bb_quoteauthor')) { b.removeChild(ch); continue; }
      if (isBlockEl(ch)) {
        run = null;
        b.removeChild(ch);
        par.insertBefore(ch, b);
        moved.push(ch);
      } else putInline(ch);
    }
    if (!moved.length) {
      var e2 = emptyLine();
      par.insertBefore(e2, b);
      moved.push(e2);
    }
    b.parentNode.removeChild(b);
    return moved;
  };

  Enhancer.prototype.unwrapList = function (b) {
    var par = b.parentNode;
    if (!par) return [];
    var moved = [];
    var kids = toArray(b.children);
    for (var i = 0; i < kids.length; i++) {
      var li = kids[i];
      if (li.tagName !== 'LI') { b.removeChild(li); par.insertBefore(li, b); moved.push(li); continue; }
      b.removeChild(li);
      var d = lineEl();
      while (li.firstChild) d.appendChild(li.firstChild);
      ensureBr(d);
      par.insertBefore(d, b);
      moved.push(d);
    }
    if (!moved.length) {
      var e2 = emptyLine();
      par.insertBefore(e2, b);
      moved.push(e2);
    }
    b.parentNode.removeChild(b);
    return moved;
  };

  Enhancer.prototype.exitListItem = function (li) {
    var ul = li.parentNode;
    var par = ul.parentNode;
    if (!par) return false;
    var tail = document.createElement(ul.tagName.toLowerCase());
    tail.className = ul.className;
    for (var n = li.nextSibling; n;) {
      var nx = n.nextSibling;
      if (n.nodeType === 3) { if (noZw(n.nodeValue) === '') ul.removeChild(n); }
      else tail.appendChild(n);
      n = nx;
    }
    ul.removeChild(li);
    var line = emptyLine();
    line.innerHTML = '';
    while (li.firstChild) line.appendChild(li.firstChild);
    if (!line.childNodes.length) line.innerHTML = '<br>';
    par.insertBefore(line, ul.nextSibling);
    if (tail.children.length) par.insertBefore(tail, line.nextSibling);
    if (!ul.children.length) par.removeChild(ul);
    this.setCaret(line, false);
    this.afterCommand();
    return true;
  };

  Enhancer.prototype.caretInnerBox = function (r) {
    var n = r.startContainer;
    if (n.nodeType === 3) n = n.parentNode;
    var line = null;
    for (var k = n; k && k !== this.live; k = k.parentNode) {
      if (isLine(k) || k.tagName === 'LI') { line = k; break; }
    }
    if (!line) return null;
    var top = this.caretBlock();
    if (!top) return null;
    var box = null;
    for (var m = line.parentNode; m && m !== top; m = m.parentNode) {
      if (styledKind(m)) { box = m; break; }
    }
    if (!box) return null;
    var edge = this.blockEdge(box, r);
    return edge ? { box: box, line: line, edge: edge } : null;
  };

  Enhancer.prototype.caretStyledBox = function () {
    var top = this.caretBlock();
    if (!top) return null;
    for (var k = this.caretEl(); k && k !== top; k = k.parentNode) {
      if (k.nodeType === 1 && styledKind(k)) return { box: k, nested: true };
    }
    return styledKind(top) ? { box: top, nested: false } : null;
  };

  Enhancer.prototype.exitEmptyBlock = function (box) {
    var par = box.parentNode;
    var prevEl = box.previousElementSibling;
    var nextEl = box.nextElementSibling;
    while (prevEl && hasCls(prevEl, 'bb_quoteauthor')) prevEl = prevEl.previousElementSibling;
    par.removeChild(box);
    this.repairEmptyBlocks();
    var target = null, atEnd = true;
    if (prevEl && prevEl.parentNode === par) {
      var prevLines = prevEl.querySelectorAll('.sre-line');
      if (prevLines.length) target = prevLines[prevLines.length - 1];
      else if (prevEl.tagName === 'UL' || prevEl.tagName === 'OL') {
        var prevItems = prevEl.querySelectorAll('li');
        if (prevItems.length) target = prevItems[prevItems.length - 1];
      }
      if (!target && isLine(prevEl)) target = prevEl;
    }
    if (!target && nextEl && nextEl.parentNode === par) {
      var nextLines = nextEl.querySelectorAll('.sre-line');
      target = nextLines.length ? nextLines[0] : (isLine(nextEl) ? nextEl : null);
      if (target) atEnd = false;
    }
    if (!target) {
      var any = par.querySelectorAll('.sre-line');
      target = any.length ? any[0] : emptyLine();
      if (!target.parentNode) par.appendChild(target);
      atEnd = false;
    }
    if (isEmptyBox(target) && !target.querySelector('br')) target.innerHTML = '<br>';
    this.setCaret(target, atEnd);
    this.afterCommand();
    return true;
  };

  Enhancer.prototype.backspaceBoundary = function (r) {
    var li = this.caretLi();
    if (li && isEmptyBox(li) && this.exitListItem(li)) return true;

    var hb = this.caretHeadingBox();
    if (hb && noZw(hb.textContent).length === 1 && !this.blockEdge(hb, r)) return this.collapseHeading(hb);

    var sbx = this.caretStyledBox();
    if (sbx && styledKind(sbx.box) === 'code') {
      var codeLines = sbx.box.querySelectorAll('.sre-line');
      if (codeLines.length <= 1 && noZw(sbx.box.textContent) === '') return this.exitEmptyBlock(sbx.box);
    }

    var tbl = this.caretTable();
    if (tbl && this.tableEmpty(tbl)) return this.exitEmptyBlock(tbl);

    var inner = this.caretInnerBox(r);
    if (inner) {
      if (inner.edge.kind === 'blank') {
        inner.edge.node.parentNode.removeChild(inner.edge.node);
        this.setCaret(inner.line, false);
        this.afterCommand();
        return true;
      }
      var ik = styledKind(inner.box);
      if (ik === 'list') {
        var cur = this.caretLi();
        return !!cur && this.exitListItem(cur);
      }
      var moved = this.unwrapBlock(inner.box);
      if (!moved.length) return false;
      this.setCaret(moved[0], false);
      this.afterCommand();
      return true;
    }

    var top = this.caretBlock();
    if (!top || top.parentNode !== this.live) return false;
    var edge = this.blockEdge(top, r);
    if (!edge) return false;
    if (edge.kind === 'blank') {
      if (!styledKind(top) && !styledKind(edge.node)) return false;
      var fromEl = r.startContainer.nodeType === 1;
      edge.node.parentNode.removeChild(edge.node);
      if (fromEl) {
        var ln = this.caretLine(top);
        if (ln) this.setCaret(ln, false);
      }
      this.afterCommand();
      return true;
    }
    var kind = styledKind(top);
    var prev = top.previousElementSibling;
    var prevBlank = prev && prev.parentNode === this.live && isBlankLine(prev) &&
      !styledKind(prev) && isEmptyBox(prev);
    if (prevBlank && kind) {
      prev.parentNode.removeChild(prev);
      this.afterCommand();
      return true;
    }
    if (kind === 'list' && noZw(top.textContent) !== '') kind = '';
    if (kind === 'heading') {
      if (prev && prev.parentNode === this.live && (isLine(prev) || styledKind(prev) === 'heading')) {
        return this.mergeIntoHeading(prev, top);
      }
      return false;
    }
    if (kind) {
      var moved2 = this.unwrapBlock(top);
      if (moved2.length) this.setCaret(moved2[0], false);
      this.afterCommand();
      return true;
    }
    return false;
  };

  Enhancer.prototype.caretHeadingBox = function () {
    for (var n = this.caretEl(); n && n !== this.live; n = n.parentNode) {
      if (n.nodeType === 1 && styledKind(n) === 'heading') return n;
    }
    return null;
  };

  Enhancer.prototype.collapseHeading = function (head) {
    var np = emptyLine();
    head.parentNode.replaceChild(np, head);
    this.setCaret(np, false);
    this.afterCommand();
    return true;
  };

  Enhancer.prototype.mergeIntoHeading = function (prev, head) {
    var line = head.querySelector(LINE_SEL) || head;
    var from = styledKind(prev) === 'heading' ? (prev.querySelector(LINE_SEL) || prev) : prev;
    var kids = toArray(from.childNodes), anchor = line.firstChild, moved = [];
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k.nodeType === 3 && noZw(k.nodeValue) === '') continue;
      if (k.nodeType !== 1 && k.nodeType !== 3) continue;
      if (k.nodeType === 1 && hasCls(k, 'bb_quoteauthor')) continue;
      line.insertBefore(k, anchor);
      moved.push(k);
    }
    if (prev.parentNode) prev.parentNode.removeChild(prev);
    if (!line.childNodes.length) line.innerHTML = '<br>';
    if (moved.length) this.setCaret(moved[moved.length - 1], true);
    else this.setCaret(line, false);
    this.afterCommand();
    return true;
  };

  Enhancer.prototype.splitHeading = function (head, r) {
    if (!r || !head.parentNode) return false;
    if (isEmptyBox(head)) {
      var nd0 = emptyLine();
      head.parentNode.insertBefore(nd0, head.nextSibling);
      this.setCaret(nd0, false);
      this.syncFromLive();
      return true;
    }
    var edge = this.blockEdge(head, r);
    if (edge && edge.kind === 'start') {
      var up = emptyLine();
      head.parentNode.insertBefore(up, head);
      this.setCaret(head.querySelector(LINE_SEL) || head, false);
      this.syncFromLive();
      return true;
    }
    var line = this.caretLine(head) || head;
    var tail = document.createRange();
    tail.selectNodeContents(line);
    tail.setStart(r.startContainer, r.startOffset);
    var moved = tail.extractContents();
    var nd = lineEl();
    if (isEmptyBox(moved)) nd.innerHTML = '<br>'; else nd.appendChild(moved);
    ensureBr(line);
    head.parentNode.insertBefore(nd, head.nextSibling);
    this.setCaret(nd, false);
    this.syncFromLive();
    return true;
  };

  Enhancer.prototype.deleteBoundary = function (r) {
    var hb = this.caretHeadingBox();
    if (hb && noZw(hb.textContent).length === 1 && this.blockEdge(hb, r)) return this.collapseHeading(hb);
    var tbl = this.caretTable();
    if (tbl && this.tableEmpty(tbl)) return this.exitEmptyBlock(tbl);
    var top = this.caretBlock();
    if (!top || top.parentNode !== this.live) return false;
    var rest = document.createRange();
    rest.selectNodeContents(top);
    rest.setStart(r.startContainer, r.startOffset);
    if (noZw(rest.toString()) !== '') return false;
    var next = top.nextElementSibling;
    if (!next || next.parentNode !== this.live || styledKind(next) !== 'heading') return false;
    return this.mergeIntoHeading(top, next);
  };

  var MD_INLINE = [
    ['b', /\*\*([^*\n]+)\*\* $/],
    ['strike', /~~([^~\n]+)~~ $/],
    ['i', /(^|[^*])\*([^*\n]+)\* $/]
  ];

  function mdInline(text) {
    for (var i = 0; i < MD_INLINE.length; i++) {
      var tag = MD_INLINE[i][0], m = MD_INLINE[i][1].exec(text);
      if (!m) continue;
      var pre = tag === 'i' ? m[1] : '';
      var inner = tag === 'i' ? m[2] : m[1];
      return { index: m.index + pre.length, text: '[' + tag + ']' + inner + '[/' + tag + '] ' };
    }
    return null;
  }

  Enhancer.prototype.enclosingPair = function (tag, at) {
    var v = this.ta.value;
    var open = '[' + tag + ']', close = '[/' + tag + ']';
    var s = v.lastIndexOf(open, at - 1);
    if (s < 0) return null;
    var e = v.indexOf(close, s + open.length);
    if (e < 0 || at > e) return null;
    var nested = v.indexOf(open, s + open.length);
    if (nested >= 0 && nested < e) return null;
    return { start: s, end: e + close.length, inner: [s + open.length, e] };
  };

  Enhancer.prototype.enclosingBlock = function (tags, at) {
    for (var i = 0; i < tags.length; i++) {
      var enc = this.enclosingPair(tags[i], at);
      if (enc) return { tag: tags[i], enc: enc };
    }
    return null;
  };

  Enhancer.prototype.unwrapPair = function (enc, unstar) {
    var mid = this.ta.value.slice(enc.inner[0], enc.inner[1]);
    var lead = mid.charAt(0) === '\n' ? 1 : 0;
    if (lead) mid = mid.slice(1);
    if (mid.charAt(mid.length - 1) === '\n') mid = mid.slice(0, -1);
    if (unstar) mid = mid.split('\n').map(function (l) { return l.replace(/^\[\*\]/, ''); }).join('\n');
    var head = enc.start + lead;
    var keep = Math.max(head, Math.min(head + mid.length, this.ta.selectionStart - (enc.inner[0] - enc.start) + lead));
    this.replaceRange(enc.start, enc.end, mid, keep);
  };

  Enhancer.prototype.inlineRun = function (tag, n) {
    var sel = INLINE_SEL[tag], live = this.live;
    if (!sel) return null;
    if (n && n.nodeType === 3) n = n.parentNode;
    while (n && n !== live) {
      if (n.nodeType === 1 && n.matches(sel)) return n;
      n = n.parentNode;
    }
    return null;
  };

  Enhancer.prototype.styleActive = function (tag, r) {
    var self = this;
    function has(n) { return !!self.inlineRun(tag, n); }
    if (r.collapsed) return has(r.startContainer);
    var live = this.live;
    var walker = document.createTreeWalker(live, NodeFilter.SHOW_TEXT, null);
    var any = false;
    while (walker.nextNode()) {
      var tn = walker.currentNode;
      if (!noZw(tn.nodeValue) || !r.intersectsNode(tn)) continue;
      if (!has(tn.parentNode)) return false;
      any = true;
    }
    return any;
  };

  Enhancer.prototype.unwrapStyle = function (tag, r) {
    var sel = INLINE_SEL[tag];
    var live = this.live;
    var sc = r.startContainer, so = r.startOffset, ec = r.endContainer, eo = r.endOffset;
    var els = toArray(live.querySelectorAll(sel)).filter(function (e) { return r.intersectsNode(e); });
    var headCutSc = els.some(function (e) { return e.contains(sc) && !(sc === e && so === 0); });
    var tailCutEc = els.some(function (e) { return e.contains(ec) && !(ec === e && eo === e.childNodes.length); });
    els.forEach(function (e) {
      if (sc === ec && sc.nodeType === 3 && e.childNodes.length === 1 && e.firstChild === sc) {
        var d = sc.nodeValue;
        if (so > 0) { var b = e.cloneNode(false); b.textContent = d.slice(0, so); e.parentNode.insertBefore(b, e); }
        if (eo < d.length) { var a = e.cloneNode(false); a.textContent = d.slice(eo); e.parentNode.insertBefore(a, e.nextSibling); }
        sc.nodeValue = d.slice(so, eo);
        return;
      }
      if (e.contains(sc) && !(sc === e && so === 0)) {
        var hr = document.createRange();
        hr.selectNodeContents(e);
        hr.setEnd(sc, so);
        var hf = hr.extractContents();
        if (hf.childNodes.length) {
          var before = e.cloneNode(false);
          before.appendChild(hf);
          e.parentNode.insertBefore(before, e);
          if (sc === ec) eo -= so;
        }
      }
      if (e.contains(ec) && !(ec === e && eo === e.childNodes.length)) {
        var tr = document.createRange();
        tr.selectNodeContents(e);
        tr.setStart(ec, eo);
        var tf = tr.extractContents();
        if (tf.childNodes.length) {
          var after = e.cloneNode(false);
          after.appendChild(tf);
          e.parentNode.insertBefore(after, e.nextSibling);
        }
      }
    });
    els.forEach(function (e) {
      if (e.parentNode && (e.textContent !== '' || r.containsNode(e, false))) {
        while (e.firstChild) e.parentNode.insertBefore(e.firstChild, e);
        e.parentNode.removeChild(e);
      }
    });
    var so2 = headCutSc ? 0 : so;
    var eo2 = tailCutEc ? (ec.nodeType === 3 ? ec.nodeValue.length : ec.childNodes.length) : eo;
    if (sc.nodeType === 3) so2 = Math.min(so2, sc.nodeValue.length);
    if (ec.nodeType === 3) eo2 = Math.min(eo2, ec.nodeValue.length);
    if (sc.nodeType === 1) so2 = Math.min(so2, sc.childNodes.length);
    if (ec.nodeType === 1) eo2 = Math.min(eo2, ec.childNodes.length);
    var rr2 = document.createRange();
    if (live.contains(sc) && live.contains(ec)) { rr2.setStart(sc, so2); rr2.setEnd(ec, eo2); }
    else { rr2.selectNodeContents(live); rr2.collapse(false); }
    applySel(rr2);
  };

  Enhancer.prototype.liveInline = function (tag) {
    var r = this.liveRange();
    if (!r) { this.live.focus(); r = this.liveRange(); }
    if (!r) return;
    function makeEl() {
      var e;
      if (tag === 'b') e = document.createElement('b');
      else if (tag === 'i') e = document.createElement('i');
      else if (tag === 'u') { e = document.createElement('u'); e.className = 'bb_underline'; }
      else if (tag === 'strike') { e = document.createElement('span'); e.className = 'bb_strike'; }
      else { e = document.createElement('span'); e.className = 'bb_spoiler'; }
      return e;
    }
    function wrapRange(rr) {
      var e = makeEl();
      try { rr.surroundContents(e); }
      catch (err) { e.appendChild(rr.extractContents()); rr.insertNode(e); }
      return e;
    }
    if (!r.collapsed) {
      if (this.styleActive(tag, r)) {
        this.unwrapStyle(tag, r);
        this.afterCommand();
        return;
      }
      var blocks = this.selectedBlocks();
      var multi = r.commonAncestorContainer === this.live || blocks.length > 1;
      var first = null, last = null;
      if (multi && blocks.length) {
        var targets = [];
        for (var b = 0; b < blocks.length; b++) {
          var innerBlocks = blocks[b].querySelectorAll(HEAD_SEL);
          if (innerBlocks.length) {
            for (var t = 0; t < innerBlocks.length; t++) targets.push(innerBlocks[t]);
          } else targets.push(blocks[b]);
        }
        var sC = r.startContainer, sO = r.startOffset, eC = r.endContainer, eO = r.endOffset;
        for (var i = 0; i < targets.length; i++) {
          var br = document.createRange();
          br.selectNodeContents(targets[i]);
          if (sC !== eC && targets[i].contains(sC)) { try { br.setStart(sC, sO); } catch (err0) {} }
          if (sC !== eC && targets[i].contains(eC)) { try { br.setEnd(eC, eO); } catch (err1) {} }
          if (br.collapsed) continue;
          last = wrapRange(br);
          if (!first) first = last;
        }
      } else {
        last = wrapRange(r);
        first = last;
      }
      if (first) this.selectInline(first, last);
      this.afterCommand();
      return;
    }
    var run = this.inlineRun(tag, r.startContainer);
    if (run) {
      if (isEmptyBox(run)) {
        var pad = document.createTextNode(ZW);
        run.parentNode.replaceChild(pad, run);
        this.restoreCaret(pad, 1);
      } else {
        this.caretAfterInline(run);
      }
      this.afterCommand();
      return;
    }
    var shell = makeEl();
    var inside = document.createTextNode(ZW);
    shell.appendChild(inside);
    r.insertNode(shell);
    this.restoreCaret(inside, 1);
    this.afterCommand();
  };

  Enhancer.prototype.headingTarget = function () {
    var first = null;
    for (var i = this.live.children.length - 1; i >= 0; i--) {
      var c = this.live.children[i];
      if (!isHeadingBox(c)) continue;
      if (noZw(c.textContent || '') !== '') return c;
      if (!first) first = c;
    }
    if (first) return first;
    this.ensureTrailingLine();
    return this.live.lastElementChild;
  };

  Enhancer.prototype.headingLines = function (blocks) {
    var out = [], i;
    for (i = 0; i < blocks.length; i++) {
      if (isHeadingBox(blocks[i])) out.push(blocks[i]);
    }
    if (out.length) return out;
    var top = blocks[0];
    if (!top || top.tagName !== 'BLOCKQUOTE') return out;
    for (var n = this.caretEl(); n && n !== top; n = n.parentNode) {
      if (n.parentNode === top && isHeadingBox(n)) return [n];
    }
    return out;
  };

  Enhancer.prototype.demoteHeading = function (b) {
    if (b.parentNode === this.live && !Array.prototype.some.call(b.children, isBlockEl)) {
      b.className = 'sre-line';
      return [];
    }
    return this.unwrapBlock(b);
  };

  Enhancer.prototype.liveHeading = function (tag) {
    if (this.caretCell()) return;
    var sb = this.caretStyledBox();
    if (sb && styledKind(sb.box) === 'code') return;
    var cr = this.liveRange();
    var sc = cr && cr.startContainer, so = cr ? cr.startOffset : 0;
    var blocks = this.selectedBlocks();
    if (!cr || !blocks.length) {
      var pick = this.headingTarget();
      blocks = [pick];
      sc = pick;
      so = pick.childNodes.length;
    } else {
      blocks = this.headingLines(blocks);
      if (!blocks.length) return;
    }
    var need = 0;
    for (var n = 0; n < blocks.length; n++) if (!hasAnyCls(blocks[n], HEADING_CLASS)) need += 9;
    if (this.refuseAdd(need)) return;
    var moved = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (hasAnyCls(b, HEADING_CLASS)) {
        if (hasCls(b, 'bb_' + tag)) moved = moved.concat(this.demoteHeading(b));
        else b.className = 'bb_' + tag;
      } else if (b.parentNode === this.live) {
        b.className = 'bb_' + tag;
      } else {
        var box = document.createElement('div');
        box.className = 'bb_' + tag;
        b.parentNode.insertBefore(box, b);
        box.appendChild(b);
      }
    }
    this.restoreAfter(sc, so, moved);
    this.afterCommand();
  };

  Enhancer.prototype.boxesOf = function (blocks, kind) {
    var hit = null;
    for (var i = 0; i < blocks.length; i++) {
      if (styledKind(blocks[i]) === kind) {
        if (!hit) hit = [];
        hit.push(blocks[i]);
      } else if (!isLine(blocks[i]) || noZw(blocks[i].textContent) !== '') {
        return null;
      }
    }
    return hit;
  };

  Enhancer.prototype.unwrapBoxes = function (boxes) {
    var r = this.liveRange();
    var sc = r && r.startContainer, so = r ? r.startOffset : 0;
    var moved = [];
    for (var i = 0; i < boxes.length; i++) moved = moved.concat(this.unwrapBlock(boxes[i]));
    this.restoreAfter(sc, so, moved);
    this.afterCommand();
  };

  Enhancer.prototype.liveQuote = function () {
    if (this.caretCell()) return;
    var cb = this.caretBlock();
    var blocks = cb && cb.tagName === 'BLOCKQUOTE' ? [cb] : this.selectedBlocks();
    var quoted = this.boxesOf(blocks, 'quote');
    if (quoted) { this.unwrapBoxes(quoted); return; }
    if (this.refuseAdd(17)) return;
    blocks = this.selectedBlocks();
    if (!blocks.length) {
      var lastEl = this.live.lastElementChild;
      if (!lastEl) { this.ensureTrailingLine(); lastEl = this.live.lastElementChild; }
      this.setCaret(lastEl, true);
      blocks = this.selectedBlocks();
      if (!blocks.length) return;
    }
    var bq = document.createElement('blockquote');
    bq.className = 'bb_blockquote';
    blocks[0].parentNode.insertBefore(bq, blocks[0]);
    for (var i = 0; i < blocks.length; i++) bq.appendChild(blocks[i]);
    this.caretIntoLastLine(bq);
    this.afterCommand();
  };

  Enhancer.prototype.caretIntoLastLine = function (box) {
    var ls = box.querySelectorAll('.sre-line');
    var line = ls.length ? ls[ls.length - 1] : box.lastElementChild;
    if (isEmptyBox(line)) {
      if (!line.querySelector('br')) line.innerHTML = '<br>';
      this.setCaret(line, false);
    } else {
      this.setCaret(line, true);
    }
  };

  Enhancer.prototype.quoteTarget = function () {
    var bq = null;
    for (var n = this.caretEl(); n && n !== this.live; n = n.parentNode) {
      if (n.tagName === 'BLOCKQUOTE') { bq = n; break; }
    }
    if (!bq) return null;
    var r = this.liveRange();
    var lines = [];
    for (var i = 0; i < bq.children.length; i++) {
      var k = bq.children[i];
      if (isLine(k) && (!r || r.intersectsNode(k))) lines.push(k);
    }
    return lines.length ? { bq: bq, lines: lines } : null;
  };

  Enhancer.prototype.liveCode = function () {
    if (this.caretCell()) return;
    var cb = this.caretStyledBox();
    var boxes = cb && styledKind(cb.box) === 'code' ? [cb.box] : this.boxesOf(this.selectedBlocks(), 'code');
    if (boxes) { this.unwrapBoxes(boxes); return; }
    if (this.refuseAdd(15)) return;
    var q = this.quoteTarget();
    if (q) {
      var qt = q.lines.map(function (b) { return noZw(b.innerText || '').replace(/\n$/, ''); }).join('\n');
      var qc = makeCodeBox(qt);
      q.bq.insertBefore(qc, q.lines[0]);
      for (var qj = 0; qj < q.lines.length; qj++) q.lines[qj].parentNode.removeChild(q.lines[qj]);
      if (!this.caretIntoLastLine(qc)) this.setCaret(qc, true);
      this.afterCommand();
      return;
    }
    var cblk = this.caretBlock();
    if (cblk && cblk.tagName === 'BLOCKQUOTE') return;
    var blocks = this.selectedBlocks();
    if (!blocks.length) return;
    var txt = blocks.map(function (b) { return b.innerText.replace(/\n$/, ''); }).join('\n');
    var code = makeCodeBox(txt);
    blocks[0].parentNode.insertBefore(code, blocks[0]);
    for (var i = 0; i < blocks.length; i++) blocks[i].parentNode.removeChild(blocks[i]);
    if (!this.caretIntoLastLine(code)) this.setCaret(code, true);
    this.afterCommand();
  };

  Enhancer.prototype.liveList = function (ordered) {
    if (this.caretCell()) return;
    var cbx = this.caretStyledBox();
    if (cbx && styledKind(cbx.box) === 'code') return;
    var lists = cbx && styledKind(cbx.box) === 'list' ? [cbx.box] : this.boxesOf(this.selectedBlocks(), 'list');
    if (lists) {
      var want = ordered ? 'OL' : 'UL';
      var sameKind = true;
      for (var ls = 0; ls < lists.length; ls++) if (lists[ls].tagName !== want) { sameKind = false; break; }
      if (sameKind) { this.unwrapBoxes(lists); return; }
      var first = null;
      for (var ls2 = 0; ls2 < lists.length; ls2++) {
        var one = lists[ls2];
        var swapped = document.createElement(want);
        swapped.className = one.className;
        while (one.firstChild) swapped.appendChild(one.firstChild);
        one.parentNode.replaceChild(swapped, one);
        if (!first) first = swapped;
      }
      this.setCaret(firstItem(first), true);
      this.afterCommand();
      return;
    }
    var ql = this.quoteTarget();
    if (ql) {
      if (this.refuseAdd(ql.lines.length * 4 + 16)) return;
      var qul = document.createElement(ordered ? 'ol' : 'ul');
      qul.className = qul.tagName === 'OL' ? 'bb_ol' : 'bb_ul';
      ql.bq.insertBefore(qul, ql.lines[0]);
      for (var qi = 0; qi < ql.lines.length; qi++) {
        var qli = document.createElement('li');
        while (ql.lines[qi].firstChild) qli.appendChild(ql.lines[qi].firstChild);
        ensureBr(qli);
        qul.appendChild(qli);
        ql.lines[qi].parentNode.removeChild(ql.lines[qi]);
      }
      this.setCaret(firstItem(qul), true);
      this.afterCommand();
      return;
    }
    var cblkL = this.caretBlock();
    if (cblkL && (cblkL.tagName === 'BLOCKQUOTE' || hasCls(cblkL, 'bb_code'))) return;
    var blocks = this.selectedBlocks();
    if (!blocks.length) return;
    if (this.refuseAdd(blocks.length * 4 + 16)) return;
    var ul = document.createElement(ordered ? 'ol' : 'ul');
    ul.className = ordered ? 'bb_ol' : 'bb_ul';
    blocks[0].parentNode.insertBefore(ul, blocks[0]);
    for (var i = 0; i < blocks.length; i++) {
      var li2 = document.createElement('li');
      while (blocks[i].firstChild) li2.appendChild(blocks[i].firstChild);
      ul.appendChild(li2);
      blocks[i].parentNode.removeChild(blocks[i]);
    }
    this.setCaret(firstItem(ul), true);
    this.afterCommand();
  };

  Enhancer.prototype.liveHr = function () {
    if (this.caretCell()) return;
    if (this.refuseAdd(11)) return;
    var hr = document.createElement('hr');
    hr.className = 'bb_hr';
    this.insertBlock(hr);
    var line = emptyLine();
    hr.parentNode.insertBefore(line, hr.nextSibling);
    this.setCaret(line, false);
    this.afterCommand();
  };

  // 弹窗 UI：超链接输入对话框、表格尺寸选择器
  var closeLinkDlg = null;

  Enhancer.prototype.linkDialog = function (initText, initUrl, onOk, onCancel) {
    if (closeLinkDlg) closeLinkDlg(true);

    var mask = document.createElement('div');
    mask.className = 'sre-dlg-mask';
    var panel = document.createElement('div');
    panel.className = 'sre-dlg';

    function field(labelText, value) {
      var f = document.createElement('div');
      f.className = 'sre-dlg-field';
      var l = document.createElement('div');
      l.className = 'sre-dlg-label';
      l.textContent = labelText;
      var inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'sre-dlg-input';
      inp.spellcheck = false;
      inp.value = value || '';
      f.appendChild(l);
      f.appendChild(inp);
      panel.appendChild(f);
      return inp;
    }

    var urlIn = field(L('链接地址', 'URL'), initUrl || '');
    var err = document.createElement('div');
    err.className = 'sre-dlg-err';
    err.textContent = L('仅支持 http/https/steam 链接', 'Only http/https/steam links are supported');
    panel.appendChild(err);
    var textIn = field(L('链接文字', 'Link text'), initText);

    var btns = document.createElement('div');
    btns.className = 'sre-dlg-btns';
    function makeBtn(cls, label) {
      var a = document.createElement('a');
      a.href = 'javascript:void(0)';
      a.className = cls;
      var s = document.createElement('span');
      s.textContent = label;
      a.appendChild(s);
      return a;
    }
    var cancel = makeBtn('sre-dlg-btn sre-dlg-cancel', L('取消', 'Cancel'));
    var ok = makeBtn('sre-dlg-btn sre-dlg-ok', L('确定', 'OK'));
    btns.appendChild(cancel);
    btns.appendChild(ok);
    panel.appendChild(btns);
    mask.appendChild(panel);
    document.body.appendChild(mask);

    function close(cancelled) {
      if (closeLinkDlg === close) closeLinkDlg = null;
      mask.removeEventListener('keydown', onKey, true);
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      if (cancelled && onCancel) onCancel();
    }
    closeLinkDlg = close;
    function submit() {
      var raw = urlIn.value.replace(/^\s+|\s+$/g, '');
      var text = textIn.value.replace(/^\s+|\s+$/g, '');
      if (!raw) {
        if (!initUrl) {
          err.className = 'sre-dlg-err sre-dlg-err-on';
          urlIn.focus();
          return;
        }
        close(false);
        onOk('', text);
        return;
      }
      var url = safeUrl(raw);
      if (!url) {
        err.className = 'sre-dlg-err sre-dlg-err-on';
        urlIn.focus();
        return;
      }
      close(false);
      onOk(url, text);
    }
    function onKey(e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submit(); }
    }
    mask.addEventListener('keydown', onKey, true);
    cancel.addEventListener('mousedown', function (e) { e.preventDefault(); });
    cancel.addEventListener('click', function (e) { e.preventDefault(); close(true); });
    ok.addEventListener('mousedown', function (e) { e.preventDefault(); });
    ok.addEventListener('click', function (e) { e.preventDefault(); submit(); });
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(true); });
    urlIn.focus();
    if (initUrl) urlIn.select();
  };

  Enhancer.prototype.liveLink = function () {
    var self = this;
    var r = this.liveRange();
    if (!r) { this.live.focus(); r = this.liveRange(); }
    if (!r) return;
    var saved = r.cloneRange();
    var up = saved.startContainer.nodeType === 3 ? saved.startContainer.parentNode : saved.startContainer;
    while (up && up !== this.live && !(up.tagName === 'A' && hasCls(up, 'bb_link'))) up = up.parentNode;
    var inLink = up && up !== this.live ? up : null;
    var selText = saved.collapsed ? (inLink ? noZw(inLink.textContent) : '') : noZw(saved.toString());
    this.linkDialog(selText, inLink ? inLink.getAttribute('href') || '' : '', function (url, text) {
      if (!self.live.contains(saved.commonAncestorContainer)) return;
      if (!url) {
        var box = inLink;
        if (!box) return;
        var host = box.parentNode;
        while (box.firstChild) host.insertBefore(box.firstChild, box);
        host.removeChild(box);
        self.setCaret(host, true);
        self.afterCommand();
        return;
      }
      if (inLink) {
        inLink.setAttribute('href', url);
        inLink.textContent = text || url;
        self.setCaret(inLink, true);
        self.afterCommand();
        return;
      }
      var a = document.createElement('a');
      a.className = 'bb_link';
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = text || url;
      saved.deleteContents();
      saved.insertNode(a);
      self.setCaret(a, true);
      self.afterCommand();
    }, function () {
      if (!self.live.contains(saved.commonAncestorContainer)) return;
      self.live.focus();
      applySel(saved);
    });
  };

  Enhancer.prototype.liveTable = function (rows, cols) {
    if (this.caretCell()) return;
    var bb = tableBB(rows || 2, cols || 2);
    if (this.refuseAdd(bb.length)) return;
    var holder = document.createElement('div');
    holder.innerHTML = renderLive(bb);
    var t = holder.firstChild;
    this.insertBlock(t);
    var cell = t.querySelector('th');
    var cr = document.createRange();
    cr.selectNodeContents(cell);
    applySel(cr);
    this.afterCommand();
  };

  Enhancer.prototype.caretLi = function () {
    var lr = this.liveRange();
    if (!lr) return null;
    var ln = lr.startContainer;
    if (ln && ln.nodeType === 3) ln = ln.parentNode;
    var orig = ln;
    while (ln && ln !== this.live) {
      if (ln.nodeType === 1 && ln.tagName === 'LI') return ln;
      ln = ln.parentNode;
    }
    var cb = null;
    for (var q = orig; q && q !== this.live; q = q.parentNode) {
      if (q.nodeType === 1 && (q.tagName === 'UL' || q.tagName === 'OL')) { cb = q; break; }
    }
    if (cb) {
      var kids = cb.children;
      if (!kids.length) return null;
      var idx = (orig === cb) ? lr.startOffset : -1;
      if (idx < 0 || idx >= kids.length) idx = kids.length - 1;
      while (idx > 0 && kids[idx] && kids[idx].tagName !== 'LI') idx--;
      if (kids[idx] && kids[idx].tagName === 'LI') return kids[idx];
    }
    return null;
  };

  Enhancer.prototype.listIndent = function (forward) {
    var curLi = this.caretLi();
    if (!curLi) return false;
    var parentUl = curLi.parentNode;
    if (forward) {
      var prevLi = curLi.previousElementSibling;
      if (!prevLi || prevLi.tagName !== 'LI') return false;
      var nested = null;
      for (var k = 0; k < prevLi.children.length; k++) {
        if (prevLi.children[k].tagName === 'UL' || prevLi.children[k].tagName === 'OL') { nested = prevLi.children[k]; break; }
      }
      if (!nested) {
        nested = document.createElement(parentUl.tagName.toLowerCase());
        nested.className = parentUl.tagName === 'OL' ? 'bb_ol' : 'bb_ul';
        prevLi.appendChild(nested);
      }
      nested.appendChild(curLi);
    } else {
      var ancestorLi = parentUl.parentNode;
      if (!ancestorLi || ancestorLi.tagName !== 'LI') return false;
      ancestorLi.parentNode.insertBefore(curLi, ancestorLi.nextSibling);
      if (!parentUl.children.length) parentUl.parentNode.removeChild(parentUl);
    }
    this.setCaret(curLi, false);
    this.syncFromLive();
    return true;
  };

  // 键盘块语义：Enter 拆分/新建块、Backspace/Delete 合并/退出块、Tab 列表缩进
  Enhancer.prototype.onKey = function (e, mode) {
    if (e.isComposing || e.keyCode === 229) return;
    var mod = e.ctrlKey || e.metaKey;
    if (mode === 'live' && e.key === 'Tab' && !mod) {
      if (this.listIndent(!e.shiftKey)) { e.preventDefault(); return; }
    }
    if (mode === 'live' && e.key === 'Backspace' && !mod) {
      var lr0 = this.liveRange();
      if (lr0 && lr0.collapsed && this.backspaceBoundary(lr0)) { e.preventDefault(); return; }
    }
    if (mode === 'live' && e.key === 'Delete' && !mod) {
      var lr1 = this.liveRange();
      if (lr1 && lr1.collapsed && this.deleteBoundary(lr1)) { e.preventDefault(); return; }
    }
    if (mode === 'live' && e.key === 'Enter' && !e.shiftKey && !mod) {
      var headBox = this.caretHeadingBox();
      if (headBox && this.splitHeading(headBox, this.liveRange())) { e.preventDefault(); return; }
      var cb = this.caretBlock();
      if (cb && cb.parentNode === this.live && (cb.tagName === 'DIV' || cb.tagName === 'P') && !hasCls(cb, 'bb_code')) {
        e.preventDefault();
        var r = this.liveRange();
        var nd = lineEl();
        if (r) {
          var tail = document.createRange();
          tail.selectNodeContents(cb);
          tail.setStart(r.startContainer, r.startOffset);
          nd.appendChild(tail.extractContents());
        }
        ensureBr(nd);
        ensureBr(cb);
        cb.parentNode.insertBefore(nd, cb.nextSibling);
        this.setCaret(nd, false);
        this.syncFromLive();
        return;
      }
      var sbList = this.caretStyledBox();
      var listEl = sbList && styledKind(sbList.box) === 'list' ? sbList.box : null;
      if (listEl) {
        var curLi = this.caretLi();
        if (curLi) {
          var lr = this.liveRange();
          if (lr && !curLi.contains(lr.startContainer)) {
            this.setCaret(curLi, true);
            lr = this.liveRange();
          }
          e.preventDefault();
          var lt = document.createRange();
          lt.selectNodeContents(curLi);
          lt.setStart(lr.startContainer, lr.startOffset);
          var newLi = document.createElement('li');
          newLi.appendChild(lt.extractContents());
          ensureBr(newLi);
          ensureBr(curLi);
          curLi.parentNode.insertBefore(newLi, curLi.nextSibling);
          this.setCaret(newLi, false);
          this.syncFromLive();
          return;
        }
      }
      var cell = this.caretCell();
      if (cell) {
        e.preventDefault();
        var row = cell.parentNode;
        var body = row.parentNode;
        var idx = idxOf(row.children, cell);
        var nextRow = row.nextElementSibling;
        if (nextRow) {
          this.setCaret(nextRow.children[Math.min(idx, nextRow.children.length - 1)], false);
        } else {
          var nr = document.createElement('tr');
          for (var ni = 0; ni < row.children.length; ni++) {
            var nc = document.createElement('td');
            nc.className = 'bb_table_td';
            nc.innerHTML = '<br>';
            nr.appendChild(nc);
          }
          body.insertBefore(nr, row.nextSibling);
          this.setCaret(nr.children[Math.min(idx, nr.children.length - 1)], false);
        }
        this.syncFromLive();
        return;
      }
      var sbBox = this.caretStyledBox();
      var boxKind = sbBox && styledKind(sbBox.box);
      var groupBox = (boxKind === 'code' || boxKind === 'quote') ? sbBox.box : null;
      if (groupBox) {
        var rin = this.liveRange();
        if (rin) {
          var post = document.createRange();
          post.selectNodeContents(groupBox);
          post.setStart(rin.startContainer, rin.startOffset);
          var ln0 = rin.startContainer;
          if (ln0.nodeType === 3) ln0 = ln0.parentNode;
          while (ln0 && ln0.parentNode !== groupBox) ln0 = ln0.parentNode;
          var lineEmpty = ln0 && ln0 !== groupBox && isEmptyBox(ln0);
          if (post.toString() === '' && lineEmpty) {
            e.preventDefault();
            if (ln0 && isEmptyBox(ln0)) groupBox.removeChild(ln0);
            var cd = emptyLine();
            groupBox.parentNode.insertBefore(cd, groupBox.nextSibling);
            this.setCaret(cd, false);
            this.syncFromLive();
            return;
          }
          if (ln0 && ln0 !== groupBox) {
            e.preventDefault();
            var tail2 = document.createRange();
            tail2.selectNodeContents(ln0);
            tail2.setStart(rin.startContainer, rin.startOffset);
            var nline = lineEl();
            nline.appendChild(tail2.extractContents());
            ensureBr(nline);
            ensureBr(ln0);
            ln0.parentNode.insertBefore(nline, ln0.nextSibling);
            this.setCaret(nline, false);
            this.syncFromLive();
            return;
          }
        }
      }
    }
    if (!mod) return;
    var k = e.key.toLowerCase();
    var live = mode === 'live';
    if (e.shiftKey && k === 's') { e.preventDefault(); live ? this.liveInline('spoiler') : this.inlineCmd('spoiler'); }
    else if (e.altKey && (k === '1' || k === '2' || k === '3')) { e.preventDefault(); live ? this.liveHeading('h' + k) : this.blockCmd('h' + k); }
    else if (k === 'b') { e.preventDefault(); live ? this.liveInline('b') : this.inlineCmd('b'); }
    else if (k === 'i') { e.preventDefault(); live ? this.liveInline('i') : this.inlineCmd('i'); }
    else if (k === 'u') { e.preventDefault(); live ? this.liveInline('u') : this.inlineCmd('u'); }
    else if (k === 'k') { e.preventDefault(); live ? this.liveLink() : this.linkCmd(); }
  };

  Enhancer.prototype.liveMarkdown = function () {
    var stray = toArray(this.live.childNodes);
    for (var s = 0; s < stray.length; s++) {
      var sn = stray[s];
      if ((sn.nodeType === 3 && sn.nodeValue !== '') || (sn.nodeType === 1 && sn.tagName === 'BR')) {
        var wd = lineEl();
        this.live.insertBefore(wd, sn);
        wd.appendChild(sn);
      }
    }
    var r = this.liveRange();
    if (!r || !r.collapsed) return;
    this.repairEmptyBlocks();
    var cb = this.caretBlock();
    if (!cb || cb.tagName !== 'DIV') return;
    if (!isLine(cb) && (cb.className || '') !== '') return;
    if (cb.querySelector('b,i,u,s,span,a,div,blockquote,ul,ol,table')) return;
    if (cb.querySelector('br')) return;
    var text = cb.textContent;
    var n = r.startContainer;
    var off = r.startOffset;
    if (n.nodeType === 3) {
      var prev = n.previousSibling;
      while (prev) { off += (prev.textContent || '').length; prev = prev.previousSibling; }
    }
    if (off !== text.length) return;
    var m;
    if ((m = /^(#{1,3}) $/.exec(text))) {
      cb.className = 'bb_h' + m[1].length;
      cb.innerHTML = '<br>';
      this.setCaret(cb, false);
      this.syncFromLive();
      return;
    }
    if (/^> $/.test(text)) {
      var bq = document.createElement('blockquote');
      bq.className = 'bb_blockquote';
      var dl = emptyLine();
      bq.appendChild(dl);
      cb.parentNode.replaceChild(bq, cb);
      this.setCaret(dl, false);
      this.syncFromLive();
      return;
    }
    if ((m = /^(-|1\.) $/.exec(text))) {
      var ul = document.createElement(m[1] === '-' ? 'ul' : 'ol');
      ul.className = ul.tagName === 'OL' ? 'bb_ol' : 'bb_ul';
      var li = document.createElement('li');
      li.innerHTML = '<br>';
      ul.appendChild(li);
      cb.parentNode.replaceChild(ul, cb);
      this.setCaret(li, false);
      this.syncFromLive();
      return;
    }
    if (text === '---') {
      var hr = document.createElement('hr');
      hr.className = 'bb_hr';
      var nl = emptyLine();
      cb.parentNode.replaceChild(hr, cb);
      hr.parentNode.insertBefore(nl, hr.nextSibling);
      this.setCaret(nl, false);
      this.syncFromLive();
      return;
    }
    var md = mdInline(text);
    if (md) {
      cb.innerHTML = renderLive(text.slice(0, md.index) + md.text).replace(/^<div class="sre-line">/, '').replace(/<\/div>$/, '');
      this.setCaret(cb, true);
      this.syncFromLive();
    }
  };

  Enhancer.prototype.replaceRange = function (a, b, text, caret) {
    var ta = this.ta;
    ta.value = ta.value.slice(0, a) + text + ta.value.slice(b);
    ta.selectionStart = ta.selectionEnd = caret;
    ta.focus();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  };

  Enhancer.prototype.setCursor = function (at) {
    var ta = this.ta;
    ta.selectionStart = ta.selectionEnd = at;
    ta.focus();
  };

  Enhancer.prototype.lineRange = function () {
    var ta = this.ta;
    var v = ta.value;
    var ls = ta.selectionStart > 0 ? v.lastIndexOf('\n', ta.selectionStart - 1) + 1 : 0;
    var le = v.indexOf('\n', ta.selectionEnd);
    if (le < 0) le = v.length;
    return [ls, le];
  };

  Enhancer.prototype.inlineCmd = function (tag) {
    var ta = this.ta, a = ta.selectionStart, b = ta.selectionEnd, v = ta.value;
    var open = '[' + tag + ']', close = '[/' + tag + ']';
    if (b - a >= open.length + close.length && v.slice(a, a + open.length) === open && v.slice(b - close.length, b) === close) {
      var body = v.slice(a + open.length, b - close.length);
      this.replaceRange(a, b, body, a + body.length);
      return;
    }
    if (a >= open.length && v.slice(a - open.length, a) === open && v.slice(b, b + close.length) === close) {
      this.replaceRange(a - open.length, b + close.length, v.slice(a, b), b - open.length);
      return;
    }
    if (b > a) {
      this.replaceRange(a, b, open + v.slice(a, b) + close, b + open.length + close.length);
      return;
    }
    var enc = this.enclosingPair(tag, a);
    if (enc) {
      if (enc.inner[1] === enc.inner[0]) this.replaceRange(enc.start, enc.end, '', enc.start);
      else this.setCursor(enc.end);
      return;
    }
    this.replaceRange(a, a, open + close, a + open.length);
  };

  Enhancer.prototype.blockCmd = function (tag) {
    var r = this.lineRange();
    var body = this.ta.value.slice(r[0], r[1]);
    var open = '[' + tag + ']', close = '[/' + tag + ']';
    if (body.indexOf('\n') === -1) {
      var lead = body.match(/^\s*/)[0];
      var core = body.slice(lead.length);
      if (core.indexOf(open) === 0 && core.length >= open.length + close.length && core.slice(-close.length) === close) {
        var inner = core.slice(open.length, core.length - close.length);
        var at = r[0] + lead.length;
        this.replaceRange(r[0], r[1], lead + inner, at + inner.length);
        return;
      }
    }
    var enc = this.enclosingPair(tag, this.ta.selectionStart);
    if (enc) { this.unwrapPair(enc); return; }
    if (/^h[123]$/.test(tag)) {
      var run = this.enclosingBlock(['h1', 'h2', 'h3'], this.ta.selectionStart);
      if (run) {
        var mid = this.ta.value.slice(run.enc.inner[0], run.enc.inner[1]);
        this.replaceRange(run.enc.start, run.enc.end, open + mid + close,
          this.ta.selectionStart + tag.length - run.tag.length);
        return;
      }
    }
    this.replaceRange(r[0], r[1], open + body + close, r[0] + open.length + body.length);
  };

  Enhancer.prototype.hrCmd = function () {
    var ta = this.ta;
    var a = ta.selectionStart;
    this.replaceRange(a, ta.selectionEnd, '\n[hr][/hr]\n', a + 11);
  };

  Enhancer.prototype.listCmd = function (ordered) {
    var tag = ordered ? 'olist' : 'list';
    var at = this.ta.selectionStart;
    var same = this.enclosingPair(tag, at);
    if (same) { this.unwrapPair(same, true); return; }
    var alt = this.enclosingPair(ordered ? 'list' : 'olist', at);
    if (alt) {
      var altTag = ordered ? 'list' : 'olist';
      var mid = this.ta.value.slice(alt.inner[0], alt.inner[1]);
      this.replaceRange(alt.start, alt.end, '[' + tag + ']' + mid + '[/' + tag + ']', at + tag.length - altTag.length);
      return;
    }
    var r = this.lineRange();
    var body = this.ta.value.slice(r[0], r[1]);
    var items = body.split('\n').map(function (l) { return l.indexOf('[*]') === 0 ? l : '[*]' + l; }).join('\n');
    var open = '[' + tag + ']\n';
    this.replaceRange(r[0], r[1], open + items + '\n[/' + tag + ']', r[0] + open.length + items.length);
  };

  Enhancer.prototype.urlPair = function (at) {
    var v = this.ta.value, open = '[url', close = '[/url]';
    var s = v.lastIndexOf(open, at - 1);
    if (s < 0) return null;
    var bracket = v.indexOf(']', s + open.length);
    if (bracket < 0) return null;
    var e = v.indexOf(close, bracket + 1);
    if (e < 0 || at > e + close.length) return null;
    var nested = v.indexOf(open, bracket + 1);
    if (nested >= 0 && nested < e) return null;
    var eq = v.charAt(s + open.length) === '=' ? s + open.length : -1;
    return {
      start: s, end: e + close.length, inner: [bracket + 1, e],
      url: eq < 0 ? '' : v.slice(eq + 1, bracket),
    };
  };

  Enhancer.prototype.linkCmd = function () {
    var self = this;
    var ta = this.ta;
    var a = ta.selectionStart, b = ta.selectionEnd;
    var enc = this.urlPair(a) || this.urlPair(b);
    var inner = enc ? ta.value.slice(enc.inner[0], enc.inner[1]) : '';
    var sel = ta.value.slice(a, b);
    if (enc && (!sel || (a < enc.inner[0] && b > enc.inner[1]))) sel = inner || sel;
    this.linkDialog(sel, enc ? (enc.url || inner) : '', function (url, text) {
      if (!url) {
        if (enc) self.unwrapPair(enc);
        return;
      }
      var body = '[url=' + url + ']' + (text || url) + '[/url]';
      if (enc && a >= enc.start && b <= enc.end) {
        self.replaceRange(enc.start, enc.end, body, enc.start + body.length);
        return;
      }
      self.replaceRange(a, b, body, a + body.length);
    }, function () { ta.focus(); });
  };

  Enhancer.prototype.tableCmd = function (rows, cols) {
    var ta = this.ta;
    var tpl = tableBB(rows || 2, cols || 2);
    var at = ta.selectionEnd;
    var enc = this.enclosingPair('table', ta.selectionStart) || this.enclosingPair('table', at);
    if (enc) at = enc.end;
    this.replaceRange(at, at, tpl, at + tpl.length);
  };

  var closeGridPop = null;

  Enhancer.prototype.tablePicker = function (anchor) {
    var self = this;
    if (closeGridPop) {
      var same = closeGridPop.anchor === anchor;
      closeGridPop();
      if (same) return;
    }
    var MAX_C = 9, MAX_R = 9;
    var pop = document.createElement('div');
    pop.className = 'sre-grid-pop';
    var body = document.createElement('div');
    body.className = 'sre-grid-body';
    var grid = document.createElement('div');
    grid.className = 'sre-grid';
    grid.style.gridTemplateColumns = 'repeat(' + MAX_C + ', 14px)';
    var label = document.createElement('div');
    label.className = 'sre-grid-size';
    var cells = [], curC = 2, curR = 2;
    function paint() {
      for (var i = 0; i < cells.length; i++) {
        var el = cells[i];
        var on = +el.dataset.c <= curC && +el.dataset.r <= curR;
        el.className = 'sre-grid-cell' + (on ? ' sre-grid-on' : '');
      }
      label.textContent = curC + ' x ' + curR;
    }
    for (var r = 1; r <= MAX_R; r++) {
      for (var c = 1; c <= MAX_C; c++) {
        var cell = document.createElement('div');
        cell.className = 'sre-grid-cell';
        cell.dataset.r = r;
        cell.dataset.c = c;
        cell.addEventListener('mousedown', function (e) { e.preventDefault(); });
        cell.addEventListener('mouseenter', function () { curC = +this.dataset.c; curR = +this.dataset.r; paint(); });
        cell.addEventListener('click', function () {
          var nR = +this.dataset.r, nC = +this.dataset.c;
          close();
          if (self.mode === 'source') self.tableCmd(nR, nC);
          else self.liveTable(nR, nC);
        });
        grid.appendChild(cell);
        cells.push(cell);
      }
    }
    paint();
    body.appendChild(grid);
    body.appendChild(label);
    pop.appendChild(body);

    var clipper = null;
    for (var up = anchor.parentElement; up && up !== document.body; up = up.parentElement) {
      var ocs = getComputedStyle(up);
      if (ocs.overflowX !== 'visible' || ocs.overflowY !== 'visible') clipper = up;
    }
    var host = clipper ? clipper.parentElement : self.live.parentNode;
    var hostPos = host.style.position;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(pop);
    var hr = host.getBoundingClientRect();
    var ar = anchor.getBoundingClientRect();
    pop.style.left = Math.max(0, Math.round(ar.right - hr.left - pop.offsetWidth)) + 'px';
    pop.style.top = Math.max(0, Math.round(ar.bottom - hr.top)) + 'px';
    function close() {
      if (closeGridPop === close) closeGridPop = null;
      document.removeEventListener('mousedown', onDoc, true);
      document.removeEventListener('keydown', onEsc, true);
      if (pop.parentNode) pop.parentNode.removeChild(pop);
      host.style.position = hostPos;
    }
    closeGridPop = close;
    close.anchor = anchor;
    function onDoc(e) { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); }
    function onEsc(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }
    setTimeout(function () {
      if (!pop.parentNode) return;
      document.addEventListener('mousedown', onDoc, true);
      document.addEventListener('keydown', onEsc, true);
    }, 0);
  };

  Enhancer.prototype.markdownRules = function () {
    var ta = this.ta;
    if (ta.selectionStart !== ta.selectionEnd) return;
    var v = ta.value, p = ta.selectionStart;
    var ls = p > 0 ? v.lastIndexOf('\n', p - 1) + 1 : 0;
    var le = v.indexOf('\n', p);
    if (le < 0) le = v.length;
    var before = v.slice(ls, p);
    var tail = v.slice(p, le);
    var md = mdInline(before);
    if (md) {
      this.replaceRange(ls + md.index, p, md.text, ls + md.index + md.text.length);
      return;
    }
    var hm = /^(#{1,3}) $/.exec(before);
    if (hm) {
      var ht = 'h' + hm[1].length;
      this.replaceRange(ls, le, '[' + ht + ']' + tail + '[/' + ht + ']', ls + ht.length + 2 + tail.length);
      return;
    }
    if (/^---+$/.test(before) && p === le) {
      this.replaceRange(ls, le, '[hr][/hr]\n', ls + 10);
      return;
    }
    if (before === '> ') {
      this.replaceRange(ls, le, '[quote]' + tail + '[/quote]', ls + 7 + tail.length);
      return;
    }
    if (before === '- ' || before === '* ' || before === '1. ') {
      var lt = before === '1. ' ? 'olist' : 'list';
      var lo = '[' + lt + ']\n[*]';
      this.replaceRange(ls, le, lo + tail + '\n[/' + lt + ']', ls + lo.length + tail.length);
      return;
    }
  };

  var SELECTORS = [
    '#game_recommendation',
    '#ReviewEditTextArea',
    '.editGuideSubSectionDescField',
    '#blotter_statuspost_textarea',        // 个人动态主页的状态发布输入框
    'textarea[name="status_text"]',        // 状态发布表单兼容
    '#modalContent textarea[cols="90"]'    // 「分享到 Steam / 发布状态」弹窗（React 受控输入框）
  ];
  // 个人资料编辑页的「概要」框（React 受控输入框），只在对应的编辑页匹配
  if (location.hostname === 'steamcommunity.com' && /\/edit\/info\/?$/i.test(location.pathname)) {
    SELECTORS.push('textarea[name="summary"]');
  }
  var SELECTOR_STR = SELECTORS.join(',');
  var REVIEW_HOST_SEL = '.review_posted_ctn, .review_controls_right';
  var HIT_SEL = SELECTOR_STR + ',' + REVIEW_HOST_SEL;

  function injectReviewButtons() {
    if (location.hostname !== 'store.steampowered.com') return;

    var ta = document.querySelector('#game_recommendation');
    var ctn = document.querySelector('.review_posted_ctn');
    if (ta && ctn) discardDraft(ta);
    var editing = ta && ta.offsetParent !== null;
    var oldBtns = document.querySelectorAll('[data-sre-review-btn]');
    for (var i = 0; i < oldBtns.length; i++) {
      oldBtns[i].parentNode.removeChild(oldBtns[i]);
    }
    if (editing) return;
    if (!ctn) return;

    var src = ta ? ta.value : '';
    if (!src || !src.trim()) return;

    var rightCtn = ctn.querySelector('.review_controls_right');
    var refBtn = rightCtn ? rightCtn.querySelector('a.btnv6_lightblue_blue') : null;
    if (!refBtn) return;
    ensureCss();

    function makeBtn(label, onClick) {
      var a = document.createElement('a');
      a.className = refBtn.className;
      a.href = 'javascript:void(0)';
      a.setAttribute('data-sre-review-btn', '1');
      var sp = document.createElement('span'); sp.textContent = label; a.appendChild(sp);
      a.addEventListener('click', function (e) { e.preventDefault(); onClick(a); });
      return a;
    }

    var b1 = makeBtn(L('复制为 Markdown', 'Copy as Markdown'), function (btn) {
      copyToClipboard(bbToMarkdown(ta.value)).then(function (ok) {
        hintTip(btn, ok ? L('复制成功', 'Copied') : L('复制失败', 'Copy failed'));
      });
    });

    var b2 = makeBtn(L('复制为纯文本', 'Copy as Plain Text'), function (btn) {
      copyToClipboard(bbToPlainText(ta.value)).then(function (ok) {
        hintTip(btn, ok ? L('复制成功', 'Copied') : L('复制失败', 'Copy failed'));
      });
    });

    rightCtn.insertBefore(b2, rightCtn.firstElementChild);
    rightCtn.insertBefore(b1, b2.nextSibling);
  }

  function attach(ta) {
    if (ta.__sre || !ta.parentElement) return;
    ensureCss();
    var draft = loadDraft(ta);
    var restored = null;
    if (draft && !ta.value.trim()) {
      if (boxOpen(ta)) { restored = ta.value; ta.value = draft; }
      else ta.__srePendingDraft = draft;
    }
    ta.__sre = new Enhancer(ta);
    // React（如「分享到动态」弹窗）与资料编辑页概要框的 value 写入绕过 React 自身 setter（走原型原生 setter），
    // 让 value 变化不更新 valueTracker，随后的 input 事件才能触发 onChange
    var protoDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    var valDesc = (ta.__sre && ta.__sre.profileSummary) ? protoDesc :
      (Object.getOwnPropertyDescriptor(ta, 'value') || protoDesc);
    if (valDesc && valDesc.get && valDesc.set) {
      var inst = ta.__sre;
      try {
        Object.defineProperty(ta, 'value', {
          configurable: true,
          get: function () { return valDesc.get.call(this); },
          set: function (v) {
            var prev = valDesc.get.call(this);
            valDesc.set.call(this, v);
            if (!inst.syncing && String(v) !== prev) inst.externalWrite(v, prev);
          }
        });
      } catch (e) {}
    }
    var saveTimer = null;
    ta.__sreSave = function () {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () { saveDraft(ta); }, 600);
    };
    ta.__sreFlush = function () {
      clearTimeout(saveTimer);
      saveDraft(ta);
    };
    if (restored !== null) ta.__sre.notifyRestored(restored);
    if (ta.__srePendingDraft) {
      ta.addEventListener('focus', function () { flushPending(ta); });
      ta.__sre.live.addEventListener('focus', function () { flushPending(ta); });
    }
  }

  // 单个输入框挂载失败不影响其余输入框；失败时回滚 DOM，允许后续扫描重试
  function mount(ta) {
    try {
      attach(ta);
      flushPending(ta);
    } catch (e) {
      var inst = ta.__sre;
      if (inst) {
        if (inst.statusRO) inst.statusRO.disconnect();
        var ix = instances.indexOf(inst);
        if (ix >= 0) instances.splice(ix, 1);
        if (inst.statusWrap && inst.statusWrap.parentNode) inst.statusWrap.parentNode.removeChild(inst.statusWrap);
        var col = inst.live && inst.live.parentElement;
        if (col && col.parentNode && hasCls(col, 'sre-col')) {
          if (col.contains(ta)) col.parentNode.insertBefore(ta, col);
          col.parentNode.removeChild(col);
        }
        ta.style.display = '';
        delete ta.__sre;
      }
      if (window.console) console.warn('[SRE] 挂载失败', e);
    }
  }

  function scan() {
    var list = document.querySelectorAll(SELECTOR_STR);
    for (var i = 0; i < list.length; i++) mount(list[i]);
    relocateBars();
    pruneInstances();
  }

  // 概要框表情行可能由 React 晚于 textarea 渲染：出现后把工具栏迁入对应行
  function relocateBars() {
    for (var i = 0; i < instances.length; i++) {
      var inst = instances[i];
      if (!inst.profileSummary) continue;
      if (inst.statusCtn && inst.statusCtn.isConnected) continue;
      var row = findSummaryRow(inst.ta);
      if (!row || row === inst.statusCtn) continue;
      var wrap = inst.statusWrap || (inst.bar && inst.bar.parentElement);
      if (!wrap) continue;
      wrap.classList.add('sre-status-wrap');
      row.classList.add('sre-summary-ctn');
      inst.statusWrap = wrap;
      inst.statusCtn = row;
      inst.statusBar = inst.bar;
      row.appendChild(wrap);
      inst.watchRow();
    }
  }

  // 页面切换或 React 重建会移除旧输入框：释放对应观察器，避免实例堆积
  function pruneInstances() {
    for (var i = instances.length - 1; i >= 0; i--) {
      var inst = instances[i];
      if (inst.ta.isConnected) continue;
      if (inst.statusRO) inst.statusRO.disconnect();
      instances.splice(i, 1);
    }
  }

  // 脚本自身生成的节点不触发重新扫描
  function ownNode(n) {
    var cls = n.className;
    if (typeof cls === 'string' && /(^|\s)sre-/.test(cls)) return true;
    return !!(n.closest && n.closest('.sre-col, .sre-wrap, [data-sre-review-btn]'));
  }

  function init() {
    if (document.documentElement) document.documentElement.setAttribute('data-sre-booted', '1');
    scan();
    injectReviewButtons();
    setTimeout(gcDrafts, 1500);
    if (location.hostname === 'store.steampowered.com') {
      var retry = 0, retryTimer = setInterval(function () {
        injectReviewButtons();
        if (++retry >= 6 || document.querySelector('[data-sre-review-btn]')) clearInterval(retryTimer);
      }, 350);
    }

    if (typeof window !== 'undefined') window.__sre = { bbToMarkdown: bbToMarkdown, bbToPlainText: bbToPlainText };

    window.addEventListener('pagehide', flushDrafts);
    var resizeRaf = 0;
    window.addEventListener('resize', function () {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(function () {
        resizeRaf = 0;
        for (var i = 0; i < instances.length; i++) {
          var inst = instances[i];
          if (inst.statusWrap) inst.alignStatusBar();
          inst.autoGrow();
        }
      });
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flushDrafts();
    });

    // React 页面（如资料编辑页概要框）的输入框可能晚于 DOMContentLoaded 渲染：
    // 用一组递增延迟的重试兜底，之后的动态插入交给 MutationObserver
    var delays = [80, 200, 400, 800, 1500, 2500, 4000];
    (function retry(i) {
      if (i >= delays.length) return;
      setTimeout(function () {
        scan();
        if (!instances.length) retry(i + 1);
      }, delays[i]);
    })(0);

    var dirty = false, flushTimer = 0;
    function flush() {
      flushTimer = 0;
      dirty = false;
      scan();
      injectReviewButtons();
    }
    var mo = new MutationObserver(function (records) {
      if (dirty) return;
      for (var i = 0; i < records.length && !dirty; i++) {
        var added = records[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var nd = added[j];
          if (nd.nodeType !== 1 || ownNode(nd)) continue;
          if (nd.matches(HIT_SEL) || nd.querySelector(HIT_SEL)) { dirty = true; break; }
        }
      }
      if (dirty && !flushTimer) flushTimer = setTimeout(flush, 60);
    });
    // 观察根节点而非 body：注入时 body 可能尚未存在
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (document.documentElement) init();
  else {
    var pre = new MutationObserver(function () {
      if (!document.documentElement) return;
      pre.disconnect();
      init();
    });
    pre.observe(document, { childList: true });
  }
})();
