import { CalendarManager } from '../calendar/_module.mjs';
import { HOOKS, MODULE, TEMPLATES } from '../constants.mjs';
import { NoteManager, compareDates, daysBetween, generateRandomOccurrences, getCurrentDate, isRecurringMatch, isPresetDefaultMacro, needsRandomRegeneration } from '../notes/_module.mjs';
import { WeatherManager } from '../weather/_module.mjs';

/**
 * Event Scheduler class that monitors time changes and triggers event notifications.
 */
export default class EventScheduler {
  /** @type {object | null} Last processed date components */
  static #lastDate = null;

  /** @type {Set<string>} Set of event IDs that have been triggered today (prevents duplicate notifications) */
  static #triggeredToday = new Set();

  /** @type {boolean} Flag to skip event triggers on next update (for timepoint jumps) */
  static #skipNext = false;

  /** Skip event triggers on the next time update. */
  static skipNext() {
    this.#skipNext = true;
  }

  /**
   * Initialize the event scheduler.
   * @returns {void}
   */
  static initialize() {
    this.#lastDate = getCurrentDate();
    ATLAS.log(3, 'Event Scheduler initialized');
  }

  /**
   * Handle world time updates.
   * @param {number} _worldTime - The new world time in seconds
   * @param {number} _delta - The time delta in seconds
   * @returns {void}
   */
  static async onUpdateWorldTime(_worldTime, _delta) {
    if (!ATLAS.isPrimaryGM) return;
    if (this.#skipNext) {
      this.#skipNext = false;
      this.#lastDate = getCurrentDate();
      ATLAS.log(3, 'Skipping event triggers (timepoint jump)');
      return;
    }
    const currentDate = getCurrentDate();
    if (!currentDate) return;
    if (!NoteManager.isInitialized()) return;
    const dateChanged = this.#lastDate && this.#hasDateChanged(this.#lastDate, currentDate);
    if (dateChanged) {
      this.#triggeredToday.clear();
      this.#updateMultiDayEventProgress(currentDate);
      this.#checkRandomEventRegeneration(currentDate);
      await WeatherManager.whenDayChangeSettled();
    }
    if (this.#lastDate) await this.#checkEventTriggers(this.#lastDate, currentDate);
    this.#lastDate = { ...currentDate };
  }

  /**
   * Check if any events should trigger based on time change.
   * @param {object} previousDate - Previous date components
   * @param {object} currentDate - Current date components
   * @private
   */
  static async #checkEventTriggers(previousDate, currentDate) {
    const allNotes = NoteManager.getAllNotes();
    for (const note of allNotes) {
      if (this.#triggeredToday.has(note.id)) continue;
      if (this.#shouldTrigger(note, previousDate, currentDate)) {
        this.#triggeredToday.add(note.id);
        await this.#triggerEvent(note, currentDate);
      }
    }
  }

  /**
   * Determine if a note should trigger based on time crossing its start time.
   * @param {object} note - The note stub
   * @param {object} previousDate - Previous date components
   * @param {object} currentDate - Current date components
   * @returns {boolean} True if the note should trigger
   * @private
   */
  static #shouldTrigger(note, previousDate, currentDate) {
    if (!previousDate || !currentDate) return false;
    const startDate = note.flagData.startDate;
    if (!startDate) return false;
    const tree = note.flagData.conditionTree;
    const recurring = (note.flagData.repeat && note.flagData.repeat !== 'never') || tree?.children?.length > 0 || (tree?.type === 'condition' && !!tree.field);
    const eventDay = recurring ? currentDate : startDate;
    const eventStart = {
      year: eventDay.year,
      month: eventDay.month,
      dayOfMonth: eventDay.dayOfMonth,
      hour: note.flagData.allDay ? 0 : (startDate.hour ?? 0),
      minute: note.flagData.allDay ? 0 : (startDate.minute ?? 0)
    };
    if (this.#compareDateTimes(previousDate, eventStart) >= 0 || this.#compareDateTimes(currentDate, eventStart) < 0) return false;
    return !recurring || isRecurringMatch({ ...note.flagData, hasDuration: false }, currentDate);
  }

  /**
   * Compare two date-time objects.
   * @param {object} a - First date-time
   * @param {object} b - Second date-time
   * @returns {number} -1 if a < b, 0 if equal, 1 if a > b
   * @private
   */
  static #compareDateTimes(a, b) {
    if (a.year !== b.year) return a.year < b.year ? -1 : 1;
    if (a.month !== b.month) return a.month < b.month ? -1 : 1;
    if (a.dayOfMonth !== b.dayOfMonth) return a.dayOfMonth < b.dayOfMonth ? -1 : 1;
    const aHour = a.hour ?? 0;
    const bHour = b.hour ?? 0;
    if (aHour !== bHour) return aHour < bHour ? -1 : 1;
    const aMinute = a.minute ?? 0;
    const bMinute = b.minute ?? 0;
    if (aMinute !== bMinute) return aMinute < bMinute ? -1 : 1;
    return 0;
  }

  /**
   * Trigger an event — chat announcement, Hook, and macro.
   * @param {object} note - The note stub
   * @param {object} currentDate - Current date components
   * @private
   */
  static async #triggerEvent(note, currentDate) {
    ATLAS.log(3, `Triggering event: ${note.name}`);
    if (!note.flagData.silent) this.#sendChatAnnouncement(note);
    Hooks.callAll(HOOKS.EVENT_TRIGGERED, { id: note.id, name: note.name, flagData: note.flagData, currentDate });
    await this.#executeMacro(note);
  }

  /**
   * Execute the macro attached to a note.
   * @param {object} note - The note stub
   * @param {object} [context] - Additional context to pass to the macro
   * @private
   */
  static async #executeMacro(note, context = {}) {
    const macroId = note.flagData.macro;
    if (!macroId) return;
    const macro = game.macros.get(macroId);
    if (!macro) return;
    const author = note.flagData.author?._id ? game.users.get(note.flagData.author._id) : null;
    if (author && !author.isGM && !macro.canUserExecute(author) && !isPresetDefaultMacro(macroId)) {
      ATLAS.log(2, `Skipping macro for event ${note.name}: author ${author.name} lacks permission to execute ${macro.name}`);
      return;
    }
    ATLAS.log(3, `Executing macro for event ${note.name}: ${macro.name}`);
    const scope = { event: { id: note.id, name: note.name, flagData: note.flagData }, ...context };
    await macro.execute(scope);
  }

  /**
   * Send a chat announcement for an event.
   * @param {object} note - The note stub
   * @private
   */
  static async #sendChatAnnouncement(note) {
    const calendar = CalendarManager.getActiveCalendar();
    const flagData = note.flagData;
    const fullNote = NoteManager.getFullNote(note.id);
    const noteContent = fullNote?.text?.content || '';
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = noteContent;
    let plainContent = tempDiv.textContent || tempDiv.innerText || '';
    plainContent = plainContent.trim();
    if (plainContent.length > 140) plainContent = `${plainContent.substring(0, 140).trim()}…`;
    const dateRange = this.#formatDateRange(calendar, flagData);
    const color = flagData.color || '#4a9eff';
    let iconHtml;
    if (flagData.icon) {
      if (flagData.icon.startsWith('fa') || flagData.iconType === 'fontawesome') iconHtml = `<i class="${flagData.icon}"></i>`;
      else iconHtml = `<img src="${flagData.icon}" alt="" style="width: 1.5rem; height: 1.5rem; object-fit: contain;" />`;
    } else {
      iconHtml = '<i class="fas fa-calendar"></i>';
    }
    const content = await foundry.applications.handlebars.renderTemplate(TEMPLATES.PARTIALS.CHAT_ANNOUNCEMENT, {
      dateRange,
      content: plainContent,
      noteId: note.id,
      journalId: note.journalId,
      iconHtml
    });
    let whisper = [];
    if (flagData.visibility && flagData.visibility !== 'visible') whisper = game.users.filter((u) => u.isGM).map((u) => u.id);
    await ChatMessage.create({
      content,
      whisper,
      speaker: { alias: note.name },
      flavor: `<span style="color: ${color};">${iconHtml}</span> ${_loc('CALENDARIA.Event.CalendarEvent')}`,
      flags: { [MODULE.ID]: { isAnnouncement: true, noteId: note.id, journalId: note.journalId } }
    });
    ATLAS.log(3, `Chat announcement sent for event: ${note.name}`, { visibility: flagData.visibility });
  }

  /**
   * Format date range for display.
   * @param {object} calendar - The active calendar
   * @param {object} flagData - Note flag data
   * @returns {string} Formatted date range
   * @private
   */
  static #formatDateRange(calendar, flagData) {
    if (!calendar || !flagData.startDate) return '';
    const formatDate = (date) => {
      const monthData = calendar.monthsArray?.[date.month];
      const monthName = monthData?.name ? _loc(monthData.name) : `Month ${date.month + 1}`;
      return `${(date.dayOfMonth ?? 0) + 1} ${monthName}, ${date.year}`;
    };
    const formatTime = (date) => {
      if (flagData.allDay) return '';
      const hour = String(date.hour ?? 0).padStart(2, '0');
      const minute = String(date.minute ?? 0).padStart(2, '0');
      return ` ${_loc('CALENDARIA.Event.AtTime', { time: `${hour}:${minute}` })}`;
    };
    let result = formatDate(flagData.startDate) + formatTime(flagData.startDate);
    if (flagData.endDate && flagData.endDate.year) {
      const startKey = `${flagData.startDate.year}-${flagData.startDate.month}-${flagData.startDate.dayOfMonth}`;
      const endKey = `${flagData.endDate.year}-${flagData.endDate.month}-${flagData.endDate.dayOfMonth}`;
      if (startKey !== endKey) {
        result += ` — ${formatDate(flagData.endDate)}`;
        if (!flagData.allDay && flagData.endDate.hour !== undefined) result += formatTime(flagData.endDate);
      }
    }
    if (flagData.allDay) result += ` ${_loc('CALENDARIA.Event.AllDay')}`;
    return result;
  }

  /**
   * Check and regenerate random event occurrences when approaching year end.
   * @param {object} currentDate - Current date components
   * @private
   */
  static async #checkRandomEventRegeneration(currentDate) {
    const calendar = CalendarManager.getActiveCalendar();
    if (!calendar?.monthsArray) return;
    const allNotes = NoteManager.getAllNotes();
    for (const note of allNotes) {
      if (note.flagData.repeat !== 'random') continue;
      const fullNote = NoteManager.getFullNote(note.id);
      if (!fullNote) continue;
      const cachedData = fullNote.getFlag(MODULE.ID, 'randomOccurrences');
      if (!needsRandomRegeneration(cachedData)) continue;
      const currentYear = currentDate.year;
      const targetYear = cachedData?.year >= currentYear ? currentYear + 1 : currentYear;
      const noteData = { startDate: fullNote.system.startDate, randomConfig: fullNote.system.randomConfig, repeatEndDate: fullNote.system.repeatEndDate };
      const occurrences = generateRandomOccurrences(noteData, targetYear);
      await fullNote.setFlag(MODULE.ID, 'randomOccurrences', { year: targetYear, generatedAt: Date.now(), occurrences });
      ATLAS.log(3, `Auto-regenerated ${occurrences.length} random occurrences for ${fullNote.name} until year ${targetYear}`);
    }
  }

  /**
   * Check if the date has changed (day/month/year).
   * @param {object} previous - Previous date
   * @param {object} current - Current date
   * @returns {boolean} True if date changed
   * @private
   */
  static #hasDateChanged(previous, current) {
    return previous.year !== current.year || previous.month !== current.month || previous.dayOfMonth !== current.dayOfMonth;
  }

  /**
   * Update progress for multi-day events.
   * @param {object} currentDate - Current date components
   * @private
   */
  static #updateMultiDayEventProgress(currentDate) {
    const notes = NoteManager.getAllNotes();
    for (const note of notes) {
      if (note.flagData.silent) continue;
      const progress = this.#getMultiDayProgress(note, currentDate);
      if (!progress) continue;
      this.#showProgressNotification(note, progress);
    }
  }

  /**
   * Calculate progress for a multi-day event.
   * @param {object} note - The note stub
   * @param {object} currentDate - Current date
   * @returns {object | null} Progress info or null if not a multi-day event in progress
   * @private
   */
  static #getMultiDayProgress(note, currentDate) {
    const startDate = note.flagData.startDate;
    const endDate = note.flagData.endDate;
    if (!startDate || !endDate) return null;
    const start = { year: startDate.year, month: startDate.month, dayOfMonth: startDate.dayOfMonth };
    const end = { year: endDate.year, month: endDate.month, dayOfMonth: endDate.dayOfMonth };
    const current = { year: currentDate.year, month: currentDate.month, dayOfMonth: currentDate.dayOfMonth };
    if (compareDates(current, start) < 0 || compareDates(current, end) > 0) return null;
    const totalDays = daysBetween(start, end) + 1;
    const currentDay = daysBetween(start, current) + 1;
    if (totalDays <= 1) return null;
    return { currentDay, totalDays, percentage: Math.round((currentDay / totalDays) * 100), isFirstDay: currentDay === 1, isLastDay: currentDay === totalDays };
  }

  /**
   * Show or update a progress notification for a multi-day event.
   * @param {object} note - The note stub
   * @param {object} progress - Progress info
   * @private
   */
  static #showProgressNotification(note, progress) {
    ATLAS.log(3, `Multi-day progress: ${note.name} — day ${progress.currentDay}/${progress.totalDays}`);
    Hooks.callAll(HOOKS.EVENT_DAY_CHANGED, { id: note.id, name: note.name, progress });
    this.#executeMacro(note, { trigger: 'multiDayProgress', progress });
  }
}
