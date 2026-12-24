import { resolveRandomizedPhase } from '../../data/_module.mjs';
import WeatherManager from '../../weather/weather-manager.mjs';
import { normalizeRawDoy } from '../calendar-math.mjs';
import { canViewMoons } from '../permissions.mjs';
import { isMoonVisible } from './moon-utils.mjs';

/**
 * Resolve a convenience array getter from a calendar object.
 * @param {object} calendar - Calendar model or plain data object
 * @param {string} getter - Getter name (e.g., 'monthsArray')
 * @param {string} path - Dot-separated path to the keyed object (e.g., 'months.values')
 * @returns {Array<object>} Ordered array of collection items
 */
function resolveArray(calendar, getter, path) {
  if (calendar?.[getter]) return calendar[getter];
  const obj = path.split('.').reduce((o, k) => o?.[k], calendar);
  return obj ? Object.values(obj) : [];
}

/**
 * Get ordinal suffix for a number.
 * @param {number} n - Number
 * @returns {string} - Number with ordinal suffix (1st, 2nd, 3rd, etc.)
 */
export function ordinal(n) {
  const s = [_loc('CALENDARIA.Format.Ordinal.Th'), _loc('CALENDARIA.Format.Ordinal.St'), _loc('CALENDARIA.Format.Ordinal.Nd'), _loc('CALENDARIA.Format.Ordinal.Rd')];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * Convert a number to Roman numerals.
 * @param {number} n - Number (1-3999)
 * @returns {string} - Roman numeral string
 */
export function toRomanNumeral(n) {
  if (n < 1 || n > 3999) return String(n);
  const values = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
  const numerals = ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I'];
  let result = '';
  for (let i = 0; i < values.length; i++) {
    while (n >= values[i]) {
      result += numerals[i];
      n -= values[i];
    }
  }
  return result;
}

/**
 * Weekday for plain calendar objects without `_computeDayOfWeek`.
 * @param {object} calendar - The calendar data
 * @param {number} internalYear - Internal year (display year minus yearZero)
 * @param {number} month - Month index
 * @param {number} dayOfMonth - 0-indexed day of month
 * @param {number} dayOfYear - 0-indexed day of year
 * @param {number} weekdayCount - Number of weekdays
 * @returns {number} 0-based weekday index
 */
function fallbackWeekday(calendar, internalYear, month, dayOfMonth, dayOfYear, weekdayCount) {
  let totalDaysFromPriorYears = 0;
  if (calendar?.totalDaysBeforeYear) {
    totalDaysFromPriorYears = calendar.totalDaysBeforeYear(internalYear);
  } else if (calendar?.getDaysInYear) {
    if (internalYear > 0) for (let y = 0; y < internalYear; y++) totalDaysFromPriorYears += calendar.getDaysInYear(y);
    else if (internalYear < 0) for (let y = -1; y >= internalYear; y--) totalDaysFromPriorYears -= calendar.getDaysInYear(y);
  }
  const totalDays = totalDaysFromPriorYears + dayOfYear;
  const firstWeekday = calendar?.effectiveFirstWeekday ?? calendar?.years?.firstWeekday ?? 0;
  const nonCountingFestivalsInYear = calendar?.countNonWeekdayFestivalsBefore?.({ year: internalYear, month, dayOfMonth }) ?? 0;
  const nonCountingFestivalsFromPriorYears = calendar?.countNonWeekdayFestivalsBeforeYear?.(internalYear) ?? 0;
  const intercalaryInYear = calendar?.countIntercalaryDaysBefore?.({ year: internalYear, month, dayOfMonth }) ?? 0;
  const intercalaryFromPriorYears = calendar?.countIntercalaryDaysBeforeYear?.(internalYear) ?? 0;
  const nonCountingTotal = nonCountingFestivalsFromPriorYears + nonCountingFestivalsInYear + intercalaryFromPriorYears + intercalaryInYear;
  const countingDays = totalDays - nonCountingTotal;
  const cyclePos = calendar?._computeCyclePosition?.({ year: internalYear, month, dayOfMonth }) ?? calendar?.resolveCyclePosition?.(countingDays);
  if (cyclePos) return cyclePos.weekdayIndex;
  return weekdayCount > 0 ? (((countingDays + firstWeekday) % weekdayCount) + weekdayCount) % weekdayCount : 0;
}

/**
 * Wrap a function so it runs at most once.
 * @param {Function} compute - Function producing the value
 * @returns {Function} Function returning the cached value
 */
function once(compute) {
  let done = false;
  let value;
  return () => {
    if (!done) {
      value = compute();
      done = true;
    }
    return value;
  };
}

/**
 * Add properties that are computed when read.
 * @param {object} target - Object to extend
 * @param {Object<string, Function>} lazy - Property name to value function
 * @returns {object} The target
 */
function withLazy(target, lazy) {
  for (const [key, get] of Object.entries(lazy)) Object.defineProperty(target, key, { get, enumerable: true });
  return target;
}

/**
 * Prepared date parts passed to formatters.
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components { year, month, dayOfMonth (0-indexed), hour, minute, second }
 * @returns {object} - Object with all formatting parts
 */
export function dateFormattingParts(calendar, components) {
  const { year: displayYear, month, dayOfMonth, hour = 0, minute = 0, second = 0 } = components;
  const yearZero = calendar?.years?.yearZero ?? 0;
  const internalYear = displayYear - yearZero;
  const isMonthless = calendar?.isMonthless ?? false;
  const months = resolveArray(calendar, 'monthsArray', 'months.values');
  const monthData = isMonthless ? null : months[month];
  const festivalDay = calendar?.findFestivalDay?.({ ...components, year: internalYear, dayOfMonth });
  const isIntercalaryMonth = monthData?.type === 'intercalary';
  const isIntercalaryFestival = festivalDay?.countsForWeekday === false || isIntercalaryMonth;
  const intercalaryName = isIntercalaryMonth && monthData ? _loc(monthData.name) : festivalDay ? _loc(festivalDay.name) : '';
  const monthName = isIntercalaryFestival ? intercalaryName : isMonthless ? '' : monthData ? _loc(monthData.name) : _loc('CALENDARIA.Common.MonthFallback', { num: month + 1 });
  const monthAbbr = isIntercalaryFestival ? intercalaryName.slice(0, 3) : isMonthless ? '' : monthData?.abbreviation ? _loc(monthData.abbreviation) : monthName.slice(0, 3);
  const weekdays = resolveArray(calendar, 'weekdaysArray', 'days.values');
  let daysInMonthsBefore = 0;
  if (!isMonthless && calendar?.getDaysInMonth) for (let m = 0; m < month; m++) daysInMonthsBefore += calendar.getDaysInMonth(m, internalYear);
  else if (!isMonthless) daysInMonthsBefore = months.slice(0, month).reduce((sum, m) => sum + (m.days || 0), 0);
  const dayOfYear = isMonthless ? dayOfMonth : daysInMonthsBefore + dayOfMonth;
  const weekday = calendar?._computeDayOfWeek
    ? calendar._computeDayOfWeek({ year: internalYear, month, dayOfMonth })
    : fallbackWeekday(calendar, internalYear, month, dayOfMonth, dayOfYear, weekdays.length);
  const weekdayData = (calendar?.getWeekdaysForMonth?.(month) ?? weekdays)[weekday];
  const weekdayName = !isIntercalaryFestival && weekdayData?.name ? _loc(weekdayData.name) : '';
  const weekdayAbbr = isIntercalaryFestival ? '' : weekdayData?.abbreviation ? _loc(weekdayData.abbreviation) : weekdayName.slice(0, 3);
  const hoursPerDay = calendar?.days?.hoursPerDay ?? 24;
  const midday = Math.floor(hoursPerDay / 2);
  const hour12 = hour === 0 ? midday : hour > midday ? hour - midday : hour;
  const amPm = calendar?.amPmNotation ?? {};
  const isPM = hour >= midday;
  const meridiemFull = isPM ? amPm.pm || 'PM' : amPm.am || 'AM';
  const meridiemAbbr = isPM ? amPm.pmAbbr || meridiemFull : amPm.amAbbr || meridiemFull;
  const eraParts = once(() => {
    const matchingEras = [];
    for (const era of resolveArray(calendar, 'erasArray', 'eras')) {
      if (displayYear >= era.startYear && (era.endYear == null || displayYear <= era.endYear)) {
        const name = _loc(era.name);
        const abbr = era.abbreviation ? _loc(era.abbreviation) : name.slice(0, 2);
        matchingEras.push({ name, abbr, yearInEra: displayYear - era.startYear + 1 });
      }
    }
    const primaryEra = matchingEras[0] || {};
    return { matchingEras, name: primaryEra.name || '', abbr: primaryEra.abbr || '', year: primaryEra.yearInEra || '' };
  });
  const yearName = once(() => {
    const entry = (calendar?.years?.names || []).find((e) => e.year === displayYear);
    return entry ? _loc(entry.name) : '';
  });
  const season = once(() => {
    const rawSeason = calendar?.getCurrentSeason?.({ year: internalYear, month, dayOfMonth, hour, minute, second });
    const aliasZone = WeatherManager?.getActiveZone?.(null, globalThis.game?.scenes?.active);
    const currentSeason = WeatherManager?.applySeasonAlias?.(rawSeason, aliasZone) ?? rawSeason;
    if (!currentSeason) return { name: '', abbr: '', index: -1 };
    const name = _loc(currentSeason.name);
    const abbr = currentSeason.abbreviation ? _loc(currentSeason.abbreviation) : name.slice(0, 3);
    return { name, abbr, index: resolveArray(calendar, 'seasonsArray', 'seasons.values').indexOf(rawSeason) };
  });
  const daysPerWeek = weekdays.length || 7;
  const cycleComponents = { year: internalYear, month, dayOfMonth };
  const weekOfYear = once(() => calendar?.weekNumberInYear?.(cycleComponents) ?? Math.ceil((dayOfYear + 1) / daysPerWeek));
  const weekOfMonth = once(() => {
    const cycled = calendar?.weekNumberInMonth?.(cycleComponents);
    if (cycled != null) return cycled;
    let monthOffset = 0;
    if (!isMonthless && weekdays.length) {
      const firstWeekday = calendar?._computeDayOfWeek
        ? calendar._computeDayOfWeek({ year: internalYear, month, dayOfMonth: 0 })
        : fallbackWeekday(calendar, internalYear, month, 0, daysInMonthsBefore, weekdays.length);
      const weekStartId = calendar?.years?.weekStartWeekdayId;
      const weekStartIdx = Math.max(0, weekStartId ? Object.keys(calendar?.days?.values ?? {}).indexOf(weekStartId) : 0);
      monthOffset = (((firstWeekday - weekStartIdx) % daysPerWeek) + daysPerWeek) % daysPerWeek;
    }
    return Math.ceil((dayOfMonth + 1 + monthOffset) / daysPerWeek);
  });
  const namedWeek = once(() => {
    let currentWeek = null;
    if (typeof calendar?.getCurrentWeek === 'function') {
      currentWeek = calendar.getCurrentWeek({ year: internalYear, month, dayOfMonth });
    } else {
      const weekNames = resolveArray(calendar, 'namedWeeksArray', 'weeks.names');
      if (weekNames.length && daysPerWeek > 0) {
        const weekIndex = (calendar?.weeks?.type || 'year-based') === 'month-based' ? dayOfMonth : dayOfYear;
        let weekNumber = Math.floor(weekIndex / daysPerWeek) + 1;
        let entry = weekNames.find((w) => Number(w.weekNumber) === weekNumber);
        if (!entry && calendar?.weeks?.repeat) {
          const maxWeekNumber = weekNames.reduce((max, w) => Math.max(max, Number(w.weekNumber) || 0), 0);
          if (maxWeekNumber > 0) entry = weekNames.find((w) => Number(w.weekNumber) === ((weekNumber - 1) % maxWeekNumber) + 1);
        }
        if (entry) currentWeek = { weekName: _loc(entry.name), weekAbbr: entry.abbreviation ? _loc(entry.abbreviation) : _loc(entry.name).slice(0, 3) };
      }
    }
    const name = currentWeek?.weekName || '';
    return { name, abbr: currentWeek?.weekAbbr || name.slice(0, 3) };
  });
  const namedDay = once(() => {
    let currentDayName = null;
    if (typeof calendar?.getCurrentDayName === 'function') {
      currentDayName = calendar.getCurrentDayName({ year: internalYear, month, dayOfMonth });
    } else {
      const dayNames = resolveArray(calendar, 'namedDaysArray', 'days.names');
      if (dayNames.length) {
        const dayIndex = (calendar?.days?.nameMode || 'year-based') === 'month-based' ? dayOfMonth : dayOfYear;
        let dayNumber = dayIndex + 1;
        let entry = dayNames.find((d) => Number(d.dayNumber) === dayNumber);
        if (!entry && calendar?.days?.nameRepeat) {
          const maxDayNumber = dayNames.reduce((max, d) => Math.max(max, Number(d.dayNumber) || 0), 0);
          if (maxDayNumber > 0) entry = dayNames.find((d) => Number(d.dayNumber) === ((dayNumber - 1) % maxDayNumber) + 1);
        }
        if (entry) currentDayName = { dayName: _loc(entry.name), dayAbbr: entry.abbreviation ? _loc(entry.abbreviation) : _loc(entry.name).slice(0, 3) };
      }
    }
    const name = currentDayName?.dayName || '';
    return { name, abbr: currentDayName?.dayAbbr || name.slice(0, 3) };
  });
  const climateZone = once(() => {
    const activeZone = calendar?.getActiveClimateZone?.();
    return activeZone ? (activeZone.name ? _loc(activeZone.name) : activeZone.id || '') : '';
  });
  const seasonNumber = () => (season().index >= 0 ? season().index + 1 : '');
  return withLazy(
    {
      y: displayYear,
      yy: String(displayYear).slice(-2),
      yyyy: String(displayYear).padStart(4, '0'),
      M: isIntercalaryFestival || isMonthless ? '' : month + 1,
      MM: isIntercalaryFestival || isMonthless ? '' : String(month + 1).padStart(2, '0'),
      MMM: monthAbbr,
      MMMM: monthName,
      Mo: isIntercalaryFestival || isMonthless ? '' : ordinal(month + 1),
      D: isMonthless ? dayOfYear + 1 : dayOfMonth + 1,
      DD: isMonthless ? String(dayOfYear + 1).padStart(2, '0') : String(dayOfMonth + 1).padStart(2, '0'),
      Do: isMonthless ? ordinal(dayOfYear + 1) : ordinal(dayOfMonth + 1),
      DDD: String(dayOfYear + 1).padStart(3, '0'),
      E: weekdayAbbr,
      EE: weekdayAbbr,
      EEE: weekdayAbbr,
      EEEE: weekdayName,
      EEEEE: weekdayName?.charAt(0) || '',
      e: isIntercalaryFestival ? '' : weekday,
      d: isIntercalaryFestival ? '' : weekday,
      dd: weekdayAbbr?.slice(0, 2) || '',
      ddd: weekdayAbbr,
      dddd: weekdayName,
      H: hour,
      HH: String(hour).padStart(2, '0'),
      h: hour12,
      hh: String(hour12).padStart(2, '0'),
      m: minute,
      mm: String(minute).padStart(2, '0'),
      s: second,
      ss: String(second).padStart(2, '0'),
      A: meridiemAbbr,
      a: meridiemAbbr.toLowerCase(),
      meridiemFull: meridiemFull,
      dayOfYear: dayOfYear
    },
    {
      yearName,
      w: weekOfYear,
      ww: () => String(weekOfYear()).padStart(2, '0'),
      W: weekOfMonth,
      namedWeek: () => namedWeek().name,
      namedWeekAbbr: () => namedWeek().abbr,
      namedDay: () => namedDay().name,
      namedDayAbbr: () => namedDay().abbr,
      G: () => eraParts().abbr,
      GG: () => eraParts().abbr,
      GGG: () => eraParts().abbr,
      GGGG: () => eraParts().name,
      era: () => eraParts().name,
      eraAbbr: () => eraParts().abbr,
      eraYear: () => eraParts().year,
      matchingEras: () => eraParts().matchingEras,
      Q: seasonNumber,
      QQ: () => (season().index >= 0 ? String(seasonNumber()).padStart(2, '0') : ''),
      QQQ: () => season().abbr,
      QQQQ: () => season().name,
      season: () => season().name,
      seasonAbbr: () => season().abbr,
      seasonIndex: () => season().index,
      z: () => climateZone().slice(0, 3),
      zzzz: climateZone
    }
  );
}

/**
 * Format date as short (e.g., "5 Jan").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatShort(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  return `${parts.D} ${parts.MMM}`;
}

/**
 * Format date as long (e.g., "5 January, 1492").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatLong(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  return `${parts.D} ${parts.MMMM}, ${parts.y}`;
}

/**
 * Format date as full (e.g., "Monday, 5 January 1492").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatFull(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  return `${parts.dddd}, ${parts.D} ${parts.MMMM} ${parts.y}`;
}

/**
 * Format date with ordinal (e.g., "5th of January, Second Age").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatOrdinal(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  let result = _loc('CALENDARIA.Format.OrdinalDate', { day: parts.Do, month: parts.MMMM });
  if (parts.era) result += `, ${parts.era}`;
  return result;
}

/**
 * Format date as fantasy (e.g., "5th of January, 1492 Second Age").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatFantasy(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  let result = `${parts.Do} of ${parts.MMMM}, ${parts.y}`;
  if (parts.era) result += ` ${parts.era}`;
  return result;
}

/**
 * Format time as 24h (e.g., "14:30").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatTime(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  return `${parts.HH}:${parts.mm}`;
}

/**
 * Format time as 12h (e.g., "2:30 PM").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatTime12(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  return `${parts.h}:${parts.mm} ${parts.A}`;
}

/**
 * Format as datetime 24h (e.g., "5 January 1492, 14:30").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatDateTime(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  return `${parts.D} ${parts.MMMM} ${parts.y}, ${parts.HH}:${parts.mm}`;
}

/**
 * Format as datetime 12h (e.g., "5 January 1492, 2:30 PM").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatDateTime12(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  return `${parts.D} ${parts.MMMM} ${parts.y}, ${parts.h}:${parts.mm} ${parts.A}`;
}

/**
 * Format time to approximate value (e.g., "Dawn", "Noon", "Night").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @param {object} [zone] - Optional climate zone for latitude-based daylight
 * @returns {string} - Formatted string
 */
export function formatApproximateTime(calendar, components, zone = null) {
  const { hour = 0 } = components;
  const hoursPerDay = calendar?.days?.hoursPerDay ?? 24;
  const sunriseHour = calendar?.sunrise?.(components, zone) ?? hoursPerDay * 0.25;
  const sunsetHour = calendar?.sunset?.(components, zone) ?? hoursPerDay * 0.75;
  const daylightHours = sunsetHour - sunriseHour;
  const dayProgress = (hour - sunriseHour) / daylightHours;
  const nightProgress = hour >= sunsetHour ? (hour - sunsetHour) / (hoursPerDay - daylightHours) : hour < sunriseHour ? (hour + hoursPerDay - sunsetHour) / (hoursPerDay - daylightHours) : -1;
  let formatter;
  if (nightProgress > 0.96 && dayProgress < 0.04) formatter = 'Sunrise';
  else if (dayProgress > 0.96 && nightProgress < 0.04) formatter = 'Sunset';
  else if (dayProgress > 0.45 && dayProgress < 0.55) formatter = 'Noon';
  else if (nightProgress > 0.45 && nightProgress < 0.55) formatter = 'Midnight';
  else if (nightProgress > 0.84 && dayProgress < 0) formatter = 'Dawn';
  else if (dayProgress > 1 && nightProgress < 0.16) formatter = 'Dusk';
  else if (dayProgress > 0 && dayProgress < 0.5) formatter = 'Morning';
  else if (dayProgress >= 0.5 && dayProgress <= 0.85) formatter = 'Afternoon';
  else if (dayProgress > 0.85 && nightProgress < 0) formatter = 'Evening';
  else formatter = 'Night';
  const COMMON_OVERRIDES = { Midnight: 'ATLAS.Common.Midnight', Night: 'CALENDARIA.Common.Night' };
  return _loc(COMMON_OVERRIDES[formatter] ?? `CALENDARIA.Format.ApproxTime.${formatter}`);
}

/**
 * Format date to approximate value based on season (e.g., "Early Spring", "Mid-Winter").
 * @param {object} calendar - The calendar data
 * @param {object} components - Time components
 * @returns {string} - Formatted string
 */
export function formatApproximateDate(calendar, components) {
  const parts = dateFormattingParts(calendar, components);
  const rawSeason = calendar?.getCurrentSeason?.({ ...components, year: components.year - (calendar?.years?.yearZero ?? 0) });
  if (!rawSeason) return parts.MMMM;
  const aliasZone = WeatherManager?.getActiveZone?.(null, globalThis.game?.scenes?.active);
  const season = WeatherManager?.applySeasonAlias?.(rawSeason, aliasZone) ?? rawSeason;
  const seasonName = _loc(season.name);
  const monthsValues = resolveArray(calendar, 'monthsArray', 'months.values');
  let dayOfYear;
  if (calendar?._calculateDayOfYear) dayOfYear = calendar._calculateDayOfYear(components);
  else {
    dayOfYear = components.dayOfMonth;
    for (let i = 0; i < components.month; i++) dayOfYear += calendar?.getDaysInMonth?.(i, components.year) ?? monthsValues[i]?.days ?? 0;
  }
  let seasonStart = 0;
  let seasonEnd = 365;
  const seasonsArray = resolveArray(calendar, 'seasonsArray', 'seasons.values');
  const seasonIdx = seasonsArray.indexOf(season);
  if (season.monthStart != null && season.monthEnd != null) {
    seasonStart = season.dayStart ?? 0;
    for (let i = 0; i < season.monthStart; i++) seasonStart += monthsValues[i]?.days ?? 0;
    seasonEnd = season.dayEnd ?? (monthsValues[season.monthEnd]?.days ?? 30) - 1;
    for (let i = 0; i < season.monthEnd; i++) seasonEnd += monthsValues[i]?.days ?? 0;
  } else if (seasonIdx >= 0 && calendar?.seasons?.type === 'periodic' && calendar?._calculatePeriodicSeasonBounds) {
    const bounds = calendar._calculatePeriodicSeasonBounds(seasonIdx, calendar.getDaysInYear?.(components.year));
    seasonStart = bounds.dayStart;
    seasonEnd = bounds.dayEnd;
  } else if (season.dayStart !== undefined) {
    seasonStart = normalizeRawDoy(season.dayStart, calendar, components.year);
    seasonEnd = season.dayEnd != null ? normalizeRawDoy(season.dayEnd, calendar, components.year) : 365;
  }
  let seasonLength, seasonPercent;
  if (seasonStart <= seasonEnd) {
    seasonLength = seasonEnd - seasonStart + 1;
    seasonPercent = (dayOfYear - seasonStart) / seasonLength;
  } else {
    const daysInYear = calendar?.getDaysInYear?.(components.year) ?? 365;
    seasonLength = daysInYear - seasonStart + seasonEnd + 1;
    if (dayOfYear >= seasonStart) seasonPercent = (dayOfYear - seasonStart) / seasonLength;
    else seasonPercent = (dayOfYear + daysInYear - seasonStart) / seasonLength;
  }
  let formatter;
  if (seasonPercent <= 0.33) formatter = 'Early';
  else if (seasonPercent >= 0.66) formatter = 'Late';
  else formatter = 'Mid';
  return _loc(`CALENDARIA.Format.ApproxDate.${formatter}`, { season: seasonName });
}

/** Format tokens, longest-first per letter. */
/** Plain format tokens, longest first within each letter so the pattern matches greedily. */
const FORMAT_TOKENS = [
  'YYYY',
  'YY',
  'Y',
  'MMMM',
  'MMM',
  'MM',
  'Mo',
  'M',
  'EEEEE',
  'EEEE',
  'EEE',
  'EE',
  'E',
  'dddd',
  'ddd',
  'dd',
  'Do',
  'DDD',
  'DD',
  'D',
  'd',
  'e',
  'GGGG',
  'GGG',
  'GG',
  'G',
  'QQQQ',
  'QQQ',
  'QQ',
  'Q',
  'zzzz',
  'z',
  'ww',
  'w',
  'W',
  'HH',
  'H',
  'hh',
  'h',
  'mm',
  'm',
  'ss',
  's',
  'A',
  'a'
];

const TOKEN_REGEX = new RegExp(`\\[([^\\]]+)]|{([^}]+)}|${FORMAT_TOKENS.join('|')}`, 'g');

/** Placeholder left by a token that resolved to nothing. */
const EMPTY_TOKEN = '\uE000';

/** An empty token together with the separators after it, or before it when none follow. */
const EMPTY_TOKEN_RUN = /\uE000[\s,;:/.|-]+|[\s,;:/.|-]*\uE000/g;

/** Tokens whose name differs from their key in the formatting parts. */
const PART_KEYS = { YYYY: 'yyyy', YY: 'yy', Y: 'y' };

/**
 * Values for bracketed and curly custom tokens in a format string.
 * @param {object} calendar - Calendar data
 * @param {object} components - Date components
 * @param {object} parts - Parts from dateFormattingParts
 * @returns {object} - Custom token values keyed by token name
 */
function customTokenContext(calendar, components, parts) {
  const cycleNum = once(() => getCycleNumber(calendar, components));
  return withLazy(
    {},
    {
      moon: () => getMoonPhaseName(calendar, components),
      era: () => parts.era,
      eraAbbr: () => parts.eraAbbr,
      yearInEra: () => parts.eraYear,
      yearInEraOrdinal: () => (parts.eraYear !== '' && parts.eraYear != null ? ordinal(parts.eraYear) : ''),
      season: () => parts.season,
      seasonAbbr: () => parts.seasonAbbr,
      namedWeek: () => parts.namedWeek,
      namedWeekAbbr: () => parts.namedWeekAbbr,
      namedDay: () => parts.namedDay,
      namedDayAbbr: () => parts.namedDayAbbr,
      ch: () => getCanonicalHour(calendar, components),
      chAbbr: () => getCanonicalHourAbbr(calendar, components),
      cycle: cycleNum,
      cycleName: () => getCycleName(calendar, components) || cycleNum(),
      cycleRoman: () => (cycleNum() ? toRomanNumeral(cycleNum()) : ''),
      cycleYear: cycleNum,
      approxTime: () => formatApproximateTime(calendar, components),
      approxDate: () => formatApproximateDate(calendar, components),
      meridiemFull: () => parts.meridiemFull,
      yearName: () => parts.yearName
    }
  );
}

/**
 * Format a date using a custom format string with tokens.
 * @param {object} calendar - Calendar data
 * @param {object} components - Date components
 * @param {string} formatStr - Format string with tokens
 * @returns {string} - Formatted date string
 */
export function formatCustom(calendar, components, formatStr) {
  const parts = dateFormattingParts(calendar, components);
  const customContext = /[[{]/.test(formatStr) ? customTokenContext(calendar, components, parts) : {};
  /**
   * Resolve a token string to its value.
   * @param {string} token - Format token to resolve
   */
  const resolveToken = (token) => {
    if (FORMAT_TOKENS.includes(token)) return parts[PART_KEYS[token] ?? token];
    if (token in customContext) return customContext[token];
    return token;
  };
  const formatted = formatStr.replace(TOKEN_REGEX, (...args) => {
    const value = resolveMatch(...args);
    return value === '' ? EMPTY_TOKEN : value;
  });
  return formatted.replace(EMPTY_TOKEN_RUN, '').trim();

  /**
   * Resolve one regex match to its text.
   * @param {string} match - Matched token
   * @param {string} [bracketToken] - Contents of a bracketed token
   * @param {string} [curlyToken] - Contents of a curly token
   * @returns {string|number} Token value
   */
  function resolveMatch(match, bracketToken, curlyToken) {
    const customToken = bracketToken ?? curlyToken;
    if (customToken) {
      if (customToken.includes('|')) {
        const [primary, fallback] = customToken.split('|', 2);
        const value = customContext[primary] ?? '';
        return value || String(resolveToken(fallback));
      }
      const eraIndexMatch = customToken.match(/^(era|eraAbbr|yearInEra|yearInEraOrdinal)=(\d+)$/);
      if (eraIndexMatch) {
        const [, field, idxStr] = eraIndexMatch;
        const era = parts.matchingEras?.[parseInt(idxStr)] || {};
        if (field === 'era') return era.name || '';
        if (field === 'eraAbbr') return era.abbr || '';
        if (field === 'yearInEra') return era.yearInEra != null ? String(era.yearInEra) : '';
        if (field === 'yearInEraOrdinal') return era.yearInEra != null ? ordinal(era.yearInEra) : '';
        return '';
      }
      const cycleIndexMatch = customToken.match(/^(cycle|cycleName|cycleRoman)=(\d+)$/);
      if (cycleIndexMatch) {
        const [, field, idxStr] = cycleIndexMatch;
        const idx = parseInt(idxStr);
        if (field === 'cycleName') return getCycleName(calendar, components, idx) || String(getCycleNumber(calendar, components, idx));
        if (field === 'cycleRoman') {
          const n = getCycleNumber(calendar, components, idx);
          return n ? toRomanNumeral(n) : '';
        }
        if (field === 'cycle') return String(getCycleNumber(calendar, components, idx));
        return '';
      }
      if (customToken.startsWith('moon=')) {
        const paramPart = customToken.slice(5);
        let moonSelector;
        if ((paramPart.startsWith("'") && paramPart.endsWith("'")) || (paramPart.startsWith('"') && paramPart.endsWith('"'))) moonSelector = paramPart.slice(1, -1);
        else moonSelector = /^\d+$/.test(paramPart) ? parseInt(paramPart, 10) : paramPart;
        return getMoonPhaseName(calendar, components, moonSelector);
      }
      if (customToken.startsWith('moonIcon')) {
        const paramPart = customToken.slice(9);
        let moonSelector;
        if (paramPart) {
          if ((paramPart.startsWith("'") && paramPart.endsWith("'")) || (paramPart.startsWith('"') && paramPart.endsWith('"'))) moonSelector = paramPart.slice(1, -1);
          else moonSelector = /^\d+$/.test(paramPart) ? parseInt(paramPart, 10) : paramPart;
        }
        return getMoonPhaseIcon(calendar, components, moonSelector);
      }
      return customContext[customToken] ?? customToken;
    }
    return parts[PART_KEYS[match] ?? match] ?? match;
  }
}

/**
 * Validate a custom format string and generate a preview.
 * @param {string} formatStr - The format string to validate
 * @param {object} [calendar] - Optional calendar data for preview
 * @param {object} [components] - Optional date components for preview
 * @returns {{valid: boolean, preview: string, error: string, warning: string}} Validation result
 */
export function validateFormatString(formatStr, calendar, components) {
  if (!formatStr || typeof formatStr !== 'string') return { valid: true };
  const openBrackets = (formatStr.match(/\[/g) || []).length;
  const closeBrackets = (formatStr.match(/]/g) || []).length;
  if (openBrackets !== closeBrackets) return { valid: false, error: 'CALENDARIA.Format.Error.UnclosedBracket' };
  if (/\[]/.test(formatStr)) return { valid: false, error: 'CALENDARIA.Format.Error.EmptyBracket' };
  const openCurly = (formatStr.match(/{/g) || []).length;
  const closeCurly = (formatStr.match(/}/g) || []).length;
  if (openCurly !== closeCurly) return { valid: false, error: 'CALENDARIA.Format.Error.UnclosedBracket' };
  if (/{}/.test(formatStr)) return { valid: false, error: 'CALENDARIA.Format.Error.EmptyBracket' };
  const warning = findUnknownTokens(formatStr);
  if (calendar && components) {
    try {
      const preview = formatCustom(calendar, components, formatStr);
      const cleanPreview = stripMoonIconMarkers(preview);
      return { valid: true, preview: cleanPreview, ...(warning && { warning }) };
    } catch (e) {
      ATLAS.log(1, e);
      return { valid: false, error: 'CALENDARIA.Format.Error.Invalid' };
    }
  }
  return { valid: true, ...(warning && { warning }) };
}

/**
 * Detect letter runs that match no format token, the usual sign of a wrong-case token such as yyyy.
 * @param {string} formatStr - Format string to scan
 * @returns {string} Localized warning, or empty string when every letter is accounted for
 */
function findUnknownTokens(formatStr) {
  const leftovers = formatStr.replace(/\[[^\]]*]|{[^}]*}/g, '').replace(TOKEN_REGEX, '');
  const unknown = leftovers.match(/[A-Za-z]+/g);
  if (!unknown) return '';
  return _loc('CALENDARIA.Format.Warning.UnknownToken', { tokens: [...new Set(unknown)].join(', ') });
}

/**
 * Resolve a moon selector (index, name string, or undefined) to a numeric index.
 * @param {object[]} moons - Array of moon definitions
 * @param {string|number} [moonSelector] - Moon name or index
 * @returns {number} Resolved moon index
 */
function resolveMoonIndex(moons, moonSelector) {
  if (moonSelector === undefined || moonSelector === null || moonSelector === '') return 0;
  if (typeof moonSelector === 'number') return moonSelector;
  if (/^\d+$/.test(moonSelector)) return parseInt(moonSelector, 10);
  const selectorLower = String(moonSelector).toLowerCase();
  const foundIndex = moons.findIndex((m) => {
    const moonName = _loc(m.name).toLowerCase();
    const rawName = (m.name || '').toLowerCase();
    return moonName === selectorLower || rawName === selectorLower;
  });
  return foundIndex >= 0 ? foundIndex : 0;
}

/**
 * Get fallback phase position for a moon when calendar.getMoonPhase is unavailable.
 * @param {object} moon - Moon definition
 * @param {object} components - Date components {year, month, dayOfMonth}
 * @returns {number} Phase position 0-1
 */
function getFallbackPhasePosition(moon, components) {
  const { year, month, dayOfMonth } = components;
  const cycleLength = moon.cycleLength || 29;
  const refDate = moon.referenceDate || { year: 0, month: 0, dayOfMonth: 0 };
  const refDays = refDate.year * 365 + refDate.month * 30 + (refDate.dayOfMonth ?? 0);
  const currentDays = year * 365 + month * 30 + dayOfMonth;
  if (moon.phaseMode === 'randomized') {
    return resolveRandomizedPhase(moon, currentDays, { year, month, dayOfMonth });
  }
  const daysSinceRef = currentDays - refDays;
  return (((daysSinceRef % cycleLength) + cycleLength) % cycleLength) / cycleLength;
}

/**
 * Get moon phase name for the given date.
 * @param {object} calendar - Calendar data
 * @param {object} components - Date components
 * @param {string|number} [moonSelector] - Moon name or index (default: first moon)
 * @returns {string} Moon phase name
 */
function getMoonPhaseName(calendar, components, moonSelector) {
  const moons = resolveArray(calendar, 'moonsArray', 'moons');
  if (!moons.length) return '';
  let moonIndex = resolveMoonIndex(moons, moonSelector);
  if (!canViewMoons() || !isMoonVisible(moons[moonIndex])) return '';
  if (calendar.getMoonPhase && calendar.componentsToTime) {
    const yearZero = calendar.years?.yearZero ?? 0;
    const internalComponents = { ...components, year: components.year - yearZero };
    const worldTime = calendar.componentsToTime(internalComponents);
    const phaseData = calendar.getMoonPhase(moonIndex, worldTime);
    return phaseData?.subPhaseName || phaseData?.name || '';
  }
  const moon = moons[moonIndex];
  const phasesArr = Object.values(moon.phases ?? {});
  if (!phasesArr.length) return '';
  const cyclePosition = getFallbackPhasePosition(moon, components);
  const phaseIndex = Math.floor(cyclePosition * phasesArr.length);
  const phase = phasesArr[phaseIndex];
  return phase ? _loc(phase.name) : '';
}

/**
 * Get moon phase icon marker for the given date.
 * @param {object} calendar - Calendar data
 * @param {object} components - Date components
 * @param {string|number} [moonSelector] - Moon name or index (default: first moon)
 * @returns {string} Moon phase icon marker (use renderMoonIcons to convert to HTML)
 */
function getMoonPhaseIcon(calendar, components, moonSelector) {
  const moons = resolveArray(calendar, 'moonsArray', 'moons');
  if (!moons.length) return '';
  const moonIndex = resolveMoonIndex(moons, moonSelector);
  const moon = moons[moonIndex];
  if (!moon || !isMoonVisible(moon)) return '';
  let phase;
  if (calendar.getMoonPhase && calendar.componentsToTime) {
    const yearZero = calendar.years?.yearZero ?? 0;
    const internalComponents = {
      ...components,
      year: components.year - yearZero
    };
    const worldTime = calendar.componentsToTime(internalComponents);
    const phaseData = calendar.getMoonPhase(moonIndex, worldTime);
    if (phaseData) phase = { name: phaseData.name, icon: phaseData.icon };
  }
  if (!phase) {
    const phasesArr = Object.values(moon.phases ?? {});
    if (phasesArr.length) {
      const cyclePosition = getFallbackPhasePosition(moon, components);
      const phaseIndex = Math.floor(cyclePosition * phasesArr.length);
      phase = phasesArr[phaseIndex];
    }
  }
  if (!phase?.icon) return '';
  const phaseName = _loc(phase.name);
  const moonName = _loc(moon.name);
  const moonColor = moon.color || '';
  return `${'__MOONICON:'}${phase.icon}|${phaseName}|${moonName}: ${phaseName}|${moonColor}${'__'}`;
}

/**
 * Check if a formatted string contains moon icon markers.
 * @param {string} str - Formatted string
 * @returns {boolean} True if string contains moon icon markers
 */
export function hasMoonIconMarkers(str) {
  return str?.includes('__MOONICON:') ?? false;
}

/**
 * Convert moon icon markers in a string to HTML img elements.
 * @param {string} str - String with moon icon markers
 * @returns {string} String with markers replaced by <img> elements
 */
export function renderMoonIcons(str) {
  if (!str || !hasMoonIconMarkers(str)) return str;
  if (!canViewMoons()) return stripMoonIconMarkers(str);
  return str.replace(/__MOONICON:([^|]*)\|([^|]*)\|([^|]*)\|(.*?)__/g, (_, src, alt, tooltip, color) => {
    if (color) return `<span class="calendaria-moon-icon tinted" style="--moon-color: ${color}" data-tooltip="${tooltip}"><img src="${src}" alt="${alt}"></span>`;
    return `<img class="calendaria-moon-icon" src="${src}" alt="${alt}" data-tooltip="${tooltip}">`;
  });
}

/**
 * Strip moon icon markers from a string (for text-only contexts).
 * @param {string} str - String with moon icon markers
 * @returns {string} String with markers removed
 */
export function stripMoonIconMarkers(str) {
  if (!str || !hasMoonIconMarkers(str)) return str;
  return str.replace(/__MOONICON:([^|]*)\|([^|]*)\|([^|]*)\|(.*?)__/g, '');
}

/**
 * Get canonical hour name for the given time.
 * @param {object} calendar - Calendar data
 * @param {object} components - Time components
 * @returns {string} Canonical hour name
 */
function getCanonicalHour(calendar, components) {
  const { hour = 0 } = components;
  const hours = resolveArray(calendar, 'canonicalHoursArray', 'canonicalHours');
  if (!hours.length) return '';
  for (const ch of hours) if (ch.startHour <= ch.endHour ? hour >= ch.startHour && hour < ch.endHour : hour >= ch.startHour || hour < ch.endHour) return _loc(ch.name);
  return '';
}

/**
 * Get canonical hour abbreviation for the given time.
 * @param {object} calendar - Calendar data
 * @param {object} components - Time components
 * @returns {string} Canonical hour abbreviation
 */
function getCanonicalHourAbbr(calendar, components) {
  const { hour = 0 } = components;
  const hours = resolveArray(calendar, 'canonicalHoursArray', 'canonicalHours');
  if (!hours.length) return '';
  for (const ch of hours) {
    let matches = false;
    if (ch.startHour <= ch.endHour) matches = hour >= ch.startHour && hour < ch.endHour;
    else matches = hour >= ch.startHour || hour < ch.endHour;
    if (matches) return ch.abbreviation ? _loc(ch.abbreviation) : _loc(ch.name).slice(0, 3);
  }
  return '';
}

/**
 * Get cycle entry name for the given date.
 * @param {object} calendar - Calendar data
 * @param {object} components - Date components
 * @param {number} cycleIndex - Index of the cycle to look up
 * @returns {string} Cycle entry name
 */
function getCycleName(calendar, components, cycleIndex = 0) {
  if (calendar?.getCycleEntry) {
    const entry = calendar.getCycleEntry(cycleIndex, components);
    return entry?.name ? _loc(entry.name) : '';
  }
  const cycles = resolveArray(calendar, 'cyclesArray', 'cycles');
  if (!cycles.length || !cycles[cycleIndex]) return '';
  const cycle = cycles[cycleIndex];
  const stages = Object.values(cycle?.stages ?? {});
  if (!stages.length) return '';
  const yearZero = calendar?.years?.yearZero ?? 0;
  const displayYear = components.year + yearZero;
  const adjustedValue = displayYear + (cycle.offset || 0);
  let entryIndex = adjustedValue % stages.length;
  if (entryIndex < 0) entryIndex += stages.length;
  return _loc(stages[entryIndex]?.name ?? '');
}

/**
 * Get 1-indexed cycle number for the given date.
 * @param {object} calendar - Calendar data
 * @param {object} components - Date components
 * @param {number} cycleIndex - Index of the cycle to look up
 * @returns {number|string} Cycle number (1-indexed)
 */
function getCycleNumber(calendar, components, cycleIndex = 0) {
  if (calendar?.getCurrentCycleNumber) return calendar.getCurrentCycleNumber(cycleIndex, components);
  const cycles = resolveArray(calendar, 'cyclesArray', 'cycles');
  if (!cycles.length || !cycles[cycleIndex]) return '';
  const cycle = cycles[cycleIndex];
  if (!cycle?.length) return '';
  const yearZero = calendar?.years?.yearZero ?? 0;
  const displayYear = components.year + yearZero;
  const adjustedValue = displayYear + (cycle.offset || 0);
  const cycleNum = Math.floor(adjustedValue / cycle.length) + 1;
  return Math.max(1, cycleNum);
}

/**
 * Format milliseconds into a display string based on format setting.
 * @param {number} ms - Milliseconds to format
 * @param {string} format - Format string (e.g., 'HH:mm:ss.SSS', 'mm:ss')
 * @returns {string} Formatted duration string
 */
export function formatDuration(ms, format = 'HH:mm:ss.SSS') {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const milliseconds = ms % 1000;
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  switch (format) {
    case 'HH:mm:ss.SSS':
      return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(milliseconds, 3)}`;
    case 'HH:mm:ss':
      return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    case 'mm:ss.SSS':
      return `${pad(minutes + hours * 60)}:${pad(seconds)}.${pad(milliseconds, 3)}`;
    case 'mm:ss':
      return `${pad(minutes + hours * 60)}:${pad(seconds)}`;
    case 'ss.SSS':
      return `${pad(seconds + minutes * 60 + hours * 3600)}:${pad(milliseconds, 3)}`;
    case 'ss':
      return `${pad(seconds + minutes * 60 + hours * 3600)}`;
    default:
      return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(milliseconds, 3)}`;
  }
}

/**
 * Format game time seconds into display string based on calendar settings.
 * @param {number} totalSecs - Total game time seconds
 * @param {object} calendar - Active calendar with time unit definitions
 * @param {string} format - Format string (e.g., 'HH:mm:ss', 'mm:ss')
 * @returns {string} Formatted duration string
 */
export function formatGameDuration(totalSecs, calendar, format = 'HH:mm:ss') {
  const hoursPerDay = calendar?.days?.hoursPerDay ?? 24;
  const minutesPerHour = calendar?.days?.minutesPerHour ?? 60;
  const secondsPerMinute = calendar?.days?.secondsPerMinute ?? 60;
  const secsPerMin = secondsPerMinute;
  const secsPerHour = minutesPerHour * secsPerMin;
  const secsPerDay = hoursPerDay * secsPerHour;
  const days = Math.floor(totalSecs / secsPerDay);
  const hours = Math.floor((totalSecs % secsPerDay) / secsPerHour);
  const minutes = Math.floor((totalSecs % secsPerHour) / secsPerMin);
  const secs = Math.floor(totalSecs % secsPerMin);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const showMs = format.includes('.SSS');
  const msSuffix = showMs ? '.000' : '';
  switch (format) {
    case 'HH:mm:ss.SSS':
    case 'HH:mm:ss':
      if (days > 0) return `${days}d ${pad(hours)}:${pad(minutes)}:${pad(secs)}${msSuffix}`;
      return `${pad(hours)}:${pad(minutes)}:${pad(secs)}${msSuffix}`;
    case 'mm:ss.SSS':
    case 'mm:ss': {
      const totalMins = minutes + hours * minutesPerHour + days * hoursPerDay * minutesPerHour;
      return `${pad(totalMins)}:${pad(secs)}${msSuffix}`;
    }
    case 'ss.SSS':
    case 'ss': {
      const totalSecsCalc = secs + minutes * secsPerMin + hours * secsPerHour + days * secsPerDay;
      return `${pad(totalSecsCalc)}${msSuffix}`;
    }
    default:
      if (days > 0) return `${days}d ${pad(hours)}:${pad(minutes)}:${pad(secs)}${msSuffix}`;
      return `${pad(hours)}:${pad(minutes)}:${pad(secs)}${msSuffix}`;
  }
}

/**
 * Map of preset names to formatter functions.
 */
export const PRESET_FORMATTERS = {
  off: () => '',
  approxTime: formatApproximateTime,
  approxDate: formatApproximateDate
};

/**
 * Default format presets for reference.
 * @type {Object<string, string>}
 */
export const DEFAULT_FORMAT_PRESETS = {
  approxDate: '[approxDate]',
  approxDateTime: '[approxDate], [approxTime]',
  approxTime: '[approxTime]',
  dateShort: 'D MMM',
  dateMedium: 'D MMMM',
  dateLong: 'D MMMM, Y',
  dateFull: 'EEEE, D MMMM Y',
  dateUS: 'MMMM D, Y',
  dateUSFull: 'EEEE, MMMM D, Y',
  dateISO: 'YYYY-MM-DD',
  dateNumericUS: 'MM/DD/YYYY',
  dateNumericEU: 'DD/MM/YYYY',
  ordinal: 'Do of MMMM',
  ordinalLong: 'Do of MMMM, Y',
  ordinalEra: 'Do of MMMM, Y GGGG',
  ordinalFull: 'EEEE, Do of MMMM, Y GGGG',
  seasonDate: 'QQQQ, Do of MMMM',
  weekHeader: '[Week] W [of] MMMM, Y',
  yearOnly: 'Y',
  yearEra: 'Y G',
  time12: 'h:mm A',
  time12Sec: 'h:mm:ss A',
  time24: 'HH:mm',
  time24Sec: 'HH:mm:ss',
  datetimeShort12: 'D MMM, h:mm A',
  datetimeShort24: 'D MMM, HH:mm',
  datetime12: 'D MMMM Y, h:mm A',
  datetime24: 'D MMMM Y, HH:mm',
  stopwatchRealtimeFull: 'HH:mm:ss.SSS',
  stopwatchRealtimeNoMs: 'HH:mm:ss',
  stopwatchRealtimeMinSec: 'mm:ss.SSS',
  stopwatchRealtimeSecOnly: 'ss.SSS',
  stopwatchGametimeFull: 'HH:mm:ss',
  stopwatchGametimeMinSec: 'mm:ss',
  stopwatchGametimeSecOnly: 'ss'
};

/** Map display locations to the calendar.dateFormats slot they read from. */
export const LOCATION_FORMAT_KEYS = {
  hudDate: 'long',
  hudTime: 'time',
  timekeeperDate: 'long',
  timekeeperTime: 'time',
  miniCalHeader: 'long',
  miniCalTime: 'time',
  bigCalHeader: 'full',
  bigCalWeekHeader: 'weekHeader',
  bigCalYearHeader: 'yearHeader',
  bigCalYearLabel: 'yearLabel',
  chatTimestamp: 'short',
  noteViewerDate: 'long',
  cinematicDate: 'long',
  sundialTime: 'time'
};

/**
 * Default format presets for each location (fallback when not in settings).
 * @type {Object<string, string>}
 */
export const LOCATION_DEFAULTS = {
  hudDate: 'ordinal',
  hudTime: 'time24',
  timekeeperDate: 'dateLong',
  timekeeperTime: 'time24',
  microCalHeader: 'approxDateTime',
  miniCalHeader: 'dateLong',
  miniCalTime: 'time24',
  bigCalHeader: 'dateFull',
  bigCalWeekHeader: 'weekHeader',
  bigCalYearHeader: 'yearOnly',
  bigCalYearLabel: 'yearEra',
  chatTimestamp: 'dateShort',
  stopwatchRealtime: 'stopwatchRealtimeFull',
  stopwatchGametime: 'stopwatchGametimeFull',
  noteViewerDate: 'dateLong',
  cinematicDate: 'dateLong',
  cinematicTime: 'time24'
};

/** Framework-initial DISPLAY_FORMATS object. */
export const FRAMEWORK_INITIAL_DISPLAY_FORMATS = {
  hudDate: { gm: 'ordinal', player: 'ordinal' },
  hudTime: { gm: 'time24', player: 'time24' },
  microCalHeader: { gm: 'approxDateTime', player: 'approxDateTime' },
  miniCalHeader: { gm: 'MMMM GGGG', player: 'MMMM GGGG' },
  miniCalTime: { gm: 'time24', player: 'time24' },
  bigCalHeader: { gm: 'MMMM GGGG', player: 'MMMM GGGG' },
  chatTimestamp: { gm: 'dateShort', player: 'dateShort' },
  stopwatchRealtime: { gm: 'stopwatchRealtimeFull', player: 'stopwatchRealtimeFull' },
  stopwatchGametime: { gm: 'stopwatchGametimeFull', player: 'stopwatchGametimeFull' },
  noteViewerDate: { gm: 'dateLong', player: 'dateLong' },
  cinematicDate: { gm: 'dateLong', player: 'dateLong' },
  cinematicTime: { gm: 'time24', player: 'time24' }
};

/**
 * Build a DISPLAY_FORMATS object that points each calendar-aware location.
 * @param {object} calendar - Active calendar (used to verify slot presence)
 * @returns {object} DISPLAY_FORMATS-shaped object
 */
export function buildDisplayFormatsFromCalendar(calendar) {
  const result = foundry.utils.deepClone(FRAMEWORK_INITIAL_DISPLAY_FORMATS);
  const dateFormats = calendar?.dateFormats;
  if (!dateFormats) return result;
  for (const [locationId, slot] of Object.entries(LOCATION_FORMAT_KEYS)) if (dateFormats[slot]) result[locationId] = { gm: 'calendarDefault', player: 'calendarDefault' };
  return result;
}

/**
 * Get the format string/preset for a specific display location.
 * @param {string} locationId - Location identifier
 * @returns {string} - Format string or preset name
 */
export function getDisplayFormat(locationId) {
  const MODULE_ID = 'calendaria';
  const SETTINGS_KEY = 'displayFormats';
  const defaultFormat = LOCATION_DEFAULTS[locationId] || 'dateLong';
  try {
    const formats = game.settings.get(MODULE_ID, SETTINGS_KEY);
    const locationFormats = formats?.[locationId];
    if (!locationFormats) return defaultFormat;
    const isGM = game.user.isGM;
    return isGM ? locationFormats.gm || defaultFormat : locationFormats.player || defaultFormat;
  } catch {
    return defaultFormat;
  }
}

/**
 * Resolve "calendarDefault" preset to the actual format string from calendar data.
 * @param {object} calendar - Calendar data with dateFormats
 * @param {string} locationId - Location identifier to map to format key
 * @returns {string} - Resolved format string or fallback preset name
 */
function resolveCalendarDefault(calendar, locationId) {
  const slot = LOCATION_FORMAT_KEYS[locationId];
  const calendarFormat = slot ? calendar?.dateFormats?.[slot] : null;
  if (calendarFormat) return calendarFormat;
  return LOCATION_DEFAULTS[locationId] || 'dateLong';
}

/**
 * Resolve a preset name or format string to an actual format string.
 * @param {string} formatSetting - Preset name or custom format string
 * @returns {string} - Format string
 */
export function resolveFormatString(formatSetting) {
  return DEFAULT_FORMAT_PRESETS[formatSetting] || formatSetting;
}

/**
 * Format date/time for a specific display location.
 * @param {object} calendar - Calendar data
 * @param {object} components - Date components
 * @param {string} locationId - Location identifier
 * @returns {string} - Formatted date/time string
 */
export function formatForLocation(calendar, components, locationId) {
  let formatSetting = getDisplayFormat(locationId);
  if (formatSetting === 'calendarDefault') formatSetting = resolveCalendarDefault(calendar, locationId);
  if (PRESET_FORMATTERS[formatSetting]) return PRESET_FORMATTERS[formatSetting](calendar, components);
  const formatStr = resolveFormatString(formatSetting);
  return formatCustom(calendar, components, formatStr);
}

/**
 * Get all display location definitions with labels.
 * @returns {Array<{id: string, label: string, category: string}>} Array of location definitions
 */
export function getDisplayLocationDefinitions() {
  return [
    { id: 'hudDate', label: 'CALENDARIA.Common.DateDisplay', category: 'hud' },
    { id: 'hudTime', label: 'CALENDARIA.Common.TimeDisplay', category: 'hud' },
    { id: 'microCalHeader', label: 'CALENDARIA.Format.Location.MicroCalHeader', category: 'miniCal' },
    { id: 'miniCalHeader', label: 'CALENDARIA.Format.Location.MiniCalHeader', category: 'miniCal' },
    { id: 'miniCalTime', label: 'CALENDARIA.Common.TimeDisplay', category: 'miniCal' },
    { id: 'bigCalHeader', label: 'CALENDARIA.Format.Location.BigCalHeader', category: 'bigcal' },
    { id: 'bigCalWeekHeader', label: 'CALENDARIA.Common.WeekViewHeader', category: 'bigcal' },
    { id: 'bigCalYearHeader', label: 'CALENDARIA.Common.YearViewHeader', category: 'bigcal' },
    { id: 'bigCalYearLabel', label: 'CALENDARIA.Format.Location.BigCalYearLabel', category: 'bigcal' },
    { id: 'chatTimestamp', label: 'CALENDARIA.Format.Location.ChatTimestamp', category: 'chat' },
    { id: 'noteViewerDate', label: 'CALENDARIA.Format.Location.NoteViewerDate', category: 'notes' },
    { id: 'cinematicDate', label: 'CALENDARIA.Format.Location.CinematicDate', category: 'cinematics' }
  ];
}

/**
 * Get relative time description between two dates.
 * @param {object} targetDate - Target date { year, month, dayOfMonth }
 * @param {object} currentDate - Current date { year, month, dayOfMonth }
 * @param {boolean} simple - Whether to return a simplified numeric string
 * @returns {string} Relative time string (e.g., "3 days ago", "in 2 weeks")
 */
export function timeSince(targetDate, currentDate, simple = false) {
  const daysPerMonth = 30;
  const daysPerYear = 365;
  const targetDays = targetDate.year * daysPerYear + targetDate.month * daysPerMonth + targetDate.dayOfMonth;
  const currentDays = currentDate.year * daysPerYear + currentDate.month * daysPerMonth + currentDate.dayOfMonth;
  const diff = targetDays - currentDays;
  if (diff === 0) return simple ? '0' : _loc('CALENDARIA.Format.Today');
  if (diff === 1) return simple ? '1' : _loc('CALENDARIA.Format.Tomorrow');
  if (diff === -1) return simple ? '1' : _loc('CALENDARIA.Format.Yesterday');
  const absDiff = Math.abs(diff);
  const isFuture = diff > 0;
  const years = Math.floor(absDiff / daysPerYear);
  const months = Math.floor((absDiff % daysPerYear) / daysPerMonth);
  const weeks = Math.floor(absDiff / 7);
  const days = absDiff;
  let unit, count;
  if (years >= 1) {
    unit = years === 1 ? _loc('CALENDARIA.Common.UnitYear') : _loc('ATLAS.Common.Years');
    count = years;
  } else if (months >= 1) {
    unit = months === 1 ? _loc('CALENDARIA.Common.UnitMonth') : _loc('ATLAS.Common.Months');
    count = months;
  } else if (weeks >= 1) {
    unit = weeks === 1 ? _loc('CALENDARIA.Common.UnitWeek') : _loc('ATLAS.Common.Weeks');
    count = weeks;
  } else {
    unit = days === 1 ? _loc('CALENDARIA.Common.UnitDay') : _loc('ATLAS.Common.Days');
    count = days;
  }
  if (simple) return String(count);
  if (isFuture) return _loc('CALENDARIA.Format.InFuture', { count, unit });
  else return _loc('CALENDARIA.Format.InPast', { count, unit });
}

/**
 * Get all available tokens with descriptions.
 * @returns {Array<{token: string, descriptionKey: string, type: string}>} Array of token definitions
 */
export function getAvailableTokens() {
  return [
    { token: 'Y', descriptionKey: 'CALENDARIA.Format.Token.Y', type: 'standard' },
    { token: 'YY', descriptionKey: 'CALENDARIA.Format.Token.YY', type: 'standard' },
    { token: 'YYYY', descriptionKey: 'CALENDARIA.Format.Token.YYYY', type: 'standard' },
    { token: '[yearName]', descriptionKey: 'CALENDARIA.Format.Token.yearName', type: 'custom' },
    { token: 'M', descriptionKey: 'CALENDARIA.Format.Token.M', type: 'standard' },
    { token: 'MM', descriptionKey: 'CALENDARIA.Format.Token.MM', type: 'standard' },
    { token: 'MMM', descriptionKey: 'CALENDARIA.Format.Token.MMM', type: 'standard' },
    { token: 'MMMM', descriptionKey: 'CALENDARIA.Format.Token.MMMM', type: 'standard' },
    { token: 'Mo', descriptionKey: 'CALENDARIA.Format.Token.Mo', type: 'standard' },
    { token: 'D', descriptionKey: 'CALENDARIA.Format.Token.D', type: 'standard' },
    { token: 'DD', descriptionKey: 'CALENDARIA.Format.Token.DD', type: 'standard' },
    { token: 'Do', descriptionKey: 'CALENDARIA.Format.Token.Do', type: 'standard' },
    { token: 'DDD', descriptionKey: 'CALENDARIA.Format.Token.DDD', type: 'standard' },
    { token: 'EEEE', descriptionKey: 'CALENDARIA.Format.Token.EEEE', type: 'standard' },
    { token: 'EEE', descriptionKey: 'CALENDARIA.Common.FormatWeekdayShort', type: 'standard' },
    { token: 'EE', descriptionKey: 'CALENDARIA.Common.FormatWeekdayShort', type: 'standard' },
    { token: 'E', descriptionKey: 'CALENDARIA.Common.FormatWeekdayShort', type: 'standard' },
    { token: 'EEEEE', descriptionKey: 'CALENDARIA.Format.Token.EEEEE', type: 'standard' },
    { token: 'e', descriptionKey: 'CALENDARIA.Format.Token.e', type: 'standard' },
    { token: 'w', descriptionKey: 'CALENDARIA.Format.Token.w', type: 'standard' },
    { token: 'ww', descriptionKey: 'CALENDARIA.Format.Token.ww', type: 'standard' },
    { token: 'W', descriptionKey: 'CALENDARIA.Format.Token.W', type: 'standard' },
    { token: '[namedWeek]', descriptionKey: 'CALENDARIA.Format.Token.namedWeek', type: 'custom' },
    { token: '[namedWeekAbbr]', descriptionKey: 'CALENDARIA.Format.Token.namedWeekAbbr', type: 'custom' },
    { token: '[namedDay]', descriptionKey: 'CALENDARIA.Format.Token.namedDay', type: 'custom' },
    { token: '[namedDayAbbr]', descriptionKey: 'CALENDARIA.Format.Token.namedDayAbbr', type: 'custom' },
    { token: 'GGGG', descriptionKey: 'CALENDARIA.Format.Token.GGGG', type: 'standard' },
    { token: 'GGG', descriptionKey: 'CALENDARIA.Common.FormatEraShort', type: 'standard' },
    { token: 'GG', descriptionKey: 'CALENDARIA.Common.FormatEraShort', type: 'standard' },
    { token: 'G', descriptionKey: 'CALENDARIA.Common.FormatEraShort', type: 'standard' },
    { token: '[yearInEra]', descriptionKey: 'CALENDARIA.Format.Token.yearInEra', type: 'custom' },
    { token: '[yearInEraOrdinal]', descriptionKey: 'CALENDARIA.Format.Token.yearInEraOrdinal', type: 'custom' },
    { token: '[era=N]', descriptionKey: 'CALENDARIA.Format.Token.eraIndex', type: 'custom' },
    { token: '[eraAbbr=N]', descriptionKey: 'CALENDARIA.Format.Token.eraAbbrIndex', type: 'custom' },
    { token: '[yearInEra=N]', descriptionKey: 'CALENDARIA.Format.Token.yearInEraIndex', type: 'custom' },
    { token: '[yearInEraOrdinal=N]', descriptionKey: 'CALENDARIA.Format.Token.yearInEraOrdinalIndex', type: 'custom' },
    { token: 'QQQQ', descriptionKey: 'CALENDARIA.Format.Token.QQQQ', type: 'standard' },
    { token: 'QQQ', descriptionKey: 'CALENDARIA.Format.Token.QQQ', type: 'standard' },
    { token: 'QQ', descriptionKey: 'CALENDARIA.Format.Token.QQ', type: 'standard' },
    { token: 'Q', descriptionKey: 'CALENDARIA.Format.Token.Q', type: 'standard' },
    { token: 'zzzz', descriptionKey: 'CALENDARIA.Format.Token.zzzz', type: 'standard' },
    { token: 'z', descriptionKey: 'CALENDARIA.Format.Token.z', type: 'standard' },
    { token: 'H', descriptionKey: 'CALENDARIA.Format.Token.H', type: 'standard' },
    { token: 'HH', descriptionKey: 'CALENDARIA.Format.Token.HH', type: 'standard' },
    { token: 'h', descriptionKey: 'CALENDARIA.Format.Token.h', type: 'standard' },
    { token: 'hh', descriptionKey: 'CALENDARIA.Format.Token.hh', type: 'standard' },
    { token: 'm', descriptionKey: 'CALENDARIA.Format.Token.m', type: 'standard' },
    { token: 'mm', descriptionKey: 'CALENDARIA.Format.Token.mm', type: 'standard' },
    { token: 's', descriptionKey: 'CALENDARIA.Format.Token.s', type: 'standard' },
    { token: 'ss', descriptionKey: 'CALENDARIA.Format.Token.ss', type: 'standard' },
    { token: 'A', descriptionKey: 'CALENDARIA.Format.Token.A', type: 'standard' },
    { token: 'a', descriptionKey: 'CALENDARIA.Format.Token.a', type: 'standard' },
    { token: '[meridiemFull]', descriptionKey: 'CALENDARIA.Format.Token.meridiemFull', type: 'custom' },
    { token: '[moon]', descriptionKey: 'CALENDARIA.Format.Token.moon', type: 'custom' },
    { token: '[moonIcon]', descriptionKey: 'CALENDARIA.Format.Token.moonIcon', type: 'custom' },
    { token: '[ch]', descriptionKey: 'CALENDARIA.Format.Token.ch', type: 'custom' },
    { token: '[chAbbr]', descriptionKey: 'CALENDARIA.Format.Token.chAbbr', type: 'custom' },
    { token: '[cycle]', descriptionKey: 'CALENDARIA.Format.Token.cycle', type: 'custom' },
    { token: '[cycle=N]', descriptionKey: 'CALENDARIA.Format.Token.cycleN', type: 'custom' },
    { token: '[cycleName]', descriptionKey: 'CALENDARIA.Format.Token.cycleName', type: 'custom' },
    { token: '[cycleName=N]', descriptionKey: 'CALENDARIA.Format.Token.cycleNameN', type: 'custom' },
    { token: '[cycleRoman]', descriptionKey: 'CALENDARIA.Format.Token.cycleRoman', type: 'custom' },
    { token: '[cycleRoman=N]', descriptionKey: 'CALENDARIA.Format.Token.cycleRomanN', type: 'custom' },
    { token: '[approxTime]', descriptionKey: 'CALENDARIA.Format.Token.approxTime', type: 'custom' },
    { token: '[approxDate]', descriptionKey: 'CALENDARIA.Format.Token.approxDate', type: 'custom' }
  ];
}
