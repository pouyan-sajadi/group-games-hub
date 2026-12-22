(() => {
  const fb = {
    renderedKey: null,
    lastConnHtml: '',
    lastLateJoinHtml: '',
    lastUrgentSecond: null,
    lastWordId: null,
    lastEventAt: 0,
    timerInterval: null,
    drafts: [],
    wordsDrawerOpen: false,
    lastRoundTurnKey: null,
  };

  function playFbSound(ctx, kind) {
    if (!ctx || typeof ctx.playTone !== 'function') return;
    const play = ctx.playTone;
    if (kind === 'turn_start') {
      play(523.25, 0.1, 'triangle', 0.2, 0);
      play(783.99, 0.18, 'triangle', 0.22, 0.09);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'correct') {
      play(587.33, 0.09, 'sine', 0.22, 0);
      play(880, 0.18, 'sine', 0.24, 0.075);
      if (navigator.vibrate) navigator.vibrate(35);
    } else if (kind === 'pass') {
      play(350, 0.09, 'triangle', 0.15, 0);
      play(245, 0.14, 'triangle', 0.14, 0.075);
      if (navigator.vibrate) navigator.vibrate([22, 20, 22]);
    } else if (kind === 'tick') {
      play(780, 0.055, 'sine', 0.13, 0);
    } else if (kind === 'time_up') {
      play(440, 0.15, 'sawtooth', 0.18, 0);
      play(330, 0.17, 'sawtooth', 0.18, 0.15);
      play(233.08, 0.32, 'sawtooth', 0.2, 0.32);
      if (navigator.vibrate) navigator.vibrate([110, 55, 160]);
    } else if (kind === 'bowl_empty' || kind === 'game_over') {
      play(523.25, 0.1, 'triangle', 0.22, 0);
      play(659.25, 0.1, 'triangle', 0.22, 0.09);
      play(783.99, 0.12, 'triangle', 0.24, 0.18);
      play(1046.5, 0.32, 'sine', 0.26, 0.28);
      if (navigator.vibrate) navigator.vibrate([45, 30, 45, 30, 95]);
    }
  }

  function stopTimerLoop() {
    if (fb.timerInterval) {
      clearInterval(fb.timerInterval);
      fb.timerInterval = null;
    }
  }

  function ensureTimerLoop(ctx) {
    stopTimerLoop();
    const tick = () => {
      const st = ctx && ctx.state;
      const g = st && st.game;
      if (!g || g.gameType !== 'fishbowl' || g.phase !== 'turn_active' || !g.turnEndsAt) {
        stopTimerLoop();
        return;
      }
      const nowServer = Date.now() + (st.serverOffsetMs || 0);
      const totalMs = Math.max(
        1000,
        (Number(g.activeTurnDurationSec || g.nextTurnDurationSec || g.turnDuration) || 60) * 1000
      );
      const remMs = Math.max(0, g.turnEndsAt - nowServer);
      const sec = Math.max(0, Math.ceil(remMs / 1000));
      const pct = Math.max(0, Math.min(100, (remMs / totalMs) * 100));

      const timerEl = document.getElementById('fb-live-timer');
      if (timerEl) {
        const text = `⏱ ${ctx.toFarsiDigits(sec)}`;
        if (timerEl.textContent !== text) timerEl.textContent = text;
        timerEl.classList.toggle('urgent', sec <= 10);
      }

      const barEl = document.getElementById('fb-timer-fill');
      if (barEl) {
        barEl.style.width = `${pct.toFixed(1)}%`;
        barEl.classList.toggle('urgent', sec <= 10);
      }

      if (sec > 0 && sec <= 5 && fb.lastUrgentSecond !== sec) {
        fb.lastUrgentSecond = sec;
        playFbSound(ctx, 'tick');
      }
    };

    tick();
    fb.timerInterval = setInterval(tick, 150);
  }

  function cleanup() {
    stopTimerLoop();
    fb.renderedKey = null;
    fb.lastConnHtml = '';
    fb.lastLateJoinHtml = '';
    fb.lastUrgentSecond = null;
    fb.lastWordId = null;
    fb.lastEventAt = 0;
    fb.drafts = [];
    fb.wordsDrawerOpen = false;
    fb.lastRoundTurnKey = null;
  }

  function onStateUpdate(prevPhase, nextState, ctx, msg) {
    const g = nextState && nextState.game;
    if (!g || g.gameType !== 'fishbowl') {
      cleanup();
      return;
    }

    if (prevPhase !== g.phase) {
      if (g.phase === 'word_submission') {
        fb.drafts = [];
        fb.wordsDrawerOpen = false;
      }
      if (g.phase === 'turn_active') {
        fb.lastUrgentSecond = null;
        ensureTimerLoop(ctx);
      } else {
        stopTimerLoop();
      }
    } else if (g.phase === 'turn_active' && !fb.timerInterval) {
      ensureTimerLoop(ctx);
    }

    // Play local-only SFX on server-tagged fishbowl events (deduped by timestamp)
    const ev = msg && msg.fbEvent;
    if (ev && ev.at && ev.at !== fb.lastEventAt) {
      fb.lastEventAt = ev.at;
      if (ev.type === 'turn_start') {
        playFbSound(ctx, 'turn_start');
      } else if (ev.type === 'correct') {
        playFbSound(ctx, 'correct');
      } else if (ev.type === 'pass') {
        // Only play pass blip for active player so spectators aren't tipped off unnecessarily
        if (g.viewerIsActive) playFbSound(ctx, 'pass');
      } else if (ev.type === 'bowl_empty') {
        playFbSound(ctx, 'bowl_empty');
      } else if (ev.type === 'time_up') {
        playFbSound(ctx, 'time_up');
      } else if (ev.type === 'game_over') {
        playFbSound(ctx, 'game_over');
      }
    } else if (prevPhase !== g.phase) {
      if (prevPhase === 'turn_active' && g.phase === 'turn_summary') {
        playFbSound(ctx, g.turnEndedByEmptyBowl ? 'bowl_empty' : 'time_up');
      } else if (g.phase === 'game_over') {
        playFbSound(ctx, 'game_over');
      }
    }
  }

  // --- Shared UI Primitives ---
  function renderTopBar(ctx) {
    const connHtml = ctx.renderConnectionPill();
    fb.lastConnHtml = connHtml;
    return typeof ctx.renderRoomTopControls === 'function'
      ? ctx.renderRoomTopControls(`<span id="fb-conn-slot">${connHtml}</span>`)
      : '';
  }

  function renderLateJoinSlot(ctx) {
    const html = ctx.renderLateJoinOverlays();
    fb.lastLateJoinHtml = html;
    return `<div id="fb-late-join-slot">${html}</div>`;
  }

  function patchSharedChrome(ctx) {
    if (typeof ctx.patchHostSlot === 'function') {
      ctx.patchHostSlot(document);
    }

    const connSlot = document.getElementById('fb-conn-slot');
    if (connSlot) {
      const nextConnHtml = ctx.renderConnectionPill();
      if (nextConnHtml !== fb.lastConnHtml) {
        fb.lastConnHtml = nextConnHtml;
        connSlot.innerHTML = nextConnHtml;
      }
    }

    const lateJoinSlot = document.getElementById('fb-late-join-slot');
    if (lateJoinSlot) {
      const nextLateJoinHtml = ctx.renderLateJoinOverlays();
      if (nextLateJoinHtml !== fb.lastLateJoinHtml) {
        fb.lastLateJoinHtml = nextLateJoinHtml;
        lateJoinSlot.innerHTML = nextLateJoinHtml;
        ctx.bindLateJoinHandlers();
      }
    }
  }

  function renderScoreAndRoundHeader(g, ctx) {
    const { toFarsiDigits, escapeHtml } = ctx;
    const blueScore = (g.scores && g.scores.teams && g.scores.teams.blue) || 0;
    const redScore = (g.scores && g.scores.teams && g.scores.teams.red) || 0;
    const ri = g.roundInfo || {
      round: g.roundNumber || 1,
      emoji: '🗣️',
      titleFa: 'دور ۱ از ۳ — توضیح آزاد',
      ruleFa: '',
    };

    return `
      <div class="score-strip">
        <div class="team-score-pill blue ${g.activeTeam === 'blue' ? 'fb-active-team' : ''}">
          <span>🔵 تیم آبی</span>
          <span id="fb-team-score-blue" class="score-num">${toFarsiDigits(blueScore)}</span>
        </div>
        <div class="team-score-pill red ${g.activeTeam === 'red' ? 'fb-active-team' : ''}">
          <span>🔴 تیم قرمز</span>
          <span id="fb-team-score-red" class="score-num">${toFarsiDigits(redScore)}</span>
        </div>
      </div>

      <div class="fb-round-banner round-${g.roundNumber || 1}">
        <div class="fb-round-title">${escapeHtml(ri.emoji)} ${escapeHtml(ri.titleFa)}</div>
        <div class="fb-round-rule">${escapeHtml(ri.ruleFa)}</div>
      </div>
    `;
  }

  // --- Phase 1: word_submission (STRICT IN-PLACE PATCHING!) ---
  function renderSubmissionStatusList(g, ctx) {
    const { escapeHtml } = ctx;
    const list = Array.isArray(g.participants) ? g.participants : [];
    return list
      .map((p) => {
        const teamDot = p.team === 'blue' ? '🔵' : '🔴';
        const statusLabel = p.submitted
          ? '✅ آماده'
          : p.connected
          ? '✍️ در حال نوشتن...'
          : '🔌 آفلاین';
        return `
          <div class="fb-sub-chip ${p.submitted ? 'done' : ''} ${!p.connected ? 'offline' : ''}">
            <span>${teamDot} <span dir="ltr">@${escapeHtml(p.username)}</span></span>
            <span class="fb-sub-status">${statusLabel}</span>
          </div>
        `;
      })
      .join('');
  }

  function renderSubmissionCountText(g, ctx) {
    const { toFarsiDigits } = ctx;
    return `${toFarsiDigits(g.connectedSubmittedCount || 0)} از ${toFarsiDigits(
      g.connectedCount || 0
    )} نفر آماده • 🐠 ${toFarsiDigits(g.totalWordsInBowl || 0)} کلمه در تنگ`;
  }

  function renderHostForceStartHtml(g, isHost, ctx) {
    const { toFarsiDigits } = ctx;
    if (!isHost) return '';
    const hasWords = (g.totalWordsInBowl || 0) >= 1;
    return `
      <div class="fb-host-panel">
        <button
          id="btn-fb-force-start"
          type="button"
          class="btn btn-primary"
          ${hasWords ? '' : 'disabled'}
        >
          ▶️ شروع دور اول (با ${toFarsiDigits(g.totalWordsInBowl || 0)} کلمه فعلی)
        </button>
        <button id="btn-fb-sub-lobby" type="button" class="btn btn-danger btn-sm" style="width:100%; margin-top:8px;">
          برگشت به لابی
        </button>
      </div>
    `;
  }

  function bindHostForceStart(ctx) {
    const forceBtn = document.getElementById('btn-fb-force-start');
    if (forceBtn) {
      forceBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'fb_force_start_bowl' });
      });
    }
    const lobbyBtn = document.getElementById('btn-fb-sub-lobby');
    if (lobbyBtn) {
      lobbyBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'back_to_lobby' });
      });
    }
  }

  function patchWordSubmissionInPlace(g, isHost, ctx) {
    patchSharedChrome(ctx);

    const countEl = document.getElementById('fb-sub-count');
    if (countEl) {
      const txt = renderSubmissionCountText(g, ctx);
      if (countEl.textContent !== txt) countEl.textContent = txt;
    }

    const listEl = document.getElementById('fb-sub-list');
    if (listEl) {
      const html = renderSubmissionStatusList(g, ctx);
      if (listEl.innerHTML !== html) listEl.innerHTML = html;
    }

    const hostWrap = document.getElementById('fb-host-force-wrap');
    if (hostWrap) {
      const nextHtml = renderHostForceStartHtml(g, isHost, ctx);
      if (hostWrap.innerHTML !== nextHtml) {
        hostWrap.innerHTML = nextHtml;
        bindHostForceStart(ctx);
      }
    }
  }

  function renderWordSubmission(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const { toFarsiDigits, escapeHtml } = ctx;

    // Notice: key deliberately excludes submittedCount, participants, and isHost
    // so typing inputs NEVER unmount or lose iOS focus on ANY WS broadcast!
    const nextKey = [
      r.code || '',
      'word_submission',
      g.wordsPerPlayer || 3,
      Boolean(g.viewerIsParticipant),
      Boolean(g.viewerSubmitted),
    ].join(':');

    const existingRoot =
      container && typeof container.querySelector === 'function'
        ? container.querySelector('[data-fb-root]')
        : null;

    if (
      fb.renderedKey === nextKey &&
      existingRoot &&
      existingRoot.getAttribute('data-fb-root') === 'word_submission'
    ) {
      patchWordSubmissionInPlace(g, isHost, ctx);
      return;
    }

    fb.renderedKey = nextKey;

    const count = g.wordsPerPlayer || 3;
    while (fb.drafts.length < count) fb.drafts.push('');

    const inputFieldsHtml = Array.from({ length: count })
      .map(
        (_, i) => `
          <div class="fb-word-field">
            <label class="field-label" for="fb-word-input-${i}">
              کلمه ${toFarsiDigits(i + 1)} از ${toFarsiDigits(count)}
            </label>
            <input
              id="fb-word-input-${i}"
              class="input fb-word-input"
              type="text"
              maxlength="60"
              autocomplete="off"
              autocorrect="off"
              placeholder="مثلاً: قورمه‌سبزی، اصغر فرهادی، پنگوئن..."
              value="${escapeHtml(fb.drafts[i] || '')}"
              data-fb-word-idx="${i}"
            />
          </div>
        `
      )
      .join('');

    const myWords = Array.isArray(g.viewerSubmittedWords) ? g.viewerSubmittedWords : [];

    container.innerHTML = `
      <main class="screen" data-fb-root="word_submission">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}

        <div class="spotlight fb-bowl-hero">
          <div class="hero-badge">🐠 مرحله ۱: پر کردن تنگ ماهی</div>
          <h2>${toFarsiDigits(count)} کلمه یا عبارت بنویس!</h2>
          <p class="fb-hero-sub">
            اسم آدم معروف، غذا، فیلم، تکیه‌کلام یا هر چیز باحال! تکراری بودن کلمه‌ها هم ایرادی نداره — همه می‌رن تو یک تنگ مشترک!
          </p>
        </div>

        ${
          !g.viewerIsParticipant
            ? `
          <section class="card" style="text-align:center;">
            <div style="font-size:1.5rem; margin-bottom:6px;">👀</div>
            <div style="font-weight:800; color:#fde047;">
              بقیه دارن کلمه‌هاشون رو می‌نویسن — به محض پر شدن تنگ ماهی دور اول شروع می‌شه!
            </div>
          </section>
        `
            : g.viewerSubmitted
            ? `
          <section class="card fb-submitted-card">
            <div style="font-size:2rem; margin-bottom:6px;">✅</div>
            <h3 style="margin:0 0 6px; font-weight:900;">کلمه‌هات رفت تو تنگ ماهی!</h3>
            <p style="margin:0 0 12px; font-size:0.86rem; color:var(--text-muted);">
              منتظر بقیه دوستات بمون تا تنگ ماهی کامل پر بشه...
            </p>
            ${
              myWords.length > 0
                ? `
              <div class="fb-my-slips">
                ${myWords
                  .map((w) => `<span class="fb-slip-pill">🐠 ${escapeHtml(w)}</span>`)
                  .join('')}
              </div>
            `
                : ''
            }
          </section>
        `
            : `
          <section class="card fb-form-card">
            <form id="fb-words-form" novalidate>
              <div class="fb-inputs-stack">
                ${inputFieldsHtml}
              </div>
              <div style="height:14px;"></div>
              <button id="btn-fb-submit-words" type="submit" class="btn btn-green" style="min-height:56px; font-size:1.08rem;">
                🐠 ریختن در تنگ ماهی
              </button>
            </form>
          </section>
        `
        }

        <section class="card">
          <div class="card-title">
            <span>👥 وضعیت بازیکنان</span>
            <span id="fb-sub-count" class="hub-pill-live">${renderSubmissionCountText(g, ctx)}</span>
          </div>
          <div id="fb-sub-list" class="fb-sub-list">
            ${renderSubmissionStatusList(g, ctx)}
          </div>
        </section>

        <div id="fb-host-force-wrap">
          ${renderHostForceStartHtml(g, isHost, ctx)}
        </div>
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();
    bindHostForceStart(ctx);

    const form = document.getElementById('fb-words-form');
    if (form) {
      const inputs = Array.from(form.querySelectorAll('[data-fb-word-idx]'));
      inputs.forEach((inp, idx) => {
        inp.addEventListener('input', (e) => {
          fb.drafts[idx] = e.target.value;
        });
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (idx < inputs.length - 1) {
              inputs[idx + 1].focus();
            } else {
              form.requestSubmit ? form.requestSubmit() : submitFormWords();
            }
          }
        });
      });

      const submitFormWords = () => {
        const vals = inputs.map((inp) => inp.value.trim());
        const emptyIdx = vals.findIndex((v) => !v);
        if (emptyIdx !== -1) {
          ctx.showToast(`کلمه ${toFarsiDigits(emptyIdx + 1)} رو خالی گذاشتی!`);
          inputs[emptyIdx].focus();
          return;
        }
        const tooLongIdx = vals.findIndex((v) => v.length > 60);
        if (tooLongIdx !== -1) {
          ctx.showToast(`کلمه ${toFarsiDigits(tooLongIdx + 1)} خیلی طولانیه (حداکثر ۶۰ کاراکتر)!`);
          inputs[tooLongIdx].focus();
          return;
        }
        ctx.ensureAudio();
        ctx.sendWS({ type: 'fb_submit_words', words: vals });
      };

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        submitFormWords();
      });
    }
  }

  // --- Phase 2: turn_ready ---
  function renderTurnReady(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const isActiveMe = Boolean(g.viewerIsActive);
    const { toFarsiDigits, escapeHtml, getHostUsername } = ctx;

    const upcomingDur = Number(g.nextTurnDurationSec || g.turnDuration) || 60;
    const isCarryOver = Boolean(g.isCarryOverTurn);

    fb.renderedKey = [
      r.code || '',
      'turn_ready',
      g.roundNumber,
      g.activePlayerId || '',
      isHost,
      isCarryOver,
      upcomingDur,
    ].join(':');

    const teamLabel = g.activeTeam === 'blue' ? '🔵 تیم آبی' : '🔴 تیم قرمز';
    const teamClass = g.activeTeam === 'blue' ? 'blue' : 'red';
    const activeOffline = !g.activePlayerConnected;

    container.innerHTML = `
      <main class="screen" data-fb-root="turn_ready">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderScoreAndRoundHeader(g, ctx)}

        <div class="fb-bowl-counter-row">
          <span class="pill fb-bowl-pill">🐠 ${toFarsiDigits(g.remainingInBowl)} از ${toFarsiDigits(g.totalWordsInBowl)} کلمه در تنگ</span>
          <span class="pill ${isCarryOver ? 'fb-carry-pill' : ''}">⏱ ${toFarsiDigits(upcomingDur)} ثانیه</span>
        </div>

        <div class="spotlight ${teamClass}">
          <div class="hero-badge" style="margin-bottom:8px;">${teamLabel}</div>
          ${
            isCarryOver
              ? '<div class="fb-carry-badge">⚡ ادامه زمان باقی‌مانده از دور قبل!</div>'
              : ''
          }
          <h2>
            ${
              isActiveMe
                ? 'نوبت خودته! 🐠'
                : `نوبت <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span>`
            }
          </h2>
          <p class="fb-hero-sub">
            ${
              isActiveMe
                ? 'گوشی رو طوری دستت بگیر که بقیه صفحه رو نبینن! هر کلمه رو تیم خودت درست حدس زد دکمه سبز رو بزن.'
                : activeOffline
                ? `⚠️ @${escapeHtml(g.activePlayerUsername || '')} الان آفلاینه — میزبان (@${escapeHtml(getHostUsername())}) می‌تونه نوبتش رو رد کنه.`
                : 'آماده باش! فقط هم‌تیمی‌ها حدس می‌زنن و تیم مقابل حواسش به رعایت قانون این دوره.'
            }
          </p>
        </div>

        ${
          isActiveMe
            ? `
          <button id="btn-fb-start-turn" type="button" class="btn btn-green" style="min-height: 62px; font-size: 1.16rem;">
            ${
              isCarryOver
                ? `▶️ ادامه نوبت (${toFarsiDigits(upcomingDur)} ثانیه)`
                : `▶️ شروع نوبت (${toFarsiDigits(upcomingDur)} ثانیه)`
            }
          </button>
        `
            : `
          <div class="card" style="text-align:center; font-weight:700; color:#fde047;">
            ⏳ منتظریم <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> دکمه شروع نوبت رو بزنه...
          </div>
        `
        }

        ${
          isHost
            ? `
          <div class="row" style="flex-wrap:wrap;">
            ${
              !isActiveMe && activeOffline
                ? '<button id="btn-fb-host-start" type="button" class="btn btn-primary btn-sm grow">▶️ شروع (میزبان)</button>'
                : ''
            }
            <button id="btn-fb-skip-turn" type="button" class="btn btn-secondary btn-sm grow">
              ⏭️ رد کردن این نفر
            </button>
            <button id="btn-fb-lobby" type="button" class="btn btn-danger btn-sm">
              لابی
            </button>
          </div>
        `
            : ''
        }
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();

    const startBtn = document.getElementById('btn-fb-start-turn');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'fb_start_turn' });
      });
    }
    const hostStartBtn = document.getElementById('btn-fb-host-start');
    if (hostStartBtn) {
      hostStartBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'fb_start_turn' });
      });
    }
    const skipBtn = document.getElementById('btn-fb-skip-turn');
    if (skipBtn) {
      skipBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'fb_skip_turn' });
      });
    }
    const lobbyBtn = document.getElementById('btn-fb-lobby');
    if (lobbyBtn) {
      lobbyBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'back_to_lobby' });
      });
    }
  }

  // --- Phase 3: turn_active (IN-PLACE PATCHING FOR ZERO FLICKER!) ---
  function renderGuessedLogHtml(g, ctx) {
    const { escapeHtml } = ctx;
    const list = Array.isArray(g.turnHistory) ? g.turnHistory : [];
    if (list.length === 0) {
      return '<p class="fb-empty-log">هنوز کلمه‌ای در این نوبت حدس زده نشده...</p>';
    }
    return `
      <div class="word-log">
        ${[...list]
          .reverse()
          .map(
            (item) => `
          <div class="word-log-item correct">
            <span>${escapeHtml(item.text)}</span>
            <span>✅ درست</span>
          </div>`
          )
          .join('')}
      </div>
    `;
  }

  function patchTurnActiveInPlace(g, ctx) {
    patchSharedChrome(ctx);
    const { toFarsiDigits } = ctx;

    const blueEl = document.getElementById('fb-team-score-blue');
    if (blueEl) blueEl.textContent = toFarsiDigits((g.scores && g.scores.teams && g.scores.teams.blue) || 0);
    const redEl = document.getElementById('fb-team-score-red');
    if (redEl) redEl.textContent = toFarsiDigits((g.scores && g.scores.teams && g.scores.teams.red) || 0);

    const bowlEl = document.getElementById('fb-bowl-count');
    if (bowlEl) {
      const remTxt = `🐠 ${toFarsiDigits(g.remainingInBowl)} کلمه دیگه تو تنگ`;
      if (bowlEl.textContent !== remTxt) bowlEl.textContent = remTxt;
    }

    const scoreEl = document.getElementById('fb-turn-score');
    if (scoreEl) {
      const scTxt = `✅ ${toFarsiDigits(g.turnCorrectCount || 0)}`;
      if (scoreEl.textContent !== scTxt) scoreEl.textContent = scTxt;
    }

    const wordEl = document.getElementById('fb-current-word');
    if (wordEl && g.viewerIsActive) {
      const nextWordId = g.currentWord ? g.currentWord.id : null;
      const nextWordText = g.currentWord ? g.currentWord.text : '...';
      if (wordEl.textContent !== nextWordText) {
        wordEl.textContent = nextWordText;
      }
      if (nextWordId && nextWordId !== fb.lastWordId) {
        fb.lastWordId = nextWordId;
        wordEl.classList.remove('fb-word-pop');
        void wordEl.offsetWidth;
        wordEl.classList.add('fb-word-pop');
      }
    }

    const passBtn = document.getElementById('btn-fb-pass');
    if (passBtn) {
      passBtn.disabled = !g.canPassCurrent;
      const passLabel = g.canPassCurrent
        ? '⏭️ رد کردن (برگشت به تنگ)'
        : '⏭️ آخرین کلمه تنگه!';
      if (passBtn.textContent.trim() !== passLabel) {
        passBtn.textContent = passLabel;
      }
    }

    const logEl = document.getElementById('fb-guessed-log');
    if (logEl) {
      const html = renderGuessedLogHtml(g, ctx);
      if (logEl.innerHTML !== html) logEl.innerHTML = html;
    }
  }

  function renderTurnActive(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const isActiveMe = Boolean(g.viewerIsActive);
    const { toFarsiDigits, escapeHtml } = ctx;

    const nextKey = [
      r.code || '',
      'turn_active',
      g.roundNumber,
      g.activePlayerId || '',
      g.activeTeam || '',
      isActiveMe,
      isHost,
    ].join(':');

    const existingRoot =
      container && typeof container.querySelector === 'function'
        ? container.querySelector('[data-fb-root]')
        : null;

    if (
      fb.renderedKey === nextKey &&
      existingRoot &&
      existingRoot.getAttribute('data-fb-root') === 'turn_active'
    ) {
      patchTurnActiveInPlace(g, ctx);
      return;
    }

    fb.renderedKey = nextKey;
    fb.lastWordId = g.currentWord ? g.currentWord.id : null;

    const nowServer = Date.now() + (ctx.state.serverOffsetMs || 0);
    const remSec = g.turnEndsAt ? Math.max(0, Math.ceil((g.turnEndsAt - nowServer) / 1000)) : 0;
    const me = (r.players || []).find((p) => p.id === ctx.state.you);
    const isTeammate = Boolean(me && me.team === g.activeTeam);
    const teamClass = g.activeTeam === 'blue' ? 'blue' : 'red';
    const teamLabel = g.activeTeam === 'blue' ? '🔵 تیم آبی' : '🔴 تیم قرمز';

    container.innerHTML = `
      <main class="screen" data-fb-root="turn_active">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderScoreAndRoundHeader(g, ctx)}

        <div class="fb-timer-card">
          <div class="row" style="justify-content:space-between; align-items:center;">
            <span id="fb-turn-score" class="pill fb-turn-score-pill">✅ ${toFarsiDigits(g.turnCorrectCount || 0)}</span>
            <span id="fb-live-timer" class="pill timer-pill ${remSec <= 10 ? 'urgent' : ''}">⏱ ${toFarsiDigits(remSec)}</span>
            <span id="fb-bowl-count" class="pill fb-bowl-pill">🐠 ${toFarsiDigits(g.remainingInBowl)} کلمه دیگه تو تنگ</span>
          </div>
          <div class="fb-timer-track">
            <div id="fb-timer-fill" class="fb-timer-fill ${remSec <= 10 ? 'urgent' : ''}" style="width:100%;"></div>
          </div>
        </div>

        ${
          isActiveMe
            ? `
          <section class="fb-word-stage ${teamClass}">
            <div class="fb-privacy-pill">🤫 فقط تو این کلمه رو می‌بینی — صفحه رو قایم کن!</div>
            <div id="fb-current-word" class="fb-current-word fb-word-pop">
              ${escapeHtml(g.currentWord ? g.currentWord.text : '...')}
            </div>
          </section>

          <div class="fb-action-stack">
            <button id="btn-fb-correct" type="button" class="btn btn-green fb-btn-correct">
              ✅ درست گفتن! (+۱ امتیاز)
            </button>
            ${
              g.allowPass
                ? `
              <button
                id="btn-fb-pass"
                type="button"
                class="btn btn-accent fb-btn-pass"
                ${g.canPassCurrent ? '' : 'disabled'}
              >
                ${g.canPassCurrent ? '⏭️ رد کردن (برگشت به تنگ)' : '⏭️ آخرین کلمه تنگه!'}
              </button>
            `
                : ''
            }
            <button id="btn-fb-end-turn" type="button" class="btn btn-secondary btn-sm" style="width:100%;">
              ⏹️ پایان زودتر نوبت
            </button>
          </div>
        `
            : `
          <div class="spotlight ${teamClass}">
            <div class="hero-badge" style="margin-bottom:6px;">${teamLabel}</div>
            <h2>
              ${
                isTeammate
                  ? `📣 حدس بزن! <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> داره توضیح می‌ده!`
                  : `👀 نوبت <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span>`
              }
            </h2>
            <p class="fb-hero-sub">
              ${
                isTeammate
                  ? 'با سرعت حدس بزن تا کلمه‌های بیشتری از تنگ ماهی خالی کنین!'
                  : 'حواست باشه که قانون این دور دقیق رعایت بشه!'
              }
            </p>
          </div>

          <section class="card">
            <div class="card-title">
              <span>📋 کلمه‌های حدس‌زده‌شده در این نوبت</span>
            </div>
            <div id="fb-guessed-log">
              ${renderGuessedLogHtml(g, ctx)}
            </div>
          </section>

          ${
            isHost
              ? `
            <button id="btn-fb-host-end" type="button" class="btn btn-danger btn-sm" style="width:100%;">
              ⏹️ پایان زودتر نوبت (میزبان)
            </button>
          `
              : ''
          }
        `
        }
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();
    ensureTimerLoop(ctx);

    const correctBtn = document.getElementById('btn-fb-correct');
    if (correctBtn) {
      correctBtn.addEventListener('click', () => {
        ctx.ensureAudio();
        ctx.sendWS({ type: 'fb_word_action', action: 'correct' });
      });
    }

    const passBtn = document.getElementById('btn-fb-pass');
    if (passBtn) {
      passBtn.addEventListener('click', () => {
        if (passBtn.disabled) return;
        ctx.ensureAudio();
        ctx.sendWS({ type: 'fb_word_action', action: 'pass' });
      });
    }

    const endBtn = document.getElementById('btn-fb-end-turn') || document.getElementById('btn-fb-host-end');
    if (endBtn) {
      endBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'fb_end_turn' });
      });
    }
  }

  // --- Phase 4: turn_summary ---
  function renderTurnSummary(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const canControl = isHost || Boolean(g.viewerIsActive);
    const { toFarsiDigits, escapeHtml, getHostUsername } = ctx;

    fb.renderedKey = [r.code || '', 'turn_summary', g.roundNumber, g.activePlayerId || '', isHost].join(':');

    const bowlEmpty = (g.remainingInBowl || 0) === 0;
    const carrySec = Number(g.carryOverSeconds) || 0;
    const hasCarryOver = Boolean(
      bowlEmpty && g.turnEndedByEmptyBowl && g.roundNumber < 3 && carrySec >= 3
    );
    const teamName = g.activeTeam === 'blue' ? 'تیم آبی 🔵' : 'تیم قرمز 🔴';
    const teamClass = g.activeTeam === 'blue' ? 'blue' : 'red';
    const guessed = Array.isArray(g.turnHistory) ? g.turnHistory : [];
    const nextBtnLabel = !bowlEmpty
      ? '⬅️ نوبت نفر بعدی'
      : g.roundNumber < 3
      ? hasCarryOver
        ? `🐠 ریختن کلمه‌ها برای دور ${toFarsiDigits(g.roundNumber + 1)} (ادامه ${toFarsiDigits(carrySec)} ثانیه)`
        : `🐠 ریختن کلمه‌ها برای دور ${toFarsiDigits(g.roundNumber + 1)} از ۳`
      : '🏆 دیدن نتیجه نهایی';

    container.innerHTML = `
      <main class="screen" data-fb-root="turn_summary">
        ${renderTopBar(ctx)}
        ${renderLateJoinSlot(ctx)}
        ${renderScoreAndRoundHeader(g, ctx)}

        <div class="spotlight ${teamClass}">
          <div style="font-size:2.3rem;">${bowlEmpty ? '🎉' : '⏱️'}</div>
          <h2>
            ${
              bowlEmpty
                ? `تنگ ماهی خالی شد! پایان دور ${toFarsiDigits(g.roundNumber)} از ۳!`
                : `پایان نوبت <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span>!`
            }
          </h2>
          <p class="fb-summary-score">
            +${toFarsiDigits(g.turnCorrectCount || 0)} امتیاز برای ${teamName}
          </p>
          ${
            hasCarryOver
              ? `
            <div class="fb-carry-callout">
              ⏱️ ${toFarsiDigits(carrySec)} ثانیه از زمانت موند — دور بعدی رو خودت با همین زمان باقی‌مانده ادامه می‌دی!
            </div>
          `
              : ''
          }
          <div class="fb-summary-bowl-note">
            ${
              bowlEmpty
                ? g.roundNumber < 3
                  ? `🐠 همه ${toFarsiDigits(g.totalWordsInBowl)} کلمه دوباره می‌رن تو تنگ برای دور بعدی!`
                  : '🏆 هر ۳ دور تموم شد! آماده اعلام قهرمان باشین!'
                : `🐠 ${toFarsiDigits(g.remainingInBowl)} کلمه دیگه تو تنگ مونده`
            }
          </div>
        </div>

        <section class="card">
          <div class="card-title">
            <span>✅ کلمه‌های حدس‌زده‌شده این نوبت</span>
            <span class="hub-pill-live">${toFarsiDigits(guessed.length)} کلمه</span>
          </div>
          ${
            guessed.length === 0
              ? '<p style="margin:0; color:var(--text-muted); font-size:0.9rem;">این نوبت کلمه‌ای ثبت نشد.</p>'
              : `
            ${
              canControl
                ? '<p class="edit-hint">اشتباه ثبت شد؟ روی هر کلمه بزن تا امتیازش کم بشه و برگرده تو تنگ ماهی ↩️</p>'
                : ''
            }
            <div class="word-log">
              ${guessed
                .map((item) =>
                  canControl
                    ? `
                  <button type="button" class="word-log-item editable correct" data-fb-undo="${escapeHtml(item.id)}">
                    <span>${escapeHtml(item.text)}</span>
                    <span class="word-toggle-pill">✅ درست • بازگشت ↩️</span>
                  </button>`
                    : `
                  <div class="word-log-item correct">
                    <span>${escapeHtml(item.text)}</span>
                    <span>✅ درست</span>
                  </div>`
                )
                .join('')}
            </div>
          `
          }
        </section>

        ${
          canControl
            ? `
          <button id="btn-fb-next-turn" type="button" class="btn btn-primary" style="min-height:58px; font-size:1.12rem;">
            ${nextBtnLabel}
          </button>
        `
            : `
          <div class="card" style="text-align:center; font-weight:700; color:#fde047;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) یا <span dir="ltr">@${escapeHtml(g.activePlayerUsername || '')}</span> برای ادامه...
          </div>
        `
        }
      </main>
    `;

    ctx.bindRoomTopControls();
    ctx.bindLateJoinHandlers();

    if (canControl) {
      document.querySelectorAll('[data-fb-undo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const wordId = btn.dataset.fbUndo;
          if (!wordId) return;
          ctx.sendWS({ type: 'fb_undo_word', wordId });
        });
      });

      const nextBtn = document.getElementById('btn-fb-next-turn');
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          ctx.ensureAudio();
          ctx.sendWS({ type: 'fb_next_turn' });
        });
      }
    }
  }

  // --- Phase 5: game_over ---
  function renderGameOver(container, ctx) {
    const r = ctx.state.room;
    const g = ctx.state.game;
    const isHost = ctx.state.you === r.hostId;
    const { toFarsiDigits, escapeHtml, getHostUsername } = ctx;

    fb.renderedKey = [r.code || '', 'game_over', isHost, fb.wordsDrawerOpen].join(':');

    const blue = (g.scores && g.scores.teams && g.scores.teams.blue) || 0;
    const red = (g.scores && g.scores.teams && g.scores.teams.red) || 0;
    const rt = (g.scores && g.scores.roundTeams) || {
      1: { blue: 0, red: 0 },
      2: { blue: 0, red: 0 },
      3: { blue: 0, red: 0 },
    };

    let winnerTitle = '🤝 بازی مساوی شد!';
    let winnerClass = '';
    if (g.winnerTeam === 'blue') {
      winnerTitle = '🔵 تیم آبی برنده شد!';
      winnerClass = 'blue';
    } else if (g.winnerTeam === 'red') {
      winnerTitle = '🔴 تیم قرمز برنده شد!';
      winnerClass = 'red';
    }

    const participants = Array.isArray(g.participants) ? [...g.participants] : [];
    const sortedPlayers = participants.sort((a, b) => (b.score || 0) - (a.score || 0));
    const topScore = sortedPlayers.length > 0 ? sortedPlayers[0].score || 0 : 0;
    const mvps = topScore > 0 ? sortedPlayers.filter((p) => (p.score || 0) === topScore) : [];
    const allWords = Array.isArray(g.allWords) ? g.allWords : [];

    const roundRows = [
      { num: 1, label: '🗣️ دور ۱ • توضیح آزاد' },
      { num: 2, label: '☝️ دور ۲ • فقط ۱ کلمه' },
      { num: 3, label: '🎭 دور ۳ • پانتومیم' },
    ];

    container.innerHTML = `
      <main class="screen" data-fb-root="game_over">
        ${renderTopBar(ctx)}

        <div class="spotlight ${winnerClass}">
          <div style="font-size:2.9rem;">🏆</div>
          <h2>${winnerTitle}</h2>
          <p style="margin:6px 0 0; font-size:1.15rem; font-weight:900; color:#fde047;">
            🔵 آبی ${toFarsiDigits(blue)} — ${toFarsiDigits(red)} قرمز 🔴
          </p>
        </div>

        <section class="card">
          <div class="card-title">📊 امتیاز به تفکیک هر دور</div>
          <div class="fb-round-table">
            <div class="fb-rt-head">
              <span>دور</span>
              <span style="color:#93c5fd;">🔵 آبی</span>
              <span style="color:#fda4af;">🔴 قرمز</span>
            </div>
            ${roundRows
              .map((row) => {
                const b = (rt[row.num] && rt[row.num].blue) || 0;
                const rd = (rt[row.num] && rt[row.num].red) || 0;
                return `
                  <div class="fb-rt-row">
                    <span>${row.label}</span>
                    <span class="fb-rt-num blue">${toFarsiDigits(b)}</span>
                    <span class="fb-rt-num red">${toFarsiDigits(rd)}</span>
                  </div>
                `;
              })
              .join('')}
            <div class="fb-rt-row total">
              <span>🏆 مجموع کل</span>
              <span class="fb-rt-num blue">${toFarsiDigits(blue)}</span>
              <span class="fb-rt-num red">${toFarsiDigits(red)}</span>
            </div>
          </div>
        </section>

        ${
          mvps.length > 0
            ? `
          <section class="card fb-mvp-card">
            <div style="font-size:0.84rem; color:#fde68a; font-weight:800;">⭐ ستاره تنگ ماهی (MVP)</div>
            <div style="font-size:1.14rem; font-weight:900; margin-top:4px;">
              ${mvps
                .map((p) => `${p.team === 'blue' ? '🔵' : '🔴'} <span dir="ltr">@${escapeHtml(p.username)}</span>`)
                .join(' و ')}
              — ${toFarsiDigits(topScore)} کلمه!
            </div>
          </section>
        `
            : ''
        }

        <section class="card">
          <div class="card-title">🏅 جدول امتیاز بازیکنان</div>
          ${sortedPlayers
            .map((p, idx) => {
              const teamDot = p.team === 'blue' ? '🔵 ' : '🔴 ';
              return `
                <div class="rank-row ${idx === 0 && topScore > 0 ? 'first' : ''}">
                  <span>
                    ${idx === 0 && topScore > 0 ? '🥇 ' : `${toFarsiDigits(idx + 1)}. `}${teamDot}<span dir="ltr">@${escapeHtml(p.username)}</span>
                  </span>
                  <span>${toFarsiDigits(p.score || 0)} کلمه</span>
                </div>
              `;
            })
            .join('')}
        </section>

        <section class="card">
          <button id="btn-fb-toggle-words" type="button" class="fb-drawer-toggle">
            <span>🐠 همه کلمه‌های تنگ ماهی (${toFarsiDigits(allWords.length)} کلمه)</span>
            <span>${fb.wordsDrawerOpen ? '▲ بستن' : '▼ نمایش'}</span>
          </button>
          ${
            fb.wordsDrawerOpen
              ? `
            <div class="fb-all-words-list">
              ${allWords
                .map(
                  (w) => `
                <div class="fb-all-word-item">
                  <span class="fb-all-word-text">${escapeHtml(w.text)}</span>
                  <span class="fb-all-word-author">
                    ${w.authorTeam === 'blue' ? '🔵' : '🔴'} <span dir="ltr">@${escapeHtml(w.authorUsername)}</span>
                  </span>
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
          isHost
            ? `
          <button id="btn-fb-play-again" type="button" class="btn btn-green">
            🔄 برگشت به اتاق (بازی دوباره)
          </button>
        `
            : `
          <div class="card" style="text-align:center; color:#cbd5e1; font-weight:700;">
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) برای شروع دور جدید...
          </div>
        `
        }
        <button id="btn-fb-leave-end" type="button" class="btn btn-secondary">
          🏠 صفحه اصلی
        </button>
      </main>
    `;

    ctx.bindRoomTopControls();

    const toggleDrawerBtn = document.getElementById('btn-fb-toggle-words');
    if (toggleDrawerBtn) {
      toggleDrawerBtn.addEventListener('click', () => {
        fb.wordsDrawerOpen = !fb.wordsDrawerOpen;
        renderGameOver(container, ctx);
      });
    }

    const playAgainBtn = document.getElementById('btn-fb-play-again');
    if (playAgainBtn) {
      playAgainBtn.addEventListener('click', () => {
        ctx.sendWS({ type: 'back_to_lobby' });
      });
    }

    const leaveBtn = document.getElementById('btn-fb-leave-end');
    if (leaveBtn) {
      leaveBtn.addEventListener('click', () => ctx.leaveToHome());
    }
  }

  function render(container, ctx) {
    const g = ctx && ctx.state && ctx.state.game;
    if (!g) return;
    if (g.phase === 'word_submission') return renderWordSubmission(container, ctx);
    if (g.phase === 'turn_ready') return renderTurnReady(container, ctx);
    if (g.phase === 'turn_active') return renderTurnActive(container, ctx);
    if (g.phase === 'turn_summary') return renderTurnSummary(container, ctx);
    if (g.phase === 'game_over') return renderGameOver(container, ctx);
  }

  window.FishbowlUI = {
    render,
    onStateUpdate,
    cleanup,
  };
})();
