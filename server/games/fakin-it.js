const {
  GESTURES,
  GESTURE_LIST,
  PROMPTS_BY_GESTURE,
  getGestureMeta,
} = require('../../data/fakin-it-prompts');

const MIN_PLAYERS = 1; // TEMP: lowered from 4 for solo/small testing
const MAX_PLAYERS = 16;
const TASKS_PER_ROUND = 3;
const COUNTDOWN_DURATION_MS = 3000;

function getAutoSpyCount(playerCount) {
  const n = Number(playerCount) || 0;
  return n >= 9 ? 2 : 1;
}

function computeSpyCount(playerCount, settings = {}) {
  const n = Math.max(0, Number(playerCount) || 0);
  const raw = settings.fiSpies;
  const requested =
    raw === 'auto' || raw === undefined || raw === null
      ? getAutoSpyCount(n)
      : [1, 2].includes(Number(raw))
      ? Number(raw)
      : getAutoSpyCount(n);

  // Always keep at least 2 honest players when n >= 4 (and at least 1 honest player otherwise)
  const maxAllowed = n >= 4 ? Math.min(2, n - 2) : Math.max(0, n - 1);
  const effective = maxAllowed > 0 ? Math.max(1, Math.min(requested, maxAllowed)) : 0;

  return {
    playerCount: n,
    spies: effective,
    honest: Math.max(0, n - effective),
    requestedSpies: requested,
    enoughPlayers: n >= MIN_PLAYERS,
  };
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

class FakinItGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};

    // lobby | task_prompt | task_countdown | task_reveal | task_result | round_reveal | game_over
    this.phase = 'lobby';
    this.mode = 'ffa';
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Snapshotted settings at game start
    this.totalRounds = 3;
    this.spiesSetting = 'auto';
    this.spyKnowsGesture = true;

    // Game-level tracking
    this.playersState = new Map(); // playerId -> { id, username, score, roundsPlayed, timesSpy, spiesCaught, active }
    this.queuedForNextRound = new Set(); // late joiners waiting for next round
    this.usedPromptIds = new Set();
    this.lastRoundSpyIds = new Set();
    this.roundNumber = 0;
    this.roundHistory = [];

    // Round-level tracking
    this.roundParticipantIds = [];
    this.spyIds = new Set();
    this.caughtSpyIds = new Set();
    this.roundPoints = new Map(); // playerId -> points earned in current round
    this.roundTasksSummary = [];
    this.taskNumber = 0; // 1..3
    this.usedGesturesThisRound = new Set();
    this.lastGestureId = null;
    this.currentPrompt = null; // { id, gestureId, text }
    this.currentGesture = null; // { id, nameFa, shortFa, emoji, instructionFa }

    // Task-level state
    this.readyPlayers = new Set();
    this.votes = new Map(); // voterId -> targetId | 'skip'
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;
    this.phaseTimer = null;

    // Results
    this.lastTaskResult = null;
    this.lastRoundResult = null;
    this.finalStandings = [];
  }

  clearTimers() {
    if (this.phaseTimer) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
  }

  _isPlayerConnected(playerId) {
    const rp = this.room.players.get(playerId);
    return Boolean(rp && rp.connected);
  }

  _getLatestUsername(playerId, fallback) {
    const rp = this.room.players.get(playerId);
    if (rp && (rp.username || rp.name)) return rp.username || rp.name;
    return fallback || 'guest';
  }

  _addPoints(playerId, pts) {
    if (!pts) return;
    const ps = this.playersState.get(playerId);
    if (ps) {
      ps.score += pts;
    }
    this.roundPoints.set(playerId, (this.roundPoints.get(playerId) || 0) + pts);
  }

  _getEligibleVoters() {
    return this.roundParticipantIds.filter((id) => !this.caughtSpyIds.has(id));
  }

  _getLeaderboard() {
    return Array.from(this.playersState.values())
      .map((ps) => {
        const rp = this.room.players.get(ps.id);
        const username = this._getLatestUsername(ps.id, ps.username);
        ps.username = username;
        return {
          id: ps.id,
          username,
          score: ps.score,
          roundsPlayed: ps.roundsPlayed,
          timesSpy: ps.timesSpy,
          spiesCaught: ps.spiesCaught,
          active: ps.active,
          connected: Boolean(rp && rp.connected),
          isHost: ps.id === this.room.hostId,
        };
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.spiesCaught - a.spiesCaught ||
          a.username.localeCompare(b.username)
      );
  }

  _assignSpies(participants) {
    const comp = computeSpyCount(participants.length, { fiSpies: this.spiesSetting });
    const spyCount = comp.spies;

    // Avoid repeating the same Spy back-to-back whenever possible
    const freshPool = shuffleArray(participants.filter((id) => !this.lastRoundSpyIds.has(id)));
    const recentPool = shuffleArray(participants.filter((id) => this.lastRoundSpyIds.has(id)));

    const chosen = [];
    for (const id of freshPool) {
      if (chosen.length >= spyCount) break;
      chosen.push(id);
    }
    for (const id of recentPool) {
      if (chosen.length >= spyCount) break;
      chosen.push(id);
    }

    this.spyIds = new Set(chosen);
    this.caughtSpyIds = new Set();
    this.lastRoundSpyIds = new Set(chosen);

    for (const pid of participants) {
      const ps = this.playersState.get(pid);
      if (!ps) continue;
      ps.username = this._getLatestUsername(pid, ps.username);
      ps.roundsPlayed += 1;
      if (this.spyIds.has(pid)) {
        ps.timesSpy += 1;
      }
    }
  }

  _drawPrompt() {
    const allGestureIds = GESTURE_LIST.map((g) => g.id);
    // Prefer gestures not yet used in this round, and NEVER repeat the immediately previous gesture
    let candidateGestures = allGestureIds.filter(
      (gid) => gid !== this.lastGestureId && !this.usedGesturesThisRound.has(gid)
    );
    if (candidateGestures.length === 0) {
      candidateGestures = allGestureIds.filter((gid) => gid !== this.lastGestureId);
    }
    if (candidateGestures.length === 0) {
      candidateGestures = allGestureIds;
    }

    const chosenGestureId =
      candidateGestures[Math.floor(Math.random() * candidateGestures.length)];
    const list = PROMPTS_BY_GESTURE[chosenGestureId] || [];

    const indexed = list.map((text, idx) => ({
      id: `${chosenGestureId}_${idx + 1}`,
      gestureId: chosenGestureId,
      text,
    }));

    let unused = indexed.filter((p) => !this.usedPromptIds.has(p.id));
    if (unused.length === 0) {
      // Reset only this gesture's used prompts if exhausted across many games/rounds
      for (const item of indexed) {
        this.usedPromptIds.delete(item.id);
      }
      unused = indexed;
    }

    const picked = unused[Math.floor(Math.random() * unused.length)];
    this.usedPromptIds.add(picked.id);
    this.lastGestureId = chosenGestureId;
    this.usedGesturesThisRound.add(chosenGestureId);
    this.currentPrompt = picked;
    this.currentGesture = getGestureMeta(chosenGestureId);
  }

  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length < MIN_PLAYERS) {
      return { error: `برای شروع بازی تابلو نکن! حداقل ${MIN_PLAYERS} بازیکن در اتاق لازم است.` };
    }
    if (players.length > MAX_PLAYERS) {
      return { error: `حداکثر ${MAX_PLAYERS} بازیکن می‌توانند در این بازی شرکت کنند.` };
    }

    const s = this.room.settings || {};
    this.totalRounds = [2, 3, 5].includes(Number(s.fiRounds)) ? Number(s.fiRounds) : 3;
    this.spiesSetting =
      s.fiSpies === 'auto'
        ? 'auto'
        : [1, 2].includes(Number(s.fiSpies))
        ? Number(s.fiSpies)
        : 'auto';
    this.spyKnowsGesture =
      typeof s.fiSpyKnowsGesture === 'boolean' ? s.fiSpyKnowsGesture : true;

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;
    this.roundNumber = 0;
    this.roundHistory = [];
    this.usedPromptIds.clear();
    this.lastRoundSpyIds.clear();
    this.playersState.clear();
    this.queuedForNextRound.clear();
    this.lastTaskResult = null;
    this.lastRoundResult = null;
    this.finalStandings = [];

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    for (const p of players) {
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;
      this.playersState.set(p.id, {
        id: p.id,
        username: p.username || p.name,
        score: 0,
        roundsPlayed: 0,
        timesSpy: 0,
        spiesCaught: 0,
        active: true,
      });
    }

    this._startRound(1);
    return { ok: true };
  }

  addLateJoiner(playerId) {
    const rp = this.room.players.get(playerId);
    if (!rp) return;

    // Queue cleanly to join at the start of the NEXT round (never disrupt active round's Spy count!)
    rp.waitingForNextRound = true;
    this.queuedForNextRound.add(playerId);

    if (!this.playersState.has(playerId)) {
      this.playersState.set(playerId, {
        id: playerId,
        username: rp.username || rp.name,
        score: 0,
        roundsPlayed: 0,
        timesSpy: 0,
        spiesCaught: 0,
        active: true,
      });
    } else {
      this.playersState.get(playerId).active = true;
    }

    this.broadcast();
  }

  _startRound(roundNum) {
    this.clearTimers();

    // Admit any waiting / queued late-joiners at the start of this new round
    for (const rp of this.room.getActivePlayers()) {
      if (rp.waitingForNextRound || this.queuedForNextRound.has(rp.id)) {
        rp.waitingForNextRound = false;
        rp.joinedGameAt = rp.joinedGameAt || Date.now();
        this.queuedForNextRound.delete(rp.id);
        if (!this.playersState.has(rp.id)) {
          this.playersState.set(rp.id, {
            id: rp.id,
            username: rp.username || rp.name,
            score: 0,
            roundsPlayed: 0,
            timesSpy: 0,
            spiesCaught: 0,
            active: true,
          });
        } else {
          this.playersState.get(rp.id).active = true;
        }
      }
    }

    // Only include connected active players in this round so Spy isn't assigned to an offline seat
    const connectedIds = [];
    for (const [pid, ps] of this.playersState.entries()) {
      if (ps.active && this._isPlayerConnected(pid)) {
        connectedIds.push(pid);
      }
    }

    if (connectedIds.length < MIN_PLAYERS) {
      this._enterGameOver();
      return;
    }

    this.roundNumber = roundNum;
    this.roundParticipantIds = connectedIds;
    this.roundPoints = new Map();
    for (const pid of connectedIds) {
      this.roundPoints.set(pid, 0);
    }
    this.roundTasksSummary = [];
    this.usedGesturesThisRound.clear();
    this.lastGestureId = null;
    this.lastTaskResult = null;
    this.lastRoundResult = null;

    this._assignSpies(connectedIds);
    this._startTask(1);
  }

  _startTask(taskNum) {
    this.clearTimers();
    this.taskNumber = taskNum;
    this.phase = 'task_prompt';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;
    this.readyPlayers.clear();
    this.votes.clear();
    this.lastTaskResult = null;

    this._drawPrompt();
    this.broadcast();
  }

  markReady(playerId) {
    if (this.phase !== 'task_prompt') {
      return { error: 'الان مرحله آماده‌سازی حرکت نیست.' };
    }
    if (!this.roundParticipantIds.includes(playerId)) {
      return { error: 'شما در این دور تماشاچی هستید.' };
    }

    this.readyPlayers.add(playerId);

    if (this._areAllConnectedReady()) {
      this._startCountdown();
      return { ok: true, startedCountdown: true };
    }

    this.broadcast();
    return { ok: true };
  }

  startCountdown(playerId) {
    if (this.phase !== 'task_prompt') {
      return { error: 'الان مرحله شروع شمارش نیست.' };
    }
    if (playerId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند شمارش را دستی شروع کند.' };
    }
    this._startCountdown();
    return { ok: true };
  }

  _areAllConnectedReady() {
    const connected = this.roundParticipantIds.filter((id) => this._isPlayerConnected(id));
    if (connected.length === 0) return false;
    return connected.every((id) => this.readyPlayers.has(id));
  }

  _startCountdown() {
    if (this.phase !== 'task_prompt') return;
    this.clearTimers();
    this.phase = 'task_countdown';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = this.phaseStartedAt + COUNTDOWN_DURATION_MS;

    this.phaseTimer = setTimeout(() => {
      this._enterTaskReveal();
    }, COUNTDOWN_DURATION_MS);

    this.broadcast();
  }

  _enterTaskReveal() {
    if (this.phase !== 'task_countdown') return;
    this.clearTimers();
    this.phase = 'task_reveal';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;
    this.votes.clear();
    this.broadcast();
  }

  submitVote(playerId, targetId) {
    if (this.phase !== 'task_reveal') {
      return { error: 'الان زمان رای‌گیری نیست.' };
    }
    const eligibleVoters = this._getEligibleVoters();
    if (!eligibleVoters.includes(playerId)) {
      return { error: 'شما در این رای‌گیری حق رای نداری.' };
    }
    if (this.votes.has(playerId)) {
      return { error: 'رایت قبلاً ثبت شده است.' };
    }

    if (targetId === 'skip') {
      if (this.taskNumber >= TASKS_PER_ROUND) {
        return { error: 'در حرکت آخر (حرکت ۳) حتماً باید به یک نفر رای بدی!' };
      }
      this.votes.set(playerId, 'skip');
    } else {
      if (!this.roundParticipantIds.includes(targetId)) {
        return { error: 'بازیکن انتخاب‌شده معتبر نیست.' };
      }
      if (targetId === playerId) {
        return { error: 'نمی‌تونی به خودت رای بدی!' };
      }
      if (this.caughtSpyIds.has(targetId)) {
        return { error: 'این جاسوس قبلاً لو رفته!' };
      }
      this.votes.set(playerId, targetId);
    }

    if (this._haveAllConnectedVoted()) {
      this._resolveTaskVote();
      return { ok: true, resolved: true };
    }

    this.broadcast();
    return { ok: true };
  }

  closeVote(playerId) {
    if (this.phase !== 'task_reveal') {
      return { error: 'الان مرحله رای‌گیری نیست.' };
    }
    if (playerId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند رای‌گیری را ببندد.' };
    }
    this._resolveTaskVote();
    return { ok: true };
  }

  _haveAllConnectedVoted() {
    const eligibleConnected = this._getEligibleVoters().filter((id) =>
      this._isPlayerConnected(id)
    );
    if (eligibleConnected.length === 0) return false;
    return eligibleConnected.every((id) => this.votes.has(id));
  }

  _buildVoteTally() {
    const counts = new Map(); // targetId -> voterId[]
    const skipVoters = [];
    const votePairs = [];

    for (const [voterId, targetId] of this.votes.entries()) {
      const voterPs = this.playersState.get(voterId);
      const voterUsername = this._getLatestUsername(voterId, voterPs ? voterPs.username : 'guest');

      if (targetId === 'skip') {
        skipVoters.push({ id: voterId, username: voterUsername });
        votePairs.push({
          voterId,
          voterUsername,
          targetId: 'skip',
          targetUsername: null,
        });
      } else {
        if (!counts.has(targetId)) counts.set(targetId, []);
        counts.get(targetId).push(voterId);
        const targetPs = this.playersState.get(targetId);
        const targetUsername = this._getLatestUsername(
          targetId,
          targetPs ? targetPs.username : 'guest'
        );
        votePairs.push({
          voterId,
          voterUsername,
          targetId,
          targetUsername,
        });
      }
    }

    const tallyList = Array.from(counts.entries())
      .map(([targetId, voterIds]) => {
        const ps = this.playersState.get(targetId);
        return {
          targetId,
          username: this._getLatestUsername(targetId, ps ? ps.username : 'guest'),
          count: voterIds.length,
          voters: voterIds.map((vid) => {
            const vps = this.playersState.get(vid);
            return {
              id: vid,
              username: this._getLatestUsername(vid, vps ? vps.username : 'guest'),
            };
          }),
        };
      })
      .sort((a, b) => b.count - a.count || a.username.localeCompare(b.username));

    return {
      totalVotesCast: this.votes.size,
      counts,
      tallyList,
      skipCount: skipVoters.length,
      skipVoters,
      votePairs,
    };
  }

  _awardSniperBonuses(caughtId, voterIds) {
    for (const vid of voterIds) {
      if (!this.spyIds.has(vid)) {
        const ps = this.playersState.get(vid);
        if (ps) {
          ps.spiesCaught += 1;
        }
        this._addPoints(vid, 1);
      }
    }
  }

  _resolveTaskVote() {
    if (this.phase !== 'task_reveal') return;
    this.clearTimers();

    const { totalVotesCast, counts, tallyList, skipCount, skipVoters, votePairs } =
      this._buildVoteTally();

    const isFinalTask = this.taskNumber >= TASKS_PER_ROUND;
    const newlyCaughtSpyIds = [];
    let accusedInnocent = null;

    if (!isFinalTask) {
      // Tasks 1 & 2: Strict majority (> 50% of all votes cast, including skips)
      let majorityTargetId = null;
      if (totalVotesCast > 0) {
        for (const [tid, voters] of counts.entries()) {
          if (voters.length > totalVotesCast / 2) {
            majorityTargetId = tid;
            break;
          }
        }
      }

      if (majorityTargetId) {
        if (this.spyIds.has(majorityTargetId) && !this.caughtSpyIds.has(majorityTargetId)) {
          this.caughtSpyIds.add(majorityTargetId);
          newlyCaughtSpyIds.push(majorityTargetId);
          this._awardSniperBonuses(majorityTargetId, counts.get(majorityTargetId) || []);
        } else {
          const ps = this.playersState.get(majorityTargetId);
          accusedInnocent = {
            id: majorityTargetId,
            username: this._getLatestUsername(majorityTargetId, ps ? ps.username : 'guest'),
          };
        }
      }

      const allSpiesCaught = this.spyIds.size > 0 && this.caughtSpyIds.size >= this.spyIds.size;

      // Record task summary
      this.roundTasksSummary.push({
        taskNumber: this.taskNumber,
        gesture: this.currentGesture,
        promptText: this.currentPrompt ? this.currentPrompt.text : '',
        caughtSpyUsernames: newlyCaughtSpyIds.map((id) => this._getLatestUsername(id, 'guest')),
        accusedInnocentUsername: accusedInnocent ? accusedInnocent.username : null,
      });

      if (allSpiesCaught) {
        // Honest team wins early!
        for (const pid of this.roundParticipantIds) {
          if (!this.spyIds.has(pid)) {
            this._addPoints(pid, 2);
          }
        }
        this._enterRoundReveal({
          outcome: 'spies_caught',
          finalVoteTally: tallyList,
          finalVotePairs: votePairs,
          finalSkipCount: skipCount,
        });
        return;
      }

      // Any uncaught spy survives this task -> +1 survival point each!
      const remainingSpies = [];
      for (const sid of this.spyIds) {
        if (!this.caughtSpyIds.has(sid)) {
          this._addPoints(sid, 1);
          remainingSpies.push(sid);
        }
      }

      let bannerTone = 'neutral';
      let titleFa = '';
      let subtitleFa = '';

      if (newlyCaughtSpyIds.length > 0) {
        const caughtNames = newlyCaughtSpyIds
          .map((id) => `@${this._getLatestUsername(id, 'guest')}`)
          .join(' و ');
        bannerTone = 'partial';
        titleFa = `🎯 جاسوس لو رفت! (${caughtNames})`;
        subtitleFa = `ولی هنوز ${remainingSpies.length} جاسوس دیگه تو جمع آزاده (+۱ امتیاز بقا) — بریم حرکت بعدی!`;
      } else if (accusedInnocent) {
        bannerTone = 'miss';
        titleFa = `😅 اشتباه گرفتین! @${accusedInnocent.username} بی‌گناه بود!`;
        subtitleFa = '🕵️ جاسوس از این حرکت جون سالم به در برد (+۱ امتیاز بقا) — بریم حرکت بعدی!';
      } else {
        bannerTone = 'neutral';
        titleFa = '🕵️ جاسوس هنوز لو نرفت!';
        subtitleFa =
          skipCount > 0 && tallyList.length === 0
            ? 'جمع رد کرد — جاسوس +۱ امتیاز بقا گرفت! بریم حرکت بعدی!'
            : 'هیچ‌کس اکثریت آرا (بیش از نصف) رو نیاورد — جاسوس +۱ امتیاز بقا گرفت! بریم حرکت بعدی!';
      }

      this.phase = 'task_result';
      this.phaseStartedAt = Date.now();
      this.phaseEndsAt = null;
      this.lastTaskResult = {
        taskNumber: this.taskNumber,
        nextTaskNumber: this.taskNumber + 1,
        bannerTone,
        titleFa,
        subtitleFa,
        newlyCaughtSpies: newlyCaughtSpyIds.map((id) => ({
          id,
          username: this._getLatestUsername(id, 'guest'),
        })),
        accusedInnocent,
        remainingSpyCount: remainingSpies.length,
        tallyList,
        skipCount,
        skipVoters,
        votePairs,
        revealedPrompt: this.currentPrompt ? this.currentPrompt.text : '',
        revealedGesture: this.currentGesture,
      };

      this.broadcast();
      return;
    }

    // Task 3 (Final Task of Round): Plurality — highest-voted candidate(s) accused!
    let maxVotes = 0;
    for (const voters of counts.values()) {
      if (voters.length > maxVotes) maxVotes = voters.length;
    }

    const topTargets = [];
    if (maxVotes > 0) {
      for (const [tid, voters] of counts.entries()) {
        if (voters.length === maxVotes) {
          topTargets.push(tid);
        }
      }
    }

    for (const tid of topTargets) {
      if (this.spyIds.has(tid) && !this.caughtSpyIds.has(tid)) {
        this.caughtSpyIds.add(tid);
        newlyCaughtSpyIds.push(tid);
        this._awardSniperBonuses(tid, counts.get(tid) || []);
      }
    }

    this.roundTasksSummary.push({
      taskNumber: this.taskNumber,
      gesture: this.currentGesture,
      promptText: this.currentPrompt ? this.currentPrompt.text : '',
      caughtSpyUsernames: newlyCaughtSpyIds.map((id) => this._getLatestUsername(id, 'guest')),
      accusedInnocentUsername: null,
    });

    const allSpiesCaught = this.spyIds.size > 0 && this.caughtSpyIds.size >= this.spyIds.size;

    if (allSpiesCaught) {
      for (const pid of this.roundParticipantIds) {
        if (!this.spyIds.has(pid)) {
          this._addPoints(pid, 2);
        }
      }
      this._enterRoundReveal({
        outcome: 'spies_caught',
        finalVoteTally: tallyList,
        finalVotePairs: votePairs,
        finalSkipCount: skipCount,
      });
    } else {
      // Escaped spy(s) win BIG (+3 escape bonus on top of their +1/task survival points!)
      for (const sid of this.spyIds) {
        if (!this.caughtSpyIds.has(sid)) {
          this._addPoints(sid, 3);
        }
      }
      this._enterRoundReveal({
        outcome: 'spies_escaped',
        finalVoteTally: tallyList,
        finalVotePairs: votePairs,
        finalSkipCount: skipCount,
      });
    }
  }

  nextTask(playerId) {
    if (this.phase !== 'task_result') {
      return { error: 'الان مرحله رفتن به حرکت بعدی نیست.' };
    }
    if (playerId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند حرکت بعدی را شروع کند.' };
    }
    if (this.taskNumber < TASKS_PER_ROUND) {
      this._startTask(this.taskNumber + 1);
      return { ok: true, taskNumber: this.taskNumber };
    }
    return { error: 'حرکت دیگری در این دور باقی نمانده.' };
  }

  _enterRoundReveal({ outcome, finalVoteTally, finalVotePairs, finalSkipCount }) {
    this.clearTimers();
    this.phase = 'round_reveal';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;

    const spiesList = Array.from(this.spyIds).map((sid) => {
      const ps = this.playersState.get(sid);
      const caught = this.caughtSpyIds.has(sid);
      return {
        id: sid,
        username: this._getLatestUsername(sid, ps ? ps.username : 'guest'),
        caught,
        pointsEarned: this.roundPoints.get(sid) || 0,
      };
    });

    const playersBreakdown = this.roundParticipantIds
      .map((pid) => {
        const ps = this.playersState.get(pid);
        const isSpy = this.spyIds.has(pid);
        const caught = this.caughtSpyIds.has(pid);
        return {
          id: pid,
          username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
          isSpy,
          caught,
          pointsEarned: this.roundPoints.get(pid) || 0,
          totalScore: ps ? ps.score : 0,
        };
      })
      .sort(
        (a, b) =>
          (b.isSpy ? 1 : 0) - (a.isSpy ? 1 : 0) ||
          b.pointsEarned - a.pointsEarned ||
          a.username.localeCompare(b.username)
      );

    const spyNamesStr = spiesList.map((s) => `@${s.username}`).join(' و ');
    const isCaught = outcome === 'spies_caught';

    const titleFa = isCaught
      ? '🎯 مچ جاسوس گرفته شد!'
      : spiesList.length > 1
      ? '🕵️ جاسوس‌ها قسر در رفتن!'
      : '🕵️ جاسوس قسر در رفت!';

    const reasonFa = isCaught
      ? `جمع تیزهوش بود و دست ${spyNamesStr} رو تو حرکت ${this.taskNumber} رو کرد! (+۲ امتیاز برای صادق‌ها و +۱ پاداش شکار دقیق)`
      : `${spyNamesStr} با خونسردی همه رو پیچوند و بدون لو رفتن فرار کرد! (+۳ پاداش فرار روی امتیازات بقا)`;

    this.lastRoundResult = {
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      tasksPlayed: this.taskNumber,
      outcome,
      bannerTone: isCaught ? 'honest' : 'spy',
      titleFa,
      reasonFa,
      spies: spiesList,
      playersBreakdown,
      finalVoteTally: finalVoteTally || [],
      finalVotePairs: finalVotePairs || [],
      finalSkipCount: finalSkipCount || 0,
      tasksSummary: [...this.roundTasksSummary],
      revealedPrompt: this.currentPrompt ? this.currentPrompt.text : '',
      revealedGesture: this.currentGesture,
    };

    this.roundHistory.push({
      roundNumber: this.roundNumber,
      tasksPlayed: this.taskNumber,
      outcome,
      spies: spiesList.map((s) => ({ username: s.username, caught: s.caught })),
      titleFa,
    });

    this.broadcast();
  }

  nextRound(playerId) {
    if (this.phase !== 'round_reveal') {
      return { error: 'الان مرحله نمایش نتیجه دور نیست.' };
    }
    if (playerId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند دور بعدی را شروع کند.' };
    }

    if (this.roundNumber < this.totalRounds) {
      this._startRound(this.roundNumber + 1);
      return { ok: true, nextPhase: 'task_prompt' };
    }

    this._enterGameOver();
    return { ok: true, nextPhase: 'game_over' };
  }

  _enterGameOver() {
    this.clearTimers();
    this.phase = 'game_over';
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    const ranked = this._getLeaderboard();
    const topScore = ranked.length > 0 ? ranked[0].score : 0;
    const canAwardWin = ranked.length >= 2 && topScore > 0;

    this.finalStandings = ranked.map((p) => ({
      ...p,
      won: canAwardWin && p.score === topScore,
    }));

    this._emitGameComplete(topScore);
    this.broadcast();
  }

  _emitGameComplete(topScore) {
    if (this.gameCompletedEmitted) return;
    this.gameCompletedEmitted = true;
    if (!this.hooks || typeof this.hooks.onGameComplete !== 'function') return;

    const endedAt = Date.now();
    const startedAt = this.gameStartedAt || endedAt;
    const durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    const winners = this.finalStandings.filter((p) => p.won);
    const allowWin = this.finalStandings.length >= 2;

    const participants = this.finalStandings.map((p) => {
      const rp = this.room.players.get(p.id);
      const playerStart = (rp && rp.joinedGameAt) || startedAt;
      const secondsPlayed = Math.max(0, Math.round((endedAt - playerStart) / 1000));
      return {
        playerId: p.id,
        username: p.username,
        displayName: p.username,
        team: null,
        score: p.score,
        won: Boolean(allowWin && p.won),
        secondsPlayed,
        metrics: {
          timesSpy: p.timesSpy,
          spiesCaught: p.spiesCaught,
          roundsPlayed: p.roundsPlayed,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'fakin-it',
        mode: 'ffa',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: 'ffa',
          winnerNames: winners.map((w) => w.username),
          roundsPlayed: this.roundNumber,
          topScore,
        },
        participants,
      });
    } catch (_) {}
  }

  onPlayerDisconnected(_playerId) {
    if (this.phase === 'task_prompt') {
      if (this._areAllConnectedReady()) {
        this._startCountdown();
      }
      return;
    }

    if (this.phase === 'task_reveal') {
      if (this.votes.size > 0 && this._haveAllConnectedVoted()) {
        this._resolveTaskVote();
      }
    }
  }

  onPlayerRemoved(removedId) {
    const ps = this.playersState.get(removedId);
    if (ps) ps.active = false;
    this.queuedForNextRound.delete(removedId);
    this.roundParticipantIds = this.roundParticipantIds.filter((id) => id !== removedId);
    this.readyPlayers.delete(removedId);
    this.votes.delete(removedId);
    this.spyIds.delete(removedId);
    this.caughtSpyIds.delete(removedId);
    this.lastRoundSpyIds.delete(removedId);

    // Clear votes targeting the removed player so voters aren't stuck pointing at a ghost
    for (const [vid, tid] of Array.from(this.votes.entries())) {
      if (tid === removedId) {
        this.votes.delete(vid);
      }
    }

    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    if (this.roundParticipantIds.length < MIN_PLAYERS) {
      this._enterGameOver();
      return;
    }

    // If all remaining spies were kicked mid-round, end round cleanly for Honest team
    if (
      this.phase !== 'round_reveal' &&
      (this.spyIds.size === 0 || this.caughtSpyIds.size >= this.spyIds.size)
    ) {
      for (const pid of this.roundParticipantIds) {
        if (!this.spyIds.has(pid)) {
          this._addPoints(pid, 2);
        }
      }
      this._enterRoundReveal({
        outcome: 'spies_caught',
        finalVoteTally: [],
        finalVotePairs: [],
        finalSkipCount: 0,
      });
      return;
    }

    if (this.phase === 'task_prompt' && this._areAllConnectedReady()) {
      this._startCountdown();
    } else if (
      this.phase === 'task_reveal' &&
      this.votes.size > 0 &&
      this._haveAllConnectedVoted()
    ) {
      this._resolveTaskVote();
    }
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.room.hostId) return;
    this.clearTimers();
    this.phase = 'lobby';
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;
    this.spyIds.clear();
    this.caughtSpyIds.clear();
    this.lastRoundSpyIds.clear();
    this.readyPlayers.clear();
    this.votes.clear();
    this.queuedForNextRound.clear();
    this.currentPrompt = null;
    this.currentGesture = null;
    this.lastTaskResult = null;
    this.lastRoundResult = null;
    this.finalStandings = [];

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }
    for (const p of this.room.getActivePlayers()) {
      p.waitingForNextRound = false;
    }
    this.broadcast();
  }

  getStateForPlayer(viewerId) {
    const leaderboard = this._getLeaderboard();
    const viewerIsParticipant = this.roundParticipantIds.includes(viewerId);
    const isSpy = viewerIsParticipant && this.spyIds.has(viewerId);
    const viewerIsCaughtSpy = viewerIsParticipant && this.caughtSpyIds.has(viewerId);
    const eligibleVoters = this._getEligibleVoters();
    const viewerCanVote = this.phase === 'task_reveal' && eligibleVoters.includes(viewerId);

    // STRICT ZERO-LEAK PRIVACY:
    // - During `task_prompt`: Honest gets gesture + promptText; Spy NEVER gets promptText,
    //   and gets gesture ONLY if `spyKnowsGesture === true`. Spectators get null/null.
    // - During `task_countdown`: Prompt & gesture are hidden for EVERYONE (zero shoulder peeking!).
    let promptText = null;
    let gesture = null;

    if (this.phase === 'task_prompt' && viewerIsParticipant) {
      if (isSpy) {
        promptText = null;
        gesture = this.spyKnowsGesture && this.currentGesture ? { ...this.currentGesture } : null;
      } else {
        promptText = this.currentPrompt ? this.currentPrompt.text : null;
        gesture = this.currentGesture ? { ...this.currentGesture } : null;
      }
    }

    // Fellow spies ONLY shown to a Spy (if 2-spy mode)
    const fellowSpies = [];
    if (this.phase !== 'lobby' && isSpy && this.spyIds.size > 1) {
      for (const sid of this.spyIds) {
        if (sid !== viewerId) {
          const ps = this.playersState.get(sid);
          fellowSpies.push({
            id: sid,
            username: this._getLatestUsername(sid, ps ? ps.username : 'guest'),
            caught: this.caughtSpyIds.has(sid),
          });
        }
      }
    }

    const showRevealedPrompt =
      this.phase === 'task_reveal' ||
      this.phase === 'task_result' ||
      this.phase === 'round_reveal';

    const participants = this.roundParticipantIds.map((pid) => {
      const ps = this.playersState.get(pid);
      const rp = this.room.players.get(pid);
      return {
        id: pid,
        username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
        score: ps ? ps.score : 0,
        connected: Boolean(rp && rp.connected),
        isHost: pid === this.room.hostId,
        ready: this.readyPlayers.has(pid),
        hasVoted: this.votes.has(pid),
        caught: this.caughtSpyIds.has(pid),
      };
    });

    const connectedParticipantsCount = participants.filter((p) => p.connected).length;
    const connectedReadyCount = participants.filter((p) => p.connected && p.ready).length;
    const connectedEligibleVotersCount = eligibleVoters.filter((id) =>
      this._isPlayerConnected(id)
    ).length;

    return {
      gameType: 'fakin-it',
      phase: this.phase,
      mode: 'ffa',
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      taskNumber: this.taskNumber,
      tasksPerRound: TASKS_PER_ROUND,
      spyCount: this.spyIds.size,
      remainingSpyCount: Math.max(0, this.spyIds.size - this.caughtSpyIds.size),
      spyKnowsGesture: this.spyKnowsGesture,
      viewerIsParticipant,
      viewerIsSpy: this.phase !== 'lobby' ? isSpy : false,
      viewerIsCaughtSpy,
      viewerReady: this.readyPlayers.has(viewerId),
      viewerCanVote,
      viewerVote: this.votes.has(viewerId) ? this.votes.get(viewerId) : null,
      fellowSpies,
      gesture,
      promptText,
      revealedGesture:
        showRevealedPrompt && this.currentGesture ? { ...this.currentGesture } : null,
      revealedPrompt:
        showRevealedPrompt && this.currentPrompt ? this.currentPrompt.text : null,
      canSkipVote: this.taskNumber < TASKS_PER_ROUND,
      phaseStartedAt: this.phaseStartedAt,
      phaseEndsAt: this.phaseEndsAt,
      participants,
      readyCount: this.readyPlayers.size,
      connectedReadyCount,
      connectedParticipantsCount,
      totalParticipants: this.roundParticipantIds.length,
      votesCount: this.votes.size,
      eligibleVotersCount: eligibleVoters.length,
      connectedEligibleVotersCount,
      lastTaskResult: this.phase === 'task_result' ? this.lastTaskResult : null,
      lastRoundResult: this.phase === 'round_reveal' ? this.lastRoundResult : null,
      roundHistory: this.roundHistory,
      leaderboard,
      finalStandings: this.phase === 'game_over' ? this.finalStandings : [],
    };
  }
}

module.exports = {
  FakinItGame,
  MIN_PLAYERS,
  MAX_PLAYERS,
  TASKS_PER_ROUND,
  COUNTDOWN_DURATION_MS,
  getAutoSpyCount,
  computeSpyCount,
  GESTURES,
};
