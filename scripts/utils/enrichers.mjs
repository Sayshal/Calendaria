import { BigCal, Chronicle, MiniCal } from '../applications/_module.mjs';
import { CalendarManager, CalendarRegistry } from '../calendar/_module.mjs';
import { COMPASS_DIRECTIONS, HOOKS, MODULE, NOTE_VISIBILITY, SETTINGS, WIND_SPEEDS } from '../constants.mjs';
import { NoteManager, addDays, addMonths, addYears, compareDates, compareDays, daysBetween, getNextOccurrences, monthsBetween, yearsBetween } from '../notes/_module.mjs';
import TimeClock, { getTimeIncrements } from '../time/time-clock.mjs';
import {
  ECLIPSE_TYPES,
  PRESET_FORMATTERS,
  canViewWeatherForecast,
  formatCustom,
  getEclipseAtDate,
  getMoonPhasePosition,
  getNextConvergence,
  getNextEclipse,
  getNextFullMoon,
  isFogEnabled,
  isMoonFull,
  isMoonVisible,
  isRevealed,
  resolveFormatString,
  timeSince
} from '../utils/_module.mjs';
import { WeatherManager, getPreset } from '../weather/_module.mjs';

/** @type {Object<string, Function>} Combined handler map for all enricher types. */
export const handlers = {
  date: enrichDate,
  time: enrichTime,
  weekday: enrichWeekday,
  season: enrichSeason,
  era: enrichEra,
  cycle: enrichCycle,
  festival: enrichFestival,
  restday: enrichRestDay,
  countdown: enrichCountdown,
  countup: enrichCountup,
  elapsed: enrichCountup,
  between: enrichBetween,
  timeuntil: enrichTimeUntil,
  datemath: enrichDateMath,
  calname: enrichCalName,
  month: enrichMonth,
  year: enrichYear,
  dayofyear: enrichDayOfYear,
  yearprogress: enrichYearProgress,
  leapyear: enrichLeapYear,
  intercalary: enrichIntercalary,
  daysinyear: enrichDaysInYear,
  sunrise: enrichSunrise,
  sunset: enrichSunset,
  daylight: enrichDaylight,
  isdaytime: enrichIsDaytime,
  dayprogress: enrichDayProgress,
  nightprogress: enrichNightProgress,
  untilsunrise: enrichUntilSunrise,
  untilsunset: enrichUntilSunset,
  moon: enrichMoon,
  moons: enrichMoons,
  nextfullmoon: enrichNextFullMoon,
  convergence: enrichConvergence,
  eclipse: enrichEclipse,
  nexteclipse: enrichNextEclipse,
  weather: enrichWeather,
  temperature: enrichTemperature,
  wind: enrichWind,
  precipitation: enrichPrecipitation,
  weathericon: enrichWeatherIcon,
  zone: enrichZone,
  forecast: enrichForecast,
  advancetotime: enrichAdvanceToTime,
  advanceinterval: enrichAdvanceInterval,
  advancetopreset: enrichAdvanceToPreset,
  settime: enrichSetTime,
  jumptodate: enrichJumpToDate,
  toggleclock: enrichToggleClock,
  setweather: enrichSetWeather,
  event: enrichEvent,
  notes: enrichNotes,
  next: enrichNext,
  category: enrichCategory,
  chronicle: enrichChronicle,
  summary: enrichSummary,
  almanac: enrichAlmanac,
  format: enrichFormat,
  compare: enrichCompare,
  peek: enrichPeek
};

/** @type {Object<string, string>} Eclipse type display name localization keys. */
const ECLIPSE_TYPE_LABELS = {
  [ECLIPSE_TYPES.TOTAL_SOLAR]: 'CALENDARIA.Eclipse.TotalSolar',
  [ECLIPSE_TYPES.PARTIAL_SOLAR]: 'CALENDARIA.Eclipse.PartialSolar',
  [ECLIPSE_TYPES.ANNULAR_SOLAR]: 'CALENDARIA.Eclipse.AnnularSolar',
  [ECLIPSE_TYPES.TOTAL_LUNAR]: 'CALENDARIA.Eclipse.TotalLunar',
  [ECLIPSE_TYPES.PARTIAL_LUNAR]: 'CALENDARIA.Eclipse.PartialLunar',
  [ECLIPSE_TYPES.PENUMBRAL_LUNAR]: 'CALENDARIA.Eclipse.PenumbralLunar'
};

/** Time-of-day presets accepted by the advanceToPreset enricher. */
const ADVANCE_PRESETS = ['sunrise', 'midday', 'noon', 'sunset', 'midnight'];

/** Short labels for interval units when assembling the button text. */
const INTERVAL_UNIT_LABELS = { second: 's', round: 'r', minute: 'm', hour: 'h', day: 'd', week: 'w', month: 'mo', season: 'sea', year: 'y' };

/**
 * Convert public date to internal format.
 * @param {object} date - Public date {year, month, day}
 * @returns {object} Internal date {year, month, dayOfMonth}
 */
function toInternal(date) {
  const d = { ...date };
  if (d.month != null) d.month -= 1;
  if (d.day != null) {
    d.dayOfMonth = d.day - 1;
    delete d.day;
  }
  return d;
}

/**
 * Convert internal date to public format.
 * @param {object} date - Internal date {year, month, dayOfMonth}
 * @returns {object} Public date {year, month, day}
 */
function toPublic(date) {
  const d = { ...date };
  d.month = (d.month ?? 0) + 1;
  d.day = (d.dayOfMonth ?? 0) + 1;
  delete d.dayOfMonth;
  return d;
}

/**
 * Resolve calendar context from config.
 * @param {object} config - Parsed enricher config (checks config.cal)
 * @returns {{calendar: object|null, components: object}} Calendar instance and time components
 */
function resolveCalendar(config) {
  if (config?.cal) {
    const calendar = CalendarRegistry.get(config.cal);
    if (calendar) {
      const components = calendar.timeToComponents(game.time.worldTime);
      return { calendar, components };
    }
  }
  return { calendar: CalendarManager.getActiveCalendar(), components: game.time.components };
}

/**
 * Resolve the date an enricher should render, in priority order.
 * @param {object} config - Parsed enricher config
 * @param {object|null} calendar - Resolved calendar instance
 * @param {object} components - Current time components (internal, 0-indexed)
 * @param {object} [options] - Resolution options
 * @param {boolean} [options.positional] - Whether positional values may be read as a date
 * @returns {{date: object, internal: object, isStatic: boolean, invalid: boolean|undefined}} Public date, internal components carrying the current data
 */
function resolveTargetDate(config, calendar, components, { positional = true } = {}) {
  const yearZero = calendar?.years?.yearZero ?? 0;
  const toResult = (date, isStatic) => ({ date, internal: { ...components, year: date.year - yearZero, month: date.month - 1, dayOfMonth: date.day - 1 }, isStatic });
  const current = getCurrentDateTime(calendar, components);
  if (config?.values?.some((v) => String(v).toLowerCase() === 'now')) return toResult(current, false);
  let explicit = null;
  let attempted = false;
  if (config?.date != null) {
    attempted = true;
    explicit = parseDateFromValues(String(config.date).split(/\s+/));
  } else if (positional && config?.values?.length) {
    attempted = true;
    explicit = parseDateFromValues(config.values);
  }
  if (explicit && isDateInRange(explicit, calendar)) return toResult(explicit, true);
  if (attempted) return { ...toResult(current, false), invalid: true };
  const start = config?._options?.relativeTo?.system?.startDate;
  if (start) return toResult({ year: start.year + yearZero, month: (start.month ?? 0) + 1, day: (start.dayOfMonth ?? 0) + 1 }, true);
  return toResult(current, false);
}

/**
 * Whether the current user may read calendar data for a resolved date.
 * @param {object} target - Result from resolveTargetDate
 * @param {object} components - Current time components (internal, 0-indexed)
 * @param {boolean} [forecastGated] - Whether future dates require the forecast permission
 * @returns {boolean} Whether the date may be rendered
 */
function canViewTargetDate(target, components, forecastGated = false) {
  if (!target.isStatic || game.user.isGM) return true;
  const delta = compareDays(target.internal, components);
  if (delta > 0) return !forecastGated || canViewWeatherForecast();
  if (delta < 0 && isFogEnabled()) return isRevealed(target.date.year, target.date.month - 1, target.date.day - 1);
  return true;
}

/**
 * Whether a parsed date lands on a day the calendar actually has.
 * @param {object} date - Public date {year, month, day}
 * @param {object|null} calendar - Resolved calendar instance
 * @returns {boolean} Whether the day exists in that month
 */
function isDateInRange(date, calendar) {
  if (!calendar) return true;
  const yearZero = calendar.years?.yearZero ?? 0;
  const days = calendar.getDaysInMonth?.(date.month - 1, date.year - yearZero);
  if (!days) return true;
  return date.day >= 1 && date.day <= days;
}

/**
 * The element to render instead of the enricher's own output, when the resolved date cannot be used.
 * @param {object} target - Result from resolveTargetDate
 * @param {object} components - Current time components (internal, 0-indexed)
 * @param {boolean} [forecastGated] - Whether future dates require the forecast permission
 * @returns {HTMLElement|null} Replacement element, or null when the date is usable
 */
function blockedElement(target, components, forecastGated = false) {
  if (target.invalid) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  if (!canViewTargetDate(target, components, forecastGated)) return createUnavailableElement('CALENDARIA.Enricher.Error.DateNotRevealed');
  return null;
}

/**
 * Live-refresh config for a resolved date.
 * @param {object} target - Result from resolveTargetDate
 * @param {string} [configStr] - Config string to use when the element stays live
 * @returns {{isLive: boolean, configStr: string}} Arguments for createElement
 */
function liveArgs(target, configStr = '') {
  return target.isStatic ? { isLive: false, configStr: null } : { isLive: true, configStr };
}

/**
 * Convert internal date to public format, applying yearZero.
 * @param {object} internalDate - Internal date {year, month, dayOfMonth}
 * @param {object} [calendar] - Calendar instance (defaults to active)
 * @returns {object} Public date {year, month, day}
 */
function internalToPublic(internalDate, calendar = null) {
  const cal = calendar || CalendarManager.getActiveCalendar();
  const yearZero = cal?.years?.yearZero ?? 0;
  return { year: internalDate.year + yearZero, month: (internalDate.month ?? 0) + 1, day: (internalDate.dayOfMonth ?? 0) + 1 };
}

/**
 * Get current date and time.
 * @param {object} [calendar] - Calendar instance (defaults to active)
 * @param {object} [components] - Time components (defaults to game.time.components)
 * @returns {object} {year, month, day, hour, minute, second}
 */
function getCurrentDateTime(calendar = null, components = null) {
  const comp = components || game.time.components;
  const cal = calendar || CalendarManager.getActiveCalendar();
  const yearZero = cal?.years?.yearZero ?? 0;
  const { dayOfMonth: _dom, ...rest } = comp;
  return { ...rest, year: comp.year + yearZero, month: comp.month + 1, day: _dom + 1 };
}

/**
 * Format a date using a preset or token string.
 * @param {object|null} components - Public date (1-indexed) or null for current
 * @param {string} [formatOrPreset] - Preset name or format string
 * @param {object} [calendar] - Calendar instance (defaults to active)
 * @returns {string} Formatted date string
 */
function formatDate(components = null, formatOrPreset = 'dateLong', calendar = null) {
  const cal = calendar || CalendarManager.getActiveCalendar();
  if (!cal) return '';
  const raw = components || game.time.components;
  const formatted = {
    ...raw,
    year: components ? raw.year : raw.year + (cal.years?.yearZero ?? 0),
    month: components ? (raw.month ?? 1) - 1 : raw.month,
    dayOfMonth: components ? (raw.day ?? 1) - 1 : (raw.dayOfMonth ?? 0)
  };
  delete formatted.day;
  if (PRESET_FORMATTERS[formatOrPreset]) return PRESET_FORMATTERS[formatOrPreset](cal, formatted);
  const formatStr = resolveFormatString(formatOrPreset);
  return formatCustom(cal, formatted, formatStr);
}

/**
 * Parse enricher config string.
 * @param {string} configStr - Raw config string from regex match
 * @returns {object} Parsed config with values array, raw string, and key-value properties
 */
function parseConfig(configStr) {
  const config = { values: [], raw: configStr?.trim() || '' };
  if (!config.raw) return config;
  for (const part of config.raw.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []) {
    if (!part) continue;
    const eqIndex = part.indexOf('=');
    if (eqIndex > 0) {
      const key = part.slice(0, eqIndex);
      let value = part.slice(eqIndex + 1).replace(/(^"|"$)/g, '');
      if (value === 'true') value = true;
      else if (value === 'false') value = false;
      else if (value !== '' && !isNaN(value)) value = Number(value);
      config[key] = value;
    } else {
      config.values.push(part.replace(/(^"|"$)/g, ''));
    }
  }
  return config;
}

/**
 * Parse a date from positional values.
 * @param {string[]} values - Array of positional string values
 * @returns {object|null} Date object {year, month, day} (1-indexed) or null
 */
function parseDateFromValues(values) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar || !values?.length) return null;
  const months = calendar.monthsArray || [];
  let day, monthIdx, year;
  let found = false;
  for (let i = 0; i < values.length; i++) {
    if (!isNaN(values[i])) continue;
    const val = values[i].toLowerCase();
    const idx = months.findIndex((m) => {
      const name = _loc(m.name).toLowerCase();
      const abbr = m.abbreviation ? _loc(m.abbreviation).toLowerCase() : '';
      return name === val || abbr === val;
    });
    if (idx >= 0) {
      monthIdx = idx + 1;
      found = true;
      const before = values
        .slice(0, i)
        .filter((v) => !isNaN(v))
        .map(Number);
      const after = values
        .slice(i + 1)
        .filter((v) => !isNaN(v))
        .map(Number);
      if (before.length) day = before[0];
      if (after.length) year = after[0];
      break;
    }
  }
  if (!found) {
    const nonNumeric = values.some((v) => isNaN(v));
    if (nonNumeric) return null;
    const nums = values.filter((v) => !isNaN(v)).map(Number);
    if (nums.length >= 3) [day, monthIdx, year] = nums;
    else if (nums.length === 2) [day, monthIdx] = nums;
    else if (nums.length === 1) day = nums[0];
    else return null;
  }
  const monthCount = months.length;
  if (monthIdx != null && monthCount > 0 && (monthIdx < 1 || monthIdx > monthCount)) return null;
  const current = getCurrentDateTime();
  return { year: year ?? current.year, month: monthIdx ?? current.month, day: day ?? current.day };
}

/**
 * Create a badge enricher element.
 * @param {string} type - Enricher type name
 * @param {string|HTMLElement} content - Text content or child element
 * @param {string} configStr - Raw config for live refresh
 * @param {boolean} isLive - Whether this element should live-update
 * @param {string|null} [iconClass] - FontAwesome icon class
 * @param {string|null} [tooltip] - Tooltip text
 * @returns {HTMLElement} The enricher span element
 */
function createElement(type, content, configStr, isLive = false, iconClass = null, tooltip = null) {
  const span = document.createElement('span');
  span.classList.add('calendaria-enricher', `calendaria-enricher--${type}`);
  if (iconClass) span.classList.add('calendaria-enricher--badge');
  if (isLive) {
    span.classList.add('calendaria-enricher--live');
    span.dataset.calType = type;
    span.dataset.calConfig = configStr || '';
  }
  if (iconClass) {
    const icon = document.createElement('i');
    icon.className = `fa-solid ${iconClass}`;
    icon.setAttribute('inert', '');
    span.appendChild(icon);
    span.append(typeof content === 'string' ? ` ${content}` : '');
  } else if (typeof content === 'string') {
    span.textContent = content;
  }
  if (content instanceof HTMLElement) span.appendChild(content);
  if (tooltip) span.dataset.tooltip = tooltip;
  return span;
}

/**
 * Create an error enricher element.
 * @param {string} messageKey - Localization key for the error message
 * @param {object} [data] - Data for localization string interpolation
 * @returns {HTMLElement} The error span element
 */
function createErrorElement(messageKey, data = {}) {
  const span = document.createElement('span');
  span.classList.add('calendaria-enricher', 'calendaria-enricher--error');
  const message = Object.keys(data).length ? _loc(messageKey, data) : _loc(messageKey);
  span.textContent = message;
  span.dataset.tooltip = message;
  return span;
}

/**
 * Create a muted badge for a date whose data is absent rather than broken.
 * @param {string} messageKey - Localization key for the badge text
 * @param {object} [data] - Localization substitution data
 * @returns {HTMLElement} The enricher span element
 */
function createUnavailableElement(messageKey, data = {}) {
  const span = document.createElement('span');
  span.classList.add('calendaria-enricher', 'calendaria-enricher--unavailable');
  const message = Object.keys(data).length ? _loc(messageKey, data) : _loc(messageKey);
  span.textContent = message;
  span.dataset.tooltip = message;
  return span;
}

/**
 * Create a clickable enricher link.
 * @param {string} type - Enricher type name
 * @param {string} text - Link label text
 * @param {object} [dataset] - Data attributes
 * @param {string} [iconClass] - FontAwesome icon class
 * @param {string|null} [tooltip] - Tooltip text
 * @param {string|null} [liveConfig] - Makes the link live-updating when set
 * @returns {HTMLAnchorElement} The content link element
 */
function createContentLink(type, text, dataset = {}, iconClass = 'fa-calendar-day', tooltip = null, liveConfig = null) {
  const anchor = document.createElement('a');
  anchor.classList.add('calendaria-enricher', `calendaria-enricher--${type}`, 'calendaria-enricher--link');
  const icon = document.createElement('i');
  icon.className = `fa-solid ${iconClass}`;
  icon.setAttribute('inert', '');
  anchor.appendChild(icon);
  anchor.append(` ${text}`);
  for (const [key, value] of Object.entries(dataset)) anchor.dataset[key] = value;
  if (tooltip) anchor.dataset.tooltip = tooltip;
  if (liveConfig != null) {
    anchor.classList.add('calendaria-enricher--live');
    anchor.dataset.calType = type;
    anchor.dataset.calConfig = liveConfig;
  }
  return anchor;
}

/**
 * Format decimal hours to HH:MM.
 * @param {number} hours - Hours as decimal
 * @returns {string} Formatted time string
 */
function formatHoursToTime(hours) {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Format a duration to compact string.
 * @param {object} duration - Duration with hours, minutes, seconds
 * @returns {string} Formatted duration string (e.g. "3h 20m")
 */
function formatDuration(duration) {
  const parts = [];
  if (duration.hours) parts.push(`${duration.hours}h`);
  if (duration.minutes) parts.push(`${duration.minutes}m`);
  if (!parts.length) parts.push(`${duration.seconds || 0}s`);
  return parts.join(' ');
}

/**
 * Format a value as percentage.
 * @param {number} value - Value between 0 and 1
 * @returns {string} Formatted percentage (e.g. "75%")
 */
function formatPercent(value) {
  return `${Math.round(value * 100)}%`;
}

/**
 * Format a day count as countdown string.
 * @param {number} days - Number of days (positive = future, negative = past)
 * @returns {string} Localized countdown string
 */
function formatCountdown(days) {
  if (days === 0) return _loc('CALENDARIA.Common.Today');
  const abs = Math.abs(days);
  if (days > 0) return abs === 1 ? _loc('CALENDARIA.Enricher.Label.DayUntil') : _loc('CALENDARIA.Enricher.Label.DaysUntil', { count: abs });
  return abs === 1 ? _loc('CALENDARIA.Enricher.Label.DayAgo') : _loc('CALENDARIA.Enricher.Label.DaysAgo', { count: abs });
}

/**
 * Format a signed duration as a countdown string.
 * @param {number} delta - Seconds remaining (positive = future, negative = past)
 * @param {string} value - Pre-formatted duration string
 * @returns {string} Localized countdown string
 */
function formatCountdownDuration(delta, value) {
  if (delta === 0) return _loc('CALENDARIA.Enricher.Label.Now');
  return _loc(delta > 0 ? 'CALENDARIA.Enricher.Label.TimeUntil' : 'CALENDARIA.Enricher.Label.TimeAgo', { value });
}

/**
 * Parse date math expression.
 * @param {string} input - Date math expression
 * @returns {Array<{amount: number, unit: string}>} Array of operations
 */
function parseDateMath(input) {
  const operations = [];
  const regex = /([+-]?\d+)([dmy])/gi;
  let match;
  while ((match = regex.exec(input)) !== null) operations.push({ amount: parseInt(match[1]), unit: match[2].toLowerCase() });
  return operations;
}

/**
 * Append a moon phase icon.
 * @param {HTMLElement} parent - Parent element to append to
 * @param {string} iconPath - SVG file path
 * @param {string|null} [color] - Hex color for tinting
 */
function appendMoonIcon(parent, iconPath, color = null) {
  if (!iconPath) return;
  const img = document.createElement('img');
  img.src = iconPath;
  img.classList.add('calendaria-enricher--moon-icon');
  if (color) {
    const wrapper = document.createElement('span');
    wrapper.classList.add('calendaria-enricher--moon-icon-wrapper', 'tinted');
    wrapper.style.setProperty('--moon-color', color);
    wrapper.appendChild(img);
    parent.appendChild(wrapper);
  } else {
    parent.appendChild(img);
  }
  parent.append(' ');
}

/**
 * Append a weather icon.
 * @param {HTMLElement} parent - Parent element to append to
 * @param {string} iconClass - FontAwesome icon class
 */
function appendWeatherIcon(parent, iconClass) {
  if (!iconClass) return;
  const i = document.createElement('i');
  i.className = `fa-solid ${iconClass}`;
  i.setAttribute('inert', '');
  parent.appendChild(i);
  parent.append(' ');
}

/**
 * Get wind speed label.
 * @param {number} speed - Wind speed on 0-5 scale
 * @returns {string} Localized wind label
 */
function getWindLabel(speed) {
  const entry = Object.values(WIND_SPEEDS).find((w) => w.value === speed);
  return _loc(entry?.label || WIND_SPEEDS.CALM.label);
}

/**
 * Convert degrees to compass direction.
 * @param {number} degrees - Compass degrees (0-360)
 * @returns {string} Direction abbreviation (N, NNE, NE, ENE, etc.)
 */
function degreesToCompass(degrees) {
  const entries = Object.entries(COMPASS_DIRECTIONS);
  let closest = entries[0];
  let minDiff = 360;
  for (const [id, deg] of entries) {
    const diff = Math.abs(((degrees - deg + 540) % 360) - 180);
    if (diff < minDiff) {
      minDiff = diff;
      closest = [id, deg];
    }
  }
  return closest[0];
}

/**
 * Date enricher.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichDate(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (config.approx) {
    const formatted = formatDate(null, 'approxDate', calendar);
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.TimeOfYear', { value: formatted });
    return createElement('date', label || formatted, 'approx=true', true, 'fa-calendar', tooltip);
  }
  if (config.time) {
    const formatted = formatDate(null, 'datetime24', calendar);
    const current = getCurrentDateTime(calendar, components);
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.CurrentDateTime', { value: formatted });
    return createContentLink('date', label || formatted, { calYear: current.year, calMonth: current.month, calDay: current.day }, 'fa-calendar-days', tooltip, 'time=true');
  }
  if (config.values.length > 0) {
    const date = parseDateFromValues(config.values);
    if (!date) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
    const formatted = formatDate(date, config.format || 'dateLong', calendar);
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Date', { value: formatted });
    return createContentLink('date', label || formatted, { calYear: date.year, calMonth: date.month, calDay: date.day }, 'fa-calendar', tooltip);
  }
  const preset = config.format || 'dateLong';
  const formatted = formatDate(null, preset, calendar);
  const current = getCurrentDateTime(calendar, components);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.CurrentDate', { value: formatted });
  return createContentLink('date', label || formatted, { calYear: current.year, calMonth: current.month, calDay: current.day }, 'fa-calendar', tooltip, `format=${preset}`);
}

/**
 * Time enricher.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichTime(config, label) {
  const { calendar } = resolveCalendar(config);
  if (config.approx) {
    const formatted = formatDate(null, 'approxTime', calendar);
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.TimeOfDay', { value: formatted });
    return createElement('time', label || formatted, 'approx=true', true, 'fa-clock', tooltip);
  }
  const preset = config['12h'] ? 'time12' : 'time24';
  const formatted = formatDate(null, preset, calendar);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.CurrentTime', { value: formatted });
  const configStr = config['12h'] ? '12h=true' : '';
  return createElement('time', label || formatted, configStr, true, 'fa-clock', tooltip);
}

/**
 * Current weekday name.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichWeekday(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const weekday = calendar?.getWeekdayForDate?.(target.internal);
  if (!weekday) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const text = label || weekday.name;
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Weekday', weekday.name, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('weekday', text, configStr, isLive, 'fa-calendar-week', tooltip);
}

/**
 * Current season name.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichSeason(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const rawSeason = calendar?.getCurrentSeason?.(target.internal);
  const season = WeatherManager.applySeasonAlias(rawSeason, resolveZone(config));
  if (!season) return createErrorElement('CALENDARIA.Enricher.Error.NoSeasons');
  const name = _loc(season.name);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Season', name, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('season', label || name, configStr, isLive, season.icon || 'fa-leaf', tooltip);
}

/**
 * Current era name.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichEra(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const eras = calendar?.erasArray || [];
  if (!eras.length) return createErrorElement('CALENDARIA.Enricher.Error.NoEras');
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const match = eras.find((e) => target.date.year >= e.startYear && (e.endYear == null || target.date.year <= e.endYear));
  if (!match) return createErrorElement('CALENDARIA.Enricher.Error.NoEras');
  const name = _loc(match.name);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Era', name, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('era', label || name, configStr, isLive, 'fa-landmark', tooltip);
}

/**
 * Current cycle values.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichCycle(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const result = calendar?.getCycleValues(target.internal);
  if (!result) return createErrorElement('CALENDARIA.Enricher.Error.NoCycles');
  const text = result.values.map((v) => _loc(v.entryName)).join(', ');
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Cycle', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('cycle', label || text, configStr, isLive, 'fa-rotate', tooltip);
}

/**
 * Current festival.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichFestival(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const { isLive, configStr } = liveArgs(target, config.raw);
  const festival = calendar?.findFestivalDay?.(target.internal);
  if (!festival) {
    const text = label || _loc('CALENDARIA.Enricher.Label.NoFestival');
    const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Festival', _loc('CALENDARIA.Enricher.Label.NoFestival'), target, calendar);
    return createElement('festival', text, configStr, isLive, 'fa-champagne-glasses', tooltip);
  }
  const name = _loc(festival.name);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Festival', name, target, calendar);
  const notes = searchNotes(name);
  const festivalNote = notes.find((n) => n.flagData?.linkedFestival);
  if (festivalNote) return createContentLink('festival', label || name, { calPageId: festivalNote.id }, 'fa-champagne-glasses', tooltip, configStr);
  return createContentLink('festival', label || name, { calYear: target.date.year, calMonth: target.date.month, calDay: target.date.day }, 'fa-champagne-glasses', tooltip, configStr);
}

/**
 * Rest day or work day.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichRestDay(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const weekday = calendar?.getWeekdayForDate?.(target.internal);
  const isRest = weekday?.isRestDay ?? false;
  const key = isRest ? 'ATLAS.Common.RestDay' : 'CALENDARIA.Enricher.Label.WorkDay';
  const text = _loc(key);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.DayType', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('restday', label || text, configStr, isLive, 'fa-couch', tooltip);
}

/**
 * Countdown to a date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichCountdown(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = parseDateFromValues(config.values);
  if (!target) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  const current = getCurrentDateTime(calendar, components);
  if (config.time != null) return countdownToClockTime(config, label, calendar, current, target);
  const days = daysBetween(toInternal(current), toInternal(target));
  const abs = Math.abs(days);
  const unit = abs === 1 ? _loc('CALENDARIA.Common.UnitDay') : _loc('ATLAS.Common.Days');
  const text = label || formatCountdown(days);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Countdown', { date: formatDate(target, 'dateLong', calendar), value: `${abs} ${unit}` });
  return createContentLink('countdown', text, { calYear: target.year, calMonth: target.month, calDay: target.day }, 'fa-hourglass-half', tooltip, config.raw);
}

/**
 * Countdown to a clock time on the target date, resolved in hours and minutes.
 * @param {object} config - Parsed enricher config (config.time holds the HH:MM target)
 * @param {string|null} label - Custom label override
 * @param {object} calendar - Calendar instance
 * @param {object} current - Current public date/time components
 * @param {object} target - Target public date {year, month, day}
 * @returns {HTMLElement} Enricher element
 */
function countdownToClockTime(config, label, calendar, current, target) {
  const token = String(config.time);
  const parsed = parseClockToken(token, calendar);
  if (!parsed) return createErrorElement('CALENDARIA.Enricher.Error.InvalidTime', { value: token });
  const secondsPerMinute = calendar?.days?.secondsPerMinute ?? 60;
  const minutesPerHour = calendar?.days?.minutesPerHour ?? 60;
  const yearZero = calendar?.years?.yearZero ?? 0;
  const dayStart = (d) => calendar.componentsToTime({ year: d.year - yearZero, month: d.month - 1, dayOfMonth: d.day - 1 });
  const nowSeconds = (current.hour ?? 0) * minutesPerHour * secondsPerMinute + (current.minute ?? 0) * secondsPerMinute + (current.second ?? 0);
  const delta = dayStart(target) + parsed.targetSecondsOfDay - (dayStart(current) + nowSeconds);
  const abs = Math.abs(delta);
  const value = formatDuration({ hours: Math.floor(abs / (minutesPerHour * secondsPerMinute)), minutes: Math.floor((abs % (minutesPerHour * secondsPerMinute)) / secondsPerMinute) });
  const text = label || formatCountdownDuration(delta, value);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Countdown', { date: `${formatDate(target, 'dateLong', calendar)} ${parsed.label}`, value });
  return createContentLink('countdown', text, { calYear: target.year, calMonth: target.month, calDay: target.day }, 'fa-hourglass-half', tooltip, config.raw);
}

/**
 * Find a calendar note's startDate by name (case-insensitive; exact match preferred).
 * @param {string} name - Note name to look up
 * @returns {object|null} startDate {year, month, dayOfMonth} (0-indexed) or null
 */
function findNoteStartByName(name) {
  const needle = name?.trim().toLowerCase();
  if (!needle) return null;
  const notes = NoteManager.getAllNotes().filter((n) => n.visible && n.flagData?.startDate);
  const match = notes.find((n) => n.name?.toLowerCase() === needle) || notes.find((n) => n.name?.toLowerCase().includes(needle));
  return match?.flagData?.startDate || null;
}

/**
 * Count up from a date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichCountup(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = parseDateFromValues(config.values);
  if (!target) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  let endDate, endComponents;
  const isStatic = config.to != null;
  if (isStatic) {
    if (config.to === 'event') {
      const start = config._options?.relativeTo?.system?.startDate;
      if (!start) return createErrorElement('CALENDARIA.Enricher.Error.NoEventContext');
      endDate = { year: start.year, month: start.month + 1, day: start.dayOfMonth + 1 };
    } else {
      const toStr = String(config.to);
      endDate = parseDateFromValues(toStr.split(/\s+/));
      if (!endDate) {
        const start = findNoteStartByName(toStr);
        if (start) endDate = { year: start.year, month: start.month + 1, day: start.dayOfMonth + 1 };
      }
    }
    if (!endDate) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
    endComponents = toInternal(endDate);
  } else {
    endDate = getCurrentDateTime(calendar, components);
    endComponents = components;
  }
  const totalDays = daysBetween(toInternal(target), toInternal(endDate));
  const absDays = Math.abs(totalDays);
  const isUntil = isStatic && totalDays > 0;
  const tooltipDate = formatDate(isStatic ? endDate : target, 'dateLong', calendar);
  const formatTooltip = (value) =>
    isUntil ? _loc('CALENDARIA.Enricher.Tooltip.TimeUntil', { target: tooltipDate, value }) : _loc('CALENDARIA.Enricher.Tooltip.TimeSince', { date: tooltipDate, value });
  const unit = absDays === 1 ? _loc('CALENDARIA.Common.UnitDay') : _loc('ATLAS.Common.Days');
  const dataset = { calYear: target.year, calMonth: target.month, calDay: target.day };
  const liveConfig = isStatic ? null : config.raw;
  if (config.relative) {
    const yearZero = calendar?.years?.yearZero ?? 0;
    const text = timeSince({ year: target.year - yearZero, month: target.month - 1, dayOfMonth: target.day - 1 }, endComponents, !!config.simple);
    return createContentLink('countup', label || text, dataset, 'fa-hourglass-half', formatTooltip(`${absDays} ${unit}`), liveConfig);
  }
  const text = label || (config.simple ? String(absDays) : `${absDays} ${unit}`);
  return createContentLink('countup', text, dataset, 'fa-hourglass-half', formatTooltip(`${absDays} ${unit}`), liveConfig);
}

/**
 * Distance between two dates.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichBetween(config, label) {
  const { calendar } = resolveCalendar(config);
  const dates = parseTwoDates(config.values);
  if (!dates) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  if (config.unit === 'years') {
    const years = Math.abs(yearsBetween(toInternal(dates.date1), toInternal(dates.date2)));
    const unit = years === 1 ? _loc('CALENDARIA.Common.UnitYear') : _loc('ATLAS.Common.Years');
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.DaysBetween', {
      value: `${years} ${unit}`,
      from: formatDate(dates.date1, 'dateLong', calendar),
      to: formatDate(dates.date2, 'dateLong', calendar)
    });
    return createElement('between', label || `${years} ${unit}`, null, false, 'fa-ruler-horizontal', tooltip);
  }
  const useMonths = config.unit === 'months';
  if (useMonths) {
    const months = Math.abs(monthsBetween(toInternal(dates.date1), toInternal(dates.date2)));
    const unit = months === 1 ? _loc('CALENDARIA.Common.UnitMonth') : _loc('ATLAS.Common.Months');
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.DaysBetween', {
      value: `${months} ${unit}`,
      from: formatDate(dates.date1, 'dateLong', calendar),
      to: formatDate(dates.date2, 'dateLong', calendar)
    });
    return createElement('between', label || `${months} ${unit}`, null, false, 'fa-ruler-horizontal', tooltip);
  }
  const days = Math.abs(daysBetween(toInternal(dates.date1), toInternal(dates.date2)));
  const unit = days === 1 ? _loc('CALENDARIA.Common.UnitDay') : _loc('ATLAS.Common.Days');
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.DaysBetween', {
    value: `${days} ${unit}`,
    from: formatDate(dates.date1, 'dateLong', calendar),
    to: formatDate(dates.date2, 'dateLong', calendar)
  });
  return createElement('between', label || `${days} ${unit}`, null, false, 'fa-ruler-horizontal', tooltip);
}

/**
 * Time until an event.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichTimeUntil(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = config.values[0]?.toLowerCase();
  const result = resolveTimeUntilTarget(target, calendar, components);
  if (!result) return createErrorElement('CALENDARIA.Enricher.Error.InvalidConfig');
  if (config.hours) {
    const parts = [];
    if (result.hours) parts.push(`${result.hours}h`);
    if (result.minutes) parts.push(`${result.minutes}m`);
    const text = parts.length ? parts.join(' ') : '0m';
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.TimeUntil', { target, value: text });
    return createElement('timeuntil', label || text, config.raw, true, 'fa-hourglass-half', tooltip);
  }
  const text = formatDuration(result);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.TimeUntil', { target, value: text });
  return createElement('timeuntil', label || text, config.raw, true, 'fa-hourglass-half', tooltip);
}

/**
 * Date arithmetic.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichDateMath(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const ops = parseDateMath(config.raw);
  if (!ops.length) return createErrorElement('CALENDARIA.Enricher.Error.InvalidMath', { input: config.raw });
  let date = getCurrentDateTime(calendar, components);
  for (const op of ops) {
    switch (op.unit) {
      case 'd':
        date = toPublic(addDays(toInternal(date), op.amount));
        break;
      case 'm':
        date = toPublic(addMonths(toInternal(date), op.amount));
        break;
      case 'y':
        date = toPublic(addYears(toInternal(date), op.amount));
        break;
    }
  }
  const formatted = formatDate(date, 'dateLong', calendar);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.DateMath', { expr: config.raw, value: formatted });
  return createContentLink('datemath', label || formatted, { calYear: date.year, calMonth: date.month, calDay: date.day }, 'fa-calculator', tooltip, config.raw);
}

/**
 * Split values on "to" into two dates.
 * @param {string[]} values - Array of value tokens
 * @returns {object|null} Parsed date pair or null
 */
function parseTwoDates(values) {
  const toIndex = values.indexOf('to');
  if (toIndex < 0) return null;
  const date1 = parseDateFromValues(values.slice(0, toIndex));
  const date2 = parseDateFromValues(values.slice(toIndex + 1));
  return date1 && date2 ? { date1, date2 } : null;
}

/**
 * Compute time until a named target.
 * @param {string} target - Target keyword (sunrise, sunset, midnight, midday)
 * @param {object} calendar - Resolved calendar instance
 * @param {object} components - Time components from the calendar
 * @returns {object|null} Time result or null
 */
function resolveTimeUntilTarget(target, calendar, components) {
  if (!calendar) return null;
  const zone = WeatherManager.getActiveZone?.(null, game.scenes?.active);
  let targetHour;
  switch (target) {
    case 'sunrise':
      targetHour = calendar.sunrise?.(undefined, zone);
      break;
    case 'sunset':
      targetHour = calendar.sunset?.(undefined, zone);
      break;
    case 'midnight':
      targetHour = 0;
      break;
    case 'midday':
      targetHour = (calendar.days?.hoursPerDay ?? 24) / 2;
      break;
    default:
      return null;
  }
  if (targetHour == null) return null;
  const hoursPerDay = calendar.days?.hoursPerDay ?? 24;
  const minutesPerHour = calendar.days?.minutesPerHour ?? 60;
  const secondsPerMinute = calendar.days?.secondsPerMinute ?? 60;
  const currentHour = components.hour + components.minute / minutesPerHour + components.second / (minutesPerHour * secondsPerMinute);
  const hoursUntil = currentHour < targetHour ? targetHour - currentHour : hoursPerDay - currentHour + targetHour;
  const hours = Math.floor(hoursUntil);
  const remainingMinutes = (hoursUntil - hours) * minutesPerHour;
  const minutes = Math.floor(remainingMinutes);
  const seconds = Math.floor((remainingMinutes - minutes) * secondsPerMinute);
  return { hours, minutes, seconds };
}

/**
 * Calendar name.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichCalName(config, label) {
  const { calendar } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const name = calendar.metadata?.name || calendar.name || '';
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Calendar', { value: name });
  return createElement('calname', label || name, null, false, 'fa-book', tooltip);
}

/**
 * Current month name.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichMonth(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const months = calendar.monthsArray || [];
  const monthData = months[target.date.month - 1];
  const name = monthData ? _loc(monthData.name) : '';
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.CurrentMonth', name, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('month', label || name, configStr, isLive, 'fa-calendar', tooltip);
}

/**
 * Current year.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichYear(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const text = String(target.date.year);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.CurrentYear', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('year', label || text, configStr, isLive, 'fa-calendar', tooltip);
}

/**
 * Day of year.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichDayOfYear(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const dayOfYear = getDayOfYear(calendar, target.internal);
  if (dayOfYear == null) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const text = String(dayOfYear);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.DayOfYear', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('dayofyear', label || text, configStr, isLive, 'fa-calendar', tooltip);
}

/**
 * Year progress bar.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichYearProgress(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const daysInYear = calendar.getDaysInYear?.(target.internal.year) ?? 365;
  const dayOfYear = getDayOfYear(calendar, target.internal);
  const progress = (dayOfYear ?? 1) / daysInYear;
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.YearProgress', formatPercent(progress), target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  if (label) return createElement('yearprogress', label, configStr, isLive, null, tooltip);
  const el = createProgressElement('yearprogress', progress, target);
  el.dataset.tooltip = tooltip;
  return el;
}

/**
 * Leap year status.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichLeapYear(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const isLeap = calendar.isLeapYear?.(target.internal.year) ?? false;
  const key = isLeap ? 'CALENDARIA.Editor.Section.LeapYear' : 'CALENDARIA.Enricher.Label.NotLeapYear';
  const text = _loc(key);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.LeapYear', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('leapyear', label || text, configStr, isLive, 'fa-calendar', tooltip);
}

/**
 * Intercalary month status.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichIntercalary(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const months = calendar.monthsArray || [];
  const monthData = months[target.date.month - 1];
  const isIntercalary = monthData?.type === 'intercalary';
  const key = isIntercalary ? 'CALENDARIA.Editor.MonthType.Intercalary' : 'CALENDARIA.Common.Standard';
  const text = _loc(key);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.MonthType', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('intercalary', label || text, configStr, isLive, 'fa-calendar', tooltip);
}

/**
 * Days in year.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichDaysInYear(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const days = calendar.getDaysInYear?.(target.internal.year) ?? 365;
  const text = String(days);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.DaysInYear', text, target, calendar);
  return createElement('daysinyear', label || text, null, false, 'fa-calendar', tooltip);
}

/**
 * Calculate day-of-year.
 * @param {object} calendar - Resolved calendar instance
 * @param {object} components - Time components from the calendar
 * @returns {number|null} Day of year or null if no calendar
 */
function getDayOfYear(calendar, components) {
  if (!calendar) return null;
  const current = getCurrentDateTime(calendar, components);
  const yearZero = calendar.years?.yearZero ?? 0;
  const months = calendar.monthsArray || [];
  let dayOfYear = 0;
  for (let m = 0; m < current.month - 1; m++) dayOfYear += calendar.getDaysInMonth?.(m, current.year - yearZero) ?? (months[m]?.days || 30);
  dayOfYear += current.day;
  return dayOfYear;
}

/**
 * Create progress bar element.
 * @param {string} type - Enricher type identifier
 * @param {number} progress - Progress value between 0 and 1
 * @param {object} [target] - Result from resolveTargetDate; a pinned date suppresses live refresh
 * @returns {HTMLElement} Progress bar element
 */
function createProgressElement(type, progress, target = null) {
  const clamped = Math.min(1, Math.max(0, progress));
  const span = document.createElement('span');
  span.classList.add('calendaria-enricher', `calendaria-enricher--${type}`, 'calendaria-enricher--progress');
  if (!target?.isStatic) {
    span.classList.add('calendaria-enricher--live');
    span.dataset.calType = type;
    span.dataset.calConfig = '';
  }
  const bar = document.createElement('span');
  bar.classList.add('calendaria-enricher--progress-bar');
  const fill = document.createElement('span');
  fill.classList.add('calendaria-enricher--progress-fill');
  fill.style.width = formatPercent(clamped);
  bar.appendChild(fill);
  span.appendChild(bar);
  const text = document.createElement('span');
  text.textContent = formatPercent(progress);
  span.appendChild(text);
  return span;
}

/**
 * Resolve the climate zone an enricher should read, preferring an explicit `zone=` token
 * @param {object} config - Parsed enricher config
 * @returns {object|undefined} Zone definition
 */
function resolveZone(config) {
  return WeatherManager.getActiveZone?.(config?.zone || null, game.scenes?.active);
}

/**
 * Build a tooltip for a sun enricher, naming the resolved date when it is pinned.
 * @param {string} key - Localization key for the live form
 * @param {string} value - Formatted value
 * @param {object} target - Result from resolveTargetDate
 * @param {object} calendar - Resolved calendar instance
 * @returns {string} Tooltip text
 */
function dateTooltip(key, value, target, calendar) {
  if (!target.isStatic) return _loc(key, { value });
  return _loc('CALENDARIA.Enricher.Tooltip.OnDate', { value: _loc(key, { value }), date: formatDate(target.date, 'dateLong', calendar) });
}

/**
 * Sunrise time.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichSunrise(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const zone = resolveZone(config);
  const sunrise = calendar?.sunrise(target.internal, zone);
  if (sunrise == null) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const text = formatHoursToTime(sunrise);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Sunrise', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('sunrise', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Sunset time.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichSunset(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const zone = resolveZone(config);
  const sunset = calendar?.sunset(target.internal, zone);
  if (sunset == null) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const text = formatHoursToTime(sunset);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Sunset', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('sunset', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Hours of daylight.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichDaylight(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const zone = resolveZone(config);
  const hours = calendar?.daylightHours(target.internal, zone);
  if (hours == null) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const text = `${hours.toFixed(1)}h`;
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.DaylightHours', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('daylight', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Daytime or nighttime.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichIsDaytime(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const zone = resolveZone(config);
  const sunrise = calendar.sunrise(target.internal, zone);
  const sunset = calendar.sunset(target.internal, zone);
  let isDaytime = true;
  if (sunrise != null && sunset != null) {
    const minutesPerHour = calendar.days?.minutesPerHour ?? 60;
    const currentHour = target.internal.hour + target.internal.minute / minutesPerHour;
    isDaytime = currentHour >= sunrise && currentHour < sunset;
  }
  const key = isDaytime ? 'CALENDARIA.Enricher.Label.Daytime' : 'CALENDARIA.Enricher.Label.Nighttime';
  const text = _loc(key);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.TimeOfDay', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('isdaytime', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Day progress percentage.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichDayProgress(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const zone = resolveZone(config);
  const progress = calendar?.progressDay(target.internal, zone);
  if (progress == null) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const text = formatPercent(Math.min(1, Math.max(0, progress)));
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.DayProgress', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('dayprogress', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Night progress percentage.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichNightProgress(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const zone = resolveZone(config);
  const progress = calendar?.progressNight(target.internal, zone);
  if (progress == null) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const text = formatPercent(Math.min(1, Math.max(0, progress)));
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.NightProgress', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('nightprogress', label || text, configStr, isLive, 'fa-moon', tooltip);
}

/**
 * Time until sunrise.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichUntilSunrise(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const result = resolveTimeUntilTarget('sunrise', calendar, target.internal);
  if (!result) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const text = formatDuration(result);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.TimeUntilSunrise', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('untilsunrise', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Time until sunset.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichUntilSunset(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const result = resolveTimeUntilTarget('sunset', calendar, target.internal);
  if (!result) return createErrorElement('CALENDARIA.Enricher.Error.NoSunData');
  const text = formatDuration(result);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.TimeUntilSunset', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('untilsunset', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Moon phase enricher.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichMoon(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components, { positional: false });
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const { isLive, configStr } = liveArgs(target, config.raw || '');
  const moonIndex = config.values.length > 0 && !isNaN(config.values[0]) ? parseInt(config.values[0]) : 0;
  const targetDef = calendar?.moonsArray?.[moonIndex];
  if (targetDef && !isMoonVisible(targetDef)) return createErrorElement('CALENDARIA.Enricher.Error.MoonNotFound', { index: moonIndex });
  if (config.position) {
    const moonsArr = calendar?.moonsArray || [];
    if (!moonsArr.length) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
    const moon = moonsArr[moonIndex];
    if (!moon) return createErrorElement('CALENDARIA.Enricher.Error.MoonNotFound', { index: moonIndex });
    const position = getMoonPhasePosition(moon, target.internal);
    const text = formatPercent(position);
    const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.MoonCyclePosition', text, target, calendar);
    return createElement('moon', label || text, configStr, isLive, 'fa-moon', tooltip);
  }
  if (config.cycleday) {
    const moon = calendar?.getMoonPhase?.(moonIndex, target.internal);
    if (!moon) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
    const text = String(moon.dayInCycle ?? '');
    const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.MoonCycleDay', text, target, calendar);
    return createElement('moon', label || text, configStr, isLive, 'fa-moon', tooltip);
  }
  if (config.isfull) {
    const moonsArr = calendar?.moonsArray || [];
    if (!moonsArr.length) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
    const moon = moonsArr[moonIndex];
    if (!moon) return createErrorElement('CALENDARIA.Enricher.Error.MoonNotFound', { index: moonIndex });
    const isFull = isMoonFull(moon, target.internal);
    const key = isFull ? 'CALENDARIA.MoonPhase.FullMoon' : 'CALENDARIA.Enricher.Label.NotFullMoon';
    const text = _loc(key);
    const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.FullMoon', text, target, calendar);
    return createElement('moon', label || text, configStr, isLive, 'fa-moon', tooltip);
  }
  const moon = calendar?.getMoonPhase?.(moonIndex, target.internal);
  if (!moon) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
  const moonDef = calendar?.moonsArray?.[moonIndex];
  const phaseName = _loc(moon.name);
  const span = createElement('moon', '', configStr, isLive);
  span.classList.add('calendaria-enricher--badge');
  appendMoonIcon(span, moon.icon, moonDef?.color);
  if (!config.icon) span.append(label || phaseName);
  else if (label) span.append(label);
  span.dataset.tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.MoonPhase', phaseName, target, calendar);
  return span;
}

/**
 * All moon phases.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichMoons(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const moons = calendar?.getAllMoonPhases?.(target.internal);
  if (!moons?.length) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
  const text = moons
    .filter((m, i) => m && isMoonVisible(calendar?.moonsArray?.[m.moonIndex ?? i]))
    .map((m) => {
      const moonName = m.moonName ? _loc(m.moonName) : m.name ? _loc(m.name) : '';
      const phaseName = m.phaseName ? _loc(m.phaseName) : m.name ? _loc(m.name) : '';
      return moonName !== phaseName ? `${moonName}: ${phaseName}` : phaseName;
    })
    .join(', ');
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.MoonPhases', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('moons', label || text, configStr, isLive, 'fa-moon', tooltip);
}

/**
 * Next full moon.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichNextFullMoon(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components, { positional: false });
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const moonsArr = calendar?.moonsArray || [];
  if (!moonsArr.length) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
  const isCountdown = config.values.some((v) => v.toLowerCase() === 'countdown');
  const moonIdxVal = config.values.find((v) => !isNaN(v));
  const moonIndex = moonIdxVal != null ? parseInt(moonIdxVal) : 0;
  const targetMoon = moonsArr[moonIndex];
  if (!targetMoon || !isMoonVisible(targetMoon)) return createErrorElement('CALENDARIA.Enricher.Error.MoonNotFound', { index: moonIndex });
  const nextFull = getNextFullMoon(targetMoon, target.internal);
  if (!nextFull) return createErrorElement('CALENDARIA.Enricher.Error.NoFullMoonFound');
  const nextDate = internalToPublic(nextFull, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  if (isCountdown) {
    const days = daysBetween(toInternal(target.date), toInternal(nextDate));
    const text = formatCountdown(days);
    const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.NextFullMoon', text, target, calendar);
    return createElement('nextfullmoon', label || text, configStr, isLive, 'fa-moon', tooltip);
  }
  const dateText = formatDate(nextDate, 'dateLong', calendar);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.NextFullMoon', dateText, target, calendar);
  return createContentLink('nextfullmoon', label || dateText, { calYear: nextDate.year, calMonth: nextDate.month, calDay: nextDate.day }, 'fa-moon', tooltip, configStr);
}

/**
 * Next moon convergence.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichConvergence(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components);
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const moonsArr = (calendar?.moonsArray || []).filter(isMoonVisible);
  if (moonsArr.length < 2) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
  const result = getNextConvergence(moonsArr, target.internal);
  const moonNames = moonsArr.map((m) => _loc(m.name)).join(', ');
  const { isLive, configStr } = liveArgs(target, config.raw);
  if (!result) {
    const noText = _loc('CALENDARIA.Common.NoConvergence');
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.NextConvergence', { moons: moonNames, phase: '', date: noText });
    return createElement('convergence', label || noText, configStr, isLive, 'fa-moon', tooltip);
  }
  const date = internalToPublic(result, calendar);
  const dateText = formatDate(date, 'dateLong', calendar);
  const fullMoonLabel = _loc('CALENDARIA.MoonPhase.FullMoon');
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.NextConvergence', { moons: moonNames, phase: fullMoonLabel, date: dateText });
  return createContentLink('convergence', label || dateText, { calYear: date.year, calMonth: date.month, calDay: date.day }, 'fa-moon', tooltip, configStr);
}

/**
 * Current eclipse status.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichEclipse(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components, { positional: false });
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const moonsArr = calendar?.moonsArray || [];
  if (!moonsArr.length) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
  const moonIdxVal = config.values.find((v) => !isNaN(v));
  const moonIndex = moonIdxVal != null ? parseInt(moonIdxVal) : 0;
  const targetMoon = moonsArr[moonIndex];
  if (!targetMoon || !isMoonVisible(targetMoon)) return createErrorElement('CALENDARIA.Enricher.Error.MoonNotFound', { index: moonIndex });
  const result = getEclipseAtDate(targetMoon, target.internal, calendar);
  const text = result.type ? _loc(ECLIPSE_TYPE_LABELS[result.type] ?? result.type) : _loc('CALENDARIA.Eclipse.None');
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Eclipse', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('eclipse', label || text, configStr, isLive, 'fa-sun', tooltip);
}

/**
 * Next eclipse date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichNextEclipse(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components, { positional: false });
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const moonsArr = calendar?.moonsArray || [];
  if (!moonsArr.length) return createErrorElement('CALENDARIA.Enricher.Error.NoMoons');
  const isCountdown = config.values.some((v) => v.toLowerCase() === 'countdown');
  const moonIdxVal = config.values.find((v) => !isNaN(v));
  const moonIndex = moonIdxVal != null ? parseInt(moonIdxVal) : 0;
  const targetMoon = moonsArr[moonIndex];
  if (!targetMoon || !isMoonVisible(targetMoon)) return createErrorElement('CALENDARIA.Enricher.Error.MoonNotFound', { index: moonIndex });
  const result = getNextEclipse(targetMoon, target.internal, { calendar });
  if (!result) return createErrorElement('CALENDARIA.Enricher.Error.NoEclipseFound');
  const nextDate = internalToPublic(result.date, calendar);
  const typeLabel = _loc(ECLIPSE_TYPE_LABELS[result.type] ?? result.type);
  const { isLive, configStr } = liveArgs(target, config.raw);
  if (isCountdown) {
    const days = daysBetween(toInternal(target.date), toInternal(nextDate));
    const text = formatCountdown(days);
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.NextEclipse', { type: typeLabel, value: text });
    return createElement('nexteclipse', label || text, configStr, isLive, 'fa-sun', tooltip);
  }
  const dateText = formatDate(nextDate, 'dateLong', calendar);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.NextEclipse', { type: typeLabel, value: dateText });
  return createContentLink('nexteclipse', label || dateText, { calYear: nextDate.year, calMonth: nextDate.month, calDay: nextDate.day }, 'fa-sun', tooltip, configStr);
}

/**
 * Resolve the weather state an enricher should render.
 * @param {object} config - Parsed enricher config
 * @param {object|null} calendar - Resolved calendar instance
 * @param {object} components - Current time components (internal, 0-indexed)
 * @returns {{target: object, zoneId: string|undefined, weather: object|null, unavailable: HTMLElement|null, denied: boolean}} Resolved date, zone, weather state with a display-ready `labelText`, the badge
 */
function resolveWeatherAt(config, calendar, components) {
  const target = resolveTargetDate(config, calendar, components);
  const zone = resolveZone(config);
  const blocked = blockedElement(target, components, true);
  if (blocked) return { target, zoneId: zone?.id, weather: null, unavailable: blocked, denied: true };
  if (!target.isStatic) {
    const weather = WeatherManager.getCurrentWeather(zone?.id);
    if (!weather) return { target, zoneId: zone?.id, weather: null, unavailable: null, denied: false };
    return { target, zoneId: zone?.id, weather: { ...weather, labelText: _loc(weather.label) }, unavailable: null, denied: false };
  }
  let entry = WeatherManager.getWeatherForDate(target.internal.year, target.internal.month, target.internal.dayOfMonth, zone?.id);
  if (config?.zone && entry && entry.zoneId !== zone?.id) entry = null;
  if (!entry) {
    const date = formatDate(target.date, 'dateLong', calendar);
    return { target, zoneId: zone?.id, weather: null, unavailable: createUnavailableElement('CALENDARIA.Enricher.Error.NoHistoricalWeather', { date }), denied: false };
  }
  return { target, zoneId: zone?.id, weather: { ...entry, labelText: entry.label }, unavailable: null, denied: false };
}

/**
 * Weather for the resolved date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichWeather(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const { target, weather, unavailable } = resolveWeatherAt(config, calendar, components);
  if (unavailable) return unavailable;
  if (!weather) return createErrorElement('CALENDARIA.Enricher.Error.NoWeather');
  const { isLive, configStr } = liveArgs(target, config.raw);
  const span = createElement('weather', '', configStr, isLive);
  span.classList.add('calendaria-enricher--badge');
  appendWeatherIcon(span, weather.icon);
  span.append(label || weather.labelText);
  span.dataset.tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Weather', weather.labelText, target, calendar);
  return span;
}

/**
 * Temperature for the resolved date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichTemperature(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const { target, zoneId, weather, unavailable } = resolveWeatherAt(config, calendar, components);
  if (unavailable) return unavailable;
  const temp = target.isStatic ? weather?.temperature : WeatherManager.getTemperature(zoneId);
  if (temp == null) return createErrorElement('CALENDARIA.Enricher.Error.NoWeather');
  const text = WeatherManager.formatTemperature(temp);
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Temperature', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('temperature', label || text, configStr, isLive, 'fa-temperature-half', tooltip);
}

/**
 * Wind for the resolved date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichWind(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const { target, weather, unavailable } = resolveWeatherAt(config, calendar, components);
  if (unavailable) return unavailable;
  if (!weather) return createErrorElement('CALENDARIA.Enricher.Error.NoWeather');
  const speedLabel = getWindLabel(weather.wind?.speed ?? 0);
  const dir = weather.wind?.direction;
  const dirLabel = dir != null ? ` ${degreesToCompass(dir)}` : '';
  const text = `${speedLabel}${dirLabel}`;
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Wind', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('wind', label || text, configStr, isLive, 'fa-wind', tooltip);
}

/**
 * Precipitation for the resolved date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichPrecipitation(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const { target, weather, unavailable } = resolveWeatherAt(config, calendar, components);
  if (unavailable) return unavailable;
  if (!weather) return createErrorElement('CALENDARIA.Enricher.Error.NoWeather');
  const precipType = weather.precipitation?.type;
  const text = precipType ? precipType.charAt(0).toUpperCase() + precipType.slice(1) : _loc('ATLAS.Common.None');
  const tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Precipitation', text, target, calendar);
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('precipitation', label || text, configStr, isLive, 'fa-cloud-rain', tooltip);
}

/**
 * Weather icon only, for the resolved date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichWeatherIcon(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const { target, weather, unavailable } = resolveWeatherAt(config, calendar, components);
  if (unavailable) return unavailable;
  if (!weather) return createErrorElement('CALENDARIA.Enricher.Error.NoWeather');
  const { isLive, configStr } = liveArgs(target, config.raw);
  const span = createElement('weathericon', '', configStr, isLive);
  span.classList.add('calendaria-enricher--badge');
  appendWeatherIcon(span, weather.icon);
  if (label) span.append(label);
  span.dataset.tooltip = dateTooltip('CALENDARIA.Enricher.Tooltip.Weather', weather.labelText, target, calendar);
  return span;
}

/**
 * Climate zone name.
 * @param {object} _config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichZone(_config, label) {
  const zone = WeatherManager.getActiveZone(null, game.scenes?.active);
  const name = zone?.name ? _loc(zone.name) : zone?.id || '';
  if (!name) return createErrorElement('CALENDARIA.Enricher.Error.NoZone');
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.ClimateZone', { value: name });
  return createElement('zone', label || name, null, false, 'fa-globe', tooltip);
}

/**
 * Weather forecast.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichForecast(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components, { positional: false });
  const blocked = blockedElement(target, components, true);
  if (blocked) return blocked;
  const days = config.values.length > 0 && !isNaN(config.values[0]) ? parseInt(config.values[0]) : 3;
  const zoneId = resolveZone(config)?.id;
  const forecast = WeatherManager.getForecast({ days, start: target.internal, zoneId });
  if (!forecast?.length) return createErrorElement('CALENDARIA.Enricher.Error.NoWeather');
  const { isLive, configStr } = liveArgs(target, config.raw || '');
  if (label) return createElement('forecast', label, configStr, isLive);
  const currentWeather = WeatherManager.getCurrentWeather(zoneId);
  if (currentWeather && forecast.length > 0) {
    const first = forecast[0];
    if (first.year === components.year && first.month === components.month && first.dayOfMonth === components.dayOfMonth) {
      const preset = currentWeather.label ? { ...first.preset, label: currentWeather.label } : first.preset;
      forecast[0] = { ...first, preset, temperature: currentWeather.temperature ?? first.temperature, wind: currentWeather.wind ?? first.wind };
    }
  }
  const container = document.createElement('span');
  container.classList.add('calendaria-enricher', 'calendaria-enricher--almanac');
  if (isLive) {
    container.classList.add('calendaria-enricher--live');
    container.dataset.calType = 'forecast';
    container.dataset.calConfig = configStr;
  }
  const lines = forecast.map((entry) => {
    const date = { year: entry.year, month: (entry.month ?? 0) + 1, day: (entry.dayOfMonth ?? 0) + 1 };
    const dateStr = formatDate(date, 'dateShort', calendar);
    const weatherLabel = entry.preset?.label ? _loc(entry.preset.label) : '';
    const temp = entry.temperature != null ? `, ${WeatherManager.formatTemperature(entry.temperature)}` : '';
    let windStr = '';
    if (entry.wind?.speed != null) {
      const dir = entry.wind.direction != null ? ` ${degreesToCompass(entry.wind.direction)}` : '';
      windStr = `, ${getWindLabel(entry.wind.speed)}${dir}`;
    }
    return `${dateStr}: ${weatherLabel}${temp}${windStr}`;
  });
  container.innerHTML = lines.map((l) => foundry.utils.escapeHTML(l)).join('<br>');
  container.dataset.tooltip = _loc('CALENDARIA.Enricher.Tooltip.Forecast', { days: String(forecast.length) });
  return container;
}

/**
 * Parse an `HH:MM` token using the active calendar's day/hour/minute lengths.
 * @param {string} token - Time string
 * @param {object} calendar - Active calendar
 * @returns {{ targetSecondsOfDay: number, label: string }|null} Parsed result or null when invalid
 */
function parseClockToken(token, calendar) {
  if (typeof token !== 'string') return null;
  const match = /^(\d+):(\d+)$/.exec(token);
  if (!match) return null;
  const hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  const hpd = calendar?.days?.hoursPerDay ?? 24;
  const mph = calendar?.days?.minutesPerHour ?? 60;
  const spm = calendar?.days?.secondsPerMinute ?? 60;
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (hour < 0 || hour >= hpd || minute < 0 || minute >= mph) return null;
  return { targetSecondsOfDay: hour * mph * spm + minute * spm, label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}

/**
 * Advance time to a clock target (HH:MM).
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichAdvanceToTime(config, label) {
  const { calendar } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Error.NoActiveCalendar');
  const token = config.values?.[0] ?? config.time;
  const parsed = parseClockToken(token, calendar);
  if (!parsed) return createErrorElement('CALENDARIA.Enricher.Error.InvalidTime', { value: String(token ?? '') });
  const direction = config.direction === 'nearest' ? 'nearest' : 'forward';
  const text = label || _loc('CALENDARIA.Enricher.Label.AdvanceToTime', { time: parsed.label });
  const tooltipKey = direction === 'nearest' ? 'CALENDARIA.Enricher.Tooltip.AdvanceToTimeNearest' : 'CALENDARIA.Enricher.Tooltip.AdvanceToTime';
  const tooltip = _loc(tooltipKey, { time: parsed.label });
  return createContentLink('advanceToTime', text, { calAction: 'advanceToTime', calTargetSeconds: String(parsed.targetSecondsOfDay), calDirection: direction }, 'fa-forward', tooltip);
}

/**
 * Advance time by a fixed interval composed of calendar-aware units.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichAdvanceInterval(config, label) {
  const { calendar } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Error.NoActiveCalendar');
  const increments = getTimeIncrements();
  let totalSeconds = 0;
  const parts = [];
  for (const [unit, secs] of Object.entries(increments)) {
    const raw = config[unit];
    if (raw == null) continue;
    const count = Number(raw);
    if (!Number.isFinite(count) || count === 0) continue;
    totalSeconds += secs * count;
    parts.push(`${count}${INTERVAL_UNIT_LABELS[unit] ?? unit}`);
  }
  if (totalSeconds === 0) return createErrorElement('CALENDARIA.Enricher.Error.InvalidInterval');
  const intervalLabel = parts.join(' ');
  const text = label || _loc('CALENDARIA.Enricher.Label.AdvanceInterval', { interval: intervalLabel });
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.AdvanceInterval', { interval: intervalLabel });
  return createContentLink('advanceInterval', text, { calAction: 'advanceInterval', calDeltaSeconds: String(totalSeconds) }, 'fa-forward', tooltip);
}

/**
 * Advance time to a named preset (sunrise/midday/noon/sunset/midnight).
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichAdvanceToPreset(config, label) {
  const preset = String(config.values?.[0] ?? config.preset ?? '').toLowerCase();
  if (!ADVANCE_PRESETS.includes(preset)) return createErrorElement('CALENDARIA.Enricher.Error.InvalidPreset', { value: preset });
  const presetLabel = _loc(`CALENDARIA.Enricher.Preset.${preset}`);
  const text = label || _loc('CALENDARIA.Enricher.Label.AdvanceToPreset', { preset: presetLabel });
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.AdvanceToPreset', { preset: presetLabel });
  return createContentLink('advanceToPreset', text, { calAction: 'advanceToPreset', calPreset: preset }, 'fa-forward', tooltip);
}

/**
 * Snap the clock to a specific time of day (HH:MM) without changing the date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichSetTime(config, label) {
  const { calendar } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Error.NoActiveCalendar');
  const token = config.values?.[0] ?? config.time;
  const parsed = parseClockToken(token, calendar);
  if (!parsed) return createErrorElement('CALENDARIA.Enricher.Error.InvalidTime', { value: String(token ?? '') });
  const text = label || _loc('CALENDARIA.Enricher.Label.SetTime', { time: parsed.label });
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.SetTime', { time: parsed.label });
  const mph = calendar?.days?.minutesPerHour ?? 60;
  const spm = calendar?.days?.secondsPerMinute ?? 60;
  const hour = Math.floor(parsed.targetSecondsOfDay / (mph * spm));
  const minute = Math.floor((parsed.targetSecondsOfDay % (mph * spm)) / spm);
  return createContentLink('setTime', text, { calAction: 'setTime', calHour: String(hour), calMinute: String(minute) }, 'fa-clock', tooltip);
}

/**
 * Jump to a specific date, preserving the current time of day.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichJumpToDate(config, label) {
  const { calendar } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Error.NoActiveCalendar');
  const date = parseDateFromValues(config.values);
  if (!date) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  const dateText = formatDate(date, 'dateLong', calendar);
  const text = label || _loc('CALENDARIA.Enricher.Label.JumpToDate', { date: dateText });
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.JumpToDate', { date: dateText });
  return createContentLink('jumpToDate', text, { calAction: 'jumpToDate', calYear: String(date.year), calMonth: String(date.month), calDay: String(date.day) }, 'fa-calendar-day', tooltip);
}

/**
 * Toggle the real-time TimeClock on/off.
 * @param {object} _config - Parsed enricher config (unused)
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichToggleClock(_config, label) {
  const text = label || _loc('CALENDARIA.Enricher.Label.ToggleClock');
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.ToggleClock');
  return createContentLink('toggleClock', text, { calAction: 'toggleClock' }, 'fa-play', tooltip);
}

/**
 * Set the current weather to a preset, optionally overriding temperature/period/zone.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichSetWeather(config, label) {
  const presetId = config.presetId ?? config.values?.[0];
  if (!presetId || typeof presetId !== 'string') return createErrorElement('CALENDARIA.Enricher.Error.InvalidPreset', { value: String(presetId ?? '') });
  const customPresets = WeatherManager.getCustomPresets?.() ?? [];
  const preset = getPreset(presetId, customPresets);
  if (!preset) return createErrorElement('CALENDARIA.Enricher.Error.InvalidPreset', { value: presetId });
  const options = {};
  if (config.temperature != null) options.temperature = Number(config.temperature);
  if (config.period != null) options.period = String(config.period);
  if (config.zoneId != null) options.zoneId = String(config.zoneId);
  if (config.allPeriods != null) options.allPeriods = config.allPeriods === true || config.allPeriods === 'true';
  const presetLabel = preset.label ? _loc(preset.label) : presetId;
  const text = label || _loc('CALENDARIA.Enricher.Label.SetWeather', { preset: presetLabel });
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.SetWeather', { preset: presetLabel });
  return createContentLink('setWeather', text, { calAction: 'setWeather', calPresetId: presetId, calOptions: JSON.stringify(options) }, 'fa-cloud', tooltip);
}

/**
 * Named note link.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichEvent(config, label) {
  const searchTerm = config.raw;
  if (!searchTerm) return createErrorElement('CALENDARIA.Enricher.Error.InvalidConfig');
  const notes = searchNotes(searchTerm);
  if (!notes.length) {
    const el = createElement('event', label || searchTerm, null, false);
    el.classList.add('calendaria-enricher--dimmed');
    return el;
  }
  const note = notes[0];
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Event', { value: note.name });
  return createContentLink('event', label || note.name, { calPageId: note.id }, 'fa-calendar-day', tooltip);
}

/**
 * Drop secret notes unless the user is a GM showing secret notes, matching the calendar views.
 * @param {object[]} notes - Note stubs
 * @returns {object[]} Notes the current user may see listed
 */
function withoutSecretNotes(notes) {
  if (game.user.isGM && game.settings.get(MODULE.ID, SETTINGS.SHOW_SECRET_NOTES)) return notes;
  return notes.filter((n) => n.flagData?.visibility !== NOTE_VISIBILITY.SECRET);
}

/**
 * Notes as clickable links for a date or `from to` range. Renders nothing when no notes match.
 * @param {object} config - Parsed enricher config
 * @param {object} calendar - Resolved calendar instance
 * @param {object} components - Resolved time components
 * @returns {HTMLElement} Enricher element
 */
function buildNoteLinks(config, calendar, components) {
  const range = parseTwoDates(config.values);
  const start = range ? range.date1 : config.values.length ? parseDateFromValues(config.values) : getCurrentDateTime(calendar, components);
  const end = range ? range.date2 : start;
  if (!start || !end) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  const container = document.createElement('span');
  container.classList.add('calendaria-enricher', 'calendaria-enricher--notes');
  const last = { year: end.year, month: end.month - 1, dayOfMonth: end.day - 1 };
  let date = { year: start.year, month: start.month - 1, dayOfMonth: start.day - 1 };
  for (let guard = 0; guard < 366 && compareDates(date, last) <= 0; guard++) {
    const dateStr = range ? formatDate({ year: date.year, month: date.month + 1, day: date.dayOfMonth + 1 }, 'dateLong', calendar) : null;
    for (const note of withoutSecretNotes(NoteManager.getNotesForDate(date.year, date.month, date.dayOfMonth))) {
      if (container.childNodes.length) container.append(', ');
      if (dateStr) {
        const dateEl = document.createElement('strong');
        dateEl.textContent = `${dateStr}: `;
        container.appendChild(dateEl);
      }
      container.appendChild(createContentLink('event', note.name, { calPageId: note.id }, 'fa-calendar-day', _loc('CALENDARIA.Enricher.Tooltip.Notes', { value: note.name })));
    }
    date = addDays(date, 1);
  }
  return container;
}

/**
 * Notes for a date.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichNotes(config, label) {
  const { calendar, components } = resolveCalendar(config);
  if (config.links) return buildNoteLinks(config, calendar, components);
  if (config.count) {
    const current = getCurrentDateTime(calendar, components);
    const scope = config.scope?.toLowerCase();
    let count;
    if (scope === 'month') {
      const yearZero = calendar?.years?.yearZero ?? 0;
      const internalMonth = current.month - 1;
      const daysInMonth = calendar?.getDaysInMonth(internalMonth, current.year - yearZero) ?? 30;
      count = withoutSecretNotes(
        NoteManager.getNotesInRange({ year: current.year, month: internalMonth, dayOfMonth: 0 }, { year: current.year, month: internalMonth, dayOfMonth: daysInMonth - 1 })
      ).length;
    } else count = withoutSecretNotes(NoteManager.getNotesForDate(current.year, current.month - 1, current.day - 1)).length;
    let text;
    if (count === 0) text = _loc('CALENDARIA.Enricher.Label.NoNotes');
    else if (count === 1) text = _loc('CALENDARIA.Enricher.Label.NoteCountOne');
    else text = _loc('CALENDARIA.Enricher.Label.NoteCount', { count });
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.NoteCount', { value: text });
    const configStr = scope ? `count=true scope=${scope}` : 'count=true';
    if (label) return createElement('notes', label, configStr, true, 'fa-note-sticky', tooltip);
    return createElement('notes', text, configStr, true, 'fa-note-sticky', tooltip);
  }
  let notes;
  let isLive = false;
  if (config.values.length > 0) {
    const date = parseDateFromValues(config.values);
    if (!date) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
    notes = withoutSecretNotes(NoteManager.getNotesForDate(date.year, date.month - 1, date.day - 1));
  } else {
    const current = getCurrentDateTime(calendar, components);
    notes = withoutSecretNotes(NoteManager.getNotesForDate(current.year, current.month - 1, current.day - 1));
    isLive = true;
  }
  if (!notes.length) {
    const noText = _loc('CALENDARIA.Enricher.Label.NoNotes');
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Notes', { value: noText });
    return createElement('notes', label || noText, isLive ? '' : null, isLive, 'fa-note-sticky', tooltip);
  }
  const text = notes.map((n) => n.name).join(', ');
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Notes', { value: text });
  return createElement('notes', label || text, isLive ? '' : null, isLive, 'fa-note-sticky', tooltip);
}

/**
 * Next note occurrence.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichNext(config, label) {
  const { calendar, components } = resolveCalendar(config);
  let searchTerm = config.raw;
  let countdown = false;
  if (config.values.length > 1 && config.values[config.values.length - 1].toLowerCase() === 'countdown') {
    countdown = true;
    searchTerm = config.values.slice(0, -1).join(' ');
  }
  const notes = searchNotes(searchTerm);
  if (!notes.length) return createErrorElement('CALENDARIA.Enricher.Error.NoteNotFound', { name: searchTerm });
  const note = notes[0];
  const stub = NoteManager.getNote(note.id);
  const current = getCurrentDateTime(calendar, components);
  const fromDate = { year: current.year, month: current.month - 1, dayOfMonth: current.day - 1 };
  const nextOccs = stub ? getNextOccurrences(stub.flagData, fromDate, 1).map(toPublic) : [];
  if (!nextOccs?.length) return createElement('next', label || note.name, config.raw, true, 'fa-calendar-day');
  const nextDate = nextOccs[0];
  if (countdown) {
    const days = daysBetween(toInternal(current), toInternal(nextDate));
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.NextOccurrenceCountdown', { name: note.name, value: formatCountdown(days) });
    return createElement('next', label || formatCountdown(days), config.raw, true, 'fa-hourglass-half', tooltip);
  }
  const dateText = formatDate(nextDate, 'dateLong', calendar);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.NextOccurrence', { name: note.name, date: dateText });
  return createContentLink('event', label || dateText, { calPageId: note.id }, 'fa-calendar-day', tooltip);
}

/**
 * Notes by category.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichCategory(config, label) {
  const presetId = config.raw;
  if (!presetId) return createErrorElement('CALENDARIA.Enricher.Error.InvalidConfig');
  const presets = NoteManager.getPresetDefinitions();
  const preset = presets.find((p) => p.id === presetId);
  const iconClass = preset?.icon?.replace('fas ', '') || 'fa-tag';
  const presetLabel = preset?.label || presetId;
  const notes = NoteManager.getNotesByPreset(presetId);
  if (!notes.length) {
    const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Category', { preset: presetLabel, count: '0' });
    return createElement('category', label || _loc('CALENDARIA.Enricher.Label.NoNotes'), null, false, iconClass, tooltip);
  }
  const text = notes.map((n) => n.name).join(', ');
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Category', { preset: presetLabel, count: String(notes.length) });
  return createElement('category', label || text, null, false, iconClass, tooltip);
}

/**
 * Chronicle range link — opens Chronicle locked to the date range on click.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichChronicle(config, label) {
  const { calendar } = resolveCalendar(config);
  if (!calendar) return createErrorElement('CALENDARIA.Enricher.Error.NoCalendar');
  const dates = parseTwoDates(config.values);
  if (!dates) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  const { date1: startPublic, date2: endPublic } = dates;
  const startText = formatDate(startPublic, 'dateLong', calendar);
  const endText = formatDate(endPublic, 'dateLong', calendar);
  const text = label || `${startText} - ${endText}`;
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.Chronicle', { start: startText, end: endText });
  const dataset = {
    calChronicleFromYear: startPublic.year,
    calChronicleFromMonth: startPublic.month - 1,
    calChronicleFromDay: startPublic.day - 1,
    calChronicleToYear: endPublic.year,
    calChronicleToMonth: endPublic.month - 1,
    calChronicleToDay: endPublic.day - 1
  };
  if (config.cal) dataset.calChronicleCalendarId = config.cal;
  if (config.categories) {
    const cats = String(config.categories)
      .split(',')
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    if (cats.length > 0) dataset.calChronicleCategories = cats.join(',');
  }
  return createContentLink('chronicle', text, dataset, 'fa-scroll', tooltip);
}

/**
 * Calendar summary.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichSummary(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const { target, weather, unavailable, denied } = resolveWeatherAt(config, calendar, components);
  if (denied) return unavailable;
  const parts = [];
  parts.push(formatDate(target.isStatic ? target.date : null, 'dateLong', calendar));
  if (weather?.labelText) parts.push(weather.labelText);
  const moon = calendar?.getMoonPhase?.(0, target.internal);
  if (moon) parts.push(_loc(moon.name));
  const text = label || parts.join(' · ');
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.CalendarSummary');
  const { configStr } = liveArgs(target, config.raw);
  return createContentLink('summary', text, { calYear: target.date.year, calMonth: target.date.month, calDay: target.date.day }, 'fa-calendar-days', tooltip, configStr);
}

/**
 * Daily almanac.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichAlmanac(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const { target, zoneId, weather, unavailable, denied } = resolveWeatherAt(config, calendar, components);
  if (denied) return unavailable;
  const { isLive, configStr } = liveArgs(target, config.raw);
  if (label) return createElement('almanac', label, configStr, isLive);
  const container = document.createElement('span');
  container.classList.add('calendaria-enricher', 'calendaria-enricher--almanac');
  if (isLive) {
    container.classList.add('calendaria-enricher--live');
    container.dataset.calType = 'almanac';
    container.dataset.calConfig = configStr;
  }
  const lines = [];
  lines.push(formatDate(target.isStatic ? target.date : null, 'dateFull', calendar));
  const season = calendar?.getCurrentSeason?.(target.internal);
  if (season) lines.push(`${_loc('CALENDARIA.Common.Season')}: ${_loc(season.name)}`);
  if (weather) {
    const temp = target.isStatic ? weather.temperature : WeatherManager.getTemperature(zoneId);
    const tempStr = temp != null ? ` ${WeatherManager.formatTemperature(temp)}` : '';
    lines.push(`${_loc('CALENDARIA.Common.Weather')}: ${weather.labelText}${tempStr}`);
    const windSpeed = weather.wind?.speed;
    if (windSpeed != null) {
      const windLabel = getWindLabel(windSpeed);
      const windDir = weather.wind?.direction;
      const dirStr = windDir != null ? ` ${degreesToCompass(windDir)}` : '';
      lines.push(`${_loc('CALENDARIA.Common.Wind')}: ${windLabel}${dirStr}`);
    }
  } else if (unavailable) lines.push(`${_loc('CALENDARIA.Common.Weather')}: ${unavailable.textContent}`);
  const moon = calendar?.getMoonPhase?.(0, target.internal);
  if (moon) {
    const phaseName = _loc(moon.name);
    lines.push(`${_loc('CALENDARIA.Common.Moon')}: ${phaseName}`);
  }
  const zone = resolveZone(config);
  const sunrise = calendar?.sunrise(target.internal, zone);
  const sunset = calendar?.sunset(target.internal, zone);
  if (sunrise != null && sunset != null) {
    const srLabel = _loc('CALENDARIA.Common.Sunrise');
    const ssLabel = _loc('CALENDARIA.Common.Sunset');
    lines.push(`${srLabel}: ${formatHoursToTime(sunrise)} | ${ssLabel}: ${formatHoursToTime(sunset)}`);
  }
  container.innerHTML = lines.map((l) => foundry.utils.escapeHTML(l)).join('<br>');
  container.dataset.tooltip = _loc('CALENDARIA.Enricher.Tooltip.DailyAlmanac');
  return container;
}

/**
 * Custom format string.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichFormat(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = resolveTargetDate(config, calendar, components, { positional: false });
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  const formatStr = stripControlTokens(config.raw);
  const text = formatDate(target.isStatic ? target.date : null, formatStr, calendar);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.FormattedDate', { value: text });
  const { isLive, configStr } = liveArgs(target, config.raw);
  return createElement('format', label || text, configStr, isLive, 'fa-calendar', tooltip);
}

/**
 * Remove the control tokens from a raw config so what remains is the author's format string.
 * @param {string} raw - Raw config string
 * @returns {string} Format string with date, zone, and calendar tokens removed
 */
function stripControlTokens(raw) {
  return (raw || '')
    .replace(/\b(?:date|zone|cal)=(?:"[^"]*"|\S+)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Date comparison.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichCompare(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const target = parseDateFromValues(config.values);
  if (!target) return createErrorElement('CALENDARIA.Enricher.Error.InvalidDate');
  const yearZero = calendar?.years?.yearZero ?? 0;
  const timeSinceText = timeSince({ year: target.year - yearZero, month: target.month - 1, dayOfMonth: target.day - 1 }, components);
  const days = Math.abs(daysBetween(toInternal(target), toInternal(getCurrentDateTime(calendar, components))));
  const unit = days === 1 ? _loc('CALENDARIA.Common.UnitDay') : _loc('ATLAS.Common.Days');
  const text = `${timeSinceText} (${days} ${unit})`;
  const targetStr = formatDate(target, 'dateLong', calendar);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.DateComparison', { value: targetStr });
  return createContentLink('compare', label || text, { calYear: target.year, calMonth: target.month, calDay: target.day }, 'fa-scale-balanced', tooltip, config.raw);
}

/**
 * Date preview.
 * @param {object} config - Parsed enricher config
 * @param {string|null} label - Custom label override
 * @returns {HTMLElement} Enricher element
 */
function enrichPeek(config, label) {
  const { calendar, components } = resolveCalendar(config);
  const ops = parseDateMath(config.raw);
  if (!ops.length) return createErrorElement('CALENDARIA.Enricher.Error.InvalidMath', { input: config.raw });
  const target = resolveTargetDate(config, calendar, components, { positional: false });
  const blocked = blockedElement(target, components);
  if (blocked) return blocked;
  let date = target.date;
  for (const op of ops) {
    switch (op.unit) {
      case 'd':
        date = toPublic(addDays(toInternal(date), op.amount));
        break;
      case 'm':
        date = toPublic(addMonths(toInternal(date), op.amount));
        break;
      case 'y':
        date = toPublic(addYears(toInternal(date), op.amount));
        break;
    }
  }
  const text = formatDate(date, 'dateLong', calendar);
  const tooltip = _loc('CALENDARIA.Enricher.Tooltip.DatePreview', { expr: config.raw, value: text });
  return createContentLink('peek', label || text, { calYear: date.year, calMonth: date.month, calDay: date.day }, 'fa-calendar', tooltip);
}

/**
 * Search notes.
 * @param {string} term - Search term
 * @returns {object[]} Matching notes
 */
function searchNotes(term) {
  const lower = term.toLowerCase();
  return NoteManager.getAllNotes().filter((note) => {
    if (note.name.toLowerCase().includes(lower)) return true;
    if (note.content?.toLowerCase().includes(lower)) return true;
    return false;
  });
}

/** Batch refresh manager for live enricher elements. */
class LiveUpdateManager {
  static #debounceTimer = null;
  static #refreshFn = null;

  /**
   * Set up hooks for live refresh.
   * @param {Function} refreshFn - Callback to refresh a single element
   */
  static initialize(refreshFn) {
    this.#refreshFn = refreshFn;
    Hooks.on('updateWorldTime', () => this.scheduleRefresh());
    Hooks.on(HOOKS.CALENDAR_SWITCHED, () => this.scheduleRefresh());
    Hooks.on(HOOKS.WEATHER_CHANGE, () => this.scheduleRefresh());
  }

  /** Schedule debounced refresh. */
  static scheduleRefresh() {
    if (this.#debounceTimer) clearTimeout(this.#debounceTimer);
    this.#debounceTimer = setTimeout(() => this.#batchRefresh(), 100);
  }

  /** Process batch in animation frames. */
  static #batchRefresh() {
    const elements = document.querySelectorAll('.calendaria-enricher--live');
    if (!elements.length) return;
    const batch = Array.from(elements);
    let index = 0;
    const process = () => {
      const end = Math.min(index + 20, batch.length);
      for (; index < end; index++) if (batch[index].isConnected) this.#refreshFn(batch[index]);
      if (index < batch.length) requestAnimationFrame(process);
    };
    requestAnimationFrame(process);
  }
}

/**
 * Enricher dispatcher.
 * @param {object} match - Regex match result
 * @param {object} options - Enrichment options from Foundry; `options.relativeTo` is the source document when available
 * @returns {Promise<HTMLElement|null>} Element to insert, or null to leave raw text
 */
async function enrichCalendaria(match, options) {
  const { type, config: configStr, label } = match.groups;
  const typeLower = type.toLowerCase();
  const handler = handlers[typeLower];
  if (!handler) {
    ATLAS.log(2, `Unknown enricher type: ${type}`);
    return null;
  }
  if (!CalendarManager.getActiveCalendar()) return createElement(typeLower, label || '', configStr?.trim() || '', true, 'fa-spinner fa-spin');
  const config = parseConfig(configStr);
  config._options = options;
  const result = await handler(config, label);
  return label ? applyLabel(result, label) : result;
}

/**
 * Strip live attributes for custom labels.
 * @param {HTMLElement} element - Enricher element to modify
 * @param {string} _label - Custom label (unused)
 * @returns {HTMLElement|null} Modified element or null
 */
function applyLabel(element, _label) {
  if (!element) return null;
  element.classList.remove('calendaria-enricher--live');
  delete element.dataset.calType;
  delete element.dataset.calConfig;
  return element;
}

/**
 * Refresh a live enricher element.
 * @param {HTMLElement} el - The element to refresh
 */
function refreshElement(el) {
  if (!CalendarManager.getActiveCalendar()) return;
  const type = el.dataset.calType;
  const configStr = el.dataset.calConfig || '';
  const handler = handlers[type];
  if (!handler) return;
  const config = parseConfig(configStr);
  const newEl = handler(config, null);
  if (!newEl) return;
  if (!newEl.classList.contains('calendaria-enricher--live')) newEl.classList.add('calendaria-enricher--live');
  newEl.dataset.calType = type;
  newEl.dataset.calConfig = configStr;
  el.replaceWith(newEl);
}

/**
 * Dispatch a click on an action enricher button (advance time / set weather).
 * @param {string} action - Action name from `data-cal-action`
 * @param {DOMStringMap} dataset - Element dataset carrying action params
 */
async function dispatchEnricherAction(action, dataset) {
  const api = CALENDARIA.api;
  switch (action) {
    case 'advanceToTime': {
      const target = Number(dataset.calTargetSeconds);
      if (!Number.isFinite(target)) return;
      const direction = dataset.calDirection || 'forward';
      const calendar = CalendarManager.getActiveCalendar();
      const components = game.time.components;
      const mph = calendar?.days?.minutesPerHour ?? 60;
      const spm = calendar?.days?.secondsPerMinute ?? 60;
      const hpd = calendar?.days?.hoursPerDay ?? 24;
      const secsPerDay = hpd * mph * spm;
      const currentSecondsOfDay = (components.hour ?? 0) * mph * spm + (components.minute ?? 0) * spm + (components.second ?? 0);
      let delta = target - currentSecondsOfDay;
      if (direction === 'nearest') {
        if (delta > secsPerDay / 2) delta -= secsPerDay;
        else if (delta < -secsPerDay / 2) delta += secsPerDay;
      } else if (delta <= 0) delta += secsPerDay;
      await api.advanceTime(delta);
      return;
    }
    case 'advanceInterval': {
      const delta = Number(dataset.calDeltaSeconds);
      if (!Number.isFinite(delta) || delta === 0) return;
      await api.advanceTime(delta);
      return;
    }
    case 'advanceToPreset': {
      const preset = dataset.calPreset;
      if (!preset) return;
      await api.advanceTimeToPreset(preset);
      return;
    }
    case 'setTime': {
      const hour = Number(dataset.calHour);
      const minute = Number(dataset.calMinute);
      if (!Number.isFinite(hour) || !Number.isFinite(minute)) return;
      await api.setDateTime({ hour, minute, second: 0 });
      return;
    }
    case 'jumpToDate': {
      const year = Number(dataset.calYear);
      const month = Number(dataset.calMonth);
      const day = Number(dataset.calDay);
      if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return;
      await api.jumpToDate({ year, month, day });
      return;
    }
    case 'toggleClock': {
      TimeClock.toggle();
      return;
    }
    case 'setWeather': {
      const presetId = dataset.calPresetId;
      if (!presetId) return;
      let options = {};
      try {
        options = JSON.parse(dataset.calOptions || '{}');
      } catch {
        options = {};
      }
      await WeatherManager.setWeather(presetId, options);
      return;
    }
  }
}

/**
 * Navigate calendar to a date.
 * @param {number} year - Display year
 * @param {number} month - Month (1-indexed)
 * @param {number} day - Day (1-indexed)
 */
async function navigateToDate(year, month, day) {
  const dateObj = { year, month: month - 1, dayOfMonth: day - 1 };
  const pref = game.settings.get(MODULE.ID, SETTINGS.ENRICHER_CLICK_TARGET);
  const useMiniCal = pref === 'minical' || (pref === 'auto' && MiniCal.instance?.rendered && !BigCal.instance?.rendered);
  if (useMiniCal) {
    const mini = MiniCal.show();
    if (mini) {
      mini.selectDate(dateObj);
      await mini.render({ force: true });
    }
  } else {
    const instance = BigCal.show();
    if (instance) {
      instance.selectDate(dateObj);
      await instance.render({ force: true });
    }
  }
}

/** Register enrichers with Foundry. */
export function registerEnrichers() {
  CONFIG.TextEditor.enrichers.push({
    pattern: /\[\[cal\.(?<type>\w+)(?:\s+(?<config>[^\]]*?))?]](?:{(?<label>[^}]+)})?/gi,
    enricher: enrichCalendaria
  });
  document.body.addEventListener('click', (e) => {
    const link = e.target.closest('.calendaria-enricher--link');
    if (!link) return;
    e.preventDefault();
    const action = link.dataset.calAction;
    if (action) {
      dispatchEnricherAction(action, link.dataset);
      return;
    }
    const pageId = link.dataset.calPageId;
    if (pageId) {
      const page = NoteManager.getFullNote(pageId);
      if (page) page.sheet.render(true, { mode: 'view' });
      return;
    }
    const year = link.dataset.calYear;
    const month = link.dataset.calMonth;
    const day = link.dataset.calDay;
    if (year && month && day) navigateToDate(Number(year), Number(month), Number(day));
  });
  document.body.addEventListener('click', (e) => {
    const link = e.target.closest('.calendaria-enricher--chronicle.calendaria-enricher--link');
    if (!link) return;
    e.preventDefault();
    e.stopPropagation();
    const ds = link.dataset;
    const startDate = { year: Number(ds.calChronicleFromYear), month: Number(ds.calChronicleFromMonth), dayOfMonth: Number(ds.calChronicleFromDay) };
    const endDate = { year: Number(ds.calChronicleToYear), month: Number(ds.calChronicleToMonth), dayOfMonth: Number(ds.calChronicleToDay) };
    const categoryFilter = ds.calChronicleCategories ? ds.calChronicleCategories.split(',').filter((c) => c) : null;
    Chronicle.show({ startDate, endDate, lockedRange: true, calendarId: ds.calChronicleCalendarId || null, categoryFilter });
  });
  LiveUpdateManager.initialize(refreshElement);
  Hooks.once('calendaria.ready', () => LiveUpdateManager.scheduleRefresh());
}
