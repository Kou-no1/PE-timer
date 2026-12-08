// All cue times in one booking use the same Web Audio clock anchor.
const catalogURL = new URL('../assets/audio/catalog.json', import.meta.url);
const bounded = (number, min, max) => Math.max(min, Math.min(max, number));

// Elapsed and remaining-time recordings have different meanings for custom durations.
export function progressCues(clips, seconds, includeShortCues = false, mode = 'timer') {
  const events = [];
  for (const id of Object.keys(clips || {})) {
    const elapsed = /^minute(\d+)$/.exec(id);
    const remaining = /^remaining(\d+)$/.exec(id);
    const short = includeShortCues && /^remainingSec(\d+)$/.exec(id);
    let when;
    if (elapsed) when = Number(elapsed[1]) * 60;
    else if (remaining) when = seconds - Number(remaining[1]) * 60;
    else if (short) {
      // The original three-minute run also announces 2:30 and 1:30 remaining.
      const remainingSec = Number(short[1]);
      if (remainingSec !== 30 && (mode !== 'timer' || seconds !== 180)) continue;
      when = seconds - remainingSec;
    }
    else continue;
    if (when > 0 && when < seconds) events.push({ id, ms: when * 1000 });
  }
  return events;
}

// Keep the original time-run recordings unless the teacher opts out.
export function hasCooldown(config) {
  return config.mode === 'timer' && config.sound === 'full' && config.walkAfterRun !== false && [180, 240, 300].includes(config.durationSec);
}

export function selectedProgressCues(clips, seconds, flags, mode = 'timer') {
  return progressCues(clips, seconds, flags.short === true, mode)
    .filter(event => event.id.startsWith('remainingSec') ? flags.short === true : flags.minutes === true);
}

export function sourceSpacingMs(clips, id, reference) {
  const a = clips?.[id], b = clips?.[reference];
  if (!a || !b || !a.sampleRate || !b.sampleRate || a.sourceMinutes !== b.sourceMinutes ||
      !Number.isFinite(a.sourceStartFrame) || !Number.isFinite(b.sourceStartFrame)) return null;
  return (a.sourceStartFrame / a.sampleRate - b.sourceStartFrame / b.sampleRate) * 1000;
}

async function readAsset(url, as) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error('音声素材を取得できません（HTTP ' + response.status + '）');
    return await response[as]();
  } finally {
    clearTimeout(timeout);
  }
}

export class AudioEngine {
  constructor(onState) {
    this.onState = onState;
    this.buffers = new Map();
    this.pending = new Map();
    this.nodes = new Map();
    this.loadMetrics = {};
    this.volume = 0.8;
  }

  context() {
    if (this.ctx) return this.ctx;
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) throw new Error('このブラウザは音声再生に対応していません。無音モードを選べます。');
    // Scheduled cues benefit from a larger output buffer. Its lead time is outside exercise time.
    try {
      this.ctx = new Context({ latencyHint: 'playback' });
    } catch (error) {
      if (error?.name !== 'TypeError' && error?.name !== 'NotSupportedError') throw error;
      this.ctx = new Context();
    }
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(this.ctx.destination);
    this.ctx.onstatechange = () => this.onState(this.ctx.state);
    return this.ctx;
  }

  // Call synchronously within the user's input handler, before network awaits.
  async unlock() {
    const ctx = this.context();
    if (ctx.state !== 'running') {
      let timer;
      try {
        await Promise.race([ctx.resume(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('音声出力を開始できません。再度スタートしてください。')), 5000);
        })]);
      } finally {
        clearTimeout(timer);
      }
    }
    if (ctx.state !== 'running') throw new Error('音声出力が中断されています。');
    // Some devices report "running" even while the output clock is stuck at its first block.
    // Warm up the render graph with zero-filled samples and verify real clock movement.
    const node = ctx.createBufferSource();
    node.buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.12), ctx.sampleRate);
    node.connect(this.gain);
    node.onended = () => node.disconnect();
    const first = ctx.currentTime;
    const deadline = performance.now() + 2000;
    node.start();
    try {
      while (ctx.currentTime - first < 0.032) {
        if (ctx.state !== 'running' || performance.now() >= deadline)
          throw new Error('音声出力の時計が進んでいません。出力先を確認してください。');
        await new Promise(ok => setTimeout(ok, 12));
      }
    } finally {
      node.onended = null;
      try { node.stop(); } catch { /* Already ended. */ }
      node.disconnect();
    }
  }

  async catalog() {
    if (!this.catalogRequest) {
      this.catalogRequest = readAsset(catalogURL, 'json').then(data => {
        if (!data.clips || typeof data.clips !== 'object') throw new Error('音声一覧を読み込めません。');
        this.metadata = data;
        return data.clips;
      }).catch(error => {
        this.catalogRequest = null;
        throw error;
      });
    }
    return this.catalogRequest;
  }

  async load(id, entry) {
    if (this.buffers.has(id)) return this.buffers.get(id);
    if (this.pending.has(id)) return this.pending.get(id);
    const task = (async () => {
      const ctx = this.context();
      const before = performance.now();
      const bytes = await readAsset(new URL(entry.file, catalogURL), 'arrayBuffer');
      const loaded = performance.now();
      // Callback overload is supported on older WebKit versions as well.
      const buffer = await new Promise((ok, fail) => ctx.decodeAudioData(bytes, ok, fail));
      this.loadMetrics[id] = { loadMs: loaded - before, decodeMs: performance.now() - loaded, durationSec: buffer.duration };
      this.buffers.set(id, buffer);
      return buffer;
    })();
    this.pending.set(id, task);
    try { return await task; } finally { this.pending.delete(id); }
  }

  async prepare(config, flags) {
    const entries = await this.catalog();
    const ids = new Set();
    if (flags.start) ids.add('start');
    if (flags.end) ids.add('end');
    if (hasCooldown(config) && flags.end && entries.afterEnd) ids.add('afterEnd');
    if (flags.intro) {
      for (const id of this.introIds(config)) ids.add(id);
    }
    if (flags.ten && entries.ten) ids.add('ten');
    if (flags.minutes || flags.short) {
      const length = config.mode === 'interval' ? config.workSec : config.durationSec;
      for (const event of selectedProgressCues(entries, length, flags, config.mode)) ids.add(event.id);
    }
    // Missing optional recordings are omitted. A requested buzzer must be available.
    for (const id of ids) {
      if (!entries[id]?.file) throw new Error('音声素材（' + id + '）がありません。');
    }
    await Promise.all(Array.from(ids, id => this.load(id, entries[id])));
  }

  introIds(config) {
    const entries = this.metadata?.clips || {};
    const specific = config.mode === 'timer' && 'startIntro' + config.durationSec;
    const intro = specific && entries[specific] ? specific : 'startIntro';
    return [intro, 'ready'].filter(id => entries[id]);
  }

  durationMs(id) { return (this.buffers.get(id)?.duration || 0) * 1000; }

  setVolume(volume) {
    this.volume = bounded(Number(volume) || 0, 0, 1);
    if (this.gain) this.gain.gain.value = this.volume;
  }

  clockPair() {
    const ctx = this.context();
    const now = performance.now();
    const timestamp = ctx.getOutputTimestamp?.();
    if (timestamp?.performanceTime > 0 && timestamp.contextTime > 0 &&
        Math.abs(now - timestamp.performanceTime) < 500) {
      return { perfMs: timestamp.performanceTime, audioSec: timestamp.contextTime, method: 'getOutputTimestamp' };
    }
    const latency = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
    return { perfMs: now + latency * 1000, audioSec: ctx.currentTime, method: 'currentTime+latency' };
  }

  toAudio(perfMs, pair) { return pair.audioSec + (perfMs - pair.perfMs) / 1000; }

  // Allow for render-ahead/output latency, especially with Bluetooth outputs.
  safeLeadMs(pair) {
    const currentRenderedPerf = pair.perfMs + (this.ctx.currentTime - pair.audioSec) * 1000;
    return Math.max(80, currentRenderedPerf - performance.now() + 80);
  }

  book(id, targetAudioSec, offsetMs = 0, maxMs = Infinity, targetPerfMs = null) {
    const buffer = this.buffers.get(id);
    if (!buffer) return null;
    const ctx = this.context();
    const actualSec = Math.max(ctx.currentTime, targetAudioSec);
    const lateMs = (actualSec - targetAudioSec) * 1000;
    const offset = (offsetMs + lateMs) / 1000;
    const duration = Math.min(buffer.duration - offset, (maxMs - lateMs) / 1000);
    if (duration <= 0) return null;
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.gain);
    node.onended = () => {
      this.nodes.delete(node);
      node.disconnect();
    };
    try {
      node.start(actualSec, offset, duration);
    } catch (error) {
      node.disconnect();
      throw error;
    }
    this.nodes.set(node, { id, startSec: actualSec, offsetMs, maxMs, targetPerfMs });
    return actualSec;
  }

  retire(node) {
    this.nodes.delete(node);
    node.onended = null;
    try { node.stop(); } catch { /* Already ended. */ }
    node.disconnect();
  }

  retime(pair, now) {
    const moved = [], missed = [], failed = [];
    const safePerf = now + this.safeLeadMs(pair);
    // Snapshot the entries so replacement nodes cannot be processed twice.
    for (const [node, cue] of [...this.nodes]) {
      if (cue.targetPerfMs === null || cue.startSec <= this.ctx.currentTime + 0.08) continue;
      if (cue.targetPerfMs <= now) {
        this.retire(node);
        missed.push({ id: cue.id, targetPerfMs: cue.targetPerfMs, previousAudioSec: cue.startSec });
        continue;
      }
      const target = this.toAudio(cue.targetPerfMs, pair);
      if (cue.targetPerfMs <= safePerf || target <= this.ctx.currentTime + 0.08) continue;
      try {
        const replacement = this.book(cue.id, target, cue.offsetMs, cue.maxMs, cue.targetPerfMs);
        if (replacement === null) throw new Error('音声の予約に必要な区間がありません。');
        this.retire(node);
        moved.push({ id: cue.id, targetPerfMs: cue.targetPerfMs, previousAudioSec: cue.startSec,
          scheduledAudioSec: replacement, offsetMs: cue.offsetMs });
      } catch (error) {
        // Keep the old reservation and continue correcting independent cues.
        failed.push({ id: cue.id, targetPerfMs: cue.targetPerfMs, previousAudioSec: cue.startSec, error: String(error) });
      }
    }
    return { moved, missed, failed };
  }

  cancel() {
    for (const node of this.nodes.keys()) this.retire(node);
  }

  dispose() {
    this.cancel();
    if (this.ctx) {
      this.ctx.onstatechange = null;
      this.ctx.close().catch(() => {});
    }
  }
}
