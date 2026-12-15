(() => {
  const ROLE_META = {
    mayor: {
      title: 'شهردار',
      teamLabel: 'تیم خوب',
      emoji: '👑',
      theme: 'mayor',
      goal: 'به سوالای جمع حضوری بله و نه بگو و تایمر و نتیجه رو روی گوشی کنترل کن!',
    },
    merlin: {
      title: 'مرلین',
      teamLabel: 'تیم خوب',
      emoji: '🧙‍♂️',
      theme: 'merlin',
      goal: 'کلمه مخفی رو می‌دونی! با سوالای هوشمندانه و زیرپوستی جمع رو برسون به کلمه ولی لو نده مرلینی!',
    },
    werewolf: {
      title: 'گرگینه',
      teamLabel: 'تیم بد',
      emoji: '🐺',
      theme: 'werewolf',
      goal: 'کلمه رو می‌دونی! سعی کن جمع رو منحرف کنی تا وقت تموم شه — اگه کلمه پیدا شد، حواست باشه کی زیادی دقیق راهنمایی می‌کرد (مرلین)!',
    },
    villager: {
      title: 'شهروند',
      teamLabel: 'تیم خوب',
      emoji: '🏡',
      theme: 'villager',
      goal: 'کلمه رو نمی‌دونی! با سوالای بله/نه کلمه رو پیدا کن و حواست به رفتار مشکوک بقیه هم باشه!',
    },
  };

  const ww = {
    timerInterval: null,
    lastUrgentSecond: null,
    isPeeking: false,
    mayorWordHidden: false,
    activePhaseKey: null,
    renderedKey: null,
    lastConnHtml: '',
    lastLateJoinHtml: '',
  };

  function playWwSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'tap') {
      play(580, 0.08, 'triangle', 0.16, 0);
      play(760, 0.1, 'sine', 0.16, 0.06);
      if (navigator.vibrate) navigator.vibrate(28);
    } else if (kind === 'timer_start') {
      play(523.25, 0.09, 'triangle', 0.18, 0);
      play(783.99, 0.16, 'sine', 0.2, 0.08);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'timer_end') {
      play(440, 0.14, 'sawtooth', 0.17, 0);
      play(330, 0.18, 'sawtooth', 0.17, 0.14);
      play(260, 0.26, 'sawtooth', 0.18, 0.3);
      if (navigator.vibrate) navigator.vibrate([80, 45, 110]);
    } else if (kind === 'guessed') {
      play(523.25, 0.11, 'triangle', 0.22, 0);
      play(659.25, 0.11, 'triangle', 0.22, 0.09);
      play(783.99, 0.13, 'triangle', 0.24, 0.18);
      play(1046.5, 0.3, 'sine', 0.26, 0.28);
      if (navigator.vibrate) navigator.vibrate([50, 35, 80]);
    } else if (kind === 'tick') {
      play(760, 0.05, 'sine', 0.1, 0);
    } else if (kind === 'reveal_good') {
      play(523.25, 0.12, 'sine', 0.22, 0);
      play(659.25, 0.12, 'sine', 0.22, 0.1);
      play(783.99, 0.15, 'sine', 0.24, 0.2);
      play(1046.5, 0.32, 'triangle', 0.25, 0.32);
      if (navigator.vibrate) navigator.vibrate([45, 35, 70]);
    } else if (kind === 'reveal_evil') {
      play(330, 0.14, 'sawtooth', 0.16, 0);
      play(311.13, 0.16, 'sawtooth', 0.17, 0.14);
      play(220, 0.34, 'sawtooth', 0.19, 0.3);
      if (navigator.vibrate) navigator.vibrate([100, 50, 120]);
    }
  }

  function stopTimerLoop() {
    if (ww.timerInterval !== null) {
      clearInterval(ww.timerInterval);
      ww.timerInterval = null;
    }
  }

  function releasePeek() {
    if (!ww.isPeeking) return;
    ww.isPeeking = false;
    const el = document.getElementById('ww-peek-card');
    if (el) el.classList.remove('peeking');
  }

  // Global couch-safe release listeners so releasing anywhere ALWAYS hides secret role/word immediately
  window.addEventListener('pointerup', releasePeek, { passive: true });
  window.addEventListener('pointercancel', releasePeek, { passive: true });
  window.addEventListener('touchend', releasePeek, { passive: true });
  window.addEventListener('touchcancel', releasePeek, { passive: true });
  window.addEventListener('blur', releasePeek, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releasePeek();
  });

  function cleanup() {
    stopTimerLoop();
    ww.isPeeking = false;
    ww.mayorWordHidden = false;
    ww.lastUrgentSecond = null;
    ww.activePhaseKey = null;
    ww.renderedKey = null;
    ww.lastConnHtml = '';
    ww.lastLateJoinHtml = '';
  }

  function formatMMSS(sec, toFarsiDigits) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    const pad = rem < 10 ? `0${rem}` : String(rem);
    return toFarsiDigits(`${mins}:${pad}`);
  }

  function formatMinutesFa(mins, toFarsiDigits) {
    const n = Number(mins);
    if (n === 1.5) return '۱:۳۰ دقیقه';
    return `${toFarsiDigits(n)} دقیقه`;
  }

  function getRoleMeta(role) {
    return ROLE_META[role] || ROLE_META.villager;
  }

  function isTimedPhase(phase) {
    return phase === 'questioning' || phase === 'hunt_merlin' || phase === 'hunt_werewolf';
  }

  function buildRenderedKey(ctx) {
    const r = (ctx && ctx.state && ctx.state.room) || {};
    const g = (ctx && ctx.state && ctx.state.game) || {};
    const isHost = Boolean(ctx && ctx.state && ctx.state.you === r.hostId);
    const wordKey = g.secretWord && g.secretWord.word ? g.secretWord.word : '';
    return [
      r.code || '',
      g.roundNumber || 0,
      g.phase || '',
      g.viewerRole || '',
      Boolean(g.viewerIsMayor),
      Boolean(g.viewerIsParticipant),
      Boolean(g.viewerCanConfirm),
      isHost,
      wordKey,
    ].join(':');
  }

  function canPatchCurrentDom(container, ctx, expectedPhase) {
    const nextKey = buildRenderedKey(ctx);
    if (ww.renderedKey !== nextKey) return false;
    const rootEl = container && typeof container.querySelector === 'function'
      ? container.querySelector('[data-ww-root]')
      : null;
    return Boolean(rootEl && rootEl.getAttribute('data-ww-root') === expectedPhase);
  }

  function patchSharedChrome(ctx) {
    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(document);
    }

    const connSlot = document.getElementById('ww-conn-slot');
    if (connSlot) {
      const nextConnHtml = ctx.renderConnectionPill();
      if (nextConnHtml !== ww.lastConnHtml) {
        ww.lastConnHtml = nextConnHtml;
        connSlot.innerHTML = nextConnHtml;
      }
    }

    const lateJoinSlot = document.getElementById('ww-late-join-slot');
    if (lateJoinSlot) {
      const nextLateJoinHtml = ctx.renderLateJoinOverlays();
      if (nextLateJoinHtml !== ww.lastLateJoinHtml) {
        ww.lastLateJoinHtml = nextLateJoinHtml;
        lateJoinSlot.innerHTML = nextLateJoinHtml;
        ctx.bindLateJoinHandlers();
      }
    }
  }

  function onStateUpdate(prevPhase, nextState, ctx) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'werewords-insider') {
      cleanup();
      return;
    }

    const phaseKey = `${g.roundNumber}:${g.phase}`;
    if (ww.activePhaseKey !== phaseKey) {
      ww.activePhaseKey = phaseKey;
      ww.isPeeking = false;
      ww.lastUrgentSecond = null;
      if (g.phase === 'mayor_pick' || g.phase === 'questioning') {
        ww.mayorWordHidden = false;
      }
    }

    if (!isTimedPhase(g.phase)) {
      stopTimerLoop();
    }

    // Local-only phase transition SFX
    if (prevPhase !== g.phase) {
      if (g.phase === 'questioning') {
        playWwSound(ctx, 'timer_start');
      } else if (g.phase === 'mayor_confirm_word' || g.phase === 'mayor_confirm_hunt') {
        playWwSound(ctx, 'timer_end');
      } else if (g.phase === 'hunt_merlin') {
        playWwSound(ctx, 'guessed');
      } else if (g.phase === 'hunt_werewolf') {
        playWwSound(ctx, 'timer_start');
      } else if (g.phase === 'round_reveal' && g.lastRoundResult) {
        playWwSound(ctx, g.lastRoundResult.bannerTone === 'good' ? 'reveal_good' : 'reveal_evil');
      } else if (g.phase === 'game_over') {
        playWwSound(ctx, 'reveal_good');
      }
    }
  }

  function startTimerLoop(ctx, urgentThresholdSec = 15) {
    stopTimerLoop();
    const g = ctx.state.game;
    if (!g || !g.phaseEndsAt) return;

    const tick = () => {
      const cur = ctx.state.game;
      if (!cur || cur.gameType !== 'werewords-insider' || !cur.phaseEndsAt) {
        stopTimerLoop();
        return;
      }
      const nowServer = Date.now() + (ctx.state.serverOffsetMs || 0);
      const remSec = Math.max(0, Math.ceil((cur.phaseEndsAt - nowServer) / 1000));
      const formatted = formatMMSS(remSec, ctx.toFarsiDigits);
      const isUrgent = remSec <= urgentThresholdSec;

      const pillEl = document.getElementById('ww-live-timer');
      if (pillEl) {
        pillEl.textContent = `⏱ ${formatted}`;
        pillEl.classList.toggle('urgent', isUrgent);
      }
      const bigEl = document.getElementById('ww-big-timer');
      if (bigEl) {
        bigEl.textContent = formatted;
        bigEl.classList.toggle('urgent', isUrgent);
      }
      if (remSec > 0 && remSec <= 5 && ww.lastUrgentSecond !== remSec) {
        ww.lastUrgentSecond = remSec;
        playWwSound(ctx, 'tick');
      }
    };

    tick();
    ww.timerInterval = setInterval(tick, 250);
  }

  function renderHoldToPeekCard(g, ctx, { compact = false } = {}) {
    const { escapeHtml } = ctx;
    if (!g.viewerIsParticipant || !g.viewerRole) {
      return `
        <div class="ww-spectator-pill">
          🍿 شما در این دور تماشاچی هستید — از دور بعدی وارد بازی می‌شی!
        </div>
      `;
    }

    const meta = getRoleMeta(g.viewerRole);
    const hasWord = Boolean(g.secretWord && g.secretWord.word);
    const allies = Array.isArray(g.viewerAllies) ? g.viewerAllies : [];
    const alliesLabel =
      g.viewerRole === 'werewolf'
        ? '🐺 هم‌تیمی گرگینه:'
        : g.viewerRole === 'merlin'
        ? '🧙‍♂️ مرلین دیگر:'
        : '';

    // Fail-safe: NEVER render with `.peeking` class on initial/full mount
    return `
      <div
        id="ww-peek-card"
        class="ww-peek-card theme-${meta.theme} ${compact ? 'compact' : ''}"
        role="button"
        tabindex="0"
        aria-label="نگه دار برای دیدن نقش مخفی"
      >
        <div class="ww-peek-locked">
          <div class="ww-peek-eye">${compact ? '👁️' : '🫣'}</div>
          <div class="ww-peek-prompt">
            ${compact ? 'نگه دار برای دیدن نقش و کلمه مخفی' : 'انگشتت رو اینجا نگه دار برای دیدن نقشت'}
          </div>
          <div class="ww-peek-sub">تا دستت رو برداری دوباره مخفی می‌شه 🤫</div>
        </div>

        <div class="ww-peek-secret">
          <div class="ww-role-badge theme-${meta.theme}">
            <span>${meta.emoji} ${meta.title}</span>
            <span class="ww-role-team">${meta.teamLabel}</span>
          </div>

          ${
            hasWord
              ? `
            <div class="ww-secret-word-box">
              <div class="ww-secret-word-label">
                ${escapeHtml(g.secretWord.categoryEmoji || '🔑')} کلمه مخفی (${escapeHtml(g.secretWord.categoryName || '')})
              </div>
              <div class="ww-secret-word-val">${escapeHtml(g.secretWord.word)}</div>
            </div>
          `
              : `
            <div class="ww-secret-word-box hidden-word">
              <div class="ww-secret-word-val" style="font-size: 1.02rem;">🔒 کلمه مخفی برات پنهانه!</div>
            </div>
          `
          }

          ${
            allies.length > 0
              ? `
            <div class="ww-allies-box">
              <span>${alliesLabel}</span>
              <span dir="ltr" class="ww-allies-names">${allies.map((a) => `@${escapeHtml(a.username)}`).join('، ')}</span>
            </div>
          `
              : ''
          }

          <div class="ww-goal-box">
            <strong>🎯 هدفت:</strong> ${meta.goal}
          </div>
        </div>
      </div>
    `;
  }

  function bindHoldToPeek() {
    const el = document.getElementById('ww-peek-card');
    if (!el) return;

    const startPeek = (e) => {
      if (e && e.cancelable) e.preventDefault();
      ww.isPeeking = true;
      el.classList.add('peeking');
      if (navigator.vibrate) navigator.vibrate(15);
    };

    const endPeek = () => {
      ww.isPeeking = false;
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

  function renderTopBar(g, ctx, { showTimer = false, urgentThreshold = 15, badgeText = null } = {}) {
    const { state, toFarsiDigits } = ctx;
    let timerHtml = '';
    if (showTimer && g.phaseEndsAt) {
      const nowServer = Date.now() + (state.serverOffsetMs || 0);
      const remSec = Math.max(0, Math.ceil((g.phaseEndsAt - nowServer) / 1000));
      timerHtml = `<span id="ww-live-timer" class="pill ww-timer-pill ${remSec <= urgentThreshold ? 'urgent' : ''}">⏱ ${formatMMSS(remSec, toFarsiDigits)}</span>`;
    }
    const connHtml = ctx.renderConnectionPill();
    ww.lastConnHtml = connHtml;
    const topControls =
      typeof ctx.renderRoomTopControls === 'function'
        ? ctx.renderRoomTopControls(`<span id="ww-conn-slot">${connHtml}</span>`)
        : '';
    return `
      ${topControls}
      <div class="row" style="justify-content: space-between; flex-wrap: wrap;">
        <span class="pill">${badgeText || `🐺 گرگینه کلمات • دور ${toFarsiDigits(g.roundNumber)} از ${toFarsiDigits(g.totalRounds)}`}</span>
        ${timerHtml ? `<div class="row" style="gap: 8px;">${timerHtml}</div>` : ''}
      </div>
    `;
  }

  function renderLateJoinSlot(ctx) {
    const html = ctx.renderLateJoinOverlays();
    ww.lastLateJoinHtml = html;
    return `<div id="ww-late-join-slot">${html}</div>`;
  }

  function renderReadyListItems(participants, state, escapeHtml) {
    return participants
      .map((p) => {
        const isMe = p.id === state.you;
        return `
          <div class="sc-player-row ${p.ready ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
            <div class="player-name">
              <span class="dot ${p.connected ? '' : 'off'}"></span>
              <span>
                <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.isMayor ? ' 👑 شهردار' : ''}
              </span>
            </div>
            <span class="sc-ready-pill ${p.ready ? 'yes' : 'no'}">
              ${p.ready ? '✅ نقشش رو دید' : '👀 در حال دیدن نقش'}
            </span>
          </div>
        `;
      })
      .join('');
  }

  function patchRoleReveal(ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const participants = g.participants || [];
    const allReady = g.totalParticipants > 0 && g.readyCount >= g.totalParticipants;

    patchSharedChrome(ctx);

    const readyCountEl = document.getElementById('ww-ready-count');
    if (readyCountEl) {
      readyCountEl.textContent = `${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)} نفر`;
    }

    const readyListEl = document.getElementById('ww-ready-list');
    if (readyListEl) {
      readyListEl.innerHTML = renderReadyListItems(participants, state, escapeHtml);
    }

    const readyBtn = document.getElementById('btn-ww-ready');
    if (readyBtn) {
      if (g.viewerReady) {
        readyBtn.disabled = true;
        readyBtn.className = 'card ww-ready-wait';
        readyBtn.textContent = `✅ نقشت رو دیدی! (${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)} نفر نقششون رو دیدن)`;
      } else {
        readyBtn.disabled = false;
        readyBtn.className = 'btn btn-secondary';
        readyBtn.textContent = '✅ نقشم رو دیدم';
      }
    }

    const startCardEl = document.getElementById('ww-start-clock-card');
    if (startCardEl) {
      startCardEl.classList.toggle('all-ready', allReady);
    }

    const startNoteEl = document.getElementById('ww-start-clock-note');
    if (startNoteEl) {
      startNoteEl.textContent = allReady
        ? '🎉 همه نقششون رو دیدن! هر وقت چشم‌ها بالا بود تایمر رو شروع کن:'
        : `👀 ${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)} نفر نقششون رو دیدن`;
    }

    const startBtn = document.getElementById('btn-ww-start-questioning');
    if (startBtn) {
      startBtn.classList.toggle('btn-green', allReady);
      startBtn.classList.toggle('btn-primary', !allReady);
    }
  }

  // --- Phase 1: Mayor Pick (5 words from 5 distinct categories + 1 refresh) ---
  function renderMayorPick(container, ctx) {
    const { state, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const isMayor = Boolean(g.viewerIsMayor);

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="mayor_pick">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="ww-phase-header">
          <div class="ww-phase-title">👑 انتخاب کلمه مخفی</div>
          <div class="ww-phase-sub">
            ${
              isMayor
                ? 'تو شهردار این دوری! یکی از ۵ کلمه زیر (از ۵ دسته مختلف) رو انتخاب کن تا بقیه با سوالای بله/نه پیداش کنن.'
                : `👑 <span dir="ltr">@${escapeHtml(g.mayorUsername)}</span> شهردار این دوره و داره کلمه مخفی رو انتخاب می‌کنه...`
            }
          </div>
        </div>

        ${
          isMayor
            ? `
          <section class="card">
            <div class="card-title" style="margin-bottom: 10px;">
              <span>📚 کلمه این دور رو انتخاب کن</span>
              <span style="font-size: 0.78rem; color: var(--text-muted);">🎲 ۵ دسته مختلف</span>
            </div>

            <div class="ww-word-choices">
              ${(g.candidateWords || [])
                .map(
                  (w, idx) => `
                <button type="button" class="ww-word-choice-btn" data-ww-pick="${idx}">
                  <span class="ww-word-cat">${escapeHtml(w.categoryEmoji || '🔑')} ${escapeHtml(w.categoryName || '')}</span>
                  <span class="ww-word-main">${escapeHtml(w.word)}</span>
                </button>
              `
                )
                .join('')}
            </div>

            <div style="height: 12px;"></div>
            <button
              id="btn-ww-reroll"
              type="button"
              class="btn btn-secondary"
              ${g.rerollsRemaining <= 0 ? 'disabled' : ''}
            >
              ${
                g.rerollsRemaining > 0
                  ? '🎲 ۵ کلمه جدید (۱ بار فرصت تغییر)'
                  : '🎲 فرصت تغییر کلمات استفاده شد'
              }
            </button>
          </section>
        `
            : `
          <section class="card ww-wait-spotlight">
            <div style="font-size: 2.6rem; margin-bottom: 6px;">👑</div>
            <div style="font-size: 1.15rem; font-weight: 900;">
              منتظر انتخاب شهردار (<span dir="ltr" style="color:#fde047;">@${escapeHtml(g.mayorUsername)}</span>)
            </div>
            <div style="font-size: 0.88rem; color: var(--text-muted); margin-top: 8px; line-height: 1.6;">
              ${
                g.mayorConnected === false
                  ? `<span style="color:#fde68a; font-weight:700;">⚠️ شهردار الان آفلاینه — میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) می‌تونه با دکمه زیر شهردار رو عوض کنه!</span>`
                  : 'به‌محض انتخاب کلمه، هر کس مخفیانه نقش خودش رو روی گوشیش می‌بینه — نیازی به چشم‌بستن نیست! 🤫'
              }
            </div>
          </section>
        `
        }

        ${
          isHost
            ? `
          <div class="row">
            <button
              id="btn-ww-rotate-mayor"
              type="button"
              class="btn ${g.mayorConnected === false ? 'btn-accent' : 'btn-secondary'} btn-sm grow"
              style="min-height: 44px;"
            >
              🔄 تعویض شهردار
            </button>
            <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="min-height: 44px;">
              لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    document.querySelectorAll('[data-ww-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'tap');
        ctx.sendWS({ type: 'ww_pick_word', wordIndex: Number(btn.dataset.wwPick) });
      });
    });

    const rerollBtn = document.getElementById('btn-ww-reroll');
    if (rerollBtn) {
      rerollBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'ww_reroll_words' });
      });
    }

    const rotateBtn = document.getElementById('btn-ww-rotate-mayor');
    if (rotateBtn) {
      rotateBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'tap');
        ctx.sendWS({ type: 'ww_rotate_mayor' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 2: Role Reveal (Explicit Mayor/Host Start + In-Place Patching!) ---
  function renderRoleReveal(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'role_reveal')) {
      patchRoleReveal(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const isMayor = Boolean(g.viewerIsMayor);
    const canStartClock = isMayor || isHost;
    const participants = g.participants || [];
    const allReady = g.totalParticipants > 0 && g.readyCount >= g.totalParticipants;

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="role_reveal">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="ww-phase-header">
          <div class="ww-phase-title">🤫 دیدن نقش مخفی</div>
          <div class="ww-phase-sub">
            مراقب باش بغل‌دستیت صفحه گوشیت رو نبینه! انگشتت رو نگه دار تا نقشت باز شه و بعد دکمه آماده رو بزن.
          </div>
        </div>

        ${renderHoldToPeekCard(g, ctx, { compact: false })}

        ${
          g.viewerIsParticipant
            ? `
          <button
            id="btn-ww-ready"
            type="button"
            class="${g.viewerReady ? 'card ww-ready-wait' : 'btn btn-secondary'}"
            style="min-height: 54px; font-size: 1.05rem; width: 100%;"
            ${g.viewerReady ? 'disabled' : ''}
          >
            ${
              g.viewerReady
                ? `✅ نقشت رو دیدی! (${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)} نفر نقششون رو دیدن)`
                : '✅ نقشم رو دیدم'
            }
          </button>
        `
            : ''
        }

        ${
          canStartClock
            ? `
          <section id="ww-start-clock-card" class="card ww-start-clock-card ${allReady ? 'all-ready' : ''}">
            <div id="ww-start-clock-note" class="ww-start-clock-meta">
              ${
                allReady
                  ? '🎉 همه نقششون رو دیدن! هر وقت چشم‌ها بالا بود تایمر رو شروع کن:'
                  : `👀 ${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)} نفر نقششون رو دیدن`
              }
            </div>
            <button
              id="btn-ww-start-questioning"
              type="button"
              class="btn ${allReady ? 'btn-green' : 'btn-primary'}"
              style="min-height: 58px; font-size: 1.1rem;"
            >
              ▶️ شروع تایمر سوال و جواب (${formatMinutesFa(g.questionMinutes, toFarsiDigits)})
            </button>
          </section>
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر شهردار (<span dir="ltr">@${escapeHtml(g.mayorUsername)}</span>) برای شروع تایمر سوال و جواب...
          </div>
        `
        }

        <section class="card">
          <div class="card-title">
            <span>👥 وضعیت دیدن نقش‌ها</span>
            <span id="ww-ready-count" style="font-size: 0.82rem; color: var(--text-muted);">
              ${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)} نفر
            </span>
          </div>
          <div id="ww-ready-list" class="sc-player-list">
            ${renderReadyListItems(participants, state, escapeHtml)}
          </div>
        </section>

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="width: 100%; min-height: 44px;">
              برگشت به لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();

    const readyBtn = document.getElementById('btn-ww-ready');
    if (readyBtn) {
      readyBtn.addEventListener('click', () => {
        if (readyBtn.disabled) return;
        ctx.ensureAudio();
        playWwSound(ctx, 'tap');
        readyBtn.disabled = true;
        ctx.sendWS({ type: 'ww_ready' });
      });
    }

    const startBtn = document.getElementById('btn-ww-start-questioning');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        startBtn.disabled = true;
        ctx.sendWS({ type: 'ww_start_questioning' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 3: In-Person Questioning (Pure Synced Timer + In-Place Patching!) ---
  function renderQuestioning(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'questioning')) {
      patchSharedChrome(ctx);
      if (ww.timerInterval === null) startTimerLoop(ctx, 30);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const isMayor = Boolean(g.viewerIsMayor);
    const canStopClock = isMayor || isHost;
    const nowServer = Date.now() + (state.serverOffsetMs || 0);
    const remSec = g.phaseEndsAt ? Math.max(0, Math.ceil((g.phaseEndsAt - nowServer) / 1000)) : 0;

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="questioning">
        ${renderTopBar(g, ctx, { showTimer: true, urgentThreshold: 30 })}
        ${renderLateJoinSlot(ctx)}

        <div class="ww-phase-header">
          <div class="ww-phase-title">💬 وقت سوال و جواب حضوریه!</div>
          <div class="ww-phase-sub">
            ${
              isMayor
                ? 'به سوالای جمع حضوری با بله و نه جواب بده؛ هر وقت کلمه پیدا شد دکمه پایان زمان رو بزن!'
                : `با سوال‌های بله/نه از <strong dir="ltr" style="color:#fde047;">@${escapeHtml(g.mayorUsername)}</strong> کلمه مخفی رو پیدا کنین!`
            }
          </div>
        </div>

        ${
          isMayor
            ? `
          <section class="card ww-mayor-word-card">
            <div class="row" style="justify-content: space-between; margin-bottom: 6px;">
              <span style="font-size: 0.82rem; color: #fde68a; font-weight: 700;">
                ${escapeHtml(g.secretWord?.categoryEmoji || '🔑')} کلمه مخفی این دور (${escapeHtml(g.secretWord?.categoryName || '')})
              </span>
              <button id="btn-ww-toggle-word" type="button" class="btn btn-secondary btn-sm" style="min-height: 32px; padding: 4px 10px;">
                ${ww.mayorWordHidden ? '👁️ نمایش کلمه' : '🙈 مخفی کن'}
              </button>
            </div>
            <div id="ww-mayor-word-val" class="ww-mayor-word-val ${ww.mayorWordHidden ? 'masked' : ''}">
              ${ww.mayorWordHidden ? '••••••••' : escapeHtml(g.secretWord?.word || '')}
            </div>
          </section>
        `
            : ''
        }

        <section class="card ww-big-clock-card">
          <div class="ww-big-clock-label">⏱ زمان باقی‌مانده برای پیدا کردن کلمه</div>
          <div id="ww-big-timer" class="ww-big-clock-num ${remSec <= 30 ? 'urgent' : ''}">
            ${formatMMSS(remSec, toFarsiDigits)}
          </div>
          <div class="ww-big-clock-sub">
            👑 شهردار: <strong dir="ltr" style="color:#fde68a;">@${escapeHtml(g.mayorUsername)}</strong>
          </div>
        </section>

        ${
          canStopClock
            ? `
          <button id="btn-ww-end-questioning" type="button" class="btn btn-green" style="min-height: 58px; font-size: 1.08rem;">
            ⏹️ پایان زمان (بزنیم بریم نتیجه)
          </button>
        `
            : ''
        }

        ${!isMayor ? renderHoldToPeekCard(g, ctx, { compact: true }) : ''}

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="width: 100%; min-height: 44px;">
              برگشت به لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    if (!isMayor) bindHoldToPeek();
    startTimerLoop(ctx, 30);

    const toggleWordBtn = document.getElementById('btn-ww-toggle-word');
    if (toggleWordBtn) {
      toggleWordBtn.addEventListener('click', () => {
        ww.mayorWordHidden = !ww.mayorWordHidden;
        toggleWordBtn.textContent = ww.mayorWordHidden ? '👁️ نمایش کلمه' : '🙈 مخفی کن';
        const wordValEl = document.getElementById('ww-mayor-word-val');
        if (wordValEl) {
          wordValEl.classList.toggle('masked', ww.mayorWordHidden);
          wordValEl.textContent = ww.mayorWordHidden
            ? '••••••••'
            : (ctx.state.game && ctx.state.game.secretWord && ctx.state.game.secretWord.word) || '';
        }
      });
    }

    const endBtn = document.getElementById('btn-ww-end-questioning');
    if (endBtn) {
      endBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        endBtn.disabled = true;
        ctx.sendWS({ type: 'ww_end_questioning' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 4: Mayor Confirm Word (2-button IRL result check + In-Place Patching!) ---
  function renderMayorConfirmWord(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'mayor_confirm_word')) {
      patchSharedChrome(ctx);
      return;
    }

    const { state, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const canConfirm = Boolean(g.viewerCanConfirm);

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="mayor_confirm_word">
        ${renderTopBar(g, ctx, { badgeText: '👑 تایید کلمه مخفی' })}
        ${renderLateJoinSlot(ctx)}

        ${
          canConfirm
            ? `
          <div class="ww-phase-header">
            <div class="ww-phase-title">⏱️ پایان پرسش و پاسخ</div>
            <div class="ww-phase-sub">
              آیا جمع کلمه مخفی («<strong style="color:#fde047;">${escapeHtml(g.secretWord?.word || '')}</strong>») رو درست حدس زدن؟
            </div>
          </div>

          <section class="card ww-confirm-card">
            <div class="ww-confirm-word-pill">
              ${escapeHtml(g.secretWord?.categoryEmoji || '🔑')} ${escapeHtml(g.secretWord?.word || '')}
            </div>
            <div class="ww-confirm-actions">
              <button id="btn-ww-word-yes" type="button" class="btn btn-green ww-confirm-btn">
                ✅ بله، درست حدس زدن!
              </button>
              <button id="btn-ww-word-no" type="button" class="btn btn-danger ww-confirm-btn">
                ❌ نه، نتونستن حدس بزنن!
              </button>
            </div>
          </section>
        `
            : `
          <section class="card ww-wait-spotlight">
            <div style="font-size: 2.6rem; margin-bottom: 6px;">👑</div>
            <div style="font-size: 1.12rem; font-weight: 900;">
              منتظر تایید شهردار (<span dir="ltr" style="color:#fde047;">@${escapeHtml(g.mayorUsername)}</span>)
            </div>
            <div style="font-size: 0.88rem; color: var(--text-muted); margin-top: 8px; line-height: 1.6;">
              شهردار الان ثبت می‌کنه که آیا جمع کلمه مخفی رو درست حدس زد یا نه...
            </div>
          </section>

          ${renderHoldToPeekCard(g, ctx, { compact: true })}
        `
        }

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="width: 100%; min-height: 44px;">
              برگشت به لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    if (!canConfirm) bindHoldToPeek();

    const yesBtn = document.getElementById('btn-ww-word-yes');
    if (yesBtn) {
      yesBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'tap');
        yesBtn.disabled = true;
        ctx.sendWS({ type: 'ww_confirm_word', guessed: true });
      });
    }

    const noBtn = document.getElementById('btn-ww-word-no');
    if (noBtn) {
      noBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'tap');
        noBtn.disabled = true;
        ctx.sendWS({ type: 'ww_confirm_word', guessed: false });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 5: Timed In-Person Hunt (hunt_merlin 45s OR hunt_werewolf 90s + In-Place Patching!) ---
  function renderHuntPhase(container, ctx) {
    const g = ctx.state.game;
    if (canPatchCurrentDom(container, ctx, g.phase)) {
      patchSharedChrome(ctx);
      if (ww.timerInterval === null) startTimerLoop(ctx, 15);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const isHost = state.you === state.room.hostId;
    const isMayor = Boolean(g.viewerIsMayor);
    const canStopHunt = isMayor || isHost;
    const isMerlinHunt = g.phase === 'hunt_merlin';
    const nowServer = Date.now() + (state.serverOffsetMs || 0);
    const remSec = g.phaseEndsAt ? Math.max(0, Math.ceil((g.phaseEndsAt - nowServer) / 1000)) : 0;

    const badgeText = isMerlinHunt ? '🎯 شکار مرلین' : '🐺 شکار گرگینه';
    const title = isMerlinHunt
      ? '🎉 کلمه پیدا شد! نوبت شکار مرلینه!'
      : '⏱️ کلمه پیدا نشد! نوبت شکار گرگینه‌ست!';
    const subtitle = isMerlinHunt
      ? 'گرگینه‌ها ۴۵ ثانیه وقت دارن در جمع مشورت کنن و بگن به نظرشون <strong>مرلین</strong> کی بود!'
      : 'همه ۹۰ ثانیه وقت دارن در جمع مشورت کنن و به کسی که شک دارن <strong>گرگینه</strong> باشه اشاره کنن!';

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="${g.phase}">
        ${renderTopBar(g, ctx, { showTimer: true, urgentThreshold: 15, badgeText })}
        ${renderLateJoinSlot(ctx)}

        <div class="ww-phase-header ${isMerlinHunt ? 'danger' : ''}">
          <div class="ww-phase-title">${title}</div>
          <div class="ww-phase-sub">${subtitle}</div>
        </div>

        <section class="card ww-big-clock-card ${isMerlinHunt ? 'danger' : ''}">
          <div class="ww-big-clock-label">
            ${isMerlinHunt ? '🐺 زمان مشورت گرگینه‌ها برای شکار مرلین' : '🏡 زمان مشورت جمع برای پیدا کردن گرگینه'}
          </div>
          <div id="ww-big-timer" class="ww-big-clock-num ${remSec <= 15 ? 'urgent' : ''}">
            ${formatMMSS(remSec, toFarsiDigits)}
          </div>
          <div class="ww-big-clock-sub">
            ${
              isMerlinHunt
                ? 'آروم باش و لبخند نزن تا لو نری! 😶'
                : 'بحث کنین و با انگشت به مشکوک‌ترین نفر اشاره کنین! 👇'
            }
          </div>
        </section>

        ${
          canStopHunt
            ? `
          <button id="btn-ww-end-hunt" type="button" class="btn btn-accent" style="min-height: 58px; font-size: 1.06rem;">
            ⏹️ نظرشون رو گفتن (ثبت نتیجه)
          </button>
        `
            : ''
        }

        ${renderHoldToPeekCard(g, ctx, { compact: true })}

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="width: 100%; min-height: 44px;">
              برگشت به لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();
    startTimerLoop(ctx, 15);

    const endHuntBtn = document.getElementById('btn-ww-end-hunt');
    if (endHuntBtn) {
      endHuntBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        endHuntBtn.disabled = true;
        ctx.sendWS({ type: 'ww_end_hunt' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 6: Mayor Confirm Hunt (2-button IRL verification for scoring!) ---
  function renderMayorConfirmHunt(container, ctx) {
    const { state, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const canConfirm = Boolean(g.viewerCanConfirm);
    const isMerlinHunt = g.huntType === 'merlin';
    const targets = Array.isArray(g.mayorHuntTargets) ? g.mayorHuntTargets : [];

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="mayor_confirm_hunt">
        ${renderTopBar(g, ctx, {
          badgeText: isMerlinHunt ? '👑 تایید شکار مرلین' : '👑 تایید شکار گرگینه',
        })}
        ${renderLateJoinSlot(ctx)}

        ${
          canConfirm
            ? `
          <div class="ww-phase-header ${isMerlinHunt ? 'danger' : ''}">
            <div class="ww-phase-title">
              ${isMerlinHunt ? '🎯 آیا گرگینه‌ها مرلین رو درست حدس زدن؟' : '🐺 آیا جمع تونست گرگینه رو درست پیدا کنه؟'}
            </div>
            <div class="ww-phase-sub">
              بر اساس نقش واقعی زیر که فقط تو می‌بینی، نتیجه این دور رو ثبت کن!
            </div>
          </div>

          <section class="card ww-confirm-card">
            <div class="ww-truth-box ${isMerlinHunt ? 'merlin' : 'werewolf'}">
              <div class="ww-truth-label">
                ${isMerlinHunt ? '🧙‍♂️ مرلین واقعی این دور:' : '🐺 گرگینه واقعی این دور:'}
              </div>
              <div class="ww-truth-names" dir="ltr">
                ${targets.map((t) => `@${escapeHtml(t.username)}`).join(' ، ') || '—'}
              </div>
            </div>

            <div class="ww-confirm-actions">
              <button
                id="btn-ww-hunt-yes"
                type="button"
                class="btn ${isMerlinHunt ? 'btn-danger' : 'btn-green'} ww-confirm-btn"
              >
                ${isMerlinHunt ? '🐺 بله، مرلین رو درست گفتن!' : '🎯 بله، گرگینه پیدا شد!'}
              </button>
              <button
                id="btn-ww-hunt-no"
                type="button"
                class="btn ${isMerlinHunt ? 'btn-green' : 'btn-danger'} ww-confirm-btn"
              >
                ${isMerlinHunt ? '🛡️ نه، اشتباه حدس زدن!' : '🐺 نه، اشتباه حدس زدن!'}
              </button>
            </div>
          </section>
        `
            : `
          <section class="card ww-wait-spotlight">
            <div style="font-size: 2.6rem; margin-bottom: 6px;">👑</div>
            <div style="font-size: 1.12rem; font-weight: 900;">
              منتظر ثبت نتیجه توسط شهردار (<span dir="ltr" style="color:#fde047;">@${escapeHtml(g.mayorUsername)}</span>)...
            </div>
            <div style="font-size: 0.88rem; color: var(--text-muted); margin-top: 8px; line-height: 1.6;">
              تا چند ثانیه دیگه تمام نقش‌ها و امتیازات این دور افشا می‌شه! 🎭
            </div>
          </section>
        `
        }

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="width: 100%; min-height: 44px;">
              برگشت به لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    const yesBtn = document.getElementById('btn-ww-hunt-yes');
    if (yesBtn) {
      yesBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'tap');
        yesBtn.disabled = true;
        ctx.sendWS({ type: 'ww_confirm_hunt', guessedRight: true });
      });
    }

    const noBtn = document.getElementById('btn-ww-hunt-no');
    if (noBtn) {
      noBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'tap');
        noBtn.disabled = true;
        ctx.sendWS({ type: 'ww_confirm_hunt', guessedRight: false });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 7: Round Reveal ---
  function renderRoundReveal(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastRoundResult;
    const isHost = state.you === state.room.hostId;
    const isLastRound = g.roundNumber >= g.totalRounds;
    const leaderboard = g.leaderboard || [];

    if (!res) return;

    const cast = res.cast || [];

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="round_reveal">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="ww-word-reveal-card">
          <div class="ww-word-reveal-label">
            ${escapeHtml(res.secretWord?.categoryEmoji || '🔑')} کلمه مخفی این دور (${escapeHtml(res.secretWord?.categoryName || '')})
          </div>
          <div class="ww-word-reveal-val">${escapeHtml(res.secretWord?.word || '—')}</div>
          <div class="ww-word-reveal-meta">
            ${res.wordGuessed ? '✅ کلمه پیدا شد!' : '⏱️ وقت تموم شد و کلمه پیدا نشد'}
          </div>
        </div>

        <div class="ww-winner-banner tone-${res.bannerTone}">
          <h2>${escapeHtml(res.titleFa)}</h2>
          <p>${escapeHtml(res.reasonFa)}</p>
        </div>

        <section class="card">
          <div class="card-title">🎭 افشای نقش‌های این دور</div>
          <div class="ww-cast-list">
            ${cast
              .map((c) => {
                const rm = getRoleMeta(c.role);
                const isMe = c.id === state.you;
                return `
                  <div class="ww-cast-row theme-${rm.theme} ${c.wonRound ? 'won' : ''}">
                    <div class="ww-cast-main">
                      <span class="ww-cast-emoji">${rm.emoji}</span>
                      <div>
                        <div class="ww-cast-name">
                          <span dir="ltr">@${escapeHtml(c.username)}</span>${isMe ? ' (شما)' : ''}
                        </div>
                        <div class="ww-cast-role">${rm.title} (${rm.teamLabel})</div>
                      </div>
                    </div>
                    <span class="ww-pts-badge ${c.pointsAwarded > 0 ? 'earned' : ''}">
                      ${c.pointsAwarded > 0 ? `+${toFarsiDigits(c.pointsAwarded)} امتیاز` : '۰ امتیاز'}
                    </span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        <section class="card">
          <div class="card-title">
            <span>📊 جدول امتیاز تا اینجای بازی</span>
            <span style="font-size: 0.78rem; color: var(--text-muted);">دور ${toFarsiDigits(g.roundNumber)} از ${toFarsiDigits(g.totalRounds)}</span>
          </div>
          ${leaderboard
            .map((p, idx) => {
              const isMe = p.id === state.you;
              return `
                <div class="rank-row ${idx === 0 && p.score > 0 ? 'first' : ''}">
                  <span>${idx === 0 && p.score > 0 ? '🥇 ' : `${toFarsiDigits(idx + 1)}. `}<span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}</span>
                  <span>${toFarsiDigits(p.score)} امتیاز</span>
                </div>
              `;
            })
            .join('')}
        </section>

        ${
          isHost
            ? `
          <button id="btn-ww-next-round" class="btn btn-green" style="min-height: 58px; font-size: 1.1rem;">
            ${
              isLastRound
                ? '🏆 دیدن نتیجه نهایی بازی'
                : `⬅️ شروع دور بعدی (دور ${toFarsiDigits(g.roundNumber + 1)} از ${toFarsiDigits(g.totalRounds)})`
            }
          </button>
          <button id="btn-ww-back-lobby" class="btn btn-secondary btn-sm" style="width: 100%;">
            برگشت به لابی
          </button>
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای ${isLastRound ? 'اعلام نتیجه نهایی' : 'شروع دور بعدی'}...
          </div>
        `
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    const nextBtn = document.getElementById('btn-ww-next-round');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'ww_next_round' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 8: Game Over ---
  function renderGameOver(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const standings = g.finalStandings || g.leaderboard || [];
    const winners = standings.filter((p) => p.won);
    const history = g.roundHistory || [];

    const winnerTitle =
      winners.length === 1
        ? `🏆 <span dir="ltr">@${escapeHtml(winners[0].username)}</span> قهرمان شد!`
        : winners.length > 1
        ? `🏆 قهرمانی مشترک: ${winners.map((w) => `<span dir="ltr">@${escapeHtml(w.username)}</span>`).join(' و ')}`
        : '🐺 پایان بازی گرگینه کلمات!';

    const topScore = standings.length > 0 ? standings[0].score : 0;

    ww.isPeeking = false;
    ww.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-ww-root="game_over">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(`<span id="ww-conn-slot">${ctx.renderConnectionPill()}</span>`)
            : `<div class="row" style="justify-content: flex-end;"><span id="ww-conn-slot">${ctx.renderConnectionPill()}</span></div>`
        }

        <div class="spotlight">
          <div style="font-size: 2.8rem;">🏆</div>
          <h2>${winnerTitle}</h2>
          <p style="margin: 6px 0 0; font-size: 1.05rem; font-weight: 800; color: #fde047;">
            ${
              topScore > 0
                ? `با ${toFarsiDigits(topScore)} امتیاز در ${toFarsiDigits(g.roundNumber)} دور`
                : `${toFarsiDigits(g.roundNumber)} دور بازی انجام شد`
            }
          </p>
        </div>

        <section class="card">
          <div class="card-title">
            <span>📊 جدول نهایی امتیازات</span>
            <span style="font-size: 0.78rem; color: var(--text-muted);">🐺 گرگینه کلمات</span>
          </div>
          ${standings
            .map((p, idx) => {
              const medal =
                idx === 0
                  ? '🥇'
                  : idx === 1
                  ? '🥈'
                  : idx === 2
                  ? '🥉'
                  : `${toFarsiDigits(idx + 1)}.`;
              const isMe = p.id === state.you;
              return `
                <div class="rank-row ${p.won ? 'first' : ''}">
                  <div>
                    <div>
                      ${p.won ? '🏆 ' : `${medal} `}<span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}
                    </div>
                    <div class="lb-meta">${toFarsiDigits(p.roundsPlayed)} دور بازی</div>
                  </div>
                  <span style="font-weight: 900; color: #fde047;">${toFarsiDigits(p.score)} امتیاز</span>
                </div>
              `;
            })
            .join('')}
        </section>

        ${
          history.length > 0
            ? `
          <section class="card">
            <div class="card-title">📜 خلاصه دورها</div>
            <div class="ww-history-list">
              ${history
                .map(
                  (h) => `
                <div class="ww-history-row">
                  <div>
                    <div style="font-weight: 800; font-size: 0.94rem;">
                      دور ${toFarsiDigits(h.roundNumber)}: ${escapeHtml(h.categoryEmoji || '🔑')} ${escapeHtml(h.secretWord)}
                    </div>
                    <div class="lb-meta">
                      شهردار: <span dir="ltr">@${escapeHtml(h.mayorUsername)}</span> • ${escapeHtml(h.titleFa)}
                    </div>
                  </div>
                </div>
              `
                )
                .join('')}
            </div>
          </section>
        `
            : ''
        }

        ${
          isHost
            ? '<button id="btn-ww-play-again" class="btn btn-green">🔄 برگشت به لابی</button>'
            : `<div class="card" style="text-align: center; color: #cbd5e1; font-weight: 700;">
                ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای برگشت به لابی...
              </div>`
        }
        <button id="btn-ww-home" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    const againBtn = document.getElementById('btn-ww-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
    document.getElementById('btn-ww-home').addEventListener('click', () => ctx.leaveToHome());
  }

  function render(container, ctx) {
    const g = ctx.state.game;
    if (!g) return;
    if (g.phase === 'mayor_pick') return renderMayorPick(container, ctx);
    if (g.phase === 'role_reveal') return renderRoleReveal(container, ctx);
    if (g.phase === 'questioning') return renderQuestioning(container, ctx);
    if (g.phase === 'mayor_confirm_word') return renderMayorConfirmWord(container, ctx);
    if (g.phase === 'hunt_merlin' || g.phase === 'hunt_werewolf') {
      return renderHuntPhase(container, ctx);
    }
    if (g.phase === 'mayor_confirm_hunt') return renderMayorConfirmHunt(container, ctx);
    if (g.phase === 'round_reveal') return renderRoundReveal(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.WerewordsUI = {
    render,
    onStateUpdate,
    cleanup,
  };
})();
