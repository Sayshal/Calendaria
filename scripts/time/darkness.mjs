import { MODULE, SCENE_FLAGS, SETTINGS, SOCKET_TYPES } from '../constants.mjs';
import { CalendariaSocket, ECLIPSE_TYPES, getEclipseAtDate, getMoonPhasePosition, isLunarEclipse, isSolarEclipse } from '../utils/_module.mjs';
import { WeatherManager } from '../weather/_module.mjs';

/** @type {number|null} Last hour we calculated darkness for */
let lastHour = null;

/** @type {number|null} Last minute we calculated darkness for */
let lastMinute = null;

/** @type {Object<string, number>} Moonlight multipliers applied while a lunar eclipse is in progress. */
const LUNAR_ECLIPSE_DIMMING = { totalLunar: 0.05, partialLunar: 0.4, penumbralLunar: 0.8 };

/** @type {Object<string, number>} Minimum darkness levels imposed by a solar eclipse. */
const SOLAR_ECLIPSE_DARKNESS = { totalSolar: 0.9, annularSolar: 0.6, partialSolar: 0.35 };

/** @type {number[]} HSL tint applied to the moon glow during lunar totality. */
const BLOOD_MOON_HSL = [0, 0.9, 0.5];

/**
 * Calculate darkness level based on time of day, shaped by sunrise and sunset.
 * @param {number} hours - Hours (0 to hoursPerDay-1)
 * @param {number} minutes - Minutes (0 to minutesPerHour-1)
 * @param {number} [hoursPerDay] - Hours per day for this calendar
 * @param {number} [minutesPerHour] - Minutes per hour for this calendar
 * @param {number} [sunrise] - Sunrise hour (decimal). If null, uses symmetric cosine.
 * @param {number} [sunset] - Sunset hour (decimal). If null, uses symmetric cosine.
 * @returns {number} Darkness level between 0.0 (brightest) and 1.0 (darkest)
 */
export function calculateDarknessFromTime(hours, minutes, hoursPerDay = 24, minutesPerHour = 60, sunrise = null, sunset = null) {
  const currentHour = hours + minutes / minutesPerHour;
  if (sunrise == null || sunset == null) {
    const dayProgress = currentHour / hoursPerDay;
    const darkness = (Math.cos(dayProgress * 2 * Math.PI) + 1) / 2;
    return Math.max(0, Math.min(1, darkness));
  }
  const daylightHours = sunset - sunrise;
  const nightHours = hoursPerDay - daylightHours;
  if (currentHour >= sunrise && currentHour < sunset) {
    const dayProgress = (currentHour - sunrise) / daylightHours;
    return Math.max(0, Math.min(1, (Math.cos(dayProgress * Math.PI * 2) + 1) / 4));
  }
  let nightProgress;
  if (currentHour >= sunset) nightProgress = (currentHour - sunset) / nightHours;
  else nightProgress = (currentHour + hoursPerDay - sunset) / nightHours;
  return Math.max(0, Math.min(1, ((1 - Math.cos(nightProgress * Math.PI * 2)) / 2) * 0.5 + 0.5));
}

/**
 * Get the current darkness level based on game world time and active zone.
 * @param {object} [scene] - Scene for zone resolution
 * @returns {number} Darkness level between 0.0 (brightest) and 1.0 (darkest)
 */
function getCurrentDarkness(scene = null) {
  const calendar = game.time.calendar;
  const components = game.time.components;
  const hours = components.hour ?? 0;
  const minutes = components.minute ?? 0;
  const hoursPerDay = calendar?.days?.hoursPerDay ?? 24;
  const minutesPerHour = calendar?.days?.minutesPerHour ?? 60;
  const zone = WeatherManager.getActiveZone?.(null, scene);
  const sunrise = calendar?.sunrise?.(components, zone) ?? null;
  const sunset = calendar?.sunset?.(components, zone) ?? null;
  return calculateDarknessFromTime(hours, minutes, hoursPerDay, minutesPerHour, sunrise, sunset);
}

/**
 * Calculate adjusted darkness with scene, climate, and weather modifiers.
 * @param {number} baseDarkness - Base darkness from time of day (0-1)
 * @param {object} scene - The scene to get modifiers from
 * @returns {number} Adjusted darkness level (0-1)
 */
export function calculateAdjustedDarkness(baseDarkness, scene) {
  const defaultMult = game.settings.get(MODULE.ID, SETTINGS.DEFAULT_BRIGHTNESS_MULTIPLIER) ?? 1.0;
  const sceneFlag = scene?.getFlag(MODULE.ID, SCENE_FLAGS.BRIGHTNESS_MULTIPLIER);
  const sceneBrightnessMult = sceneFlag ?? defaultMult;
  const activeZone = WeatherManager.getActiveZone?.(null, scene);
  const climateBrightnessMult = activeZone?.brightnessMultiplier ?? 1.0;
  const brightness = 1 - baseDarkness;
  const adjustedBrightness = brightness * sceneBrightnessMult * climateBrightnessMult;
  let adjustedDarkness = 1 - adjustedBrightness;
  const moonSync = resolveSceneSync(scene, SCENE_FLAGS.DARKNESS_MOON_SYNC, SETTINGS.DARKNESS_MOON_SYNC);
  if (moonSync) {
    const moonResult = calculateMoonIllumination(adjustedDarkness);
    adjustedDarkness = Math.min(adjustedDarkness, 1 - moonResult.illumination);
    adjustedDarkness = Math.max(adjustedDarkness, calculateSolarEclipseDarkness());
  }
  const weatherSync = resolveSceneSync(scene, SCENE_FLAGS.DARKNESS_WEATHER_SYNC, SETTINGS.DARKNESS_WEATHER_SYNC);
  if (weatherSync) {
    const currentWeather = WeatherManager.getCurrentWeather?.(null, scene);
    const weatherDarknessPenalty = currentWeather?.darknessPenalty ?? 0;
    adjustedDarkness += weatherDarknessPenalty;
  }
  return Math.max(0, Math.min(1, adjustedDarkness));
}

/**
 * Calculate moon illumination factor for the current night.
 * @param {number} baseDarkness - Current darkness level (0-1)
 * @returns {{ illumination: number, hue: number|null, intensity: number|null, luminosity: number|null, bloodMoon: boolean }} Moon illumination data
 */
export function calculateMoonIllumination(baseDarkness) {
  const calendar = game.time.calendar;
  if (baseDarkness < 0.5 || !calendar?.moonsArray?.length) return { illumination: 0, hue: null, intensity: null, luminosity: null, bloodMoon: false };
  let totalIllumination = 0;
  const coloredMoons = [];
  let bloodMoon = false;
  for (const moon of calendar.moonsArray) {
    const position = getMoonPhasePosition(moon, game.time.components, calendar);
    const litFraction = (1 - Math.cos(position * 2 * Math.PI)) / 2;
    const { type } = getEclipseAtDate(moon, game.time.components, calendar);
    const illumination = litFraction * (isLunarEclipse(type) ? LUNAR_ECLIPSE_DIMMING[type] : 1);
    const moonMax = moon.moonBrightnessMax ?? 0.15;
    totalIllumination += illumination * moonMax;
    if (type === ECLIPSE_TYPES.TOTAL_LUNAR && litFraction > 0.3) {
      bloodMoon = true;
      coloredMoons.push({ hsl: BLOOD_MOON_HSL, illumination: litFraction });
    } else if (illumination > 0.3 && moon.color) {
      const rgb = foundry.utils.Color.from(moon.color);
      const hsl = rgb.hsl;
      if (hsl[1] > 0.1) coloredMoons.push({ hsl, illumination });
    }
  }
  let hue = null;
  let intensity = null;
  if (coloredMoons.length) {
    let totalWeight = 0;
    let weightedHueX = 0;
    let weightedHueY = 0;
    let weightedSat = 0;
    for (const { hsl, illumination } of coloredMoons) {
      const moonHue = hsl[0] * 360;
      const rad = (moonHue * Math.PI) / 180;
      weightedHueX += Math.cos(rad) * illumination;
      weightedHueY += Math.sin(rad) * illumination;
      weightedSat += hsl[1] * illumination;
      totalWeight += illumination;
    }
    hue = Math.round(((Math.atan2(weightedHueY, weightedHueX) * 180) / Math.PI + 360) % 360);
    const saturation = weightedSat / totalWeight;
    intensity = bloodMoon ? saturation : Math.min(0.5, saturation * 0.55);
  }
  const luminosity = Math.min(0.25, totalIllumination * 0.5);
  return { illumination: Math.min(0.3, totalIllumination), hue, intensity, luminosity, bloodMoon };
}

/**
 * Determine the minimum darkness imposed by any in-progress solar eclipse.
 * @returns {number} Darkness floor between 0.0 (no eclipse) and 1.0
 */
export function calculateSolarEclipseDarkness() {
  const calendar = game.time.calendar;
  if (!calendar?.moonsArray?.length) return 0;
  let darkness = 0;
  for (const moon of calendar.moonsArray) {
    const { type } = getEclipseAtDate(moon, game.time.components, calendar);
    if (isSolarEclipse(type)) darkness = Math.max(darkness, SOLAR_ECLIPSE_DARKNESS[type] ?? 0);
  }
  return darkness;
}

/**
 * Calculate time-of-day environment color based on solar position.
 * @param {number} currentHour - Current hour (decimal)
 * @param {number} hoursPerDay - Hours per day
 * @param {number|null} [sunrise] - Sunrise hour (decimal)
 * @param {number|null} [sunset] - Sunset hour (decimal)
 * @param {object|null} colorShift - Per-zone color shift overrides
 * @param {number} [minutesPerHour] - Minutes per hour for transition calculation
 * @returns {{ hue: number, intensity: number, luminosity: number }} Time-based color values
 */
export function calculateTimeOfDayColor(currentHour, hoursPerDay, sunrise = null, sunset = null, colorShift = null, minutesPerHour = 60) {
  const dawn = { hue: colorShift?.dawnHue ?? 30, intensity: 0.15, luminosity: 0 };
  const midday = { hue: 0, intensity: 0, luminosity: 0 };
  const dusk = { hue: colorShift?.duskHue ?? 15, intensity: 0.15, luminosity: 0 };
  const night = { hue: colorShift?.nightHue ?? 220, intensity: 0.12, luminosity: 0 };
  const transitionMinutes = colorShift?.transitionMinutes ?? 60;
  const transitionHours = transitionMinutes / minutesPerHour;
  const blendHue = (a, b, t) => (a.intensity === 0 ? b.hue : b.intensity === 0 ? a.hue : lerpHue(a.hue, b.hue, t));
  const blend = (a, b, t) => ({ hue: blendHue(a, b, t), intensity: lerp(a.intensity, b.intensity, t), luminosity: lerp(a.luminosity, b.luminosity, t) });
  if (sunrise == null || sunset == null) {
    const mid = hoursPerDay / 2;
    const quarter = hoursPerDay / 4;
    if (currentHour >= quarter && currentHour < mid) return blend(dawn, midday, (currentHour - quarter) / (mid - quarter));
    if (currentHour >= mid && currentHour < mid + quarter) return blend(midday, dusk, (currentHour - mid) / quarter);
    return { ...night };
  }
  const preDawn = sunrise - transitionHours;
  const mid = sunrise + (sunset - sunrise) / 2;
  const postDusk = sunset + transitionHours;
  if (currentHour >= preDawn && currentHour < sunrise) return blend(night, dawn, (currentHour - preDawn) / transitionHours);
  if (currentHour >= sunrise && currentHour < mid) return blend(dawn, midday, (currentHour - sunrise) / (mid - sunrise));
  if (currentHour >= mid && currentHour < sunset) return blend(midday, dusk, (currentHour - mid) / (sunset - mid));
  if (currentHour >= sunset && currentHour < postDusk) return blend(dusk, night, (currentHour - sunset) / transitionHours);
  return { ...night };
}

/**
 * Linear interpolation between two values.
 * @param {number} a - Start value
 * @param {number} b - End value
 * @param {number} t - Interpolation factor (0-1)
 * @returns {number} Interpolated value
 */
function lerp(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

/**
 * Circular hue interpolation — takes shortest path around 360° wheel.
 * @param {number} a - Start hue (0-360)
 * @param {number} b - End hue (0-360)
 * @param {number} t - Interpolation factor (0-1)
 * @returns {number} Interpolated hue (0-360)
 */
function lerpHue(a, b, t) {
  t = Math.max(0, Math.min(1, t));
  let diff = b - a;
  if (diff > 180) diff -= 360;
  else if (diff < -180) diff += 360;
  return (((a + diff * t) % 360) + 360) % 360;
}

/**
 * Blend two hues as intensity-weighted vectors so a faint hue barely shifts a strong one.
 * @param {number} hueA - First hue (0-360)
 * @param {number} intensityA - First hue's intensity
 * @param {number} hueB - Second hue (0-360)
 * @param {number} intensityB - Second hue's intensity
 * @param {number} t - Weight toward the second hue (0-1)
 * @returns {number} Blended hue (0-360)
 */
function blendHueByIntensity(hueA, intensityA, hueB, intensityB, t) {
  const toRad = Math.PI / 180;
  const weightA = (1 - t) * intensityA;
  const weightB = t * intensityB;
  const x = weightA * Math.cos(hueA * toRad) + weightB * Math.cos(hueB * toRad);
  const y = weightA * Math.sin(hueA * toRad) + weightB * Math.sin(hueB * toRad);
  return (((Math.atan2(y, x) / toRad) % 360) + 360) % 360;
}

/**
 * Calculate environment lighting overrides from time-of-day, climate zone, and weather.
 * @param {object} [scene] - The scene to check for climate zone override
 * @returns {{base: {hue: number|null, intensity: number|null, saturation: number|null, luminosity: number|null, shadows: number|null}, dark: {hue: number|null, intensity: number|null, saturation: number|null, luminosity: number|null, shadows: number|null}}|null} - environment config
 */
function calculateEnvironmentLighting(scene) {
  const colorShiftSync = resolveSceneSync(scene, SCENE_FLAGS.COLOR_SHIFT_SYNC, SETTINGS.COLOR_SHIFT_SYNC);
  const activeZone = WeatherManager.getActiveZone?.(null, scene);
  const currentWeather = WeatherManager.getCurrentWeather?.(null, scene);
  let base = { hue: null, intensity: null, saturation: null, luminosity: null, shadows: null };
  let dark = { hue: null, intensity: null, saturation: null, luminosity: null, shadows: null };
  if (colorShiftSync) {
    const calendar = game.time.calendar;
    const components = game.time.components;
    const hoursPerDay = calendar?.days?.hoursPerDay ?? 24;
    const minutesPerHour = calendar?.days?.minutesPerHour ?? 60;
    const currentHour = (components?.hour ?? 0) + (components?.minute ?? 0) / minutesPerHour;
    const sunrise = calendar?.sunrise?.(components, activeZone) ?? null;
    const sunset = calendar?.sunset?.(components, activeZone) ?? null;
    const colorShift = activeZone?.colorShift ?? null;
    const timeColor = calculateTimeOfDayColor(currentHour, hoursPerDay, sunrise, sunset, colorShift, minutesPerHour);
    const ambienceIntensity = game.settings.get(MODULE.ID, SETTINGS.AMBIENCE_INTENSITY) ?? 1;
    const scaledIntensity = timeColor.intensity * ambienceIntensity;
    base = { hue: timeColor.hue, intensity: scaledIntensity, saturation: null, luminosity: timeColor.luminosity, shadows: null };
    dark = { hue: timeColor.hue, intensity: scaledIntensity, saturation: null, luminosity: timeColor.luminosity, shadows: null };
  }
  const moonSync = resolveSceneSync(scene, SCENE_FLAGS.DARKNESS_MOON_SYNC, SETTINGS.DARKNESS_MOON_SYNC);
  let moonResult = null;
  if (moonSync) {
    const baseDarkness = getCurrentDarkness();
    if (baseDarkness > 0.5) {
      moonResult = calculateMoonIllumination(baseDarkness);
      if (moonResult.hue != null) {
        dark.hue = moonResult.hue;
        dark.intensity = moonResult.intensity;
      }
      if (moonResult.luminosity > 0) dark.luminosity = Math.max(dark.luminosity ?? -0.1, (dark.luminosity ?? -0.1) + moonResult.luminosity);
    }
  }
  const applyOverrides = (target, source, hueBlend = 1) => {
    if (!source) return;
    const blending = hueBlend < 1 && target.hue != null && target.intensity > 0;
    if (source.hue != null) target.hue = blending ? blendHueByIntensity(target.hue, target.intensity, source.hue, source.saturation ?? target.intensity, hueBlend) : source.hue;
    if (source.saturation != null) target.intensity = blending ? lerp(target.intensity, source.saturation, hueBlend) : source.saturation;
    if (source.colorSaturation != null) target.saturation = source.colorSaturation;
    if (source.luminosity != null) target.luminosity = source.luminosity;
    if (source.shadows != null) target.shadows = source.shadows;
  };
  const weatherHueBlend = game.settings.get(MODULE.ID, SETTINGS.WEATHER_AMBIENCE_INTENSITY) ?? 1;
  applyOverrides(base, activeZone?.environmentBase);
  applyOverrides(dark, activeZone?.environmentDark);
  applyOverrides(base, currentWeather?.environmentBase, weatherHueBlend);
  applyOverrides(dark, currentWeather?.environmentDark ?? currentWeather?.environmentBase, weatherHueBlend);
  // Core mixes both hues by darkness, so totality sets both or the evening turns purple.
  if (moonResult?.bloodMoon) {
    base.hue = moonResult.hue;
    dark.hue = moonResult.hue;
    dark.intensity = moonResult.intensity;
  }
  let cycle = null;
  if (activeZone?.environmentCycle != null) cycle = activeZone.environmentCycle;
  if (currentWeather?.environmentCycle != null) cycle = currentWeather.environmentCycle;
  const hasValues =
    cycle !== null ||
    base.hue !== null ||
    base.intensity !== null ||
    base.saturation !== null ||
    base.luminosity !== null ||
    base.shadows !== null ||
    dark.hue !== null ||
    dark.intensity !== null ||
    dark.saturation !== null ||
    dark.luminosity !== null ||
    dark.shadows !== null;
  if (!hasValues) return null;
  return { cycle, base, dark };
}

/**
 * Build environment lighting update data for a scene.
 * @param {object} scene - The scene whose per-scene ambience override is resolved
 * @param {{cycle: boolean|null, base: {hue: number|null, intensity: number|null, saturation: number|null, luminosity: number|null, shadows: number|null}, dark: {hue: number|null, intensity: number|null, saturation: number|null, luminosity: number|null, shadows: number|null}}|null} lighting - Lighting overrides
 * @returns {object|null} Update data object, or null if ambience sync is off or not primary GM
 */
function buildEnvironmentUpdateData(scene, lighting) {
  if (!ATLAS.isPrimaryGM) return null;
  const ambienceSync = resolveSceneSync(scene, SCENE_FLAGS.AMBIENCE_SYNC, SETTINGS.AMBIENCE_SYNC);
  if (!ambienceSync) return null;
  const base = lighting?.base ?? {};
  const dark = lighting?.dark ?? {};
  return {
    'environment.cycle': lighting?.cycle ?? true,
    'environment.base.hue': (base.hue ?? 0) / 360,
    'environment.base.intensity': base.intensity ?? 0,
    'environment.base.saturation': base.saturation ?? 0,
    'environment.base.luminosity': base.luminosity ?? 0,
    'environment.base.shadows': base.shadows ?? 0,
    'environment.dark.hue': (dark.hue ?? 0) / 360,
    'environment.dark.intensity': dark.intensity ?? 0,
    'environment.dark.saturation': dark.saturation ?? 0,
    'environment.dark.luminosity': dark.luminosity ?? 0,
    'environment.dark.shadows': dark.shadows ?? 0
  };
}

/**
 * Build scene darkness/environment updates, skipping scenes already at the computed values.
 * @param {object} components - Time components with hour/minute
 * @returns {object[]} Scene update payloads whose values differ from current state
 */
function buildDarknessUpdates(components) {
  const calendar = game.time.calendar;
  const currentHour = components?.hour ?? 0;
  const currentMinute = components?.minute ?? 0;
  const hoursPerDay = calendar?.days?.hoursPerDay ?? 24;
  const minutesPerHour = calendar?.days?.minutesPerHour ?? 60;
  return getDarknessScenes()
    .map((scene) => {
      const zone = WeatherManager.getActiveZone?.(null, scene);
      const sunrise = calendar?.sunrise?.(components, zone) ?? null;
      const sunset = calendar?.sunset?.(components, zone) ?? null;
      const baseDarkness = calculateDarknessFromTime(currentHour, currentMinute, hoursPerDay, minutesPerHour, sunrise, sunset);
      const darkness = calculateAdjustedDarkness(baseDarkness, scene);
      const lighting = calculateEnvironmentLighting(scene);
      const envData = buildEnvironmentUpdateData(scene, lighting);
      return { scene, update: { _id: scene.id, 'environment.darknessLevel': darkness, ...envData } };
    })
    .filter(({ scene, update }) => Object.entries(update).some(([key, value]) => key !== '_id' && foundry.utils.getProperty(scene, key) !== value))
    .map(({ update }) => update);
}

/**
 * Update scene darkness when world time changes.
 * @param {number} worldTime - The new world time
 * @param {number} dt - The time delta in seconds
 */
export async function updateDarknessFromWorldTime(worldTime, dt) {
  if (!ATLAS.isPrimaryGM) return;
  const calendar = game.time.calendar;
  const components = game.time.components ?? calendar?.timeToComponents(worldTime);
  const currentHour = components?.hour ?? 0;
  const currentMinute = components?.minute ?? 0;
  if (lastHour !== null && lastHour === currentHour && lastMinute === currentMinute) return;
  lastHour = currentHour;
  lastMinute = currentMinute;
  const minutesPerHour = calendar?.days?.minutesPerHour ?? 60;
  const secondsPerHour = (calendar?.days?.secondsPerMinute ?? 60) * minutesPerHour;
  const animateDarkness = Math.abs(dt) < secondsPerHour;
  const updates = buildDarknessUpdates(components);
  if (updates.length) await Scene.updateDocuments(updates, { animateDarkness }).catch((error) => ATLAS.log(1, 'Darkness batch update failed:', error));
}

/**
 * Determine if a scene should have its darkness synced with time.
 * @param {object} scene - The scene to check
 * @returns {boolean} True if darkness should be synced
 */
export function shouldSyncSceneDarkness(scene) {
  return resolveSceneSync(scene, SCENE_FLAGS.DARKNESS_SYNC, SETTINGS.DARKNESS_SYNC);
}

/**
 * Resolve a per-scene sync override against its global setting.
 * @param {object} scene - The scene to check (may be null)
 * @param {string} flagKey - SCENE_FLAGS key holding 'default' | 'enabled' | 'disabled'
 * @param {string} globalSetting - SETTINGS key used as the fallback default
 * @returns {boolean} Whether the sync is enabled for this scene
 */
function resolveSceneSync(scene, flagKey, globalSetting) {
  const flag = scene?.getFlag?.(MODULE.ID, flagKey);
  if (flag === true || flag === 'enabled') return true;
  if (flag === false || flag === 'disabled') return false;
  return game.settings.get(MODULE.ID, globalSetting);
}

/**
 * Get all scenes that should receive darkness updates.
 * @returns {object[]} Array of scene documents with darkness sync enabled
 */
function getDarknessScenes() {
  if (game.settings.get(MODULE.ID, SETTINGS.DARKNESS_SYNC_ALL_SCENES)) return game.scenes.filter((scene) => shouldSyncSceneDarkness(scene));
  const activeScene = game.scenes.active;
  if (!activeScene || !shouldSyncSceneDarkness(activeScene)) return [];
  return [activeScene];
}

/**
 * Handle moon phase change to recalculate darkness across synced scenes.
 */
export async function onMoonPhaseChange() {
  if (!ATLAS.isPrimaryGM) return;
  lastHour = null;
  lastMinute = null;
  await updateDarknessFromWorldTime(game.time.worldTime, 0);
}

/**
 * Force a recompute of environment lighting for synced scenes without waiting for a time tick.
 * Resets the hour/minute cache so settings changes take effect immediately.
 */
export async function refreshEnvironmentLighting() {
  if (!ATLAS.isPrimaryGM) return;
  lastHour = null;
  lastMinute = null;
  await updateDarknessFromWorldTime(game.time.worldTime, 0);
}

/**
 * Handle weather change to update scene darkness and environment lighting.
 */
export async function onWeatherChange() {
  if (!ATLAS.isPrimaryGM) return;
  const components = game.time.components;
  const updates = buildDarknessUpdates(components);
  if (updates.length) await Scene.updateDocuments(updates).catch((error) => ATLAS.log(1, 'Weather darkness batch update failed:', error));
}

/**
 * Handle scene update to sync darkness when a scene becomes active.
 * @param {object} scene - The scene that was updated
 * @param {object} change - The change data
 */
export async function onUpdateScene(scene, change) {
  if (!ATLAS.isPrimaryGM) return;
  if (!change.active) return;
  if (scene.getFlag(MODULE.ID, SCENE_FLAGS.HUD_HIDE_FOR_PLAYERS)) CalendariaSocket.emit(SOCKET_TYPES.HUD_VISIBILITY, { visible: false });
  else CalendariaSocket.emit(SOCKET_TYPES.HUD_VISIBILITY, { visible: true });
  if (!shouldSyncSceneDarkness(scene)) return;
  lastHour = null;
  lastMinute = null;
  const calendar = game.time.calendar;
  const components = game.time.components;
  const currentHour = components?.hour ?? 0;
  const currentMinute = components?.minute ?? 0;
  const hoursPerDay = calendar?.days?.hoursPerDay ?? 24;
  const minutesPerHour = calendar?.days?.minutesPerHour ?? 60;
  const zone = WeatherManager.getActiveZone?.(null, scene);
  const sunrise = calendar?.sunrise?.(components, zone) ?? null;
  const sunset = calendar?.sunset?.(components, zone) ?? null;
  const baseDarkness = calculateDarknessFromTime(currentHour, currentMinute, hoursPerDay, minutesPerHour, sunrise, sunset);
  const darkness = calculateAdjustedDarkness(baseDarkness, scene);
  const lighting = calculateEnvironmentLighting(scene);
  const envData = buildEnvironmentUpdateData(scene, lighting);
  const updateData = { 'environment.darknessLevel': darkness, ...envData };
  await scene.update(updateData, { animateDarkness: true });
  ATLAS.log(3, `Scene activated, transitioning darkness to ${darkness.toFixed(3)}`);
}
