/* blank-fit.js — 学生专属练习：填空位自适应（2026-12-17）
 *
 * 做两件事：
 *   1) 下划横线 input.blank：按 data-a 的最长可接受答案 / placeholder / 已输入内容
 *      自动把横线拉长（上限是整行宽度），写完以后整句和填的内容都能完整看到；
 *   2) 虚线/长答 textarea（textarea.blank 及普通 textarea）：内容变多时自动长高，
 *      写完整个内容都能看全。
 *
 * 用法：在页面 </body> 前引入 <script src="blank-fit.js"></script> 即可。
 *       脚本自己处理口令门（隐藏状态下跳过，显示后自动补算）、云端记录恢复、
 *       窗口尺寸变化，不需要改动各页面的业务脚本。
 */
(function () {
  'use strict';
  if (window.__blankFitLoaded) return;
  window.__blankFitLoaded = true;

  /* 去掉旧模板 max-width（160/180/220px）对拉长的硬限制；横线最宽到整行 */
  var st = document.createElement('style');
  st.textContent = 'input.blank,textarea.blank{max-width:100%!important}';
  (document.head || document.documentElement).appendChild(st);

  /* ── 文字宽度测量 ─────────────────────────────────── */
  var canvas = document.createElement('canvas');
  var ctx = canvas.getContext ? canvas.getContext('2d') : null;

  function fontOf(el) {
    var cs = getComputedStyle(el);
    return (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' ' +
      (cs.fontSize || '16px') + ' ' + (cs.fontFamily || 'sans-serif');
  }
  function textWidth(el, text) {
    text = String(text == null ? '' : text);
    if (!text) return 0;
    if (ctx) {
      ctx.font = fontOf(el);
      return ctx.measureText(text).width;
    }
    return text.length * (parseFloat(getComputedStyle(el).fontSize) || 16) * 0.62;
  }
  function chromeWidth(el) {
    var cs = getComputedStyle(el);
    var pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) +
      (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
    return cs.boxSizing === 'border-box' ? pad : 0;
  }

  /* ── input.blank 宽度自适应 ───────────────────────── */
  function initInput(el) {
    if (el._bfReady) return;
    var r = el.getBoundingClientRect();
    if (!r.width) return;                 // 还没显示（口令门锁着 / print）
    if (!el._bfOrigSet) {
      el._bfOrig = (el.style.width || '').trim();   // 记住原始内联宽度，窗口缩放时可还原
      el._bfOrigSet = true;
    }
    var inline = el._bfOrig;
    if (inline && inline.slice(-1) === '%') {
      el._bfPct = parseFloat(inline);
      el._bfPx = 0;
    } else {
      el._bfPct = null;
      el._bfPx = parseFloat(inline) || r.width;     // px 宽度或来自 class / CSS 的宽度
    }
    el._bfReady = true;
  }

  function baseWidth(el) {
    if (el._bfPct != null) {
      var p = el.parentElement;
      var pw = p ? p.clientWidth : 0;
      if (pw) return pw * el._bfPct / 100;
    }
    return el._bfPx || 0;
  }

  function fitInput(el) {
    initInput(el);
    if (!el._bfReady) return;
    if (!el.getClientRects().length) return;

    var cs = getComputedStyle(el);
    if (cs.display === 'none') return;

    var wBest = textWidth(el, el.value || '');
    var alt = el.getAttribute('data-a') || '';
    if (alt) {
      var parts = alt.split('|');
      for (var i = 0; i < parts.length; i++) {
        var w = textWidth(el, parts[i]);
        if (w > wBest) wBest = w;
      }
    }
    var ph = el.getAttribute('placeholder') || '';
    if (ph && ph !== '…') {
      var wp = textWidth(el, ph);
      if (wp > wBest) wBest = wp;
    }

    var need = wBest + chromeWidth(el) + 12;
    var target = Math.max(Math.ceil(Math.max(baseWidth(el), need)), 40);
    if (el._bfLastW === target) return;
    el._bfLastW = target;
    el.style.width = target + 'px';
  }

  /* ── textarea 高度自适应 ─────────────────────────── */
  function fitArea(el) {
    if (!el.getClientRects().length) return;
    var cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    if (el._bfVal === el.value && el._bfCW === el.clientWidth) return;
    el._bfVal = el.value;
    el._bfCW = el.clientWidth;
    el.style.height = 'auto';
    var border = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    var minH = parseFloat(cs.minHeight) || 0;
    var h = Math.max(el.scrollHeight + border, minH);
    el.style.height = Math.ceil(h) + 'px';
  }

  function fit(el) {
    if (el.tagName === 'TEXTAREA') fitArea(el);
    else if (el.classList && el.classList.contains('blank')) fitInput(el);
  }

  function sweep() {
    var list = document.querySelectorAll('input.blank, textarea');
    for (var i = 0; i < list.length; i++) {
      try { fit(list[i]); } catch (e) {}
    }
  }

  /* 边打字边拉长 */
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t && t.classList && (t.tagName === 'TEXTAREA' || t.classList.contains('blank'))) {
      fit(t);
    }
  }, true);

  /* 云端记录 / 撤销 / 清空后直接改 value（不触发 input）也能跟上 */
  setInterval(sweep, 600);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sweep);
  } else {
    sweep();
  }
  window.addEventListener('load', function () { setTimeout(sweep, 60); });

  /* 窗口尺寸变化：先还原原始宽度重新量 */
  var rzTimer = null;
  window.addEventListener('resize', function () {
    if (rzTimer) clearTimeout(rzTimer);
    rzTimer = setTimeout(function () {
      var list = document.querySelectorAll('input.blank');
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (el._bfOrigSet) {
          el.style.width = el._bfOrig || '';
          el._bfReady = false;
          el._bfLastW = null;
        }
      }
      sweep();
    }, 150);
  });
})();
