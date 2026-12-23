(() => {
  const dw = {
    renderedKey: null,
    lastConnHtml: '',
    lastLateJoinHtml: '',
    lastUndoHtml: '',
    lastUrgentSecond: null,
    lastSkipUnlockedWordId: null,
    lastWordId: null,
    lastEventAt: 0,
    timerInterval: null,
  };

  function playDwSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'handoff') {
      play(587.33, 0.09, 'triangle', 0.22, 0);
      play(880, 0.16, 'triangle', 0.24, 0.08);
      if (navigator.vibrate) navigator.vibrate([40, 25, 40]);
    } else if (kind === 'guessed') {
      play(523.25, 0.08, 'sine', 0.22, 0);
      play(783.99, 0.14, 'sine', 0.24, 0.07);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'skip_unlock') {
      play(987.77, 0.07, 'sine', 0.13, 0);
      play(1174.66, 0.09, 'sine', 0.14, 0.06);
    } else if (kind === 'word_skipped') {
      play(392, 0.08, 'triangle', 0.15, 0);
      play(493.88, 0.11, 'triangle', 0.15, 0.06);
      if (navigator.vibrate) navigator.vibrate(25);
    } else if (kind === 'foul') {
      play(260, 0.12, 'sawtooth', 0.18, 0);
      play(196, 0.18, 'sawtooth', 0.2, 0.1);
      if (navigator.vibrate) navigator.vibrate([65, 35, 65]);
    } else if (kind === 'tick') {
      play(820, 0.055, 'sine', 0.15, 0);
    } else if (kind === 'eliminated') {
      play(392, 0.15, 'sawtooth', 0.2, 0);
      play(293.66, 0.18, 'sawtooth', 0.2, 0.15);
      play(196, 0.36, 'sawtooth', 0.22, 0.33);
      if (navigator.vibrate) navigator.vibrate([120, 50, 180]);
    } else if (kind === 'checkpoint') {
      play(523.25, 0.1, 'triangle', 0.2, 0);
      play(659.25, 0.14, 'triangle', 0.2, 0.1);
    } else if (kind === 'game_over') {
      play(523.25, 0.11, 'triangle', 0.22, 0);
      play(659.25, 0.11, 'triangle', 0.22, 0.09);
      play(783.99, 0.13, 'triangle', 0.24, 0.18);
      play(1046.5, 0.34, 'sine', 0.26, 0.29);
      if (navigator.vibrate) navigator.vibrate([45, 30, 45, 30, 100]);
    }
  }

  function formatClockMs(ms, toFarsiDigits, showTenthsUnder10 = false) {
    const clamped = Math.max(0, Number(ms) || 0);
    if (showTenthsUnder10 && clamped > 0 && clamped < 10000) {
      const secs = Math.floor(clamped / 1000);
      const tenths = Math.floor((clamped % 1000) / 100);
      return toFarsiDigits(`0:0${secs}.${tenths}`).replace('.', '٫');
    }
    const totalSec = Math.ceil(clamped / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    const padded = secs < 10 ? `0${secs}` : String(secs);
    return toFarsiDigits(`${mins}:${padded}`);
  }

  function stopTimerLoop() {
    if (dw.timerInterval) {
      clearInterval(dw.timerInterval);
      dw.timerInterval = null;
    }
  }

  function updateSkipButtonDom(g, nowServer, ctx) {
    const skipBtn = document.getElementById('btn-dw-skip');
    if (!skipBtn) return;

    const lockMs = Number(g.skipLockMs) || 10000;
    let elapsedMs = Number(g.wordElapsedBeforePauseMs) || 0;
    if (g.phase === 'turn_active' && g.wordResumedAt) {
      elapsedMs += Math.max(0, nowServer - g.wordResumedAt);
    }
    const pct = Math.max(0, Math.min(100, (elapsedMs / lockMs) * 100));
    const unlocked = elapsedMs >= lockMs;
    const remSec = Math.max(0, Math.ceil((lockMs - elapsedMs) / 1000));

    const fillEl = document.getElementById('dw-skip-fill');
    if (fillEl) {
      fillEl.style.width = `${pct.toFixed(1)}%`;
    }

    skipBtn.disabled = !unlocked;
    skipBtn.classList.toggle('unlocked', unlocked);

    const labelEl = document.getElementById('dw-skip-label');
    if (labelEl) {
      const text = unlocked
        ? '⏭️ تعویض کلمه'
        : `⏭️ تعویض کلمه (${ctx.toFarsiDigits(remSec)} ثانیه)`;
      if (labelEl.textContent !== text) labelEl.textContent = text;
    }

    const wordId = g.currentWord ? g.currentWord.id : null;
    if (unlocked && wordId && dw.lastSkipUnlockedWordId !== wordId) {
      dw.lastSkipUnlockedWordId = wordId;
      playDwSound(ctx, 'skip_unlock');
    }
  }

  function ensureTimerLoop(ctx) {
    stopTimerLoop();
    const tick = () => {
      const st = ctx && ctx.state;
      const g = st && st.game;
      if (!g || g.gameType !== 'dowr') {
        stopTimerLoop();
        return;
      }
      const nowServer = Date.now() + (st.serverOffsetMs || 0);

      // 1. turn_transition countdown
      if (g.phase === 'turn_transition' && g.phaseEndsAt) {
        const remMs = Math.max(0, g.phaseEndsAt - nowServer);
        const secStr = (remMs / 1000).toFixed(1);
        const el = document.getElementById('dw-handoff-countdown');
        if (el) {
          const txt = `${ctx.toFarsiDigits(secStr).replace('.', '٫')} ثانیه`;
          if (el.textContent !== txt) el.textContent = txt;
        }
        const bar = document.getElementById('dw-handoff-bar');
        if (bar) {
          const pct = Math.max(0, Math.min(100, (remMs / 2000) * 100));
          bar.style.width = `${pct.toFixed(1)}%`;
        }
        return;
      }

      // 2. turn_active live chess clock + 10s skip bar
      if (g.phase === 'turn_active' && g.teamEndsAt) {
        const remMs = Math.max(0, g.teamEndsAt - nowServer);
        const initMs = Math.max(1000, Number(g.teamInitialMs) || 150000);
        const pct = Math.max(0, Math.min(100, (remMs / initMs) * 100));
        const sec = Math.max(0, Math.ceil(remMs / 1000));

        const clockEl = document.getElementById('dw-active-clock');
        if (clockEl) {
          const clockText = formatClockMs(remMs, ctx.toFarsiDigits, true);
          if (clockEl.textContent !== clockText) clockEl.textContent = clockText;
          clockEl.classList.toggle('urgent', remMs <= 15000);
        }

        const barEl = document.getElementById('dw-active-clock-bar');
        if (barEl) {
          barEl.style.width = `${pct.toFixed(1)}%`;
          barEl.classList.toggle('urgent', remMs <= 15000);
        }

        // Also update the active team's pill in the compact teams strip
        if (g.activeTeamId !== null && g.activeTeamId !== undefined) {
          const pillTimeEl = document.getElementById(`dw-strip-time-${g.activeTeamId}`);
          if (pillTimeEl) {
            const pillTxt = formatClockMs(remMs, ctx.toFarsiDigits, false);
            if (pillTimeEl.textContent !== pillTxt) pillTimeEl.textContent = pillTxt;
          }
        }

        // Danger ticks on last 5 seconds
        if (sec > 0 && sec <= 5 && dw.lastUrgentSecond !== sec) {
          dw.lastUrgentSecond = sec;
          playDwSound(ctx, 'tick');
        }

        // Live 10s skip lock button progress bar (active player)
        if (g.viewerIsActive) {
          updateSkipButtonDom(g, nowServer, ctx);
        }

        // Auto-hide 8s player undo toast once expired (non-host prev player)
        if (g.undoExpiresAt && nowServer > g.undoExpiresAt) {
          const undoSlot = document.getElementById('dw-undo-slot');
          if (undoSlot && undoSlot.innerHTML !== '') {
            undoSlot.innerHTML = '';
            dw.lastUndoHtml = '';
          }
        }
        return;
      }

      stopTimerLoop();
    };

    tick();
    dw.timerInterval = setInterval(tick, 100);
  }

  function cleanup() {
    stopTimerLoop();
    dw.renderedKey = null;
    dw.lastConnHtml = '';
    dw.lastLateJoinHtml = '';
    dw.lastUndoHtml = '';
    dw.lastUrgentSecond = null;
    dw.lastSkipUnlockedWordId = null;
    dw.lastWordId = null;
    dw.lastEventAt = 0;
  }

  function onStateUpdate(prevPhase, nextState, ctx, msg) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'dowr') {
      cleanup();
      return;
    }

    if (prevPhase !== g.phase) {
      if (g.phase === 'turn_active' || g.phase === 'turn_transition') {
        dw.lastUrgentSecond = null;
        ensureTimerLoop(ctx);
      } else {
        stopTimerLoop();
      }
    } else if (
      (g.phase === 'turn_active' || g.phase === 'turn_transition') &&
      !dw.timerInterval
    ) {
      ensureTimerLoop(ctx);
    }

    const ev = msg && msg.dwEvent;
    if (ev && ev.at && ev.at !== dw.lastEventAt) {
      dw.lastEventAt = ev.at;
      if (ev.type === 'handoff') {
        if (g.viewerIsActive) playDwSound(ctx, 'handoff');
      } else if (ev.type === 'guessed') {
        playDwSound(ctx, 'guessed');
        if (g.viewerIsActive) {
          setTimeout(() => playDwSound(ctx, 'handoff'), 180);
        }
      } else if (ev.type === 'word_skipped') {
        if (g.viewerIsActive) playDwSound(ctx, 'word_skipped');
      } else if (ev.type === 'foul') {
        playDwSound(ctx, 'foul');
      } else if (ev.type === 'eliminated') {
        playDwSound(ctx, 'eliminated');
      } else if (ev.type === 'checkpoint') {
        playDwSound(ctx, 'checkpoint');
      } else if (ev.type === 'game_over') {
        playDwSound(ctx, 'game_over');
      }
    } else if (prevPhase !== g.phase) {
      if (g.phase === 'game_over') playDwSound(ctx, 'game_over');
      else if (g.phase === 'checkpoint') {
        playDwSound(
          ctx,
          g.checkpointReason === 'team_eliminated' ? 'eliminated' : 'checkpoint'
        );
      }
    }
  }

  // --- Shared UI Primitives ---
  function renderTopBar(ctx) {
    const connHtml = ctx.renderConnectionPill();
    dw.lastConnHtml = connHtml;
    return typeof ctx.renderRoomTopControls === 'function'
      ? ctx.renderRoomTopControls(`<span id="dw-conn-slot">${connHtml}</span>`)
      : '';
  }

  function renderLateJoinSlot(ctx) {
    const html = ctx.renderLateJoinOverlays();
    dw.lastLateJoinHtml = html;
    return `<div id="dw-late-join-slot">${html}</div>`;
  }

  function patchSharedChrome(ctx) {
    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(document);
    }

    const connSlot = document.getElementById('dw-conn-slot');
    if (connSlot) {
      const nextConnHtml = ctx.renderConnectionPill();
      if (nextConnHtml !== dw.lastConnHtml) {
        dw.lastConnHtml = nextConnHtml;
        connSlot.innerHTML = nextConnHtml;
      }
    }

    const lateJoinSlot = document.getElementById('dw-late-join-slot');
    if (lateJoinSlot) {
      const nextLateJoinHtml = ctx.renderLateJoinOverlays();
      if (nextLateJoinHtml !== dw.lastLateJoinHtml) {
        dw.lastLateJoinHtml = nextLateJoinHtml;
        lateJoinSlot.innerHTML = nextLateJoinHtml;
        ctx.bindLateJoinHandlers();
      }
    }
  }

  function renderTeamsStripHtml(g, ctx) {
    const { toFarsiDigits } = ctx;
    const teams = Array.isArray(g.teams) ? g.teams : [];
    return teams
      .map((t) => {
        const isActive = g.activeTeamId === t.id && !t.eliminated;
        const isLow = !t.eliminated && t.remainingMs <= 20000;
        return `
          <div
            class="dw-team-pill ${isActive ? 'active' : ''} ${t.eliminated ? 'eliminated' : ''} ${isLow ? 'low' : ''}"
            style="--dw-team-color:${t.color};"
          >
            <span class="dw-tp-name">${t.emoji} ${t.nameFa}</span>
            <span id="dw-strip-time-${t.id}" class="dw-tp-time" dir="ltr">
              ${t.eliminated ? '💀' : formatClockMs(t.remainingMs, toFarsiDigits, false)}
            </span>
          </div>
        `;
      })
      .join('');
  }

  function renderUndoToastHtml(g, isHost, ctx) {
    const { escapeHtml } = ctx;
    if (!g.viewerCanUndo) return '';
    const isMyUndo = g.undoPrevPlayerId === ctx.state.you;
    const label = isMyUndo
      ? '↩️ اشتباه زدم! (برگشت نوبت و زمان)'
      : `↩️ اصلاح اشتباه <span dir="ltr">@${escapeHtml(g.undoPrevPlayerUsername || '')}</span> (میزبان)`;
    return `
      <div class="dw-undo-banner">
        <button id="btn-dw-undo-toast" type="button" class="btn dw-btn-undo">
          ${label}
        </button>
      </div>
    `;
  }

  function bindUndoToast(ctx) {
    const btn = document.getElementById('btn-dw-undo-toast');
    if (btn) {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'dw_undo_last_guess' });
      });
    }
  }

  // --- Visual SVG Opposite-Circle Seating Diagram ---
  function renderCircleSvg(g, viewerId, ctx) {
    const { escapeHtml } = ctx;
    const seats = Array.isArray(g.seatOrder) ? g.seatOrder : [];
    const n = seats.length;
    if (n === 0) return '';

    const cx = 180;
    const cy = 180;
    const r = 104;

    const coords = seats.map((s, idx) => {
      const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / n;
      return {
        seat: s,
        x: cx + r * Math.cos(angle),
        y: cy + r * Math.sin(angle),
        angle,
      };
    });

    // Subtle dashed chords connecting teammates across the circle
    const byTeam = new Map();
    coords.forEach((c) => {
      if (!byTeam.has(c.seat.teamId)) byTeam.set(c.seat.teamId, []);
      byTeam.get(c.seat.teamId).push(c);
    });

    const lines = [];
    for (const [, members] of byTeam.entries()) {
      if (members.length >= 2) {
        for (let i = 0; i < members.length; i++) {
          for (let j = i + 1; j < members.length; j++) {
            const a = members[i];
            const b = members[j];
            lines.push(`
              <line
                x1="${a.x.toFixed(1)}"
                y1="${a.y.toFixed(1)}"
                x2="${b.x.toFixed(1)}"
                y2="${b.y.toFixed(1)}"
                stroke="${a.seat.teamColor}"
                stroke-width="2"
                stroke-dasharray="5 5"
                stroke-opacity="0.55"
              />
            `);
          }
        }
      }
    }

    // Seat nodes clockwise around circle
    const nodes = coords
      .map((c) => {
        const isMe = c.seat.playerId === viewerId;
        const shortName =
          c.seat.username.length > 10
            ? `${c.seat.username.slice(0, 9)}…`
            : c.seat.username;
        const labelOffsetY = Math.sin(c.angle) >= 0 ? 34 : -26;
        const meBadgeY = Math.sin(c.angle) >= 0 ? 50 : -42;

        return `
          <g class="dw-svg-seat">
            ${
              isMe
                ? `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="25" fill="none" stroke="#fde047" stroke-width="2.6" stroke-dasharray="4 3" />`
                : ''
            }
            <circle
              cx="${c.x.toFixed(1)}"
              cy="${c.y.toFixed(1)}"
              r="19"
              fill="#0f172a"
              stroke="${c.seat.teamColor}"
              stroke-width="3.2"
            />
            <text
              x="${c.x.toFixed(1)}"
              y="${(c.y + 6).toFixed(1)}"
              text-anchor="middle"
              font-size="16"
            >${c.seat.teamEmoji}</text>
            <text
              x="${c.x.toFixed(1)}"
              y="${(c.y + labelOffsetY).toFixed(1)}"
              text-anchor="middle"
              fill="${isMe ? '#fef08a' : '#f8fafc'}"
              font-size="11.5"
              font-weight="800"
              direction="ltr"
            >@${escapeHtml(shortName)}</text>
            ${
              isMe
                ? `
              <text
                x="${c.x.toFixed(1)}"
                y="${(c.y + meBadgeY).toFixed(1)}"
                text-anchor="middle"
                fill="#fde047"
                font-size="10.5"
                font-weight="900"
              >⭐ شما اینجایید!</text>
            `
                : ''
            }
          </g>
        `;
      })
      .join('');

    return `
      <div class="dw-circle-svg-wrap">
        <svg viewBox="-26 -16 412 392" class="dw-circle-svg" role="img" aria-label="چیدمان دایره بازیکنان دُور">
          <defs>
            <radialGradient id="dwRingGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="rgba(124, 58, 237, 0.16)" />
              <stop offset="100%" stop-color="rgba(15, 23, 42, 0)" />
            </radialGradient>
          </defs>
          <circle cx="${cx}" cy="${cy}" r="${r + 22}" fill="url(#dwRingGlow)" />
          <circle
            cx="${cx}"
            cy="${cy}"
            r="${r}"
            fill="none"
            stroke="rgba(148, 163, 184, 0.34)"
            stroke-width="2.5"
            stroke-dasharray="7 6"
          />
          <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="#cbd5e1" font-size="12" font-weight="800">🔄 ساعتگرد</text>
          <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="#94a3b8" font-size="10" font-weight="700">هم‌تیمی‌ها روبه‌روی هم</text>
          ${lines.join('')}
          ${nodes}
        </svg>
      </div>
    `;
  }

  // --- Phase 1: circle_setup ---
  function renderCircleSetup(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const { toFarsiDigits, escapeHtml, getHostUsername } = ctx;

    dw.renderedKey = [r.code || '', 'circle_setup', isHost, (g.seatOrder || []).length].join(':');

    const mySeat = (g.seatOrder || []).find((s) => s.playerId === ctx.state.you);
    const myTeam = (g.teams || []).find((t) => t.id === g.viewerTeamId);
    const myPartners = myTeam
      ? myTeam.members.filter((m) => m.id !== ctx.state.you).map((m) => `@${m.username}`)
      : [];

    container.innerHTML = `
      <main class="screen" data-dw-root="circle_setup">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="spotlight dw-hero">
          <div class="hero-badge">🔄 چیدمان دایره • ${escapeHtml(g.categoryEmoji)} ${escapeHtml(g.categoryName)}</div>
          <h2>روبه‌روی هم‌تیمیت تو دایره بشین!</h2>
          <p class="dw-hero-sub">
            ${
              mySeat
                ? `تو تو <strong>${mySeat.teamEmoji} ${mySeat.teamNameFa}</strong> هستی${
                    myPartners.length > 0
                      ? ` • هم‌تیمیت: <span dir="ltr">${escapeHtml(myPartners.join('، '))}</span> (دقیقاً روبه‌روت!)`
                      : ''
                  }`
                : 'همه به ترتیب ساعتگرد روی دایره بشینید تا نوبت بچرخه!'
            }
          </p>
        </div>

        <section class="card dw-circle-card">
          ${renderCircleSvg(g, ctx.state.you, ctx)}
          <div class="dw-circle-meta-row">
            <span class="pill">⏱ ${formatClockMs(g.teamInitialMs, toFarsiDigits, false)} برای هر تیم</span>
            <span class="pill">👥 ${toFarsiDigits((g.teams || []).length)} تیم</span>
          </div>
        </section>

        <section class="card">
          <div class="card-title">🎨 تیم‌های این بازی</div>
          <div class="dw-teams-legend">
            ${(g.teams || [])
              .map(
                (t) => `
              <div class="dw-legend-row" style="border-color:${t.color}66;">
                <span class="dw-legend-team">${t.emoji} ${t.nameFa}</span>
                <span class="dw-legend-members" dir="ltr">
                  ${t.members.map((m) => `@${escapeHtml(m.username)}`).join(' • ')}
                </span>
              </div>
            `
              )
              .join('')}
          </div>
        </section>

        ${
          isHost
            ? `
          <button id="btn-dw-start-play" type="button" class="btn btn-green" style="min-height:60px; font-size:1.12rem;">
            ▶️ همه نشستیم — شروع دُور اول!
          </button>
          <button id="btn-dw-setup-lobby" type="button" class="btn btn-secondary btn-sm" style="width:100%;">
            برگشت به لابی
          </button>
        `
            : `
          <div class="card" style="text-align:center; font-weight:700; color:#fde047;">
            ⏳ همه که سر جاشون نشستن، میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) دُور اول رو شروع می‌کنه...
          </div>
        `
        }
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();

    const startBtn = document.getElementById('btn-dw-start-play');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'dw_start_play' });
      });
    }
    const lobbyBtn = document.getElementById('btn-dw-setup-lobby');
    if (lobbyBtn) {
      lobbyBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'back_to_lobby' });
      });
    }
  }

  // --- Phase 2: turn_transition (2.0s Handoff Beat — Zero Lost Seconds!) ---
  function renderTurnTransition(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const isActiveMe = Boolean(g.viewerIsActive);
    const { toFarsiDigits, escapeHtml } = ctx;

    dw.renderedKey = [
      r.code || '',
      'turn_transition',
      g.activePlayerId || '',
      isActiveMe,
      isHost,
      Boolean(g.viewerCanUndo),
    ].join(':');

    const activeTeam = (g.teams || []).find((t) => t.id === g.activeTeamId);
    const isTeammate = !isActiveMe && g.viewerTeamId !== null && g.viewerTeamId === g.activeTeamId;
    const teamColor = activeTeam ? activeTeam.color : '#7c3aed';
    const teamLabel = activeTeam ? `${activeTeam.emoji} ${activeTeam.nameFa}` : 'تیم فعال';

    container.innerHTML = `
      <main class="screen" data-dw-root="turn_transition">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="dw-teams-strip">
          ${renderTeamsStripHtml(g, ctx)}
        </div>

        <div class="spotlight dw-handoff-card ${isActiveMe ? 'is-me' : ''}" style="border-color:${teamColor};">
          <div class="hero-badge" style="border-color:${teamColor};">
            🔔 ${teamLabel} • دُور ${toFarsiDigits((g.completedRounds || 0) + 1)}
          </div>
          <h2>
            ${
              isActiveMe
                ? '🔔 نوبت خودته! آماده باش...'
                : `🔔 نوبت <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> (${teamLabel})!`
            }
          </h2>
          <p class="dw-hero-sub">
            ${
              isActiveMe
                ? 'تایمر تیمت هنوز شروع نشده — گوشی رو آماده نگه دار!'
                : isTeammate
                ? '📣 هم‌تیمیت الان کلمه رو می‌بینه — گوش‌به‌زنگ باش سریع حدس بزنی!'
                : 'تایمر در حال آماده‌باش است...'
            }
          </p>

          <div id="dw-handoff-countdown" class="dw-handoff-timer">۲٫۰ ثانیه</div>
          <div class="dw-handoff-track">
            <div id="dw-handoff-bar" class="dw-handoff-bar" style="width:100%; background:${teamColor};"></div>
          </div>
        </div>

        ${
          isActiveMe
            ? `
          <button id="btn-dw-ready-now" type="button" class="btn btn-green" style="min-height:62px; font-size:1.15rem;">
            ⚡ الان آماده‌ام!
          </button>
        `
            : ''
        }

        <div id="dw-undo-slot">
          ${renderUndoToastHtml(g, isHost, ctx)}
        </div>

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-dw-trans-pause" type="button" class="btn btn-secondary btn-sm grow">
              ⏸️ توقف موقت
            </button>
            <button id="btn-dw-trans-skip" type="button" class="btn btn-secondary btn-sm grow">
              ⏭️ رد کردن این نفر
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();
    bindUndoToast(ctx);
    ensureTimerLoop(ctx);

    const readyBtn = document.getElementById('btn-dw-ready-now');
    if (readyBtn) {
      readyBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'dw_ready_now' });
      });
    }
    const pauseBtn = document.getElementById('btn-dw-trans-pause');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'dw_pause' });
      });
    }
    const skipPlayerBtn = document.getElementById('btn-dw-trans-skip');
    if (skipPlayerBtn) {
      skipPlayerBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'dw_skip_player' });
      });
    }
  }

  // --- Phase 3: turn_active (STRICT IN-PLACE DOM PATCHING!) ---
  function patchTurnActiveInPlace(g, isHost, ctx) {
    patchSharedChrome(ctx);
    const { toFarsiDigits } = ctx;
    const nowServer = Date.now() + (ctx.state.serverOffsetMs || 0);

    // Update teams strip clocks/badges
    const stripEl = document.getElementById('dw-teams-strip');
    if (stripEl) {
      const nextHtml = renderTeamsStripHtml(g, ctx);
      if (stripEl.innerHTML !== nextHtml) stripEl.innerHTML = nextHtml;
    }

    // Update active team word count
    const activeTeam = (g.teams || []).find((t) => t.id === g.activeTeamId);
    const wordsEl = document.getElementById('dw-team-words-count');
    if (wordsEl && activeTeam) {
      const txt = `✅ ${toFarsiDigits(activeTeam.wordsGuessed || 0)} حدس`;
      if (wordsEl.textContent !== txt) wordsEl.textContent = txt;
    }

    // Update secret word for active player ONLY (without touching buttons!)
    if (g.viewerIsActive) {
      const wordEl = document.getElementById('dw-current-word');
      const catEl = document.getElementById('dw-word-cat');
      if (wordEl) {
        const nextWordId = g.currentWord ? g.currentWord.id : null;
        const nextText = g.currentWord ? g.currentWord.word : '...';
        if (wordEl.textContent !== nextText) {
          wordEl.textContent = nextText;
        }
        if (nextWordId && nextWordId !== dw.lastWordId) {
          dw.lastWordId = nextWordId;
          dw.lastSkipUnlockedWordId = null;
          wordEl.classList.remove('fb-word-pop');
          void wordEl.offsetWidth;
          wordEl.classList.add('fb-word-pop');
        }
      }
      if (catEl && g.currentWord) {
        const nextCat = `${g.currentWord.categoryEmoji || '🎲'} ${g.currentWord.categoryName || ''}`;
        if (catEl.textContent !== nextCat) catEl.textContent = nextCat;
      }
      updateSkipButtonDom(g, nowServer, ctx);
    }

    // Patch undo toast slot
    const undoSlot = document.getElementById('dw-undo-slot');
    if (undoSlot) {
      const nextUndoHtml = renderUndoToastHtml(g, isHost, ctx);
      if (nextUndoHtml !== dw.lastUndoHtml) {
        dw.lastUndoHtml = nextUndoHtml;
        undoSlot.innerHTML = nextUndoHtml;
        bindUndoToast(ctx);
      }
    }
  }

  function renderTurnActive(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const isActiveMe = Boolean(g.viewerIsActive);
    const { toFarsiDigits, escapeHtml } = ctx;

    // Key deliberately excludes currentWord, remainingMs, wordsGuessed, skipAvailableAt,
    // and undoAvailable so action buttons NEVER unmount or flicker on WS updates!
    const nextKey = [
      r.code || '',
      'turn_active',
      g.activePlayerId || '',
      g.activeTeamId !== null && g.activeTeamId !== undefined ? g.activeTeamId : '',
      isActiveMe,
      isHost,
    ].join(':');

    const existingRoot =
      container && typeof container.querySelector === 'function'
        ? container.querySelector('[data-dw-root]')
        : null;

    if (
      dw.renderedKey === nextKey &&
      existingRoot &&
      existingRoot.getAttribute('data-dw-root') === 'turn_active'
    ) {
      patchTurnActiveInPlace(g, isHost, ctx);
      return;
    }

    dw.renderedKey = nextKey;
    dw.lastWordId = g.currentWord ? g.currentWord.id : null;
    dw.lastSkipUnlockedWordId = null;

    const activeTeam = (g.teams || []).find((t) => t.id === g.activeTeamId);
    const teamColor = activeTeam ? activeTeam.color : '#7c3aed';
    const teamLabel = activeTeam ? `${activeTeam.emoji} ${activeTeam.nameFa}` : 'تیم فعال';
    const isTeammate = !isActiveMe && g.viewerTeamId !== null && g.viewerTeamId === g.activeTeamId;

    const nowServer = Date.now() + (ctx.state.serverOffsetMs || 0);
    const remMs = g.teamEndsAt
      ? Math.max(0, g.teamEndsAt - nowServer)
      : activeTeam
      ? activeTeam.remainingMs
      : 0;
    const initMs = Math.max(1000, Number(g.teamInitialMs) || 150000);
    const pct = Math.max(0, Math.min(100, (remMs / initMs) * 100));

    const undoHtml = renderUndoToastHtml(g, isHost, ctx);
    dw.lastUndoHtml = undoHtml;

    container.innerHTML = `
      <main class="screen" data-dw-root="turn_active">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}

        <div id="dw-teams-strip" class="dw-teams-strip">
          ${renderTeamsStripHtml(g, ctx)}
        </div>

        <section class="dw-clock-card" style="border-color:${teamColor};">
          <div class="dw-clock-header">
            <span class="pill" style="border-color:${teamColor};">${teamLabel}</span>
            <span class="pill">دُور ${toFarsiDigits((g.completedRounds || 0) + 1)}</span>
            <span id="dw-team-words-count" class="pill fb-turn-score-pill">✅ ${toFarsiDigits(
              activeTeam ? activeTeam.wordsGuessed || 0 : 0
            )} حدس</span>
          </div>
          <div id="dw-active-clock" class="dw-big-clock ${remMs <= 15000 ? 'urgent' : ''}" dir="ltr">
            ${formatClockMs(remMs, toFarsiDigits, true)}
          </div>
          <div class="dw-clock-track">
            <div
              id="dw-active-clock-bar"
              class="dw-clock-fill ${remMs <= 15000 ? 'urgent' : ''}"
              style="width:${pct.toFixed(1)}%; background:${teamColor};"
            ></div>
          </div>
        </section>

        ${
          isActiveMe
            ? `
          <section class="dw-word-stage" style="border-color:${teamColor};">
            <div class="fb-privacy-pill">🤫 فقط تو این کلمه رو می‌بینی — گوشی رو قایم کن!</div>
            <div id="dw-word-cat" class="dw-word-cat-pill">
              ${escapeHtml(
                g.currentWord
                  ? `${g.currentWord.categoryEmoji || '🎲'} ${g.currentWord.categoryName || ''}`
                  : ''
              )}
            </div>
            <div id="dw-current-word" class="dw-current-word fb-word-pop">
              ${escapeHtml(g.currentWord ? g.currentWord.word : '...')}
            </div>
          </section>

          <div class="dw-action-stack">
            <button id="btn-dw-guessed" type="button" class="btn btn-green dw-btn-guessed">
              ✅ حدس زد! (قفل تایمر و چرخش نوبت)
            </button>

            <button id="btn-dw-skip" type="button" class="dw-btn-skip" disabled>
              <span id="dw-skip-fill" class="dw-skip-fill" style="width:0%;"></span>
              <span id="dw-skip-label" class="dw-skip-label">⏭️ تعویض کلمه (۱۰ ثانیه)</span>
            </button>

            <div class="row">
              <button id="btn-dw-foul" type="button" class="btn btn-danger dw-btn-foul grow">
                ⚠️ خطا! (کلمه جدید −۱۵ ثانیه)
              </button>
              ${
                isHost
                  ? `<button id="btn-dw-pause" type="button" class="btn btn-secondary btn-sm">⏸️ توقف</button>`
                  : ''
              }
            </div>
          </div>
        `
            : `
          <div class="spotlight dw-watch-card ${isTeammate ? 'teammate' : ''}" style="border-color:${teamColor};">
            <div style="font-size:2rem; margin-bottom:4px;">${isTeammate ? '📣' : '👀'}</div>
            <h2>
              ${
                isTeammate
                  ? `حدس بزن! <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> داره توضیح می‌ده!`
                  : `نوبت <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> (${teamLabel})`
              }
            </h2>
            <p class="dw-hero-sub">
              ${
                isTeammate
                  ? 'هر چه سریع‌تر حدس بزنی ثانیه‌های تیمت ذخیره می‌شه!'
                  : 'حواست باشه کلمه، هم‌ریشه یا قافیه ممنوعه نگه!'
              }
            </p>
          </div>

          ${
            isHost
              ? `
            <div class="row">
              <button id="btn-dw-pause" type="button" class="btn btn-secondary grow">
                ⏸️ توقف بازی (میزبان)
              </button>
              <button id="btn-dw-foul" type="button" class="btn btn-danger grow">
                ⚠️ اعلام خطا (−۱۵ ثانیه)
              </button>
            </div>
          `
              : ''
          }
        `
        }

        <div id="dw-undo-slot">
          ${undoHtml}
        </div>
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();
    bindUndoToast(ctx);
    ensureTimerLoop(ctx);

    const guessedBtn = document.getElementById('btn-dw-guessed');
    if (guessedBtn) {
      guessedBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'dw_word_guessed' });
      });
    }

    const skipBtn = document.getElementById('btn-dw-skip');
    if (skipBtn) {
      skipBtn.addEventListener('click', () => {
        if (skipBtn.disabled) return;
        ctx.ensureAudio();
        ctx.sendWS({ type: 'dw_skip_word' });
      });
    }

    const foulBtn = document.getElementById('btn-dw-foul');
    if (foulBtn) {
      foulBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'dw_foul' });
      });
    }

    const pauseBtn = document.getElementById('btn-dw-pause');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'dw_pause' });
      });
    }
  }

  // --- Phase 4: paused ---
  function renderPaused(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const { toFarsiDigits, escapeHtml, getHostUsername } = ctx;

    dw.renderedKey = [
      r.code || '',
      'paused',
      g.pauseReason || '',
      g.activePlayerId || '',
      Boolean(g.undoAvailable),
      isHost,
    ].join(':');

    const activeTeam = (g.teams || []).find((t) => t.id === g.activeTeamId);
    const reasonText =
      g.pauseReason === 'undo_misclick'
        ? `↩️ نوبت به <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> برگشت و کلمه جدید آماده شد! زمان تیم بعدی کاملاً برگردانده شد.`
        : g.pauseReason === 'active_disconnected'
        ? `📡 اتصال <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> قطع شد — تایمر بلافاصله قفل شد تا هیچ ثانیه‌ای نسوزد!`
        : `⏸️ میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) بازی را موقتاً متوقف کرد. کلمه تا زمان ادامه مخفی می‌ماند.`;

    container.innerHTML = `
      <main class="screen" data-dw-root="paused">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="dw-teams-strip">
          ${renderTeamsStripHtml(g, ctx)}
        </div>

        <div class="spotlight dw-paused-card">
          <div style="font-size:2.4rem;">⏸️</div>
          <h2>بازی متوقف شد</h2>
          <p class="dw-hero-sub">${reasonText}</p>
          ${
            activeTeam
              ? `
            <div class="dw-paused-info-pill">
              ${activeTeam.emoji} ${activeTeam.nameFa} • <span dir="ltr">@${escapeHtml(
                  g.activePlayerUsername || ''
                )}</span> • ⏱ <span dir="ltr">${formatClockMs(
                  activeTeam.remainingMs,
                  toFarsiDigits,
                  false
                )}</span>
            </div>
          `
              : ''
          }
        </div>

        ${
          isHost
            ? `
          <section class="card dw-host-pause-panel">
            <div class="card-title">👑 کنترل‌های میزبان</div>
            <div class="dw-action-stack">
              <button id="btn-dw-resume" type="button" class="btn btn-green" style="min-height:58px; font-size:1.1rem;">
                ▶️ ادامه بازی
              </button>
              ${
                g.undoAvailable
                  ? `
                <button id="btn-dw-pause-undo" type="button" class="btn dw-btn-undo">
                  ↩️ برگشت به نفر قبلی (اصلاح اشتباه)
                </button>
              `
                  : ''
              }
              <button id="btn-dw-replace-word" type="button" class="btn btn-accent">
                🔄 تعویض کلمه فعلی
              </button>
              <button id="btn-dw-skip-player" type="button" class="btn btn-secondary">
                ⏭️ رد کردن نوبت این بازیکن
              </button>
              <button id="btn-dw-pause-lobby" type="button" class="btn btn-danger btn-sm" style="width:100%;">
                برگشت به لابی
              </button>
            </div>
          </section>
        `
            : `
          <div class="card" style="text-align:center; font-weight:700; color:#fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) برای ادامه بازی...
          </div>
        `
        }
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();

    if (isHost) {
      const resumeBtn = document.getElementById('btn-dw-resume');
      if (resumeBtn) {
        resumeBtn.addEventListener('click', () => {
          ctx.ensureAudio();
          ctx.sendWS({ type: 'dw_resume' });
        });
      }
      const undoBtn = document.getElementById('btn-dw-pause-undo');
      if (undoBtn) {
        undoBtn.addEventListener('click', () => {
          ctx.sendWS({ type: 'dw_undo_last_guess' });
        });
      }
      const repBtn = document.getElementById('btn-dw-replace-word');
      if (repBtn) {
        repBtn.addEventListener('click', () => {
          ctx.sendWS({ type: 'dw_host_replace_word' });
          ctx.showToast('🔄 کلمه جدید جایگزین شد!');
        });
      }
      const skipBtn = document.getElementById('btn-dw-skip-player');
      if (skipBtn) {
        skipBtn.addEventListener('click', () => {
          ctx.sendWS({ type: 'dw_skip_player' });
        });
      }
      const lobbyBtn = document.getElementById('btn-dw-pause-lobby');
      if (lobbyBtn) {
        lobbyBtn.addEventListener('click', () => {
          ctx.sendWS({ type: 'back_to_lobby' });
        });
      }
    }
  }

  // --- Phase 5: checkpoint ---
  function renderCheckpoint(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const { toFarsiDigits, escapeHtml, getHostUsername } = ctx;

    dw.renderedKey = [
      r.code || '',
      'checkpoint',
      g.checkpointReason || '',
      g.completedRounds || 0,
      g.lastEliminatedTeamId !== null ? g.lastEliminatedTeamId : '',
      isHost,
    ].join(':');

    const teams = Array.isArray(g.teams) ? [...g.teams] : [];
    const surviving = teams
      .filter((t) => !t.eliminated)
      .sort((a, b) => (b.remainingMs || 0) - (a.remainingMs || 0));
    const eliminated = teams
      .filter((t) => t.eliminated)
      .sort((a, b) => (b.eliminatedOrder || 0) - (a.eliminatedOrder || 0));

    const lastElimTeam =
      g.lastEliminatedTeamId !== null && g.lastEliminatedTeamId !== undefined
        ? teams.find((t) => t.id === g.lastEliminatedTeamId)
        : null;
    const nextTeam = teams.find((t) => t.id === g.activeTeamId);

    const isElimBreak = g.checkpointReason === 'team_eliminated';

    container.innerHTML = `
      <main class="screen" data-dw-root="checkpoint">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="spotlight ${isElimBreak ? 'dw-elim-spotlight' : 'dw-checkpoint-spotlight'}">
          <div style="font-size:2.5rem;">${isElimBreak ? '💥' : '⏸️'}</div>
          <h2>
            ${
              isElimBreak && lastElimTeam
                ? `${lastElimTeam.emoji} ${lastElimTeam.nameFa} حذف شد!`
                : `استراحت و جدول زمان‌ها`
            }
          </h2>
          <p class="dw-hero-sub">
            ${
              isElimBreak
                ? `وقت تیم تموم شد! ${toFarsiDigits(surviving.length)} تیم هنوز تو رقابتن!`
                : `پایان ${toFarsiDigits(g.completedRounds || 2)} دور کامل! یه نفس بکشید و جدول زمان‌ها رو ببینید.`
            }
          </p>
        </div>

        <section class="card">
          <div class="card-title">
            <span>⏱️ جدول زمان تیم‌های باقی‌مانده</span>
            <span class="hub-pill-live">${toFarsiDigits(surviving.length)} تیم فعال</span>
          </div>
          <div class="dw-rank-list">
            ${surviving
              .map((t, idx) => {
                const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${toFarsiDigits(idx + 1)}.`;
                const pct = Math.max(
                  0,
                  Math.min(100, ((t.remainingMs || 0) / Math.max(1000, t.initialMs || 150000)) * 100)
                );
                return `
                  <div class="dw-rank-card ${idx === 0 ? 'leader' : ''}" style="border-color:${t.color}66;">
                    <div class="dw-rank-top">
                      <div>
                        <span class="dw-rank-medal">${medal}</span>
                        <strong>${t.emoji} ${t.nameFa}</strong>
                        <span class="dw-rank-members" dir="ltr">(${t.members
                          .map((m) => `@${escapeHtml(m.username)}`)
                          .join('، ')})</span>
                      </div>
                      <span class="dw-rank-clock" dir="ltr">${formatClockMs(
                        t.remainingMs,
                        toFarsiDigits,
                        false
                      )}</span>
                    </div>
                    <div class="dw-rank-bar-track">
                      <div class="dw-rank-bar-fill" style="width:${pct.toFixed(1)}%; background:${t.color};"></div>
                    </div>
                    <div class="dw-rank-sub">
                      ✅ ${toFarsiDigits(t.wordsGuessed || 0)} کلمه حدس‌زده‌شده
                      ${t.wordsSkipped ? ` • ⏭️ ${toFarsiDigits(t.wordsSkipped)} تعویض` : ''}
                      ${t.fouls ? ` • ⚠️ ${toFarsiDigits(t.fouls)} خطا` : ''}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>

          ${
            eliminated.length > 0
              ? `
            <div class="dw-elim-section">
              <div class="dw-elim-heading">💀 تیم‌های حذف‌شده</div>
              ${eliminated
                .map(
                  (t) => `
                <div class="dw-elim-row">
                  <span>💀 ${t.emoji} ${t.nameFa} <span dir="ltr">(${t.members
                    .map((m) => `@${escapeHtml(m.username)}`)
                    .join('، ')})</span></span>
                  <span>✅ ${toFarsiDigits(t.wordsGuessed || 0)} کلمه</span>
                </div>
              `
                )
                .join('')}
            </div>
          `
              : ''
          }
        </section>

        ${
          g.activePlayerUsername
            ? `
          <section class="card dw-upnext-card">
            <div style="font-size:0.84rem; color:var(--text-muted); font-weight:700;">➡️ نفر بعدی که ادامه می‌ده:</div>
            <div style="font-size:1.1rem; font-weight:900; margin-top:4px;">
              ${nextTeam ? `${nextTeam.emoji} ${nextTeam.nameFa} — ` : ''}<span dir="ltr">@${escapeHtml(
                g.activePlayerUsername
              )}</span>
            </div>
          </section>
        `
            : ''
        }

        ${
          isHost
            ? `
          <button id="btn-dw-continue-cp" type="button" class="btn btn-green" style="min-height:60px; font-size:1.14rem;">
            ▶️ ادامه بازی
          </button>
          <div class="row">
            ${
              g.undoAvailable
                ? `<button id="btn-dw-cp-undo" type="button" class="btn dw-btn-undo btn-sm grow">↩️ برگشت به نفر قبلی</button>`
                : ''
            }
            <button id="btn-dw-cp-lobby" type="button" class="btn btn-secondary btn-sm grow">
              برگشت به لابی
            </button>
          </div>
        `
            : `
          <div class="card" style="text-align:center; font-weight:700; color:#fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) برای ادامه بازی...
          </div>
        `
        }
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();

    if (isHost) {
      const contBtn = document.getElementById('btn-dw-continue-cp');
      if (contBtn) {
        contBtn.addEventListener('click', () => {
          ctx.ensureAudio();
          ctx.sendWS({ type: 'dw_continue_checkpoint' });
        });
      }
      const undoBtn = document.getElementById('btn-dw-cp-undo');
      if (undoBtn) {
        undoBtn.addEventListener('click', () => {
          ctx.sendWS({ type: 'dw_undo_last_guess' });
        });
      }
      const lobbyBtn = document.getElementById('btn-dw-cp-lobby');
      if (lobbyBtn) {
        lobbyBtn.addEventListener('click', () => {
          ctx.sendWS({ type: 'back_to_lobby' });
        });
      }
    }
  }

  // --- Phase 6: game_over ---
  function renderGameOver(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const { toFarsiDigits, escapeHtml, getHostUsername } = ctx;

    dw.renderedKey = [r.code || '', 'game_over', isHost, g.winnerTeamId].join(':');

    const teams = Array.isArray(g.teams) ? [...g.teams] : [];
    const rankedTeams = teams.sort((a, b) => {
      if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
      if (!a.eliminated) return (b.remainingMs || 0) - (a.remainingMs || 0);
      return (b.eliminatedOrder || 0) - (a.eliminatedOrder || 0);
    });

    const winnerTeam =
      teams.find((t) => t.id === g.winnerTeamId) || rankedTeams[0] || null;

    const allMembers = [];
    for (const t of teams) {
      for (const m of t.members || []) {
        allMembers.push({
          ...m,
          teamEmoji: t.emoji,
          teamNameFa: t.nameFa,
        });
      }
    }
    allMembers.sort((a, b) => (b.wordsGuessed || 0) - (a.wordsGuessed || 0));

    container.innerHTML = `
      <main class="screen" data-dw-root="game_over">
        ${renderTopBar(ctx)}

        <div class="spotlight dw-winner-podium" ${
          winnerTeam ? `style="border-color:${winnerTeam.color};"` : ''
        }>
          <div style="font-size:3rem;">🏆</div>
          <h2>
            ${
              winnerTeam
                ? `${winnerTeam.emoji} ${winnerTeam.nameFa} برنده بازی دُور شد!`
                : '🏆 پایان بازی دُور!'
            }
          </h2>
          ${
            winnerTeam
              ? `
            <div class="dw-winner-members" dir="ltr">
              ${winnerTeam.members.map((m) => `@${escapeHtml(m.username)}`).join(' • ')}
            </div>
            <div class="dw-winner-stats">
              ⏱ زمان باقی‌مانده: <strong dir="ltr">${formatClockMs(
                winnerTeam.remainingMs,
                toFarsiDigits,
                false
              )}</strong> • ✅ ${toFarsiDigits(winnerTeam.wordsGuessed || 0)} کلمه
            </div>
          `
              : ''
          }
        </div>

        <section class="card">
          <div class="card-title">🏅 رده‌بندی نهایی تیم‌ها</div>
          <div class="dw-rank-list">
            ${rankedTeams
              .map((t, idx) => {
                const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${toFarsiDigits(idx + 1)}.`;
                return `
                  <div class="dw-rank-card ${idx === 0 ? 'leader' : ''}" style="border-color:${t.color}66;">
                    <div class="dw-rank-top">
                      <div>
                        <span class="dw-rank-medal">${medal}</span>
                        <strong>${t.emoji} ${t.nameFa}</strong>
                        <span class="dw-rank-members" dir="ltr">(${t.members
                          .map((m) => `@${escapeHtml(m.username)}`)
                          .join('، ')})</span>
                      </div>
                      <span class="dw-rank-clock" dir="ltr">
                        ${t.eliminated ? '💀 حذف' : formatClockMs(t.remainingMs, toFarsiDigits, false)}
                      </span>
                    </div>
                    <div class="dw-rank-sub">
                      ✅ ${toFarsiDigits(t.wordsGuessed || 0)} کلمه
                      ${t.wordsSkipped ? ` • ⏭️ ${toFarsiDigits(t.wordsSkipped)} تعویض` : ''}
                      ${t.fouls ? ` • ⚠️ ${toFarsiDigits(t.fouls)} خطا` : ''}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        ${
          allMembers.length > 0
            ? `
          <section class="card">
            <div class="card-title">⭐ آمار بازیکنان</div>
            ${allMembers
              .map(
                (m, idx) => `
              <div class="rank-row ${idx === 0 && m.wordsGuessed > 0 ? 'first' : ''}">
                <span>
                  ${idx === 0 && m.wordsGuessed > 0 ? '🥇 ' : `${toFarsiDigits(idx + 1)}. `}${m.teamEmoji} <span dir="ltr">@${escapeHtml(
                  m.username
                )}</span>
                </span>
                <span>${toFarsiDigits(m.wordsGuessed || 0)} کلمه</span>
              </div>
            `
              )
              .join('')}
          </section>
        `
            : ''
        }

        ${
          isHost
            ? `
          <button id="btn-dw-play-again" type="button" class="btn btn-green">
            🔄 برگشت به لابی
          </button>
        `
            : `
          <div class="card" style="text-align:center; color:#cbd5e1; font-weight:700;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) برای شروع دور جدید...
          </div>
        `
        }
        <button id="btn-dw-leave-end" type="button" class="btn btn-secondary">
          🏠 صفحه اصلی
        </button>
      </main>
    `;

    ctx.bindRoomTopControls();

    const againBtn = document.getElementById('btn-dw-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'back_to_lobby' });
      });
    }
    const leaveBtn = document.getElementById('btn-dw-leave-end');
    if (leaveBtn) {
      leaveBtn.addEventListener('click', () => ctx.leaveToHome());
    }
  }

  function render(container, ctx) {
    const g = ctx && ctx.state && ctx.state.game;
    if (!g) return;
    if (g.phase === 'circle_setup') return renderCircleSetup(container, ctx);
    if (g.phase === 'turn_transition') return renderTurnTransition(container, ctx);
    if (g.phase === 'turn_active') return renderTurnActive(container, ctx);
    if (g.phase === 'paused') return renderPaused(container, ctx);
    if (g.phase === 'checkpoint') return renderCheckpoint(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.DowrUI = {
    render,
    onStateUpdate,
    cleanup,
    formatClockMs,
  };
})();
