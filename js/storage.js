import { cleanNames } from './activities.js';
import { validRope, cleanRecords } from './meet.js';

const preferencesKey = 'pe-timer.preferences.v1';
const favoritesKey = 'pe-timer.favorites.v1';
const meetKey = 'pe-timer.meet.v1';

export const defaultConfig = {
  mode: 'timer', durationSec: 180, workSec: 30, restSec: 15, sets: 3, prepSec: 0,
  restKind: 'rest', direction: 'down', sound: 'full', volume: 0.8, activityNames: [], ropePreset: '',
  walkAfterRun: true,
  cues: { intro: true, start: true, minutes: true, short: false, ten: true, end: true },
};

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}

function inRange(value, fallback, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export function validConfig(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const cues = {};
  for (const cue of Object.keys(defaultConfig.cues)) cues[cue] = cue === 'short' ? value.cues?.short === true : value.cues?.[cue] !== false;
  return {
    mode: ['timer', 'interval', 'stopwatch'].includes(value.mode) ? value.mode : 'timer',
    durationSec: inRange(value.durationSec, 180, 1, 59999),
    workSec: inRange(value.workSec, 30, 1, 59999), restSec: inRange(value.restSec, 15, 0, 59999),
    sets: inRange(value.sets, 3, 1, 99), prepSec: inRange(value.prepSec, 0, 0, 59999),
    restKind: value.restKind === 'change' ? 'change' : 'rest',
    activityNames: cleanNames(value.activityNames),
    ropePreset: value.mode === 'timer' ? validRope(value.ropePreset, inRange(value.durationSec, 180, 1, 59999)) : '',
    direction: value.direction === 'up' ? 'up' : 'down',
    sound: ['full', 'simple', 'silent', 'custom'].includes(value.sound) ? value.sound : 'full',
    volume: Number.isFinite(value.volume) ? Math.min(1, Math.max(0, value.volume)) : defaultConfig.volume,
    walkAfterRun: value.walkAfterRun !== false,
    cues,
  };
}

export function preferences() {
  const saved = read(preferencesKey, {});
  return {
    config: validConfig(saved?.config), theme: saved?.theme === 'light' ? 'light' : 'dark',
    progress: saved?.progress !== false, custom: saved?.custom === true,
  };
}

export function favorites() {
  const saved = read(favoritesKey, []);
  if (!Array.isArray(saved)) return [];
  return saved.filter(f => f && typeof f.id === 'string' && typeof f.name === 'string' && f.name.trim())
    .map(f => ({ id: f.id, name: f.name.slice(0, 60), config: validConfig(f.config), custom: f.custom === true }));
}

export const savePreferences = settings => save(preferencesKey, settings);
export const saveFavorites = entries => save(favoritesKey, entries);

export const meetRecords = () => cleanRecords(read(meetKey, []));
export const saveMeetRecords = entries => save(meetKey, entries);
