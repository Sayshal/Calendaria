import { CalendarManager } from '../../calendar/_module.mjs';
import { HOOKS, MODULE, SETTINGS, SOCKET_TYPES, TEMPLATES } from '../../constants.mjs';
import { TimeClock, getTimeIncrements } from '../../time/_module.mjs';
import {
  CalendariaSocket,
  buildDetachMenuItems,
  buildOpenAppsMenuItem,
  canChangeDateTime,
  canViewTimeKeeper,
  checkStickyZones,
  cleanupSnapIndicator,
  finalizeDrag,
  formatForLocation,
  getDisplayFormat,
  getRestorePosition,
  getSidebarBuffer,
  hasMoonIconMarkers,
  isCombatBlocked,
  registerForZoneUpdates,
  renderMoonIcons,
  restorePinnedState,
  unpinFromZone,
  unregisterFromZoneUpdates,
  unwatchHotbarShift,
  usesDomParenting,
  warnShowToAll,
  watchHotbarShift
} from '../../utils/_module.mjs';
import { CinematicOverlay, SettingsPanel } from '../_module.mjs';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Compact HUD for controlling game time.
 */
export class TimeKeeper extends HandlebarsApplicationMixin(ApplicationV2) {
  /** @type {number|null} Hook ID for visual tick */
  #timeHookId = null;

  /** @type {number|null} Hook ID for world time updated */
  #worldTimeHookId = null;

  /** @type {number|null} Hook ID for clock state changes */
  #clockHookId = null;

  /** @type {number|null} Hook ID for display format changes */
  #formatsHookId = null;

  /** @type {object|null} Currently active sticky zone during drag */
  #activeSnapZone = null;

  /** @type {string|null} ID of zone HUD is currently snapped to */
  #snappedZoneId = null;

  /** @type {boolean} Whether position dragging is locked */
  #stickyPosition = false;

  /** @type {boolean} Whether the controls tray is pinned open */
  #stickyTray = false;

  /** @type {Function|null} Debounced viewport resize handler */
  #resizeHandler = null;

  /** @override */
  static DEFAULT_OPTIONS = {
    id: 'calendaria-timekeeper',
    classes: ['calendaria', 'time-keeper'],
    position: { width: 200, height: 'auto', zIndex: 100 },
    window: { frame: false, positioned: true, title: 'CALENDARIA.Common.TimeKeeper' },
    actions: {
      dec2: TimeKeeper.#onDec2,
      dec1: TimeKeeper.#onDec1,
      inc1: TimeKeeper.#onInc1,
      inc2: TimeKeeper.#onInc2,
      toggle: TimeKeeper.#onToggle
    }
  };

  /** @override */
  static PARTS = { main: { template: TEMPLATES.TIME_KEEPER } };

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const calendar = game.time?.calendar;
    const isMonthless = calendar?.isMonthless ?? false;
    const stickyIncrement = (game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_STICKY_STATES) || {}).increment;
    const appSettings = TimeClock.getAppSettings('time-keeper');
    if (stickyIncrement && stickyIncrement !== appSettings.incrementKey) TimeClock.setAppIncrement('time-keeper', stickyIncrement);
    context.increments = Object.entries(getTimeIncrements())
      .filter(([key]) => !isMonthless || key !== 'month')
      .map(([key, seconds]) => ({ key, label: this.#formatIncrementLabel(key), seconds, selected: key === appSettings.incrementKey }));
    context.running = TimeClock.running;
    context.clockDisabled = TimeClock.disabled;
    context.clockLocked = TimeClock.locked || TimeClock.disabled;
    context.isGM = game.user.isGM;
    context.canChangeDateTime = canChangeDateTime();
    const rawTime = this.#formatTime();
    const rawDate = this.#formatDate();
    context.currentTime = hasMoonIconMarkers(rawTime) ? renderMoonIcons(rawTime) : rawTime;
    context.currentDate = hasMoonIconMarkers(rawDate) ? renderMoonIcons(rawDate) : rawDate;
    const dateFormat = getDisplayFormat('timekeeperDate');
    context.showDate = dateFormat !== 'off';
    const tooltips = this.#getJumpTooltips();
    context.dec2Tooltip = tooltips.dec2Tooltip;
    context.dec1Tooltip = tooltips.dec1Tooltip;
    context.inc1Tooltip = tooltips.inc1Tooltip;
    context.inc2Tooltip = tooltips.inc2Tooltip;
    context.showDec2 = tooltips.dec2 !== null;
    context.showDec1 = tooltips.dec1 !== null;
    context.showInc1 = tooltips.inc1 !== null;
    context.showInc2 = tooltips.inc2 !== null;
    return context;
  }

  /** @override */
  _onRender(context, options) {
    super._onRender(context, options);
    const stickyStates = game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_STICKY_STATES) || {};
    this.#stickyPosition = stickyStates.position ?? false;
    this.#stickyTray = stickyStates.tray ?? false;
    this.element.classList.toggle('sticky-tray', this.#stickyTray);
    if (options.isFirstRender) {
      this.#restorePosition();
      this.#resizeHandler = foundry.utils.debounce(() => requestAnimationFrame(() => this.#onViewportResize()), 200);
      window.addEventListener('resize', this.#resizeHandler);
      watchHotbarShift(this, () => this.#onViewportResize());
    }
    this.#enableDragging();
    const incrementSelect = this.element.querySelector('[data-action="increment"]');
    incrementSelect?.addEventListener('change', async (e) => {
      TimeClock.setAppIncrement('time-keeper', e.target.value);
      await this.#saveStickyStates({ increment: e.target.value });
      this.render();
    });
    if (incrementSelect && canChangeDateTime()) {
      incrementSelect.addEventListener(
        'wheel',
        async (event) => {
          event.preventDefault();
          const incrementKeys = Array.from(incrementSelect.options, (option) => option.value);
          const currentKey = TimeClock.getAppSettings('time-keeper').incrementKey || 'minute';
          const currentIndex = incrementKeys.indexOf(currentKey);
          if (currentIndex === -1) return;
          const direction = event.deltaY < 0 ? -1 : 1;
          const newIndex = Math.max(0, Math.min(incrementKeys.length - 1, currentIndex + direction));
          if (newIndex === currentIndex) return;
          const newKey = incrementKeys[newIndex];
          TimeClock.setAppIncrement('time-keeper', newKey);
          await this.#saveStickyStates({ increment: newKey });
          this.render();
        },
        { passive: false }
      );
    }
    if (!this.#clockHookId) this.#clockHookId = Hooks.on(HOOKS.CLOCK_START_STOP, this.#onClockStateChange.bind(this));
    if (!this.#timeHookId) this.#timeHookId = Hooks.on(HOOKS.VISUAL_TICK, this.#onVisualTick.bind(this));
    if (!this.#worldTimeHookId) this.#worldTimeHookId = Hooks.on(HOOKS.WORLD_TIME_UPDATED, this.#onVisualTick.bind(this));
    if (!this.#formatsHookId) this.#formatsHookId = Hooks.on(HOOKS.DISPLAY_FORMATS_CHANGED, () => this.render());
    const container = this.element.querySelector('.content');
    container?.addEventListener('contextmenu', (e) => {
      if (e.target.closest('#context-menu')) return;
      e.preventDefault();
      ui.context?.close({ animate: false });
      const menu = new foundry.applications.ux.ContextMenu.implementation(this.element, '.content', this.#getContextMenuItems(), { fixed: true, jQuery: false });
      menu._onActivate(e);
    });
  }

  /**
   * Restore saved position from settings.
   */
  #restorePosition() {
    const savedPos = game.settings.get(MODULE.ID, SETTINGS.TIME_KEEPER_POSITION);
    if (savedPos && typeof savedPos.top === 'number' && typeof savedPos.left === 'number') {
      this.#snappedZoneId = savedPos.zoneId || null;
      if (this.#snappedZoneId && restorePinnedState(this.element, this.#snappedZoneId)) {
        registerForZoneUpdates(this, this.#snappedZoneId);
        return;
      }
      if (this.#snappedZoneId) {
        const rect = this.element.getBoundingClientRect();
        const zonePos = getRestorePosition(this.#snappedZoneId, rect.width, rect.height);
        if (zonePos) {
          this.setPosition({ left: zonePos.left, top: zonePos.top });
          registerForZoneUpdates(this, this.#snappedZoneId);
          return;
        }
      }
      this.setPosition({ left: savedPos.left, top: savedPos.top });
    } else {
      this.setPosition({ left: 120, top: 120 });
    }
    this.#clampToViewport();
  }

  /**
   * Handle viewport resize — restore from saved position then clamp.
   */
  #onViewportResize() {
    if (!this.rendered || !this.element || this.window.windowId) return;
    if (this.#snappedZoneId && usesDomParenting(this.#snappedZoneId)) return;
    if (this.#snappedZoneId) {
      const rect = this.element.getBoundingClientRect();
      const zonePos = getRestorePosition(this.#snappedZoneId, rect.width, rect.height);
      if (zonePos) this.setPosition({ left: zonePos.left, top: zonePos.top });
    } else {
      const savedPos = game.settings.get(MODULE.ID, SETTINGS.TIME_KEEPER_POSITION);
      if (savedPos && Number.isFinite(savedPos.left) && Number.isFinite(savedPos.top)) {
        this.setPosition({ left: savedPos.left, top: savedPos.top });
      }
    }
    this.#clampToViewport();
  }

  /**
   * Clamp position to viewport bounds.
   */
  #clampToViewport() {
    const rect = this.element.getBoundingClientRect();
    const rightBuffer = getSidebarBuffer();
    let { left, top } = this.position;
    left = Math.max(0, Math.min(left, window.innerWidth - rect.width - rightBuffer));
    top = Math.max(0, Math.min(top, window.innerHeight - rect.height));
    this.setPosition({ left, top });
  }

  /**
   * Enable dragging on the time display.
   */
  #enableDragging() {
    const dragHandle = this.element.querySelector('.time-display');
    if (!dragHandle) return;
    const drag = new foundry.applications.ux.Draggable.implementation(this, this.element, dragHandle, false);
    let dragStartX = 0;
    let dragStartY = 0;
    let elementStartLeft = 0;
    let elementStartTop = 0;
    let previousZoneId = null;
    const originalMouseDown = drag._onDragMouseDown.bind(drag);
    drag._onDragMouseDown = (event) => {
      if (this.window.windowId) return;
      if (this.#stickyPosition) return;
      previousZoneId = this.#snappedZoneId;
      if (previousZoneId && usesDomParenting(previousZoneId)) {
        const preserved = unpinFromZone(this.element);
        if (preserved) {
          elementStartLeft = preserved.left;
          elementStartTop = preserved.top;
        }
      } else {
        const rect = this.element.getBoundingClientRect();
        elementStartLeft = rect.left;
        elementStartTop = rect.top;
      }
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      originalMouseDown(event);
    };
    drag._onDragMouseMove = (event) => {
      event.preventDefault();
      const now = Date.now();
      if (!drag._moveTime) drag._moveTime = 0;
      if (now - drag._moveTime < 1000 / 60) return;
      drag._moveTime = now;
      const deltaX = event.clientX - dragStartX;
      const deltaY = event.clientY - dragStartY;
      const rect = this.element.getBoundingClientRect();
      const rightBuffer = getSidebarBuffer();
      let newLeft = elementStartLeft + deltaX;
      let newTop = elementStartTop + deltaY;
      newLeft = Math.max(0, Math.min(newLeft, window.innerWidth - rect.width - rightBuffer));
      newTop = Math.max(0, Math.min(newTop, window.innerHeight - rect.height));
      this.setPosition({ left: newLeft, top: newTop });
      this.#activeSnapZone = checkStickyZones(dragHandle, newLeft, newTop, rect.width, rect.height);
    };
    drag._onDragMouseUp = async (event) => {
      event.preventDefault();
      window.removeEventListener(...drag.handlers.dragMove);
      window.removeEventListener(...drag.handlers.dragUp);
      const rect = this.element.getBoundingClientRect();
      const result = finalizeDrag(dragHandle, this.#activeSnapZone, this, rect.width, rect.height, previousZoneId);
      this.#snappedZoneId = result.zoneId;
      registerForZoneUpdates(this, this.#snappedZoneId);
      this.#activeSnapZone = null;
      previousZoneId = null;
      await game.settings.set(MODULE.ID, SETTINGS.TIME_KEEPER_POSITION, { left: this.position.left, top: this.position.top, zoneId: this.#snappedZoneId });
    };
  }

  /** @override */
  async close(options = {}) {
    if (!options.combat && !game.user.isGM && game.settings.get(MODULE.ID, SETTINGS.FORCE_TIME_KEEPER)) {
      ui.notifications.warn('CALENDARIA.Common.ForcedDisplayWarning', { localize: true });
      return;
    }
    return super.close(options);
  }

  /** @override */
  _onClose(options) {
    if (this.#resizeHandler) {
      window.removeEventListener('resize', this.#resizeHandler);
      unwatchHotbarShift(this);
      this.#resizeHandler = null;
    }
    const pos = this.position;
    if (pos.top != null && pos.left != null) game.settings.set(MODULE.ID, SETTINGS.TIME_KEEPER_POSITION, { top: pos.top, left: pos.left, zoneId: this.#snappedZoneId });
    unregisterFromZoneUpdates(this);
    unpinFromZone(this.element);
    cleanupSnapIndicator();
    super._onClose(options);
    if (this.#timeHookId) {
      Hooks.off(HOOKS.VISUAL_TICK, this.#timeHookId);
      this.#timeHookId = null;
    }
    if (this.#worldTimeHookId) {
      Hooks.off(HOOKS.WORLD_TIME_UPDATED, this.#worldTimeHookId);
      this.#worldTimeHookId = null;
    }
    if (this.#clockHookId) {
      Hooks.off(HOOKS.CLOCK_START_STOP, this.#clockHookId);
      this.#clockHookId = null;
    }
    if (this.#formatsHookId) {
      Hooks.off(HOOKS.DISPLAY_FORMATS_CHANGED, this.#formatsHookId);
      this.#formatsHookId = null;
    }
  }

  /**
   * Get context menu items for the TimeKeeper.
   * @returns {object[]} Array of context menu item configs
   */
  #getContextMenuItems() {
    const items = [];
    items.push({
      label: 'CALENDARIA.TimeKeeper.ContextMenu.Settings',
      icon: '<i class="fas fa-gear"></i>',
      onClick: () => {
        const panel = new SettingsPanel();
        panel.render(true).then(() => {
          requestAnimationFrame(() => panel.changeTab('timekeeper', 'primary'));
        });
      }
    });
    if (game.user.isGM) {
      const forceTimeKeeper = game.settings.get(MODULE.ID, SETTINGS.FORCE_TIME_KEEPER);
      items.push({
        label: forceTimeKeeper ? 'CALENDARIA.Common.HideFromAll' : 'CALENDARIA.Common.ShowToAll',
        icon: `<i class="fas fa-${forceTimeKeeper ? 'eye-slash' : 'eye'}"></i>`,
        onClick: async () => {
          const newValue = !forceTimeKeeper;
          if (newValue) warnShowToAll('viewTimeKeeper', _loc('CALENDARIA.Permissions.ViewTimeKeeper'));
          await game.settings.set(MODULE.ID, SETTINGS.FORCE_TIME_KEEPER, newValue);
          CalendariaSocket.emit(SOCKET_TYPES.TIME_KEEPER_VISIBILITY, { visible: newValue });
        }
      });
    }
    items.push({
      label: 'CALENDARIA.Common.ResetPosition',
      icon: '<i class="fas fa-arrows-to-dot"></i>',
      onClick: () => this.resetPosition()
    });
    const stickyStates = game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_STICKY_STATES) || {};
    const isLocked = stickyStates.position ?? false;
    items.push({
      label: isLocked ? 'CALENDARIA.Common.UnlockPosition' : 'CALENDARIA.Common.LockPosition',
      icon: `<i class="fas fa-${isLocked ? 'unlock' : 'lock'}"></i>`,
      onClick: () => this._toggleStickyPosition()
    });
    const isPinned = stickyStates.tray ?? false;
    items.push({
      label: isPinned ? 'CALENDARIA.TimeKeeper.ContextMenu.UnpinTray' : 'CALENDARIA.TimeKeeper.ContextMenu.PinTray',
      icon: `<i class="fas fa-thumbtack${isPinned ? '-slash' : ''}"></i>`,
      onClick: () => this._toggleStickyTray()
    });
    items.push(buildOpenAppsMenuItem());
    items.push(...buildDetachMenuItems(this));
    items.push({ label: 'ATLAS.Common.Close', icon: '<i class="fas fa-times"></i>', onClick: () => this.close() });
    return items;
  }

  /**
   * Save sticky states to settings.
   * @param {object} updates - The state updates to save
   */
  async #saveStickyStates(updates) {
    const current = game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_STICKY_STATES) || {};
    await game.settings.set(MODULE.ID, SETTINGS.TIMEKEEPER_STICKY_STATES, { ...current, ...updates });
  }

  /**
   * Toggle position lock state.
   */
  async _toggleStickyPosition() {
    const current = game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_STICKY_STATES) || {};
    const newLocked = !(current.position ?? false);
    this.#stickyPosition = newLocked;
    await this.#saveStickyStates({ position: newLocked });
    ui.notifications.info(newLocked ? 'CALENDARIA.TimeKeeper.ContextMenu.PositionLocked' : 'CALENDARIA.TimeKeeper.ContextMenu.PositionUnlocked', { localize: true });
  }

  /**
   * Toggle whether the controls tray stays pinned open.
   */
  async _toggleStickyTray() {
    this.#stickyTray = !this.#stickyTray;
    this.element.classList.toggle('sticky-tray', this.#stickyTray);
    await this.#saveStickyStates({ tray: this.#stickyTray });
  }

  /**
   * Reset position to default and clear any sticky zone.
   */
  async resetPosition() {
    unregisterFromZoneUpdates(this);
    unpinFromZone(this.element);
    this.#snappedZoneId = null;
    this.setPosition({ left: 120, top: 120 });
    await game.settings.set(MODULE.ID, SETTINGS.TIME_KEEPER_POSITION, { left: 120, top: 120, zoneId: null });
    ui.notifications.info('CALENDARIA.TimeKeeper.ContextMenu.PositionReset', { localize: true });
  }

  /**
   * Advance time by a configured jump, measured in the Timekeeper's own increment unit.
   * @param {string} jumpKey - The jump key (dec2, dec1, inc1, inc2)
   * @param {number} fallback - Amount used when the setting has no entry for this increment
   */
  static #applyJump(jumpKey, fallback) {
    if (!canChangeDateTime()) return;
    const incrementKey = TimeClock.getAppSettings('time-keeper').incrementKey || 'minute';
    const jumps = game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_TIME_JUMPS) || {};
    const amount = jumps[incrementKey]?.[jumpKey] || fallback;
    const totalSeconds = amount * (getTimeIncrements()[incrementKey] || 60);
    if (!game.user.isGM) {
      CalendariaSocket.emit(SOCKET_TYPES.TIME_REQUEST, { action: 'advance', delta: totalSeconds });
      return;
    }
    CinematicOverlay.gatedAdvance(totalSeconds);
  }

  /** Decrement time by configured dec2 amount. */
  static #onDec2() {
    TimeKeeper.#applyJump('dec2', -5);
  }

  /** Decrement time by configured dec1 amount. */
  static #onDec1() {
    TimeKeeper.#applyJump('dec1', -1);
  }

  /** Increment time by configured inc1 amount. */
  static #onInc1() {
    TimeKeeper.#applyJump('inc1', 1);
  }

  /** Increment time by configured inc2 amount. */
  static #onInc2() {
    TimeKeeper.#applyJump('inc2', 5);
  }

  /**
   * Toggle clock running state. Shift-click toggles lock.
   * @param {Event} event - Click event
   */
  static #onToggle(event) {
    if (event.shiftKey) {
      TimeClock.toggleLock();
      return;
    }
    TimeClock.toggle();
    this.render();
  }

  /**
   * Handle clock state changes.
   */
  #onClockStateChange() {
    this.render();
  }

  /**
   * Handle visual tick - update clock display without full re-render.
   */
  #onVisualTick() {
    if (!this.rendered) return;
    const timeEl = this.element.querySelector('.time');
    const dateEl = this.element.querySelector('.date');
    if (timeEl) {
      const timeFormatted = this.#formatTime();
      if (hasMoonIconMarkers(timeFormatted)) timeEl.innerHTML = renderMoonIcons(timeFormatted);
      else timeEl.textContent = timeFormatted;
    }
    if (dateEl) {
      const dateFormatted = this.#formatDate();
      if (hasMoonIconMarkers(dateFormatted)) dateEl.innerHTML = renderMoonIcons(dateFormatted);
      else dateEl.textContent = dateFormatted;
    }
  }

  /**
   * Get time components from predicted world time, which includes any uncommitted seconds.
   * @returns {object} Time components
   */
  #getComponents() {
    const cal = game.time?.calendar;
    if (cal) return cal.timeToComponents(TimeClock.predictedWorldTime);
    return game.time.components;
  }

  /**
   * Format time using the timekeeperTime format location.
   * @returns {string} Formatted time
   */
  #formatTime() {
    const calendar = CalendarManager.getActiveCalendar();
    if (!calendar) return TimeClock.getFormattedTime();
    const components = this.#getComponents();
    const yearZero = calendar.years?.yearZero ?? 0;
    return formatForLocation(calendar, { ...components, year: components.year + yearZero, dayOfMonth: components.dayOfMonth ?? 0 }, 'timekeeperTime');
  }

  /**
   * Format date using the timekeeperDate format location.
   * @returns {string} Formatted date
   */
  #formatDate() {
    const calendar = CalendarManager.getActiveCalendar();
    if (!calendar) return TimeClock.getFormattedDate();
    const components = this.#getComponents();
    const yearZero = calendar.years?.yearZero ?? 0;
    return formatForLocation(calendar, { ...components, year: components.year + yearZero, dayOfMonth: components.dayOfMonth ?? 0 }, 'timekeeperDate');
  }

  /**
   * Format increment key for display.
   * @param {string} key - Increment key
   * @returns {string} Formatted label
   */
  #formatIncrementLabel(key) {
    const labels = {
      second: _loc('CALENDARIA.Common.Second'),
      round: _loc('CALENDARIA.Common.Round'),
      minute: _loc('CALENDARIA.Common.Minute'),
      hour: _loc('CALENDARIA.Common.Hour'),
      day: _loc('ATLAS.Common.Day'),
      week: _loc('CALENDARIA.Common.Week'),
      month: _loc('ATLAS.Common.Month'),
      season: _loc('CALENDARIA.Common.Season'),
      year: _loc('ATLAS.Common.Year')
    };
    return labels[key] || key;
  }

  /**
   * Get tooltip strings for time jump buttons based on current increment and jump settings.
   * @returns {{dec2Tooltip: string|null, dec1Tooltip: string|null, inc1Tooltip: string|null, inc2Tooltip: string|null, dec2: number|null, dec1: number|null, inc1: number|null, inc2: number|null}} Tooltip strings and values
   */
  #getJumpTooltips() {
    const incrementKey = TimeClock.getAppSettings('time-keeper').incrementKey || 'minute';
    const jumps = game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_TIME_JUMPS) || {};
    const currentJumps = jumps[incrementKey] || {};
    const dec2 = currentJumps.dec2 ?? null;
    const dec1 = currentJumps.dec1 ?? null;
    const inc1 = currentJumps.inc1 ?? null;
    const inc2 = currentJumps.inc2 ?? null;
    const unitLabel = this.#formatIncrementLabel(incrementKey);
    const formatTooltip = (val) => (val !== null ? `${val > 0 ? '+' : ''}${val} ${unitLabel}` : null);
    return { dec2Tooltip: formatTooltip(dec2), dec1Tooltip: formatTooltip(dec1), inc1Tooltip: formatTooltip(inc1), inc2Tooltip: formatTooltip(inc2), dec2, dec1, inc1, inc2 };
  }

  /**
   * Get the singleton instance from Foundry's application registry.
   * @returns {TimeKeeper|undefined} The instance if it exists
   */
  static get instance() {
    return foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
  }

  /**
   * Render the TimeKeeper singleton.
   * @param {object} [options] - Show options
   * @param {boolean} [options.silent] - If true, don't show permission warning
   * @returns {TimeKeeper} The instance
   */
  static show({ silent = false } = {}) {
    if (!canViewTimeKeeper()) {
      if (!silent) ui.notifications.warn('CALENDARIA.Permissions.NoAccess', { localize: true });
      return null;
    }
    if (isCombatBlocked(SETTINGS.TIMEKEEPER_COMBAT_MODE)) return null;
    const instance = this.instance ?? new TimeKeeper();
    instance.render({ force: true });
    return instance;
  }

  /** Hide the TimeKeeper. */
  static hide() {
    this.instance?.close();
  }

  /** Toggle the TimeKeeper visibility. */
  static toggle() {
    if (this.instance?.rendered) this.hide();
    else this.show();
  }

  /**
   * Update the idle opacity CSS variable from settings.
   */
  static updateIdleOpacity() {
    const autoFade = game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_AUTO_FADE);
    const opacity = autoFade ? game.settings.get(MODULE.ID, SETTINGS.TIMEKEEPER_IDLE_OPACITY) / 100 : 1;
    document.documentElement.style.setProperty('--calendaria-timekeeper-idle-opacity', opacity);
  }
}
