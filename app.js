/* Pickle · Muse Invite Survival Board — production client logic (Phase 1 static)
   Vanilla JS, no innerHTML (all text via textContent), no external requests
   except codes.json. Votes / local registration stay in localStorage (pih.* keys). */
(function () {
  'use strict';

  var DATA_URL = 'codes.json';
  var ISSUE_BASE = 'https://github.com/kimhyojin0701-lang/pickle-invite-board/issues/new';
  // 운영자 코드(accepting:true로 열림 확인된 동안 항상 목록 최상단 고정 순서)
  var OPERATOR_PIN_ORDER = ['7Q4BQQQXBNNR', 'LZJX5GPXS5BH', 'C24NG96ZWFWH'];
  var STORE = {
    votes: 'pih.votes.v1',
    userCodes: 'pih.usercodes.v1',
    regLog: 'pih.reglog.v1',
    delLock: 'pih.dellock.v1'
  };
  var VOTE_TTL = 24 * 60 * 60 * 1000;
  var REG_COOLDOWN = 15 * 1000;
  var REG_WINDOW = 30 * 60 * 1000;
  var REG_MAX_WINDOW = 3;
  var REG_MAX_TOTAL = 10;
  var REPORT_HIDE_AT = 2;
  var DEL_LOCK_AFTER = 3;
  var DEL_LOCK_MS = 5 * 60 * 1000;
  var CODE_RE = /^[A-Z0-9-]{6,24}$/;

  var state = {
    base: [],
    generatedAt: null,
    filter: 'all',
    loaded: false,
    pendingDeleteId: null
  };

  var toastTimer = null;

  function $(sel, root) {
    return (root || document).querySelector(sel);
  }

  function $all(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function storeGet(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function storeSet(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function storeRemove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    var children = Array.prototype.slice.call(arguments, 2);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else node.setAttribute(k, v === true ? '' : String(v));
      });
    }
    children.forEach(function addChild(c) {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) {
        c.forEach(addChild);
        return;
      }
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    });
    return node;
  }

  function formatKst(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(d);
    var map = {};
    parts.forEach(function (p) { map[p.type] = p.value; });
    return map.year + '-' + map.month + '-' + map.day + ' ' + map.hour + ':' + map.minute;
  }

  function safeHttps(url) {
    try {
      var u = new URL(String(url));
      return u.protocol === 'https:' ? u.href : null;
    } catch (e) {
      return null;
    }
  }

  function randomHex(bytes) {
    var arr = new Uint8Array(bytes);
    window.crypto.getRandomValues(arr);
    return Array.prototype.map.call(arr, function (b) {
      return b.toString(16).padStart(2, '0');
    }).join('');
  }

  function sha256Hex(text) {
    var data = new TextEncoder().encode(text);
    return window.crypto.subtle.digest('SHA-256', data).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) {
        return b.toString(16).padStart(2, '0');
      }).join('');
    });
  }

  /* ── State helpers ───────────────────────────────────────── */

  function getVotes() {
    var v = storeGet(STORE.votes, {});
    return v && typeof v === 'object' ? v : {};
  }

  function activeVote(id) {
    var v = getVotes()[id];
    if (!v || typeof v.at !== 'number' || typeof v.type !== 'string') return null;
    if (Date.now() - v.at >= VOTE_TTL) return null;
    return v;
  }

  function getUserCodes() {
    var list = storeGet(STORE.userCodes, []);
    return Array.isArray(list) ? list : [];
  }

  function allItems() {
    var base = state.base.map(function (b) {
      return Object.assign({}, b);
    });
    var baseCodes = {};
    base.forEach(function (b) { baseCodes[String(b.code).toUpperCase()] = true; });
    var local = getUserCodes()
      .filter(function (u) { return !baseCodes[String(u.code).toUpperCase()]; })
      .map(function (u) {
        return Object.assign({}, u, { via_local: true });
      });
    return local.concat(base);
  }

  function findItem(id) {
    var items = allItems();
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === id) return items[i];
    }
    return null;
  }

  function effectiveSuccess(item) {
    var base = Number(item.success_votes) || 0;
    var vote = activeVote(item.id);
    return base + (vote && vote.type === 'success' ? 1 : 0);
  }

  function effectiveReports(item) {
    var base = Number(item.closed_reports) || 0;
    var vote = activeVote(item.id);
    return base + (vote && vote.type === 'closed' ? 1 : 0);
  }

  /* Status derivation
     - operator codes are shown ONLY when accepting === true (fairness rule)
     - any code with >= 2 active closed reports is auto-hidden
     - accepting true → open, false → closed, null/undefined → pending */
  function deriveStatus(item) {
    if (item.owner_type === 'operator' && item.accepting !== true) return 'hidden-op';
    if (effectiveReports(item) >= REPORT_HIDE_AT) return 'hidden';
    if (item.accepting === true) return 'open';
    if (item.accepting === false) return 'closed';
    return 'pending';
  }

  var STATUS_RANK = { open: 0, pending: 1, closed: 2 };

  /* 운영자 코드가 accepting:true로 열림이면 목록 최상단 고정(고정 순서). 아니면 -1. */
  function pinRank(item) {
    if (item.owner_type !== 'operator' || item.accepting !== true) return -1;
    var idx = OPERATOR_PIN_ORDER.indexOf(String(item.code).toUpperCase());
    return idx >= 0 ? idx : OPERATOR_PIN_ORDER.length;
  }

  function visibleItems() {
    var items = allItems().filter(function (it) {
      var st = deriveStatus(it);
      return st === 'open' || st === 'pending' || st === 'closed';
    });
    items.sort(function (a, b) {
      var pa = pinRank(a);
      var pb = pinRank(b);
      if ((pa >= 0) !== (pb >= 0)) return pa >= 0 ? -1 : 1;
      if (pa >= 0 && pb >= 0 && pa !== pb) return pa - pb;
      var ra = STATUS_RANK[deriveStatus(a)];
      var rb = STATUS_RANK[deriveStatus(b)];
      if (ra !== rb) return ra - rb;
      var ta = a.checked_at ? Date.parse(a.checked_at) : 0;
      var tb = b.checked_at ? Date.parse(b.checked_at) : 0;
      if (ta !== tb) return tb - ta;
      var ca = a.created_at ? Date.parse(a.created_at) : 0;
      var cb = b.created_at ? Date.parse(b.created_at) : 0;
      if (ca !== cb) return ca - cb;
      return String(a.code).localeCompare(String(b.code));
    });
    return items;
  }

  function filteredItems(visible) {
    var f = state.filter;
    if (f === 'open') {
      return visible.filter(function (it) { return deriveStatus(it) === 'open'; });
    }
    if (f === 'pickle' || f === 'muse') {
      return visible.filter(function (it) { return it.service === f; });
    }
    return visible;
  }

  /* ── Rendering ───────────────────────────────────────────── */

  function buildCard(item) {
    var status = deriveStatus(item);
    var statusMeta = {
      open: { cls: 'badge-open', text: '열림 (accepting 확인)' },
      closed: { cls: 'badge-closed', text: '마감' },
      pending: { cls: 'badge-pending', text: '확인 대기' }
    }[status];
    var serviceText = item.service === 'muse' ? '뮤즈' : '피클';

    var badges = el('div', { class: 'badges' },
      el('span', { class: 'badge ' + statusMeta.cls, text: statusMeta.text }),
      el('span', { class: 'badge badge-service', text: serviceText })
    );
    if (item.owner_type === 'operator') {
      badges.append(el('span', { class: 'badge badge-op', text: '운영자' }));
    }

    var top = el('div', { class: 'card-top' }, badges);

    var codeRow = el('div', { class: 'code-row' },
      el('span', { class: 'code-text', text: item.code }),
      item.label ? el('span', { class: 'code-label', text: item.label }) : null
    );

    var meta = el('div', { class: 'card-meta' });
    if (item.checked_at) meta.append(el('span', { text: formatKst(item.checked_at) + ' 확인' }));
    else meta.append(el('span', { text: '아직 상태 확인 전' }));
    if (item.owner_type === 'operator') {
      meta.append(el('span', { text: '대가성 고지 · 운영자 초대 보상 가능' }));
    }
    if (item.via_local) {
      meta.append(el('span', { text: '이 브라우저에만 저장 · 공용 등록은 GitHub 이슈 제안' }));
    }
    if (item.seats_note) {
      meta.append(el('span', { class: 'seats-note', text: '작성자 입력: ' + item.seats_note + '석 · 미검증' }));
    }

    var actions = el('div', { class: 'card-actions' },
      el('button', {
        class: 'btn btn-primary btn-small',
        type: 'button',
        'data-action': 'copy-code',
        'data-id': item.id,
        'aria-label': item.code + ' 코드 복사'
      }, '코드 복사')
    );
    var safeUrl = safeHttps(item.invite_url);
    if (safeUrl) {
      actions.append(el('a', {
        class: 'btn btn-outline btn-small',
        href: safeUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': item.code + ' 초대 링크 새 창에서 열기'
      }, '초대 열기 ↗'));
      actions.append(el('button', {
        class: 'btn btn-ghost btn-small',
        type: 'button',
        'data-action': 'copy-link',
        'data-id': item.id,
        'aria-label': item.code + ' 초대 링크 주소 복사'
      }, '링크 복사'));
    }
    if (item.via_local) {
      actions.append(el('button', {
        class: 'btn btn-ghost btn-small',
        type: 'button',
        'data-action': 'ask-delete',
        'data-id': item.id,
        'aria-label': item.code + ' 내 코드 삭제'
      }, '내 코드 삭제'));
    }

    var vote = activeVote(item.id);
    var voted = Boolean(vote);
    var success = effectiveSuccess(item);
    var reports = effectiveReports(item);
    var voteStatusText;
    if (voted) {
      voteStatusText = vote.type === 'success'
        ? '오늘 가입 성공 투표를 남겼어요. 같은 코드는 24시간 뒤 다시 투표할 수 있어요.'
        : '마감 신고를 남겼어요. ' + reports + '/' + REPORT_HIDE_AT + ' · 2회가 되면 자동으로 숨겨져요.';
    } else {
      voteStatusText = '이 브라우저 기준 24시간에 1회 투표 · 마감 신고 ' + REPORT_HIDE_AT + '회 자동 숨김';
    }

    var voteRow = el('div', { class: 'vote-row' },
      el('div', { class: 'vote-buttons' },
        el('button', {
          class: 'vote-btn is-success',
          type: 'button',
          'data-action': 'vote-success',
          'data-id': item.id,
          'aria-pressed': vote && vote.type === 'success' ? 'true' : 'false',
          disabled: voted
        }, '가입 성공했어요 · ' + success),
        el('button', {
          class: 'vote-btn is-closed',
          type: 'button',
          'data-action': 'vote-closed',
          'data-id': item.id,
          'aria-pressed': vote && vote.type === 'closed' ? 'true' : 'false',
          disabled: voted
        }, '막혔어요 · 마감 같아요 · ' + reports + '/' + REPORT_HIDE_AT)
      ),
      el('p', { class: 'vote-status', text: voteStatusText })
    );

    var card = el('li', {
      class: 'code-card',
      'data-id': item.id,
      'data-status': status,
      'data-service': item.service === 'muse' ? 'muse' : 'pickle'
    }, top, codeRow, meta, actions, voteRow);
    return card;
  }

  function renderBoard() {
    if (!state.loaded) return;
    var visible = visibleItems();
    var list = $('#code-list');
    list.textContent = '';

    var counts = { all: visible.length, open: 0, pickle: 0, muse: 0 };
    visible.forEach(function (it) {
      if (deriveStatus(it) === 'open') counts.open += 1;
      if (it.service === 'pickle') counts.pickle += 1;
      if (it.service === 'muse') counts.muse += 1;
    });

    $all('.chip').forEach(function (chip) {
      var f = chip.dataset.filter;
      var active = f === state.filter;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      var countEl = $('[data-count="' + f + '"]', chip);
      if (countEl) countEl.textContent = String(counts[f] || 0);
    });

    var shown = filteredItems(visible);
    shown.forEach(function (it) { list.append(buildCard(it)); });

    var empty = $('#empty-state');
    empty.hidden = shown.length !== 0;

    var openTotal = 0;
    var closedTotal = 0;
    var pendingTotal = 0;
    var hiddenByReport = 0;
    var hiddenOperator = 0;
    allItems().forEach(function (it) {
      var st = deriveStatus(it);
      if (st === 'open') openTotal += 1;
      else if (st === 'closed') closedTotal += 1;
      else if (st === 'pending') pendingTotal += 1;
      else if (st === 'hidden') hiddenByReport += 1;
      else if (st === 'hidden-op') hiddenOperator += 1;
    });

    $('#stat-open').textContent = String(openTotal);
    $('#stat-closed').textContent = String(closedTotal);
    $('#stat-pending').textContent = String(pendingTotal);
    $('#last-checked').textContent = formatKst(state.generatedAt) + ' KST 확인';
    $('#board-summary').textContent = '표시 중 ' + visible.length + '개 · 열림 ' + openTotal + '개 · 마지막 확인 ' + formatKst(state.generatedAt) + ' KST';

    var hiddenNote = $('#hidden-note');
    var notes = [];
    if (hiddenByReport > 0) notes.push('마감 신고 ' + REPORT_HIDE_AT + '회로 숨긴 코드 ' + hiddenByReport + '개(이 브라우저 기준)');
    if (hiddenOperator > 0) notes.push('운영자 코드 ' + hiddenOperator + '개는 accepting 확인이 열림이 아니라 목록에서 빠졌어요');
    if (notes.length) {
      hiddenNote.textContent = notes.join(' · ');
      hiddenNote.hidden = false;
    } else {
      hiddenNote.textContent = '';
      hiddenNote.hidden = true;
    }
  }

  /* ── Clipboard & toast ───────────────────────────────────── */

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () {
        return true;
      }).catch(function () {
        return legacyCopy(text);
      });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'visually-hidden';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  function showToast(msg, isError) {
    var t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.toggle('is-error', Boolean(isError));
    t.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      t.classList.remove('is-visible');
    }, 2800);
  }

  function copyCode(item) {
    return copyText(item.code).then(function (ok) {
      showToast(ok ? item.code + ' 코드를 복사했어요.' : '복사가 안 됐어요. 코드를 직접 선택해 복사해 주세요.', !ok);
    });
  }

  function copyLink(item) {
    var url = safeHttps(item.invite_url);
    if (!url) {
      showToast('복사할 링크 주소가 없어요.', true);
      return Promise.resolve();
    }
    return copyText(url).then(function (ok) {
      showToast(ok ? '초대 링크를 복사했어요.' : '복사가 안 됐어요.', !ok);
    });
  }

  function buildShareText() {
    var visible = visibleItems();
    var opens = visible.filter(function (it) { return deriveStatus(it) === 'open'; });
    var canonical = $('link[rel="canonical"]');
    var origin = (canonical && canonical.href) ? canonical.href : window.location.href;
    var lines = [
      '지금 열리는 피클·뮤즈 초대 코드만 모아둔 생존 보드예요.',
      formatKst(state.generatedAt) + ' KST 기준 · 열림 ' + opens.length + '개'
    ];
    if (opens.length) {
      lines.push('');
      opens.slice(0, 4).forEach(function (it) {
        lines.push('- ' + it.code + ' (' + (it.service === 'muse' ? '뮤즈' : '피클') + ' · 열림)');
      });
    } else {
      lines.push('지금은 열린 코드가 없어요. 새 코드가 열리면 보드에서 확인하세요.');
    }
    lines.push('');
    lines.push('복사해서 앱에 붙여 넣거나 바로 열어 보세요 → ' + origin);
    lines.push('※ accepting 확인 기준 · 남은 자리 추정 숫자는 표시하지 않아요.');
    return lines.join('\n');
  }

  function doShare() {
    var text = buildShareText();
    return copyText(text).then(function (ok) {
      showToast(ok ? '공유 카드를 복사했어요. 카카오톡·커뮤니티에 붙여 넣어 보세요.' : '공유 카드 복사가 안 됐어요.', !ok);
    });
  }

  /* ── Votes & reports ─────────────────────────────────────── */

  function recordVote(id, type) {
    var votes = getVotes();
    var now = Date.now();
    var prev = votes[id];
    if (prev && typeof prev.at === 'number' && now - prev.at < VOTE_TTL) {
      return { ok: false, reason: 'cooldown' };
    }
    votes[id] = { type: type, at: now };
    storeSet(STORE.votes, votes);
    return { ok: true };
  }

  function handleVote(id, type) {
    var item = findItem(id);
    if (!item) return;
    var res = recordVote(id, type);
    if (!res.ok) {
      showToast('이 코드는 이미 오늘 투표했어요. 24시간 뒤에 다시 할 수 있어요.', true);
      return;
    }
    renderBoard();
    var st = deriveStatus(item);
    if (st === 'hidden') {
      showToast('마감 신고가 ' + REPORT_HIDE_AT + '회 누적되어 목록에서 숨겼어요.', false);
    } else if (type === 'success') {
      showToast('가입 성공 투표를 남겼어요. 감사합니다!', false);
    } else {
      showToast('마감 신고를 남겼어요. (' + effectiveReports(item) + '/' + REPORT_HIDE_AT + ')', false);
    }
    restoreFocus('vote-' + type, id);
  }

  function restoreFocus(action, id) {
    var target = document.querySelector('[data-action="' + action + '"][data-id="' + id + '"]');
    if (target && !target.disabled) {
      target.focus();
      return;
    }
    var activeChip = $('.chip.is-active');
    if (activeChip) activeChip.focus();
  }

  /* ── Register modal ──────────────────────────────────────── */

  function openRegister() {
    var dialog = $('#register-dialog');
    if (!dialog) return;
    var error = $('#reg-error');
    error.hidden = true;
    error.textContent = '';
    updateIssueLink();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    var codeInput = $('#reg-code');
    if (codeInput) codeInput.focus();
  }

  function closeRegister() {
    var dialog = $('#register-dialog');
    if (dialog && dialog.open) dialog.close();
  }

  function showFormError(target, msg) {
    var box = $(target);
    if (!box) return;
    box.textContent = msg;
    box.hidden = false;
  }

  function clearFormError(target) {
    var box = $(target);
    if (!box) return;
    box.textContent = '';
    box.hidden = true;
  }

  function handleRegisterSubmit(event) {
    event.preventDefault();
    var form = event.currentTarget;
    var errorBox = '#reg-error';
    clearFormError(errorBox);

    var fd = new FormData(form);
    var service = fd.get('service') === 'muse' ? 'muse' : 'pickle';
    var code = String(fd.get('code') || '').trim().toUpperCase();
    var urlRaw = String(fd.get('invite_url') || '').trim();
    var nickname = String(fd.get('nickname') || '').trim();
    var seatsRaw = String(fd.get('seats_note') || '').trim();
    var pw = String(fd.get('password') || '');

    if (!CODE_RE.test(code)) {
      showFormError(errorBox, '초대 코드는 영문 대문자·숫자·하이픈 6~24자로 입력해 주세요.');
      $('#reg-code').focus();
      return;
    }

    var duplicate = allItems().some(function (it) { return String(it.code).toUpperCase() === code; });
    if (duplicate) {
      showFormError(errorBox, '이미 등록된 코드예요. 같은 코드는 한 번만 등록할 수 있어요.');
      $('#reg-code').focus();
      return;
    }

    var inviteUrl = null;
    if (urlRaw) {
      inviteUrl = safeHttps(urlRaw);
      if (!inviteUrl) {
        showFormError(errorBox, '초대 링크는 https:// 로 시작하는 주소만 입력할 수 있어요.');
        $('#reg-url').focus();
        return;
      }
    } else if (service === 'pickle') {
      inviteUrl = 'https://pickle.com/i/' + code;
    } else {
      inviteUrl = 'https://muse.ai/';
    }

    var seatsNote = null;
    if (seatsRaw) {
      if (!/^[0-9]+$/.test(seatsRaw) || Number(seatsRaw) < 1 || Number(seatsRaw) > 99) {
        showFormError(errorBox, '남은 자리는 1~99 사이 숫자로 입력하거나 비워 주세요.');
        $('#reg-seats').focus();
        return;
      }
      seatsNote = Number(seatsRaw);
    }

    if (pw.length < 4 || pw.length > 32) {
      showFormError(errorBox, '삭제용 비밀번호는 4자 이상 32자 이하로 정해 주세요.');
      $('#reg-pw').focus();
      return;
    }

    if (!(window.crypto && window.crypto.subtle && window.crypto.subtle.digest)) {
      showFormError(errorBox, '등록은 HTTPS 또는 localhost 주소에서만 할 수 있어요.');
      return;
    }

    var now = Date.now();
    var regLog = storeGet(STORE.regLog, []);
    if (!Array.isArray(regLog)) regLog = [];
    regLog = regLog.filter(function (ts) { return typeof ts === 'number' && now - ts < REG_WINDOW; });
    var last = regLog.length ? Math.max.apply(null, regLog) : 0;
    if (last && now - last < REG_COOLDOWN) {
      var waitSec = Math.ceil((REG_COOLDOWN - (now - last)) / 1000);
      showFormError(errorBox, '도배 방지 쿨타임 중이에요. ' + waitSec + '초 뒤에 다시 시도해 주세요.');
      return;
    }
    if (regLog.length >= REG_MAX_WINDOW) {
      showFormError(errorBox, '30분에 ' + REG_MAX_WINDOW + '개까지 등록할 수 있어요. 잠시 뒤에 다시 시도해 주세요.');
      return;
    }
    var existing = getUserCodes();
    if (existing.length >= REG_MAX_TOTAL) {
      showFormError(errorBox, '이 브라우저에서는 최대 ' + REG_MAX_TOTAL + '개까지 등록할 수 있어요.');
      return;
    }

    var salt = randomHex(16);
    sha256Hex(salt + ':' + pw).then(function (hash) {
      var item = {
        id: 'u-' + randomHex(6),
        code: code,
        service: service,
        owner_type: 'community',
        label: nickname || (service === 'muse' ? '뮤즈 코드 공유' : '커뮤니티 공유'),
        invite_url: inviteUrl,
        accepting: null,
        checked_at: null,
        success_votes: 0,
        closed_reports: 0,
        seats_note: seatsNote,
        created_at: new Date().toISOString(),
        pw_salt: salt,
        pw_hash: hash
      };
      var list = getUserCodes();
      list.push(item);
      storeSet(STORE.userCodes, list);
      regLog.push(Date.now());
      storeSet(STORE.regLog, regLog);

      form.reset();
      updateUrlPlaceholder();
      closeRegister();
      setFilter('all');
      renderBoard();
      showToast('이 브라우저에 초대장을 저장했어요(다른 사람에게는 보이지 않아요). 공용 등록은 ‘GitHub 이슈로 등록 제안’으로 할 수 있어요.', false);
      var card = document.querySelector('.code-card[data-id="' + item.id + '"]');
      if (card && typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'nearest' });
      }
    }).catch(function () {
      showFormError(errorBox, '비밀번호를 처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요.');
    });
  }

  /* ── Delete modal ────────────────────────────────────────── */

  function openDelete(id) {
    var item = findItem(id);
    if (!item || !item.via_local) return;
    state.pendingDeleteId = id;
    var dialog = $('#delete-dialog');
    var label = $('#delete-code-label');
    if (label) label.textContent = item.code;
    clearFormError('#delete-error');
    var form = $('#delete-form');
    if (form) form.reset();
    if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
    var pwInput = $('#delete-pw');
    if (pwInput) pwInput.focus();
  }

  function closeDelete() {
    var dialog = $('#delete-dialog');
    if (dialog && dialog.open) dialog.close();
    state.pendingDeleteId = null;
  }

  function handleDeleteSubmit(event) {
    event.preventDefault();
    var errorBox = '#delete-error';
    clearFormError(errorBox);
    var id = state.pendingDeleteId;
    if (!id) return;
    var item = findItem(id);
    if (!item || !item.via_local) {
      closeDelete();
      return;
    }

    var now = Date.now();
    var lock = storeGet(STORE.delLock, { fails: 0, until: 0 });
    if (!lock || typeof lock !== 'object') lock = { fails: 0, until: 0 };
    if (lock.until && now < lock.until) {
      var remainMin = Math.ceil((lock.until - now) / 60000);
      showFormError(errorBox, '비밀번호를 3회 틀려 잠겼어요. ' + remainMin + '분 뒤에 다시 시도해 주세요.');
      return;
    }
    if (lock.until && now >= lock.until) {
      lock = { fails: 0, until: 0 };
    }

    var pw = String(new FormData(event.currentTarget).get('password') || '');
    if (!(window.crypto && window.crypto.subtle && window.crypto.subtle.digest)) {
      showFormError(errorBox, '삭제는 HTTPS 또는 localhost 주소에서만 할 수 있어요.');
      return;
    }

    sha256Hex(String(item.pw_salt || '') + ':' + pw).then(function (hash) {
      if (hash !== item.pw_hash) {
        lock.fails = (Number(lock.fails) || 0) + 1;
        if (lock.fails >= DEL_LOCK_AFTER) {
          lock.fails = 0;
          lock.until = Date.now() + DEL_LOCK_MS;
          storeSet(STORE.delLock, lock);
          showFormError(errorBox, '비밀번호를 3회 틀려 5분 동안 삭제가 잠겨요.');
        } else {
          storeSet(STORE.delLock, lock);
          showFormError(errorBox, '비밀번호가 달라요. ' + (DEL_LOCK_AFTER - lock.fails) + '회 더 틀리면 5분 동안 잠겨요.');
        }
        var pwInput = $('#delete-pw');
        if (pwInput) pwInput.select();
        return;
      }
      var list = getUserCodes().filter(function (u) { return u.id !== id; });
      storeSet(STORE.userCodes, list);
      storeSet(STORE.delLock, { fails: 0, until: 0 });
      closeDelete();
      renderBoard();
      showToast('코드를 목록에서 삭제했어요.', false);
    }).catch(function () {
      showFormError(errorBox, '비밀번호를 처리하지 못했어요. 잠시 뒤에 다시 시도해 주세요.');
    });
  }

  /* ── Misc actions ────────────────────────────────────────── */

  function setFilter(filter) {
    if (['all', 'open', 'pickle', 'muse'].indexOf(filter) < 0) return;
    state.filter = filter;
    renderBoard();
  }

  function resetLocal() {
    Object.keys(STORE).forEach(function (k) { storeRemove(STORE[k]); });
    state.pendingDeleteId = null;
    setFilter('all');
    renderBoard();
    showToast('이 브라우저의 투표·등록 상태를 초기화했어요.', false);
  }

  function buildIssueUrl() {
    var serviceInput = document.querySelector('input[name="service"]:checked');
    var service = serviceInput ? serviceInput.value : 'pickle';
    var codeEl = $('#reg-code');
    var urlEl = $('#reg-url');
    var nickEl = $('#reg-nick');
    var seatsEl = $('#reg-seats');
    var code = codeEl ? codeEl.value.trim().toUpperCase() : '';
    var url = urlEl ? urlEl.value.trim() : '';
    var nick = nickEl ? nickEl.value.trim() : '';
    var seats = seatsEl ? seatsEl.value.trim() : '';
    var link = url || (service === 'pickle' && code && CODE_RE.test(code) ? 'https://pickle.com/i/' + code : '');
    var title = '[초대 코드 등록 제안] ' + (code || '새 코드');
    var lines = [
      '공용 보드에 아래 초대 코드를 등록 제안합니다.',
      '',
      '- 서비스: ' + (service === 'muse' ? '뮤즈 (Muse)' : '피클 (Pickle)'),
      '- 초대 코드: ' + (code || '(입력)'),
      '- 초대 링크: ' + (link || '(입력)'),
      '- 표시 이름: ' + (nick || '(없음)'),
      '- 남은 자리(작성자 입력 · 미검증): ' + (seats ? seats + '석' : '(없음)'),
      '',
      '본인 초대 코드이며 공개 보드 등록에 동의합니다. accepting 상태는 운영자가 공개 초대 페이지에서 확인합니다.'
    ];
    return ISSUE_BASE + '?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(lines.join('\n'));
  }

  function updateIssueLink() {
    var link = $('#suggest-issue-link');
    if (link) link.setAttribute('href', buildIssueUrl());
  }

  function updateUrlPlaceholder() {
    var serviceInput = document.querySelector('input[name="service"]:checked');
    var urlInput = $('#reg-url');
    if (!urlInput) return;
    var service = serviceInput ? serviceInput.value : 'pickle';
    urlInput.setAttribute('placeholder', service === 'muse'
      ? '뮤즈 초대 링크가 있으면 https:// 로 적어 주세요'
      : '비워 두면 pickle.com/i/코드로 자동 생성');
    updateIssueLink();
  }

  function bindEvents() {
    document.addEventListener('click', function (event) {
      var filterBtn = event.target.closest('[data-filter]');
      if (filterBtn) {
        setFilter(filterBtn.dataset.filter);
        return;
      }
      var actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;
      var action = actionEl.dataset.action;
      var id = actionEl.dataset.id;
      if (action === 'share') { doShare(); }
      else if (action === 'open-register') { openRegister(); }
      else if (action === 'close-register') { closeRegister(); }
      else if (action === 'close-delete') { closeDelete(); }
      else if (action === 'copy-code') { var a = findItem(id); if (a) copyCode(a); }
      else if (action === 'copy-link') { var b = findItem(id); if (b) copyLink(b); }
      else if (action === 'vote-success') { handleVote(id, 'success'); }
      else if (action === 'vote-closed') { handleVote(id, 'closed'); }
      else if (action === 'ask-delete') { openDelete(id); }
      else if (action === 'reset-local') { resetLocal(); }
    });

    var regForm = $('#register-form');
    if (regForm) {
      regForm.addEventListener('submit', handleRegisterSubmit);
      regForm.addEventListener('input', updateIssueLink);
    }
    var delForm = $('#delete-form');
    if (delForm) delForm.addEventListener('submit', handleDeleteSubmit);

    $all('input[name="service"]').forEach(function (radio) {
      radio.addEventListener('change', updateUrlPlaceholder);
    });

    ['#register-dialog', '#delete-dialog'].forEach(function (sel) {
      var dialog = $(sel);
      if (!dialog) return;
      dialog.addEventListener('click', function (event) {
        if (event.target === dialog) dialog.close();
      });
    });

    var delDialog = $('#delete-dialog');
    if (delDialog) {
      delDialog.addEventListener('close', function () { state.pendingDeleteId = null; });
    }
  }

  /* ── Boot ────────────────────────────────────────────────── */

  function showLoadError(err) {
    var box = $('#load-error');
    if (box) {
      box.textContent = '초대 코드 데이터(codes.json)를 불러오지 못했어요. 잠시 뒤 새로고침해 주세요. (' + (err && err.message ? err.message : '알 수 없는 오류') + ')';
      box.hidden = false;
    }
    var summary = $('#board-summary');
    if (summary) summary.textContent = '데이터를 불러오지 못했어요.';
  }

  function init() {
    bindEvents();
    updateUrlPlaceholder();
    fetch(DATA_URL, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      if (!data || !Array.isArray(data.codes)) throw new Error('데이터 형식이 올바르지 않아요');
      state.base = data.codes;
      state.generatedAt = data.generated_at || null;
      state.loaded = true;
      renderBoard();
    }).catch(function (err) {
      showLoadError(err);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
