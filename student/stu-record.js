/* stu-record.js — 学生练习记录云端同步
 * 2026-12-09 建。配合 londeutsch.cn 上的 /api/stu 服务：
 *   - 做完的题自动上传（防抖 1.2 秒），换浏览器/换手机再登录还在
 *   - 页面打开时先从云端拉回上次的答案，再渲染
 * 用法：
 *   引擎型页面（有 state/save/showApp）由 _students/apply_record_sync.py 自动挂钩
 *   纸面型页面（填空 + 对答案）调用 StuRecord.bindForm(page)
 *   学生专属页调用 StuRecord.renderList(el, slug)
 */
(function (window, document) {
  'use strict';

  var API = (function () {
    var h = (location.hostname || '').toLowerCase();
    if (location.protocol === 'file:') return '';
    if (/(^|\.)leondeutsch\.cn$/.test(h)) return '/api/stu';
    if (h === 'localhost' || h === '127.0.0.1') return '/api/stu';
    return 'https://leondeutsch.cn/api/stu';
  })();

  function slug() { return window.STU_SLUG || ''; }
  function token() { return window.STU_TOKEN || window.PASS_HASH || ''; }
  function enabled() { return !!API && !!window.fetch && !!slug() && !!token(); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function post(path, body, timeout) {
    return new Promise(function (resolve, reject) {
      if (!API || !window.fetch) { reject(new Error('no fetch')); return; }
      var ctl = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctl) ctl.abort(); }, timeout || 6000);
      var opt = {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(body),
        cache: 'no-store'
      };
      if (ctl) opt.signal = ctl.signal;
      fetch(API + path, opt).then(function (r) {
        clearTimeout(timer);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(resolve).catch(reject);
    });
  }

  /* ── 状态小标签（保存提示） ─────────────────────────── */
  var badge = null, badgeTimer = null;
  function badgeSet(text, fadeAfter) {
    try {
      if (!badge) {
        badge = document.createElement('div');
        badge.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483000;' +
          'background:rgba(15,28,51,.92);color:#ffe088;border:1px solid rgba(246,211,101,.35);' +
          'border-radius:999px;padding:5px 12px;font:12px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;' +
          'box-shadow:0 6px 20px rgba(0,0,0,.35);pointer-events:none;opacity:0;transition:opacity .3s';
        (document.body || document.documentElement).appendChild(badge);
      }
      badge.textContent = text;
      badge.style.opacity = '0.95';
      if (badgeTimer) clearTimeout(badgeTimer);
      if (fadeAfter) badgeTimer = setTimeout(function () { if (badge) badge.style.opacity = '0'; }, fadeAfter);
    } catch (e) {}
  }
  function hhmm() {
    var d = new Date();
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }

  /* ── 状态合并 ───────────────────────────────────────── */
  function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

  // 把 remote 合并进 local（就地修改 local）；__ts 更新的那份为基准，另一边只补缺失的键
  function mergeInto(local, remote) {
    if (!isObj(remote)) return false;
    var lt = local.__ts || 0, rt = remote.__ts || 0;
    var newer = rt >= lt ? remote : local;
    var older = newer === remote ? local : remote;
    var changed = false;

    Object.keys(older).forEach(function (k) {
      if (k === '__ts') return;
      if (!(k in newer)) { newer[k] = older[k]; changed = true; return; }
      if (isObj(newer[k]) && isObj(older[k])) {
        Object.keys(older[k]).forEach(function (kk) {
          if (!(kk in newer[k])) { newer[k][kk] = older[k][kk]; changed = true; }
        });
      }
    });

    if (newer === remote) {
      Object.keys(remote).forEach(function (k) { local[k] = remote[k]; });
      changed = true;
    }
    local.__ts = Math.max(lt, rt);
    return changed;
  }

  /* ── 推送 ───────────────────────────────────────────── */
  var timer = null, pending = null;
  var holding = {};   // 云端记录还没拉回来之前，先别把本地状态推上去（否则会盖掉旧答案）

  function hold(page) { holding[page] = true; }
  function release(page) {
    delete holding[page];
    if (pending && pending.page === page && !timer) {
      timer = setTimeout(flush, 200);
    }
  }

  function metaFor(page, state) {
    var m = { title: document.title || '', url: location.pathname, page: page, ts: Math.floor(Date.now() / 1000) };
    try {
      var D = window.DATA;
      if (D && D.exercises) {
        var total = 0, answered = 0, correct = 0;
        D.exercises.forEach(function (ex) { if (ex && ex.items) total += ex.items.length; });
        if (state && state.ans) {
          Object.keys(state.ans).forEach(function (k) {
            var o = state.ans[k];
            answered += (o && typeof o === 'object') ? Object.keys(o).length : 1;
          });
        }
        if (state && state.correct && typeof state.correct === 'object') correct = Object.keys(state.correct).length;
        m.total = total; m.answered = answered; m.correct = correct;
      }
    } catch (e) {}
    return m;
  }

  function push(page, state, saveKey, meta) {
    if (!enabled() || !page) return;
    pending = { page: page, state: state, saveKey: saveKey, meta: meta };
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 1200);
  }

  function flush() {
    timer = null;
    var p = pending;
    if (!p || !enabled()) return;
    if (holding[p.page]) { if (!timer) timer = setTimeout(flush, 400); return; }
    pending = null;
    p.state.__ts = Date.now();
    try { if (p.saveKey) localStorage.setItem(p.saveKey, JSON.stringify(p.state)); } catch (e) {}
    badgeSet('☁ 保存中…', 0);
    post('/save', {
      slug: slug(), token: token(), page: p.page,
      data: p.state, meta: p.meta || metaFor(p.page, p.state)
    }, 8000).then(function (r) {
      if (!r || !r.ok) throw new Error('save failed');
      badgeSet('☁ 已保存 ' + hhmm(), 4000);
    }).catch(function () {
      badgeSet('⚠ 未同步，网络恢复后自动重试', 8000);
      setTimeout(function () { if (!pending) push(p.page, p.state, p.saveKey, p.meta); }, 20000);
    });
  }

  // 关页面/切后台时把没发出去的记录用 sendBeacon 补发
  function flushBeacon() {
    if (!pending || !enabled() || !navigator.sendBeacon) return;
    var p = pending; pending = null;
    p.state.__ts = Date.now();
    try {
      var body = JSON.stringify({
        slug: slug(), token: token(), page: p.page, data: p.state,
        meta: p.meta || metaFor(p.page, p.state)
      });
      navigator.sendBeacon(API + '/save', new Blob([body], { type: 'text/plain;charset=UTF-8' }));
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushBeacon();
  });
  window.addEventListener('pagehide', flushBeacon);

  /* ── 拉取并合并 ─────────────────────────────────────── */
  function hasWork(st) {
    if (!st || typeof st !== 'object') return false;
    var keys = ['ans', 'solved', 'cb', 'checked', 'revealed', 'v'];
    for (var i = 0; i < keys.length; i++) {
      var o = st[keys[i]];
      if (o && typeof o === 'object' && Object.keys(o).length) return true;
    }
    return false;
  }
  function hydrate(page, state, saveKey, render) {
    if (!state || typeof state !== 'object') return;
    if (!enabled()) { if (render) render(); return; }
    hold(page);
    var done = false;
    function showLocal() { if (!done) { done = true; if (render) render(); } }

    // 网络慢时先按本地渲染，不让页面空等
    var fallback = setTimeout(showLocal, 1500);

    post('/load', { slug: slug(), token: token(), page: page }, 6000).then(function (res) {
      clearTimeout(fallback);
      var remote = res && res.ok ? res.data : null;
      if (remote && isObj(remote)) {
        var changed = mergeInto(state, remote);
        if (res.updated && (state.__ts || 0) < res.updated) state.__ts = res.updated;
        try { if (saveKey) localStorage.setItem(saveKey, JSON.stringify(state)); } catch (e) {}
        if (!done) { done = true; if (render) render(); }
        else if (changed && render) render();
        // 本地有云端没有的进度 → 补传
        if (changed && (res.updated || 0) < (state.__ts || 0)) push(page, state, saveKey, metaFor(page, state));
      } else {
        if (!done) { done = true; if (render) render(); }
        // 首次：本地已经有作答才上传（空页面不占记录位）
        if (hasWork(state)) push(page, state, saveKey, metaFor(page, state));
      }
      release(page);
    }).catch(function () {
      clearTimeout(fallback);
      showLocal();
      release(page);
    });
  }

  /* ── 纸面型页面：通用表单绑定 ───────────────────────── */
  function bindForm(page) {
    if (!enabled() || !page) return;
    var saveKey = 'stu_rec_' + page;
    var checked = [];       // 按过「对答案」的分组按钮序号
    var restoring = false;
    var deb = null;

    function inputs() {
      return Array.prototype.slice.call(
        document.querySelectorAll('input.blank, textarea')
      );
    }
    function mcs() {
      return Array.prototype.slice.call(document.querySelectorAll('.mc'));
    }
    function checkBtns() {
      return Array.prototype.slice.call(
        document.querySelectorAll('button.btn[onclick*="checkGroup"], .gbtn[onclick*="checkGroup"]')
      );
    }

    function collect() {
      var s = { v: {}, g: {}, mc: {}, ck: checked.slice(), __ts: 0 };
      inputs().forEach(function (el, i) {
        if (el.type === 'password') return;
        s.v[i] = el.value;
        if (el.dataset && el.dataset.good) s.g[i] = el.dataset.good;
      });
      mcs().forEach(function (g, i) {
        var opts = g.querySelectorAll('.opt');
        for (var j = 0; j < opts.length; j++) {
          if (opts[j].classList.contains('correct') || opts[j].classList.contains('wrong')) {
            s.mc[i] = j; break;
          }
        }
      });
      return s;
    }

    function meta() {
      var all = inputs().filter(function (el) { return el.dataset && el.dataset.a; });
      var answered = all.filter(function (el) { return (el.value || '').trim() !== ''; }).length;
      var correct = all.filter(function (el) { return el.dataset.good === '1'; }).length;
      return {
        title: document.title || '', url: location.pathname, page: page,
        total: all.length, answered: answered, correct: correct,
        ts: Math.floor(Date.now() / 1000)
      };
    }

    function schedule() {
      if (restoring) return;
      if (deb) clearTimeout(deb);
      deb = setTimeout(function () { deb = null; push(page, collect(), saveKey, meta()); }, 1200);
    }

    document.addEventListener('input', schedule, true);
    document.addEventListener('change', schedule, true);
    document.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.opt')) schedule();
    }, true);

    // 页面点「清空全部 / 重做」时，把「按过对答案」的记录一起清掉，
    // 否则下次登录会把空题重新判成红叉。
    document.addEventListener('stu:reset', function () {
      checked = [];
      schedule();
    });

    // 包一层「对答案」，记住按过哪几组，刷新后能还原判分
    var origCheck = window.checkGroup;
    if (typeof origCheck === 'function') {
      window.checkGroup = function (btn) {
        if (!restoring) {
          var i = checkBtns().indexOf(btn);
          if (i >= 0 && checked.indexOf(i) < 0) checked.push(i);
          schedule();
        }
        return origCheck.apply(this, arguments);
      };
    }

    function apply(d) {
      if (!d) return;
      restoring = true;
      try {
        inputs().forEach(function (el, i) {
          if (d.v && Object.prototype.hasOwnProperty.call(d.v, i) && el.value !== d.v[i]) el.value = d.v[i];
          var g = d.g ? d.g[i] : null;
          if (g === '1' || g === '0') {
            el.dataset.good = g;
            el.classList.toggle('ok', g === '1');
            el.classList.toggle('bad', g === '0');
          }
        });
        mcs().forEach(function (g, i) {
          var j = d.mc ? d.mc[i] : null;
          if (j == null) return;
          var o = g.querySelectorAll('.opt')[j];
          if (o && !o.classList.contains('correct') && !o.classList.contains('wrong')) o.click();
        });
        checked = (d.ck || []).slice();
        checked.forEach(function (i) {
          var b = checkBtns()[i];
          if (b && typeof origCheck === 'function') { try { origCheck(b); } catch (e) {} }
        });
        var first = inputs()[0];
        if (first) first.dispatchEvent(new Event('input', { bubbles: true }));
      } catch (e) {
      } finally { restoring = false; }
      if (d.__ts) { /* 保持服务端时间戳 */ }
    }

    // 先从本地缓存恢复（断网时也有记录）
    try {
      var local = JSON.parse(localStorage.getItem(saveKey) || 'null');
      if (local) apply(local);
    } catch (e) {}

    hold(page);
    post('/load', { slug: slug(), token: token(), page: page }, 6000).then(function (res) {
      if (res && res.ok && res.data) {
        var d = res.data;
        var localTs = 0;
        try {
          var l = JSON.parse(localStorage.getItem(saveKey) || 'null');
          if (l && l.__ts) localTs = l.__ts;
        } catch (e) {}
        if ((d.__ts || 0) >= localTs) {
          apply(d);
          try { localStorage.setItem(saveKey, JSON.stringify(d)); } catch (e) {}
        } else {
          // 本地更新 → 上传本地
          release(page);
          push(page, collect(), saveKey, meta());
          return;
        }
        badgeSet('☁ 已同步练习记录', 3000);
      }
      release(page);
    }).catch(function () { release(page); });
  }

  /* ── 学生专属页：练习记录列表 ───────────────────────── */
  function renderList(el, stuSlug, tok) {
    if (!el) return;
    if (!API || !window.fetch) {
      el.innerHTML = '<div class="rec-empty">当前环境无法读取云端记录。</div>';
      return;
    }
    var body = { slug: stuSlug || slug(), token: tok || token() };
    post('/list', body, 6000).then(function (res) {
      var pages = (res && res.pages) || [];
      if (!pages.length) {
        el.innerHTML = '<div class="rec-empty">还没有云端记录。打开任意一次作业，做过的题会自动保存到这里。</div>';
        return;
      }
      pages.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
      var h = '';
      pages.forEach(function (p) {
        var m = p.meta || {};
        var d = new Date((p.updated || 0) * 1000);
        var ds = (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
          ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        var prog = '';
        if (m.total) prog = '已做 ' + (m.answered || 0) + ' / ' + m.total;
        else if (m.answered) prog = '已答 ' + m.answered + ' 题';
        if (m.correct) prog += (prog ? ' · ' : '') + '答对 ' + m.correct;
        var title = m.title ? String(m.title).split(/[|｜]/)[0] : p.page;
        var parts = title.split(' · ');
        if (parts.length > 1) title = parts.slice(1).join(' · ');
        title = title.trim();
        h += '<a class="rec" href="' + esc(p.page) + '.html">' +
          '<span class="rec-t">' + esc(title) + '</span>' +
          (prog ? '<span class="rec-m">' + esc(prog) + '</span>' : '') +
          '<span class="rec-d">' + esc(ds) + '</span></a>';
      });
      el.innerHTML = h;
    }).catch(function () {
      el.innerHTML = '<div class="rec-empty">记录读取失败，请检查网络后刷新。</div>';
    });
  }

  window.StuRecord = {
    enabled: enabled,
    hydrate: hydrate,
    push: push,
    bindForm: bindForm,
    renderList: renderList
  };
})(window, document);
