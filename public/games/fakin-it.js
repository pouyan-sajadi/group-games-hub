(() => {
  const fi = {
    countdownInterval: null,
    lastCountdownBeep: null,
    isPeeking: false,
    activePhaseKey: null,
    renderedKey: null,
    lastConnHtml: '',
    lastLateJoinHtml: '',
  };

  function playFiSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'tap') {
      play(560, 0.07, 'triangle', 0.15, 0);
      play(740, 0.09, 'sine', 0.15, 0.05);
      if (navigator.vibrate) navigator.vibrate(22);
    } else if (kind === 'countdown_tick') {
      play(520, 0.12, 'triangle', 0.22, 0);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'freeze_horn') {
      play(660, 0.11, 'sawtooth', 0.2, 0);
      play(880, 0.26, 'triangle', 0.25, 0.09);
      if (navigator.vibrate) navigator.vibrate([70, 30, 110]);
    } else if (kind === 'vote_lock') {
      play(620, 0.08, 'sine', 0.18, 0);
      play(820, 0.12, 'triangle', 0.18, 0.07);
      if (navigator.vibrate) navigator.vibrate(30);
    } else if (kind === 'spy_caught') {
      play(523.25, 0.11, 'triangle', 0.22, 0);
      play(659.25, 0.11, 'triangle', 0.22, 0.09);
      play(783.99, 0.13, 'triangle', 0.24, 0.18);
      play(1046.5, 0.32, 'sine', 0.26, 0.28);
      if (navigator.vibrate) navigator.vibrate([50, 35, 85]);
    } else if (kind === 'spy_escaped') {
      play(370, 0.13, 'sawtooth', 0.16, 0);
      play(349.23, 0.14, 'sawtooth', 0.17, 0.13);
      play(293.66, 0.18, 'sawtooth', 0.18, 0.27);
      play(220, 0.32, 'sawtooth', 0.2, 0.44);
      if (navigator.vibrate) navigator.vibrate([90, 45, 130]);
    } else if (kind === 'task_miss') {
      play(420, 0.12, 'triangle', 0.17, 0);
      play(310, 0.2, 'triangle', 0.18, 0.12);
      if (navigator.vibrate) navigator.vibrate([45, 35, 55]);
    }
  }

  function stopCountdownLoop() {
    if (fi.countdownInterval !== null) {
      clearInterval(fi.countdownInterval);
      fi.countdownInterval = null;
    }
  }

  function releasePeek() {
    if (!fi.isPeeking) return;
    fi.isPeeking = false;
    const el = document.getElementById('fi-peek-card');
    if (el) el.classList.remove('peeking');
  }

  // Global couch-safe release listeners so releasing anywhere ALWAYS hides prompt/role immediately
  window.addEventListener('pointerup', releasePeek, { passive: true });
  window.addEventListener('pointercancel', releasePeek, { passive: true });
  window.addEventListener('touchend', releasePeek, { passive: true });
  window.addEventListener('touchcancel', releasePeek, { passive: true });
  window.addEventListener('blur', releasePeek, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releasePeek();
  });

  function cleanup() {
    stopCountdownLoop();
    fi.isPeeking = false;
    fi.lastCountdownBeep = null;
    fi.activePhaseKey = null;
    fi.renderedKey = null;
    fi.lastConnHtml = '';
    fi.lastLateJoinHtml = '';
  }

  function buildRenderedKey(ctx) {
    const r = (ctx && ctx.state && ctx.state.room) || {};
    const g = (ctx && ctx.state && ctx.state.game) || {};
    const isHost = Boolean(ctx && ctx.state && ctx.state.you === r.hostId);
    const gestureId = g.gesture && g.gesture.id ? g.gesture.id : '';
    const revGestureId = g.revealedGesture && g.revealedGesture.id ? g.revealedGesture.id : '';
    return [
      r.code || '',
      g.roundNumber || 0,
      g.taskNumber || 0,
      g.phase || '',
      Boolean(g.viewerIsParticipant),
      Boolean(g.viewerIsSpy),
      Boolean(g.viewerIsCaughtSpy),
      Boolean(g.viewerCanVote),
      Boolean(g.spyKnowsGesture),
      isHost,
      gestureId,
      g.promptText || '',
      revGestureId,
      g.revealedPrompt || '',
    ].join(':');
  }

  function canPatchCurrentDom(container, ctx, expectedPhase) {
    const nextKey = buildRenderedKey(ctx);
    if (fi.renderedKey !== nextKey) return false;
    const rootEl =
      container && typeof container.querySelector === 'function'
        ? container.querySelector('[data-fi-root]')
        : null;
    return Boolean(rootEl && rootEl.getAttribute('data-fi-root') === expectedPhase);
  }

  function patchSharedChrome(ctx) {
    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(document);
    }

    const connSlot = document.getElementById('fi-conn-slot');
    if (connSlot) {
      const nextConnHtml = ctx.renderConnectionPill();
      if (nextConnHtml !== fi.lastConnHtml) {
        fi.lastConnHtml = nextConnHtml;
        connSlot.innerHTML = nextConnHtml;
      }
    }

    const lateJoinSlot = document.getElementById('fi-late-join-slot');
    if (lateJoinSlot) {
      const nextLateJoinHtml = ctx.renderLateJoinOverlays();
      if (nextLateJoinHtml !== fi.lastLateJoinHtml) {
        fi.lastLateJoinHtml = nextLateJoinHtml;
        lateJoinSlot.innerHTML = nextLateJoinHtml;
        ctx.bindLateJoinHandlers();
      }
    }
  }

  function onStateUpdate(prevPhase, nextState, ctx) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'fakin-it') {
      cleanup();
      return;
    }

    const phaseKey = `${g.roundNumber}:${g.taskNumber}:${g.phase}`;
    if (fi.activePhaseKey !== phaseKey) {
      fi.activePhaseKey = phaseKey;
      fi.isPeeking = false;
      fi.lastCountdownBeep = null;
    }

    if (g.phase !== 'task_countdown') {
      stopCountdownLoop();
    }

    // Local-only phase transition SFX
    if (prevPhase !== g.phase) {
      if (g.phase === 'task_reveal') {
        playFiSound(ctx, 'freeze_horn');
      } else if (g.phase === 'task_result' && g.lastTaskResult) {
        if (g.lastTaskResult.bannerTone === 'partial') {
          playFiSound(ctx, 'spy_caught');
        } else {
          playFiSound(ctx, 'task_miss');
        }
      } else if (g.phase === 'round_reveal' && g.lastRoundResult) {
        playFiSound(
          ctx,
          g.lastRoundResult.outcome === 'spies_caught' ? 'spy_caught' : 'spy_escaped'
        );
      } else if (g.phase === 'game_over') {
        playFiSound(ctx, 'spy_caught');
      }
    }
  }

  function renderTopBar(g, ctx, { showTaskPill = true } = {}) {
    const { toFarsiDigits } = ctx;
    const connHtml = ctx.renderConnectionPill();
    fi.lastConnHtml = connHtml;
    const topControls =
      typeof ctx.renderRoomTopControls === 'function'
        ? ctx.renderRoomTopControls(`<span id="fi-conn-slot">${connHtml}</span>`)
        : '';
    return `
      ${topControls}
      <div class="row" style="justify-content: space-between; flex-wrap: wrap;">
        <span class="pill">🕵️ تابلو نکن! • دور ${toFarsiDigits(g.roundNumber)} از ${toFarsiDigits(g.totalRounds)}</span>
        ${
          showTaskPill
            ? `<span class="pill fi-task-pill">⚡ حرکت ${toFarsiDigits(g.taskNumber)} از ${toFarsiDigits(g.tasksPerRound || 3)}</span>`
            : ''
        }
      </div>
    `;
  }

  function renderLateJoinSlot(ctx) {
    const html = ctx.renderLateJoinOverlays();
    fi.lastLateJoinHtml = html;
    return `<div id="fi-late-join-slot">${html}</div>`;
  }

  function renderHoldToPeekCard(g, ctx) {
    const { escapeHtml } = ctx;
    if (!g.viewerIsParticipant) {
      return `
        <div class="fi-spectator-pill">
          🍿 شما در این دور تماشاچی هستید — از دور بعدی وارد بازی می‌شی!
        </div>
      `;
    }

    if (g.viewerIsCaughtSpy) {
      return `
        <div class="fi-caught-banner">
          🎯 دستت تو این دور رو شد! ولی هم‌تیمی جاست‌ت هنوز آزاده — ساکت بمون و تماشا کن 🤫
        </div>
      `;
    }

    const isSpy = Boolean(g.viewerIsSpy);
    const theme = isSpy ? 'spy' : 'honest';
    const gesture = g.gesture;
    const fellowSpies = Array.isArray(g.fellowSpies) ? g.fellowSpies : [];

    // Fail-safe: NEVER render with `.peeking` class on initial/full mount
    return `
      <div
        id="fi-peek-card"
        class="fi-peek-card theme-${theme}"
        role="button"
        tabindex="0"
        aria-label="انگشتت رو نگه دار برای دیدن کارت مخفی"
      >
        <div class="fi-peek-locked">
          <div class="fi-peek-eye">🫣</div>
          <div class="fi-peek-prompt">انگشتت رو اینجا نگه دار برای دیدن دستورت</div>
          <div class="fi-peek-sub">تا دستت رو برداری دوباره مخفی می‌شه — مراقب بغل‌دستیت باش! 🤫</div>
        </div>

        <div class="fi-peek-secret">
          ${
            isSpy
              ? `
            <div class="fi-role-badge spy">
              <span>🕵️ تو جاسوسی! (تابلو نکن!)</span>
            </div>

            ${
              gesture
                ? `
              <div class="fi-gesture-box spy-hint">
                <div class="fi-gesture-label">نوع حرکت این دست:</div>
                <div class="fi-gesture-main">${escapeHtml(gesture.emoji)} ${escapeHtml(gesture.nameFa)}</div>
                <div class="fi-gesture-sub">${escapeHtml(gesture.instructionFa)}</div>
              </div>
              <div class="fi-spy-tip">
                سوال رو نمی‌دونی! تو لحظه شمارش <strong>با اعتماد‌به‌نفس</strong> یه حرکت طبیعی انجام بده و بعدش زیرکانه از خودت دفاع کن! 😎
              </div>
            `
                : `
              <div class="fi-gesture-box blind">
                <div class="fi-gesture-label">🙈 حالت کور فعاله!</div>
                <div class="fi-gesture-main">حتی نوع حرکت رو هم نمی‌دونی!</div>
                <div class="fi-gesture-sub">گوش‌به‌زنگ باش! تو لحظه ۳-۲-۱ با سرعت نور از رو بقیه تقلید کن و به روی خودت نیار! 🎭</div>
              </div>
            `
            }

            ${
              fellowSpies.length > 0
                ? `
              <div class="fi-allies-box">
                <span>🕵️ هم‌تیمی جاسوس:</span>
                <span dir="ltr" class="fi-allies-names">${fellowSpies
                  .map((s) => `@${escapeHtml(s.username)}${s.caught ? ' (لو رفته)' : ''}`)
                  .join(' ، ')}</span>
              </div>
            `
                : ''
            }
          `
              : `
            <div class="fi-role-badge honest">
              <span>${escapeHtml((gesture && gesture.emoji) || '✨')} ${escapeHtml((gesture && gesture.nameFa) || 'حرکت مخفی')}</span>
            </div>

            <div class="fi-prompt-box">
              <div class="fi-prompt-text">${escapeHtml(g.promptText || '')}</div>
            </div>

            <div class="fi-honest-tip">
              ${escapeHtml((gesture && gesture.instructionFa) || '')} — تو شمارش ۱-۲-۳ همزمان انجامش بده!
            </div>
          `
          }
        </div>
      </div>
    `;
  }

  function bindHoldToPeek() {
    const el = document.getElementById('fi-peek-card');
    if (!el) return;

    const startPeek = (e) => {
      if (e && e.cancelable) e.preventDefault();
      fi.isPeeking = true;
      el.classList.add('peeking');
      if (navigator.vibrate) navigator.vibrate(15);
    };

    const endPeek = () => {
      fi.isPeeking = false;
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

  function renderReadyListItems(participants, state, escapeHtml) {
    return participants
      .map((p) => {
        const isMe = p.id === state.you;
        return `
          <div class="sc-player-row ${p.ready ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
            <div class="player-name">
              <span class="dot ${p.connected ? '' : 'off'}"></span>
              <span>
                <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.caught ? ' 🎯 لو رفته' : ''}
              </span>
            </div>
            <span class="sc-ready-pill ${p.ready ? 'yes' : 'no'}">
              ${!p.connected ? '⚪ آفلاین' : p.ready ? '✅ آماده' : '👀 در حال خوندن'}
            </span>
          </div>
        `;
      })
      .join('');
  }

  function patchTaskPrompt(ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const participants = g.participants || [];

    patchSharedChrome(ctx);

    const readyCountEl = document.getElementById('fi-ready-count');
    if (readyCountEl) {
      readyCountEl.textContent = `${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر`;
    }

    const readyListEl = document.getElementById('fi-ready-list');
    if (readyListEl) {
      readyListEl.innerHTML = renderReadyListItems(participants, state, escapeHtml);
    }

    const readyBtn = document.getElementById('btn-fi-ready');
    if (readyBtn) {
      if (g.viewerReady) {
        readyBtn.disabled = true;
        readyBtn.className = 'card fi-ready-wait';
        readyBtn.textContent = `✅ آماده‌ای! منتظر بقیه (${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)})`;
      } else {
        readyBtn.disabled = false;
        readyBtn.className = 'btn btn-green';
        readyBtn.textContent = '✅ خوندم و آماده‌ام';
      }
    }

    const hostNoteEl = document.getElementById('fi-host-countdown-note');
    if (hostNoteEl) {
      hostNoteEl.textContent = `👀 ${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر آماده شدن — همه آماده شن خودکار شروع می‌شه!`;
    }
  }

  // --- Phase 1: Task Prompt (Couch-Safe Hold-to-Peek + In-Place Patching!) ---
  function renderTaskPrompt(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'task_prompt')) {
      patchTaskPrompt(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const participants = g.participants || [];

    fi.isPeeking = false;
    fi.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-fi-root="task_prompt">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="fi-phase-header">
          <div class="fi-phase-title">🤫 حرکت ${toFarsiDigits(g.taskNumber)} از ${toFarsiDigits(g.tasksPerRound || 3)}</div>
          <div class="fi-phase-sub">
            مخفیانه کارتت رو بخون، آماده شو و گوشی رو بذار پایین! به محض آماده شدن همه، شمارش ۳-۲-۱ شروع می‌شه.
          </div>
        </div>

        ${renderHoldToPeekCard(g, ctx)}

        ${
          g.viewerIsParticipant
            ? `
          <button
            id="btn-fi-ready"
            type="button"
            class="${g.viewerReady ? 'card fi-ready-wait' : 'btn btn-green'}"
            style="min-height: 58px; font-size: 1.08rem; width: 100%;"
            ${g.viewerReady ? 'disabled' : ''}
          >
            ${
              g.viewerReady
                ? `✅ آماده‌ای! منتظر بقیه (${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)})`
                : '✅ خوندم و آماده‌ام'
            }
          </button>
        `
            : ''
        }

        ${
          isHost
            ? `
          <section class="card fi-host-bar">
            <div id="fi-host-countdown-note" class="fi-host-bar-note">
              👀 ${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر آماده شدن — همه آماده شن خودکار شروع می‌شه!
            </div>
            <div class="row">
              <button id="btn-fi-start-countdown" type="button" class="btn btn-primary btn-sm grow" style="min-height: 46px;">
                ▶️ شروع شمارش (الان!)
              </button>
              <button id="btn-fi-back-lobby" type="button" class="btn btn-danger btn-sm" style="min-height: 46px;">
                لابی
              </button>
            </div>
          </section>
        `
            : ''
        }

        <section class="card">
          <div class="card-title">
            <span>👥 وضعیت آمادگی</span>
            <span id="fi-ready-count" style="font-size: 0.82rem; color: var(--text-muted);">
              ${toFarsiDigits(g.connectedReadyCount)} از ${toFarsiDigits(g.connectedParticipantsCount)} نفر
            </span>
          </div>
          <div id="fi-ready-list" class="sc-player-list">
            ${renderReadyListItems(participants, state, escapeHtml)}
          </div>
        </section>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindHoldToPeek();

    const readyBtn = document.getElementById('btn-fi-ready');
    if (readyBtn) {
      readyBtn.addEventListener('click', () => {
        if (readyBtn.disabled) return;
        ctx.ensureAudio();
        playFiSound(ctx, 'tap');
        releasePeek();
        readyBtn.disabled = true;
        ctx.sendWS({ type: 'fi_ready' });
      });
    }

    const startBtn = document.getElementById('btn-fi-start-countdown');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playFiSound(ctx, 'tap');
        releasePeek();
        startBtn.disabled = true;
        ctx.sendWS({ type: 'fi_start_countdown' });
      });
    }

    const backBtn = document.getElementById('btn-fi-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 2: Synced 3-2-1-FREEZE! (ALL prompts hidden!) ---
  function startCountdownLoop(ctx) {
    stopCountdownLoop();
    const tick = () => {
      const cur = ctx.state.game;
      if (!cur || cur.gameType !== 'fakin-it' || cur.phase !== 'task_countdown') {
        stopCountdownLoop();
        return;
      }
      const nowServer = Date.now() + (ctx.state.serverOffsetMs || 0);
      const remMs = (cur.phaseEndsAt || nowServer) - nowServer;
      const num = Math.max(0, Math.ceil(remMs / 1000));

      const numEl = document.getElementById('fi-countdown-num');
      const labelEl = document.getElementById('fi-countdown-label');
      const orbEl = document.getElementById('fi-countdown-orb');

      if (num > 0) {
        if (numEl) numEl.textContent = ctx.toFarsiDigits(num);
        if (labelEl) labelEl.textContent = 'چشم‌ها به جمع! آماده انجام حرکت باش...';
        if (orbEl) orbEl.classList.remove('freeze');
        if (fi.lastCountdownBeep !== num) {
          fi.lastCountdownBeep = num;
          playFiSound(ctx, 'countdown_tick');
          if (numEl) {
            numEl.classList.remove('fi-pop');
            void numEl.offsetWidth;
            numEl.classList.add('fi-pop');
          }
        }
      } else {
        if (numEl) numEl.textContent = '❄️';
        if (labelEl) labelEl.textContent = 'الان حرکت رو انجام بدین!! فریز شو!';
        if (orbEl) orbEl.classList.add('freeze');
      }
    };

    tick();
    fi.countdownInterval = setInterval(tick, 80);
  }

  function renderTaskCountdown(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'task_countdown')) {
      patchSharedChrome(ctx);
      if (fi.countdownInterval === null) startCountdownLoop(ctx);
      return;
    }

    const { toFarsiDigits } = ctx;
    const g = ctx.state.game;
    fi.isPeeking = false;
    fi.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen fi-countdown-screen" data-fi-root="task_countdown">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="fi-countdown-stage">
          <div class="fi-countdown-kicker">
            👀 حرکت ${toFarsiDigits(g.taskNumber)} • سرها بالا، نگاه به هم!
          </div>

          <div id="fi-countdown-orb" class="fi-countdown-orb">
            <div class="fi-countdown-ring"></div>
            <div id="fi-countdown-num" class="fi-countdown-num fi-pop">۳</div>
          </div>

          <div id="fi-countdown-label" class="fi-countdown-label">
            چشم‌ها به جمع! آماده انجام حرکت باش...
          </div>

          <div class="fi-countdown-hint">
            به محض صفر شدن، حرکت رو همزمان انجام بده و همون‌طور فریز شو!
          </div>
        </div>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    startCountdownLoop(ctx);
  }

  // --- Phase 3: Task Reveal (Prompt Flashes HUGE + Simultaneous Phone Vote + In-Place Patching!) ---
  function renderVoteStatusItems(participants, state, escapeHtml) {
    return participants
      .map((p) => {
        const isMe = p.id === state.you;
        const statusHtml = p.caught
          ? '<span class="sc-ready-pill no">🎯 لو رفته</span>'
          : !p.connected
          ? '<span class="sc-ready-pill no">⚪ آفلاین</span>'
          : p.hasVoted
          ? '<span class="sc-ready-pill yes">✅ رای داد</span>'
          : '<span class="sc-ready-pill no">🤔 در حال تصمیم</span>';
        return `
          <div class="sc-player-row ${p.hasVoted ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
            <div class="player-name">
              <span class="dot ${p.connected ? '' : 'off'}"></span>
              <span><span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}</span>
            </div>
            ${statusHtml}
          </div>
        `;
      })
      .join('');
  }

  function patchTaskReveal(ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const participants = g.participants || [];

    patchSharedChrome(ctx);

    const voteCountEl = document.getElementById('fi-vote-count');
    if (voteCountEl) {
      voteCountEl.textContent = `${toFarsiDigits(g.votesCount)} از ${toFarsiDigits(g.connectedEligibleVotersCount)} رای`;
    }

    const voteListEl = document.getElementById('fi-vote-status-list');
    if (voteListEl) {
      voteListEl.innerHTML = renderVoteStatusItems(participants, state, escapeHtml);
    }

    const myVoteBanner = document.getElementById('fi-my-vote-banner');
    const hasVoted = g.viewerVote !== null && g.viewerVote !== undefined;
    if (myVoteBanner) {
      if (hasVoted) {
        let targetText = '⏭️ فعلاً مطمئن نیستم (بریم حرکت بعدی)';
        if (g.viewerVote !== 'skip') {
          const targetP = participants.find((p) => p.id === g.viewerVote);
          targetText = `👉 <span dir="ltr">@${escapeHtml(targetP ? targetP.username : 'بازیکن')}</span>`;
        }
        myVoteBanner.classList.remove('hidden');
        myVoteBanner.innerHTML = `✅ رایت ثبت شد: <strong>${targetText}</strong> — منتظر رای بقیه (${toFarsiDigits(g.votesCount)} از ${toFarsiDigits(g.connectedEligibleVotersCount)})`;
      } else {
        myVoteBanner.classList.add('hidden');
      }
    }

    // Update vote button states IN-PLACE without destroying DOM nodes mid-tap!
    document.querySelectorAll('[data-fi-vote]').forEach((btn) => {
      const val = btn.getAttribute('data-fi-vote');
      if (hasVoted) {
        btn.disabled = true;
        btn.classList.toggle('selected', val === g.viewerVote);
      } else {
        btn.disabled = false;
        btn.classList.remove('selected');
      }
    });
  }

  function renderTaskReveal(container, ctx) {
    if (canPatchCurrentDom(container, ctx, 'task_reveal')) {
      patchTaskReveal(ctx);
      return;
    }

    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const participants = g.participants || [];
    const gesture = g.revealedGesture || {};
    const hasVoted = g.viewerVote !== null && g.viewerVote !== undefined;
    const isFinalTask = !g.canSkipVote;

    const candidates = participants.filter((p) => p.id !== state.you && !p.caught);

    let myVoteText = '';
    if (hasVoted) {
      if (g.viewerVote === 'skip') {
        myVoteText = '⏭️ فعلاً مطمئن نیستم (بریم حرکت بعدی)';
      } else {
        const targetP = participants.find((p) => p.id === g.viewerVote);
        myVoteText = `👉 <span dir="ltr">@${escapeHtml(targetP ? targetP.username : 'بازیکن')}</span>`;
      }
    }

    fi.isPeeking = false;
    fi.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-fi-root="task_reveal">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}

        <section class="fi-reveal-prompt-card">
          <div class="fi-reveal-badge">
            ${escapeHtml(gesture.emoji || '✨')} ${escapeHtml(gesture.nameFa || 'سوال واقعی این حرکت')}
          </div>
          <div class="fi-reveal-prompt-text">${escapeHtml(g.revealedPrompt || '')}</div>
          <div class="fi-reveal-sub">
            🔥 الان وقت بازجوییه! کی مکث کرد، کی قیافه‌ش تابلو بود یا از رو بقیه تقلید کرد؟
          </div>
        </section>

        ${
          g.viewerCanVote
            ? `
          <section class="card fi-vote-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>🗳️ به کی شک داری؟ (رای مخفی)</span>
              <span class="fi-vote-rule-pill ${isFinalTask ? 'final' : ''}">
                ${isFinalTask ? '🔥 حرکت آخر • رای اجباری!' : 'نیاز به اکثریت (بیش از نصف)'}
              </span>
            </div>

            <div id="fi-my-vote-banner" class="fi-my-vote-banner ${hasVoted ? '' : 'hidden'}">
              ${
                hasVoted
                  ? `✅ رایت ثبت شد: <strong>${myVoteText}</strong> — منتظر رای بقیه (${toFarsiDigits(g.votesCount)} از ${toFarsiDigits(g.connectedEligibleVotersCount)})`
                  : ''
              }
            </div>

            <div id="fi-vote-grid" class="fi-vote-grid">
              ${candidates
                .map(
                  (p) => `
                <button
                  type="button"
                  class="fi-vote-btn ${hasVoted && g.viewerVote === p.id ? 'selected' : ''}"
                  data-fi-vote="${escapeHtml(p.id)}"
                  ${hasVoted ? 'disabled' : ''}
                >
                  <span class="fi-vote-icon">👉</span>
                  <span dir="ltr" class="fi-vote-name">@${escapeHtml(p.username)}</span>
                </button>
              `
                )
                .join('')}
            </div>

            ${
              g.canSkipVote
                ? `
              <button
                type="button"
                class="btn btn-secondary fi-skip-btn ${hasVoted && g.viewerVote === 'skip' ? 'selected' : ''}"
                data-fi-vote="skip"
                ${hasVoted ? 'disabled' : ''}
              >
                ⏭️ فعلاً مطمئن نیستم (بریم حرکت بعدی)
              </button>
            `
                : `
              <div class="fi-final-task-warn">
                ⚠️ حرکت آخر این دوره! دیگه گزینه «رد شدن» نیست — باید جاسوس رو شکار کنین!
              </div>
            `
            }
          </section>
        `
            : `
          <div class="fi-spectator-pill">
            ${
              g.viewerIsCaughtSpy
                ? '🎯 تو تو این دور لو رفتی — بقیه دارن برای پیدا کردن هم‌تیمی جاست‌ت رای می‌دن!'
                : '🍿 شما در این دور تماشاچی هستید — بازیکنان دارن رای می‌دن!'
            }
          </div>
        `
        }

        <section class="card">
          <div class="card-title">
            <span>📊 وضعیت رای‌گیری</span>
            <span id="fi-vote-count" style="font-size: 0.82rem; color: var(--text-muted);">
              ${toFarsiDigits(g.votesCount)} از ${toFarsiDigits(g.connectedEligibleVotersCount)} رای
            </span>
          </div>
          <div id="fi-vote-status-list" class="sc-player-list">
            ${renderVoteStatusItems(participants, state, escapeHtml)}
          </div>
        </section>

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-fi-close-vote" type="button" class="btn btn-accent btn-sm grow" style="min-height: 46px;">
              🔒 بستن رای‌گیری و اعلام نتیجه
            </button>
            <button id="btn-fi-back-lobby" type="button" class="btn btn-danger btn-sm" style="min-height: 46px;">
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

    document.querySelectorAll('[data-fi-vote]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const targetId = btn.getAttribute('data-fi-vote');
        ctx.ensureAudio();
        playFiSound(ctx, 'vote_lock');
        document.querySelectorAll('[data-fi-vote]').forEach((b) => {
          b.disabled = true;
          b.classList.toggle('selected', b === btn);
        });
        ctx.sendWS({ type: 'fi_vote', targetId });
      });
    });

    const closeBtn = document.getElementById('btn-fi-close-vote');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        closeBtn.disabled = true;
        ctx.sendWS({ type: 'fi_close_vote' });
      });
    }

    const backBtn = document.getElementById('btn-fi-back-lobby');
    if (backBtn) {
      backBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  function renderVoteTallyCard(tallyList, skipCount, ctx, title = '🗳️ نتیجه آرا') {
    const { toFarsiDigits, escapeHtml } = ctx;
    const hasCandidates = Array.isArray(tallyList) && tallyList.length > 0;
    return `
      <section class="card">
        <div class="card-title">
          <span>${title}</span>
          ${
            skipCount > 0
              ? `<span style="font-size: 0.78rem; color: var(--text-muted);">⏭️ ${toFarsiDigits(skipCount)} نفر مطمئن نبودن</span>`
              : ''
          }
        </div>
        ${
          !hasCandidates
            ? `<div style="text-align:center; color: var(--text-muted); font-size: 0.9rem; padding: 6px 0;">
                ${skipCount > 0 ? 'همه ترجیح دادن فعلاً رد بشن و حرکت بعدی رو ببینن!' : 'رایی ثبت نشد.'}
              </div>`
            : `
          <div class="fi-tally-list">
            ${tallyList
              .map(
                (t) => `
              <div class="fi-tally-row">
                <div>
                  <div class="fi-tally-target"><span dir="ltr">@${escapeHtml(t.username)}</span></div>
                  <div class="fi-tally-voters">
                    رای‌دهندگان: ${t.voters.map((v) => `<span dir="ltr">@${escapeHtml(v.username)}</span>`).join('، ')}
                  </div>
                </div>
                <span class="fi-tally-count">${toFarsiDigits(t.count)} رای</span>
              </div>
            `
              )
              .join('')}
          </div>
        `
        }
      </section>
    `;
  }

  // --- Phase 4: Task Result (Between Tasks 1 -> 2 -> 3 when Spy survives or 1 of 2 spies caught) ---
  function renderTaskResult(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastTaskResult;
    const isHost = state.you === state.room.hostId;
    if (!res) return;

    fi.isPeeking = false;
    fi.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-fi-root="task_result">
        ${renderTopBar(g, ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="fi-result-banner tone-${escapeHtml(res.bannerTone || 'neutral')}">
          <div class="fi-result-emoji">
            ${res.bannerTone === 'partial' ? '🎯' : res.bannerTone === 'miss' ? '😅' : '🕵️'}
          </div>
          <h2>${escapeHtml(res.titleFa)}</h2>
          <p>${escapeHtml(res.subtitleFa)}</p>
        </div>

        ${renderVoteTallyCard(res.tallyList, res.skipCount, ctx, `🗳️ آرای حرکت ${toFarsiDigits(res.taskNumber)}`)}

        ${
          isHost
            ? `
          <button id="btn-fi-next-task" type="button" class="btn btn-green" style="min-height: 58px; font-size: 1.1rem;">
            ➡️ حرکت بعدی (حرکت ${toFarsiDigits(res.nextTaskNumber)} از ${toFarsiDigits(g.tasksPerRound || 3)})
          </button>
          <button id="btn-fi-back-lobby" type="button" class="btn btn-secondary btn-sm" style="width: 100%;">
            برگشت به لابی
          </button>
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای شروع حرکت ${toFarsiDigits(res.nextTaskNumber)}...
          </div>
        `
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    const nextTaskBtn = document.getElementById('btn-fi-next-task');
    if (nextTaskBtn) {
      nextTaskBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playFiSound(ctx, 'tap');
        nextTaskBtn.disabled = true;
        ctx.sendWS({ type: 'fi_next_task' });
      });
    }

    const backBtn = document.getElementById('btn-fi-back-lobby');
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

    const spies = res.spies || [];
    const breakdown = res.playersBreakdown || [];

    fi.isPeeking = false;
    fi.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-fi-root="round_reveal">
        ${renderTopBar(g, ctx, { showTaskPill: false })}
        ${renderLateJoinSlot(ctx)}

        <div class="fi-spy-reveal-card tone-${escapeHtml(res.bannerTone || 'spy')}">
          <div class="fi-spy-reveal-kicker">
            ${spies.length > 1 ? '🕵️ جاسوس‌های این دور:' : '🕵️ جاسوس این دور کی بود؟'}
          </div>
          <div class="fi-spy-reveal-names">
            ${spies
              .map(
                (s) => `
              <div class="fi-spy-pill ${s.caught ? 'caught' : 'escaped'}">
                <span dir="ltr">@${escapeHtml(s.username)}</span>
                <span>${s.caught ? '🎯 لو رفت!' : '💨 فرار کرد!'}</span>
              </div>
            `
              )
              .join('')}
          </div>
          <h2 class="fi-spy-reveal-title">${escapeHtml(res.titleFa)}</h2>
          <p class="fi-spy-reveal-reason">${escapeHtml(res.reasonFa)}</p>
        </div>

        ${
          res.finalVoteTally && (res.finalVoteTally.length > 0 || res.finalSkipCount > 0)
            ? renderVoteTallyCard(res.finalVoteTally, res.finalSkipCount, ctx, '🗳️ رای‌گیری نهایی این دور')
            : ''
        }

        <section class="card">
          <div class="card-title">✨ امتیازات این دور</div>
          <div class="fi-breakdown-list">
            ${breakdown
              .map((p) => {
                const isMe = p.id === state.you;
                return `
                  <div class="fi-breakdown-row ${p.isSpy ? 'spy' : 'honest'}">
                    <div class="fi-breakdown-main">
                      <span style="font-size: 1.35rem;">${p.isSpy ? '🕵️' : '😇'}</span>
                      <div>
                        <div style="font-weight: 800; font-size: 0.94rem;">
                          <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}
                        </div>
                        <div class="lb-meta">
                          ${p.isSpy ? (p.caught ? 'جاسوس (لو رفته)' : 'جاسوس (قسر در رفت!)') : 'بازیکن صادق'}
                        </div>
                      </div>
                    </div>
                    <span class="ww-pts-badge ${p.pointsEarned > 0 ? 'earned' : ''}">
                      ${p.pointsEarned > 0 ? `+${toFarsiDigits(p.pointsEarned)} امتیاز` : '۰ امتیاز'}
                    </span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        <section class="card">
          <div class="card-title">
            <span>📊 جدول کل امتیازات</span>
            <span style="font-size: 0.78rem; color: var(--text-muted);">دور ${toFarsiDigits(g.roundNumber)} از ${toFarsiDigits(g.totalRounds)}</span>
          </div>
          ${leaderboard
            .map((p, idx) => {
              const isMe = p.id === state.you;
              return `
                <div class="rank-row ${idx === 0 && p.score > 0 ? 'first' : ''}">
                  <span>${idx === 0 && p.score > 0 ? '🥇 ' : `${toFarsiDigits(idx + 1)}. `}<span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}</span>
                  <span style="font-weight: 900; color: #fde047;">${toFarsiDigits(p.score)} امتیاز</span>
                </div>
              `;
            })
            .join('')}
        </section>

        ${
          isHost
            ? `
          <button id="btn-fi-next-round" type="button" class="btn btn-green" style="min-height: 58px; font-size: 1.1rem;">
            ${
              isLastRound
                ? '🏆 دیدن نتیجه نهایی بازی'
                : `⬅️ دور بعدی (دور ${toFarsiDigits(g.roundNumber + 1)} از ${toFarsiDigits(g.totalRounds)})`
            }
          </button>
          <button id="btn-fi-back-lobby" type="button" class="btn btn-secondary btn-sm" style="width: 100%;">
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

    const nextRoundBtn = document.getElementById('btn-fi-next-round');
    if (nextRoundBtn) {
      nextRoundBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playFiSound(ctx, 'tap');
        nextRoundBtn.disabled = true;
        ctx.sendWS({ type: 'fi_next_round' });
      });
    }

    const backBtn = document.getElementById('btn-fi-back-lobby');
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
        : '🕵️ پایان بازی تابلو نکن!';

    const topScore = standings.length > 0 ? standings[0].score : 0;

    fi.isPeeking = false;
    fi.renderedKey = buildRenderedKey(ctx);

    container.innerHTML = `
      <main class="screen" data-fi-root="game_over">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(`<span id="fi-conn-slot">${ctx.renderConnectionPill()}</span>`)
            : `<div class="row" style="justify-content: flex-end;"><span id="fi-conn-slot">${ctx.renderConnectionPill()}</span></div>`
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
            <span style="font-size: 0.78rem; color: var(--text-muted);">🕵️ تابلو نکن!</span>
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
                    <div class="lb-meta">
                      🕵️ ${toFarsiDigits(p.timesSpy || 0)} بار جاسوس • 🎯 ${toFarsiDigits(p.spiesCaught || 0)} شکار
                    </div>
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
                  <div style="font-weight: 800; font-size: 0.94rem;">
                    دور ${toFarsiDigits(h.roundNumber)}: ${escapeHtml(h.titleFa)}
                  </div>
                  <div class="lb-meta">
                    جاسوس: ${(h.spies || [])
                      .map((s) => `<span dir="ltr">@${escapeHtml(s.username)}</span>${s.caught ? ' (لو رفت)' : ' (فرار کرد)'}`)
                      .join(' ، ')} • ${toFarsiDigits(h.tasksPlayed)} حرکت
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
            ? '<button id="btn-fi-play-again" class="btn btn-green">🔄 برگشت به لابی</button>'
            : `<div class="card" style="text-align: center; color: #cbd5e1; font-weight: 700;">
                ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای برگشت به لابی...
              </div>`
        }
        <button id="btn-fi-home" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    const againBtn = document.getElementById('btn-fi-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
    document.getElementById('btn-fi-home').addEventListener('click', () => ctx.leaveToHome());
  }

  function render(container, ctx) {
    const g = ctx.state.game;
    if (!g) return;
    if (g.phase === 'task_prompt') return renderTaskPrompt(container, ctx);
    if (g.phase === 'task_countdown') return renderTaskCountdown(container, ctx);
    if (g.phase === 'task_reveal') return renderTaskReveal(container, ctx);
    if (g.phase === 'task_result') return renderTaskResult(container, ctx);
    if (g.phase === 'round_reveal') return renderRoundReveal(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.FakinItUI = {
    render,
    onStateUpdate,
    cleanup,
  };
})();
