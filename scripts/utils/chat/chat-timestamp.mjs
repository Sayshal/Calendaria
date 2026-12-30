import { CalendarManager } from '../../calendar/_module.mjs';
import { MODULE, SETTINGS } from '../../constants.mjs';
import { NoteManager } from '../../notes/_module.mjs';
import { formatForLocation, hasMoonIconMarkers, renderMoonIcons } from '../formatting/format-utils.mjs';

const ChatLog = foundry.applications.sidebar.tabs.ChatLog;

/** Detached element for comparing moon icon markup as the browser serializes it */
const iconTemplate = document.createElement('template');

/** @type {WeakMap<ChatMessage, {minutes: number, text: string}>} Relative time last formatted for a message */
const relativeTimes = new WeakMap();

/**
 * Get the calendar timestamp banner for a chat message, creating it if missing.
 * @param {HTMLElement} li - The chat message <li> element
 * @returns {HTMLElement} The banner element
 */
function getOrCreateBanner(li) {
  let banner = li.querySelector('.cal-timestamp-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.className = 'cal-timestamp-banner';
    li.append(banner);
  }
  return banner;
}

/**
 * Write text into an element only when it differs, since any write makes the browser restyle the chat log.
 * @param {HTMLElement} element - The element to update
 * @param {string} text - The text to show
 */
function setText(element, text) {
  if (element.childElementCount || element.textContent !== text) element.textContent = text;
}

/**
 * Write a formatted date into an element when it differs, rendering moon icons when present.
 * @param {HTMLElement} element - The element to update
 * @param {string} formattedDate - Pre-formatted date string, possibly containing moon icon markers
 */
function setDateContent(element, formattedDate) {
  if (!hasMoonIconMarkers(formattedDate)) {
    setText(element, formattedDate);
    return;
  }
  iconTemplate.innerHTML = renderMoonIcons(formattedDate);
  if (element.innerHTML !== iconTemplate.innerHTML) element.innerHTML = iconTemplate.innerHTML;
}

/**
 * Get the relative time of a message, formatting it again only once its age in minutes changes.
 * @param {ChatMessage} message - The chat message
 * @returns {string} Relative time, such as "5m ago"
 */
function getRelativeTime(message) {
  const minutes = Math.floor((Date.now() - message.timestamp) / 60000);
  const last = relativeTimes.get(message);
  if (minutes > 0 && last?.minutes === minutes) return last.text;
  const text = foundry.utils.timeSince(message.timestamp);
  relativeTimes.set(message, { minutes, text });
  return text;
}

/**
 * Write the date and relative time of a rendered message for the given mode.
 * @param {HTMLElement} li - The chat message <li> element
 * @param {ChatMessage} message - The chat message
 * @param {string} mode - Timestamp mode, either replace or augment
 * @param {string} [formattedDate] - Formatted world date, empty when the message has none
 */
function applyTimestamp(li, message, mode, formattedDate) {
  const stamp = li.querySelector('.message-timestamp');
  if (!stamp) return;
  const relativeTime = getRelativeTime(message);
  if (formattedDate && mode === 'replace') {
    setDateContent(stamp, formattedDate);
    if (message.timestamp && stamp.dataset.tooltip !== relativeTime) stamp.dataset.tooltip = relativeTime;
    return;
  }
  setText(stamp, relativeTime);
  if (formattedDate) setDateContent(getOrCreateBanner(li), formattedDate);
  else li.querySelector('.cal-timestamp-banner')?.remove();
}

/**
 * Hook handler for preCreateChatMessage.
 * @param {ChatMessage} message - The chat message being created
 * @param {object} _data - The creation data
 * @param {object} _options - Creation options
 * @param {string} _userId - The creating user's ID
 */
export function onPreCreateChatMessage(message, _data, _options, _userId) {
  const mode = game.settings.get(MODULE.ID, SETTINGS.CHAT_TIMESTAMP_MODE);
  if (mode === 'disabled') return;
  const worldTime = game.time.worldTime;
  message.updateSource({ [`flags.${MODULE.ID}.worldTime`]: worldTime });
}

/**
 * Hook handler for renderChatMessageHTML.
 * @param {ChatMessage} message - The chat message document
 * @param {HTMLElement} html - The rendered HTML element
 * @param {object} _context - Render context
 */
export function onRenderChatMessageHTML(message, html, _context) {
  const mode = game.settings.get(MODULE.ID, SETTINGS.CHAT_TIMESTAMP_MODE);
  if (mode === 'disabled') return;
  const worldTime = message.flags?.[MODULE.ID]?.worldTime;
  if (worldTime === undefined) return;
  applyTimestamp(html, message, mode, formatWorldTime(worldTime));
}

/**
 * Override ChatLog.prototype.updateTimestamps
 */
export function overrideChatLogTimestamps() {
  const originalUpdateTimestamps = ChatLog.prototype.updateTimestamps;
  ChatLog.prototype.updateTimestamps = function () {
    const mode = game.settings.get(MODULE.ID, SETTINGS.CHAT_TIMESTAMP_MODE);
    if (mode === 'disabled') return originalUpdateTimestamps.call(this);
    const formatted = new Map();
    for (const li of document.querySelectorAll('.chat-message[data-message-id]')) {
      const message = game.messages.get(li.dataset.messageId);
      if (!message?.timestamp) continue;
      const worldTime = message.flags?.[MODULE.ID]?.worldTime;
      if (worldTime !== undefined && !formatted.has(worldTime)) formatted.set(worldTime, formatWorldTime(worldTime));
      applyTimestamp(li, message, mode, formatted.get(worldTime));
    }
  };
}

/**
 * Remove the module's timestamps from rendered messages and write them again for the current mode.
 */
export function refreshChatTimestamps() {
  for (const banner of document.querySelectorAll('.cal-timestamp-banner')) banner.remove();
  for (const li of document.querySelectorAll('.chat-message[data-message-id]')) {
    if (game.messages.get(li.dataset.messageId)?.flags?.[MODULE.ID]?.worldTime === undefined) continue;
    li.querySelector('.message-timestamp')?.removeAttribute('data-tooltip');
  }
  ui.chat?.updateTimestamps();
}

/**
 * Format world time to a readable date string using display format settings.
 * @param {number} worldTime - The world time in seconds
 * @returns {string} Formatted date string
 */
function formatWorldTime(worldTime) {
  const calendar = CalendarManager.getActiveCalendar();
  if (!calendar) return '';
  const components = calendar.timeToComponents(worldTime);
  const yearZero = calendar.years?.yearZero ?? 0;
  const parts = { ...components, year: components.year + yearZero, dayOfMonth: components.dayOfMonth ?? 0 };
  return formatForLocation(calendar, parts, 'chatTimestamp');
}

/**
 * Handle renderChatMessage hook for calendar announcements and reminders.
 * @param {object} message - The chat message document
 * @param {HTMLElement} html - The rendered HTML element
 * @param {object} _context - Render context
 */
export function onRenderAnnouncementMessage(message, html, _context) {
  const flags = message.flags?.[MODULE.ID];
  if (!flags?.isAnnouncement && !flags?.isReminder) return;
  const openLink = html.querySelector('.open-note');
  if (!openLink) return;
  openLink.addEventListener('click', async (event) => {
    event.preventDefault();
    const noteId = openLink.dataset.noteId || flags?.noteId;
    const journalId = openLink.dataset.journalId || flags?.journalId;
    if (!noteId) return;
    const page = NoteManager.getFullNote(noteId);
    if (page) {
      page.sheet.render(true, { mode: 'view' });
    } else if (journalId) {
      const journal = game.journal.get(journalId);
      if (journal) journal.sheet.render(true, { pageId: noteId });
    }
  });
}
