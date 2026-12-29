(() => {
  const $app = document.getElementById('app');
  const $toast = document.getElementById('toast');

  const ROOM_SESSION_KEY = 'gg_roomSession';
  const ROOM_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

  // --- Persistent Identity & Preferences (localStorage for Safari/PWA reload survival) ---
  let playerId = localStorage.getItem('gg_playerId') || sessionStorage.getItem('gg_playerId');
  if (!playerId) {
    playerId = Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);
  }
  localStorage.setItem('gg_playerId', playerId);

  const savedUsername = (localStorage.getItem('gg_username') || '').trim();
  const initialRoute = parseRoute(window.location.pathname, window.location.search);
  const initialRoomParam = initialRoute.type === 'room' ? initialRoute.code : '';
  let navDepth = 0;

  function parseRoute(pathname = location.pathname, search = location.search) {
    const cleanPath = (pathname || '/').replace(/\/+$/, '') || '/';
    const params = new URLSearchParams(search || '');

    const roomMatch = cleanPath.match(/^\/room\/(\d{4,5})$/);
    if (roomMatch) return { type: 'room', code: roomMatch[1] };

    const legacyRoom = (params.get('room') || '').replace(/\D/g, '').slice(0, 5);
    if (cleanPath === '/' && legacyRoom.length >= 4) return { type: 'room', code: legacyRoom };

    const profileMatch = cleanPath.match(/^\/profile\/(.+)$/);
    if (profileMatch) {
      let username = profileMatch[1];
      try {
        username = decodeURIComponent(username);
      } catch (_) {}
      return { type: 'profile', username };
    }

    if (cleanPath === '/solo') return { type: 'solo' };
    return { type: 'home' };
  }

  function setRouteUrl(url, { replace = false } = {}) {
    const current = location.pathname + location.search;
    if (current === url) return;
    if (replace) {
      window.history.replaceState({ app: true, depth: navDepth }, '', url);
    } else {
      navDepth += 1;
      window.history.pushState({ app: true, depth: navDepth }, '', url);
    }
  }

  function goBackOrHome() {
    if (navDepth > 0) {
      window.history.back();
    } else {
      navigateHome({ replace: true });
    }
  }

  function navigateHome({ replace = false } = {}) {
    state.view = state.username ? 'home' : 'auth';
    setRouteUrl('/', { replace });
    render();
  }

  const state = {
    view: savedUsername ? 'home' : 'auth', // 'auth' | 'home' | 'profile' | 'solo_setup' | 'solo_countdown' | 'solo_active' | 'solo_summary' | 'room'
    username: savedUsername,
    authTab: 'signin', // 'signin' | 'register'
    authInput: '',
    authError: '',
    authErrorKind: null, // 'not_found' | 'taken' | null
    authLoading: false,
    joinCode: initialRoomParam,
    selectedHomeGame: 'headsup',
    categories: [],
    games: [],
    connected: false,
    autoRejoining: false,
    autoRejoinSource: null, // 'storage' | 'url' | null
    sessionReplaced: false,
    lastServerMsgAt: 0,
    syncWatchdogTimer: null,
    ws: null,
    reconnectTimer: null,
    serverOffsetMs: 0,
    room: null,
    game: null,
    you: playerId,
    showQr: false,
    showGameSwitcher: false,
    invertTilt: localStorage.getItem('gg_invertTilt') === '1',
    sensorStatus: 'idle', // idle | active | unsupported | denied
    flashType: null, // 'correct' | 'pass' | null
    flashTimer: null,
    lastCountdownBeep: null,
    lastUrgentSecond: null,
    // Profile view state
    profile: {
      username: '',
      returnView: 'home',
      loading: false,
      error: '',
      data: null,
      confirmingDelete: false,
      deleting: false,
    },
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

  // --- Room Session Persistence (Auto-Rejoin after refresh / closing Safari) ---
  function saveRoomSession(roomCode) {
    if (!roomCode || !state.username) return;
    try {
      localStorage.setItem(
        ROOM_SESSION_KEY,
        JSON.stringify({
          playerId: state.you,
          roomCode: String(roomCode),
          username: state.username,
          updatedAt: Date.now(),
        })
      );
    } catch (_) {}
  }

  function loadRoomSession() {
    try {
      const raw = localStorage.getItem(ROOM_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.roomCode || !parsed.username || !parsed.updatedAt) return null;
      if (Date.now() - Number(parsed.updatedAt) > ROOM_SESSION_TTL_MS) {
        localStorage.removeItem(ROOM_SESSION_KEY);
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function clearRoomSession() {
    try {
      localStorage.removeItem(ROOM_SESSION_KEY);
    } catch (_) {}
  }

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
    const winW = window.innerWidth || document.documentElement.clientWidth || 390;
    const winH = window.innerHeight || document.documentElement.clientHeight || 844;
    const vpW = Math.round(useVV && vv.width ? Math.min(vv.width, winW) : winW);
    const vpH = Math.round(useVV && vv.height ? Math.min(vv.height, winH) : winH);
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
    const isHeadsUpRoom =
      state.view === 'room' &&
      state.room &&
      state.room.settings &&
      state.room.settings.gameType === 'headsup';
    if (
      isHeadsUpRoom &&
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
      this.armed = false;
      this.smoothedZ = 0;
      this.cooldownUntil = Date.now() + 550;

      if (typeof DeviceMotionEvent === 'undefined') {
        state.sensorStatus = 'unsupported';
        return;
      }

      this.handler = (event) => {
        const acc = event.accelerationIncludingGravity;
        if (!acc || typeof acc.z !== 'number') return;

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
  function updateConnectionIndicators() {
    document.querySelectorAll('[data-conn-pill]').forEach((el) => {
      el.classList.toggle('ok', state.connected);
      el.classList.toggle('reconnecting', !state.connected);
      el.textContent = state.connected ? '🟢 متصل' : '🟡 اتصال مجدد...';
    });
  }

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
      state.sessionReplaced = false;
      state.lastServerMsgAt = Date.now();
      clearTimeout(state.syncWatchdogTimer);
      state.syncWatchdogTimer = null;
      updateConnectionIndicators();
      if (onOpenCallback) {
        onOpenCallback();
      } else if (state.view === 'room' && state.room && state.room.code) {
        sendWS({
          type: 'join_room',
          code: state.room.code,
          username: state.username,
          playerId: state.you,
        });
      }
    });

    ws.addEventListener('message', (ev) => {
      state.lastServerMsgAt = Date.now();
      if (state.syncWatchdogTimer) {
        clearTimeout(state.syncWatchdogTimer);
        state.syncWatchdogTimer = null;
      }

      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }

      if (msg.type === 'session_replaced') {
        state.sessionReplaced = true;
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = null;
        clearTimeout(state.syncWatchdogTimer);
        state.syncWatchdogTimer = null;
        clearRoomSession();
        showToast(msg.message || 'نشست شما در تب یا دستگاه دیگری باز شد.');
        leaveToHome(true);
        return;
      }

      if (msg.type === 'error') {
        if (msg.code === 'ROOM_NOT_FOUND' && state.autoRejoining) {
          const source = state.autoRejoinSource;
          state.autoRejoining = false;
          state.autoRejoinSource = null;
          clearRoomSession();
          if (location.pathname.startsWith('/room/')) {
            setRouteUrl('/', { replace: true });
          }
          // H9: Explicit /room/<code> invite link shows a clear toast; silent storage auto-rejoin stays quiet
          if (source === 'url') {
            showToast(msg.message || 'اتاقی با این کد پیدا نشد یا بسته شده!');
          }
          return;
        }
        state.autoRejoining = false;
        state.autoRejoinSource = null;
        showToast(msg.message || 'خطایی رخ داد');
        return;
      }

      if (msg.type === 'kicked') {
        clearRoomSession();
        showToast('از اتاق خارج شدی');
        leaveToHome(true);
        return;
      }

      if (msg.type === 'profile_deleted') {
        state.sessionReplaced = true;
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = null;
        cleanupActiveSession(true, { closeSocket: true });
        localStorage.removeItem('gg_username');
        localStorage.removeItem('gg_memberToken');
        state.username = '';
        state.view = 'auth';
        setRouteUrl('/', { replace: true });
        render();
        showToast('پروفایل شما حذف شد و نام کاربری آزاد گردید.');
        return;
      }

      if (msg.type === 'state') {
        const wasAutoRejoining = state.autoRejoining;
        const wasInRoom = state.view === 'room';
        state.autoRejoining = false;
        state.autoRejoinSource = null;
        const prevPhase = state.game ? state.game.phase : null;
        const prevHostId = state.room ? state.room.hostId : null;
        if (typeof msg.serverTime === 'number') {
          state.serverOffsetMs = msg.serverTime - Date.now();
        }
        if (msg.you && msg.you !== state.you) {
          playerId = msg.you;
          state.you = msg.you;
        } else {
          state.you = msg.you || state.you;
          playerId = state.you;
        }
        localStorage.setItem('gg_playerId', state.you);
        state.room = msg.room;
        state.game = msg.game;
        state.view = 'room';

        saveRoomSession(state.room.code);

        // Notify immediately if Host role was transferred to this player!
        if (
          wasInRoom &&
          prevHostId &&
          prevHostId !== state.you &&
          state.room &&
          state.room.hostId === state.you
        ) {
          showToast('👑 شما الان میزبان اتاق شدید!');
        }

        // Push clean room URL when entering from Home; replace on updates/rejoins
        const roomUrl = `/room/${encodeURIComponent(state.room.code)}`;
        setRouteUrl(roomUrl, { replace: wasInRoom || wasAutoRejoining });

        // Manage tilt sensor lifecycle for multiplayer active player (Heads Up! only)
        const isHeadsUpGame =
          state.room && state.room.settings && state.room.settings.gameType === 'headsup';
        const isActiveMe =
          isHeadsUpGame &&
          state.game.phase === 'turn_active' &&
          state.game.activePlayerId === state.you;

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

        if (isHeadsUpGame && prevPhase === 'turn_active' && state.game.phase === 'turn_summary') {
          sfx.timeUp();
        }

        if (window.StopClockUI && typeof window.StopClockUI.onStateUpdate === 'function') {
          window.StopClockUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }
        if (window.PublicGoodsUI && typeof window.PublicGoodsUI.onStateUpdate === 'function') {
          window.PublicGoodsUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }
        if (window.WerewordsUI && typeof window.WerewordsUI.onStateUpdate === 'function') {
          window.WerewordsUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }
        if (window.FakinItUI && typeof window.FakinItUI.onStateUpdate === 'function') {
          window.FakinItUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }
        if (window.AvalonUI && typeof window.AvalonUI.onStateUpdate === 'function') {
          window.AvalonUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }
        if (window.FishbowlUI && typeof window.FishbowlUI.onStateUpdate === 'function') {
          window.FishbowlUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }
        if (window.DowrUI && typeof window.DowrUI.onStateUpdate === 'function') {
          window.DowrUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }
        if (window.ReverseCharadesUI && typeof window.ReverseCharadesUI.onStateUpdate === 'function') {
          window.ReverseCharadesUI.onStateUpdate(prevPhase, state, getStopClockCtx(), msg);
        }

        if (msg.lastAction && isActiveMe) {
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
      if (state.ws !== ws) return;
      state.connected = false;
      clearTimeout(state.syncWatchdogTimer);
      state.syncWatchdogTimer = null;
      updateConnectionIndicators();
      if (!ws._intentionalClose && !state.sessionReplaced && state.view === 'room' && state.room) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(() => connectWS(), 1800);
      }
    });
  }

  // Mobile Safari / Foreground Wakeup Sync: detects zombie sockets and forces instant state resync
  function syncOnWakeup() {
    if (state.sessionReplaced || state.view !== 'room' || !state.room || !state.room.code) return;

    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
      if (state.ws) {
        const stale = state.ws;
        state.ws = null;
        try {
          stale.close();
        } catch (_) {}
      }
      state.connected = false;
      updateConnectionIndicators();
      connectWS();
      return;
    }

    const syncSentAt = Date.now();
    try {
      state.ws.send(JSON.stringify({ type: 'ping_sync' }));
    } catch (_) {
      const stale = state.ws;
      state.ws = null;
      try {
        stale.close();
      } catch (_2) {}
      state.connected = false;
      updateConnectionIndicators();
      connectWS();
      return;
    }

    clearTimeout(state.syncWatchdogTimer);
    state.syncWatchdogTimer = setTimeout(() => {
      state.syncWatchdogTimer = null;
      if (state.sessionReplaced || state.view !== 'room' || !state.room) return;
      if (state.lastServerMsgAt >= syncSentAt) return;
      // Zombie socket detected (e.g., iOS Safari after screen lock) -> force reconnect + rejoin!
      const dead = state.ws;
      state.ws = null;
      state.connected = false;
      updateConnectionIndicators();
      if (dead) {
        try {
          dead.close();
        } catch (_) {}
      }
      connectWS();
    }, 2200);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncOnWakeup();
  });
  window.addEventListener('pageshow', () => syncOnWakeup());
  window.addEventListener('online', () => syncOnWakeup());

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

  function cleanupActiveSession(alreadyLeft = false, { closeSocket = false } = {}) {
    tilt.stop();
    releaseWakeLock();
    unlockLandscape();
    clearSoloTimers();
    if (window.StopClockUI && typeof window.StopClockUI.cleanup === 'function') {
      window.StopClockUI.cleanup();
    }
    if (window.PublicGoodsUI && typeof window.PublicGoodsUI.cleanup === 'function') {
      window.PublicGoodsUI.cleanup();
    }
    if (window.WerewordsUI && typeof window.WerewordsUI.cleanup === 'function') {
      window.WerewordsUI.cleanup();
    }
    if (window.FakinItUI && typeof window.FakinItUI.cleanup === 'function') {
      window.FakinItUI.cleanup();
    }
    if (window.AvalonUI && typeof window.AvalonUI.cleanup === 'function') {
      window.AvalonUI.cleanup();
    }
    if (window.FishbowlUI && typeof window.FishbowlUI.cleanup === 'function') {
      window.FishbowlUI.cleanup();
    }
    if (window.DowrUI && typeof window.DowrUI.cleanup === 'function') {
      window.DowrUI.cleanup();
    }
    if (window.ReverseCharadesUI && typeof window.ReverseCharadesUI.cleanup === 'function') {
      window.ReverseCharadesUI.cleanup();
    }
    clearTimeout(state.syncWatchdogTimer);
    state.syncWatchdogTimer = null;
    clearRoomSession();
    state.showQr = false;
    state.showGameSwitcher = false;
    const activeWs = state.ws;
    const sentLeave = Boolean(
      !alreadyLeft && state.room && activeWs && activeWs.readyState === WebSocket.OPEN
    );
    if (sentLeave) {
      sendWS({ type: 'leave_room' });
    }
    state.room = null;
    state.game = null;
    if (closeSocket && activeWs) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
      activeWs._intentionalClose = true;
      state.ws = null;
      state.connected = false;
      const closeFn = () => {
        try {
          activeWs.close();
        } catch (_) {}
      };
      if (sentLeave) {
        setTimeout(closeFn, 80);
      } else {
        closeFn();
      }
    }
  }

  function leaveToHome(alreadyLeft = false) {
    cleanupActiveSession(alreadyLeft);
    state.view = state.username ? 'home' : 'auth';
    setRouteUrl('/', { replace: true });
    render();
  }

  function signOutUser() {
    cleanupActiveSession(false);
    localStorage.removeItem('gg_username');
    localStorage.removeItem('gg_memberToken');
    state.username = '';
    state.authInput = '';
    state.authError = '';
    state.authErrorKind = null;
    state.authTab = 'signin';
    state.view = 'auth';
    setRouteUrl('/', { replace: true });
    render();
  }

  // --- Member Auth, Profile & Leaderboard API Calls ---
  async function submitAuth(modeOverride) {
    const mode = modeOverride || state.authTab;
    const raw = (state.authInput || '').trim();
    if (raw.length < 2) {
      state.authError = 'نام کاربری باید حداقل ۲ کاراکتر (حروف یا عدد) باشد.';
      state.authErrorKind = null;
      render();
      return;
    }

    state.authLoading = true;
    state.authError = '';
    state.authErrorKind = null;
    render();

    try {
      const endpoint = mode === 'register' ? '/api/members/register' : '/api/members/signin';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: raw }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.ok) {
        state.authLoading = false;
        state.authError = data.error || 'خطایی رخ داد. دوباره امتحان کن.';
        if (res.status === 404) state.authErrorKind = 'not_found';
        else if (res.status === 409) state.authErrorKind = 'taken';
        else state.authErrorKind = null;
        render();
        return;
      }

      const handle = (data.member && data.member.username) || raw.toLowerCase();
      state.username = handle;
      state.authLoading = false;
      state.authError = '';
      state.authErrorKind = null;
      localStorage.setItem('gg_username', handle);
      if (data.token) {
        localStorage.setItem('gg_memberToken', data.token);
      }
      showToast(mode === 'register' ? `خوش اومدی @${handle}! 🎉` : `خوش برگشتی @${handle}! 👋`);
      const routeAfterAuth = parseRoute();
      if (routeAfterAuth.type === 'room') {
        state.joinCode = routeAfterAuth.code;
        state.view = 'home';
        render();
        sendWS({
          type: 'join_room',
          code: routeAfterAuth.code,
          username: state.username,
          playerId: state.you,
        });
      } else {
        applyRoute(routeAfterAuth, { skipHistory: true });
      }
    } catch (_) {
      state.authLoading = false;
      state.authError = 'ارتباط با سرور برقرار نشد. اینترنت رو چک کن.';
      state.authErrorKind = null;
      render();
    }
  }

  async function openProfile(username, returnView = 'home', { skipHistory = false, replace = false } = {}) {
    const target = (state.username || username || '').trim();
    if (!target) return;
    state.profile = {
      username: target,
      returnView,
      loading: true,
      error: '',
      data: null,
      confirmingDelete: false,
      deleting: false,
    };
    state.view = 'profile';
    if (!skipHistory) {
      setRouteUrl(`/profile/${encodeURIComponent(target)}`, { replace });
    }
    render();

    try {
      const res = await fetch(`/api/members/${encodeURIComponent(target)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        state.profile.loading = false;
        state.profile.error = data.error || 'پروفایل پیدا نشد.';
        render();
        return;
      }
      state.profile.loading = false;
      state.profile.data = data;
      render();
    } catch (_) {
      state.profile.loading = false;
      state.profile.error = 'خطا در دریافت اطلاعات پروفایل.';
      render();
    }
  }

  async function deleteOwnProfile() {
    const target = (state.username || '').trim();
    if (!target || state.profile.deleting) return;

    state.profile.deleting = true;
    render();

    try {
      let memberToken = (localStorage.getItem('gg_memberToken') || '').trim();
      if (!memberToken) {
        // Silently refresh HMAC token once for pre-deploy logged-in sessions
        const refreshRes = await fetch('/api/members/signin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: target }),
        });
        const refreshData = await refreshRes.json().catch(() => ({}));
        if (refreshRes.ok && refreshData.ok && refreshData.token) {
          memberToken = refreshData.token;
          localStorage.setItem('gg_memberToken', memberToken);
        }
      }

      const res = await fetch(`/api/members/${encodeURIComponent(target)}`, {
        method: 'DELETE',
        headers: memberToken ? { 'X-Member-Token': memberToken } : {},
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        state.profile.deleting = false;
        showToast(data.error || 'حذف پروفایل با خطا مواجه شد. دوباره امتحان کن.');
        render();
        return;
      }

      // Cleanly leave any room (flushing leave_room before deferred close) and wipe local identity
      cleanupActiveSession(false, { closeSocket: true });
      localStorage.removeItem('gg_username');
      localStorage.removeItem('gg_memberToken');
      localStorage.removeItem('gg_playerId');
      sessionStorage.removeItem('gg_playerId');
      playerId = Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);
      localStorage.setItem('gg_playerId', playerId);
      state.you = playerId;
      state.username = '';
      state.authInput = '';
      state.authError = '';
      state.authErrorKind = null;
      state.authTab = 'signin';
      state.profile = {
        username: '',
        returnView: 'home',
        loading: false,
        error: '',
        data: null,
        confirmingDelete: false,
        deleting: false,
      };
      state.view = 'auth';
      setRouteUrl('/', { replace: true });
      render();
      showToast('پروفایل شما حذف شد و نام کاربری آزاد گردید.');
    } catch (_) {
      state.profile.deleting = false;
      showToast('ارتباط با سرور برقرار نشد. اینترنت رو چک کن.');
      render();
    }
  }

  function openSoloSetup({ skipHistory = false, replace = false } = {}) {
    state.view = 'solo_setup';
    if (!skipHistory) {
      setRouteUrl('/solo', { replace });
    }
    render();
  }

  function applyRoute(route, { skipHistory = true } = {}) {
    if (!state.username) {
      state.view = 'auth';
      render();
      return;
    }
    if (route.type === 'profile') {
      openProfile(state.username, 'home', { skipHistory });
      return;
    }
    if (route.type === 'solo') {
      openSoloSetup({ skipHistory });
      return;
    }
    if (route.type === 'room' && route.code) {
      state.joinCode = route.code;
      state.view = 'home';
      render();
      sendWS({
        type: 'join_room',
        code: route.code,
        username: state.username,
        playerId: state.you,
      });
      return;
    }
    state.view = 'home';
    render();
  }

  // Handle browser / phone Back & Forward buttons
  window.addEventListener('popstate', (ev) => {
    const nextRoute = parseRoute();

    // Protect against accidentally backing out of an active multiplayer game
    if (state.view === 'room' && state.room) {
      const stillSameRoom = nextRoute.type === 'room' && nextRoute.code === state.room.code;
      if (!stillSameRoom) {
        const isLiveGame =
          state.game && state.game.phase !== 'lobby' && state.game.phase !== 'game_over';
        if (isLiveGame && !window.confirm('بازی در جریانه! مطمئنی می‌خوای از اتاق خارج بشی؟')) {
          setRouteUrl(`/room/${encodeURIComponent(state.room.code)}`);
          return;
        }
        cleanupActiveSession(false);
      }
    } else if (state.view === 'solo_countdown' || state.view === 'solo_active') {
      clearSoloTimers();
      tilt.stop();
      releaseWakeLock();
      unlockLandscape();
      clearTimeout(state.flashTimer);
      state.flashType = null;
    }

    navDepth = ev.state && typeof ev.state.depth === 'number' ? ev.state.depth : 0;
    applyRoute(nextRoute, { skipHistory: true });
  });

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
    if (
      state.view === 'room' &&
      state.room &&
      state.room.settings &&
      state.room.settings.gameType === 'stop-clock' &&
      window.StopClockUI &&
      typeof window.StopClockUI.onKeyDown === 'function'
    ) {
      window.StopClockUI.onKeyDown(e, getStopClockCtx());
      return;
    }

    const isSoloActive = state.view === 'solo_active';
    const isMultiActive =
      state.view === 'room' &&
      state.room &&
      state.room.settings &&
      state.room.settings.gameType === 'headsup' &&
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

    // Update Late-Joiner Approval countdown if visible
    if (
      state.view === 'room' &&
      state.room &&
      state.room.pendingJoinRequest &&
      state.room.pendingJoinRequest.approverId === state.you
    ) {
      const ljEl = document.getElementById('late-join-countdown');
      if (ljEl) {
        const rem = Math.max(0, Math.ceil((state.room.pendingJoinRequest.expiresAt - nowServer) / 1000));
        ljEl.textContent = `⏱ ${toFarsiDigits(rem)} ثانیه`;
      }
    }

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

    // 2. Active turn timer update (Solo & Heads Up! multiplayer)
    if (
      state.view === 'solo_active' ||
      (state.view === 'room' &&
        state.room &&
        state.room.settings &&
        state.room.settings.gameType === 'headsup' &&
        state.game &&
        state.game.phase === 'turn_active')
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

  /**
   * Format total seconds played in Farsi:
   * - Under 2 hours (< 120 min): minutes only (e.g. "۴۵ دقیقه", "۰ دقیقه", NEVER raw seconds)
   * - 2 hours or more (>= 120 min): hours and minutes (e.g. "۲ ساعت و ۱۵ دقیقه", or "۲ ساعت")
   */
  function formatDurationFa(totalSeconds) {
    const secs = Math.max(0, Number(totalSeconds) || 0);
    const mins = Math.round(secs / 60);
    if (mins < 120) {
      return `${toFarsiDigits(mins)} دقیقه`;
    }
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (remMins === 0) {
      return `${toFarsiDigits(hours)} ساعت`;
    }
    return `${toFarsiDigits(hours)} ساعت و ${toFarsiDigits(remMins)} دقیقه`;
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

  function getGameInfo(gameType) {
    const found = state.games.find((g) => g.id === gameType);
    if (found) return found;
    if (gameType === 'stop-clock') {
      return {
        id: 'stop-clock',
        nameFa: 'ساعت مخفی',
        nameEn: 'Stop Clock',
        emoji: '⏱️',
        minPlayers: 2,
        maxPlayers: 16,
        descriptionFa: 'شمارش معکوس پنهان! هر کی دیرتر بزنه حذف می‌شه و کمترین اختلاف زمان برنده است.',
      };
    }
    if (gameType === 'public-goods') {
      return {
        id: 'public-goods',
        nameFa: 'صندوق حبابی و دوئل طلایی',
        nameEn: 'Bubble Pot & Golden Balls',
        emoji: '💰',
        minPlayers: 2,
        maxPlayers: 16,
        descriptionFa: 'با ۲۰ سکه شروع کن! اگه کل صندوق بین کف و سقف بمونه سکه‌هات ۲× می‌شه؛ کم باشه مالیات رکود و زیاد باشه حباب می‌ترکه — آخرش دوئل طلایی (تقسیم یا دزدی)!',
      };
    }
    if (gameType === 'werewords-insider') {
      return {
        id: 'werewords-insider',
        nameFa: 'گرگینه کلمات',
        nameEn: 'Werewords',
        emoji: '🐺',
        minPlayers: 4,
        maxPlayers: 16,
        descriptionFa: 'با سوال بله و نه کلمه مخفی رو پیدا کن — مراقب گرگینه‌ها و مرلین باش!',
      };
    }
    if (gameType === 'fakin-it') {
      return {
        id: 'fakin-it',
        nameFa: 'تابلو نکن!',
        nameEn: "Fakin' It",
        emoji: '🕵️',
        minPlayers: 4,
        maxPlayers: 16,
        descriptionFa: 'همه همزمان یه حرکت حضوری انجام می‌دن جز جاسوس! کی داره از رو بقیه تقلید می‌کنه؟',
      };
    }
    if (gameType === 'avalon') {
      return {
        id: 'avalon',
        nameFa: 'آوالون',
        nameEn: 'Avalon',
        emoji: '⚔️',
        minPlayers: 5,
        maxPlayers: 12,
        descriptionFa: 'تیم خوب در برابر تیم بد! تیم ماموریت بساز، رای بده و حواست به مرلین و خرابکارها باشه.',
      };
    }
    if (gameType === 'fishbowl') {
      return {
        id: 'fishbowl',
        nameFa: 'تنگ ماهی',
        nameEn: 'Fishbowl',
        emoji: '🐠',
        minPlayers: 2,
        maxPlayers: 16,
        descriptionFa: 'همه کلمه‌های خودشون رو می‌ریزن تو تنگ ماهی! همون کلمه‌ها در ۳ دور خنده‌دار: توضیح آزاد، فقط ۱ کلمه، و پانتومیم!',
      };
    }
    if (gameType === 'dowr') {
      return {
        id: 'dowr',
        nameFa: 'دُور',
        nameEn: 'Dowr',
        emoji: '🔄',
        minPlayers: 2,
        maxPlayers: 16,
        descriptionFa: 'تیم‌های دو نفره روبه‌روی هم تو دایره! کلمه رو توضیح بده، تایمر تیمت رو متوقف کن و نوبت رو بچرخون؛ تیمی که وقتش تموم شه حذف می‌شه!',
      };
    }
    if (gameType === 'reverse-charades') {
      return {
        id: 'reverse-charades',
        nameFa: 'عروسک‌گردان',
        nameEn: 'Reverse Charades',
        emoji: '🎭',
        minPlayers: 4,
        maxPlayers: 16,
        descriptionFa: 'پانتومیم برعکس در تیم‌های ۲ نفره! کارگردان فقط با دستور دادن به بدن هم‌تیمی‌ش کمک می‌کنه تا خودش حدس بزنه داره چیکار می‌کنه!',
      };
    }
    return {
      id: gameType || 'headsup',
      nameFa: 'هدزآپ',
      nameEn: 'Farsi Heads Up!',
      emoji: '🎯',
      minPlayers: 2,
      maxPlayers: 16,
      descriptionFa: 'گوشی رو بذار روی پیشونیت و با راهنمایی دوستات و تکون دادن سر، کلمه‌های فارسی رو حدس بزن!',
    };
  }

  function getHostUsername() {
    if (!state.room || !Array.isArray(state.room.players)) return 'میزبان';
    const host = state.room.players.find((p) => p.id === state.room.hostId);
    return (host && (host.username || host.name)) || 'میزبان';
  }

  function renderHostBadgeHtml() {
    if (!state.room) return '';
    if (state.you === state.room.hostId) {
      return '<span class="host-badge host-badge-self">👑 شما میزبان هستید</span>';
    }
    return `<span class="host-badge host-badge-other">👑 میزبان: <span dir="ltr">@${escapeHtml(getHostUsername())}</span></span>`;
  }

  function patchHostSlot(root = document) {
    const slot = root && typeof root.querySelector === 'function' ? root.querySelector('#gg-host-slot') : null;
    if (!slot) return;
    const html = renderHostBadgeHtml();
    if (slot.innerHTML !== html) slot.innerHTML = html;
  }

  function confirmAndGoHome() {
    if (
      state.view === 'room' &&
      state.room &&
      state.game &&
      state.game.phase !== 'lobby' &&
      state.game.phase !== 'game_over'
    ) {
      const ok = window.confirm(
        'بازی هنوز در جریانه! بری صفحه اصلی؟ (هر وقت بخوای می‌تونی با همین نام کاربری برگردی تو اتاق)'
      );
      if (!ok) return;
    }
    leaveToHome();
  }

  function renderRoomTopControls(extraRightHtml = '') {
    return `
      <div class="room-top-bar">
        <button id="btn-gg-home" type="button" class="btn-home-pill">🏠 صفحه اصلی</button>
        <div class="room-top-bar-right">
          <span id="gg-host-slot">${renderHostBadgeHtml()}</span>
          ${extraRightHtml}
        </div>
      </div>
    `;
  }

  function bindRoomTopControls(root = document) {
    const homeBtn =
      root && typeof root.querySelector === 'function'
        ? root.querySelector('#btn-gg-home')
        : document.getElementById('btn-gg-home');
    if (homeBtn) {
      homeBtn.addEventListener('click', () => confirmAndGoHome());
    }
  }

  function getStopClockCtx() {
    return {
      state,
      sendWS,
      toFarsiDigits,
      escapeHtml,
      getHostUsername,
      renderHostBadgeHtml,
      renderRoomTopControls,
      bindRoomTopControls,
      patchHostSlot,
      confirmAndGoHome,
      renderConnectionPill,
      renderLateJoinOverlays,
      bindLateJoinHandlers,
      leaveToHome,
      ensureAudio,
      playTone,
      showToast,
    };
  }

  // --- Shared UI Primitives ---
  function renderConnectionPill() {
    return `<span data-conn-pill class="conn-pill ${state.connected ? 'ok' : 'reconnecting'}">${
      state.connected ? '🟢 متصل' : '🟡 اتصال مجدد...'
    }</span>`;
  }

  function renderSensorStatus(isMultiplayer) {
    if (state.sensorStatus === 'active') {
      return '<span class="sensor-status-pill">📡 سنسور حرکتی فعال • سر به پایین: درست | سر به بالا: رد</span>';
    }
    if (state.sensorStatus === 'denied') {
      return `<span class="sensor-status-pill warn">⚠️ دسترسی سنسور بسته است${isMultiplayer ? ' • دوستان می‌تونن ثبت کنن' : ''}</span>`;
    }
    return `<span class="sensor-status-pill warn">📡 سنسور در دسترس نیست${isMultiplayer ? ' • دوستان می‌تونن ثبت کنن' : ''}</span>`;
  }

  /**
   * Renders late-joiner banners & approver prompt (NEVER rendered during active forehead mode).
   */
  function renderLateJoinOverlays() {
    if (!state.room || !state.game || isForeheadMode()) return '';
    if (state.game.phase === 'lobby' || state.game.phase === 'game_over') return '';

    const parts = [];
    const me = state.room.players.find((p) => p.id === state.you);
    const pending = state.room.pendingJoinRequest;

    if (me && me.waitingForNextRound) {
      if (!state.room.supportsMidGameJoin) {
        parts.push(`
          <div class="late-join-banner">
            ⏳ بازی در جریانه — از دست بعدی به بازی اضافه می‌شی!
          </div>
        `);
      } else if (pending && pending.targetPlayerId === state.you) {
        parts.push(`
          <div class="late-join-banner">
            ⏳ درخواست ورودت به همین دور ارسال شد — منتظر تایید...
          </div>
        `);
      } else {
        parts.push(`
          <div class="late-join-banner">
            👀 الان به عنوان تماشاچی می‌بینی — از دور بعدی به بازی اضافه می‌شی!
          </div>
        `);
      }
    }

    if (pending && pending.approverId === state.you) {
      const nowServer = Date.now() + state.serverOffsetMs;
      const remSec = Math.max(0, Math.ceil((pending.expiresAt - nowServer) / 1000));
      parts.push(`
        <div class="late-join-prompt" role="dialog" aria-label="درخواست ورود بازیکن جدید">
          <div class="late-join-prompt-top">
            <span style="font-weight: 800; font-size: 0.86rem; color: #ddd6fe;">👋 بازیکن جدید وارد اتاق شد</span>
            <span id="late-join-countdown" class="late-join-timer">⏱ ${toFarsiDigits(remSec)} ثانیه</span>
          </div>
          <div class="late-join-text">
            <span dir="ltr" style="color:#fef08a;">@${escapeHtml(pending.username)}</span> الان وارد اتاق شد! همین دور وارد بازی بشه یا دور بعدی؟
          </div>
          ${
            pending.escalated
              ? '<div class="late-join-sub">⚡ میزبان پاسخ نداد — تصمیم با شماست!</div>'
              : ''
          }
          <div class="late-join-actions">
            <button id="btn-lj-current" class="btn btn-green btn-sm" style="width:100%; min-height:44px;">
              ✅ همین دور بیاد
            </button>
            <button id="btn-lj-next" class="btn btn-secondary btn-sm" style="width:100%; min-height:44px;">
              ⏭️ دور بعدی
            </button>
          </div>
        </div>
      `);
    }

    return parts.join('');
  }

  function bindLateJoinHandlers() {
    const pending = state.room && state.room.pendingJoinRequest;
    if (!pending || pending.approverId !== state.you) return;
    const btnCurrent = document.getElementById('btn-lj-current');
    const btnNext = document.getElementById('btn-lj-next');
    if (btnCurrent) {
      btnCurrent.addEventListener('click', () => {
        sendWS({
          type: 'respond_late_join',
          targetPlayerId: pending.targetPlayerId,
          decision: 'current',
        });
      });
    }
    if (btnNext) {
      btnNext.addEventListener('click', () => {
        sendWS({
          type: 'respond_late_join',
          targetPlayerId: pending.targetPlayerId,
          decision: 'next',
        });
      });
    }
  }

  // --- Main Render Router ---
  function render() {
    syncForeheadOrientation();
    if (state.view === 'auth' || !state.username) return renderAuth();
    if (state.view === 'home') return renderHome();
    if (state.view === 'profile') return renderProfile();
    if (state.view === 'solo_setup') return renderSoloSetup();
    if (state.view === 'solo_countdown') return renderSoloCountdown();
    if (state.view === 'solo_active') return renderSoloActive();
    if (state.view === 'solo_summary') return renderSoloSummary();
    if (state.view === 'room' && state.room && state.game) return renderRoom();
    renderHome();
  }

  // --- 1. Single Username Sign-In / Create Screen (Zero Passwords, Zero Extra Name Field) ---
  function renderAuth() {
    const isRegister = state.authTab === 'register';
    $app.innerHTML = `
      <main class="screen">
        <div class="hero">
          <div class="hero-badge">🎉 بازی‌های گروهی ۲ تا ۱۶ نفره</div>
          <h1>بازی‌های دورهمی</h1>
          <p>بازی‌های دورهمی و گروهی با موبایل برای جمع‌های حضوری — هرکی با گوشی خودش، بدون نیاز به رمز عبور!</p>
        </div>

        <section class="card">
          <div class="auth-explain">
            👤 با نام کاربری می‌تونی پروفایل، زمان بازی و امتیازاتت رو ببینی.
          </div>

          <div class="seg-group" style="margin-bottom: 14px;">
            <button id="tab-signin" class="seg-btn ${!isRegister ? 'active' : ''}" type="button">
              🔑 ورود با نام کاربری
            </button>
            <button id="tab-register" class="seg-btn ${isRegister ? 'active' : ''}" type="button">
              ✨ ساخت نام کاربری جدید
            </button>
          </div>

          <label class="field-label" for="auth-username-input">نام کاربری</label>
          <input
            id="auth-username-input"
            class="input"
            type="text"
            maxlength="32"
            autocomplete="off"
            autocapitalize="none"
            placeholder="نام کاربری خود را بنویسید"
            value="${escapeHtml(state.authInput)}"
          />

          <div style="height: 14px"></div>
          <button id="btn-auth-submit" class="btn ${isRegister ? 'btn-green' : 'btn-primary'}" ${
            state.authLoading ? 'disabled' : ''
          }>
            ${
              state.authLoading
                ? '⏳ در حال بررسی...'
                : isRegister
                ? '✨ ساخت نام کاربری و شروع'
                : '🔑 ورود به بازی‌ها'
            }
          </button>

          ${
            state.authError
              ? `
            <div class="auth-error">
              <div>${escapeHtml(state.authError)}</div>
              ${
                state.authErrorKind === 'not_found'
                  ? '<button id="btn-quick-register" type="button" class="auth-switch-link">✨ ساخت همین نام کاربری</button>'
                  : state.authErrorKind === 'taken'
                  ? '<button id="btn-quick-signin" type="button" class="auth-switch-link">🔑 ورود با همین نام کاربری</button>'
                  : ''
              }
            </div>
          `
              : ''
          }
        </section>
      </main>
    `;

    const input = document.getElementById('auth-username-input');
    input.addEventListener('input', (e) => {
      state.authInput = e.target.value;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitAuth();
      }
    });

    document.getElementById('tab-signin').addEventListener('click', () => {
      state.authTab = 'signin';
      state.authError = '';
      state.authErrorKind = null;
      render();
    });
    document.getElementById('tab-register').addEventListener('click', () => {
      state.authTab = 'register';
      state.authError = '';
      state.authErrorKind = null;
      render();
    });

    document.getElementById('btn-auth-submit').addEventListener('click', () => submitAuth());

    const quickReg = document.getElementById('btn-quick-register');
    if (quickReg) {
      quickReg.addEventListener('click', () => {
        state.authTab = 'register';
        submitAuth('register');
      });
    }
    const quickSign = document.getElementById('btn-quick-signin');
    if (quickSign) {
      quickSign.addEventListener('click', () => {
        state.authTab = 'signin';
        submitAuth('signin');
      });
    }
  }

  // --- 2. Home Hub (Signed-In User, NO Extra Name Field) ---
  function renderHome() {
    const liveGames =
      Array.isArray(state.games) && state.games.some((g) => g.status === 'live')
        ? state.games.filter((g) => g.status === 'live')
        : [
            {
              id: 'headsup',
              nameFa: 'هدزآپ',
              emoji: '🎯',
              minPlayers: 2,
              maxPlayers: 16,
              descriptionFa: 'حدس کلمه روی پیشونی با راهنمایی دوستان',
            },
            {
              id: 'stop-clock',
              nameFa: 'ساعت مخفی',
              emoji: '⏱️',
              minPlayers: 2,
              maxPlayers: 16,
              descriptionFa: 'شمارش معکوس پنهان! هر کی دیرتر بزنه حذف می‌شه',
            },
            {
              id: 'public-goods',
              nameFa: 'صندوق حبابی و دوئل طلایی',
              emoji: '💰',
              minPlayers: 2,
              maxPlayers: 16,
              descriptionFa: 'کف و سقف حبابی، سود ۲× روی شرط خودت، مالیات رکود روی ۰ و دوئل طلایی (تقسیم یا دزدی)!',
            },
            {
              id: 'werewords-insider',
              nameFa: 'گرگینه کلمات',
              emoji: '🐺',
              minPlayers: 4,
              maxPlayers: 16,
              descriptionFa: 'با سوال بله و نه کلمه مخفی رو پیدا کن — مراقب گرگینه‌ها و مرلین باش!',
            },
            {
              id: 'fakin-it',
              nameFa: 'تابلو نکن!',
              emoji: '🕵️',
              minPlayers: 4,
              maxPlayers: 16,
              descriptionFa: 'همه همزمان یه حرکت حضوری انجام می‌دن جز جاسوس! کی داره از رو بقیه تقلید می‌کنه؟',
            },
            {
              id: 'avalon',
              nameFa: 'آوالون',
              emoji: '⚔️',
              minPlayers: 5,
              maxPlayers: 12,
              descriptionFa: 'تیم خوب در برابر تیم بد! تیم ماموریت بساز، رای بده و حواست به مرلین و خرابکارها باشه.',
            },
            {
              id: 'fishbowl',
              nameFa: 'تنگ ماهی',
              emoji: '🐠',
              minPlayers: 2,
              maxPlayers: 16,
              descriptionFa: 'همه کلمه‌های خودشون رو می‌ریزن تو تنگ ماهی! همون کلمه‌ها در ۳ دور خنده‌دار: توضیح آزاد، فقط ۱ کلمه، و پانتومیم!',
            },
            {
              id: 'dowr',
              nameFa: 'دُور',
              emoji: '🔄',
              minPlayers: 2,
              maxPlayers: 16,
              descriptionFa: 'تیم‌های دو نفره روبه‌روی هم تو دایره! کلمه رو توضیح بده، تایمر تیمت رو متوقف کن و نوبت رو بچرخون؛ تیمی که وقتش تموم شه حذف می‌شه!',
            },
            {
              id: 'reverse-charades',
              nameFa: 'عروسک‌گردان',
              emoji: '🎭',
              minPlayers: 4,
              maxPlayers: 16,
              descriptionFa: 'پانتومیم برعکس در تیم‌های ۲ نفره! به هم‌تیمی‌ت دستور بده بدنش رو چطور تکون بده تا خودش حدس بزنه داره چیکار می‌کنه!',
            },
          ];

    if (!liveGames.some((g) => g.id === state.selectedHomeGame)) {
      state.selectedHomeGame = liveGames[0].id;
    }
    const selectedGame = liveGames.find((g) => g.id === state.selectedHomeGame) || liveGames[0];

    $app.innerHTML = `
      <main class="screen">
        <div class="user-bar">
          <div class="user-bar-top">
            <span class="user-handle">@${escapeHtml(state.username)}</span>
            <button id="btn-sign-out" class="btn btn-secondary btn-sm">تغییر کاربر</button>
          </div>
          <div class="user-bar-actions">
            <button id="btn-my-profile" class="btn btn-secondary btn-sm" style="width:100%;">
              👤 پروفایل من
            </button>
          </div>
        </div>

        <div class="hero" style="padding-top: 4px;">
          <div class="hero-badge">🎉 بازی‌های دورهمی ۲ تا ۱۶ نفره • هرکی با گوشی خودش</div>
          <h1>بازی‌های دورهمی</h1>
          <p>یه بازی انتخاب کن و اتاق بساز، یا کد ۴ رقمی اتاق دوستات رو بزن و وارد شو!</p>
        </div>

        <section class="card">
          <div class="card-title" style="margin-bottom: 10px;">
            <span>🎮 انتخاب بازی برای ساخت اتاق</span>
            <span class="hub-pill-live">${toFarsiDigits(liveGames.length)} بازی فعال</span>
          </div>

          <div class="live-games-grid">
            ${liveGames
              .map((g) => {
                const isSelected = g.id === selectedGame.id;
                const shortSub =
                  g.id === 'stop-clock'
                    ? 'شمارش معکوس پنهان و حذفی — کی دقیق‌تر استاپ می‌زنه؟'
                    : g.id === 'public-goods'
                    ? 'صندوق حبابی با سود ۲× و دوئل طلایی (تقسیم یا دزدی)!'
                    : g.id === 'werewords-insider'
                    ? 'سوال بله و نه، گرگینه و مرلین!'
                    : g.id === 'fakin-it'
                    ? 'حرکت حضوری همزمان — کی داره تقلید می‌کنه؟'
                    : g.id === 'avalon'
                    ? 'نقش‌مخفی خوب و بد، ماموریت و شکار مرلین!'
                    : g.id === 'fishbowl'
                    ? 'توضیح آزاد، ۱ کلمه و پانتومیم با کلمه‌های خودتون!'
                    : g.id === 'dowr'
                    ? 'تیم‌های ۲ نفره روبه‌روی هم با تایمر شطرنجی!'
                    : g.id === 'reverse-charades'
                    ? 'پانتومیم برعکس ۲ نفره — بدن هم‌تیمی‌ت رو هدایت کن تا حدس بزنه!'
                    : 'گوشی روی پیشونی و حدس کلمه با راهنمایی دوستان';
                return `
                  <button
                    type="button"
                    class="live-game-card ${isSelected ? 'selected' : ''}"
                    data-home-game="${escapeHtml(g.id)}"
                  >
                    <div class="live-game-top">
                      <span class="live-game-emoji">${escapeHtml(g.emoji)}</span>
                      ${isSelected ? '<span class="live-game-check">✓</span>' : ''}
                    </div>
                    <div class="live-game-title">${escapeHtml(g.nameFa)}</div>
                    <div class="live-game-players">
                      👥 ${toFarsiDigits(g.minPlayers)} تا ${toFarsiDigits(g.maxPlayers)} نفر
                    </div>
                    <div class="live-game-sub">${shortSub}</div>
                  </button>
                `;
              })
              .join('')}
          </div>

          <div style="height: 12px;"></div>
          <button id="btn-create-room" class="btn btn-primary">
            🚀 ساخت اتاق ${escapeHtml(selectedGame.emoji)} ${escapeHtml(selectedGame.nameFa)}
          </button>

          <div class="divider">یا با کد اتاق دوستات وارد شو</div>

          <div class="row">
            <input
              id="room-code-input"
              class="input input-code grow"
              type="tel"
              inputmode="numeric"
              maxlength="5"
              placeholder="کد ۴ رقمی"
              value="${escapeHtml(state.joinCode)}"
            />
            <button id="btn-join-room" class="btn btn-green" style="width: 42%">
              ورود به اتاق
            </button>
          </div>
        </section>

        ${renderUpcomingGamesCard()}
      </main>
    `;

    const codeInput = document.getElementById('room-code-input');

    codeInput.addEventListener('input', (e) => {
      state.joinCode = e.target.value.replace(/\D/g, '').slice(0, 5);
      e.target.value = state.joinCode;
    });

    document.querySelectorAll('[data-home-game]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedHomeGame = btn.dataset.homeGame;
        render();
      });
    });

    document.getElementById('btn-sign-out').addEventListener('click', () => signOutUser());
    document.getElementById('btn-my-profile').addEventListener('click', () =>
      openProfile(state.username, 'home')
    );

    document.getElementById('btn-create-room').addEventListener('click', () => {
      ensureAudio();
      sendWS({
        type: 'create_room',
        username: state.username,
        playerId: state.you,
        gameType: state.selectedHomeGame,
      });
    });

    document.getElementById('btn-join-room').addEventListener('click', () => {
      const code = codeInput.value.trim();
      if (!code || code.length < 4) {
        showToast('کد ۴ رقمی اتاق رو وارد کن');
        codeInput.focus();
        return;
      }
      state.joinCode = code;
      ensureAudio();
      sendWS({ type: 'join_room', code, username: state.username, playerId: state.you });
    });
  }

  function renderUpcomingGamesCard() {
    if (!Array.isArray(state.games) || state.games.length === 0) return '';
    const liveCount = state.games.filter((g) => g.status === 'live').length;
    const planned = state.games.filter((g) => g.status !== 'live');
    if (planned.length === 0) return '';

    return `
      <section class="card hub-roadmap-card">
        <div class="card-title" style="margin-bottom: 10px;">
          <span>🕹️ بازی‌های آینده</span>
          <span class="hub-pill-live">${toFarsiDigits(liveCount)} بازی فعال</span>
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

  // --- 3. Member Profile Screen ---
  function renderProfile() {
    const p = state.profile;
    const data = p.data;
    const member = data && data.member;
    const perGame = (data && data.perGame) || [];
    const recent = (data && data.recentSessions) || [];

    $app.innerHTML = `
      <main class="screen">
        <div class="row" style="justify-content: space-between;">
          <div class="row" style="gap: 6px;">
            <button id="btn-profile-back" class="btn btn-secondary btn-sm">→ بازگشت</button>
            <button id="btn-profile-home" type="button" class="btn-home-pill">🏠 صفحه اصلی</button>
          </div>
          <span style="font-weight: 800; font-size: 1.02rem;">👤 پروفایل بازیکن</span>
        </div>

        ${
          p.loading
            ? '<section class="card" style="text-align:center; padding: 32px;">⏳ در حال بارگذاری پروفایل...</section>'
            : p.error
            ? `<section class="card" style="text-align:center; color:#fecdd3;">${escapeHtml(p.error)}</section>`
            : member
            ? `
          <div class="spotlight">
            <div style="font-size: 2rem;">👤</div>
            <h2 dir="ltr" style="color:#fef08a;">@${escapeHtml(member.username)}</h2>
            ${
              data.configured === false
                ? '<p style="margin: 6px 0 0; font-size: 0.8rem; color: #cbd5e1;">حالت لوکال (بدون دیتابیس آنلاین)</p>'
                : ''
            }
          </div>

          <div class="stats-grid">
            <div class="stat-tile">
              <div class="stat-label">⏱ زمان کل بازی</div>
              <div class="stat-value">${formatDurationFa(member.total_seconds_played)}</div>
            </div>
            <div class="stat-tile">
              <div class="stat-label">🎮 تعداد بازی</div>
              <div class="stat-value">${toFarsiDigits(member.total_games_played)}</div>
            </div>
            <div class="stat-tile">
              <div class="stat-label">🏆 تعداد برد</div>
              <div class="stat-value">${toFarsiDigits(member.total_wins)}</div>
            </div>
            <div class="stat-tile">
              <div class="stat-label">📈 نرخ برد</div>
              <div class="stat-value">${toFarsiDigits(member.win_rate_pct)}٪</div>
            </div>
          </div>

          <section class="card">
            <div class="card-title">🕹️ آمار به تفکیک بازی</div>
            ${
              perGame.length === 0
                ? '<p style="margin:0; color:var(--text-muted); font-size:0.9rem;">هنوز بازی ثبت‌شده‌ای وجود ندارد.</p>'
                : perGame
                    .map((g) => {
                      const info = getGameInfo(g.game_type);
                      return `
                        <div class="session-row">
                          <div>
                            <div style="font-weight:800;">${escapeHtml(info.emoji)} ${escapeHtml(info.nameFa)}</div>
                            <div class="lb-meta">
                              ${toFarsiDigits(g.games_played)} بازی • ${toFarsiDigits(g.wins)} برد • بهترین امتیاز: ${toFarsiDigits(g.best_score)}
                            </div>
                          </div>
                          <div class="lb-right" style="font-size:0.84rem; color:#c4b5fd; font-weight:700;">
                            ⏱ ${formatDurationFa(g.seconds_played)}
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }
          </section>

          <section class="card">
            <div class="card-title">📜 ۱۰ بازی اخیر</div>
            ${
              recent.length === 0
                ? '<p style="margin:0; color:var(--text-muted); font-size:0.9rem;">وقتی اولین بازی گروهی تموم بشه، اینجا ثبت می‌شه!</p>'
                : recent
                    .map((s) => {
                      const info = getGameInfo(s.game_type);
                      return `
                        <div class="session-row ${s.won ? 'won' : ''}">
                          <div>
                            <div style="font-weight:800; font-size:0.92rem;">
                              ${s.won ? '🏆' : '🎮'} ${escapeHtml(info.nameFa)}
                            </div>
                            <div class="lb-meta">
                              امتیاز: ${toFarsiDigits(s.score)} • ⏱ ${formatDurationFa(s.seconds_played)}
                            </div>
                          </div>
                          <span class="${s.won ? 'hub-pill-live' : 'hub-pill-soon'}">
                            ${s.won ? 'برد' : 'بازی شده'}
                          </span>
                        </div>
                      `;
                    })
                    .join('')
            }
          </section>

          ${
            state.username && member.username === state.username
              ? `
          <section class="card danger-zone-card">
            <div class="card-title danger-zone-title">⚠️ حذف پروفایل</div>
            <div class="danger-zone-desc">
              اگه دیگه به این حساب نیاز نداری یا می‌خوای این نام کاربری برای نفر دیگه آزاد بشه، می‌تونی پروفایلت رو پاک کنی.
            </div>
            ${
              !p.confirmingDelete
                ? `
              <button id="btn-profile-delete-open" type="button" class="btn btn-danger btn-sm" style="width: 100%; min-height: 44px;">
                🗑️ حذف پروفایل و آزاد کردن نام کاربری
              </button>
            `
                : `
              <div class="danger-confirm-box" role="alert">
                <div class="danger-confirm-title">⚠️ حذف پروفایل دائمی است!</div>
                <div class="danger-confirm-text">
                  با حذف پروفایل، تمام سابقه بازی‌ها، زمان بازی و امتیازات
                  <span dir="ltr" style="color:#fef08a; font-weight:800;">@${escapeHtml(member.username)}</span>
                  برای همیشه پاک می‌شه و این نام کاربری برای بقیه آزاد می‌شه.
                </div>
                <div class="danger-confirm-actions">
                  <button id="btn-profile-delete-cancel" type="button" class="btn btn-secondary btn-sm" ${
                    p.deleting ? 'disabled' : ''
                  }>
                    انصراف
                  </button>
                  <button id="btn-profile-delete-confirm" type="button" class="btn btn-danger btn-sm" ${
                    p.deleting ? 'disabled' : ''
                  }>
                    ${p.deleting ? '⏳ در حال حذف...' : '🗑️ بله، برای همیشه حذف کن'}
                  </button>
                </div>
              </div>
            `
            }
          </section>
        `
              : ''
          }
        `
            : ''
        }
      </main>
    `;

    document.getElementById('btn-profile-back').addEventListener('click', () => {
      goBackOrHome();
    });
    const profHomeBtn = document.getElementById('btn-profile-home');
    if (profHomeBtn) {
      profHomeBtn.addEventListener('click', () => navigateHome());
    }
    const delOpenBtn = document.getElementById('btn-profile-delete-open');
    if (delOpenBtn) {
      delOpenBtn.addEventListener('click', () => {
        state.profile.confirmingDelete = true;
        render();
      });
    }
    const delCancelBtn = document.getElementById('btn-profile-delete-cancel');
    if (delCancelBtn) {
      delCancelBtn.addEventListener('click', () => {
        state.profile.confirmingDelete = false;
        render();
      });
    }
    const delConfirmBtn = document.getElementById('btn-profile-delete-confirm');
    if (delConfirmBtn) {
      delConfirmBtn.addEventListener('click', () => deleteOwnProfile());
    }
  }

  // --- Solo Mode Screens (100% Preserved) ---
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
      goBackOrHome();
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
    if (
      state.room.settings.gameType === 'stop-clock' &&
      window.StopClockUI &&
      typeof window.StopClockUI.render === 'function'
    ) {
      return window.StopClockUI.render($app, getStopClockCtx());
    }
    if (
      state.room.settings.gameType === 'public-goods' &&
      window.PublicGoodsUI &&
      typeof window.PublicGoodsUI.render === 'function'
    ) {
      return window.PublicGoodsUI.render($app, getStopClockCtx());
    }
    if (
      state.room.settings.gameType === 'werewords-insider' &&
      window.WerewordsUI &&
      typeof window.WerewordsUI.render === 'function'
    ) {
      return window.WerewordsUI.render($app, getStopClockCtx());
    }
    if (
      state.room.settings.gameType === 'fakin-it' &&
      window.FakinItUI &&
      typeof window.FakinItUI.render === 'function'
    ) {
      return window.FakinItUI.render($app, getStopClockCtx());
    }
    if (
      state.room.settings.gameType === 'avalon' &&
      window.AvalonUI &&
      typeof window.AvalonUI.render === 'function'
    ) {
      return window.AvalonUI.render($app, getStopClockCtx());
    }
    if (
      state.room.settings.gameType === 'fishbowl' &&
      window.FishbowlUI &&
      typeof window.FishbowlUI.render === 'function'
    ) {
      return window.FishbowlUI.render($app, getStopClockCtx());
    }
    if (
      state.room.settings.gameType === 'dowr' &&
      window.DowrUI &&
      typeof window.DowrUI.render === 'function'
    ) {
      return window.DowrUI.render($app, getStopClockCtx());
    }
    if (
      state.room.settings.gameType === 'reverse-charades' &&
      window.ReverseCharadesUI &&
      typeof window.ReverseCharadesUI.render === 'function'
    ) {
      return window.ReverseCharadesUI.render($app, getStopClockCtx());
    }
    if (phase === 'turn_ready') return renderTurnReady();
    if (phase === 'turn_countdown') return renderTurnCountdown();
    if (phase === 'turn_active') return renderTurnActive();
    if (phase === 'turn_summary') return renderTurnSummary();
    if (phase === 'game_over') return renderGameOver();
  }

  function renderGameSwitcherModal() {
    if (!state.showGameSwitcher || !state.room) return '';
    const currentType = state.room.settings.gameType || 'headsup';
    return `
      <div id="game-switcher-backdrop" class="modal-backdrop">
        <div class="modal-sheet" role="dialog" aria-label="تغییر بازی">
          <div class="card-title" style="margin-bottom: 4px;">
            <span>🎮 انتخاب بازی برای این اتاق</span>
            <button id="btn-close-switcher" class="btn btn-secondary btn-sm">بستن ✕</button>
          </div>
          ${state.games
            .map((g) => {
              const isLive = g.status === 'live';
              const isSelected = g.id === currentType;
              return `
                <button
                  type="button"
                  class="game-pick-row ${isSelected ? 'active' : ''}"
                  data-pick-game="${g.id}"
                  ${!isLive ? 'disabled' : ''}
                >
                  <div class="hub-game-main">
                    <span class="hub-game-emoji">${escapeHtml(g.emoji)}</span>
                    <div class="hub-game-info">
                      <div class="hub-game-title">${escapeHtml(g.nameFa)}</div>
                      <div class="hub-game-sub">
                        ${toFarsiDigits(g.minPlayers)} تا ${toFarsiDigits(g.maxPlayers)} نفر
                      </div>
                    </div>
                  </div>
                  ${
                    isSelected
                      ? '<span class="hub-pill-live">فعال ✓</span>'
                      : isLive
                      ? '<span class="hub-pill-live">انتخاب</span>'
                      : '<span class="hub-pill-soon">به‌زودی</span>'
                  }
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function renderLobby() {
    const { code, players, settings, hostId } = state.room;
    const isHost = state.you === hostId;
    const isStopClock = settings.gameType === 'stop-clock';
    const isPublicGoods = settings.gameType === 'public-goods';
    const isWerewords = settings.gameType === 'werewords-insider';
    const isFakinIt = settings.gameType === 'fakin-it';
    const isAvalon = settings.gameType === 'avalon';
    const isFishbowl = settings.gameType === 'fishbowl';
    const isDowr = settings.gameType === 'dowr';
    const isReverseCharades = settings.gameType === 'reverse-charades';
    const isPairTeams = isDowr || isReverseCharades;
    const isTeamGame =
      !isStopClock &&
      !isPublicGoods &&
      !isWerewords &&
      !isFakinIt &&
      !isAvalon &&
      !isDowr &&
      !isReverseCharades;
    const showTeamsPicker = isFishbowl || (isTeamGame && settings.mode === 'teams');
    // Dowr (دُور) & Reverse Charades (عروسک‌گردان) 2-person team buckets
    const DOWR_TEAM_META = [
      { id: 0, nameFa: 'تیم ۱', emoji: '🔵', color: '#3b82f6' },
      { id: 1, nameFa: 'تیم ۲', emoji: '🔴', color: '#f43f5e' },
      { id: 2, nameFa: 'تیم ۳', emoji: '🟢', color: '#10b981' },
      { id: 3, nameFa: 'تیم ۴', emoji: '🟡', color: '#eab308' },
      { id: 4, nameFa: 'تیم ۵', emoji: '🟣', color: '#a855f7' },
      { id: 5, nameFa: 'تیم ۶', emoji: '🟠', color: '#f97316' },
      { id: 6, nameFa: 'تیم ۷', emoji: '🩵', color: '#06b6d4' },
      { id: 7, nameFa: 'تیم ۸', emoji: '🩷', color: '#ec4899' },
    ];
    const dwTeamSeconds = [120, 150, 180].includes(Number(settings.dwTeamSeconds))
      ? Number(settings.dwTeamSeconds)
      : 150;
    const dwCategory = typeof settings.dwCategory === 'string' && settings.dwCategory ? settings.dwCategory : 'mix';
    const rcTurnDuration = [60, 90, 120].includes(Number(settings.rcTurnDuration))
      ? Number(settings.rcTurnDuration)
      : 90;
    const rcRounds = [1, 2].includes(Number(settings.rcRounds)) ? Number(settings.rcRounds) : 1;
    const rcDifficulty = ['mix', 'easy', 'medium', 'hard'].includes(settings.rcDifficulty)
      ? settings.rcDifficulty
      : 'mix';
    const rcMaxPasses = [2, 3, -1].includes(Number(settings.rcMaxPasses))
      ? Number(settings.rcMaxPasses)
      : 3;
    const rcShowWordToSpectators =
      typeof settings.rcShowWordToSpectators === 'boolean' ? settings.rcShowWordToSpectators : true;
    const dwBuckets = Array.from({ length: 8 }, () => []);
    if (isPairTeams) {
      players.forEach((p, idx) => {
        const tid = Number.isInteger(p.dwTeam) && p.dwTeam >= 0 && p.dwTeam <= 7
          ? p.dwTeam
          : Math.min(7, Math.floor(idx / 2));
        dwBuckets[tid].push(p);
      });
    }
    const dwHighestUsed = dwBuckets.reduce((acc, b, i) => (b.length > 0 ? i : acc), 1);
    const dwVisibleTeamsCount = Math.max(
      2,
      Math.min(8, Math.max(dwHighestUsed + 1, Math.ceil(players.length / 2) + (players.length >= 4 ? 1 : 0)))
    );
    const dwPopulatedTeamCount = dwBuckets.filter((b) => b.length > 0).length;
    const rcHasSoloTeam = dwBuckets.some((b) => b.length === 1);
    const dwCategoryOptions =
      state.categories.length > 0
        ? state.categories.map((c) => ({ id: c.id, name: `${c.emoji} ${c.name} (${toFarsiDigits(c.count)})` }))
        : [{ id: 'mix', name: '🎲 مخلوط همه‌چیز (شانسی!)' }];
    // Fishbowl (تنگ ماهی) settings
    const fbWordsPerPlayer = [2, 3, 4, 5].includes(Number(settings.fbWordsPerPlayer))
      ? Number(settings.fbWordsPerPlayer)
      : 3;
    const fbTurnDuration = [45, 60, 90].includes(Number(settings.fbTurnDuration))
      ? Number(settings.fbTurnDuration)
      : 60;
    const fbAllowPass = typeof settings.fbAllowPass === 'boolean' ? settings.fbAllowPass : true;
    const scEliminateOvertime =
      typeof settings.scEliminateOvertime === 'boolean' ? settings.scEliminateOvertime : true;
    const pgRounds = [3, 5, 7].includes(Number(settings.pgRounds)) ? Number(settings.pgRounds) : 5;
    const pgRoundDuration = [0, 60, 120].includes(Number(settings.pgRoundDuration))
      ? Number(settings.pgRoundDuration)
      : 60;
    const pgRevealMode = ['anonymous', 'stingiest', 'full'].includes(settings.pgRevealMode)
      ? settings.pgRevealMode
      : 'anonymous';
    const pgGoldenBalls =
      typeof settings.pgGoldenBalls === 'boolean' ? settings.pgGoldenBalls : true;
    const pgTwists = typeof settings.pgTwists === 'boolean' ? settings.pgTwists : true;
    // Werewords (گرگینه کلمات) settings & live role-composition preview
    const wwWerewolves =
      settings.wwWerewolves === 'auto'
        ? 'auto'
        : [1, 2, 3, 4].includes(Number(settings.wwWerewolves))
        ? Number(settings.wwWerewolves)
        : 'auto';
    const wwMerlins = [0, 1, 2].includes(Number(settings.wwMerlins)) ? Number(settings.wwMerlins) : 1;
    const wwQuestionMinutes = [1.5, 2, 3, 4].includes(Number(settings.wwQuestionMinutes))
      ? Number(settings.wwQuestionMinutes)
      : 2;
    const wwRounds = [1, 2, 3, 5].includes(Number(settings.wwRounds)) ? Number(settings.wwRounds) : 3;
    const wwPlayerCount = players.length;
    const wwAutoWolves =
      wwPlayerCount <= 6 ? 1 : wwPlayerCount <= 10 ? 2 : wwPlayerCount <= 14 ? 3 : 4;
    const wwReqWolves = wwWerewolves === 'auto' ? wwAutoWolves : wwWerewolves;
    const wwExceedsSeats = wwPlayerCount >= 1 && 1 + wwReqWolves + wwMerlins > wwPlayerCount;
    const wwEffectiveWolves = Math.max(1, Math.min(wwReqWolves, Math.max(1, wwPlayerCount - 1)));
    const wwEffectiveMerlins = Math.max(
      0,
      Math.min(wwMerlins, Math.max(0, wwPlayerCount - 1 - wwEffectiveWolves))
    );
    const wwEffectiveVillagers = Math.max(
      0,
      wwPlayerCount - 1 - wwEffectiveWolves - wwEffectiveMerlins
    );
    // Fakin' It (تابلو نکن!) settings & live spy count preview
    const fiRounds = [2, 3, 5].includes(Number(settings.fiRounds)) ? Number(settings.fiRounds) : 3;
    const fiSpies =
      settings.fiSpies === 'auto'
        ? 'auto'
        : [1, 2].includes(Number(settings.fiSpies))
        ? Number(settings.fiSpies)
        : 'auto';
    const fiSpyKnowsGesture =
      typeof settings.fiSpyKnowsGesture === 'boolean' ? settings.fiSpyKnowsGesture : true;
    const fiPlayerCount = players.length;
    const fiAutoSpies = fiPlayerCount >= 9 ? 2 : 1;
    const fiRequestedSpies = fiSpies === 'auto' ? fiAutoSpies : fiSpies;
    const fiMaxSpies = fiPlayerCount >= 4 ? Math.min(2, fiPlayerCount - 2) : Math.max(0, fiPlayerCount - 1);
    const fiEffectiveSpies = fiMaxSpies > 0 ? Math.max(1, Math.min(fiRequestedSpies, fiMaxSpies)) : 0;
    const fiEffectiveHonest = Math.max(0, fiPlayerCount - fiEffectiveSpies);
    // Avalon (آوالون) settings & live official role composition preview (5-12p)
    const avPercivalMorgana =
      typeof settings.avPercivalMorgana === 'boolean' ? settings.avPercivalMorgana : true;
    const avMordred = typeof settings.avMordred === 'boolean' ? settings.avMordred : false;
    const avOberon = typeof settings.avOberon === 'boolean' ? settings.avOberon : false;
    const avPlayerCount = players.length;
    const AV_CONFIGS = {
      5: { good: 3, evil: 2, quests: [2, 3, 2, 3, 3], twoFails: false },
      6: { good: 4, evil: 2, quests: [2, 3, 4, 3, 4], twoFails: false },
      7: { good: 4, evil: 3, quests: [2, 3, 3, 4, 4], twoFails: true },
      8: { good: 5, evil: 3, quests: [3, 4, 4, 5, 5], twoFails: true },
      9: { good: 6, evil: 3, quests: [3, 4, 4, 5, 5], twoFails: true },
      10: { good: 6, evil: 4, quests: [3, 4, 4, 5, 5], twoFails: true },
      11: { good: 7, evil: 4, quests: [3, 4, 5, 6, 5], twoFails: true },
      12: { good: 8, evil: 4, quests: [4, 4, 5, 6, 6], twoFails: true },
    };
    const avCfg = AV_CONFIGS[avPlayerCount] || null;
    const avGoodRoles = avCfg && avCfg.good > 0 ? ['🧙‍♂️ مرلین'] : [];
    const avEvilRoles = avCfg && avCfg.evil > 0 ? ['🗡️ قاتل'] : [];
    const avSkippedNotes = [];
    if (avCfg) {
      if (avPercivalMorgana) {
        if (avGoodRoles.length < avCfg.good && avEvilRoles.length < avCfg.evil) {
          avGoodRoles.push('🛡️ پرسیوال');
          avEvilRoles.push('🔮 مورگانا');
        } else {
          avSkippedNotes.push('پرسیوال و مورگانا');
        }
      }
      if (avMordred) {
        if (avEvilRoles.length < avCfg.evil) avEvilRoles.push('🖤 موردرد');
        else avSkippedNotes.push('موردرد');
      }
      if (avOberon) {
        if (avEvilRoles.length < avCfg.evil) avEvilRoles.push('👁️ اوبرون');
        else avSkippedNotes.push('اوبرون');
      }
      const remGood = Math.max(0, avCfg.good - avGoodRoles.length);
      const remEvil = Math.max(0, avCfg.evil - avEvilRoles.length);
      if (remGood > 0) avGoodRoles.push(`${toFarsiDigits(remGood)}× ⚔️ شوالیه`);
      if (remEvil > 0) avEvilRoles.push(`${toFarsiDigits(remEvil)}× 😈 خادم`);
    }
    const me = players.find((p) => p.id === state.you);
    const bluePlayers = players.filter((p) => p.team === 'blue');
    const redPlayers = players.filter((p) => p.team === 'red');
    const currentGame = getGameInfo(settings.gameType);
    const inviteUrl = `${location.origin}/room/${code}`;

    let qrSvg = '';
    if (state.showQr && window.QRCodeSVG) {
      try {
        qrSvg = window.QRCodeSVG.toSVG(inviteUrl);
      } catch (_) {}
    }

    const categoryOptions = [
      { id: 'choice', name: '✨ انتخابی در هر نوبت' },
      ...state.categories.map((c) => ({ id: c.id, name: `${c.emoji} ${c.name}` })),
    ];

    $app.innerHTML = `
      <main class="screen">
        ${renderRoomTopControls(renderConnectionPill())}

        <div class="row" style="justify-content: space-between; align-items: center;">
          <div class="lobby-game-head">
            <span style="font-weight: 800; color: #e2e8f0; font-size:0.98rem;">
              ${escapeHtml(currentGame.emoji)} ${escapeHtml(currentGame.nameFa)}
            </span>
            <span class="lobby-game-players">
              👥 ${toFarsiDigits(currentGame.minPlayers)} تا ${toFarsiDigits(currentGame.maxPlayers)} نفر
            </span>
          </div>
          ${
            isHost
              ? '<button id="btn-open-switcher" class="btn btn-secondary btn-sm">🎮 تغییر بازی</button>'
              : ''
          }
        </div>

        <div class="room-code-box">
          <div>
            <div class="room-code-label">کد اتاق (بده به دوستات)</div>
            <div class="room-code-value">${escapeHtml(code)}</div>
          </div>
          <div class="room-code-actions">
            <button id="btn-copy-link" class="btn btn-accent btn-sm" style="min-height: 38px;">
              🔗 کپی لینک دعوت
            </button>
            <button id="btn-toggle-qr" class="btn btn-secondary btn-sm" style="min-height: 36px;">
              📱 ${state.showQr ? 'بستن QR کد' : 'نمایش QR کد'}
            </button>
          </div>
        </div>

        ${
          state.showQr && qrSvg
            ? `
          <div class="qr-card">
            <div class="qr-frame">${qrSvg}</div>
            <div style="font-size: 0.86rem; font-weight: 700; color: #e2e8f0;">
              دوربین گوشی رو بگیر روی کد تا مستقیم وارد اتاق ${toFarsiDigits(code)} بشی!
            </div>
          </div>
        `
            : ''
        }

        <section class="card">
          <div class="card-title">
            <span>👥 بازیکنان (${toFarsiDigits(players.length)} نفر)</span>
            ${
              isPairTeams && isHost
                ? '<button id="btn-dw-randomize" class="btn btn-secondary btn-sm">🎲 چینش تصادفی زوج‌ها</button>'
                : showTeamsPicker && isHost
                ? '<button id="btn-balance" class="btn btn-secondary btn-sm">🎲 تقسیم تصادفی</button>'
                : ''
            }
          </div>

          ${
            isPairTeams
              ? `
            <div class="dw-lobby-teams-grid">
              ${DOWR_TEAM_META.slice(0, dwVisibleTeamsCount)
                .map((tm) => {
                  const members = dwBuckets[tm.id] || [];
                  const amInThisTeam = Boolean(me && me.dwTeam === tm.id);
                  return `
                    <div class="dw-lobby-team-card ${amInThisTeam ? 'mine' : ''}" style="--dw-tc:${tm.color};">
                      <div class="dw-ltc-head">
                        <span>${tm.emoji} ${tm.nameFa}</span>
                        <span class="dw-ltc-count">${toFarsiDigits(members.length)} نفر</span>
                      </div>
                      <div class="dw-ltc-members">
                        ${
                          members.length > 0
                            ? members
                                .map((p) => {
                                  const isMe = p.id === state.you;
                                  const handle = p.username || p.name;
                                  return `
                                    <div class="dw-ltc-member ${p.connected ? '' : 'offline'}">
                                      <div class="dw-ltc-member-name">
                                        <span class="dot ${p.connected ? '' : 'off'}"></span>
                                        <span dir="ltr">@${escapeHtml(handle)}</span>${isMe ? ' (شما)' : ''}${p.isHost ? ' 👑' : ''}
                                      </div>
                                      ${
                                        isHost
                                          ? `
                                        <div class="row" style="gap:4px;">
                                          <select class="dw-move-select" data-dw-move-player="${escapeHtml(p.id)}" aria-label="تغییر تیم">
                                            ${DOWR_TEAM_META.map(
                                              (opt) =>
                                                `<option value="${opt.id}" ${tm.id === opt.id ? 'selected' : ''}>${opt.emoji} ${toFarsiDigits(opt.id + 1)}</option>`
                                            ).join('')}
                                          </select>
                                          ${
                                            !isMe
                                              ? `<button class="mini-icon-btn" data-kick="${escapeHtml(p.id)}" title="حذف">✕</button>`
                                              : ''
                                          }
                                        </div>
                                      `
                                          : ''
                                      }
                                    </div>
                                  `;
                                })
                                .join('')
                            : '<div class="dw-ltc-empty">خالی (جای خالی برای تیم جدید)</div>'
                        }
                      </div>
                      ${
                        !amInThisTeam
                          ? `<button type="button" class="dw-join-team-btn" data-dw-join-team="${tm.id}">+ پیوستن به ${tm.nameFa}</button>`
                          : '<div class="dw-in-team-pill">✓ تیم شما</div>'
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>
            ${
              isReverseCharades && (players.length < 4 || dwPopulatedTeamCount < 2 || rcHasSoloTeam)
                ? `<div class="ww-comp-pill warn" style="margin-top:10px;">
                    ${
                      players.length < 4
                        ? `⚠️ برای شروع عروسک‌گردان حداقل ۴ بازیکن در ۲ تیم ۲ نفره لازمه (الان ${toFarsiDigits(players.length)} نفر در اتاق هستن).`
                        : rcHasSoloTeam
                        ? '⚠️ هر تیم باید حداقل ۲ نفر (کارگردان + بازیگر) داشته باشه! بازیکن تک‌نفره رو جابه‌جا کن یا «🎲 چینش تصادفی زوج‌ها» رو بزن.'
                        : '⚠️ حداقل ۲ تیم مختلف لازم است — بازیکنان رو در تیم‌های مختلف بچین یا «🎲 چینش تصادفی زوج‌ها» رو بزن.'
                    }
                  </div>`
                : isDowr && players.length >= 2 && dwPopulatedTeamCount < 2
                ? '<div class="ww-comp-pill warn" style="margin-top:10px;">⚠️ حداقل ۲ تیم مختلف لازم است (با شروع بازی خودکار تقسیم می‌شوید یا دکمه چینش تصادفی را بزنید).</div>'
                : ''
            }
          `
              : showTeamsPicker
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

        ${
          isStopClock
            ? `
          <section class="card sc-lobby-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>⏱️ تنظیمات ساعت مخفی</span>
              ${
                !isHost
                  ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>'
                  : '<span class="hub-pill-live">حذفی • آزاد</span>'
              }
            </div>
            <p class="sc-lobby-desc">
              هر دور میزبان یک زمان به ثانیه انتخاب می‌کنه. ساعت مخفی می‌شه و باید تو ذهنت بشماری و نزدیک‌ترین لحظه به صفر دکمه <strong>استاپ</strong> رو بزنی!
            </p>

            <div class="toggle-row" style="margin-bottom: 12px;">
              <div>
                <div class="toggle-text">💥 حذف خودکار با رد شدن از زمان</div>
                <div class="toggle-sub">روشن: هر کی بعد از زمان بزنه مستقیم حذف می‌شه • خاموش: رد شدن فقط مثل زود زدن به جریمه اضافه می‌شه و هر دور نفر آخر جدول حذف می‌شه</div>
              </div>
              <label class="switch">
                <input id="chk-sc-elim-overtime" type="checkbox" ${scEliminateOvertime ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>

            <div class="sc-lobby-rules">
              ${
                scEliminateOvertime
                  ? `
                <div class="sc-lobby-rule-item">💥 هر کی دیرتر از زمان بزنه مستقیم حذف می‌شه!</div>
                <div class="sc-lobby-rule-item">📉 اگه همه به‌موقع بزنن (یا همه رد شن)، نفر آخر جدول حذف می‌شه!</div>
              `
                  : `
                <div class="sc-lobby-rule-item">⚖️ حالت منصفانه: رد شدن از زمان حذف مستقیم نداره — فقط اختلافش به جریمه اضافه می‌شه!</div>
                <div class="sc-lobby-rule-item">📉 هر دور فقط نفر آخر جدول (بیشترین مجموع اختلاف) حذف می‌شه!</div>
              `
              }
              <div class="sc-lobby-rule-item">🔔 هر کی دکمه رو بزنه، شمارنده روی صفحه بقیه بالا می‌ره تا فشار بیشتر بشه!</div>
              <div class="sc-lobby-rule-item">🏆 هر دور میزبان زمان جدید می‌ده تا آخرین بازمانده قهرمان بشه!</div>
            </div>
          </section>
        `
            : isPublicGoods
            ? `
          <section class="card pg-lobby-card">
            <div class="card-title">
              <span>💰 تنظیمات صندوق حبابی و دوئل طلایی</span>
              ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
            </div>
            <p class="pg-lobby-desc">
              همه با <strong>۲۰ سکه اولیه</strong> شروع می‌کنن! هر دور یک <strong>کف و سقف پویا</strong> داره: اگه کل صندوق تو ناحیه طلایی بیفته شرط خودت <strong>۲×</strong> می‌شه! زیر کف بره هر کی <strong>۰</strong> گذاشته <strong>۲۰٪ مالیات رکود</strong> می‌ده، از سقف هم رد شه <strong>حباب می‌ترکه</strong>!
            </p>

            <label class="field-label">تعداد دورهای صندوق</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[3, 5, 7]
                .map(
                  (r) => `
                <button class="seg-btn ${pgRounds === r ? 'active' : ''}" data-pg-rounds="${r}" ${!isHost ? 'disabled' : ''}>
                  ${toFarsiDigits(r)} دور
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">زمان هر دور</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { val: 60, label: '۶۰ ثانیه' },
                { val: 120, label: '۱۲۰ ثانیه' },
                { val: 0, label: 'بدون محدودیت' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${pgRoundDuration === opt.val ? 'active' : ''}" data-pg-duration="${opt.val}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">شفافیت پایان هر دور</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { val: 'anonymous', label: '🕵️ ناشناس' },
                { val: 'stingiest', label: '😈 افشای خسیس‌ترین' },
                { val: 'full', label: '🔎 شفاف کامل' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${pgRevealMode === opt.val ? 'active' : ''}" data-pg-reveal="${opt.val}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <div class="toggle-row">
              <div>
                <div class="toggle-text">🏆 دوئل طلایی (تقسیم یا دزدی)</div>
                <div class="toggle-sub">۲ نفر اول سر کل سکه‌هاشون رو در رو تصمیم می‌گیرن</div>
              </div>
              <label class="switch">
                <input id="chk-pg-golden" type="checkbox" ${pgGoldenBalls ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>

            <div class="toggle-row" style="margin-top: 6px;">
              <div>
                <div class="toggle-text">✨ دورهای ویژه (حسابرسی + صندوق طلایی ۲٫۵×)</div>
                <div class="toggle-sub">دور میانی افشای ۰ سکه‌ها و دور آخر ضریب ۲٫۵ برابر</div>
              </div>
              <label class="switch">
                <input id="chk-pg-twists" type="checkbox" ${pgTwists ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          </section>
        `
            : isWerewords
            ? `
          <section class="card ww-rules-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>📖 قوانین در ۲۰ ثانیه</span>
              <span class="hub-pill-live">🐺 گرگینه کلمات</span>
            </div>
            <ol class="ww-rules-list">
              <li>۱ نفر <strong>شهردار</strong> کلمه مخفی رو انتخاب می‌کنه و حضوری به سوالای جمع با بله/نه جواب می‌ده.</li>
              <li><strong>مرلین</strong> (شهروند) و <strong>گرگینه‌ها</strong> (تیم بد) هم کلمه رو می‌دونن! مرلین زیرپوستی کمک می‌کنه و گرگینه‌ها منحرف می‌کنن.</li>
              <li>اگه کلمه پیدا شد، گرگینه‌ها ۴۵ ثانیه وقت دارن <strong>مرلین</strong> رو شکار کنن! اگه پیدا نشد، جمع ۹۰ ثانیه وقت داره <strong>گرگینه</strong> رو پیدا کنه.</li>
            </ol>
          </section>

          <section class="card ww-lobby-card">
            <div class="card-title">
              <span>🐺 تنظیمات گرگینه کلمات</span>
              ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
            </div>

            ${
              wwPlayerCount < 4
                ? `
              <div class="ww-comp-pill warn">
                ⚠️ برای شروع حداقل ۴ بازیکن لازمه (الان ${toFarsiDigits(wwPlayerCount)} نفر در اتاق هستن)
              </div>
            `
                : wwExceedsSeats
                ? `
              <div class="ww-comp-pill warn">
                ⚠️ تعداد گرگینه و مرلین (${toFarsiDigits(wwReqWolves + wwMerlins)}) با ۱ شهردار از ظرفیت ${toFarsiDigits(wwPlayerCount)} نفر بیشتره! کمترش کن یا خودکار تنظیم می‌شه.
              </div>
            `
                : `
              <div class="ww-comp-pill ok">
                🎭 ترکیب این دور (${toFarsiDigits(wwPlayerCount)} نفر):
                ۱ شهردار • ${toFarsiDigits(wwEffectiveWolves)} گرگینه${wwEffectiveMerlins > 0 ? ` • ${toFarsiDigits(wwEffectiveMerlins)} مرلین` : ''} • ${toFarsiDigits(wwEffectiveVillagers)} شهروند
              </div>
            `
            }

            <label class="field-label">تعداد گرگینه‌ها</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { val: 'auto', label: `خودکار (${toFarsiDigits(wwAutoWolves)})` },
                { val: 1, label: '۱' },
                { val: 2, label: '۲' },
                { val: 3, label: '۳' },
                { val: 4, label: '۴' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${String(wwWerewolves) === String(opt.val) ? 'active' : ''}" data-ww-wolves="${opt.val}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">تعداد مرلین</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { val: 0, label: '۰ (بدون مرلین)' },
                { val: 1, label: '۱ مرلین' },
                { val: 2, label: '۲ مرلین' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${wwMerlins === opt.val ? 'active' : ''}" data-ww-merlins="${opt.val}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">زمان پرسش و پاسخ</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[1.5, 2, 3, 4]
                .map(
                  (m) => `
                <button class="seg-btn ${wwQuestionMinutes === m ? 'active' : ''}" data-ww-minutes="${m}" ${!isHost ? 'disabled' : ''}>
                  ${m === 1.5 ? '۱:۳۰ دقیقه' : `${toFarsiDigits(m)} دقیقه`}
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">تعداد دورها (شهردار هر دور عوض می‌شه)</label>
            <div class="seg-group">
              ${[1, 2, 3, 5]
                .map(
                  (r) => `
                <button class="seg-btn ${wwRounds === r ? 'active' : ''}" data-ww-rounds="${r}" ${!isHost ? 'disabled' : ''}>
                  ${toFarsiDigits(r)} دور
                </button>`
                )
                .join('')}
            </div>
          </section>
        `
            : isFakinIt
            ? `
          <section class="card fi-rules-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>📖 قوانین در ۲۰ ثانیه</span>
              <span class="hub-pill-live">🕵️ تابلو نکن!</span>
            </div>
            <ol class="ww-rules-list">
              <li>همه یه سوال مخفی می‌خونن جز <strong>جاسوس</strong>! سر شمارش ۳-۲-۱ همه همزمان حرکتش رو حضوری انجام می‌دن (انگشت، اشاره، دست بالا یا قیافه).</li>
              <li>بلافاصله سوال واقعی روی همه گوشی‌ها باز می‌شه! جمع بازجویی می‌کنه کی مکث کرد یا الکی از رو بقیه تقلید کرد و رو گوشی رای می‌ده.</li>
              <li>هر دور ۳ حرکت سریع داره: اگه مچ جاسوس گرفته شه صادق‌ها امتیاز می‌گیرن؛ اگه جاسوس قسر در بره امتیاز سنگین می‌بره!</li>
            </ol>
          </section>

          <section class="card fi-lobby-card">
            <div class="card-title">
              <span>🕵️ تنظیمات تابلو نکن!</span>
              ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
            </div>

            ${
              fiPlayerCount < 4
                ? `
              <div class="ww-comp-pill warn">
                ⚠️ برای شروع حداقل ۴ بازیکن لازمه (الان ${toFarsiDigits(fiPlayerCount)} نفر در اتاق هستن)
              </div>
            `
                : `
              <div class="ww-comp-pill ok">
                🎭 ترکیب این دور (${toFarsiDigits(fiPlayerCount)} نفر):
                ${toFarsiDigits(fiEffectiveSpies)} جاسوس • ${toFarsiDigits(fiEffectiveHonest)} بازیکن صادق • ${fiSpyKnowsGesture ? 'جاسوس نوع حرکت رو می‌دونه' : '🙈 حالت کور کامل'}
              </div>
            `
            }

            <label class="field-label">تعداد دورها (هر دور ۳ حرکت سریع)</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[2, 3, 5]
                .map(
                  (r) => `
                <button class="seg-btn ${fiRounds === r ? 'active' : ''}" data-fi-rounds="${r}" ${!isHost ? 'disabled' : ''}>
                  ${toFarsiDigits(r)} دور
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">تعداد جاسوس‌ها</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { val: 'auto', label: `خودکار (${toFarsiDigits(fiAutoSpies)})` },
                { val: 1, label: '۱ جاسوس' },
                { val: 2, label: '۲ جاسوس' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${String(fiSpies) === String(opt.val) ? 'active' : ''}" data-fi-spies="${opt.val}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <div class="toggle-row">
              <div>
                <div class="toggle-text">🕵️ جاسوس نوع حرکت رو بدونه</div>
                <div class="toggle-sub">روشن: جاسوس می‌فهمه باید اشاره کنه یا انگشت نشون بده (ولی سوال رو نمی‌دونه) • خاموش: حالت کور! جاسوس حتی نوع حرکت رو هم نمی‌دونه!</div>
              </div>
              <label class="switch">
                <input id="chk-fi-spy-gesture" type="checkbox" ${fiSpyKnowsGesture ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          </section>
        `
            : isAvalon
            ? `
          <section class="card av-rules-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>📖 قوانین در ۲۰ ثانیه</span>
              <span class="hub-pill-live">⚔️ آوالون</span>
            </div>
            <ol class="ww-rules-list">
              <li>نیازی به چشم بستن نیست! گوشی به هر بازیکن نقشش (<strong>🔵 تیم خوب</strong> یا <strong>🔴 تیم بد</strong>) و اطلاعات شبش رو مخفیانه نشون می‌ده.</li>
              <li>هر دور یک <strong>رهبر</strong> تیم ماموریت رو پیشنهاد می‌ده و همه همزمان رای تایید/رد می‌دن (۵ رد متوالی = برد تیم بد!). بعد اعضای تیم مخفیانه کارت موفقیت یا خرابکاری می‌ذارن.</li>
              <li>هر تیم ۳ ماموریت ببره برنده‌ست — اما اگه تیم خوب ۳ ماموریت ببره، <strong>🗡️ قاتل</strong> یه شانس آخر داره که <strong>🧙‍♂️ مرلین</strong> رو شکار کنه و بازی رو بدزده!</li>
            </ol>
          </section>

          <section class="card av-lobby-card">
            <div class="card-title">
              <span>⚔️ تنظیمات آوالون</span>
              ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
            </div>

            ${
              avPlayerCount < 5
                ? `
              <div class="ww-comp-pill warn">
                ⚠️ برای شروع آوالون حداقل ۵ بازیکن لازمه (الان ${toFarsiDigits(avPlayerCount)} نفر در اتاق هستن)
              </div>
            `
                : avPlayerCount > 12
                ? `
              <div class="ww-comp-pill warn">
                ⚠️ حداکثر ظرفیت آوالون ۱۲ نفره (الان ${toFarsiDigits(avPlayerCount)} نفر در اتاق هستن)
              </div>
            `
                : `
              <div class="ww-comp-pill ok av-comp-box">
                <div>🎭 ترکیب ${toFarsiDigits(avPlayerCount)} نفر: <strong>🔵 ${toFarsiDigits(avCfg.good)} خوب</strong> در برابر <strong>🔴 ${toFarsiDigits(avCfg.evil)} بد</strong></div>
                <div class="av-comp-roles">🔵 ${avGoodRoles.join(' • ') || '—'}</div>
                <div class="av-comp-roles">🔴 ${avEvilRoles.join(' • ') || '— (بدون تیم بد)'}</div>
                <div class="av-comp-quests">
                  ⚔️ ظرفیت ماموریت‌ها: ${avCfg.quests.map((q) => toFarsiDigits(q)).join(' - ')}
                  ${avCfg.twoFails ? ' • ماموریت ۴: ۲×❌ برای شکست' : ''}
                </div>
                ${
                  avSkippedNotes.length > 0
                    ? `<div class="av-comp-skip">ℹ️ در بازی ${toFarsiDigits(avPlayerCount)} نفره ظرفیت تیم بد پر شده و این نقش‌ها وارد نمی‌شن: ${avSkippedNotes.join('، ')}</div>`
                    : ''
                }
              </div>
            `
            }

            <div class="toggle-row">
              <div>
                <div class="toggle-text">🛡️ پرسیوال + 🔮 مورگانا</div>
                <div class="toggle-sub">پرسیوال مرلین و مورگانا رو می‌بینه ولی نمی‌دونه کدوم واقعیه! (پیشنهادشده)</div>
              </div>
              <label class="switch">
                <input id="chk-av-percival-morgana" type="checkbox" ${avPercivalMorgana ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>

            <div class="toggle-row" style="margin-top: 6px;">
              <div>
                <div class="toggle-text">🖤 موردرد (تیم بد)</div>
                <div class="toggle-sub">از چشم مرلین کاملاً پنهانه! مناسب بازی‌های ۷ نفره به بالا</div>
              </div>
              <label class="switch">
                <input id="chk-av-mordred" type="checkbox" ${avMordred ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>

            <div class="toggle-row" style="margin-top: 6px;">
              <div>
                <div class="toggle-text">👁️ اوبرون (تیم بد)</div>
                <div class="toggle-sub">هم‌تیمی‌های تیم بدش رو نمی‌شناسه و اونا هم نمی‌شناسنش (ولی مرلین می‌بینتش!)</div>
              </div>
              <label class="switch">
                <input id="chk-av-oberon" type="checkbox" ${avOberon ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          </section>
        `
            : isFishbowl
            ? `
          <section class="card fb-rules-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>📖 قوانین در ۲۰ ثانیه</span>
              <span class="hub-pill-live">🐠 تنگ ماهی</span>
            </div>
            <ol class="ww-rules-list">
              <li>اول بازی هر بازیکن <strong>${toFarsiDigits(fbWordsPerPlayer)} کلمه یا عبارت دلخواه</strong> می‌نویسه و می‌ریزه تو تنگ ماهی — <strong>تکراری بودن کلمه‌ها هم ایرادی نداره!</strong></li>
              <li>همون کلمه‌ها در <strong>۳ دور خنده‌دار</strong> بازی می‌شن: <strong>🗣️ دور ۱: توضیح آزاد</strong> ← <strong>☝️ دور ۲: فقط ۱ کلمه!</strong> ← <strong>🎭 دور ۳: پانتومیم بی‌صدا!</strong></li>
              <li>تیم آبی و قرمز یکی‌درمیون نوبت می‌گیرن؛ هر وقت تنگ خالی شد همه کلمه‌ها دوباره برمی‌گردن تو تنگ تا تیم پر‌امتیازتر قهرمان بشه!</li>
            </ol>
          </section>

          <section class="card fb-lobby-card">
            <div class="card-title">
              <span>🐠 تنظیمات تنگ ماهی</span>
              ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
            </div>

            <div class="ww-comp-pill ok">
              🐠 پیش‌بینی حجم تنگ ماهی: ${toFarsiDigits(players.length * fbWordsPerPlayer)} کلمه (${toFarsiDigits(players.length)} نفر × ${toFarsiDigits(fbWordsPerPlayer)} کلمه)
            </div>

            <label class="field-label">تعداد کلمه برای هر نفر</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[2, 3, 4, 5]
                .map(
                  (w) => `
                <button class="seg-btn ${fbWordsPerPlayer === w ? 'active' : ''}" data-fb-words="${w}" ${!isHost ? 'disabled' : ''}>
                  ${toFarsiDigits(w)} کلمه
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">زمان هر نوبت</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[45, 60, 90]
                .map(
                  (d) => `
                <button class="seg-btn ${fbTurnDuration === d ? 'active' : ''}" data-fb-duration="${d}" ${!isHost ? 'disabled' : ''}>
                  ${toFarsiDigits(d)} ثانیه
                </button>`
                )
                .join('')}
            </div>

            <div class="toggle-row">
              <div>
                <div class="toggle-text">⏭️ اجازه رد کردن کلمه</div>
                <div class="toggle-sub">روشن: اگه کلمه‌ای سخت بود می‌شه ردش کرد و برگرده تو تنگ ماهی • خاموش: هر کلمه اومد باید همون رو بگی!</div>
              </div>
              <label class="switch">
                <input id="chk-fb-allow-pass" type="checkbox" ${fbAllowPass ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          </section>
        `
            : isDowr
            ? `
          <section class="card dw-rules-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>📖 قوانین در ۲۰ ثانیه</span>
              <span class="hub-pill-live">🔄 دُور</span>
            </div>
            <ol class="ww-rules-list">
              <li>تیم‌های ۲ نفره دقیقاً <strong>روبه‌روی هم تو دایره</strong> می‌شینن و هر تیم یک <strong>تایمر شطرنجی</strong> اختصاصی داره!</li>
              <li>تو نوبتت کلمه رو توضیح بده؛ به محض اینکه هم‌تیمیت حدس زد <strong>«✅ حدس زد!»</strong> رو بزن تا تایمر تیمت قفل بشه و نوبت ساعتگرد بچرخه.</li>
              <li>بعد از <strong>۱۰ ثانیه</strong> دکمه <strong>«⏭️ تعویض کلمه»</strong> باز می‌شه؛ خطا <strong>۱۵ ثانیه جریمه</strong> داره و هر <strong>۲ دور کامل</strong> استراحت و جمع‌بندی هست — آخرین تیم باقی‌مانده قهرمان می‌شه!</li>
            </ol>
          </section>

          <section class="card dw-lobby-card">
            <div class="card-title">
              <span>🔄 تنظیمات بازی دُور</span>
              ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
            </div>

            <label class="field-label">⏱ زمان شطرنجی هر تیم</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { sec: 120, label: '۲ دقیقه' },
                { sec: 150, label: '۲:۳۰ دقیقه' },
                { sec: 180, label: '۳ دقیقه' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${dwTeamSeconds === opt.sec ? 'active' : ''}" data-dw-seconds="${opt.sec}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label" for="select-dw-category">📚 دسته‌بندی کلمات فارسی</label>
            <select id="select-dw-category" class="input" ${!isHost ? 'disabled' : ''}>
              ${dwCategoryOptions
                .map(
                  (opt) => `
                <option value="${opt.id}" ${dwCategory === opt.id ? 'selected' : ''}>
                  ${escapeHtml(opt.name)}
                </option>`
                )
                .join('')}
            </select>
          </section>
        `
            : isReverseCharades
            ? `
          <section class="card rc-rules-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>📖 قوانین در ۲۰ ثانیه</span>
              <span class="hub-pill-live">🎭 عروسک‌گردان</span>
            </div>
            <ol class="ww-rules-list">
              <li>تیم‌های ۲ نفره یکی‌درمیون نوبت می‌گیرن: یک نفر <strong>🎮 کارگردان</strong> می‌شه (فعل/حرکت رو روی گوشی می‌بینه) و هم‌تیمیش <strong>🕺 بازیگر</strong> می‌شه (کلمه رو نمی‌بینه!).</li>
              <li>کارگردان فقط با <strong>دستور حرکت بدن</strong> هم‌تیمیش رو هدایت می‌کنه (مثلاً: «دست راستت رو بیار بالا، مچت رو بچرخون، دهنت رو باز کن!») تا بازیگر خودش حدس بزنه داره چیکار می‌کنه!</li>
              <li><strong>ممنوع:</strong> گفتن اسم شیء یا فعل، صدا درآوردن یا نشون دادن حرکت با بدن خود کارگردان! هر تیم در هر دور ۲ نوبت می‌گیره تا هر دو نفر هم کارگردان بشن هم بازیگر.</li>
            </ol>
          </section>

          <section class="card rc-lobby-card">
            <div class="card-title">
              <span>🎭 تنظیمات عروسک‌گردان</span>
              ${!isHost ? '<span style="font-size:0.78rem;color:var(--text-muted)">فقط میزبان تغییر می‌دهد</span>' : ''}
            </div>

            <label class="field-label">⏱ زمان هر نوبت</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[60, 90, 120]
                .map(
                  (d) => `
                <button class="seg-btn ${rcTurnDuration === d ? 'active' : ''}" data-rc-duration="${d}" ${!isHost ? 'disabled' : ''}>
                  ${toFarsiDigits(d)} ثانیه
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">🔄 تعداد دور (جابه‌جایی نقش‌ها)</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              <button class="seg-btn ${rcRounds === 1 ? 'active' : ''}" data-rc-rounds="1" ${!isHost ? 'disabled' : ''}>
                ۱ دور (۲ نوبت هر تیم)
              </button>
              <button class="seg-btn ${rcRounds === 2 ? 'active' : ''}" data-rc-rounds="2" ${!isHost ? 'disabled' : ''}>
                ۲ دور (۴ نوبت هر تیم)
              </button>
            </div>

            <label class="field-label">🎯 سطح سختی حرکت‌ها (۲۰۰ حرکت پانتومیمی)</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { id: 'mix', label: '🎲 مخلوط' },
                { id: 'easy', label: '🟢 آسان' },
                { id: 'medium', label: '🟡 متوسط' },
                { id: 'hard', label: '🔥 سخت' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${rcDifficulty === opt.id ? 'active' : ''}" data-rc-difficulty="${opt.id}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <label class="field-label">⏭️ سقف رد کردن در هر نوبت</label>
            <div class="seg-group" style="margin-bottom: 14px;">
              ${[
                { val: 2, label: '۲ بار' },
                { val: 3, label: '۳ بار' },
                { val: -1, label: 'نامحدود' },
              ]
                .map(
                  (opt) => `
                <button class="seg-btn ${rcMaxPasses === opt.val ? 'active' : ''}" data-rc-passes="${opt.val}" ${!isHost ? 'disabled' : ''}>
                  ${opt.label}
                </button>`
                )
                .join('')}
            </div>

            <div class="toggle-row">
              <div>
                <div class="toggle-text">👀 نمایش کلمه برای بقیه تیم‌ها</div>
                <div class="toggle-sub">روشن: بقیه جمع حرکت رو می‌بینن و می‌خندن (و حواسشون به خطا هست) • خاموش: فقط کارگردان می‌بینه</div>
              </div>
              <label class="switch">
                <input id="chk-rc-spectators" type="checkbox" ${rcShowWordToSpectators ? 'checked' : ''} ${!isHost ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          </section>
        `
            : `
          <section class="card ww-rules-card">
            <div class="card-title" style="margin-bottom: 8px;">
              <span>📖 قوانین در ۲۰ ثانیه</span>
              <span class="hub-pill-live">🎯 هدزآپ</span>
            </div>
            <ol class="ww-rules-list">
              <li>بازیکنِ نوبت، گوشی رو افقی می‌ذاره <strong>روی پیشونیش</strong> تا فقط بقیه کلمه رو ببینن و بدون گفتن خودِ کلمه راهنماییش کنن!</li>
              <li>تکون دادن <strong>سر به پایین = درست ✅</strong> و <strong>سر به بالا = رد کردن ⏭️</strong> — بقیه هم می‌تونن با دکمه‌های روی گوشی خودشون کمکت کنن!</li>
              <li>آخر هر نوبت اگه کلمه‌ای اشتباهی ثبت شده بود، می‌تونید راحت با یک لمس بین «درست» و «رد شده» اصلاحش کنید.</li>
            </ol>
          </section>

          <section class="card">
            <div class="card-title">
              <span>⚙️ تنظیمات ${escapeHtml(currentGame.nameFa)}</span>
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
        `
        }

        ${
          isHost
            ? `<button id="btn-start-game" class="btn btn-green" style="min-height: 58px; font-size: 1.15rem;">
                ${isStopClock ? '🚀 شروع بازی ساعت مخفی!' : isPublicGoods ? '💰 شروع بازی صندوق حبابی!' : isWerewords ? '🐺 شروع بازی گرگینه کلمات!' : isFakinIt ? '🕵️ شروع بازی تابلو نکن!' : isAvalon ? '⚔️ شروع بازی آوالون!' : isFishbowl ? '🐠 شروع بازی تنگ ماهی!' : isDowr ? '🔄 شروع بازی دُور!' : isReverseCharades ? '🎭 شروع بازی عروسک‌گردان!' : '🎯 شروع بازی هدزآپ!'}
              </button>`
            : `<div class="card" style="text-align:center; font-weight:700; color:#fde047;">
                ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) برای شروع بازی...
              </div>`
        }
      </main>
      ${renderGameSwitcherModal()}
    `;

    bindRoomTopControls();

    document.getElementById('btn-copy-link').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(inviteUrl);
        showToast('لینک دعوت کپی شد! بفرست تو گروه 🎉');
      } catch (_) {
        showToast(`کد اتاق: ${code}`);
      }
    });

    document.getElementById('btn-toggle-qr').addEventListener('click', () => {
      state.showQr = !state.showQr;
      render();
    });

    const openSwitcherBtn = document.getElementById('btn-open-switcher');
    if (openSwitcherBtn) {
      openSwitcherBtn.addEventListener('click', () => {
        state.showGameSwitcher = true;
        render();
      });
    }

    const closeSwitcherBtn = document.getElementById('btn-close-switcher');
    if (closeSwitcherBtn) {
      closeSwitcherBtn.addEventListener('click', () => {
        state.showGameSwitcher = false;
        render();
      });
    }
    const backdrop = document.getElementById('game-switcher-backdrop');
    if (backdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          state.showGameSwitcher = false;
          render();
        }
      });
    }
    document.querySelectorAll('[data-pick-game]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendWS({ type: 'select_game', gameType: btn.dataset.pickGame });
        state.showGameSwitcher = false;
        render();
      });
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

    // Dowr (دُور) Lobby multi-pair team picker controls
    const dwRandomizeBtn = document.getElementById('btn-dw-randomize');
    if (dwRandomizeBtn) {
      dwRandomizeBtn.addEventListener('click', () => sendWS({ type: 'dw_randomize_teams' }));
    }
    document.querySelectorAll('[data-dw-join-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendWS({ type: 'dw_set_team', teamIndex: Number(btn.dataset.dwJoinTeam) });
      });
    });
    document.querySelectorAll('[data-dw-move-player]').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        sendWS({
          type: 'dw_set_team',
          targetId: sel.dataset.dwMovePlayer,
          teamIndex: Number(e.target.value),
        });
      });
    });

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
      const selectCat = document.getElementById('select-category');
      if (selectCat) {
        selectCat.addEventListener('change', (e) => {
          sendWS({ type: 'update_settings', settings: { category: e.target.value } });
        });
      }
      const chkShowOthers = document.getElementById('chk-show-others');
      if (chkShowOthers) {
        chkShowOthers.addEventListener('change', (e) => {
          sendWS({ type: 'update_settings', settings: { showWordToOthers: e.target.checked } });
        });
      }
      const chkScElimOvertime = document.getElementById('chk-sc-elim-overtime');
      if (chkScElimOvertime) {
        chkScElimOvertime.addEventListener('change', (e) => {
          sendWS({ type: 'update_settings', settings: { scEliminateOvertime: e.target.checked } });
        });
      }
      // Public Goods & Golden Balls Lobby Settings
      document.querySelectorAll('[data-pg-rounds]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { pgRounds: Number(btn.dataset.pgRounds) },
          })
        );
      });
      document.querySelectorAll('[data-pg-duration]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { pgRoundDuration: Number(btn.dataset.pgDuration) },
          })
        );
      });
      document.querySelectorAll('[data-pg-reveal]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { pgRevealMode: btn.dataset.pgReveal },
          })
        );
      });
      const chkPgGolden = document.getElementById('chk-pg-golden');
      if (chkPgGolden) {
        chkPgGolden.addEventListener('change', (e) => {
          sendWS({ type: 'update_settings', settings: { pgGoldenBalls: e.target.checked } });
        });
      }
      const chkPgTwists = document.getElementById('chk-pg-twists');
      if (chkPgTwists) {
        chkPgTwists.addEventListener('change', (e) => {
          sendWS({ type: 'update_settings', settings: { pgTwists: e.target.checked } });
        });
      }
      // Werewords (گرگینه کلمات) Lobby Settings
      document.querySelectorAll('[data-ww-wolves]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const raw = btn.dataset.wwWolves;
          sendWS({
            type: 'update_settings',
            settings: { wwWerewolves: raw === 'auto' ? 'auto' : Number(raw) },
          });
        });
      });
      document.querySelectorAll('[data-ww-merlins]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { wwMerlins: Number(btn.dataset.wwMerlins) },
          })
        );
      });
      document.querySelectorAll('[data-ww-minutes]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { wwQuestionMinutes: Number(btn.dataset.wwMinutes) },
          })
        );
      });
      document.querySelectorAll('[data-ww-rounds]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { wwRounds: Number(btn.dataset.wwRounds) },
          })
        );
      });
      // Fakin' It (تابلو نکن!) Lobby Settings
      document.querySelectorAll('[data-fi-rounds]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { fiRounds: Number(btn.dataset.fiRounds) },
          })
        );
      });
      document.querySelectorAll('[data-fi-spies]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const raw = btn.dataset.fiSpies;
          sendWS({
            type: 'update_settings',
            settings: { fiSpies: raw === 'auto' ? 'auto' : Number(raw) },
          });
        });
      });
      const chkFiSpyGesture = document.getElementById('chk-fi-spy-gesture');
      if (chkFiSpyGesture) {
        chkFiSpyGesture.addEventListener('change', (e) => {
          sendWS({
            type: 'update_settings',
            settings: { fiSpyKnowsGesture: e.target.checked },
          });
        });
      }
      // Avalon (آوالون) Lobby Settings
      const chkAvPm = document.getElementById('chk-av-percival-morgana');
      if (chkAvPm) {
        chkAvPm.addEventListener('change', (e) => {
          sendWS({
            type: 'update_settings',
            settings: { avPercivalMorgana: e.target.checked },
          });
        });
      }
      const chkAvMordred = document.getElementById('chk-av-mordred');
      if (chkAvMordred) {
        chkAvMordred.addEventListener('change', (e) => {
          sendWS({
            type: 'update_settings',
            settings: { avMordred: e.target.checked },
          });
        });
      }
      const chkAvOberon = document.getElementById('chk-av-oberon');
      if (chkAvOberon) {
        chkAvOberon.addEventListener('change', (e) => {
          sendWS({
            type: 'update_settings',
            settings: { avOberon: e.target.checked },
          });
        });
      }
      // Fishbowl (تنگ ماهی) Lobby Settings
      document.querySelectorAll('[data-fb-words]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { fbWordsPerPlayer: Number(btn.dataset.fbWords) },
          })
        );
      });
      document.querySelectorAll('[data-fb-duration]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { fbTurnDuration: Number(btn.dataset.fbDuration) },
          })
        );
      });
      const chkFbAllowPass = document.getElementById('chk-fb-allow-pass');
      if (chkFbAllowPass) {
        chkFbAllowPass.addEventListener('change', (e) => {
          sendWS({
            type: 'update_settings',
            settings: { fbAllowPass: e.target.checked },
          });
        });
      }
      // Dowr (دُور) Lobby Settings
      document.querySelectorAll('[data-dw-seconds]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { dwTeamSeconds: Number(btn.dataset.dwSeconds) },
          })
        );
      });
      const selectDwCat = document.getElementById('select-dw-category');
      if (selectDwCat) {
        selectDwCat.addEventListener('change', (e) => {
          sendWS({ type: 'update_settings', settings: { dwCategory: e.target.value } });
        });
      }
      // Reverse Charades (عروسک‌گردان) Lobby Settings
      document.querySelectorAll('[data-rc-duration]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { rcTurnDuration: Number(btn.dataset.rcDuration) },
          })
        );
      });
      document.querySelectorAll('[data-rc-rounds]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { rcRounds: Number(btn.dataset.rcRounds) },
          })
        );
      });
      document.querySelectorAll('[data-rc-difficulty]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { rcDifficulty: btn.dataset.rcDifficulty },
          })
        );
      });
      document.querySelectorAll('[data-rc-passes]').forEach((btn) => {
        btn.addEventListener('click', () =>
          sendWS({
            type: 'update_settings',
            settings: { rcMaxPasses: Number(btn.dataset.rcPasses) },
          })
        );
      });
      const chkRcSpectators = document.getElementById('chk-rc-spectators');
      if (chkRcSpectators) {
        chkRcSpectators.addEventListener('change', (e) => {
          sendWS({
            type: 'update_settings',
            settings: { rcShowWordToSpectators: e.target.checked },
          });
        });
      }
      document.getElementById('btn-start-game').addEventListener('click', () => {
        ensureAudio();
        state.showQr = false;
        sendWS({ type: 'start_game' });
      });
    }
  }

  function renderPlayerChip(p, isHost, inTeamMode) {
    const isMe = p.id === state.you;
    const handle = p.username || p.name;
    return `
      <div class="player-chip ${p.connected ? '' : 'offline'}">
        <div class="player-name">
          <span class="dot ${p.connected ? '' : 'off'}"></span>
          <span><span dir="ltr">@${escapeHtml(handle)}</span>${isMe ? ' (شما)' : ''}${p.isHost ? ' 👑' : ''}</span>
        </div>
        <div class="row" style="gap:4px;">
          ${
            isHost && inTeamMode
              ? `<button class="mini-icon-btn" data-move-team="${escapeHtml(p.id)}" data-next-team="${p.team === 'blue' ? 'red' : 'blue'}" title="جابه‌جایی تیم">⇄</button>`
              : ''
          }
          ${
            isHost && !isMe
              ? `<button class="mini-icon-btn" data-kick="${escapeHtml(p.id)}" title="حذف">✕</button>`
              : ''
          }
        </div>
      </div>
    `;
  }

  function renderScoreHeader() {
    const { settings } = state.room;
    const { scores, turnIndex, totalTurns } = state.game;
    const topControls = renderRoomTopControls(renderConnectionPill());
    if (settings.mode === 'teams') {
      return `
        ${topControls}
        <div class="row" style="justify-content: center; font-size:0.84rem; color:var(--text-muted); font-weight:700;">
          <span>🎯 نوبت ${toFarsiDigits(turnIndex + 1)} از ${toFarsiDigits(totalTurns)}</span>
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
      ${topControls}
      <div class="row" style="justify-content: center; font-size:0.86rem; color:#cbd5e1; font-weight:700;">
        <span>🏆 نوبت ${toFarsiDigits(turnIndex + 1)} از ${toFarsiDigits(totalTurns)}</span>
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
        ${renderLateJoinOverlays()}

        <div class="spotlight ${teamClass}">
          <div class="hero-badge" style="margin-bottom:6px;">${teamLabel}</div>
          <h2>${isActiveMe ? 'نوبت خودته! 🎯' : `نوبت <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span>`}</h2>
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
            ⏳ منتظریم <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span> دکمه شروع رو بزنه...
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

    bindRoomTopControls();
    bindLateJoinHandlers();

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
      skipBtn.addEventListener('click', () => {
        skipBtn.disabled = true;
        sendWS({ type: 'skip_turn', expectedTurnIndex: g.turnIndex });
      });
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
            <span class="pill" dir="ltr">@${escapeHtml(g.activePlayerName)}</span>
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
        ${renderLateJoinOverlays()}

        <div class="spectator-countdown-card">
          <div class="pill" style="margin-bottom: 14px;">
            ${g.selectedCategory.emoji} ${escapeHtml(g.selectedCategory.name)}
          </div>
          <div style="font-size: 1.25rem; font-weight: 800; margin-bottom: 12px;">
            آماده باشین برای راهنمایی به <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span>!
          </div>
          <div id="live-countdown" class="countdown-num">۳</div>
          <div class="forehead-sub" style="margin-top: 14px;">
            اسم خود کلمه رو نگید!
          </div>
        </div>
      </main>
    `;

    bindRoomTopControls();
    bindLateJoinHandlers();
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
        ${renderLateJoinOverlays()}

        <div class="row" style="justify-content: space-between;">
          <span class="pill">🎤 نوبت <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span></span>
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
              👀 به گوشی روی پیشونی <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span> نگاه کن!
            </div>
            <div style="font-size: 0.88rem; color: #cbd5e1; margin-top: 8px;">
              تا الان ${toFarsiDigits(g.turnCorrectCount)} کلمه درست حدس زده!
            </div>
          </div>
        `
        }

        <section class="card" style="padding: 14px;">
          <div style="font-size: 0.82rem; color: var(--text-muted); margin-bottom: 10px; text-align: center; font-weight: 600;">
            🎮 کنترل کمکی برای <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span> (ثبت از راه دور)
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

    bindRoomTopControls();
    bindLateJoinHandlers();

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
        ${renderLateJoinOverlays()}

        <div class="spotlight">
          <div style="font-size: 2rem;">⏱️</div>
          <h2>پایان نوبت <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span>!</h2>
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
                ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) یا <span dir="ltr">@${escapeHtml(g.activePlayerName)}</span> برای رفتن به نوبت بعدی...
              </div>`
        }
      </main>
    `;

    bindRoomTopControls();
    bindLateJoinHandlers();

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
      nextBtn.addEventListener('click', () => {
        nextBtn.disabled = true;
        sendWS({ type: 'next_turn', expectedTurnIndex: g.turnIndex });
      });
    }
  }

  function renderGameOver() {
    const g = state.game;
    const { settings, players, hostId } = state.room;
    const isHost = state.you === hostId;
    const activeParticipants = players.filter((p) => !p.waitingForNextRound);
    const rankedSource = activeParticipants.length > 0 ? activeParticipants : players;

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
      const sorted = [...rankedSource].sort(
        (a, b) => (g.scores.players[b.id] || 0) - (g.scores.players[a.id] || 0)
      );
      if (sorted.length > 0) {
        const topScore = g.scores.players[sorted[0].id] || 0;
        const coWinners = sorted.filter((p) => (g.scores.players[p.id] || 0) === topScore);
        if (coWinners.length > 1 && topScore > 0) {
          const namesHtml = coWinners
            .map((p) => `<span dir="ltr">@${escapeHtml(p.username || p.name)}</span>`)
            .join(' و ');
          winnerTitle = `🤝 ${namesHtml} با هم قهرمان شدن!`;
          winnerSub = `مساوی با ${toFarsiDigits(topScore)} کلمه درست`;
        } else if (coWinners.length > 1 && topScore === 0) {
          winnerTitle = '🤝 بازی مساوی شد!';
          winnerSub = 'با ۰ کلمه درست';
        } else {
          winnerTitle = `🏆 <span dir="ltr">@${escapeHtml(sorted[0].username || sorted[0].name)}</span> قهرمان شد!`;
          winnerSub = `با ${toFarsiDigits(topScore)} کلمه درست`;
        }
      }
    }

    const sortedPlayers = [...rankedSource].sort(
      (a, b) => (g.scores.players[b.id] || 0) - (g.scores.players[a.id] || 0)
    );

    const bestTurn = [...(g.allTurnsLog || [])].sort((a, b) => b.correct - a.correct)[0];

    $app.innerHTML = `
      <main class="screen">
        ${renderRoomTopControls(renderConnectionPill())}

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
              <span dir="ltr">@${escapeHtml(bestTurn.playerName)}</span> — ${toFarsiDigits(bestTurn.correct)} کلمه در یک نوبت!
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
              const handle = p.username || p.name;
              return `
                <div class="rank-row ${idx === 0 ? 'first' : ''}">
                  <span>${idx === 0 ? '🥇 ' : `${toFarsiDigits(idx + 1)}. `}${teamDot}<span dir="ltr">@${escapeHtml(handle)}</span></span>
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
            ⏳ منتظر میزبان (<span dir="ltr">@${escapeHtml(getHostUsername())}</span>) برای شروع دور جدید...
          </div>
        `
        }
        <button id="btn-leave-end" class="btn btn-secondary">🏠 صفحه اصلی</button>
      </main>
    `;

    bindRoomTopControls();
    const againBtn = document.getElementById('btn-play-again');
    if (againBtn) {
      againBtn.addEventListener('click', () => sendWS({ type: 'back_to_lobby' }));
    }
    document.getElementById('btn-leave-end').addEventListener('click', () => leaveToHome());
  }

  // --- Bootstrap ---
  async function init() {
    updateForeheadViewport();
    window.history.replaceState({ app: true, depth: 0 }, '', location.pathname + location.search);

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

    const startRoute = parseRoute();

    if (!state.username) {
      state.view = 'auth';
      render();
      return;
    }

    // Honor direct URLs (/profile/<user>, /solo, /room/<code>)
    if (startRoute.type !== 'home') {
      if (startRoute.type === 'room') {
        state.autoRejoining = true;
        state.autoRejoinSource = 'url';
        state.joinCode = startRoute.code;
        state.view = 'home';
        render();
        const saved = loadRoomSession();
        sendWS({
          type: 'join_room',
          code: startRoute.code,
          username: state.username,
          playerId: (saved && saved.playerId) || state.you,
        });
      } else {
        applyRoute(startRoute, { skipHistory: true });
      }
      return;
    }

    render();

    // Seamless Auto-Rejoin on `/` after Safari refresh / reopen (4h TTL)
    const savedSession = loadRoomSession();
    if (savedSession && savedSession.username === state.username && savedSession.roomCode) {
      state.autoRejoining = true;
      state.autoRejoinSource = 'storage';
      sendWS({
        type: 'join_room',
        code: savedSession.roomCode,
        username: state.username,
        playerId: savedSession.playerId || state.you,
      });
    }
  }

  init();
})();
