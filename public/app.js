(() => {
  const $app = document.getElementById('app');
  const $toast = document.getElementById('toast');

  // --- Persistent Identity & Preferences ---
  let playerId = sessionStorage.getItem('gg_playerId');
  if (!playerId) {
    playerId = Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);
    sessionStorage.setItem('gg_playerId', playerId);
  }

  const savedName = localStorage.getItem('gg_name') || '';
  const urlParams = new URLSearchParams(window.location.search);
  const initialRoomParam = (urlParams.get('room') || '').replace(/\D/g, '').slice(0, 5);

  const state = {
    view: 'home', // 'home' | 'solo_setup' | 'solo_countdown' | 'solo_active' | 'solo_summary' | 'room'
    name: savedName,
    joinCode: initialRoomParam,
    categories: [],
    games: [],
    connected: false,
    ws: null,
    reconnectTimer: null,
    serverOffsetMs: 0,
    room: null,
    game: null,
    you: playerId,
    invertTilt: localStorage.getItem('gg_invertTilt') === '1',
    sensorStatus: 'idle', // idle | active | unsupported | denied
    flashType: null, // 'correct' | 'pass' | null
    flashTimer: null,
    lastCountdownBeep: null,
    lastUrgentSecond: null,
    // Solo quick mode state
    solo: {
      category: 'food',
      duration: 60,
      words: [],
      currentWord: null,
      history: [],
      countdownEndsAt: null,
      turnEndsAt: null,
      countdownTimer: null,
      turnTimer: null,
      lastActionAt: 0,
    },
  };

  // --- Toast Helper ---
  let toastTimeout = null;
  function showToast(msg) {
    $toast.textContent = msg;
    $toast.classList.remove('hidden');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => $toast.classList.add('hidden'), 2600);
  }

  // --- Web Audio SFX Engine (Zero external audio files) ---
  let audioCtx = null;
  function ensureAudio() {
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) audioCtx = new Ctx();
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
    } catch (_) {}
  }

  function playTone(freq, duration = 0.12, type = 'sine', volume = 0.22, delay = 0) {
    try {
      ensureAudio();
      if (!audioCtx) return;
      const now = audioCtx.currentTime + delay;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch (_) {}
  }

  const sfx = {
    countdown(n) {
      playTone(n === 0 ? 880 : 520, n === 0 ? 0.22 : 0.12, 'triangle', 0.22);
    },
    correct() {
      playTone(587.33, 0.11, 'sine', 0.24, 0);
      playTone(880, 0.2, 'sine', 0.24, 0.09);
      if (navigator.vibrate) navigator.vibrate(45);
    },
    pass() {
      playTone(340, 0.12, 'sawtooth', 0.15, 0);
      playTone(230, 0.18, 'sawtooth', 0.14, 0.1);
      if (navigator.vibrate) navigator.vibrate([30, 30, 30]);
    },
    tick() {
      playTone(760, 0.05, 'sine', 0.12);
    },
    timeUp() {
      playTone(440, 0.16, 'sawtooth', 0.2, 0);
      playTone(330, 0.18, 'sawtooth', 0.2, 0.16);
      playTone(240, 0.35, 'sawtooth', 0.22, 0.34);
      if (navigator.vibrate) navigator.vibrate([120, 60, 180]);
    },
  };

  // --- Screen Wake Lock ---
  let wakeLock = null;
  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
  }
  function releaseWakeLock() {
    try {
      if (wakeLock) {
        wakeLock.release();
        wakeLock = null;
      }
    } catch (_) {}
  }

  // --- Screen Orientation Lock & Cross-Browser Viewport Sizing for Forehead Mode ---
  let wantLandscape = false;
  let wasForeheadMode = false;

  function updateForeheadViewport() {
    const vv = window.visualViewport;
    const useVV = vv && Math.abs((vv.scale || 1) - 1) < 0.05;
    const vpW = Math.round(
      (useVV ? vv.width : window.innerWidth) || document.documentElement.clientWidth || 390
    );
    const vpH = Math.round(
      (useVV ? vv.height : window.innerHeight) || document.documentElement.clientHeight || 844
    );
    const isPortrait = vpH > vpW;
    const longSide = Math.max(vpW, vpH);
    const shortSide = Math.min(vpW, vpH);

    const root = document.documentElement;
    root.style.setProperty('--fh-w', `${longSide}px`);
    root.style.setProperty('--fh-h', `${shortSide}px`);
    root.classList.toggle('fh-portrait', isPortrait);
    root.classList.toggle('fh-landscape', !isPortrait);
  }

  window.addEventListener('resize', updateForeheadViewport, { passive: true });
  window.addEventListener(
    'orientationchange',
    () => {
      updateForeheadViewport();
      setTimeout(updateForeheadViewport, 120);
      setTimeout(updateForeheadViewport, 350);
    },
    { passive: true }
  );
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateForeheadViewport, { passive: true });
  }

  async function lockLandscape() {
    wantLandscape = true;
    try {
      if (screen.orientation && typeof screen.orientation.lock === 'function') {
        await screen.orientation.lock('landscape');
        if (!wantLandscape && typeof screen.orientation.unlock === 'function') {
          screen.orientation.unlock();
        }
        updateForeheadViewport();
      }
    } catch (_) {
      // iOS Safari / non-fullscreen mobile browsers may reject lock; CSS 90deg fallback handles landscape layout
    }
  }
  function unlockLandscape() {
    if (!wantLandscape) return;
    wantLandscape = false;
    try {
      if (screen.orientation && typeof screen.orientation.unlock === 'function') {
        screen.orientation.unlock();
      }
    } catch (_) {}
  }
  function isForeheadMode() {
    if (state.view === 'solo_countdown' || state.view === 'solo_active') return true;
    if (
      state.view === 'room' &&
      state.game &&
      state.game.activePlayerId === state.you &&
      (state.game.phase === 'turn_countdown' || state.game.phase === 'turn_active')
    ) {
      return true;
    }
    return false;
  }
  function syncForeheadOrientation() {
    const active = isForeheadMode();
    document.documentElement.classList.toggle('forehead-active', active);
    document.body.classList.toggle('forehead-active', active);
    if (active) {
      if (!wasForeheadMode) {
        window.scrollTo(0, 0);
      }
      updateForeheadViewport();
      lockLandscape();
    } else {
      unlockLandscape();
    }
    wasForeheadMode = active;
  }

  // --- Gyroscope / Accelerometer Forehead Tilt Controller ---
  const isIOS =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const tilt = {
    listening: false,
    armed: true,
    smoothedZ: 0,
    cooldownUntil: 0,
    onAction: null,
    handler: null,

    async requestPermission() {
      if (typeof DeviceMotionEvent === 'undefined') {
        state.sensorStatus = 'unsupported';
        return false;
      }
      if (typeof DeviceMotionEvent.requestPermission === 'function') {
        try {
          const res = await DeviceMotionEvent.requestPermission();
          if (res === 'granted') {
            state.sensorStatus = 'active';
            return true;
          }
          state.sensorStatus = 'denied';
          showToast('اجازه سنسور حرکتی داده نشد؛ در بازی گروهی دوستان می‌تونن از گوشی خودشون ثبت کنن');
          return false;
        } catch (_) {
          state.sensorStatus = 'denied';
          return false;
        }
      }
      state.sensorStatus = 'active';
      return true;
    },

    start(callback) {
      this.stop();
      this.onAction = callback;
      this.armed = false; // Wait until held upright or brief settle
      this.smoothedZ = 0;
      this.cooldownUntil = Date.now() + 550;

      if (typeof DeviceMotionEvent === 'undefined') {
        state.sensorStatus = 'unsupported';
        return;
      }

      this.handler = (event) => {
        const acc = event.accelerationIncludingGravity;
        if (!acc || typeof acc.z !== 'number') return;

        // Normalize so positive = tilted DOWN toward floor (Correct), negative = tilted UP toward ceiling (Pass)
        let sign = isIOS ? 1 : -1;
        if (state.invertTilt) sign *= -1;

        const val = acc.z * sign;
        this.smoothedZ = this.smoothedZ * 0.6 + val * 0.4;

        const now = Date.now();
        if (now < this.cooldownUntil) return;

        if (!this.armed) {
          if (Math.abs(this.smoothedZ) < 3.8) {
            this.armed = true;
          }
          return;
        }

        if (this.smoothedZ > 6.3) {
          this.armed = false;
          this.cooldownUntil = now + 750;
          if (this.onAction) this.onAction('correct');
        } else if (this.smoothedZ < -6.3) {
          this.armed = false;
          this.cooldownUntil = now + 750;
          if (this.onAction) this.onAction('pass');
        }
      };

      window.addEventListener('devicemotion', this.handler, true);
      this.listening = true;
    },

    stop() {
      if (this.handler) {
        window.removeEventListener('devicemotion', this.handler, true);
        this.handler = null;
      }
      this.listening = false;
      this.onAction = null;
    },
  };

  // --- Visual Flash ---
  function triggerFlash(action) {
    state.flashType = action;
    clearTimeout(state.flashTimer);
    if (action === 'correct') sfx.correct();
    else sfx.pass();

    const screenEl = document.querySelector('.forehead-screen');
    if (screenEl) {
      screenEl.classList.remove('flash-correct', 'flash-pass');
      screenEl.classList.add(action === 'correct' ? 'flash-correct' : 'flash-pass');
      const wordEl = screenEl.querySelector('.forehead-word');
      if (wordEl) {
        wordEl.textContent = action === 'correct' ? '✅ درست!' : '⏭️ رد شد!';
      }
    }

    state.flashTimer = setTimeout(() => {
      state.flashType = null;
      render();
    }, 460);
  }

  // --- WebSocket Connection & Auto-Reconnect ---
  function connectWS(onOpenCallback) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      if (onOpenCallback) onOpenCallback();
      return;
    }
    if (state.ws && state.ws.readyState === WebSocket.CONNECTING) {
      if (onOpenCallback) state.ws.addEventListener('open', onOpenCallback, { once: true });
      return;
    }

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}`);
    state.ws = ws;

    ws.addEventListener('open', () => {
      state.connected = true;
      if (onOpenCallback) {
        onOpenCallback();
      } else if (state.view === 'room' && state.room && state.room.code) {
        sendWS({
          type: 'join_room',
          code: state.room.code,
          name: state.name,
          playerId: state.you,
        });
      }
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }

      if (msg.type === 'error') {
        showToast(msg.message || 'خطایی رخ داد');
        return;
      }

      if (msg.type === 'kicked') {
        showToast('از اتاق خارج شدی');
        leaveToHome();
        return;
      }

      if (msg.type === 'state') {
        const prevPhase = state.game ? state.game.phase : null;
        if (typeof msg.serverTime === 'number') {
          state.serverOffsetMs = msg.serverTime - Date.now();
        }
        state.you = msg.you || state.you;
        state.room = msg.room;
        state.game = msg.game;
        state.view = 'room';

        // Update URL with room code quietly
        const newUrl = `${location.pathname}?room=${encodeURIComponent(state.room.code)}`;
        window.history.replaceState({}, '', newUrl);

        // Manage tilt sensor lifecycle for multiplayer active player
        const isActiveMe =
          state.game.phase === 'turn_active' && state.game.activePlayerId === state.you;

        if (isActiveMe && !tilt.listening) {
          requestWakeLock();
          tilt.start((action) => sendMultiplayerWordAction(action));
        } else if (!isActiveMe && tilt.listening) {
          tilt.stop();
          releaseWakeLock();
        }

        if (prevPhase !== state.game.phase && state.flashType) {
          clearTimeout(state.flashTimer);
          state.flashType = null;
        }

        if (prevPhase === 'turn_active' && state.game.phase === 'turn_summary') {
          sfx.timeUp();
        }

        if (msg.lastAction && isActiveMe) {
          // Remote action by another player: flash forehead screen, play SFX, and nudge tilt cooldown
          if (msg.lastAction.by !== state.you) {
            tilt.cooldownUntil = Math.max(tilt.cooldownUntil, Date.now() + 700);
            triggerFlash(msg.lastAction.action);
            return;
          }
        }

        if (!state.flashType) {
          render();
        }
      }
    });

    ws.addEventListener('close', () => {
      state.connected = false;
      if (state.view === 'room' && state.room) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(() => connectWS(), 1800);
      }
    });
  }

  function sendWS(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    } else {
      connectWS(() => {
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify(payload));
        }
      });
    }
  }

  function sendMultiplayerWordAction(action) {
    if (!state.game || state.game.phase !== 'turn_active') return;
    if (state.flashType) return;
    triggerFlash(action);
    sendWS({ type: 'word_action', action });
  }

  function leaveToHome() {
    tilt.stop();
    releaseWakeLock();
    unlockLandscape();
    clearSoloTimers();
    if (state.room && state.ws && state.ws.readyState === WebSocket.OPEN) {
      sendWS({ type: 'leave_room' });
    }
    state.room = null;
    state.game = null;
    state.view = 'home';
    window.history.replaceState({}, '', location.pathname);
    render();
  }

  // --- Solo Quick Mode Logic ---
  function clearSoloTimers() {
    clearTimeout(state.solo.countdownTimer);
    clearTimeout(state.solo.turnTimer);
    state.solo.countdownTimer = null;
    state.solo.turnTimer = null;
  }

  async function startSoloTurn() {
    ensureAudio();
    await tilt.requestPermission();
    await requestWakeLock();
    lockLandscape();

    try {
      const res = await fetch(`/api/words?category=${encodeURIComponent(state.solo.category)}`);
      const data = await res.json();
      const words = [...(data.words || [])];
      for (let i = words.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [words[i], words[j]] = [words[j], words[i]];
      }
      state.solo.words = words;
    } catch (_) {
      showToast('خطا در دریافت کلمات');
      return;
    }

    state.solo.history = [];
    state.solo.currentWord = null;
    state.solo.lastActionAt = 0;
    state.view = 'solo_countdown';
    state.solo.countdownEndsAt = Date.now() + 3000;
    state.lastCountdownBeep = null;
    render();

    clearSoloTimers();
    state.solo.countdownTimer = setTimeout(() => {
      state.view = 'solo_active';
      state.solo.turnEndsAt = Date.now() + state.solo.duration * 1000;
      state.solo.currentWord = state.solo.words.pop() || { word: 'پایان کلمات!', categoryName: '' };
      state.lastUrgentSecond = null;
      sfx.countdown(0);
      tilt.start((action) => handleSoloAction(action));
      render();

      state.solo.turnTimer = setTimeout(() => {
        finishSoloTurn();
      }, state.solo.duration * 1000);
    }, 3000);
  }

  function handleSoloAction(action) {
    if (state.view !== 'solo_active' || state.flashType) return;
    const now = Date.now();
    if (now - state.solo.lastActionAt < 350) return;
    state.solo.lastActionAt = now;

    if (state.solo.currentWord) {
      state.solo.history.push({
        word: state.solo.currentWord.word,
        status: action,
      });
    }
    state.solo.currentWord = state.solo.words.pop() || { word: 'کلمه‌ها تموم شد! 🎉', categoryName: '' };
    triggerFlash(action);
  }

  function finishSoloTurn() {
    clearSoloTimers();
    tilt.stop();
    releaseWakeLock();
    unlockLandscape();
    clearTimeout(state.flashTimer);
    state.flashType = null;
    state.view = 'solo_summary';
    sfx.timeUp();
    render();
  }

  // --- Keyboard shortcuts for easy desktop testing ---
  window.addEventListener('keydown', (e) => {
    const isSoloActive = state.view === 'solo_active';
    const isMultiActive =
      state.view === 'room' &&
      state.game &&
      state.game.phase === 'turn_active' &&
      state.game.activePlayerId === state.you;

    if (!isSoloActive && !isMultiActive) return;

    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      isSoloActive ? handleSoloAction('correct') : sendMultiplayerWordAction('correct');
    } else if (e.key === 'ArrowUp' || e.key === 'Backspace') {
      e.preventDefault();
      isSoloActive ? handleSoloAction('pass') : sendMultiplayerWordAction('pass');
    }
  });

  // --- Live Countdown / Timer Tick Loop ---
  setInterval(() => {
    const nowServer = Date.now() + state.serverOffsetMs;

    // 1. Countdown display update
    if (
      state.view === 'solo_countdown' ||
      (state.view === 'room' && state.game && state.game.phase === 'turn_countdown')
    ) {
      const endsAt =
        state.view === 'solo_countdown' ? state.solo.countdownEndsAt : state.game.countdownEndsAt;
      if (endsAt) {
        const remMs = endsAt - (state.view === 'solo_countdown' ? Date.now() : nowServer);
        const sec = Math.max(1, Math.ceil(remMs / 1000));
        const el = document.getElementById('live-countdown');
        if (el && el.textContent !== toFarsiDigits(sec)) {
          el.textContent = toFarsiDigits(sec);
        }
        if (state.lastCountdownBeep !== sec && sec >= 1 && sec <= 3) {
          state.lastCountdownBeep = sec;
          sfx.countdown(sec);
        }
      }
      return;
    }

    // 2. Active turn timer update
    if (
      state.view === 'solo_active' ||
      (state.view === 'room' && state.game && state.game.phase === 'turn_active')
    ) {
      const endsAt =
        state.view === 'solo_active' ? state.solo.turnEndsAt : state.game.turnEndsAt;
      if (endsAt) {
        const remMs = endsAt - (state.view === 'solo_active' ? Date.now() : nowServer);
        const sec = Math.max(0, Math.ceil(remMs / 1000));
        const el = document.getElementById('live-timer');
        if (el) {
          el.textContent = `⏱ ${toFarsiDigits(sec)}`;
          el.classList.toggle('urgent', sec <= 10);
        }
        if (sec > 0 && sec <= 5 && state.lastUrgentSecond !== sec) {
          state.lastUrgentSecond = sec;
          sfx.tick();
        }
      }
    }
  }, 150);

  // --- Utilities ---
  function toFarsiDigits(num) {
    return String(num).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getCategoryInfo(id) {
    return (
      state.categories.find((c) => c.id === id) || {
        id: 'mix',
        name: 'مخلوط همه‌چیز',
        emoji: '🎲',
      }
    );
  }

  // --- Render Views ---
  function renderSensorStatus(isMultiplayer) {
    if (state.sensorStatus === 'active') {
      return '<span class="sensor-status-pill">📡 سنسور حرکتی فعال • سر به پایین: درست | سر به بالا: رد</span>';
    }
    if (state.sensorStatus === 'denied') {
      return `<span class="sensor-status-pill warn">⚠️ دسترسی سنسور بسته است${isMultiplayer ? ' • دوستان می‌تونن ثبت کنن' : ''}</span>`;
    }
    return `<span class="sensor-status-pill warn">📡 سنسور در دسترس نیست${isMultiplayer ? ' • دوستان می‌تونن ثبت کنن' : ''}</span>`;
  }

  function render() {
    syncForeheadOrientation();
    if (state.view === 'home') return renderHome();
    if (state.view === 'solo_setup') return renderSoloSetup();
    if (state.view === 'solo_countdown') return renderSoloCountdown();
    if (state.view === 'solo_active') return renderSoloActive();
    if (state.view === 'solo_summary') return renderSoloSummary();
    if (state.view === 'room' && state.room && state.game) return renderRoom();
    renderHome();
  }

  function renderHome() {
    $app.innerHTML = `
      <main class="screen">
        <div class="hero">
          <div class="hero-badge">🎉 بازی دورهمی ۴ تا ۱۶ نفره</div>
          <h1>هدزآپ فارسی</h1>
          <p>گوشی رو بذار روی پیشونیت، دوستات راهنمایی کنن و با تکون دادن سر حدس بزن!</p>
        </div>

        <section class="card">
          <label class="field-label" for="player-name-input">نام شما در بازی</label>
          <input
            id="player-name-input"
            class="input"
            type="text"
            maxlength="20"
            placeholder="مثلاً: پویان، سارا، علی..."
            value="${escapeHtml(state.name)}"
          />

          <div style="height: 14px"></div>
          <button id="btn-create-room" class="btn btn-primary">
            🚀 ساخت اتاق گروهی جدید
          </button>

          <div class="divider">یا ورود به اتاق دوستان</div>

          <div class="row">
            <input
              id="room-code-input"
              class="input input-code grow"
              type="tel"
              inputmode="numeric"
              maxlength="5"
              placeholder="کد اتاق"
              value="${escapeHtml(state.joinCode)}"
            />
            <button id="btn-join-room" class="btn btn-green" style="width: 42%">
              ورود
            </button>
          </div>
        </section>

        <section class="card">
          <div class="card-title">
            <span>⚡ بازی سریع روی همین گوشی</span>
          </div>
          <p style="margin: 0 0 12px; color: var(--text-muted); font-size: 0.9rem; line-height: 1.5;">
            بدون ساخت اتاق و خیلی سریع دسته‌بندی فارسی انتخاب کن و گوشی رو بذار روی پیشونیت!
          </p>
          <button id="btn-solo-mode" class="btn btn-accent">
            🎯 شروع بازی سریع تک‌گوشی
          </button>
        </section>

        ${renderUpcomingGamesCard()}
      </main>
    `;

    const nameInput = document.getElementById('player-name-input');
    const codeInput = document.getElementById('room-code-input');

    nameInput.addEventListener('input', (e) => {
      state.name = e.target.value;
      localStorage.setItem('gg_name', state.name.trim());
    });

    codeInput.addEventListener('input', (e) => {
      state.joinCode = e.target.value.replace(/\D/g, '').slice(0, 5);
      e.target.value = state.joinCode;
    });

    document.getElementById('btn-create-room').addEventListener('click', () => {
      const name = nameInput.value.trim();
      if (!name) {
        showToast('اول اسمت رو بنویس 😊');
        nameInput.focus();
        return;
      }
      state.name = name;
      localStorage.setItem('gg_name', name);
      ensureAudio();
      sendWS({ type: 'create_room', name, playerId: state.you });
    });

    document.getElementById('btn-join-room').addEventListener('click', () => {
      const name = nameInput.value.trim();
      const code = codeInput.value.trim();
      if (!name) {
        showToast('اول اسمت رو بنویس 😊');
        nameInput.focus();
        return;
      }
      if (!code || code.length < 4) {
        showToast('کد ۴ رقمی اتاق رو وارد کن');
        codeInput.focus();
        return;
      }
      state.name = name;
      state.joinCode = code;
      localStorage.setItem('gg_name', name);
      ensureAudio();
      sendWS({ type: 'join_room', code, name, playerId: state.you });
    });

    document.getElementById('btn-solo-mode').addEventListener('click', () => {
      state.view = 'solo_setup';
      render();
    });
  }

  function renderUpcomingGamesCard() {
    if (!Array.isArray(state.games) || state.games.length === 0) return '';
    const planned = state.games.filter((g) => g.status !== 'live');
    if (planned.length === 0) return '';

    return `
      <section class="card hub-roadmap-card">
        <div class="card-title" style="margin-bottom: 10px;">
          <span>🕹️ بازی‌های آینده این هاب</span>
          <span class="hub-pill-live">۱ بازی فعال</span>
        </div>
        <div class="hub-games-list">
          ${planned
            .map(
              (g) => `
            <div class="hub-game-chip">
              <div class="hub-game-main">
                <span class="hub-game-emoji">${escapeHtml(g.emoji)}</span>
                <div class="hub-game-info">
                  <div class="hub-game-title">${escapeHtml(g.nameFa)}</div>
                  <div class="hub-game-sub">${toFarsiDigits(g.minPlayers)} تا ${toFarsiDigits(g.maxPlayers)} نفر</div>
                </div>
              </div>
              <span class="hub-pill-soon">به‌زودی</span>
            </div>`
            )
            .join('')}
        </div>
      </section>
    `;
  }

  function renderSoloSetup() {
    const durations = [45, 60, 90, 120];
    $app.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: space-between;">
          <button id="btn-back-home" class="btn btn-secondary btn-sm">→ بازگشت</button>
          <span style="font-weight: 800; font-size: 1.05rem;">⚡ بازی سریع تک‌گوشی</span>
        </div>

        <section class="card">
          <div class="card-title">⏱ زمان هر نوبت</div>
          <div class="seg-group">
            ${durations
              .map(
                (d) => `
              <button class="seg-btn ${state.solo.duration === d ? 'active' : ''}" data-dur="${d}">
                ${toFarsiDigits(d)} ثانیه
              </button>`
              )
              .join('')}
          </div>
          <div class="toggle-row" style="margin-top: 8px;">
            <div>
              <div class="toggle-text">معکوس کردن جهت سنسور سر</div>
              <div class="toggle-sub">اگه جهت پایین/بالا برعکس بود روشنش کن</div>
            </div>
            <label class="switch">
              <input id="chk-invert-solo" type="checkbox" ${state.invertTilt ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>
        </section>

        <section class="card">
          <div class="card-title">📚 انتخاب دسته‌بندی کلمات فارسی</div>
          <div class="cat-grid">
            ${state.categories
              .map(
                (c) => `
              <button class="cat-card ${state.solo.category === c.id ? 'selected' : ''}" data-cat="${c.id}">
                <span class="cat-emoji">${c.emoji}</span>
                <span class="cat-name">${escapeHtml(c.name)}</span>
                <span class="cat-count">${toFarsiDigits(c.count)} کلمه</span>
              </button>`
              )
              .join('')}
          </div>
        </section>

        <button id="btn-start-solo" class="btn btn-green" style="min-height: 58px; font-size: 1.12rem;">
          🎯 شروع نوبت (فعال‌سازی سنسور)
        </button>
      </main>
    `;

    document.getElementById('btn-back-home').addEventListener('click', () => {
      state.view = 'home';
      render();
    });

    document.querySelectorAll('[data-dur]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.solo.duration = Number(btn.dataset.dur);
        render();
      });
    });

    document.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.solo.category = btn.dataset.cat;
        render();
      });
    });

    document.getElementById('chk-invert-solo').addEventListener('change', (e) => {
      state.invertTilt = e.target.checked;
      localStorage.setItem('gg_invertTilt', state.invertTilt ? '1' : '0');
    });

    document.getElementById('btn-start-solo').addEventListener('click', () => startSoloTurn());
  }

  function renderSoloCountdown() {
    const cat = getCategoryInfo(state.solo.category);
    $app.innerHTML = `
      <div class="forehead-screen">
        <div class="forehead-top">
          <span class="pill">${cat.emoji} ${escapeHtml(cat.name)}</span>
          <button id="btn-cancel-solo" class="btn btn-secondary btn-sm">لغو</button>
        </div>
        <div class="forehead-center">
          <div class="forehead-title">گوشی رو بذار روی پیشونیت!</div>
          <div id="live-countdown" class="countdown-num">۳</div>
          <div class="forehead-sub">سر به پایین = درست ✅ &nbsp;|&nbsp; سر به بالا = رد ⏭️</div>
        </div>
        <div></div>
      </div>
    `;
    document.getElementById('btn-cancel-solo').addEventListener('click', () => {
      clearSoloTimers();
      releaseWakeLock();
      unlockLandscape();
      state.view = 'solo_setup';
      render();
    });
  }

  function renderSoloActive() {
    const cat = getCategoryInfo(state.solo.category);
    const correctCount = state.solo.history.filter((h) => h.status === 'correct').length;
    const remSec = Math.max(0, Math.ceil((state.solo.turnEndsAt - Date.now()) / 1000));
    const wordText = state.solo.currentWord ? state.solo.currentWord.word : '...';

    $app.innerHTML = `
      <div class="forehead-screen">
        <div class="forehead-top">
          <span class="pill">✅ ${toFarsiDigits(correctCount)}</span>
          <span id="live-timer" class="pill timer-pill ${remSec <= 10 ? 'urgent' : ''}">⏱ ${toFarsiDigits(remSec)}</span>
          <button id="btn-finish-solo" class="btn btn-secondary btn-sm">پایان</button>
        </div>

        <div class="forehead-center">
          <div class="pill forehead-cat-pill">
            ${cat.emoji} ${escapeHtml(state.solo.currentWord?.categoryName || cat.name)}
          </div>
          <div class="forehead-word">${escapeHtml(wordText)}</div>
        </div>

        <div class="forehead-footer">
          ${renderSensorStatus(false)}
        </div>
      </div>
    `;

    document.getElementById('btn-finish-solo').addEventListener('click', () => finishSoloTurn());
  }

  function renderSoloSummary() {
    const prevLog = document.querySelector('.word-log[data-summary-log="solo"]');
    const prevScroll = prevLog ? prevLog.scrollTop : 0;

    const correctCount = state.solo.history.filter((h) => h.status === 'correct').length;
    const passCount = state.solo.history.length - correctCount;

    $app.innerHTML = `
      <main class="screen">
        <div class="spotlight">
          <div style="font-size: 2.2rem;">🎉</div>
          <h2>وقت تموم شد!</h2>
          <p style="margin: 4px 0 0; font-size: 1.15rem; font-weight: 800; color: #6ee7b7;">
            ${toFarsiDigits(correctCount)} درست &nbsp;•&nbsp; ${toFarsiDigits(passCount)} رد شده
          </p>
        </div>

        <section class="card">
          <div class="card-title">📋 کلمات این نوبت</div>
          ${
            state.solo.history.length === 0
              ? '<p style="color: var(--text-muted); margin: 0;">هیچ کلمه‌ای ثبت نشد.</p>'
              : `<p class="edit-hint">اشتباه ثبت شد؟ روی هر کلمه بزن تا بین «درست» و «رد شده» تغییر کنه ✏️</p>
                <div class="word-log" data-summary-log="solo">
                  ${state.solo.history
                    .map(
                      (item, idx) => `
                    <button type="button" class="word-log-item editable ${item.status}" data-toggle-solo-word="${idx}">
                      <span>${escapeHtml(item.word)}</span>
                      <span class="word-toggle-pill">${item.status === 'correct' ? '✅ درست ⇄' : '⏭️ رد شده ⇄'}</span>
                    </button>`
                    )
                    .join('')}
                </div>`
          }
        </section>

        <div class="row">
          <button id="btn-solo-again" class="btn btn-green grow">🔄 دور بعدی</button>
          <button id="btn-solo-cats" class="btn btn-secondary grow">📚 تغییر دسته</button>
        </div>
        <button id="btn-solo-home" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    const nextLog = document.querySelector('.word-log[data-summary-log="solo"]');
    if (nextLog && prevScroll) nextLog.scrollTop = prevScroll;

    document.querySelectorAll('[data-toggle-solo-word]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.toggleSoloWord);
        if (!Number.isInteger(idx) || !state.solo.history[idx]) return;
        state.solo.history[idx].status =
          state.solo.history[idx].status === 'correct' ? 'pass' : 'correct';
        render();
      });
    });

    document.getElementById('btn-solo-again').addEventListener('click', () => startSoloTurn());
    document.getElementById('btn-solo-cats').addEventListener('click', () => {
      state.view = 'solo_setup';
      render();
    });
    document.getElementById('btn-solo-home').addEventListener('click', () => leaveToHome());
  }

  // --- Multiplayer Room Views ---
  function renderRoom() {
    const phase = state.game.phase;
    if (phase === 'lobby') return renderLobby();
    if (phase === 'turn_ready') return renderTurnReady();
    if (phase === 'turn_countdown') return renderTurnCountdown();
    if (phase === 'turn_active') return renderTurnActive();
    if (phase === 'turn_summary') return renderTurnSummary();
    if (phase === 'game_over') return renderGameOver();
  }

  function renderLobby() {
    const { code, players, settings, hostId } = state.room;
    const isHost = state.you === hostId;
    const me = players.find((p) => p.id === state.you);
    const bluePlayers = players.filter((p) => p.team === 'blue');
    const redPlayers = players.filter((p) => p.team === 'red');

    const categoryOptions = [
      { id: 'choice', name: '✨ انتخابی در هر نوبت' },
      ...state.categories.map((c) => ({ id: c.id, name: `${c.emoji} ${c.name}` })),
    ];

    $app.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: space-between;">
          <button id="btn-leave-room" class="btn btn-danger btn-sm">خروج</button>
          <span style="font-weight: 800; color: #cbd5e1;">هدزآپ فارسی</span>
        </div>

        <div class="room-code-box">
          <div>
            <div class="room-code-label">کد اتاق (بده به دوستات)</div>
            <div class="room-code-value">${escapeHtml(code)}</div>
          </div>
          <button id="btn-copy-link" class="btn btn-accent btn-sm" style="min-height: 44px;">
            🔗 کپی لینک دعوت
          </button>
        </div>

        <section class="card">
          <div class="card-title">
            <span>👥 بازیکنان (${toFarsiDigits(players.length)} نفر)</span>
            ${
              settings.mode === 'teams' && isHost
                ? '<button id="btn-balance" class="btn btn-secondary btn-sm">🎲 تقسیم تصادفی</button>'
                : ''
            }
          </div>

          ${
            settings.mode === 'teams'
              ? `
            <div class="teams-grid">
              <div class="team-col blue">
                <div class="team-header">
                  <span>🔵 تیم آبی</span>
                  <span>${toFarsiDigits(bluePlayers.length)}</span>
                </div>
                ${bluePlayers
                  .map((p) => renderPlayerChip(p, isHost, true))
                  .join('') || '<div style="font-size:0.82rem;color:var(--text-muted)">خالی</div>'}
              </div>

              <div class="team-col red">
                <div class="team-header">
                  <span>🔴 تیم قرمز</span>
                  <span>${toFarsiDigits(redPlayers.length)}</span>
                </div>
                ${redPlayers
                  .map((p) => renderPlayerChip(p, isHost, true))
                  .join('') || '<div style="font-size:0.82rem;color:var(--text-muted)">خالی</div>'}
              </div>
            </div>
            ${
              me
                ? `<button id="btn-switch-team" class="btn btn-secondary btn-sm" style="width:100%; margin-top: 12px;">
                    🔄 رفتن به ${me.team === 'blue' ? 'تیم قرمز 🔴' : 'تیم آبی 🔵'}
                  </button>`
                : ''
            }
          `
              : `
            <div>
              ${players.map((p) => renderPlayerChip(p, isHost, false)).join('')}
            </div>
          `
          }
        </section>

        <section class="card">
          <div class="card-title">
            <span>⚙️ تنظیمات بازی</span>
            ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
          </div>

          <label class="field-label">حالت بازی</label>
          <div class="seg-group" style="margin-bottom: 14px;">
            <button class="seg-btn ${settings.mode === 'teams' ? 'active' : ''}" data-set-mode="teams" ${!isHost ? 'disabled' : ''}>
              🔵🔴 ۲ تیمی
            </button>
            <button class="seg-btn ${settings.mode === 'ffa' ? 'active' : ''}" data-set-mode="ffa" ${!isHost ? 'disabled' : ''}>
              🏆 آزاد (تک‌نفره)
            </button>
          </div>

          <label class="field-label">زمان هر نوبت</label>
          <div class="seg-group" style="margin-bottom: 14px;">
            ${[45, 60, 90, 120]
              .map(
                (d) => `
              <button class="seg-btn ${settings.turnDuration === d ? 'active' : ''}" data-set-dur="${d}" ${!isHost ? 'disabled' : ''}>
                ${toFarsiDigits(d)} ثانیه
              </button>`
              )
              .join('')}
          </div>

          <label class="field-label">تعداد نوبت برای هر نفر</label>
          <div class="seg-group" style="margin-bottom: 14px;">
            ${[1, 2, 3]
              .map(
                (r) => `
              <button class="seg-btn ${settings.roundsPerPlayer === r ? 'active' : ''}" data-set-rounds="${r}" ${!isHost ? 'disabled' : ''}>
                ${toFarsiDigits(r)} دور
              </button>`
              )
              .join('')}
          </div>

          <label class="field-label" for="select-category">دسته‌بندی کلمات فارسی</label>
          <select id="select-category" class="input" ${!isHost ? 'disabled' : ''}>
            ${categoryOptions
              .map(
                (opt) => `
              <option value="${opt.id}" ${settings.category === opt.id ? 'selected' : ''}>
                ${escapeHtml(opt.name)}
              </option>`
              )
              .join('')}
          </select>

          <div class="toggle-row" style="margin-top: 10px;">
            <div>
              <div class="toggle-text">نمایش کلمه روی گوشی بقیه</div>
              <div class="toggle-sub">برای جمع‌های بزرگ عالیه تا همه کلمه رو راحت ببینن</div>
            </div>
            <label class="switch">
              <input id="chk-show-others" type="checkbox" ${settings.showWordToOthers ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
              <span class="slider"></span>
            </label>
          </div>
        </section>

        ${
          isHost
            ? `<button id="btn-start-game" class="btn btn-green" style="min-height: 58px; font-size: 1.15rem;">
                🚀 شروع بازی!
              </button>`
            : `<div class="card" style="text-align:center; font-weight:700; color:#fde047;">
                ⏳ منتظر شروع بازی توسط میزبان...
              </div>`
        }
      </main>
    `;

    document.getElementById('btn-leave-room').addEventListener('click', () => leaveToHome());

    document.getElementById('btn-copy-link').addEventListener('click', async () => {
      const inviteUrl = `${location.origin}${location.pathname}?room=${code}`;
      try {
        await navigator.clipboard.writeText(inviteUrl);
        showToast('لینک دعوت کپی شد! بفرست تو گروه 🎉');
      } catch (_) {
        showToast(`کد اتاق: ${code}`);
      }
    });

    const switchBtn = document.getElementById('btn-switch-team');
    if (switchBtn && me) {
      switchBtn.addEventListener('click', () => {
        sendWS({ type: 'set_team', team: me.team === 'blue' ? 'red' : 'blue' });
      });
    }

    const balanceBtn = document.getElementById('btn-balance');
    if (balanceBtn) {
      balanceBtn.addEventListener('click', () => sendWS({ type: 'balance_teams' }));
    }

    document.querySelectorAll('[data-kick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendWS({ type: 'kick_player', targetId: btn.dataset.kick });
      });
    });

    document.querySelectorAll('[data-move-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendWS({
          type: 'set_team',
          targetId: btn.dataset.moveTeam,
          team: btn.dataset.nextTeam,
        });
      });
    });

    if (isHost) {
      document.querySelectorAll('[data-set-mode]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({ type: 'update_settings', settings: { mode: btn.dataset.setMode } })
        );
      });
      document.querySelectorAll('[data-set-dur]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { turnDuration: Number(btn.dataset.setDur) },
          })
        );
      });
      document.querySelectorAll('[data-set-rounds]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { roundsPerPlayer: Number(btn.dataset.setRounds) },
          })
        );
      });
      document.getElementById('select-category').addEventListener('change', (e) => {
        sendWS({ type: 'update_settings', settings: { category: e.target.value } });
      });
      document.getElementById('chk-show-others').addEventListener('change', (e) => {
        sendWS({ type: 'update_settings', settings: { showWordToOthers: e.target.checked } });
      });
      document.getElementById('btn-start-game').addEventListener('click', () => {
        ensureAudio();
        sendWS({ type: 'start_game' });
      });
    }
  }

  function renderPlayerChip(p, isHost, inTeamMode) {
    const isMe = p.id === state.you;
    return `
      <div class="player-chip ${p.connected ? '' : 'offline'}">
        <div class="player-name">
          <span class="dot ${p.connected ? '' : 'off'}"></span>
          <span>${escapeHtml(p.name)}${isMe ? ' (شما)' : ''}${p.isHost ? ' 👑' : ''}</span>
        </div>
        <div class="row" style="gap:4px;">
          ${
            isHost && inTeamMode
              ? `<button class="mini-icon-btn" data-move-team="${p.id}" data-next-team="${p.team === 'blue' ? 'red' : 'blue'}" title="جابه‌جایی تیم">⇄</button>`
              : ''
          }
          ${
            isHost && !isMe
              ? `<button class="mini-icon-btn" data-kick="${p.id}" title="حذف">✕</button>`
              : ''
          }
        </div>
      </div>
    `;
  }

  function renderScoreHeader() {
    const { settings } = state.room;
    const { scores, turnIndex, totalTurns } = state.game;
    if (settings.mode === 'teams') {
      return `
        <div style="text-align:center; font-size:0.84rem; color:var(--text-muted); font-weight:700;">
          نوبت ${toFarsiDigits(turnIndex + 1)} از ${toFarsiDigits(totalTurns)}
        </div>
        <div class="score-strip">
          <div class="team-score-pill blue">
            <span>🔵 تیم آبی</span>
            <span class="score-num">${toFarsiDigits(scores.teams.blue || 0)}</span>
          </div>
          <div class="team-score-pill red">
            <span>🔴 تیم قرمز</span>
            <span class="score-num">${toFarsiDigits(scores.teams.red || 0)}</span>
          </div>
        </div>
      `;
    }
    return `
      <div class="row" style="justify-content: space-between; font-size:0.88rem; color:#cbd5e1; font-weight:700;">
        <span>🏆 حالت آزاد</span>
        <span>نوبت ${toFarsiDigits(turnIndex + 1)} از ${toFarsiDigits(totalTurns)}</span>
      </div>
    `;
  }

  function renderTurnReady() {
    const { settings, hostId } = state.room;
    const g = state.game;
    const isActiveMe = g.activePlayerId === state.you;
    const isHost = state.you === hostId;
    const teamClass = settings.mode === 'teams' ? g.activePlayerTeam || '' : '';
    const teamLabel =
      settings.mode === 'teams'
        ? g.activePlayerTeam === 'blue'
          ? '🔵 تیم آبی'
          : '🔴 تیم قرمز'
        : '🏆 نوبت تک‌نفره';

    $app.innerHTML = `
      <main class="screen">
        ${renderScoreHeader()}

        <div class="spotlight ${teamClass}">
          <div class="hero-badge" style="margin-bottom:6px;">${teamLabel}</div>
          <h2>${isActiveMe ? 'نوبت خودته! 🎯' : `نوبت ${escapeHtml(g.activePlayerName)}`}</h2>
          <p style="margin: 6px 0 0; color: #cbd5e1; font-size: 0.94rem;">
            ${
              isActiveMe
                ? 'گوشی رو جلوی پیشونیت بگیر تا بقیه راهنماییت کنن'
                : 'آماده باش تا بدون گفتن خودِ کلمه، راهنمایی کنی!'
            }
          </p>

          ${
            isActiveMe
              ? `
            <div class="tilt-guide">
              <div class="tilt-box down">⬇️ سر به پایین = درست</div>
              <div class="tilt-box up">⬆️ سر به بالا = رد کردن</div>
            </div>
            <div class="sensor-meter">
              <span>معکوس کردن جهت سنسور (در صورت نیاز)</span>
              <label class="switch">
                <input id="chk-invert-multi" type="checkbox" ${state.invertTilt ? 'checked' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          `
              : ''
          }
        </div>

        ${
          g.canChooseCategory && (isActiveMe || isHost)
            ? `
          <section class="card">
            <div class="card-title">📚 دسته‌بندی این نوبت رو انتخاب کن</div>
            <div class="cat-grid">
              ${state.categories
                .map(
                  (c) => `
                <button class="cat-card ${g.selectedCategory.id === c.id ? 'selected' : ''}" data-pick-cat="${c.id}">
                  <span class="cat-emoji">${c.emoji}</span>
                  <span class="cat-name">${escapeHtml(c.name)}</span>
                  <span class="cat-count">${toFarsiDigits(c.count)} کلمه</span>
                </button>`
                )
                .join('')}
            </div>
          </section>
        `
            : `
          <section class="card" style="text-align:center;">
            <div style="font-size: 0.86rem; color: var(--text-muted);">دسته‌بندی این نوبت</div>
            <div style="font-size: 1.25rem; font-weight: 900; margin-top: 4px;">
              ${g.selectedCategory.emoji} ${escapeHtml(g.selectedCategory.name)}
            </div>
          </section>
        `
        }

        ${
          isActiveMe
            ? `
          <button id="btn-start-my-turn" class="btn btn-green" style="min-height: 60px; font-size: 1.15rem;">
            🎯 شروع نوبت (فعال‌سازی سنسور)
          </button>
        `
            : `
          <div class="card" style="text-align:center; font-weight:700; color:#fde047;">
            ⏳ منتظریم ${escapeHtml(g.activePlayerName)} دکمه شروع رو بزنه...
          </div>
        `
        }

        ${
          isHost
            ? `
          <div class="row">
            ${!isActiveMe ? '<button id="btn-host-start-turn" class="btn btn-primary btn-sm grow">شروع از طرف میزبان</button>' : ''}
            <button id="btn-skip-turn" class="btn btn-secondary btn-sm grow">رد کردن نوبت این نفر</button>
            <button id="btn-back-lobby" class="btn btn-danger btn-sm">لابی</button>
          </div>
        `
            : ''
        }
      </main>
    `;

    const invertChk = document.getElementById('chk-invert-multi');
    if (invertChk) {
      invertChk.addEventListener('change', (e) => {
        state.invertTilt = e.target.checked;
        localStorage.setItem('gg_invertTilt', state.invertTilt ? '1' : '0');
      });
    }

    document.querySelectorAll('[data-pick-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendWS({ type: 'select_category', category: btn.dataset.pickCat });
      });
    });

    const startMyTurnBtn = document.getElementById('btn-start-my-turn');
    if (startMyTurnBtn) {
      startMyTurnBtn.addEventListener('click', async () => {
        ensureAudio();
        await tilt.requestPermission();
        await requestWakeLock();
        lockLandscape();
        state.lastCountdownBeep = null;
        sendWS({ type: 'start_turn' });
      });
    }

    const hostStartBtn = document.getElementById('btn-host-start-turn');
    if (hostStartBtn) {
      hostStartBtn.addEventListener('click', () => {
        ensureAudio();
        sendWS({ type: 'start_turn' });
      });
    }

    const skipBtn = document.getElementById('btn-skip-turn');
    if (skipBtn) {
      skipBtn.addEventListener('click', () => sendWS({ type: 'next_turn' }));
    }

    const backLobbyBtn = document.getElementById('btn-back-lobby');
    if (backLobbyBtn) {
      backLobbyBtn.addEventListener('click', () => sendWS({ type: 'back_to_lobby' }));
    }
  }

  function renderTurnCountdown() {
    const g = state.game;
    const isActiveMe = g.activePlayerId === state.you;

    if (isActiveMe) {
      $app.innerHTML = `
        <div class="forehead-screen">
          <div class="forehead-top">
            <span class="pill">${g.selectedCategory.emoji} ${escapeHtml(g.selectedCategory.name)}</span>
            <span class="pill">${escapeHtml(g.activePlayerName)}</span>
          </div>
          <div class="forehead-center">
            <div class="forehead-title">
              گوشی رو بذار روی پیشونیت!
            </div>
            <div id="live-countdown" class="countdown-num">۳</div>
            <div class="forehead-sub">
              سر به پایین = درست ✅ &nbsp;|&nbsp; سر به بالا = رد ⏭️
            </div>
          </div>
          <div></div>
        </div>
      `;
      return;
    }

    // Upright spectator countdown (never force-rotated)
    $app.innerHTML = `
      <main class="screen">
        ${renderScoreHeader()}

        <div class="spectator-countdown-card">
          <div class="pill" style="margin-bottom: 14px;">
            ${g.selectedCategory.emoji} ${escapeHtml(g.selectedCategory.name)}
          </div>
          <div style="font-size: 1.25rem; font-weight: 800; margin-bottom: 12px;">
            آماده باشین برای راهنمایی به ${escapeHtml(g.activePlayerName)}!
          </div>
          <div id="live-countdown" class="countdown-num">۳</div>
          <div class="forehead-sub" style="margin-top: 14px;">
            اسم خود کلمه رو نگید!
          </div>
        </div>
      </main>
    `;
  }

  function renderTurnActive() {
    const g = state.game;
    const { settings, hostId } = state.room;
    const isActiveMe = g.activePlayerId === state.you;
    const isHost = state.you === hostId;
    const nowServer = Date.now() + state.serverOffsetMs;
    const remSec = g.turnEndsAt ? Math.max(0, Math.ceil((g.turnEndsAt - nowServer) / 1000)) : 0;

    if (isActiveMe) {
      const wordText = g.currentWord ? g.currentWord.word : '...';
      $app.innerHTML = `
        <div class="forehead-screen">
          <div class="forehead-top">
            <span class="pill">✅ ${toFarsiDigits(g.turnCorrectCount)}</span>
            <span id="live-timer" class="pill timer-pill ${remSec <= 10 ? 'urgent' : ''}">⏱ ${toFarsiDigits(remSec)}</span>
            <button id="btn-end-early" class="btn btn-secondary btn-sm">پایان</button>
          </div>

          <div class="forehead-center">
            <div class="pill forehead-cat-pill">
              ${g.selectedCategory.emoji} ${escapeHtml(g.currentWord?.categoryName || g.selectedCategory.name)}
            </div>
            <div class="forehead-word">${escapeHtml(wordText)}</div>
          </div>

          <div class="forehead-footer">
            ${renderSensorStatus(true)}
          </div>
        </div>
      `;

      document.getElementById('btn-end-early').addEventListener('click', () =>
        sendWS({ type: 'end_turn' })
      );
      return;
    }

    // Spectator / Clue-giver view (upright portrait/responsive with remote controls for ALL non-active players)
    $app.innerHTML = `
      <main class="screen">
        ${renderScoreHeader()}

        <div class="row" style="justify-content: space-between;">
          <span class="pill">🎤 نوبت ${escapeHtml(g.activePlayerName)}</span>
          <span id="live-timer" class="pill timer-pill ${remSec <= 10 ? 'urgent' : ''}">⏱ ${toFarsiDigits(remSec)}</span>
        </div>

        ${
          settings.showWordToOthers && g.currentWord
            ? `
          <div class="spectator-word-card">
            <div style="font-size: 0.88rem; color: #ddd6fe; font-weight: 700;">
              ${g.selectedCategory.emoji} کلمه فعلی برای راهنمایی:
            </div>
            <div class="spectator-word">${escapeHtml(g.currentWord.word)}</div>
            <div style="font-size: 0.82rem; color: #cbd5e1;">
              بدون گفتن خودِ کلمه راهنماییش کن!
            </div>
          </div>
        `
            : `
          <div class="spectator-word-card">
            <div style="font-size: 1.2rem; font-weight: 800;">
              👀 به گوشی روی پیشونی ${escapeHtml(g.activePlayerName)} نگاه کن!
            </div>
            <div style="font-size: 0.88rem; color: #cbd5e1; margin-top: 8px;">
              تا الان ${toFarsiDigits(g.turnCorrectCount)} کلمه درست حدس زده!
            </div>
          </div>
        `
        }

        <section class="card" style="padding: 14px;">
          <div style="font-size: 0.82rem; color: var(--text-muted); margin-bottom: 10px; text-align: center; font-weight: 600;">
            🎮 کنترل کمکی برای ${escapeHtml(g.activePlayerName)} (ثبت از راه دور)
          </div>
          <div class="remote-controls-grid">
            <button id="btn-remote-correct" class="btn btn-green btn-remote">✅ درست!</button>
            <button id="btn-remote-pass" class="btn btn-accent btn-remote">⏭️ رد کردن</button>
          </div>
          ${
            isHost
              ? `<button id="btn-host-end" class="btn btn-danger btn-sm" style="width: 100%; margin-top: 10px;">
                  ⏹️ پایان نوبت (میزبان)
                </button>`
              : ''
          }
        </section>

        <section class="card">
          <div class="card-title">
            <span>📋 کلمات این نوبت</span>
            <span style="color: #6ee7b7;">✅ ${toFarsiDigits(g.turnCorrectCount)}</span>
          </div>
          ${
            g.turnHistory.length === 0
              ? '<p style="margin:0; color:var(--text-muted); font-size:0.9rem;">منتظر اولین حدس...</p>'
              : `<div class="word-log">
                  ${[...g.turnHistory]
                    .reverse()
                    .map(
                      (item) => `
                    <div class="word-log-item ${item.status}">
                      <span>${escapeHtml(item.word)}</span>
                      <span>${item.status === 'correct' ? '✅ درست' : '⏭️ رد شده'}</span>
                    </div>`
                    )
                    .join('')}
                </div>`
          }
        </section>
      </main>
    `;

    document.getElementById('btn-remote-correct').addEventListener('click', () => {
      if (navigator.vibrate) navigator.vibrate(25);
      sendWS({ type: 'word_action', action: 'correct' });
    });
    document.getElementById('btn-remote-pass').addEventListener('click', () => {
      if (navigator.vibrate) navigator.vibrate(25);
      sendWS({ type: 'word_action', action: 'pass' });
    });

    if (isHost) {
      document.getElementById('btn-host-end').addEventListener('click', () =>
        sendWS({ type: 'end_turn' })
      );
    }
  }

  function renderTurnSummary() {
    const prevLog = document.querySelector('.word-log[data-summary-log="multi"]');
    const prevScroll = prevLog ? prevLog.scrollTop : 0;

    const g = state.game;
    const { hostId } = state.room;
    const canEdit = state.you === hostId || state.you === g.activePlayerId;
    const canAdvance = canEdit;
    const correctCount = g.turnHistory.filter((h) => h.status === 'correct').length;
    const passCount = g.turnHistory.length - correctCount;
    const isLastTurn = g.turnIndex + 1 >= g.totalTurns;

    $app.innerHTML = `
      <main class="screen">
        ${renderScoreHeader()}

        <div class="spotlight">
          <div style="font-size: 2rem;">⏱️</div>
          <h2>پایان نوبت ${escapeHtml(g.activePlayerName)}!</h2>
          <p style="margin: 6px 0 0; font-size: 1.15rem; font-weight: 800; color: #6ee7b7;">
            ${toFarsiDigits(correctCount)} درست &nbsp;•&nbsp; ${toFarsiDigits(passCount)} رد شده
          </p>
        </div>

        <section class="card">
          <div class="card-title">📋 کلمات این نوبت</div>
          ${
            g.turnHistory.length === 0
              ? '<p style="margin:0; color:var(--text-muted);">کلمه‌ای ثبت نشد.</p>'
              : `${
                  canEdit
                    ? '<p class="edit-hint">اشتباه ثبت شد؟ روی هر کلمه بزن تا بین «درست» و «رد شده» تغییر کنه ✏️</p>'
                    : ''
                }
                <div class="word-log" data-summary-log="multi">
                  ${g.turnHistory
                    .map((item, idx) =>
                      canEdit
                        ? `
                    <button type="button" class="word-log-item editable ${item.status}" data-toggle-word="${idx}">
                      <span>${escapeHtml(item.word)}</span>
                      <span class="word-toggle-pill">${item.status === 'correct' ? '✅ درست ⇄' : '⏭️ رد شده ⇄'}</span>
                    </button>`
                        : `
                    <div class="word-log-item ${item.status}">
                      <span>${escapeHtml(item.word)}</span>
                      <span>${item.status === 'correct' ? '✅ درست' : '⏭️ رد شده'}</span>
                    </div>`
                    )
                    .join('')}
                </div>`
          }
        </section>

        ${
          canAdvance
            ? `<button id="btn-next-turn" class="btn btn-primary" style="min-height: 56px; font-size: 1.1rem;">
                ${isLastTurn ? '🏆 دیدن نتیجه نهایی' : '⬅️ نوبت نفر بعدی'}
              </button>`
            : `<div class="card" style="text-align:center; font-weight:700; color:#fde047;">
                ⏳ منتظر رفتن به نوبت بعدی...
              </div>`
        }
      </main>
    `;

    const nextLog = document.querySelector('.word-log[data-summary-log="multi"]');
    if (nextLog && prevScroll) nextLog.scrollTop = prevScroll;

    if (canEdit) {
      document.querySelectorAll('[data-toggle-word]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.toggleWord);
          if (!Number.isInteger(idx)) return;
          sendWS({ type: 'toggle_word_status', index: idx });
        });
      });
    }

    const nextBtn = document.getElementById('btn-next-turn');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => sendWS({ type: 'next_turn' }));
    }
  }

  function renderGameOver() {
    const g = state.game;
    const { settings, players, hostId } = state.room;
    const isHost = state.you === hostId;

    let winnerTitle = 'پایان بازی!';
    let winnerSub = '';
    let winnerClass = '';

    if (settings.mode === 'teams') {
      const b = g.scores.teams.blue || 0;
      const r = g.scores.teams.red || 0;
      if (b > r) {
        winnerTitle = '🔵 تیم آبی برنده شد!';
        winnerClass = 'blue';
      } else if (r > b) {
        winnerTitle = '🔴 تیم قرمز برنده شد!';
        winnerClass = 'red';
      } else {
        winnerTitle = '🤝 بازی مساوی شد!';
      }
      winnerSub = `آبی ${toFarsiDigits(b)} — قرمز ${toFarsiDigits(r)}`;
    } else {
      const sorted = [...players].sort(
        (a, b) => (g.scores.players[b.id] || 0) - (g.scores.players[a.id] || 0)
      );
      if (sorted.length > 0) {
        winnerTitle = `🏆 ${escapeHtml(sorted[0].name)} قهرمان شد!`;
        winnerSub = `با ${toFarsiDigits(g.scores.players[sorted[0].id] || 0)} کلمه درست`;
      }
    }

    const sortedPlayers = [...players].sort(
      (a, b) => (g.scores.players[b.id] || 0) - (g.scores.players[a.id] || 0)
    );

    const bestTurn = [...(g.allTurnsLog || [])].sort((a, b) => b.correct - a.correct)[0];

    $app.innerHTML = `
      <main class="screen">
        <div class="spotlight ${winnerClass}">
          <div style="font-size: 2.8rem;">🏆</div>
          <h2>${winnerTitle}</h2>
          <p style="margin: 6px 0 0; font-size: 1.1rem; font-weight: 800; color: #fde047;">
            ${winnerSub}
          </p>
        </div>

        ${
          bestTurn && bestTurn.correct > 0
            ? `
          <section class="card" style="text-align:center;">
            <div style="font-size: 0.86rem; color: var(--text-muted);">⭐ بهترین نوبت بازی</div>
            <div style="font-size: 1.1rem; font-weight: 900; margin-top: 4px;">
              ${escapeHtml(bestTurn.playerName)} — ${toFarsiDigits(bestTurn.correct)} کلمه در یک نوبت!
            </div>
          </section>
        `
            : ''
        }

        <section class="card">
          <div class="card-title">📊 جدول امتیاز بازیکنان</div>
          ${sortedPlayers
            .map((p, idx) => {
              const pts = g.scores.players[p.id] || 0;
              const teamDot =
                settings.mode === 'teams' ? (p.team === 'blue' ? '🔵 ' : '🔴 ') : '';
              return `
                <div class="rank-row ${idx === 0 ? 'first' : ''}">
                  <span>${idx === 0 ? '🥇 ' : `${toFarsiDigits(idx + 1)}. `}${teamDot}${escapeHtml(p.name)}</span>
                  <span>${toFarsiDigits(pts)} امتیاز</span>
                </div>
              `;
            })
            .join('')}
        </section>

        ${
          isHost
            ? `
          <button id="btn-play-again" class="btn btn-green">🔄 برگشت به اتاق (بازی دوباره)</button>
        `
            : `
          <div class="card" style="text-align:center; color:#cbd5e1; font-weight:700;">
            منتظر میزبان برای شروع دور جدید...
          </div>
        `
        }
        <button id="btn-leave-end" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    const againBtn = document.getElementById('btn-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => sendWS({ type: 'back_to_lobby' }));
    }
    document.getElementById('btn-leave-end').addEventListener('click', () => leaveToHome());
  }

  // --- Bootstrap ---
  async function init() {
    updateForeheadViewport();
    try {
      const res = await fetch('/api/categories');
      const data = await res.json();
      state.categories = data.categories || [];
    } catch (_) {
      state.categories = [];
    }
    try {
      const gamesRes = await fetch('/api/games');
      const gamesData = await gamesRes.json();
      state.games = gamesData.games || [];
    } catch (_) {
      state.games = [];
    }
    render();
  }

  init();
})();
