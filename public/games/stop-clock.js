(() => {
  const PRESET_SECONDS = [7, 15, 20, 30, 45, 60];

  const sc = {
    rafId: null,
    activeRoundKey: null,
    localRoundStartPerf: 0,
    lastTickStep: null,
    blindCuePlayed: false,
    hitSubmittedKey: null,
    draftTargetStr: '',
    lastServerTarget: undefined,
    lastKnownPhase: null,
    lastRevealKey: null,
    lastClockDisplayKey: null,
    lastPeerEventKey: null,
    lastPeerPingAt: 0,
    lastPeerRenderedKey: null,
    peerPulseTimer: null,
    renderedKey: null,
    latestCtx: null,
  };

  function getVisibleCountdownState(targetSeconds, elapsedMs) {
    const T = Math.round(Number(targetSeconds) || 0);
    const sec = Math.max(0, Number(elapsedMs) || 0) / 1000;

    if (T >= 10) {
      if (sec < 4) {
        const step = Math.floor(sec); // 0, 1, 2, 3
        return { visible: true, value: T - step, step, isStartFlash: false };
      }
      return { visible: false, value: null, step: null, isStartFlash: false };
    }

    if (sec < 0.8) {
      return { visible: true, value: T, step: 0, isStartFlash: true };
    }
    return { visible: false, value: null, step: null, isStartFlash: false };
  }

  function formatSecFa(val, toFarsiDigits) {
    const n = Number(val) || 0;
    return toFarsiDigits(n.toFixed(2));
  }

  function playScSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'tick') {
      play(780, 0.065, 'triangle', 0.18, 0);
    } else if (kind === 'start_short') {
      play(880, 0.1, 'triangle', 0.2, 0);
    } else if (kind === 'blind') {
      play(340, 0.14, 'sine', 0.12, 0);
      play(240, 0.2, 'sine', 0.1, 0.08);
    } else if (kind === 'stop') {
      play(620, 0.08, 'sine', 0.22, 0);
      play(930, 0.12, 'sine', 0.2, 0.06);
      if (navigator.vibrate) navigator.vibrate(40);
    } else if (kind === 'survive') {
      play(523.25, 0.1, 'sine', 0.2, 0);
      play(659.25, 0.12, 'sine', 0.2, 0.09);
      play(783.99, 0.2, 'sine', 0.22, 0.18);
    } else if (kind === 'bust') {
      play(270, 0.16, 'sawtooth', 0.17, 0);
      play(190, 0.28, 'sawtooth', 0.18, 0.14);
      if (navigator.vibrate) navigator.vibrate([70, 40, 110]);
    } else if (kind === 'win') {
      play(523.25, 0.12, 'triangle', 0.22, 0);
      play(659.25, 0.12, 'triangle', 0.22, 0.11);
      play(783.99, 0.14, 'triangle', 0.24, 0.22);
      play(1046.5, 0.34, 'triangle', 0.26, 0.34);
      if (navigator.vibrate) navigator.vibrate([60, 40, 60, 40, 140]);
    }
  }

  function stopLoop() {
    if (sc.rafId !== null) {
      cancelAnimationFrame(sc.rafId);
      sc.rafId = null;
    }
  }

  function cleanup() {
    stopLoop();
    if (sc.peerPulseTimer) {
      clearTimeout(sc.peerPulseTimer);
      sc.peerPulseTimer = null;
    }
    sc.activeRoundKey = null;
    sc.localRoundStartPerf = 0;
    sc.lastTickStep = null;
    sc.blindCuePlayed = false;
    sc.hitSubmittedKey = null;
    sc.draftTargetStr = '';
    sc.lastServerTarget = undefined;
    sc.lastKnownPhase = null;
    sc.lastRevealKey = null;
    sc.lastClockDisplayKey = null;
    sc.lastPeerEventKey = null;
    sc.lastPeerPingAt = 0;
    sc.lastPeerRenderedKey = null;
    sc.renderedKey = null;
    sc.latestCtx = null;
  }

  function syncRoundTiming(game, serverOffsetMs) {
    if (!game || game.phase !== 'round_active' || !game.roundStartedAt) {
      stopLoop();
      sc.activeRoundKey = null;
      return;
    }

    const roundKey = `${game.roundNumber}:${game.roundStartedAt}`;
    if (sc.activeRoundKey !== roundKey) {
      const nowServer = Date.now() + (serverOffsetMs || 0);
      const serverElapsed = Math.max(0, nowServer - game.roundStartedAt);
      sc.activeRoundKey = roundKey;
      sc.localRoundStartPerf = performance.now() - serverElapsed;
      sc.lastTickStep = null;
      sc.blindCuePlayed = false;
      sc.hitSubmittedKey = null;
      sc.lastClockDisplayKey = null;
      sc.lastPeerEventKey = null;
      sc.lastPeerPingAt = 0;
      sc.lastPeerRenderedKey = null;
    }
  }

  function updateBlindClockDom(ctx) {
    const g = ctx.state.game;
    if (!g || g.gameType !== 'stop-clock' || g.phase !== 'round_active') {
      stopLoop();
      return;
    }

    const elapsedMs = Math.max(0, performance.now() - sc.localRoundStartPerf);
    const vis = getVisibleCountdownState(g.targetSeconds, elapsedMs);

    // Sound cues
    if (vis.visible) {
      if (sc.lastTickStep !== vis.step) {
        sc.lastTickStep = vis.step;
        playScSound(ctx, vis.isStartFlash ? 'start_short' : 'tick');
      }
    } else if (!sc.blindCuePlayed) {
      sc.blindCuePlayed = true;
      playScSound(ctx, 'blind');
    }

    // Minimal targeted DOM update (only when visible state changes)
    const displayKey = vis.visible
      ? `v:${vis.value}:${vis.isStartFlash ? 's' : 'n'}`
      : 'blind';

    if (sc.lastClockDisplayKey !== displayKey) {
      sc.lastClockDisplayKey = displayKey;
      const orbEl = document.getElementById('sc-clock-orb');
      const numEl = document.getElementById('sc-clock-display');
      const subEl = document.getElementById('sc-clock-sub');
      if (orbEl && numEl && subEl) {
        if (vis.visible) {
          orbEl.classList.remove('blind');
          orbEl.classList.add('visible');
          numEl.textContent = ctx.toFarsiDigits(vis.value);
          // Re-trigger subtle pop animation
          numEl.classList.remove('sc-pop');
          void numEl.offsetWidth;
          numEl.classList.add('sc-pop');
          subEl.textContent = vis.isStartFlash
            ? 'شروع! شمارش مخفی الان شروع شد...'
            : 'ثانیه‌های اول رو بگیر — الان ساعت مخفی می‌شه!';
        } else {
          orbEl.classList.remove('visible');
          orbEl.classList.add('blind');
          numEl.textContent = '؟؟';
          subEl.textContent = 'ساعت مخفی شد! تو ذهنت بشمار و به‌موقع استاپ بزن...';
        }
      }
    }

    sc.rafId = requestAnimationFrame(() => updateBlindClockDom(ctx));
  }

  function startActiveClockLoop(ctx) {
    stopLoop();
    sc.lastClockDisplayKey = null;
    updateBlindClockDom(ctx);
  }

  function submitStopHit(ctx) {
    const g = ctx.state.game;
    if (!g || g.gameType !== 'stop-clock' || g.phase !== 'round_active') return;
    if (!g.viewerAlive || g.viewerHasHit) return;
    if (!sc.activeRoundKey || sc.hitSubmittedKey === sc.activeRoundKey) return;

    sc.hitSubmittedKey = sc.activeRoundKey;
    ctx.ensureAudio();
    const clientElapsedMs = Math.max(0, Math.round(performance.now() - sc.localRoundStartPerf));
    playScSound(ctx, 'stop');

    // Instant visual lock-in feedback before server round-trip
    const stopBtn = document.getElementById('btn-sc-stop');
    if (stopBtn) {
      stopBtn.disabled = true;
      stopBtn.classList.add('locked');
      stopBtn.innerHTML = '<span class="sc-stop-icon">✅</span><span>ثبت شد!</span>';
    }

    ctx.sendWS({ type: 'sc_hit', clientElapsedMs });
  }

  function onStateUpdate(prevPhase, nextState, ctx, rawMsg) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'stop-clock') {
      cleanup();
      return;
    }

    if (g.phase === 'round_setup') {
      stopLoop();
      if (sc.lastServerTarget !== g.targetSeconds) {
        sc.lastServerTarget = g.targetSeconds;
        sc.draftTargetStr = g.targetSeconds !== null && g.targetSeconds !== undefined ? String(g.targetSeconds) : '';
      }
    } else if (g.phase === 'round_active') {
      syncRoundTiming(g, nextState.serverOffsetMs);
      const ev = rawMsg && rawMsg.scEvent;
      if (ev && ev.type === 'player_hit' && ev.by !== nextState.you) {
        const evKey = `${ev.by}:${ev.at}`;
        if (sc.lastPeerEventKey !== evKey) {
          sc.lastPeerEventKey = evKey;
          sc.lastPeerPingAt = Date.now();
        }
      }
    } else {
      stopLoop();
    }

    // Play reveal / game over audio cues once per transition
    if (prevPhase !== g.phase) {
      if (g.phase === 'round_reveal' && g.lastRoundResult) {
        const res = g.lastRoundResult;
        const myRes = (res.results || []).find((r) => r.playerId === nextState.you);
        const elimOvertime = res.eliminateOvertime !== false;
        if (myRes) {
          playScSound(
            ctx,
            myRes.eliminatedThisRound || (elimOvertime && myRes.overTime) ? 'bust' : 'survive'
          );
        } else {
          playScSound(ctx, 'tick');
        }
      } else if (g.phase === 'game_over') {
        playScSound(ctx, 'win');
      }
    }

    sc.lastKnownPhase = g.phase;
  }

  function onKeyDown(e, ctx) {
    const g = ctx.state.game;
    if (!g || g.gameType !== 'stop-clock' || g.phase !== 'round_active') return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === ' ' || e.key === 'Enter') {
      if (g.viewerAlive && !g.viewerHasHit) {
        e.preventDefault();
        submitStopHit(ctx);
      }
    }
  }

  function buildSetupRuleHint(T, hasTarget, prevT, toFarsiDigits) {
    if (!hasTarget) {
      return prevT !== null && prevT !== undefined
        ? `🔄 دور قبل ${toFarsiDigits(prevT)} ثانیه بود — برای این دور یک زمان جدید انتخاب کن!`
        : '🎯 میزبان باید زمان این دور (۳ تا ۳۰۰ ثانیه) رو انتخاب کنه!';
    }
    return T >= 10
      ? `✨ اعداد ${toFarsiDigits(T)}، ${toFarsiDigits(T - 1)}، ${toFarsiDigits(T - 2)}، ${toFarsiDigits(T - 3)} نشون داده می‌شن و بعد ساعت مخفی می‌شه!`
      : `🔥 زیر ۱۰ ثانیه! عدد ${toFarsiDigits(T)} فقط لحظه شروع دیده می‌شه و بلافاصله مخفی می‌شه!`;
  }

  function buildNonHostTargetHtml(T, hasTarget, roundNumber, visibleHint, toFarsiDigits, hostUsername, escapeHtml) {
    if (hasTarget) {
      return `
        <div class="sc-host-target-display">
          <div class="sc-host-target-num">${toFarsiDigits(T)}</div>
          <div class="sc-host-target-unit">ثانیه</div>
        </div>
        <div id="sc-rule-note" class="sc-rule-note" style="margin-top: 10px;">${visibleHint}</div>
      `;
    }
    const hostTag = hostUsername
      ? ` (<span dir="ltr">@${escapeHtml ? escapeHtml(hostUsername) : hostUsername}</span>)`
      : '';
    return `
      <div class="sc-waiting-target">
        <div style="font-size: 1.8rem; margin-bottom: 6px;">⏳</div>
        <div style="font-weight: 800; color: #fde68a;">
          منتظر میزبان${hostTag} برای انتخاب زمان دور ${toFarsiDigits(roundNumber)}...
        </div>
      </div>
    `;
  }

  function buildSetupAliveListHtml(aliveList, g, state, toFarsiDigits, escapeHtml) {
    return aliveList
      .map((p) => {
        const isMe = p.id === state.you;
        return `
        <div class="sc-player-row ${p.ready ? 'ready' : ''} ${p.connected ? '' : 'offline'}">
          <div class="player-name">
            <span class="dot ${p.connected ? '' : 'off'}"></span>
            <span>
              <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}${p.isHost ? ' 👑' : ''}
            </span>
          </div>
          <div class="row" style="gap: 8px;">
            ${
              g.roundNumber > 1
                ? `<span class="sc-penalty-mini">اختلاف: ${formatSecFa(p.totalPenalty, toFarsiDigits)}ث</span>`
                : ''
            }
            <span class="sc-ready-pill ${p.ready ? 'yes' : 'no'}">
              ${p.ready ? '✅ آماده' : '⏳ منتظر'}
            </span>
          </div>
        </div>`;
      })
      .join('');
  }

  function buildSetupEliminatedHtml(eliminatedList, state, toFarsiDigits, escapeHtml) {
    if (!eliminatedList || eliminatedList.length === 0) return '';
    return `
      <div class="divider" style="margin: 12px 0 8px;">تماشاگران (حذف‌شده)</div>
      <div class="sc-player-list">
        ${eliminatedList
          .map(
            (p) => `
          <div class="sc-player-row eliminated">
            <div class="player-name">
              <span dir="ltr">@${escapeHtml(p.username)}</span>${p.id === state.you ? ' (شما)' : ''}
            </div>
            <span class="spectator-badge">🍿 تماشاگر (دور ${toFarsiDigits(p.eliminatedRound)})</span>
          </div>`
          )
          .join('')}
      </div>
    `;
  }

  function patchRoundSetupInPlace(root, ctx) {
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const T = g.targetSeconds;
    const hasTarget = typeof T === 'number' && Number.isInteger(T) && T >= 3 && T <= 300;
    const prevT = g.previousTargetSeconds;
    const aliveList = g.aliveRanking || [];
    const eliminatedList = g.eliminatedList || [];
    const visibleHint = buildSetupRuleHint(T, hasTarget, prevT, toFarsiDigits);
    const hostUsername = typeof ctx.getHostUsername === 'function' ? ctx.getHostUsername() : 'میزبان';

    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(root);
    }

    const connSlot = root.querySelector('#sc-conn-slot');
    if (connSlot) {
      const connHtml = ctx.renderConnectionPill();
      if (connSlot.innerHTML !== connHtml) connSlot.innerHTML = connHtml;
    }

    const lateJoinSlot = root.querySelector('#sc-late-join-slot');
    if (lateJoinSlot) {
      const ljHtml = ctx.renderLateJoinOverlays();
      if (lateJoinSlot.innerHTML !== ljHtml) {
        lateJoinSlot.innerHTML = ljHtml;
        ctx.bindLateJoinHandlers();
      }
    }

    const badgeEl = root.querySelector('#sc-target-badge');
    if (badgeEl) {
      badgeEl.textContent = hasTarget ? `${toFarsiDigits(T)} ثانیه` : 'انتخاب نشده';
      badgeEl.classList.toggle('pending', !hasTarget);
    }

    if (isHost) {
      root.querySelectorAll('[data-sc-preset]').forEach((btn) => {
        const sec = Number(btn.dataset.scPreset);
        btn.classList.toggle('active', T === sec);
      });

      const targetInput = root.querySelector('#sc-target-input');
      if (targetInput && document.activeElement !== targetInput) {
        if (targetInput.value !== sc.draftTargetStr) {
          targetInput.value = sc.draftTargetStr;
        }
      }

      const ruleNote = root.querySelector('#sc-rule-note');
      if (ruleNote && ruleNote.textContent !== visibleHint) {
        ruleNote.textContent = visibleHint;
      }

      const forceBtn = root.querySelector('#btn-sc-force-start');
      if (forceBtn) {
        forceBtn.disabled = !hasTarget;
      }
    } else {
      const nonHostSlot = root.querySelector('#sc-nonhost-target-slot');
      if (nonHostSlot) {
        const nextHtml = buildNonHostTargetHtml(
          T,
          hasTarget,
          g.roundNumber,
          visibleHint,
          toFarsiDigits,
          hostUsername,
          escapeHtml
        );
        if (nonHostSlot.innerHTML !== nextHtml) {
          nonHostSlot.innerHTML = nextHtml;
        }
      }
    }

    const readyBtn = root.querySelector('#btn-sc-ready');
    if (readyBtn) {
      readyBtn.disabled = !hasTarget;
      readyBtn.classList.toggle('sc-btn-ready-on', Boolean(g.viewerReady));
      readyBtn.classList.toggle('btn-green', !g.viewerReady);
      const nextLabel = !hasTarget
        ? `⏳ منتظر میزبان (@${hostUsername}) برای انتخاب زمان...`
        : g.viewerReady
        ? '✅ آماده هستی! (برای لغو بزن)'
        : '✅ آماده‌ام!';
      if (readyBtn.textContent !== nextLabel) {
        readyBtn.textContent = nextLabel;
      }
    }

    const readyCountEl = root.querySelector('#sc-ready-count');
    if (readyCountEl) {
      const nextCount = `${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.aliveCount)} آماده`;
      if (readyCountEl.textContent !== nextCount) readyCountEl.textContent = nextCount;
    }

    const readyListEl = root.querySelector('#sc-ready-list');
    if (readyListEl) {
      const listHtml = buildSetupAliveListHtml(aliveList, g, state, toFarsiDigits, escapeHtml);
      if (readyListEl.innerHTML !== listHtml) readyListEl.innerHTML = listHtml;
    }

    const elimSlot = root.querySelector('#sc-elim-setup-slot');
    if (elimSlot) {
      const elimHtml = buildSetupEliminatedHtml(eliminatedList, state, toFarsiDigits, escapeHtml);
      if (elimSlot.innerHTML !== elimHtml) elimSlot.innerHTML = elimHtml;
    }
  }

  function renderModePillHtml(eliminateOvertime) {
    if (eliminateOvertime === false) {
      return '<span class="pill" style="font-size:0.78rem; padding:4px 10px; border-color:rgba(16,185,129,0.45); color:#a7f3d0;">⚖️ حالت منصفانه (فقط اختلاف زمان)</span>';
    }
    return '<span class="pill" style="font-size:0.78rem; padding:4px 10px; border-color:rgba(244,63,94,0.45); color:#fecdd3;">💥 حذف با رد زمان</span>';
  }

  // --- Phase 1: Round Setup ---
  function renderRoundSetup(container, ctx) {
    sc.latestCtx = ctx;
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const T = g.targetSeconds;
    const hasTarget = typeof T === 'number' && Number.isInteger(T) && T >= 3 && T <= 300;
    const prevT = g.previousTargetSeconds;
    const aliveList = g.aliveRanking || [];
    const eliminatedList = g.eliminatedList || [];
    const elimOvertime = g.eliminateOvertime !== false;

    const roomCode = (state.room && state.room.code) || '';
    const prevKey = prevT !== null && prevT !== undefined ? String(prevT) : 'none';
    const setupKey = `${roomCode}:${g.roundNumber}:round_setup:${isHost}:${Boolean(g.viewerAlive)}:${prevKey}:${elimOvertime}`;
    const existingRoot = container.querySelector('#sc-setup-root');

    if (sc.renderedKey === setupKey && existingRoot) {
      patchRoundSetupInPlace(existingRoot, ctx);
      return;
    }

    sc.renderedKey = setupKey;
    const visibleHint = buildSetupRuleHint(T, hasTarget, prevT, toFarsiDigits);
    const hostUsername = typeof ctx.getHostUsername === 'function' ? ctx.getHostUsername() : 'میزبان';

    container.innerHTML = `
      <main id="sc-setup-root" class="screen">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(`<span id="sc-conn-slot">${ctx.renderConnectionPill()}</span>`)
            : ''
        }
        <div class="row" style="justify-content: space-between; flex-wrap: wrap; gap: 8px;">
          <div class="row" style="gap: 8px; flex-wrap: wrap;">
            <span class="pill">⏱️ دور ${toFarsiDigits(g.roundNumber)}</span>
            ${renderModePillHtml(elimOvertime)}
          </div>
          ${isHost ? '<button id="btn-sc-back-lobby" class="btn btn-danger btn-sm">لابی</button>' : ''}
        </div>

        <div id="sc-late-join-slot">${ctx.renderLateJoinOverlays()}</div>

        <section class="card sc-target-card">
          <div class="card-title" style="margin-bottom: 10px;">
            <span>🎯 زمان شمارش معکوس این دور</span>
            <span id="sc-target-badge" class="sc-target-badge ${hasTarget ? '' : 'pending'}">
              ${hasTarget ? `${toFarsiDigits(T)} ثانیه` : 'انتخاب نشده'}
            </span>
          </div>

          ${
            isHost
              ? `
            <div class="sc-preset-grid">
              ${PRESET_SECONDS.map((sec) => {
                const isPrev = prevT === sec;
                return `
                <button
                  type="button"
                  class="seg-btn ${T === sec ? 'active' : ''} ${isPrev ? 'sc-preset-prev' : ''}"
                  data-sc-preset="${sec}"
                  ${isPrev ? 'disabled' : ''}
                >
                  ${toFarsiDigits(sec)} ثانیه${isPrev ? ' (دور قبل)' : ''}
                </button>`;
              }).join('')}
            </div>

            <div class="row" style="margin-top: 12px;">
              <input
                id="sc-target-input"
                class="input input-code grow"
                style="font-size: 1.2rem; letter-spacing: 2px; padding: 10px 12px;"
                type="tel"
                inputmode="numeric"
                maxlength="3"
                placeholder="۳ تا ۳۰۰"
                value="${escapeHtml(sc.draftTargetStr)}"
              />
              <button id="btn-sc-apply-target" class="btn btn-primary" style="width: 38%; min-height: 48px;">
                تنظیم زمان
              </button>
            </div>
            <div id="sc-rule-note" class="sc-rule-note" style="margin-top: 10px;">${visibleHint}</div>
          `
              : `<div id="sc-nonhost-target-slot">${buildNonHostTargetHtml(T, hasTarget, g.roundNumber, visibleHint, toFarsiDigits, hostUsername, escapeHtml)}</div>`
          }
        </section>

        ${
          g.viewerAlive
            ? `
          <button
            id="btn-sc-ready"
            class="btn ${g.viewerReady ? 'sc-btn-ready-on' : 'btn-green'}"
            style="min-height: 62px; font-size: 1.15rem;"
            ${!hasTarget ? 'disabled' : ''}
          >
            ${
              !hasTarget
                ? `⏳ منتظر میزبان (@${escapeHtml(hostUsername)}) برای انتخاب زمان...`
                : g.viewerReady
                ? '✅ آماده هستی! (برای لغو بزن)'
                : '✅ آماده‌ام!'
            }
          </button>
        `
            : `
          <div class="card sc-spectator-banner">
            🍿 شما تماشاگر این دور هستید — منتظر آماده شدن بازیکنان باقی‌مانده...
          </div>
        `
        }

        <section class="card">
          <div class="card-title">
            <span>👥 بازیکنان باقی‌مانده</span>
            <span id="sc-ready-count" class="hub-pill-live">${toFarsiDigits(g.readyCount)} از ${toFarsiDigits(g.aliveCount)} آماده</span>
          </div>

          <div id="sc-ready-list" class="sc-player-list">
            ${buildSetupAliveListHtml(aliveList, g, state, toFarsiDigits, escapeHtml)}
          </div>

          <div id="sc-elim-setup-slot">
            ${buildSetupEliminatedHtml(eliminatedList, state, toFarsiDigits, escapeHtml)}
          </div>
        </section>

        ${
          isHost
            ? `
          <div class="row">
            <button id="btn-sc-force-start" class="btn btn-secondary btn-sm grow" style="min-height: 44px;" ${!hasTarget ? 'disabled' : ''}>
              ⚡ شروع دستی دور
            </button>
            ${
              g.initialPlayerCount === 1 && g.roundNumber > 1
                ? '<button id="btn-sc-solo-end" class="btn btn-danger btn-sm" style="min-height: 44px;">🏁 پایان بازی</button>'
                : ''
            }
          </div>
        `
            : ''
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    const backLobbyBtn = document.getElementById('btn-sc-back-lobby');
    if (backLobbyBtn) {
      backLobbyBtn.addEventListener('click', () => {
        const cur = sc.latestCtx || ctx;
        cur.sendWS({ type: 'back_to_lobby' });
      });
    }

    const readyBtn = document.getElementById('btn-sc-ready');
    if (readyBtn) {
      readyBtn.addEventListener('click', () => {
        const cur = sc.latestCtx || ctx;
        const curT = cur.state.game && cur.state.game.targetSeconds;
        if (!(typeof curT === 'number' && Number.isInteger(curT) && curT >= 3 && curT <= 300)) return;
        cur.ensureAudio();
        cur.sendWS({ type: 'sc_ready' });
      });
    }

    if (isHost) {
      const applyCustomTarget = () => {
        const cur = sc.latestCtx || ctx;
        const curG = cur.state.game || {};
        const curT = curG.targetSeconds;
        const curHasTarget = typeof curT === 'number' && Number.isInteger(curT) && curT >= 3 && curT <= 300;
        const curPrevT = curG.previousTargetSeconds;
        const val = Number(String(sc.draftTargetStr || '').trim());
        if (!Number.isInteger(val) || val < 3 || val > 300) {
          cur.showToast('عدد باید بین ۳ تا ۳۰۰ ثانیه باشد');
          sc.draftTargetStr = curHasTarget ? String(curT) : '';
          const inp = document.getElementById('sc-target-input');
          if (inp) inp.value = sc.draftTargetStr;
          return;
        }
        if (curPrevT !== null && curPrevT !== undefined && val === curPrevT) {
          cur.showToast(`دور قبل ${cur.toFarsiDigits(curPrevT)} ثانیه بود — یک عدد جدید انتخاب کن!`);
          return;
        }
        cur.ensureAudio();
        cur.sendWS({ type: 'sc_set_target', seconds: val });
      };

      document.querySelectorAll('[data-sc-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          const cur = sc.latestCtx || ctx;
          const sec = Number(btn.dataset.scPreset);
          sc.draftTargetStr = String(sec);
          const inp = document.getElementById('sc-target-input');
          if (inp) inp.value = sc.draftTargetStr;
          cur.ensureAudio();
          cur.sendWS({ type: 'sc_set_target', seconds: sec });
        });
      });

      const targetInput = document.getElementById('sc-target-input');
      if (targetInput) {
        targetInput.addEventListener('input', (e) => {
          const clean = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
          sc.draftTargetStr = clean;
          e.target.value = clean;
        });
        targetInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            applyCustomTarget();
          }
        });
      }

      const applyBtn = document.getElementById('btn-sc-apply-target');
      if (applyBtn) {
        applyBtn.addEventListener('click', applyCustomTarget);
      }

      const forceBtn = document.getElementById('btn-sc-force-start');
      if (forceBtn) {
        forceBtn.addEventListener('click', () => {
          const cur = sc.latestCtx || ctx;
          cur.ensureAudio();
          cur.sendWS({ type: 'sc_force_start' });
        });
      }

      const soloEndBtn = document.getElementById('btn-sc-solo-end');
      if (soloEndBtn) {
        soloEndBtn.addEventListener('click', () => {
          const cur = sc.latestCtx || ctx;
          cur.sendWS({ type: 'sc_finish_game' });
        });
      }
    }
  }

  function buildPeerPingHtml(g, hasHit, isFreshPeerPing, toFarsiDigits) {
    if (!(g.hitCount > 0 && !hasHit && g.viewerAlive)) return '';
    return `
      <div class="sc-peer-ping ${isFreshPeerPing ? 'flash' : ''}">
        🔔 ${isFreshPeerPing ? 'یک نفر الان استاپ زد!' : 'تا الان استاپ زدن:'}
        <strong>${toFarsiDigits(g.hitCount)} از ${toFarsiDigits(g.aliveCount)} نفر</strong>
      </div>
    `;
  }

  function patchRoundActiveInPlace(root, ctx) {
    const { state, toFarsiDigits } = ctx;
    const g = state.game;
    const hasHit = Boolean(g.viewerHasHit || sc.hitSubmittedKey === sc.activeRoundKey);
    const isFreshPeerPing = sc.lastPeerPingAt > 0 && Date.now() - sc.lastPeerPingAt < 2400;

    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(root);
    }

    const connSlot = root.querySelector('#sc-conn-slot');
    if (connSlot) {
      const connHtml = ctx.renderConnectionPill();
      if (connSlot.innerHTML !== connHtml) connSlot.innerHTML = connHtml;
    }

    const lateJoinSlot = root.querySelector('#sc-late-join-slot');
    if (lateJoinSlot) {
      const ljHtml = ctx.renderLateJoinOverlays();
      if (lateJoinSlot.innerHTML !== ljHtml) {
        lateJoinSlot.innerHTML = ljHtml;
        ctx.bindLateJoinHandlers();
      }
    }

    const progressEl = root.querySelector('#sc-hit-progress');
    if (progressEl) {
      const nextProgress = g.viewerAlive
        ? `⏱ ${toFarsiDigits(g.hitCount)} از ${toFarsiDigits(g.aliveCount)} نفر زدن...`
        : `⏱ ${toFarsiDigits(g.hitCount)} از ${toFarsiDigits(g.aliveCount)} نفر استاپ زدن`;
      if (progressEl.textContent !== nextProgress) {
        progressEl.textContent = nextProgress;
      }
    }

    const peerSlot = root.querySelector('#sc-peer-ping-slot');
    if (peerSlot) {
      const nextPeerHtml = buildPeerPingHtml(g, hasHit, isFreshPeerPing, toFarsiDigits);
      const peerEventChanged = Boolean(sc.lastPeerEventKey && sc.lastPeerRenderedKey !== sc.lastPeerEventKey);
      if (peerEventChanged || peerSlot.innerHTML !== nextPeerHtml) {
        peerSlot.innerHTML = nextPeerHtml;
        if (peerEventChanged) {
          sc.lastPeerRenderedKey = sc.lastPeerEventKey;
          const orbEl = root.querySelector('#sc-clock-orb');
          if (orbEl) {
            orbEl.classList.remove('sc-orb-peer-pulse');
            void orbEl.offsetWidth;
            orbEl.classList.add('sc-orb-peer-pulse');
            if (sc.peerPulseTimer) clearTimeout(sc.peerPulseTimer);
            sc.peerPulseTimer = setTimeout(() => {
              orbEl.classList.remove('sc-orb-peer-pulse');
              sc.peerPulseTimer = null;
            }, 650);
          }
        }
      }
    }

    if (sc.rafId === null) {
      startActiveClockLoop(ctx);
    }
  }

  // --- Phase 2: Blind Countdown & STOP Tap ---
  function renderRoundActive(container, ctx) {
    sc.latestCtx = ctx;
    const { state, toFarsiDigits } = ctx;
    const g = state.game;
    syncRoundTiming(g, state.serverOffsetMs);

    const roomCode = (state.room && state.room.code) || '';
    const hasHit = Boolean(g.viewerHasHit || sc.hitSubmittedKey === sc.activeRoundKey);
    const activeKey = `${roomCode}:${g.roundNumber}:round_active:${Boolean(g.viewerAlive)}:${hasHit}`;
    const existingRoot = container.querySelector('#sc-active-root');

    if (sc.renderedKey === activeKey && existingRoot) {
      patchRoundActiveInPlace(existingRoot, ctx);
      return;
    }

    sc.renderedKey = activeKey;
    sc.lastPeerRenderedKey = sc.lastPeerEventKey;

    const elapsedMs = Math.max(0, performance.now() - sc.localRoundStartPerf);
    const vis = getVisibleCountdownState(g.targetSeconds, elapsedMs);
    const isFreshPeerPing = sc.lastPeerPingAt > 0 && Date.now() - sc.lastPeerPingAt < 2400;

    container.innerHTML = `
      <main id="sc-active-root" class="screen sc-active-screen">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(`<span id="sc-conn-slot">${ctx.renderConnectionPill()}</span>`)
            : ''
        }
        <div class="row" style="justify-content: space-between;">
          <span class="pill">⏱️ دور ${toFarsiDigits(g.roundNumber)}</span>
          <span class="pill">🎯 ${toFarsiDigits(g.targetSeconds)} ثانیه</span>
        </div>

        <div id="sc-late-join-slot">${ctx.renderLateJoinOverlays()}</div>

        <div class="sc-target-banner">
          🎯 زمان انتخابی: <strong>${toFarsiDigits(g.targetSeconds)} ثانیه</strong>
        </div>

        <section class="sc-clock-stage">
          <div id="sc-clock-orb" class="sc-clock-orb ${vis.visible ? 'visible' : 'blind'} ${isFreshPeerPing ? 'sc-orb-peer-pulse' : ''}">
            <div class="sc-clock-ring"></div>
            <div id="sc-clock-display" class="sc-clock-num">
              ${vis.visible ? toFarsiDigits(vis.value) : '؟؟'}
            </div>
          </div>
          <div id="sc-clock-sub" class="sc-clock-sub">
            ${
              vis.visible
                ? vis.isStartFlash
                  ? 'شروع! شمارش مخفی الان شروع شد...'
                  : 'ثانیه‌های اول رو بگیر — الان ساعت مخفی می‌شه!'
                : 'ساعت مخفی شد! تو ذهنت بشمار و به‌موقع استاپ بزن...'
            }
          </div>
          <div id="sc-peer-ping-slot">
            ${buildPeerPingHtml(g, hasHit, isFreshPeerPing, toFarsiDigits)}
          </div>
        </section>

        ${
          g.viewerAlive
            ? hasHit
              ? `
            <section class="card sc-locked-card">
              <div class="sc-locked-check">✅ ثبت شد!</div>
              <div class="sc-locked-sub">
                زمانت مخفیانه ثبت شد — وقتی همه بزنن یا وقت تموم بشه، نتایج نشون داده می‌شه!
              </div>
              <div id="sc-hit-progress" class="sc-progress-pill">
                ⏱ ${toFarsiDigits(g.hitCount)} از ${toFarsiDigits(g.aliveCount)} نفر زدن...
              </div>
            </section>
          `
              : `
            <div class="sc-stop-wrap">
              <button id="btn-sc-stop" type="button" class="sc-stop-btn" aria-label="استاپ">
                <span class="sc-stop-icon">✋</span>
                <span>استاپ!</span>
              </button>
              <div class="sc-stop-hint">
                ${
                  g.eliminateOvertime === false
                    ? `نزدیک‌ترین زمان به <strong>${toFarsiDigits(g.targetSeconds)} ثانیه</strong> رو بزن — کمترین اختلاف می‌بره!`
                    : `قبل از <strong>${toFarsiDigits(g.targetSeconds)} ثانیه</strong> بزن — دیر بزنی حذف می‌شی!`
                }
              </div>
            </div>
          `
            : `
          <section class="card sc-spectator-banner" style="padding: 20px;">
            <div style="font-size: 1.15rem; font-weight: 900; margin-bottom: 6px;">🍿 حالت تماشاگر</div>
            <div style="color: #cbd5e1; font-size: 0.9rem; margin-bottom: 12px;">
              بازیکنان باقی‌مانده دارن تو ذهنشون شمارش معکوس می‌گیرن...
            </div>
            <div id="sc-hit-progress" class="sc-progress-pill">
              ⏱ ${toFarsiDigits(g.hitCount)} از ${toFarsiDigits(g.aliveCount)} نفر استاپ زدن
            </div>
          </section>
        `
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    const stopBtn = document.getElementById('btn-sc-stop');
    if (stopBtn) {
      let triggered = false;
      const fire = (e) => {
        if (triggered) return;
        triggered = true;
        if (e && e.type === 'pointerdown') {
          e.preventDefault();
        }
        submitStopHit(sc.latestCtx || ctx);
      };
      stopBtn.addEventListener('pointerdown', fire);
      stopBtn.addEventListener('click', fire);
    }

    startActiveClockLoop(ctx);
  }

  // --- Phase 3: Round Reveal, Elimination & Cumulative Penalty Ranking ---
  function renderRoundReveal(container, ctx) {
    sc.latestCtx = ctx;
    sc.renderedKey = null;
    if (sc.peerPulseTimer) {
      clearTimeout(sc.peerPulseTimer);
      sc.peerPulseTimer = null;
    }
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const res = g.lastRoundResult;
    if (!res) return;

    const isHost = state.you === state.room.hostId;
    const aliveRanking = g.aliveRanking || [];
    const eliminatedList = g.eliminatedList || [];
    const elimOvertime = res.eliminateOvertime !== false;

    let bannerClass = 'sc-banner-safe';
    let bannerText = '👏 دور تمرینی ثبت شد!';

    if (!elimOvertime && res.eliminationMode === 'worst_leaderboard') {
      bannerClass = res.canFinishGame ? 'sc-banner-win' : 'sc-banner-elim';
      bannerText = `📉 <span dir="ltr">@${escapeHtml(res.worstEliminatedUsername)}</span> با بیشترین مجموع اختلاف حذف شد!${
        res.canFinishGame ? ' 🏆 قهرمان مشخص شد!' : ''
      }`;
    } else if (res.eliminationMode === 'worst_leaderboard') {
      bannerClass = res.canFinishGame ? 'sc-banner-win' : 'sc-banner-elim';
      bannerText = `📉 همه به‌موقع زدن! <span dir="ltr">@${escapeHtml(res.worstEliminatedUsername)}</span> در انتهای جدول (بدترین زمان) حذف شد!${
        res.canFinishGame ? ' 🏆 قهرمان مشخص شد!' : ''
      }`;
    } else if (res.eliminationMode === 'all_bust_worst') {
      bannerClass = res.canFinishGame ? 'sc-banner-win' : 'sc-banner-allbust';
      bannerText = `💥 همه از زمان رد شدن! <span dir="ltr">@${escapeHtml(res.worstEliminatedUsername)}</span> در انتهای جدول (بدترین زمان) حذف شد!${
        res.canFinishGame ? ' 🏆 قهرمان مشخص شد!' : ''
      }`;
    } else if (res.canFinishGame) {
      bannerClass = 'sc-banner-win';
      bannerText = '🏆 فقط یک نفر باقی موند! قهرمان بازی مشخص شد!';
    } else if (res.eliminatedIds && res.eliminatedIds.length > 0) {
      bannerClass = 'sc-banner-elim';
      bannerText = `💥 ${toFarsiDigits(res.eliminatedIds.length)} نفر از زمان رد شدن و حذف شدن!`;
    }

    container.innerHTML = `
      <main class="screen">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(ctx.renderConnectionPill())
            : ''
        }
        <div class="row" style="justify-content: space-between; flex-wrap: wrap; gap: 8px;">
          <div class="row" style="gap: 8px; flex-wrap: wrap;">
            <span class="pill">📊 نتایج دور ${toFarsiDigits(res.roundNumber)}</span>
            ${renderModePillHtml(elimOvertime)}
          </div>
          <span class="pill">🎯 هدف: ${toFarsiDigits(res.targetSeconds)}ث</span>
        </div>

        ${ctx.renderLateJoinOverlays()}

        <div class="sc-reveal-banner ${bannerClass}">
          ${bannerText}
        </div>

        <section class="card">
          <div class="card-title">
            <span>⏱️ نتایج این دور</span>
            <span style="font-size:0.78rem; color:var(--text-muted);">نزدیک‌ترین به ${toFarsiDigits(res.targetSeconds)} ثانیه</span>
          </div>

          <div class="sc-results-list">
            ${(res.results || [])
              .map((r, idx) => {
                const isMe = r.playerId === state.you;
                const isElim = Boolean(r.eliminatedThisRound);
                const rowCls = !elimOvertime
                  ? isElim
                    ? 'busted'
                    : idx === 0
                    ? 'best'
                    : 'safe'
                  : isElim || r.overTime
                  ? 'busted'
                  : idx === 0
                  ? 'best'
                  : 'safe';
                const timeText = r.didNotHit
                  ? 'وقت تموم شد'
                  : `${formatSecFa(r.elapsedSec, toFarsiDigits)} ثانیه`;

                let diffText = '';
                if (!elimOvertime) {
                  let deltaLabel = '';
                  if (r.didNotHit) {
                    deltaLabel = `نزد (+${formatSecFa(r.absDiffSec, toFarsiDigits)} ثانیه)`;
                  } else if (r.absDiffSec === 0 && !r.overTime) {
                    deltaLabel = 'دقیقاً روی زمان! 🎯';
                  } else if (!r.overTime) {
                    deltaLabel = `${formatSecFa(r.absDiffSec, toFarsiDigits)} ثانیه زودتر`;
                  } else if (r.signedDiffSec === 0) {
                    deltaLabel = 'چند میلی‌ثانیه دیرتر';
                  } else {
                    deltaLabel = `+${formatSecFa(r.absDiffSec, toFarsiDigits)} ثانیه دیرتر`;
                  }
                  diffText = isElim
                    ? `${deltaLabel} • 📉 انتهای جدول — حذف!`
                    : `${deltaLabel} • ✅ ماندگار`;
                } else if (!r.overTime) {
                  const baseEarly =
                    r.absDiffSec === 0
                      ? 'دقیقاً روی زمان! 🎯'
                      : `${formatSecFa(r.absDiffSec, toFarsiDigits)} ثانیه زودتر`;
                  diffText = isElim
                    ? `${baseEarly} 📉 انتهای جدول — حذف!`
                    : `${baseEarly} ✅`;
                } else {
                  const baseLate = r.didNotHit
                    ? 'نزد (+۲۰٪)'
                    : r.signedDiffSec === 0
                    ? 'چند میلی‌ثانیه دیرتر'
                    : `+${formatSecFa(r.absDiffSec, toFarsiDigits)} ثانیه دیرتر`;
                  if (r.eliminationReason === 'all_bust_worst') {
                    diffText = `${baseLate} 💥 انتهای جدول — حذف!`;
                  } else if (isElim) {
                    diffText = `${baseLate} 💥 حذف!`;
                  } else if (res.eliminationMode === 'all_bust_worst') {
                    diffText = `${baseLate} 💥 از زمان رد شد (شانس آورد و ادامه می‌ده!)`;
                  } else {
                    diffText = `${baseLate} 💥 از زمان رد شد`;
                  }
                }

                const leadIcon = !elimOvertime
                  ? isElim
                    ? '📉 '
                    : idx === 0
                    ? '🎯 '
                    : '✅ '
                  : isElim
                  ? r.eliminationReason === 'worst_leaderboard'
                    ? '📉 '
                    : '💥 '
                  : !r.overTime && idx === 0
                  ? '🎯 '
                  : r.overTime
                  ? '⚠️ '
                  : '✅ ';

                return `
                  <div class="sc-result-row ${rowCls}">
                    <div>
                      <div style="font-weight: 800; font-size: 0.95rem;">
                        ${leadIcon}
                        <span dir="ltr">@${escapeHtml(r.username)}</span>${isMe ? ' (شما)' : ''}
                      </div>
                      <div class="sc-result-diff">${diffText}</div>
                    </div>
                    <div class="sc-result-time">${timeText}</div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>

        <section class="card">
          <div class="card-title">
            <span>🏅 جدول جریمه بازیکنان باقی‌مانده</span>
            <span style="font-size: 0.76rem; color: var(--text-muted);">کمترین اختلاف = بهتر</span>
          </div>

          ${
            aliveRanking.length === 0
              ? '<p style="margin:0; color:var(--text-muted);">بازیکنی باقی نمانده.</p>'
              : aliveRanking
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
                      <div class="rank-row ${idx === 0 ? 'first' : ''}">
                        <span>
                          ${medal} <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}
                        </span>
                        <span class="sc-penalty-score">
                          مجموع اختلاف: ${formatSecFa(p.totalPenalty, toFarsiDigits)} ثانیه
                        </span>
                      </div>
                    `;
                  })
                  .join('')
          }
        </section>

        ${
          eliminatedList.length > 0
            ? `
          <section class="card">
            <div class="card-title">
              <span>💀 حذف‌شده‌ها (${toFarsiDigits(eliminatedList.length)} نفر)</span>
            </div>
            <div class="sc-player-list">
              ${eliminatedList
                .map(
                  (p) => `
                <div class="sc-player-row eliminated">
                  <span dir="ltr" style="font-weight:700;">@${escapeHtml(p.username)}${p.id === state.you ? ' (شما)' : ''}</span>
                  <span class="sc-elim-meta">حذف در دور ${toFarsiDigits(p.eliminatedRound)} • اختلاف ${formatSecFa(p.totalPenalty, toFarsiDigits)}ث</span>
                </div>`
                )
                .join('')}
            </div>
          </section>
        `
            : ''
        }

        ${
          res.canFinishGame
            ? `
          <button id="btn-sc-finish-winner" class="btn btn-accent" style="min-height: 58px; font-size: 1.12rem;">
            🏆 دیدن برنده نهایی
          </button>
        `
            : isHost
            ? `
          <button id="btn-sc-next-round" class="btn btn-green" style="min-height: 58px; font-size: 1.12rem;">
            ⬅️ دور بعدی
          </button>
          ${
            g.initialPlayerCount === 1
              ? '<button id="btn-sc-solo-finish" class="btn btn-secondary">🏁 پایان بازی</button>'
              : ''
          }
        `
            : `
          <div class="card" style="text-align: center; font-weight: 700; color: #fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای شروع دور بعدی...
          </div>
        `
        }
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    ctx.bindLateJoinHandlers();

    const finishWinnerBtn = document.getElementById('btn-sc-finish-winner');
    if (finishWinnerBtn) {
      finishWinnerBtn.addEventListener('click', () => ctx.sendWS({ type: 'sc_finish_game' }));
    }

    const nextBtn = document.getElementById('btn-sc-next-round');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => ctx.sendWS({ type: 'sc_next_round' }));
    }

    const soloFinishBtn = document.getElementById('btn-sc-solo-finish');
    if (soloFinishBtn) {
      soloFinishBtn.addEventListener('click', () => ctx.sendWS({ type: 'sc_finish_game' }));
    }
  }

  // --- Phase 4: Game Over Podium ---
  function renderGameOver(container, ctx) {
    sc.latestCtx = ctx;
    sc.renderedKey = null;
    if (sc.peerPulseTimer) {
      clearTimeout(sc.peerPulseTimer);
      sc.peerPulseTimer = null;
    }
    const { state, toFarsiDigits, escapeHtml } = ctx;
    const g = state.game;
    const isHost = state.you === state.room.hostId;
    const ranking = g.finalRanking || [];
    const winner = ranking[0] || null;
    const isSolo = g.initialPlayerCount === 1;

    container.innerHTML = `
      <main class="screen">
        ${
          typeof ctx.renderRoomTopControls === 'function'
            ? ctx.renderRoomTopControls(ctx.renderConnectionPill())
            : `<div class="row" style="justify-content: flex-end;">${ctx.renderConnectionPill()}</div>`
        }

        <div class="spotlight sc-podium-spotlight">
          <div style="font-size: 3rem;">🏆</div>
          <h2>
            ${
              winner
                ? isSolo
                  ? `پایان بازی تمرینی <span dir="ltr">@${escapeHtml(winner.username)}</span>!`
                  : `<span dir="ltr">@${escapeHtml(winner.username)}</span> تنها بازمانده و قهرمان شد!`
                : 'پایان بازی ساعت مخفی!'
            }
          </h2>
          ${
            winner
              ? `
            <p style="margin: 8px 0 0; font-size: 1.05rem; font-weight: 800; color: #fde047;">
              مجموع اختلاف: ${formatSecFa(winner.totalPenalty, toFarsiDigits)} ثانیه
            </p>
            <p style="margin: 4px 0 0; font-size: 0.9rem; color: #cbd5e1; font-weight: 600;">
              ${toFarsiDigits(winner.roundsSurvived)} دور بقا از ${toFarsiDigits(g.roundNumber)} دور
            </p>
          `
              : ''
          }
        </div>

        <section class="card">
          <div class="card-title">
            <span>📊 رتبه‌بندی نهایی</span>
            <span style="font-size:0.78rem; color:var(--text-muted);">${toFarsiDigits(g.roundNumber)} دور بازی</span>
          </div>

          ${ranking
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
              const statusSub = p.alive
                ? `👑 بازمانده • ${toFarsiDigits(p.roundsSurvived)} دور بقا`
                : `💀 حذف در دور ${toFarsiDigits(p.eliminatedRound)}`;
              return `
                <div class="rank-row ${idx === 0 ? 'first' : ''}">
                  <div>
                    <div>
                      ${medal} <span dir="ltr">@${escapeHtml(p.username)}</span>${isMe ? ' (شما)' : ''}
                    </div>
                    <div class="lb-meta">${statusSub}</div>
                  </div>
                  <div class="lb-right">
                    <div class="sc-penalty-score">${formatSecFa(p.totalPenalty, toFarsiDigits)} ثانیه</div>
                    <div class="lb-meta">مجموع اختلاف</div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </section>

        ${
          isHost
            ? `<button id="btn-sc-play-again" class="btn btn-green">🔄 برگشت به لابی</button>`
            : `<div class="card" style="text-align:center; color:#cbd5e1; font-weight:700;">
                ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(ctx.getHostUsername ? ctx.getHostUsername() : 'میزبان')}</span>) برای برگشت به لابی...
              </div>`
        }
        <button id="btn-sc-home" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    if (typeof ctx.bindRoomTopControls === 'function') ctx.bindRoomTopControls(container);
    const againBtn = document.getElementById('btn-sc-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => ctx.sendWS({ type: 'back_to_lobby' }));
    }
    document.getElementById('btn-sc-home').addEventListener('click', () => ctx.leaveToHome());
  }

  function render(container, ctx) {
    const g = ctx.state.game;
    if (!g) return;
    if (g.phase === 'round_setup') return renderRoundSetup(container, ctx);
    if (g.phase === 'round_active') return renderRoundActive(container, ctx);
    if (g.phase === 'round_reveal') return renderRoundReveal(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.StopClockUI = {
    render,
    onStateUpdate,
    onKeyDown,
    cleanup,
    getVisibleCountdownState,
  };
})();
