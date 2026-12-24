import { CalendarManager, CalendarRegistry, isBundledCalendar, preLocalizeCalendar } from '../../calendar/_module.mjs';
import { ASSETS, DEFAULT_MOON_PHASES, HOOKS, MODULE, MOON_VISIBILITY, SETTINGS, TEMPLATES } from '../../constants.mjs';
import CalendariaCalendar from '../../data/calendaria-calendar.mjs';
import { FestivalManager } from '../../festivals/_module.mjs';
import { createImporter } from '../../importers/_module.mjs';
import { isLuxonSyncRequired } from '../../integrations/luxon-sync.mjs';
import { NoteManager, repairMoonIndexReferences, summarizeConditionTree } from '../../notes/_module.mjs';
import { RangeSlider, serializeNotes, validateFormatString } from '../../utils/_module.mjs';
import { CLIMATE_ZONE_TEMPLATES, getBlankZoneConfig, getClimateTemplateOptions, getDefaultZoneConfig, getPresetAlias, setPresetAlias } from '../../weather/_module.mjs';
import { ClimateEditor, TokenReferenceDialog } from '../_module.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Calendar Editor Application for creating and editing custom calendars.
 * @extends ApplicationV2
 * @mixes HandlebarsApplicationMixin
 */
export class CalendarEditor extends HandlebarsApplicationMixin(ApplicationV2) {
  /** @override */
  static DEFAULT_OPTIONS = {
    id: 'calendaria-editor',
    classes: ['calendaria', 'calendar-editor', 'standard-form'],
    tag: 'form',
    window: { icon: 'fas fa-calendar-plus', resizable: false, controls: [{ action: 'toggleNavCollapse', icon: 'fa-solid fa-bars', label: 'CALENDARIA.SettingsPanel.NavCollapse.Tooltip' }] },
    position: { width: 1100, height: 900 },
    form: { handler: CalendarEditor.#onSubmit, submitOnChange: true, closeOnSubmit: false },
    actions: {
      addMonth: CalendarEditor.#onAddMonth,
      removeMonth: CalendarEditor.#onRemoveMonth,
      moveMonthUp: CalendarEditor.#onMoveMonthUp,
      moveMonthDown: CalendarEditor.#onMoveMonthDown,
      toggleCustomWeekdays: CalendarEditor.#onToggleCustomWeekdays,
      addWeekday: CalendarEditor.#onAddWeekday,
      removeWeekday: CalendarEditor.#onRemoveWeekday,
      moveWeekdayUp: CalendarEditor.#onMoveWeekdayUp,
      moveWeekdayDown: CalendarEditor.#onMoveWeekdayDown,
      addSeason: CalendarEditor.#onAddSeason,
      removeSeason: CalendarEditor.#onRemoveSeason,
      editSeasonIcon: CalendarEditor.#onEditSeasonIcon,
      editSeasonClimate: CalendarEditor.#onEditSeasonClimate,
      addEra: CalendarEditor.#onAddEra,
      removeEra: CalendarEditor.#onRemoveEra,
      addFestival: CalendarEditor.#onAddFestival,
      removeFestival: CalendarEditor.#onRemoveFestival,
      editFestivalNote: CalendarEditor.#onEditFestivalNote,
      resetFestivals: CalendarEditor.#onResetFestivals,
      addMoon: CalendarEditor.#onAddMoon,
      removeMoon: CalendarEditor.#onRemoveMoon,
      addMoonPhase: CalendarEditor.#onAddMoonPhase,
      removeMoonPhase: CalendarEditor.#onRemoveMoonPhase,
      pickMoonPhaseIcon: CalendarEditor.#onPickMoonPhaseIcon,
      addAnchorPhase: CalendarEditor.#onAddAnchorPhase,
      removeAnchorPhase: CalendarEditor.#onRemoveAnchorPhase,
      randomizeSeed: CalendarEditor.#onRandomizeSeed,
      addCycle: CalendarEditor.#onAddCycle,
      removeCycle: CalendarEditor.#onRemoveCycle,
      addCycleStage: CalendarEditor.#onAddCycleStage,
      removeCycleStage: CalendarEditor.#onRemoveCycleStage,
      addCanonicalHour: CalendarEditor.#onAddCanonicalHour,
      removeCanonicalHour: CalendarEditor.#onRemoveCanonicalHour,
      addNamedWeek: CalendarEditor.#onAddNamedWeek,
      removeNamedWeek: CalendarEditor.#onRemoveNamedWeek,
      addNamedDay: CalendarEditor.#onAddNamedDay,
      removeNamedDay: CalendarEditor.#onRemoveNamedDay,
      addCycleRow: CalendarEditor.#onAddCycleRow,
      removeCycleRow: CalendarEditor.#onRemoveCycleRow,
      addNamedYear: CalendarEditor.#onAddNamedYear,
      removeNamedYear: CalendarEditor.#onRemoveNamedYear,
      duplicateCalendar: CalendarEditor.#onDuplicateCalendar,
      saveCalendar: CalendarEditor.#onSaveCalendar,
      exportCalendar: CalendarEditor.#onExportCalendar,
      resetCalendar: CalendarEditor.#onResetCalendar,
      deleteCalendar: CalendarEditor.#onDeleteCalendar,
      addZone: CalendarEditor.#onAddZone,
      editZoneClimate: CalendarEditor.#onEditZoneClimate,
      duplicateZone: CalendarEditor.#onDuplicateZone,
      deleteZone: CalendarEditor.#onDeleteZone,
      createNew: CalendarEditor.#onCreateNew,
      showTokenReference: CalendarEditor.#onShowTokenReference,
      toggleNavCollapse: CalendarEditor.#onToggleNavCollapse
    }
  };

  /** @override */
  static PARTS = {
    tabs: { template: TEMPLATES.TAB_NAVIGATION },
    overview: { template: TEMPLATES.EDITOR.TAB_OVERVIEW, scrollable: [''] },
    display: { template: TEMPLATES.EDITOR.TAB_DISPLAY, scrollable: [''] },
    time: { template: TEMPLATES.EDITOR.TAB_TIME, scrollable: [''] },
    months: { template: TEMPLATES.EDITOR.TAB_MONTHS, scrollable: [''] },
    weeks: { template: TEMPLATES.EDITOR.TAB_WEEKS, scrollable: [''] },
    seasons: { template: TEMPLATES.EDITOR.TAB_SEASONS, scrollable: [''] },
    years: { template: TEMPLATES.EDITOR.TAB_YEARS, scrollable: [''] },
    eras: { template: TEMPLATES.EDITOR.TAB_ERAS, scrollable: [''] },
    festivals: { template: TEMPLATES.EDITOR.TAB_FESTIVALS, scrollable: [''] },
    moons: { template: TEMPLATES.EDITOR.TAB_MOONS, scrollable: [''] },
    cycles: { template: TEMPLATES.EDITOR.TAB_CYCLES, scrollable: [''] },
    weather: { template: TEMPLATES.EDITOR.TAB_WEATHER, scrollable: [''] },
    footer: { template: TEMPLATES.FORM_FOOTER }
  };

  /** Tab group definitions with colors */
  static TAB_GROUPS = [
    { id: 'structure', label: 'CALENDARIA.Editor.Group.Structure', tooltip: 'CALENDARIA.Editor.GroupTooltip.Structure', color: '#84cc16' },
    { id: 'features', label: 'ATLAS.Common.Features', tooltip: 'CALENDARIA.Editor.GroupTooltip.Features', color: '#f97316' }
  ];

  /** @override */
  static TABS = {
    primary: {
      tabs: [
        { id: 'overview', group: 'primary', icon: 'fas fa-info-circle', label: 'ATLAS.Common.Overview', color: '#ff144f' },
        { id: 'display', group: 'primary', icon: 'fas fa-eye', label: 'ATLAS.Common.Display', color: '#ff144f' },
        { id: 'months', group: 'primary', icon: 'fas fa-calendar', label: 'CALENDARIA.Common.Months', tabGroup: 'structure' },
        { id: 'weeks', group: 'primary', icon: 'fas fa-calendar-week', label: 'CALENDARIA.Common.Weeks', tabGroup: 'structure' },
        { id: 'years', group: 'primary', icon: 'fas fa-hashtag', label: 'CALENDARIA.Editor.Tab.Years', tabGroup: 'structure' },
        { id: 'time', group: 'primary', icon: 'fas fa-clock', label: 'ATLAS.Common.Time', tabGroup: 'structure' },
        { id: 'festivals', group: 'primary', icon: 'fas fa-star', label: 'CALENDARIA.Common.Festivals', tabGroup: 'features' },
        { id: 'eras', group: 'primary', icon: 'fas fa-hourglass-half', label: 'CALENDARIA.Common.Eras', tabGroup: 'features' },
        { id: 'cycles', group: 'primary', icon: 'fas fa-arrows-rotate', label: 'CALENDARIA.Common.Cycles', tabGroup: 'features' },
        { id: 'moons', group: 'primary', icon: 'fas fa-moon', label: 'CALENDARIA.Common.Moons', tabGroup: 'features' },
        { id: 'seasons', group: 'primary', icon: 'fas fa-sun', label: 'CALENDARIA.Common.Seasons', tabGroup: 'features' },
        { id: 'weather', group: 'primary', icon: 'fas fa-cloud-sun', label: 'CALENDARIA.Common.Weather', tabGroup: 'features' }
      ],
      initial: 'overview'
    }
  };

  /** @type {string|null} The calendar ID being edited (null if creating new) */
  #calendarId = null;

  /** @type {object} The working calendar data */
  #calendarData = null;

  /** @type {string[]|null} Moon keys as of the last load or save, for reference repair on save. */
  #savedMoonKeys = null;

  /** @type {string[]|null} Season keys as of the last load or save, for macro trigger repair on save. */
  #savedSeasonKeys = null;

  /** @type {boolean} Flag indicating if we're editing an existing calendar */
  #isEditing = false;

  /** @type {boolean} Whether to set this calendar as active after saving */
  #setActiveOnSave = false;

  /** @type {object[]|null} Pending notes to import after save (stored separately to avoid metadata clearing) */
  #pendingNotes = null;

  /** @type {string|null} Importer ID for pending notes */
  #pendingImporterId = null;

  /** @type {{year: number, month: number, day: number}|null} Pending current date to apply after import */
  #pendingCurrentDate = null;

  /** @type {object[]|null} Undated events to migrate to journal entries after import */
  #pendingUndatedEvents = null;

  /** @type {object|null} Pending preset aliases to restore after import */
  #pendingPresetAliases = null;

  /** @type {boolean} Whether the editor has unsaved changes */
  #isDirty = false;

  /** @type {boolean} Whether festival notes should be deleted on next save (after a reset) */
  #pendingFestivalWipe = false;

  /** @type {number|null} Hook ID for note update listener */
  #noteUpdateHookId = null;

  /** @type {string|null} Festival key to scroll to on first render */
  #focusFestivalKey = null;

  /** @type {boolean} Whether the nav is collapsed to icon-only mode */
  #navCollapsed = false;

  /**
   * Create a new CalendarEditor.
   * @param {object} [options] - Application options
   * @param {string} [options.calendarId] - ID of calendar to edit (null for new)
   * @param {object} [options.initialData] - Pre-loaded calendar data (e.g., from importer)
   * @param {string} [options.suggestedId] - Suggested ID for new calendar
   * @param {string} [options.focusFestivalKey] - Festival key to scroll to after render
   */
  constructor(options = {}) {
    super(options);
    if (options.initialTab) this.tabGroups.primary = options.initialTab;
    if (options.focusFestivalKey) this.#focusFestivalKey = options.focusFestivalKey;
    if (options.calendarId) {
      this.#calendarId = options.calendarId;
      this.#isEditing = true;
      this.#loadExistingCalendar(options.calendarId);
    } else if (options.initialData) {
      this.#loadInitialData(options.initialData, options.suggestedId);
    } else {
      const activeCalendar = CalendarManager.getActiveCalendar();
      if (activeCalendar?.metadata?.id) {
        this.#calendarId = activeCalendar.metadata.id;
        this.#isEditing = true;
        this.#loadExistingCalendar(this.#calendarId);
      } else {
        this.#initializeBlankCalendar();
      }
    }
  }

  /**
   * Create a blank calendar structure with minimum required data.
   * @returns {object} Blank calendar object
   * @private
   */
  static #createBlankCalendar() {
    return {
      name: '',
      years: { yearZero: 0, firstWeekday: 0, leapYear: null, resetWeekdays: false, allowNegativeYears: true, names: [] },
      months: {
        values: {
          [foundry.utils.randomID()]: { name: _loc('CALENDARIA.Common.MonthFallback', { num: 1 }), abbreviation: _loc('CALENDARIA.Editor.Default.MonthAbbr', { num: 1 }), ordinal: 1, days: 30 }
        }
      },
      days: {
        values: { [foundry.utils.randomID()]: { name: _loc('CALENDARIA.Editor.Default.DayName', { num: 1 }), abbreviation: _loc('CALENDARIA.Editor.Default.DayAbbr', { num: 1 }), ordinal: 1 } },
        daysPerYear: 365,
        hoursPerDay: 24,
        minutesPerHour: 60,
        secondsPerMinute: 60
      },
      secondsPerRound: 6,
      epochDayOffset: 0,
      seasons: { type: 'dated', offset: 0, values: {} },
      eras: {},
      festivals: {},
      moons: {},
      cycles: {},
      canonicalHours: {},
      weeks: { enabled: false, type: 'year-based', names: {} },
      amPmNotation: { am: 'AM', pm: 'PM', amAbbr: 'AM', pmAbbr: 'PM' },
      dateFormats: {
        short: 'D MMM',
        long: 'D MMMM, YYYY',
        full: 'MMMM D, YYYY',
        time: 'HH:mm',
        time12: 'h:mm a',
        weekHeader: '[W]',
        yearHeader: '[YYYY]',
        yearLabel: '[YYYY] [GGGG]',
        crossCalendar: 'D MMMM, YYYY (HH:mm)'
      },
      metadata: { id: '', description: '', author: game.user?.name ?? '', system: '', luxonSync: null },
      weather: { activeZone: null, zones: {} }
    };
  }

  /**
   * Initialize a blank calendar structure.
   * @private
   */
  #initializeBlankCalendar() {
    this.#calendarData = CalendarEditor.#createBlankCalendar();
    this.#isDirty = false;
  }

  /**
   * Load an existing calendar for editing.
   * @param {string} calendarId - Calendar ID to load
   * @private
   */
  #loadExistingCalendar(calendarId) {
    const calendar = CalendarManager.getCalendar(calendarId);
    if (calendar) {
      const calObj = calendar.toObject();
      this.#calendarData = foundry.utils.mergeObject(CalendarEditor.#createBlankCalendar(), calObj);
      if (calObj.months?.values) this.#calendarData.months.values = calObj.months.values;
      if (calObj.days?.values) this.#calendarData.days.values = calObj.days.values;
      if (calObj.seasons?.values) this.#calendarData.seasons.values = calObj.seasons.values;
      preLocalizeCalendar(this.#calendarData);
      this.#savedMoonKeys = Object.keys(this.#calendarData.moons ?? {});
      this.#savedSeasonKeys = Object.keys(this.#calendarData.seasons?.values ?? {});
    } else {
      this.#initializeBlankCalendar();
    }
    this.#isDirty = false;
    this.#pendingFestivalWipe = false;
  }

  /**
   * Load initial data from an external source (e.g., importer).
   * @param {object} data - Calendar data to load
   * @param {string} [suggestedId] - Suggested ID for the calendar
   * @private
   */
  #loadInitialData(data, suggestedId) {
    this.#calendarData = foundry.utils.mergeObject(CalendarEditor.#createBlankCalendar(), data);
    if (data.months?.values) this.#calendarData.months.values = data.months.values;
    if (data.days?.values) this.#calendarData.days.values = data.days.values;
    if (data.seasons?.values) this.#calendarData.seasons.values = data.seasons.values;
    if (suggestedId) this.#calendarData.metadata.suggestedId = suggestedId;
    if (this.#calendarData.metadata?.pendingNotes?.length > 0) this.#pendingNotes = this.#calendarData.metadata.pendingNotes;
    if (this.#calendarData.metadata?.undatedEvents?.length > 0) this.#pendingUndatedEvents = this.#calendarData.metadata.undatedEvents;
    if (this.#calendarData.metadata?.importerId) this.#pendingImporterId = this.#calendarData.metadata.importerId;
    delete this.#calendarData.metadata?.pendingNotes;
    delete this.#calendarData.metadata?.undatedEvents;
    delete this.#calendarData.metadata?.importerId;
    if (this.#calendarData._pendingCurrentDate) {
      this.#pendingCurrentDate = this.#calendarData._pendingCurrentDate;
      delete this.#calendarData._pendingCurrentDate;
    }
    if (this.#calendarData.presetAliases) {
      this.#pendingPresetAliases = this.#calendarData.presetAliases;
      delete this.#calendarData.presetAliases;
    }
    preLocalizeCalendar(this.#calendarData);
    this.#isDirty = true;
    ATLAS.log(3, `Loaded initial data for calendar: ${this.#calendarData.name}`);
  }

  /** @override */
  _configureRenderOptions(options) {
    super._configureRenderOptions(options);
    options.window = { ...options.window, title: this.title };
  }

  /** @override */
  get title() {
    const name = this.#calendarData?.name || _loc('CALENDARIA.Editor.NewCalendar');
    return _loc('CALENDARIA.Editor.TitleEdit', { name });
  }

  /** @override */
  async _preClose(options) {
    if (this.#isDirty) {
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        classes: ['calendaria'],
        window: { title: 'ATLAS.Common.UnsavedChanges' },
        content: `<p>${_loc('CALENDARIA.Editor.UnsavedChangesMessage')}</p>`,
        yes: { label: 'CALENDARIA.Editor.DiscardChanges', icon: 'fas fa-trash' },
        no: { label: 'ATLAS.Common.Cancel', icon: 'fas fa-times' },
        rejectClose: false
      });
      if (!confirmed) throw new Error('Close cancelled by user. This is not a bug.');
    }
    if (this.#noteUpdateHookId) {
      Hooks.off(HOOKS.NOTE_UPDATED, this.#noteUpdateHookId);
      this.#noteUpdateHookId = null;
    }
    return super._preClose(options);
  }

  /**
   * Prompt the user to confirm discarding unsaved changes.
   * @returns {Promise<boolean>} True if the user confirms or there are no changes
   * @private
   */
  async #confirmDiscard() {
    if (!this.#isDirty) return true;
    return foundry.applications.api.DialogV2.confirm({
      classes: ['calendaria'],
      window: { title: 'ATLAS.Common.UnsavedChanges' },
      content: `<p>${_loc('CALENDARIA.Editor.UnsavedChangesMessage')}</p>`,
      yes: { label: 'CALENDARIA.Editor.DiscardChanges', icon: 'fas fa-trash' },
      no: { label: 'ATLAS.Common.Cancel', icon: 'fas fa-times' },
      rejectClose: false
    });
  }

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const { tabGroups, ungroupedTabs } = this.#prepareTabGroups();
    context.tabGroups = tabGroups;
    context.ungroupedTabs = ungroupedTabs;
    context.showSearch = false;
    context.calendar = this.#calendarData;
    context.isEditing = this.#isEditing;
    context.calendarId = this.#calendarId;
    context.isCustom = this.#calendarId ? CalendarManager.isCustomCalendar(this.#calendarId) : true;
    context.luxonSyncAvailable = isLuxonSyncRequired();
    context.luxonSyncManagesWeekday = isLuxonSyncRequired() && Boolean(this.#calendarData.metadata?.luxonSync?.theme);
    context.templates = CalendarManager.getCalendarTemplates();
    context.calculatedDaysPerYear = this.#calculateDaysPerYear();
    context.calculatedLeapDaysPerYear = this.#calculateDaysPerYear(true);
    context.hasLeapDaysDifference = context.calculatedLeapDaysPerYear !== context.calculatedDaysPerYear;
    context.daysMatch = context.calculatedDaysPerYear === this.#calendarData.days.daysPerYear;
    if (context.hasLeapDaysDifference) context.daysPerYearDisplay = `${context.calculatedDaysPerYear} (${context.calculatedLeapDaysPerYear} ${_loc('CALENDARIA.Editor.OnLeapYears')})`;
    else context.daysPerYearDisplay = String(context.calculatedDaysPerYear);
    const monthsArr = Object.entries(this.#calendarData.months.values);
    const daysArr = Object.entries(this.#calendarData.days.values);
    context.monthOptions = monthsArr.map(([, month], idx) => ({ value: idx + 1, label: month.name }));
    context.monthOptionsZeroIndexed = monthsArr.map(([, month], idx) => ({ value: idx, label: month.name }));
    const cycleRowsArr = Object.entries(this.#calendarData.weeks?.cycle || {});
    context.weekCycleWeekdays = daysArr.map(([, wd]) => wd.abbreviation || wd.name);
    context.weekCycleRows = cycleRowsArr.map(([key, row], idx) => ({
      key,
      displayNum: idx + 1,
      name: row.name || '',
      cells: daysArr.map(([wdKey]) => ({ wdKey, checked: row.days?.[wdKey] !== false }))
    }));
    const liveCycleRows = context.weekCycleRows.filter((row) => row.cells.some((c) => c.checked));
    context.hasActiveCycle = liveCycleRows.length > 1 || (liveCycleRows.length === 1 && liveCycleRows[0].cells.some((c) => !c.checked));
    const startingWeekdayOptions = daysArr.map(([, day], idx) => ({ value: idx, label: day.name, inCycle: !context.hasActiveCycle || liveCycleRows.some((row) => row.cells[idx].checked) }));
    const monthCount = monthsArr.length;
    const monthTypeOptions = [
      { value: '', label: 'CALENDARIA.Common.Standard' },
      { value: 'intercalary', label: 'CALENDARIA.Editor.MonthType.Intercalary' }
    ];
    context.monthsWithNav = monthsArr.map(([key, month], idx) => ({
      ...month,
      key,
      index: idx,
      isFirst: idx === 0,
      isLast: idx === monthCount - 1,
      hasStartingWeekday: month.startingWeekday != null,
      hasCustomWeekdays: month.weekdays ? Object.keys(month.weekdays).length > 0 : false,
      customWeekdays: month.weekdays ? Object.entries(month.weekdays).map(([wKey, wd]) => ({ ...wd, key: wKey })) : [],
      startingWeekdayOptions: startingWeekdayOptions
        .filter((opt) => opt.inCycle || opt.value === month.startingWeekday)
        .map((opt) => ({ ...opt, label: Object.values(month.weekdays ?? {})[opt.value]?.name || opt.label, selected: opt.value === month.startingWeekday })),
      typeOptions: monthTypeOptions.map((opt) => ({ ...opt, selected: (opt.value || null) === (month.type || null) }))
    }));
    const festivalStubs = this.#calendarId ? FestivalManager.getFestivalNotes(this.#calendarId) : [];
    const festivalDefs = this.#calendarData.festivals;
    const festivalDefCount = Array.isArray(festivalDefs) ? festivalDefs.length : Object.keys(festivalDefs ?? {}).length;
    context.festivalPendingImport = !this.#calendarId && festivalDefCount > 0 ? festivalDefCount : 0;
    context.festivalsCanEditNotes = !!(this.#isEditing && this.#calendarId);
    context.festivalsIsBundled = !!(this.#calendarId && isBundledCalendar(this.#calendarId));
    context.festivalsWithNav = festivalStubs.map((stub) => {
      const fd = stub.flagData ?? {};
      const tree = fd.conditionTree;
      let conditionSummary = tree ? summarizeConditionTree(tree, this.#calendarData) : '';
      const duration = fd.duration ?? 1;
      if (conditionSummary && duration > 1) conditionSummary += ` (${duration} ${_loc('ATLAS.Common.Days')})`;
      const icon = fd.icon || '';
      const iconIsImage = typeof icon === 'string' && !icon.startsWith('fa') && (icon.includes('/') || icon.includes('.'));
      return {
        key: fd.linkedFestival?.festivalKey ?? stub.id,
        noteId: stub.id,
        name: stub.name,
        icon,
        iconIsImage,
        color: fd.color || '',
        countsForWeekday: fd.linkedFestival?.countsForWeekday ?? true,
        conditionSummary
      };
    });
    const syncedFirstWeekday = CalendariaCalendar.correctFirstWeekdayId === this.#calendarId ? CalendariaCalendar.correctFirstWeekday : null;
    const currentFirstWeekday = syncedFirstWeekday ?? this.#calendarData.years.firstWeekday ?? 0;
    context.weekdayOptions = daysArr.map(([, day], idx) => ({ value: idx, label: day.name, selected: idx === currentFirstWeekday }));
    const currentWeekStartId = this.#calendarData.years.weekStartWeekdayId ?? '';
    context.weekStartOptions = [
      { value: '', label: 'CALENDARIA.Editor.Field.WeekStartDefault', selected: !currentWeekStartId },
      ...daysArr.map(([key, day]) => ({ value: key, label: day.name, selected: key === currentWeekStartId }))
    ];
    const weekdayCount = daysArr.length;
    context.weekdaysWithNav = daysArr.map(([key, day], idx) => ({ ...day, key, index: idx, isFirst: idx === 0, isLast: idx === weekdayCount - 1 }));
    const leapYearConfig = this.#calendarData.leapYearConfig;
    const legacyLeapYear = this.#calendarData.years?.leapYear;
    let currentRule = 'none';
    if (leapYearConfig?.rule && leapYearConfig.rule !== 'none') currentRule = leapYearConfig.rule;
    else if (legacyLeapYear?.leapInterval > 0) currentRule = 'simple';
    context.leapRuleOptions = [
      { value: 'none', label: 'ATLAS.Common.None', selected: currentRule === 'none' },
      { value: 'simple', label: 'CALENDARIA.Editor.LeapRule.Simple', selected: currentRule === 'simple' },
      { value: 'gregorian', label: 'CALENDARIA.Common.Gregorian', selected: currentRule === 'gregorian' },
      { value: 'cycle', label: 'CALENDARIA.Editor.LeapRule.Cycle', selected: currentRule === 'cycle' },
      { value: 'custom', label: 'ATLAS.Common.Custom', selected: currentRule === 'custom' }
    ];
    context.showLeapSimple = currentRule === 'simple';
    context.showLeapGregorian = currentRule === 'gregorian';
    context.showLeapCustom = currentRule === 'custom';
    context.showLeapCycle = currentRule === 'cycle';
    context.leapInterval = leapYearConfig?.interval ?? legacyLeapYear?.leapInterval ?? 4;
    context.leapStart = leapYearConfig?.start ?? legacyLeapYear?.leapStart ?? 0;
    context.leapPattern = leapYearConfig?.pattern ?? '';
    context.leapCyclePeriod = currentRule === 'cycle' ? (leapYearConfig?.interval ?? 30) : 30;
    context.leapCycleOffsets = currentRule === 'cycle' ? (leapYearConfig?.pattern ?? '') : '';
    const yearNames = this.#calendarData.years.names || [];
    context.namedYears = yearNames.map((entry, idx) => ({ ...entry, index: idx }));
    const moonsArr = Object.entries(this.#calendarData.moons);
    context.moonsWithNav = moonsArr.map(([moonKey, moon], idx) => {
      const phasesArr = moon.phases ? Object.entries(moon.phases) : [];
      const anchorsArr = moon.anchorPhases ? Object.entries(moon.anchorPhases) : [];
      return {
        ...moon,
        key: moonKey,
        color: moon.color || '',
        brightnessDisplay: moon.moonBrightnessMax ?? 0.15,
        displayRefDay: (moon.referenceDate?.dayOfMonth ?? 0) + 1,
        index: idx,
        isRandomized: moon.phaseMode === 'randomized',
        isCustomEclipse: moon.eclipseMode === 'custom',
        isNoEclipse: !moon.eclipseMode || moon.eclipseMode === 'never',
        apparentSizeDisplay: moon.apparentSize ?? 1.0,
        isHidden: moon.visibility === MOON_VISIBILITY.HIDDEN,
        eclipseModeOptions: [
          { value: 'never', label: _loc('ATLAS.Common.None'), selected: (moon.eclipseMode ?? 'never') === 'never' },
          { value: 'rare', label: _loc('CALENDARIA.Editor.Eclipse.Rare'), selected: moon.eclipseMode === 'rare' },
          { value: 'occasional', label: _loc('CALENDARIA.Editor.Eclipse.Occasional'), selected: moon.eclipseMode === 'occasional' },
          { value: 'frequent', label: _loc('CALENDARIA.Editor.Eclipse.Frequent'), selected: moon.eclipseMode === 'frequent' },
          { value: 'custom', label: _loc('ATLAS.Common.Custom'), selected: moon.eclipseMode === 'custom' }
        ],
        phaseModeOptions: [
          { value: 'fixed', label: _loc('ATLAS.Common.Fixed'), selected: (moon.phaseMode ?? 'fixed') === 'fixed' },
          { value: 'randomized', label: _loc('CALENDARIA.Editor.Moon.PhaseMode.Randomized'), selected: moon.phaseMode === 'randomized' }
        ],
        anchorPhasesWithIndex: anchorsArr.map(([anchorKey, anchor]) => ({
          ...anchor,
          anchorKey,
          moonKey,
          displayDay: (anchor.dayOfMonth ?? 0) + 1,
          anchorMonthOptions: context.monthOptionsZeroIndexed.map((opt) => ({ ...opt, selected: opt.value === anchor.month })),
          anchorPhaseOptions: phasesArr.map(([, phase], pIdx) => ({ value: pIdx, label: _loc(phase.name), selected: pIdx === anchor.phaseIndex }))
        })),
        referencePhaseOptions: phasesArr.map(([, phase], pIdx) => ({ value: pIdx, label: _loc(phase.name), selected: pIdx === (moon.referencePhase ?? 0) })),
        refMonthOptions: context.monthOptionsZeroIndexed.map((opt) => ({ ...opt, selected: opt.value === moon.referenceDate?.month })),
        phasesWithIndex: phasesArr.map(([phaseKey, phase], pIdx) => {
          const rawStart = Math.round((phase.start ?? pIdx * 0.125) * 10000) / 100;
          const rawEnd = Math.round((phase.end ?? (pIdx + 1) * 0.125) * 10000) / 100;
          const widthPercent = Math.max(0, rawEnd - rawStart);
          return {
            ...phase,
            phaseKey,
            name: _loc(phase.name),
            index: pIdx,
            moonKey,
            moonColor: moon.color || '',
            isImagePath: phase.icon?.includes('/') ?? false,
            startPercent: rawStart.toFixed(2),
            endPercent: rawEnd.toFixed(2),
            widthPercent,
            widthFormatted: widthPercent.toFixed(2),
            weight: Math.max(1, phase.weight ?? 1)
          };
        })
      };
    });
    const seasonTypeOptions = [
      { value: 'dated', label: 'CALENDARIA.Editor.Season.Type.Dated' },
      { value: 'periodic', label: 'CALENDARIA.Editor.Season.Type.Periodic' }
    ];
    if (!this.#calendarData.seasons) this.#calendarData.seasons = { type: 'dated', offset: 0, values: {} };
    context.seasonType = this.#calendarData.seasons.type || 'dated';
    context.seasonOffset = this.#calendarData.seasons.offset ?? 0;
    context.seasonTypeOptions = seasonTypeOptions.map((opt) => ({ ...opt, selected: opt.value === context.seasonType }));
    context.isPeriodic = context.seasonType === 'periodic';
    const seasonalTypeOptions = [
      { value: '', label: 'ATLAS.Common.None' },
      { value: 'spring', label: 'CALENDARIA.Season.Spring' },
      { value: 'summer', label: 'CALENDARIA.Season.Summer' },
      { value: 'autumn', label: 'CALENDARIA.Common.Autumn' },
      { value: 'winter', label: 'CALENDARIA.Season.Winter' }
    ];
    const seasonsArr = Object.entries(this.#calendarData.seasons.values);
    context.seasonsWithNav = seasonsArr.map(([key, season], idx) => {
      let startMonth, startDay, endMonth, endDay;
      if (season.monthStart != null) {
        startMonth = season.monthStart;
        startDay = season.dayStart;
        endMonth = season.monthEnd;
        endDay = season.dayEnd;
      } else if (season.dayStart != null) {
        const startConverted = this.#dayOfYearToMonthDay(season.dayStart);
        const endConverted = this.#dayOfYearToMonthDay(season.dayEnd);
        startMonth = startConverted.month;
        startDay = startConverted.dayOfMonth;
        endMonth = endConverted.month;
        endDay = endConverted.dayOfMonth;
      } else {
        startMonth = 0;
        startDay = null;
        endMonth = 2;
        endDay = null;
      }
      return {
        ...season,
        key,
        index: idx,
        duration: season.duration ?? null,
        displayStartDay: startDay != null ? startDay + 1 : null,
        displayEndDay: endDay != null ? endDay + 1 : null,
        startMonthOptions: context.monthOptionsZeroIndexed.map((opt) => ({ ...opt, selected: opt.value === startMonth })),
        endMonthOptions: context.monthOptionsZeroIndexed.map((opt) => ({ ...opt, selected: opt.value === endMonth })),
        seasonalTypeOptions: seasonalTypeOptions.map((opt) => ({ ...opt, selected: opt.value === (season.seasonalType ?? '') }))
      };
    });
    context.lastSeasonIndex = seasonsArr.length - 1;
    const erasArr = Object.entries(this.#calendarData.eras);
    context.erasWithNav = erasArr.map(([key, era]) => ({ ...era, key }));
    const basedOnOptions = [
      { value: 'year', label: 'CALENDARIA.Editor.Cycle.BasedOn.Year' },
      { value: 'eraYear', label: 'CALENDARIA.Condition.Field.EraYear' },
      { value: 'month', label: 'ATLAS.Common.Month' },
      { value: 'monthDay', label: 'CALENDARIA.Editor.Cycle.BasedOn.MonthDay' },
      { value: 'day', label: 'CALENDARIA.Editor.Cycle.BasedOn.Day' },
      { value: 'yearDay', label: 'CALENDARIA.Condition.Field.DayOfYear' }
    ];
    const cyclesArr = Object.entries(this.#calendarData.cycles || {});
    context.cyclesWithNav = cyclesArr.map(([cycleKey, cycle], idx) => {
      const stagesArr = cycle.stages ? Object.entries(cycle.stages) : [];
      return {
        ...cycle,
        key: cycleKey,
        index: idx,
        basedOnOptions: basedOnOptions.map((opt) => ({ ...opt, selected: opt.value === (cycle.basedOn || 'month') })),
        stagesWithIndex: stagesArr.map(([stageKey, stage], sIdx) => ({ ...stage, stageKey, index: sIdx, displayNum: sIdx + 1, cycleKey }))
      };
    });
    context.cycleFormat = this.#calendarData.cycleFormat || '';
    context.basedOnOptions = basedOnOptions;
    const chArr = Object.entries(this.#calendarData.canonicalHours || {});
    context.canonicalHoursWithNav = chArr.map(([key, ch]) => ({ ...ch, key }));
    const currentWeeksType = this.#calendarData.weeks?.type || 'year-based';
    context.isYearBased = currentWeeksType === 'year-based';
    context.weeksTypeOptions = [
      { value: 'year-based', label: 'CALENDARIA.Editor.WeeksType.YearBased', selected: currentWeeksType === 'year-based' },
      { value: 'month-based', label: 'CALENDARIA.Editor.WeeksType.MonthBased', selected: currentWeeksType === 'month-based' }
    ];
    const daysPerWeek = daysArr.length || 7;
    context.maxWeeks = Math.ceil(context.calculatedDaysPerYear / daysPerWeek);
    const weekNamesArr = Object.entries(this.#calendarData.weeks?.names || {});
    for (let i = 0; i < weekNamesArr.length; i++) if (weekNamesArr[i][1].weekNumber == null) weekNamesArr[i][1].weekNumber = i + 1;
    const weekNumberCounts = weekNamesArr.reduce((acc, [, w]) => {
      acc[w.weekNumber] = (acc[w.weekNumber] || 0) + 1;
      return acc;
    }, {});
    context.namedWeeksWithNav = weekNamesArr.map(([key, week]) => ({ ...week, key, duplicateWeekNumber: weekNumberCounts[week.weekNumber] > 1 }));
    const currentDayNameMode = this.#calendarData.days?.nameMode || 'year-based';
    context.isDayNameYearBased = currentDayNameMode === 'year-based';
    context.dayNameModeOptions = [
      { value: 'year-based', label: 'CALENDARIA.Editor.WeeksType.YearBased', selected: currentDayNameMode === 'year-based' },
      { value: 'month-based', label: 'CALENDARIA.Editor.WeeksType.MonthBased', selected: currentDayNameMode === 'month-based' }
    ];
    context.maxNamedDays = context.isDayNameYearBased ? context.calculatedDaysPerYear : Math.max(...monthsArr.map(([, m]) => m.days || 1), 1);
    const dayNamesArr = Object.entries(this.#calendarData.days?.names || {});
    for (let i = 0; i < dayNamesArr.length; i++) if (dayNamesArr[i][1].dayNumber == null) dayNamesArr[i][1].dayNumber = i + 1;
    const dayNumberCounts = dayNamesArr.reduce((acc, [, d]) => {
      acc[d.dayNumber] = (acc[d.dayNumber] || 0) + 1;
      return acc;
    }, {});
    context.namedDaysWithNav = dayNamesArr.map(([key, day]) => ({ ...day, key, duplicateDayNumber: dayNumberCounts[day.dayNumber] > 1 }));
    const daylight = this.#calendarData.daylight || {};
    const winterSolstice = this.#dayOfYearToMonthDay(daylight.winterSolstice ?? 0);
    const summerSolstice = this.#dayOfYearToMonthDay(daylight.summerSolstice ?? Math.floor(context.calculatedDaysPerYear / 2));
    context.winterSolsticeMonth = winterSolstice.month;
    context.winterSolsticeDay = winterSolstice.dayOfMonth + 1;
    context.summerSolsticeMonth = summerSolstice.month;
    context.summerSolsticeDay = summerSolstice.dayOfMonth + 1;
    context.winterSolsticeMonthOptions = context.monthOptionsZeroIndexed.map((opt) => ({ ...opt, selected: opt.value === winterSolstice.month }));
    context.summerSolsticeMonthOptions = context.monthOptionsZeroIndexed.map((opt) => ({ ...opt, selected: opt.value === summerSolstice.month }));
    this.#prepareWeatherContext(context);
    context.buttons = [
      { type: 'button', action: 'deleteCalendar', icon: 'fas fa-trash', label: 'ATLAS.Common.Delete', cssClass: 'delete-button' },
      { type: 'button', action: 'resetCalendar', icon: 'fas fa-undo', label: 'ATLAS.Common.Reset' },
      { type: 'button', action: 'exportCalendar', icon: 'fas fa-file-export', label: 'ATLAS.Common.Export' },
      { type: 'button', action: 'saveCalendar', icon: 'fas fa-floppy-disk', label: 'SETTINGS.Save', cssClass: 'primary' }
    ];
    return context;
  }

  /**
   * Prepare grouped and ungrouped tabs for template rendering.
   * @returns {{tabGroups: Array<object>, ungroupedTabs: Array<object>}} Tab groups and ungrouped tabs
   */
  #prepareTabGroups() {
    const activeTab = this.tabGroups.primary || 'overview';
    const mapTab = (tab) => ({ ...tab, group: 'primary', active: tab.id === activeTab, cssClass: tab.id === activeTab ? 'active' : '' });
    const ungroupedTabs = CalendarEditor.TABS.primary.tabs.filter((tab) => !tab.tabGroup).map(mapTab);
    const tabGroups = CalendarEditor.TAB_GROUPS.map((group) => {
      const groupTabs = CalendarEditor.TABS.primary.tabs.filter((tab) => tab.tabGroup === group.id).map(mapTab);
      return { ...group, tabs: groupTabs };
    }).filter((group) => group.tabs.length > 0);
    return { tabGroups, ungroupedTabs };
  }

  /** @override */
  async _preparePartContext(partId, context, options) {
    context = await super._preparePartContext(partId, context, options);
    context.tab = context.tabs[partId];
    return context;
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    if (!this.#noteUpdateHookId) {
      this.#noteUpdateHookId = Hooks.on(HOOKS.NOTE_UPDATED, (stub) => {
        if (stub.flagData?.linkedFestival?.calendarId === this.#calendarId) this.render();
      });
    }
    if (this.#navCollapsed) this.element.classList.add('nav-collapsed');
    this.#setupLeapRuleListener();
    this.#setupWeekNumberDuplicateListener();
    const daylightToggle = this.element.querySelector('input[name="daylight.enabled"]');
    if (daylightToggle) {
      const configRows = this.element.querySelectorAll('.daylight-config');
      daylightToggle.addEventListener('change', () => {
        configRows.forEach((row) => (row.hidden = !daylightToggle.checked));
      });
    }
    for (const colorInput of this.element.querySelectorAll('color-picker[name^="moons."][name$=".color"]')) {
      colorInput.addEventListener('change', (event) => {
        const preview = event.target.closest('.color-input-wrapper')?.querySelector('.moon-color-preview');
        if (!preview) return;
        const color = event.target.value;
        const isDefault = color.toLowerCase() === '#b8b8b8';
        preview.style.setProperty('--moon-color', color);
        preview.classList.toggle('tinted', !isDefault);
        const moonItem = event.target.closest('.moon-item');
        for (const el of moonItem?.querySelectorAll('.slider-segment, .phase-icon-btn') ?? []) {
          el.style.setProperty('--moon-color', color);
          el.classList.toggle('tinted', !isDefault);
        }
      });
    }
    for (const rangeInput of this.element.querySelectorAll('.range-field input[type="range"]')) {
      rangeInput.addEventListener('input', (e) => {
        const display = e.target.closest('.form-fields')?.querySelector('.range-value');
        if (display) display.textContent = e.target.value;
      });
    }
    const deleteBtn = this.element.querySelector('button[data-action="deleteCalendar"]');
    if (deleteBtn && (!this.#calendarId || !this.#isEditing)) {
      deleteBtn.disabled = true;
      deleteBtn.dataset.tooltip = _loc('CALENDARIA.Info.SaveBeforeDelete');
    }
    const calendarSelect = this.element.querySelector('select[name="calendarSelect"]');
    if (calendarSelect) {
      calendarSelect.value = this.#calendarId || '';
      calendarSelect.addEventListener('change', async (event) => {
        const id = event.target.value;
        if (id && id !== this.#calendarId) {
          if (!(await this.#confirmDiscard())) {
            calendarSelect.value = this.#calendarId || '';
            return;
          }
          this.#calendarId = id;
          this.#isEditing = true;
          this.#loadExistingCalendar(id);
          this.render();
        }
      });
    }
    this.#setupWeatherTotalListener();
    this.#setupPhaseSliderListeners();
    this.#setupFormatPreviewListeners();
    if (this.#focusFestivalKey) {
      const el = this.element.querySelector(`.festival-item[data-key="${this.#focusFestivalKey}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('highlight-flash');
      }
      this.#focusFestivalKey = null;
    }
  }

  /** Toggle nav between full labels and icon-only mode. */
  static #onToggleNavCollapse() {
    this.#navCollapsed = !this.#navCollapsed;
    this.element.classList.toggle('nav-collapsed', this.#navCollapsed);
  }

  /**
   * Setup leap rule select to toggle visibility of leap year config fields.
   * @private
   */
  #setupLeapRuleListener() {
    const leapRuleSelect = this.element.querySelector('[name="leapYearConfig.rule"]');
    if (!leapRuleSelect || leapRuleSelect.dataset.listenerAttached) return;
    leapRuleSelect.dataset.listenerAttached = 'true';
    leapRuleSelect.addEventListener('change', (event) => {
      for (const el of this.element.querySelectorAll('[data-leap-rule]')) el.style.display = el.dataset.leapRule === event.target.value ? '' : 'none';
    });
  }

  /** Live duplicate detection on week number inputs. */
  #setupWeekNumberDuplicateListener() {
    const list = this.element.querySelector('.named-weeks-list');
    if (!list || list.dataset.duplicateListenerAttached) return;
    list.dataset.duplicateListenerAttached = 'true';
    const tooltip = _loc('CALENDARIA.Editor.Tooltip.DuplicateWeekNumber');
    list.addEventListener('change', (event) => {
      if (!event.target.matches('.col-week-number')) return;
      const inputs = list.querySelectorAll('input.col-week-number');
      const counts = {};
      for (const input of inputs) counts[input.value] = (counts[input.value] || 0) + 1;
      for (const input of inputs) {
        const isDuplicate = counts[input.value] > 1;
        input.classList.toggle('duplicate', isDuplicate);
        if (isDuplicate) {
          input.dataset.tooltip = '';
          input.setAttribute('aria-label', tooltip);
        } else {
          delete input.dataset.tooltip;
          input.removeAttribute('aria-label');
        }
      }
    });
  }

  /**
   * Set up live preview listeners for format inputs on the Display tab.
   * @private
   */
  #setupFormatPreviewListeners() {
    const formatInputs = this.element.querySelectorAll('.format-input');
    if (!formatInputs.length) return;
    const cal = this.#calendarData;
    const yearZero = cal?.years?.yearZero ?? 0;
    const components = { year: yearZero + 1, month: 0, dayOfMonth: 1, hour: 14, minute: 30, second: 0 };
    const updatePreview = (input) => {
      const field = input.closest('.form-group')?.querySelector('.format-preview');
      if (!field) return;
      const formatStr = input.value.trim();
      if (!formatStr) {
        field.textContent = '';
        field.classList.remove('error', 'warning');
        field.title = '';
        input.classList.remove('invalid');
        return;
      }
      const result = validateFormatString(formatStr, cal, components);
      field.classList.toggle('warning', !!result.warning);
      field.title = result.warning || '';
      if (result.valid) {
        field.textContent = result.preview || formatStr;
        field.classList.remove('error');
        input.classList.remove('invalid');
      } else {
        field.textContent = _loc(result.error || 'CALENDARIA.Format.Error.Invalid');
        field.classList.add('error');
        input.classList.add('invalid');
      }
    };
    for (const input of formatInputs) {
      updatePreview(input);
      let debounceTimer;
      input.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => updatePreview(input), 200);
      });
    }
  }

  /**
   * Set up event listeners for weather chance updates.
   * @private
   */
  #setupWeatherTotalListener() {
    const updateTotal = () => {
      let total = 0;
      for (const item of this.element.querySelectorAll('.weather-preset-item')) {
        const enabled = item.querySelector('.preset-enabled')?.checked;
        const chanceInput = item.querySelector('.preset-chance input');
        if (enabled && chanceInput) total += Number(chanceInput.value) || 0;
      }
      const totalEl = this.element.querySelector('.weather-totals .total-value');
      if (totalEl) {
        totalEl.textContent = `${total.toFixed(2)}%`;
        totalEl.classList.toggle('valid', Math.abs(total - 100) < 0.1);
        totalEl.classList.toggle('warning', Math.abs(total - 100) >= 0.1);
      }
    };
    for (const input of this.element.querySelectorAll('.preset-chance input')) input.addEventListener('input', updateTotal);
    for (const checkbox of this.element.querySelectorAll('.preset-enabled')) checkbox.addEventListener('change', updateTotal);
  }

  /**
   * Set up drag handlers for moon phase sliders.
   * @private
   */
  #setupPhaseSliderListeners() {
    for (const slider of this.element.querySelectorAll('.moon-phase-slider')) {
      if (slider.dataset.sliderAttached) continue;
      slider.dataset.sliderAttached = 'true';
      const moonKey = slider.dataset.moonKey;
      const moon = this.#calendarData.moons[moonKey];
      if (!moon?.phases) continue;
      const phaseKeys = Object.keys(moon.phases);
      new RangeSlider({
        container: this.element,
        sliderSelector: `.moon-phase-slider[data-moon-key="${moonKey}"]`,
        trackSelector: '.slider-track',
        segmentSelector: '.slider-segment',
        handleSelector: '.slider-handle',
        handleKeyAttr: 'data-phase-key',
        segmentKeyAttr: 'data-phase-key',
        labelClass: 'phase-percent',
        keys: phaseKeys,
        inputStartSelector: `input[name="moons.${moonKey}.phases.{key}.startPercent"]`,
        inputEndSelector: `input[name="moons.${moonKey}.phases.{key}.endPercent"]`,
        minGap: 1,
        labelMinWidth: 3,
        labelModes: ['percent', 'days'],
        getData: () => Object.values(moon.phases).map((p) => ({ start: p.start, end: p.end })),
        setData: (data) => {
          for (let i = 0; i < data.length; i++) {
            const pKey = phaseKeys[i];
            if (pKey && moon.phases[pKey]) {
              moon.phases[pKey].start = data[i].start;
              moon.phases[pKey].end = data[i].end;
            }
          }
        },
        formatLabel: (widthPercent, mode) => {
          if (mode === 'days') {
            const cycleLength = moon.cycleLength || 29.5;
            const days = (widthPercent / 100) * cycleLength;
            return `${days.toFixed(1)}d`;
          }
          return `${widthPercent.toFixed(2)}%`;
        }
      });
    }
  }

  /**
   * Calculate total days per year from month definitions.
   * @param {boolean} [leapYear] - Whether to calculate for leap year
   * @returns {number} Total days
   * @private
   */
  #calculateDaysPerYear(leapYear = false) {
    return Object.values(this.#calendarData.months.values ?? {}).reduce((sum, month) => {
      if (leapYear && month.leapDays) return sum + month.leapDays;
      return sum + (month.days || 0);
    }, 0);
  }

  /**
   * Convert a day-of-year (0-indexed) to month and day (0-indexed).
   * @param {number} dayOfYear - Day of year (0-indexed)
   * @returns {{month: number, dayOfMonth: number}} Month (0-indexed) and dayOfMonth (0-indexed)
   * @private
   */
  #dayOfYearToMonthDay(dayOfYear) {
    const months = Object.values(this.#calendarData.months.values ?? {});
    const totalDays = this.#calculateDaysPerYear();
    let remaining = ((dayOfYear % totalDays) + totalDays) % totalDays;
    for (let i = 0; i < months.length; i++) {
      const monthDays = months[i].days || 0;
      if (remaining < monthDays) return { month: i, dayOfMonth: remaining };
      remaining -= monthDays;
    }
    const lastMonthIdx = months.length - 1;
    const lastDay = (months[lastMonthIdx]?.days || 1) - 1;
    return { month: lastMonthIdx, dayOfMonth: lastDay };
  }

  /**
   * Convert month and day to day-of-year (0-indexed).
   * @param {number} month - Month (0-indexed)
   * @param {number} dayOfMonth - Day of month (0-indexed)
   * @returns {number} Day of year (0-indexed)
   * @private
   */
  #monthDayToDayOfYear(month, dayOfMonth) {
    const months = Object.values(this.#calendarData.months.values ?? {});
    let dayOfYear = 0;
    for (let i = 0; i < month && i < months.length; i++) dayOfYear += months[i].days || 0;
    dayOfYear += dayOfMonth || 0;
    return dayOfYear;
  }

  /**
   * Prepare weather context for the weather tab.
   * @param {object} context - Render context to populate
   * @private
   */
  #prepareWeatherContext(context) {
    const weather = this.#calendarData.weather || {};
    const zonesObj = weather.zones ?? {};
    context.seasonClimateList = Object.entries(this.#calendarData.seasons?.values ?? {}).map(([key, season], idx) => ({
      key,
      index: idx,
      name: season.name,
      icon: season.icon,
      color: season.color,
      hasClimate: !!(season.climate?.temperatures || Object.keys(season.climate?.presets ?? {}).length)
    }));
    context.zoneList = Object.entries(zonesObj).map(([key, zone]) => ({ key, name: zone.name || '', id: zone.id, hasPresets: Object.keys(zone.presets ?? {}).length > 0 }));
  }

  /**
   * Handle form submission.
   * @param {Event} _event - Form submit event
   * @param {HTMLFormElement} _form - The form element
   * @param {object} formData - Processed form data
   */
  static async #onSubmit(_event, _form, formData) {
    const oldSeasonType = this.#calendarData.seasons?.type;
    const oldWeeksType = this.#calendarData.weeks?.type;
    const oldMoonModes = Object.fromEntries(Object.entries(this.#calendarData.moons).map(([k, m]) => [k, `${m.phaseMode}|${m.eclipseMode}`]));
    const oldLuxonTheme = this.#calendarData.metadata?.luxonSync?.theme ?? null;
    const oldWeekCycle = this.#weekCycleSignature();
    this.#updateFromFormData(formData.object);
    this.#isDirty = true;
    const newSeasonType = this.#calendarData.seasons?.type;
    const newWeeksType = this.#calendarData.weeks?.type;
    if (oldSeasonType !== newSeasonType) this.render({ parts: ['seasons'] });
    if (oldWeeksType !== newWeeksType) this.render({ parts: ['weeks'] });
    if (oldWeekCycle !== this.#weekCycleSignature()) this.render({ parts: ['months', 'weeks'] });
    if (oldLuxonTheme !== (this.#calendarData.metadata?.luxonSync?.theme ?? null)) this.render({ parts: ['years'] });
    const moonModesChanged = Object.entries(this.#calendarData.moons).some(([k, m]) => oldMoonModes[k] !== `${m.phaseMode}|${m.eclipseMode}`);
    if (moonModesChanged) this.render({ parts: ['moons'] });
  }

  /**
   * Update calendar data from form submission.
   * @param {object} data - Form data object
   * @private
   */
  #updateFromFormData(data) {
    this.#calendarData.name = data.name || '';
    this.#calendarData.metadata.description = data['metadata.description'] || '';
    this.#calendarData.metadata.system = data['metadata.system'] || '';
    const luxonTheme = data['metadata.luxonSync.theme'] || null;
    this.#calendarData.metadata.luxonSync = luxonTheme ? { theme: luxonTheme } : null;
    this.#calendarData.years.yearZero = parseInt(data['years.yearZero']) || 0;
    if (data['years.firstWeekday'] !== undefined) this.#calendarData.years.firstWeekday = parseInt(data['years.firstWeekday']) || 0;
    if (data['years.weekStartWeekdayId'] !== undefined) this.#calendarData.years.weekStartWeekdayId = data['years.weekStartWeekdayId'] || '';
    this.#calendarData.years.resetWeekdays = data['years.resetWeekdays'] ?? false;
    this.#calendarData.years.allowNegativeYears = data['years.allowNegativeYears'] ?? true;
    const leapRule = data['leapYearConfig.rule'] || 'none';
    if (leapRule === 'none') {
      this.#calendarData.leapYearConfig = null;
      this.#calendarData.years.leapYear = null;
    } else {
      const leapConfig = { rule: leapRule, start: parseInt(data['leapYearConfig.start']) || 0 };
      if (leapRule === 'simple') {
        leapConfig.interval = parseInt(data['leapYearConfig.interval']) || 4;
        this.#calendarData.years.leapYear = { leapStart: leapConfig.start, leapInterval: leapConfig.interval };
      } else if (leapRule === 'custom') {
        leapConfig.pattern = data['leapYearConfig.pattern'] || '';
        this.#calendarData.years.leapYear = null;
      } else if (leapRule === 'cycle') {
        leapConfig.interval = parseInt(data['leapYearConfig.cyclePeriod']) || 30;
        leapConfig.pattern = data['leapYearConfig.cycleOffsets'] || '';
        this.#calendarData.years.leapYear = null;
      } else if (leapRule === 'gregorian') {
        this.#calendarData.years.leapYear = { leapStart: leapConfig.start, leapInterval: 4 };
      }
      this.#calendarData.leapYearConfig = leapConfig;
    }
    this.#calendarData.days.daysPerYear = parseInt(data['days.daysPerYear']) || 365;
    this.#calendarData.days.hoursPerDay = parseInt(data['days.hoursPerDay']) || 24;
    this.#calendarData.days.minutesPerHour = parseInt(data['days.minutesPerHour']) || 60;
    this.#calendarData.days.secondsPerMinute = parseInt(data['days.secondsPerMinute']) || 60;
    const spr = parseInt(data.secondsPerRound);
    this.#calendarData.secondsPerRound = Number.isFinite(spr) ? spr : 6;
    const edo = parseInt(data.epochDayOffset);
    this.#calendarData.epochDayOffset = Number.isFinite(edo) ? edo : 0;
    if (!this.#calendarData.daylight) this.#calendarData.daylight = {};
    this.#calendarData.daylight.enabled = data['daylight.enabled'] ?? false;
    const shortRaw = parseFloat(data['daylight.shortestDay']);
    const longRaw = parseFloat(data['daylight.longestDay']);
    this.#calendarData.daylight.shortestDay = Number.isFinite(shortRaw) ? shortRaw : 8;
    this.#calendarData.daylight.longestDay = Number.isFinite(longRaw) ? longRaw : 16;
    const winterMonth = parseInt(data['daylight.winterSolsticeMonth']) || 0;
    const winterDay = (parseInt(data['daylight.winterSolsticeDay']) || 1) - 1;
    this.#calendarData.daylight.winterSolstice = this.#monthDayToDayOfYear(winterMonth, winterDay);
    const summerMonth = parseInt(data['daylight.summerSolsticeMonth']) || 0;
    const summerDay = (parseInt(data['daylight.summerSolsticeDay']) || 1) - 1;
    this.#calendarData.daylight.summerSolstice = this.#monthDayToDayOfYear(summerMonth, summerDay);
    this.#updateMonthsFromFormData(data);
    this.#updateObjectFromFormData(data, 'weekdays', this.#calendarData.days.values, ['name', 'abbreviation', 'isRestDay']);
    this.#updateSeasonsFromFormData(data);
    this.#updateErasFromFormData(data);
    this.#updateMoonsFromFormData(data);
    this.#updateCyclesFromFormData(data);
    if (!this.#calendarData.amPmNotation) this.#calendarData.amPmNotation = {};
    this.#calendarData.amPmNotation.am = data['amPmNotation.am'] || 'AM';
    this.#calendarData.amPmNotation.pm = data['amPmNotation.pm'] || 'PM';
    this.#calendarData.amPmNotation.amAbbr = data['amPmNotation.amAbbr'] || 'AM';
    this.#calendarData.amPmNotation.pmAbbr = data['amPmNotation.pmAbbr'] || 'PM';
    if (!this.#calendarData.dateFormats) this.#calendarData.dateFormats = {};
    const defaultFormats = CalendarEditor.#createBlankCalendar().dateFormats;
    for (const key of ['short', 'long', 'full', 'time', 'time12']) this.#calendarData.dateFormats[key] = data[`dateFormats.${key}`] || defaultFormats[key];
    if (data['dateFormats.weekHeader'] != null) this.#calendarData.dateFormats.weekHeader = data['dateFormats.weekHeader'];
    if (data['dateFormats.yearHeader'] != null) this.#calendarData.dateFormats.yearHeader = data['dateFormats.yearHeader'];
    if (data['dateFormats.yearLabel'] != null) this.#calendarData.dateFormats.yearLabel = data['dateFormats.yearLabel'];
    if (data['dateFormats.crossCalendar'] != null) this.#calendarData.dateFormats.crossCalendar = data['dateFormats.crossCalendar'];
    this.#updateCanonicalHoursFromFormData(data);
    this.#updateNamedWeeksFromFormData(data);
    this.#updateNamedYearsFromFormData(data);
    this.#updateWeatherFromFormData(data);
  }

  /**
   * Update a keyed object field from form data.
   * @param {object} data - Form data
   * @param {string} prefix - Field prefix
   * @param {object} targetObj - Target keyed object to update
   * @param {Array<string>} fields - Field names to extract
   * @private
   */
  #updateObjectFromFormData(data, prefix, targetObj, fields) {
    const formKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(new RegExp(`^${prefix}\\.([^.]+)\\.`));
      if (match) formKeys.add(match[1]);
    }
    const existingKeys = Object.keys(targetObj);
    const orderedKeys = existingKeys.filter((k) => formKeys.has(k));
    for (const k of formKeys) if (!orderedKeys.includes(k)) orderedKeys.push(k);
    for (const k of existingKeys) if (!formKeys.has(k)) delete targetObj[k];
    let ordinal = 1;
    for (const itemKey of orderedKeys) {
      const existing = targetObj[itemKey] || {};
      const item = { ...existing, ordinal: ordinal++ };
      for (const field of fields) {
        const key = `${prefix}.${itemKey}.${field}`;
        if (data[key] !== undefined) {
          if (field === 'leapDays' || field === 'leapDuration' || field === 'startingWeekday') item[field] = isNaN(parseInt(data[key])) ? null : parseInt(data[key]);
          else if (field === 'dayOfMonth') item[field] = (parseInt(data[key]) || 1) - 1;
          else if (field === 'days' || field === 'day' || field === 'month' || field === 'duration' || field === 'dayStart' || field === 'dayEnd') item[field] = parseInt(data[key]) || 0;
          else if (field === 'color') item[field] = data[key]?.toLowerCase() === '#d4af37' ? '' : data[key] || '';
          else if (field === 'countsForWeekday') item[field] = !data[key];
          else if (field === 'isRestDay' || field === 'leapYearOnly') item[field] = !!data[key];
          else item[field] = data[key];
        }
      }
      delete targetObj[itemKey];
      targetObj[itemKey] = item;
    }
  }

  /**
   * Update months array from form data, including custom weekdays.
   * @param {object} data - Form data
   * @private
   */
  #updateMonthsFromFormData(data) {
    const monthKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^months\.([^.]+)\./);
      if (match) monthKeys.add(match[1]);
    }
    const newValues = {};
    let ordinal = 1;
    for (const mKey of monthKeys) {
      const month = {
        name: data[`months.${mKey}.name`] || '',
        abbreviation: data[`months.${mKey}.abbreviation`] || '',
        days: this.#parseOptionalInt(data[`months.${mKey}.days`]) ?? 30,
        leapDays: this.#parseOptionalInt(data[`months.${mKey}.leapDays`]),
        startingWeekday: this.#parseOptionalInt(data[`months.${mKey}.startingWeekday`]),
        ordinal: ordinal++
      };
      const monthType = data[`months.${mKey}.type`];
      if (monthType) month.type = monthType;
      const hasCustom = data[`months.${mKey}.hasCustomWeekdays`] === 'true' || data[`months.${mKey}.hasCustomWeekdays`] === true;
      if (hasCustom) {
        const weekdayKeys = new Set();
        for (const key of Object.keys(data)) {
          const wdMatch = key.match(new RegExp(`^months\\.${mKey}\\.weekdays\\.([^.]+)\\.`));
          if (wdMatch) weekdayKeys.add(wdMatch[1]);
        }
        if (weekdayKeys.size > 0) {
          month.weekdays = {};
          for (const wdKey of weekdayKeys) {
            month.weekdays[wdKey] = {
              name: data[`months.${mKey}.weekdays.${wdKey}.name`] || '',
              abbreviation: data[`months.${mKey}.weekdays.${wdKey}.abbreviation`] || '',
              isRestDay: !!data[`months.${mKey}.weekdays.${wdKey}.isRestDay`]
            };
          }
        } else {
          month.weekdays = {};
          for (const [k, wd] of Object.entries(this.#calendarData.days?.values ?? {})) month.weekdays[k] = { name: wd.name || '', abbreviation: wd.abbreviation || '', isRestDay: !!wd.isRestDay };
        }
      }
      newValues[mKey] = month;
    }
    this.#calendarData.months.values = newValues;
  }

  /**
   * Update seasons array from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateSeasonsFromFormData(data) {
    this.#calendarData.seasons.type = data['seasons.type'] || 'dated';
    this.#calendarData.seasons.offset = parseInt(data['seasons.offset']) || 0;
    const seasonKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^seasons\.([^.]+)\./);
      if (match && match[1] !== 'type' && match[1] !== 'offset') seasonKeys.add(match[1]);
    }
    const isPeriodic = this.#calendarData.seasons.type === 'periodic';
    const existingClimates = {};
    for (const [k, s] of Object.entries(this.#calendarData.seasons.values)) existingClimates[k] = s.climate;
    const newValues = {};
    let ordinal = 1;
    for (const sKey of seasonKeys) {
      const seasonalType = data[`seasons.${sKey}.seasonalType`];
      const season = {
        name: data[`seasons.${sKey}.name`] || '',
        abbreviation: data[`seasons.${sKey}.abbreviation`] || '',
        icon: data[`seasons.${sKey}.icon`] || '',
        color: data[`seasons.${sKey}.color`] || '',
        seasonalType: seasonalType || null,
        ordinal: ordinal++,
        climate: existingClimates[sKey] ?? null
      };
      if (isPeriodic) {
        season.duration = this.#parseOptionalInt(data[`seasons.${sKey}.duration`]) ?? 91;
      } else {
        season.monthStart = parseInt(data[`seasons.${sKey}.monthStart`]) || 0;
        season.monthEnd = parseInt(data[`seasons.${sKey}.monthEnd`]) || 0;
        const rawDayStart = this.#parseOptionalInt(data[`seasons.${sKey}.dayStart`]);
        season.dayStart = rawDayStart != null ? rawDayStart - 1 : null;
        const rawDayEnd = this.#parseOptionalInt(data[`seasons.${sKey}.dayEnd`]);
        season.dayEnd = rawDayEnd != null ? rawDayEnd - 1 : null;
      }
      newValues[sKey] = season;
    }
    this.#calendarData.seasons.values = newValues;
  }

  /**
   * Update eras array from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateErasFromFormData(data) {
    const eraKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^eras\.([^.]+)\./);
      if (match) eraKeys.add(match[1]);
    }
    const newEras = {};
    for (const eKey of eraKeys) {
      newEras[eKey] = {
        name: data[`eras.${eKey}.name`] || '',
        abbreviation: data[`eras.${eKey}.abbreviation`] || '',
        startYear: parseInt(data[`eras.${eKey}.startYear`]) || 1,
        endYear: this.#parseOptionalInt(data[`eras.${eKey}.endYear`])
      };
    }
    this.#calendarData.eras = newEras;
  }

  /**
   * Parse an optional integer value, returning null if empty.
   * @param {string|number} value - Value to parse
   * @returns {number|null} Parsed integer or null if empty/invalid
   * @private
   */
  #parseOptionalInt(value) {
    if (value === '' || value === null || value === undefined) return null;
    const parsed = parseInt(value);
    return isNaN(parsed) ? null : parsed;
  }

  /**
   * Update moons array from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateMoonsFromFormData(data) {
    const moonKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^moons\.([^.]+)\./);
      if (match) moonKeys.add(match[1]);
    }
    const newMoons = {};
    for (const mKey of moonKeys) {
      const existingMoon = this.#calendarData.moons[mKey];
      const existingPhases = existingMoon?.phases || DEFAULT_MOON_PHASES;
      const existingPhasesArr = Object.values(existingPhases);
      const phaseKeys = new Set();
      const phasePattern = new RegExp(`^moons\\.${mKey}\\.phases\\.([^.]+)\\.`);
      for (const key of Object.keys(data)) {
        const match = key.match(phasePattern);
        if (match) phaseKeys.add(match[1]);
      }
      const phases = {};
      let pIdx = 0;
      for (const pKey of phaseKeys) {
        const phaseName = data[`moons.${mKey}.phases.${pKey}.name`];
        const phaseRisingName = data[`moons.${mKey}.phases.${pKey}.rising`];
        const phaseFadingName = data[`moons.${mKey}.phases.${pKey}.fading`];
        const phaseIcon = data[`moons.${mKey}.phases.${pKey}.icon`];
        const phaseStartPercent = data[`moons.${mKey}.phases.${pKey}.startPercent`];
        const phaseEndPercent = data[`moons.${mKey}.phases.${pKey}.endPercent`];
        const phaseWeight = data[`moons.${mKey}.phases.${pKey}.weight`];
        const existingPhase = existingPhases[pKey] ?? existingPhasesArr[pIdx];
        phases[pKey] = {
          name: phaseName ?? existingPhase?.name ?? '',
          rising: phaseRisingName ?? existingPhase?.rising ?? '',
          fading: phaseFadingName ?? existingPhase?.fading ?? '',
          icon: phaseIcon ?? existingPhase?.icon ?? '',
          start: phaseStartPercent != null ? parseFloat(phaseStartPercent) / 100 : (existingPhase?.start ?? pIdx * 0.125),
          end: phaseEndPercent != null ? parseFloat(phaseEndPercent) / 100 : (existingPhase?.end ?? (pIdx + 1) * 0.125),
          weight: phaseWeight != null ? Math.max(1, parseFloat(phaseWeight) || 1) : (existingPhase?.weight ?? 1)
        };
        pIdx++;
      }
      const rawColor = data[`moons.${mKey}.color`] || '';
      const moonColor = rawColor.toLowerCase() === '#b8b8b8' ? '' : rawColor;
      const anchorKeys = new Set();
      const anchorPattern = new RegExp(`^moons\\.${mKey}\\.anchorPhases\\.([^.]+)\\.`);
      for (const key of Object.keys(data)) {
        const match = key.match(anchorPattern);
        if (match) anchorKeys.add(match[1]);
      }
      const anchorPhases = {};
      for (const aKey of anchorKeys) {
        const yearRaw = data[`moons.${mKey}.anchorPhases.${aKey}.year`];
        anchorPhases[aKey] = {
          year: yearRaw === '' || yearRaw == null ? null : parseInt(yearRaw),
          month: parseInt(data[`moons.${mKey}.anchorPhases.${aKey}.month`]) || 0,
          dayOfMonth: (parseInt(data[`moons.${mKey}.anchorPhases.${aKey}.dayOfMonth`]) || 1) - 1,
          phaseIndex: parseInt(data[`moons.${mKey}.anchorPhases.${aKey}.phaseIndex`]) || 0,
          resetCycle: data[`moons.${mKey}.anchorPhases.${aKey}.resetCycle`] === true || data[`moons.${mKey}.anchorPhases.${aKey}.resetCycle`] === 'true'
        };
      }
      const eclipseMode = data[`moons.${mKey}.eclipseMode`] || existingMoon?.eclipseMode || 'never';
      newMoons[mKey] = {
        name: data[`moons.${mKey}.name`] || '',
        cycleLength: parseFloat(data[`moons.${mKey}.cycleLength`]) || 28,
        cycleDayAdjust: this.#parseOptionalInt(data[`moons.${mKey}.cycleDayAdjust`]) ?? existingMoon?.cycleDayAdjust ?? 0,
        referencePhase: this.#parseOptionalInt(data[`moons.${mKey}.referencePhase`]) ?? existingMoon?.referencePhase ?? 0,
        color: moonColor,
        phaseMode: data[`moons.${mKey}.phaseMode`] || existingMoon?.phaseMode || 'fixed',
        phaseSeed: this.#parseOptionalInt(data[`moons.${mKey}.phaseSeed`]) ?? existingMoon?.phaseSeed ?? 0,
        cycleVariance: parseFloat(data[`moons.${mKey}.cycleVariance`]) || existingMoon?.cycleVariance || 0,
        anchorPhases: Object.keys(anchorPhases).length ? anchorPhases : (existingMoon?.anchorPhases ?? {}),
        phases,
        referenceDate: {
          year: parseInt(data[`moons.${mKey}.referenceDate.year`]) || 0,
          month: parseInt(data[`moons.${mKey}.referenceDate.month`]) || 0,
          dayOfMonth: (parseInt(data[`moons.${mKey}.referenceDate.dayOfMonth`]) || 1) - 1
        },
        eclipseMode,
        nodalPeriod: eclipseMode === 'custom' ? (this.#parseOptionalInt(data[`moons.${mKey}.nodalPeriod`]) ?? existingMoon?.nodalPeriod ?? null) : (existingMoon?.nodalPeriod ?? null),
        apparentSize: parseFloat(data[`moons.${mKey}.apparentSize`]) || (existingMoon?.apparentSize ?? 1.0),
        moonBrightnessMax: Number.isFinite(parseFloat(data[`moons.${mKey}.moonBrightnessMax`])) ? parseFloat(data[`moons.${mKey}.moonBrightnessMax`]) : (existingMoon?.moonBrightnessMax ?? null),
        visibility:
          data[`moons.${mKey}.hideFromPlayers`] !== undefined
            ? data[`moons.${mKey}.hideFromPlayers`]
              ? MOON_VISIBILITY.HIDDEN
              : MOON_VISIBILITY.VISIBLE
            : (existingMoon?.visibility ?? MOON_VISIBILITY.VISIBLE)
      };
    }
    this.#calendarData.moons = newMoons;
  }

  /**
   * Update cycles array from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateCyclesFromFormData(data) {
    this.#calendarData.cycleFormat = data.cycleFormat || '';
    const cycleKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^cycles\.([^.]+)\./);
      if (match) cycleKeys.add(match[1]);
    }
    const newCycles = {};
    for (const cKey of cycleKeys) {
      const stageKeys = new Set();
      const stagePattern = new RegExp(`^cycles\\.${cKey}\\.stages\\.([^.]+)\\.`);
      for (const key of Object.keys(data)) {
        const match = key.match(stagePattern);
        if (match) stageKeys.add(match[1]);
      }
      const stages = {};
      for (const sKey of stageKeys) stages[sKey] = { name: data[`cycles.${cKey}.stages.${sKey}.name`] || '' };
      newCycles[cKey] = {
        name: data[`cycles.${cKey}.name`] || '',
        length: parseInt(data[`cycles.${cKey}.length`]) || 12,
        offset: parseInt(data[`cycles.${cKey}.offset`]) || 0,
        basedOn: data[`cycles.${cKey}.basedOn`] || 'month',
        stages
      };
    }
    this.#calendarData.cycles = newCycles;
  }

  /**
   * Update canonical hours from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateCanonicalHoursFromFormData(data) {
    const chKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^canonicalHours\.([^.]+)\./);
      if (match) chKeys.add(match[1]);
    }
    const newCanonicalHours = {};
    for (const chKey of chKeys) {
      newCanonicalHours[chKey] = {
        name: data[`canonicalHours.${chKey}.name`] || '',
        abbreviation: data[`canonicalHours.${chKey}.abbreviation`] || '',
        startHour: parseInt(data[`canonicalHours.${chKey}.startHour`]) || 0,
        endHour: parseInt(data[`canonicalHours.${chKey}.endHour`]) || 0
      };
    }
    this.#calendarData.canonicalHours = newCanonicalHours;
  }

  /**
   * Update named weeks from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateNamedWeeksFromFormData(data) {
    if (!this.#calendarData.weeks) this.#calendarData.weeks = {};
    this.#calendarData.weeks.type = data['weeks.type'] || 'year-based';
    this.#calendarData.weeks.repeat = !!data['weeks.repeat'];
    const wKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^weeks\.names\.([^.]+)\./);
      if (match) wKeys.add(match[1]);
    }
    const newNames = {};
    const usedNumbers = new Set();
    for (const wKey of wKeys) {
      let weekNumber = parseInt(data[`weeks.names.${wKey}.weekNumber`]) || 1;
      if (usedNumbers.has(weekNumber)) {
        let next = weekNumber + 1;
        while (usedNumbers.has(next)) next++;
        weekNumber = next;
      }
      usedNumbers.add(weekNumber);
      newNames[wKey] = { name: data[`weeks.names.${wKey}.name`] || '', abbreviation: data[`weeks.names.${wKey}.abbreviation`] || '', weekNumber };
    }
    this.#calendarData.weeks.names = newNames;
    this.#updateNamedDaysFromFormData(data);
    const cycleKeys = [];
    for (const key of Object.keys(data)) {
      const match = key.match(/^weeks\.cycle\.([^.]+)\.name$/);
      if (match) cycleKeys.push(match[1]);
    }
    const weekdayKeys = Object.keys(this.#calendarData.days?.values ?? {});
    const newCycle = {};
    for (const cKey of cycleKeys) {
      const days = {};
      for (const wdKey of weekdayKeys) days[wdKey] = !!data[`weeks.cycle.${cKey}.days.${wdKey}`];
      newCycle[cKey] = { name: data[`weeks.cycle.${cKey}.name`] || '', days };
    }
    this.#calendarData.weeks.cycle = newCycle;
  }

  /**
   * Update weather config from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateWeatherFromFormData(data) {
    if (!this.#calendarData.weather) this.#calendarData.weather = { activeZone: null, zones: {} };
    const zonesObj = this.#calendarData.weather.zones ?? {};
    for (const key of Object.keys(zonesObj)) {
      const name = data[`weather.zones.${key}.name`];
      if (name !== undefined) zonesObj[key].name = name;
    }
  }

  /**
   * Add a new month after the target index.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddMonth(_event, target) {
    const afterKey = target.dataset.key;
    const totalMonths = Object.keys(this.#calendarData.months.values ?? {}).length + 1;
    const newKey = foundry.utils.randomID();
    const newMonth = {
      name: _loc('CALENDARIA.Common.MonthFallback', { num: totalMonths }),
      abbreviation: _loc('CALENDARIA.Editor.Default.MonthAbbr', { num: totalMonths }),
      ordinal: totalMonths,
      days: 30
    };
    if (afterKey) this.#calendarData.months.values = this.#insertAfterKey(this.#calendarData.months.values, afterKey, newKey, newMonth);
    else this.#calendarData.months.values[newKey] = newMonth;
    this.#reindexObject(this.#calendarData.months.values);
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a month.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveMonth(_event, target) {
    const key = target.dataset.key;
    delete this.#calendarData.months.values[key];
    this.#reindexObject(this.#calendarData.months.values);
    this.#isDirty = true;
    this.render();
  }

  /**
   * Move month up in order.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onMoveMonthUp(_event, target) {
    const key = target.dataset.key;
    const keys = Object.keys(this.#calendarData.months.values);
    const idx = keys.indexOf(key);
    if (idx > 0) {
      this.#calendarData.months.values = this.#swapObjectEntries(this.#calendarData.months.values, keys[idx - 1], key);
      this.#reindexObject(this.#calendarData.months.values);
      this.#isDirty = true;
      this.render();
    }
  }

  /**
   * Move month down in order.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onMoveMonthDown(_event, target) {
    const key = target.dataset.key;
    const keys = Object.keys(this.#calendarData.months.values);
    const idx = keys.indexOf(key);
    if (idx < keys.length - 1) {
      this.#calendarData.months.values = this.#swapObjectEntries(this.#calendarData.months.values, key, keys[idx + 1]);
      this.#reindexObject(this.#calendarData.months.values);
      this.#isDirty = true;
      this.render();
    }
  }

  /**
   * Open custom weekdays dialog for a month.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onToggleCustomWeekdays(_event, target) {
    const key = target.dataset.key;
    const month = this.#calendarData.months.values[key];
    if (!month) return;
    const weekdayValues = month.weekdays ? Object.values(month.weekdays) : [];
    if (!weekdayValues.length) {
      const globalWeekdays = Object.values(this.#calendarData.days?.values ?? {});
      month.weekdays = {};
      for (const wd of globalWeekdays) month.weekdays[foundry.utils.randomID()] = { name: wd.name || '', abbreviation: wd.abbreviation || '', isRestDay: !!wd.isRestDay };
    }
    const rows = Object.entries(month.weekdays)
      .map(
        ([wdKey, wd]) => `
      <div class="custom-weekday-row">
        <input type="text" name="weekday-${wdKey}-name" value="${wd.name}" placeholder="${_loc('ATLAS.Common.Name')}">
        <input type="text" name="weekday-${wdKey}-abbr" value="${wd.abbreviation}" placeholder="${_loc('CALENDARIA.Common.Abbreviation')}">
        <input type="checkbox" name="weekday-${wdKey}-rest" ${wd.isRestDay ? 'checked' : ''}>
      </div>
    `
      )
      .join('');
    const content = `
      <p class="hint">${_loc('CALENDARIA.Editor.Month.CustomWeekdaysHint')}</p>
      <div class="custom-weekdays-list">
        <div class="custom-weekday-header">
          <span>${_loc('CALENDARIA.Common.Weekday')}</span>
          <span>${_loc('CALENDARIA.Common.Abbreviation')}</span>
          <span>${_loc('ATLAS.Common.RestDay')}</span>
        </div>
        ${rows}
      </div>
    `;
    const editor = this;
    new foundry.applications.api.DialogV2({
      window: { title: _loc('CALENDARIA.Editor.Month.CustomWeekdaysFor', { month: month.name }), contentClasses: ['calendaria', 'custom-weekdays-dialog'] },
      content,
      buttons: [
        {
          action: 'disable',
          label: 'ATLAS.Common.Reset',
          icon: 'fas fa-undo',
          callback: () => {
            delete month.weekdays;
            editor.#isDirty = true;
            editor.render();
          }
        },
        {
          action: 'save',
          label: 'ATLAS.Common.Save',
          icon: 'fas fa-save',
          default: true,
          callback: (_event, _button, dialog) => {
            const form = dialog.element.querySelector('form');
            for (const [wdKey, wd] of Object.entries(month.weekdays)) {
              wd.name = form.querySelector(`[name="weekday-${wdKey}-name"]`)?.value || '';
              wd.abbreviation = form.querySelector(`[name="weekday-${wdKey}-abbr"]`)?.value || '';
              wd.isRestDay = form.querySelector(`[name="weekday-${wdKey}-rest"]`)?.checked || false;
            }
            const globalArr = Object.values(editor.#calendarData.days?.values ?? {});
            const monthArr = Object.values(month.weekdays);
            const isIdentical =
              monthArr.length === globalArr.length &&
              monthArr.every((wd, i) => wd.name === (globalArr[i]?.name || '') && wd.abbreviation === (globalArr[i]?.abbreviation || '') && wd.isRestDay === !!globalArr[i]?.isRestDay);
            if (isIdentical) delete month.weekdays;
            editor.#isDirty = true;
            editor.render();
          }
        }
      ],
      position: { width: 400 }
    }).render(true);
  }

  /**
   * Add a new weekday after the target index.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddWeekday(_event, target) {
    const afterKey = target.dataset.key;
    const oldKeys = Object.keys(this.#calendarData.days.values ?? {});
    const totalDays = oldKeys.length + 1;
    const newKey = foundry.utils.randomID();
    const newDay = {
      name: _loc('CALENDARIA.Editor.Default.DayName', { num: totalDays }),
      abbreviation: _loc('CALENDARIA.Editor.Default.DayAbbr', { num: totalDays }),
      ordinal: totalDays,
      isRestDay: false
    };
    if (afterKey) this.#calendarData.days.values = this.#insertAfterKey(this.#calendarData.days.values, afterKey, newKey, newDay);
    else this.#calendarData.days.values[newKey] = newDay;
    this.#reindexObject(this.#calendarData.days.values);
    this.#repairWeekdayReferences(oldKeys);
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a weekday.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveWeekday(_event, target) {
    const key = target.dataset.key;
    if (Object.keys(this.#calendarData.days.values).length > 1) {
      const oldKeys = Object.keys(this.#calendarData.days.values);
      delete this.#calendarData.days.values[key];
      this.#reindexObject(this.#calendarData.days.values);
      this.#repairWeekdayReferences(oldKeys);
      this.#isDirty = true;
      this.render();
    } else {
      ui.notifications.warn('CALENDARIA.Editor.Error.MinOneWeekday', { localize: true });
    }
  }

  /**
   * Move a weekday up in the list.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onMoveWeekdayUp(_event, target) {
    const key = target.dataset.key;
    const keys = Object.keys(this.#calendarData.days.values);
    const idx = keys.indexOf(key);
    if (idx > 0) {
      this.#calendarData.days.values = this.#swapObjectEntries(this.#calendarData.days.values, keys[idx - 1], key);
      this.#reindexObject(this.#calendarData.days.values);
      this.#repairWeekdayReferences(keys);
      this.#isDirty = true;
      this.render();
    }
  }

  /**
   * Move a weekday down in the list.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onMoveWeekdayDown(_event, target) {
    const key = target.dataset.key;
    const keys = Object.keys(this.#calendarData.days.values);
    const idx = keys.indexOf(key);
    if (idx < keys.length - 1) {
      this.#calendarData.days.values = this.#swapObjectEntries(this.#calendarData.days.values, key, keys[idx + 1]);
      this.#reindexObject(this.#calendarData.days.values);
      this.#repairWeekdayReferences(keys);
      this.#isDirty = true;
      this.render();
    }
  }

  /**
   * Remap weekday index references and prune week cycle keys after the weekday list changes.
   * @param {string[]} oldKeys - Weekday keys before the change
   * @private
   */
  #repairWeekdayReferences(oldKeys) {
    const newKeys = Object.keys(this.#calendarData.days.values);
    const remap = (idx) => newKeys.indexOf(oldKeys[idx]);
    for (const month of Object.values(this.#calendarData.months.values ?? {})) {
      if (month.startingWeekday == null) continue;
      const next = remap(month.startingWeekday);
      month.startingWeekday = next === -1 ? null : next;
    }
    this.#calendarData.years.firstWeekday = Math.max(0, remap(this.#calendarData.years.firstWeekday ?? 0));
    for (const row of Object.values(this.#calendarData.weeks?.cycle ?? {})) for (const key of Object.keys(row.days ?? {})) if (!newKeys.includes(key)) delete row.days[key];
  }

  /**
   * Checked-day pattern of the week cycle, ignoring row names and stored key shape.
   * @returns {string} Signature that changes only when a row is added, removed or toggled
   * @private
   */
  #weekCycleSignature() {
    const weekdayKeys = Object.keys(this.#calendarData.days?.values ?? {});
    return JSON.stringify(Object.values(this.#calendarData.weeks?.cycle ?? {}).map((row) => weekdayKeys.map((key) => row.days?.[key] !== false)));
  }

  /**
   * Add a new season after the target index.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddSeason(_event, target) {
    const afterKey = target.dataset.key;
    const totalSeasons = Object.keys(this.#calendarData.seasons.values ?? {}).length + 1;
    const isPeriodic = this.#calendarData.seasons.type === 'periodic';
    const newKey = foundry.utils.randomID();
    const newSeason = {
      name: _loc('CALENDARIA.Editor.Default.SeasonName', { num: totalSeasons }),
      abbreviation: _loc('CALENDARIA.Editor.Default.SeasonAbbr', { num: totalSeasons }),
      ordinal: totalSeasons
    };
    if (isPeriodic) {
      newSeason.duration = 91;
    } else {
      newSeason.monthStart = 0;
      newSeason.monthEnd = 2;
      newSeason.dayStart = null;
      newSeason.dayEnd = null;
    }
    if (afterKey) this.#calendarData.seasons.values = this.#insertAfterKey(this.#calendarData.seasons.values, afterKey, newKey, newSeason);
    else this.#calendarData.seasons.values[newKey] = newSeason;
    this.#reindexObject(this.#calendarData.seasons.values);
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a season.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveSeason(_event, target) {
    const key = target.dataset.key;
    delete this.#calendarData.seasons.values[key];
    this.#reindexObject(this.#calendarData.seasons.values);
    this.#isDirty = true;
    this.render();
  }

  /**
   * Edit a season's icon and color via dialog.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onEditSeasonIcon(_event, target) {
    const key = target.dataset.key;
    const season = this.#calendarData.seasons.values[key];
    if (!season) return;
    const savedCalendar = this.#calendarId ? CalendarManager.getCalendar(this.#calendarId) : null;
    const savedSeason = savedCalendar?.seasons?.values?.[key];
    const savedIcon = savedSeason?.icon || '';
    const savedColor = savedSeason?.color || '#808080';
    const content = `
      <div class="form-group">
        <label>${_loc('CALENDARIA.Common.Icon')}</label>
        <div class="form-fields">
          <input type="text" name="icon" value="${season.icon || ''}" placeholder="fas fa-leaf">
        </div>
        <p class="hint">${_loc('CALENDARIA.Common.IconHint')}</p>
      </div>
      <div class="form-group">
        <label>${_loc('ATLAS.Common.Color')}</label>
        <div class="form-fields">
          <color-picker name="color" value="${season.color || '#808080'}"></color-picker>
        </div>
      </div>
    `;
    const editor = this;
    new foundry.applications.api.DialogV2({
      window: { title: _loc('CALENDARIA.Editor.Season.IconColorFor', { season: season.name }), contentClasses: ['calendaria', 'season-icon-dialog'] },
      content,
      buttons: [
        {
          action: 'reset',
          label: 'ATLAS.Common.Reset',
          icon: 'fas fa-undo',
          callback: () => {
            season.icon = savedIcon;
            season.color = savedColor;
            editor.#isDirty = true;
            editor.render();
          }
        },
        {
          action: 'save',
          label: 'ATLAS.Common.Save',
          icon: 'fas fa-save',
          default: true,
          callback: (_event, _button, dialog) => {
            season.icon = dialog.element.querySelector('[name="icon"]')?.value || '';
            season.color = dialog.element.querySelector('[name="color"]')?.value || '#808080';
            editor.#isDirty = true;
            editor.render();
          }
        }
      ],
      position: { width: 350 }
    }).render(true);
  }

  /**
   * Edit a season's climate settings.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static #onEditSeasonClimate(_event, target) {
    const key = target.dataset.key;
    const season = this.#calendarData.seasons.values[key];
    if (!season) return;
    const editor = this;
    ClimateEditor.open({
      mode: 'season',
      data: season,
      seasonKey: key,
      calendarId: this.#calendarId,
      calendarData: this.#calendarData,
      onSave: (result) => {
        season.climate = Object.keys(result.presets ?? {}).length || result.temperatures ? result : null;
        editor.#isDirty = true;
        editor.render({ parts: ['weather'] });
      }
    });
  }

  /**
   * Add a new era after the target index.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddEra(_event, target) {
    const afterKey = target.dataset.key;
    const totalEras = Object.keys(this.#calendarData.eras ?? {}).length + 1;
    const newKey = foundry.utils.randomID();
    const newEra = {
      name: _loc('CALENDARIA.Editor.Default.EraName', { num: totalEras }),
      abbreviation: _loc('CALENDARIA.Editor.Default.EraAbbr', { num: totalEras }),
      startYear: 1,
      endYear: null,
      format: 'suffix',
      template: null
    };
    if (afterKey) this.#calendarData.eras = this.#insertAfterKey(this.#calendarData.eras, afterKey, newKey, newEra);
    else this.#calendarData.eras[newKey] = newEra;
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove an era.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveEra(_event, target) {
    const key = target.dataset.key;
    delete this.#calendarData.eras[key];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a new festival note for the calendar. Opens the note sheet for editing.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onAddFestival(_event, _target) {
    if (!this.#calendarId) {
      ui.notifications.warn('CALENDARIA.Editor.Festival.SaveFirst', { localize: true });
      return;
    }
    const calendar = CalendarManager.getCalendar(this.#calendarId);
    if (!calendar) return;
    const totalFestivals = FestivalManager.getFestivalNotes(this.#calendarId).length + 1;
    const newKey = foundry.utils.randomID();
    const today = game.time?.components ?? { month: 0, dayOfMonth: 0 };
    const seed = {
      name: _loc('CALENDARIA.Editor.Default.FestivalName', { num: totalFestivals }),
      month: today.month ?? 0,
      dayOfMonth: today.dayOfMonth ?? 0,
      conditionTree: null,
      description: '',
      color: '',
      icon: ''
    };
    const page = await FestivalManager.createFestivalNote(this.#calendarId, newKey, seed, calendar);
    if (page) page.sheet.render(true, { mode: 'edit', forceMode: 'edit' });
    this.render();
  }

  /**
   * Remove a festival note from the calendar.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveFestival(_event, target) {
    const key = target.dataset.key;
    if (!this.#calendarId || !key) return;
    await FestivalManager.deleteFestivalNote(this.#calendarId, key);
    this.render();
  }

  /**
   * Open the festival's note sheet for editing.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onEditFestivalNote(_event, target) {
    const key = target.dataset.key;
    if (!this.#calendarId) return;
    const stub = FestivalManager.getFestivalNoteByKey(this.#calendarId, key);
    if (!stub) {
      ui.notifications.warn('CALENDARIA.Editor.Festival.SaveFirst', { localize: true });
      return;
    }
    const page = NoteManager.getFullNote(stub.id);
    if (page) page.sheet.render(true, { mode: 'edit', forceMode: 'edit' });
  }

  /**
   * Delete all festival notes for this calendar and re-seed from the bundled template.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onResetFestivals(_event, _target) {
    if (!this.#calendarId) return;
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      classes: ['calendaria'],
      window: { title: 'CALENDARIA.Editor.Festival.ResetTitle' },
      content: `<p>${_loc('CALENDARIA.Editor.Festival.ResetConfirm')}</p>`,
      rejectClose: false,
      modal: true
    });
    if (!confirmed) return;
    const calendar = CalendarManager.getCalendar(this.#calendarId);
    if (!calendar) return;
    await FestivalManager.deleteAllFestivalNotes(this.#calendarId);
    await FestivalManager.clearSeedRecord(this.#calendarId);
    const created = await FestivalManager.seedFestivalNotes(this.#calendarId, calendar);
    ui.notifications.info(_loc('CALENDARIA.Editor.Festival.ResetDone', { count: created }));
    this.render();
  }

  /**
   * Add a new moon.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onAddMoon(_event, _target) {
    const newKey = foundry.utils.randomID();
    this.#calendarData.moons[newKey] = {
      name: _loc('CALENDARIA.Common.Moon'),
      cycleLength: 28,
      cycleDayAdjust: 0,
      referencePhase: 0,
      phaseMode: 'fixed',
      phaseSeed: 0,
      cycleVariance: 0,
      anchorPhases: {},
      phases: foundry.utils.deepClone(DEFAULT_MOON_PHASES),
      referenceDate: { year: 0, month: 0, dayOfMonth: 0 },
      visibility: MOON_VISIBILITY.VISIBLE
    };
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a moon.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveMoon(_event, target) {
    const key = target.dataset.key;
    const moon = this.#calendarData.moons[key];
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      classes: ['calendaria'],
      window: { title: 'CALENDARIA.Editor.RemoveMoonTitle' },
      content: `<p>${_loc('CALENDARIA.Editor.RemoveMoonContent', { name: _loc(moon?.name ?? '') })}</p>`,
      rejectClose: false
    });
    if (!confirmed) return;
    delete this.#calendarData.moons[key];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a new phase to a moon.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddMoonPhase(_event, target) {
    const moonKey = target.dataset.moonKey;
    const moon = this.#calendarData.moons[moonKey];
    if (!moon) return;
    if (!moon.phases) moon.phases = foundry.utils.deepClone(DEFAULT_MOON_PHASES);
    const phasesArr = Object.values(moon.phases);
    const phaseCount = phasesArr.length;
    const newKey = foundry.utils.randomID();
    moon.phases[newKey] = {
      name: _loc('CALENDARIA.Editor.Default.PhaseName', { num: phaseCount + 1 }),
      rising: '',
      fading: '',
      icon: `${ASSETS.MOON_ICONS}/05_fullmoon.svg`,
      start: 0,
      end: 1
    };
    const allPhases = Object.values(moon.phases);
    const newCount = allPhases.length;
    const newInterval = 1 / newCount;
    let i = 0;
    for (const phase of allPhases) {
      phase.start = i * newInterval;
      phase.end = (i + 1) * newInterval;
      i++;
    }
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a phase from a moon.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveMoonPhase(_event, target) {
    const moonKey = target.dataset.moonKey;
    const phaseKey = target.dataset.phaseKey;
    const moon = this.#calendarData.moons[moonKey];
    if (!moon?.phases || Object.keys(moon.phases).length <= 1) return;
    delete moon.phases[phaseKey];
    const allPhases = Object.values(moon.phases);
    const count = allPhases.length;
    const interval = 1 / count;
    let i = 0;
    for (const phase of allPhases) {
      phase.start = i * interval;
      phase.end = (i + 1) * interval;
      i++;
    }
    this.#isDirty = true;
    this.render();
  }

  /**
   * Pick a custom icon for a moon phase.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onPickMoonPhaseIcon(_event, target) {
    const moonKey = target.dataset.moonKey;
    const phaseKey = target.dataset.phaseKey;
    const moon = this.#calendarData.moons[moonKey];
    if (!moon) return;
    const currentIcon = moon.phases?.[phaseKey]?.icon || '';
    const picker = new foundry.applications.apps.FilePicker({
      type: 'image',
      current: currentIcon.startsWith('icons/') ? currentIcon : '',
      callback: (path) => {
        if (!moon.phases) moon.phases = foundry.utils.deepClone(DEFAULT_MOON_PHASES);
        moon.phases[phaseKey].icon = path;
        this.#isDirty = true;
        this.render();
      }
    });
    picker.render(true);
  }

  /**
   * Add an anchor phase to a moon.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddAnchorPhase(_event, target) {
    const moonKey = target.dataset.moonKey;
    const moon = this.#calendarData.moons[moonKey];
    if (!moon) return;
    if (!moon.anchorPhases) moon.anchorPhases = {};
    const newKey = foundry.utils.randomID();
    moon.anchorPhases[newKey] = { year: null, month: 0, dayOfMonth: 0, phaseIndex: 0, resetCycle: false };
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove an anchor phase from a moon.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveAnchorPhase(_event, target) {
    const moonKey = target.dataset.moonKey;
    const anchorKey = target.dataset.anchorKey;
    const moon = this.#calendarData.moons[moonKey];
    if (!moon?.anchorPhases) return;
    delete moon.anchorPhases[anchorKey];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Generate a random seed for a moon's PRNG.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRandomizeSeed(_event, target) {
    const moonKey = target.dataset.moonKey;
    const moon = this.#calendarData.moons[moonKey];
    if (!moon) return;
    moon.phaseSeed = Math.floor(Math.random() * 2147483647);
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a new cycle.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onAddCycle(_event, _target) {
    if (!this.#calendarData.cycles) this.#calendarData.cycles = {};
    const totalCycles = Object.keys(this.#calendarData.cycles).length + 1;
    const newKey = foundry.utils.randomID();
    const stageKey = foundry.utils.randomID();
    this.#calendarData.cycles[newKey] = {
      name: _loc('CALENDARIA.Editor.Default.CycleName', { num: totalCycles }),
      length: 12,
      offset: 0,
      basedOn: 'month',
      stages: { [stageKey]: { name: _loc('CALENDARIA.Editor.Default.CycleStage', { num: 1 }) } }
    };
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a cycle.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveCycle(_event, target) {
    const key = target.dataset.key;
    delete this.#calendarData.cycles[key];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a new stage to a cycle.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddCycleStage(_event, target) {
    const cycleKey = target.dataset.cycleKey;
    const cycle = this.#calendarData.cycles[cycleKey];
    if (!cycle) return;
    if (!cycle.stages) cycle.stages = {};
    const stageCount = Object.keys(cycle.stages).length + 1;
    cycle.stages[foundry.utils.randomID()] = { name: _loc('CALENDARIA.Editor.Default.CycleStage', { num: stageCount }) };
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a stage from a cycle.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveCycleStage(_event, target) {
    const cycleKey = target.dataset.cycleKey;
    const stageKey = target.dataset.stageKey;
    const cycle = this.#calendarData.cycles[cycleKey];
    if (!cycle?.stages || Object.keys(cycle.stages).length === 0) return;
    delete cycle.stages[stageKey];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a new canonical hour.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddCanonicalHour(_event, target) {
    if (!this.#calendarData.canonicalHours) this.#calendarData.canonicalHours = {};
    const afterKey = target.dataset.key;
    const totalHours = Object.keys(this.#calendarData.canonicalHours).length;
    const newKey = foundry.utils.randomID();
    const newHour = {
      name: _loc('CALENDARIA.Editor.Default.CanonicalHourName', { num: totalHours + 1 }),
      abbreviation: '',
      startHour: totalHours * 3,
      endHour: (totalHours + 1) * 3
    };
    if (afterKey) this.#calendarData.canonicalHours = this.#insertAfterKey(this.#calendarData.canonicalHours, afterKey, newKey, newHour);
    else this.#calendarData.canonicalHours[newKey] = newHour;
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a canonical hour.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveCanonicalHour(_event, target) {
    const key = target.dataset.key;
    delete this.#calendarData.canonicalHours[key];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Update named days from form data.
   * @param {object} data - Form data
   * @private
   */
  #updateNamedDaysFromFormData(data) {
    if (!this.#calendarData.days) this.#calendarData.days = {};
    this.#calendarData.days.nameMode = data['days.nameMode'] || 'year-based';
    this.#calendarData.days.nameRepeat = !!data['days.nameRepeat'];
    const dKeys = new Set();
    for (const key of Object.keys(data)) {
      const match = key.match(/^days\.names\.([^.]+)\./);
      if (match) dKeys.add(match[1]);
    }
    const newNames = {};
    const usedNumbers = new Set();
    for (const dKey of dKeys) {
      let dayNumber = parseInt(data[`days.names.${dKey}.dayNumber`]) || 1;
      if (usedNumbers.has(dayNumber)) {
        let next = dayNumber + 1;
        while (usedNumbers.has(next)) next++;
        dayNumber = next;
      }
      usedNumbers.add(dayNumber);
      newNames[dKey] = { name: data[`days.names.${dKey}.name`] || '', abbreviation: data[`days.names.${dKey}.abbreviation`] || '', dayNumber };
    }
    this.#calendarData.days.names = newNames;
  }

  /**
   * Add a new named week.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddNamedWeek(_event, target) {
    if (!this.#calendarData.weeks) this.#calendarData.weeks = { type: 'year-based', repeat: false, names: {} };
    if (!this.#calendarData.weeks.names) this.#calendarData.weeks.names = {};
    const afterKey = target.dataset.key;
    const namesObj = this.#calendarData.weeks.names;
    const totalWeeks = Object.keys(namesObj).length;
    const existingNumbers = Object.values(namesObj)
      .map((w) => w.weekNumber)
      .filter((n) => n != null);
    const maxExisting = existingNumbers.length ? Math.max(...existingNumbers) : 0;
    const newKey = foundry.utils.randomID();
    const newWeek = {
      name: _loc('CALENDARIA.Editor.Default.WeekName', { num: totalWeeks + 1 }),
      abbreviation: '',
      weekNumber: maxExisting + 1
    };
    if (afterKey) this.#calendarData.weeks.names = this.#insertAfterKey(namesObj, afterKey, newKey, newWeek);
    else namesObj[newKey] = newWeek;
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a named week.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveNamedWeek(_event, target) {
    const key = target.dataset.key;
    delete this.#calendarData.weeks.names[key];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a new named day.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddNamedDay(_event, target) {
    if (!this.#calendarData.days) this.#calendarData.days = {};
    if (!this.#calendarData.days.names) this.#calendarData.days.names = {};
    const afterKey = target.dataset.key;
    const namesObj = this.#calendarData.days.names;
    const totalDays = Object.keys(namesObj).length;
    const existingNumbers = Object.values(namesObj)
      .map((d) => d.dayNumber)
      .filter((n) => n != null);
    const maxExisting = existingNumbers.length ? Math.max(...existingNumbers) : 0;
    const newKey = foundry.utils.randomID();
    const newDay = {
      name: _loc('CALENDARIA.Editor.Default.DayName', { num: totalDays + 1 }),
      abbreviation: '',
      dayNumber: maxExisting + 1
    };
    if (afterKey) this.#calendarData.days.names = this.#insertAfterKey(namesObj, afterKey, newKey, newDay);
    else namesObj[newKey] = newDay;
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a named day.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveNamedDay(_event, target) {
    const key = target.dataset.key;
    delete this.#calendarData.days.names[key];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a week-cycle row.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddCycleRow(_event, target) {
    if (!this.#calendarData.weeks) this.#calendarData.weeks = { type: 'year-based', repeat: false, names: {} };
    if (!this.#calendarData.weeks.cycle) this.#calendarData.weeks.cycle = {};
    const afterKey = target.dataset.key;
    const newKey = foundry.utils.randomID();
    const newRow = { name: '', days: {} };
    if (afterKey && afterKey !== 'null') this.#calendarData.weeks.cycle = this.#insertAfterKey(this.#calendarData.weeks.cycle, afterKey, newKey, newRow);
    else this.#calendarData.weeks.cycle[newKey] = newRow;
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a week-cycle row.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onRemoveCycleRow(_event, target) {
    delete this.#calendarData.weeks.cycle[target.dataset.key];
    this.#isDirty = true;
    this.render();
  }

  /**
   * Parse named years from form data.
   * @param {object} data - Form data
   */
  #updateNamedYearsFromFormData(data) {
    const indices = Object.keys(data)
      .filter((k) => k.startsWith('years.names.') && k.endsWith('.year'))
      .map((k) => parseInt(k.split('.')[2]));
    if (!indices.length) {
      this.#calendarData.years.names = [];
      return;
    }
    this.#calendarData.years.names = indices.sort((a, b) => a - b).map((idx) => ({ year: parseInt(data[`years.names.${idx}.year`]) || 0, name: data[`years.names.${idx}.name`] || '' }));
  }

  /**
   * Add a named year.
   * @param {Event} _event - Triggering event
   * @param {HTMLElement} target - Button element
   */
  static async #onAddNamedYear(_event, target) {
    if (!this.#calendarData.years.names) this.#calendarData.years.names = [];
    const afterIdx = parseInt(target.dataset.index) ?? this.#calendarData.years.names.length - 1;
    const insertIdx = afterIdx + 1;
    const yearZero = this.#calendarData.years.yearZero ?? 0;
    this.#calendarData.years.names.splice(insertIdx, 0, { year: yearZero, name: '' });
    this.#isDirty = true;
    this.render();
  }

  /**
   * Remove a named year.
   * @param {Event} _event - Triggering event
   * @param {HTMLElement} target - Button element
   */
  static async #onRemoveNamedYear(_event, target) {
    const idx = parseInt(target.dataset.index);
    this.#calendarData.years.names.splice(idx, 1);
    this.#isDirty = true;
    this.render();
  }

  /**
   * Add a new climate zone after the target key.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onAddZone(_event, target) {
    const afterKey = target.dataset.key;
    const templateOptions = getClimateTemplateOptions();
    const selectHtml = templateOptions.map((opt) => `<option value="${opt.value}">${_loc(opt.label)}</option>`).join('');
    const content = `
      <form>
        <div class="form-group">
          <label>${_loc('CALENDARIA.Editor.Weather.Zone.CopyFrom')}</label>
          <select name="template">${selectHtml}</select>
        </div>
        <div class="form-group">
          <label>${_loc('CALENDARIA.Editor.Weather.Zone.Name')}</label>
          <input type="text" name="name" placeholder="${_loc('CALENDARIA.Editor.Weather.Zone.Name')}">
        </div>
      </form>
    `;
    const result = await foundry.applications.api.DialogV2.prompt({
      classes: ['calendaria'],
      window: { title: 'CALENDARIA.Editor.Weather.Zone.Add' },
      content,
      ok: {
        callback: (_event, button, _dialog) => {
          const form = button.form;
          return { template: form.elements.template.value, name: form.elements.name.value };
        }
      }
    });
    if (!result) return;
    const seasonNames = Object.values(this.#calendarData.seasons?.values ?? {}).map((s) => s.name);
    if (!seasonNames.length) seasonNames.push('CALENDARIA.Season.Spring', 'CALENDARIA.Season.Summer', 'CALENDARIA.Season.Autumn', 'CALENDARIA.Season.Winter');
    const zoneConfig = result.template === 'custom' ? getBlankZoneConfig(seasonNames) : getDefaultZoneConfig(result.template, seasonNames);
    if (!zoneConfig) return;
    const baseId = result.name?.toLowerCase().replace(/\s+/g, '-') || result.template;
    let zoneId = baseId;
    let counter = 1;
    const existingIds = Object.values(this.#calendarData.weather?.zones ?? {}).map((z) => z.id);
    while (existingIds.includes(zoneId)) zoneId = `${baseId}-${counter++}`;
    zoneConfig.id = zoneId;
    zoneConfig.name = result.name || _loc(CLIMATE_ZONE_TEMPLATES[result.template]?.name || result.template);
    if (!this.#calendarData.weather) this.#calendarData.weather = { activeZone: null, zones: {} };
    if (!this.#calendarData.weather.zones) this.#calendarData.weather.zones = {};
    const zoneKey = foundry.utils.randomID();
    const isFirst = !Object.keys(this.#calendarData.weather.zones).length;
    if (afterKey) this.#calendarData.weather.zones = this.#insertAfterKey(this.#calendarData.weather.zones, afterKey, zoneKey, zoneConfig);
    else this.#calendarData.weather.zones[zoneKey] = zoneConfig;
    if (isFirst) this.#calendarData.weather.activeZone = zoneConfig.id;
    this.#isDirty = true;
    this.render();
  }

  /**
   * Edit a climate zone's weather configuration.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static #onEditZoneClimate(_event, target) {
    const zoneKey = target.dataset.key;
    const zone = this.#calendarData.weather?.zones?.[zoneKey];
    if (!zone) return;
    const seasonNames = Object.values(this.#calendarData.seasons?.values ?? {}).map((s) => s.name);
    const editor = this;
    ClimateEditor.open({
      mode: 'zone',
      data: zone,
      zoneKey,
      calendarId: this.#calendarId,
      calendarData: this.#calendarData,
      pendingAliases: this.#pendingPresetAliases,
      seasonNames,
      onSave: (result) => {
        zone.description = result.description;
        zone.brightnessMultiplier = result.brightnessMultiplier;
        zone.latitude = result.latitude;
        zone.shortestDay = result.shortestDay;
        zone.longestDay = result.longestDay;
        zone.environmentBase = result.environmentBase;
        zone.environmentDark = result.environmentDark;
        zone.temperatures = result.temperatures;
        zone.presets = result.presets;
        zone.seasonOverrides = result.seasonOverrides;
        zone.seasonAliases = result.seasonAliases;
        zone.windDirections = result.windDirections;
        zone.windSpeedRange = result.windSpeedRange;
        zone.colorShift = result.colorShift;
        zone.sunriseOverride = result.sunriseOverride;
        zone.sunsetOverride = result.sunsetOverride;
        editor.#isDirty = true;
        editor.render({ parts: ['weather'] });
      }
    });
  }

  /**
   * Duplicate a climate zone (copies presets, season overrides, and preset aliases).
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static #onDuplicateZone(_event, target) {
    const zoneKey = target.dataset.key;
    const zonesObj = this.#calendarData.weather?.zones ?? {};
    const sourceZone = zonesObj[zoneKey];
    if (!sourceZone) return;
    const cloned = foundry.utils.deepClone(sourceZone);
    const baseId = sourceZone.id || 'zone';
    const existingIds = Object.values(zonesObj).map((z) => z.id);
    let newId = `${baseId}-copy`;
    let counter = 2;
    while (existingIds.includes(newId)) newId = `${baseId}-copy-${counter++}`;
    cloned.id = newId;
    const sourceName = _loc(sourceZone.name || '') || sourceZone.name || '';
    cloned.name = _loc('CALENDARIA.Editor.CopyOfName', { name: sourceName });
    const newKey = foundry.utils.randomID();
    this.#calendarData.weather.zones = this.#insertAfterKey(zonesObj, zoneKey, newKey, cloned);
    const sourcePresetIds = Object.values(sourceZone.presets ?? {})
      .map((p) => p?.id)
      .filter(Boolean);
    const aliasMap = {};
    for (const presetId of sourcePresetIds) {
      const alias = this.#pendingPresetAliases?.[sourceZone.id]?.[presetId] ?? (this.#calendarId ? getPresetAlias(presetId, this.#calendarId, sourceZone.id) : null);
      if (alias) aliasMap[presetId] = alias;
    }
    if (Object.keys(aliasMap).length) {
      this.#pendingPresetAliases ??= {};
      this.#pendingPresetAliases[newId] = aliasMap;
    }
    this.#isDirty = true;
    this.render();
  }

  /**
   * Delete a climate zone.
   * @param {Event} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static async #onDeleteZone(_event, target) {
    const zoneKey = target.dataset.key;
    const zonesObj = this.#calendarData.weather?.zones ?? {};
    const zone = zonesObj[zoneKey];
    if (!zone) return;
    const confirm = await foundry.applications.api.DialogV2.confirm({
      classes: ['calendaria'],
      window: { title: 'CALENDARIA.Editor.Weather.Zone.Delete' },
      content: `<p>${_loc('CALENDARIA.Editor.Weather.Zone.DeleteConfirm', { name: zone.name })}</p>`,
      rejectClose: false
    });
    if (!confirm) return;
    const wasActive = this.#calendarData.weather.activeZone === zone.id;
    delete zonesObj[zoneKey];
    if (wasActive) {
      const firstRemaining = Object.values(zonesObj)[0];
      this.#calendarData.weather.activeZone = firstRemaining?.id ?? null;
    }
    this.#isDirty = true;
    this.render();
  }

  /**
   * Create a new blank calendar.
   */
  static async #onCreateNew() {
    if (!(await this.#confirmDiscard())) return;
    this.#initializeBlankCalendar();
    this.#calendarId = null;
    this.#isEditing = false;
    this.render();
  }

  /**
   * Open the Token Reference Dialog.
   * @param {PointerEvent} _event - Click event
   * @param {HTMLElement} target - Target element
   */
  static #onShowTokenReference(_event, target) {
    const contextType = target.dataset.contextType || 'all';
    TokenReferenceDialog.open({ contextType });
  }

  /**
   * Duplicate the currently loaded calendar.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onDuplicateCalendar(_event, _target) {
    if (!this.#calendarId) {
      ui.notifications.warn('CALENDARIA.Editor.SelectCalendarFirst', { localize: true });
      return;
    }
    if (!(await this.#confirmDiscard())) return;
    const calendar = CalendarManager.getCalendar(this.#calendarId);
    if (!calendar) {
      ui.notifications.error(_loc('CALENDARIA.Editor.CalendarNotFound', { id: this.#calendarId }));
      return;
    }
    const calendarName = _loc(calendar.name || this.#calendarId);
    this.#calendarData = calendar.toObject();
    preLocalizeCalendar(this.#calendarData);
    this.#calendarData.name = _loc('CALENDARIA.Editor.CopyOfName', { name: calendarName });
    if (!this.#calendarData.seasons) this.#calendarData.seasons = { values: {} };
    if (!this.#calendarData.eras) this.#calendarData.eras = {};
    if (!this.#calendarData.festivals) this.#calendarData.festivals = {};
    if (!this.#calendarData.moons) this.#calendarData.moons = {};
    if (this.#calendarData.metadata) {
      delete this.#calendarData.metadata.id;
      delete this.#calendarData.metadata.isCustom;
    }
    this.#calendarId = null;
    this.#isEditing = false;
    this.#isDirty = true;
    ui.notifications.info(_loc('CALENDARIA.Editor.Duplicated', { name: calendarName }));
    this.render();
  }

  /**
   * Save the calendar.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onSaveCalendar(_event, _target) {
    if (!this.#calendarData.name) {
      ui.notifications.error('CALENDARIA.Editor.Error.NameRequired', { localize: true });
      return;
    }
    const months = Object.values(this.#calendarData.months.values ?? {});
    if (months.length && months.every((month) => !(month.days > 0))) {
      ui.notifications.error('CALENDARIA.Editor.Error.MinOneDay', { localize: true });
      return;
    }
    const setActive = await this.#showSaveDialog();
    if (setActive === null) return;
    if (Object.keys(this.#calendarData.months.values ?? {}).length > 0) this.#calendarData.days.daysPerYear = this.#calculateDaysPerYear();
    try {
      let calendar;
      let calendarId;
      if (this.#isEditing && this.#calendarId) {
        if (isBundledCalendar(this.#calendarId) || CalendarManager.hasDefaultOverride(this.#calendarId)) calendar = await CalendarManager.saveDefaultOverride(this.#calendarId, this.#calendarData);
        else calendar = await CalendarManager.updateCustomCalendar(this.#calendarId, this.#calendarData);
        calendarId = this.#calendarId;
      } else {
        const id = this.#calendarData.metadata?.suggestedId || this.#calendarData.name.slugify({ strict: true });
        calendar = await CalendarManager.createCustomCalendar(id, this.#calendarData);
        if (!calendar) throw new Error(`Failed to create calendar: ${id}`);
        calendarId = calendar.metadata?.id;
        this.#calendarId = calendarId;
        this.#isEditing = true;
      }
      if (calendar) {
        this.#isDirty = false;
        if (calendarId && this.#savedMoonKeys) {
          const newKeys = Object.keys(this.#calendarData.moons ?? {});
          const mapping = this.#savedMoonKeys.map((k) => newKeys.indexOf(k));
          if (mapping.some((v, i) => v !== i)) await repairMoonIndexReferences(calendarId, mapping);
        }
        this.#savedMoonKeys = Object.keys(this.#calendarData.moons ?? {});
        if (calendarId && this.#savedSeasonKeys && calendarId === CalendarManager.getActiveCalendar()?.metadata?.id) await this.#repairSeasonTriggers();
        this.#savedSeasonKeys = Object.keys(this.#calendarData.seasons?.values ?? {});
        if (calendarId && this.#pendingFestivalWipe) await FestivalManager.deleteAllFestivalNotes(calendarId);
        this.#pendingFestivalWipe = false;
        if (calendarId) await FestivalManager.seedFestivalNotes(calendarId, calendar);
        ATLAS.log(3, `Checking for pending notes: ${this.#pendingNotes?.length || 0}, importerId: ${this.#pendingImporterId}, calendarId: ${calendarId}`);
        if (this.#pendingNotes?.length > 0 && this.#pendingImporterId && calendarId) {
          const importer = createImporter(this.#pendingImporterId);
          if (importer) {
            ATLAS.log(3, `Importing ${this.#pendingNotes.length} pending notes to calendar ${calendarId}`);
            const result = await importer.importNotes(this.#pendingNotes, { calendarId });
            if (result.count > 0) ui.notifications.info(_loc('CALENDARIA.Editor.NotesImported', { count: result.count }));
            if (result.errors?.length > 0) ATLAS.log(1, 'Note import errors:', result.errors);
            this.#pendingNotes = null;
          }
        }
        if (this.#pendingUndatedEvents?.length > 0 && this.#pendingImporterId && calendarId) {
          const importer = createImporter(this.#pendingImporterId);
          if (importer) {
            importer._undatedEvents = this.#pendingUndatedEvents;
            await importer.migrateUndatedEvents(this.#calendarData.name);
            this.#pendingUndatedEvents = null;
          }
        }
        if (this.#pendingCurrentDate && this.#pendingImporterId && calendarId) {
          const importer = createImporter(this.#pendingImporterId);
          if (importer) await importer.applyCurrentDate(this.#pendingCurrentDate, calendarId);
        }
        if (this.#pendingPresetAliases && calendarId) {
          for (const [zoneId, presets] of Object.entries(this.#pendingPresetAliases)) {
            for (const [presetId, alias] of Object.entries(presets)) {
              await setPresetAlias(presetId, alias, calendarId, zoneId);
            }
          }
          ATLAS.log(3, `Restored ${Object.keys(this.#pendingPresetAliases).length} zone preset aliases`);
          this.#pendingPresetAliases = null;
        }
        this.#pendingCurrentDate = null;
        this.#pendingImporterId = null;
        if (setActive && calendarId) {
          await CalendarManager.switchCalendar(calendarId);
          foundry.utils.debouncedReload();
        } else {
          CalendarManager.rerenderCalendarUIs();
        }
      }
    } catch (error) {
      ATLAS.log(1, 'Error saving calendar:', error);
      ui.notifications.error(_loc('CALENDARIA.Editor.SaveError', { error: error.message }));
    }
  }

  /**
   * Show save dialog with "Set as active calendar" option.
   * @returns {Promise<boolean|null>} True if set active, false if not, null if cancelled
   * @private
   */
  async #showSaveDialog() {
    const isGM = game.user.isGM;
    const activeCalendarId = CalendarRegistry.getActiveId();
    const isAlreadyActive = activeCalendarId === this.#calendarId;
    const showSetActiveOption = isGM && !isAlreadyActive;
    const content = `
      <p>${_loc('CALENDARIA.Editor.ConfirmSave')}</p>
      ${
        showSetActiveOption
          ? `<div class="form-group">
        <label class="checkbox">
          <input type="checkbox" name="setActive" ${this.#setActiveOnSave ? 'checked' : ''}>
          ${_loc('CALENDARIA.Editor.SetAsActive')}
        </label>
        <p class="hint">${_loc('CALENDARIA.Editor.SetAsActiveHint')}</p>
      </div>`
          : ''
      }
    `;
    return new Promise((resolve) => {
      foundry.applications.api.DialogV2.prompt({
        classes: ['calendaria'],
        window: { title: 'ATLAS.Common.Save' },
        content,
        ok: {
          label: 'ATLAS.Common.Save',
          icon: 'fas fa-save',
          callback: (_event, button, _dialog) => {
            const setActive = isGM ? (button.form.elements.setActive?.checked ?? false) : false;
            this.#setActiveOnSave = setActive;
            resolve(setActive);
          }
        },
        rejectClose: false
      }).then((result) => {
        if (result === undefined) resolve(null);
      });
    });
  }

  /**
   * Export the calendar as a JSON file.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static #onExportCalendar(_event, _target) {
    if (!this.#calendarData.name) {
      ui.notifications.error('CALENDARIA.Editor.Error.NameRequired', { localize: true });
      return;
    }
    const exportData = foundry.utils.deepClone(this.#calendarData);
    exportData.metadata = exportData.metadata || {};
    exportData.metadata.exportedFrom = 'calendaria';
    exportData.metadata.exportedAt = Date.now();
    exportData.metadata.version = game.modules.get('calendaria')?.version || '1.0.0';
    const activeCalendar = CalendarManager.getActiveCalendar();
    if (activeCalendar && this.#calendarId && CalendarRegistry.getActiveId() === this.#calendarId) {
      const { year, month, dayOfMonth } = activeCalendar.currentDate;
      exportData.currentDate = { year: year - (activeCalendar.years?.yearZero ?? 0), month, dayOfMonth };
    }
    if (this.#calendarId && exportData.weather?.zones) {
      const presetAliases = {};
      for (const zoneKey of Object.keys(exportData.weather.zones)) {
        const zone = exportData.weather.zones[zoneKey];
        if (!zone.presets) continue;
        const zoneId = zone.id || zoneKey;
        for (const presetId of Object.keys(zone.presets)) {
          const alias = getPresetAlias(presetId, this.#calendarId, zoneId);
          if (alias) {
            presetAliases[zoneId] ??= {};
            presetAliases[zoneId][presetId] = alias;
          }
        }
      }
      if (Object.keys(presetAliases).length) exportData.presetAliases = presetAliases;
    }
    if (this.#calendarId) {
      const notes = serializeNotes(this.#calendarId);
      if (notes.length) {
        exportData.notes = notes;
        ATLAS.log(3, `Included ${notes.length} calendar notes in export`);
      }
      const festivalSeeds = FestivalManager.buildFestivalSeedsFromNotes(this.#calendarId);
      const festivalCount = Object.keys(festivalSeeds).length;
      if (festivalCount) {
        exportData.festivals = { ...(exportData.festivals ?? {}), ...festivalSeeds };
        ATLAS.log(3, `Included ${festivalCount} festival seed${festivalCount === 1 ? '' : 's'} in export`);
      }
    }
    const filename = this.#calendarData.name
      .toLowerCase()
      .replace(/[^\da-z]+/g, '-')
      .replace(/^-|-$/g, '')
      .concat('.json');
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    ui.notifications.info(_loc('CALENDARIA.Editor.ExportSuccess', { name: this.#calendarData.name }));
  }

  /**
   * Reset the calendar to blank state.
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onResetCalendar(_event, _target) {
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      classes: ['calendaria'],
      window: { title: 'ATLAS.Common.Reset' },
      content: `<p>${_loc('CALENDARIA.Editor.ConfirmReset')}</p>`,
      yes: { label: 'ATLAS.Common.Reset', icon: 'fas fa-undo' },
      no: { label: 'ATLAS.Common.Cancel', icon: 'fas fa-times' },
      rejectClose: false
    });
    if (confirmed) {
      this.#initializeBlankCalendar();
      this.#pendingFestivalWipe = !!this.#calendarId;
      this.#isDirty = true;
      ui.notifications.info('CALENDARIA.Editor.ResetComplete', { localize: true });
      this.render();
    }
  }

  /**
   * Delete the calendar (custom) or reset to default (bundled with overrides).
   * @param {Event} _event - Click event
   * @param {HTMLElement} _target - Target element
   */
  static async #onDeleteCalendar(_event, _target) {
    if (!this.#calendarId || !this.#isEditing) {
      ui.notifications.info('CALENDARIA.Info.SaveBeforeDelete', { localize: true });
      return;
    }
    const isCustom = CalendarManager.isCustomCalendar(this.#calendarId);
    const hasOverride = CalendarManager.hasDefaultOverride(this.#calendarId);
    if (!isCustom && !hasOverride) {
      ui.notifications.info('CALENDARIA.Info.CannotDeleteBundled', { localize: true });
      return;
    }
    if (!isCustom && hasOverride) {
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        classes: ['calendaria'],
        window: { title: 'ATLAS.Common.ResetToDefault' },
        content: `<p>${_loc('CALENDARIA.Editor.ConfirmResetToDefault')}</p>`,
        yes: { label: 'ATLAS.Common.ResetToDefault', icon: 'fas fa-history', callback: () => true },
        no: { label: 'ATLAS.Common.Cancel', icon: 'fas fa-times' },
        rejectClose: false
      });
      if (!confirmed) return;
      await FestivalManager.deleteAllFestivalNotes(this.#calendarId);
      const reset = await CalendarManager.resetDefaultCalendar(this.#calendarId);
      if (reset) {
        ui.notifications.info('CALENDARIA.Info.CalendarResetToDefault', { localize: true });
        this.#loadExistingCalendar(this.#calendarId);
        this.render();
      }
      return;
    }
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      classes: ['calendaria'],
      window: { title: 'CALENDARIA.Common.DeleteCalendar' },
      content: `<p>${_loc('CALENDARIA.Editor.ConfirmDelete', { name: this.#calendarData.name })}</p>`,
      yes: { label: 'CALENDARIA.Common.DeleteCalendar', icon: 'fas fa-trash', callback: () => true },
      no: { label: 'ATLAS.Common.Cancel', icon: 'fas fa-times' },
      rejectClose: false
    });
    if (!confirmed) return;
    await FestivalManager.deleteAllFestivalNotes(this.#calendarId);
    if (CalendarRegistry.getActiveId() === this.#calendarId) {
      const switched = await CalendarManager.switchCalendar('gregorian');
      if (!switched) {
        ui.notifications.error('CALENDARIA.Error.CalendarDeleteFailed', { localize: true });
        return;
      }
    }
    const deleted = await CalendarManager.deleteCustomCalendar(this.#calendarId);
    if (deleted) {
      const activeCalendar = CalendarManager.getActiveCalendar();
      if (activeCalendar?.metadata?.id) {
        this.#calendarId = activeCalendar.metadata.id;
        this.#isEditing = true;
        this.#loadExistingCalendar(this.#calendarId);
      } else {
        this.#calendarId = null;
        this.#isEditing = false;
        this.#initializeBlankCalendar();
      }
      this.render();
    } else {
      ui.notifications.error('CALENDARIA.Error.CalendarDeleteFailed', { localize: true });
    }
  }

  /**
   * Remap season macro triggers after seasons were removed or reordered, dropping triggers for deleted seasons.
   * @private
   */
  async #repairSeasonTriggers() {
    const newKeys = Object.keys(this.#calendarData.seasons?.values ?? {});
    const mapping = this.#savedSeasonKeys.map((k) => newKeys.indexOf(k));
    if (!mapping.some((v, i) => v !== i)) return;
    const config = foundry.utils.deepClone(game.settings.get(MODULE.ID, SETTINGS.MACRO_TRIGGERS));
    if (!config.season?.length) return;
    config.season = config.season.filter((t) => t.seasonIndex === -1 || mapping[t.seasonIndex] >= 0).map((t) => (t.seasonIndex === -1 ? t : { ...t, seasonIndex: mapping[t.seasonIndex] }));
    await game.settings.set(MODULE.ID, SETTINGS.MACRO_TRIGGERS, config);
  }

  /**
   * Reindex ordinal values in a keyed object.
   * @param {object} obj - Keyed object to reindex
   * @private
   */
  #reindexObject(obj) {
    let idx = 0;
    for (const key of Object.keys(obj)) obj[key].ordinal = ++idx;
  }

  /**
   * Swap two adjacent entries in a keyed object, preserving insertion order.
   * @param {object} obj - Keyed object
   * @param {string} keyA - First key to swap
   * @param {string} keyB - Second key to swap
   * @returns {object} New object with swapped entries
   * @private
   */
  #swapObjectEntries(obj, keyA, keyB) {
    const entries = Object.entries(obj);
    const idxA = entries.findIndex(([k]) => k === keyA);
    const idxB = entries.findIndex(([k]) => k === keyB);
    if (idxA < 0 || idxB < 0) return obj;
    [entries[idxA], entries[idxB]] = [entries[idxB], entries[idxA]];
    return Object.fromEntries(entries);
  }

  /**
   * Insert a new entry into a keyed object after the given key.
   * @param {object} obj - Keyed object
   * @param {string} afterKey - Key to insert after
   * @param {string} newKey - New entry key
   * @param {*} newValue - New entry value
   * @returns {object} New object with inserted entry
   * @private
   */
  #insertAfterKey(obj, afterKey, newKey, newValue) {
    const entries = Object.entries(obj);
    const idx = entries.findIndex(([k]) => k === afterKey);
    entries.splice(idx + 1, 0, [newKey, newValue]);
    return Object.fromEntries(entries);
  }

  /**
   * Open the calendar builder to create a new calendar.
   * @returns {CalendarEditor} The rendered calendar editor instance
   */
  static createNew() {
    return new CalendarEditor().render(true);
  }

  /**
   * Open the calendar builder to edit an existing calendar.
   * @param {string} calendarId - Calendar ID to edit
   * @returns {CalendarEditor} The rendered calendar editor instance
   */
  static edit(calendarId) {
    return new CalendarEditor({ calendarId }).render(true);
  }

  /**
   * Open the calendar builder with pre-loaded data (e.g., from importer).
   * @param {object} data - Calendar data to load
   * @param {object} [options] - Additional options
   * @param {string} [options.suggestedId] - Suggested ID for the calendar
   * @returns {CalendarEditor} The rendered calendar editor instance
   */
  static createFromData(data, options = {}) {
    return new CalendarEditor({ initialData: data, suggestedId: options.suggestedId }).render(true);
  }
}
