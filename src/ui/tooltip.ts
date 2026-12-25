const SHOW_DELAY_MS = 160;
const GAP = 10;
const VIEWPORT_MARGIN = 10;

let initialized = false;

function liftNativeTitle(el: Element | null): HTMLElement | null {
  let node: Element | null = el;
  let found: HTMLElement | null = null;

  while (node && node !== document.documentElement) {
    if (node instanceof HTMLElement) {
      const nativeTitle = node.getAttribute('title');
      if (nativeTitle !== null) {
        if (nativeTitle.trim() && !node.dataset.tip) {
          node.dataset.tip = nativeTitle.trim();
        }
        node.removeAttribute('title');
      }
      if (!found && node.dataset.tip?.trim()) {
        found = node;
      }
    }
    node = node.parentElement;
  }

  return found;
}

function isCoarseTouchOnlyDevice(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none) and (pointer: coarse)').matches
  );
}

/**
 * Initializes Joy Match's single reusable jade-cream tooltip element and
 * defensively converts any native `title` attributes into `data-tip`.
 */
export function initGameTooltips(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  // Lift any pre-existing native title attributes in initial DOM
  document.querySelectorAll('[title]').forEach((el) => {
    liftNativeTitle(el);
  });

  const tipEl = document.createElement('div');
  tipEl.className = 'game-tooltip';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tipEl);

  let activeAnchor: HTMLElement | null = null;
  let showTimer: number | null = null;
  let lastTouchTs = 0;

  const clearShowTimer = (): void => {
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const hide = (): void => {
    clearShowTimer();
    activeAnchor = null;
    tipEl.classList.remove('is-visible');
    tipEl.setAttribute('aria-hidden', 'true');
  };

  const positionTooltip = (anchor: HTMLElement): void => {
    const rect = anchor.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hide();
      return;
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tipW = tipEl.offsetWidth;
    const tipH = tipEl.offsetHeight;

    const anchorCenterX = rect.left + rect.width / 2;
    let left = anchorCenterX - tipW / 2;
    left = Math.max(VIEWPORT_MARGIN, Math.min(vw - tipW - VIEWPORT_MARGIN, left));

    // Prefer above; flip below when near the top of the viewport
    const canPlaceTop = rect.top - tipH - GAP >= VIEWPORT_MARGIN;
    const canPlaceBottom = rect.bottom + tipH + GAP <= vh - VIEWPORT_MARGIN;
    let placement: 'top' | 'bottom' = canPlaceTop || !canPlaceBottom ? 'top' : 'bottom';

    let top = placement === 'top' ? rect.top - tipH - GAP : rect.bottom + GAP;
    if (top < VIEWPORT_MARGIN) {
      placement = 'bottom';
      top = Math.min(vh - tipH - VIEWPORT_MARGIN, rect.bottom + GAP);
    } else if (top + tipH > vh - VIEWPORT_MARGIN) {
      placement = 'top';
      top = Math.max(VIEWPORT_MARGIN, rect.top - tipH - GAP);
    }

    const arrowX = Math.max(14, Math.min(tipW - 14, anchorCenterX - left));
    tipEl.dataset.placement = placement;
    tipEl.style.setProperty('--tip-arrow-x', `${Math.round(arrowX)}px`);
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  };

  const showNow = (anchor: HTMLElement): void => {
    if (!anchor.isConnected) {
      hide();
      return;
    }
    const text = anchor.dataset.tip?.trim();
    if (!text) {
      hide();
      return;
    }

    tipEl.textContent = text;
    tipEl.setAttribute('aria-hidden', 'false');
    // Measure and position before revealing
    positionTooltip(anchor);
    tipEl.classList.add('is-visible');
  };

  const scheduleShow = (anchor: HTMLElement, delayMs: number): void => {
    if (activeAnchor === anchor && tipEl.classList.contains('is-visible')) {
      const text = anchor.dataset.tip?.trim();
      if (text && tipEl.textContent !== text) {
        tipEl.textContent = text;
        positionTooltip(anchor);
      }
      return;
    }

    clearShowTimer();
    activeAnchor = anchor;
    showTimer = window.setTimeout(() => {
      showTimer = null;
      if (activeAnchor === anchor) {
        showNow(anchor);
      }
    }, delayMs);
  };

  document.addEventListener(
    'touchstart',
    () => {
      lastTouchTs = performance.now();
      hide();
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    'pointerover',
    (e: PointerEvent) => {
      const anchor = liftNativeTitle(e.target instanceof Element ? e.target : null);
      if (e.pointerType === 'touch' || isCoarseTouchOnlyDevice()) return;
      if (performance.now() - lastTouchTs < 700) return;

      if (!anchor) {
        if (activeAnchor) hide();
        return;
      }
      scheduleShow(anchor, SHOW_DELAY_MS);
    },
    true,
  );

  document.addEventListener(
    'pointerout',
    (e: PointerEvent) => {
      if (!activeAnchor) return;
      const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (related && activeAnchor.contains(related)) return;
      hide();
    },
    true,
  );

  document.addEventListener(
    'focusin',
    (e: FocusEvent) => {
      const anchor = liftNativeTitle(e.target instanceof Element ? e.target : null);
      if (isCoarseTouchOnlyDevice() || performance.now() - lastTouchTs < 700) return;
      if (!anchor) return;
      if (anchor.matches(':focus-visible')) {
        scheduleShow(anchor, SHOW_DELAY_MS);
      }
    },
    true,
  );

  document.addEventListener('focusout', hide, true);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('click', hide, true);
  document.addEventListener('scroll', hide, { capture: true, passive: true });
  window.addEventListener('resize', hide, { passive: true });
  window.addEventListener('blur', hide);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
}
