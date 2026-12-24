import { CalendarManager } from '../calendar/_module.mjs';
import { getAllPresets, NoteManager } from '../notes/_module.mjs';

/**
 * Offer Calendaria note categories as selectable Item Piles merchant holidays.
 * @param {object[]} holidays - Holiday definitions ({ id, label }) the hook collects
 * @returns {void}
 */
export function onItemPilesGetHolidays(holidays) {
  for (const preset of getAllPresets()) {
    holidays.push({ id: preset.id, label: preset.label });
  }
}

/**
 * Report note categories that occur within an Item Piles time range.
 * @param {object} query - Item Piles query with { startDate, endDate } time components
 * @param {Set<string>} active - Active holiday ids the hook collects
 * @returns {void}
 */
export function onItemPilesGetActiveHolidays(query, active) {
  const yearZero = CalendarManager.getActiveCalendar()?.years?.yearZero ?? 0;
  const toNoteDate = ({ year, month, dayOfMonth }) => ({ year: year + yearZero, month, dayOfMonth });
  for (const note of NoteManager.getNotesInRange(toNoteDate(query.startDate), toNoteDate(query.endDate), null, true)) {
    for (const category of note.flagData.categories ?? []) active.add(category);
  }
}
