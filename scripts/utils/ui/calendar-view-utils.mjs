import { BigCal, HUD, MiniCal, NoteViewer, Stopwatch, SunDial, TimeKeeper } from '../../applications/_module.mjs';
import { CalendarManager, CalendarRegistry, getEquivalentDates } from '../../calendar/_module.mjs';
import { MODULE, NOTE_VISIBILITY, SEASON_DEFAULTS, SETTINGS, SOCKET_TYPES, TEMPLATES } from '../../constants.mjs';
import { NoteManager, addDays, compareDays, extractNoteMatchData, getEffectiveDuration, isRecurringMatch, resolveNoteDisplayProps } from '../../notes/_module.mjs';
import { WeatherManager } from '../../weather/_module.mjs';
import {
  CalendariaSocket,
  canViewBigCal,
  canViewChronicle,
  canViewHUD,
  canViewMiniCal,
  canViewStopwatch,
  canViewSunDial,
  canViewTimeKeeper,
  canViewWeatherForecast,
  formatCustom,
  isFogEnabled,
  isMoonVisible,
  isRevealed,
  revealRange,
  seasonalTypeFrom,
  toRomanNumeral
} from '../_module.mjs';

const ContextMenu = foundry.applications.ux.ContextMenu.implementation;

/** @type {string|null} User-selected moon name override for display */
let selectedMoonOverride = null;

/** @type {string[]|null} BigCal visible moons override (session state) */
let visibleMoonsOverride = null;

/** @type {{tooltip: HTMLElement|null, handler: Function|null}} Active moon picker state */
const moonPickerState = { tooltip: null, handler: null };

/** @type {ContextMenu|null} Active day cell context menu instance */
let activeDayContextMenu = null;

/** @type {number} Max notes shown in day tooltip before overflow. */
const TOOLTIP_MAX_NOTES = 5;

/**
 * Set the moon override for display.
 * @param {string|null} moonName - Moon name to display, or null to use default (first alphabetically)
 */
export function setSelectedMoon(moonName) {
  selectedMoonOverride = moonName;
}

/**
 * Get the current moon override.
 * @returns {string|null} Selected moon name or null
 */
export function getSelectedMoon() {
  return selectedMoonOverride;
}

/**
 * Get the visible moons override for BigCal.
 * @returns {string[]|null} Array of moon names to display, or null for default
 */
export function getVisibleMoons() {
  return visibleMoonsOverride;
}

/**
 * Set the visible moons override for BigCal.
 * @param {string[]|null} moons - Array of moon names, or null to clear
 */
export function setVisibleMoons(moons) {
  visibleMoonsOverride = moons;
}

/**
 * Close any active moon picker tooltip.
 */
export function closeMoonPicker() {
  if (moonPickerState.handler) {
    (moonPickerState.tooltip?.ownerDocument ?? document).removeEventListener('mousedown', moonPickerState.handler);
    moonPickerState.handler = null;
  }
  if (moonPickerState.tooltip) {
    moonPickerState.tooltip.remove();
    moonPickerState.tooltip = null;
  }
}

/**
 * Show a radial moon picker anchored to a target element.
 * @param {HTMLElement} anchor - The element to position relative to
 * @param {object[]} moons - Moon data array (from getAllMoonPhases)
 * @param {string|null} currentMoon - Currently selected moon name (highlighted)
 * @param {Function} onSelect - Callback when a moon is selected: (moonName) => void
 */
export async function showMoonPicker(anchor, moons, currentMoon, onSelect) {
  closeMoonPicker();
  if (!moons?.length) return;
  const {
    ownerDocument,
    ownerDocument: { defaultView: view }
  } = anchor;
  const tooltip = ownerDocument.createElement('div');
  tooltip.className = 'calendaria calendaria-moon-picker';
  const radialSize = Math.min(250, Math.round(50 * Math.sqrt(moons.length) + 17 * (moons.length - 1)));
  const templateData = { moonCount: moons.length, radialSize, moons: moons.map((m) => ({ ...m, selected: m.moonName === currentMoon })) };
  tooltip.innerHTML = await foundry.applications.handlebars.renderTemplate(TEMPLATES.PARTIALS.MOON_PICKER, templateData);
  ownerDocument.body.appendChild(tooltip);
  moonPickerState.tooltip = tooltip;
  tooltip.querySelectorAll('.radial-item').forEach((item) => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const moonName = item.dataset.moonName;
      onSelect(moonName);
      closeMoonPicker();
    });
  });
  const targetRect = anchor.getBoundingClientRect();
  const tooltipRect = tooltip.getBoundingClientRect();
  let left = targetRect.left + targetRect.width / 2 - tooltipRect.width / 2;
  let top = targetRect.bottom + 8;
  if (left < 10) left = 10;
  if (left + tooltipRect.width > view.innerWidth - 10) left = view.innerWidth - tooltipRect.width - 10;
  if (top + tooltipRect.height > view.innerHeight - 10) top = targetRect.top - tooltipRect.height - 8;
  top = Math.max(10, top);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
  setTimeout(() => {
    moonPickerState.handler = (event) => {
      if (!tooltip.contains(event.target) && !event.target.closest('[data-action="showMoons"], [data-action="moonClick"]')) closeMoonPicker();
    };
    ownerDocument.addEventListener('mousedown', moonPickerState.handler);
  }, 100);
}

/**
 * Enrich season data with icon and color based on season name.
 * @param {object|null} season - Season object with name property
 * @param {object} [options] - Display options
 * @param {object} [options.zone] - Climate zone for alias resolution (defaults to the active zone for the active scene)
 * @returns {object|null} Season with icon and color added
 */
export function enrichSeasonData(season, { zone } = {}) {
  if (!season) return null;
  const aliasZone = zone === undefined ? WeatherManager.getActiveZone(null, game.scenes?.active) : zone;
  const aliased = WeatherManager.applySeasonAlias(season, aliasZone) ?? season;
  if (aliased.icon && aliased.color) return aliased;
  const match = seasonalTypeFrom(aliased.seasonalType, _loc(aliased.name));
  const defaults = match ? SEASON_DEFAULTS[match] : { icon: 'fas fa-leaf', color: '#666666' };
  return { ...aliased, icon: aliased.icon || defaults.icon, color: aliased.color || defaults.color };
}

/**
 * Get all calendar note pages from journal entries for the active calendar.
 * @returns {object[]} Array of calendar note pages
 */
export function getCalendarNotes() {
  const notes = [];
  const activeCalendarId = CalendarManager.getActiveCalendar()?.metadata?.id;
  for (const journal of game.journal) {
    for (const page of journal.pages) {
      if (page.type !== 'calendaria.calendarnote') continue;
      const noteCalendarId = page.getFlag(MODULE.ID, 'calendarId') || page.parent?.getFlag(MODULE.ID, 'calendarId');
      if (activeCalendarId && noteCalendarId !== activeCalendarId) continue;
      notes.push(page);
    }
  }
  return notes;
}

/**
 * Filter notes to only those visible to the current user.
 * @param {object[]} notes - All notes
 * @returns {object[]} Notes visible to the current user
 */
export function getVisibleNotes(notes) {
  const showSecrets = game.user.isGM && game.settings.get(MODULE.ID, SETTINGS.SHOW_SECRET_NOTES);
  return notes.filter((page) => {
    const { visibility } = resolveNoteDisplayProps(page);
    if (visibility === NOTE_VISIBILITY.SECRET && !showSecrets) return false;
    if (game.user.isGM) return true;
    const journal = page.parent;
    return journal ? journal.testUserPermission(game.user, 'OBSERVER') : page.testUserPermission(game.user, 'OBSERVER');
  });
}

/**
 * Check if a date is today.
 * @param {number} year - Display year (with yearZero applied)
 * @param {number} month - Month (0-indexed)
 * @param {number} dayOfMonth - Day of month (0-indexed)
 * @param {object} [calendar] - Calendar to use (defaults to active)
 * @returns {boolean} True if the given date matches today's date
 */
export function isToday(year, month, dayOfMonth, calendar = null) {
  const today = game.time.components;
  calendar = calendar || CalendarManager.getActiveCalendar();
  const yearZero = calendar?.years?.yearZero ?? 0;
  const displayYear = today.year + yearZero;
  return displayYear === year && today.month === month && (today.dayOfMonth ?? 0) === dayOfMonth;
}

/**
 * Get the current viewed date based on game time.
 * @param {object} [calendar] - Calendar to use
 * @returns {object} Date object with year, month, dayOfMonth (0-indexed)
 */
export function getCurrentViewedDate(calendar = null) {
  const components = game.time.components;
  calendar = calendar || CalendarManager.getActiveCalendar();
  const yearZero = calendar?.years?.yearZero ?? 0;
  return { ...components, year: components.year + yearZero, dayOfMonth: components.dayOfMonth ?? 0 };
}

/**
 * Build weather pill template data from a getDayWeather result.
 * @param {object|null} wd - Weather data from getDayWeather
 * @returns {object} Template properties for the weather pill
 */
export function buildWeatherPillData(wd) {
  if (!wd) return { weatherIcon: null, weatherColor: null, weatherLabel: null, weatherTemp: null, weatherWindDir: null, weatherTooltipHtml: null, isForecast: false };
  const temp = wd.temperature != null ? WeatherManager.formatTemperature(wd.temperature) : null;
  const showBothUnits = game.settings.get(MODULE.ID, SETTINGS.TEMPERATURE_SHOW_BOTH);
  const windDir = !showBothUnits && wd.wind?.direction != null ? WeatherManager.getWindDirectionLabel(wd.wind.direction) : null;
  const tooltipArgs = {
    label: wd.label,
    description: wd.description ?? null,
    temp,
    windSpeed: wd.wind?.speed ?? 0,
    windKph: wd.wind?.kph ?? null,
    windDirection: wd.wind?.direction,
    precipType: wd.precipitation?.type ?? null,
    precipIntensity: wd.precipitation?.intensity,
    severity: WeatherManager.getSeverity(wd)
  };
  const tooltipHtml = wd.periods ? WeatherManager.buildWeatherTooltipWithPeriods(tooltipArgs, wd.periods, wd.activePeriod) : WeatherManager.buildWeatherTooltip(tooltipArgs);
  return { weatherIcon: wd.icon, weatherColor: wd.color, weatherLabel: wd.label, weatherTemp: temp, weatherWindDir: windDir, weatherTooltipHtml: tooltipHtml, isForecast: wd.isForecast ?? false };
}

/**
 * Render weather indicator HTML.
 * @param {object} params - Normalized weather params
 * @param {object|null} params.weather - Weather data { icon, label, color, temperature, tooltipHtml, windSpeed, windDirection, precipType }
 * @param {string} params.displayMode - Display mode ('full', 'icon', 'iconTemp', 'temp')
 * @param {boolean} params.canInteract - Whether user can open weather picker
 * @param {boolean} [params.showBlock] - Whether to show empty-state block when no weather
 * @returns {string} HTML string
 */
export function renderWeatherIndicator({ weather, displayMode, canInteract, showBlock = true }) {
  if (weather) {
    const clickable = canInteract ? ' clickable' : '';
    const action = canInteract ? 'data-action="openWeatherPicker"' : '';
    const showIcon = displayMode === 'full' || displayMode === 'icon' || displayMode === 'iconTemp';
    const showLabel = displayMode === 'full';
    const showTemp = displayMode === 'full' || displayMode === 'temp' || displayMode === 'iconTemp';
    const icon = showIcon ? `<i class="${weather.icon}"></i>` : '';
    const label = showLabel ? `<span class="weather-label">${weather.label}</span>` : '';
    const temp = showTemp && weather.temperature ? `<span class="weather-temp">${weather.temperature}</span>` : '';
    let windHtml = '';
    if (showLabel && weather.windSpeed > 0) {
      const rotation = weather.windDirection != null ? (weather.windDirection + 180) % 360 : 0;
      windHtml = `<span class="weather-wind"><i class="fas fa-up-long" style="transform: rotate(${rotation}deg)"></i></span>`;
    }
    let precipHtml = '';
    if (showLabel && weather.precipType) precipHtml = `<span class="weather-precip"><i class="fas fa-droplet"></i></span>`;
    return `<span class="weather-indicator${clickable} weather-mode-${displayMode}" ${action} style="--weather-color: ${weather.color}" data-tooltip-html="${weather.tooltipHtml}">${icon}${label}${temp}${windHtml}${precipHtml}</span>`;
  } else if (showBlock && canInteract && WeatherManager.getCalendarZones().length > 0) {
    return `<span class="weather-indicator clickable no-weather" data-action="openWeatherPicker" data-tooltip="${_loc('CALENDARIA.Weather.ClickToGenerate')}"><i class="fas fa-cloud"></i></span>`;
  }
  return '';
}

/**
 * Render season indicator HTML.
 * @param {object} params - Normalized season params
 * @param {object|null} params.season - Season data { name, icon, color }
 * @param {string} params.displayMode - Display mode ('full', 'icon', 'text')
 * @returns {string} HTML string
 */
export function renderSeasonIndicator({ season, displayMode }) {
  if (!season) return '';
  const showIcon = displayMode === 'full' || displayMode === 'icon';
  const showLabel = displayMode === 'full' || displayMode === 'text';
  const icon = showIcon ? `<i class="${season.icon}"></i>` : '';
  const label = showLabel ? `<span class="season-label">${season.name}</span>` : '';
  return `<span class="season-indicator" style="--season-color: ${season.color}" data-tooltip="${season.name}">${icon}${label}</span>`;
}

/**
 * Render era indicator HTML.
 * @param {object} params - Normalized era params
 * @param {object|null} params.era - Era data { name, abbreviation }
 * @param {string} params.displayMode - Display mode ('full', 'icon', 'text', 'abbr')
 * @returns {string} HTML string
 */
export function renderEraIndicator({ era, displayMode }) {
  if (!era) return '';
  const showIcon = displayMode === 'full' || displayMode === 'icon';
  const showLabel = displayMode === 'full' || displayMode === 'text';
  const showAbbr = displayMode === 'abbr';
  const icon = showIcon ? '<i class="fas fa-hourglass-half"></i>' : '';
  let label = '';
  if (showLabel) label = `<span class="era-label">${era.name}</span>`;
  else if (showAbbr) label = `<span class="era-label">${era.abbreviation || era.name}</span>`;
  return `<span class="era-indicator" data-tooltip="${era.name}">${icon}${label}</span>`;
}

/**
 * Render cycle indicator HTML.
 * @param {object} params - Normalized cycle params
 * @param {object|null} params.cycleData - Cycle data { values: [{ index, entryName }] }
 * @param {string} params.displayMode - Display mode ('icon', 'number', 'roman', 'name')
 * @param {string} [params.cycleText] - Tooltip text
 * @returns {string} HTML string
 */
export function renderCycleIndicator({ cycleData, displayMode, cycleText }) {
  if (!cycleData?.values?.length) return '';
  const icon = '<i class="fas fa-arrows-rotate"></i>';
  if (displayMode === 'icon') return `<span class="cycle-indicator" data-tooltip="${cycleText}">${icon}</span>`;
  let displayText = '';
  if (displayMode === 'number') displayText = cycleData.values.map((v) => v.index + 1).join(', ');
  else if (displayMode === 'roman') displayText = cycleData.values.map((v) => toRomanNumeral(v.index + 1)).join(', ');
  else displayText = cycleData.values.map((v) => v.entryName).join(', ');
  const label = `<span class="cycle-label">${displayText}</span>`;
  return `<span class="cycle-indicator" data-tooltip="${cycleText || displayText}">${icon}${label}</span>`;
}

/**
 * Get the selected moon's phase for a specific day.
 * @param {object} calendar - The calendar
 * @param {number} year - Display year
 * @param {number} month - Month
 * @param {number} dayOfMonth - Day (0-indexed)
 * @returns {object|null} Moon phase data with icon and tooltip
 */
export function getFirstMoonPhase(calendar, year, month, dayOfMonth) {
  if (!calendar?.moonsArray?.length) return null;
  const sortedMoons = [...calendar.moonsArray]
    .map((m, i) => ({ ...m, originalIndex: i }))
    .filter((m) => isMoonVisible(m))
    .sort((a, b) => _loc(a.name).localeCompare(_loc(b.name)));
  let moon = sortedMoons[0];
  if (!moon) return null;
  if (selectedMoonOverride) {
    const overrideMoon = sortedMoons.find((m) => _loc(m.name) === selectedMoonOverride);
    if (overrideMoon) moon = overrideMoon;
  }
  const internalYear = year - (calendar.years?.yearZero ?? 0);
  const dayComponents = { year: internalYear, month, dayOfMonth, hour: 12, minute: 0, second: 0 };
  const dayWorldTime = calendar.componentsToTime(dayComponents);
  const phase = calendar.getMoonPhase(moon.originalIndex, dayWorldTime);
  if (!phase) return null;
  const color = moon.color || null;
  return { icon: phase.icon, color, hue: color ? Math.round(foundry.utils.Color.from(color).hsv[0] * 360) : null, tooltip: `${_loc(moon.name)}: ${phase.subPhaseName || _loc(phase.name)}` };
}

/**
 * Get all moon phases for a specific day, sorted alphabetically.
 * @param {object} calendar - The calendar
 * @param {number} year - Display year
 * @param {number} month - Month
 * @param {number} dayOfMonth - Day (0-indexed)
 * @returns {Array|null} Array of moon phase data sorted alphabetically by moon name
 */
export function getAllMoonPhases(calendar, year, month, dayOfMonth) {
  if (!calendar?.moonsArray?.length) return null;
  const internalYear = year - (calendar.years?.yearZero ?? 0);
  const dayComponents = { year: internalYear, month, dayOfMonth, hour: 12, minute: 0, second: 0 };
  const dayWorldTime = calendar.componentsToTime(dayComponents);
  return calendar.moonsArray
    .map((moon, index) => {
      if (!isMoonVisible(moon)) return null;
      const phase = calendar.getMoonPhase(index, dayWorldTime);
      if (!phase) return null;
      const color = moon.color || null;
      return {
        moonName: _loc(moon.name),
        phaseName: phase.subPhaseName || _loc(phase.name),
        icon: phase.icon,
        color,
        hue: color ? Math.round(foundry.utils.Color.from(color).hsv[0] * 360) : null
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.moonName.localeCompare(b.moonName));
}

/**
 * Build a forecast lookup map for day weather resolution.
 * @returns {{ lookup: Map|null, todayYear: number, todayMonth: number, todayDayOfMonth: number }} Forecast data and today info
 */
export function buildWeatherLookup() {
  const today = game.time.components;
  const calendar = CalendarManager.getActiveCalendar();
  const yz = calendar?.years?.yearZero ?? 0;
  const todayYear = today.year + yz;
  const todayMonth = today.month;
  const todayDayOfMonth = today.dayOfMonth ?? 0;
  const zoneId = WeatherManager.getActiveZone(null, game.scenes?.active)?.id ?? null;
  let lookup = null;
  if (canViewWeatherForecast() && game.settings.get(MODULE.ID, SETTINGS.AUTO_GENERATE_WEATHER)) {
    const forecastOpts = zoneId ? { zoneId } : {};
    const forecast = WeatherManager.getForecast(forecastOpts);
    lookup = new Map(forecast.map((f) => [`${f.year + yz}-${f.month}-${f.dayOfMonth}`, f]));
  }
  return { lookup, todayYear, todayMonth, todayDayOfMonth, zoneId };
}

/**
 * Get weather data for a specific day cell.
 * @param {number} year - Display year
 * @param {number} month - Month (0-indexed)
 * @param {number} dayOfMonth - Day (0-indexed)
 * @param {object} todayInfo - Today info from buildWeatherLookup
 * @param {number} todayInfo.todayYear - Today's display year
 * @param {number} todayInfo.todayMonth - Today's month
 * @param {number} todayInfo.todayDayOfMonth - Today's day (0-indexed)
 * @param {Map|null} forecastLookup - Forecast lookup map
 * @returns {object|null} Weather data with icon, color, label, temperature, isForecast, isVaried
 */
export function getDayWeather(year, month, dayOfMonth, todayInfo, forecastLookup) {
  const { todayYear, todayMonth, todayDayOfMonth, zoneId } = todayInfo;
  const calendarId = CalendarManager.getActiveCalendar()?.metadata?.id;
  const resolveLabel = (id, label) => WeatherManager.resolveDisplayLabel(id, label, calendarId, zoneId);
  const isCurrentDay = year === todayYear && month === todayMonth && dayOfMonth === todayDayOfMonth;
  if (isCurrentDay) {
    const w = WeatherManager.getCurrentWeather(zoneId);
    if (!w) return null;
    const temp = WeatherManager.getTemperature(zoneId);
    const result = {
      icon: w.icon,
      color: w.color,
      label: resolveLabel(w.id, w.label),
      description: w.description ? _loc(w.description) : null,
      temperature: temp,
      wind: w.wind ?? null,
      precipitation: w.precipitation ?? null,
      isForecast: false,
      isVaried: false
    };
    if (w.periods && (game.user.isGM || canViewWeatherForecast())) {
      result.periods = w.periods;
      result.activePeriod = w.activePeriod;
    }
    return result;
  }
  const yz = CalendarManager.getActiveCalendar()?.years?.yearZero ?? 0;
  const hist = WeatherManager.getWeatherForDate(year - yz, month, dayOfMonth, zoneId);
  if (hist)
    return {
      icon: hist.icon,
      color: hist.color,
      label: resolveLabel(hist.id, hist.label),
      description: null,
      temperature: hist.temperature ?? null,
      wind: hist.wind ?? null,
      precipitation: hist.precipitation ?? null,
      isForecast: false,
      isVaried: false
    };
  if (forecastLookup) {
    const f = forecastLookup.get(`${year}-${month}-${dayOfMonth}`);
    if (f) {
      const result = {
        icon: f.preset.icon,
        color: f.preset.color,
        label: resolveLabel(f.preset.id, f.preset.label),
        description: f.preset.description ? _loc(f.preset.description) : null,
        temperature: f.temperature ?? null,
        wind: f.wind ?? null,
        precipitation: f.precipitation ?? null,
        isForecast: true,
        isVaried: f.isVaried ?? false
      };
      if (f.periods) result.periods = f.periods;
      return result;
    }
  }
  return null;
}

/**
 * Get notes on a specific day for context menu display.
 * @param {number} year - Display year
 * @param {number} month - Month (0-indexed)
 * @param {number} dayOfMonth - Day (0-indexed)
 * @returns {object[]} Notes on this day
 */
export function getNotesOnDay(year, month, dayOfMonth) {
  if (isFogEnabled() && !isRevealed(year, month, dayOfMonth)) return [];
  const allNotes = getCalendarNotes();
  const visibleNotes = getVisibleNotes(allNotes);
  const targetDate = { year, month, dayOfMonth };
  const matching = visibleNotes.filter((page) => isRecurringMatch(extractNoteMatchData(page), targetDate));
  const seenFestivals = new Set();
  return matching.filter((page) => {
    const festivalKey = page.system?.linkedFestival?.festivalKey;
    if (!festivalKey) return true;
    if (seenFestivals.has(festivalKey)) return false;
    seenFestivals.add(festivalKey);
    return true;
  });
}

/**
 * Set the game time to a specific date.
 * @param {number} year - Display year
 * @param {number} month - Month (0-indexed)
 * @param {number} dayOfMonth - Day (0-indexed)
 * @param {object} [calendar] - Calendar to use
 */
export async function setDateTo(year, month, dayOfMonth, calendar = null) {
  calendar = calendar || CalendarManager.getActiveCalendar();
  const yearZero = calendar?.years?.yearZero ?? 0;
  const internalYear = year - yearZero;
  const currentComponents = game.time.components;
  const newComponents = { year: internalYear, month, dayOfMonth, hour: currentComponents.hour, minute: currentComponents.minute, second: currentComponents.second };
  const newWorldTime = calendar.componentsToTime(newComponents);
  const delta = newWorldTime - game.time.worldTime;
  if (!game.user.isGM) {
    CalendariaSocket.emit(SOCKET_TYPES.TIME_REQUEST, { action: 'advance', delta });
    return;
  }
  await game.time.advance(delta);
}

/**
 * Create a new note on a specific date.
 * @param {number} year - Display year
 * @param {number} month - Month (0-indexed)
 * @param {number} dayOfMonth - Day (0-indexed)
 * @returns {Promise<object|null>} The created note page, or null if creation failed
 */
async function createNoteOnDate(year, month, dayOfMonth) {
  const components = game.time.components ?? {};
  const hour = components.hour ?? 12;
  const calendar = game.time.calendar;
  const yearZero = calendar.years?.yearZero ?? 0;
  const { minutesPerHour, secondsPerMinute } = calendar.days;
  const end = calendar.timeToComponents(calendar.componentsToTime({ year: year - yearZero, month, dayOfMonth, hour, minute: 0, second: 0 }) + minutesPerHour * secondsPerMinute);
  const page = await NoteManager.createNote({
    name: _loc('CALENDARIA.Note.NewNote'),
    noteData: { startDate: { year, month, dayOfMonth, hour, minute: 0 }, endDate: { year: end.year + yearZero, month: end.month, dayOfMonth: end.dayOfMonth, hour: end.hour, minute: 0 } },
    source: 'ui'
  });
  return page;
}

/**
 * Build context menu items for a day cell.
 * @param {object} options - Options
 * @param {object} options.calendar - The calendar
 * @param {Function} [options.onSetDate] - Callback after setting date
 * @param {Function} [options.onCreateNote] - Callback after creating note
 * @param {object[]} [options.extraItems] - Additional context menu items to append
 * @returns {Array<object>} Context menu items
 */
function getDayContextMenuItems({ calendar, onSetDate, onCreateNote, extraItems } = {}) {
  return (target) => {
    const year = parseInt(target.dataset.year);
    const month = parseInt(target.dataset.month);
    const dayOfMonth = parseInt(target.dataset.day);
    if (!game.user.isGM && isFogEnabled() && !isRevealed(year, month, dayOfMonth)) return [];
    const notes = getNotesOnDay(year, month, dayOfMonth);
    const today = getCurrentViewedDate(calendar);
    const isTodayDate = year === today.year && month === today.month && dayOfMonth === today.dayOfMonth;
    const items = [];
    items.push({
      label: 'CALENDARIA.Common.AddNote',
      icon: '<i class="fas fa-plus"></i>',
      onClick: async () => {
        await createNoteOnDate(year, month, dayOfMonth);
        onCreateNote?.();
      }
    });
    if (game.user.isGM && !isTodayDate) {
      items.push({
        label: 'CALENDARIA.MiniCal.SetCurrentDate',
        icon: '<i class="fas fa-calendar-check"></i>',
        onClick: async () => {
          await setDateTo(year, month, dayOfMonth, calendar);
          onSetDate?.();
        }
      });
    }
    if (game.user.isGM && isFogEnabled()) {
      items.push({
        label: 'CALENDARIA.FogOfWar.RevealToHere',
        icon: '<i class="fas fa-eye"></i>',
        onClick: async () => {
          const currentDate = getCurrentViewedDate(calendar);
          const start = { year: currentDate.year, month: currentDate.month, dayOfMonth: currentDate.dayOfMonth };
          const end = { year, month, dayOfMonth };
          if (compareDays(start, end) > 0) await revealRange(end, start);
          else await revealRange(start, end);
        }
      });
    }
    items.push({
      label: 'CALENDARIA.Common.OpenChronicle',
      icon: '<i class="fas fa-scroll"></i>',
      onClick: () => CALENDARIA.apps.Chronicle.show()
    });
    if (extraItems?.length) items.push(...extraItems);
    if (notes.length > 0) {
      const sortedNotes = [...notes].sort((a, b) => a.name.localeCompare(b.name));
      const shown = sortedNotes.slice(0, TOOLTIP_MAX_NOTES);
      for (const note of shown) {
        const isOwner = note.isOwner;
        const noteIcon = note.system?.icon || 'fas fa-sticky-note';
        const noteColor = note.system?.color || '#4a9eff';
        const iconIsImage = typeof noteIcon === 'string' && !noteIcon.startsWith('fa') && (noteIcon.includes('/') || noteIcon.includes('.'));
        const iconHtml = iconIsImage ? `<img src="${noteIcon}" alt="" style="width: 1rem; height: 1rem; object-fit: contain;">` : `<i class="${noteIcon}" style="color: ${noteColor}"></i>`;
        items.push({ label: note.name, icon: iconHtml, group: 'notes', _noteData: { note, isOwner }, onClick: () => note.sheet.render(true, { mode: isOwner ? 'edit' : 'view' }) });
      }
      const remaining = sortedNotes.length - shown.length;
      if (remaining > 0) {
        items.push({
          label: `+${remaining} ${_loc('CALENDARIA.Common.More')}`,
          icon: '<i class="fas fa-ellipsis-h"></i>',
          group: 'notes',
          onClick: () => NoteViewer.show({ date: { year, month: month + 1, day: dayOfMonth + 1 } })
        });
      }
    }
    return items;
  };
}

/**
 * Escape text content for safe HTML embedding.
 * @param {string} str - Text to escape
 * @returns {string} Escaped text
 */
export function escapeText(str) {
  return (str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Convert HTML to plain text on a single line.
 * @param {string} html - HTML string
 * @returns {string} Plain text
 */
export function plainText(html) {
  const template = document.createElement('template');
  template.innerHTML = html.replace(/<br\b[^>]*>|<\/p>/gi, '$& ');
  return template.content.textContent.replace(/\s+/g, ' ').trim();
}

/**
 * Ask the user to confirm deleting a note.
 * @param {string} name - Note name
 * @returns {Promise<boolean|null>} True when confirmed
 */
export function confirmDeleteNote(name) {
  return foundry.applications.api.DialogV2.confirm({
    classes: ['calendaria'],
    window: { title: 'CALENDARIA.Common.DeleteNote' },
    content: `<p>${_loc('CALENDARIA.ContextMenu.DeleteConfirm', { name: escapeText(name) })}</p>`,
    rejectClose: false,
    modal: true
  });
}

/**
 * Encode HTML for safe use in data-tooltip-html attribute.
 * @param {string} html - HTML string to encode
 * @returns {string} HTML-encoded string (< becomes &lt; etc.)
 */
export function encodeHtmlAttribute(html) {
  return html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Strip secret sections from HTML content for non-GM users.
 * @param {string} html - Raw HTML content
 * @returns {string} Sanitized HTML with secrets removed for non-GMs
 */
export function stripSecrets(html) {
  if (!html || game.user.isGM) return html ?? '';
  const temp = document.createElement('div');
  temp.innerHTML = html;
  temp.querySelectorAll('section.secret:not(.revealed)').forEach((el) => el.remove());
  return temp.innerHTML;
}

/**
 * Create a truncated HTML snippet preserving block-level line breaks.
 * @param {string} html - Raw HTML content
 * @param {number} [maxLength] - Maximum text length (default 120)
 * @returns {string} Truncated HTML snippet or empty string
 */
export function previewSnippet(html, maxLength = 120) {
  if (!html) return '';
  const clean = foundry.utils.cleanHTML(html);
  const container = document.createElement('div');
  container.innerHTML = clean;
  const text = container.textContent || '';
  if (!text.trim()) return '';
  if (text.length <= maxLength) return clean;
  let count = 0;
  const truncate = (node) => {
    for (const child of [...node.childNodes]) {
      if (count >= maxLength) {
        child.remove();
        continue;
      }
      if (child.nodeType === Node.TEXT_NODE) {
        const remaining = maxLength - count;
        if (child.textContent.length > remaining) {
          child.textContent = `${child.textContent.slice(0, remaining)}…`;
          count = maxLength;
        } else {
          count += child.textContent.length;
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        truncate(child);
      }
    }
  };
  truncate(container);
  return container.innerHTML;
}

/**
 * Find festival note info for a specific day using recurrence/conditionTree matching.
 * @param {object[]} notes - All visible note pages
 * @param {number} year - Display year
 * @param {number} month - Month (0-indexed)
 * @param {number} dayOfMonth - Day (0-indexed)
 * @returns {object|null} Festival info or null
 */
export function getFestivalNoteForDay(notes, year, month, dayOfMonth) {
  const targetDate = { year, month, dayOfMonth };
  const fn = notes.find((p) => p.system?.linkedFestival && isRecurringMatch(extractNoteMatchData(p), targetDate));
  if (!fn) return null;
  const matchData = extractNoteMatchData(fn);
  const isStart = isRecurringMatch({ ...matchData, hasDuration: false, duration: 0 }, targetDate);
  const duration = getEffectiveDuration(matchData);
  let isEnd = false;
  if (duration > 0 && !isStart) {
    const potentialStart = addDays(targetDate, -duration);
    isEnd = isRecurringMatch({ ...matchData, hasDuration: false, duration: 0 }, potentialStart);
  }
  const isMiddle = !isStart && !isEnd;
  const showBookends = fn.system?.showBookends || false;
  const name = fn.name || '';
  const descEl = document.createElement('div');
  descEl.innerHTML = foundry.utils.cleanHTML(fn.text?.content || '');
  const description = descEl.textContent || '';
  const color = fn.system?.color || '';
  const icon = fn.system?.icon || '';
  const iconIsImage = typeof icon === 'string' && !icon.startsWith('fa') && (icon.includes('/') || icon.includes('.'));
  const iconType = iconIsImage ? 'image' : 'fontawesome';
  const iconIsSvg = iconIsImage && /\.svg(\?.*)?$/i.test(icon);
  const position = isStart ? 'starting' : isEnd ? 'ending' : null;
  const linked = fn.system?.linkedFestival;
  const countsForWeekday = linked?.countsForWeekday ?? true;
  const effectiveBookends = countsForWeekday ? showBookends : false;
  const effectiveShowVisuals = !effectiveBookends || !isMiddle;
  return {
    note: fn,
    name,
    description,
    color,
    icon,
    iconType,
    iconIsImage,
    iconIsSvg,
    isStart,
    isEnd,
    isMiddle,
    showBookends: effectiveBookends,
    showVisuals: effectiveShowVisuals,
    position,
    countsForWeekday
  };
}

/**
 * Generate HTML tooltip content for a day cell.
 * @param {object} calendar - The calendar
 * @param {number} year - Display year (with yearZero applied)
 * @param {number} month - Month (0-indexed)
 * @param {number} dayOfMonth - Day of month (0-indexed)
 * @param {object} [festival] - Optional festival data
 * @param {string} [festival.name] - Festival name
 * @param {string} [festival.description] - Festival description
 * @param {string} [festival.color] - Festival color
 * @param {string} [festival.position] - 'starting' or 'ending' prefix
 * @param {object|null} [weatherData] - Weather data from getDayWeather
 * @param {object[]} [notes] - Enriched note objects (from enrichNoteForDisplay)
 * @returns {string} HTML tooltip content (HTML-encoded for use in data-tooltip-html attribute)
 */
export function generateDayTooltip(calendar, year, month, dayOfMonth, festival = null, weatherData = null, notes = null) {
  const internalYear = year - (calendar.years?.yearZero ?? 0);
  const displayComponents = { year, month, dayOfMonth, hour: 12, minute: 0, second: 0 };
  const internalComponents = { year: internalYear, month, dayOfMonth, hour: 12, minute: 0, second: 0 };
  const fullDate = formatCustom(calendar, displayComponents, 'Do of MMMM, Y GGGG');
  const zone = WeatherManager.getActiveZone?.(null, game.scenes?.active);
  const season = WeatherManager.applySeasonAlias(calendar.getCurrentSeason?.(internalComponents), zone);
  const seasonName = season ? _loc(season.name) : null;
  const sunriseHour = calendar.sunrise?.(internalComponents, zone) ?? 6;
  const sunsetHour = calendar.sunset?.(internalComponents, zone) ?? 18;
  const formatTime = (hours) => {
    let h = Math.floor(hours);
    let m = Math.round((hours - h) * 60);
    if (m === 60) {
      m = 0;
      h += 1;
    }
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
  };
  const rows = [];
  rows.push(`<div class="date"><strong>${escapeText(fullDate)}</strong></div>`);
  const namedDay = calendar.getCurrentDayName?.(internalComponents);
  if (namedDay?.dayName) rows.push(`<div class="named-day">${escapeText(namedDay.dayName)}</div>`);
  if (festival?.name) {
    const colorStyle = festival.color ? ` style="color: ${festival.color}"` : '';
    const prefix = festival.position ? `${_loc(`CALENDARIA.Note.Festival.${festival.position === 'starting' ? 'Starting' : 'Ending'}`)}: ` : '';
    let festivalText = prefix + escapeText(festival.name);
    if (festival.description) festivalText += `: ${escapeText(festival.description)}`;
    rows.push(`<div class="festival"${colorStyle}><em>${festivalText}</em></div>`);
  }
  if (seasonName) rows.push(`<div class="season">${escapeText(seasonName)}</div>`);
  rows.push(`<div class="sun"><i class="fas fa-sun"></i> ${formatTime(sunriseHour)} <i class="fas fa-moon"></i> ${formatTime(sunsetHour)}</div>`);
  if (weatherData) {
    const prefix = weatherData.isForecast ? `${_loc('CALENDARIA.Weather.Forecast')}: ` : '';
    const tempStr = weatherData.temperature != null ? ` ${weatherData.isForecast && weatherData.isVaried ? '~' : ''}${WeatherManager.formatTemperature(weatherData.temperature)}` : '';
    rows.push(`<div class="weather"><i class="fas ${weatherData.icon}" style="color:${weatherData.color}"></i> ${prefix}${escapeText(weatherData.label)}${tempStr}</div>`);
  }
  const eqCalendars = game.settings.get(MODULE.ID, SETTINGS.EQUIVALENT_DATE_CALENDARS);
  if (eqCalendars.size) {
    const activeId = CalendarRegistry.getActiveId();
    const now = game.time.components;
    const equivalents = getEquivalentDates({ year, month, dayOfMonth, hour: now.hour, minute: now.minute, second: now.second }, activeId, [...eqCalendars]);
    if (equivalents.length) {
      const eqRows = equivalents.map((eq) => `<div class="equivalent-date"><i class="fas fa-calendar-alt"></i> ${escapeText(eq.calendarName)}: ${escapeText(eq.formatted)}</div>`);
      rows.push(`<div class="equivalent-dates">${eqRows.join('')}</div>`);
    }
  }
  if (notes?.length) {
    const festivalNotes = notes.filter((n) => n.isFestival);
    const regularNotes = notes.filter((n) => !n.isFestival);
    const noteRows = [];
    const noteIconHtml = (n) => {
      const icon = n.icon ?? '';
      const iconIsImage = typeof icon === 'string' && !icon.startsWith('fa') && (icon.includes('/') || icon.includes('.'));
      if (iconIsImage) return `<img class="tooltip-note-icon" src="${icon}" alt="">`;
      return `<i class="${icon || 'fas fa-sticky-note'} tooltip-note-icon" style="color: ${n.color}"></i>`;
    };
    for (const n of festivalNotes) noteRows.push(`<div class="tooltip-note festival" style="color: ${n.color}">${noteIconHtml(n)} ${escapeText(n.name)}</div>`);
    const shown = regularNotes.slice(0, TOOLTIP_MAX_NOTES - festivalNotes.length);
    for (const n of shown) noteRows.push(`<div class="tooltip-note">${noteIconHtml(n)} ${escapeText(n.name)}</div>`);
    const remaining = notes.length - festivalNotes.length - shown.length;
    if (remaining > 0) noteRows.push(`<div class="tooltip-note more">+${remaining} ${_loc('CALENDARIA.Common.More')}</div>`);
    rows.push(`<div class="tooltip-notes">${noteRows.join('')}</div>`);
  }
  const rawHtml = `<div class="calendaria"><div class="day-tooltip">${rows.join('')}</div></div>`;
  return encodeHtmlAttribute(rawHtml);
}

/**
 * Get equivalent date HTML tooltip for a given display date.
 * @param {number} year - Display year (with yearZero)
 * @param {number} month - Month index (0-indexed)
 * @param {number} dayOfMonth - Day of month (0-indexed)
 * @returns {string} HTML string for tooltip, or empty string
 */
export function getEquivalentDateTooltip(year, month, dayOfMonth) {
  const eqCalendars = game.settings.get(MODULE.ID, SETTINGS.EQUIVALENT_DATE_CALENDARS);
  if (!eqCalendars.size) return '';
  const activeId = CalendarRegistry.getActiveId();
  const now = game.time.components;
  const equivalents = getEquivalentDates({ year, month, dayOfMonth, hour: now.hour, minute: now.minute, second: now.second }, activeId, [...eqCalendars]);
  if (!equivalents.length) return '';
  const eqRows = equivalents.map((eq) => `<div class="equivalent-date"><i class="fas fa-calendar-alt"></i> ${escapeText(eq.calendarName)}: ${escapeText(eq.formatted)}</div>`);
  return encodeHtmlAttribute(`<div class="calendaria"><div class="day-tooltip"><div class="equivalent-dates">${eqRows.join('')}</div></div></div>`);
}

/**
 * Set up a context menu for day cells.
 * @param {HTMLElement} container - The container element
 * @param {string} selector - CSS selector for day cells
 * @param {object} calendar - The calendar
 * @param {object} [options] - Additional options
 * @param {Function} [options.onSetDate] - Callback after setting date
 * @param {Function} [options.onCreateNote] - Callback after creating note
 * @param {object[]} [options.extraItems] - Additional context menu items to append
 * @returns {ContextMenu} The created context menu
 */
export function setupDayContextMenu(container, selector, calendar, options = {}) {
  const itemsGenerator = getDayContextMenuItems({ calendar, ...options });
  let currentItems = [];
  activeDayContextMenu = new ContextMenu(container, selector, [], {
    fixed: true,
    jQuery: false,
    onOpen: (target) => {
      currentItems = itemsGenerator(target);
      ui.context.menuItems = currentItems;
      setTimeout(() => {
        const menu = container.ownerDocument.getElementById('context-menu');
        menu?.classList.add('calendaria');
        if (!menu) return;
        const menuItems = menu.querySelectorAll('.context-item');
        menuItems.forEach((li, idx) => {
          const item = currentItems[idx];
          if (!item?._noteData) return;
          const { note, isOwner } = item._noteData;
          const nameSpan = li.querySelector('span:not(.note-row)');
          if (!nameSpan) return;
          nameSpan.classList.add('note-row');
          nameSpan.innerHTML = `<span class="note-name">${escapeText(note.name)}</span>`;
          if (isOwner) {
            const actions = document.createElement('span');
            actions.className = 'note-actions';
            actions.innerHTML = `<i class="fas fa-pen-to-square" data-action="edit" data-tooltip="${_loc('ATLAS.Common.Edit')}"></i><i class="fas fa-trash" data-action="delete" data-tooltip="${_loc('ATLAS.Common.Delete')}"></i>`;
            nameSpan.appendChild(actions);
            actions.addEventListener('click', async (e) => {
              e.stopPropagation();
              const action = e.target.closest('[data-action]')?.dataset?.action;
              if (action === 'edit') {
                note.sheet.render(true, { mode: 'edit', forceMode: 'edit' });
                ui.context?.close();
              } else if (action === 'delete') {
                ui.context?.close();
                const confirmed = await confirmDeleteNote(note.name);
                if (confirmed) {
                  const journal = note.parent;
                  if (journal.pages.size === 1) await journal.delete();
                  else await note.delete();
                }
              }
            });
          }
        });
      }, 220);
    }
  });
  return activeDayContextMenu;
}

/**
 * Size a detached app's browser window to the app.
 * @param {object} app - Application instance
 * @param {object} [size] - Fixed width and height to restore on the app
 */
export function fitDetachedWindow(app, size = {}) {
  if (!app.window.windowId) return;
  const view = app.element.ownerDocument.defaultView;
  const fixed = ['width', 'height'].filter((key) => Number.isFinite(size[key]));
  Object.assign(app.element.style, { maxWidth: '', maxHeight: '' });
  for (const key of fixed) app.element.style[key] = `${size[key]}px`;
  const { right, bottom } = app.element.getBoundingClientRect();
  if (fixed.length) view.addEventListener('resize', () => app.setPosition(size), { once: true });
  view.resizeBy(Math.ceil(right) - view.innerWidth, Math.ceil(bottom) - view.innerHeight);
}

/**
 * Detach an app into its own browser window and size that window to the app.
 * @param {object} app - Application instance
 */
async function detachAndFit(app) {
  const { width, height } = app.position;
  await app.detachWindow();
  for (let attempt = 0; attempt < 40 && !app.window.windowId; attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
  fitDetachedWindow(app, { width, height });
}

/**
 * Build the context menu entries that move an app to its own browser window and back.
 * @param {object} app - Application instance
 * @returns {object[]} ContextMenuEntry objects
 */
export function buildDetachMenuItems(app) {
  return [
    { label: 'APPLICATION.ACTIONS.Detach', icon: '<i class="fa-solid fa-arrow-up-right-from-square"></i>', visible: () => app._canDetach(), onClick: () => detachAndFit(app) },
    { label: 'APPLICATION.ACTIONS.Attach', icon: '<i class="fa-solid fa-arrow-down-to-square"></i>', visible: () => app._canAttach(), onClick: () => app.attachWindow() }
  ];
}

/**
 * Build the "Open" context menu entry that spawns a fixed submenu with all 6 apps.
 * @returns {object} A ContextMenuEntry object
 */
export function buildOpenAppsMenuItem() {
  return {
    label: 'CALENDARIA.Common.Open',
    icon: '<i class="fas fa-arrow-right"></i>',
    onClick: (event) => {
      const parentMenu = ui.context;
      const { body } = event.target.ownerDocument;
      const anchor = event.target.closest('.context-item')?.getBoundingClientRect();
      // Keep the parent menu open beside the submenu; it closes with the submenu.
      if (parentMenu) {
        parentMenu.close = async () => {
          delete parentMenu.close;
        };
      }
      const subItems = [
        { label: 'CALENDARIA.Common.BigCal', icon: '<i class="fas fa-calendar-days"></i>', onClick: () => BigCal.show(), canView: canViewBigCal },
        { label: 'CALENDARIA.Common.MiniCal', icon: '<i class="fas fa-calendar-alt"></i>', onClick: () => MiniCal.show(), canView: canViewMiniCal },
        { label: 'CALENDARIA.SettingsPanel.Tab.HUD', icon: '<i class="fas fa-layer-group"></i>', onClick: () => HUD.show(), canView: canViewHUD },
        { label: 'CALENDARIA.Common.TimeKeeper', icon: '<i class="fas fa-clock"></i>', onClick: () => TimeKeeper.show(), canView: canViewTimeKeeper },
        { label: 'CALENDARIA.Common.StopWatch', icon: '<i class="fas fa-stopwatch"></i>', onClick: () => Stopwatch.show(), canView: canViewStopwatch },
        { label: 'CALENDARIA.SettingsPanel.Tab.SunDial', icon: '<i class="fas fa-sun"></i>', onClick: () => SunDial.show(), canView: canViewSunDial },
        { label: 'CALENDARIA.Chronicle.Title', icon: '<i class="fas fa-scroll"></i>', onClick: () => CALENDARIA.apps.Chronicle.show(), canView: canViewChronicle }
      ].filter((item) => item.canView());
      const subMenu = new ContextMenu(body, '.calendaria-open-submenu-no-match', subItems, { fixed: true, jQuery: false, onClose: () => parentMenu?.close() });
      requestAnimationFrame(async () => {
        await subMenu.render(body, { event: { clientX: anchor?.right ?? event.clientX, clientY: anchor?.top ?? event.clientY } });
        ui.context = subMenu;
      });
    }
  };
}

/**
 * Resolve the column-0 weekday index (display rotation) for the calendar grid.
 * Returns the index within `weekdaysArray` of the weekday whose keyed-object id matches
 * `years.weekStartWeekdayId`. Returns 0 when unset or unmatched (no rotation).
 * @param {object} calendar - Calendar instance
 * @returns {number} Weekday index in 0..daysInWeek-1
 */
export function getWeekStartIndex(calendar) {
  if (calendar?.weekCycle) return 0;
  const id = calendar?.years?.weekStartWeekdayId;
  if (!id) return 0;
  const keys = Object.keys(calendar?.days?.values ?? {});
  const idx = keys.indexOf(id);
  return idx >= 0 ? idx : 0;
}

/**
 * Compute leading days from the previous month to fill the first week row of a calendar grid.
 * @param {object} calendar - Calendar instance
 * @param {number} year - Display year (with yearZero applied)
 * @param {number} month - Month index (0-based)
 * @param {number} startDayOfWeek - Starting weekday index for this month
 * @returns {Array<{day: number, dayOfMonth: number, year: number, month: number, isFromOtherMonth: boolean}>} Leading day objects
 */
export function getLeadingDays(calendar, year, month, startDayOfWeek) {
  if (startDayOfWeek <= 0) return [];
  const yearZero = calendar.years?.yearZero ?? 0;
  const totalMonths = calendar.monthsArray.length;
  const prevDays = [];
  let remainingSlots = startDayOfWeek;
  let checkMonth = month === 0 ? totalMonths - 1 : month - 1;
  let checkYear = month === 0 ? year - 1 : year;
  let checkDay = calendar.getDaysInMonth(checkMonth, checkYear - yearZero);
  while (remainingSlots > 0 && checkDay > 0) {
    const isIntercalaryMonth = calendar.monthsArray[checkMonth]?.type === 'intercalary';
    const festivalDay = calendar.findFestivalDay({ year: checkYear - yearZero, month: checkMonth, dayOfMonth: checkDay - 1 });
    if (!isIntercalaryMonth && festivalDay?.countsForWeekday !== false) {
      prevDays.unshift({ day: checkDay, dayOfMonth: checkDay - 1, year: checkYear, month: checkMonth, isFromOtherMonth: true });
      remainingSlots--;
    }
    checkDay--;
    if (checkDay < 1 && remainingSlots > 0) {
      checkMonth = checkMonth === 0 ? totalMonths - 1 : checkMonth - 1;
      if (checkMonth === totalMonths - 1) checkYear--;
      checkDay = calendar.getDaysInMonth(checkMonth, checkYear - yearZero);
    }
  }
  return prevDays;
}

/**
 * Number of days a date picker offers for a month, or for the year on a monthless calendar.
 * @param {object} calendar - Calendar instance
 * @param {number} year - Display year
 * @param {number} month - Month index (0-based)
 * @returns {number} Day count
 */
export function getDatePickerDayCount(calendar, year, month) {
  const internalYear = year - (calendar.years?.yearZero ?? 0);
  return (calendar.isMonthless ? calendar.getDaysInYear(internalYear) : calendar.getDaysInMonth(month, internalYear)) || 30;
}

/**
 * Keep the day list of a rendered date picker partial in step with its month and year.
 * @param {HTMLElement} html - Element containing the date picker partial
 * @param {object} calendar - Calendar instance
 */
export function bindDatePickerDays(html, calendar) {
  const monthSelect = html.querySelector('#month-select');
  const daySelect = html.querySelector('#day-select');
  const yearInput = html.querySelector('[name="year"]');
  if (!daySelect || !yearInput) return;
  const refreshDays = () => {
    const dayCount = getDatePickerDayCount(calendar, parseInt(yearInput.value), parseInt(monthSelect?.value ?? 0));
    const keptDay = Math.min(parseInt(daySelect.value) || 1, dayCount);
    daySelect.innerHTML = Array.from({ length: dayCount }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
    daySelect.value = String(keptDay);
  };
  monthSelect?.addEventListener('change', refreshDays);
  yearInput.addEventListener('change', refreshDays);
}

/**
 * Whether a date takes a weekday slot.
 * @param {object} calendar - Calendar instance
 * @param {{year: number, month: number, dayOfMonth: number}} date - Date with display year
 * @returns {boolean} False for intercalary months and non-weekday festivals
 */
export function isCountingDay(calendar, date) {
  return calendar.isCountingDay({ year: date.year - (calendar.years?.yearZero ?? 0), month: date.month, dayOfMonth: date.dayOfMonth });
}

/**
 * Step to the adjacent day that takes a weekday slot.
 * @param {object} calendar - Calendar instance
 * @param {{year: number, month: number, dayOfMonth: number}} date - Date with display year
 * @param {number} dir - 1 for the next day, -1 for the previous
 * @returns {{year: number, month: number, dayOfMonth: number}} Adjacent counting day
 */
export function stepCountingDay(calendar, date, dir) {
  const yearZero = calendar.years?.yearZero ?? 0;
  const monthCount = calendar.monthsArray.length;
  let { year, month, dayOfMonth } = date;
  for (let guard = 0; guard < 1000; guard++) {
    dayOfMonth += dir;
    if (dayOfMonth < 0 || dayOfMonth >= calendar.getDaysInMonth(month, year - yearZero)) {
      month += dir;
      if (month < 0) {
        month = monthCount - 1;
        year--;
      } else if (month >= monthCount) {
        month = 0;
        year++;
      }
      const daysInMonth = calendar.getDaysInMonth(month, year - yearZero);
      dayOfMonth = dir > 0 ? 0 : daysInMonth - 1;
      if (!daysInMonth) {
        dayOfMonth = dir > 0 ? -1 : 0;
        continue;
      }
    }
    if (isCountingDay(calendar, { year, month, dayOfMonth })) break;
  }
  return { year, month, dayOfMonth };
}

/**
 * Collect the counting days that share a week with a date.
 * @param {object} calendar - Calendar instance
 * @param {{year: number, month: number, dayOfMonth: number}} date - Date with display year; a day without a weekday resolves to the next counting day
 * @returns {Array<{year: number, month: number, dayOfMonth: number, weekday: number}>} Days of the cycle row, or of the run of consecutive weekdays
 */
export function getWeekRun(calendar, date) {
  const yearZero = calendar.years?.yearZero ?? 0;
  const daysInWeek = calendar.daysInWeek;
  const weekStartIdx = getWeekStartIndex(calendar);
  const describe = (d) => {
    const internal = { year: d.year - yearZero, month: d.month, dayOfMonth: d.dayOfMonth };
    const weekday = calendar._computeDayOfWeek(internal);
    return { year: d.year, month: d.month, dayOfMonth: d.dayOfMonth, weekday, column: (weekday - weekStartIdx + daysInWeek) % daysInWeek, row: calendar.weekIndexSinceEpoch?.(internal) ?? null };
  };
  const sameWeek = (earlier, later) => (earlier.row != null ? earlier.row === later.row : earlier.column < later.column);
  const run = [describe(isCountingDay(calendar, date) ? date : stepCountingDay(calendar, date, 1))];
  for (let prev = describe(stepCountingDay(calendar, run[0], -1)); run.length < daysInWeek && sameWeek(prev, run[0]); prev = describe(stepCountingDay(calendar, prev, -1))) run.unshift(prev);
  for (let next = describe(stepCountingDay(calendar, run.at(-1), 1)); run.length < daysInWeek && sameWeek(run.at(-1), next); next = describe(stepCountingDay(calendar, next, 1))) run.push(next);
  return run;
}

/**
 * Build a per-day grid plan for a month on a calendar with an active week cycle.
 * @param {object} calendar - Calendar instance
 * @param {number} year - Display year (with yearZero applied)
 * @param {number} month - Month index (0-based)
 * @returns {{rows: Array<Array<number|null>>, colByDay: Map<number, number>}|null} Grid rows of dayOfMonth values (null = void cell), or null when no cycle is active
 */
export function buildCycleMonthPlan(calendar, year, month) {
  if (!calendar?._computeCyclePosition || !calendar.weekCycle || calendar.isMonthless) return null;
  const yearZero = calendar.years?.yearZero ?? 0;
  const internalYear = year - yearZero;
  const daysInMonth = calendar.getDaysInMonth(month, internalYear);
  const daysInWeek = calendar.daysInWeek;
  const rows = [];
  const colByDay = new Map();
  if (calendar.monthsArray[month]?.type === 'intercalary') {
    for (let d = 0; d < daysInMonth; d++) {
      if (d % daysInWeek === 0) rows.push(new Array(daysInWeek).fill(null));
      rows.at(-1)[d % daysInWeek] = d;
      colByDay.set(d, d % daysInWeek);
    }
    return { rows, colByDay };
  }
  let currentRow = null;
  let prev = null;
  for (let d = 0; d < daysInMonth; d++) {
    const festivalDay = calendar.findFestivalDay({ year: internalYear, month, dayOfMonth: d });
    if (festivalDay?.countsForWeekday === false) continue;
    const pos = calendar._computeCyclePosition({ year: internalYear, month, dayOfMonth: d });
    if (!pos) return null;
    if (!currentRow || pos.cycleRow !== prev.cycleRow || pos.posInRow <= prev.posInRow) {
      currentRow = new Array(daysInWeek).fill(null);
      rows.push(currentRow);
    }
    currentRow[pos.weekdayIndex] = d;
    colByDay.set(d, pos.weekdayIndex);
    prev = pos;
  }
  return { rows, colByDay };
}
