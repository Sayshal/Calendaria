import { findFestivalDay as findFestivalDayViaNotes, getLeapYearDescription, intersectsYear, parseInterval, parsePattern } from '../calendar/_module.mjs';
import { DEFAULT_MOON_PHASES, MOON_VISIBILITY } from '../constants.mjs';
import { NoteManager } from '../notes/_module.mjs';
import { resolveRandomizedPhase } from './_module.mjs';
import { formatCustom } from '../utils/formatting/format-utils.mjs';

const { ArrayField, BooleanField, NumberField, SchemaField, StringField, TypedObjectField } = foundry.data.fields;

/**
 * Calendar data model with extended features for fantasy calendars.
 */
export default class CalendariaCalendar extends foundry.data.CalendarData {
  /** @type {number} Epoch offset (seconds) applied during worldTime ↔ components conversion for Luxon sync. */
  static #epochOffset = 0;

  /** @type {number|null} firstWeekday override computed during Luxon sync. */
  static #correctFirstWeekday = null;

  /** @type {string|null} Calendar id the synced firstWeekday applies to. */
  static #correctFirstWeekdayId = null;

  /**
   * Set epoch sync state from an external integration.
   * @param {number} offset - Epoch offset in seconds
   * @param {number|null} firstWeekday - Computed firstWeekday, or null to clear
   * @param {string|null} [calendarId] - Calendar the firstWeekday applies to
   */
  static setEpochSync(offset, firstWeekday, calendarId = null) {
    this.#epochOffset = offset;
    this.#correctFirstWeekday = firstWeekday;
    this.#correctFirstWeekdayId = firstWeekday === null ? null : calendarId;
  }

  /** @returns {number} Current epoch offset */
  static get epochOffset() {
    return this.#epochOffset;
  }

  /** @returns {number|null} Computed firstWeekday for synced calendars, or null */
  static get correctFirstWeekday() {
    return this.#correctFirstWeekday;
  }

  /** @returns {string|null} Calendar id the synced firstWeekday applies to, or null */
  static get correctFirstWeekdayId() {
    return this.#correctFirstWeekdayId;
  }

  /**
   * The firstWeekday to use for day-of-week math, preferring the Luxon-synced value for this calendar.
   * @returns {number} Synced firstWeekday when this calendar is the synced one, otherwise the authored value
   */
  get effectiveFirstWeekday() {
    const ctor = CalendariaCalendar;
    if (ctor.correctFirstWeekday !== null && ctor.correctFirstWeekdayId === this.metadata?.id) return ctor.correctFirstWeekday;
    return this.years?.firstWeekday ?? 0;
  }

  /**
   * Get the current date components based on world time.
   * @returns {{year: number, month: number, day: number, hour: number, minute: number}} Current date
   */
  get currentDate() {
    const components = this.timeToComponents(game.time.worldTime);
    return {
      year: components.year + (this.years?.yearZero ?? 0),
      month: components.month,
      day: components.dayOfMonth + 1,
      dayOfMonth: components.dayOfMonth,
      hour: components.hour,
      minute: components.minute
    };
  }

  /** No-op setter, computed dynamically. */
  set currentDate(_value) {}

  /** @returns {Array<object>} Months in calendar order (from keyed `months.values` collection) */
  get monthsArray() {
    const source = this.months?.values;
    if (!source) return [];
    if (this.__monthsArray?.source !== source) this.__monthsArray = { source, array: Object.values(source) };
    return this.__monthsArray.array;
  }

  /** @returns {Array<object>} Weekdays in calendar order (from keyed `days.values` collection) */
  get weekdaysArray() {
    const source = this.days?.values;
    if (!source) return [];
    if (this.__weekdaysArray?.source !== source) this.__weekdaysArray = { source, array: Object.values(source) };
    return this.__weekdaysArray.array;
  }

  /** @returns {Array<object>} Seasons in calendar order (from keyed `seasons.values` collection) */
  get seasonsArray() {
    return this.seasons?.values ? Object.values(this.seasons.values) : [];
  }

  /** @returns {Array<object>} Moons in calendar order (from keyed `moons` collection) */
  get moonsArray() {
    return this.moons ? Object.values(this.moons) : [];
  }

  /** @returns {Array<object>} Cycles in calendar order (from keyed `cycles` collection) */
  get cyclesArray() {
    return this.cycles ? Object.values(this.cycles) : [];
  }

  /** @returns {Array<object>} Eras in calendar order (from keyed `eras` collection) */
  get erasArray() {
    return this.eras ? Object.values(this.eras) : [];
  }

  /** @returns {Array<object>} Festivals in calendar order (from keyed `festivals` collection) */
  get festivalsArray() {
    return this.festivals ? Object.values(this.festivals) : [];
  }

  /** @returns {Array<object>} Canonical hours in calendar order (from keyed `canonicalHours` collection) */
  get canonicalHoursArray() {
    return this.canonicalHours ? Object.values(this.canonicalHours) : [];
  }

  /** @returns {Array<object>} Named weeks in calendar order (from keyed `weeks.names` collection) */
  get namedWeeksArray() {
    return this.weeks?.names ? Object.values(this.weeks.names) : [];
  }

  /** @returns {Array<object>} Named days in calendar order (from keyed `days.names` collection) */
  get namedDaysArray() {
    return this.days?.names ? Object.values(this.days.names) : [];
  }

  /** @returns {Array<object>} Weather zones in calendar order (from keyed `weather.zones` collection) */
  get weatherZonesArray() {
    return this.weather?.zones ? Object.values(this.weather.zones) : [];
  }

  /** @returns {object|null} The active climate zone config (including scene override), or null if none set */
  getActiveClimateZone() {
    const zones = this.weatherZonesArray;
    if (!zones.length) return null;
    const sceneOverride = game.scenes?.active?.getFlag?.('calendaria', 'climateZoneOverride') || null;
    if (sceneOverride === 'none') return null;
    const targetId = sceneOverride ?? this.weather?.activeZone;
    if (!targetId) return null;
    return zones.find((z) => z.id === targetId) ?? null;
  }

  /** @returns {number} Number of days in a week (weekday count, defaults to 7) */
  get daysInWeek() {
    return this.weekdaysArray.length || 7;
  }

  /**
   * Check if this calendar operates without named months
   * @returns {boolean} True if the calendar has no named months
   */
  get isMonthless() {
    const months = this.monthsArray;
    if (months.length === 0) return true;
    if (months.length === 1 && (!months[0].name || months[0].name === '')) return true;
    return false;
  }

  /** @override */
  timeToComponents(time) {
    const secondsPerMinute = this.days?.secondsPerMinute ?? 60;
    const minutesPerHour = this.days?.minutesPerHour ?? 60;
    const hoursPerDay = this.days?.hoursPerDay ?? 24;
    const secondsPerHour = secondsPerMinute * minutesPerHour;
    const secondsPerDay = secondsPerHour * hoursPerDay;
    const adjustedTime = time + CalendariaCalendar.epochOffset + (this.epochDayOffset ?? 0) * secondsPerDay;
    let dayOfMonth = Math.floor(adjustedTime / secondsPerDay);
    const daySeconds = adjustedTime - dayOfMonth * secondsPerDay;
    const hour = Math.floor(daySeconds / secondsPerHour);
    const minute = Math.floor((daySeconds % secondsPerHour) / secondsPerMinute);
    const second = Math.floor(daySeconds % secondsPerMinute);
    const { regular: regularDays } = this._getDaysPerYear();
    let year = regularDays > 0 ? Math.floor(dayOfMonth / regularDays) : 0;
    let dby = this.totalDaysBeforeYear(year);
    while (regularDays > 0 && dby > dayOfMonth) {
      year--;
      dby = this.totalDaysBeforeYear(year);
    }
    let nextDby = this.totalDaysBeforeYear(year + 1);
    while (regularDays > 0 && nextDby <= dayOfMonth) {
      year++;
      dby = nextDby;
      nextDby = this.totalDaysBeforeYear(year + 1);
    }
    dayOfMonth -= dby;
    const day = dayOfMonth;
    let month = 0;
    const months = this.monthsArray;
    const isLeap = this.isLeapYear(year);
    while (month < months.length) {
      const m = months[month];
      const d = isLeap && m.leapDays != null ? m.leapDays : m.days;
      if (dayOfMonth < d) break;
      dayOfMonth -= d;
      month++;
    }
    if (month >= months.length && months.length) {
      month = months.length - 1;
      const m = months[month];
      const lastDays = isLeap && m.leapDays != null ? m.leapDays : m.days;
      dayOfMonth = Math.min(dayOfMonth, lastDays - 1);
    }
    const dayOfWeek = this._computeDayOfWeek({ year, month, dayOfMonth });
    const seasonRecord = this.getCurrentSeason({ year, month, dayOfMonth });
    const season = seasonRecord ? this.seasonsArray.indexOf(seasonRecord) : null;
    return { year, month, dayOfMonth, day, dayOfWeek, season, leapYear: isLeap, hour, minute, second };
  }

  /** @override */
  componentsToTime(components) {
    const { year = 0, month = 0, dayOfMonth = 0, day = 0, hour = 0, minute = 0, second = 0 } = components;
    const usesDayOfYear = components.month === undefined && components.dayOfMonth === undefined;
    const secondsPerMinute = this.days?.secondsPerMinute ?? 60;
    const minutesPerHour = this.days?.minutesPerHour ?? 60;
    const hoursPerDay = this.days?.hoursPerDay ?? 24;
    const secondsPerHour = secondsPerMinute * minutesPerHour;
    const secondsPerDay = secondsPerHour * hoursPerDay;
    let totalDays = this.totalDaysBeforeYear(year);
    for (let m = 0; m < month; m++) totalDays += this.getDaysInMonth(m, year);
    totalDays += usesDayOfYear ? day : dayOfMonth;
    const totalSeconds = totalDays * secondsPerDay + hour * secondsPerHour + minute * secondsPerMinute + second;
    return totalSeconds - CalendariaCalendar.epochOffset - (this.epochDayOffset ?? 0) * secondsPerDay;
  }

  /** @override */
  format(time = game.time.worldTime, formatter = 'timestamp', options = {}) {
    if (formatter !== 'timestamp') return super.format(time, formatter, options);
    const raw = typeof time === 'number' ? this.timeToComponents(time) : time;
    const components = { ...raw, year: raw.year + (this.years?.yearZero ?? 0) };
    const formatStr = this.isMonthless ? 'YYYY-DDD HH:mm:ss' : 'YYYY-MM-DD HH:mm:ss';
    return formatCustom(this, components, formatStr);
  }

  /**
   * Copy incoming data so the model never shares its source with the caller.
   * @param {object} data - Raw source data
   * @param {object} [options] - Initialization options
   * @returns {object} Source owned by this model
   * @override
   */
  _initializeSource(data, options = {}) {
    return super._initializeSource(foundry.utils.deepClone(data), options);
  }

  /**
   * Migrate source data before schema validation.
   * @param {object} source - Raw source data
   * @returns {object} Migrated source data
   * @override
   */
  static migrateData(source) {
    CalendariaCalendar.#normalizeArraysToObjects(source);
    CalendariaCalendar.#normalizeDateIndexing(source);
    CalendariaCalendar.#normalizeFestivalIcons(source);
    CalendariaCalendar.#normalizeFestivalConditionTrees(source);
    return super.migrateData(source);
  }

  /**
   * Keep every collection a keyed object, converting any array form the source still uses.
   * @param {object} source - Raw source data
   * @since 0.9.0
   */
  static #normalizeArraysToObjects(source) {
    const convert = (arr) => {
      if (!Array.isArray(arr)) return arr;
      const obj = {};
      for (const item of arr) obj[foundry.utils.randomID()] = item;
      return obj;
    };
    for (const key of ['festivals', 'eras', 'moons', 'cycles', 'canonicalHours']) if (Array.isArray(source[key])) source[key] = convert(source[key]);
    if (source.months?.values && Array.isArray(source.months.values)) source.months.values = convert(source.months.values);
    if (source.days?.values && Array.isArray(source.days.values)) source.days.values = convert(source.days.values);
    if (source.seasons?.values && Array.isArray(source.seasons.values)) source.seasons.values = convert(source.seasons.values);
    if (source.weather?.zones && Array.isArray(source.weather.zones)) source.weather.zones = convert(source.weather.zones);
    if (source.weeks?.names && Array.isArray(source.weeks.names)) source.weeks.names = convert(source.weeks.names);
    if (source.days?.names && Array.isArray(source.days.names)) source.days.names = convert(source.days.names);
    const convertNested = (parent, key) => {
      if (!parent || typeof parent !== 'object') return;
      for (const item of Object.values(parent)) if (item && Array.isArray(item[key])) item[key] = convert(item[key]);
    };
    if (source.moons && !Array.isArray(source.moons)) convertNested(source.moons, 'phases');
    if (source.cycles && !Array.isArray(source.cycles)) convertNested(source.cycles, 'stages');
    if (source.weather?.zones && !Array.isArray(source.weather.zones)) convertNested(source.weather.zones, 'presets');
    if (source.months?.values && !Array.isArray(source.months.values)) convertNested(source.months.values, 'weekdays');
    if (source.seasons?.values && !Array.isArray(source.seasons.values)) {
      for (const season of Object.values(source.seasons.values)) if (season?.climate?.presets && Array.isArray(season.climate.presets)) season.climate.presets = convert(season.climate.presets);
    }
  }

  /**
   * Keep every date field 0-indexed, converting the 1-indexed form the source may still use.
   * @since 0.10.4
   * @param {object} source - Raw source data
   */
  static #normalizeDateIndexing(source) {
    const festivals = source.festivals ? Object.values(source.festivals) : [];
    const moons = source.moons ? Object.values(source.moons) : [];
    const hasOldFestival = festivals.some((f) => 'day' in f && !('dayOfMonth' in f));
    const hasOldMoon = moons.some((m) => m.referenceDate && 'day' in m.referenceDate && !('dayOfMonth' in m.referenceDate));
    if (!hasOldFestival && !hasOldMoon) return;
    for (const f of festivals) {
      if (!('day' in f) || 'dayOfMonth' in f) continue;
      f.dayOfMonth = (f.day ?? 1) - 1;
      delete f.day;
      if (f.month != null && f.month >= 1) f.month -= 1;
      if (f.dayOfYear != null && f.dayOfYear >= 1) f.dayOfYear -= 1;
    }
    if (hasOldFestival && source.seasons?.values) {
      for (const s of Object.values(source.seasons.values)) {
        if (s.monthStart != null && s.monthStart >= 1) s.monthStart -= 1;
        if (s.monthEnd != null && s.monthEnd >= 1) s.monthEnd -= 1;
      }
    }
    for (const m of moons) {
      if (m.referenceDate && 'day' in m.referenceDate && !('dayOfMonth' in m.referenceDate)) {
        m.referenceDate.dayOfMonth = (m.referenceDate.day ?? 1) - 1;
        delete m.referenceDate.day;
      }
    }
    if (source.currentDate && 'day' in source.currentDate && !('dayOfMonth' in source.currentDate)) {
      source.currentDate.dayOfMonth = (source.currentDate.day ?? 1) - 1;
      delete source.currentDate.day;
    }
  }

  /**
   * Keep festival icons stored bare, stripping any `fas ` or `fa-solid ` prefix the source carries.
   * @since 1.0.0
   * @param {object} source - Raw source data
   * @private
   */
  static #normalizeFestivalIcons(source) {
    if (!source.festivals) return;
    for (const fest of Object.values(source.festivals)) {
      if (typeof fest.icon !== 'string') continue;
      if (fest.icon.startsWith('fas ')) fest.icon = fest.icon.slice(4);
      else if (fest.icon.startsWith('fa-solid ')) fest.icon = fest.icon.slice(9);
    }
  }

  /**
   * Keep every festival backed by a conditionTree, building one from month+day fields when it is missing.
   * @param {object} source - Raw source data
   * @since 1.1.0
   * @private
   */
  static #normalizeFestivalConditionTrees(source) {
    if (!source.festivals) return;
    for (const fest of Object.values(source.festivals)) {
      if (fest.conditionTree != null) continue;
      let dateCondition;
      if (fest.dayOfYear != null) {
        dateCondition = { type: 'condition', field: 'dayOfYear', op: '==', value: fest.dayOfYear + 1 };
      } else if (fest.month != null && fest.dayOfMonth != null) {
        dateCondition = {
          type: 'group',
          mode: 'and',
          children: [
            { type: 'condition', field: 'month', op: '==', value: fest.month + 1 },
            { type: 'condition', field: 'day', op: '==', value: fest.dayOfMonth + 1 }
          ]
        };
      }
      if (!dateCondition) continue;
      if (fest.leapYearOnly) {
        fest.conditionTree = {
          type: 'group',
          mode: 'and',
          children: [{ type: 'condition', field: 'isLeapYear', op: '==', value: 1 }, dateCondition]
        };
      } else {
        fest.conditionTree = dateCondition;
      }
    }
  }

  /** @override */
  static defineSchema() {
    const schema = super.defineSchema();
    const extendedYearsSchema = new SchemaField({
      yearZero: new NumberField({ required: true, nullable: false, integer: true, initial: 0 }),
      firstWeekday: new NumberField({ required: true, nullable: false, min: 0, integer: true }),
      weekStartWeekdayId: new StringField({ required: false }),
      resetWeekdays: new BooleanField({ required: false, initial: false }),
      allowNegativeYears: new BooleanField({ required: false, initial: true }),
      leapYear: new SchemaField(
        { leapStart: new NumberField({ required: true, nullable: false, integer: true }), leapInterval: new NumberField({ required: true, nullable: false, min: 2, integer: true }) },
        { required: true, nullable: true, initial: null }
      ),
      names: new ArrayField(new SchemaField({ year: new NumberField({ required: true, integer: true }), name: new StringField({ required: true }) }), { required: false, initial: [] })
    });
    const extendedMonthSchema = new SchemaField(
      {
        values: new TypedObjectField(
          new SchemaField({
            name: new StringField({ required: true, blank: false }),
            abbreviation: new StringField(),
            ordinal: new NumberField({ required: true, nullable: false, min: 1, integer: true }),
            days: new NumberField({ required: true, nullable: false }),
            leapDays: new NumberField({ required: false, nullable: true }),
            type: new StringField({ required: false }),
            startingWeekday: new NumberField({ required: false, integer: true, nullable: true, min: 0 }),
            weekdays: new TypedObjectField(
              new SchemaField({
                name: new StringField({ required: false, blank: true, initial: '' }),
                abbreviation: new StringField({ required: false }),
                isRestDay: new BooleanField({ required: false, initial: false })
              }),
              { required: false, nullable: true }
            )
          })
        )
      },
      { required: true, nullable: true, initial: null }
    );
    const climatePresetSchema = new SchemaField({ id: new StringField({ required: true }), chance: new NumberField({ required: false, initial: 0, min: 0 }) });
    const climateSchema = new SchemaField(
      {
        temperatures: new SchemaField({ min: new NumberField({ required: false, nullable: true }), max: new NumberField({ required: false, nullable: true }) }, { required: false, nullable: true }),
        presets: new TypedObjectField(climatePresetSchema, { required: false })
      },
      { required: false, nullable: true }
    );
    const extendedSeasonSchema = new SchemaField(
      {
        type: new StringField({ required: false, initial: 'dated', choices: ['dated', 'periodic'] }),
        offset: new NumberField({ required: false, integer: true, min: 0, initial: 0 }),
        values: new TypedObjectField(
          new SchemaField({
            name: new StringField({ required: true, blank: false }),
            abbreviation: new StringField({ required: false }),
            icon: new StringField({ required: false, initial: '' }),
            color: new StringField({ required: false, initial: '' }),
            seasonalType: new StringField({ required: false, nullable: true, choices: ['spring', 'summer', 'autumn', 'winter'] }),
            dayStart: new NumberField({ required: false, integer: true, min: 0, nullable: true }),
            dayEnd: new NumberField({ required: false, integer: true, min: 0, nullable: true }),
            monthStart: new NumberField({ required: false, integer: true, min: 0, nullable: true }),
            monthEnd: new NumberField({ required: false, integer: true, min: 0, nullable: true }),
            duration: new NumberField({ required: false, integer: true, min: 1, nullable: true }),
            climate: climateSchema
          })
        )
      },
      { required: false, nullable: true, initial: null }
    );
    const extendedDaysSchema = new SchemaField(
      {
        values: new TypedObjectField(
          new SchemaField({
            name: new StringField({ required: false, blank: true, initial: '' }),
            abbreviation: new StringField({ required: false }),
            ordinal: new NumberField({ required: true, nullable: false, min: 1, integer: true }),
            isRestDay: new BooleanField({ required: false, initial: false })
          })
        ),
        names: new TypedObjectField(
          new SchemaField({ name: new StringField({ required: true }), abbreviation: new StringField({ required: false }), dayNumber: new NumberField({ required: false, integer: true, min: 1 }) })
        ),
        nameMode: new StringField({ required: false, initial: 'year-based', choices: ['month-based', 'year-based'] }),
        nameRepeat: new BooleanField({ required: false, initial: false }),
        daysPerYear: new NumberField({ required: false, integer: true, min: 1 }),
        hoursPerDay: new NumberField({ required: false, integer: true, min: 1 }),
        minutesPerHour: new NumberField({ required: false, integer: true, min: 1 }),
        secondsPerMinute: new NumberField({ required: false, integer: true, min: 1 })
      },
      { required: false, nullable: true }
    );
    return {
      ...schema,
      years: extendedYearsSchema,
      months: extendedMonthSchema,
      seasons: extendedSeasonSchema,
      days: extendedDaysSchema,
      secondsPerRound: new NumberField({ required: false, integer: true, min: 0, initial: 6 }),
      epochDayOffset: new NumberField({ required: false, integer: true, initial: 0 }),
      leapYearConfig: new SchemaField(
        {
          rule: new StringField({ required: false, initial: 'none' }),
          interval: new NumberField({ required: false, integer: true, min: 1 }),
          start: new NumberField({ required: false, integer: true, initial: 0 }),
          pattern: new StringField({ required: false })
        },
        { required: false, nullable: true }
      ),
      festivals: new TypedObjectField(
        new SchemaField({
          name: new StringField({ required: true }),
          description: new StringField({ required: false, initial: '' }),
          color: new StringField({ required: false, initial: '' }),
          icon: new StringField({ required: false, initial: '' }),
          month: new NumberField({ required: false, nullable: true, min: 0, integer: true }),
          dayOfMonth: new NumberField({ required: false, nullable: true, min: 0, integer: true }),
          dayOfYear: new NumberField({ required: false, nullable: true, min: 0, max: 400, integer: true }),
          duration: new NumberField({ required: false, nullable: false, min: 1, integer: true, initial: 1 }),
          leapDuration: new NumberField({ required: false, nullable: true, min: 1, integer: true }),
          leapYearOnly: new BooleanField({ required: false, initial: false }),
          countsForWeekday: new BooleanField({ required: false, initial: true }),
          conditionTree: new foundry.data.fields.ObjectField({ nullable: true, initial: null })
        })
      ),
      moons: new TypedObjectField(
        new SchemaField({
          name: new StringField({ required: true }),
          cycleLength: new NumberField({ required: true, nullable: false, min: 1 }),
          cycleDayAdjust: new NumberField({ required: false, nullable: false, initial: 0 }),
          referencePhase: new NumberField({ required: false, nullable: false, initial: 0, integer: true, min: 0 }),
          color: new StringField({ required: false, initial: '' }),
          moonBrightnessMax: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 0.3 }),
          phaseMode: new StringField({ required: false, initial: 'fixed', choices: ['fixed', 'randomized'] }),
          phaseSeed: new NumberField({ required: false, nullable: false, integer: true, initial: 0 }),
          cycleVariance: new NumberField({ required: false, nullable: false, initial: 0, min: 0, max: 1 }),
          anchorPhases: new TypedObjectField(
            new SchemaField({
              year: new NumberField({ required: false, nullable: true, integer: true }),
              month: new NumberField({ required: true, integer: true, min: 0 }),
              dayOfMonth: new NumberField({ required: true, integer: true, min: 0 }),
              phaseIndex: new NumberField({ required: true, integer: true, min: 0 }),
              resetCycle: new BooleanField({ required: false, initial: false })
            })
          ),
          phases: new TypedObjectField(
            new SchemaField({
              name: new StringField({ required: true }),
              rising: new StringField({ required: false }),
              fading: new StringField({ required: false }),
              icon: new StringField({ required: false }),
              start: new NumberField({ required: true, min: 0, max: 1 }),
              end: new NumberField({ required: true, min: 0, max: 1 }),
              weight: new NumberField({ required: false, nullable: false, initial: 1, min: 1 })
            }),
            { initial: DEFAULT_MOON_PHASES }
          ),
          referenceDate: new SchemaField({
            year: new NumberField({ required: true, integer: true, initial: 1 }),
            month: new NumberField({ required: true, integer: true, min: 0, initial: 0 }),
            dayOfMonth: new NumberField({ required: true, integer: true, min: 0, initial: 0 })
          }),
          eclipseMode: new StringField({ required: false, initial: 'never', choices: ['never', 'rare', 'occasional', 'frequent', 'custom'] }),
          nodalPeriod: new NumberField({ required: false, nullable: true, initial: null, min: 1 }),
          apparentSize: new NumberField({ required: false, nullable: false, initial: 1.0, min: 0.1, max: 2.0 }),
          visibility: new StringField({ required: false, initial: MOON_VISIBILITY.VISIBLE, choices: Object.values(MOON_VISIBILITY) })
        })
      ),
      eras: new TypedObjectField(
        new SchemaField({
          name: new StringField({ required: true }),
          abbreviation: new StringField({ required: true }),
          startYear: new NumberField({ required: true, integer: true }),
          endYear: new NumberField({ required: false, nullable: true, integer: true }),
          format: new StringField({ required: false, initial: 'suffix' }),
          template: new StringField({ required: false, nullable: true, initial: null })
        })
      ),
      cycles: new TypedObjectField(
        new SchemaField({
          name: new StringField({ required: true }),
          length: new NumberField({ required: true, nullable: false, min: 1, initial: 12 }),
          offset: new NumberField({ required: false, nullable: false, initial: 0 }),
          basedOn: new StringField({ required: true, initial: 'month', choices: ['year', 'eraYear', 'month', 'monthDay', 'day', 'yearDay'] }),
          stages: new TypedObjectField(new SchemaField({ name: new StringField({ required: true }) }))
        })
      ),
      cycleFormat: new StringField({ required: false, initial: '' }),
      metadata: new SchemaField(
        {
          id: new StringField({ required: false }),
          description: new StringField({ required: false }),
          author: new StringField({ required: false }),
          system: new StringField({ required: false }),
          hasOverride: new foundry.data.fields.BooleanField({ required: false, initial: false }),
          isCustom: new foundry.data.fields.BooleanField({ required: false, initial: false }),
          luxonSync: new SchemaField(
            { theme: new StringField({ required: false, nullable: true, blank: false, choices: ['AR', 'IC', 'AG', 'AD', 'CE'], initial: null }) },
            { required: false, nullable: true, initial: null }
          ),
          luxonSyncOffset: new NumberField({ required: false, initial: 0 })
        },
        { required: false }
      ),
      daylight: new SchemaField(
        {
          enabled: new foundry.data.fields.BooleanField({ required: false, initial: false }),
          shortestDay: new NumberField({ required: false, initial: 8, min: 0 }),
          longestDay: new NumberField({ required: false, initial: 16, min: 0 }),
          winterSolstice: new NumberField({ required: false, initial: 354, integer: true, min: 0 }),
          summerSolstice: new NumberField({ required: false, initial: 171, integer: true, min: 0 }),
          springEquinox: new NumberField({ required: false, nullable: true, initial: null, integer: true, min: 0 }),
          autumnEquinox: new NumberField({ required: false, nullable: true, initial: null, integer: true, min: 0 })
        },
        { required: false }
      ),
      currentDate: new SchemaField(
        {
          year: new NumberField({ required: true, integer: true }),
          month: new NumberField({ required: true, integer: true, min: 0 }),
          dayOfMonth: new NumberField({ required: true, integer: true, min: 0 }),
          hour: new NumberField({ required: false, integer: true, initial: 0, min: 0 }),
          minute: new NumberField({ required: false, integer: true, initial: 0, min: 0 })
        },
        { required: false, nullable: true }
      ),
      amPmNotation: new SchemaField(
        {
          am: new StringField({ required: false, initial: 'AM' }),
          pm: new StringField({ required: false, initial: 'PM' }),
          amAbbr: new StringField({ required: false, initial: 'AM' }),
          pmAbbr: new StringField({ required: false, initial: 'PM' })
        },
        { required: false }
      ),
      canonicalHours: new TypedObjectField(
        new SchemaField({
          name: new StringField({ required: true }),
          abbreviation: new StringField({ required: false }),
          startHour: new NumberField({ required: true, nullable: false, min: 0, integer: true }),
          endHour: new NumberField({ required: true, nullable: false, min: 0, integer: true })
        })
      ),
      weeks: new SchemaField(
        {
          enabled: new BooleanField({ required: false, initial: false }),
          type: new StringField({ required: false, initial: 'year-based', choices: ['month-based', 'year-based'] }),
          repeat: new BooleanField({ required: false, initial: false }),
          perMonth: new NumberField({ required: false, integer: true, min: 1 }),
          names: new TypedObjectField(
            new SchemaField({ name: new StringField({ required: true }), abbreviation: new StringField({ required: false }), weekNumber: new NumberField({ required: false, integer: true, min: 1 }) })
          ),
          cycle: new TypedObjectField(
            new SchemaField({
              name: new StringField({ required: false, initial: '' }),
              days: new foundry.data.fields.ObjectField({ required: false, initial: {} })
            })
          )
        },
        { required: false }
      ),
      dateFormats: new SchemaField(
        {
          short: new StringField({ required: false, initial: 'D MMM' }),
          long: new StringField({ required: false, initial: 'D MMMM, YYYY' }),
          full: new StringField({ required: false, initial: 'MMMM D, YYYY' }),
          time: new StringField({ required: false, initial: 'HH:mm' }),
          time12: new StringField({ required: false, initial: 'h:mm a' }),
          weekHeader: new StringField({ required: false, initial: '[W]' }),
          yearHeader: new StringField({ required: false, initial: '[YYYY]' }),
          yearLabel: new StringField({ required: false, initial: '[YYYY] [GGGG]' }),
          crossCalendar: new StringField({ required: false, initial: 'D MMMM, YYYY (HH:mm)' })
        },
        { required: false }
      ),
      weather: new SchemaField(
        {
          activeZone: new StringField({ required: false, initial: 'temperate' }),
          zones: new TypedObjectField(
            new SchemaField({
              id: new StringField({ required: true }),
              name: new StringField({ required: true }),
              description: new StringField({ required: false }),
              latitude: new NumberField({ required: false, nullable: true, initial: null, min: -90, max: 90 }),
              shortestDay: new NumberField({ required: false, nullable: true, initial: null, min: 0 }),
              longestDay: new NumberField({ required: false, nullable: true, initial: null, min: 0 }),
              sunriseOverride: new NumberField({ required: false, nullable: true, initial: null, min: 0 }),
              sunsetOverride: new NumberField({ required: false, nullable: true, initial: null, min: 0 }),
              temperatures: new foundry.data.fields.ObjectField({ required: false, initial: {} }),
              presets: new TypedObjectField(
                new SchemaField({
                  id: new StringField({ required: true }),
                  enabled: new BooleanField({ required: false, initial: false }),
                  chance: new NumberField({ required: false, initial: 0 }),
                  tempMin: new StringField({ required: false, nullable: true, initial: null }),
                  tempMax: new StringField({ required: false, nullable: true, initial: null }),
                  description: new StringField({ required: false })
                })
              ),
              brightnessMultiplier: new NumberField({ required: false, initial: 1.0, min: 0 }),
              environmentBase: new SchemaField(
                {
                  hue: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 360 }),
                  saturation: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 1 })
                },
                { required: false, nullable: true, initial: null }
              ),
              environmentDark: new SchemaField(
                {
                  hue: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 360 }),
                  saturation: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 1 })
                },
                { required: false, nullable: true, initial: null }
              ),
              seasonOverrides: new foundry.data.fields.ObjectField({ required: false, initial: {} }),
              seasonAliases: new foundry.data.fields.ObjectField({ required: false, initial: {} }),
              windDirections: new foundry.data.fields.ObjectField({ required: false, initial: {} }),
              windSpeedRange: new SchemaField(
                {
                  min: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 5 }),
                  max: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 5 })
                },
                { required: false }
              ),
              colorShift: new SchemaField(
                {
                  dawnHue: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 360 }),
                  duskHue: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 360 }),
                  nightHue: new NumberField({ required: false, nullable: true, initial: null, min: 0, max: 360 }),
                  transitionMinutes: new NumberField({ required: false, nullable: true, initial: null, min: 0 })
                },
                { required: false }
              )
            })
          )
        },
        { required: false }
      )
    };
  }

  /**
   * Calculate the decimal hours since the start of the day.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [calendar] - Calendar to use, by default this calendar.
   * @returns {number} - Number of hours since the start of the day as a decimal.
   */
  static hoursOfDay(time = game.time.components, calendar = game.time.calendar) {
    const components = typeof time === 'number' ? calendar.timeToComponents(time) : time;
    const minutes = components.minute + components.second / calendar.days.secondsPerMinute;
    return components.hour + minutes / calendar.days.minutesPerHour;
  }

  /**
   * Check if a given year is a leap year.
   * @param {number} year - The internal year to check (0-based from calendar epoch)
   * @returns {boolean} True if the year is a leap year
   */
  isLeapYear(year) {
    const { intervals, yearZero } = this._getLeapYearLookup();
    if (!intervals.length) return false;
    return intersectsYear(intervals, year + yearZero, true);
  }

  /**
   * Build or retrieve cached leap year lookup table for O(1) leap year counting.
   * @returns {{intervals: Array, period: number, perPeriod: number, cumulative: Int32Array|null, yearZero: number}} Lookup table
   */
  _getLeapYearLookup() {
    const advancedConfig = this.leapYearConfig;
    const leapConfig = this.years?.leapYear;
    const yearZero = this.years?.yearZero ?? 0;
    const key = `${advancedConfig?.rule}|${advancedConfig?.interval}|${advancedConfig?.start}|${advancedConfig?.pattern}|${leapConfig?.leapInterval}|${leapConfig?.leapStart}|${yearZero}`;
    if (this.__leapLookup?.key === key) return this.__leapLookup;
    this.__dpy = null;
    let intervals = [];
    if (advancedConfig?.rule && advancedConfig.rule !== 'none') {
      const start = advancedConfig.start ?? 0;
      switch (advancedConfig.rule) {
        case 'simple': {
          const interval = advancedConfig.interval;
          if (interval && interval > 0) intervals = [parseInterval(String(interval), start)];
          break;
        }
        case 'gregorian':
          intervals = parsePattern('400,!100,4', start);
          break;
        case 'custom':
          if (advancedConfig.pattern) intervals = parsePattern(advancedConfig.pattern, start);
          break;
        case 'cycle': {
          // Leap years at fixed offsets within a repeating period, e.g. the Islamic 30-year tabular cycle.
          const period = advancedConfig.interval;
          if (period && period > 0 && advancedConfig.pattern) {
            intervals = advancedConfig.pattern
              .split(',')
              .map((s) => parseInt(s.trim(), 10))
              .filter((n) => Number.isFinite(n))
              .map((r) => ({ interval: period, subtracts: false, offset: (((r - start) % period) + period) % period }));
          }
          break;
        }
      }
    } else if (leapConfig) {
      const interval = leapConfig.leapInterval;
      const start = leapConfig.leapStart ?? 0;
      if (interval && interval > 0) intervals = [parseInterval(String(interval), start)];
    }
    if (!intervals.length) {
      const lookup = { key, intervals, period: 1, perPeriod: 0, cumulative: null, yearZero };
      this.__leapLookup = lookup;
      return lookup;
    }
    const gcd = (a, b) => {
      a = Math.abs(a);
      b = Math.abs(b);
      while (b) [a, b] = [b, a % b];
      return a;
    };
    const period = intervals.reduce((acc, iv) => (acc / gcd(acc, iv.interval)) * iv.interval, 1);
    let cumulative = null;
    let perPeriod = 0;
    if (period <= 100_000) {
      cumulative = new Int32Array(period + 1);
      for (let i = 0; i < period; i++) cumulative[i + 1] = cumulative[i] + (intersectsYear(intervals, i, true) ? 1 : 0);
      perPeriod = cumulative[period];
    }
    const lookup = { key, intervals, period, perPeriod, cumulative, yearZero };
    this.__leapLookup = lookup;
    return lookup;
  }

  /**
   * Count leap years in display year range [0, displayYear) using period-based O(1) math.
   * @param {number} displayYear - Display year
   * @returns {number} Count of leap years
   */
  _cumulativeLeapCount(displayYear) {
    const { period, perPeriod, cumulative, intervals } = this._getLeapYearLookup();
    if (!intervals.length) return 0;
    if (!cumulative) {
      let count = 0;
      if (displayYear > 0) {
        for (let y = 0; y < displayYear; y++) if (intersectsYear(intervals, y, true)) count++;
      } else {
        for (let y = -1; y >= displayYear; y--) if (intersectsYear(intervals, y, true)) count--;
      }
      return count;
    }
    if (perPeriod === 0) return 0;
    const fullPeriods = Math.floor(displayYear / period);
    const remainder = ((displayYear % period) + period) % period;
    return fullPeriods * perPeriod + cumulative[remainder];
  }

  /**
   * Get days-per-year for regular and leap years (cached).
   * @returns {{regular: number, leap: number}} Days per regular and leap year
   */
  _getDaysPerYear() {
    if (this.__dpy) return this.__dpy;
    let regular, leap;
    if (this.isMonthless) {
      regular = this.days?.daysPerYear ?? 365;
      leap = regular + 1;
    } else {
      regular = 0;
      leap = 0;
      for (const m of this.monthsArray) {
        regular += m.days ?? 0;
        leap += m.leapDays ?? m.days ?? 0;
      }
    }
    this.__dpy = { regular, leap };
    return this.__dpy;
  }

  /**
   * Get total days from epoch (internal year 0) to the start of the given internal year. O(1).
   * @param {number} year - Internal year (0-based)
   * @returns {number} Signed total days
   */
  totalDaysBeforeYear(year) {
    if (year === 0) return 0;
    const leapCount = this.countLeapYearsBefore(year);
    const { regular, leap } = this._getDaysPerYear();
    return year * regular + leapCount * (leap - regular);
  }

  /**
   * Count leap years between epoch (internal year 0) and the given internal year. O(1).
   * @param {number} year - Internal year (0-based)
   * @returns {number} Signed leap year count (positive for future, negative for past)
   */
  countLeapYearsBefore(year) {
    if (year === 0) return 0;
    const { yearZero } = this._getLeapYearLookup();
    return this._cumulativeLeapCount(yearZero + year) - this._cumulativeLeapCount(yearZero);
  }

  /**
   * Get the number of days in a month, accounting for leap years.
   * @param {number} monthIndex - The 0-indexed month
   * @param {number} year - The internal year (0-based from calendar epoch)
   * @returns {number} Number of days in the month
   */
  getDaysInMonth(monthIndex, year) {
    const month = this.monthsArray[monthIndex];
    if (!month) return 0;
    if (this.isLeapYear(year) && month.leapDays != null) return month.leapDays;
    return month.days;
  }

  /**
   * Get total days in a year, accounting for leap years.
   * @param {number} year - The internal year (0-based from calendar epoch)
   * @returns {number} - Total days in the year
   */
  getDaysInYear(year) {
    if (this.isMonthless) {
      const base = this.days?.daysPerYear ?? 365;
      return this.isLeapYear(year) ? base + 1 : base;
    }
    const isLeap = this.isLeapYear(year);
    return this.monthsArray.reduce((sum, month) => {
      const days = isLeap && month.leapDays != null ? month.leapDays : month.days;
      return sum + days;
    }, 0);
  }

  /**
   * Get a description of the leap year rule.
   * @returns {string} - Human-readable description
   */
  getLeapYearDescription() {
    const advancedConfig = this.leapYearConfig;
    if (advancedConfig?.rule && advancedConfig.rule !== 'none') return getLeapYearDescription(advancedConfig);
    const leapConfig = this.years?.leapYear;
    if (!leapConfig) return getLeapYearDescription(null);
    return getLeapYearDescription({ rule: 'simple', interval: leapConfig.leapInterval, start: leapConfig.leapStart ?? 0 });
  }

  /**
   * Compute daylight hours from latitude using the astronomical hour-angle formula.
   * @param {number} latitude - Latitude in degrees (-90 to 90)
   * @param {number} dayOfYear - Day of year (0-indexed)
   * @param {number} daysPerYear - Total days in the calendar year
   * @param {number} hoursPerDay - Hours per day for this calendar
   * @param {number} [summerSolsticeDay] - Day of year when summer solstice occurs (declination peaks)
   * @returns {number} Daylight hours for the given day and latitude
   */
  static computeDaylightFromLatitude(latitude, dayOfYear, daysPerYear, hoursPerDay, summerSolsticeDay = null) {
    const axialTilt = 23.44;
    const tiltRad = (axialTilt * Math.PI) / 180;
    const latRad = (latitude * Math.PI) / 180;
    const peak = summerSolsticeDay ?? Math.round(daysPerYear * 0.47);
    const yearProgress = ((dayOfYear - peak) / daysPerYear) * 2 * Math.PI;
    const declination = tiltRad * Math.cos(yearProgress);
    const cosHourAngle = -Math.tan(latRad) * Math.tan(declination);
    if (cosHourAngle <= -1) return hoursPerDay;
    if (cosHourAngle >= 1) return 0;
    const hourAngle = Math.acos(cosHourAngle);
    return (hourAngle / Math.PI) * hoursPerDay;
  }

  /**
   * Get the number of hours in a given day.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Number of hours between sunrise and sunset.
   */
  daylightHours(time = game.time.components, zone = null) {
    return this.sunset(time, zone) - this.sunrise(time, zone);
  }

  /**
   * Progress between sunrise and sunset.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Progress through day period, with 0 representing sunrise and 1 sunset.
   */
  progressDay(time = game.time.components, zone = null) {
    const daylightHrs = this.daylightHours(time, zone);
    if (!daylightHrs) return 0;
    return (CalendariaCalendar.hoursOfDay(time, this) - this.sunrise(time, zone)) / daylightHrs;
  }

  /**
   * Progress between sunset and sunrise.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Progress through night period, with 0 representing sunset and 1 sunrise.
   */
  progressNight(time = game.time.components, zone = null) {
    const hoursPerDay = this.days.hoursPerDay;
    const nightHrs = hoursPerDay - this.daylightHours(time, zone);
    if (!nightHrs) return 0;
    const sunset = this.sunset(time, zone);
    let hour = CalendariaCalendar.hoursOfDay(time, this);
    if (hour < sunset) hour += hoursPerDay;
    return (hour - sunset) / nightHrs;
  }

  /**
   * Get the sunrise time for a given day.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Sunrise time in hours.
   */
  sunrise(time = game.time.components, zone = null) {
    const override = this.#resolveSunOverrides(zone);
    if (override) return override.sunrise;
    const daylightHrs = this._getDaylightHoursForDay(time, zone);
    const midday = this.days.hoursPerDay / 2;
    return midday - daylightHrs / 2;
  }

  /**
   * Get the sunset time for a given day.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Sunset time in hours.
   */
  sunset(time = game.time.components, zone = null) {
    const override = this.#resolveSunOverrides(zone);
    if (override) return override.sunset;
    const daylightHrs = this._getDaylightHoursForDay(time, zone);
    const midday = this.days.hoursPerDay / 2;
    return midday + daylightHrs / 2;
  }

  /**
   * Validate and return absolute sunrise/sunset overrides from a zone.
   * @param {object} [zone] - Zone config
   * @returns {{sunrise:number, sunset:number}|null} Override pair, or null when not usable
   * @private
   */
  #resolveSunOverrides(zone) {
    const r = zone?.sunriseOverride;
    const s = zone?.sunsetOverride;
    if (r == null || s == null) return null;
    const hoursPerDay = this.days.hoursPerDay;
    if (r < 0 || s > hoursPerDay || r >= s) return null;
    return { sunrise: r, sunset: s };
  }

  /**
   * Get solar midday - the midpoint between sunrise and sunset.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Solar midday time in hours.
   */
  solarMidday(time = game.time.components, zone = null) {
    return (this.sunrise(time, zone) + this.sunset(time, zone)) / 2;
  }

  /**
   * Get solar midnight - the midpoint of the night period.
   * @param {number|object} [time] - The time to use, by default the current world time.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Solar midnight time in hours (may exceed hoursPerDay for next day).
   */
  solarMidnight(time = game.time.components, zone = null) {
    const sunsetHour = this.sunset(time, zone);
    const nightHours = this.days.hoursPerDay - this.daylightHours(time, zone);
    return sunsetHour + nightHours / 2;
  }

  /**
   * Calculate daylight hours for a specific day based on zone latitude, zone manual overrides,
   * @param {number|object} [time] - The time to use.
   * @param {object} [zone] - Optional climate zone with latitude/daylight overrides.
   * @returns {number} - Hours of daylight for this day.
   * @private
   */
  _getDaylightHoursForDay(time = game.time.components, zone = null) {
    const override = this.#resolveSunOverrides(zone);
    if (override) return override.sunset - override.sunrise;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const hoursPerDay = this.days.hoursPerDay;
    const daysPerYear = this.days.daysPerYear ?? this._getDaysPerYear().regular;
    let dayOfYear = components.dayOfMonth;
    for (let i = 0; i < components.month; i++) dayOfYear += this.getDaysInMonth(i, components.year);
    if (zone?.latitude != null) {
      const summerSolsticeDay = this.#normalizeRawDoy(this.daylight?.summerSolstice ?? Math.round(daysPerYear * 0.47), components.year);
      return CalendariaCalendar.computeDaylightFromLatitude(zone.latitude, dayOfYear, daysPerYear, hoursPerDay, summerSolsticeDay);
    }
    if (zone?.shortestDay != null && zone?.longestDay != null) return this.#computeSinusoidalDaylight(dayOfYear, daysPerYear, zone.shortestDay, zone.longestDay, components.year);
    if (this.daylight?.enabled) {
      const { shortestDay, longestDay } = this.daylight;
      return this.#computeSinusoidalDaylight(dayOfYear, daysPerYear, shortestDay, longestDay, components.year);
    }
    return hoursPerDay * 0.5;
  }

  /**
   * Compute daylight hours using the sinusoidal curve between solstices.
   * @param {number} dayOfYear - 0-indexed day of year
   * @param {number} daysPerYear - Total days per year
   * @param {number} shortestDay - Shortest daylight hours
   * @param {number} longestDay - Longest daylight hours
   * @param {number} [internalYear] - Year minus yearZero
   * @returns {number} Hours of daylight
   * @private
   */
  #computeSinusoidalDaylight(dayOfYear, daysPerYear, shortestDay, longestDay, internalYear = 0) {
    const winterSolstice = this.#normalizeRawDoy(this.daylight?.winterSolstice ?? Math.round(daysPerYear * 0.97), internalYear);
    const summerSolstice = this.#normalizeRawDoy(this.daylight?.summerSolstice ?? Math.round(daysPerYear * 0.47), internalYear);
    const daysSinceWinter = (dayOfYear - winterSolstice + daysPerYear) % daysPerYear;
    const daysBetweenSolstices = (summerSolstice - winterSolstice + daysPerYear) % daysPerYear;
    let progress;
    if (daysSinceWinter <= daysBetweenSolstices) {
      progress = daysSinceWinter / daysBetweenSolstices;
    } else {
      const daysSinceSummer = daysSinceWinter - daysBetweenSolstices;
      const daysWinterToSummer = daysPerYear - daysBetweenSolstices;
      progress = 1 - daysSinceSummer / daysWinterToSummer;
    }
    const cosineProgress = (1 - Math.cos(progress * Math.PI)) / 2;
    return shortestDay + (longestDay - shortestDay) * cosineProgress;
  }

  /**
   * Set the date to a specific year, month, or day. Any values not provided will remain the same.
   * @param {object} components - Date components to set
   * @param {number} [components.year] - Visible year (with `yearZero` added in).
   * @param {number} [components.month] - Month index (0-indexed).
   * @param {number} [components.dayOfMonth] - Day within the month (0-indexed).
   */
  async jumpToDate({ year, month, dayOfMonth }) {
    const components = { ...game.time.components };
    year ??= components.year + this.years.yearZero;
    month ??= components.month;
    dayOfMonth ??= components.dayOfMonth;
    components.year = year - this.years.yearZero;
    components.month = month;
    components.dayOfMonth = dayOfMonth;
    await game.time.set(components);
  }

  /**
   * Find festival day for current day.
   * @param {number|object} [time]  Time to use, by default the current world time.
   * @returns {{name: string, month: number, day: number, dayOfYear: number, duration: number, leapYearOnly: boolean}|null} - Festival or null
   */
  findFestivalDay(time = game.time.worldTime) {
    return findFestivalDayViaNotes(this, time);
  }

  /**
   * Calculate day of year (0-indexed) from month and day.
   * @param {number} month - Month index (0-indexed)
   * @param {number} day - Day of month (0-indexed)
   * @param {number} [year] - Year for leap year calculation
   * @returns {number} Day of year (0-indexed)
   * @private
   */
  _calculateDayOfYearFromMonthDay(month, day, year) {
    if (this.isMonthless) return day;
    let dayOfYear = day;
    const months = this.monthsArray;
    for (let i = 0; i < month; i++) dayOfYear += year !== undefined ? this.getDaysInMonth(i, year) : (months[i]?.days ?? 0);
    return dayOfYear;
  }

  /**
   * Calculate day of year (0-indexed) from components.
   * @param {object} components - Time components
   * @returns {number} Day of year (0-indexed)
   * @private
   */
  _calculateDayOfYear(components) {
    if (this.isMonthless) return components.dayOfMonth;
    let dayOfYear = components.dayOfMonth;
    const months = this.monthsArray;
    for (let i = 0; i < components.month; i++) dayOfYear += components.year !== undefined ? this.getDaysInMonth(i, components.year) : (months[i]?.days ?? 0);
    return dayOfYear;
  }

  /**
   * Check if a date is a festival day.
   * @param {number|object} [time] - Time to check.
   * @returns {boolean} - Is festival day?
   */
  isFestivalDay(time = game.time.worldTime) {
    return this.findFestivalDay(time) !== null;
  }

  /**
   * Count festival days that don't count for weekday calculation before a given date in the same year.
   * @param {number|object} time  Time to check up to.
   * @returns {number} Number of non-counting festival days before this date in the year.
   */
  countNonWeekdayFestivalsBefore(time) {
    const festivals = this._getNonCountingFestivalEntries();
    if (!festivals.length) return 0;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const isLeap = this.isLeapYear(components.year);
    const currentDayOfYear = this._calculateDayOfYear(components);
    let count = 0;
    for (const festival of festivals) {
      if (festival.leapYearOnly && !isLeap) continue;
      const duration = isLeap && festival.leapDuration != null ? festival.leapDuration : (festival.duration ?? 1);
      if (festival.month == null || festival.dayOfMonth == null) continue;
      const festivalStart = this._calculateDayOfYearFromMonthDay(festival.month, festival.dayOfMonth, components.year);
      const festivalEnd = festivalStart + duration;
      if (festivalEnd <= currentDayOfYear) count += duration;
      else if (festivalStart < currentDayOfYear) count += currentDayOfYear - festivalStart;
    }
    return count;
  }

  /**
   * Count total festival days that don't count for weekday calculation in a full year.
   * @param {boolean} [isLeap] - Whether to calculate for a leap year.
   * @returns {number} Number of non-counting festival days per year.
   */
  countNonWeekdayFestivalsInYear(isLeap = false) {
    const festivals = this._getNonCountingFestivalEntries();
    if (!festivals.length) return 0;
    let count = 0;
    for (const festival of festivals) {
      if (festival.leapYearOnly && !isLeap) continue;
      const duration = isLeap && festival.leapDuration != null ? festival.leapDuration : (festival.duration ?? 1);
      count += duration;
    }
    return count;
  }

  /**
   * Count all non-counting festival days between the epoch (year 0) and the given year.
   * @param {number} year - Internal year (0-based from calendar epoch)
   * @returns {number} Total non-counting festival days (negative for years before epoch).
   */
  countNonWeekdayFestivalsBeforeYear(year) {
    if (year === 0) return 0;
    const regularYearDays = this.countNonWeekdayFestivalsInYear(false);
    if (!regularYearDays && !this._getNonCountingFestivalEntries().length) return 0;
    const leapYearDays = this.countNonWeekdayFestivalsInYear(true);
    const leapCount = this.countLeapYearsBefore(year);
    return year * regularYearDays + leapCount * (leapYearDays - regularYearDays);
  }

  /**
   * Collect festival entries on linked notes for this calendar where countsForWeekday is false.
   * @returns {Array<{month: number, dayOfMonth: number, duration: number, leapYearOnly: boolean, leapDuration: number|null}>} Non-counting festival descriptors keyed by anchor date.
   * @private
   */
  _getNonCountingFestivalEntries() {
    const calendarId = this.metadata?.id;
    if (!calendarId) return [];
    if (this.__nonCounting?.revision === NoteManager.revision) return this.__nonCounting.entries;
    const stubs = NoteManager.getAllNotes();
    const months = this.monthsArray;
    const result = [];
    for (const stub of stubs) {
      const linked = stub.flagData?.linkedFestival;
      if (!linked || linked.calendarId !== calendarId) continue;
      if (linked.countsForWeekday !== false) continue;
      const start = stub.flagData?.startDate;
      if (!start || start.month == null || start.dayOfMonth == null) continue;
      if (months[start.month]?.type === 'intercalary') continue;
      result.push({ month: start.month, dayOfMonth: start.dayOfMonth, duration: stub.flagData?.duration ?? 1, leapYearOnly: !!linked.leapYearOnly, leapDuration: linked.leapDuration ?? null });
    }
    this.__nonCounting = { revision: NoteManager.revision, entries: result };
    return result;
  }

  /**
   * Count days in intercalary months before a given date in the same year.
   * @param {number|object} time - Time to check up to.
   * @returns {number} Number of intercalary days before this date in the year.
   */
  countIntercalaryDaysBefore(time) {
    const months = this.monthsArray;
    if (!months.length) return 0;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const isLeap = this.isLeapYear(components.year);
    let count = 0;
    const upTo = Math.min(components.month, months.length);
    for (let i = 0; i < upTo; i++) {
      const month = months[i];
      if (!month || month.type !== 'intercalary') continue;
      const days = isLeap && month.leapDays != null ? month.leapDays : month.days;
      count += days;
    }
    const currentMonth = months[components.month];
    if (currentMonth?.type === 'intercalary') count += components.dayOfMonth;
    return count;
  }

  /**
   * Count intercalary days per year (non-leap).
   * @returns {number} Total intercalary days in a regular year.
   */
  countIntercalaryDaysInYear() {
    const months = this.monthsArray;
    if (!months.length) return 0;
    let count = 0;
    for (const month of months) {
      if (month.type !== 'intercalary') continue;
      count += month.days ?? 0;
    }
    return count;
  }

  /**
   * Count intercalary days per leap year.
   * @returns {number} Total intercalary days in a leap year.
   */
  countIntercalaryDaysInLeapYear() {
    const months = this.monthsArray;
    if (!months.length) return 0;
    let count = 0;
    for (const month of months) {
      if (month.type !== 'intercalary') continue;
      count += month.leapDays ?? month.days ?? 0;
    }
    return count;
  }

  /**
   * Count all intercalary days between the epoch (year 0) and the given year.
   * @param {number} year - Internal year (0-based from calendar epoch)
   * @returns {number} Total intercalary days (negative for years before epoch).
   */
  countIntercalaryDaysBeforeYear(year) {
    if (!this.monthsArray.length || year === 0) return 0;
    const regularCount = this.countIntercalaryDaysInYear();
    const leapCount = this.countIntercalaryDaysInLeapYear();
    const leapYears = this.countLeapYearsBefore(year);
    return year * regularCount + leapYears * (leapCount - regularCount);
  }

  /**
   * Get the current phase of a moon using FC-style distribution.
   * @param {number} [moonIndex]  Index of the moon (0 for primary moon).
   * @param {number|object} [time]  Time to use, by default the current world time.
   * @returns {{name: string, subPhaseName: string, icon: string, position: number}|null} - Moon phase data or null
   */
  getMoonPhase(moonIndex = 0, time = game.time.worldTime) {
    const moon = this.moonsArray[moonIndex];
    if (!moon) return null;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const currentDays = this._componentsToDays(components);
    const ref = moon.referenceDate;
    const yearZero = this.years?.yearZero ?? 0;
    const referenceDays = this._componentsToDays({ year: ref.year - yearZero, month: ref.month, dayOfMonth: ref.dayOfMonth ?? 0 });
    const daysSinceReference = currentDays - referenceDays;
    const phases = moon.phases ? Object.values(moon.phases) : [];
    if (!phases.length) return null;
    if (!Number.isFinite(daysSinceReference) || !Number.isFinite(moon.cycleLength) || moon.cycleLength <= 0) {
      return { name: phases[0].name, subPhaseName: phases[0].name, icon: phases[0].icon || '', position: 0, dayInCycle: 0 };
    }
    if (moon.phaseMode === 'randomized') return this.#resolveRandomizedMoonPhase(moon, phases, currentDays, components);
    const dateComp = { year: components.year, month: components.month, dayOfMonth: components.dayOfMonth ?? 0 };
    const exactAnchor = this.#findExactAnchor(moon, dateComp, yearZero);
    let normalizedPosition;
    let dayIndex;
    if (exactAnchor) {
      const anchorPhase = phases[exactAnchor.phaseIndex] ?? phases[0];
      const anchorPhaseStart = anchorPhase?.start ?? (exactAnchor.phaseIndex ?? 0) / Math.max(1, phases.length);
      dayIndex = Math.floor(anchorPhaseStart * moon.cycleLength);
      normalizedPosition = anchorPhaseStart;
    } else {
      const calibrationAnchor = this.#findMostRecentResetAnchor(moon, dateComp, currentDays, yearZero) ?? this.#findSoftAnchor(moon);
      if (calibrationAnchor) {
        const anchorInternalYear = calibrationAnchor.year != null ? calibrationAnchor.year - yearZero : dateComp.year;
        const anchorDays = calibrationAnchor.anchorDays ?? this._componentsToDays({ year: anchorInternalYear, month: calibrationAnchor.month, dayOfMonth: calibrationAnchor.dayOfMonth });
        const daysSinceAnchor = currentDays - anchorDays;
        const anchorPhase = phases[calibrationAnchor.phaseIndex] ?? phases[0];
        const anchorPhaseStart = anchorPhase?.start ?? (calibrationAnchor.phaseIndex ?? 0) / Math.max(1, phases.length);
        const anchorCycleDay = anchorPhaseStart * moon.cycleLength;
        const daysIntoCycle = (((daysSinceAnchor + anchorCycleDay) % moon.cycleLength) + moon.cycleLength) % moon.cycleLength;
        normalizedPosition = daysIntoCycle / moon.cycleLength;
        dayIndex = Math.floor(daysIntoCycle);
      } else {
        const refPhase = phases[moon.referencePhase ?? 0];
        const phaseOffset = (refPhase?.start ?? 0) * moon.cycleLength;
        const cycleDayAdjust = Number.isFinite(moon.cycleDayAdjust) ? moon.cycleDayAdjust : 0;
        const daysIntoCycleRaw = (((daysSinceReference % moon.cycleLength) + moon.cycleLength) % moon.cycleLength) + phaseOffset + cycleDayAdjust;
        const daysIntoCycle = ((daysIntoCycleRaw % moon.cycleLength) + moon.cycleLength) % moon.cycleLength;
        normalizedPosition = daysIntoCycle / moon.cycleLength;
        dayIndex = Math.floor(daysIntoCycle);
      }
    }
    const subDayResolution = moon.cycleLength < phases.length;
    let cyclePosition = normalizedPosition;
    if (subDayResolution) {
      const timeFrac = this._componentsToDayFraction(components);
      const daysIntoCycleContinuous = (((normalizedPosition * moon.cycleLength + timeFrac) % moon.cycleLength) + moon.cycleLength) % moon.cycleLength;
      cyclePosition = daysIntoCycleContinuous / moon.cycleLength;
    }
    const hasRanges = phases.length > 0 && phases[0].start !== undefined && phases[0].end !== undefined;
    let phaseArrayIndex = 0;
    let dayWithinPhase = 0;
    let phaseDuration = 1;
    if (hasRanges && subDayResolution) {
      for (let i = 0; i < phases.length; i++) {
        const phase = phases[i];
        const ps = phase.start ?? 0;
        const pe = phase.end ?? 1;
        const inRange = pe > ps ? cyclePosition >= ps && cyclePosition < pe : cyclePosition >= ps || cyclePosition < pe;
        if (inRange) {
          phaseArrayIndex = i;
          break;
        }
      }
    } else if (hasRanges) {
      const totalCycleDays = Math.round(moon.cycleLength);
      const dayFrac = (dayIndex + 0.5) / moon.cycleLength;
      for (let i = 0; i < phases.length; i++) {
        const phase = phases[i];
        const ps = phase.start ?? 0;
        const pe = phase.end ?? 1;
        const inRange = pe > ps ? dayFrac >= ps && dayFrac < pe : dayFrac >= ps || dayFrac < pe;
        if (inRange) {
          phaseArrayIndex = i;
          const spanFrac = pe > ps ? pe - ps : 1 - ps + pe;
          phaseDuration = Math.max(1, Math.round(spanFrac * moon.cycleLength));
          const firstDay = Math.ceil(ps * moon.cycleLength - 0.5);
          dayWithinPhase = (((dayIndex - firstDay) % totalCycleDays) + totalCycleDays) % totalCycleDays;
          break;
        }
      }
    } else {
      const numPhases = phases.length || 8;
      const phaseDays = CalendariaCalendar.#buildPhaseDayDistribution(moon.cycleLength, numPhases);
      let cumulativeDays = 0;
      for (let i = 0; i < phaseDays.length; i++) {
        if (dayIndex < cumulativeDays + phaseDays[i]) {
          phaseArrayIndex = i;
          dayWithinPhase = dayIndex - cumulativeDays;
          phaseDuration = phaseDays[i];
          break;
        }
        cumulativeDays += phaseDays[i];
      }
    }
    const matchedPhase = phases[phaseArrayIndex] || phases[0];
    if (!matchedPhase) return null;
    const subPhaseName = CalendariaCalendar.#getSubPhaseName(matchedPhase, dayWithinPhase, phaseDuration);
    return { name: matchedPhase.name, subPhaseName, icon: matchedPhase.icon || '', position: cyclePosition, dayInCycle: dayIndex, phaseIndex: phaseArrayIndex, dayWithinPhase, phaseDuration };
  }

  /**
   * Find the most recent anchor with resetCycle enabled that's before the given date.
   * @param {object} moon - Moon definition
   * @param {object} dateComp - Current date {year, month, dayOfMonth}
   * @param {number} currentDays - Current absolute day number
   * @param {number} [yearZero] - Calendar yearZero offset, used to convert anchor display-year to internal-year
   * @returns {object|null} The most recent reset anchor with its absolute anchorDays, or null
   */
  #findMostRecentResetAnchor(moon, dateComp, currentDays, yearZero = 0) {
    if (!moon.anchorPhases) return null;
    const anchors = Object.values(moon.anchorPhases).filter((a) => a.resetCycle);
    if (!anchors.length) return null;
    let best = null;
    let bestDays = -Infinity;
    for (const anchor of anchors) {
      const internalYear = anchor.year != null ? anchor.year - yearZero : dateComp.year;
      const anchorDays = this._componentsToDays({ year: internalYear, month: anchor.month, dayOfMonth: anchor.dayOfMonth });
      if (anchorDays <= currentDays && anchorDays > bestDays) {
        best = { ...anchor, anchorDays };
        bestDays = anchorDays;
      }
      if (anchor.year == null) {
        const prevYearDays = this._componentsToDays({ year: dateComp.year - 1, month: anchor.month, dayOfMonth: anchor.dayOfMonth });
        if (prevYearDays <= currentDays && prevYearDays > bestDays) {
          best = { ...anchor, anchorDays: prevYearDays };
          bestDays = prevYearDays;
        }
      }
    }
    return best;
  }

  /**
   * Find a non-resetting anchor to use as soft calibration when no reset anchor is set.
   * @param {object} moon - Moon definition
   * @returns {object|null} The first soft anchor or null
   */
  #findSoftAnchor(moon) {
    if (!moon.anchorPhases) return null;
    for (const anchor of Object.values(moon.anchorPhases)) if (!anchor.resetCycle) return anchor;
    return null;
  }

  /**
   * Find an anchor whose year/month/dayOfMonth matches the current date.
   * @param {object} moon - Moon definition
   * @param {object} dateComp - Current date {year, month, dayOfMonth}
   * @param {number} [yearZero] - Calendar yearZero offset, used to convert anchor display-year to internal-year
   * @returns {object|null} The matching anchor or null
   */
  #findExactAnchor(moon, dateComp, yearZero = 0) {
    if (!moon.anchorPhases) return null;
    for (const anchor of Object.values(moon.anchorPhases)) {
      if (anchor.year != null && anchor.year - yearZero !== dateComp.year) continue;
      if (anchor.month !== dateComp.month) continue;
      if (anchor.dayOfMonth !== dateComp.dayOfMonth) continue;
      return anchor;
    }
    return null;
  }

  /**
   * Resolve moon phase for a randomized moon using the seeded PRNG resolver.
   * @param {object} moon - Moon definition
   * @param {object[]} phases - Phase definitions array
   * @param {number} absoluteDay - Absolute day number
   * @param {object} components - Date components {year, month, dayOfMonth}
   * @returns {object} Moon phase data
   * @private
   */
  #resolveRandomizedMoonPhase(moon, phases, absoluteDay, components) {
    const dateComponents = { year: components.year, month: components.month, dayOfMonth: components.dayOfMonth ?? components.day ?? 0 };
    const yearZero = this.years?.yearZero ?? 0;
    const normalizedPosition = resolveRandomizedPhase(moon, absoluteDay, dateComponents, yearZero);
    const dayIndex = Math.floor(normalizedPosition * moon.cycleLength);
    let phaseArrayIndex = 0;
    let dayWithinPhase = 0;
    let phaseDuration = 1;
    if (phases.length > 0) {
      const weights = phases.map((p) => Math.max(1, p.weight ?? 1));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let cursor = 0;
      for (let i = 0; i < phases.length; i++) {
        const start = cursor / totalWeight;
        cursor += weights[i];
        const end = i === phases.length - 1 ? 1 : cursor / totalWeight;
        if (normalizedPosition >= start && normalizedPosition < end) {
          phaseArrayIndex = i;
          const startDay = Math.round(start * moon.cycleLength);
          const endDay = Math.round(end * moon.cycleLength);
          phaseDuration = Math.max(1, endDay - startDay);
          dayWithinPhase = dayIndex - startDay;
          break;
        }
      }
    }
    const matchedPhase = phases[phaseArrayIndex] || phases[0];
    if (!matchedPhase) return null;
    const subPhaseName = CalendariaCalendar.#getSubPhaseName(matchedPhase, dayWithinPhase, phaseDuration);
    return { name: matchedPhase.name, subPhaseName, icon: matchedPhase.icon || '', position: normalizedPosition, dayInCycle: dayIndex, phaseIndex: phaseArrayIndex, dayWithinPhase, phaseDuration };
  }

  /**
   * Build phase day distribution.
   * @param {number} cycleLength  Total days in moon cycle.
   * @param {number} numPhases  Number of phases (typically 8).
   * @returns {number[]}  Array of days per phase.
   * @private
   */
  static #buildPhaseDayDistribution(cycleLength, numPhases = 8) {
    if (numPhases !== 8) {
      const baseDays = Math.floor(cycleLength / numPhases);
      const remainder = cycleLength % numPhases;
      return Array.from({ length: numPhases }, (_, i) => baseDays + (i < remainder ? 1 : 0));
    }
    const primaryDays = Math.floor(cycleLength / 8);
    const totalPrimaryDays = primaryDays * 2;
    const remainingDays = cycleLength - totalPrimaryDays;
    const secondaryDays = Math.floor(remainingDays / 6);
    const extraDays = remainingDays % 6;
    const distribution = [];
    let extraAssigned = 0;
    for (let i = 0; i < 8; i++) {
      if (i === 0 || i === 4) {
        distribution.push(primaryDays);
      } else {
        const extra = extraAssigned < extraDays ? 1 : 0;
        distribution.push(secondaryDays + extra);
        extraAssigned++;
      }
    }
    return distribution;
  }

  /**
   * Get sub-phase name based on position within phase.
   * @param {object} phase  Phase object with name, rising, fading.
   * @param {number} dayWithinPhase  Current day within this phase (0-indexed).
   * @param {number} phaseDuration  Total days in this phase.
   * @returns {string}  Sub-phase name.
   * @private
   */
  static #getSubPhaseName(phase, dayWithinPhase, phaseDuration) {
    const phaseName = phase.name;
    if (phaseDuration <= 1) return _loc(phaseName);
    const third = phaseDuration / 3;
    if (dayWithinPhase < third) {
      if (phase.rising) return _loc(phase.rising);
      return _loc('CALENDARIA.MoonPhase.SubPhase.Rising', { phase: _loc(phaseName) });
    } else if (dayWithinPhase >= phaseDuration - third) {
      if (phase.fading) return _loc(phase.fading);
      return _loc('CALENDARIA.MoonPhase.SubPhase.Fading', { phase: _loc(phaseName) });
    }
    return _loc(phaseName);
  }

  /**
   * Get all moon phases for the current time.
   * @param {number|object} [time]  Time to use, by default the current world time.
   * @returns {Array<{name: string, icon: string, position: number}>} - All moon phase data
   */
  getAllMoonPhases(time = game.time.worldTime) {
    return this.moonsArray.map((moon, index) => {
      const phase = this.getMoonPhase(index, time);
      return phase ? { moonIndex: index, moonName: moon.name ?? '', ...phase } : null;
    });
  }

  /**
   * Convert time components to total days (helper for moon calculations).
   * @param {object} components  Time components (can have 'day' or 'dayOfMonth').
   * @returns {number}  Total days since epoch.
   * @private
   */
  _componentsToDays(components) {
    if (!components) return 0;
    const year = Number(components.year) || 0;
    const month = Number(components.month) || 0;
    const dayOfMonth = components.dayOfMonth ?? 0;
    const normalized = { year, month, dayOfMonth, hour: Number(components.hour) || 0, minute: Number(components.minute) || 0, second: Number(components.second) || 0 };
    const worldTime = this.componentsToTime(normalized);
    const secondsPerDay = (this.days?.hoursPerDay || 24) * (this.days?.minutesPerHour || 60) * (this.days?.secondsPerMinute || 60);
    return Math.floor(worldTime / secondsPerDay);
  }

  /**
   * Fraction of the current day elapsed, from the time-of-day components.
   * @param {object} components  Time components with hour/minute/second.
   * @returns {number}  Fraction in [0, 1).
   * @private
   */
  _componentsToDayFraction(components) {
    if (!components) return 0;
    const minutesPerHour = this.days?.minutesPerHour || 60;
    const secondsPerMinute = this.days?.secondsPerMinute || 60;
    const secondsPerDay = (this.days?.hoursPerDay || 24) * minutesPerHour * secondsPerMinute;
    const secs = (Number(components.hour) || 0) * minutesPerHour * secondsPerMinute + (Number(components.minute) || 0) * secondsPerMinute + (Number(components.second) || 0);
    return (((secs % secondsPerDay) + secondsPerDay) % secondsPerDay) / secondsPerDay;
  }

  /**
   * Calculate the day-of-year bounds for a periodic season.
   * @param {number} seasonIndex - Index of the season in values array
   * @param {number} [totalDays] - Total days in the year (optional, calculated if not provided)
   * @returns {{dayStart: number, dayEnd: number}} 0-indexed day bounds
   */
  _calculatePeriodicSeasonBounds(seasonIndex, totalDays) {
    const seasons = this.seasonsArray;
    if (!seasons.length || seasonIndex < 0 || seasonIndex >= seasons.length) return { dayStart: 0, dayEnd: 0, cycleLength: 0 };
    totalDays ??= this.getDaysInYear(1);
    const offset = this.seasons?.offset ?? 0;
    const cycleLength = seasons.reduce((sum, s) => sum + (s.duration ?? Math.floor(totalDays / seasons.length)), 0) || totalDays;
    let dayStart = offset;
    for (let i = 0; i < seasonIndex; i++) dayStart += seasons[i].duration ?? Math.floor(totalDays / seasons.length);
    const duration = seasons[seasonIndex].duration ?? Math.floor(totalDays / seasons.length);
    let dayEnd = dayStart + duration - 1;
    if (seasonIndex === seasons.length - 1 && totalDays > cycleLength) dayEnd += totalDays - cycleLength;
    return { dayStart, dayEnd, cycleLength };
  }

  /**
   * Get the current season for a given time.
   * @param {number|object} [time]  Time to use, by default the current world time.
   * @returns {object|null} Current season.
   */
  /**
   * Split a stored 0-based reference-year day-of-year into month and day of month.
   * @param {number} value - 0-based reference-year day-of-year
   * @returns {number[]} Month index and 0-based day of month
   */
  #rawDoyToMonthDay(value) {
    const months = this.monthsArray;
    let remaining = Math.max(0, value);
    let month = 0;
    for (; month < months.length; month++) {
      const days = months[month]?.days ?? 30;
      if (remaining < days) break;
      remaining -= days;
    }
    if (month >= months.length) {
      month = months.length - 1;
      remaining = (months[month]?.days ?? 1) - 1;
    }
    return [month, remaining];
  }

  /**
   * Re-resolve a stored 0-based day-of-year for a specific year, leap-aware.
   * @param {number} value - 0-based reference-year day-of-year
   * @param {number} internalYear - Year minus yearZero
   * @returns {number} 0-based day-of-year valid for internalYear
   */
  #normalizeRawDoy(value, internalYear) {
    const [month, day] = this.#rawDoyToMonthDay(value);
    let doy = 0;
    for (let m = 0; m < month; m++) doy += this.getDaysInMonth(m, internalYear);
    return doy + Math.min(day, this.getDaysInMonth(month, internalYear) - 1);
  }

  /**
   * Get the season containing a given time.
   * @param {number|object} [time] - World time in seconds or time components
   * @returns {object|null} Season record or null
   */
  getCurrentSeason(time = game.time.worldTime) {
    const seasons = this.seasonsArray;
    if (!seasons.length) return null;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const months = this.monthsArray;
    if (this.seasons.type === 'periodic') {
      const totalDays = this.getDaysInYear(components.year);
      const { cycleLength } = this._calculatePeriodicSeasonBounds(0, totalDays);
      if (cycleLength <= 0) return null;
      const offset = this.seasons?.offset ?? 0;
      const elapsedDays = this._componentsToDays(components);
      const dayInCycle = (((elapsedDays - offset) % cycleLength) + cycleLength) % cycleLength;
      let cumulative = 0;
      for (let i = 0; i < seasons.length; i++) {
        const duration = seasons[i].duration ?? Math.floor(totalDays / seasons.length);
        cumulative += duration;
        if (dayInCycle < cumulative) return seasons[i];
      }
      return seasons[seasons.length - 1];
    }
    for (const season of seasons) {
      if (season.monthStart != null && season.monthEnd != null) {
        const currentMonth = components.month;
        const startDay = season.dayStart ?? 0;
        const lastReferenceDay = (months[season.monthEnd]?.days ?? 30) - 1;
        const endDay = season.dayEnd == null || season.dayEnd >= lastReferenceDay ? Infinity : season.dayEnd;
        if (season.monthStart === season.monthEnd) {
          if (currentMonth === season.monthStart && components.dayOfMonth >= startDay && components.dayOfMonth <= endDay) return season;
        } else if (season.monthStart < season.monthEnd) {
          if (currentMonth > season.monthStart && currentMonth < season.monthEnd) return season;
          if (currentMonth === season.monthStart && components.dayOfMonth >= startDay) return season;
          if (currentMonth === season.monthEnd && components.dayOfMonth <= endDay) return season;
        } else {
          if (currentMonth > season.monthStart || currentMonth < season.monthEnd) return season;
          if (currentMonth === season.monthStart && components.dayOfMonth >= startDay) return season;
          if (currentMonth === season.monthEnd && components.dayOfMonth <= endDay) return season;
        }
      } else if (season.dayStart != null && season.dayEnd != null) {
        const [sm, sd] = this.#rawDoyToMonthDay(season.dayStart);
        const [em, ed] = this.#rawDoyToMonthDay(season.dayEnd);
        const current = components.month * 1000 + components.dayOfMonth;
        const start = sm * 1000 + sd;
        const end = em * 1000 + (ed >= (months[em]?.days ?? 1) - 1 ? 999 : ed);
        const inRange = start <= end ? current >= start && current <= end : current >= start || current <= end;
        if (inRange) return season;
      }
    }
    return null;
  }

  /**
   * Get all seasons for this calendar.
   * @returns {Array<object>} All seasons
   */
  getAllSeasons() {
    return this.seasonsArray;
  }

  /**
   * Get the current named week for a given time.
   * @param {number|object} [time] Time to use. Defaults to current world time.
   * @returns {{weekName: string, weekAbbr: string, weekNumber: number, index: number}|null} Current named week, or null if none is defined for this date.
   */
  getCurrentWeek(time = game.time.worldTime) {
    const cycle = this.weekCycle;
    if (cycle) {
      const components = typeof time === 'number' ? this.timeToComponents(time) : time;
      const pos = this._computeCyclePosition(components);
      if (!pos) return null;
      const rowName = cycle[pos.cycleRow].name;
      if (!rowName) return null;
      const weekName = _loc(rowName);
      return { weekName, weekAbbr: weekName.slice(0, 3), weekNumber: pos.cycleRow + 1, index: pos.cycleRow };
    }
    const weekNames = this.namedWeeksArray;
    if (!weekNames.length) return null;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const daysPerWeek = this.daysInWeek;
    if (daysPerWeek <= 0) return null;
    const type = this.weeks?.type || 'year-based';
    const dayIndex = type === 'month-based' ? (components.dayOfMonth ?? 0) : this._calculateDayOfYear(components);
    let weekNumber = Math.floor(dayIndex / daysPerWeek) + 1;
    let entry = weekNames.find((w) => Number(w.weekNumber) === weekNumber);
    if (!entry && this.weeks?.repeat) {
      const maxWeekNumber = weekNames.reduce((max, w) => Math.max(max, Number(w.weekNumber) || 0), 0);
      if (maxWeekNumber > 0) {
        const cycled = ((weekNumber - 1) % maxWeekNumber) + 1;
        entry = weekNames.find((w) => Number(w.weekNumber) === cycled);
        if (entry) weekNumber = cycled;
      }
    }
    if (!entry) return null;
    const weekName = _loc(entry.name);
    const weekAbbr = entry.abbreviation ? _loc(entry.abbreviation) : weekName.slice(0, 3);
    return { weekName, weekAbbr, weekNumber, index: weekNumber - 1 };
  }

  /**
   * Get the current named day for a given time.
   * @param {number|object} [time] Time to use. Defaults to current world time.
   * @returns {{dayName: string, dayAbbr: string, dayNumber: number, index: number}|null} Current named day, or null if none is defined for this date.
   */
  getCurrentDayName(time = game.time.worldTime) {
    const dayNames = this.namedDaysArray;
    if (!dayNames.length) return null;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const mode = this.days?.nameMode || 'year-based';
    const dayIndex = mode === 'month-based' ? (components.dayOfMonth ?? 0) : this._calculateDayOfYear(components);
    let dayNumber = dayIndex + 1;
    let entry = dayNames.find((d) => Number(d.dayNumber) === dayNumber);
    if (!entry && this.days?.nameRepeat) {
      const maxDayNumber = dayNames.reduce((max, d) => Math.max(max, Number(d.dayNumber) || 0), 0);
      if (maxDayNumber > 0) {
        const cycled = ((dayNumber - 1) % maxDayNumber) + 1;
        entry = dayNames.find((d) => Number(d.dayNumber) === cycled);
        if (entry) dayNumber = cycled;
      }
    }
    if (!entry) return null;
    const dayName = _loc(entry.name);
    const dayAbbr = entry.abbreviation ? _loc(entry.abbreviation) : dayName.slice(0, 3);
    return { dayName, dayAbbr, dayNumber, index: dayNumber - 1 };
  }

  /**
   * Get weekday data for a specific month, falling back to calendar-level weekdays.
   * @param {number} monthIndex - 0-indexed month
   * @returns {Array<object>} Weekdays in month
   */
  getWeekdaysForMonth(monthIndex) {
    const month = this.monthsArray[monthIndex];
    const monthWeekdays = month?.weekdays ? Object.values(month.weekdays) : [];
    if (monthWeekdays.length) return monthWeekdays;
    return this.weekdaysArray;
  }

  /**
   * Get weekday info for a specific date.
   * @param {number|object} [time] - Time to check, defaults to current world time
   * @returns {object|null} Weekday for date
   */
  getWeekdayForDate(time = game.time.worldTime) {
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    if (!this.isCountingDay(components)) return null;
    const weekdays = this.getWeekdaysForMonth(components.month);
    const weekdayIndex = this._computeDayOfWeek(components);
    const weekday = weekdays[weekdayIndex];
    if (!weekday) return null;
    return { ...weekday, index: weekdayIndex };
  }

  /**
   * Get the normalized week cycle rows, or null when no cycle is active.
   * @returns {Array<{name: string, days: number[]}>|null} Rows of checked weekday indices
   */
  get weekCycle() {
    const cycleSource = this.weeks?.cycle;
    const daySource = this._source.days?.values;
    if (!this.__weekCycle || this.__weekCycle.cycleSource !== cycleSource || this.__weekCycle.daySource !== daySource) this.__weekCycle = { cycleSource, daySource, rows: this._normalizeWeekCycle() };
    return this.__weekCycle.rows;
  }

  /**
   * Build the normalized week cycle rows from source data.
   * @returns {Array<{name: string, days: number[]}>|null} Rows of checked weekday indices, or null when no cycle is active
   */
  _normalizeWeekCycle() {
    const rows = this.weeks?.cycle ? Object.values(this.weeks.cycle) : [];
    if (!rows.length) return null;
    const weekdayKeys = Object.keys(this._source.days?.values ?? {});
    if (!weekdayKeys.length) return null;
    const norm = rows.map((r) => ({ name: r.name || '', days: weekdayKeys.flatMap((k, i) => (r.days?.[k] !== false ? [i] : [])) })).filter((r) => r.days.length);
    if (!norm.length) return null;
    if (norm.length === 1 && norm[0].days.length === weekdayKeys.length) return null;
    return norm;
  }

  /**
   * Resolve a counting-day offset into a week-cycle position.
   * @param {number} countingDays - Counting days since epoch (non-weekday days excluded)
   * @returns {{weekdayIndex: number, cycleRow: number, posInRow: number, rowLength: number, cycleLength: number}|null} Position, or null when no cycle is active
   */
  resolveCyclePosition(countingDays) {
    const cycle = this.weekCycle;
    if (!cycle) return null;
    return this._cyclePositionAtSlot(cycle, countingDays + this.effectiveFirstWeekday);
  }

  /**
   * Resolve an unbounded flat cycle slot (rows concatenated in order) into a week-cycle position.
   * @param {Array<{name: string, days: number[]}>} cycle - Normalized cycle rows
   * @param {number} slot - Flat slot, wrapped modulo the cycle length
   * @returns {{weekdayIndex: number, cycleRow: number, posInRow: number, rowLength: number, cycleLength: number}|null} Position
   */
  _cyclePositionAtSlot(cycle, slot) {
    let cycleLength = 0;
    for (const r of cycle) cycleLength += r.days.length;
    let pos = ((slot % cycleLength) + cycleLength) % cycleLength;
    for (let row = 0; row < cycle.length; row++) {
      const rowLength = cycle[row].days.length;
      if (pos < rowLength) return { weekdayIndex: cycle[row].days[pos], cycleRow: row, posInRow: pos, rowLength, cycleLength };
      pos -= rowLength;
    }
    return null;
  }

  /**
   * Compute counting days for decomposed time components.
   * @param {object} components - Components from timeToComponents ({year, month, dayOfMonth})
   * @param {boolean} [sinceYearStart] - Count from the start of the year instead of the epoch
   * @returns {number} Counting days (non-weekday festivals and intercalary days excluded)
   */
  _countingDaysFor(components, sinceYearStart = false) {
    const lookup = this._getLeapYearLookup();
    const revision = NoteManager.revision;
    if (this.__countingDays?.lookup !== lookup || this.__countingDays.revision !== revision || this.__countingDays.values.size > 20000) this.__countingDays = { lookup, revision, values: new Map() };
    const cache = this.__countingDays.values;
    const cacheKey = `${components.year}|${components.month}|${components.dayOfMonth ?? 0}|${sinceYearStart}`;
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return cached;
    let dayOfYear = components.dayOfMonth ?? 0;
    for (let m = 0; m < components.month; m++) dayOfYear += this.getDaysInMonth(m, components.year);
    const ctx = { year: components.year, month: components.month, dayOfMonth: components.dayOfMonth ?? 0 };
    const withinYear = dayOfYear - ((this.countNonWeekdayFestivalsBefore?.(ctx) ?? 0) + (this.countIntercalaryDaysBefore?.(ctx) ?? 0));
    let result = withinYear;
    if (!sinceYearStart)
      result += this.totalDaysBeforeYear(components.year) - ((this.countNonWeekdayFestivalsBeforeYear?.(components.year) ?? 0) + (this.countIntercalaryDaysBeforeYear?.(components.year) ?? 0));
    cache.set(cacheKey, result);
    return result;
  }

  /**
   * Compute the week-cycle position for decomposed time components.
   * @param {object} components - Components from timeToComponents ({year, month, dayOfMonth})
   * @returns {{weekdayIndex: number, cycleRow: number, posInRow: number, rowLength: number, cycleLength: number}|null} Position, or null when no cycle is active
   */
  _computeCyclePosition(components) {
    const cycle = this.weekCycle;
    if (!cycle) return null;
    const countingDays = this._countingDaysFor(components);
    const segment = this._cycleSegmentFor(components, cycle);
    if (!segment) return this._cyclePositionAtSlot(cycle, countingDays + this.effectiveFirstWeekday);
    return this._cyclePositionAtSlot(cycle, segment.slot + countingDays - segment.origin);
  }

  /**
   * Find the fixed-start month whose cycle restart governs a date.
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @param {Array<{name: string, days: number[]}>} cycle - Normalized cycle rows
   * @returns {{year: number, month: number, origin: number, slot: number}|null} Segment start, or null when no month has a fixed start
   */
  _cycleSegmentFor(components, cycle) {
    const anchor = this._fixedStartAnchor(components);
    return anchor && this._cycleSegmentAt(anchor.year, anchor.month, cycle);
  }

  /**
   * Build the cycle restart for a fixed-start month.
   * @param {number} year - Internal year
   * @param {number} month - Month index with a startingWeekday
   * @param {Array<{name: string, days: number[]}>} cycle - Normalized cycle rows
   * @returns {{year: number, month: number, origin: number, slot: number}} Counting-day origin of the month's day 0 and its anchor slot
   */
  _cycleSegmentAt(year, month, cycle) {
    const target = this._restartWeekday(month);
    const flat = cycle.flatMap((r) => r.days);
    let slot = flat.indexOf(target);
    if (slot === -1)
      slot = Math.max(
        0,
        flat.findIndex((wd) => wd > target)
      );
    return { year, month, origin: this._countingDaysFor({ year, month, dayOfMonth: 0 }), slot };
  }

  /**
   * Absolute row index of an unbounded flat cycle slot.
   * @param {Array<{name: string, days: number[]}>} cycle - Normalized cycle rows
   * @param {number} slot - Flat slot
   * @returns {number} Row index counting whole cycles
   */
  _cycleRowAtSlot(cycle, slot) {
    const pos = this._cyclePositionAtSlot(cycle, slot);
    return Math.floor(slot / pos.cycleLength) * cycle.length + pos.cycleRow;
  }

  /**
   * Week-index change from one fixed-start segment to the next.
   * @param {Array<{name: string, days: number[]}>} cycle - Normalized cycle rows
   * @param {{origin: number, slot: number}} prev - Earlier segment
   * @param {{origin: number, slot: number}} next - Later segment
   * @returns {number} Rows between the two segment starts
   */
  _cycleSegmentDelta(cycle, prev, next) {
    if (next.origin === prev.origin) return 0;
    const naturalSlot = prev.slot + next.origin - prev.origin;
    const prevRow = this._cycleRowAtSlot(cycle, prev.slot);
    const cycleLength = this._cyclePositionAtSlot(cycle, 0).cycleLength;
    if ((((naturalSlot - next.slot) % cycleLength) + cycleLength) % cycleLength === 0) return this._cycleRowAtSlot(cycle, naturalSlot) - prevRow;
    return this._cycleRowAtSlot(cycle, naturalSlot - 1) - prevRow + 1;
  }

  /**
   * Week index of the first fixed-start segment in a year, memoized per year.
   * @param {number} year - Internal year
   * @param {Array<{name: string, days: number[]}>} cycle - Normalized cycle rows
   * @param {number[]} fixedMonths - Month indices with a startingWeekday, ascending
   * @returns {number} Week index at the year's first segment start
   */
  _cycleYearBase(year, cycle, fixedMonths) {
    const key = this._weekdayCacheKey();
    if (this.__cycleBase?.key !== key) this.__cycleBase = { key, years: new Map(), deltas: new Map() };
    const cache = this.__cycleBase.years;
    if (cache.has(year)) return cache.get(year);
    const deltas = this.__cycleBase.deltas;
    const yearDelta = (y) => {
      const shape = this._leapShape(y);
      if (deltas.has(shape)) return deltas.get(shape);
      let delta = 0;
      let prev = this._cycleSegmentAt(y, fixedMonths[0], cycle);
      for (let i = 1; i <= fixedMonths.length; i++) {
        const next = i < fixedMonths.length ? this._cycleSegmentAt(y, fixedMonths[i], cycle) : this._cycleSegmentAt(y + 1, fixedMonths[0], cycle);
        delta += this._cycleSegmentDelta(cycle, prev, next);
        prev = next;
      }
      deltas.set(shape, delta);
      return delta;
    };
    const step = year > 0 ? 1 : -1;
    let y = year;
    while (y !== 0 && !cache.has(y)) y -= step;
    if (!cache.has(y)) cache.set(y, this._cycleRowAtSlot(cycle, this._cycleSegmentAt(0, fixedMonths[0], cycle).origin + this.effectiveFirstWeekday));
    let base = cache.get(y);
    while (y !== year) {
      base += step > 0 ? yearDelta(y) : -yearDelta(y - 1);
      y += step;
      cache.set(y, base);
    }
    return base;
  }

  /**
   * Absolute cycle-row index since epoch, monotonically increasing by 1 at each row boundary.
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @returns {number|null} 0-based week index, or null when no cycle is active
   */
  weekIndexSinceEpoch(components) {
    const cycle = this.weekCycle;
    if (!cycle) return null;
    const countingDays = this._countingDaysFor(components);
    const segment = this._cycleSegmentFor(components, cycle);
    if (!segment) return this._cycleRowAtSlot(cycle, countingDays + this.effectiveFirstWeekday);
    const fixedMonths = this._restartMonths();
    let base = this._cycleYearBase(segment.year, cycle, fixedMonths);
    let prev = this._cycleSegmentAt(segment.year, fixedMonths[0], cycle);
    for (const m of fixedMonths) {
      if (m > segment.month) break;
      if (m === fixedMonths[0]) continue;
      const next = this._cycleSegmentAt(segment.year, m, cycle);
      base += this._cycleSegmentDelta(cycle, prev, next);
      prev = next;
    }
    return base + this._cycleRowAtSlot(cycle, segment.slot + countingDays - segment.origin) - this._cycleRowAtSlot(cycle, segment.slot);
  }

  /**
   * Cycle-row number within the month (1-based).
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @returns {number|null} Week number, or null when no cycle is active
   */
  weekNumberInMonth(components) {
    const w = this.weekIndexSinceEpoch(components);
    if (w == null) return null;
    return w - this.weekIndexSinceEpoch({ year: components.year, month: components.month, dayOfMonth: 0 }) + 1;
  }

  /**
   * Cycle-row number counted back from the month end (1-based).
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @returns {number|null} Inverse week number, or null when no cycle is active
   */
  inverseWeekNumberInMonth(components) {
    const w = this.weekIndexSinceEpoch(components);
    if (w == null) return null;
    const lastDay = (this.isMonthless ? this.getDaysInYear(components.year) : this.getDaysInMonth(components.month, components.year)) - 1;
    return this.weekIndexSinceEpoch({ year: components.year, month: components.month, dayOfMonth: lastDay }) - w + 1;
  }

  /**
   * Cycle-row number within the year (1-based).
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @returns {number|null} Week number, or null when no cycle is active
   */
  weekNumberInYear(components) {
    const w = this.weekIndexSinceEpoch(components);
    if (w == null) return null;
    return w - this.weekIndexSinceEpoch({ year: components.year, month: 0, dayOfMonth: 0 }) + 1;
  }

  /**
   * Day delta to step a whole number of weeks, landing on the same weekday one cycle-row away.
   * When the current weekday is absent from the target row, lands on the next valid weekday in that row.
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @param {number} weeks - Signed number of weeks to step
   * @returns {number} Day delta to apply to dayOfMonth
   */
  weekStepDays(components, weeks) {
    const daysInWeek = this.daysInWeek;
    const cycle = this.weekCycle;
    if (!cycle || !weeks) return weeks * daysInWeek;
    const pos = this._computeCyclePosition(components);
    if (!pos) return weeks * daysInWeek;
    const mustWalk = this._restartMonths().length > 0 || this.monthsArray.some((m) => m?.type === 'intercalary') || this._getNonCountingFestivalEntries().length > 0;
    if (mustWalk && !this.isMonthless) return this._walkWeekStepDays(components, weeks, pos.weekdayIndex);
    const n = cycle.length;
    const dir = Math.sign(weeks);
    let delta = 0;
    let row = pos.cycleRow;
    let posInRow = pos.posInRow;
    let weekday = pos.weekdayIndex;
    for (let i = 0; i < Math.abs(weeks); i++) {
      const rowLength = cycle[row].days.length;
      if (dir > 0) {
        const targetRow = (row + 1) % n;
        const days = cycle[targetRow].days;
        let offset = days.findIndex((wd) => wd >= weekday);
        if (offset === -1) offset = days.length - 1;
        delta += rowLength - posInRow + offset;
        row = targetRow;
        posInRow = offset;
        weekday = days[offset];
      } else {
        const targetRow = (row - 1 + n) % n;
        const days = cycle[targetRow].days;
        let offset = -1;
        for (let k = days.length - 1; k >= 0; k--)
          if (days[k] <= weekday) {
            offset = k;
            break;
          }
        if (offset === -1) offset = 0;
        delta -= posInRow + days.length - offset;
        row = targetRow;
        posInRow = offset;
        weekday = days[offset];
      }
    }
    return delta;
  }

  /**
   * Walk day by day to the cycle row `weeks` rows away, honouring fixed-start restarts.
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @param {number} weeks - Signed, non-zero number of weeks to step
   * @param {number} weekday - Starting weekday index
   * @returns {number} Day delta to apply to dayOfMonth
   */
  _walkWeekStepDays(components, weeks, weekday) {
    const dir = Math.sign(weeks);
    const lastMonth = this.monthsArray.length - 1;
    const targetRow = this.weekIndexSinceEpoch(components) + weeks;
    let { year, month, dayOfMonth } = components;
    let delta = 0;
    let lastInRow = null;
    for (;;) {
      dayOfMonth += dir;
      delta += dir;
      while (dayOfMonth >= this.getDaysInMonth(month, year)) {
        dayOfMonth = 0;
        month = month === lastMonth ? 0 : month + 1;
        if (month === 0) year++;
      }
      while (dayOfMonth < 0) {
        month = month === 0 ? lastMonth : month - 1;
        if (month === lastMonth) year--;
        dayOfMonth = this.getDaysInMonth(month, year) - 1;
      }
      const date = { year, month, dayOfMonth };
      if (!this.isCountingDay(date)) continue;
      const row = this.weekIndexSinceEpoch(date);
      if (dir > 0 ? row > targetRow : row < targetRow) return lastInRow;
      if (row !== targetRow) continue;
      const wd = this._computeCyclePosition(date).weekdayIndex;
      if (dir > 0 ? wd >= weekday : wd <= weekday) return delta;
      lastInRow = delta;
    }
  }

  /**
   * Whether a date takes a weekday slot.
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @returns {boolean} False for intercalary months and non-weekday festivals
   */
  isCountingDay(components) {
    if (this.monthsArray[components.month]?.type === 'intercalary') return false;
    if (!this._getNonCountingFestivalEntries().length) return true;
    const nextDay = { ...components, dayOfMonth: (components.dayOfMonth ?? 0) + 1 };
    return this.countNonWeekdayFestivalsBefore(nextDay) === this.countNonWeekdayFestivalsBefore(components);
  }

  /** @returns {string} Key that changes whenever cached weekday math must be rebuilt */
  _weekdayCacheKey() {
    return `${NoteManager.revision}|${this._getLeapYearLookup().key}|${this.effectiveFirstWeekday}`;
  }

  /**
   * Key shared by every year whose weekday layout is identical.
   * @param {number} year - Internal year
   * @returns {string} Leap status of the year and the one after it
   */
  _leapShape(year) {
    return `${this.isLeapYear(year)}|${this.isLeapYear(year + 1)}`;
  }

  /**
   * Find the fixed-start month that anchors the weekday of a date.
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @returns {{year: number, month: number}|null} Anchoring month, or null when weekdays run from the epoch
   */
  _fixedStartAnchor(components) {
    const restarts = this._restartMonths();
    if (!restarts.length) return null;
    const month = restarts.findLast((m) => m <= components.month);
    return month != null ? { year: components.year, month } : { year: components.year - 1, month: restarts.at(-1) };
  }

  /**
   * Weekday that restarts the weekday sequence at the start of a month.
   * @param {number} month - Month index
   * @returns {number|null} Weekday index, or null when the month continues from the previous one
   */
  _restartWeekday(month) {
    const fixed = this.monthsArray[month]?.startingWeekday;
    if (fixed != null) return fixed;
    return month === 0 && this.years?.resetWeekdays === true ? this.effectiveFirstWeekday : null;
  }

  /** @returns {number[]} Month indices where the weekday sequence restarts, ascending */
  _restartMonths() {
    const months = this.monthsArray;
    if (this.__restartMonths?.months !== months) {
      const count = Math.max(months.length, 1);
      this.__restartMonths = { months, values: Array.from({ length: count }, (_, month) => month).filter((month) => this._restartWeekday(month) != null) };
    }
    return this.__restartMonths.values;
  }

  /**
   * Running count of a date's weekday, comparable between dates to measure every Nth occurrence.
   * @param {object} components - Internal-year components ({year, month, dayOfMonth})
   * @returns {number} Count of days sharing this date's weekday up to this date from a fixed origin, or 0 on a day without a weekday
   */
  weekdayOccurrenceIndex(components) {
    if (!this.isCountingDay(components)) return 0;
    const key = this._weekdayCacheKey();
    if (this.__weekdayOccurrences?.key !== key) {
      const cycle = this.weekCycle;
      const starts = this._restartMonths().map((month) => ({ month, slot: cycle ? this._cycleSegmentAt(0, month, cycle).slot : this._restartWeekday(month) }));
      const flat = cycle ? cycle.flatMap((row) => row.days) : Array.from({ length: this.daysInWeek }, (_, index) => index);
      this.__weekdayOccurrences = { key, starts, flat, shapes: new Map(), years: new Map() };
    }
    const { starts, flat, shapes, years } = this.__weekdayOccurrences;
    const weekdayAt = (slot) => flat[((slot % flat.length) + flat.length) % flat.length];
    const countThrough = (slot, weekday) => {
      const full = Math.floor((slot + 1) / flat.length);
      return full * flat.filter((wd) => wd === weekday).length + flat.slice(0, slot + 1 - full * flat.length).filter((wd) => wd === weekday).length;
    };
    const counting = this._countingDaysFor(components);
    if (!starts.length) return countThrough(counting + this.effectiveFirstWeekday, weekdayAt(counting + this.effectiveFirstWeekday));
    const originOf = (year, month) => this._countingDaysFor({ year, month, dayOfMonth: 0 });
    const shapeOf = (year) => {
      const shapeKey = this._leapShape(year);
      if (!shapes.has(shapeKey)) {
        const origins = [...starts.map((start) => originOf(year, start.month)), originOf(year + 1, starts[0].month)];
        const running = new Array(this.daysInWeek).fill(0);
        const prefix = starts.map((start, index) => {
          const before = [...running];
          const lastSlot = start.slot + origins[index + 1] - origins[index] - 1;
          for (let wd = 0; wd < running.length; wd++) running[wd] += countThrough(lastSlot, wd) - countThrough(start.slot - 1, wd);
          return before;
        });
        shapes.set(shapeKey, { prefix, totals: running });
      }
      return shapes.get(shapeKey);
    };
    let index = starts.findLastIndex((start) => start.month <= components.month);
    const year = index === -1 ? components.year - 1 : components.year;
    if (index === -1) index = starts.length - 1;
    if (!years.size) years.set(year, new Array(this.daysInWeek).fill(0));
    if (!years.has(year)) {
      const step = year > years.keys().next().value ? 1 : -1;
      let known = year;
      while (!years.has(known)) known -= step;
      while (known !== year) {
        const before = years.get(known);
        known += step;
        const totals = shapeOf(step > 0 ? known - 1 : known).totals;
        years.set(
          known,
          before.map((count, wd) => count + step * totals[wd])
        );
      }
    }
    const slot = starts[index].slot + counting - originOf(year, starts[index].month);
    const weekday = weekdayAt(slot);
    return years.get(year)[weekday] + shapeOf(year).prefix[index][weekday] + countThrough(slot, weekday) - countThrough(starts[index].slot - 1, weekday);
  }

  /**
   * Compute the day-of-week index for decomposed time components.
   * @param {object} components - Components from timeToComponents ({year, month, dayOfMonth})
   * @returns {number} 0-based weekday index
   */
  _computeDayOfWeek(components) {
    const daysInWeek = this.daysInWeek;
    const cyclePos = this._computeCyclePosition(components);
    if (cyclePos) return cyclePos.weekdayIndex;
    const anchor = this._fixedStartAnchor(components);
    if (anchor) {
      const offset = this._countingDaysFor(components) - this._countingDaysFor({ year: anchor.year, month: anchor.month, dayOfMonth: 0 });
      return (((this._restartWeekday(anchor.month) + offset) % daysInWeek) + daysInWeek) % daysInWeek;
    }
    return (((this._countingDaysFor(components) + this.effectiveFirstWeekday) % daysInWeek) + daysInWeek) % daysInWeek;
  }

  /**
   * Get the current values for all cycles.
   * @param {number|object} [time]  Time to use, by default the current world time.
   * @returns {{text: string, values: Array<{cycleName: string, entryName: string, index: number}>}} - Cycle values
   */
  getCycleValues(time = game.time.worldTime) {
    const cycles = this.cyclesArray;
    if (!cycles.length) return { text: '', values: [] };
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const displayYear = components.year + (this.years?.yearZero ?? 0);
    const epochValues = this._getCycleEpochValues(components, displayYear);
    const values = [];
    const textReplacements = {};
    for (let i = 0; i < cycles.length; i++) {
      const cycle = cycles[i];
      const stages = cycle.stages ? Object.values(cycle.stages) : [];
      if (!stages?.length) continue;
      const epochValue = epochValues[cycle.basedOn] ?? 0;
      const adjustedValue = epochValue + (cycle.offset || 0);
      let stageIndex = Math.floor(adjustedValue / cycle.length) % stages.length;
      if (stageIndex < 0) stageIndex += stages.length;
      const stage = stages[stageIndex];
      values.push({ cycleName: cycle.name, entryName: stage?.name ?? '', index: stageIndex });
      textReplacements[(i + 1).toString()] = _loc(stage?.name ?? '');
    }
    let text = this.cycleFormat || '';
    for (const [key, value] of Object.entries(textReplacements)) text = text.replace(new RegExp(`\\[${key}\\]`, 'g'), value);
    return { text, values };
  }

  /**
   * Calculate epoch values for different cycle basedOn types.
   * @param {object} components - Time components.
   * @param {number} displayYear - The display year (with yearZero applied).
   * @returns {object} - Epoch values keyed by basedOn type.
   * @private
   */
  _getCycleEpochValues(components, displayYear) {
    const months = this.monthsArray;
    let dayOfYear = components.dayOfMonth;
    for (let i = 0; i < components.month; i++) dayOfYear += months[i]?.days ?? 0;
    const totalDays = this._componentsToDays(components);
    let eraYear = displayYear;
    const eras = this.erasArray;
    if (eras.length) {
      const sortedEras = [...eras].sort((a, b) => b.startYear - a.startYear);
      for (const era of sortedEras) {
        if (displayYear >= era.startYear && (era.endYear == null || displayYear <= era.endYear)) {
          eraYear = displayYear - era.startYear + 1;
          break;
        }
      }
    }
    return { year: displayYear, eraYear, month: components.month, monthDay: components.dayOfMonth, day: totalDays, yearDay: dayOfYear };
  }

  /**
   * Get all cycles for this calendar.
   * @returns {Array<{name: string, length: number, offset: number, basedOn: string, entries: Array}>} - All cycles
   */
  getAllCycles() {
    return this.cyclesArray;
  }

  /**
   * Get the current cycle entry (named entry) for a specific cycle.
   * @param {number} [cycleIndex] - Index of the cycle definition to use
   * @param {number|object} [time] - Time to use, by default the current world time
   * @returns {{name: string, index: number, cycleNumber: number}|null} - Entry data or null
   */
  getCycleEntry(cycleIndex = 0, time = game.time.worldTime) {
    const cycle = this.cyclesArray[cycleIndex];
    const stages = cycle?.stages ? Object.values(cycle.stages) : [];
    if (!stages.length) return null;
    const components = typeof time === 'number' ? this.timeToComponents(time) : time;
    const displayYear = components.year + (this.years?.yearZero ?? 0);
    const epochValues = this._getCycleEpochValues(components, displayYear);
    const epochValue = epochValues[cycle.basedOn] ?? 0;
    const adjustedValue = epochValue + (cycle.offset || 0);
    let stageIndex = Math.floor(adjustedValue / cycle.length) % stages.length;
    if (stageIndex < 0) stageIndex += stages.length;
    const cycleNumber = Math.max(1, Math.floor(adjustedValue / cycle.length) + 1);
    const stage = stages[stageIndex];
    return { name: stage?.name ?? '', index: stageIndex, cycleNumber };
  }
}
