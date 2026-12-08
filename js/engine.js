import { AudioEngine, selectedProgressCues, hasCooldown, sourceSpacingMs } from './audio-engine.js';

const defaultCues = { intro: true, start: true, minutes: true, short: true, ten: true, end: true };
const active = state => state === 'intro' || state === 'running';
const boundedInt = (value, fallback, min, max) => {
  const number = Number(value ?? fallback);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.floor(number))) : fallback;
};

function settings(input = {}) {
  return {
    mode: ['interval', 'stopwatch'].includes(input.mode) ? input.mode : 'timer',
    durationSec: boundedInt(input.durationSec, 180, 1, 359999),
    workSec: boundedInt(input.workSec, 30, 1, 359999),
    restSec: boundedInt(input.restSec, 15, 0, 359999),
    sets: boundedInt(input.sets, 3, 1, 99),
    prepSec: boundedInt(input.prepSec, 0, 0, 359999),
    restKind: input.restKind === 'change' ? 'change' : 'rest',
    direction: input.direction === 'up' ? 'up' : 'down',
    sound: ['simple', 'custom', 'silent'].includes(input.sound) ? input.sound : 'full',
    walkAfterRun: input.walkAfterRun !== false,
    cues: { ...defaultCues, ...input.cues, short: input.cues?.short === true },
    volume: Math.min(1, Math.max(0, Number(input.volume ?? 0.8) || 0)),
  };
}

function cueFlags(config) {
  if (config.mode === 'stopwatch' || config.sound === 'silent') return {};
  if (config.sound === 'custom') return config.cues;
  return config.sound === 'simple' ? { start: true, end: true } : defaultCues;
}

function totalMs(config) {
  if (config.mode === 'stopwatch') return Infinity;
  return 1000 * (config.mode === 'timer' ? config.durationSec
    : config.workSec * config.sets + config.restSec * (config.sets - 1));
}

function newLog() {
  return {
    startedAt: null, browser: globalThis.navigator?.userAgent || '',
    timeOrigin: performance.timeOrigin, scheduledStartPerfMs: null, scheduledEndPerfMs: null,
    finishProcessedPerfMs: null, internalElapsedMs: null, maxFrameGapMs: 0,
    lastClockDifferenceMs: null, maxClockDifferenceMs: 0, lastScheduleDifferenceMs: null,
    clockResyncCount: 0, paused: false,
    audioInterrupted: false, backgrounded: false, bookings: [], events: [], errors: [],
  };
}

export class Engine {
  constructor(onChange = () => {}, dependencies = {}) {
    this.onChange = onChange;
    this.now = dependencies.now || (() => performance.now());
    this.wall = dependencies.wall || (() => Date.now());
    this.frame = dependencies.frame || (fn => requestAnimationFrame(fn));
    this.unframe = dependencies.unframe || (id => cancelAnimationFrame(id));
    this.audio = dependencies.audio || new AudioEngine(state => this.audioState(state));
    this.page = dependencies.page ?? globalThis.document;
    this.window = dependencies.window ?? globalThis.window;
    this.nav = dependencies.navigator ?? globalThis.navigator;
    this.config = settings();
    this.state = 'idle';
    this.audioStatus = 'idle';
    this.wakeStatus = this.nav?.wakeLock ? 'idle' : 'unsupported';
    this.sequence = 0;
    this.previewRevision = 0;
    this.wakeRevision = 0;
    this.log = newLog();
    this.laps = [];
    this.warnings = [];
    this.error = '';
    this.position = 0;
    this.zero = 0;
    this.wantsRun = false;
    this.events = [];
    this.visibility = () => this.setHidden(this.page.hidden);
    this.pageHide = () => this.setHidden(true);
    this.pageShow = () => this.setHidden(Boolean(this.page?.hidden));
    this.page?.addEventListener('visibilitychange', this.visibility);
    this.page?.addEventListener('freeze', this.pageHide);
    this.page?.addEventListener('resume', this.pageShow);
    this.window?.addEventListener('pagehide', this.pageHide);
    this.window?.addEventListener('pageshow', this.pageShow);
  }

  get locked() { return this.wantsRun || active(this.state) || this.state === 'paused'; }
  hasAudio() { return Object.values(cueFlags(this.config)).some(Boolean); }
  emit() { this.onChange(this.snapshot()); }
  note(type, detail) { this.log.events.push({ perfMs: this.now(), type, detail }); }

  warn(message) {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  async prepare(input = this.config) {
    if (this.locked) return false;
    this.audio.cancel();
    const revision = ++this.sequence;
    this.config = settings(input);
    this.position = 0;
    this.error = '';
    this.warnings = [];
    this.laps = [];
    this.pausedBefore = false;
    this.audio.setVolume(this.config.volume);
    if (!this.hasAudio()) {
      this.audioStatus = 'silent';
      this.state = 'idle';
      this.emit();
      return true;
    }
    this.state = this.audioStatus = 'loading';
    this.emit();
    try {
      await this.audio.prepare(this.config, cueFlags(this.config));
      if (revision !== this.sequence) return false;
      this.state = this.audioStatus = 'ready';
      this.emit();
      return true;
    } catch (error) {
      if (revision === this.sequence) this.fail(error);
      return false;
    }
  }

  fail(cause) {
    this.shutdown();
    this.audio.cancel();
    this.wantsRun = false;
    this.state = this.audioStatus = 'error';
    this.error = '音声を準備できません。再試行するか、無音モードを選んでください。' +
      (cause?.message ? '（' + cause.message + '）' : '');
    this.log.errors.push({ perfMs: this.now(), message: this.error });
    this.emit();
  }

  async start(input = this.config) {
    if (this.locked) return false;
    const revision = ++this.sequence;
    this.config = settings(input);
    this.wantsRun = true;
    this.state = 'loading';
    this.log = newLog();
    this.log.startedAt = new Date(this.wall()).toISOString();
    this.log.config = this.config;
    this.error = '';
    this.warnings = [];
    this.laps = [];
    this.position = 0;
    this.pausedBefore = false;
    this.uncertain = false;
    this.hiddenSince = null;
    this.pair = null;
    this.audio.cancel();
    this.audio.setVolume(this.config.volume);
    try {
      if (this.hasAudio()) {
        this.audioStatus = 'loading';
        this.emit();
        await Promise.all([this.audio.unlock(), this.audio.prepare(this.config, cueFlags(this.config))]);
        if (revision !== this.sequence) return false;
        if (this.audio.ctx?.state !== 'running') throw new Error('音声の読み込み中に出力が中断されました。');
        this.audioStatus = 'ready';
        this.pair = this.audio.clockPair();
      } else {
        this.audioStatus = 'silent';
      }
      this.buildEvents();
      const now = this.now();
      const lead = this.pair ? this.audio.safeLeadMs(this.pair) : 0;
      this.zero = now + this.prepMs + lead;
      this.log.scheduledStartPerfMs = this.zero;
      this.setDeadline();
      this.state = this.zero > now ? 'intro' : 'running';
      this.bookFuture(now - this.zero, true);
      this.wantsRun = false;
      this.beginFrames();
      this.requestWake();
      if (this.page?.hidden) this.setHidden(true);
      this.emit();
      return true;
    } catch (error) {
      if (revision === this.sequence) this.fail(error);
      return false;
    }
  }

  buildEvents() {
    const c = this.config;
    const flags = cueFlags(c);
    const clips = this.audio.metadata?.clips;
    const events = [];
    const add = (ms, id, clipOffsetMs = 0) => {
      if (this.audio.durationMs(id) > clipOffsetMs) events.push({ ms, id, clipOffsetMs });
    };
    let introLength = 0;
    if (flags.intro) {
      for (const id of this.audio.introIds(c).slice().reverse()) {
        const duration = this.audio.durationMs(id);
        if (duration <= 0) continue;
        const recorded = sourceSpacingMs(clips, id, 'start');
        introLength = recorded < 0 ? -recorded : introLength + duration + 350;
        add(-introLength, id);
      }
    }
    this.prepMs = Math.max(introLength, c.mode === 'interval' ? c.prepSec * 1000 : 0);
    if (c.mode !== 'stopwatch') {
      const work = (c.mode === 'interval' ? c.workSec : c.durationSec) * 1000;
      const sets = c.mode === 'interval' ? c.sets : 1;
      for (let set = 0; set < sets; set++) {
        const base = set * (work + c.restSec * 1000);
        if (flags.start) add(base, 'start');
        if (flags.minutes || flags.short) {
          for (const event of selectedProgressCues(clips, work / 1000, flags, c.mode)) {
            if (flags.ten && event.ms === work - 10000 && this.audio.durationMs('ten')) continue;
            add(base + event.ms, event.id);
          }
        }
        if (flags.ten && work >= 10000) {
          const tenStart = work - 10000;
          const buzzerEnd = flags.start ? this.audio.durationMs('start') : 0;
          // At 10–11 seconds the opening buzzer may overlap the first spoken numbers.
          const skip = Math.ceil(Math.max(0, buzzerEnd - tenStart) / 1000) * 1000;
          add(base + tenStart + skip, 'ten', skip);
        }
        if (flags.end && (set === sets - 1 || c.restSec > 0 || !flags.start)) add(base + work, 'end');
      }
      if (hasCooldown(c)) {
        const offset = sourceSpacingMs(clips, 'afterEnd', 'end');
        add(work + (offset > 0 ? offset : 2400), 'afterEnd');
      }
    }
    this.events = events.sort((a, b) => a.ms - b.ms);
  }

  setDeadline() {
    const duration = totalMs(this.config);
    this.log.scheduledEndPerfMs = Number.isFinite(duration) ? this.zero + duration : null;
  }

  bookFuture(fromMs, includeBoundary, continueIntro = false) {
    if (!this.pair) return;
    this.events.forEach((event, i) => {
      let skip = 0;
      if (event.ms < fromMs || (!includeBoundary && event.ms === fromMs)) {
        if (fromMs >= event.ms + this.audio.durationMs(event.id) - event.clipOffsetMs) return;
        if (event.id === 'ten') {
          // The recorded countdown contains ten separate numbers. Play only upcoming numbers.
          skip = (Math.floor((fromMs - event.ms) / 1000) + 1) * 1000;
          if (event.clipOffsetMs + skip >= this.audio.durationMs(event.id)) return;
        } else if (continueIntro && event.ms < 0) {
          skip = fromMs - event.ms;
        } else {
          return;
        }
      }
      const targetPerf = this.zero + event.ms + skip;
      const targetAudio = this.audio.toAudio(targetPerf, this.pair);
      const maxDuration = (this.events[i + 1]?.ms ?? Infinity) - event.ms - skip;
      const offset = event.clipOffsetMs + skip;
      const booked = this.audio.book(event.id, targetAudio, offset, maxDuration, targetPerf);
      if (booked !== null) this.log.bookings.push({
        id: event.id, targetPerfMs: targetPerf, scheduledAudioSec: booked,
        bookedPerfMs: this.now(), clockMethod: this.pair.method, offsetMs: offset,
      });
    });
  }

  beginFrames() {
    this.lastFrame = this.lastSample = this.now();
    this.lastWall = this.wall();
    this.resetAudioObservation();
    this.frameId = this.frame(() => this.tick());
  }

  resetAudioObservation() {
    this.lastAudioObserved = this.audio.ctx?.currentTime;
    this.lastAudioMovement = this.now();
    this.driftReported = false;
    this.observationAnchor = this.pair;
    this.pendingDrift = null;
  }

  tick() {
    this.frameId = null;
    if (!active(this.state)) return;
    const now = this.now();
    const gap = now - this.lastFrame;
    this.log.maxFrameGapMs = Math.max(this.log.maxFrameGapMs, gap);
    this.lastFrame = now;
    if (!this.checkClocks(now)) return;
    if (now >= this.zero) this.state = 'running';
    if (now - this.zero >= totalMs(this.config)) {
      if (gap > 10000 || this.hiddenSince != null || this.page?.hidden) {
        this.uncertain = true;
        this.warn('画面の更新を確認できない間に終了予定時刻を過ぎました。');
      }
      this.finish(now, gap > 10000 || this.hiddenSince != null || this.page?.hidden);
      return;
    }
    this.emit();
    this.frameId = this.frame(() => this.tick());
  }

  checkClocks(now) {
    if (now - this.lastSample < 250 && Math.abs(this.wall() - this.lastWall) < 1500) return true;
    const wall = this.wall();
    const jump = wall - this.lastWall - (now - this.lastSample);
    this.lastWall = wall;
    this.lastSample = now;
    if (Math.abs(jump) > 2000) {
      this.warn('端末のスリープまたはシステム時刻の変更を検出しました。');
      this.stop();
      return false;
    }
    if (this.pair && this.audio.ctx?.state === 'running') {
      const rendered = this.audio.ctx.currentTime;
      if (Number.isFinite(rendered)) {
        if (rendered !== this.lastAudioObserved) {
          this.lastAudioObserved = rendered;
          this.lastAudioMovement = now;
        } else if (now - this.lastAudioMovement > 1500) {
          this.uncertain = this.log.audioInterrupted = true;
          this.warn('音声の時計が停止したため、計測を中断しました。');
          this.note('audio-clock-stalled', now - this.lastAudioMovement);
          this.stop();
          return false;
        }
      }
      const current = this.audio.clockPair();
      const observed = this.audio.toAudio(now, current);
      const delta = (observed - this.audio.toAudio(now, this.observationAnchor)) * 1000;
      this.log.lastClockDifferenceMs = delta;
      this.log.maxClockDifferenceMs = Math.max(this.log.maxClockDifferenceMs, Math.abs(delta));
      if (Math.abs(delta) > 250 && !this.driftReported) {
        this.note('clock-drift', delta);
        this.warn('音声時計と表示時計にずれを検出しました。');
        this.uncertain = true;
        this.driftReported = true;
      }
      const scheduleDelta = (observed - this.audio.toAudio(now, this.pair)) * 1000;
      this.log.lastScheduleDifferenceMs = scheduleDelta;
      if (Math.abs(scheduleDelta) < 50) {
        this.pendingDrift = null;
      } else if (this.pendingDrift?.sign === Math.sign(scheduleDelta) && this.pendingDrift.method === current.method) {
        const { moved, missed, failed } = this.audio.retime(current, now);
        this.note('clock-resync', { differenceMs: scheduleDelta, method: current.method, moved, missed, failed });
        if (failed.length) {
          this.uncertain = true;
          this.warn('一部の合図の予約を調整できませんでした。');
          this.log.errors.push({ perfMs: now, type: 'clock-resync', failed });
        }
        this.log.clockResyncCount++;
        for (const booking of moved) this.log.bookings.push({
          ...booking, bookedPerfMs: now, clockMethod: current.method, reason: 'clock-resync',
        });
        this.pair = current;
        this.pendingDrift = null;
      } else {
        this.pendingDrift = { sign: Math.sign(scheduleDelta), method: current.method };
      }
    }
    return true;
  }

  finish(now, stale = false) {
    if (stale || this.hiddenSince != null || this.page?.hidden) {
      this.uncertain = true;
      this.warn('終了予定時刻の音声・表示を確認できませんでした。');
      this.audio.cancel();
    }
    this.position = totalMs(this.config);
    this.log.finishProcessedPerfMs = now;
    this.log.internalElapsedMs = now - this.zero;
    this.state = this.uncertain ? 'interrupted' : 'finished';
    this.shutdown();
    // Leave the just-starting final buzzer connected through its release.
    this.emit();
  }

  pause() {
    if (!active(this.state)) return false;
    const now = this.now();
    this.position = now - this.zero;
    if (this.position >= totalMs(this.config)) { this.finish(now); return false; }
    this.log.paused = this.pausedBefore = true;
    this.note('pause', this.position);
    this.state = 'paused';
    this.audio.cancel();
    this.shutdown();
    this.emit();
    return true;
  }

  async resume() {
    if (this.state !== 'paused' || this.wantsRun) return false;
    const revision = ++this.sequence;
    this.wantsRun = true;
    try {
      if (this.hasAudio()) {
        await this.audio.unlock();
        if (revision !== this.sequence) return false;
        this.pair = this.audio.clockPair();
      }
      const now = this.now();
      this.zero = now - this.position;
      this.setDeadline();
      this.note('resume', { positionMs: this.position, endPerfMs: this.log.scheduledEndPerfMs });
      this.state = this.position < 0 ? 'intro' : 'running';
      this.wantsRun = false;
      this.bookFuture(this.position, false, true);
      this.beginFrames();
      this.requestWake();
      if (this.page?.hidden) this.setHidden(true);
      this.emit();
      return true;
    } catch (error) {
      if (revision === this.sequence) this.fail(error);
      return false;
    }
  }

  stop() {
    if (!this.locked) return false;
    if (active(this.state)) this.position = Math.min(totalMs(this.config), this.now() - this.zero);
    ++this.sequence;
    this.wantsRun = false;
    this.note('stop', this.position);
    if (this.config.mode === 'stopwatch' && !this.uncertain) {
      this.state = 'finished';
      this.log.finishProcessedPerfMs = this.now();
      this.log.internalElapsedMs = Math.max(0, this.position);
    } else {
      this.state = 'interrupted';
      this.warn('計測を途中で終了しました。');
    }
    this.audio.cancel();
    this.shutdown();
    this.emit();
    return true;
  }

  reset() {
    ++this.sequence;
    this.wantsRun = false;
    this.audio.cancel();
    this.state = 'idle';
    this.position = 0;
    this.laps = [];
    this.warnings = [];
    this.error = '';
    this.pausedBefore = false;
    if (this.audioStatus === 'loading') this.audioStatus = 'idle';
    this.shutdown();
    this.emit();
  }

  lap() {
    if (this.config.mode !== 'stopwatch' || this.state !== 'running') return false;
    const elapsedMs = Math.max(0, this.now() - this.zero);
    const previous = this.laps[this.laps.length - 1];
    this.laps = [...this.laps, { number: this.laps.length + 1, elapsedMs, splitMs: elapsedMs - (previous?.elapsedMs || 0) }];
    this.emit();
    return true;
  }

  async testSound(volume = this.config.volume, cueId = null) {
    if (this.locked || (cueId !== null && !['start','remaining1','ten','end','afterEnd'].includes(cueId))) return false;
    const revision = this.sequence;
    const preview = ++this.previewRevision;
    try {
      this.audio.cancel();
      this.audio.setVolume(volume);
      const unlock = this.audio.unlock();
      const load = cueId === null ? this.audio.prepare(this.config, { start: true }) : this.audio.catalog().then(entries => {
        if (!entries[cueId]?.file) throw new Error('試聴用の音声がありません。');
        return this.audio.load(cueId, entries[cueId]);
      });
      await Promise.all([unlock,load]);
      if (revision !== this.sequence || preview !== this.previewRevision) return false;
      this.audio.book(cueId || 'start', this.audio.ctx.currentTime + 0.04, 0, cueId ? Infinity : 650);
      return true;
    } catch (error) {
      if (revision === this.sequence && preview === this.previewRevision) this.fail(error);
      return false;
    }
  }

  setVolume(volume) {
    this.audio.setVolume(volume);
    this.config.volume = this.audio.volume;
  }

  setHidden(hidden) {
    if (!active(this.state)) {
      if (hidden && ['finished', 'interrupted'].includes(this.state)) this.audio.cancel();
      return;
    }
    const now = this.now();
    if (hidden) {
      if (this.hiddenSince == null) {
        this.hiddenSince = now;
        this.log.backgrounded = true;
        this.warn('計測中に画面を離れました。');
        this.note('background');
      }
    } else if (this.hiddenSince != null) {
      if (!this.checkClocks(now)) return;
      this.note('foreground', now - this.hiddenSince);
      this.hiddenSince = null;
      if (now - this.zero >= totalMs(this.config)) {
        this.uncertain = true;
        this.warn('画面を離れている間に終了予定時刻を過ぎました。');
        this.finish(now, true);
        return;
      }
      this.requestWake();
    }
    this.emit();
  }

  audioState(state) {
    if (!active(this.state) || !this.hasAudio()) return;
    this.note('audio-context', state);
    if (state !== 'running') {
      this.audio.cancel();
      this.pair = null;
      this.log.audioInterrupted = this.uncertain = true;
      this.warn('端末で音声出力が中断されました。');
    } else if (!this.pair) {
      this.pair = this.audio.clockPair();
      this.resetAudioObservation();
      this.bookFuture(this.now() - this.zero, false);
    }
    this.emit();
  }

  async requestWake() {
    if (!this.nav?.wakeLock || this.page?.hidden || this.wake || this.wakePending) return;
    const revision = ++this.wakeRevision;
    this.wakePending = true;
    try {
      const lock = await this.nav.wakeLock.request('screen');
      if (revision !== this.wakeRevision || !active(this.state)) {
        await lock.release();
        return;
      }
      this.wake = lock;
      this.wakeStatus = 'active';
      this.note('wake-lock', 'active');
      lock.addEventListener('release', () => {
        if (this.wake !== lock) return;
        this.wake = null;
        this.wakeStatus = 'released';
        this.note('wake-lock', 'released');
        this.emit();
      }, { once: true });
    } catch (error) {
      if (revision !== this.wakeRevision) return;
      this.wakeStatus = 'denied';
      this.note('wake-lock', String(error));
    } finally {
      if (revision === this.wakeRevision) { this.wakePending = false; this.emit(); }
    }
  }

  shutdown() {
    if (this.frameId != null) this.unframe(this.frameId);
    this.frameId = null;
    ++this.wakeRevision;
    this.wakePending = false;
    const lock = this.wake;
    this.wake = null;
    if (lock) {
      lock.release().catch(() => {});
      this.wakeStatus = 'released';
      this.note('wake-lock', 'released');
    }
    this.hiddenSince = null;
  }

  snapshot() {
    const c = this.config;
    const position = active(this.state) ? this.now() - this.zero : this.position;
    const duration = totalMs(c);
    const elapsedMs = Math.max(0, Math.min(duration, position));
    let phase = 'work', set = 1, phaseMs = elapsedMs, phaseLength = duration;
    if (c.mode === 'stopwatch') phase = 'stopwatch';
    if (c.mode === 'interval') {
      const work = c.workSec * 1000;
      const cycle = work + c.restSec * 1000;
      set = Math.min(c.sets, Math.floor(elapsedMs / cycle) + 1);
      phaseMs = elapsedMs - (set - 1) * cycle;
      phaseLength = work;
      if (phaseMs >= work && set < c.sets) {
        phase = c.restKind;
        phaseMs -= work;
        phaseLength = c.restSec * 1000;
      }
    }
    if (position < 0) {
      phase = 'prep';
      if (c.mode === 'interval' && this.prepMs > 0) {
        phaseMs = Math.max(0, this.prepMs + position);
        phaseLength = Math.max(this.prepMs, -position);
      }
    }
    const remainingMs = Number.isFinite(phaseLength) ? Math.max(0, phaseLength - phaseMs) : 0;
    const up = c.mode === 'stopwatch' || (c.direction === 'up' && (c.mode === 'timer' || phase !== 'prep'));
    const displayMs = up ? phaseMs : remainingMs;
    const displaySec = up ? Math.floor(displayMs / 1000) : Math.ceil(displayMs / 1000);
    return {
      state: this.state, mode: c.mode, elapsedMs, remainingMs, displayMs, displaySec,
      progress: Number.isFinite(phaseLength) && phaseLength > 0 ? Math.min(1, phaseMs / phaseLength) : 0,
      phase, set, sets: c.mode === 'interval' ? c.sets : 1,
      totalRemainingMs: Number.isFinite(duration) ? Math.max(0, duration - position) : 0,
      laps: this.laps, audioStatus: this.audioStatus, wakeStatus: this.wakeStatus,
      warnings: this.warnings, error: this.error, pausedBefore: !!this.pausedBefore, locked: this.locked,
    };
  }

  diagnostics() {
    return {
      ...this.log, audioAssets: { ...this.audio.loadMetrics }, wakeLock: this.wakeStatus,
      audioContextState: this.audio.ctx?.state || null, warnings: [...this.warnings],
      timingNote: '時刻はブラウザ内部の記録です。スピーカーからの発音時刻は外部録音で測定します。',
    };
  }

  dispose() {
    this.reset();
    this.page?.removeEventListener('visibilitychange', this.visibility);
    this.page?.removeEventListener('freeze', this.pageHide);
    this.page?.removeEventListener('resume', this.pageShow);
    this.window?.removeEventListener('pagehide', this.pageHide);
    this.window?.removeEventListener('pageshow', this.pageShow);
    this.audio.dispose();
  }
}
