import { Engine } from './engine.js';
import { preferences, favorites, savePreferences, saveFavorites, validConfig, meetRecords, saveMeetRecords } from './storage.js';
import { lessonPlans, validLesson, intervalActivity } from './activities.js';
import { ropePresets, recordLimit, recordFromSnapshot, recordTime, recordCsv } from './meet.js';

const byId = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const prefs = preferences();
let entries = favorites();
let config = prefs.config;
let customOpen = false;
let recordMode = false;
let records = meetRecords();
let recordSaved = false;
let recordFeedback = '';
let previewRequest = 0;
const cuePresets = {"endOnly":{"intro":false,"start":false,"minutes":false,"short":false,"ten":false,"end":true},"startEnd":{"intro":false,"start":true,"minutes":false,"short":false,"ten":false,"end":true},"lastTen":{"intro":false,"start":true,"minutes":false,"short":false,"ten":true,"end":true}};
let lesson = null; // Temporary lesson state; never replace the user's normal timer duration.
const lessonDraftKey = 'pe-timer.lesson-draft.v1';
let latest;
let lastView = '';
let lastLapList;
let storageNotice = '';
const engine = new Engine(render);
const modes = { timer: '通常タイマー', interval: 'インターバル', stopwatch: 'ストップウォッチ' };
const phaseText = { prep: '準備中', work: '運動中', rest: '休憩中', change: '交代中' };
const wakeText = { idle: '', active: 'スリープ防止中', released: 'スリープ防止が解除されています', unsupported: 'この端末はスリープ防止に対応していません', denied: 'スリープ防止を利用できません' };
const audioText = { idle: '準備前', loading: '読み込み中', ready: '音声準備完了', silent: '無音', error: '要確認' };
const intervalTemplates = {
  circuit: { workSec:30, restSec:15, sets:3, prepSec:0, restKind:'rest' },
  stations: { workSec:45, restSec:15, sets:4, prepSec:0, restKind:'change' },
  practice: { workSec:60, restSec:30, sets:3, prepSec:0, restKind:'rest' },
};
const intervalFields = { 'work-sec': 'workSec', 'rest-sec': 'restSec', 'set-count': 'sets', 'prep-sec': 'prepSec' };
const clockMinutes = byId('clock-min'), clockSeconds = byId('clock-sec');
const clock = byId('clock'), fill = byId('progress-fill'), stage = byId('stage');
const main = document.querySelector('main');
const setText = (element, value) => { if (element.textContent !== value) element.textContent = value; };
const show = (id, visible) => { byId(id).hidden = !visible; };
const pressed = (element, isPressed) => element.setAttribute('aria-pressed', String(isPressed));
const time = seconds => Math.floor(seconds / 60).toString().padStart(2, '0') + ':' + (seconds % 60).toString().padStart(2, '0');
const timeName = seconds => [Math.floor(seconds / 60) ? Math.floor(seconds / 60) + '分' : '', seconds % 60 ? (seconds % 60) + '秒' : ''].join('') || '0秒';

function runtimeConfig() {
  return { ...config, walkAfterRun:config.walkAfterRun && !lesson && !config.ropePreset };
}

function persist() {
  prefs.config = lesson ? { ...config, durationSec:lesson.previousDuration, ropePreset:lesson.previousRope } : config;
  if (!savePreferences(prefs)) storageNotice = 'この端末では設定を保存できません。現在の画面ではそのまま使えます。';
}

function applyTheme() {
  document.documentElement.dataset.theme = prefs.theme;
  document.querySelector('meta[name="theme-color"]').content = prefs.theme === 'light' ? '#f5f6f1' : '#101210';
}

function syncForm() {
  applyTheme();
  all('[data-mode]').forEach(b => pressed(b, b.dataset.mode === config.mode));
  all('[data-duration]').forEach(b => pressed(b, !config.ropePreset && !prefs.custom && Number(b.dataset.duration) === config.durationSec));
  all('[data-rope]').forEach(b => pressed(b,b.dataset.rope === config.ropePreset));
  pressed(byId('custom-time'), prefs.custom || customOpen);
  byId('custom-time').setAttribute('aria-expanded', String(customOpen));
  show('custom-form', customOpen);
  byId('custom-min').value = Math.floor(config.durationSec / 60);
  byId('custom-sec').value = config.durationSec % 60;
  byId('custom-sec').setCustomValidity('');
  for (const [id, key] of Object.entries(intervalFields)) byId(id).value = config[key];
  all('[data-choice]').forEach(button => pressed(button, button.dataset.value === (button.dataset.choice === 'theme' ? prefs.theme : config[button.dataset.choice])));
  all('[data-template]').forEach(button => pressed(button, Object.entries(intervalTemplates[button.dataset.template]).every(([key,value]) => config[key] === value)));
  const planned = config.prepSec + config.workSec * config.sets + config.restSec * (config.sets - 1);
  setText(byId('interval-total'), '予定時間 ' + timeName(planned) + '（開始前の準備を含む・最終セット後の休憩なし）');
  setText(byId('start-label'), config.mode === 'timer' ? timeName(config.durationSec) + 'の計時を始める' : config.mode === 'interval' ? config.sets + 'セットの計時を始める' : '経過時間を計り始める');
  all('[data-cue]').forEach(input => { input.checked = config.cues[input.dataset.cue]; });
  all('[data-cue-preset]').forEach(button => pressed(button,Object.entries(cuePresets[button.dataset.cuePreset]).every(([key,value])=>config.cues[key]===value)));
  byId('walk-after-run').checked = config.walkAfterRun;
  show('walk-after-field',config.mode === 'timer' && config.sound === 'full' && !lesson && !config.ropePreset && [180,240,300].includes(config.durationSec));
  byId('volume').value = Math.round(config.volume * 100);
  setText(byId('volume-value'), byId('volume').value + '%');
  byId('show-progress').checked = prefs.progress;
  show('custom-cues', config.sound === 'custom');
  show('timer-setup', config.mode === 'timer' && !lesson);
  show('quick-timer', config.mode === 'timer' && !lesson);
  show('lesson-tools', config.mode === 'timer' && !lesson);
  show('rope-tools', config.mode === 'timer' && !lesson);
  if (config.ropePreset && !lesson) setText(byId('start-label'), ropePresets[config.ropePreset].name + ' ' + timeName(config.durationSec) + 'を始める');
  byId('activity-names').value = config.activityNames.join('\n');
  if (lesson) setText(byId('start-label'), lesson.steps[lesson.index].name + 'を始める（' + timeName(config.durationSec) + '）');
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
  if (config.mode !== 'stopwatch') recordMode = false;
  syncForm();
  persist();
  lastView = '';
  engine.prepare(runtimeConfig());
}

function activateLesson(title, steps) {
  if (latest?.locked || lesson || config.mode !== 'timer') return;
  const validated = validLesson(steps);
  if (!validated) return;
  lesson = { title, steps:validated, index:0, previousDuration:config.durationSec, previousRope:config.ropePreset };
  customOpen = false;
  updateConfig({ durationSec:validated[0].seconds, ropePreset:'' });
  stage.scrollIntoView({block:'nearest'});
  if (!byId('start').disabled) byId('start').focus();
}
function clearLesson() {
  if (!lesson) return;
  config = validConfig({ ...config, durationSec:lesson.previousDuration, ropePreset:lesson.previousRope });
  lesson = null;
  lastView = '';
}
function advanceLesson() {
  if (!lesson || latest?.state !== 'finished' || latest.locked || lesson.index + 1 >= lesson.steps.length) return;
  lesson.index++;
  config = validConfig({ ...config, durationSec:lesson.steps[lesson.index].seconds });
  syncForm();
  lastView = '';
  // Use the teacher's click to unlock audio and start the next stage.
  engine.start(runtimeConfig());
}
function renderActivity(s) {
  const namedInterval = config.mode === 'interval' && config.activityNames.some(Boolean);
  const rope = !lesson && config.mode === 'timer' && ropePresets[config.ropePreset];
  show('activity-readout', Boolean(lesson) || namedInterval || Boolean(rope));
  if (lesson) {
    const {steps,index,title} = lesson;
    const current = steps[index];
    const next = steps[index+1];
    setText(byId('activity-index'), title + ' · ' + (index+1) + ' / ' + steps.length);
    setText(byId('activity-current'), current.name);
    setText(byId('activity-next'), next ? '次の活動：' + next.name + '（' + timeName(next.seconds) + '）' : '最後の活動');
  } else if (namedInterval) {
    const info = intervalActivity(config.activityNames,s.set,s.sets,s.phase);
    setText(byId('activity-index'), 'サーキット · ' + s.set + ' / ' + s.sets);
    setText(byId('activity-current'), info.current);
    setText(byId('activity-next'), info.next ? '次の活動：' + info.next : '最後の活動');
  } else if (rope) {
    setText(byId('activity-index'),'なわとび');
    setText(byId('activity-current'),rope.name+' '+timeName(rope.seconds));
    setText(byId('activity-next'),'');
  }
}
function renderMeetControls(s) {
  const watch = config.mode === 'stopwatch';
  const canSave = watch && recordMode && s.mode === 'stopwatch' && s.state === 'finished' && !s.locked;
  show('record-save',canSave);
  show('record-feedback',canSave && Boolean(recordFeedback));
  setText(byId('record-feedback'),recordFeedback);
  const saveButton = byId('record-save');
  saveButton.disabled = recordSaved || records.length >= recordLimit;
  setText(saveButton, recordSaved ? '記録を保存済み' : records.length >= recordLimit ? '保存上限に達しました' : 'この記録を保存');
  const toggle = byId('record-toggle');
  pressed(toggle,recordMode);
  toggle.disabled = s.locked;
  setText(toggle,recordMode ? '記録会モード：オン（押すとオフ）' : '記録会モードをオンにする');
  byId('record-export').disabled = !records.length || s.locked;
  byId('record-clear').disabled = !records.length || s.locked;
}
function drawMeetRecords() {
  const list = byId('record-list');
  const fragment = document.createDocumentFragment();
  records.forEach((record,i) => {
    const row = document.createElement('li');
    const number = document.createElement('span'), elapsed = document.createElement('strong'), note = document.createElement('small');
    number.textContent = '記録 ' + (i+1);
    elapsed.textContent = recordTime(record.elapsedMs);
    note.textContent = record.paused ? '一時停止あり' : '';
    row.append(number,elapsed,note); fragment.append(row);
  });
  list.replaceChildren(fragment);
  show('record-empty', !records.length);
  setText(byId('record-count'), '保存済み ' + records.length + '件');
  if (latest) renderMeetControls(latest);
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
  const showFraction = watch && ['paused','finished','interrupted'].includes(s.state);
  show('clock-fraction',showFraction);
  if (showFraction) {
    const hundredths = Math.floor(Math.max(0,s.elapsedMs || 0)/10)%100;
    const digits = String(hundredths).padStart(2,'0');
    setText(byId('clock-fraction'),'.'+digits);
    const label = minutes+'分'+seconds%60+'秒'+digits+'（100分の1秒）';
    if (clock.getAttribute('aria-label') !== label) clock.setAttribute('aria-label',label);
  } else {
    const label = minutes+'分'+seconds%60+'秒';
    if (clock.getAttribute('aria-label') !== label) clock.setAttribute('aria-label',label);
  }
  clock.dataset.fraction = String(showFraction);
  const up = watch || (config.direction === 'up' && !(interval && s.phase === 'prep'));
  const progress = up ? s.progress : 1 - s.progress;
  if (prefs.progress && !watch) fill.style.transform = 'scaleX(' + progress.toFixed(4) + ')';
  if (interval) {
    setText(byId('interval-readout'), s.set + ' / ' + s.sets + ' セット　 ·　全体の残り ' + time(Math.ceil(s.totalRemainingMs / 1000)));
  }
  if (watch) updateLaps(s.laps);
  renderActivity(s);
  renderMeetControls(s);
  const view = [lesson?.index,lesson?.title,s.state,s.mode,s.phase,s.locked,s.error,s.audioStatus,s.wakeStatus,s.pausedBefore,s.warnings.join(' '),config.sound,config.direction,prefs.progress,storageNotice].join('|');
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
  stage.dataset.phase = interval ? (s.phase || '') : '';
  show('lap-export', watch && !s.locked && s.laps.length > 0);
  main.classList.toggle('in-session', session);
  document.body.dataset.timerActive = String(s.locked);
  const lessonComplete = lesson && s.state === 'finished' && lesson.index === lesson.steps.length - 1;
  setText(byId('state-label'), lessonComplete ? '全活動終了' : stateText[s.state] || '待機中');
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
  show('reset', paused);
  byId('reset').disabled = !s.locked;
  show('lap', watch && active);
  const nextLesson = Boolean(lesson && s.state === 'finished' && lesson.index + 1 < lesson.steps.length);
  show('lesson-next', nextLesson);
  if (nextLesson) setText(byId('lesson-next-label'), lesson.steps[lesson.index+1].name + 'を始める（' + timeName(lesson.steps[lesson.index+1].seconds) + '）');
  show('repeat', complete && !nextLesson);
  show('change-time', complete && !watch && !lesson);
  show('go-home', complete);
  show('lesson-exit', Boolean(lesson) && !session);
  byId('favorite-open').disabled = s.locked || Boolean(lesson);
  all('[data-choice="direction"]').forEach(button => { button.disabled = s.locked || watch; });
  byId('sound-test').disabled = s.locked || s.state === 'loading' || config.sound === 'silent';
  all('[data-preview-cue]').forEach(button => { button.disabled = s.locked || s.state === 'loading' || config.sound === 'silent'; });
  const lockSelectors = '[data-mode],[data-duration],[data-template],[data-rope],#custom-time,#custom-form button,#custom-form input,#interval-setup input,[data-choice="restKind"],[data-choice="sound"],[data-cue],[data-cue-preset],#walk-after-run,[data-lesson],#lesson-form input,#lesson-form button,#activity-names';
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
  clearLesson();
  customOpen = false;
  updateConfig({ mode: button.dataset.mode });
}));
all('[data-duration]').forEach(button => button.addEventListener('click', () => {
  if (latest?.locked) return;
  customOpen = false;
  prefs.custom = false;
  updateConfig({ durationSec: Number(button.dataset.duration), ropePreset:'' });
}));
all('[data-rope]').forEach(button => button.addEventListener('click', () => {
  if (latest?.locked || lesson || config.mode !== 'timer') return;
  const preset = ropePresets[button.dataset.rope];
  if (!preset) return;
  customOpen = false; prefs.custom = false;
  updateConfig({ durationSec:preset.seconds, ropePreset:button.dataset.rope });
  stage.scrollIntoView({block:'nearest'});
}));
all('[data-lesson]').forEach(button => button.addEventListener('click', () => {
  const plan = lessonPlans[button.dataset.lesson];
  if (plan) activateLesson(plan.title,plan.steps);
}));
byId('lesson-next').addEventListener('click', advanceLesson);
byId('lesson-exit').addEventListener('click', () => {
  if (latest?.locked) return;
  clearLesson();
  updateConfig({ mode:'timer' });
});
try {
  const draft = validLesson(JSON.parse(localStorage.getItem(lessonDraftKey)));
  if (draft) draft.forEach((step,index) => {
    document.querySelector('[data-lesson-name="'+index+'"]').value = step.name;
    document.querySelector('[data-lesson-min="'+index+'"]').value = step.seconds/60;
  });
} catch { /* Optional lesson draft must not block the timer. */ }
byId('lesson-form').addEventListener('submit', event => {
  event.preventDefault();
  if (latest?.locked || lesson || config.mode !== 'timer') return;
  const steps = all('[data-lesson-name]').map((input,index) => ({
    name:input.value.trim(), minutes:document.querySelector('[data-lesson-min="'+index+'"]').value
  })).filter(step => step.name || step.minutes !== '').map(step => ({name:step.name,seconds:step.minutes === '' ? 0 : Number(step.minutes)*60}));
  const validated = validLesson(steps);
  if (!validated) {
    setText(byId('lesson-note'),'2〜6活動の名前と1〜120分の時間を入力してください。');
    return;
  }
  try { localStorage.setItem(lessonDraftKey, JSON.stringify(validated)); }
  catch { storageNotice = '自分の授業の流れを保存できません。今回はそのまま使えます。'; }
  setText(byId('lesson-note'),'');
  activateLesson('自分の授業',validated);
});
byId('activity-names').addEventListener('change', event => {
  if (!latest?.locked) updateConfig({ activityNames:event.target.value.split(/\r?\n/) });
});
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
  updateConfig({ durationSec, ropePreset:'' });
  byId('custom-time').focus();
});
for (const [id, key] of Object.entries(intervalFields)) {
  byId(id).addEventListener('change', event => {
    const input = event.target;
    if (!input.checkValidity()) { input.reportValidity(); return; }
    updateConfig({ [key]: Number(input.value) });
  });
}
all('[data-choice]').forEach(button => button.addEventListener('click', () => {
  const {choice, value} = button.dataset;
  if (choice === 'theme') {
    prefs.theme = value;
    applyTheme();
    all('[data-choice="theme"]').forEach(b => pressed(b, b.dataset.value === value));
    persist();
  } else if (!latest?.locked && config[choice] !== value) {
    updateConfig({ [choice]: value });
  }
}));
all('[data-template]').forEach(button => button.addEventListener('click', () => {
  updateConfig(intervalTemplates[button.dataset.template]);
}));
all('[data-cue-preset]').forEach(button => button.addEventListener('click', () => {
  if (!latest?.locked && config.sound === 'custom') updateConfig({ cues:{...cuePresets[button.dataset.cuePreset]} });
}));
byId('walk-after-run').addEventListener('change',event => updateConfig({walkAfterRun:event.target.checked}));
all('[data-preview-cue]').forEach(button => button.addEventListener('click', async () => {
  if (latest?.locked || config.sound === 'silent' || button.disabled) return;
  const request = ++previewRequest;
  setText(byId('preview-note'),'音声を準備中…');
  const ok = await engine.testSound(config.volume,button.dataset.previewCue);
  if (request !== previewRequest || latest?.locked) return;
  setText(byId('preview-note'),ok ? '試聴：'+button.textContent : '試聴できませんでした。音声出力を確認してください。');
}));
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
byId('audio-retry').addEventListener('click', () => engine.prepare(runtimeConfig()));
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
    config = validConfig({ ...config, durationSec:duration, ropePreset:'' });
    persist();
    syncForm();
  }
  recordSaved = false;
  recordFeedback = '';
  previewRequest++;
  setText(byId('preview-note'),'');
  engine.start(runtimeConfig());
}
byId('start').addEventListener('click', start);
byId('repeat').addEventListener('click', start);
byId('pause').addEventListener('click', () => engine.pause());
byId('resume').addEventListener('click', () => engine.resume());
byId('stop').addEventListener('click', () => engine.stop());
byId('lap').addEventListener('click', () => engine.lap());
byId('reset').addEventListener('click', () => {
  if (latest?.state !== 'paused' || !window.confirm('現在の計測記録をリセットしますか？')) return;
  engine.reset(); engine.prepare(runtimeConfig());
});
byId('record-toggle').addEventListener('click', () => {
  if (latest?.locked || config.mode !== 'stopwatch') return;
  recordMode = !recordMode;
  setText(byId('record-note'),recordMode ? '計測を終了したら保存ボタンを押してください。' : '通常のストップウォッチに戻りました。');
  if (latest) renderMeetControls(latest);
});
byId('record-save').addEventListener('click', () => {
  if (!recordMode || recordSaved || records.length >= recordLimit || config.mode !== 'stopwatch') return;
  const id = globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const record = recordFromSnapshot(latest,id,new Date().toISOString());
  if (!record) return;
  const next = [...records,record];
  if (!saveMeetRecords(next)) {
    recordFeedback = 'この端末では記録を保存できません。もう一度お試しください。';
    setText(byId('record-note'),recordFeedback);
    if (latest) renderMeetControls(latest);
    return;
  }
  records = next; recordSaved = true;
  recordFeedback = '記録 ' + records.length + ' を保存しました。';
  setText(byId('record-note'),recordFeedback);
  drawMeetRecords();
});
byId('record-export').addEventListener('click', () => {
  if (latest?.locked || !records.length) return;
  const url = URL.createObjectURL(new Blob([recordCsv(records)],{type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href=url; link.download='pe-timer-meet.csv'; document.body.append(link); link.click(); link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
});
byId('record-clear').addEventListener('click', () => {
  if (latest?.locked || !records.length || !window.confirm('保存した記録をすべて削除しますか？必要なら先にCSV保存してください。')) return;
  if (!saveMeetRecords([])) {
    setText(byId('record-note'),'記録を削除できませんでした。'); return;
  }
  records=[]; // Keep the current result's saved flag to prevent accidental duplicate saves.
  recordFeedback = '保存した記録を削除しました。';
  setText(byId('record-note'),'保存した記録を削除しました。');
  drawMeetRecords();
});
byId('lap-export').addEventListener('click', () => {
  if (latest?.locked || !latest?.laps?.length) return;
  const rows = ['ラップ,区間（秒）,経過（秒）', ...latest.laps.map(lap => [lap.number,(lap.splitMs/1000).toFixed(2),(lap.elapsedMs/1000).toFixed(2)].join(','))];
  const url = URL.createObjectURL(new Blob(['\uFEFF'+rows.join('\r\n')+'\r\n'], {type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url; link.download = 'pe-timer-laps.csv'; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function syncFullscreen() {
  const full = fullscreenElement() === stage || stage.classList.contains('full-view');
  const button = byId('fullscreen');
  button.querySelector('use').setAttribute('href', full ? '#i-collapse' : '#i-expand');
  setText(button.querySelector('span'), full ? '全画面解除' : '大きく表示');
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
  engine.prepare(runtimeConfig());
  const target = config.mode === 'interval' ? byId('work-sec') : byId('custom-time');
  target.focus();
  byId('time-card').scrollIntoView({ block:'nearest' });
});
byId('go-home').addEventListener('click', async () => {
  await exitFull();
  clearLesson();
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
      if (!window.confirm('このお気に入りを削除しますか？')) return;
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

drawMeetRecords();
syncForm();
engine.prepare(runtimeConfig());
