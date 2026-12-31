(() => {
  const rc = {
    renderedKey: null,
    lastConnHtml: '',
    lastLateJoinHtml: '',
    lastUrgentSecond: null,
    lastWordId: null,
    lastEventAt: 0,
    timerInterval: null,
    lastCtx: null,
    nextTurnSentForIndex: null,
    skipTurnSentForIndex: null,
    startTurnSentForIndex: null,
  };

  function getServerNow(ctx) {
    if (ctx && typeof ctx.getServerNow === 'function') {
      return ctx.getServerNow();
    }
    const offset = (ctx && ctx.state && Number(ctx.state.serverOffsetMs)) || 0;
    return Date.now() + offset;
  }

  function playRcTone(ctx, freq, duration, type = 'sine', volume = 0.2, delay = 0) {
    if (!ctx) return;
    if (typeof ctx.playTone === 'function') {
      ctx.playTone(freq, duration, type, volume, delay);
    } else if (typeof ctx.playBeep === 'function') {
      ctx.playBeep(freq, duration);
    }
  }

  function playRcSound(ctx, kind) {
    if (!ctx) return;
    if (kind === 'turn_start') {
      playRcTone(ctx, 523.25, 0.1, 'triangle', 0.2, 0);
      playRcTone(ctx, 783.99, 0.18, 'triangle', 0.22, 0.09);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'correct') {
      playRcTone(ctx, 587.33, 0.09, 'sine', 0.22, 0);
      playRcTone(ctx, 880, 0.18, 'sine', 0.24, 0.075);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'pass') {
      playRcTone(ctx, 350, 0.09, 'triangle', 0.15, 0);
      playRcTone(ctx, 250, 0.14, 'triangle', 0.14, 0.075);
      if (navigator.vibrate) navigator.vibrate([22, 20, 22]);
    } else if (kind === 'foul') {
      playRcTone(ctx, 260, 0.12, 'sawtooth', 0.18, 0);
      playRcTone(ctx, 185, 0.2, 'sawtooth', 0.2, 0.1);
      if (navigator.vibrate) navigator.vibrate([65, 35, 65]);
    } else if (kind === 'tick') {
      playRcTone(ctx, 820, 0.055, 'sine', 0.14, 0);
    } else if (kind === 'time_up') {
      playRcTone(ctx, 440, 0.15, 'sawtooth', 0.18, 0);
      playRcTone(ctx, 330, 0.17, 'sawtooth', 0.18, 0.15);
      playRcTone(ctx, 233.08, 0.32, 'sawtooth', 0.2, 0.32);
      if (navigator.vibrate) navigator.vibrate([110, 55, 160]);
    } else if (kind === 'game_over') {
      playRcTone(ctx, 523.25, 0.1, 'triangle', 0.22, 0);
      playRcTone(ctx, 659.25, 0.1, 'triangle', 0.22, 0.09);
      playRcTone(ctx, 783.99, 0.12, 'triangle', 0.24, 0.18);
      playRcTone(ctx, 1046.5, 0.32, 'sine', 0.26, 0.28);
      if (navigator.vibrate) navigator.vibrate([45, 30, 45, 30, 95]);
    }
  }

  function formatTimerSec(sec, toFarsiDigits) {
    const safe = Math.max(0, Math.floor(sec));
    const mins = Math.floor(safe / 60);
    const rem = safe % 60;
    const padded = rem < 10 ? `0${rem}` : String(rem);
    return toFarsiDigits(`${mins}:${padded}`);
  }

  function stopTimerLoop() {
    if (rc.timerInterval) {
      clearInterval(rc.timerInterval);
      rc.timerInterval = null;
    }
  }

  function onTick(ctx) {
    const activeCtx = ctx || rc.lastCtx;
    if (!activeCtx || !activeCtx.state || !activeCtx.state.game) return;
    const g = activeCtx.state.game;
    if (g.gameType !== 'reverse-charades' || g.phase !== 'turn_active' || !g.turnEndsAt) {
      stopTimerLoop();
      return;
    }

    const nowServer = getServerNow(activeCtx);
    const totalMs = Math.max(1000, (Number(g.turnDuration) || 90) * 1000);
    const remMs = Math.max(0, g.turnEndsAt - nowServer);
    const sec = Math.max(0, Math.ceil(remMs / 1000));
    const pct = Math.max(0, Math.min(100, (remMs / totalMs) * 100));
    const isUrgent = sec <= 10;

    const timerEl = document.getElementById('rc-live-timer');
    if (timerEl) {
      const text = `⏱ ${formatTimerSec(sec, activeCtx.toFarsiDigits)}`;
      if (timerEl.textContent !== text) timerEl.textContent = text;
      timerEl.classList.toggle('urgent', isUrgent);
    }

    const barEl = document.getElementById('rc-timer-fill');
    if (barEl) {
      barEl.style.width = `${pct.toFixed(1)}%`;
      barEl.classList.toggle('urgent', isUrgent);
    }

    if (sec > 0 && sec <= 10 && rc.lastUrgentSecond !== sec) {
      rc.lastUrgentSecond = sec;
      playRcSound(activeCtx, 'tick');
    }
  }

  function ensureTimerLoop(ctx) {
    rc.lastCtx = ctx;
    stopTimerLoop();
    onTick(ctx);
    rc.timerInterval = setInterval(() => onTick(rc.lastCtx), 100);
  }

  function resetLocalState() {
    stopTimerLoop();
    rc.renderedKey = null;
    rc.lastConnHtml = '';
    rc.lastLateJoinHtml = '';
    rc.lastUrgentSecond = null;
    rc.lastWordId = null;
    rc.lastEventAt = 0;
    rc.lastCtx = null;
    rc.nextTurnSentForIndex = null;
    rc.skipTurnSentForIndex = null;
    rc.startTurnSentForIndex = null;
  }

  function onStateUpdate(prevPhase, nextState, ctx, msg) {
    rc.lastCtx = ctx;
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'reverse-charades') {
      resetLocalState();
      return;
    }

    if (prevPhase !== g.phase) {
      rc.nextTurnSentForIndex = null;
      rc.skipTurnSentForIndex = null;
      rc.startTurnSentForIndex = null;
      if (g.phase === 'turn_active') {
        rc.lastUrgentSecond = null;
        ensureTimerLoop(ctx);
      } else {
        stopTimerLoop();
      }
    } else if (g.phase === 'turn_active' && !rc.timerInterval) {
      ensureTimerLoop(ctx);
    }

    const ev = msg && msg.rcEvent;
    if (ev && ev.at && ev.at !== rc.lastEventAt) {
      rc.lastEventAt = ev.at;
      if (ev.type === 'turn_start') {
        playRcSound(ctx, 'turn_start');
      } else if (ev.type === 'correct') {
        playRcSound(ctx, 'correct');
      } else if (ev.type === 'pass') {
        if (!g.viewerIsActor) playRcSound(ctx, 'pass');
      } else if (ev.type === 'foul') {
        playRcSound(ctx, 'foul');
      } else if (ev.type === 'time_up' || ev.type === 'turn_ended') {
        playRcSound(ctx, 'time_up');
      } else if (ev.type === 'game_over') {
        playRcSound(ctx, 'game_over');
      }
    } else if (prevPhase !== g.phase) {
      if (prevPhase === 'turn_active' && g.phase === 'turn_summary') {
        playRcSound(ctx, 'time_up');
      } else if (g.phase === 'game_over') {
        playRcSound(ctx, 'game_over');
      }
    }
  }

  // --- Shared UI Primitives ---
  function renderTopBar(ctx) {
    const connHtml =
      typeof ctx.renderConnectionPill === 'function' ? ctx.renderConnectionPill() : '';
    rc.lastConnHtml = connHtml;
    return typeof ctx.renderRoomTopControls === 'function'
      ? ctx.renderRoomTopControls(`<span id="rc-conn-slot">${connHtml}</span>`)
      : '';
  }

  function renderLateJoinSlot(ctx) {
    const html =
      typeof ctx.renderLateJoinOverlays === 'function' ? ctx.renderLateJoinOverlays() : '';
    rc.lastLateJoinHtml = html;
    return `<div id="rc-late-join-slot">${html}</div>`;
  }

  function patchSharedChrome(ctx) {
    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(document);
    }

    const connSlot = document.getElementById('rc-conn-slot');
    if (connSlot && typeof ctx.renderConnectionPill === 'function') {
      const nextConnHtml = ctx.renderConnectionPill();
      if (nextConnHtml !== rc.lastConnHtml) {
        rc.lastConnHtml = nextConnHtml;
        connSlot.innerHTML = nextConnHtml;
      }
    }

    const lateJoinSlot = document.getElementById('rc-late-join-slot');
    if (lateJoinSlot && typeof ctx.renderLateJoinOverlays === 'function') {
      const nextLateJoinHtml = ctx.renderLateJoinOverlays();
      if (nextLateJoinHtml !== rc.lastLateJoinHtml) {
        rc.lastLateJoinHtml = nextLateJoinHtml;
        lateJoinSlot.innerHTML = nextLateJoinHtml;
        if (typeof ctx.bindLateJoinHandlers === 'function') {
          ctx.bindLateJoinHandlers();
        }
      }
    }
  }

  function renderScoreboard(g, ctx) {
    const { escapeHtml, toFarsiDigits } = ctx;
    const teams = Array.isArray(g.teams) ? g.teams : [];
    if (teams.length === 0) return '';
    return `
      <div class="rc-scoreboard" aria-label="امتیاز تیم‌ها">
        ${teams
          .map((t) => {
            const isActive = g.activeTeamId === t.id && g.phase !== 'game_over';
            return `
              <div
                class="rc-score-pill ${isActive ? 'active' : ''}"
                style="--rc-team-color: ${escapeHtml(t.color || '#8b5cf6')};"
              >
                <span class="rc-score-team">${escapeHtml(t.emoji || '🎭')} ${escapeHtml(t.nameFa || '')}</span>
                <span id="rc-team-score-${t.id}" class="rc-score-num">${toFarsiDigits(t.score || 0)}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderTurnLogItemsHtml(history, ctx, editable = false) {
    const { escapeHtml } = ctx;
    const list = Array.isArray(history) ? history : [];
    if (list.length === 0) {
      return '<p class="rc-empty-log">هنوز حرکتی در این نوبت ثبت نشده...</p>';
    }

    const statusBadge = (status) => {
      if (status === 'correct') return '✅ حدس زد';
      if (status === 'foul') return '🚫 خطا';
      return '⏭️ رد شد';
    };

    const items = editable ? list.map((item, idx) => ({ item, idx })) : [...list].reverse().map((item, idx) => ({ item, idx }));

    return `
      <div class="rc-word-log">
        ${items
          .map(({ item, idx }) => {
            const statusClass =
              item.status === 'correct'
                ? 'correct'
                : item.status === 'foul'
                ? 'foul'
                : 'pass';
            if (editable) {
              return `
                <button
                  type="button"
                  class="rc-log-item editable ${statusClass}"
                  data-rc-toggle-idx="${idx}"
                >
                  <span class="rc-log-word">${escapeHtml(item.word || '')}</span>
                  <span class="rc-log-status">${statusBadge(item.status)} ✏️</span>
                </button>
              `;
            }
            return `
              <div class="rc-log-item ${statusClass}">
                <span class="rc-log-word">${escapeHtml(item.word || '')}</span>
                <span class="rc-log-status">${statusBadge(item.status)}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderPassesText(g, toFarsiDigits) {
    if (g.maxPasses === -1) return '⏭️ رد کردن: نامحدود';
    const rem = Math.max(0, Number(g.passesRemaining) || 0);
    if (rem === 0) return '⏭️ سهمیه رد تمام شد';
    return `⏭️ رد باقی‌مانده: ${toFarsiDigits(rem)} از ${toFarsiDigits(g.maxPasses)}`;
  }

  // --- Phase 1: turn_ready ---
  function renderTurnReady(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const isDirector = Boolean(g.viewerIsDirector);
    const isActor = Boolean(g.viewerIsActor);
    const { escapeHtml, toFarsiDigits, getHostUsername } = ctx;

    const team = g.activeTeam || { nameFa: 'تیم', emoji: '🎭', color: '#8b5cf6' };

    rc.renderedKey = [
      r.code || '',
      'turn_ready',
      g.turnIndex,
      g.directorId || '',
      g.actorId || '',
      Boolean(g.directorConnected),
      Boolean(g.actorConnected),
      isHost,
    ].join(':');

    const turnNum = (g.turnIndex || 0) + 1;
    const totalTurns = g.totalTurns || 1;
    const durSec = Number(g.turnDuration) || 90;

    container.innerHTML = `
      <main class="screen rc-screen" data-rc-root="turn_ready">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderScoreboard(g, ctx)}

        <div class="rc-meta-strip">
          <span class="rc-meta-pill">🎭 نوبت ${toFarsiDigits(turnNum)} از ${toFarsiDigits(totalTurns)}</span>
          <span class="rc-meta-pill">⏱ ${toFarsiDigits(durSec)} ثانیه</span>
        </div>

        <section class="rc-spotlight" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
          <div class="rc-team-badge">
            ${escapeHtml(team.emoji)} نوبت ${escapeHtml(team.nameFa)}
          </div>
          <h2 class="rc-spotlight-title">
            ${
              isDirector
                ? 'تو 🎮 کارگردان این نوبتی!'
                : isActor
                ? 'تو 🕺 بازیگر این نوبتی!'
                : `آماده اجرا: ${escapeHtml(team.nameFa)}`
            }
          </h2>

          <div class="rc-roles-grid">
            <div class="rc-role-card ${isDirector ? 'is-me' : ''}">
              <div class="rc-role-head">
                <span>🎮 کارگردان</span>
                ${isDirector ? '<span class="rc-you-chip">شما</span>' : ''}
              </div>
              <div class="rc-role-name">
                <span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span>
                ${g.directorConnected ? '' : ' <span class="rc-offline-tag">(آفلاین)</span>'}
              </div>
              <div class="rc-role-desc">حرکت رو می‌بینه و با دستور زبانی بدن هم‌تیمی رو هدایت می‌کنه</div>
            </div>

            <div class="rc-role-card ${isActor ? 'is-me' : ''}">
              <div class="rc-role-head">
                <span>🕺 بازیگر</span>
                ${isActor ? '<span class="rc-you-chip">شما</span>' : ''}
              </div>
              <div class="rc-role-name">
                <span dir="ltr">@${escapeHtml(g.actorUsername || '')}</span>
                ${g.actorConnected ? '' : ' <span class="rc-offline-tag">(آفلاین)</span>'}
              </div>
              <div class="rc-role-desc">چشمش به کارگردانه، بدنش رو حرکت می‌ده و حدس می‌زنه!</div>
            </div>
          </div>

          <div class="rc-rule-box">
            <strong>قانون طلایی:</strong> کارگردان فقط دستور حرکت بدن می‌ده (مثل «دست راستت رو بیار بالا، انگشتات رو ببند»)؛ گفتن اسم شیء، درآوردن صدا یا پانتومیم کردن خودش ممنوعه!
          </div>
        </section>

        ${
          isDirector
            ? `
          <button id="btn-rc-start-turn" type="button" class="btn btn-green rc-btn-hero">
            ▶️ شروع نوبت (${toFarsiDigits(durSec)} ثانیه)
          </button>
        `
            : `
          <div class="card rc-wait-card">
            ${
              !g.directorConnected
                ? `⚠️ کارگردان (<span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span>) آفلاینه — میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) می‌تونه نوبت رو رد کنه.`
                : isActor
                ? `🕺 آماده شو! منتظریم کارگردانت (<span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span>) بازی رو شروع کنه...`
                : `⏳ منتظریم <span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span> دکمه شروع نوبت رو بزنه...`
            }
          </div>
        `
        }

        ${
          isHost
            ? `
          <div class="rc-host-row">
            <button id="btn-rc-skip-turn" type="button" class="btn btn-secondary btn-sm rc-grow">
              ⏭️ رد کردن نوبت
            </button>
            <button id="btn-rc-lobby" type="button" class="btn btn-danger btn-sm">
              لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls();
    if (typeof ctx.bindLateJoinHandlers === 'function') ctx.bindLateJoinHandlers();

    const startBtn = document.getElementById('btn-rc-start-turn');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        if (rc.startTurnSentForIndex === g.turnIndex) return;
        rc.startTurnSentForIndex = g.turnIndex;
        startBtn.disabled = true;
        if (typeof ctx.ensureAudio === 'function') ctx.ensureAudio();
        ctx.sendWS({ type: 'rc_start_turn' });
        setTimeout(() => {
          if (rc.startTurnSentForIndex === g.turnIndex) {
            rc.startTurnSentForIndex = null;
            const liveBtn = document.getElementById('btn-rc-start-turn');
            if (liveBtn) liveBtn.disabled = false;
          }
        }, 2000);
      });
    }

    const skipBtn = document.getElementById('btn-rc-skip-turn');
    if (skipBtn) {
      skipBtn.addEventListener('click', () => {
        if (rc.skipTurnSentForIndex === g.turnIndex) return;
        rc.skipTurnSentForIndex = g.turnIndex;
        skipBtn.disabled = true;
        ctx.sendWS({ type: 'rc_skip_turn', expectedTurnIndex: g.turnIndex });
        // Re-enable briefly in case the 1.2s server transition guard rejected an instant tap
        setTimeout(() => {
          if (rc.skipTurnSentForIndex === g.turnIndex) {
            rc.skipTurnSentForIndex = null;
            const liveBtn = document.getElementById('btn-rc-skip-turn');
            if (liveBtn) liveBtn.disabled = false;
          }
        }, 1300);
      });
    }

    const lobbyBtn = document.getElementById('btn-rc-lobby');
    if (lobbyBtn) {
      lobbyBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'back_to_lobby' });
      });
    }
  }

  // --- Phase 2: turn_active (STRICT IN-PLACE DOM PATCHING!) ---
  function patchTurnActiveInPlace(g, ctx) {
    patchSharedChrome(ctx);
    const { toFarsiDigits } = ctx;

    // 1. Update live scoreboard numbers
    const teams = Array.isArray(g.teams) ? g.teams : [];
    for (const t of teams) {
      const el = document.getElementById(`rc-team-score-${t.id}`);
      if (el) {
        const txt = toFarsiDigits(t.score || 0);
        if (el.textContent !== txt) el.textContent = txt;
      }
    }

    // 2. Update live turn score pill
    const turnScoreEl = document.getElementById('rc-turn-score');
    if (turnScoreEl) {
      const txt = `✅ ${toFarsiDigits(g.turnCorrectCount || 0)}`;
      if (turnScoreEl.textContent !== txt) turnScoreEl.textContent = txt;
    }

    const actorScoreEl = document.getElementById('rc-actor-turn-score');
    if (actorScoreEl) {
      const txt = `${toFarsiDigits(g.turnCorrectCount || 0)} حرکت حدس‌زده‌شده در این نوبت`;
      if (actorScoreEl.textContent !== txt) actorScoreEl.textContent = txt;
    }

    // 3. Update passes remaining pill & pass button state (Director)
    const passesEl = document.getElementById('rc-passes-pill');
    if (passesEl) {
      const txt = renderPassesText(g, toFarsiDigits);
      if (passesEl.textContent !== txt) passesEl.textContent = txt;
    }

    const passBtn = document.getElementById('btn-rc-pass');
    if (passBtn) {
      passBtn.disabled = !g.canPassNow;
      const label = g.canPassNow ? '⏭️ رد کردن' : '⏭️ سهمیه رد تموم شد';
      if (passBtn.textContent.trim() !== label) passBtn.textContent = label;
    }

    // 4. Update current secret word & difficulty badge (ONLY for Director or allowed Spectators; NEVER Actor)
    if (!g.viewerIsActor && g.currentWord) {
      const wordEl = document.getElementById('rc-current-word');
      if (wordEl) {
        const nextText = g.currentWord.word || '...';
        if (wordEl.textContent !== nextText) {
          wordEl.textContent = nextText;
        }
        if (g.currentWord.id && g.currentWord.id !== rc.lastWordId) {
          rc.lastWordId = g.currentWord.id;
          wordEl.classList.remove('rc-word-pop');
          void wordEl.offsetWidth;
          wordEl.classList.add('rc-word-pop');
        }
      }
    }

    // 5. Update spectator live log
    const logEl = document.getElementById('rc-live-log');
    if (logEl) {
      const html = renderTurnLogItemsHtml(g.turnHistory, ctx, false);
      if (logEl.innerHTML !== html) logEl.innerHTML = html;
    }

    // 6. Sync timer immediately
    onTick(ctx);
  }

  function renderTurnActive(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const isDirector = Boolean(g.viewerIsDirector);
    const isActor = Boolean(g.viewerIsActor);
    const isTeammate = g.viewerRole === 'teammate';
    const hasSpectatorWord = !isDirector && !isActor && !isTeammate && Boolean(g.currentWord);
    const { escapeHtml, toFarsiDigits } = ctx;

    // Key deliberately excludes currentWord.id, scores, turnHistory, passesRemaining
    // so tapping buttons NEVER wipes the DOM or interrupts touch events / timer!
    const nextKey = [
      r.code || '',
      'turn_active',
      g.turnIndex,
      g.directorId || '',
      g.actorId || '',
      g.viewerRole || '',
      hasSpectatorWord,
      isHost,
    ].join(':');

    const existingRoot =
      container && typeof container.querySelector === 'function'
        ? container.querySelector('[data-rc-root]')
        : null;

    if (
      rc.renderedKey === nextKey &&
      existingRoot &&
      existingRoot.getAttribute('data-rc-root') === 'turn_active'
    ) {
      patchTurnActiveInPlace(g, ctx);
      return;
    }

    rc.renderedKey = nextKey;
    rc.lastWordId = g.currentWord ? g.currentWord.id : null;

    const team = g.activeTeam || { nameFa: 'تیم', emoji: '🎭', color: '#8b5cf6' };
    const nowServer = getServerNow(ctx);
    const remMs = g.turnEndsAt ? Math.max(0, g.turnEndsAt - nowServer) : 0;
    const remSec = Math.max(0, Math.ceil(remMs / 1000));
    const totalMs = Math.max(1000, (Number(g.turnDuration) || 90) * 1000);
    const pct = Math.max(0, Math.min(100, (remMs / totalMs) * 100));

    let stageHtml = '';

    if (isDirector) {
      const w = g.currentWord || {
        word: '...',
        difficultyEmoji: '🎭',
        difficultyName: '',
        difficultyColor: '#8b5cf6',
      };
      stageHtml = `
        <section class="rc-word-stage rc-director-stage" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
          <div class="rc-stage-top" style="justify-content: center;">
            <span class="rc-privacy-pill">🎮 کارگردان • فقط دستور حرکت بدن بده!</span>
          </div>
          <div id="rc-current-word" class="rc-current-word rc-word-pop">
            ${escapeHtml(w.word)}
          </div>
          <div id="rc-passes-pill" class="rc-passes-pill">
            ${renderPassesText(g, toFarsiDigits)}
          </div>
        </section>

        <div class="rc-action-grid">
          <button id="btn-rc-correct" type="button" class="btn btn-green rc-btn-correct">
            ✅ حدس زد! (+۱)
          </button>
          <button
            id="btn-rc-pass"
            type="button"
            class="btn btn-accent rc-btn-pass"
            ${g.canPassNow ? '' : 'disabled'}
          >
            ${g.canPassNow ? '⏭️ رد کردن' : '⏭️ سهمیه رد تموم شد'}
          </button>
        </div>

        <div class="rc-util-row">
          <button id="btn-rc-foul" type="button" class="btn btn-danger btn-sm rc-grow">
            🚫 خطا (۰ امتیاز)
          </button>
          <button id="btn-rc-end-turn" type="button" class="btn btn-secondary btn-sm rc-grow">
            ⏹️ پایان نوبت
          </button>
        </div>
      `;
    } else if (isActor) {
      // STRICT: Actor NEVER sees currentWord
      stageHtml = `
        <section class="rc-actor-stage" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
          <div class="rc-actor-icon">🕺</div>
          <h2 class="rc-actor-title">چشمات به کارگردانت باشه!</h2>
          <p class="rc-actor-desc">
            هر حرکتی <span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span> گفت با بدنت انجام بده و با صدای بلند حدس بزن داری چیکار می‌کنی 🕺
          </p>
          <div class="rc-actor-score-box">
            <span class="rc-actor-score-icon">✅</span>
            <span id="rc-actor-turn-score">${toFarsiDigits(g.turnCorrectCount || 0)} حرکت حدس‌زده‌شده در این نوبت</span>
          </div>
        </section>
        ${
          isHost
            ? `
          <div class="rc-util-row">
            <button id="btn-rc-host-end" type="button" class="btn btn-secondary btn-sm rc-grow">
              ⏹️ پایان نوبت (میزبان)
            </button>
          </div>
        `
            : ''
        }
      `;
    } else if (isTeammate) {
      // 3rd member on active team also NEVER sees currentWord
      stageHtml = `
        <section class="rc-actor-stage" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
          <div class="rc-actor-icon">🤫</div>
          <h2 class="rc-actor-title">نوبت هم‌تیمی‌هاته!</h2>
          <p class="rc-actor-desc">
            <span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span> داره <span dir="ltr">@${escapeHtml(g.actorUsername || '')}</span> رو هدایت می‌کنه — فقط تماشا کن و کمک نده!
          </p>
          <div class="rc-actor-score-box">
            <span class="rc-actor-score-icon">✅</span>
            <span id="rc-actor-turn-score">${toFarsiDigits(g.turnCorrectCount || 0)} حرکت حدس‌زده‌شده در این نوبت</span>
          </div>
        </section>
        ${
          isHost
            ? `
          <div class="rc-util-row">
            <button id="btn-rc-host-end" type="button" class="btn btn-secondary btn-sm rc-grow">
              ⏹️ پایان نوبت (میزبان)
            </button>
          </div>
        `
            : ''
        }
      `;
    } else {
      // Spectator view (other teams / watchers)
      const w = g.currentWord;
      stageHtml = `
        ${
          w
            ? `
          <section class="rc-word-stage rc-spectator-stage" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
            <div class="rc-stage-top" style="justify-content: center;">
              <span class="rc-spectator-pill">👀 بقیه تیم‌ها ببینن و بخندن — ساکت باشین لو نره!</span>
            </div>
            <div id="rc-current-word" class="rc-current-word rc-word-pop">
              ${escapeHtml(w.word)}
            </div>
            <div class="rc-spectator-pair">
              <span>🎮 <span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span></span>
              <span>←</span>
              <span>🕺 <span dir="ltr">@${escapeHtml(g.actorUsername || '')}</span></span>
            </div>
          </section>
        `
            : `
          <section class="rc-spotlight" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
            <div class="rc-team-badge">${escapeHtml(team.emoji)} ${escapeHtml(team.nameFa)} در حال اجرا</div>
            <div class="rc-spectator-pair">
              <span>🎮 <span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span></span>
              <span>←</span>
              <span>🕺 <span dir="ltr">@${escapeHtml(g.actorUsername || '')}</span></span>
            </div>
            <p class="rc-muted-note">کلمه مخفی برای تماشاگران خاموش است — حواستون به خطای کارگردان باشه!</p>
          </section>
        `
        }

        <section class="card rc-log-card">
          <div class="card-title">
            <span>📋 گزارش زنده این نوبت</span>
          </div>
          <div id="rc-live-log">
            ${renderTurnLogItemsHtml(g.turnHistory, ctx, false)}
          </div>
        </section>

        ${
          isHost
            ? `
          <div class="rc-util-row">
            <button id="btn-rc-host-foul" type="button" class="btn btn-danger btn-sm rc-grow">
              🚫 ثبت خطا (میزبان)
            </button>
            <button id="btn-rc-host-end" type="button" class="btn btn-secondary btn-sm rc-grow">
              ⏹️ پایان نوبت
            </button>
          </div>
        `
            : ''
        }
      `;
    }

    container.innerHTML = `
      <main class="screen rc-screen" data-rc-root="turn_active">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderScoreboard(g, ctx)}

        <div class="rc-timer-card" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
          <div class="rc-timer-row">
            <span id="rc-turn-score" class="rc-pill-score">✅ ${toFarsiDigits(g.turnCorrectCount || 0)}</span>
            <span id="rc-live-timer" class="rc-live-timer ${remSec <= 10 ? 'urgent' : ''}">⏱ ${formatTimerSec(remSec, toFarsiDigits)}</span>
            <span class="rc-pill-team">${escapeHtml(team.emoji)} ${escapeHtml(team.nameFa)}</span>
          </div>
          <div class="rc-timer-track">
            <div
              id="rc-timer-fill"
              class="rc-timer-fill ${remSec <= 10 ? 'urgent' : ''}"
              style="width: ${pct.toFixed(1)}%;"
            ></div>
          </div>
        </div>

        ${stageHtml}
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls();
    if (typeof ctx.bindLateJoinHandlers === 'function') ctx.bindLateJoinHandlers();
    ensureTimerLoop(ctx);

    const correctBtn = document.getElementById('btn-rc-correct');
    if (correctBtn) {
      correctBtn.addEventListener('click', () => {
        if (typeof ctx.ensureAudio === 'function') ctx.ensureAudio();
        ctx.sendWS({ type: 'rc_word_action', action: 'correct' });
      });
    }

    const passBtn = document.getElementById('btn-rc-pass');
    if (passBtn) {
      passBtn.addEventListener('click', () => {
        if (passBtn.disabled) return;
        if (typeof ctx.ensureAudio === 'function') ctx.ensureAudio();
        ctx.sendWS({ type: 'rc_word_action', action: 'pass' });
      });
    }

    const foulBtn = document.getElementById('btn-rc-foul') || document.getElementById('btn-rc-host-foul');
    if (foulBtn) {
      foulBtn.addEventListener('click', () => {
        if (typeof ctx.ensureAudio === 'function') ctx.ensureAudio();
        ctx.sendWS({ type: 'rc_foul' });
      });
    }

    const endBtn = document.getElementById('btn-rc-end-turn') || document.getElementById('btn-rc-host-end');
    if (endBtn) {
      endBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'rc_end_turn' });
      });
    }
  }

  // --- Phase 3: turn_summary ---
  function renderTurnSummary(container, ctx) {
    const prevLog = container ? container.querySelector('.rc-word-log') : null;
    const prevScroll = prevLog ? prevLog.scrollTop : 0;

    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const canControl = isHost || Boolean(g.viewerIsDirector);
    const { escapeHtml, toFarsiDigits, getHostUsername } = ctx;

    const team = g.activeTeam || { nameFa: 'تیم', emoji: '🎭', color: '#8b5cf6' };
    const history = Array.isArray(g.turnHistory) ? g.turnHistory : [];
    const isLastTurn = (g.turnIndex || 0) + 1 >= (g.totalTurns || 1);

    rc.renderedKey = [
      r.code || '',
      'turn_summary',
      g.turnIndex,
      g.turnCorrectCount,
      g.turnPassCount,
      g.turnFoulCount,
      isHost,
    ].join(':');

    container.innerHTML = `
      <main class="screen rc-screen" data-rc-root="turn_summary">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderScoreboard(g, ctx)}

        <section class="rc-spotlight" style="--rc-team-color: ${escapeHtml(team.color || '#8b5cf6')};">
          <div class="rc-summary-emoji">🎭</div>
          <h2 class="rc-spotlight-title">
            پایان نوبت ${escapeHtml(team.emoji)} ${escapeHtml(team.nameFa)}!
          </h2>
          <div class="rc-summary-score">
            +${toFarsiDigits(g.turnCorrectCount || 0)} امتیاز
          </div>
          <div class="rc-spectator-pair">
            <span>🎮 <span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span></span>
            <span>•</span>
            <span>🕺 <span dir="ltr">@${escapeHtml(g.actorUsername || '')}</span></span>
          </div>
          <div class="rc-summary-stats">
            <span>✅ ${toFarsiDigits(g.turnCorrectCount || 0)} درست</span>
            <span>⏭️ ${toFarsiDigits(g.turnPassCount || 0)} رد</span>
            <span>🚫 ${toFarsiDigits(g.turnFoulCount || 0)} خطا</span>
          </div>
        </section>

        <section class="card rc-log-card">
          <div class="card-title">
            <span>📋 حرکت‌های این نوبت</span>
            <span class="hub-pill-live">${toFarsiDigits(history.length)} حرکت</span>
          </div>
          ${
            canControl && history.length > 0
              ? '<p class="rc-edit-hint">اشتباه ثبت شد؟ روی هر حرکت بزن تا بین درست و رد جابه‌جا بشه ✏️</p>'
              : ''
          }
          ${renderTurnLogItemsHtml(history, ctx, canControl)}
        </section>

        ${
          canControl
            ? `
          <button id="btn-rc-next-turn" type="button" class="btn btn-primary rc-btn-hero">
            ${isLastTurn ? '🏆 دیدن نتیجه نهایی' : '⬅️ نوبت تیم بعدی'}
          </button>
        `
            : `
          <div class="card rc-wait-card">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) یا کارگردان (<span dir="ltr">@${escapeHtml(g.directorUsername || '')}</span>) برای رفتن به نوبت بعدی...
          </div>
        `
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls();
    if (typeof ctx.bindLateJoinHandlers === 'function') ctx.bindLateJoinHandlers();

    const nextLog = container ? container.querySelector('.rc-word-log') : null;
    if (nextLog && prevScroll) nextLog.scrollTop = prevScroll;

    if (canControl) {
      container.querySelectorAll('[data-rc-toggle-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-rc-toggle-idx'));
          if (!Number.isInteger(idx)) return;
          ctx.sendWS({ type: 'rc_toggle_word', index: idx });
        });
      });

      const nextBtn = document.getElementById('btn-rc-next-turn');
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          if (rc.nextTurnSentForIndex === g.turnIndex) return;
          rc.nextTurnSentForIndex = g.turnIndex;
          nextBtn.disabled = true;
          if (typeof ctx.ensureAudio === 'function') ctx.ensureAudio();
          ctx.sendWS({ type: 'rc_next_turn', expectedTurnIndex: g.turnIndex });
          setTimeout(() => {
            if (rc.nextTurnSentForIndex === g.turnIndex) {
              rc.nextTurnSentForIndex = null;
              const liveBtn = document.getElementById('btn-rc-next-turn');
              if (liveBtn) liveBtn.disabled = false;
            }
          }, 2000);
        });
      }
    }
  }

  // --- Phase 4: game_over ---
  function renderGameOver(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const { escapeHtml, toFarsiDigits, getHostUsername } = ctx;

    rc.renderedKey = [r.code || '', 'game_over', isHost].join(':');

    const teams = Array.isArray(g.teams) ? [...g.teams] : [];
    teams.sort((a, b) => {
      if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
      return (a.fouls || 0) - (b.fouls || 0);
    });

    const winnerId =
      !g.isTie && Array.isArray(g.winnerTeamIds) && g.winnerTeamIds.length === 1
        ? g.winnerTeamIds[0]
        : null;
    const winnerTeam = winnerId !== null ? teams.find((t) => t.id === winnerId) : null;
    const topScore = teams.length > 0 ? teams[0].score || 0 : 0;
    const tiedTopTeams = teams.filter((t) => (t.score || 0) === topScore);
    const medals = ['🥇', '🥈', '🥉'];

    const podiumColor = winnerTeam ? winnerTeam.color : '#8b5cf6';
    const podiumTitle = winnerTeam
      ? `${escapeHtml(winnerTeam.emoji)} ${escapeHtml(winnerTeam.nameFa)} برنده شد!`
      : '🤝 بازی مساوی شد!';

    const podiumSub = winnerTeam
      ? (winnerTeam.members || [])
          .map((m) => `<span dir="ltr">@${escapeHtml(m.username)}</span>`)
          .join(' و ')
      : tiedTopTeams.map((t) => `${escapeHtml(t.emoji)} ${escapeHtml(t.nameFa)}`).join(' — ');

    const turnsLog = Array.isArray(g.allTurnsLog) ? g.allTurnsLog : [];

    container.innerHTML = `
      <main class="screen rc-screen" data-rc-root="game_over">
        ${renderTopBar(ctx)}

        <section class="rc-podium" style="--rc-team-color: ${escapeHtml(podiumColor)};">
          <div class="rc-podium-trophy">${winnerTeam ? '🏆' : '🤝'}</div>
          <h2 class="rc-podium-title">${podiumTitle}</h2>
          <div class="rc-podium-members">${podiumSub}</div>
          <div class="rc-podium-score">
            ${toFarsiDigits(topScore)} حرکت حدس‌زده‌شده
          </div>
        </section>

        <section class="card">
          <div class="card-title">🏅 رتبه‌بندی تیم‌ها</div>
          <div class="rc-rankings">
            ${teams
              .map((t, idx) => {
                const isWinner = winnerTeam && t.id === winnerTeam.id;
                const rankBadge = medals[idx] || `${toFarsiDigits(idx + 1)}.`;
                const membersHtml = (t.members || [])
                  .map((m) => `<span dir="ltr">@${escapeHtml(m.username)}</span>`)
                  .join(' • ');
                return `
                  <div
                    class="rc-rank-row ${isWinner ? 'winner' : ''}"
                    style="--rc-team-color: ${escapeHtml(t.color || '#8b5cf6')};"
                  >
                    <div class="rc-rank-main">
                      <div class="rc-rank-title">
                        <span>${rankBadge}</span>
                        <span>${escapeHtml(t.emoji)} ${escapeHtml(t.nameFa)}</span>
                      </div>
                      <div class="rc-rank-members">${membersHtml}</div>
                    </div>
                    <div class="rc-rank-stats">
                      <div class="rc-rank-pts">${toFarsiDigits(t.score || 0)} امتیاز</div>
                      <div class="rc-rank-meta">
                        ⏭️ ${toFarsiDigits(t.passes || 0)} • 🚫 ${toFarsiDigits(t.fouls || 0)}
                      </div>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        ${
          turnsLog.length > 0
            ? `
          <section class="card">
            <div class="card-title">🎬 خلاصه نوبت‌ها</div>
            <div class="rc-turns-summary">
              ${turnsLog
                .map(
                  (log, i) => `
                <div class="rc-turn-log-row">
                  <div class="rc-turn-log-info">
                    <span class="rc-turn-log-team">${toFarsiDigits(i + 1)}. ${escapeHtml(log.teamEmoji || '🎭')} ${escapeHtml(log.teamNameFa || '')}</span>
                    <span class="rc-turn-log-pair">
                      🎮 <span dir="ltr">@${escapeHtml(log.directorUsername || '')}</span> → 🕺 <span dir="ltr">@${escapeHtml(log.actorUsername || '')}</span>
                    </span>
                  </div>
                  <span class="rc-turn-log-score">✅ ${toFarsiDigits(log.correct || 0)}</span>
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
            ? `
          <button id="btn-rc-play-again" type="button" class="btn btn-green rc-btn-hero">
            🔄 بازی مجدد / بازگشت به لابی
          </button>
        `
            : `
          <div class="card rc-wait-card">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) برای شروع بازی جدید...
          </div>
        `
        }

        <button id="btn-rc-leave-end" type="button" class="btn btn-secondary">
          🏠 صفحه اصلی
        </button>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls();

    const playAgainBtn = document.getElementById('btn-rc-play-again');
    if (playAgainBtn) {
      playAgainBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'back_to_lobby' });
      });
    }

    const leaveBtn = document.getElementById('btn-rc-leave-end');
    if (leaveBtn) {
      leaveBtn.addEventListener('click', () => {
        if (typeof ctx.leaveToHome === 'function') ctx.leaveToHome();
      });
    }
  }

  function render(container, ctx) {
    rc.lastCtx = ctx;
    const g = ctx && ctx.state && ctx.state.game;
    if (!g) return;
    if (g.phase !== 'turn_active') {
      stopTimerLoop();
    }
    if (g.phase === 'turn_ready') return renderTurnReady(container, ctx);
    if (g.phase === 'turn_active') return renderTurnActive(container, ctx);
    if (g.phase === 'turn_summary') return renderTurnSummary(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  const api = {
    render,
    onTick,
    resetLocalState,
    onStateUpdate,
    cleanup: resetLocalState,
  };

  window.ReverseCharadesGame = api;
  window.ReverseCharadesUI = api;
})();
