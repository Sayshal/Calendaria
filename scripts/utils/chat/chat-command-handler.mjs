import { CalendarManager } from '../../calendar/_module.mjs';
import { MODULE, SETTINGS, SOCKET_TYPES } from '../../constants.mjs';
import { NoteManager } from '../../notes/_module.mjs';
import { WeatherManager } from '../../weather/_module.mjs';
import { PRESET_FORMATTERS, formatCustom, resolveFormatString } from '../formatting/format-utils.mjs';
import { isMoonVisible } from '../formatting/moon-utils.mjs';
import { canAddNotes, canViewWeatherForecast } from '../permissions.mjs';
import { CalendariaSocket } from '../socket.mjs';
import { escapeText } from '../ui/calendar-view-utils.mjs';

/** Time unit aliases mapping to component fields. */
const TIME_UNIT_MAP = {
  second: 'second',
  seconds: 'second',
  secs: 'second',
  sec: 'second',
  s: 'second',
  round: 'round',
  rounds: 'round',
  rd: 'round',
  minute: 'minute',
  minutes: 'minute',
  mins: 'minute',
  min: 'minute',
  m: 'minute',
  hour: 'hour',
  hours: 'hour',
  hrs: 'hour',
  hr: 'hour',
  h: 'hour',
  day: 'day',
  days: 'day',
  d: 'day',
  week: 'week',
  weeks: 'week',
  w: 'week',
  month: 'month',
  months: 'month',
  mo: 'month',
  year: 'year',
  years: 'year',
  yrs: 'year',
  yr: 'year',
  y: 'year'
};

/**
 * Format hours as HH:MM string.
 * @param {number} hours - Decimal hours
 * @returns {string} Formatted time string
 */
function formatHours(hours) {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Format date/time using preset or custom format string.
 * @param {object|null} components - Time components (0-indexed month/dayOfMonth, display year) or null for current
 * @param {string} formatOrPreset - Preset name or custom format string
 * @returns {string} Formatted string
 */
function formatDate(components, formatOrPreset) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return '';
  const formatted = components || { ...game.time.components, year: game.time.components.year + (calendar.years?.yearZero ?? 0) };
  if (PRESET_FORMATTERS[formatOrPreset]) return PRESET_FORMATTERS[formatOrPreset](calendar, formatted);
  const formatStr = resolveFormatString(formatOrPreset);
  return formatCustom(calendar, formatted, formatStr);
}

/**
 * Get current date/time components (0-indexed month/dayOfMonth, display year with yearZero).
 * @returns {object} Current time components
 */
function getCurrentDateTime() {
  const components = game.time.components;
  const calendar = CalendarManager.getActiveCalendar();
  const yearZero = calendar?.years?.yearZero ?? 0;
  return { ...components, year: components.year + yearZero };
}

/**
 * Get current season from the active calendar.
 * @returns {object|null} Season data
 */
function getCurrentSeason() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar?.seasons) return null;
  const raw = calendar.getCurrentSeason() ?? null;
  return WeatherManager.applySeasonAlias(raw, WeatherManager.getActiveZone(null, game.scenes?.active));
}

/**
 * Get sunrise time in decimal hours.
 * @returns {number|null} Sunrise hours
 */
function getSunrise() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const zone = WeatherManager.getActiveZone?.(null, game.scenes?.active);
  return calendar.sunrise(undefined, zone);
}

/**
 * Get sunset time in decimal hours.
 * @returns {number|null} Sunset hours
 */
function getSunset() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const zone = WeatherManager.getActiveZone?.(null, game.scenes?.active);
  return calendar.sunset(undefined, zone);
}

/**
 * Get current weekday information.
 * @returns {object|null} Weekday data
 */
function getCurrentWeekday() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const weekdayInfo = calendar.getWeekdayForDate?.();
  if (!weekdayInfo) return null;
  return { index: weekdayInfo.index, name: weekdayInfo.name || '', abbreviation: weekdayInfo.abbreviation || '', isRestDay: weekdayInfo.isRestDay || false };
}

// ─── Command Handlers ──────────────────────────────────────────────────────────

/**
 * /date — format and return current date.
 * @param {string} formatStr - Format preset or custom string
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdDate(formatStr) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const formatted = formatDate(null, formatStr || 'dateLong');
  return { content: escapeText(formatted) };
}

/**
 * /time — format and return current time.
 * @param {string} formatStr - Format preset or custom string
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdTime(formatStr) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const formatted = formatDate(null, formatStr || 'time24');
  return { content: escapeText(formatted) };
}

/**
 * /datetime — format and return date+time.
 * @param {string} formatStr - Format preset or custom string
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdDateTime(formatStr) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const formatted = formatDate(null, formatStr || 'datetime24');
  return { content: escapeText(formatted) };
}

/**
 * /note — create a quick note.
 * @param {string} args - Note title and optional description
 * @returns {Promise<{content: string, denied: (boolean|undefined)}|null>} Null if no calendar or no title
 */
export async function cmdNote(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  if (!args) return null;
  if (!canAddNotes()) {
    ui.notifications.warn('CALENDARIA.Permissions.NoAccess', { localize: true });
    return { content: '', denied: true };
  }
  const quotedMatch = args.match(/^"([^"]+)"(?:\s+"([^"]*)")?/);
  const title = quotedMatch ? quotedMatch[1] : args.trim();
  const description = quotedMatch?.[2] || '';
  if (!title) return null;
  const dt = getCurrentDateTime();
  const noteData = {
    startDate: { year: dt.year, month: dt.month, dayOfMonth: dt.dayOfMonth, hour: dt.hour, minute: dt.minute },
    allDay: false,
    visibility: 'visible'
  };
  const page = await NoteManager.createNote({ name: title, content: escapeText(description), noteData, openSheet: 'edit' });
  if (page) ATLAS.log(3, `Created note via chat: ${title}`);
  return { content: '' };
}

/**
 * /weather — get current or historical weather info.
 * @param {string} args - Optional date as "year month day"
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdWeather(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  if (args) {
    const match = args.match(/^(\d+)\s+(\d+)\s+(\d+)$/);
    if (!match) return { content: _loc('CALENDARIA.ChatCommand.InvalidDateFormat'), error: true };
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1;
    const day = parseInt(match[3], 10) - 1;
    const yearZero = calendar.years?.yearZero ?? 0;
    const weather = WeatherManager.getWeatherForDate(year - yearZero, month, day);
    if (!weather) return { content: _loc('CALENDARIA.ChatCommand.NoWeatherForDate', { date: `${match[1]}/${match[2]}/${match[3]}` }) };
    const tempStr = weather.temperature != null ? ` (${WeatherManager.formatTemperature(weather.temperature)})` : '';
    const windStr = weather.wind?.speed > 0 ? ` · ${WeatherManager.getWindSpeedLabel(weather.wind.speed)}` : '';
    return { content: `<i class="fas ${weather.icon}" style="color:${weather.color}"></i> <strong>${match[1]}/${match[2]}/${match[3]}</strong> — ${_loc(weather.label)}${tempStr}${windStr}` };
  }
  const weather = WeatherManager.getCurrentWeather();
  if (!weather) return { content: _loc('CALENDARIA.ChatCommand.NoWeather') };
  const temp = WeatherManager.getTemperature();
  const tempStr = temp != null ? ` (${WeatherManager.formatTemperature(temp)})` : '';
  return { content: `<i class="${weather.icon || 'fas fa-cloud'}"></i> ${_loc(weather.label)}${tempStr}` };
}

/**
 * /moon — get moon phase(s).
 * @param {string} args - Optional moon index
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdMoon(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const moons = calendar.moonsArray;
  if (!moons?.length) return { content: _loc('CALENDARIA.Common.NoMoonsConfigured') };
  const moonIndex = args ? parseInt(args, 10) : null;
  if (moonIndex !== null && !isNaN(moonIndex)) {
    const moon = moons[moonIndex];
    const phase = calendar.getMoonPhase(moonIndex);
    if (!moon || !isMoonVisible(moon) || !phase) return { content: _loc('CALENDARIA.Common.NoMoonsConfigured') };
    const icon = phase.icon ? `<img src="${phase.icon}" style="height:1.2em;vertical-align:middle;margin-right:0.25rem;">` : '';
    return { content: `${icon}<strong>${_loc(moon.name)}:</strong> ${phase.subPhaseName || _loc(phase.name)}` };
  }
  const lines = moons
    .map((moon, index) => {
      if (!isMoonVisible(moon)) return null;
      const phase = calendar.getMoonPhase(index);
      if (!phase) return null;
      const icon = phase.icon ? `<img src="${phase.icon}" style="height:1.2em;vertical-align:middle;margin-right:0.25rem;">` : '';
      return `${icon}<strong>${_loc(moon.name)}:</strong> ${phase.subPhaseName || _loc(phase.name)}`;
    })
    .filter(Boolean);
  if (!lines.length) return { content: _loc('CALENDARIA.Common.NoMoonsConfigured') };
  return { content: lines.join('<br>') };
}

/**
 * /season — get current season.
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdSeason() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const season = getCurrentSeason();
  if (!season) return { content: _loc('CALENDARIA.ChatCommand.NoSeason') };
  const icon = season.icon ? `<i class="${season.icon}"></i> ` : '';
  return { content: `${icon}${_loc(season.name)}` };
}

/**
 * /today — get today's notes.
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdToday() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const dt = getCurrentDateTime();
  const notes = NoteManager.getNotesForDate(dt.year, dt.month, dt.dayOfMonth);
  if (!notes?.length) return { content: _loc('CALENDARIA.ChatCommand.NoNotesToday') };
  const lines = notes.map((n) => {
    const time = n.flagData.allDay ? '' : ` (${String(n.flagData.startDate.hour).padStart(2, '0')}:${String(n.flagData.startDate.minute).padStart(2, '0')})`;
    return `• ${escapeText(n.name)}${time}`;
  });
  return { content: `<strong>${_loc('CALENDARIA.ChatCommand.TodayHeader')}</strong><br>${lines.join('<br>')}` };
}

/**
 * /sunrise — get sunrise time.
 * @param {string} formatStr - Format preset or custom string
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdSunrise(formatStr) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const sunrise = getSunrise();
  if (sunrise == null) return { content: _loc('CALENDARIA.ChatCommand.NoSunData') };
  const dt = getCurrentDateTime();
  const h = Math.floor(sunrise);
  const m = Math.round((sunrise - h) * 60);
  const components = { ...dt, hour: h, minute: m, second: 0 };
  const formatted = formatDate(components, formatStr || 'time24');
  return { content: `<i class="fas fa-sun"></i> ${_loc('CALENDARIA.Common.Sunrise')}: ${escapeText(formatted)}` };
}

/**
 * /sunset — get sunset time.
 * @param {string} formatStr - Format preset or custom string
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdSunset(formatStr) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const sunset = getSunset();
  if (sunset == null) return { content: _loc('CALENDARIA.ChatCommand.NoSunData') };
  const dt = getCurrentDateTime();
  const h = Math.floor(sunset);
  const m = Math.round((sunset - h) * 60);
  const components = { ...dt, hour: h, minute: m, second: 0 };
  const formatted = formatDate(components, formatStr || 'time24');
  return { content: `<i class="fas fa-moon"></i> ${_loc('CALENDARIA.Common.Sunset')}: ${escapeText(formatted)}` };
}

/**
 * /advance — advance time by specified amount.
 * @param {string} args - Time amount and unit (e.g., "2 hours", "1 week cinematic=true")
 * @returns {Promise<{ content: string }|null>} Null if no calendar or invalid input
 */
export async function cmdAdvance(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const match = args?.trim().match(/^(-?\d+)\s*(\w+)(?:\s+cinematic=(true|false))?$/i);
  if (!match) return { content: _loc('CALENDARIA.ChatCommand.InvalidTimeFormat'), error: true };
  const value = parseInt(match[1], 10);
  const unitInput = match[2].toLowerCase();
  const baseUnit = TIME_UNIT_MAP[unitInput];
  if (!baseUnit) return { content: _loc('CALENDARIA.ChatCommand.InvalidTimeFormat'), error: true };
  const cinematicOverride = match[3] ? match[3].toLowerCase() === 'true' : null;
  const dt = getCurrentDateTime();
  const secondsPerRound = calendar.secondsPerRound ?? 6;
  const yearZero = calendar.years?.yearZero ?? 0;
  const weekDelta = baseUnit === 'week' ? calendar.weekStepDays({ year: dt.year - yearZero, month: dt.month, dayOfMonth: dt.dayOfMonth }, value) : 0;
  const updates = {
    second: { second: (dt.second ?? 0) + value },
    round: { second: (dt.second ?? 0) + value * secondsPerRound },
    minute: { minute: dt.minute + value },
    hour: { hour: dt.hour + value },
    day: { dayOfMonth: dt.dayOfMonth + value },
    week: { dayOfMonth: dt.dayOfMonth + weekDelta },
    month: { month: dt.month + value },
    year: { year: dt.year + value }
  };
  const components = { ...dt, ...updates[baseUnit] };
  components.year -= yearZero;
  if (!game.user.isGM) {
    CalendariaSocket.emit(SOCKET_TYPES.TIME_REQUEST, { action: 'set', components, cinematicOverride });
  } else {
    const { CinematicOverlay } = await import('../../applications/_module.mjs');
    const targetSeconds = calendar.componentsToTime(components);
    const timeDelta = targetSeconds - game.time.worldTime;
    if (cinematicOverride === true) await CinematicOverlay.triggerFromAdvance(timeDelta);
    else if (cinematicOverride === false) await game.time.advance(timeDelta);
    else await CinematicOverlay.gatedAdvance(timeDelta);
  }
  ATLAS.log(3, `Advanced time by ${value} ${unitInput}`);
  return { content: _loc('CALENDARIA.ChatCommand.TimeAdvanced', { value, unit: unitInput }) };
}

/**
 * /setdate — set date to specific values.
 * @param {string} args - Year month day
 * @returns {Promise<{ content: string }|null>} Null if no calendar or invalid input
 */
export async function cmdSetDate(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const match = args?.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
  if (!match) return { content: _loc('CALENDARIA.ChatCommand.InvalidDateFormat'), error: true };
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1;
  const dayOfMonth = parseInt(match[3], 10) - 1;
  if (!game.user.isGM) CalendariaSocket.emit(SOCKET_TYPES.TIME_REQUEST, { action: 'jump', date: { year, month, dayOfMonth } });
  else await calendar.jumpToDate({ year, month, dayOfMonth });
  ATLAS.log(3, `Set date to ${year}-${month + 1}-${dayOfMonth + 1}`);
  return { content: _loc('CALENDARIA.ChatCommand.DateSet') };
}

/**
 * /settime — set time to specific values.
 * @param {string} args - Hour minute [second]
 * @returns {Promise<{ content: string }|null>} Null if no calendar or invalid input
 */
export async function cmdSetTime(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const match = args?.trim().match(/^(\d+)\s+(\d+)(?:\s+(\d+))?$/);
  if (!match) return { content: _loc('CALENDARIA.ChatCommand.InvalidTimeFormat'), error: true };
  const hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  const second = match[3] ? parseInt(match[3], 10) : 0;
  const dt = getCurrentDateTime();
  const yearZero = calendar.years?.yearZero ?? 0;
  const components = { ...dt, hour, minute, second, year: dt.year - yearZero };
  if (!game.user.isGM) CalendariaSocket.emit(SOCKET_TYPES.TIME_REQUEST, { action: 'set', components });
  else await game.time.set(components);
  ATLAS.log(3, `Set time to ${hour}:${minute}:${second}`);
  return { content: _loc('CALENDARIA.ChatCommand.TimeSet') };
}

/**
 * /calendar — show active calendar summary.
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdCalendar() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const lines = [];
  lines.push(`<strong>${_loc('CALENDARIA.Common.Date')}:</strong> ${formatDate(null, 'dateLong')}`);
  lines.push(`<strong>${_loc('ATLAS.Common.Time')}:</strong> ${formatDate(null, 'time24')}`);
  const season = getCurrentSeason();
  if (season) lines.push(`<strong>${_loc('CALENDARIA.Common.Season')}:</strong> ${_loc(season.name)}`);
  const weather = WeatherManager.getCurrentWeather();
  if (weather) {
    const temp = WeatherManager.getTemperature();
    const tempStr = temp != null ? ` (${WeatherManager.formatTemperature(temp)})` : '';
    lines.push(`<strong>${_loc('CALENDARIA.Common.Weather')}:</strong> <i class="${weather.icon || 'fas fa-cloud'}"></i> ${_loc(weather.label)}${tempStr}`);
  }
  const calMoons = calendar.moonsArray;
  if (calMoons?.length) {
    const moonStrs = calMoons
      .map((moon, index) => {
        if (!isMoonVisible(moon)) return null;
        const phase = calendar.getMoonPhase(index);
        return phase ? `${_loc(moon.name)}: ${phase.subPhaseName || _loc(phase.name)}` : null;
      })
      .filter(Boolean);
    if (moonStrs.length) lines.push(`<strong>${_loc('CALENDARIA.Common.Moons')}:</strong> ${moonStrs.join(', ')}`);
  }
  const sunrise = getSunrise();
  const sunset = getSunset();
  if (sunrise != null && sunset != null) lines.push(`<strong>${_loc('CALENDARIA.ChatCommand.Daylight')}:</strong> ${formatHours(sunrise)} - ${formatHours(sunset)}`);
  return { content: lines.join('<br>') };
}

/**
 * /calendars — list all calendars.
 * @returns {{ content: string }} Calendar list
 */
export function cmdCalendars() {
  const calendars = CalendarManager.getAllCalendarMetadata();
  if (!calendars?.length) return { content: _loc('CALENDARIA.ChatCommand.NoCalendars') };
  const lines = calendars.map((cal) => {
    const marker = cal.isActive ? ' <i class="fas fa-check"></i>' : '';
    return `• <strong>${cal.name}</strong>${marker}`;
  });
  return { content: `<strong>${_loc('CALENDARIA.ChatCommand.AvailableCalendars')}:</strong><br>${lines.join('<br>')}` };
}

/**
 * /switchcal — switch active calendar.
 * @param {string} args - Calendar ID
 * @returns {Promise<{ content: string }|null>} Null if missing ID or calendar not found
 */
export async function cmdSwitchCal(args) {
  const calendarId = args?.trim();
  if (!calendarId) return null;
  const calendar = CalendarManager.getCalendar(calendarId);
  if (!calendar) return null;
  if (!game.user.isGM) CalendariaSocket.emit(SOCKET_TYPES.CALENDAR_REQUEST, { calendarId });
  else await CalendarManager.switchCalendar(calendarId);
  ATLAS.log(3, `Switched calendar to ${calendarId}`);
  return { content: _loc('CALENDARIA.ChatCommand.CalendarSwitched', { name: calendar.name }) };
}

/**
 * /festival — get current festival.
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdFestival() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const festival = CalendarManager.getCurrentFestival();
  if (!festival) return { content: _loc('CALENDARIA.ChatCommand.NoFestival') };
  const icon = festival.icon ? `<i class="fas ${festival.icon}"></i> ` : '<i class="fas fa-star"></i> ';
  return { content: `${icon}<strong>${_loc(festival.name)}</strong>` };
}

/**
 * /weekday — get current weekday.
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdWeekday() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const weekday = getCurrentWeekday();
  if (!weekday) return { content: _loc('CALENDARIA.ChatCommand.NoWeekday') };
  const restDay = weekday.isRestDay ? ` (${_loc('ATLAS.Common.RestDay')})` : '';
  return { content: `<i class="fas fa-calendar-week"></i> <strong>${_loc(weekday.name)}</strong>${restDay}` };
}

/**
 * /cycle — get zodiac/cycle info.
 * @returns {{ content: string }|null} Null if no calendar
 */
export function cmdCycle() {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  const cycleData = calendar.getCycleValues();
  if (!cycleData?.values?.length) return { content: _loc('CALENDARIA.ChatCommand.NoCycles') };
  const lines = cycleData.values.map((cycle) => `• <strong>${cycle.cycleName}:</strong> ${cycle.entryName}`);
  return { content: lines.join('<br>') };
}

/**
 * /forecast — get weather forecast.
 * @param {string} args - Optional day count
 * @returns {{ content: string, whisper: boolean }|null} Null if no calendar, whisper flag for GM-only delivery
 */
export function cmdForecast(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  if (!game.settings.get(MODULE.ID, SETTINGS.AUTO_GENERATE_WEATHER)) return { content: _loc('CALENDARIA.ChatCommand.NoForecast') };
  if (!canViewWeatherForecast()) return { content: _loc('CALENDARIA.ChatCommand.NoPermission'), error: true };
  const days = args ? parseInt(args, 10) : undefined;
  if (args && isNaN(days)) return { content: _loc('CALENDARIA.ChatCommand.InvalidForecastDays'), error: true };
  const forecast = WeatherManager.getForecast({ days: days || undefined });
  if (!forecast.length) return { content: _loc('CALENDARIA.ChatCommand.NoForecast') };
  const zone = WeatherManager.getActiveZone(null, game.scenes?.active);
  const zoneName = zone ? _loc(zone.name) : '';
  const subtitle = zoneName ? `<div class="forecast-zone">${zoneName}</div>` : '';
  const lines = forecast.map((f) => {
    const tempStr = f.temperature != null ? ` ${f.isVaried ? '~' : ''}${WeatherManager.formatTemperature(f.temperature)}` : '';
    const label = _loc(f.preset.label);
    return `<i class="fas ${f.preset.icon}" style="color:${f.preset.color}"></i> <strong>${f.dayOfMonth + 1}</strong> — ${label}${tempStr}`;
  });
  return { content: `<h3>${_loc('CALENDARIA.ChatCommand.ForecastHeader')}</h3>${subtitle}${lines.join('<br>')}`, whisper: true };
}

/**
 * /weatherprob — get weather probability breakdown.
 * @param {string} args - Optional season name
 * @returns {{ content: string, whisper: boolean }|null} Null if no calendar
 */
export function cmdWeatherProb(args) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return null;
  if (!game.settings.get(MODULE.ID, SETTINGS.AUTO_GENERATE_WEATHER)) return { content: _loc('CALENDARIA.ChatCommand.NoForecast') };
  if (!canViewWeatherForecast()) return { content: _loc('CALENDARIA.ChatCommand.NoPermission'), error: true };
  const data = WeatherManager.getWeatherProbabilities({ season: args || undefined });
  if (!data.entries.length) return { content: _loc('CALENDARIA.WeatherProbability.NoPresets') };
  const header = `<h3>${_loc('CALENDARIA.WeatherProbability.Title')}</h3>`;
  const subtitle = data.zone ? `<div class="forecast-zone">${data.zone.name}${data.season ? ` — ${data.season}` : ''}</div>` : '';
  const rows = data.entries.map((e) => `<i class="fas ${e.icon}" style="color:${e.color}"></i> ${e.label} — <strong>${e.percent}%</strong>`);
  const tempStr = `${WeatherManager.formatTemperature(data.tempRange.min)} – ${WeatherManager.formatTemperature(data.tempRange.max)}`;
  const footer = `<div style="margin-top:0.5em;"><i class="fas fa-temperature-half"></i> ${_loc('CALENDARIA.Common.TemperatureRange')}: ${tempStr}</div>`;
  return { content: `${header}${subtitle}${rows.join('<br>')}${footer}`, whisper: true };
}

/** @type {string} Flag key for identifying the enricher reference journal. */
const ENRICHER_JOURNAL_FLAG = 'isEnricherReference';

/** @type {Array<{label: string, keys: string[]}>} Enricher categories for the reference journal. */
const ENRICHER_CATEGORIES = [
  { label: 'CALENDARIA.Enricher.Category.DateTime', keys: ['date', 'time', 'weekday', 'season', 'era', 'cycle', 'festival', 'restday'], examples: { weekday: '5 3 1492' } },
  {
    label: 'CALENDARIA.Enricher.Category.TimeMath',
    keys: ['countdown', 'countup', 'between', 'timeuntil', 'datemath'],
    examples: { countdown: '1 1 2030 cal=gregorian', countup: '1 1 2020 cal=gregorian', between: '1 1 2020 to 1 6 2025 cal=gregorian', timeuntil: 'sunset', datemath: '+30d' }
  },
  {
    label: 'CALENDARIA.Enricher.Category.Calendar',
    keys: ['calname', 'month', 'year', 'dayofyear', 'yearprogress', 'leapyear', 'intercalary', 'daysinyear'],
    examples: { month: '5 3 1492' }
  },
  {
    label: 'CALENDARIA.Enricher.Category.Sun',
    keys: ['sunrise', 'sunset', 'daylight', 'isdaytime', 'dayprogress', 'nightprogress', 'untilsunrise', 'untilsunset'],
    examples: { sunrise: '5 3 1492', sunset: 'date="5 3 1492"' }
  },
  { label: 'CALENDARIA.Enricher.Category.Moon', keys: ['moon', 'moons', 'nextfullmoon', 'convergence', 'eclipse', 'nexteclipse'], examples: { moon: '0 date="5 3 1492"', moons: '5 3 1492' } },
  {
    label: 'CALENDARIA.Enricher.Category.Weather',
    keys: ['weather', 'temperature', 'wind', 'precipitation', 'weathericon', 'zone', 'forecast'],
    examples: { weather: '5 3 1492', temperature: 'date="5 3 1492"', forecast: '3 date="5 3 1492"' }
  },
  {
    label: 'ATLAS.Common.Notes',
    keys: ['event', 'notes', 'next', 'category', 'chronicle'],
    examples: { event: 'Winter Solstice', category: 'quest', chronicle: '1 1 1500 to 14 1 1500' }
  },
  {
    label: 'CALENDARIA.Enricher.Category.Composite',
    keys: ['summary', 'almanac', 'format', 'compare', 'peek'],
    examples: { summary: 'date="5 3 1492"', almanac: 'date="5 3 1492"', format: 'MMMM YYYY', compare: '1 1 2025 cal=gregorian', peek: '+7d' }
  },
  {
    label: 'ATLAS.Common.Actions',
    keys: ['advancetotime', 'advanceinterval', 'advancetopreset', 'settime', 'jumptodate', 'toggleclock', 'setweather'],
    examples: { advancetotime: '18:00', advanceinterval: 'hour=1', advancetopreset: 'sunset', settime: '12:00', jumptodate: '1 1 2030', setweather: 'rain' }
  }
];

/**
 * /enrichers — create or open the enricher reference journal.
 * @returns {{ content: string }} Chat result
 */
export async function cmdEnrichers() {
  const existing = game.journal.find((j) => j.getFlag(MODULE.ID, ENRICHER_JOURNAL_FLAG));
  if (existing) {
    existing.sheet.render(true);
    return { content: `<i class="fas fa-book-open"></i> ${_loc('CALENDARIA.Enricher.Reference.Opened')}` };
  }
  const { handlers: enricherHandlers } = await import('../enrichers.mjs');
  const syntaxHeader = _loc('CALENDARIA.Enricher.Reference.Syntax');
  const outputHeader = _loc('CALENDARIA.Enricher.Reference.Output');
  const sections = ENRICHER_CATEGORIES.map((cat) => {
    const examples = cat.examples ?? {};
    const rows = cat.keys
      .filter((k) => enricherHandlers[k])
      .map((k) => {
        const args = examples[k] ? ` ${examples[k]}` : '';
        return `<tr><td><code>[\u200B[cal.${k}${args}]\u200B]</code></td><td>[[cal.${k}${args}]]</td></tr>`;
      });
    return `<h2>${_loc(cat.label)}</h2><table><thead><tr><th>${syntaxHeader}</th><th>${outputHeader}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  });
  const wikiLink = `<p><a href="https://wiki.3deathsaves.com/calendaria/text-enrichers/">${_loc('CALENDARIA.Enricher.Reference.WikiLink')}</a></p>`;
  const content = `${wikiLink}${sections.join('')}`;
  const journalName = _loc('CALENDARIA.Enricher.Reference.Title');
  const journal = await JournalEntry.create({ name: journalName, pages: [{ name: journalName, type: 'text', text: { content } }], flags: { [MODULE.ID]: { [ENRICHER_JOURNAL_FLAG]: true } } });
  journal.sheet.render(true);
  return { content: `<i class="fas fa-book-open"></i> ${_loc('CALENDARIA.Enricher.Reference.Created')}` };
}
