import { CalendarManager } from '../../calendar/_module.mjs';
import { HOOKS, MODULE, SETTINGS, SOCKET_TYPES, TEMPLATES } from '../../constants.mjs';
import { NoteManager, addDays, getPresetDefinition } from '../../notes/_module.mjs';
import {
  CalendariaSocket,
  buildDetachMenuItems,
  buildOpenAppsMenuItem,
  buildScrollEntries,
  canAddNotes,
  canViewChronicle,
  dateFormattingParts,
  getDefaultDateRange,
  isCombatBlocked,
  warnShowToAll
} from '../../utils/_module.mjs';
import { SettingsPanel } from '../_module.mjs';

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

/** @type {number} Days to load per batch when infinite-scrolling. */
const BATCH_DAYS = 30;

/** @type {number} Pixel threshold from top/bottom edge to trigger loading more entries. */
const SCROLL_THRESHOLD = 200;

/**
 * Chronicle — chronicle-style calendar viewer with infinite scroll.
 * @extends ApplicationV2
 */
export class Chronicle extends HandlebarsApplicationMixin(ApplicationV2) {
  /** @param {object} [options] - Constructor options */
  constructor(options = {}) {
    super(options);
    this._startDate = options.startDate || null;
    this._endDate = options.endDate || null;
    this._calendarId = options.calendarId || null;
    this._lockedRange = !!options.lockedRange;
    this._entryDepth = Chronicle.#readEntryDepth();
    this._showEmpty = game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_SHOW_EMPTY) || false;
    this._viewMode = game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_VIEW_MODE) || 'scroll';
    this._categoryFilterOverride = Array.isArray(options.categoryFilter) ? [...options.categoryFilter] : null;
    this._categoryFilter = this._categoryFilterOverride ?? Array.from(game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_CATEGORY_FILTER) ?? []);
    this._subjectFilter = Array.isArray(options.subjectFilter) ? [...options.subjectFilter] : [];
    this._hooks = [];
    this._entries = [];
    this._loading = false;
    this._debouncedRefresh = foundry.utils.debounce(() => this.render(), 200);
  }

  /** @override */
  static DEFAULT_OPTIONS = {
    id: 'calendaria-chronicle',
    classes: ['calendaria', 'chronicle'],
    tag: 'div',
    window: { frame: false, positioned: true, title: 'CALENDARIA.Chronicle.Title' },
    position: { width: 480, height: 700 },
    actions: {
      today: Chronicle.#onToday,
      toggleEmptyDays: Chronicle.#onToggleEmptyDays,
      openNote: Chronicle.#onOpenNote,
      addNote: Chronicle.#onAddNote,
      expandEntry: Chronicle.#onExpandEntry,
      collapseEntry: Chronicle.#onCollapseEntry,
      closeScroll: Chronicle.#onClose
    }
  };

  /** @override */
  static PARTS = {
    toolbar: { template: TEMPLATES.CHRONICLE },
    scroll: { template: TEMPLATES.CHRONICLE_CONTENT }
  };

  /** @override */
  get title() {
    return _loc('CALENDARIA.Chronicle.Title');
  }

  /**
   * Get singleton instance from Foundry registry.
   * @returns {Chronicle|undefined} The singleton instance
   */
  static get instance() {
    return foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
  }

  /**
   * Show the chronicle.
   * @param {object} [options] - Options { startDate, endDate, calendarId, theme, categoryFilter, subjectFilter }
   * @returns {Chronicle} The chronicle instance
   */
  static show(options = {}) {
    if (!canViewChronicle()) {
      if (!options.silent) ui.notifications.warn('CALENDARIA.Permissions.NoAccess', { localize: true });
      return null;
    }
    if (isCombatBlocked(SETTINGS.CHRONICLE_COMBAT_MODE)) return null;
    const instance = this.instance ?? new Chronicle(options);
    if (options.startDate) instance._startDate = options.startDate;
    if (options.endDate) instance._endDate = options.endDate;
    if (options.calendarId) instance._calendarId = options.calendarId;
    if ('lockedRange' in options) instance._lockedRange = !!options.lockedRange;
    if (Array.isArray(options.categoryFilter)) {
      instance._categoryFilterOverride = [...options.categoryFilter];
      instance._categoryFilter = [...options.categoryFilter];
    } else if (options.categoryFilter === null) {
      instance._categoryFilterOverride = null;
      instance._categoryFilter = Array.from(game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_CATEGORY_FILTER) ?? []);
    }
    if (Array.isArray(options.subjectFilter)) instance._subjectFilter = [...options.subjectFilter];
    else if (options.subjectFilter === null) instance._subjectFilter = [];
    instance.render({ force: true });
    return instance;
  }

  /**
   * Read the stored entry depth, mapping the removed 'collapsible' option to 'excerpt'.
   * @returns {string} Entry depth
   */
  static #readEntryDepth() {
    const depth = game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_ENTRY_DEPTH);
    return !depth || depth === 'collapsible' ? 'excerpt' : depth;
  }

  /** Hide the chronicle. */
  static hide() {
    this.instance?.close();
  }

  /** Toggle the chronicle. */
  static toggle() {
    if (this.instance?.rendered) this.hide();
    else this.show();
  }

  /** @override */
  bringToFront() {
    if (!this.element) return;
    this.position.zIndex = ++ApplicationV2._maxZ;
    this.element.style.zIndex = String(this.position.zIndex);
    ui.activeWindow = this;
  }

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    if (!this._startDate || !this._endDate) {
      const defaults = getDefaultDateRange(this._calendarId);
      this._startDate = defaults.startDate;
      this._endDate = defaults.endDate;
    }
    this._entries = buildScrollEntries(this._startDate, this._endDate, {
      calendarId: this._calendarId,
      showEmpty: this._showEmpty,
      entryDepth: this._entryDepth,
      categoryFilter: this._categoryFilter,
      subjectFilter: this._subjectFilter
    });
    const canAdd = canAddNotes();
    for (const entry of this._entries) {
      if (!entry.notes) continue;
      for (const note of entry.notes) {
        if (!note.content) continue;
        const page = game.journal.get(note.journalId)?.pages.get(note.id);
        note.content = await foundry.applications.ux.TextEditor.implementation.enrichHTML(note.content, page ? { relativeTo: page } : {});
      }
    }
    context.entries = this._entries.map((e) => ({ ...e, canAdd }));
    context.entryDepth = this._entryDepth;
    context.showEmpty = this._showEmpty;
    context.hasEntries = this._entries.length > 0;
    context.isGM = game.user.isGM;
    context.canAdd = canAdd;
    context.depths = [
      { id: 'title', label: _loc('CALENDARIA.Chronicle.Depth.Title'), active: this._entryDepth === 'title' },
      { id: 'excerpt', label: _loc('CALENDARIA.Chronicle.Depth.Excerpt'), active: this._entryDepth === 'excerpt' },
      { id: 'full', label: _loc('CALENDARIA.Common.Full'), active: this._entryDepth === 'full' }
    ];
    context.viewMode = this._viewMode;
    context.viewModes = [
      { id: 'scroll', label: _loc('CALENDARIA.Chronicle.ViewMode.Scroll'), active: this._viewMode === 'scroll' },
      { id: 'timeline', label: _loc('ATLAS.Common.Timeline'), active: this._viewMode === 'timeline' }
    ];
    const usedCategoryIds = NoteManager.getAllUsedPresetIds();
    const selectedSet = new Set(this._categoryFilter);
    const optionIds = Array.from(new Set([...usedCategoryIds, ...this._categoryFilter]));
    context.categoryOptions = optionIds
      .map((id) => {
        const def = getPresetDefinition(id);
        return { id, label: def?.label || id, icon: def?.icon || 'fas fa-tag', active: selectedSet.has(id) };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
    context.hasCategoryFilter = this._categoryFilter.length > 0;
    context.categorySelectedCount = this._categoryFilter.length;
    context.categoryFilterLocked = !!this._categoryFilterOverride;
    const subjectSelectedSet = new Set(this._subjectFilter);
    const subjectUuids = Array.from(new Set([...NoteManager.getAllUsedSubjects(), ...this._subjectFilter]));
    context.subjectOptions = subjectUuids.map((uuid) => ({ uuid, label: fromUuidSync(uuid)?.name || uuid, active: subjectSelectedSet.has(uuid) })).sort((a, b) => a.label.localeCompare(b.label));
    context.hasSubjectFilter = this._subjectFilter.length > 0;
    context.subjectSelectedCount = this._subjectFilter.length;
    context.lockedRange = this._lockedRange;
    if (this._lockedRange) {
      const calendar = CalendarManager.getActiveCalendar();
      const startParts = dateFormattingParts(calendar, this._startDate);
      const endParts = dateFormattingParts(calendar, this._endDate);
      context.lockedRangeText = `${startParts.D} ${startParts.MMMM} ${startParts.y} - ${endParts.D} ${endParts.MMMM} ${endParts.y}`;
    }
    return context;
  }

  /** @override */
  _onRender(context, options) {
    super._onRender(context, options);
    this.element.dataset.depth = this._entryDepth;
    this.element.classList.remove('chronicle--scroll', 'chronicle--timeline');
    this.element.classList.add(`chronicle--${this._viewMode}`);
    this.setPosition({ width: this._viewMode === 'timeline' ? 680 : 480 });
    if (options.isFirstRender) {
      this.#restorePosition();
      this.#initContextMenu();
      if (!this._lockedRange) {
        this._scrollToToday = true;
        this._needsFill = true;
      }
    }
    this.#registerHooks();
    this.#bindSelectListeners();
    this.#enableDragging();
    this._loading = true;
    this.#enableInfiniteScroll();
    if (this._restoreScrollTop != null) {
      const container = this.element?.querySelector('.scroll-container');
      if (container) container.scrollTop = this._restoreScrollTop;
      this._restoreScrollTop = null;
    } else if (this._scrollToToday) {
      this.#scrollToToday();
      this._scrollToToday = false;
    }
    requestAnimationFrame(() => {
      this._loading = false;
      if (this._lockedRange || !this._needsFill) return;
      this._needsFill = false;
      const container = this.element?.querySelector('.scroll-container');
      if (container && container.scrollHeight <= container.clientHeight) this.#loadEarlier(container);
    });
  }

  /** @override */
  async close(options = {}) {
    if (!options.combat && !game.user.isGM && game.settings.get(MODULE.ID, SETTINGS.FORCE_CHRONICLE)) {
      ui.notifications.warn('CALENDARIA.Common.ForcedDisplayWarning', { localize: true });
      return;
    }
    return super.close(options);
  }

  /** @override */
  async _onClose(options) {
    if (this._hooks) {
      this._hooks.forEach((hook) => Hooks.off(hook.name, hook.id));
      this._hooks = [];
    }
    await super._onClose(options);
  }

  /** Register hooks for live updates. */
  #registerHooks() {
    if (this._hooks.length) {
      this._hooks.forEach((hook) => Hooks.off(hook.name, hook.id));
      this._hooks = [];
    }
    const refresh = this._debouncedRefresh;
    const scrollSettingKeys = new Set([
      SETTINGS.CHRONICLE_ENTRY_DEPTH,
      SETTINGS.CHRONICLE_SHOW_EMPTY,
      SETTINGS.CHRONICLE_SHOW_WEATHER,
      SETTINGS.CHRONICLE_SHOW_SEASON_CHANGES,
      SETTINGS.CHRONICLE_VIEW_MODE,
      SETTINGS.CHRONICLE_CATEGORY_FILTER
    ]);
    this._hooks.push({
      name: 'updateSetting',
      id: Hooks.on('updateSetting', (setting) => {
        const key = setting.key?.startsWith(`${MODULE.ID}.`) ? setting.key.replace(`${MODULE.ID}.`, '') : null;
        if (scrollSettingKeys.has(key)) {
          if (key === SETTINGS.CHRONICLE_CATEGORY_FILTER || key === SETTINGS.CHRONICLE_SHOW_EMPTY) this.#resetRange();
          this._entryDepth = Chronicle.#readEntryDepth();
          this._showEmpty = game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_SHOW_EMPTY);
          this._viewMode = game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_VIEW_MODE);
          if (!this._categoryFilterOverride) this._categoryFilter = Array.from(game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_CATEGORY_FILTER) ?? []);
          refresh();
        }
      })
    });
    this._hooks.push({
      name: 'createJournalEntry',
      id: Hooks.on('createJournalEntry', (journal) => {
        if (journal.getFlag?.(MODULE.ID, 'isCalendarNote')) refresh();
      })
    });
    this._hooks.push({
      name: 'createJournalEntryPage',
      id: Hooks.on('createJournalEntryPage', (page) => {
        if (page.type === 'calendaria.calendarnote') refresh();
      })
    });
    this._hooks.push({
      name: 'updateJournalEntryPage',
      id: Hooks.on('updateJournalEntryPage', (page) => {
        if (page.type === 'calendaria.calendarnote') refresh();
      })
    });
    this._hooks.push({
      name: 'updateJournalEntry',
      id: Hooks.on('updateJournalEntry', (journal, changes) => {
        if (changes.ownership && journal.getFlag?.(MODULE.ID, 'isCalendarNote')) refresh();
      })
    });
    this._hooks.push({
      name: 'deleteJournalEntry',
      id: Hooks.on('deleteJournalEntry', (journal) => {
        if (journal.getFlag?.(MODULE.ID, 'isCalendarNote') || journal.pages.some((p) => p.type === 'calendaria.calendarnote')) refresh();
      })
    });
    this._hooks.push({ name: HOOKS.WEATHER_CHANGE, id: Hooks.on(HOOKS.WEATHER_CHANGE, () => refresh()) });
    this._hooks.push({ name: HOOKS.DAY_CHANGE, id: Hooks.on(HOOKS.DAY_CHANGE, () => refresh()) });
    this._hooks.push({ name: HOOKS.FOG_RANGE_CHANGED, id: Hooks.on(HOOKS.FOG_RANGE_CHANGED, () => refresh()) });
    this._hooks.push({ name: HOOKS.CALENDAR_UPDATED, id: Hooks.on(HOOKS.CALENDAR_UPDATED, () => refresh()) });
    this._hooks.push({ name: HOOKS.CALENDAR_SWITCHED, id: Hooks.on(HOOKS.CALENDAR_SWITCHED, () => refresh()) });
  }

  /** Bind change listeners for toolbar select elements. */
  #bindSelectListeners() {
    const el = this.element;
    if (!el) return;
    el.querySelector('.depth-select')?.addEventListener('change', async (e) => {
      this._entryDepth = e.target.value;
      this._restoreScrollTop = this.element?.querySelector('.scroll-container')?.scrollTop ?? null;
      await game.settings.set(MODULE.ID, SETTINGS.CHRONICLE_ENTRY_DEPTH, this._entryDepth);
      await this.render();
    });
    el.querySelector('.view-mode-select')?.addEventListener('change', async (e) => {
      this._viewMode = e.target.value;
      this._restoreScrollTop = this.element?.querySelector('.scroll-container')?.scrollTop ?? null;
      await game.settings.set(MODULE.ID, SETTINGS.CHRONICLE_VIEW_MODE, this._viewMode);
      await this.render();
    });
    this.#bindFilterMenu(el, 'category');
    this.#bindFilterMenu(el, 'subject');
    el.querySelectorAll('.category-filter-option').forEach((btn) => {
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const id = btn.dataset.categoryId;
        if (!id) return;
        const current = new Set(this._categoryFilter);
        if (current.has(id)) current.delete(id);
        else current.add(id);
        const selected = Array.from(current);
        this._categoryFilter = selected;
        this.#resetRange();
        if (!this._categoryFilterOverride) await game.settings.set(MODULE.ID, SETTINGS.CHRONICLE_CATEGORY_FILTER, selected);
        await this.render();
      });
    });
    el.querySelector('.category-filter-clear')?.addEventListener('click', async (event) => {
      event.preventDefault();
      this._categoryFilter = [];
      this._categoryFilterOverride = null;
      this.#resetRange();
      await game.settings.set(MODULE.ID, SETTINGS.CHRONICLE_CATEGORY_FILTER, []);
      await this.render();
    });
    el.querySelectorAll('.subject-filter-option').forEach((btn) => {
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const uuid = btn.dataset.subjectUuid;
        if (!uuid) return;
        const current = new Set(this._subjectFilter);
        if (current.has(uuid)) current.delete(uuid);
        else current.add(uuid);
        this._subjectFilter = Array.from(current);
        this.#resetRange();
        await this.render();
      });
    });
    el.querySelector('.subject-filter-clear')?.addEventListener('click', async (event) => {
      event.preventDefault();
      this._subjectFilter = [];
      this.#resetRange();
      await this.render();
    });
  }

  /** Reset the loaded date range to the default window so filter changes don't render an ever-growing range. */
  #resetRange() {
    if (this._lockedRange) {
      this._restoreScrollTop = this.element?.querySelector('.scroll-container')?.scrollTop ?? null;
      return;
    }
    this._startDate = null;
    this._endDate = null;
    this._restoreScrollTop = null;
    this._scrollToToday = true;
    this._needsFill = true;
  }

  /**
   * Wire the open/close behaviour for a toolbar filter dropdown.
   * @param {HTMLElement} root - The application root element
   * @param {string} name - Filter name prefix matching the toggle and menu class names
   */
  #bindFilterMenu(root, name) {
    const toggle = root.querySelector(`.${name}-filter-toggle`);
    const menu = root.querySelector(`.${name}-filter-menu`);
    if (!toggle || !menu) return;
    const handlerKey = `_${name}FilterOutsideHandler`;
    const closeMenu = () => {
      menu.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      menu.ownerDocument.removeEventListener('mousedown', this[handlerKey], true);
    };
    const openMenu = () => {
      menu.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      this[handlerKey] = (ev) => {
        if (!menu.contains(ev.target) && !toggle.contains(ev.target)) closeMenu();
      };
      menu.ownerDocument.addEventListener('mousedown', this[handlerKey], true);
    };
    toggle.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (menu.hidden) openMenu();
      else closeMenu();
    });
  }

  /** Restore saved position or default to center-screen. */
  #restorePosition() {
    const saved = game.settings.get(MODULE.ID, SETTINGS.CHRONICLE_POSITION);
    if (saved && Number.isFinite(saved.top) && Number.isFinite(saved.left)) {
      this.setPosition({ left: saved.left, top: saved.top });
    } else {
      const { width, height } = this.position;
      const left = (window.innerWidth - (width || 480)) / 2;
      const top = (window.innerHeight - (height || 700)) / 2;
      this.setPosition({ left, top });
    }
  }

  /** Initialize the right-click context menu on the toolbar. */
  #initContextMenu() {
    new foundry.applications.ux.ContextMenu.implementation(this.element, '.scroll-toolbar', this.#getContextMenuItems(), {
      fixed: true,
      jQuery: false,
      classes: ['calendaria']
    });
  }

  /**
   * Build context menu items for the Chronicle toolbar.
   * @returns {object[]} Context menu item definitions
   */
  #getContextMenuItems() {
    const items = [];
    items.push({
      label: 'CALENDARIA.Chronicle.ContextMenu.Settings',
      icon: '<i class="fas fa-gear"></i>',
      onClick: () => {
        const panel = new SettingsPanel();
        panel.render(true).then(() => {
          requestAnimationFrame(() => panel.changeTab('chronicle', 'primary'));
        });
      }
    });
    items.push(buildOpenAppsMenuItem());
    if (game.user.isGM) {
      const forceChronicle = game.settings.get(MODULE.ID, SETTINGS.FORCE_CHRONICLE);
      items.push({
        label: forceChronicle ? 'CALENDARIA.Common.HideFromAll' : 'CALENDARIA.Common.ShowToAll',
        icon: `<i class="fas fa-${forceChronicle ? 'eye-slash' : 'eye'}"></i>`,
        onClick: async () => {
          const newValue = !forceChronicle;
          if (newValue) warnShowToAll('viewChronicle', _loc('CALENDARIA.Permissions.ViewChronicle'));
          await game.settings.set(MODULE.ID, SETTINGS.FORCE_CHRONICLE, newValue);
          CalendariaSocket.emit(SOCKET_TYPES.CHRONICLE_VISIBILITY, { visible: newValue });
        }
      });
    }
    items.push(...buildDetachMenuItems(this));
    items.push({ label: 'ATLAS.Common.Close', icon: '<i class="fas fa-times"></i>', onClick: () => this.close() });
    return items;
  }

  /** Enable header-based dragging for the frameless window. */
  #enableDragging() {
    const dragHandle = this.element?.querySelector('.scroll-toolbar');
    if (!dragHandle) return;
    const drag = new foundry.applications.ux.Draggable.implementation(this, this.element, dragHandle, false);
    const originalMouseDown = drag._onDragMouseDown.bind(drag);
    drag._onDragMouseDown = (event) => {
      if (this.window.windowId) return;
      if (event.target.closest('button, a, input, select, [data-action]')) return;
      originalMouseDown(event);
    };
    const originalMouseUp = drag._onDragMouseUp.bind(drag);
    drag._onDragMouseUp = (event) => {
      originalMouseUp(event);
      const { left, top } = this.position;
      game.settings.set(MODULE.ID, SETTINGS.CHRONICLE_POSITION, { left, top });
    };
  }

  /** Set up infinite scroll — load more entries when near top/bottom edges. */
  #enableInfiniteScroll() {
    if (this._lockedRange) return;
    const container = this.element?.querySelector('.scroll-container');
    if (!container) return;
    container.addEventListener('scroll', () => {
      if (this._loading) return;
      const { scrollTop, scrollHeight, clientHeight } = container;
      if (scrollTop < SCROLL_THRESHOLD) this.#loadEarlier(container);
      else if (scrollHeight - scrollTop - clientHeight < SCROLL_THRESHOLD) this.#loadLater(container);
    });
  }

  /** Scroll to the today entry if it exists. */
  #scrollToToday() {
    const container = this.element?.querySelector('.scroll-container');
    const today = container?.querySelector('.scroll-entry--today, .timeline-entry--today');
    if (container && today) container.scrollTop = today.offsetTop - container.offsetTop;
  }

  /**
   * Load earlier entries and prepend to scroll. Retries through empty ranges up to MAX_EMPTY_RETRIES.
   * @param {HTMLElement} container - The scroll container element
   * @param {number} [retries] - Current retry count
   */
  async #loadEarlier(container, retries = 0) {
    this._loading = true;
    const prevScrollHeight = container.scrollHeight;
    const newEnd = addDays(this._startDate, -1);
    const newStart = addDays(this._startDate, -BATCH_DAYS);
    this._startDate = newStart;
    const batch = buildScrollEntries(newStart, newEnd, {
      calendarId: this._calendarId,
      showEmpty: this._showEmpty,
      entryDepth: this._entryDepth,
      categoryFilter: this._categoryFilter,
      subjectFilter: this._subjectFilter
    });
    if (batch.length > 0) {
      this._entries = [...batch, ...this._entries];
      const entryHtml = await this.#renderEntryBatch(batch);
      const scrollContent = container.querySelector('.scroll-entries, .timeline-entries') || container;
      scrollContent.insertAdjacentHTML('afterbegin', entryHtml);
      container.scrollTop = container.scrollHeight - prevScrollHeight + container.scrollTop;
      this._loading = false;
    } else if (retries < 12) {
      await this.#loadEarlier(container, retries + 1);
    } else {
      this._loading = false;
    }
  }

  /**
   * Load later entries and append to scroll. Retries through empty ranges up to MAX_EMPTY_RETRIES.
   * @param {HTMLElement} container - The scroll container element
   * @param {number} [retries] - Current retry count
   */
  async #loadLater(container, retries = 0) {
    this._loading = true;
    const newStart = addDays(this._endDate, 1);
    const newEnd = addDays(this._endDate, BATCH_DAYS);
    this._endDate = newEnd;
    const batch = buildScrollEntries(newStart, newEnd, {
      calendarId: this._calendarId,
      showEmpty: this._showEmpty,
      entryDepth: this._entryDepth,
      categoryFilter: this._categoryFilter,
      subjectFilter: this._subjectFilter
    });
    if (batch.length > 0) {
      this._entries = [...this._entries, ...batch];
      const entryHtml = await this.#renderEntryBatch(batch);
      const scrollContent = container.querySelector('.scroll-entries, .timeline-entries') || container;
      scrollContent.insertAdjacentHTML('beforeend', entryHtml);
      this._loading = false;
    } else if (retries < 12) {
      await this.#loadLater(container, retries + 1);
    } else {
      this._loading = false;
    }
  }

  /**
   * Render a batch of entries to HTML using the entry partial.
   * @param {object[]} entries - Array of entry objects to render
   * @returns {Promise<string>} Combined HTML string
   */
  async #renderEntryBatch(entries) {
    const template = this._viewMode === 'timeline' ? TEMPLATES.CHRONICLE_TIMELINE_ENTRY : TEMPLATES.CHRONICLE_ENTRY;
    for (const entry of entries) {
      if (!entry.notes) continue;
      for (const note of entry.notes) {
        if (!note.content) continue;
        const page = game.journal.get(note.journalId)?.pages.get(note.id);
        note.content = await foundry.applications.ux.TextEditor.implementation.enrichHTML(note.content, page ? { relativeTo: page } : {});
      }
    }
    const parts = [];
    for (const entry of entries) {
      const html = await foundry.applications.handlebars.renderTemplate(template, { ...entry, canAdd: canAddNotes() });
      parts.push(html);
    }
    return parts.join('');
  }

  /**
   * Toggle empty day display.
   * @param {PointerEvent} _event - The click event
   * @param {HTMLElement} _target - The clicked element
   */
  static async #onToggleEmptyDays(_event, _target) {
    this._showEmpty = !this._showEmpty;
    this.#resetRange();
    await game.settings.set(MODULE.ID, SETTINGS.CHRONICLE_SHOW_EMPTY, this._showEmpty);
    await this.render();
  }

  /**
   * Open a note's page in view mode.
   * @param {PointerEvent} _event - The click event
   * @param {HTMLElement} target - The clicked element
   */
  static #onOpenNote(_event, target) {
    const pageId = target.dataset.noteId;
    if (!pageId) return;
    const page = NoteManager.getFullNote(pageId);
    if (page) page.sheet.render(true, { mode: 'view' });
  }

  /**
   * Add a new note for a specific date.
   * @param {PointerEvent} _event - The click event
   * @param {HTMLElement} target - The clicked element
   */
  static async #onAddNote(_event, target) {
    const year = parseInt(target.dataset.year);
    const month = parseInt(target.dataset.month);
    const dayOfMonth = parseInt(target.dataset.day);
    if (isNaN(year) || isNaN(month) || isNaN(dayOfMonth)) return;
    await NoteManager.createNote({
      name: _loc('CALENDARIA.Note.NewNote'),
      noteData: { startDate: { year, month, dayOfMonth, hour: 12, minute: 0 }, endDate: { year, month, dayOfMonth, hour: 13, minute: 0 } },
      source: 'ui'
    });
  }

  /**
   * Expand a collapsible entry.
   * @param {PointerEvent} _event - The click event
   * @param {HTMLElement} target - The clicked element
   */
  static #onExpandEntry(_event, target) {
    const entry = target.closest('.scroll-entry, .timeline-entry');
    entry?.classList.add('expanded');
  }

  /**
   * Collapse a collapsible entry.
   * @param {PointerEvent} _event - The click event
   * @param {HTMLElement} target - The clicked element
   */
  static #onCollapseEntry(_event, target) {
    const entry = target.closest('.scroll-entry, .timeline-entry');
    entry?.classList.remove('expanded');
  }

  /**
   * Jump to today — reset range and scroll to today entry.
   * @param {PointerEvent} _event - The click event
   * @param {HTMLElement} _target - The clicked element
   */
  static async #onToday(_event, _target) {
    const defaults = getDefaultDateRange(this._calendarId);
    this._startDate = defaults.startDate;
    this._endDate = defaults.endDate;
    this._scrollToToday = true;
    this._needsFill = true;
    await this.render();
  }

  /**
   * Close the scroll.
   * @param {PointerEvent} _event - The click event
   * @param {HTMLElement} _target - The clicked element
   */
  static async #onClose(_event, _target) {
    await this.close();
  }
}
