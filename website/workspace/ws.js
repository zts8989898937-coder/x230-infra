(function () {
  'use strict';

  var motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  var reduceMotion = motionQuery.matches;
  var SKIES = {
    binary: {
      cn: '双星',
      en: 'CIRCUMBINARY',
      ground: '#0a0a0c',
      amber: [227, 188, 120],
      glyph: '<circle cx="5" cy="6" r="3"/><circle cx="11" cy="10" r="2.5"/>'
    }
  };
  var savedSky = document.documentElement.getAttribute('data-theme');
  var currentSky = Object.hasOwn(SKIES, savedSky) ? savedSky : 'binary';
  var requestSkyFrame = function () {};

  /* ---- Top Nav (.snav) + Sky Switcher ---- */
  var snav = document.getElementById('snav');
  var snavRow = document.getElementById('snav-row');
  var snavDot = document.getElementById('snav-dot');
  var skyBtn = document.getElementById('snav-sky-btn');
  var skyGlyph = document.getElementById('snav-sky-glyph');
  var skyName = document.getElementById('snav-sky-name');
  var foldBtn = document.getElementById('snav-fold-btn');
  var pinBtn = document.getElementById('snav-pin');
  var skyOpts = [].slice.call(document.querySelectorAll('.sky-opt'));
  var navItems = snavRow ? [].slice.call(snavRow.querySelectorAll('a, button:not(.snav-fold-btn)')) : [];
  var themeTimer = 0;

  function moveDot(el) {
    if (!snavDot || !el) return;
    var x = el.offsetLeft + 1;
    snavDot.style.setProperty('--dot-x', x + 'px');
    snavDot.classList.add('is-on');
  }

  function clearDot() {
    if (!snavDot) return;
    var active = snavRow ? snavRow.querySelector('.is-on') : null;
    if (active) moveDot(active);
    else snavDot.classList.remove('is-on');
  }

  navItems.forEach(function (el) {
    el.addEventListener('mouseenter', function () { moveDot(el); });
    el.addEventListener('focus', function () { moveDot(el); });
  });
  if (snavRow) {
    snavRow.addEventListener('mouseleave', clearDot);
    snavRow.addEventListener('focusout', function () {
      setTimeout(function () {
        if (!snavRow.contains(document.activeElement)) clearDot();
      }, 0);
    });
  }

  function setSkyDrawer(open) {
    if (!snav || !skyBtn) return;
    var next = typeof open === 'boolean' ? open : !snav.classList.contains('is-sky');
    snav.classList.toggle('is-sky', next);
    skyBtn.setAttribute('aria-expanded', String(next));
  }

  function applySky(name, animate) {
    if (!Object.hasOwn(SKIES, name)) name = 'binary';
    currentSky = name;
    var cfg = SKIES[name];
    if (animate && !reduceMotion) {
      document.documentElement.classList.add('theme-switching');
      clearTimeout(themeTimer);
      themeTimer = setTimeout(function () {
        document.documentElement.classList.remove('theme-switching');
      }, 740);
    }
    if (name === 'binary') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', name);
    var metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', cfg.ground);
    if (skyGlyph) skyGlyph.innerHTML = cfg.glyph;
    if (skyName) skyName.textContent = cfg.cn;
    skyOpts.forEach(function (btn) {
      btn.classList.toggle('is-active', btn.dataset.sky === name);
    });
    try { localStorage.setItem('sf-ws-sky', name); } catch (_) {}
    requestSkyFrame();
  }

  if (skyBtn) {
    skyBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setSkyDrawer();
    });
  }

  skyOpts.forEach(function (btn) {
    btn.addEventListener('click', function () {
      applySky(btn.dataset.sky, true);
      setSkyDrawer(false);
    });
  });

  if (foldBtn && snav) {
    foldBtn.addEventListener('click', function () {
      snav.classList.add('is-folded');
      setSkyDrawer(false);
    });
  }
  if (pinBtn && snav) {
    pinBtn.addEventListener('click', function () {
      snav.classList.remove('is-folded');
    });
  }

  document.addEventListener('click', function (e) {
    if (snav && snav.classList.contains('is-sky') && !snav.contains(e.target)) {
      setSkyDrawer(false);
    }
  });

  applySky(currentSky, false);

  /* ---- Cabin State, Directional Transitions & Sliding Tab Ink ---- */
  var deck = document.getElementById('ws-deck');
  var secs = deck ? [].slice.call(deck.querySelectorAll('.panel-sec')) : [];
  var chipsWrap = document.querySelector('.ws-chips');
  var chips = [].slice.call(document.querySelectorAll('.ws-chip'));
  var indexRows = [].slice.call(document.querySelectorAll('.horbit-index li'));
  var orbitTags = [].slice.call(document.querySelectorAll('.horbit-tag'));
  var navAllBtn = document.getElementById('snav-all-btn');
  var order = secs.map(function (s) { return s.dataset.panel; });
  var currentZone = order[0] || 'core';
  var hasInitializedZone = false;
  var onZoneTransition = function () {};
  var onNetTransition = function () {};

  // Sliding underline ink indicator for .ws-chips
  var chipsInk = null;
  if (chipsWrap && chips.length) {
    chipsInk = document.createElement('span');
    chipsInk.className = 'ws-chips-ink';
    chipsInk.setAttribute('aria-hidden', 'true');
    chipsWrap.appendChild(chipsInk);
    chipsWrap.classList.add('has-ink');
  }

  function syncChipsInk(instant) {
    if (!chipsInk || !chipsWrap) return;
    var active = chipsWrap.querySelector('.ws-chip[aria-selected="true"]');
    if (!active) return;
    if (instant) chipsInk.style.transition = 'none';
    chipsInk.style.width = active.offsetWidth + 'px';
    chipsInk.style.transform = 'translate3d(' + active.offsetLeft + 'px, 0, 0)';
    chipsInk.classList.add('is-ready');
    if (instant) {
      void chipsInk.offsetWidth;
      chipsInk.style.transition = '';
    }
    if (!instant && active.scrollIntoView) {
      active.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }

  function staggerItems(sec, dir, mode) {
    var items = sec.querySelectorAll('.item');
    for (var i = 0; i < items.length; i++) {
      items[i].style.setProperty('--i', String(i));
    }
    sec.style.setProperty('--dir', String(dir));
    sec.removeAttribute('data-entering');
    void sec.offsetWidth;
    sec.setAttribute('data-entering', mode);
  }

  function showZone(id, scrollIntoView) {
    var prevZone = currentZone;
    var prevIdx = order.indexOf(prevZone);
    var nextIdx = order.indexOf(id);
    var dir = (prevIdx >= 0 && nextIdx >= 0) ? (nextIdx >= prevIdx ? 1 : -1) : 1;
    var changed = hasInitializedZone && prevZone !== id;

    currentZone = id;
    var isAll = id === 'all' || nextIdx < 0;

    if (deck) deck.dataset.mode = isAll ? 'all' : 'one';
    secs.forEach(function (s, sIdx) {
      var on = isAll || s.dataset.panel === id;
      s.style.setProperty('--sec-i', String(sIdx));
      if (on) {
        s.setAttribute('data-on', '');
        if (!reduceMotion && (changed || !hasInitializedZone)) {
          staggerItems(s, dir, isAll ? 'all' : '1');
        }
      } else {
        s.style.setProperty('--dir', String(dir));
        s.removeAttribute('data-on');
        s.removeAttribute('data-entering');
      }
    });

    chips.forEach(function (c) {
      var on = isAll ? c.dataset.jump === 'all' : c.dataset.jump === id;
      c.setAttribute('aria-selected', String(on));
    });
    syncChipsInk(!hasInitializedZone);

    indexRows.forEach(function (li) {
      var z = li.dataset.zone;
      var selected = !isAll && z === id;
      li.classList.toggle('is-on', selected);
      li.firstElementChild.setAttribute('aria-pressed', String(selected));
    });
    orbitTags.forEach(function (tag) {
      var selected = !isAll && tag.dataset.zone === id;
      tag.classList.toggle('is-on', selected);
      tag.setAttribute('aria-pressed', String(selected));
      if (changed && selected && !reduceMotion) {
        tag.classList.remove('is-pulse');
        void tag.offsetWidth;
        tag.classList.add('is-pulse');
      }
    });

    if (changed) {
      onZoneTransition(id, isAll);
      if (deck && deck.scrollTop > 0) {
        deck.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    }
    hasInitializedZone = true;
    requestSkyFrame();

    if (navAllBtn) {
      navAllBtn.classList.toggle('is-on', isAll);
      clearDot();
    }

    if (history.replaceState) {
      history.replaceState(null, '', isAll ? location.pathname : '#' + id);
    }

    if (scrollIntoView && deck) {
      var rect = deck.getBoundingClientRect();
      if (rect.top < 64 || rect.top > window.innerHeight * 0.65) {
        var top = rect.top + window.scrollY - 72;
        window.scrollTo({ top: Math.max(0, top), behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    }
  }

  window.addEventListener('resize', function () { syncChipsInk(true); });

  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      showZone(c.dataset.jump, false);
    });
  });

  if (navAllBtn) {
    navAllBtn.addEventListener('click', function () {
      showZone(currentZone === 'all' ? (order[0] || 'core') : 'all', true);
    });
  }

  var hoveredZoneIdx = -1;
  function hintZone(idx, on) {
    hoveredZoneIdx = on ? idx : -1;
    if (indexRows[idx]) indexRows[idx].classList.toggle('is-hint', on);
    if (orbitTags[idx]) orbitTags[idx].classList.toggle('is-hint', on);
    requestSkyFrame();
  }

  function connectWaypoint(button, zone, idx) {
    button.addEventListener('pointerenter', function () { hintZone(idx, true); });
    button.addEventListener('pointerleave', function () { hintZone(idx, button === document.activeElement); });
    button.addEventListener('focus', function () { hintZone(idx, true); });
    button.addEventListener('blur', function () { hintZone(idx, button.matches(':hover')); });
    button.addEventListener('click', function () { showZone(zone, true); });
  }

  orbitTags.forEach(function (tag, idx) {
    connectWaypoint(tag, tag.dataset.zone, idx);
  });
  chips.forEach(function (c) {
    var zIdx = order.indexOf(c.dataset.jump);
    if (zIdx >= 0) {
      c.addEventListener('pointerenter', function () { hintZone(zIdx, true); });
      c.addEventListener('pointerleave', function () { hintZone(zIdx, false); });
    }
  });

  window.addEventListener('hashchange', function () {
    var id = location.hash.slice(1);
    showZone(order.indexOf(id) >= 0 ? id : 'all', false);
  });

  var initialHash = location.hash.replace('#', '');
  showZone(order.indexOf(initialHash) >= 0 ? initialHash : (order[0] || 'core'), false);

  /* ---- Mission Elapsed Time (X230) ---- */
  var metEl = document.getElementById('ws-met');
  var metTimer = 0;
  var epoch = Date.UTC(2025, 3, 1, 0, 0, 0);
  function pad2(v) { return v < 10 ? '0' + v : String(v); }
  function tickMet() {
    if (!metEl) return;
    var diff = Math.max(0, Math.floor((Date.now() - epoch) / 1000));
    var d = Math.floor(diff / 86400);
    var h = Math.floor((diff % 86400) / 3600);
    var m = Math.floor((diff % 3600) / 60);
    var s = diff % 60;
    metEl.textContent = d + ' 天 ' + pad2(h) + ':' + pad2(m) + ':' + pad2(s);
  }
  function syncMet() {
    if (document.hidden) {
      if (metTimer) { clearInterval(metTimer); metTimer = 0; }
      return;
    }
    tickMet();
    if (!metTimer) metTimer = setInterval(tickMet, 1000);
  }
  if (metEl) syncMet();

  /* ---- Quota & API Pricing Drawer (/workspace/quota.php) ---- */
  var qBox = document.getElementById('ws-quota');
  var qToggle = document.getElementById('ws-quota-toggle');
  var qDetailBtn = document.getElementById('ws-qbtn-detail');
  var qRefreshBtn = document.getElementById('ws-qbtn-refresh');
  var qCcyBtn = document.getElementById('ws-qbtn-ccy');
  var qDrawer = document.getElementById('ws-quota-drawer');
  var qChips = document.getElementById('ws-qchips');
  var qTime = document.getElementById('ws-qtime');
  var qGrid = document.getElementById('ws-qgrid');
  var qUsage = document.getElementById('ws-qusage');
  var qFetchedAt = 0;
  var qLastData = null;
  var qLastChipsHtml = '';
  var qLastProvidersKey = '';
  var qLastUsageKey = '';
  var qOpenProviders = {};
  var qShowCatalog = false;
  var qShowNotes = false;
  var qShowBackup = false;
  var qRange = 'all';
  var qCurrency = 'usd';
  try {
    if (localStorage.getItem('sf_ws_ccy') === 'cny') qCurrency = 'cny';
    var savedRange = localStorage.getItem('sf_ws_range');
    if (savedRange === 'today' || savedRange === '7d' || savedRange === 'all') qRange = savedRange;
  } catch (e) {}

  function syncCcyBtn() {
    if (!qCcyBtn) return;
    qCcyBtn.textContent = qCurrency === 'cny' ? 'CNY ¥' : 'USD $';
    qCcyBtn.classList.toggle('is-active', qCurrency === 'cny');
  }
  syncCcyBtn();

  function applyLiveTime(el, iso, source) {
    if (!el) return;
    var t = iso ? new Date(iso) : new Date();
    if (isNaN(t.getTime())) t = new Date();
    var hms = t.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    var isLive = source === 'live';
    el.classList.add('ws-live-tag');
    el.classList.toggle('is-live', isLive);
    el.classList.toggle('is-cache', !isLive);
    el.textContent = (isLive ? '实时 ' : '缓存 ') + hms;
  }

  function escHtml(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function qLvl(leftPct) {
    if (leftPct < 15) return 'crit';
    if (leftPct < 35) return 'warn';
    return 'ok';
  }

  function fmtQReset(iso) {
    if (!iso || String(iso).indexOf('1970-01-01') === 0) return '';
    var dt = new Date(iso);
    if (isNaN(dt.getTime())) return '';
    var diffMs = dt.getTime() - Date.now();
    var absTime = dt.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    var shortTime = dt.toLocaleTimeString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    if (diffMs <= 0) return '即将重置';
    var mins = Math.floor(diffMs / 60000);
    var d = Math.floor(mins / 1440);
    var h = Math.floor((mins % 1440) / 60);
    var m = mins % 60;
    if (d > 0) return d + '天' + h + '小时后 · ' + absTime;
    if (h > 0) return h + '小时' + m + '分后 · ' + shortTime;
    return Math.max(1, m) + '分后 · ' + shortTime;
  }

  function fmtTok(n) {
    var v = Number(n) || 0;
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return String(Math.round(v));
  }

  function fmtUsd(v, digits) {
    var n = Number(v || 0);
    var d = digits != null ? digits : (n >= 100 ? 0 : 2);
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtCny(v, digits) {
    var n = Number(v || 0);
    var d = digits != null ? digits : (n >= 100 ? 0 : 2);
    return '¥' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtMoneyPrimary(usd, fx) {
    var rate = Number(fx) || 6.68;
    var u = Number(usd || 0);
    return qCurrency === 'cny' ? fmtCny(u * rate, u * rate >= 100 ? 0 : 1) : fmtUsd(u, 2);
  }

  function fmtMoneySecondary(usd, fx) {
    var rate = Number(fx) || 6.68;
    var u = Number(usd || 0);
    return qCurrency === 'cny' ? fmtUsd(u, 2) : fmtCny(u * rate, u * rate >= 100 ? 0 : 1);
  }

  function fmtMoneyShort(usd, fx) {
    var rate = Number(fx) || 6.68;
    var u = Number(usd || 0);
    return qCurrency === 'cny' ? fmtCny(u * rate, 0) : fmtUsd(u, u >= 100 ? 0 : 2);
  }

  function fmtRatePerM(usdPerM, fx) {
    var rate = Number(fx) || 6.68;
    var val = qCurrency === 'cny' ? (Number(usdPerM || 0) * rate) : Number(usdPerM || 0);
    var sym = qCurrency === 'cny' ? '¥' : '$';
    if (val === 0) return sym + '0';
    if (val < 0.01) return sym + val.toFixed(4).replace(/0+$/, '');
    if (val < 0.1) return sym + val.toFixed(3).replace(/0+$/, '');
    if (val < 10) return sym + val.toFixed(2).replace(/\.?0+$/, '');
    return sym + val.toFixed(1).replace(/\.0$/, '');
  }

  function shortModelBadge(raw) {
    if (!raw) return '';
    return String(raw)
      .replace(/^Gemini\s+/i, 'G')
      .replace(/\s*\((Low|Medium|High|Xhigh)\)\s*$/i, ' · $1');
  }

  function qChip(label, val, lvl, extraCls, title) {
    return '<span class="ws-qchip' + (extraCls ? (' ' + extraCls) : '') + '"' +
      (title ? (' title="' + escHtml(title) + '"') : '') +
      '><span class="ws-qdot ' + lvl + '"></span><span class="ws-qchip-k">' + escHtml(label) + '</span><span class="ws-qchip-v">' + escHtml(val) + '</span></span>';
  }

  function agyAccountLabel(role) {
    return role === 'primary' ? '主用' : '备用';
  }

  function agyAccounts(provider) {
    return ['primary', 'backup'].map(function (role) {
      return (provider && Array.isArray(provider.accounts) && provider.accounts.find(function (account) {
        return account.role === role;
      })) || { role: role, status: '等待首次查询', items: [] };
    });
  }

  function agyQuotaIsStale(provider) {
    var checked = Date.parse(provider && provider.accountsCheckedAt);
    return Number.isFinite(checked) && Date.now() - checked > 7 * 60 * 1000;
  }

  function agyAccountChip(account, stale) {
    var tag = 'AGY';
    var week = account.items.find(function (item) { return item.key === 'gem-w'; });
    var five = account.items.find(function (item) { return item.key === 'gem-5h'; });
    if (stale) return qChip(tag, '已过期', 'warn', '', 'Antigravity 主号额度记录已超过 7 分钟未刷新');
    if (week && five) {
      return qChip(tag, Math.round(five.leftPct) + '%/' + Math.round(week.leftPct) + '%', qLvl(Math.min(five.leftPct, week.leftPct)), '',
        'Antigravity 主号 Gemini：5h 剩 ' + five.leftPct + '% / 周剩 ' + week.leftPct + '%');
    }
    if (week) {
      return qChip(tag, '周 ' + Math.round(week.leftPct) + '%', qLvl(week.leftPct), '',
        'Antigravity 主号 Gemini 周池剩 ' + week.leftPct + '%');
    }
    if (five) {
      return qChip(tag, '5h ' + Math.round(five.leftPct) + '%', qLvl(five.leftPct), '',
        'Antigravity 主号 Gemini 5h 剩 ' + five.leftPct + '%');
    }
    return qChip(tag, account.items.length ? '见明细' : account.status, 'warn');
  }

  function shortWindowLabel(label) {
    return String(label || '')
      .replace('Gemini · 5 小时', 'Gemini · 5h')
      .replace('Gemini · 周', 'Gemini · 周池')
      .replace('Claude + GPT · 5 小时', 'Claude+GPT · 5h')
      .replace('Claude + GPT · 周', 'Claude+GPT · 周池');
  }

  function quotaRows(items) {
    return items.map(function (it) {
      var left = Math.max(0, Math.min(100, Number(it.leftPct) || 0));
      var cls = qLvl(left);
      var rst = fmtQReset(it.resetAt);
      return (
        '<div class="ws-qrow">' +
          '<div class="ws-qrow-line">' +
            '<span>' + escHtml(shortWindowLabel(it.label)) + '</span>' +
            '<span class="ws-qrow-val ' + cls + '">' + escHtml(left) + '%</span>' +
          '</div>' +
          '<div class="ws-qbar"><i class="' + cls + '" style="width:' + Math.max(2, left) + '%"></i></div>' +
          (rst ? '<div class="ws-qreset">' + escHtml(rst) + '</div>' : '') +
        '</div>'
      );
    }).join('');
  }

  function renderAgyAccountBody(account) {
    var values = quotaRows(account.items || []);
    (account.missingWindows || []).forEach(function (label) {
      values += '<div class="ws-qrow is-muted"><div class="ws-qrow-line"><span>' + escHtml(shortWindowLabel(label)) + '</span><span class="ws-qrow-miss">未返回</span></div></div>';
    });
    if (!values) {
      values = '<div class="ws-qerr">' + (account.status === '未登录' ? '此设备未登录该账号' : '暂无可显示额度') + '</div>';
    }
    return values;
  }

  function renderAgyCard(provider, accounts, stale, agyUsage) {
    var primary = accounts[0] || { role: 'primary', status: '等待首次查询', items: [] };
    var backup = accounts[1] || null;
    var checked = Date.parse(primary.checkedAt || (provider && provider.accountsCheckedAt));
    var checkedLabel = Number.isFinite(checked)
      ? new Date(checked).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      : '';
    var modelTag = shortModelBadge(primary.activeModel);
    var planText = (modelTag || 'Google AI Ultra') + (checkedLabel ? (' · ' + checkedLabel) : '') + (stale ? ' · 已过期' : '');

    var backupHtml = '';
    if (backup && qShowBackup) {
      var bModel = shortModelBadge(backup.activeModel);
      backupHtml =
        '<div class="ws-qbackup-box">' +
          '<div class="ws-qacc-head">' +
            '<span class="ws-qacc-role">备用账号</span>' +
            (bModel ? '<span class="ws-qacc-model">' + escHtml(bModel) + '</span>' : '<span class="ws-qacc-st">' + escHtml(backup.status) + '</span>') +
          '</div>' +
          (backup.email ? '<div class="ws-qacc-email">' + escHtml(backup.email) + '</div>' : '') +
          renderAgyAccountBody(backup) +
        '</div>';
    }

    var statText = agyUsage && agyUsage.sessions
      ? (agyUsage.sessions + ' 会话 · 命中 ' + Number(agyUsage.cacheHitRate || 0).toFixed(1) + '%')
      : (primary.email || '');

    return (
      '<div class="ws-qcard" style="--qi:0">' +
        '<div class="ws-qcard-top">' +
          '<span class="ws-qcard-name">Antigravity</span>' +
          '<span class="ws-qcard-plan">' + escHtml(planText) + '</span>' +
        '</div>' +
        (primary.email ? '<div class="ws-qacc-email">' + escHtml(primary.email) + '</div>' : '') +
        renderAgyAccountBody(primary) +
        backupHtml +
        '<div class="ws-qcard-foot">' +
          '<span>' + escHtml(statText) + '</span>' +
          (backup ? '<button type="button" class="ws-qlink-btn' + (qShowBackup ? ' is-active' : '') + '" data-q-backup="1">' + (qShowBackup ? '收起备用' : '备用号') + ' <span class="ws-qchev">▾</span></button>' : '') +
        '</div>' +
      '</div>'
    );
  }

  function renderCodexCard(cdx, codexUsage, fx) {
    var body = '';
    if (!cdx) {
      body = '<div class="ws-qerr">未配置 Codex</div>';
    } else if (cdx.status !== 'ok') {
      body = '<div class="ws-qerr">' + escHtml(cdx.error || '查询失败') + '</div>';
    } else if (Array.isArray(cdx.items)) {
      body = quotaRows(cdx.items);
    }
    var foot = '';
    if (codexUsage && codexUsage.totalTokens > 0) {
      foot = '<div class="ws-qcard-foot"><span>' + escHtml(codexUsage.sessions) + ' 会话 · 命中 ' + Number(codexUsage.cacheHitRate || 0).toFixed(1) + '%</span><span>折算 ' + escHtml(fmtMoneyPrimary(codexUsage.apiValueUsd, fx)) + '</span></div>';
    }
    return (
      '<div class="ws-qcard" style="--qi:1">' +
        '<div class="ws-qcard-top">' +
          '<span class="ws-qcard-name">Codex</span>' +
          '<span class="ws-qcard-plan">' + escHtml((cdx && cdx.plan) || 'ChatGPT Plus') + '</span>' +
        '</div>' +
        body +
        foot +
      '</div>'
    );
  }

  function renderPaygCard(ds, xp, dsUsage, xpUsage, fx) {
    var dsBlock = '';
    if (ds && ds.status === 'ok') {
      var dsWarn = ds.balanceNum != null && ds.balanceNum < 10;
      dsBlock =
        '<div class="ws-qpayg-item">' +
          '<div class="ws-qpayg-top">' +
            '<span class="ws-qpayg-name">DeepSeek</span>' +
            '<span class="ws-qpayg-tag">官方余额</span>' +
          '</div>' +
          '<div class="ws-qpayg-val' + (dsWarn ? ' is-warn' : '') + '">' + escHtml(ds.balance || '--') + '</div>' +
          '<div class="ws-qpayg-sub">' + escHtml(ds.detail || '') +
            (dsUsage && dsUsage.paygSpentUsd > 0 ? (' · 日志估算 ' + escHtml(fmtMoneyPrimary(dsUsage.paygSpentUsd, fx))) : '') +
          '</div>' +
        '</div>';
    } else {
      dsBlock = '<div class="ws-qpayg-item"><div class="ws-qpayg-top"><span class="ws-qpayg-name">DeepSeek</span></div><div class="ws-qerr">' + escHtml((ds && ds.error) || '查询失败') + '</div></div>';
    }

    var xpBlock = '';
    if (xp && xp.status === 'ok') {
      var xpUsd = xp.usedUsd != null ? xp.usedUsd : Number(String(xp.usedText || '').replace(/[^0-9.-]/g, '')) || 0;
      var keysHtml = '';
      if (Array.isArray(xp.keys) && xp.keys.length > 0) {
        var visibleKeys = xp.keys.filter(function (k) { return Number(k.usedUsd) > 0; });
        if (!visibleKeys.length) visibleKeys = xp.keys;
        keysHtml = '<div class="ws-qpayg-keys">' + visibleKeys.map(function (k) {
          return '<span>' + escHtml(k.name) + ' ' + escHtml(fmtMoneyPrimary(k.usedUsd, fx)) + '</span>';
        }).join('') + '</div>';
      }
      var listComp = xpUsage && xpUsage.apiValueUsd > 0
        ? ('官价参考 ' + fmtMoneyPrimary(xpUsage.apiValueUsd, fx))
        : (xp.detail || '');
      xpBlock =
        '<div class="ws-qpayg-item">' +
          '<div class="ws-qpayg-top">' +
            '<span class="ws-qpayg-name">XPeach · Claude</span>' +
            '<span class="ws-qpayg-tag is-amber">接口实扣</span>' +
          '</div>' +
          '<div class="ws-qpayg-val is-amber">' + escHtml(fmtMoneyPrimary(xpUsd, fx)) + '<span class="ws-qpayg-alt">' + escHtml(fmtMoneySecondary(xpUsd, fx)) + '</span></div>' +
          keysHtml +
          (listComp ? '<div class="ws-qpayg-sub">' + escHtml(listComp) + '</div>' : '') +
        '</div>';
    } else {
      xpBlock = '<div class="ws-qpayg-item"><div class="ws-qpayg-top"><span class="ws-qpayg-name">XPeach</span></div><div class="ws-qerr">' + escHtml((xp && xp.error) || '查询失败') + '</div></div>';
    }

    return (
      '<div class="ws-qcard" style="--qi:2">' +
        '<div class="ws-qcard-top">' +
          '<span class="ws-qcard-name">按量 API</span>' +
          '<span class="ws-qcard-plan">余额与实扣</span>' +
        '</div>' +
        '<div class="ws-qpayg-stack">' + dsBlock + xpBlock + '</div>' +
      '</div>'
    );
  }

  function renderPriceCatalog(u) {
    var list = Array.isArray(u.priceCatalog) ? u.priceCatalog : [];
    if (!list.length) return '';
    var fx = u.fxUsdToCny || 6.68;
    var fxShort = Number(fx).toFixed(3).replace(/0+$/, '');
    var unitLabel = qCurrency === 'cny' ? ('¥ / 1M tok（按实时汇率 ' + fxShort + ' 折算）') : 'USD / 1M tok';
    var rows = list.map(function (c) {
      var inTxt = fmtRatePerM(c.in, fx) + (c.off ? (' / ' + fmtRatePerM(c.off.in, fx)) : '');
      var crTxt = fmtRatePerM(c.cr, fx) + (c.off ? (' / ' + fmtRatePerM(c.off.cr, fx)) : '');
      var outTxt = fmtRatePerM(c.out, fx) + (c.off ? (' / ' + fmtRatePerM(c.off.out, fx)) : '');
      return (
        '<tr>' +
          '<td><span class="ws-qcat-vendor">' + escHtml(c.vendor) + '</span>' + escHtml(c.model) + '</td>' +
          '<td class="is-num">' + escHtml(inTxt) + '</td>' +
          '<td class="is-num">' + escHtml(crTxt) + '</td>' +
          '<td class="is-num">' + escHtml(outTxt) + '</td>' +
          '<td class="ws-qcat-note">' + escHtml(c.note || '') + '</td>' +
        '</tr>'
      );
    }).join('');
    var np = u.nativePricing || {};
    return (
      '<div class="ws-qu-catalog' + (qShowCatalog ? ' is-open' : '') + '">' +
        '<div class="ws-qcat-head">' +
          '<span>官方 Standard API 牌价参考（' + escHtml(np.asOf || '2026-11-30') + ' · ' + escHtml(unitLabel) + '）</span>' +
          '<span class="ws-qcat-links">' +
            '<a href="' + escHtml(np.source || 'https://aistudio.google.com/docs/pricing') + '" target="_blank" rel="noopener noreferrer">Google</a> · ' +
            '<a href="' + escHtml(np.openaiSource || 'https://openai.com/api/pricing/') + '" target="_blank" rel="noopener noreferrer">OpenAI</a> · ' +
            '<a href="' + escHtml(np.claudeSource || 'https://platform.claude.com/docs/en/about-claude/pricing') + '" target="_blank" rel="noopener noreferrer">Anthropic</a> · ' +
            '<a href="' + escHtml(np.deepseekSource || 'https://api-docs.deepseek.com/quick_start/pricing') + '" target="_blank" rel="noopener noreferrer">DeepSeek</a>' +
          '</span>' +
        '</div>' +
        '<div class="ws-qcat-scroll">' +
          '<table class="ws-qcat-tbl">' +
            '<thead><tr><th>模型</th><th class="is-num">输入</th><th class="is-num">缓存命中</th><th class="is-num">输出</th><th>备注</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  function renderUsage(u) {
    if (!qUsage) return;
    if (!u || !u.totalTokens) {
      qUsage.hidden = true;
      qUsage.innerHTML = '';
      qLastUsageKey = '';
      return;
    }
    var stateKey = JSON.stringify([u, qCurrency, qRange, qOpenProviders, qShowCatalog, qShowNotes]);
    if (stateKey === qLastUsageKey) return;
    qLastUsageKey = stateKey;

    var fx = u.fxUsdToCny || 6.68;
    var hasWindows = !!(u.windows && u.windows[qRange]);
    var w = hasWindows ? u.windows[qRange] : u;
    var isAll = qRange === 'all' || !hasWindows;
    var rangeLabel = qRange === 'today' ? ('今日 ' + (u.todayDate ? u.todayDate.slice(5) : '')) : (qRange === '7d' ? '近 7 天' : '累计');

    var br = w.breakdown || {};
    var tot = Math.max(1, Number(w.totalTokens) || 1);
    var pctIn = ((Number(br.inputUncached || 0) + Number(br.cacheWrite || 0)) / tot) * 100;
    var pctCache = (Number(br.cacheRead || 0) / tot) * 100;
    var pctOut = (Number(br.output || 0) / tot) * 100;
    var hitRate = w.cacheHitRate != null ? Number(w.cacheHitRate).toFixed(1) : '0.0';

    var subUsd = w.subscriptionApiValueUsd != null
      ? w.subscriptionApiValueUsd
      : (Array.isArray(w.byProvider) ? w.byProvider.filter(function (p) { return p.billingMode === 'subscription'; }).reduce(function (s, p) { return s + (Number(p.apiValueUsd) || 0); }, 0) : 0);
    var confirmed = isAll ? w.confirmedBilledUsd : null;
    var estimated = Number(w.estimatedPaygUsd || 0);
    var native = u.nativeAntigravity;

    var rowsHtml = (Array.isArray(w.byProvider) ? w.byProvider : []).map(function (r) {
      var share = w.totalTokens > 0 ? Math.min(100, (r.totalTokens / w.totalTokens) * 100) : 0;
      var isSub = r.billingMode === 'subscription';
      var isOpen = !!qOpenProviders[r.id];
      var badgeCls = isSub ? 'is-sub' : (r.paygSource === 'api_billed' ? 'is-billed' : 'is-payg');
      var badgeTxt = isSub ? '订阅折算' : (r.paygSource === 'api_billed' ? '接口实扣' : '按量估算');
      var hit = r.cacheHitRate != null ? (Number(r.cacheHitRate).toFixed(1) + '% 命中') : '';
      var hasModels = Array.isArray(r.models) && r.models.length > 0;
      var topPreview = Array.isArray(r.models)
        ? r.models.slice(0, 2).map(function (m) { return m.name; }).join(' · ')
        : (Array.isArray(r.topModels) ? r.topModels.slice(0, 2).map(function (m) { return m.name; }).join(' · ') : '');

      var costMain = '';
      var costSub = '';
      if (r.unpricedTokens > 0) {
        costMain = '待核价';
        costSub = fmtTok(r.unpricedTokens) + ' tok 未核价';
      } else if (isSub) {
        costMain = fmtMoneyPrimary(r.apiValueUsd, fx);
        costSub = fmtMoneySecondary(r.apiValueUsd, fx) + ' · 参考折算';
      } else if (r.paygSource === 'api_billed') {
        costMain = '<strong>' + escHtml(fmtMoneyPrimary(r.paygSpentUsd, fx)) + '</strong>';
        costSub = fmtMoneySecondary(r.paygSpentUsd, fx) + ' · 官价 ' + fmtMoneyPrimary(r.apiValueUsd, fx);
      } else {
        costMain = '<strong>' + escHtml(fmtMoneyPrimary(r.paygSpentUsd, fx)) + '</strong>';
        costSub = fmtMoneySecondary(r.paygSpentUsd, fx) + (r.id === 'deepseek' ? ' · 峰谷估算' : ' · 日志牌价估算');
      }

      var modelsHtml = '';
      if (hasModels) {
        var mRows = r.models.map(function (m) {
          var up = '--';
          if (m.unitPrice && m.unitPriceOff) {
            var peakTag = m.peakPct != null ? ('（峰' + m.peakPct + '%）') : '';
            up = '峰 ' + fmtRatePerM(m.unitPrice.in, fx) + '/' + fmtRatePerM(m.unitPrice.out, fx) +
              ' · 谷 ' + fmtRatePerM(m.unitPriceOff.in, fx) + '/' + fmtRatePerM(m.unitPriceOff.out, fx) + peakTag;
          } else if (m.unitPrice) {
            up = fmtRatePerM(m.unitPrice.in, fx) + ' / ' + fmtRatePerM(m.unitPrice.cr, fx) + ' / ' + fmtRatePerM(m.unitPrice.out, fx);
          }
          return (
            '<tr>' +
              '<td class="ws-qm-name">' + escHtml(m.name) + '</td>' +
              '<td class="is-num" title="入 ' + escHtml(fmtTok(m.inputUncached)) + ' · 缓 ' + escHtml(fmtTok(m.cacheRead)) + (m.cacheWrite ? (' · 写 ' + escHtml(fmtTok(m.cacheWrite))) : '') + ' · 出 ' + escHtml(fmtTok(m.output)) + '">' + escHtml(fmtTok(m.tokens)) + '</td>' +
              '<td class="is-num">' + Number(m.cacheHitRate || 0).toFixed(1) + '%</td>' +
              '<td class="is-num ws-qm-rate">' + escHtml(up) + '</td>' +
              '<td class="is-num ws-qm-val">' + escHtml(fmtMoneyPrimary(m.apiValueUsd, fx)) + '</td>' +
            '</tr>'
          );
        }).join('');
        modelsHtml =
          '<div class="ws-qu-models' + (isOpen ? ' is-open' : '') + '">' +
            '<div class="ws-qcat-scroll">' +
              '<table class="ws-qm-tbl">' +
                '<thead><tr><th>模型</th><th class="is-num">Token</th><th class="is-num">缓存命中</th><th class="is-num">参考单价（入/缓/出）</th><th class="is-num">折算参考</th></tr></thead>' +
                '<tbody>' + mRows + '</tbody>' +
              '</table>' +
            '</div>' +
            (r.billingDetail ? '<div class="ws-qm-note">' + escHtml(r.billingDetail) + '</div>' : '') +
          '</div>';
      }

      return (
        '<div class="ws-qu-item' + (isOpen ? ' is-open' : '') + '">' +
          '<button type="button" class="ws-qu-row" data-qu-prov="' + escHtml(r.id) + '" aria-expanded="' + String(isOpen) + '">' +
            '<div class="ws-qu-prov">' +
              '<div class="ws-qu-name">' + escHtml(r.label) + '<span class="ws-qu-badge ' + badgeCls + '">' + escHtml(badgeTxt) + '</span></div>' +
              '<div class="ws-qu-meta">' + escHtml((r.sources || []).join(' · ') + (r.sessions ? (' · ' + r.sessions + ' 会话') : '') + (topPreview ? (' · ' + topPreview) : '')) + '</div>' +
            '</div>' +
            '<div class="ws-qu-tok">' +
              '<div class="ws-qu-tokline">' +
                '<span title="' + escHtml(Number(r.totalTokens || 0).toLocaleString('zh-CN')) + '">' + escHtml(fmtTok(r.totalTokens)) + '</span>' +
                '<span class="ws-qu-pct">' + share.toFixed(1) + '%' + (hit ? (' · ' + escHtml(hit)) : '') + '</span>' +
              '</div>' +
              '<div class="ws-qu-bar"><i style="width:' + Math.max(1.5, share).toFixed(1) + '%"></i></div>' +
              '<div class="ws-qu-split">非缓存 ' + escHtml(fmtTok(r.inputUncached)) + (r.cacheWrite ? (' · 写缓 ' + escHtml(fmtTok(r.cacheWrite))) : '') + ' · 命中 ' + escHtml(fmtTok(r.cacheRead)) + ' · 出 ' + escHtml(fmtTok(r.output)) + '</div>' +
            '</div>' +
            '<div class="ws-qu-cost">' +
              '<div class="ws-qu-cost-main">' + costMain + (hasModels ? '<span class="ws-qu-chev">▾</span>' : '') + '</div>' +
              '<div class="ws-qu-note">' + escHtml(costSub) + '</div>' +
            '</div>' +
          '</button>' +
          modelsHtml +
        '</div>'
      );
    }).join('');

    if (!rowsHtml) {
      rowsHtml = '<div class="ws-qu-empty">' + escHtml(rangeLabel) + ' 暂无模型调用日志。</div>';
    }

    var segHtml = hasWindows
      ? '<div class="ws-qu-seg" role="group" aria-label="统计时间范围">' +
          '<button type="button" class="ws-qseg-btn' + (qRange === 'today' ? ' is-on' : '') + '" data-qu-range="today">今日</button>' +
          '<button type="button" class="ws-qseg-btn' + (qRange === '7d' ? ' is-on' : '') + '" data-qu-range="7d">近7天</button>' +
          '<button type="button" class="ws-qseg-btn' + (qRange === 'all' ? ' is-on' : '') + '" data-qu-range="all">累计</button>' +
        '</div>'
      : '';

    var kpi3Html = isAll
      ? '<div class="ws-qu-kpi">' +
          '<span class="ws-qu-klbl">按量实扣 / 估算</span>' +
          '<strong class="ws-qu-kval">' + (confirmed == null ? '--' : escHtml(fmtMoneyPrimary(confirmed, fx))) + '<span class="ws-qu-kalt">+ ' + escHtml(fmtMoneyPrimary(estimated, fx)) + ' 估</span></strong>' +
          '<span class="ws-qu-ksub">XPeach 接口实扣 · DeepSeek 峰谷估算</span>' +
        '</div>'
      : '<div class="ws-qu-kpi">' +
          '<span class="ws-qu-klbl">' + escHtml(rangeLabel) + ' 按量估算</span>' +
          '<strong class="ws-qu-kval">' + escHtml(fmtMoneyPrimary(estimated, fx)) + '<span class="ws-qu-kalt">' + escHtml(fmtMoneySecondary(estimated, fx)) + '</span></strong>' +
          '<span class="ws-qu-ksub">按量 API 时段日志估算（不含全量实扣）</span>' +
        '</div>';

    var scanTime = u.scannedAt ? new Date(u.scannedAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '';
    var fxTag = (u.fxSource === 'live' ? '实时汇率 ' : '参考汇率 ') + '1 USD = ' + Number(fx).toFixed(3).replace(/0+$/, '') + ' CNY';
    var coverageText = native
      ? ((native.complete ? '日志完整' : '存在缺口') + ' · 原生库 ' + native.files + ' 个 / ' + Number(native.generations || 0).toLocaleString('zh-CN') + ' 次生成' + (scanTime ? (' · 扫描 ' + scanTime) : '') + ' · ' + fxTag)
      : ((scanTime ? ('扫描 ' + scanTime + ' · ') : '') + fxTag);

    qUsage.hidden = false;
    qUsage.innerHTML =
      '<div class="ws-qu-head">' +
        '<div class="ws-qu-title">API PRICING &amp; TOKENS <span class="ws-qu-kicker">' + escHtml(rangeLabel) + ' · 点击任意厂商查看模型级单价与明细</span></div>' +
        '<div class="ws-qu-acts">' +
          segHtml +
          '<button type="button" class="ws-qbtn' + (qShowCatalog ? ' is-active' : '') + '" data-qu-toggle="catalog">官方牌价表 <span class="ws-qchev">▾</span></button>' +
          '<button type="button" class="ws-qbtn' + (qShowNotes ? ' is-active' : '') + '" data-qu-toggle="notes">口径说明 <span class="ws-qchev">▾</span></button>' +
        '</div>' +
      '</div>' +
      renderPriceCatalog(u) +
      (qShowNotes && u.methodology ? '<div class="ws-qu-notes">' + escHtml(u.methodology) + '</div>' : '') +
      '<div class="ws-qu-kpis">' +
        '<div class="ws-qu-kpi">' +
          '<span class="ws-qu-klbl">' + escHtml(rangeLabel) + ' TOKEN · 缓存命中 ' + escHtml(hitRate) + '%</span>' +
          '<strong class="ws-qu-kval" title="' + escHtml(Number(w.totalTokens || 0).toLocaleString('zh-CN')) + '">' + escHtml(fmtTok(w.totalTokens)) + '</strong>' +
          '<div class="ws-qu-mix" aria-hidden="true">' +
            '<i class="is-cache" style="width:' + pctCache.toFixed(1) + '%"></i>' +
            '<i class="is-in" style="width:' + Math.max(0.8, pctIn).toFixed(1) + '%"></i>' +
            '<i class="is-out" style="width:' + Math.max(0.8, pctOut).toFixed(1) + '%"></i>' +
          '</div>' +
          '<span class="ws-qu-ksub">缓存 ' + escHtml(fmtTok(br.cacheRead)) + ' · 非缓存 ' + escHtml(fmtTok(br.inputUncached)) + ' · 输出 ' + escHtml(fmtTok(br.output)) + '</span>' +
        '</div>' +
        '<div class="ws-qu-kpi">' +
          '<span class="ws-qu-klbl">订阅折算价值（非账单）</span>' +
          '<strong class="ws-qu-kval">' + escHtml(fmtMoneyPrimary(subUsd, fx)) + '<span class="ws-qu-kalt">' + escHtml(fmtMoneySecondary(subUsd, fx)) + '</span></strong>' +
          '<span class="ws-qu-ksub">Antigravity + Codex + GLM 牌价折算</span>' +
        '</div>' +
        kpi3Html +
        '<div class="ws-qu-kpi">' +
          '<span class="ws-qu-klbl">' + escHtml(rangeLabel) + ' API 参考总值</span>' +
          '<strong class="ws-qu-kval is-amber">' + escHtml(fmtMoneyPrimary(w.apiValueUsd, fx)) + '<span class="ws-qu-kalt">' + escHtml(fmtMoneySecondary(w.apiValueUsd, fx)) + '</span></strong>' +
          '<span class="ws-qu-ksub">按 ' + escHtml((u.nativePricing && u.nativePricing.asOf) || '2026-11-30') + ' 官方标准牌价折算</span>' +
        '</div>' +
      '</div>' +
      '<div class="ws-qu-list">' + rowsHtml + '</div>' +
      '<div class="ws-qu-footbar">' +
        '<span>' + escHtml(coverageText) + '</span>' +
        '<button type="button" class="ws-qbtn" data-qu-toggle="close">收起面板 ▴</button>' +
      '</div>';
  }

  function renderQuota(data) {
    if (!data || !Array.isArray(data.providers) || !qChips || !qGrid) return;
    qLastData = data;
    if (data.subscriptions) renderSubscriptions(data.subscriptions);
    var agy = data.providers.find(function (p) { return p.id === 'agy'; });
    var cdx = data.providers.find(function (p) { return p.id === 'codex'; });
    var ds = data.providers.find(function (p) { return p.id === 'deepseek'; });
    var xp = data.providers.find(function (p) { return p.id === 'xpeach'; });
    var fx = (data.usage && data.usage.fxUsdToCny) || 6.68;
    var usageByProv = {};
    if (data.usage && Array.isArray(data.usage.byProvider)) {
      data.usage.byProvider.forEach(function (r) { usageByProv[r.id] = r; });
    }

    var chipHtml = [];
    var accounts = agyAccounts(agy);
    var agyStale = agyQuotaIsStale(agy);
    if (accounts[0]) chipHtml.push(agyAccountChip(accounts[0], agyStale));
    if (cdx && cdx.status === 'ok' && Array.isArray(cdx.items)) {
      var c5 = cdx.items.find(function (i) { return i.label && i.label.indexOf('5h') >= 0; });
      var cw2 = cdx.items.find(function (i) { return i.label && i.label.indexOf('周') >= 0; });
      if (c5 && cw2) {
        chipHtml.push(qChip('Codex', Math.round(c5.leftPct) + '%/' + Math.round(cw2.leftPct) + '%', qLvl(Math.min(c5.leftPct, cw2.leftPct)), '',
          'Codex：5h 剩 ' + c5.leftPct + '% / 周剩 ' + cw2.leftPct + '%'));
      }
    }
    if (ds && ds.status === 'ok' && ds.balanceNum != null) {
      chipHtml.push(qChip('DS', '¥' + Number(ds.balanceNum).toFixed(1).replace(/\.0$/, ''), ds.balanceNum < 10 ? 'warn' : 'ok', 'is-sep',
        'DeepSeek 账户可用余额 ' + (ds.balance || '')));
    }
    if (xp && xp.status === 'ok' && xp.usedText) {
      var xpUsd = xp.usedUsd != null ? xp.usedUsd : Number(String(xp.usedText).replace(/[^0-9.-]/g, '')) || 0;
      chipHtml.push(qChip('XP', fmtMoneyPrimary(xpUsd, fx), 'ok', '', 'XPeach 接口累计实扣'));
    }
    if (data.usage && data.usage.totalTokens > 0) {
      var todayWin = data.usage.windows && data.usage.windows.today;
      var w7d = data.usage.windows && data.usage.windows['7d'];
      if (todayWin && todayWin.totalTokens > 0) {
        chipHtml.push(qChip('今日', fmtTok(todayWin.totalTokens) + ' · ' + fmtMoneyShort(todayWin.apiValueUsd, fx), 'ok', 'is-usage',
          '今日 ' + fmtTok(todayWin.totalTokens) + ' (' + fmtMoneyPrimary(todayWin.apiValueUsd, fx) + ')' +
          (w7d ? (' · 近7天 ' + fmtMoneyPrimary(w7d.apiValueUsd, fx)) : '') +
          ' · 累计 ' + fmtTok(data.usage.totalTokens) + ' (' + fmtMoneyPrimary(data.usage.apiValueUsd, fx) + ')'));
      } else {
        chipHtml.push(qChip('累计', fmtTok(data.usage.totalTokens) + ' · ' + fmtMoneyShort(data.usage.apiValueUsd, fx), 'ok', 'is-usage',
          '本机全源日志累计 ' + Number(data.usage.totalTokens).toLocaleString('zh-CN') + ' Token，官方牌价折算约 ' + fmtMoneyPrimary(data.usage.apiValueUsd, fx)));
      }
    }

    var compactParts = [];
    var qDotLevel = 'ok';
    if (accounts[0]) {
      var aPlan = /ultra/i.test(accounts[0].plan || '') ? 'Ultra' : 'AGY';
      var minPct = null;
      if (Array.isArray(accounts[0].models)) {
        accounts[0].models.forEach(function (m) {
          if (m.leftPct != null && (minPct == null || m.leftPct < minPct)) minPct = m.leftPct;
        });
      }
      if (minPct != null && !agyStale) {
        compactParts.push(aPlan + ' ' + Math.round(minPct) + '%');
        if (minPct < 15) qDotLevel = 'crit';
        else if (minPct < 35) qDotLevel = 'warn';
      } else {
        compactParts.push(aPlan);
      }
    }
    if (ds && ds.status === 'ok' && ds.balanceNum != null) {
      compactParts.push('DS ¥' + Number(ds.balanceNum).toFixed(1).replace(/\.0$/, ''));
      if (ds.balanceNum < 10 && qDotLevel === 'ok') qDotLevel = 'warn';
    } else if (cdx && cdx.status === 'ok' && Array.isArray(cdx.items)) {
      var c5s = cdx.items.find(function (i) { return i.label && i.label.indexOf('5h') >= 0; });
      if (c5s && c5s.leftPct != null) compactParts.push('Codex ' + Math.round(c5s.leftPct) + '%');
    }
    var qDotEl = document.getElementById('ws-qdot');
    if (qDotEl) qDotEl.className = 'tel-dot ' + qDotLevel;
    var nextChipsHtml = compactParts.length ? escHtml(compactParts.join(' · ')) : '查看额度';
    if (nextChipsHtml !== qLastChipsHtml) {
      qLastChipsHtml = nextChipsHtml;
      qChips.innerHTML = nextChipsHtml;
    }
    applyLiveTime(qTime, data.updatedAt, data.source);

    var nextProvidersKey = JSON.stringify([data.providers, agyStale, qCurrency, qShowBackup, usageByProv.agy && usageByProv.agy.sessions, usageByProv.codex && usageByProv.codex.apiValueUsd, usageByProv.xpeach && usageByProv.xpeach.apiValueUsd]);
    if (nextProvidersKey !== qLastProvidersKey) {
      qLastProvidersKey = nextProvidersKey;
      qGrid.innerHTML =
        renderAgyCard(agy, accounts, agyStale, usageByProv.agy) +
        renderCodexCard(cdx, usageByProv.codex, fx) +
        renderPaygCard(ds, xp, usageByProv.deepseek, usageByProv.xpeach, fx);
    }
    renderUsage(data.usage);
  }

  if (qGrid) {
    qGrid.addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-q-backup]');
      if (!btn) return;
      qShowBackup = !qShowBackup;
      if (qLastData) renderQuota(qLastData);
    });
  }

  if (qUsage) {
    qUsage.addEventListener('click', function (ev) {
      var rangeBtn = ev.target.closest('[data-qu-range]');
      if (rangeBtn) {
        var nextRange = rangeBtn.getAttribute('data-qu-range');
        if (nextRange && nextRange !== qRange) {
          qRange = nextRange;
          try { localStorage.setItem('sf_ws_range', qRange); } catch (e) {}
          if (qLastData && qLastData.usage) renderUsage(qLastData.usage);
        }
        return;
      }
      var provBtn = ev.target.closest('[data-qu-prov]');
      if (provBtn) {
        var pid = provBtn.getAttribute('data-qu-prov');
        qOpenProviders[pid] = !qOpenProviders[pid];
        if (qLastData && qLastData.usage) renderUsage(qLastData.usage);
        return;
      }
      var togBtn = ev.target.closest('[data-qu-toggle]');
      if (togBtn) {
        var kind = togBtn.getAttribute('data-qu-toggle');
        if (kind === 'close') { toggleQuota(false); return; }
        if (kind === 'catalog') qShowCatalog = !qShowCatalog;
        else if (kind === 'notes') qShowNotes = !qShowNotes;
        if (qLastData && qLastData.usage) renderUsage(qLastData.usage);
      }
    });
  }

  if (qCcyBtn) {
    qCcyBtn.addEventListener('click', function () {
      qCurrency = qCurrency === 'cny' ? 'usd' : 'cny';
      try { localStorage.setItem('sf_ws_ccy', qCurrency); } catch (e) {}
      syncCcyBtn();
      if (qLastData) renderQuota(qLastData);
    });
  }

  var qPending = false;
  function loadQuota(force) {
    if (!qChips || !window.fetch || location.protocol === 'file:') return;
    if (qPending) return;
    qPending = true;
    var isForce = force === true;
    if (isForce) {
      if (qRefreshBtn) qRefreshBtn.disabled = true;
    }
    qBox.setAttribute('aria-busy', 'true');
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, isForce ? 12000 : 8000);
    fetch('/workspace/quota.php' + (isForce ? '?force=1' : ''), { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(function (d) {
        if (!d || !Array.isArray(d.providers)) throw new Error('invalid quota');
        renderQuota(d);
        qFetchedAt = Date.now();
      })
      .catch(function () {
        if (!qLastProvidersKey) {
          qChips.textContent = '额度刷新失败，点击右侧重试';
          if (qTime) qTime.textContent = '未同步';
          if (qGrid) qGrid.innerHTML = '<p class="ws-qerr">暂时无法获取额度，请稍后重试。</p>';
        }
      })
      .finally(function () {
        clearTimeout(timeout);
        qPending = false;
        qBox.setAttribute('aria-busy', 'false');
        if (qRefreshBtn) { qRefreshBtn.disabled = false; qRefreshBtn.classList.remove('is-spin'); }
      });
  }
  function toggleQuota(open) {
    if (!qBox || !qDrawer || !qToggle) return;
    var next = typeof open === 'boolean' ? open : !qBox.classList.contains('is-open');
    if (next) {
      if (typeof toggleSubs === 'function') toggleSubs(false);
      if (typeof toggleCfDrawer === 'function') toggleCfDrawer(false);
    }
    qBox.classList.toggle('is-open', next);
    qToggle.classList.toggle('is-active', next);
    qDrawer.setAttribute('aria-hidden', String(!next));
    qToggle.setAttribute('aria-expanded', String(next));
  }
  if (qToggle) qToggle.addEventListener('click', function () { toggleQuota(); });
  if (qDetailBtn) qDetailBtn.addEventListener('click', function () { toggleQuota(); });
  if (qRefreshBtn) qRefreshBtn.addEventListener('click', function () {
    qRefreshBtn.classList.remove('is-spin');
    void qRefreshBtn.offsetWidth;
    qRefreshBtn.classList.add('is-spin');
    loadQuota(true);
  });
  if (qChips) {
    loadQuota(false);
    setInterval(function () { if (!document.hidden) loadQuota(false); }, 15000);
  }

  /* ---- Subscriptions & Renewal Alerts (/workspace/quota.php -> data.subscriptions) ---- */
  var subsBox = document.getElementById('ws-subs');
  var subsToggle = document.getElementById('ws-subs-toggle');
  var subsBtn = document.getElementById('ws-subs-btn');
  var subsChips = document.getElementById('ws-subs-chips');
  var subsMeta = document.getElementById('ws-subs-meta');
  var subsDrawer = document.getElementById('ws-subs-drawer');
  var subsBody = document.getElementById('ws-subs-body');
  var subsLastKey = '';

  function shortSubName(name) {
    return String(name || '')
      .replace(/（[^）]*）/g, '')
      .replace(/\([^)]*\)/g, '')
      .trim()
      .slice(0, 18);
  }

  function fmtDaysBadge(days, dueText) {
    if (days == null) return dueText || '待确认';
    if (days < 0) return '已过 ' + Math.abs(days) + ' 天';
    if (days === 0) return '今天';
    return '剩 ' + days + ' 天';
  }

  function renderSubscriptions(sub) {
    if (!subsBox || !subsChips || !subsBody) return;
    var active = Array.isArray(sub && sub.active) ? sub.active : [];
    var alerts = Array.isArray(sub && sub.alerts) ? sub.alerts : [];
    if (!active.length && !alerts.length) {
      subsChips.textContent = '暂无到期项';
      var sd0 = document.getElementById('ws-sdot');
      if (sd0) sd0.className = 'tel-dot ok';
      return;
    }
    var key = JSON.stringify([alerts, active, sub.summary]);
    if (key === subsLastKey) return;
    subsLastKey = key;

    var dueList = active.filter(function (i) { return i.daysLeft != null && i.daysLeft <= 30; });
    var summaryChips = dueList.slice(0, 4).map(function (i) {
      var lvl = i.daysLeft <= 7 ? 'crit' : 'warn';
      return qChip(shortSubName(i.name), fmtDaysBadge(i.daysLeft, i.dueText), lvl, '',
        i.name + ' · ' + (i.dueDate || i.dueText) + (i.cost ? (' · ' + i.cost) : ''));
    });
    if (!summaryChips.length) {
      summaryChips.push('<span class="ws-qchip"><span class="ws-qdot ok"></span><span class="ws-qchip-k">30 天内无到期项</span></span>');
    }

    subsBox.hidden = false;
    var topDue = dueList[0];
    var sDotEl = document.getElementById('ws-sdot');
    if (topDue) {
      var sLvl = topDue.daysLeft <= 7 ? 'crit' : 'warn';
      if (sDotEl) sDotEl.className = 'tel-dot ' + sLvl;
      subsChips.textContent = shortSubName(topDue.name) + ' ' + fmtDaysBadge(topDue.daysLeft, topDue.dueText);
    } else {
      if (sDotEl) sDotEl.className = 'tel-dot ok';
      subsChips.textContent = '30 天内无到期';
    }
    if (subsMeta) {
      var sm = sub.summary || {};
      var parts = [];
      if (sm.urgentCount) parts.push(sm.urgentCount + ' 项紧急');
      if (sm.soonCount) parts.push(sm.soonCount + ' 项 30 天内');
      parts.push('在用 ' + active.length + ' 项');
      subsMeta.textContent = parts.join(' · ');
    }

    var alertsHtml = alerts.length
      ? '<div class="ws-subs-alerts">' + alerts.map(function (a) {
          return '<div class="ws-subs-alert"><span class="ws-qdot crit"></span><span>' + escHtml(a.name) + '</span></div>';
        }).join('') + '</div>'
      : '';

    var rowsHtml = active.map(function (i) {
      var lvl = i.level || 'ok';
      var dayTxt = fmtDaysBadge(i.daysLeft, i.dueText);
      return (
        '<div class="ws-subs-row">' +
          '<div class="ws-subs-main">' +
            '<span class="ws-qdot ' + escHtml(lvl) + '"></span>' +
            '<span class="ws-subs-name">' + escHtml(i.name) + '</span>' +
            '<span class="ws-subs-cat">' + escHtml(i.category || '') + '</span>' +
          '</div>' +
          '<div class="ws-subs-right">' +
            (i.cost ? '<span class="ws-subs-cost">' + escHtml(i.cost) + '</span>' : '') +
            (i.dueDate ? '<span class="ws-subs-due">' + escHtml(i.dueDate) + '</span>' : '') +
            '<span class="ws-subs-badge is-' + escHtml(lvl) + '">' + escHtml(dayTxt) + '</span>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    subsBody.innerHTML =
      alertsHtml +
      '<div class="ws-subs-list">' + rowsHtml + '</div>' +
      '<div class="ws-subs-foot">数据源：' + escHtml(sub.sourcePath || '订阅与到期台账.md') + '</div>';
  }

  function toggleSubs(open) {
    if (!subsBox || !subsDrawer || !subsToggle) return;
    var next = typeof open === 'boolean' ? open : !subsBox.classList.contains('is-open');
    if (next) {
      toggleQuota(false);
      if (typeof toggleCfDrawer === 'function') toggleCfDrawer(false);
    }
    subsBox.classList.toggle('is-open', next);
    subsToggle.classList.toggle('is-active', next);
    subsDrawer.setAttribute('aria-hidden', String(!next));
    subsToggle.setAttribute('aria-expanded', String(next));
  }
  if (subsToggle) subsToggle.addEventListener('click', function () { toggleSubs(); });
  if (subsBtn) subsBtn.addEventListener('click', function () { toggleSubs(); });

  /* ---- Codeforces + AtCoder Status (/workspace/cf.php & /workspace/ac.php) ---- */
  var cfBox = document.getElementById('ws-cf');
  var cfToggleBtn = document.getElementById('ws-cf-toggle');
  var cfDetailBtn = document.getElementById('ws-cf-btn-detail');
  var cfRefreshBtn = document.getElementById('ws-cf-refresh');
  var cfDrawer = document.getElementById('ws-cf-drawer');
  var cfSummary = document.getElementById('ws-cf-summary');
  var cfGrid = document.getElementById('ws-cf-grid');

  function toggleCfDrawer(open) {
    if (!cfBox || !cfDrawer) return;
    var next = typeof open === 'boolean' ? open : !cfBox.classList.contains('is-open');
    if (next) {
      toggleQuota(false);
      toggleSubs(false);
    }
    cfBox.classList.toggle('is-open', next);
    if (cfToggleBtn) cfToggleBtn.classList.toggle('is-active', next);
    cfDrawer.setAttribute('aria-hidden', String(!next));
    if (cfToggleBtn) cfToggleBtn.setAttribute('aria-expanded', String(next));
  }

  function renderOj(cf, ac) {
    var parts = [];
    if (cf && cf.profile) {
      var cp = cf.profile;
      var cst = cf.stats || {};
      parts.push('CF ' + (cp.handle || 'zhang_tian_si_or_a_li') + ' · ' + (cp.rating ? cp.rating : 'Unrated') + ' (' + (cst.recentAc || 0) + ' AC)');
    }
    if (ac && ac.profile) {
      var ap = ac.profile;
      var ast = ac.stats || {};
      parts.push('ABC ' + (ap.handle || 'cater111') + ' · ' + (ap.rating ? ap.rating : 'Unrated') + ' (' + (ap.acCount || 0) + ' AC / ' + (ast.unsolvedCount || 0) + ' 待补)');
    }
    var shortOj = [];
    if (cf && cf.profile) shortOj.push('CF ' + (cf.profile.rating ? cf.profile.rating : 'UR'));
    if (ac && ac.profile) shortOj.push('ABC ' + (ac.profile.rating ? ac.profile.rating : 'UR'));
    if (cfSummary && shortOj.length) cfSummary.textContent = shortOj.join(' · ');
    var cfFullEl = document.getElementById('ws-cf-full');
    if (cfFullEl && parts.length) cfFullEl.textContent = parts.join('  |  ');
    if (!cfGrid) return;

    var subs = [];
    if (ac && Array.isArray(ac.submissions)) {
      ac.submissions.slice(0, 6).forEach(function (s) {
        subs.push({ tag: 'ABC', code: s.problemId || s.code || '', name: s.name || '', v: s.verdict || '', url: s.submissionUrl || s.problemUrl || '#' });
      });
    }
    if (cf && Array.isArray(cf.submissions)) {
      cf.submissions.slice(0, 6).forEach(function (s) {
        subs.push({ tag: 'CF', code: s.code || '', name: s.name || '', v: s.verdict || '', url: s.submissionUrl || s.problemUrl || '#' });
      });
    }

    var wrongs = [];
    if (ac && Array.isArray(ac.wrongProblems)) {
      ac.wrongProblems.slice(0, 6).forEach(function (w) {
        wrongs.push({ tag: 'ABC', code: w.problemId || w.code || '', name: w.name || '', v: (w.lastVerdict || '') + ' ×' + (w.attempts || 1), url: w.problemUrl || '#' });
      });
    }
    if (cf && Array.isArray(cf.wrongProblems)) {
      cf.wrongProblems.slice(0, 6).forEach(function (w) {
        wrongs.push({ tag: 'CF', code: w.code || '', name: w.name || '', v: (w.lastVerdict || '') + ' ×' + (w.attempts || 1), url: w.problemUrl || '#' });
      });
    }

    var subHtml = subs.length
      ? subs.slice(0, 8).map(function (s) {
          var cls = (s.v === 'OK' || s.v === 'AC') ? 'ws-cf-ok' : 'ws-cf-err';
          return '<a class="ws-cf-item" href="' + escHtml(s.url) + '" target="_blank" rel="noopener"><span>[' + escHtml(s.tag) + '] ' + escHtml(s.code + ' ' + s.name) + '</span><span class="' + cls + '">' + escHtml(s.v) + '</span></a>';
        }).join('')
      : '<div class="ws-qerr">暂无提交记录，去 <a href="/workspace/write/" style="color:var(--signal)">写作台</a> 或刷题工作区开题。</div>';

    var wrongHtml = wrongs.length
      ? wrongs.slice(0, 8).map(function (w) {
          return '<a class="ws-cf-item" href="' + escHtml(w.url) + '" target="_blank" rel="noopener"><span>[' + escHtml(w.tag) + '] ' + escHtml(w.code + ' ' + w.name) + '</span><span class="ws-cf-err">' + escHtml(w.v) + '</span></a>';
        }).join('')
      : '<div class="ws-qerr">暂无未 AC 错题。</div>';

    cfGrid.innerHTML =
      '<div class="ws-cf-card"><div class="ws-cf-card-hd">近期提交</div><div class="ws-cf-list">' + subHtml + '</div></div>' +
      '<div class="ws-cf-card"><div class="ws-cf-card-hd">待补错题</div><div class="ws-cf-list">' + wrongHtml + '</div></div>';
  }

  function loadCf(force) {
    if (!cfBox) return;
    if (cfRefreshBtn) cfRefreshBtn.disabled = true;
    var q = force ? '?force=1' : '';
    var fetchJson = function (u) {
      return fetch(u, { cache: 'no-store', credentials: 'same-origin' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
    };
    Promise.allSettled([fetchJson('/workspace/cf.php' + q), fetchJson('/workspace/ac.php' + q)])
      .then(function (res) {
        var cf = res[0].status === 'fulfilled' ? res[0].value : null;
        var ac = res[1].status === 'fulfilled' ? res[1].value : null;
        if (!cf && !ac) throw new Error('全部接口失败');
        renderOj(cf, ac);
      })
      .catch(function (err) {
        if (cfSummary) cfSummary.textContent = 'CF / ABC · 读取失败 (' + err.message + ')';
      })
      .finally(function () { if (cfRefreshBtn) cfRefreshBtn.disabled = false; });
  }

  if (cfToggleBtn) cfToggleBtn.addEventListener('click', function () { toggleCfDrawer(); });
  if (cfDetailBtn) cfDetailBtn.addEventListener('click', function () { toggleCfDrawer(); });
  if (cfRefreshBtn) cfRefreshBtn.addEventListener('click', function () { loadCf(true); });
  if (cfBox) loadCf(false);

  /* ---- Command Palette (⌘K / /) ---- */
  var pal = document.getElementById('ws-pal');
  var palInput = document.getElementById('ws-pal-input');
  var palList = document.getElementById('ws-pal-list');
  var palEsc = document.getElementById('ws-pal-esc');
  var snavSearchBtn = document.getElementById('snav-search-btn');
  var palSelIdx = 0;
  var palResults = [];
  var palReturnFocus = null;

  var palEntries = [].slice.call(document.querySelectorAll('.panel-sec .item')).map(function (el) {
    var sec = el.closest('.panel-sec');
    var anchor = el.tagName === 'A' ? el : el.querySelector('a.item-main');
    return {
      kind: 'link',
      el: el,
      anchor: anchor,
      zone: sec ? sec.dataset.num + ' ' + sec.dataset.en : '',
      label: el.querySelector('.it-label') ? el.querySelector('.it-label').textContent : '',
      sub: el.querySelector('.it-sub') ? el.querySelector('.it-sub').textContent : '',
      tag: el.querySelector('.tag') ? el.querySelector('.tag').textContent : '',
      href: anchor ? anchor.getAttribute('href') : '',
      search: (el.getAttribute('data-search') || '').toLowerCase()
    };
  });

  /* Single astronomical plate theme */

  if (subsBox) {
    palEntries.push({
      kind: 'subs',
      zone: 'RENEW',
      label: '订阅与服务器到期台账',
      sub: '查看 VPS、域名、AI 会员与云服务到期提醒',
      tag: 'LEDGER',
      search: 'renew subs subscription 订阅 到期 续费 台账 vps ultra hk'
    });
  }

  function renderPal(q) {
    if (!palList) return;
    var kw = (q || '').trim().toLowerCase();
    palResults = kw
      ? palEntries.filter(function (e) { return e.search.indexOf(kw) >= 0; })
      : palEntries.slice(0, 12);
    if (palSelIdx >= palResults.length) palSelIdx = 0;
    if (!palResults.length) {
      palInput.removeAttribute('aria-activedescendant');
      palList.innerHTML = '<li class="ws-pal-empty">没有匹配的入口或天象，按 Esc 返回。</li>';
      return;
    }
    palList.innerHTML = palResults.map(function (item, idx) {
      var cls = 'ws-pal-row' + (idx === palSelIdx ? ' is-sel' : '');
      var tagCls = item.tag === 'LAN' ? 'tag tag-lan' : (item.tag === 'GATE' ? 'tag tag-gate' : (item.tag === 'PUBLIC' ? 'tag tag-pub' : 'tag'));
      return '<li id="ws-pal-result-' + idx + '" role="option" aria-selected="' + (idx === palSelIdx) + '" data-idx="' + idx + '" class="' + cls + '">'
        + '<span class="ws-pal-zone">' + escHtml(item.zone) + '</span>'
        + '<span><span class="ws-pal-title">' + escHtml(item.label) + '</span>'
        + '<span class="ws-pal-sub">' + escHtml(item.sub) + '</span></span>'
        + '<span class="' + tagCls + '">' + escHtml(item.tag) + '</span>'
        + '</li>';
    }).join('');
    palInput.setAttribute('aria-activedescendant', 'ws-pal-result-' + palSelIdx);
    var selected = palList.querySelector('.is-sel');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  function execPalItem(item) {
    if (!item) return;
    if (item.kind === 'sky') {
      applySky(item.sky, true);
      closePal();
      return;
    }
    if (item.kind === 'subs') {
      closePal();
      if (subsBox) {
        toggleSubs(true);
        subsBox.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      }
      return;
    }
    if (item.href) {
      window.open(item.href, '_blank', 'noopener');
      closePal();
    }
  }

  function openPal() {
    if (!pal || !palInput) return;
    palReturnFocus = document.activeElement;
    document.querySelector('main').inert = true;
    if (snav) snav.inert = true;
    document.body.classList.add('pal-open');
    pal.classList.add('is-open');
    pal.setAttribute('aria-hidden', 'false');
    palInput.value = '';
    palSelIdx = 0;
    renderPal('');
    palInput.focus({ preventScroll: true });
  }

  function closePal() {
    if (!pal) return;
    pal.classList.remove('is-open');
    pal.setAttribute('aria-hidden', 'true');
    document.querySelector('main').inert = false;
    if (snav) snav.inert = false;
    document.body.classList.remove('pal-open');
    if (palReturnFocus && palReturnFocus.isConnected) palReturnFocus.focus({ preventScroll: true });
  }

  if (snavSearchBtn) snavSearchBtn.addEventListener('click', openPal);
  if (palEsc) palEsc.addEventListener('click', closePal);
  if (pal) {
    pal.addEventListener('click', function (e) {
      if (e.target === pal) closePal();
    });
  }
  if (palList) {
    palList.addEventListener('click', function (e) {
      var row = e.target.closest('.ws-pal-row');
      if (!row) return;
      execPalItem(palResults[Number(row.dataset.idx)]);
    });
  }
  if (palInput) {
    palInput.addEventListener('input', function () {
      palSelIdx = 0;
      renderPal(palInput.value);
    });
    palInput.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (palResults.length) {
          palSelIdx = (palSelIdx + 1) % palResults.length;
          renderPal(palInput.value);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (palResults.length) {
          palSelIdx = (palSelIdx - 1 + palResults.length) % palResults.length;
          renderPal(palInput.value);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        execPalItem(palResults[palSelIdx]);
      }
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.isComposing) return;
    var palOpen = pal && pal.classList.contains('is-open');
    if (palOpen && e.key === 'Tab') {
      e.preventDefault();
      (document.activeElement === palInput ? palEsc : palInput).focus();
      return;
    }
    var editing = document.activeElement.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (palOpen) closePal(); else openPal();
      return;
    }
    if (e.key === '/' && !palOpen && !editing) {
      e.preventDefault();
      openPal();
      return;
    }
    if (e.key === 'Escape') {
      if (palOpen) { closePal(); return; }
      if (qBox && qBox.classList.contains('is-open')) { toggleQuota(false); return; }
      if (subsBox && subsBox.classList.contains('is-open') && typeof toggleSubs === 'function') { toggleSubs(false); return; }
      if (typeof cfBox !== 'undefined' && cfBox && cfBox.classList.contains('is-open') && typeof toggleCfDrawer === 'function') { toggleCfDrawer(false); return; }
      if (snav && snav.classList.contains('is-sky')) { setSkyDrawer(false); return; }
      showZone('all', false);
      return;
    }
    if (palOpen || editing) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      var cur = order.indexOf(currentZone);
      var next = e.key === 'ArrowRight'
        ? (cur < 0 ? 0 : (cur + 1) % order.length)
        : (cur < 0 ? order.length - 1 : (cur - 1 + order.length) % order.length);
      e.preventDefault();
      showZone(order[next], false);
    }
  });


  /* ---- Astronomical Plate + Precision Vector Astrometric Orrery ---- */
  var stageEl = document.getElementById('horbit');
  var ptCanvas = document.getElementById('pt-canvas');
  var ptCtx = ptCanvas && ptCanvas.getContext('2d');
  var galaxyWrap = document.getElementById('galaxy-wrap');

  var ORBIT_SPECS = [
    { id: 'core',  a: 0.62, b: 0.42, tilt:  0.24, phase:  0.48, speed:  0.082, arc: 0.72, color: [226, 184, 114] },
    { id: 'file',  a: 0.72, b: 0.50, tilt:  0.14, phase:  2.38, speed: -0.062, arc: 0.64, color: [148, 186, 224] },
    { id: 'note',  a: 0.80, b: 0.56, tilt: -0.18, phase:  3.38, speed:  0.054, arc: 0.58, color: [224, 152, 124] },
    { id: 'feed',  a: 0.88, b: 0.64, tilt:  0.30, phase: -2.05, speed: -0.046, arc: 0.60, color: [164, 198, 224] },
    { id: 'watch', a: 0.96, b: 0.74, tilt: -0.08, phase: -0.52, speed:  0.040, arc: 0.54, color: [232, 200, 148] },
    { id: 'home',  a: 0.49, b: 0.33, tilt:  0.19, phase: -1.32, speed: -0.095, arc: 0.78, color: [223, 122, 99] }
  ];

  var bgStars = Array.from({ length: 85 }, function (_, i) {
    function s(n) {
      var x = Math.sin(i * 127.1 + n * 311.7) * 43758.5453;
      return x - Math.floor(x);
    }
    return { x: s(1), y: s(2), r: 0.45 + Math.pow(s(3), 3) * 1.05, a: 0.16 + s(4) * 0.44, ph: s(5) * 6.283 };
  });

  // Deterministic micro stardust grains shed along each comet's dust tail
  var cometGrains = ORBIT_SPECS.map(function (_, idx) {
    return Array.from({ length: 18 }, function (__, g) {
      function h(n) {
        var x = Math.sin((idx * 37 + g) * 91.7 + n * 197.3) * 43758.5453;
        return x - Math.floor(x);
      }
      return {
        u0: 0.04 + h(1) * 0.92,
        lat: (h(2) - 0.5) * 2,
        r: 0.45 + Math.pow(h(3), 2.2) * 0.95,
        a: 0.35 + h(4) * 0.65,
        drift: 0.08 + h(5) * 0.12
      };
    });
  });

  var targetPx = 0, targetPy = 0, currPx = 0, currPy = 0;
  if (stageEl) {
    stageEl.addEventListener('pointermove', function (e) {
      var rect = stageEl.getBoundingClientRect();
      targetPx = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
      targetPy = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2;
    });
    stageEl.addEventListener('pointerleave', function () {
      targetPx = 0;
      targetPy = 0;
    });
  }

  var stageW = 800, stageH = 800;
  function resizeOrrery() {
    if (!stageEl || !ptCanvas || !ptCtx) return;
    var rect = stageEl.getBoundingClientRect();
    stageW = Math.max(1, rect.width);
    stageH = Math.max(1, rect.height);
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    ptCanvas.width = Math.round(stageW * dpr);
    ptCanvas.height = Math.round(stageH * dpr);
    ptCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function ellipsePt(cx, cy, rx, ry, tilt, theta) {
    var ct = Math.cos(tilt), st = Math.sin(tilt);
    var lx = Math.cos(theta) * rx, ly = Math.sin(theta) * ry;
    return { x: cx + lx * ct - ly * st, y: cy + lx * st + ly * ct };
  }

  var tStart = performance.now();
  var rafId = 0;
  var currAccent = document.body.classList.contains('mode-lan') ? [140, 178, 217] : [226, 184, 114];
  var zoneLockAt = performance.now() - 250;
  var modeSweepAt = -9999;
  var zonePanTargetX = 0, zonePanTargetY = 0;
  var zonePanX = 0, zonePanY = 0;

  onZoneTransition = function (id, isAll) {
    zoneLockAt = performance.now();
    if (isAll) {
      zonePanTargetX = 0;
      zonePanTargetY = 0;
      modeSweepAt = performance.now();
    } else {
      var spec = ORBIT_SPECS.find(function (s) { return s.id === id; });
      if (spec) {
        var t = (performance.now() - tStart) * 0.001;
        var th = spec.phase + t * spec.speed;
        zonePanTargetX = Math.cos(th) * 14;
        zonePanTargetY = Math.sin(th) * 10;
      }
    }
    requestSkyFrame();
  };

  onNetTransition = function () {
    modeSweepAt = performance.now();
    requestSkyFrame();
  };

  function easeOutCubic(u) {
    var c = Math.max(0, Math.min(1, u));
    return 1 - Math.pow(1 - c, 3);
  }

  function drawOrrery(now) {
    if (!ptCtx || !stageEl) return;
    var elapsed = now - tStart;
    var t = reduceMotion ? 0 : elapsed * 0.001;
    var arrive = reduceMotion ? 1 : easeOutCubic(elapsed / 920);
    var lockP = reduceMotion ? 1 : easeOutCubic((now - zoneLockAt) / 480);
    var pulseP = reduceMotion ? 1 : Math.max(0, Math.min(1, (now - zoneLockAt) / 680));
    var sweepP = reduceMotion ? 1 : Math.max(0, Math.min(1, (now - modeSweepAt) / 720));

    currPx += (targetPx - currPx) * 0.05;
    currPy += (targetPy - currPy) * 0.05;
    zonePanX += (zonePanTargetX - zonePanX) * 0.065;
    zonePanY += (zonePanTargetY - zonePanY) * 0.065;

    if (galaxyWrap && !reduceMotion) {
      var gx = -currPx * 10 - zonePanX * 0.65;
      var gy = -currPy * 8 - zonePanY * 0.65;
      var gScale = 1 + (1 - pulseP) * 0.012;
      galaxyWrap.style.transform = 'translate3d(' + gx.toFixed(2) + 'px,' + gy.toFixed(2) + 'px,0) scale(' + gScale.toFixed(4) + ')';
    }

    var ctx = ptCtx;
    ctx.clearRect(0, 0, stageW, stageH);

    var cx = stageW * 0.5 + currPx * 5 - zonePanX * 0.25;
    var cy = stageH * 0.5 + currPy * 4 - zonePanY * 0.25;
    var R = Math.min(stageW, stageH) * 0.43 * (0.88 + 0.12 * arrive);

    var isLan = document.body.classList.contains('mode-lan');
    var targetAccent = isLan ? [140, 178, 217] : [226, 184, 114];
    var lerpK = reduceMotion ? 1 : 0.09;
    currAccent[0] += (targetAccent[0] - currAccent[0]) * lerpK;
    currAccent[1] += (targetAccent[1] - currAccent[1]) * lerpK;
    currAccent[2] += (targetAccent[2] - currAccent[2]) * lerpK;
    var accent = [Math.round(currAccent[0]), Math.round(currAccent[1]), Math.round(currAccent[2])];
    var rgba = function (c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; };

    ctx.save();
    ctx.globalAlpha = arrive;

    // 1) Sparse outer-perimeter pinpoint stars (keep center pure for galaxy plate)
    for (var i = 0; i < bgStars.length; i++) {
      var st = bgStars[i];
      var sx = st.x * stageW, sy = st.y * stageH;
      if (Math.hypot(sx - cx, sy - cy) < R * 0.68) continue;
      var tw = 0.78 + 0.22 * Math.sin(t * 0.9 + st.ph);
      ctx.fillStyle = 'rgba(242,236,226,' + (st.a * tw).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(sx, sy, st.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2) Precision Outer Astrometric Degree Ring
    ctx.save();
    ctx.strokeStyle = 'rgba(242,236,226,0.11)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();

    ctx.setLineDash([2, 6]);
    ctx.strokeStyle = 'rgba(242,236,226,0.06)';
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.055, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    for (var deg = 0; deg < 360; deg += 5) {
      var rad = (deg * Math.PI) / 180;
      var major = deg % 30 === 0;
      var cardinal = deg % 90 === 0;
      var r0 = R;
      var r1 = R + (cardinal ? 12 : (major ? 6 : 3));
      ctx.strokeStyle = cardinal ? rgba(accent, 0.62) : (major ? 'rgba(242,236,226,0.22)' : 'rgba(242,236,226,0.08)');
      ctx.lineWidth = cardinal ? 1.1 : 0.7;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(rad) * r0, cy + Math.sin(rad) * r0);
      ctx.lineTo(cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1);
      ctx.stroke();

      if (deg % 60 === 0) {
        ctx.fillStyle = cardinal ? 'rgba(242,236,226,0.40)' : 'rgba(242,236,226,0.22)';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        var degStr = (deg < 100 ? (deg < 10 ? '00' : '0') : '') + deg + '°';
        ctx.fillText(degStr, cx + Math.cos(rad) * (R + 24), cy + Math.sin(rad) * (R + 24));
      }
    }
    ctx.restore();

    // Expanding optical radar sweep ring on 公网↔局域网 or 全部舱 transition
    if (sweepP > 0 && sweepP < 1) {
      var sr = R * (0.12 + 1.08 * easeOutCubic(sweepP));
      var sa = (1 - sweepP) * (1 - sweepP) * 0.45;
      ctx.save();
      ctx.strokeStyle = rgba(accent, sa);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx, cy, sr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3) 6 Tilted Eccentric Orbits + Astronomical Comets (Curved Dust Plume + Straight Ion Tail + Stardust + Coma)
    ORBIT_SPECS.forEach(function (spec, idx) {
      var isAct = currentZone === spec.id;
      var isHov = hoveredZoneIdx === idx;
      var rx = R * spec.a;
      var ry = R * spec.b;
      var theta = spec.phase + t * spec.speed;
      var nodeCol = isAct ? accent : spec.color;
      var dir = spec.speed >= 0 ? -1 : 1;

      // Hairline elliptical orbit track
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(spec.tilt);
      ctx.strokeStyle = isAct ? rgba(accent, 0.28) : (isHov ? 'rgba(242,236,226,0.20)' : 'rgba(242,236,226,0.068)');
      ctx.lineWidth = isAct ? 0.95 : 0.65;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      var pt = ellipsePt(cx, cy, rx, ry, spec.tilt, theta);
      var rdx = pt.x - cx, rdy = pt.y - cy;
      var rDist = Math.hypot(rdx, rdy) || 1;
      var radUx = rdx / rDist, radUy = rdy / rDist;

      // Sample curved dust-tail spine along trailing orbital arc with gentle outward radiation-pressure flare
      var segs = 28;
      var tailArc = spec.arc * (isAct ? 1.24 : (isHov ? 1.08 : 0.92));
      var outBend = isAct ? 14 : (isHov ? 10 : 7);
      var spine = [];
      for (var s = 0; s <= segs; s++) {
        var u = s / segs;
        var p = ellipsePt(cx, cy, rx, ry, spec.tilt, theta + dir * tailArc * u);
        var bend = u * u * outBend;
        spine.push({
          x: p.x + radUx * bend,
          y: p.y + radUy * bend,
          u: u
        });
      }

      // Compute perpendicular normals along spine for true tapered comet plume geometry
      var norms = [];
      for (var ni = 0; ni <= segs; ni++) {
        var prev = spine[Math.max(0, ni - 1)];
        var next = spine[Math.min(segs, ni + 1)];
        var tx = next.x - prev.x, ty = next.y - prev.y;
        var tl = Math.hypot(tx, ty) || 1;
        norms.push({ x: -ty / tl, y: tx / tl, tx: tx / tl, ty: ty / tl });
      }

      function fillCometRibbon(maxIdx, wHead, wFlare, colHead, colMid, colTail) {
        var left = [], right = [];
        for (var j = 0; j <= maxIdx; j++) {
          var f = j / maxIdx;
          var hw = (wHead + wFlare * Math.pow(f, 0.78)) * (1 - 0.12 * f * f);
          left.push({ x: spine[j].x + norms[j].x * hw, y: spine[j].y + norms[j].y * hw });
          right.push({ x: spine[j].x - norms[j].x * hw, y: spine[j].y - norms[j].y * hw });
        }
        var endPt = spine[maxIdx];
        var grad = ctx.createLinearGradient(pt.x, pt.y, endPt.x, endPt.y);
        grad.addColorStop(0, colHead);
        grad.addColorStop(0.28, colMid);
        grad.addColorStop(1, colTail);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(left[0].x, left[0].y);
        for (var j1 = 1; j1 <= maxIdx; j1++) ctx.lineTo(left[j1].x, left[j1].y);
        for (var j2 = maxIdx; j2 >= 0; j2--) ctx.lineTo(right[j2].x, right[j2].y);
        ctx.closePath();
        ctx.fill();
      }

      // A) Additive Curved Dust Tail (outer diffused dust veil + inner bright comet spine)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      var outerW0 = isAct ? 2.6 : (isHov ? 2.1 : 1.5);
      var outerFlare = isAct ? 10.5 : (isHov ? 7.8 : 5.2);
      fillCometRibbon(
        segs,
        outerW0,
        outerFlare,
        rgba(nodeCol, isAct ? 0.34 : (isHov ? 0.24 : 0.14)),
        rgba(nodeCol, isAct ? 0.14 : (isHov ? 0.09 : 0.05)),
        rgba(nodeCol, 0)
      );

      var innerIdx = Math.round(segs * 0.74);
      fillCometRibbon(
        innerIdx,
        isAct ? 1.5 : 1.0,
        isAct ? 2.6 : 1.5,
        'rgba(255,250,238,' + (isAct ? '0.68' : (isHov ? '0.46' : '0.28')) + ')',
        rgba(nodeCol, isAct ? 0.28 : (isHov ? 0.18 : 0.10)),
        rgba(nodeCol, 0)
      );

      // B) Straight Anti-Galactic Ion Tail (pushed radially away from galactic core)
      if (rDist > 36) {
        var ionLen = isAct ? 52 : (isHov ? 36 : 24);
        var ionCol = isLan ? [156, 206, 255] : [172, 212, 248];
        var ix = pt.x + radUx * ionLen;
        var iy = pt.y + radUy * ionLen;
        var pnx = -radUy, pny = radUx;
        var iW0 = isAct ? 1.3 : 0.8;
        var iW1 = isAct ? 3.8 : 2.1;

        var ionGrad = ctx.createLinearGradient(pt.x, pt.y, ix, iy);
        ionGrad.addColorStop(0, rgba(ionCol, isAct ? 0.30 : (isHov ? 0.18 : 0.10)));
        ionGrad.addColorStop(0.42, rgba(ionCol, isAct ? 0.11 : 0.04));
        ionGrad.addColorStop(1, rgba(ionCol, 0));
        ctx.fillStyle = ionGrad;
        ctx.beginPath();
        ctx.moveTo(pt.x + pnx * iW0, pt.y + pny * iW0);
        ctx.lineTo(ix + pnx * iW1, iy + pny * iW1);
        ctx.lineTo(ix - pnx * iW1, iy - pny * iW1);
        ctx.lineTo(pt.x - pnx * iW0, pt.y - pny * iW0);
        ctx.closePath();
        ctx.fill();

        // Razor-thin central ion filament
        var filGrad = ctx.createLinearGradient(pt.x, pt.y, ix, iy);
        filGrad.addColorStop(0, rgba(ionCol, isAct ? 0.56 : (isHov ? 0.32 : 0.18)));
        filGrad.addColorStop(0.55, rgba(ionCol, isAct ? 0.14 : 0.05));
        filGrad.addColorStop(1, rgba(ionCol, 0));
        ctx.strokeStyle = filGrad;
        ctx.lineWidth = isAct ? 0.9 : 0.6;
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.lineTo(ix, iy);
        ctx.stroke();
      }

      // C) Drifting Micro Stardust Grains trailing inside the dust plume
      var grains = cometGrains[idx];
      var gCount = isAct ? grains.length : (isHov ? 12 : 8);
      for (var gi = 0; gi < gCount; gi++) {
        var gr = grains[gi];
        var gu = (gr.u0 + t * gr.drift) % 1;
        var gf = gu * segs;
        var g0 = Math.min(segs - 1, Math.floor(gf));
        var gFrac = gf - g0;
        var spX = spine[g0].x + (spine[g0 + 1].x - spine[g0].x) * gFrac;
        var spY = spine[g0].y + (spine[g0 + 1].y - spine[g0].y) * gFrac;
        var spread = (outerW0 + outerFlare * Math.pow(gu, 0.78)) * 0.85;
        var gx = spX + norms[g0].x * gr.lat * spread;
        var gy = spY + norms[g0].y * gr.lat * spread;
        var gFade = Math.sin(Math.min(1, gu * 6) * Math.PI * 0.5) * Math.pow(1 - gu, 1.35);
        var gAlpha = gr.a * gFade * (isAct ? 0.82 : (isHov ? 0.55 : 0.36));
        if (gAlpha > 0.02) {
          ctx.fillStyle = gi % 3 === 0 ? ('rgba(255,250,240,' + gAlpha.toFixed(3) + ')') : rgba(nodeCol, gAlpha);
          ctx.beginPath();
          ctx.arc(gx, gy, gr.r * (isAct ? 1.05 : 0.82), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // D) Asymmetric Luminous Coma (brighter leading bow shock, softly trailing haze)
      var backTx = norms[0].tx, backTy = norms[0].ty;
      var comaR = isAct ? 15 : (isHov ? 11 : 8.5);
      var coma = ctx.createRadialGradient(
        pt.x - backTx * 0.8, pt.y - backTy * 0.8, 0.4,
        pt.x + backTx * 2.4, pt.y + backTy * 2.4, comaR
      );
      coma.addColorStop(0, 'rgba(255,252,245,' + (isAct ? '0.96' : (isHov ? '0.78' : '0.62')) + ')');
      coma.addColorStop(0.24, rgba(nodeCol, isAct ? 0.54 : (isHov ? 0.38 : 0.26)));
      coma.addColorStop(0.62, rgba(nodeCol, isAct ? 0.14 : 0.06));
      coma.addColorStop(1, rgba(nodeCol, 0));
      ctx.fillStyle = coma;
      ctx.beginPath();
      ctx.arc(pt.x + backTx * 2.2, pt.y + backTy * 2.2, comaR, 0, Math.PI * 2);
      ctx.fill();

      // Subtle 4-point optical diffraction micro-spikes on active/hovered comet nucleus
      if (isAct || isHov) {
        var spLen = isAct ? 13 : 8;
        var spA = isAct ? 0.62 : 0.32;
        for (var sp = 0; sp < 2; sp++) {
          var sa0 = sp * Math.PI * 0.5 + 0.38;
          var sx0 = pt.x - Math.cos(sa0) * spLen, sy0 = pt.y - Math.sin(sa0) * spLen;
          var sx1 = pt.x + Math.cos(sa0) * spLen, sy1 = pt.y + Math.sin(sa0) * spLen;
          var sGrad = ctx.createLinearGradient(sx0, sy0, sx1, sy1);
          sGrad.addColorStop(0, 'rgba(255,250,240,0)');
          sGrad.addColorStop(0.5, 'rgba(255,252,244,' + spA + ')');
          sGrad.addColorStop(1, 'rgba(255,250,240,0)');
          ctx.strokeStyle = sGrad;
          ctx.lineWidth = isAct ? 0.9 : 0.65;
          ctx.beginPath();
          ctx.moveTo(sx0, sy0);
          ctx.lineTo(sx1, sy1);
          ctx.stroke();
        }
      }

      // Crisp icy-white pinpoint nucleus
      ctx.fillStyle = '#fffef9';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isAct ? 2.6 : (isHov ? 2.2 : 1.75), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Active target telemetry reticle & bearing vector
      if (isAct) {
        ctx.save();
        var bx = cx + (pt.x - cx) * lockP;
        var by = cy + (pt.y - cy) * lockP;
        ctx.setLineDash([2, 4]);
        ctx.strokeStyle = rgba(accent, 0.22 * lockP);
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.setLineDash([]);

        if (pulseP < 1) {
          var bearAng = Math.atan2(pt.y - cy, pt.x - cx);
          var flashAlpha = (1 - pulseP) * 0.62;
          ctx.strokeStyle = rgba(accent, flashAlpha);
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.arc(cx, cy, R, bearAng - 0.18 * (1 - pulseP * 0.5), bearAng + 0.18 * (1 - pulseP * 0.5));
          ctx.stroke();

          var pr = 9 + easeOutCubic(pulseP) * 34;
          ctx.strokeStyle = rgba(accent, (1 - pulseP) * (1 - pulseP) * 0.65);
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pr, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Minimal corner brackets around active comet (cleaner than closed circle over coma)
        var retRot = (1 - lockP) * 0.55;
        var retR = 14 + (1 - lockP) * 4;
        ctx.strokeStyle = rgba(accent, 0.64);
        ctx.lineWidth = 0.85;
        for (var k = 0; k < 4; k++) {
          var ka = k * Math.PI * 0.5 + retRot;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, retR, ka - 0.22, ka + 0.22);
          ctx.stroke();
        }
        ctx.restore();
      }

      var tag = orbitTags[idx];
      if (tag) {
        var offX = radUx * 48;
        var offY = radUy * 26;
        tag.style.left = Math.max(54, Math.min(stageW - 54, pt.x + offX)).toFixed(1) + 'px';
        tag.style.top = Math.max(42, Math.min(stageH - 36, pt.y + offY)).toFixed(1) + 'px';
        tag.style.opacity = Math.max(0, Math.min(1, (arrive - 0.25) / 0.75)).toFixed(2);
      }
    });

    ctx.restore();
  }

  function loop(now) {
    rafId = 0;
    if (document.hidden) return;
    drawOrrery(now);
    if (!reduceMotion) rafId = requestAnimationFrame(loop);
  }

  requestSkyFrame = function () {
    if (!document.hidden && !rafId) {
      rafId = requestAnimationFrame(loop);
    }
  };

  window.addEventListener('resize', function () {
    resizeOrrery();
    requestSkyFrame();
  });

  document.addEventListener('visibilitychange', function () {
    document.body.classList.toggle('is-hidden', document.hidden);
    syncMet();
    if (!document.hidden) requestSkyFrame();
    else if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  });

  resizeOrrery();
  requestSkyFrame();

  /* ---- 公网 / 局域网双模式切换 ---- */
  (function initNetSwitch() {
    var STORAGE_KEY = 'sf-ws-net-map';
    var dualItems = [].slice.call(document.querySelectorAll('.item-dual[data-app]'));
    if (!dualItems.length) return;

    var netMap = {};
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) netMap = parsed;
    } catch (_) { netMap = {}; }

    function saveMap() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(netMap)); } catch (_) {}
    }

    function syncPalEntry(el, href, sub, tag) {
      for (var i = 0; i < palEntries.length; i++) {
        if (palEntries[i].el === el) {
          palEntries[i].href = href;
          palEntries[i].sub = sub;
          palEntries[i].tag = tag;
          break;
        }
      }
    }

    var netAllWrap = document.querySelector('.ws-net-all');
    var netThumb = null;
    if (netAllWrap) {
      netThumb = document.createElement('span');
      netThumb.className = 'net-all-thumb';
      netThumb.setAttribute('aria-hidden', 'true');
      netAllWrap.insertBefore(netThumb, netAllWrap.firstChild);
    }

    function syncNetThumb(instant) {
      if (!netThumb || !netAllWrap) return;
      var onBtn = netAllWrap.querySelector('.net-all-btn.is-on');
      if (!onBtn) return;
      if (instant) netThumb.style.transition = 'none';
      netThumb.style.width = onBtn.offsetWidth + 'px';
      netThumb.style.transform = 'translate3d(' + onBtn.offsetLeft + 'px, 0, 0)';
      if (instant) {
        void netThumb.offsetWidth;
        netThumb.style.transition = '';
      }
    }

    function flashDualItems(items) {
      if (reduceMotion) return;
      items.forEach(function (el, idx) {
        el.classList.remove('is-net-flash');
        void el.offsetWidth;
        el.style.animationDelay = '';
        setTimeout(function () {
          el.classList.add('is-net-flash');
        }, Math.min(idx * 24, 180));
      });
    }

    function syncAllButtons(animate) {
      var allBtns = [].slice.call(document.querySelectorAll('.net-all-btn[data-net-all]'));
      if (!allBtns.length) return;
      var pubCount = 0;
      var lanCount = 0;
      dualItems.forEach(function (el) {
        if (el.getAttribute('data-mode') === 'lan') lanCount++;
        else pubCount++;
      });
      var allLan = pubCount === 0 && lanCount > 0;
      document.body.classList.toggle('mode-lan', allLan);
      allBtns.forEach(function (btn) {
        var m = btn.getAttribute('data-net-all');
        btn.classList.toggle('is-on', (m === 'pub' && !allLan) || (m === 'lan' && allLan));
      });
      syncNetThumb(!animate);
      if (animate) onNetTransition();
      requestSkyFrame();
    }

    function applyNetMode(el, mode, persist) {
      var isLan = mode === 'lan';
      var anchor = el.querySelector('a.item-main');
      var subEl = el.querySelector('.it-sub');
      var tagEl = el.querySelector('.tag');
      var pubHref = el.getAttribute('data-pub-href') || '';
      var lanHref = el.getAttribute('data-lan-href') || '';
      var pubSub = el.getAttribute('data-pub-sub') || '';
      var lanSub = el.getAttribute('data-lan-sub') || '';
      var pubTag = el.getAttribute('data-pub-tag') || 'PUBLIC';

      var nextHref = isLan && lanHref ? lanHref : pubHref;
      var nextSub = isLan && lanSub ? lanSub : pubSub;
      var nextTag = isLan ? 'LAN' : pubTag;

      if (anchor && nextHref) anchor.setAttribute('href', nextHref);
      if (subEl) subEl.textContent = nextSub;
      if (tagEl) {
        tagEl.textContent = nextTag;
        tagEl.className = 'tag ' + (isLan ? 'tag-lan' : (pubTag === 'GATE' ? 'tag-gate' : ((pubTag === 'MAIN' || pubTag === 'IDE') ? 'tag-core' : (pubTag === 'PUBLIC' ? 'tag-pub' : ''))));
      }
      el.setAttribute('data-mode', isLan ? 'lan' : 'pub');

      var btns = el.querySelectorAll('.net-btn[data-net]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('is-on', btns[i].getAttribute('data-net') === (isLan ? 'lan' : 'pub'));
      }

      syncPalEntry(el, nextHref, nextSub, nextTag);
      if (persist) {
        var app = el.getAttribute('data-app');
        if (app) {
          netMap[app] = isLan ? 'lan' : 'pub';
          saveMap();
        }
      }
    }

    dualItems.forEach(function (el) {
      var app = el.getAttribute('data-app');
      var saved = app && netMap[app] === 'lan' ? 'lan' : 'pub';
      applyNetMode(el, saved, false);

      el.addEventListener('click', function (e) {
        var btn = e.target.closest('.net-btn[data-net]');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        applyNetMode(el, btn.getAttribute('data-net'), true);
        syncAllButtons();
      });
    });

    [].slice.call(document.querySelectorAll('.net-all-btn[data-net-all]')).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var mode = btn.getAttribute('data-net-all');
        dualItems.forEach(function (el) {
          applyNetMode(el, mode, true);
        });
        syncAllButtons(true);
        flashDualItems(dualItems);
      });
    });

    window.addEventListener('resize', function () { syncNetThumb(true); });
    syncAllButtons(false);
  })();

})();