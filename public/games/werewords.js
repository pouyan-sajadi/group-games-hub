(() => {
  const ROLE_META = {
    mayor: {
      title: 'شهردار',
      teamLabel: 'تیم خوب',
      emoji: '👑',
      theme: 'mayor',
      goal: 'فقط با دکمه‌های بله/نه جواب بده تا جمع کلمه رو پیدا کنه و به شهروندها کمک کن!',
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
    insider: {
      title: 'نفوذی',
      teamLabel: 'تیم نفوذی',
      emoji: '🕵️',
      theme: 'insider',
      goal: 'کلمه رو می‌دونی! باید کمک کنی کلمه قبل از پایان وقت پیدا شه (وگرنه تو هم می‌بازی!) اما جوری رفتار کن که آخرش کسی بهت شک نکنه!',
    },
    villager: {
      title: 'شهروند',
      teamLabel: 'تیم خوب',
      emoji: '🏡',
      theme: 'villager',
      goal: 'کلمه رو نمی‌دونی! با سوالای بله/نه کلمه رو پیدا کن و حواست به رفتار مشکوک بقیه هم باشه!',
    },
  };

  const TOKEN_META = {
    yes: { emoji: '✅', label: 'بله!', cls: 'yes' },
    no: { emoji: '❌', label: 'نه!', cls: 'no' },
    maybe: { emoji: '🤔', label: 'شاید / نمیدونم', cls: 'maybe' },
    close: { emoji: '🔥', label: 'خیلی نزدیک!', cls: 'close' },
  };

  const ww = {
    timerInterval: null,
    lastUrgentSecond: null,
    lastTokenId: 0,
    isPeeking: false,
    mayorWordHidden: false,
    confirmGuessedUntil: 0,
    confirmGuessedTimer: null,
    selectedVoteTargetId: null,
    activePhaseKey: null,
  };

  function playWwSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'yes') {
      play(620, 0.08, 'sine', 0.18, 0);
      play(840, 0.12, 'sine', 0.18, 0.06);
      if (navigator.vibrate) navigator.vibrate(25);
    } else if (kind === 'no') {
      play(260, 0.09, 'triangle', 0.16, 0);
      play(200, 0.12, 'triangle', 0.16, 0.07);
      if (navigator.vibrate) navigator.vibrate(20);
    } else if (kind === 'maybe') {
      play(440, 0.1, 'sine', 0.14, 0);
      play(480, 0.08, 'sine', 0.12, 0.08);
    } else if (kind === 'close') {
      play(587.33, 0.09, 'triangle', 0.2, 0);
      play(783.99, 0.11, 'triangle', 0.22, 0.07);
      play(1046.5, 0.16, 'sine', 0.22, 0.15);
      if (navigator.vibrate) navigator.vibrate([35, 25, 45]);
    } else if (kind === 'guessed') {
      play(523.25, 0.11, 'triangle', 0.22, 0);
      play(659.25, 0.11, 'triangle', 0.22, 0.09);
      play(783.99, 0.13, 'triangle', 0.24, 0.18);
      play(1046.5, 0.3, 'sine', 0.26, 0.28);
      if (navigator.vibrate) navigator.vibrate([50, 35, 80]);
    } else if (kind === 'vote_lock') {
      play(580, 0.08, 'triangle', 0.16, 0);
      play(760, 0.1, 'sine', 0.16, 0.06);
      if (navigator.vibrate) navigator.vibrate(30);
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
    } else if (kind === 'reveal_all_lose') {
      play(300, 0.16, 'sawtooth', 0.16, 0);
      play(220, 0.2, 'sawtooth', 0.17, 0.16);
      play(160, 0.32, 'sawtooth', 0.18, 0.34);
      if (navigator.vibrate) navigator.vibrate([120, 60, 140]);
    }
  }

  function stopTimerLoop() {
    if (ww.timerInterval !== null) {
      clearInterval(ww.timerInterval);
      ww.timerInterval = null;
    }
  }

  function clearConfirmGuessed() {
    ww.confirmGuessedUntil = 0;
    if (ww.confirmGuessedTimer) {
      clearTimeout(ww.confirmGuessedTimer);
      ww.confirmGuessedTimer = null;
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
    clearConfirmGuessed();
    ww.isPeeking = false;
    ww.mayorWordHidden = false;
    ww.lastUrgentSecond = null;
    ww.lastTokenId = 0;
    ww.selectedVoteTargetId = null;
    ww.activePhaseKey = null;
  }

  function formatMMSS(sec, toFarsiDigits) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    const pad = rem < 10 ? `0${rem}` : String(rem);
    return toFarsiDigits(`${mins}:${pad}`);
  }

  function getRoleMeta(role) {
    return ROLE_META[role] || ROLE_META.villager;
  }

  function onStateUpdate(prevPhase, nextState, ctx, msg) {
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
      ww.selectedVoteTargetId = null;
      clearConfirmGuessed();
      if (g.phase === 'mayor_pick' || g.phase === 'questioning') {
        ww.mayorWordHidden = false;
      }
      if (g.phase !== 'questioning') {
        ww.lastTokenId = 0;
      }
    }

    if (g.phase !== 'questioning' && !['vote_merlin', 'vote_werewolf', 'vote_insider'].includes(g.phase)) {
      stopTimerLoop();
    }

    // Play local SFX for Mayor token updates during questioning
    if (g.phase === 'questioning' && msg && msg.lastToken && msg.lastToken.id > ww.lastTokenId) {
      ww.lastTokenId = msg.lastToken.id;
      playWwSound(ctx, msg.lastToken.token);
    }

    // Phase-transition local SFX
    if (prevPhase !== g.phase) {
      if (prevPhase === 'questioning' && (g.phase === 'vote_merlin' || g.phase === 'vote_insider')) {
        playWwSound(ctx, 'guessed');
      } else if (prevPhase === 'questioning' && g.phase === 'vote_werewolf') {
        playWwSound(ctx, 'reveal_all_lose');
      } else if (g.phase === 'round_reveal' && g.lastRoundResult) {
        const tone = g.lastRoundResult.bannerTone;
        if (tone === 'good') playWwSound(ctx, 'reveal_good');
        else if (tone === 'evil' || tone === 'insider') playWwSound(ctx, 'reveal_evil');
        else playWwSound(ctx, 'reveal_all_lose');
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
      const el = document.getElementById('ww-live-timer');
      if (el) {
        el.textContent = `⏱ ${formatMMSS(remSec, ctx.toFarsiDigits)}`;
        el.classList.toggle('urgent', remSec <= urgentThresholdSec);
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

    return `
      <div
        id="ww-peek-card"
        class="ww-peek-card theme-${meta.theme} ${compact ? 'compact' : ''} ${ww.isPeeking ? 'peeking' : ''}"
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
    const modeLabel = g.mode === 'insider' ? '🕵️ نفوذی' : '🐺 گرگینه';
    let timerHtml = '';
    if (showTimer && g.phaseEndsAt) {
      const nowServer = Date.now() + (state.serverOffsetMs || 0);
      const remSec = Math.max(0, Math.ceil((g.phaseEndsAt - nowServer) / 1000));
      timerHtml = `<span id="ww-live-timer" class="pill ww-timer-pill ${remSec <= urgentThreshold ? 'urgent' : ''}">⏱ ${formatMMSS(remSec, toFarsiDigits)}</span>`;
    }
    return `
      <div class="row" style="justify-content: space-between; flex-wrap: wrap;">
        <span class="pill">${badgeText || `${modeLabel} • دور ${toFarsiDigits(g.roundNumber)} از ${toFarsiDigits(g.totalRounds)}`}</span>
        <div class="row" style="gap: 8px;">
          ${timerHtml}
          ${ctx.renderConnectionPill()}
        </div>
      </div>
    `;
  }

  // --- Phase 1: Mayor Pick ---
  function renderMayorPick(container, ctx) {
    const { state, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const isMayor = Boolean(g.viewerIsMayor);

    container.innerHTML = `
      <main class="screen">
        ${renderTopBar(g, ctx)}
        ${ctx.renderLateJoinOverlays()}

        <div class="ww-phase-header">
          <div class="ww-phase-title">👑 انتخاب کلمه مخفی</div>
          <div class="ww-phase-sub">
            ${
              isMayor
                ? 'تو شهردار این دوری! یکی از ۳ کلمه زیر رو انتخاب کن تا بقیه با سوالای بله/نه پیداش کنن.'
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
              <span style="font-size: 0.78rem; color: var(--text-muted);">${escapeHtml(g.category.emoji)} ${escapeHtml(g.category.name)}</span>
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
                  ? '🎲 ۳ کلمه جدید (۱ بار فرصت تغییر)'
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
              به‌محض انتخاب کلمه، هر کس مخفیانه نقش خودش رو روی گوشیش می‌بینه — نیازی به چشم‌بستن نیست! 🤫
            </div>
          </section>
        `
        }

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="width: 100%;">
              برگشت به لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    ctx.bindLateJoinHandlers();

    document.querySelectorAll('[data-ww-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'vote_lock');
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

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 2: Role Reveal ---
  function renderRoleReveal(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const participants = g.participants || [];

    container.innerHTML = `
      <main class="screen">
        ${renderTopBar(g, ctx)}
        ${ctx.renderLateJoinOverlays()}

        <div class="ww-phase-header">
          <div class="ww-phase-title">🤫 دیدن نقش مخفی</div>
          <div class="ww-phase-sub">
            مراقب باش بغل‌دستیت صفحه گوشیت رو نبینه! انگشتت رو نگه دار تا نقشت باز شه و بعد دکمه آماده رو بزن.
          </div>
        </div>

        ${renderHoldToPeekCard(g, ctx, { compact: false })}

        ${
          g.viewerIsParticipant
            ? g.viewerReady
              ? `
            <div class="card ww-ready-wait">
              ✅ نقشت رو دیدی! منتظر بقیه بازیکنان (${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)} آماده)
            </div>
          `
              : `
            <button id="btn-ww-ready" type="button" class="btn btn-green" style="min-height: 58px; font-size: 1.1rem;">
              ✅ نقشم رو دیدم — آماده‌ام!
            </button>
          `
            : ''
        }

        <section class="card">
          <div class="card-title">
            <span>👥 وضعیت آمادگی جمع</span>
            <span style="font-size: 0.82rem; color: var(--text-muted);">
              ${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.totalParticipants)}
            </span>
          </div>
          <div class="sc-player-list">
            ${participants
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
                      ${p.ready ? '✅ آماده' : '👀 در حال دیدن نقش'}
                    </span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-force-questioning" class="btn btn-primary btn-sm grow" style="min-height: 44px;">
              ⚡ شروع پرسش و پاسخ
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

    ctx.bindLateJoinHandlers();
    bindHoldToPeek();

    const readyBtn = document.getElementById('btn-ww-ready');
    if (readyBtn) {
      readyBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playWwSound(ctx, 'vote_lock');
        readyBtn.disabled = true;
        ctx.sendWS({ type: 'ww_ready' });
      });
    }

    const forceBtn = document.getElementById('btn-ww-force-questioning');
    if (forceBtn) {
      forceBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'ww_start_questioning' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 3: Questioning ---
  function renderQuestioning(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const isMayor = Boolean(g.viewerIsMayor);
    const counts = g.tokenCounts || { yes: 0, no: 0, maybe: 0, close: 0 };
    const tokens = Array.isArray(g.tokens) ? g.tokens : [];
    const latest = tokens.length > 0 ? tokens[tokens.length - 1] : null;
    const latestMeta = latest ? TOKEN_META[latest.token] : null;
    const recentEight = tokens.slice(-8).reverse();
    const isConfirmingGuessed = Date.now() < ww.confirmGuessedUntil;

    container.innerHTML = `
      <main class="screen">
        ${renderTopBar(g, ctx, { showTimer: true, urgentThreshold: 30 })}
        ${ctx.renderLateJoinOverlays()}

        ${
          isMayor
            ? `
          <div class="ww-phase-header">
            <div class="ww-phase-title">👑 پنل پاسخ‌گویی شهردار</div>
            <div class="ww-phase-sub">
              به سوالای جمع فقط با این دکمه‌ها جواب بده؛ به محض اینکه کسی دقیق خود کلمه رو گفت، دکمه سبز رو بزن!
            </div>
          </div>

          <section class="card ww-mayor-word-card">
            <div class="row" style="justify-content: space-between; margin-bottom: 6px;">
              <span style="font-size: 0.82rem; color: #fde68a; font-weight: 700;">
                ${escapeHtml(g.secretWord?.categoryEmoji || '🔑')} کلمه مخفی این دور
              </span>
              <button id="btn-ww-toggle-word" type="button" class="btn btn-secondary btn-sm" style="min-height: 32px; padding: 4px 10px;">
                ${ww.mayorWordHidden ? '👁️ نمایش کلمه' : '🙈 مخفی کن'}
              </button>
            </div>
            <div class="ww-mayor-word-val ${ww.mayorWordHidden ? 'masked' : ''}">
              ${ww.mayorWordHidden ? '••••••••' : escapeHtml(g.secretWord?.word || '')}
            </div>
          </section>

          <section class="card">
            <div class="ww-mayor-grid">
              <button type="button" class="ww-token-btn yes" data-ww-token="yes">
                <span class="ww-token-emoji">✅</span>
                <span class="ww-token-text">بله</span>
              </button>
              <button type="button" class="ww-token-btn no" data-ww-token="no">
                <span class="ww-token-emoji">❌</span>
                <span class="ww-token-text">نه</span>
              </button>
              <button type="button" class="ww-token-btn maybe" data-ww-token="maybe">
                <span class="ww-token-emoji">🤔</span>
                <span class="ww-token-text">شاید / نمیدونم</span>
              </button>
              <button type="button" class="ww-token-btn close" data-ww-token="close">
                <span class="ww-token-emoji">🔥</span>
                <span class="ww-token-text">خیلی نزدیک!</span>
              </button>
            </div>

            <div style="height: 12px;"></div>
            <button
              id="btn-ww-guessed"
              type="button"
              class="btn ${isConfirmingGuessed ? 'btn-accent' : 'btn-green'} ww-guessed-btn"
            >
              ${
                isConfirmingGuessed
                  ? '✅ مطمئنی دقیق کلمه رو گفتن؟ دوباره بزن!'
                  : '🎉 کلمه رو حدس زدن!'
              }
            </button>
          </section>

          <div class="ww-totals-strip">
            <span>✅ ${toFarsiDigits(counts.yes)} بله</span>
            <span>❌ ${toFarsiDigits(counts.no)} نه</span>
            <span>🤔 ${toFarsiDigits(counts.maybe)} شاید</span>
            <span>🔥 ${toFarsiDigits(counts.close)} نزدیک</span>
          </div>

          <div class="row">
            <button id="btn-ww-end-timeout" type="button" class="btn btn-secondary btn-sm grow" style="min-height: 44px;">
              ⏱️ پایان زمان / نتونستن حدس بزنن
            </button>
            ${
              isHost
                ? '<button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="min-height: 44px;">لابی</button>'
                : ''
            }
          </div>
        `
            : `
          <div class="ww-phase-header">
            <div class="ww-phase-title">💬 وقت سوال پرسیدنه!</div>
            <div class="ww-phase-sub">
              سوالای بله/نه از <strong dir="ltr" style="color:#fde047;">@${escapeHtml(g.mayorUsername)}</strong> بپرسین تا قبل از تموم شدن وقت کلمه پیدا شه!
            </div>
          </div>

          <section class="card ww-live-stream-card">
            <div class="ww-latest-label">آخرین پاسخ شهردار</div>
            ${
              latestMeta
                ? `
              <div class="ww-latest-badge ${latestMeta.cls}" data-token-id="${latest.id}">
                <span>${latestMeta.emoji}</span>
                <span>${latestMeta.label}</span>
              </div>
            `
                : `
              <div class="ww-latest-badge empty">
                <span>🎤</span>
                <span>منتظر اولین سوال و جواب شهردار...</span>
              </div>
            `
            }

            <div class="ww-totals-strip" style="margin-top: 12px;">
              <span>✅ ${toFarsiDigits(counts.yes)} بله</span>
              <span>❌ ${toFarsiDigits(counts.no)} نه</span>
              <span>🤔 ${toFarsiDigits(counts.maybe)} شاید</span>
              <span>🔥 ${toFarsiDigits(counts.close)} نزدیک</span>
            </div>

            ${
              recentEight.length > 0
                ? `
              <div class="ww-token-trail">
                ${recentEight
                  .map((t) => {
                    const tm = TOKEN_META[t.token];
                    return tm
                      ? `<span class="ww-trail-chip ${tm.cls}">${tm.emoji} ${tm.label}</span>`
                      : '';
                  })
                  .join('')}
              </div>
            `
                : ''
            }
          </section>

          ${renderHoldToPeekCard(g, ctx, { compact: true })}

          ${
            isHost
              ? `
            <div class="row">
              <button id="btn-ww-end-timeout" type="button" class="btn btn-secondary btn-sm grow" style="min-height: 44px;">
                ⏱️ پایان زمان (نتونستن)
              </button>
              <button id="btn-ww-back-lobby" class="btn btn-danger btn-sm" style="min-height: 44px;">
                لابی
              </button>
            </div>
          `
              : ''
          }
        `
        }
      </main>
    `;

    ctx.bindLateJoinHandlers();
    if (!isMayor) bindHoldToPeek();
    startTimerLoop(ctx, 30);

    const toggleWordBtn = document.getElementById('btn-ww-toggle-word');
    if (toggleWordBtn) {
      toggleWordBtn.addEventListener('click', () => {
        ww.mayorWordHidden = !ww.mayorWordHidden;
        renderQuestioning(container, ctx);
      });
    }

    document.querySelectorAll('[data-ww-token]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        clearConfirmGuessed();
        ctx.sendWS({ type: 'ww_mayor_token', token: btn.dataset.wwToken });
      });
    });

    const guessedBtn = document.getElementById('btn-ww-guessed');
    if (guessedBtn) {
      guessedBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        if (Date.now() < ww.confirmGuessedUntil) {
          clearConfirmGuessed();
          guessedBtn.disabled = true;
          ctx.sendWS({ type: 'ww_mayor_token', token: 'guessed' });
        } else {
          ww.confirmGuessedUntil = Date.now() + 3500;
          guessedBtn.classList.remove('btn-green');
          guessedBtn.classList.add('btn-accent');
          guessedBtn.textContent = '✅ مطمئنی دقیق کلمه رو گفتن؟ دوباره بزن!';
          if (ww.confirmGuessedTimer) clearTimeout(ww.confirmGuessedTimer);
          ww.confirmGuessedTimer = setTimeout(() => {
            ww.confirmGuessedUntil = 0;
            const el = document.getElementById('btn-ww-guessed');
            if (el) {
              el.classList.remove('btn-accent');
              el.classList.add('btn-green');
              el.textContent = '🎉 کلمه رو حدس زدن!';
            }
          }, 3500);
        }
      });
    }

    const endTimeoutBtn = document.getElementById('btn-ww-end-timeout');
    if (endTimeoutBtn) {
      endTimeoutBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'ww_end_questioning' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 4: Vote Phases (vote_merlin / vote_werewolf / vote_insider) ---
  function renderVotePhase(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const vs = g.voteState || {
      votePhase: g.phase,
      viewerCanVote: false,
      viewerVotedTargetId: null,
      viewerPreviewTargetId: null,
      candidates: [],
      votedCount: 0,
      totalVoters: 0,
      wolfSelections: null,
    };
    const isHost = state.you === state.room.hostId;
    const isMerlinSnipe = g.phase === 'vote_merlin';
    const isWolfVote = g.phase === 'vote_werewolf';
    const isInsiderVote = g.phase === 'vote_insider';

    const lockedTargetId = vs.viewerVotedTargetId;
    const activeSelection =
      lockedTargetId || ww.selectedVoteTargetId || vs.viewerPreviewTargetId || null;

    let phaseTitle = '';
    let phaseSub = '';
    let badgeText = '';
    let voteBtnLabel = '🗳️ ثبت نهایی رای';

    if (isMerlinSnipe) {
      badgeText = '🎯 شکار مرلین';
      phaseTitle = '🎉 کلمه پیدا شد! اما صبر کن...';
      phaseSub =
        'گرگینه‌ها ۴۵ ثانیه وقت دارن مرلین رو شکار کنن! اگه بیشترین رای گرگینه‌ها به مرلین برسه، گرگینه‌ها پیروزی رو می‌دزدن!';
      voteBtnLabel = '🎯 ثبت نهایی شکار مرلین';
    } else if (isWolfVote) {
      badgeText = '🐺 رای‌گیری گرگینه';
      phaseTitle = '⏱️ وقت تموم شد و کلمه پیدا نشد!';
      phaseSub =
        'همه رای بدن کی گرگینه بود — اگه گرگینه بیشترین رای (حتی در تساوی) رو بیاره، شهروندها برنده می‌شن!';
      voteBtnLabel = '🗳️ ثبت نهایی رای علیه گرگینه';
    } else {
      badgeText = '🕵️ رای‌گیری نفوذی';
      phaseTitle = '🎉 کلمه پیدا شد — حالا نفوذی رو پیدا کنین!';
      phaseSub =
        'همه رای بدن نفوذی کی بود — فقط اگه نفوذی به‌تنهایی بیشترین رای رو بیاره لو می‌ره؛ در تساوی نفوذی فرار می‌کنه!';
      voteBtnLabel = '🗳️ ثبت نهایی رای علیه نفوذی';
    }

    const wolfSelections = Array.isArray(vs.wolfSelections) ? vs.wolfSelections : null;
    const participants = g.participants || [];

    container.innerHTML = `
      <main class="screen">
        ${renderTopBar(g, ctx, { showTimer: true, urgentThreshold: 15, badgeText })}
        ${ctx.renderLateJoinOverlays()}

        <div class="ww-phase-header ${isMerlinSnipe ? 'danger' : ''}">
          <div class="ww-phase-title">${phaseTitle}</div>
          <div class="ww-phase-sub">${phaseSub}</div>
        </div>

        ${
          isMerlinSnipe && !vs.viewerCanVote
            ? `
          <section class="card ww-wait-spotlight danger">
            <div style="font-size: 2.8rem; margin-bottom: 6px;">🐺</div>
            <div style="font-size: 1.18rem; font-weight: 900; color: #fecdd3;">
              گرگینه‌ها دارن دنبال مرلین می‌گردن...
            </div>
            <div style="font-size: 0.88rem; color: #cbd5e1; margin-top: 8px; line-height: 1.6;">
              آروم باش و لبخند نزن تا لو نری! 😶<br/>
              (${toFarsiDigits(vs.votedCount)} از ${toFarsiDigits(vs.totalVoters)} گرگینه رای داد)
            </div>
          </section>
        `
            : vs.viewerCanVote
            ? `
          <section class="card">
            <div class="card-title" style="margin-bottom: 10px;">
              <span>${isMerlinSnipe ? '🐺 مرلین کی بود؟' : isWolfVote ? '🐺 گرگینه کی بود؟' : '🕵️ نفوذی کی بود؟'}</span>
              <span class="hub-pill-live">${toFarsiDigits(vs.votedCount)} از ${toFarsiDigits(vs.totalVoters)} رای</span>
            </div>

            ${
              wolfSelections && wolfSelections.length > 1
                ? `
              <div class="ww-wolf-coord">
                <div class="ww-wolf-coord-title">🐺 هماهنگی گرگینه‌ها (فقط گرگینه‌ها می‌بینن):</div>
                <div class="ww-wolf-coord-list">
                  ${wolfSelections
                    .map(
                      (ws) => `
                    <span class="ww-wolf-chip ${ws.locked ? 'locked' : ''}">
                      <span dir="ltr">@${escapeHtml(ws.wolfUsername)}</span> ⬅️
                      ${
                        ws.targetUsername
                          ? `<strong dir="ltr">@${escapeHtml(ws.targetUsername)}</strong> ${ws.locked ? '🔒' : '👀'}`
                          : 'در حال انتخاب...'
                      }
                    </span>
                  `
                    )
                    .join('')}
                </div>
              </div>
            `
                : ''
            }

            ${
              lockedTargetId
                ? `
              <div class="ww-vote-locked-box">
                ✅ رایت ثبت شد! منتظر بقیه (${toFarsiDigits(vs.votedCount)} از ${toFarsiDigits(vs.totalVoters)})
              </div>
            `
                : `
              <div class="ww-vote-grid">
                ${vs.candidates
                  .map((c) => {
                    const isSelected = activeSelection === c.id;
                    return `
                      <button
                        type="button"
                        class="ww-vote-card ${isSelected ? 'selected' : ''}"
                        data-ww-candidate="${escapeHtml(c.id)}"
                      >
                        <span class="ww-vote-name" dir="ltr">@${escapeHtml(c.username)}</span>
                        <span class="ww-vote-check">${isSelected ? '🎯 انتخاب شده' : 'انتخاب'}</span>
                      </button>
                    `;
                  })
                  .join('')}
              </div>

              <div class="ww-vote-note">
                👑 <span dir="ltr">@${escapeHtml(g.mayorUsername)}</span> شهردار این دور بود و جزو گزینه‌های رای نیست.
              </div>

              <button
                id="btn-ww-submit-vote"
                type="button"
                class="btn ${isMerlinSnipe ? 'btn-accent' : 'btn-primary'}"
                style="min-height: 54px; font-size: 1.06rem; margin-top: 10px;"
                ${!activeSelection ? 'disabled' : ''}
              >
                ${voteBtnLabel}
              </button>
            `
            }
          </section>
        `
            : `
          <section class="card ww-wait-spotlight">
            <div style="font-size: 2.2rem;">🍿</div>
            <div style="font-weight: 800; color: #fde68a; margin-top: 6px;">شما تماشاگر این دور هستید</div>
            <div style="font-size: 0.85rem; color: var(--text-muted); margin-top: 6px;">
              ${toFarsiDigits(vs.votedCount)} از ${toFarsiDigits(vs.totalVoters)} رای ثبت شده
            </div>
          </section>
        `
        }

        ${
          !isMerlinSnipe
            ? `
          <section class="card">
            <div class="card-title">
              <span>👥 وضعیت رای‌گیری</span>
              <span style="font-size: 0.8rem; color: var(--text-muted);">
                ${toFarsiDigits(vs.votedCount)} از ${toFarsiDigits(vs.totalVoters)}
              </span>
            </div>
            <div class="sc-player-list">
              ${participants
                .map((p) => {
                  const isMe = p.id === state.you;
                  return `
                    <div class="sc-player-row ${p.hasVoted ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
                      <div class="player-name">
                        <span class="dot ${p.connected ? '' : 'off'}"></span>
                        <span>
                          <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.isMayor ? ' 👑' : ''}
                        </span>
                      </div>
                      <span class="sc-ready-pill ${p.hasVoted ? 'yes' : 'no'}">
                        ${p.hasVoted ? '🔒 رای داد' : '🤔 در حال تصمیم'}
                      </span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>
        `
            : ''
        }

        ${!isMerlinSnipe && g.viewerIsParticipant ? renderHoldToPeekCard(g, ctx, { compact: true }) : ''}

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-ww-close-vote" type="button" class="btn btn-secondary btn-sm grow" style="min-height: 44px;">
              ⚡ بستن رای‌گیری و اعلام نتیجه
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

    ctx.bindLateJoinHandlers();
    if (!isMerlinSnipe && g.viewerIsParticipant) bindHoldToPeek();
    startTimerLoop(ctx, 15);

    document.querySelectorAll('[data-ww-candidate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        const tid = btn.dataset.wwCandidate;
        ww.selectedVoteTargetId = tid;
        document.querySelectorAll('[data-ww-candidate]').forEach((el) => {
          const sel = el.dataset.wwCandidate === tid;
          el.classList.toggle('selected', sel);
          const chk = el.querySelector('.ww-vote-check');
          if (chk) chk.textContent = sel ? '🎯 انتخاب شده' : 'انتخاب';
        });
        const submitBtn = document.getElementById('btn-ww-submit-vote');
        if (submitBtn) submitBtn.disabled = false;

        if (isMerlinSnipe) {
          ctx.sendWS({ type: 'ww_vote_preview', targetId: tid });
        }
      });
    });

    const submitVoteBtn = document.getElementById('btn-ww-submit-vote');
    if (submitVoteBtn) {
      submitVoteBtn.addEventListener('click', () => {
        const target = ww.selectedVoteTargetId || vs.viewerPreviewTargetId;
        if (!target) return;
        ctx.ensureAudio();
        playWwSound(ctx, 'vote_lock');
        submitVoteBtn.disabled = true;
        ctx.sendWS({ type: 'ww_vote', targetId: target });
      });
    }

    const closeVoteBtn = document.getElementById('btn-ww-close-vote');
    if (closeVoteBtn) {
      closeVoteBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'ww_close_vote' });
      });
    }

    const backBtn = document.getElementById('btn-ww-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 5: Round Reveal ---
  function renderRoundReveal(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastRoundResult;
    const isHost = state.you === state.room.hostId;
    const isLastRound = g.roundNumber >= g.totalRounds;
    const leaderboard = g.leaderboard || [];

    if (!res) return;

    const cast = res.cast || [];
    const voteRecords = res.voteRecords || [];
    const voteTally = res.voteTally || [];

    container.innerHTML = `
      <main class="screen">
        ${renderTopBar(g, ctx)}
        ${ctx.renderLateJoinOverlays()}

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

        ${
          voteRecords.length > 0
            ? `
          <section class="card">
            <div class="card-title">🗳️ نتیجه رای‌گیری</div>
            <div class="ww-tally-chips">
              ${voteTally
                .map((t) => {
                  const rm = getRoleMeta(t.role);
                  return `
                    <span class="ww-tally-chip ${t.isTop ? 'top' : ''}">
                      ${rm.emoji} <span dir="ltr">@${escapeHtml(t.targetUsername)}</span>: <strong>${toFarsiDigits(t.count)} رای</strong>
                    </span>
                  `;
                })
                .join('')}
            </div>
            <div class="ww-vote-log">
              ${voteRecords
                .map(
                  (vr) => `
                <div class="ww-vote-log-row">
                  <span dir="ltr">@${escapeHtml(vr.voterUsername)}</span>
                  <span style="color: var(--text-muted);">⬅️ رای به</span>
                  <strong dir="ltr">@${escapeHtml(vr.targetUsername)}</strong>
                </div>
              `
                )
                .join('')}
            </div>
          </section>
        `
            : ''
        }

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
            ⏳ منتظر میزبان برای ${isLastRound ? 'اعلام نتیجه نهایی' : 'شروع دور بعدی'}...
          </div>
        `
        }
      </main>
    `;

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

  // --- Phase 6: Game Over ---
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
        : '🐺 پایان بازی کلمه مخفی!';

    const topScore = standings.length > 0 ? standings[0].score : 0;

    container.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: flex-end;">
          ${ctx.renderConnectionPill()}
        </div>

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
            <span style="font-size: 0.78rem; color: var(--text-muted);">${g.mode === 'insider' ? '🕵️ نفوذی' : '🐺 گرگینه'}</span>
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
                منتظر میزبان برای برگشت به لابی...
              </div>`
        }
        <button id="btn-ww-home" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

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
    if (['vote_merlin', 'vote_werewolf', 'vote_insider'].includes(g.phase)) {
      return renderVotePhase(container, ctx);
    }
    if (g.phase === 'round_reveal') return renderRoundReveal(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.WerewordsUI = {
    render,
    onStateUpdate,
    cleanup,
  };
})();
