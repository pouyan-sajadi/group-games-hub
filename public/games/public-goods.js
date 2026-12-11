(() => {
  const pg = {
    activeRoundKey: null,
    selectedAmount: 5,
    timerInterval: null,
    lastKnownPhase: null,
    lastUrgentSecond: null,
    animatedRevealKey: null,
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
    pg.selectedAmount = 5;
    pg.lastKnownPhase = null;
    pg.lastUrgentSecond = null;
    pg.animatedRevealKey = null;
  }

  function formatMultiplierFa(mult, toFarsiDigits) {
    if (Number(mult) === 2.5) return '۲٫۵×';
    return `${toFarsiDigits(mult)}×`;
  }

  function betLabelFa(bet) {
    if (bet === 'both_split') return '🤝 هر دو تقسیم';
    if (bet === 'one_steals') return '🗡️ یک خیانت';
    if (bet === 'both_steal') return '💥 هر دو دزدی';
    return '';
  }

  function onStateUpdate(prevPhase, nextState, ctx) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'public-goods') {
      cleanup();
      return;
    }

    if (g.phase === 'pot_contribute') {
      const roundKey = `${g.roundNumber}:${g.roundStartedAt || 0}`;
      if (pg.activeRoundKey !== roundKey) {
        pg.activeRoundKey = roundKey;
        pg.selectedAmount = 5;
        pg.lastUrgentSecond = null;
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
      threshold: 5 * Math.max(1, g.totalParticipants),
      multiplier: 2,
      isAuditRound: false,
      isGoldenPotRound: false,
    };

    const hasTimer = g.roundDuration > 0 && Boolean(g.roundEndsAt);
    const nowServer = Date.now() + (state.serverOffsetMs || 0);
    const remSec = hasTimer ? Math.max(0, Math.ceil((g.roundEndsAt - nowServer) / 1000)) : null;

    const donated = Math.max(0, Math.min(10, Number(pg.selectedAmount) || 0));
    const kept = 10 - donated;
    const participants = g.participantStatus || [];

    container.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: space-between;">
          <span class="pill">💰 دور ${toFarsiDigits(g.roundNumber)} از ${toFarsiDigits(g.totalRounds)}</span>
          <div class="row" style="gap: 8px;">
            ${
              hasTimer
                ? `<span id="pg-live-timer" class="pill pg-timer-pill ${remSec <= 10 ? 'urgent' : ''}">⏱ ${toFarsiDigits(remSec)} ثانیه</span>`
                : '<span class="pill pg-unlimited-pill">∞ بدون محدودیت</span>'
            }
            ${ctx.renderConnectionPill()}
          </div>
        </div>

        ${ctx.renderLateJoinOverlays()}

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
            🌟 <strong>صندوق طلایی ۲٫۵×!</strong> آخرین صندوق بازی با حد نصاب بالاتر و سود ۲٫۵ برابری!
          </div>
        `
            : ''
        }

        <section class="card pg-goal-card">
          <div class="pg-goal-grid">
            <div class="pg-goal-tile">
              <div class="pg-goal-label">🎯 حد نصاب صندوق</div>
              <div class="pg-goal-val gold">${toFarsiDigits(cfg.threshold)} سکه</div>
            </div>
            <div class="pg-goal-tile">
              <div class="pg-goal-label">✨ ضریب صندوق</div>
              <div class="pg-goal-val purple">${formatMultiplierFa(cfg.multiplier, toFarsiDigits)}</div>
            </div>
            <div class="pg-goal-tile">
              <div class="pg-goal-label">🏦 موجودی فعلی تو</div>
              <div class="pg-goal-val green">${toFarsiDigits(g.viewerBankroll)} سکه</div>
            </div>
          </div>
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
            <div style="font-size: 1.5rem; margin-bottom: 6px;">🍿</div>
            <div style="font-weight: 800; color: #fde68a;">شما تماشاگر این دور هستید</div>
            <div style="font-size: 0.86rem; color: #cbd5e1; margin-top: 6px;">
              بازیکنان دارن مخفیانه سکه‌هاشون رو بین صندوق و جیبشون تقسیم می‌کنن (${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} قفل شد)
            </div>
          </section>
        `
            : g.viewerLocked
            ? `
          <section class="card pg-locked-card">
            <div class="pg-locked-badge">✅ انتخابت قفل شد! منتظر بقیه (${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)})</div>
            <div class="pg-locked-private">
              انتخاب مخفی تو: <strong>${toFarsiDigits(g.viewerContribution)} سکه در صندوق</strong> &nbsp;|&nbsp;
              <strong>${toFarsiDigits(10 - g.viewerContribution)} سکه در جیب</strong>
            </div>
            <div class="pg-locked-hint">
              تا وقتی همه قفل نکنن هیچ‌کس نمی‌فهمه چقدر گذاشتی 🤫
            </div>
          </section>
        `
            : `
          <section class="card pg-allocator-card">
            <div class="card-title" style="margin-bottom: 10px;">
              <span>🪙 ۱۰ سکه جدید این دور رو تقسیم کن</span>
              <span class="hub-pill-live">${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} قفل</span>
            </div>

            <div class="pg-split-preview">
              <div class="pg-split-box pot">
                <div class="pg-split-label">💰 در صندوق مشترک</div>
                <div id="pg-pot-num" class="pg-split-num">${toFarsiDigits(donated)}</div>
                <div class="pg-split-unit">سکه</div>
              </div>
              <div class="pg-split-box pocket">
                <div class="pg-split-label">👛 در جیب خودت</div>
                <div id="pg-pocket-num" class="pg-split-num">${toFarsiDigits(kept)}</div>
                <div class="pg-split-unit">سکه (تضمینی)</div>
              </div>
            </div>

            <div class="pg-slider-wrap">
              <input
                id="pg-amount-slider"
                class="pg-slider"
                type="range"
                min="0"
                max="10"
                step="1"
                value="${donated}"
                aria-label="تعداد سکه برای صندوق مشترک"
              />
              <div class="pg-slider-labels">
                <span>۰ (همه تو جیب)</span>
                <span>۵ (متعادل)</span>
                <span>۱۰ (همه تو صندوق)</span>
              </div>
            </div>

            <div class="pg-coin-pills" role="group" aria-label="انتخاب سریع تعداد سکه">
              ${Array.from({ length: 11 }, (_, n) => {
                return `
                  <button
                    type="button"
                    class="pg-coin-pill ${n === donated ? 'active' : ''}"
                    data-pg-coin="${n}"
                  >
                    ${toFarsiDigits(n)}
                  </button>
                `;
              }).join('')}
            </div>

            <div id="pg-preview-line" class="pg-preview-line">
              در صندوق: <strong>${toFarsiDigits(donated)} سکه</strong> &nbsp;|&nbsp; در جیب خودت: <strong>${toFarsiDigits(kept)} سکه</strong>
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
            <span style="font-size: 0.8rem; color: var(--text-muted);">
              ${toFarsiDigits(g.lockedCount)} از ${toFarsiDigits(g.totalParticipants)} نفر قفل کردن
            </span>
          </div>
          <div class="sc-player-list">
            ${participants
              .map((p) => {
                const isMe = p.id === state.you;
                return `
                  <div class="sc-player-row ${p.locked ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
                    <div class="player-name">
                      <span class="dot ${p.connected ? '' : 'off'}"></span>
                      <span>
                        <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.isHost ? ' 👑' : ''}
                      </span>
                    </div>
                    <span class="sc-ready-pill ${p.locked ? 'yes' : 'no'}">
                      ${p.locked ? '🔒 قفل شد' : '🤔 در حال انتخاب'}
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

    ctx.bindLateJoinHandlers();

    const updateSelectionDom = (val) => {
      const clamped = Math.max(0, Math.min(10, Math.round(Number(val) || 0)));
      pg.selectedAmount = clamped;
      const k = 10 - clamped;
      const potEl = document.getElementById('pg-pot-num');
      const pocketEl = document.getElementById('pg-pocket-num');
      const previewEl = document.getElementById('pg-preview-line');
      const sliderEl = document.getElementById('pg-amount-slider');
      if (potEl) potEl.textContent = toFarsiDigits(clamped);
      if (pocketEl) pocketEl.textContent = toFarsiDigits(k);
      if (previewEl) {
        previewEl.innerHTML = `در صندوق: <strong>${toFarsiDigits(clamped)} سکه</strong> &nbsp;|&nbsp; در جیب خودت: <strong>${toFarsiDigits(k)} سکه</strong>`;
      }
      if (sliderEl && Number(sliderEl.value) !== clamped) {
        sliderEl.value = String(clamped);
      }
      document.querySelectorAll('[data-pg-coin]').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.pgCoin) === clamped);
      });
    };

    const slider = document.getElementById('pg-amount-slider');
    if (slider) {
      slider.addEventListener('input', (e) => updateSelectionDom(e.target.value));
    }

    document.querySelectorAll('[data-pg-coin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.ensureAudio();
        updateSelectionDom(btn.dataset.pgCoin);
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
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastPotResult;
    if (!res) return;

    const isHost = state.you === state.room.hostId;
    const pct = res.threshold > 0 ? Math.min(100, Math.round((res.totalPot / res.threshold) * 100)) : 100;
    const revealKey = `r:${res.roundNumber}:${res.totalPot}`;
    const shouldAnimate = pg.animatedRevealKey !== revealKey;
    const my = res.viewerBreakdown;
    const leaderboard = g.leaderboard || [];
    const isLastRound = res.roundNumber >= res.totalRounds;
    const nextBtnLabel = !isLastRound
      ? '⬅️ دور بعدی'
      : g.willHaveGoldenBalls
      ? '🏆 ورود به فینال گلدن بالز!'
      : '🏆 دیدن نتیجه نهایی';

    container.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: space-between;">
          <span class="pill">📊 نتیجه دور ${toFarsiDigits(res.roundNumber)} از ${toFarsiDigits(res.totalRounds)}</span>
          <div class="row" style="gap: 8px;">
            ${ctx.renderConnectionPill()}
            ${isHost ? '<button id="btn-pg-reveal-lobby" class="btn btn-danger btn-sm">لابی</button>' : ''}
          </div>
        </div>

        ${ctx.renderLateJoinOverlays()}

        <div class="pg-outcome-banner ${res.potSucceeded ? 'win' : 'burn'}">
          ${
            res.potSucceeded
              ? `
            <div class="pg-outcome-emoji">${res.isGoldenPotRound ? '🌟' : '💰'}</div>
            <div class="pg-outcome-title">صندوق پُر شد و ${formatMultiplierFa(res.multiplier, toFarsiDigits)} شد!</div>
            <div class="pg-outcome-sub">
              مجموع صندوق: ${toFarsiDigits(res.totalPot)} سکه ← بعد از ضریب: <strong>${toFarsiDigits(res.multipliedPot)} سکه</strong>
              <br />
              سهم هر بازیکن: <strong>+${toFarsiDigits(res.sharePerPlayer)} سکه</strong> 🎉
            </div>
          `
              : `
            <div class="pg-outcome-emoji">💥</div>
            <div class="pg-outcome-title">صندوق سوخت!</div>
            <div class="pg-outcome-sub">
              فقط ${toFarsiDigits(res.totalPot)} از ${toFarsiDigits(res.threshold)} سکه جمع شد — کل صندوق دود شد و سهم هر نفر <strong>۰ سکه</strong> شد!
            </div>
          `
          }
        </div>

        <section class="card">
          <div class="card-title" style="margin-bottom: 8px;">
            <span>🏦 پیشرفت صندوق مشترک</span>
            <span style="font-weight: 900; color: ${res.potSucceeded ? '#fde047' : '#fda4af'};">
              ${toFarsiDigits(res.totalPot)} / ${toFarsiDigits(res.threshold)} سکه
            </span>
          </div>
          <div class="pg-progress-track">
            <div
              id="pg-pot-bar"
              class="pg-progress-fill ${res.potSucceeded ? 'win' : 'burn'}"
              style="width: ${shouldAnimate ? 0 : pct}%;"
            ></div>
          </div>
          <div class="pg-progress-meta">
            <span>حد نصاب: ${toFarsiDigits(res.threshold)} سکه (${toFarsiDigits(res.participantCount)} نفر)</span>
            <span>ضریب: ${formatMultiplierFa(res.multiplier, toFarsiDigits)}</span>
          </div>
        </section>

        ${
          my
            ? `
          <section class="card pg-personal-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>🧾 صورت‌حساب شخصی تو این دور</span>
              <span class="pg-gain-pill">+${toFarsiDigits(my.roundGain)} سکه</span>
            </div>
            <div class="pg-personal-formula">
              <div class="pg-formula-part">
                <span class="pg-formula-label">نگه داشتی</span>
                <span class="pg-formula-val">${toFarsiDigits(my.kept)}</span>
              </div>
              <span class="pg-formula-op">+</span>
              <div class="pg-formula-part">
                <span class="pg-formula-label">سهم صندوق</span>
                <span class="pg-formula-val ${res.potSucceeded ? 'gold' : 'muted'}">${toFarsiDigits(my.sharePerPlayer)}</span>
              </div>
              <span class="pg-formula-op">=</span>
              <div class="pg-formula-part total">
                <span class="pg-formula-label">مجموع این دور</span>
                <span class="pg-formula-val green">+${toFarsiDigits(my.roundGain)}</span>
              </div>
            </div>
            ${
              my.autoDefaulted
                ? '<div class="pg-defaulted-note">⏱ وقت تموم شد و به‌صورت خودکار ۰ سکه در صندوق گذاشته شد.</div>'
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
                  return `
                    <div class="pg-full-row ${r.donated === 0 ? 'zero' : r.donated >= 8 ? 'generous' : ''}">
                      <div>
                        <div style="font-weight: 800; font-size: 0.94rem;">
                          <span dir="ltr">@${escapeHtml(r.username)}</span>${isMe ? ' (شما)' : ''}
                        </div>
                        <div class="lb-meta">
                          صندوق: ${toFarsiDigits(r.donated)} • جیب: ${toFarsiDigits(r.kept)}
                        </div>
                      </div>
                      <div class="pg-full-gain">+${toFarsiDigits(r.roundGain)} سکه</div>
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
          <div class="card-title" style="margin-bottom: 10px;">
            <span>📊 توزیع ناشناس انتخاب‌ها</span>
          </div>
          <div class="pg-dist-grid">
            <div class="pg-dist-tile zero">
              <div class="pg-dist-range">۰ سکه</div>
              <div class="pg-dist-count">${toFarsiDigits(res.distribution.zero)} نفر</div>
            </div>
            <div class="pg-dist-tile low">
              <div class="pg-dist-range">۱ تا ۴</div>
              <div class="pg-dist-count">${toFarsiDigits(res.distribution.low)} نفر</div>
            </div>
            <div class="pg-dist-tile mid">
              <div class="pg-dist-range">۵ تا ۷</div>
              <div class="pg-dist-count">${toFarsiDigits(res.distribution.mid)} نفر</div>
            </div>
            <div class="pg-dist-tile high">
              <div class="pg-dist-range">۸ تا ۱۰</div>
              <div class="pg-dist-count">${toFarsiDigits(res.distribution.high)} نفر</div>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-title">
            <span>🏅 جدول سکه‌ها</span>
            ${
              g.willHaveGoldenBalls
                ? '<span style="font-size: 0.76rem; color: #fde047;">۲ نفر اول ← فینال گلدن بالز!</span>'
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
              const isTop2 = g.willHaveGoldenBalls && idx < 2;
              return `
                <div class="rank-row ${idx === 0 ? 'first' : ''} ${isTop2 ? 'pg-top2-row' : ''}">
                  <div>
                    <div>
                      ${medal} <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}
                    </div>
                    <div class="lb-meta">
                      ${isTop2 ? '⭐ در منطقه فینال گلدن بالز' : ''}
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
            ⏳ منتظر میزبان برای ادامه...
          </div>
        `
        }
      </main>
    `;

    ctx.bindLateJoinHandlers();

    if (shouldAnimate) {
      pg.animatedRevealKey = revealKey;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const bar = document.getElementById('pg-pot-bar');
          if (bar) bar.style.width = `${pct}%`;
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

    container.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: space-between;">
          <span class="pill" style="border-color: rgba(251, 191, 36, 0.5); color: #fde047;">🏆 فینال گلدن بالز</span>
          <div class="row" style="gap: 8px;">
            ${ctx.renderConnectionPill()}
            ${isHost ? '<button id="btn-pg-fin-lobby" class="btn btn-danger btn-sm">لابی</button>' : ''}
          </div>
        </div>

        ${ctx.renderLateJoinOverlays()}

        <section class="spotlight pg-finale-stage">
          <div class="hero-badge" style="background: rgba(245, 158, 11, 0.24); border-color: rgba(251, 191, 36, 0.55); color: #fef08a;">
            ✨ دوئل نهایی — مذاکره کنید و انتخاب کنید!
          </div>

          <div class="pg-vs-row">
            <div class="pg-finalist-card ${f1.locked ? 'locked' : ''}">
              <div class="pg-finalist-name" dir="ltr">@${escapeHtml(f1.username)}</div>
              <div class="pg-finalist-coins">${toFarsiDigits(f1.preFinaleBankroll)} 🪙</div>
              <div class="pg-finalist-status">${f1.locked ? '🔒 قفل شد' : '🗣️ در حال مذاکره'}</div>
            </div>

            <div class="pg-vs-badge">VS</div>

            <div class="pg-finalist-card ${f2.locked ? 'locked' : ''}">
              <div class="pg-finalist-name" dir="ltr">@${escapeHtml(f2.username)}</div>
              <div class="pg-finalist-coins">${toFarsiDigits(f2.preFinaleBankroll)} 🪙</div>
              <div class="pg-finalist-status">${f2.locked ? '🔒 قفل شد' : '🗣️ در حال مذاکره'}</div>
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

        ${
          f.viewerIsFinalist
            ? f.viewerFinaleChoice
              ? `
            <section class="card pg-locked-card">
              <div class="pg-locked-badge">✅ تصمیمت قفل شد! منتظر حریف...</div>
              <div class="pg-locked-private">
                انتخاب مخفی تو: <strong>${f.viewerFinaleChoice === 'split' ? '🤝 تقسیم (SPLIT)' : '🗡️ دزدی (STEAL)'}</strong>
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
                  <span class="pg-choice-en">SPLIT</span>
                </button>
                <button id="btn-pg-steal" type="button" class="pg-choice-btn steal">
                  <span class="pg-choice-emoji">🗡️</span>
                  <span class="pg-choice-title">دزدی</span>
                  <span class="pg-choice-en">STEAL</span>
                </button>
              </div>
            </section>
          `
            : `
          <section class="card pg-bet-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>🎲 پیش‌بینی تماشاگرها</span>
              <span class="hub-pill-live">${toFarsiDigits(f.spectatorBetTotal)} رای</span>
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
            ${
              f.viewerSpectatorBet
                ? `<div class="pg-bet-confirmed">✅ پیش‌بینیت ثبت شد: ${betLabelFa(f.viewerSpectatorBet)}</div>`
                : ''
            }
          </section>
        `
        }
      </main>
    `;

    ctx.bindLateJoinHandlers();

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
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const fr = g.finaleResult;
    const standings = g.finalStandings || [];
    const awards = g.awards || {};

    let heroEmoji = '🏆';
    let heroTitle = 'پایان بازی صندوق مشترک!';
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
        heroTitle = `خیانت بزرگ! @${escapeHtml(fr.stealerUsername)} همه سکه‌ها رو برد!`;
        heroSub = `کل ${toFarsiDigits(fr.grandPrize)} سکه رفت تو جیب @${escapeHtml(fr.stealerUsername)} و @${escapeHtml(fr.splitterUsername)} با ۰ سکه موند!`;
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
      heroTitle = `@${escapeHtml(top.username)} قهرمان صندوق مشترک شد!`;
      heroSub = `با ${toFarsiDigits(top.bankroll)} سکه در ${toFarsiDigits(g.roundNumber)} دور`;
    }

    container.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: flex-end;">
          ${ctx.renderConnectionPill()}
        </div>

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
                      <div class="pg-ball-choice">${isSteal ? 'دزدی (STEAL)' : 'تقسیم (SPLIT)'}</div>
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
                      مجموع واریزی به صندوق: ${toFarsiDigits(p.totalDonated)} سکه${p.finaleChoice ? ` • فینال: ${p.finaleChoice === 'steal' ? '🗡️ دزدی' : '🤝 تقسیم'}` : ''}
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
                منتظر میزبان برای برگشت به لابی...
              </div>`
        }
        <button id="btn-pg-home" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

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
