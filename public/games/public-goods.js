(() => {
  const PCT_PRESETS = [0, 25, 50, 75, 100];

  const pg = {
    activeRoundKey: null,
    selectedAmount: 0,
    timerInterval: null,
    lastKnownPhase: null,
    lastUrgentSecond: null,
    animatedRevealKey: null,
    renderedKey: null,
    lastLateJoinHtml: null,
    lastForceFinaleHtml: null,
  };

  function playPgSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'lock') {
      play(640, 0.08, 'triangle', 0.18, 0);
      play(880, 0.12, 'sine', 0.2, 0.07);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'tick') {
      play(760, 0.05, 'sine', 0.1, 0);
    } else if (kind === 'pot_win') {
      play(523.25, 0.11, 'triangle', 0.2, 0);
      play(659.25, 0.11, 'triangle', 0.2, 0.09);
      play(783.99, 0.13, 'triangle', 0.22, 0.18);
      play(1046.5, 0.26, 'sine', 0.24, 0.28);
      if (navigator.vibrate) navigator.vibrate([45, 35, 65]);
    } else if (kind === 'pot_burn') {
      play(280, 0.16, 'sawtooth', 0.16, 0);
      play(210, 0.2, 'sawtooth', 0.17, 0.14);
      play(145, 0.3, 'sawtooth', 0.18, 0.29);
      if (navigator.vibrate) navigator.vibrate([90, 50, 120]);
    } else if (kind === 'finale_split') {
      play(523.25, 0.14, 'sine', 0.22, 0);
      play(659.25, 0.14, 'sine', 0.22, 0.1);
      play(783.99, 0.16, 'sine', 0.24, 0.2);
      play(1046.5, 0.36, 'triangle', 0.26, 0.32);
      if (navigator.vibrate) navigator.vibrate([50, 40, 50, 40, 120]);
    } else if (kind === 'finale_steal') {
      play(440, 0.1, 'sawtooth', 0.2, 0);
      play(622.25, 0.12, 'sawtooth', 0.22, 0.09);
      play(880, 0.28, 'triangle', 0.24, 0.2);
      if (navigator.vibrate) navigator.vibrate([120, 50, 80]);
    } else if (kind === 'finale_burn') {
      play(240, 0.18, 'sawtooth', 0.2, 0);
      play(180, 0.22, 'sawtooth', 0.2, 0.16);
      play(120, 0.38, 'sawtooth', 0.22, 0.34);
      if (navigator.vibrate) navigator.vibrate([150, 60, 180]);
    } else if (kind === 'bet') {
      play(560, 0.07, 'sine', 0.14, 0);
    }
  }

  function stopTimerLoop() {
    if (pg.timerInterval !== null) {
      clearInterval(pg.timerInterval);
      pg.timerInterval = null;
    }
  }

  function cleanup() {
    stopTimerLoop();
    pg.activeRoundKey = null;
    pg.selectedAmount = 0;
    pg.lastKnownPhase = null;
    pg.lastUrgentSecond = null;
    pg.animatedRevealKey = null;
    pg.renderedKey = null;
    pg.lastLateJoinHtml = null;
    pg.lastForceFinaleHtml = null;
  }

  function formatMultiplierFa(mult, toFarsiDigits) {
    if (Number(mult) === 2.5) return '۲٫۵×';
    return `${toFarsiDigits(mult)}×`;
  }

  function formatSignedDeltaFa(delta, toFarsiDigits) {
    const n = Number(delta) || 0;
    if (n > 0) return `+${toFarsiDigits(n)} سکه`;
    if (n < 0) return `-${toFarsiDigits(Math.abs(n))} سکه`;
    return `${toFarsiDigits(0)} سکه`;
  }

  function betLabelFa(bet) {
    if (bet === 'both_split') return '🤝 هر دو تقسیم';
    if (bet === 'one_steals') return '🗡️ یک خیانت';
    if (bet === 'both_steal') return '💥 هر دو دزدی';
    return '';
  }

  function getShiftNoteFa(lastOutcome) {
    if (lastOutcome === 'under_floor') return '📉 به خاطر رکود دور قبل، بازه ۵٪ پایین‌تر اومد';
    if (lastOutcome === 'bubble_burst') return '💥 به خاطر ترکیدن حباب دور قبل، سقف ۵٪ تنگ‌تر شد';
    if (lastOutcome === 'sweet_spot') return '🎯 به خاطر موفقیت دور قبل، ناحیه طلایی کمی تنگ‌تر شد';
    return '';
  }

  function renderSweetSpotBarHtml(opts, toFarsiDigits) {
    const fPct = Math.max(5, Math.min(85, Number(opts.floorPercentInt) || 35));
    const cPct = Math.max(fPct + 5, Math.min(95, Number(opts.ceilingPercentInt) || 70));
    const sweetWidth = cPct - fPct;
    const burstWidth = 100 - cPct;
    const showNeedle = Boolean(opts.showNeedle);
    const potPct = Math.max(0, Math.min(100, Number(opts.potPercent) || 0));
    const needleLeft = Math.max(3, Math.min(97, potPct));
    const initialLeft = opts.animateNeedle ? 3 : needleLeft;
    const outcome = opts.outcome || 'sweet_spot';

    return `
      <div class="pg-bubble-bar-wrap">
        ${
          showNeedle
            ? `
          <div class="pg-needle-stage">
            <div
              id="pg-needle-bubble"
              class="pg-needle-bubble ${outcome}"
              style="left: clamp(64px, ${initialLeft}%, calc(100% - 64px));"
            >
              ${toFarsiDigits(opts.totalPot)} سکه (${toFarsiDigits(potPct)}٪)
            </div>
            <div
              id="pg-pot-needle"
              class="pg-pot-needle ${outcome}"
              style="left: ${initialLeft}%;"
            >
              <div class="pg-needle-pin"></div>
            </div>
          </div>
        `
            : ''
        }
        <div class="pg-zone-track" aria-label="نوار ناحیه طلایی صندوق حبابی">
          <div class="pg-zone under" style="width: ${fPct}%;">
            <span>📉</span>
          </div>
          <div class="pg-zone sweet" style="width: ${sweetWidth}%;">
            <span>🎯 ناحیه طلایی</span>
          </div>
          <div class="pg-zone burst" style="width: ${burstWidth}%;">
            <span>💥</span>
          </div>
          <div class="pg-zone-tick" style="left: ${fPct}%;"></div>
          <div class="pg-zone-tick" style="left: ${cPct}%;"></div>
        </div>
        <div class="pg-zone-axis">
          <div class="pg-zone-axis-item under">
            <span>📉 رکود</span>
            <strong>کمتر از ${toFarsiDigits(opts.floorCoins)} (${toFarsiDigits(fPct)}٪)</strong>
          </div>
          <div class="pg-zone-axis-item sweet">
            <span>🎯 سود ${formatMultiplierFa(opts.multiplier, toFarsiDigits)}</span>
            <strong>${toFarsiDigits(opts.floorCoins)} تا ${toFarsiDigits(opts.ceilingCoins)} سکه</strong>
          </div>
          <div class="pg-zone-axis-item burst">
            <span>💥 حباب</span>
            <strong>بیشتر از ${toFarsiDigits(opts.ceilingCoins)} (${toFarsiDigits(cPct)}٪)</strong>
          </div>
        </div>
      </div>
    `;
  }

  function renderBankrollStripHtml(bankrollStrip, youId, toFarsiDigits, escapeHtml) {
    return bankrollStrip
      .map((p, idx) => {
        const isMe = p.id === youId;
        return `
          <span class="pg-wealth-pill ${idx === 0 ? 'rich' : ''} ${isMe ? 'me' : ''}">
            <span dir="ltr">@${escapeHtml(p.username)}</span>: <strong>${toFarsiDigits(p.bankroll)}</strong>
          </span>
        `;
      })
      .join('');
  }

  function renderParticipantListHtml(participants, youId, toFarsiDigits, escapeHtml) {
    return participants
      .map((p) => {
        const isMe = p.id === youId;
        return `
          <div class="sc-player-row ${p.locked ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
            <div class="player-name">
              <span class="dot ${p.connected ? '' : 'off'}"></span>
              <span>
                <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.isHost ? ' 👑' : ''}
              </span>
            </div>
            <div class="row" style="gap: 8px;">
              <span class="sc-penalty-mini">${toFarsiDigits(p.bankroll)} 🪙</span>
              <span class="sc-ready-pill ${p.locked ? 'yes' : 'no'}">
                ${p.locked ? '🔒 قفل شد' : '🤔 در حال انتخاب'}
              </span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function patchConnSlot(container, ctx) {
    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(container);
    }
    const slot = container.querySelector('#pg-conn-slot');
    if (!slot) return;
    const html = ctx.renderConnectionPill();
    if (slot.innerHTML !== html) {
      slot.innerHTML = html;
    }
  }

  function patchLateJoinSlot(container, ctx) {
    const slot = container.querySelector('#pg-late-join-slot');
    if (!slot) return;
    const html = ctx.renderLateJoinOverlays();
    if (pg.lastLateJoinHtml !== html) {
      pg.lastLateJoinHtml = html;
      slot.innerHTML = html;
      ctx.bindLateJoinHandlers();
    }
  }

  function renderForceFinaleHtml(isHost, hasOfflineUnlockedFinalist) {
    if (!isHost || !hasOfflineUnlockedFinalist) return '';
    return `
      <button id="btn-pg-force-finale" type="button" class="btn btn-accent" style="min-height: 48px; font-size: 0.96rem;">
        ⚡ پایان فینال (ثبت تقسیم برای غایب)
      </button>
    `;
  }

  function bindForceFinaleHandler(container, ctx) {
    const btn = container.querySelector('#btn-pg-force-finale');
    if (btn) {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        btn.disabled = true;
        ctx.sendWS({ type: 'pg_force_finale' });
      });
    }
  }

  function onStateUpdate(prevPhase, nextState, ctx) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'public-goods') {
      cleanup();
      return;
    }

    if (g.phase === 'pot_contribute') {
      const roundKey = `${g.roundNumber}:${g.roundStartedAt || 0}`;
      const maxCoins = Math.max(0, Number(g.viewerMaxContribution) || 0);
      if (pg.activeRoundKey !== roundKey) {
        pg.activeRoundKey = roundKey;
        const cfg = g.currentConfig;
        const midPct =
          cfg && typeof cfg.floorPercent === 'number' && typeof cfg.ceilingPercent === 'number'
            ? (cfg.floorPercent + cfg.ceilingPercent) / 2
            : 0.5;
        pg.selectedAmount = Math.max(0, Math.min(maxCoins, Math.round(maxCoins * midPct)));
        pg.lastUrgentSecond = null;
      } else if (pg.selectedAmount > maxCoins) {
        pg.selectedAmount = maxCoins;
      }
    } else {
      stopTimerLoop();
    }

    if (prevPhase !== g.phase) {
      if (g.phase === 'pot_reveal' && g.lastPotResult) {
        playPgSound(ctx, g.lastPotResult.potSucceeded ? 'pot_win' : 'pot_burn');
      } else if (g.phase === 'game_over') {
        const fr = g.finaleResult;
        if (fr) {
          if (fr.outcome === 'both_split') playPgSound(ctx, 'finale_split');
          else if (fr.outcome === 'one_steals') playPgSound(ctx, 'finale_steal');
          else playPgSound(ctx, 'finale_burn');
        } else {
          playPgSound(ctx, 'finale_split');
        }
      }
    }

    pg.lastKnownPhase = g.phase;
  }

  function startRoundTimerLoop(ctx) {
    stopTimerLoop();
    const g = ctx.state.game;
    if (!g || g.phase !== 'pot_contribute' || !g.roundEndsAt || !g.roundDuration) return;

    const tick = () => {
      const cur = ctx.state.game;
      if (!cur || cur.gameType !== 'public-goods' || cur.phase !== 'pot_contribute' || !cur.roundEndsAt) {
        stopTimerLoop();
        return;
      }
      const nowServer = Date.now() + (ctx.state.serverOffsetMs || 0);
      const remSec = Math.max(0, Math.ceil((cur.roundEndsAt - nowServer) / 1000));
      const el = document.getElementById('pg-live-timer');
      if (el) {
        el.textContent = `⏱ ${ctx.toFarsiDigits(remSec)} ثانیه`;
        el.classList.toggle('urgent', remSec <= 10);
      }
      if (remSec > 0 && remSec <= 5 && !cur.viewerLocked && pg.lastUrgentSecond !== remSec) {
        pg.lastUrgentSecond = remSec;
        playPgSound(ctx, 'tick');
      }
    };

    tick();
    pg.timerInterval = setInterval(tick, 250);
  }

  // --- Phase 1: Pot Contribute ---
  function renderPotContribute(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const cfg = g.currentConfig || {
      roundNumber: g.roundNumber,
      totalRounds: g.totalRounds,
      totalRoomCoins: 0,
      floorPercent: 0.35,
      ceilingPercent: 0.70,
      floorPercentInt: 35,
      ceilingPercentInt: 70,
      floorCoins: 1,
      ceilingCoins: 2,
      multiplier: 2,
      isAuditRound: false,
      isGoldenPotRound: false,
    };

    const hasTimer = g.roundDuration > 0 && Boolean(g.roundEndsAt);
    const nowServer = Date.now() + (state.serverOffsetMs || 0);
    const remSec = hasTimer ? Math.max(0, Math.ceil((g.roundEndsAt - nowServer) / 1000)) : null;

    const maxCoins = Math.max(0, Number(g.viewerMaxContribution) || 0);
    const donated = Math.max(0, Math.min(maxCoins, Number(pg.selectedAmount) || 0));
    const remaining = maxCoins - donated;
    const donatedPct = maxCoins > 0 ? Math.round((donated / maxCoins) * 100) : 0;

    const participants = g.participantStatus || [];
    const bankrollStrip = [...participants].sort(
      (a, b) => b.bankroll - a.bankroll || a.username.localeCompare(b.username)
    );
    const bailouts = Array.isArray(g.bailoutPlayers) ? g.bailoutPlayers : [];
    const shiftNote = g.roundNumber > 1 ? getShiftNoteFa(g.lastOutcome) : '';

    const roomCode = (state.room && state.room.code) || '';
    const renderedKey = `${roomCode}:${g.roundNumber}:${g.roundStartedAt || 0}:pot_contribute:${Boolean(g.viewerIsParticipant)}:${Boolean(g.viewerQueuedNextRound)}:${Boolean(g.viewerLocked)}:${maxCoins}:${isHost}`;
    const canPatchInPlace = Boolean(
      pg.renderedKey === renderedKey &&
        container.querySelector('.pg-contribute-root') &&
        (!g.viewerIsParticipant || g.viewerLocked || container.querySelector('#pg-amount-slider'))
    );

    if (canPatchInPlace) {
      patchConnSlot(container, ctx);
      patchLateJoinSlot(container, ctx);

      const thresholdEl = container.querySelector('#pg-threshold-text');
      if (thresholdEl) {
        thresholdEl.textContent = `${toFarsiDigits(cfg.floorCoins)} تا ${toFarsiDigits(cfg.ceilingCoins)} سکه`;
      }

      const roomCoinsEl = container.querySelector('#pg-room-coins');
      if (roomCoinsEl) roomCoinsEl.textContent = `${toFarsiDigits(cfg.totalRoomCoins)} سکه`;

      const stripEl = container.querySelector('#pg-bankroll-strip');
      if (stripEl) {
        stripEl.innerHTML = renderBankrollStripHtml(
          bankrollStrip,
          state.you,
          toFarsiDigits,
          escapeHtml
        );
      }

      const lockedCountEl = container.querySelector('#pg-locked-count');
      if (lockedCountEl) {
        lockedCountEl.textContent = `${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} نفر قفل کردن`;
      }

      const allocPillEl = container.querySelector('#pg-allocator-locked-pill');
      if (allocPillEl) {
        allocPillEl.textContent = `${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} قفل`;
      }

      const lockedBadgeEl = container.querySelector('#pg-locked-card-badge');
      if (lockedBadgeEl) {
        lockedBadgeEl.textContent = `✅ انتخابت قفل شد! منتظر بقیه (${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)})`;
      }

      const specLockedEl = container.querySelector('#pg-spectator-locked-sub');
      if (specLockedEl) {
        specLockedEl.textContent = `بازیکنان دارن مخفیانه از موجودی‌شون تو صندوق می‌ذارن (${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} قفل شد)`;
      }

      const playerListEl = container.querySelector('#pg-player-list');
      if (playerListEl) {
        playerListEl.innerHTML = renderParticipantListHtml(
          participants,
          state.you,
          toFarsiDigits,
          escapeHtml
        );
      }

      if (hasTimer && pg.timerInterval === null) {
        startRoundTimerLoop(ctx);
      } else if (!hasTimer) {
        stopTimerLoop();
      }
      return;
    }

    const lateJoinHtml = ctx.renderLateJoinOverlays();
    pg.renderedKey = renderedKey;
    pg.lastLateJoinHtml = lateJoinHtml;
    pg.lastForceFinaleHtml = null;

    container.innerHTML = `
      <main class="screen pg-contribute-root">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(`<span id="pg-conn-slot">${ctx.renderConnectionPill()}</span>`)
            : ''
        }
        <div class="row" style="justify-content: space-between;">
          <span class="pill">💰 دور ${toFarsiDigits(g.roundNumber)} از ${toFarsiDigits(g.totalRounds)}</span>
          <div class="row" style="gap: 8px;">
            ${
              hasTimer
                ? `<span id="pg-live-timer" class="pill pg-timer-pill ${remSec <= 10 ? 'urgent' : ''}">⏱ ${toFarsiDigits(remSec)} ثانیه</span>`
                : '<span class="pill pg-unlimited-pill">∞ بدون محدودیت</span>'
            }
          </div>
        </div>

        <div id="pg-late-join-slot">${lateJoinHtml}</div>

        ${
          bailouts.length > 0
            ? `
          <div class="pg-bailout-banner">
            🛟 کمک‌هزینه بقا: بازیکنانی که زیر ۵ سکه داشتن به ۵ سکه رسیدن
            <span class="pg-bailout-names" dir="ltr">(${bailouts.map((b) => `@${escapeHtml(b.username)}`).join('، ')})</span>
          </div>
        `
            : ''
        }

        ${
          cfg.isAuditRound
            ? `
          <div class="pg-twist-banner audit">
            🔍 <strong>دور حسابرسی!</strong> این دور اسم هر کسی که ۰ سکه در صندوق بذاره برای همه افشا می‌شه!
          </div>
        `
            : ''
        }

        ${
          cfg.isGoldenPotRound
            ? `
          <div class="pg-twist-banner golden">
            🌟 <strong>صندوق طلایی ۲٫۵×!</strong> آخرین صندوق بازی با سود ۲٫۵ برابری روی شرط خودت!
          </div>
        `
            : ''
        }

        <section class="card pg-goal-card">
          <div class="pg-economy-hero">
            <div class="pg-econ-main">
              <div class="pg-econ-target-label">
                🎯 ناحیه طلایی این دور (${toFarsiDigits(cfg.floorPercentInt)}٪ تا ${toFarsiDigits(cfg.ceilingPercentInt)}٪ کل جمع)
              </div>
              <div class="pg-econ-target-row">
                <span id="pg-threshold-text" class="pg-econ-target-val">${toFarsiDigits(cfg.floorCoins)} تا ${toFarsiDigits(cfg.ceilingCoins)} سکه</span>
                <span class="pg-mult-badge ${cfg.isGoldenPotRound ? 'golden' : ''}">سود ${formatMultiplierFa(cfg.multiplier, toFarsiDigits)} شرط خودت</span>
              </div>
              ${shiftNote ? `<div class="pg-shift-note">${shiftNote}</div>` : ''}
            </div>
          </div>

          ${renderSweetSpotBarHtml(
            {
              floorPercentInt: cfg.floorPercentInt,
              ceilingPercentInt: cfg.ceilingPercentInt,
              floorCoins: cfg.floorCoins,
              ceilingCoins: cfg.ceilingCoins,
              multiplier: cfg.multiplier,
              showNeedle: false,
            },
            toFarsiDigits
          )}

          <div class="pg-bubble-rules-strip">
            <span>📉 زیر کف: شرط‌ها می‌سوزه + <strong>۲۰٪ مالیات رکود</strong> روی ۰</span>
            <span>💥 بالای سقف: حباب می‌ترکه (۰ در امان!)</span>
          </div>

          <div class="pg-goal-grid-2">
            <div class="pg-goal-tile">
              <div class="pg-goal-label">💰 کل سکه‌های جمع</div>
              <div id="pg-room-coins" class="pg-goal-val gold">${toFarsiDigits(cfg.totalRoomCoins)} سکه</div>
            </div>
            <div class="pg-goal-tile">
              <div class="pg-goal-label">🏦 موجودی فعلی تو</div>
              <div class="pg-goal-val green">${toFarsiDigits(maxCoins)} سکه</div>
            </div>
          </div>

          ${
            bankrollStrip.length > 0
              ? `
            <div class="pg-wealth-strip-wrap">
              <div class="pg-wealth-strip-title">💸 موجودی فعلی جمع (کی پولدارتره؟ 👀)</div>
              <div id="pg-bankroll-strip" class="pg-wealth-strip">
                ${renderBankrollStripHtml(bankrollStrip, state.you, toFarsiDigits, escapeHtml)}
              </div>
            </div>
          `
              : ''
          }

          ${
            !hasTimer
              ? `<div class="pg-nolimit-note">⏳ بدون محدودیت زمانی — با انتخاب همه تمام می‌شه</div>`
              : ''
          }
        </section>

        ${
          !g.viewerIsParticipant
            ? `
          <section class="card pg-spectator-card">
            <div style="font-size: 1.5rem; margin-bottom: 6px;">${g.viewerQueuedNextRound ? '✅' : '🍿'}</div>
            <div style="font-weight: 800; color: #fde68a;">
              ${
                g.viewerQueuedNextRound
                  ? `عضویتت تایید شد! از دور بعدی با ${toFarsiDigits(g.viewerBankroll)} سکه وارد بازی می‌شی!`
                  : 'شما تماشاگر این دور هستید'
              }
            </div>
            <div id="pg-spectator-locked-sub" style="font-size: 0.86rem; color: #cbd5e1; margin-top: 6px;">
              بازیکنان دارن مخفیانه از موجودی‌شون تو صندوق می‌ذارن (${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} قفل شد)
            </div>
          </section>
        `
            : g.viewerLocked
            ? `
          <section class="card pg-locked-card">
            <div id="pg-locked-card-badge" class="pg-locked-badge">✅ انتخابت قفل شد! منتظر بقیه (${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)})</div>
            <div class="pg-locked-private">
              انتخاب مخفی تو: <strong>${toFarsiDigits(g.viewerContribution)} سکه در صندوق</strong> &nbsp;|&nbsp;
              <strong>${toFarsiDigits(Math.max(0, maxCoins - g.viewerContribution))} سکه باقی‌مانده در جیب</strong>
            </div>
            <div class="pg-locked-hint">
              تا وقتی همه قفل نکنن هیچ‌کس نمی‌فهمه چقدر گذاشتی 🤫
            </div>
          </section>
        `
            : `
          <section class="card pg-allocator-card">
            <div class="card-title" style="margin-bottom: 10px;">
              <span>🪙 از موجودیت چقدر می‌ذاری تو صندوق؟</span>
              <span id="pg-allocator-locked-pill" class="hub-pill-live">${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} قفل</span>
            </div>

            <div class="pg-split-preview">
              <div class="pg-split-box pot">
                <div class="pg-split-label">💰 در صندوق حبابی</div>
                <div id="pg-pot-num" class="pg-split-num">${toFarsiDigits(donated)}</div>
                <div id="pg-pot-pct" class="pg-split-unit">${toFarsiDigits(donatedPct)}٪ از موجودیت</div>
              </div>
              <div class="pg-split-box pocket">
                <div class="pg-split-label">👛 باقی‌مانده در جیب</div>
                <div id="pg-pocket-num" class="pg-split-num">${toFarsiDigits(remaining)}</div>
                <div class="pg-split-unit">سکه در جیب</div>
              </div>
            </div>

            <div class="pg-stepper-row">
              <button id="btn-pg-minus" type="button" class="pg-step-btn" aria-label="یک سکه کمتر">−۱</button>
              <div class="pg-slider-wrap grow" style="margin-bottom: 0;">
                <input
                  id="pg-amount-slider"
                  class="pg-slider"
                  type="range"
                  min="0"
                  max="${maxCoins}"
                  step="1"
                  value="${donated}"
                  aria-label="تعداد سکه برای صندوق حبابی"
                />
              </div>
              <button id="btn-pg-plus" type="button" class="pg-step-btn" aria-label="یک سکه بیشتر">+۱</button>
            </div>

            <div class="pg-slider-labels" style="margin-bottom: 12px;">
              <span>۰ (ریسک مالیات رکود)</span>
              <span>${toFarsiDigits(Math.round(maxCoins / 2))} (نصف)</span>
              <span>${toFarsiDigits(maxCoins)} (کل موجودی)</span>
            </div>

            <div class="pg-pct-grid" role="group" aria-label="انتخاب سریع درصدی">
              ${PCT_PRESETS.map((pct) => {
                const coinVal = Math.round((maxCoins * pct) / 100);
                const isActive = coinVal === donated;
                return `
                  <button
                    type="button"
                    class="pg-pct-btn ${isActive ? 'active' : ''}"
                    data-pg-pct-coins="${coinVal}"
                  >
                    <span class="pg-pct-top">${toFarsiDigits(pct)}٪</span>
                    <span class="pg-pct-sub">(${toFarsiDigits(coinVal)})</span>
                  </button>
                `;
              }).join('')}
            </div>

            <div id="pg-preview-line" class="pg-preview-line">
              در صندوق: <strong>${toFarsiDigits(donated)} سکه</strong> (در صورت موفقیت: <strong>+${toFarsiDigits(Math.round(donated * cfg.multiplier) - donated)} سود</strong>) &nbsp;|&nbsp; در جیب: <strong>${toFarsiDigits(remaining)}</strong>
            </div>

            <button id="btn-pg-lock" type="button" class="btn btn-green" style="min-height: 58px; font-size: 1.12rem;">
              🔒 قفل کردن انتخاب
            </button>
          </section>
        `
        }

        <section class="card">
          <div class="card-title">
            <span>👥 وضعیت بازیکنان</span>
            <span id="pg-locked-count" style="font-size: 0.8rem; color: var(--text-muted);">
              ${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} نفر قفل کردن
            </span>
          </div>
          <div id="pg-player-list" class="sc-player-list">
            ${renderParticipantListHtml(participants, state.you, toFarsiDigits, escapeHtml)}
          </div>
        </section>

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-pg-force-reveal" class="btn btn-secondary btn-sm grow" style="min-height: 44px;">
              ⚡ بستن دور (ثبت ۰ برای غایبین)
            </button>
            <button id="btn-pg-back-lobby" class="btn btn-danger btn-sm" style="min-height: 44px;">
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

    const updateSelectionDom = (val) => {
      const clamped = Math.max(0, Math.min(maxCoins, Math.round(Number(val) || 0)));
      pg.selectedAmount = clamped;
      const rem = maxCoins - clamped;
      const pctNow = maxCoins > 0 ? Math.round((clamped / maxCoins) * 100) : 0;
      const profitIfWin = Math.round(clamped * cfg.multiplier) - clamped;

      const potEl = document.getElementById('pg-pot-num');
      const potPctEl = document.getElementById('pg-pot-pct');
      const pocketEl = document.getElementById('pg-pocket-num');
      const previewEl = document.getElementById('pg-preview-line');
      const sliderEl = document.getElementById('pg-amount-slider');

      if (potEl) potEl.textContent = toFarsiDigits(clamped);
      if (potPctEl) potPctEl.textContent = `${toFarsiDigits(pctNow)}٪ از موجودیت`;
      if (pocketEl) pocketEl.textContent = toFarsiDigits(rem);
      if (previewEl) {
        previewEl.innerHTML = `در صندوق: <strong>${toFarsiDigits(clamped)} سکه</strong> (در صورت موفقیت: <strong>+${toFarsiDigits(profitIfWin)} سود</strong>) &nbsp;|&nbsp; در جیب: <strong>${toFarsiDigits(rem)}</strong>`;
      }
      if (sliderEl && Number(sliderEl.value) !== clamped) {
        sliderEl.value = String(clamped);
      }
      document.querySelectorAll('[data-pg-pct-coins]').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.pgPctCoins) === clamped);
      });
    };

    const slider = document.getElementById('pg-amount-slider');
    if (slider) {
      slider.addEventListener('input', (e) => updateSelectionDom(e.target.value));
    }

    const minusBtn = document.getElementById('btn-pg-minus');
    if (minusBtn) {
      minusBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        updateSelectionDom(pg.selectedAmount - 1);
      });
    }

    const plusBtn = document.getElementById('btn-pg-plus');
    if (plusBtn) {
      plusBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        updateSelectionDom(pg.selectedAmount + 1);
      });
    }

    document.querySelectorAll('[data-pg-pct-coins]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        updateSelectionDom(btn.dataset.pgPctCoins);
      });
    });

    const lockBtn = document.getElementById('btn-pg-lock');
    if (lockBtn) {
      lockBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playPgSound(ctx, 'lock');
        lockBtn.disabled = true;
        ctx.sendWS({ type: 'pg_contribute', amount: pg.selectedAmount });
      });
    }

    const forceBtn = document.getElementById('btn-pg-force-reveal');
    if (forceBtn) {
      forceBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'pg_force_reveal' });
      });
    }

    const backLobbyBtn = document.getElementById('btn-pg-back-lobby');
    if (backLobbyBtn) {
      backLobbyBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }

    if (hasTimer) {
      startRoundTimerLoop(ctx);
    } else {
      stopTimerLoop();
    }
  }

  // --- Phase 2: Pot Reveal ---
  function renderPotReveal(container, ctx) {
    pg.renderedKey = null;
    pg.lastLateJoinHtml = null;
    pg.lastForceFinaleHtml = null;
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastPotResult;
    if (!res) return;

    const isHost = state.you === state.room.hostId;
    const revealKey = `r:${res.roundNumber}:${res.totalPot}:${res.outcome}`;
    const shouldAnimate = pg.animatedRevealKey !== revealKey;
    const needleTargetLeft = Math.max(3, Math.min(97, Number(res.potPercent) || 0));
    const my = res.viewerBreakdown;
    const leaderboard = g.leaderboard || [];
    const isLastRound = res.roundNumber >= res.totalRounds;
    const nextBtnLabel = !isLastRound
      ? '⬅️ دور بعدی'
      : g.willHaveGoldenBalls
      ? '🏆 ورود به دوئل طلایی!'
      : '🏆 دیدن نتیجه نهایی';

    const myDeltaCls =
      my && my.netDelta > 0 ? 'pos' : my && my.netDelta < 0 ? 'neg' : 'flat';

    let bannerClass = 'win';
    let bannerEmoji = res.isGoldenPotRound ? '🌟' : '🎯';
    let bannerTitle = `ناحیه طلایی! شرط هر نفر ${formatMultiplierFa(res.multiplier, toFarsiDigits)} شد!`;
    let bannerSub = `مجموع صندوق: <strong>${toFarsiDigits(res.totalPot)} سکه (${toFarsiDigits(res.potPercent)}٪)</strong> — دقیقاً بین ${toFarsiDigits(res.floorCoins)} و ${toFarsiDigits(res.ceilingCoins)} سکه! هر کی ریسک کرد سود گرفت 🎉`;

    if (res.outcome === 'under_floor') {
      bannerClass = 'stagnation';
      bannerEmoji = '📉';
      bannerTitle = 'رکود! صندوق به کف نرسید!';
      bannerSub = `فقط <strong>${toFarsiDigits(res.totalPot)} سکه (${toFarsiDigits(res.potPercent)}٪)</strong> جمع شد (کف: ${toFarsiDigits(res.floorCoins)}). سکه‌های صندوق سوخت و کسانی که <strong>۰</strong> گذاشتن <strong>۲۰٪ مالیات رکود</strong> پرداخت کردن!`;
    } else if (res.outcome === 'bubble_burst') {
      bannerClass = 'burn';
      bannerEmoji = '💥';
      bannerTitle = 'حباب ترکید! بازار بیش از حد داغ شد!';
      bannerSub = `<strong>${toFarsiDigits(res.totalPot)} سکه (${toFarsiDigits(res.potPercent)}٪)</strong> ریخته شد و از سقف ${toFarsiDigits(res.ceilingCoins)} سکه رد شد! شرط‌ها سوخت ولی محتاط‌هایی که ۰ گذاشتن در امان موندن!`;
    }

    container.innerHTML = `
      <main class="screen">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(ctx.renderConnectionPill())
            : ''
        }
        <div class="row" style="justify-content: space-between;">
          <span class="pill">📊 نتیجه دور ${toFarsiDigits(res.roundNumber)} از ${toFarsiDigits(res.totalRounds)}</span>
          ${isHost ? '<button id="btn-pg-reveal-lobby" class="btn btn-danger btn-sm">لابی</button>' : ''}
        </div>

        ${ctx.renderLateJoinOverlays()}

        <div class="pg-outcome-banner ${bannerClass}">
          <div class="pg-outcome-emoji">${bannerEmoji}</div>
          <div class="pg-outcome-title">${bannerTitle}</div>
          <div class="pg-outcome-sub">${bannerSub}</div>
        </div>

        <section class="card">
          <div class="card-title" style="margin-bottom: 6px;">
            <span>🫧 جایگاه صندوق روی نوار حبابی</span>
            <span style="font-weight: 900; color: ${res.potSucceeded ? '#6ee7b7' : '#fda4af'};">
              ${toFarsiDigits(res.totalPot)} از ${toFarsiDigits(res.totalRoomCoins)} سکه
            </span>
          </div>
          ${renderSweetSpotBarHtml(
            {
              floorPercentInt: res.floorPercentInt,
              ceilingPercentInt: res.ceilingPercentInt,
              floorCoins: res.floorCoins,
              ceilingCoins: res.ceilingCoins,
              multiplier: res.multiplier,
              showNeedle: true,
              animateNeedle: shouldAnimate,
              totalPot: res.totalPot,
              potPercent: res.potPercent,
              outcome: res.outcome,
            },
            toFarsiDigits
          )}
        </section>

        ${
          my
            ? `
          <section class="card pg-personal-card ${myDeltaCls}">
            <div class="card-title" style="margin-bottom: 10px;">
              <span>🧾 صورت‌حساب شخصی تو این دور</span>
              <span class="pg-delta-pill ${myDeltaCls}">
                تغییر خالص: ${formatSignedDeltaFa(my.netDelta, toFarsiDigits)}
              </span>
            </div>
            ${
              my.stagnationTax > 0
                ? `
              <div class="pg-ledger-flow">
                <div class="pg-ledger-item">
                  <span class="pg-formula-label">موجودی قبل</span>
                  <span class="pg-formula-val">${toFarsiDigits(my.startingBankroll)}</span>
                </div>
                <span class="pg-ledger-arrow">←</span>
                <div class="pg-ledger-item">
                  <span class="pg-formula-label">مالیات رکود (۰ سکه)</span>
                  <span class="pg-formula-val neg-soft">-${toFarsiDigits(my.stagnationTax)}</span>
                </div>
                <span class="pg-ledger-arrow">=</span>
                <div class="pg-ledger-item total">
                  <span class="pg-formula-label">موجودی جدید</span>
                  <span class="pg-formula-val">${toFarsiDigits(my.newBankroll)}</span>
                </div>
              </div>
              <div class="pg-tax-note">💸 به خاطر گذاشتن ۰ سکه در دور رکود، ۲۰٪ مالیات رکود کم شد!</div>
            `
                : `
              <div class="pg-ledger-flow">
                <div class="pg-ledger-item">
                  <span class="pg-formula-label">موجودی قبل</span>
                  <span class="pg-formula-val">${toFarsiDigits(my.startingBankroll)}</span>
                </div>
                <span class="pg-ledger-arrow">←</span>
                <div class="pg-ledger-item">
                  <span class="pg-formula-label">گذاشتی</span>
                  <span class="pg-formula-val neg-soft">-${toFarsiDigits(my.donated)}</span>
                </div>
                <span class="pg-ledger-arrow">+</span>
                <div class="pg-ledger-item">
                  <span class="pg-formula-label">دریافتی (${formatMultiplierFa(res.multiplier, toFarsiDigits)})</span>
                  <span class="pg-formula-val ${my.payout > 0 ? 'gold' : 'muted'}">+${toFarsiDigits(my.payout)}</span>
                </div>
                <span class="pg-ledger-arrow">=</span>
                <div class="pg-ledger-item total">
                  <span class="pg-formula-label">موجودی جدید</span>
                  <span class="pg-formula-val green">${toFarsiDigits(my.newBankroll)}</span>
                </div>
              </div>
              ${
                res.outcome === 'bubble_burst' && my.donated === 0
                  ? '<div class="pg-safe-note">🛡️ حباب ترکید ولی چون ۰ گذاشتی، کل سکه‌هات سالم موند!</div>'
                  : ''
              }
            `
            }
            ${
              my.autoDefaulted
                ? '<div class="pg-defaulted-note">⏱ وقت تموم شد و به‌صورت خودکار ۰ سکه ثبت شد.</div>'
                : ''
            }
          </section>
        `
            : ''
        }

        ${
          res.isAuditRound && Array.isArray(res.auditZeroDonors)
            ? `
          <section class="card pg-reveal-expose audit">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>🔍 گزارش دور حسابرسی (کسانی که ۰ گذاشتن)</span>
            </div>
            ${
              res.auditZeroDonors.length === 0
                ? '<div class="pg-expose-clean">👏 هیچ‌کس ۰ نگذاشت! همه دست به جیب شدن!</div>'
                : `<div class="pg-expose-chips">
                    ${res.auditZeroDonors
                      .map((u) => `<span class="pg-expose-chip red" dir="ltr">@${escapeHtml(u.username)} (۰ سکه)</span>`)
                      .join('')}
                  </div>`
            }
          </section>
        `
            : ''
        }

        ${
          res.revealMode === 'stingiest' && res.stingiest
            ? `
          <section class="card pg-reveal-expose stingiest">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>🕵️ افشای خسیس‌ترین این دور</span>
              <span class="pg-stingy-pill">${toFarsiDigits(res.stingiest.minDonated)} سکه</span>
            </div>
            <div class="pg-expose-chips">
              ${res.stingiest.players
                .map((u) => `<span class="pg-expose-chip amber" dir="ltr">@${escapeHtml(u.username)}</span>`)
                .join('')}
            </div>
          </section>
        `
            : ''
        }

        ${
          res.revealMode === 'full' && Array.isArray(res.fullBreakdown)
            ? `
          <section class="card">
            <div class="card-title">
              <span>🔎 گزارش شفاف کامل این دور</span>
            </div>
            <div class="sc-results-list">
              ${res.fullBreakdown
                .map((r) => {
                  const isMe = r.playerId === state.you;
                  const deltaCls = r.netDelta > 0 ? 'pos' : r.netDelta < 0 ? 'neg' : 'flat';
                  return `
                    <div class="pg-full-row ${r.donated === 0 ? 'zero' : r.donatedPct >= 70 ? 'generous' : ''}">
                      <div>
                        <div style="font-weight: 800; font-size: 0.94rem;">
                          <span dir="ltr">@${escapeHtml(r.username)}</span>${isMe ? ' (شما)' : ''}
                        </div>
                        <div class="lb-meta">
                          گذاشت: ${toFarsiDigits(r.donated)} از ${toFarsiDigits(r.startingBankroll)} (${toFarsiDigits(r.donatedPct)}٪)${r.stagnationTax > 0 ? ` • مالیات رکود: -${toFarsiDigits(r.stagnationTax)}` : ''} • موجودی جدید: ${toFarsiDigits(r.newBankroll)}
                        </div>
                      </div>
                      <div class="pg-full-delta ${deltaCls}">${formatSignedDeltaFa(r.netDelta, toFarsiDigits)}</div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>
        `
            : ''
        }

        <section class="card">
          <div class="card-title">
            <span>🏅 جدول سکه‌ها</span>
            ${
              g.willHaveGoldenBalls
                ? '<span style="font-size: 0.76rem; color: #fde047;">۲ نفر اول ← دوئل طلایی!</span>'
                : ''
            }
          </div>
          ${leaderboard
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
              const isTop2 = g.willHaveGoldenBalls && p.roundsPlayed >= 1 && idx < 2;
              return `
                <div class="rank-row ${idx === 0 ? 'first' : ''} ${isTop2 ? 'pg-top2-row' : ''}">
                  <div>
                    <div>
                      ${medal} <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}
                    </div>
                    <div class="lb-meta">
                      ${
                        p.roundsPlayed === 0
                          ? '⏳ ورود از دور بعدی'
                          : isTop2
                          ? '⭐ در منطقه دوئل طلایی'
                          : ''
                      }
                    </div>
                  </div>
                  <span class="pg-coin-score">${toFarsiDigits(p.bankroll)} 🪙</span>
                </div>
              `;
            })
            .join('')}
        </section>

        ${
          isHost
            ? `
          <button id="btn-pg-next" class="btn ${isLastRound && g.willHaveGoldenBalls ? 'btn-accent' : 'btn-green'}" style="min-height: 58px; font-size: 1.12rem;">
            ${nextBtnLabel}
          </button>
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای ${isLastRound && g.willHaveGoldenBalls ? 'شروع دوئل طلایی' : isLastRound ? 'اعلام نتیجه نهایی' : 'شروع دور بعدی'}...
          </div>
        `
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    if (shouldAnimate) {
      pg.animatedRevealKey = revealKey;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const needle = document.getElementById('pg-pot-needle');
          if (needle) needle.style.left = `${needleTargetLeft}%`;
          const bubble = document.getElementById('pg-needle-bubble');
          if (bubble) bubble.style.left = `clamp(64px, ${needleTargetLeft}%, calc(100% - 64px))`;
        });
      });
    }

    const nextBtn = document.getElementById('btn-pg-next');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'pg_next' });
      });
    }

    const backLobbyBtn = document.getElementById('btn-pg-reveal-lobby');
    if (backLobbyBtn) {
      backLobbyBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 3: Golden Balls Finale ---
  function renderFinaleNegotiate(container, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const f = g.finale;
    if (!f) return;

    const isHost = state.you === state.room.hostId;
    const [f1, f2] = f.finalists;
    const counts = f.spectatorBetCounts || { both_split: 0, one_steals: 0, both_steal: 0 };

    const finalistStatusText = (fn) =>
      fn.locked ? '🔒 قفل شد' : !fn.connected ? '🔴 آفلاین' : '🗣️ در حال مذاکره';

    const roomCode = (state.room && state.room.code) || '';
    const viewerChoiceLocked = Boolean(f.viewerFinaleChoice);
    const renderedKey = `${roomCode}:finale_negotiate:${Boolean(f.viewerIsFinalist)}:${viewerChoiceLocked}:${isHost}`;
    const canPatchInPlace = Boolean(
      pg.renderedKey === renderedKey &&
        container.querySelector('.pg-finale-root') &&
        (!f.viewerIsFinalist || viewerChoiceLocked || container.querySelector('#btn-pg-split'))
    );

    if (canPatchInPlace) {
      patchConnSlot(container, ctx);
      patchLateJoinSlot(container, ctx);

      [f1, f2].forEach((fn, idx) => {
        const cardEl = container.querySelector(`#pg-finalist-card-${idx}`);
        if (cardEl) {
          cardEl.classList.toggle('locked', Boolean(fn.locked));
          cardEl.classList.toggle('offline', !fn.locked && !fn.connected);
        }
        const statusEl = container.querySelector(`#pg-finalist-status-${idx}`);
        if (statusEl) statusEl.textContent = finalistStatusText(fn);
      });

      const forceSlot = container.querySelector('#pg-force-finale-slot');
      if (forceSlot) {
        const forceHtml = renderForceFinaleHtml(isHost, Boolean(f.hasOfflineUnlockedFinalist));
        if (pg.lastForceFinaleHtml !== forceHtml) {
          pg.lastForceFinaleHtml = forceHtml;
          forceSlot.innerHTML = forceHtml;
          bindForceFinaleHandler(container, ctx);
        }
      }

      const betSummaryEl = container.querySelector('#pg-spectator-bets-summary');
      if (betSummaryEl) {
        betSummaryEl.textContent = `${toFarsiDigits(f.spectatorBetTotal)} رای`;
      }

      container.querySelectorAll('[data-pg-bet]').forEach((btn) => {
        const key = btn.dataset.pgBet;
        btn.classList.toggle('active', f.viewerSpectatorBet === key);
        const countEl = btn.querySelector('.pg-bet-count');
        if (countEl) {
          countEl.textContent = `${toFarsiDigits(counts[key] || 0)} نفر`;
        }
      });

      const confirmedSlot = container.querySelector('#pg-bet-confirmed-slot');
      if (confirmedSlot) {
        confirmedSlot.innerHTML = f.viewerSpectatorBet
          ? `<div class="pg-bet-confirmed">✅ پیش‌بینیت ثبت شد: ${betLabelFa(f.viewerSpectatorBet)}</div>`
          : '';
      }
      return;
    }

    const lateJoinHtml = ctx.renderLateJoinOverlays();
    const forceFinaleHtml = renderForceFinaleHtml(isHost, Boolean(f.hasOfflineUnlockedFinalist));
    pg.renderedKey = renderedKey;
    pg.lastLateJoinHtml = lateJoinHtml;
    pg.lastForceFinaleHtml = forceFinaleHtml;

    container.innerHTML = `
      <main class="screen pg-finale-root">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(`<span id="pg-conn-slot">${ctx.renderConnectionPill()}</span>`)
            : ''
        }
        <div class="row" style="justify-content: space-between;">
          <span class="pill" style="border-color: rgba(251, 191, 36, 0.5); color: #fde047;">🏆 دوئل طلایی</span>
          ${isHost ? '<button id="btn-pg-fin-lobby" class="btn btn-danger btn-sm">لابی</button>' : ''}
        </div>

        <div id="pg-late-join-slot">${lateJoinHtml}</div>

        <section class="spotlight pg-finale-stage">
          <div class="hero-badge" style="background: rgba(245, 158, 11, 0.24); border-color: rgba(251, 191, 36, 0.55); color: #fef08a;">
            ✨ دوئل نهایی — مذاکره کنید و انتخاب کنید!
          </div>

          <div class="pg-vs-row">
            <div id="pg-finalist-card-0" class="pg-finalist-card ${f1.locked ? 'locked' : ''} ${!f1.locked && !f1.connected ? 'offline' : ''}">
              <div class="pg-finalist-name" dir="ltr">@${escapeHtml(f1.username)}</div>
              <div class="pg-finalist-coins">${toFarsiDigits(f1.preFinaleBankroll)} 🪙</div>
              <div id="pg-finalist-status-0" class="pg-finalist-status">${finalistStatusText(f1)}</div>
            </div>

            <div class="pg-vs-badge">⚔️</div>

            <div id="pg-finalist-card-1" class="pg-finalist-card ${f2.locked ? 'locked' : ''} ${!f2.locked && !f2.connected ? 'offline' : ''}">
              <div class="pg-finalist-name" dir="ltr">@${escapeHtml(f2.username)}</div>
              <div class="pg-finalist-coins">${toFarsiDigits(f2.preFinaleBankroll)} 🪙</div>
              <div id="pg-finalist-status-1" class="pg-finalist-status">${finalistStatusText(f2)}</div>
            </div>
          </div>

          <div class="pg-grand-prize-box">
            <div class="pg-grand-label">💰 جایزه کل فینال</div>
            <div class="pg-grand-value">${toFarsiDigits(f.grandPrize)} سکه</div>
          </div>

          <div class="pg-finale-rules-mini">
            <span>🤝 هر دو تقسیم: نفری ${toFarsiDigits(Math.round(f.grandPrize / 2))} سکه</span>
            <span>🗡️ یکی دزدی: کل ${toFarsiDigits(f.grandPrize)} سکه برای دزد!</span>
            <span>💥 هر دو دزدی: هر دو ۰ سکه!</span>
          </div>
        </section>

        <div id="pg-force-finale-slot">${forceFinaleHtml}</div>

        ${
          f.viewerIsFinalist
            ? f.viewerFinaleChoice
              ? `
            <section class="card pg-locked-card">
              <div class="pg-locked-badge">✅ تصمیمت قفل شد! منتظر حریف...</div>
              <div class="pg-locked-private">
                انتخاب مخفی تو: <strong>${f.viewerFinaleChoice === 'split' ? '🤝 تقسیم (با هم)' : '🗡️ دزدی (همه برای من)'}</strong>
              </div>
              <div class="pg-locked-hint">
                به محض اینکه هر دو نفر قفل کنن نتیجه بلافاصله رو می‌شه!
              </div>
            </section>
          `
              : `
            <section class="card pg-choice-card">
              <div style="text-align: center; font-weight: 800; font-size: 1rem; margin-bottom: 12px; color: #fef08a;">
                🎯 نوبت تصمیم سرنوشت‌ساز توئه! با هم حرف بزنین و گوی خودت رو انتخاب کن:
              </div>
              <div class="pg-choice-grid">
                <button id="btn-pg-split" type="button" class="pg-choice-btn split">
                  <span class="pg-choice-emoji">🤝</span>
                  <span class="pg-choice-title">تقسیم</span>
                  <span class="pg-choice-en">نصف جایزه</span>
                </button>
                <button id="btn-pg-steal" type="button" class="pg-choice-btn steal">
                  <span class="pg-choice-emoji">🗡️</span>
                  <span class="pg-choice-title">دزدی</span>
                  <span class="pg-choice-en">کل جایزه</span>
                </button>
              </div>
            </section>
          `
            : `
          <section class="card pg-bet-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>🎲 پیش‌بینی تماشاگرها</span>
              <span id="pg-spectator-bets-summary" class="hub-pill-live">${toFarsiDigits(f.spectatorBetTotal)} رای</span>
            </div>
            <p style="margin: 0 0 12px; font-size: 0.86rem; color: #cbd5e1;">
              حدس بزن آخر این مذاکره چی می‌شه!
            </p>
            <div class="pg-bet-list">
              <button type="button" class="pg-bet-btn ${f.viewerSpectatorBet === 'both_split' ? 'active' : ''}" data-pg-bet="both_split">
                <span>🤝 هر دو تقسیم می‌کنن</span>
                <span class="pg-bet-count">${toFarsiDigits(counts.both_split)} نفر</span>
              </button>
              <button type="button" class="pg-bet-btn ${f.viewerSpectatorBet === 'one_steals' ? 'active' : ''}" data-pg-bet="one_steals">
                <span>🗡️ یکی خیانت می‌کنه و می‌دزده!</span>
                <span class="pg-bet-count">${toFarsiDigits(counts.one_steals)} نفر</span>
              </button>
              <button type="button" class="pg-bet-btn ${f.viewerSpectatorBet === 'both_steal' ? 'active' : ''}" data-pg-bet="both_steal">
                <span>💥 هر دو دزدی می‌کنن و می‌سوزن!</span>
                <span class="pg-bet-count">${toFarsiDigits(counts.both_steal)} نفر</span>
              </button>
            </div>
            <div id="pg-bet-confirmed-slot">
              ${
                f.viewerSpectatorBet
                  ? `<div class="pg-bet-confirmed">✅ پیش‌بینیت ثبت شد: ${betLabelFa(f.viewerSpectatorBet)}</div>`
                  : ''
              }
            </div>
          </section>
        `
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();
    bindForceFinaleHandler(container, ctx);

    const splitBtn = document.getElementById('btn-pg-split');
    const stealBtn = document.getElementById('btn-pg-steal');
    if (splitBtn) {
      splitBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playPgSound(ctx, 'lock');
        splitBtn.disabled = true;
        if (stealBtn) stealBtn.disabled = true;
        ctx.sendWS({ type: 'pg_finale_choice', choice: 'split' });
      });
    }
    if (stealBtn) {
      stealBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        playPgSound(ctx, 'lock');
        stealBtn.disabled = true;
        if (splitBtn) splitBtn.disabled = true;
        ctx.sendWS({ type: 'pg_finale_choice', choice: 'steal' });
      });
    }

    document.querySelectorAll('[data-pg-bet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        playPgSound(ctx, 'bet');
        ctx.sendWS({ type: 'pg_spectator_bet', bet: btn.dataset.pgBet });
      });
    });

    const backLobbyBtn = document.getElementById('btn-pg-fin-lobby');
    if (backLobbyBtn) {
      backLobbyBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
  }

  // --- Phase 4: Game Over ---
  function renderGameOver(container, ctx) {
    pg.renderedKey = null;
    pg.lastLateJoinHtml = null;
    pg.lastForceFinaleHtml = null;
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const fr = g.finaleResult;
    const standings = g.finalStandings || [];
    const awards = g.awards || {};

    let heroEmoji = '🏆';
    let heroTitle = 'پایان بازی صندوق حبابی!';
    let heroSub = '';
    let heroClass = 'pg-gameover-win';

    if (fr) {
      if (fr.outcome === 'both_split') {
        heroEmoji = '🤝';
        heroTitle = 'شرافتمندانه! هر دو تقسیم کردن!';
        heroSub = `جایزه ${toFarsiDigits(fr.grandPrize)} سکه نصف شد — نفری ${toFarsiDigits(Math.round(fr.grandPrize / 2))} سکه!`;
        heroClass = 'pg-gameover-split';
      } else if (fr.outcome === 'one_steals') {
        heroEmoji = '🗡️';
        heroTitle = `خیانت بزرگ! <span dir="ltr">@${escapeHtml(fr.stealerUsername)}</span> همه سکه‌ها رو برد!`;
        heroSub = `کل ${toFarsiDigits(fr.grandPrize)} سکه رفت تو جیب <span dir="ltr">@${escapeHtml(fr.stealerUsername)}</span> و <span dir="ltr">@${escapeHtml(fr.splitterUsername)}</span> با ۰ سکه موند!`;
        heroClass = 'pg-gameover-steal';
      } else {
        heroEmoji = '💥';
        heroTitle = 'حرص هر دو رو سوزوند! هر دو دزدی کردن و هیچی نبردن!';
        heroSub = `کل ${toFarsiDigits(fr.grandPrize)} سکه دود شد و رفت هوا — هر دو با ۰ سکه!`;
        heroClass = 'pg-gameover-burn';
      }
    } else if (standings.length > 0) {
      const top = standings[0];
      heroEmoji = '🏆';
      heroTitle =
        standings.length >= 2
          ? `<span dir="ltr">@${escapeHtml(top.username)}</span> قهرمان صندوق حبابی شد!`
          : `پایان بازی تمرینی <span dir="ltr">@${escapeHtml(top.username)}</span>!`;
      heroSub = `با ${toFarsiDigits(top.bankroll)} سکه در ${toFarsiDigits(g.roundNumber)} دور`;
    }

    container.innerHTML = `
      <main class="screen">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(ctx.renderConnectionPill())
            : `<div class="row" style="justify-content: flex-end;">${ctx.renderConnectionPill()}</div>`
        }

        <div class="spotlight ${heroClass}">
          <div style="font-size: 3rem; line-height: 1.1;">${heroEmoji}</div>
          <h2 style="font-size: 1.45rem; line-height: 1.45;">${heroTitle}</h2>
          <p style="margin: 8px 0 0; font-size: 0.96rem; font-weight: 700; color: #fef3c7; line-height: 1.55;">
            ${heroSub}
          </p>
        </div>

        ${
          fr
            ? `
          <section class="card">
            <div class="card-title">
              <span>🔮 نتیجه گوی‌های فینال</span>
              <span style="font-size: 0.8rem; color: #fde047;">جایزه کل: ${toFarsiDigits(fr.grandPrize)} 🪙</span>
            </div>
            <div class="pg-revealed-balls">
              ${fr.finalists
                .map((fn) => {
                  const isSteal = fn.choice === 'steal';
                  return `
                    <div class="pg-ball-card ${isSteal ? 'steal' : 'split'} ${fn.won ? 'winner' : ''}">
                      <div class="pg-ball-emoji">${isSteal ? '🗡️' : '🤝'}</div>
                      <div class="pg-ball-name" dir="ltr">@${escapeHtml(fn.username)}</div>
                      <div class="pg-ball-choice">${isSteal ? 'دزدی (کل جایزه)' : 'تقسیم (نصف جایزه)'}</div>
                      <div class="pg-ball-final">${toFarsiDigits(fn.finalBankroll)} 🪙</div>
                    </div>
                  `;
                })
                .join('')}
            </div>

            ${
              Array.isArray(fr.spectatorBetResults) && fr.spectatorBetResults.length > 0
                ? `
              <div class="divider" style="margin: 14px 0 10px;">پیش‌بینی تماشاگرها</div>
              ${
                fr.correctSpectators && fr.correctSpectators.length > 0
                  ? `
                <div class="pg-bet-winners">
                  <div style="font-weight: 800; color: #6ee7b7; margin-bottom: 6px;">🎯 پیش‌بینی درست!</div>
                  <div class="pg-expose-chips">
                    ${fr.correctSpectators
                      .map((b) => `<span class="pg-expose-chip green" dir="ltr">@${escapeHtml(b.username)}</span>`)
                      .join('')}
                  </div>
                </div>
              `
                  : `<div style="text-align:center; font-size: 0.86rem; color: var(--text-muted); font-weight: 700;">
                      هیچ‌کدوم از تماشاگرها نتیجه فینال رو درست حدس نزدن 😅
                    </div>`
              }
            `
                : ''
            }
          </section>
        `
            : ''
        }

        ${
          awards.mostGenerous || awards.mostCautious
            ? `
          <section class="card pg-awards-card">
            <div class="card-title" style="margin-bottom: 10px;">
              <span>🏅 جوایز ویژه بازی</span>
            </div>
            <div class="pg-awards-list">
              ${
                awards.mostGenerous
                  ? `
                <div class="pg-award-row generous">
                  <div>
                    <div class="pg-award-title">👼 دست‌ودلبازترین بازیکن</div>
                    <div class="pg-award-name" dir="ltr">@${escapeHtml(awards.mostGenerous.username)}</div>
                  </div>
                  <span class="pg-award-val">${toFarsiDigits(awards.mostGenerous.totalDonated)} سکه در صندوق</span>
                </div>
              `
                  : ''
              }
              ${
                awards.mostCautious
                  ? `
                <div class="pg-award-row cautious">
                  <div>
                    <div class="pg-award-title">🦊 محتاط‌ترین بازیکن</div>
                    <div class="pg-award-name" dir="ltr">@${escapeHtml(awards.mostCautious.username)}</div>
                  </div>
                  <span class="pg-award-val">${toFarsiDigits(awards.mostCautious.totalDonated)} سکه در صندوق</span>
                </div>
              `
                  : ''
              }
            </div>
          </section>
        `
            : ''
        }

        <section class="card">
          <div class="card-title">
            <span>📊 جدول نهایی سکه‌ها</span>
            <span style="font-size: 0.78rem; color: var(--text-muted);">${toFarsiDigits(g.roundNumber)} دور</span>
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
                      مجموع سرمایه‌گذاری در صندوق: ${toFarsiDigits(p.totalDonated)} سکه${p.finaleChoice ? ` • فینال: ${p.finaleChoice === 'steal' ? '🗡️ دزدی' : '🤝 تقسیم'}` : ''}
                    </div>
                  </div>
                  <span class="pg-coin-score">${toFarsiDigits(p.bankroll)} 🪙</span>
                </div>
              `;
            })
            .join('')}
        </section>

        ${
          isHost
            ? '<button id="btn-pg-play-again" class="btn btn-green">🔄 برگشت به لابی</button>'
            : `<div class="card" style="text-align: center; color: #cbd5e1; font-weight: 700;">
                ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای برگشت به لابی...
              </div>`
        }
        <button id="btn-pg-home" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    const againBtn = document.getElementById('btn-pg-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
    document.getElementById('btn-pg-home').addEventListener('click', () => ctx.leaveToHome());
  }

  function render(container, ctx) {
    const g = ctx.state.game;
    if (!g) return;
    if (g.phase === 'pot_contribute') return renderPotContribute(container, ctx);
    if (g.phase === 'pot_reveal') return renderPotReveal(container, ctx);
    if (g.phase === 'finale_negotiate') return renderFinaleNegotiate(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.PublicGoodsUI = {
    render,
    onStateUpdate,
    cleanup,
  };
})();
