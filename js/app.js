import { Engine } from './engine.js';
import { preferences, favorites, savePreferences, saveFavorites, validConfig } from './storage.js';

const byId = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const prefs = preferences();
let entries = favorites();
let config = prefs.config;
let customOpen = false;
let latest;
let lastView = '';
let lastLapList;
let storageNotice = '';
const engine = new Engine(render);
const modes = { timer: '通常タイマー', interval: 'インターバル', stopwatch: 'ストップウォッチ' };
const phaseText = { prep: '準備中', work: '運動中', rest: '休憩中', change: '交代中' };
const wakeText = { idle: '', active: 'スリープ防止中', released: 'スリープ防止が解除されています', unsupported: 'この端末はスリープ防止に対応していません', denied: 'スリープ防止を利用できません' };
const audioText = { idle: '準備前', loading: '読み込み中', ready: '音声準備完了', silent: '無音', error: '要確認' };
const intervalFields = { 'work-sec': 'workSec', 'rest-sec': 'restSec', 'set-count': 'sets', 'prep-sec': 'prepSec' };
const clockMinutes = byId('clock-min'), clockSeconds = byId('clock-sec');
const clock = byId('clock'), fill = byId('progress-fill'), stage = byId('stage');
const main = document.querySelector('main');
const setText = (element, value) => { if (element.textContent !== value) element.textContent = value; };
const show = (id, visible) => { byId(id).hidden = !visible; };
const pressed = (element, isPressed) => element.setAttribute('aria-pressed', String(isPressed));
const time = seconds => Math.floor(seconds / 60).toString().padStart(2, '0') + ':' + (seconds % 60).toString().padStart(2, '0');
const timeName = seconds => [Math.floor(seconds / 60) ? Math.floor(seconds / 60) + '分' : '', seconds % 60 ? (seconds % 60) + '秒' : ''].join('') || '0秒';

function persist() {
  prefs.config = config;
  if (!savePreferences(prefs)) storageNotice = 'この端末では設定を保存できません。現在の画面ではそのまま使えます。';
}

function applyTheme() {
  document.documentElement.dataset.theme = prefs.theme;
  document.querySelector('meta[name="theme-color"]').content = prefs.theme === 'light' ? '#f5f6f1' : '#101210';
}

function syncForm() {
  applyTheme();
  all('[data-mode]').forEach(b => pressed(b, b.dataset.mode === config.mode));
  all('[data-duration]').forEach(b => pressed(b, !prefs.custom && Number(b.dataset.duration) === config.durationSec));
  pressed(byId('custom-time'), prefs.custom || customOpen);
  byId('custom-time').setAttribute('aria-expanded', String(customOpen));
  show('custom-form', customOpen);
  byId('custom-min').value = Math.floor(config.durationSec / 60);
  byId('custom-sec').value = config.durationSec % 60;
  byId('custom-sec').setCustomValidity('');
  for (const [id, key] of Object.entries(intervalFields)) byId(id).value = config[key];
  byId('rest-kind').value = config.restKind;
  byId('sound-select').value = config.sound;
  all('[data-cue]').forEach(input => { input.checked = config.cues[input.dataset.cue]; });
  byId('volume').value = Math.round(config.volume * 100);
  setText(byId('volume-value'), byId('volume').value + '%');
  byId('direction').value = config.direction;
  byId('theme').value = prefs.theme;
  byId('show-progress').checked = prefs.progress;
  show('custom-cues', config.sound === 'custom');
  show('timer-setup', config.mode === 'timer');
  show('interval-setup', config.mode === 'interval');
  show('lap-panel', config.mode === 'stopwatch');
  document.querySelector('.sound-card').hidden = config.mode === 'stopwatch';
  byId('setup-grid').classList.toggle('watch-setup', config.mode === 'stopwatch');
  byId('time-card').classList.toggle('laps-active', config.mode === 'stopwatch');
  setText(byId('setup-title'), config.mode === 'interval' ? 'インターバル設定' : config.mode === 'stopwatch' ? 'ラップ記録' : '時間設定');
}

function updateConfig(patch) {
  if (latest?.locked) return;
  config = validConfig({ ...config, ...patch });
  syncForm();
  persist();
  lastView = '';
  engine.prepare(config);
}

function updateLaps(laps) {
  if (laps === lastLapList) return;
  lastLapList = laps;
  show('lap-empty', !laps.length);
  const fragment = document.createDocumentFragment();
  const lapTime = ms => time(Math.floor(ms / 1000)) + '.' + Math.floor(ms % 1000 / 10).toString().padStart(2, '0');
  for (const lap of [...laps].reverse()) {
    const row = document.createElement('li');
    const name = document.createElement('span'), split = document.createElement('small'), total = document.createElement('strong');
    name.textContent = 'ラップ ' + lap.number;
    split.textContent = '区間 ' + lapTime(lap.splitMs);
    total.textContent = '経過 ' + lapTime(lap.elapsedMs);
    row.append(name, split, total);
    fragment.append(row);
  }
  byId('lap-list').replaceChildren(fragment);
}

function render(snapshot) {
  latest = snapshot;
  const s = snapshot;
  const seconds = Math.max(0, s.displaySec || 0);
  const minutes = Math.floor(seconds / 60);
  const minuteText = String(minutes).padStart(2, '0');
  const secondText = String(seconds % 60).padStart(2, '0');
  if (minuteText !== clockMinutes.textContent || secondText !== clockSeconds.textContent || !clock.hasAttribute('data-long')) {
    setText(clockMinutes, minuteText);
    setText(clockSeconds, secondText);
    clock.setAttribute('aria-label', minutes + '分' + seconds % 60 + '秒');
    clock.dataset.long = String(minuteText.length > 2);
  }
  const watch = config.mode === 'stopwatch', interval = config.mode === 'interval';
  const up = watch || (config.direction === 'up' && !(interval && s.phase === 'prep'));
  const progress = up ? s.progress : 1 - s.progress;
  if (prefs.progress && !watch) fill.style.transform = 'scaleX(' + progress.toFixed(4) + ')';
  if (interval) {
    setText(byId('interval-readout'), s.set + ' / ' + s.sets + ' セット　 ·　全体の残り ' + time(Math.ceil(s.totalRemainingMs / 1000)));
  }
  if (watch) updateLaps(s.laps);
  const view = [s.state,s.mode,s.phase,s.locked,s.error,s.audioStatus,s.wakeStatus,s.pausedBefore,s.warnings.join(' '),config.sound,config.direction,prefs.progress,storageNotice].join('|');
  if (lastView === view) return;
  lastView = view;
  const active = ['running', 'intro'].includes(s.state);
  const paused = s.state === 'paused';
  const complete = ['finished', 'interrupted'].includes(s.state);
  const loadingStart = s.locked && s.state === 'loading';
  const session = s.locked || complete;
  const fullIntro = s.phase === 'prep' && !interval && (config.sound === 'full' || (config.sound === 'custom' && config.cues.intro));
  const stateText = { idle:'待機中', loading:'準備中', ready:'待機中', intro:fullIntro ? '開始アナウンス中' : '準備中',
    running:interval ? phaseText[s.phase] : '計時中', paused:'一時停止中', finished:'終了', interrupted:'中断', error:'要確認' };
  stage.dataset.state = s.state;
  main.classList.toggle('in-session', session);
  document.body.dataset.timerActive = String(s.locked);
  setText(byId('state-label'), stateText[s.state] || '待機中');
  setText(byId('audio-state'), audioText[s.audioStatus] || '');
  byId('audio-state').dataset.status = s.audioStatus;
  const caption = byId('clock-caption');
  caption.querySelector('use').setAttribute('href', watch ? '#i-watch' : up ? '#i-up' : '#i-down');
  setText(caption.querySelector('span'), watch ? '経過時間' : interval && s.phase === 'prep' ? '開始まで' : up ? 'カウントアップ' : 'カウントダウン');
  show('interval-readout', interval);
  show('progress-wrap', prefs.progress && !watch);
  show('start', !session || loadingStart);
  byId('start').disabled = s.state === 'loading' || s.state === 'error';
  show('pause', active);
  show('resume', paused);
  show('stop', s.locked);
  show('reset', !complete && !loadingStart && (!watch || !active));
  byId('reset').disabled = !s.locked;
  show('lap', watch && active);
  show('repeat', complete);
  show('change-time', complete && !watch);
  show('go-home', complete);
  byId('favorite-open').disabled = s.locked;
  byId('direction').disabled = s.locked || watch;
  byId('sound-test').disabled = s.locked || s.state === 'loading' || config.sound === 'silent';
  const lockSelectors = '[data-mode],[data-duration],#custom-time,#custom-form button,#custom-form input,#interval-setup input,#rest-kind,#sound-select,[data-cue]';
  all(lockSelectors).forEach(input => { input.disabled = s.locked; });
  const notes = [...s.warnings];
  if (s.pausedBefore && complete) notes.push('一時停止を含む計測です。');
  setText(byId('session-note'), notes.join(' '));
  show('session-note', notes.length > 0);
  setText(byId('wake-state'), wakeText[s.wakeStatus] || '');
  show('wake-state', s.locked && Boolean(wakeText[s.wakeStatus]));
  const notice = s.error || storageNotice;
  setText(byId('message-text'), notice);
  show('message', Boolean(notice));
  show('silent-recover', Boolean(s.error));
  show('audio-retry', Boolean(s.error));
  if (s.error && (fullscreenElement() || stage.classList.contains('full-view'))) exitFull();
}

all('[data-mode]').forEach(button => button.addEventListener('click', () => {
  if (config.mode === button.dataset.mode) return;
  customOpen = false;
  updateConfig({ mode: button.dataset.mode });
}));
all('[data-duration]').forEach(button => button.addEventListener('click', () => {
  customOpen = false;
  prefs.custom = false;
  updateConfig({ durationSec: Number(button.dataset.duration) });
}));
byId('custom-time').addEventListener('click', () => {
  customOpen = !customOpen;
  syncForm();
  if (customOpen) byId('custom-min').focus();
});
byId('custom-form').addEventListener('input', () => byId('custom-sec').setCustomValidity(''));
byId('custom-form').addEventListener('submit', event => {
  event.preventDefault();
  const durationSec = Number(byId('custom-min').value) * 60 + Number(byId('custom-sec').value);
  if (!durationSec) {
    byId('custom-sec').setCustomValidity('1秒以上を指定してください。');
    byId('custom-sec').reportValidity();
    return;
  }
  prefs.custom = true;
  customOpen = false;
  updateConfig({ durationSec });
  byId('custom-time').focus();
});
for (const [id, key] of Object.entries(intervalFields)) {
  byId(id).addEventListener('change', event => {
    const input = event.target;
    if (!input.checkValidity()) { input.reportValidity(); return; }
    updateConfig({ [key]: Number(input.value) });
  });
}
byId('rest-kind').addEventListener('change', event => updateConfig({ restKind: event.target.value }));
byId('sound-select').addEventListener('change', event => updateConfig({ sound: event.target.value }));
all('[data-cue]').forEach(input => input.addEventListener('change', () => {
  updateConfig({ cues: { ...config.cues, [input.dataset.cue]:input.checked } });
}));
byId('volume').addEventListener('input', event => {
  config.volume = Number(event.target.value) / 100;
  setText(byId('volume-value'), event.target.value + '%');
  engine.setVolume(config.volume);
  persist();
});
byId('silent-recover').addEventListener('click', () => updateConfig({ sound:'silent' }));
byId('audio-retry').addEventListener('click', () => engine.prepare(config));
byId('sound-test').addEventListener('click', () => engine.testSound(config.volume));

function start() {
  if (latest?.locked) return;
  if (config.mode === 'interval') {
    for (const id of Object.keys(intervalFields)) if (!byId(id).reportValidity()) return;
  }
  if (customOpen && config.mode === 'timer') {
    const form = byId('custom-form');
    if (!form.reportValidity()) return;
    const duration = byId('custom-min').valueAsNumber * 60 + byId('custom-sec').valueAsNumber;
    if (!duration) {
      byId('custom-sec').setCustomValidity('1秒以上を指定してください。');
      byId('custom-sec').reportValidity();
      return;
    }
    prefs.custom = true;
    customOpen = false;
    config = validConfig({ ...config, durationSec:duration });
    persist();
    syncForm();
  }
  engine.start(config);
}
byId('start').addEventListener('click', start);
byId('repeat').addEventListener('click', start);
byId('pause').addEventListener('click', () => engine.pause());
byId('resume').addEventListener('click', () => engine.resume());
byId('stop').addEventListener('click', () => engine.stop());
byId('lap').addEventListener('click', () => engine.lap());
byId('reset').addEventListener('click', () => { engine.reset(); engine.prepare(config); });

const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function syncFullscreen() {
  const full = fullscreenElement() === stage || stage.classList.contains('full-view');
  const button = byId('fullscreen');
  button.querySelector('use').setAttribute('href', full ? '#i-collapse' : '#i-expand');
  setText(button.querySelector('span'), full ? '全画面解除' : '全画面');
  pressed(button, full);
}
async function exitFull() {
  stage.classList.remove('full-view');
  if (fullscreenElement()) {
    try { await (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch { /* User may already have exited. */ }
  }
  syncFullscreen();
}
byId('fullscreen').addEventListener('click', async () => {
  if (fullscreenElement() || stage.classList.contains('full-view')) { await exitFull(); return; }
  try {
    const enter = stage.requestFullscreen || stage.webkitRequestFullscreen;
    if (!enter) stage.classList.add('full-view');
    else await enter.call(stage);
  } catch { stage.classList.add('full-view'); }
  syncFullscreen();
});
document.addEventListener('fullscreenchange', syncFullscreen);
document.addEventListener('webkitfullscreenchange', syncFullscreen);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && stage.classList.contains('full-view')) exitFull();
});
byId('change-time').addEventListener('click', async () => {
  await exitFull();
  engine.reset();
  engine.prepare(config);
  const target = config.mode === 'interval' ? byId('work-sec') : byId('custom-time');
  target.focus();
  byId('time-card').scrollIntoView({ block:'nearest' });
});
byId('go-home').addEventListener('click', async () => {
  await exitFull();
  engine.reset(); customOpen = false;
  updateConfig({ mode:'timer' });
  window.scrollTo(0, 0);
  document.querySelector('[data-mode="timer"]').focus();
});

function openDialog(id) {
  const dialog = byId(id);
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open','');
}
function closeDialog(dialog) {
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}
all('[data-close]').forEach(button => button.addEventListener('click', () => closeDialog(button.closest('dialog'))));
all('dialog').forEach(dialog => dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDialog(dialog);
}));
byId('settings-open').addEventListener('click', () => {
  openDialog('settings-dialog');
  if (byId('diagnostic-panel').open) showDiagnostics();
});
byId('direction').addEventListener('change', event => updateConfig({ direction:event.target.value }));
byId('theme').addEventListener('change', event => { prefs.theme = event.target.value; applyTheme(); persist(); });
byId('show-progress').addEventListener('change', event => { prefs.progress = event.target.checked; persist(); render(engine.snapshot()); });
function showDiagnostics() {
  setText(byId('diagnostic-log'), JSON.stringify(engine.diagnostics(), null, 2));
}
byId('diagnostic-panel').addEventListener('toggle', () => { if (byId('diagnostic-panel').open) showDiagnostics(); });
byId('diagnostic-save').addEventListener('click', () => {
  showDiagnostics();
  const data = new Blob([byId('diagnostic-log').textContent], { type:'application/json;charset=utf-8' });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pe-timer-' + new Date().toISOString().replace(/[:.]/g,'-') + '.json';
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

function description(c) {
  if (c.mode === 'timer') return modes.timer + ' · ' + timeName(c.durationSec);
  if (c.mode === 'interval') return modes.interval + ' · ' + timeName(c.workSec) + ' × ' + c.sets + 'セット';
  return modes.stopwatch;
}
function commitEntries(next) {
  if (!saveFavorites(next)) {
    setText(byId('favorite-note'), 'この端末ではお気に入りを保存できません。');
    return false;
  }
  entries = next;
  return true;
}
function favoriteButton(text, className, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  button.addEventListener('click', handler);
  return button;
}
function drawFavorites() {
  const list = byId('favorite-list');
  list.replaceChildren();
  show('favorite-empty', entries.length === 0);
  for (const entry of entries) {
    const row = document.createElement('li');
    row.className = 'fav-item';
    const load = favoriteButton(entry.name, 'fav-pick', () => {
      if (latest?.locked) return;
      prefs.custom = entry.custom;
      customOpen = false;
      updateConfig(entry.config);
      closeDialog(byId('favorite-dialog'));
    });
    const desc = document.createElement('small');
    desc.textContent = description(entry.config);
    load.append(desc);
    const rename = favoriteButton('名前を編集','small-btn', () => {
      const input = document.createElement('input');
      input.value = entry.name; input.maxLength = 60; input.required = true;
      input.setAttribute('aria-label','新しい名前');
      const submit = favoriteButton('保存','small-btn', () => {
        const name = input.value.trim();
        if (!name) { input.focus(); return; }
        if (commitEntries(entries.map(f => f.id === entry.id ? { ...f, name } : f))) drawFavorites();
      });
      const cancel = favoriteButton('戻る','small-btn',drawFavorites);
      input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) submit.click(); });
      row.replaceChildren(input,submit,cancel); input.focus(); input.select();
    });
    const remove = favoriteButton('削除','small-btn', () => {
      if (commitEntries(entries.filter(f => f.id !== entry.id))) {
        drawFavorites(); setText(byId('favorite-note'),'お気に入りを削除しました。');
      }
    });
    row.append(load,rename,remove);
    list.append(row);
  }
}
byId('favorite-open').addEventListener('click', () => {
  byId('favorite-name').value = '';
  byId('favorite-name').placeholder = config.mode === 'timer' ? '例：時間走' + timeName(config.durationSec) : '設定名';
  setText(byId('favorite-note'),'');
  drawFavorites(); openDialog('favorite-dialog');
});
byId('favorite-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = byId('favorite-name').value.trim();
  if (!name || latest?.locked) return;
  const id = globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);
  if (commitEntries([...entries, { id, name, config:validConfig(config), custom:prefs.custom }])) {
    byId('favorite-name').value = '';
    drawFavorites();
    setText(byId('favorite-note'),'現在の設定を保存しました。');
  }
});

syncForm();
engine.prepare(config);
