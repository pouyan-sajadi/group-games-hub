(() => {
  const av = {
    isPeeking: false,
    historyOpen: false,
    activePhaseKey: null,
    renderedKey: null,
    lastConnHtml: '',
    lastLateJoinHtml: '',
  };

  function playAvSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'tap') {
      play(540, 0.06, 'triangle', 0.14, 0);
      play(720, 0.08, 'sine', 0.14, 0.045);
      if (navigator.vibrate) navigator.vibrate(20);
    } else if (kind === 'vote_lock') {
      play(620, 0.08, 'sine', 0.18, 0);
      play(840, 0.11, 'triangle', 0.18, 0.065);
      if (navigator.vibrate) navigator.vibrate(28);
    } else if (kind === 'vote_approved') {
      play(523.25, 0.1, 'triangle', 0.2, 0);
      play(659.25, 0.14, 'triangle', 0.22, 0.09);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'vote_rejected') {
      play(392, 0.11, 'sawtooth', 0.15, 0);
      play(311.13, 0.18, 'sawtooth', 0.16, 0.11);
      if (navigator.vibrate) navigator.vibrate([40, 30, 50]);
    } else if (kind === 'quest_success') {
      play(523.25, 0.11, 'triangle', 0.22, 0);
      play(659.25, 0.11, 'triangle', 0.22, 0.09);
      play(783.99, 0.13, 'triangle', 0.24, 0.18);
      play(1046.5, 0.32, 'sine', 0.26, 0.28);
      if (navigator.vibrate) navigator.vibrate([45, 30, 80]);
    } else if (kind === 'quest_fail') {
      play(311.13, 0.15, 'sawtooth', 0.18, 0);
      play(277.18, 0.16, 'sawtooth', 0.19, 0.14);
      play(207.65, 0.34, 'sawtooth', 0.21, 0.3);
      if (navigator.vibrate) navigator.vibrate([90, 45, 130]);
    } else if (kind === 'assassination') {
      play(220, 0.18, 'sawtooth', 0.17, 0);
      play(233.08, 0.18, 'sawtooth', 0.18, 0.18);
      play(196, 0.36, 'sawtooth', 0.2, 0.36);
      if (navigator.vibrate) navigator.vibrate([70, 40, 70, 40, 120]);
    }
  }

  function releasePeek() {
    if (!av.isPeeking) return;
    av.isPeeking = false;
    const el = document.getElementById('av-peek-card');
    if (el) el.classList.remove('peeking');
  }

  // Global couch-safe release listeners: releasing anywhere ALWAYS hides role/intel immediately
  window.addEventListener('pointerup', releasePeek, { passive: true });
  window.addEventListener('pointercancel', releasePeek, { passive: true });
  window.addEventListener('touchend', releasePeek, { passive: true });
  window.addEventListener('touchcancel', releasePeek, { passive: true });
  window.addEventListener('blur', releasePeek, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releasePeek();
  });

  function cleanup() {
    av.isPeeking = false;
    av.historyOpen = false;
    av.activePhaseKey = null;
    av.renderedKey = null;
    av.lastConnHtml = '';
    av.lastLateJoinHtml = '';
  }

  function buildRenderedKey(ctx) {
    const r = (ctx && ctx.state && ctx.state.room) || {};
    const g = (ctx && ctx.state && ctx.state.game) || {};
    const isHost = Boolean(ctx && ctx.state && ctx.state.you === r.hostId);
    const roleId = g.viewerRole ? g.viewerRole.id : '';
    const canAssassinate = Boolean(g.assassination && g.assassination.viewerCanAssassinate);
    const fallbackActive = Boolean(g.assassination && g.assassination.fallbackActive);
    const participantsSig = Array.isArray(g.participants)
      ? g.participants.map((p) => p.id).join(',')
      : '';
    return [
      r.code || '',
      g.phase || '',
      g.questNumber || 0,
      g.rejectStreak || 0,
      g.leaderId || '',
      isHost,
      Boolean(g.viewerIsParticipant),
      roleId,
      Boolean(g.viewerInSquad),
      Boolean(g.viewerCanPlayFail),
      canAssassinate,
      fallbackActive,
      participantsSig,
    ].join(':');
  }

  function canPatchCurrentDom(container, ctx, expectedPhase) {
    const nextKey = buildRenderedKey(ctx);
    if (av.renderedKey !== nextKey) return false;
    const rootEl =
      container && typeof container.querySelector === 'function'
        ? container.querySelector('[data-av-root]')
        : null;
    return Boolean(rootEl && rootEl.getAttribute('data-av-root') === expectedPhase);
  }

  function patchSharedChrome(ctx) {
    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(document);
    }

    const connSlot = document.getElementById('av-conn-slot');
    if (connSlot) {
      const nextConnHtml = ctx.renderConnectionPill();
      if (nextConnHtml !== av.lastConnHtml) {
        av.lastConnHtml = nextConnHtml;
        connSlot.innerHTML = nextConnHtml;
      }
    }

    const lateJoinSlot = document.getElementById('av-late-join-slot');
    if (lateJoinSlot) {
      const nextLateJoinHtml = ctx.renderLateJoinOverlays();
      if (nextLateJoinHtml !== av.lastLateJoinHtml) {
        av.lastLateJoinHtml = nextLateJoinHtml;
        lateJoinSlot.innerHTML = nextLateJoinHtml;
        ctx.bindLateJoinHandlers();
      }
    }

    // Keep history drawer contents synced if open
    const historyBody = document.getElementById('av-history-body');
    if (historyBody && ctx.state && ctx.state.game) {
      historyBody.innerHTML = renderHistoryDrawerBody(ctx.state.game, ctx);
    }
    const historyBtnCount = document.getElementById('av-history-count');
    if (historyBtnCount && ctx.state && ctx.state.game) {
      const g = ctx.state.game;
      const count =
        (Array.isArray(g.questHistory) ? g.questHistory.length : 0) +
        (Array.isArray(g.currentQuestRejectedProposals)
          ? g.currentQuestRejectedProposals.length
          : 0);
      historyBtnCount.textContent = ctx.toFarsiDigits(count);
    }
  }

  function onStateUpdate(prevPhase, nextState, ctx) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'avalon') {
      cleanup();
      return;
    }

    const phaseKey = `${g.questNumber}:${g.rejectStreak}:${g.phase}:${g.leaderId || ''}`;
    if (av.activePhaseKey !== phaseKey) {
      av.activePhaseKey = phaseKey;
      av.isPeeking = false;
    }

    // Local-only phase transition SFX
    if (prevPhase !== g.phase) {
      if (g.phase === 'vote_reveal' && g.lastVoteResult) {
        playAvSound(ctx, g.lastVoteResult.approved ? 'vote_approved' : 'vote_rejected');
      } else if (g.phase === 'quest_reveal' && g.lastQuestResult) {
        playAvSound(ctx, g.lastQuestResult.passed ? 'quest_success' : 'quest_fail');
      } else if (g.phase === 'assassination') {
        playAvSound(ctx, 'assassination');
      } else if (g.phase === 'game_over') {
        playAvSound(ctx, g.winnerTeam === 'good' ? 'quest_success' : 'quest_fail');
      }
    }
  }

  // --- Shared Visual Components ---
  function renderTopBar(g, ctx, { showHistoryBtn = true } = {}) {
    const { toFarsiDigits } = ctx;
    const connHtml = ctx.renderConnectionPill();
    av.lastConnHtml = connHtml;
    const topControls =
      typeof ctx.renderRoomTopControls === 'function'
        ? ctx.renderRoomTopControls(`<span id="av-conn-slot">${connHtml}</span>`)
        : '';

    const historyCount =
      (Array.isArray(g.questHistory) ? g.questHistory.length : 0) +
      (Array.isArray(g.currentQuestRejectedProposals)
        ? g.currentQuestRejectedProposals.length
        : 0);

    return `
      ${topControls}
      <div class="row" style="justify-content: space-between; flex-wrap: wrap;">
        <span class="pill">⚔️ آوالون • 🔵 ${toFarsiDigits(g.goodWins)} — ${toFarsiDigits(g.evilWins)} 🔴</span>
        ${
          showHistoryBtn
            ? `
          <button id="btn-av-open-history" type="button" class="av-history-pill-btn">
            📜 تاریخچه و نقش‌ها
            <span id="av-history-count" class="av-history-count">${toFarsiDigits(historyCount)}</span>
          </button>
        `
            : ''
        }
      </div>
    `;
  }

  function renderLateJoinSlot(ctx) {
    const html = ctx.renderLateJoinOverlays();
    av.lastLateJoinHtml = html;
    return `<div id="av-late-join-slot">${html}</div>`;
  }

  function renderQuestBoard(g, ctx) {
    const { toFarsiDigits } = ctx;
    const track = Array.isArray(g.questTrack) ? g.questTrack : [];
    if (track.length === 0) return '';

    const maxReject = g.maxRejectStreak || 5;
    const streak = g.rejectStreak || 0;
    const pips = [];
    for (let i = 1; i <= maxReject; i++) {
      const filled = i <= streak;
      const danger = i === maxReject && filled;
      pips.push(`<span class="av-reject-pip ${filled ? 'filled' : ''} ${danger ? 'danger' : ''}"></span>`);
    }

    return `
      <section class="card av-board-card">
        <div class="av-quest-track">
          ${track
            .map((q) => {
              const icon =
                q.status === 'good'
                  ? '🔵'
                  : q.status === 'evil'
                  ? '🔴'
                  : q.status === 'current'
                  ? '⚔️'
                  : toFarsiDigits(q.questNumber);
              return `
                <div class="av-quest-node status-${q.status}">
                  ${q.failsNeeded >= 2 ? '<span class="av-two-fail-tag">۲×❌</span>' : ''}
                  <div class="av-quest-circle">${icon}</div>
                  <div class="av-quest-meta">${toFarsiDigits(q.squadSize)} نفر</div>
                </div>
              `;
            })
            .join('')}
        </div>

        <div class="av-reject-bar ${streak >= 4 ? 'danger' : ''}">
          <span class="av-reject-label">
            ${streak >= 4 ? '⚠️ خطر! رد متوالی:' : 'رد متوالی:'}
            <strong>${toFarsiDigits(streak)} از ${toFarsiDigits(maxReject)}</strong>
          </span>
          <div class="av-reject-pips">${pips.join('')}</div>
        </div>
      </section>
    `;
  }

  function renderHoldToPeekCard(g, ctx, { compact = false } = {}) {
    const { escapeHtml } = ctx;
    if (!g.viewerIsParticipant || !g.viewerRole) {
      return `
        <div class="av-spectator-pill">
          🍿 شما در این دست تماشاچی هستید — از دست بعدی وارد بازی می‌شی!
        </div>
      `;
    }

    const role = g.viewerRole;
    const intel = g.viewerIntel || { labelFa: null, noteFa: '', players: [] };
    const isGood = role.team === 'good';
    const teamClass = isGood ? 'good' : 'evil';
    const teamBadge = isGood ? '🔵 تیم خوب (یاران آرتور)' : '🔴 تیم بد (خرابکاران موردرد)';

    // FAIL-SAFE: NEVER render with `.peeking` class on initial/full mount
    return `
      <div
        id="av-peek-card"
        class="av-peek-card theme-${teamClass} ${compact ? 'compact' : ''}"
        role="button"
        tabindex="0"
        aria-label="انگشتت رو نگه دار برای دیدن نقش مخفی"
      >
        <div class="av-peek-locked">
          <div class="av-peek-eye">${compact ? '🫣' : '🛡️'}</div>
          <div class="av-peek-prompt">
            ${compact ? 'نگه دار تا نقشت و اطلاعات شبت رو ببینی' : 'انگشتت رو اینجا نگه دار برای دیدن نقش مخفیت'}
          </div>
          ${
            compact
              ? ''
              : '<div class="av-peek-sub">تا دستت رو برداری دوباره قفل می‌شه — مراقب بغل‌دستیت باش! 🤫</div>'
          }
        </div>

        <div class="av-peek-secret">
          <div class="av-team-pill ${teamClass}">${teamBadge}</div>
          <div class="av-role-hero">
            <span class="av-role-emoji">${escapeHtml(role.emoji)}</span>
            <span class="av-role-name">${escapeHtml(role.nameFa)}</span>
          </div>

          <div class="av-role-explain-box">
            <div class="av-role-explain-row">
              <div class="av-role-explain-title">✨ قدرت و نقشت:</div>
              <div class="av-role-explain-text">${escapeHtml(role.powerFa || role.goalFa || '')}</div>
            </div>
            ${
              role.winFa
                ? `
              <div class="av-role-explain-row win-row">
                <div class="av-role-explain-title">🏆 چطوری می‌بری؟</div>
                <div class="av-role-explain-text">${escapeHtml(role.winFa)}</div>
              </div>
            `
                : ''
            }
          </div>

          ${
            intel.players && intel.players.length > 0
              ? `
            <div class="av-intel-box ${teamClass}">
              ${intel.labelFa ? `<div class="av-intel-label">${escapeHtml(intel.labelFa)}</div>` : ''}
              <div class="av-intel-chips">
                ${intel.players
                  .map((p) => `<span class="av-intel-chip" dir="ltr">@${escapeHtml(p.username)}</span>`)
                  .join('')}
              </div>
            </div>
          `
              : ''
          }
          ${intel.noteFa ? `<div class="av-intel-note">${escapeHtml(intel.noteFa)}</div>` : ''}
        </div>
      </div>
    `;
  }

  function bindHoldToPeek() {
    const el = document.getElementById('av-peek-card');
    if (!el) return;

    const startPeek = (e) => {
      if (e && e.cancelable) e.preventDefault();
      av.isPeeking = true;
      el.classList.add('peeking');
      if (navigator.vibrate) navigator.vibrate(15);
    };

    const endPeek = () => {
      av.isPeeking = false;
      el.classList.remove('peeking');
    };

    el.addEventListener('pointerdown', startPeek);
    el.addEventListener('pointerup', endPeek);
    el.addEventListener('pointerleave', endPeek);
    el.addEventListener('pointercancel', endPeek);
    el.addEventListener('touchstart', startPeek, { passive: false });
    el.addEventListener('touchend', endPeek);
    el.addEventListener('touchcancel', endPeek);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        startPeek();
      }
    });
    el.addEventListener('keyup', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        endPeek();
      }
    });
  }

  function renderHistoryEntriesHtml(g, ctx) {
    const { toFarsiDigits, escapeHtml } = ctx;
    const history = Array.isArray(g.questHistory) ? g.questHistory : [];
    const curRejected = Array.isArray(g.currentQuestRejectedProposals)
      ? g.currentQuestRejectedProposals
      : [];

    if (history.length === 0 && curRejected.length === 0) {
      return `
        <div style="text-align: center; color: var(--text-muted); font-size: 0.88rem; padding: 14px 6px;">
          هنوز هیچ ماموریت یا رای‌گیری ثبت نشده! با پیشرفت بازی تمام رای‌ها و نتایج اینجا برای تحلیل ثبت می‌شن.
        </div>
      `;
    }

    const parts = [];

    if (curRejected.length > 0 && g.phase !== 'game_over') {
      parts.push(`
        <div class="av-hist-section-title">❌ پیشنهادهای ردشده ماموریت ${toFarsiDigits(g.questNumber)}</div>
        ${curRejected
          .map(
            (rej) => `
          <div class="av-hist-item rejected-prop">
            <div class="av-hist-top">
              <span>👑 <span dir="ltr">@${escapeHtml(rej.leaderUsername)}</span> (رد ${toFarsiDigits(rej.attempt)})</span>
              <span class="av-mini-badge evil">👍 ${toFarsiDigits(rej.approves)} / 👎 ${toFarsiDigits(rej.rejects)}</span>
            </div>
            <div class="av-hist-squad">
              تیم پیشنهادی: ${rej.squadUsernames.map((u) => `<span dir="ltr">@${escapeHtml(u)}</span>`).join(' ، ')}
            </div>
            <div class="av-hist-votes">
              ${(rej.votes || [])
                .map(
                  (v) => `
                <span class="av-vote-chip ${v.vote || 'absent'}">
                  ${v.vote === 'approve' ? '👍' : v.vote === 'reject' ? '👎' : '⚪'}
                  <span dir="ltr">@${escapeHtml(v.username)}</span>
                </span>
              `
                )
                .join('')}
            </div>
          </div>
        `
          )
          .join('')}
      `);
    }

    if (history.length > 0) {
      parts.push(`
        <div class="av-hist-section-title">⚔️ ماموریت‌های انجام‌شده</div>
        ${[...history]
          .reverse()
          .map(
            (h) => `
          <div class="av-hist-item ${h.passed ? 'passed' : 'failed'}">
            <div class="av-hist-top">
              <strong>ماموریت ${toFarsiDigits(h.questNumber)} • 👑 <span dir="ltr">@${escapeHtml(h.leaderUsername)}</span></strong>
              <span class="av-mini-badge ${h.passed ? 'good' : 'evil'}">
                ${h.passed ? '🔵 موفق' : '🔴 شکست'} (${toFarsiDigits(h.failCount)} خرابکاری)
              </span>
            </div>
            <div class="av-hist-squad">
              اعضای تیم: ${(h.squadUsernames || []).map((u) => `<span dir="ltr">@${escapeHtml(u)}</span>`).join(' ، ')}
            </div>
            <div class="av-hist-votes">
              ${(h.votes || [])
                .map(
                  (v) => `
                <span class="av-vote-chip ${v.vote || 'absent'}">
                  ${v.vote === 'approve' ? '👍' : v.vote === 'reject' ? '👎' : '⚪'}
                  <span dir="ltr">@${escapeHtml(v.username)}</span>
                </span>
              `
                )
                .join('')}
            </div>
          </div>
        `
          )
          .join('')}
      `);
    }

    return parts.join('');
  }

  function renderHistoryDrawerBody(g, ctx) {
    const { escapeHtml, toFarsiDigits } = ctx;
    const deck = Array.isArray(g.activeRoleDeck) ? g.activeRoleDeck : [];
    const goodDeck = deck.filter((r) => r.team === 'good');
    const evilDeck = deck.filter((r) => r.team === 'evil');

    // Deduplicate active roles into a clean beginner-friendly mini-glossary (zero player identity leaks!)
    const glossaryMap = new Map();
    for (const r of deck) {
      if (!glossaryMap.has(r.id)) {
        glossaryMap.set(r.id, { ...r, count: 1 });
      } else {
        glossaryMap.get(r.id).count += 1;
      }
    }
    const glossaryItems = Array.from(glossaryMap.values());

    return `
      ${
        deck.length > 0
          ? `
        <div class="av-deck-box">
          <div class="av-deck-row">
            <span class="av-deck-team good">🔵 خوب (${toFarsiDigits(goodDeck.length)}):</span>
            <span>${goodDeck.map((r) => `${escapeHtml(r.emoji)} ${escapeHtml(r.nameFa)}`).join(' • ') || '—'}</span>
          </div>
          <div class="av-deck-row">
            <span class="av-deck-team evil">🔴 بد (${toFarsiDigits(evilDeck.length)}):</span>
            <span>${evilDeck.map((r) => `${escapeHtml(r.emoji)} ${escapeHtml(r.nameFa)}`).join(' • ') || '—'}</span>
          </div>
        </div>

        <div class="av-hist-section-title">📖 نقش‌های فعال این دست</div>
        <div class="av-glossary-list">
          ${glossaryItems
            .map(
              (r) => `
            <div class="av-glossary-item ${r.team}">
              <div class="av-glossary-head">
                <span>${escapeHtml(r.emoji)} <strong>${escapeHtml(r.nameFa)}</strong>${r.count > 1 ? ` (×${toFarsiDigits(r.count)})` : ''}</span>
                <span class="av-mini-badge ${r.team}">${r.team === 'good' ? '🔵 خوب' : '🔴 بد'}</span>
              </div>
              ${r.shortFa ? `<div class="av-glossary-desc">${escapeHtml(r.shortFa)}</div>` : ''}
            </div>
          `
            )
            .join('')}
        </div>
      `
          : ''
      }
      <div class="av-hist-list">${renderHistoryEntriesHtml(g, ctx)}</div>
    `;
  }

  function renderHistoryDrawerShell(g, ctx) {
    return `
      <div id="av-history-backdrop" class="modal-backdrop ${av.historyOpen ? '' : 'hidden'}">
        <div class="modal-sheet av-history-sheet" role="dialog" aria-label="تاریخچه و نقش‌ها">
          <div class="card-title" style="margin-bottom: 6px;">
            <span>📜 تاریخچه و نقش‌ها</span>
            <button id="btn-av-close-history" type="button" class="btn btn-secondary btn-sm">بستن ✕</button>
          </div>
          <div id="av-history-body" class="av-history-body">
            ${renderHistoryDrawerBody(g, ctx)}
          </div>
        </div>
      </div>
    `;
  }

  function bindHistoryDrawer() {
    const openBtn = document.getElementById('btn-av-open-history');
    const closeBtn = document.getElementById('btn-av-close-history');
    const backdrop = document.getElementById('av-history-backdrop');

    const setOpen = (open) => {
      av.historyOpen = open;
      if (backdrop) backdrop.classList.toggle('hidden', !open);
    };

    if (openBtn) {
      openBtn.addEventListener('click', () => {
        releasePeek();
        setOpen(true);
      });
    }
    if (closeBtn) {
      closeBtn.addEventListener('click', () => setOpen(false));
    }
    if (backdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) setOpen(false);
      });
    }
  }

  // --- Phase 1: role_reveal ---
  function renderReadyListItems(participants, state, escapeHtml) {
    return participants
      .map((p) => {
        const isMe = p.id === state.you;
        return `
          <div class="sc-player-row ${p.ready ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
            <div class="player-name">
              <span class="dot ${p.connected ? '' : 'off'}"></span>
              <span><span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.isHost ? ' 👑' : ''}</span>
            </div>
            <span class="sc-ready-pill ${p.ready ? 'yes' : 'no'}">
              ${!p.connected ? '⚪ آفلاین' : p.ready ? '✅ آماده' : '👀 در حال دیدن نقش'}
            </span>
          </div>
        `;
      })
      .join('');
  }

  function patchRoleReveal(ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    patchSharedChrome(ctx);

    const readyCountEl = document.getElementById('av-ready-count');
    if (readyCountEl) {
      readyCountEl.textContent = `${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر`;
    }

    const readyListEl = document.getElementById('av-ready-list');
    if (readyListEl) {
      readyListEl.innerHTML = renderReadyListItems(g.participants || [], state, escapeHtml);
    }

    const readyBtn = document.getElementById('btn-av-ready');
    if (readyBtn) {
      if (g.viewerReady) {
        readyBtn.disabled = true;
        readyBtn.className = 'card av-ready-wait';
        readyBtn.textContent = `✅ نقشت رو دیدی! منتظر بقیه (${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)})`;
      } else {
        readyBtn.disabled = false;
        readyBtn.className = 'btn btn-green';
        readyBtn.textContent = '✅ نقشم رو دیدم';
      }
    }

    const hostNoteEl = document.getElementById('av-host-ready-note');
    if (hostNoteEl) {
      hostNoteEl.textContent = `👀 ${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر نقششون رو دیدن — همه آماده شن خودکار شروع می‌شه!`;
    }
  }

  function renderRoleReveal(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'role_reveal')) {
      patchRoleReveal(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const participants = g.participants || [];

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="role_reveal">
        ${renderTopBar(g, ctx, { showHistoryBtn: true })}
        ${renderLateJoinSlot(ctx)}

        <div class="av-phase-header">
          <div class="av-phase-title">🌙 شب اول آوالون — دیدن نقش‌ها</div>
          <div class="av-phase-sub">
            نیازی به چشم بستن نیست! مخفیانه کارت زیر رو نگه دار تا نقش و اطلاعات شبت رو ببینی.
          </div>
        </div>

        ${renderHoldToPeekCard(g, ctx, { compact: false })}

        ${
          g.viewerIsParticipant
            ? `
          <button
            id="btn-av-ready"
            type="button"
            class="${g.viewerReady ? 'card av-ready-wait' : 'btn btn-green'}"
            style="min-height: 58px; font-size: 1.08rem; width: 100%;"
            ${g.viewerReady ? 'disabled' : ''}
          >
            ${
              g.viewerReady
                ? `✅ نقشت رو دیدی! منتظر بقیه (${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)})`
                : '✅ نقشم رو دیدم'
            }
          </button>
        `
            : ''
        }

        ${
          isHost
            ? `
          <section class="card av-host-bar">
            <div id="av-host-ready-note" class="av-host-bar-note">
              👀 ${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر نقششون رو دیدن — همه آماده شن خودکار شروع می‌شه!
            </div>
            <div class="row">
              <button id="btn-av-start-quests" type="button" class="btn btn-primary btn-sm grow" style="min-height: 46px;">
                ▶️ شروع ماموریت اول
              </button>
              <button id="btn-av-back-lobby" type="button" class="btn btn-danger btn-sm" style="min-height: 46px;">
                لابی
              </button>
            </div>
          </section>
        `
            : ''
        }

        <section class="card">
          <div class="card-title">
            <span>👥 وضعیت آمادگی بازیکنان</span>
            <span id="av-ready-count" style="font-size: 0.82rem; color: var(--text-muted);">
              ${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر
            </span>
          </div>
          <div id="av-ready-list" class="sc-player-list">
            ${renderReadyListItems(participants, state, escapeHtml)}
          </div>
        </section>
      </main>
      ${renderHistoryDrawerShell(g, ctx)}
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    bindHistoryDrawer();

    const readyBtn = document.getElementById('btn-av-ready');
    if (readyBtn) {
      readyBtn.addEventListener('click', () => {
        if (readyBtn.disabled) return;
        ctx.ensureAudio();
        playAvSound(ctx, 'tap');
        releasePeek();
        readyBtn.disabled = true;
        ctx.sendWS({ type: 'av_ready' });
      });
    }

    const startBtn = document.getElementById('btn-av-start-quests');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playAvSound(ctx, 'tap');
        releasePeek();
        startBtn.disabled = true;
        ctx.sendWS({ type: 'av_start_quests' });
      });
    }

    const backBtn = document.getElementById('btn-av-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 2: team_proposal (In-Place Patching preserves #av-peek-card & [data-av-pick]!) ---
  function patchTeamProposal(ctx) {
    const { state, toFarsiDigits } = ctx;
    const g = state.game;
    const picked = new Set(g.proposedSquadIds || []);
    const pickedCount = picked.size;
    const req = g.requiredSquadSize || 0;

    patchSharedChrome(ctx);

    const counterEl = document.getElementById('av-pick-counter');
    if (counterEl) {
      counterEl.textContent = `انتخاب‌شده: ${toFarsiDigits(pickedCount)} از ${toFarsiDigits(req)} نفر`;
    }

    // Update player pick cards IN-PLACE (zero node replacement!)
    document.querySelectorAll('[data-av-pick]').forEach((btn) => {
      const pid = btn.getAttribute('data-av-pick');
      const isSelected = picked.has(pid);
      const pInfo = (g.participants || []).find((p) => p.id === pid);
      btn.classList.toggle('selected', isSelected);
      if (pInfo) btn.classList.toggle('offline', !pInfo.connected);
      const badge = btn.querySelector('.av-pick-check');
      if (badge) badge.textContent = isSelected ? '⚔️' : '○';
    });

    const submitBtn = document.getElementById('btn-av-submit-team');
    if (submitBtn) {
      const ready = pickedCount === req;
      submitBtn.disabled = !ready;
      submitBtn.textContent = ready
        ? `📤 ارسال تیم ${toFarsiDigits(req)} نفره برای رای‌گیری`
        : `انتخاب ${toFarsiDigits(req - pickedCount)} نفر دیگر برای تکمیل تیم`;
    }

    const offlineWarn = document.getElementById('av-leader-offline-warn');
    if (offlineWarn) {
      offlineWarn.classList.toggle('hidden', Boolean(g.leaderConnected));
    }
  }

  function renderTeamProposal(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'team_proposal')) {
      patchTeamProposal(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const isLeader = Boolean(g.viewerIsLeader);
    const participants = g.participants || [];
    const picked = new Set(g.proposedSquadIds || []);
    const req = g.requiredSquadSize || 0;

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="team_proposal">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderQuestBoard(g, ctx)}
        ${renderHoldToPeekCard(g, ctx, { compact: true })}

        <section class="card av-leader-card ${isLeader ? 'is-me' : ''}">
          <div class="av-leader-kicker">
            👑 ماموریت ${toFarsiDigits(g.questNumber)} • رهبر ماموریت
            ${g.currentFailsNeeded >= 2 ? '<span class="av-mini-badge warn">⚠️ نیاز به ۲ خرابکاری برای شکست</span>' : ''}
          </div>
          <div class="av-leader-title">
            ${
              isLeader
                ? `نوبت توئه! ${toFarsiDigits(req)} نفر رو برای ماموریت انتخاب کن`
                : `رهبر: <span dir="ltr">@${escapeHtml(g.leaderUsername || '')}</span> — انتخاب ${toFarsiDigits(req)} نفر`
            }
          </div>
          <div id="av-leader-offline-warn" class="av-offline-warn ${g.leaderConnected ? 'hidden' : ''}">
            ⚠️ رهبر فعلی (<span dir="ltr">@${escapeHtml(g.leaderUsername || '')}</span>) آفلاین شده! میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) می‌تونه رهبری رو به نفر بعدی منتقل کنه.
          </div>
        </section>

        <section class="card">
          <div class="card-title">
            <span>${isLeader ? '⚔️ انتخاب اعضای ماموریت' : '👀 تیم پیشنهادی زنده'}</span>
            <span id="av-pick-counter" class="av-counter-pill">
              انتخاب‌شده: ${toFarsiDigits(picked.size)} از ${toFarsiDigits(req)} نفر
            </span>
          </div>

          <div class="av-pick-grid">
            ${participants
              .map((p) => {
                const isSelected = picked.has(p.id);
                const isMe = p.id === state.you;
                return `
                  <button
                    type="button"
                    class="av-pick-btn ${isSelected ? 'selected' : ''} ${p.connected ? '' : 'offline'}"
                    data-av-pick="${escapeHtml(p.id)}"
                    ${isLeader ? '' : 'disabled'}
                  >
                    <span class="av-pick-left">
                      <span class="dot ${p.connected ? '' : 'off'}"></span>
                      <span dir="ltr" class="av-pick-name">@${escapeHtml(p.username)}</span>
                      ${isMe ? '<span class="av-me-tag">(شما)</span>' : ''}
                      ${p.isLeader ? '<span title="رهبر">👑</span>' : ''}
                    </span>
                    <span class="av-pick-check">${isSelected ? '⚔️' : '○'}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
        </section>

        ${
          isLeader
            ? `
          <button
            id="btn-av-submit-team"
            type="button"
            class="btn btn-green"
            style="min-height: 58px; font-size: 1.08rem;"
            ${picked.size === req ? '' : 'disabled'}
          >
            ${
              picked.size === req
                ? `📤 ارسال تیم ${toFarsiDigits(req)} نفره برای رای‌گیری`
                : `انتخاب ${toFarsiDigits(req - picked.size)} نفر دیگر برای تکمیل تیم`
            }
          </button>
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر <span dir="ltr">@${escapeHtml(g.leaderUsername || '')}</span> برای نهایی کردن تیم ماموریت ${toFarsiDigits(g.questNumber)}...
          </div>
        `
        }

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-av-skip-leader" type="button" class="btn btn-secondary btn-sm grow" style="min-height: 46px;">
              🔄 انتقال رهبری به نفر بعدی
            </button>
            <button id="btn-av-back-lobby" type="button" class="btn btn-danger btn-sm" style="min-height: 46px;">
              لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
      ${renderHistoryDrawerShell(g, ctx)}
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    bindHistoryDrawer();

    if (isLeader) {
      document.querySelectorAll('[data-av-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetId = btn.getAttribute('data-av-pick');
          ctx.ensureAudio();
          playAvSound(ctx, 'tap');
          ctx.sendWS({ type: 'av_toggle_pick', targetId });
        });
      });

      const submitBtn = document.getElementById('btn-av-submit-team');
      if (submitBtn) {
        submitBtn.addEventListener('click', () => {
          if (submitBtn.disabled) return;
          ctx.ensureAudio();
          playAvSound(ctx, 'vote_lock');
          releasePeek();
          submitBtn.disabled = true;
          ctx.sendWS({ type: 'av_submit_team' });
        });
      }
    }

    const skipLeaderBtn = document.getElementById('btn-av-skip-leader');
    if (skipLeaderBtn) {
      skipLeaderBtn.addEventListener('click', () => {
        if (skipLeaderBtn.disabled) return;
        ctx.ensureAudio();
        playAvSound(ctx, 'tap');
        skipLeaderBtn.disabled = true;
        ctx.sendWS({ type: 'av_skip_leader', expectedLeaderId: g.leaderId });
        setTimeout(() => {
          const liveBtn = document.getElementById('btn-av-skip-leader');
          if (liveBtn) liveBtn.disabled = false;
        }, 1500);
      });
    }

    const backBtn = document.getElementById('btn-av-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 3: team_vote (In-Place Patching preserves #av-peek-card & [data-av-vote]!) ---
  function renderTeamVoteStatusItems(participants, state, escapeHtml) {
    return participants
      .map((p) => {
        const isMe = p.id === state.you;
        const statusHtml = !p.connected
          ? '<span class="sc-ready-pill no">⚪ آفلاین</span>'
          : p.hasVoted
          ? '<span class="sc-ready-pill yes">✅ رای ثبت شد</span>'
          : '<span class="sc-ready-pill no">🤔 در حال تصمیم</span>';
        return `
          <div class="sc-player-row ${p.hasVoted ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
            <div class="player-name">
              <span class="dot ${p.connected ? '' : 'off'}"></span>
              <span><span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.inSquad ? ' ⚔️' : ''}</span>
            </div>
            ${statusHtml}
          </div>
        `;
      })
      .join('');
  }

  function patchTeamVote(ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const hasVoted = g.viewerVote === 'approve' || g.viewerVote === 'reject';

    patchSharedChrome(ctx);

    const shownVotes =
      g.connectedVotesCount !== undefined ? g.connectedVotesCount : g.votesCount;
    const voteCountEl = document.getElementById('av-vote-count');
    if (voteCountEl) {
      voteCountEl.textContent = `${toFarsiDigits(shownVotes)} از ${toFarsiDigits(g.connectedParticipantsCount)} رای`;
    }

    const voteListEl = document.getElementById('av-vote-status-list');
    if (voteListEl) {
      voteListEl.innerHTML = renderTeamVoteStatusItems(g.participants || [], state, escapeHtml);
    }

    const myBanner = document.getElementById('av-my-vote-banner');
    if (myBanner) {
      if (hasVoted) {
        myBanner.classList.remove('hidden');
        myBanner.innerHTML = `✅ رایت ثبت شد: <strong>${g.viewerVote === 'approve' ? '👍 موافقم (تایید)' : '👎 مخالفم (رد)'}</strong> — منتظر رای بقیه (${toFarsiDigits(shownVotes)} از ${toFarsiDigits(g.connectedParticipantsCount)})`;
      } else {
        myBanner.classList.add('hidden');
      }
    }

    // Patch vote buttons IN-PLACE without destroying DOM nodes!
    document.querySelectorAll('[data-av-vote]').forEach((btn) => {
      const val = btn.getAttribute('data-av-vote');
      if (hasVoted) {
        btn.disabled = true;
        btn.classList.toggle('selected', val === g.viewerVote);
      } else {
        btn.disabled = false;
        btn.classList.remove('selected');
      }
    });
  }

  function renderTeamVote(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'team_vote')) {
      patchTeamVote(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const participants = g.participants || [];
    const squadNames = g.proposedSquadUsernames || [];
    const hasVoted = g.viewerVote === 'approve' || g.viewerVote === 'reject';

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="team_vote">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderQuestBoard(g, ctx)}
        ${renderHoldToPeekCard(g, ctx, { compact: true })}

        <section class="card av-proposal-summary">
          <div class="av-proposal-kicker">
            🗳️ رای‌گیری مخفی برای تیم ماموریت ${toFarsiDigits(g.questNumber)}
          </div>
          <div class="av-proposal-leader">
            پیشنهاد 👑 <span dir="ltr">@${escapeHtml(g.leaderUsername || '')}</span>:
          </div>
          <div class="av-squad-chips">
            ${squadNames
              .map((u) => `<span class="av-squad-chip">⚔️ <span dir="ltr">@${escapeHtml(u)}</span></span>`)
              .join('')}
          </div>
        </section>

        ${
          g.viewerIsParticipant
            ? `
          <section class="card">
            <div class="card-title" style="margin-bottom: 10px;">
              <span>رای تو به این تیم چیه؟</span>
              <span style="font-size: 0.78rem; color: var(--text-muted);">رای‌ها همزمان باز می‌شن</span>
            </div>

            <div id="av-my-vote-banner" class="av-my-vote-banner ${hasVoted ? '' : 'hidden'}">
              ${
                hasVoted
                  ? `✅ رایت ثبت شد: <strong>${g.viewerVote === 'approve' ? '👍 موافقم (تایید)' : '👎 مخالفم (رد)'}</strong> — منتظر رای بقیه (${toFarsiDigits(g.connectedVotesCount !== undefined ? g.connectedVotesCount : g.votesCount)} از ${toFarsiDigits(g.connectedParticipantsCount)})`
                  : ''
              }
            </div>

            <div class="av-vote-actions">
              <button
                type="button"
                class="av-vote-choice approve ${hasVoted && g.viewerVote === 'approve' ? 'selected' : ''}"
                data-av-vote="approve"
                ${hasVoted ? 'disabled' : ''}
              >
                <span class="av-vote-big-icon">👍</span>
                <span>موافقم (تایید)</span>
              </button>
              <button
                type="button"
                class="av-vote-choice reject ${hasVoted && g.viewerVote === 'reject' ? 'selected' : ''}"
                data-av-vote="reject"
                ${hasVoted ? 'disabled' : ''}
              >
                <span class="av-vote-big-icon">👎</span>
                <span>مخالفم (رد)</span>
              </button>
            </div>
          </section>
        `
            : `
          <div class="av-spectator-pill">🍿 شما تماشاچی هستی — بازیکنان دارن مخفیانه رای می‌دن!</div>
        `
        }

        <section class="card">
          <div class="card-title">
            <span>📊 وضعیت رای‌گیری</span>
            <span id="av-vote-count" style="font-size: 0.82rem; color: var(--text-muted);">
              ${toFarsiDigits(g.connectedVotesCount !== undefined ? g.connectedVotesCount : g.votesCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} رای
            </span>
          </div>
          <div id="av-vote-status-list" class="sc-player-list">
            ${renderTeamVoteStatusItems(participants, state, escapeHtml)}
          </div>
        </section>

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-av-close-vote" type="button" class="btn btn-accent btn-sm grow" style="min-height: 46px;">
              🔒 بستن رای‌گیری
            </button>
            <button id="btn-av-back-lobby" type="button" class="btn btn-danger btn-sm" style="min-height: 46px;">
              لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
      ${renderHistoryDrawerShell(g, ctx)}
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    bindHistoryDrawer();

    document.querySelectorAll('[data-av-vote]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const vote = btn.getAttribute('data-av-vote');
        ctx.ensureAudio();
        playAvSound(ctx, 'vote_lock');
        releasePeek();
        document.querySelectorAll('[data-av-vote]').forEach((b) => {
          b.disabled = true;
          b.classList.toggle('selected', b === btn);
        });
        ctx.sendWS({ type: 'av_team_vote', vote });
      });
    });

    const closeBtn = document.getElementById('btn-av-close-vote');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        closeBtn.disabled = true;
        ctx.sendWS({ type: 'av_close_vote' });
      });
    }

    const backBtn = document.getElementById('btn-av-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 4: vote_reveal ---
  function renderVoteReveal(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'vote_reveal')) {
      patchSharedChrome(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastVoteResult;
    if (!res) return;

    const isHost = state.you === state.room.hostId;
    const canContinue = isHost || g.viewerIsLeader;
    const hostName = ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان';

    const bannerTone = res.approved ? 'good' : 'evil';
    const bannerTitle = res.approved
      ? '✅ تیم تایید شد! ماموریت شروع می‌شه.'
      : res.fiveRejectsLoss
      ? '🔴 ۵ تیم متوالی رد شد! تیم بد برنده شد!'
      : `❌ تیم رد شد! (رد متوالی ${toFarsiDigits(res.rejectStreak)} از ۵)`;

    const nextLabel = res.approved
      ? '⚔️ شروع ماموریت'
      : res.fiveRejectsLoss
      ? '🏆 دیدن نتیجه نهایی'
      : '➡️ ادامه (رهبر بعدی)';

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="vote_reveal">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderQuestBoard(g, ctx)}
        ${renderHoldToPeekCard(g, ctx, { compact: true })}

        <div class="av-result-banner tone-${bannerTone}">
          <div class="av-result-emoji">${res.approved ? '✅' : res.fiveRejectsLoss ? '💀' : '❌'}</div>
          <h2>${bannerTitle}</h2>
          <p>
            👍 ${toFarsiDigits(res.approves)} موافق &nbsp;•&nbsp; 👎 ${toFarsiDigits(res.rejects)} مخالف
          </p>
          <div class="av-squad-chips" style="margin-top: 10px;">
            ${(res.squadUsernames || [])
              .map((u) => `<span class="av-squad-chip">⚔️ <span dir="ltr">@${escapeHtml(u)}</span></span>`)
              .join('')}
          </div>
        </div>

        <section class="card">
          <div class="card-title">
            <span>🗳️ افشای آرای همه بازیکنان</span>
            <span style="font-size: 0.78rem; color: var(--text-muted);">👑 <span dir="ltr">@${escapeHtml(res.leaderUsername)}</span></span>
          </div>
          <div class="av-vote-reveal-grid">
            ${(res.votes || [])
              .map((v) => {
                const cls = v.vote === 'approve' ? 'approve' : v.vote === 'reject' ? 'reject' : 'absent';
                const txt = v.vote === 'approve' ? '👍 موافق' : v.vote === 'reject' ? '👎 مخالف' : '⚪ غایب';
                return `
                  <div class="av-vote-reveal-row ${cls}">
                    <span dir="ltr" class="av-vr-name">@${escapeHtml(v.username)}</span>
                    <span class="av-vr-badge ${cls}">${txt}</span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        ${
          canContinue
            ? `
          <button id="btn-av-after-vote" type="button" class="btn btn-green" style="min-height: 58px; font-size: 1.1rem;">
            ${nextLabel}
          </button>
          ${
            isHost
              ? '<button id="btn-av-back-lobby" type="button" class="btn btn-secondary btn-sm" style="width: 100%;">برگشت به لابی</button>'
              : ''
          }
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(hostName)}</span>) یا رهبر (<span dir="ltr">@${escapeHtml(res.leaderUsername)}</span>) برای ادامه...
          </div>
        `
        }
      </main>
      ${renderHistoryDrawerShell(g, ctx)}
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    bindHistoryDrawer();

    const contBtn = document.getElementById('btn-av-after-vote');
    if (contBtn) {
      contBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playAvSound(ctx, 'tap');
        releasePeek();
        contBtn.disabled = true;
        ctx.sendWS({ type: 'av_after_vote' });
      });
    }

    const backBtn = document.getElementById('btn-av-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 5: quest_action (In-Place Patching preserves #av-peek-card & [data-av-quest]!) ---
  function renderSquadProgressItems(participants, state, escapeHtml) {
    return participants
      .filter((p) => p.inSquad)
      .map((p) => {
        const isMe = p.id === state.you;
        const statusHtml = p.hasSubmittedQuest
          ? '<span class="sc-ready-pill yes">✅ کارت ثبت شد</span>'
          : !p.connected
          ? '<span class="sc-ready-pill no">⚪ آفلاین</span>'
          : '<span class="sc-ready-pill no">🤫 در حال تصمیم</span>';
        return `
          <div class="sc-player-row ${p.hasSubmittedQuest ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
            <div class="player-name">
              <span class="dot ${p.connected ? '' : 'off'}"></span>
              <span>⚔️ <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}</span>
            </div>
            ${statusHtml}
          </div>
        `;
      })
      .join('');
  }

  function patchQuestAction(ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const hasSubmitted = g.viewerQuestCard === 'success' || g.viewerQuestCard === 'fail';

    patchSharedChrome(ctx);

    const countEl = document.getElementById('av-quest-count');
    if (countEl) {
      countEl.textContent = `${toFarsiDigits(g.questSubmittedCount)} از ${toFarsiDigits(g.requiredSquadSize)} کارت`;
    }

    const squadListEl = document.getElementById('av-quest-squad-list');
    if (squadListEl) {
      squadListEl.innerHTML = renderSquadProgressItems(g.participants || [], state, escapeHtml);
    }

    const myCardBanner = document.getElementById('av-my-quest-banner');
    if (myCardBanner) {
      if (hasSubmitted) {
        myCardBanner.classList.remove('hidden');
        myCardBanner.innerHTML = `✅ کارت مخفیت ثبت شد: <strong>${g.viewerQuestCard === 'success' ? '🛡️ موفقیت ماموریت' : '💀 خرابکاری'}</strong> — منتظر بقیه اعضای تیم...`;
      } else {
        myCardBanner.classList.add('hidden');
      }
    }

    // Patch quest card buttons IN-PLACE!
    document.querySelectorAll('[data-av-quest]').forEach((btn) => {
      const val = btn.getAttribute('data-av-quest');
      if (hasSubmitted) {
        btn.disabled = true;
        btn.classList.toggle('selected', val === g.viewerQuestCard);
      } else if (val === 'fail' && !g.viewerCanPlayFail) {
        btn.disabled = true;
        btn.classList.remove('selected');
      } else {
        btn.disabled = false;
        btn.classList.remove('selected');
      }
    });

    const forceNote = document.getElementById('av-force-quest-warn');
    if (forceNote) {
      forceNote.classList.toggle('hidden', !g.squadHasOfflinePending);
    }
  }

  function renderQuestAction(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'quest_action')) {
      patchQuestAction(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const participants = g.participants || [];
    const hasSubmitted = g.viewerQuestCard === 'success' || g.viewerQuestCard === 'fail';

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="quest_action">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderQuestBoard(g, ctx)}
        ${renderHoldToPeekCard(g, ctx, { compact: true })}

        ${
          g.viewerInSquad
            ? `
          <section class="card av-quest-action-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>⚔️ تو عضو تیم ماموریت ${toFarsiDigits(g.questNumber)} هستی!</span>
              ${
                g.currentFailsNeeded >= 2
                  ? '<span class="av-mini-badge warn">۲×❌ برای شکست</span>'
                  : ''
              }
            </div>

            <div class="av-quest-guide ${g.viewerCanPlayFail ? 'evil' : 'good'}">
              <div class="av-quest-guide-text">
                ${
                  g.viewerCanPlayFail
                    ? '🔴 تو عضو تیم بد هستی! می‌تونی «💀 خرابکاری» بزنی تا ماموریت شکست بخوره، یا «🛡️ موفقیت» بزنی تا شک کسی نیفته روت و بعداً خیانت کنی. کارت‌ها کاملاً ناشناس و قاطی نمایش داده می‌شن.'
                    : '🔵 تو عضو تیم خوب هستی و فقط می‌تونی کارت «🛡️ موفقیت» بزنی. همه کارت‌های این ماموریت قاطی و ناشناس نمایش داده می‌شن.'
                }
              </div>
              <div class="av-quest-fails-callout ${g.currentFailsNeeded >= 2 ? 'two-fails' : ''}">
                ${
                  g.currentFailsNeeded >= 2
                    ? '⚠️ در این ماموریت برای شکست، حداقل <strong>۲ کارت خرابکاری</strong> لازمه!'
                    : '⚠️ در این ماموریت حتی <strong>۱ کارت خرابکاری</strong> کل ماموریت رو شکست می‌ده!'
                }
              </div>
            </div>

            <div id="av-my-quest-banner" class="av-my-vote-banner ${hasSubmitted ? '' : 'hidden'}">
              ${
                hasSubmitted
                  ? `✅ کارت مخفیت ثبت شد: <strong>${g.viewerQuestCard === 'success' ? '🛡️ موفقیت ماموریت' : '💀 خرابکاری'}</strong> — منتظر بقیه اعضای تیم...`
                  : ''
              }
            </div>

            <div class="av-quest-cards-grid">
              <button
                type="button"
                class="av-quest-card-btn success ${hasSubmitted && g.viewerQuestCard === 'success' ? 'selected' : ''}"
                data-av-quest="success"
                ${hasSubmitted ? 'disabled' : ''}
              >
                <span class="av-quest-big-icon">🛡️</span>
                <span class="av-quest-card-title">موفقیت ماموریت</span>
                <span class="av-quest-card-hint">همکاری برای پیروزی ماموریت</span>
              </button>

              <button
                type="button"
                class="av-quest-card-btn fail ${!g.viewerCanPlayFail ? 'locked-good' : ''} ${hasSubmitted && g.viewerQuestCard === 'fail' ? 'selected' : ''}"
                data-av-quest="fail"
                ${hasSubmitted || !g.viewerCanPlayFail ? 'disabled' : ''}
              >
                <span class="av-quest-big-icon">${g.viewerCanPlayFail ? '💀' : '🔒'}</span>
                <span class="av-quest-card-title">خرابکاری</span>
                <span class="av-quest-card-hint">
                  ${g.viewerCanPlayFail ? 'تخریب مخفیانه ماموریت' : 'تیم خوب فقط موفقیت می‌زنه'}
                </span>
              </button>
            </div>
          </section>
        `
            : `
          <section class="card av-quest-wait-card">
            <div style="font-size: 2.3rem; margin-bottom: 6px;">🤫</div>
            <div style="font-size: 1.08rem; font-weight: 900; margin-bottom: 6px;">
              ماموریت ${toFarsiDigits(g.questNumber)} در حال اجراست...
            </div>
            <div style="font-size: 0.86rem; color: #e2e8f0; line-height: 1.65;">
              فقط اعضای تیم انتخاب‌شده هر کدوم مخفیانه ۱ کارت می‌زنن (موفقیت یا خرابکاری) — بعد همه کارت‌ها قاطی و ناشناس نمایش داده می‌شن!
            </div>
            <div class="av-quest-fails-callout ${g.currentFailsNeeded >= 2 ? 'two-fails' : ''}" style="margin-top: 10px;">
              ${
                g.currentFailsNeeded >= 2
                  ? '⚠️ در این ماموریت برای شکست، حداقل <strong>۲ کارت خرابکاری</strong> لازمه!'
                  : '⚠️ در این ماموریت حتی <strong>۱ کارت خرابکاری</strong> کل ماموریت رو شکست می‌ده!'
              }
            </div>
          </section>
        `
        }

        <section class="card">
          <div class="card-title">
            <span>⚔️ اعضای تیم این ماموریت</span>
            <span id="av-quest-count" style="font-size: 0.82rem; color: var(--text-muted);">
              ${toFarsiDigits(g.questSubmittedCount)} از ${toFarsiDigits(g.requiredSquadSize)} کارت
            </span>
          </div>
          <div id="av-quest-squad-list" class="sc-player-list">
            ${renderSquadProgressItems(participants, state, escapeHtml)}
          </div>
        </section>

        ${
          isHost
            ? `
          <section class="card av-host-bar">
            <div id="av-force-quest-warn" class="av-offline-warn ${g.squadHasOfflinePending ? '' : 'hidden'}" style="margin-bottom: 10px;">
              ⚠️ یکی از اعضای تیم آفلاین شده! می‌تونی با دکمه زیر ماموریت رو تکمیل کنی (غایب‌ها موفقیت ثبت می‌شن).
            </div>
            <div class="row">
              <button id="btn-av-force-quest" type="button" class="btn btn-accent btn-sm grow" style="min-height: 46px;">
                ⚡ تکمیل ماموریت (موفقیت برای غایب)
              </button>
              <button id="btn-av-back-lobby" type="button" class="btn btn-danger btn-sm" style="min-height: 46px;">
                لابی
              </button>
            </div>
          </section>
        `
            : ''
        }
      </main>
      ${renderHistoryDrawerShell(g, ctx)}
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    bindHistoryDrawer();

    document.querySelectorAll('[data-av-quest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const card = btn.getAttribute('data-av-quest');
        ctx.ensureAudio();
        playAvSound(ctx, 'vote_lock');
        releasePeek();
        document.querySelectorAll('[data-av-quest]').forEach((b) => {
          b.disabled = true;
          b.classList.toggle('selected', b === btn);
        });
        ctx.sendWS({ type: 'av_quest_card', card });
      });
    });

    const forceBtn = document.getElementById('btn-av-force-quest');
    if (forceBtn) {
      forceBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        forceBtn.disabled = true;
        ctx.sendWS({ type: 'av_force_quest' });
      });
    }

    const backBtn = document.getElementById('btn-av-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 6: quest_reveal ---
  function renderQuestReveal(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'quest_reveal')) {
      patchSharedChrome(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastQuestResult;
    if (!res) return;

    const isHost = state.you === state.room.hostId;
    const canContinue = isHost || g.viewerIsLeader;
    const hostName = ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان';

    const nextLabel =
      res.nextAction === 'assassination'
        ? '🗡️ رفتن به مرحله شکار مرلین!'
        : res.nextAction === 'evil_wins' || res.nextAction === 'good_wins'
        ? '🏆 دیدن نتیجه نهایی بازی'
        : `➡️ ماموریت بعدی (ماموریت ${toFarsiDigits(res.questNumber + 1)})`;

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="quest_reveal">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderQuestBoard(g, ctx)}
        ${renderHoldToPeekCard(g, ctx, { compact: true })}

        <div class="av-result-banner tone-${res.passed ? 'good' : 'evil'}">
          <div class="av-result-emoji">${res.passed ? '🔵' : '🔴'}</div>
          <h2>
            ${res.passed ? `ماموریت ${toFarsiDigits(res.questNumber)} موفق شد!` : `ماموریت ${toFarsiDigits(res.questNumber)} شکست خورد!`}
          </h2>
          <p>
            🛡️ ${toFarsiDigits(res.successCount)} موفقیت &nbsp;•&nbsp; 💀 ${toFarsiDigits(res.failCount)} خرابکاری
            ${res.failsNeeded >= 2 ? ` (نیاز برای شکست: ${toFarsiDigits(res.failsNeeded)} خرابکاری)` : ''}
          </p>
        </div>

        <section class="card">
          <div class="card-title">
            <span>🃏 کارت‌های بر زده‌شده ماموریت (ناشناس)</span>
            <span style="font-size: 0.78rem; color: var(--text-muted);">${toFarsiDigits((res.cards || []).length)} کارت</span>
          </div>
          <div class="av-revealed-cards">
            ${(res.cards || [])
              .map(
                (c) => `
              <div class="av-revealed-card ${c}">
                <span class="av-revealed-card-icon">${c === 'success' ? '🛡️' : '💀'}</span>
                <span class="av-revealed-card-label">${c === 'success' ? 'موفقیت' : 'خرابکاری'}</span>
              </div>
            `
              )
              .join('')}
          </div>
          <div class="av-squad-chips" style="margin-top: 12px;">
            ${(res.squadUsernames || [])
              .map((u) => `<span class="av-squad-chip">⚔️ <span dir="ltr">@${escapeHtml(u)}</span></span>`)
              .join('')}
          </div>
        </section>

        ${
          canContinue
            ? `
          <button id="btn-av-next-quest" type="button" class="btn btn-green" style="min-height: 58px; font-size: 1.1rem;">
            ${nextLabel}
          </button>
          ${
            isHost
              ? '<button id="btn-av-back-lobby" type="button" class="btn btn-secondary btn-sm" style="width: 100%;">برگشت به لابی</button>'
              : ''
          }
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(hostName)}</span>) یا رهبر (<span dir="ltr">@${escapeHtml(res.leaderUsername)}</span>) برای ادامه...
          </div>
        `
        }
      </main>
      ${renderHistoryDrawerShell(g, ctx)}
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    bindHistoryDrawer();

    const nextBtn = document.getElementById('btn-av-next-quest');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playAvSound(ctx, 'tap');
        releasePeek();
        nextBtn.disabled = true;
        ctx.sendWS({ type: 'av_next_quest' });
      });
    }

    const backBtn = document.getElementById('btn-av-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 7: assassination (In-Place Patching preserves #av-peek-card & [data-av-assassin-pick]!) ---
  function patchAssassination(ctx) {
    const { state, escapeHtml } = ctx;
    const g = state.game;
    const a = g.assassination || {};

    patchSharedChrome(ctx);

    document.querySelectorAll('[data-av-assassin-pick]').forEach((btn) => {
      const pid = btn.getAttribute('data-av-assassin-pick');
      const isSelected = pid === a.previewTargetId;
      btn.classList.toggle('selected', isSelected);
      const badge = btn.querySelector('.av-pick-check');
      if (badge) badge.textContent = isSelected ? '🎯' : '○';
    });

    const confirmBtn = document.getElementById('btn-av-confirm-assassinate');
    if (confirmBtn) {
      if (a.previewTargetId && a.previewTargetUsername) {
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = `🗡️ تایید و ترور <span dir="ltr">@${escapeHtml(a.previewTargetUsername)}</span>!`;
      } else {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'اول یک نفر رو به عنوان مرلین انتخاب کن';
      }
    }

    const previewBanner = document.getElementById('av-assassin-live-preview');
    if (previewBanner) {
      if (a.previewTargetUsername) {
        previewBanner.innerHTML = `🎯 نشانه قاتل فعلاً روی <strong dir="ltr">@${escapeHtml(a.previewTargetUsername)}</strong> قفل شده...`;
      } else {
        previewBanner.textContent = '🤔 تیم بد در حال مشورت برای پیدا کردن مرلین است...';
      }
    }
  }

  function renderAssassination(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'assassination')) {
      patchAssassination(ctx);
      return;
    }

    const { state, escapeHtml } = ctx;
    const g = state.game;
    const a = g.assassination || {};
    const isHost = state.you === state.room.hostId;
    const participants = g.participants || [];
    const eligibleSet = new Set(a.eligibleTargetIds || []);
    const selectableTargets = a.viewerCanAssassinate
      ? participants.filter((p) => eligibleSet.has(p.id))
      : [];

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="assassination">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderQuestBoard(g, ctx)}
        ${renderHoldToPeekCard(g, ctx, { compact: true })}

        <div class="av-assassin-banner">
          <div style="font-size: 2.5rem; margin-bottom: 6px;">🗡️</div>
          <h2>آخرین شانس تیم بد: شکار مرلین!</h2>
          <p>
            تیم خوب ۳ ماموریت رو برد! اما اگه قاتل (<span dir="ltr">@${escapeHtml(a.assassinUsername || '')}</span>)
            بتونه <strong>🧙‍♂️ مرلین</strong> رو درست حدس بزنه، تیم بد برنده بازی می‌شه!
          </p>
          ${
            a.fallbackActive
              ? '<div class="av-offline-warn" style="margin-top: 10px;">⚠️ قاتل آفلاین شده — هم‌تیمی جایگزین (یا میزبان) می‌تونه حکم ترور رو ثبت کنه.</div>'
              : ''
          }
        </div>

        ${
          a.viewerCanAssassinate
            ? `
          <section class="card av-assassin-card">
            <div class="card-title">
              <span>🎯 به کی شلیک می‌کنی؟ (مرلین کیه؟)</span>
            </div>
            <div class="av-pick-grid">
              ${selectableTargets
                .map((p) => {
                  const isSelected = p.id === a.previewTargetId;
                  return `
                    <button
                      type="button"
                      class="av-pick-btn assassin-target ${isSelected ? 'selected' : ''}"
                      data-av-assassin-pick="${escapeHtml(p.id)}"
                    >
                      <span class="av-pick-left">
                        <span class="dot ${p.connected ? '' : 'off'}"></span>
                        <span dir="ltr" class="av-pick-name">@${escapeHtml(p.username)}</span>
                      </span>
                      <span class="av-pick-check">${isSelected ? '🎯' : '○'}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </section>

          <button
            id="btn-av-confirm-assassinate"
            type="button"
            class="btn btn-danger av-kill-btn"
            style="min-height: 58px; font-size: 1.08rem;"
            ${a.previewTargetId ? '' : 'disabled'}
          >
            ${
              a.previewTargetId && a.previewTargetUsername
                ? `🗡️ تایید و ترور <span dir="ltr">@${escapeHtml(a.previewTargetUsername)}</span>!`
                : 'اول یک نفر رو به عنوان مرلین انتخاب کن'
            }
          </button>
        `
            : `
          <section class="card" style="text-align: center;">
            <div id="av-assassin-live-preview" style="font-weight: 800; font-size: 1rem; color: #fecdd3; line-height: 1.7;">
              ${
                a.previewTargetUsername
                  ? `🎯 نشانه قاتل فعلاً روی <strong dir="ltr">@${escapeHtml(a.previewTargetUsername)}</strong> قفل شده...`
                  : '🤔 تیم بد در حال مشورت برای پیدا کردن مرلین است...'
              }
            </div>
            <div style="font-size: 0.82rem; color: var(--text-muted); margin-top: 8px;">
              تیم خوب نفس‌ها رو حبس کنین و چیزی لو ندین! 🤫
            </div>
          </section>
        `
        }

        ${
          isHost
            ? '<button id="btn-av-back-lobby" type="button" class="btn btn-secondary btn-sm" style="width: 100%;">برگشت به لابی</button>'
            : ''
        }
      </main>
      ${renderHistoryDrawerShell(g, ctx)}
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    bindHistoryDrawer();

    if (a.viewerCanAssassinate) {
      document.querySelectorAll('[data-av-assassin-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetId = btn.getAttribute('data-av-assassin-pick');
          ctx.ensureAudio();
          playAvSound(ctx, 'tap');
          ctx.sendWS({ type: 'av_assassin_preview', targetId });
        });
      });

      const confirmBtn = document.getElementById('btn-av-confirm-assassinate');
      if (confirmBtn) {
        confirmBtn.addEventListener('click', () => {
          const curTarget =
            ctx.state &&
            ctx.state.game &&
            ctx.state.game.assassination &&
            ctx.state.game.assassination.previewTargetId;
          if (!curTarget) return;
          ctx.ensureAudio();
          playAvSound(ctx, 'assassination');
          releasePeek();
          confirmBtn.disabled = true;
          ctx.sendWS({ type: 'av_assassinate', targetId: curTarget });
        });
      }
    }

    const backBtn = document.getElementById('btn-av-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 8: game_over ---
  function renderGameOver(container, ctx) {
    const { state, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const isGoodWin = g.winnerTeam === 'good';
    const cast = Array.isArray(g.fullCast) ? g.fullCast : [];
    const sortedCast = [...cast].sort(
      (a, b) => (a.team === g.winnerTeam ? -1 : 1) - (b.team === g.winnerTeam ? -1 : 1)
    );
    const a = g.assassination;
    const hostName = ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان';

    av.isPeeking = false;
    av.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-av-root="game_over">
        ${renderTopBar(g, ctx, { showHistoryBtn: false })}
        ${renderQuestBoard(g, ctx)}

        <div class="av-gameover-banner ${isGoodWin ? 'good' : 'evil'}">
          <div style="font-size: 3rem; margin-bottom: 6px;">${isGoodWin ? '🔵🏆' : '🔴🗡️'}</div>
          <h2>${escapeHtml(g.outcomeTitleFa || (isGoodWin ? 'پیروزی تیم خوب!' : 'پیروزی تیم بد!'))}</h2>
          <p>${escapeHtml(g.outcomeReasonFa || '')}</p>
          ${
            a && a.targetUsername
              ? `
            <div class="av-assassin-recap">
              🗡️ ترور: <span dir="ltr">@${escapeHtml(a.assassinatedByUsername || a.assassinUsername)}</span>
              روی <span dir="ltr">@${escapeHtml(a.targetUsername)}</span>
              (${a.targetRole ? `${escapeHtml(a.targetRole.emoji)} ${escapeHtml(a.targetRole.nameFa)}` : ''})
              — ${a.targetWasMerlin ? '🎯 مستقیم به مرلین خورد!' : '🛡️ اشتباه زد!'}
            </div>
          `
              : ''
          }
        </div>

        <section class="card">
          <div class="card-title">
            <span>🎭 افشای کامل نقش‌ها</span>
            <span style="font-size: 0.78rem; color: var(--text-muted);">⚔️ آوالون</span>
          </div>
          <div class="av-cast-list">
            ${sortedCast
              .map((p) => {
                const isMe = p.id === state.you;
                return `
                  <div class="av-cast-row ${p.team}">
                    <div class="av-cast-main">
                      <span class="av-cast-emoji">${escapeHtml(p.roleEmoji)}</span>
                      <div>
                        <div class="av-cast-name">
                          <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}
                        </div>
                        <div class="av-cast-role">
                          ${escapeHtml(p.roleNameFa)} • ${p.team === 'good' ? '🔵 تیم خوب' : '🔴 تیم بد'}
                        </div>
                      </div>
                    </div>
                    <span class="av-mini-badge ${p.won ? (p.team === 'good' ? 'good' : 'evil') : 'muted'}">
                      ${p.won ? '🏆 برنده' : 'بازنده'}
                    </span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        <section class="card">
          <div class="card-title">📜 تاریخچه کامل ماموریت‌ها</div>
          <div class="av-hist-list">${renderHistoryEntriesHtml(g, ctx)}</div>
        </section>

        ${
          isHost
            ? '<button id="btn-av-play-again" type="button" class="btn btn-green">🔄 برگشت به لابی</button>'
            : `<div class="card" style="text-align: center; color: #cbd5e1; font-weight: 700;">
                ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(hostName)}</span>) برای برگشت به لابی...
              </div>`
        }
        <button id="btn-av-home" type="button" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);

    const againBtn = document.getElementById('btn-av-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
    const homeBtn = document.getElementById('btn-av-home');
    if (homeBtn) {
      homeBtn.addEventListener('click', () => ctx.leaveToHome());
    }
  }

  function render(container, ctx) {
    const g = ctx && ctx.state && ctx.state.game;
    if (!g) return;
    if (g.phase === 'role_reveal') return renderRoleReveal(container, ctx);
    if (g.phase === 'team_proposal') return renderTeamProposal(container, ctx);
    if (g.phase === 'team_vote') return renderTeamVote(container, ctx);
    if (g.phase === 'vote_reveal') return renderVoteReveal(container, ctx);
    if (g.phase === 'quest_action') return renderQuestAction(container, ctx);
    if (g.phase === 'quest_reveal') return renderQuestReveal(container, ctx);
    if (g.phase === 'assassination') return renderAssassination(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.AvalonUI = {
    render,
    onStateUpdate,
    cleanup,
  };
})();
