export interface SortMenuClassList {
  add(...tokens: string[]): void;
  remove(...tokens: string[]): void;
  contains(token: string): boolean;
}

export interface SortMenuElementLike {
  classList: SortMenuClassList;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  focus?: () => void;
}

export interface SortOptionLike {
  tabIndex: number;
  dataset?: { value?: string };
}

export interface SortMenuTimers {
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  requestAnimationFrame: (fn: () => void) => number;
  cancelAnimationFrame: (id: number) => void;
}

export interface SortMenuControllerOptions {
  dropdown: { contains: (node: unknown) => boolean };
  trigger: SortMenuElementLike;
  menu: SortMenuElementLike;
  options: readonly SortOptionLike[];
  closeDelayMs?: number;
  timers?: SortMenuTimers;
  onSelect?: (value: string, option: SortOptionLike) => void;
}

export interface SortMenuController {
  isOpen(): boolean;
  open(): void;
  close(opts?: { restoreFocus?: boolean }): void;
  toggle(): void;
  selectOption(option: SortOptionLike): void;
  handleDocumentClick(target: unknown): void;
  handleKeyDown(key: string): boolean;
  destroy(): void;
}

function defaultTimers(): SortMenuTimers {
  return {
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    requestAnimationFrame: (fn) => window.requestAnimationFrame(fn),
    cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
  };
}

export function createSortMenuController(opts: SortMenuControllerOptions): SortMenuController {
  const { dropdown, trigger, menu, options, onSelect } = opts;
  const closeDelayMs = opts.closeDelayMs ?? 300;
  const timers = opts.timers ?? defaultTimers();

  let openState = false;
  let closeTimerId: number | null = null;
  let openRafId: number | null = null;

  function syncClosedInteractivity() {
    menu.setAttribute('inert', '');
    menu.setAttribute('aria-hidden', 'true');
    for (const option of options) {
      option.tabIndex = -1;
    }
  }

  function syncOpenInteractivity() {
    menu.removeAttribute('inert');
    menu.removeAttribute('aria-hidden');
    for (const option of options) {
      option.tabIndex = 0;
    }
  }

  function cancelPending() {
    if (closeTimerId !== null) {
      timers.clearTimeout(closeTimerId);
      closeTimerId = null;
    }
    if (openRafId !== null) {
      timers.cancelAnimationFrame(openRafId);
      openRafId = null;
    }
  }

  // Ensure deterministic closed initial state
  trigger.setAttribute('aria-expanded', 'false');
  syncClosedInteractivity();

  function open() {
    if (openState) return;
    cancelPending();
    openState = true;
    trigger.setAttribute('aria-expanded', 'true');
    syncOpenInteractivity();
    menu.classList.remove('hidden');
    openRafId = timers.requestAnimationFrame(() => {
      openRafId = null;
      if (!openState) return;
      menu.classList.remove('opacity-0', 'translate-y-2');
    });
  }

  function close({ restoreFocus = false }: { restoreFocus?: boolean } = {}) {
    if (!openState) return;
    cancelPending();
    openState = false;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && typeof trigger.focus === 'function') {
      trigger.focus();
    }
    syncClosedInteractivity();
    menu.classList.add('opacity-0', 'translate-y-2');
    closeTimerId = timers.setTimeout(() => {
      closeTimerId = null;
      if (!openState) {
        menu.classList.add('hidden');
      }
    }, closeDelayMs);
  }

  function toggle() {
    if (openState) {
      close();
    } else {
      open();
    }
  }

  function selectOption(option: SortOptionLike) {
    if (!openState) return;
    const value = option.dataset?.value ?? '';
    if (onSelect && value) {
      onSelect(value, option);
    }
    close({ restoreFocus: true });
  }

  function handleDocumentClick(target: unknown) {
    if (!openState) return;
    if (target && dropdown.contains(target)) return;
    close({ restoreFocus: false });
  }

  function handleKeyDown(key: string): boolean {
    if (key === 'Escape' && openState) {
      close({ restoreFocus: true });
      return true;
    }
    return false;
  }

  function destroy() {
    cancelPending();
  }

  return {
    isOpen: () => openState,
    open,
    close,
    toggle,
    selectOption,
    handleDocumentClick,
    handleKeyDown,
    destroy,
  };
}

export function initResourcesCatalogSort(doc: Document = document): SortMenuController | null {
  const searchInput = doc.getElementById('res-search-input') as HTMLInputElement | null;
  const dropdown = doc.getElementById('res-sort-dropdown');
  const sortTrigger = doc.getElementById('sort-trigger');
  const sortMenu = doc.getElementById('sort-menu');
  const selectedLabel = doc.getElementById('selected-sort-label');
  const sortOpts = Array.from(doc.querySelectorAll<HTMLButtonElement>('.sort-opt'));
  const resGrid = doc.getElementById('res-grid');
  const resCards = Array.from(doc.querySelectorAll<HTMLElement>('.res-card'));
  const emptyState = doc.getElementById('res-empty');

  if (!searchInput || !dropdown || !sortTrigger || !sortMenu || !selectedLabel || !resGrid || !emptyState) {
    return null;
  }

  let currentSort = 'time-desc';

  function updateDisplay() {
    const query = searchInput!.value.toLowerCase().trim();

    const visibleCards = resCards.filter((card) => {
      const name = card.dataset.name || '';
      const author = card.dataset.author || '';
      const tags = card.dataset.tags || '';
      const match = name.includes(query) || author.includes(query) || tags.includes(query);
      card.style.display = match ? '' : 'none';
      return match;
    });

    visibleCards.sort((a, b) => {
      if (currentSort === 'time-desc') return Number(b.dataset.time) - Number(a.dataset.time);
      if (currentSort === 'time-asc') return Number(a.dataset.time) - Number(b.dataset.time);
      if (currentSort === 'likes-desc') return Number(b.dataset.likes) - Number(a.dataset.likes);
      if (currentSort === 'likes-asc') return Number(a.dataset.likes) - Number(b.dataset.likes);
      return 0;
    });

    visibleCards.forEach((card) => resGrid!.appendChild(card));

    if (visibleCards.length === 0 && resCards.length > 0) {
      emptyState!.classList.remove('hidden');
      resGrid!.classList.add('hidden');
    } else {
      emptyState!.classList.add('hidden');
      resGrid!.classList.remove('hidden');
    }
  }

  const controller = createSortMenuController({
    dropdown: { contains: (node) => node instanceof Node && dropdown.contains(node) },
    trigger: sortTrigger,
    menu: sortMenu,
    options: sortOpts,
    onSelect: (value, option) => {
      currentSort = value;
      const btn = option as HTMLButtonElement;
      const labelSpan = btn.querySelector('span');
      if (labelSpan) {
        selectedLabel.textContent = labelSpan.textContent;
      }
      updateDisplay();
    },
  });

  sortTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    controller.toggle();
  });

  sortOpts.forEach((opt) => {
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      controller.selectOption(opt);
    });
  });

  doc.addEventListener('click', (e) => {
    controller.handleDocumentClick(e.target);
  });

  doc.addEventListener('keydown', (e) => {
    if (controller.handleKeyDown(e.key)) {
      e.preventDefault();
    }
  });

  searchInput.addEventListener('input', updateDisplay);

  return controller;
}
