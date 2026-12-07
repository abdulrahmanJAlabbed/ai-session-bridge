import type { CompletenessStatus } from '@/core/schema';

export interface VirtualScrollItem<T> {
  stableKey: string;
  orderHint: number;
  data: T;
}

export interface VirtualScrollOptions<T> {
  /** Scrollable DOM container holding the conversation transcript. */
  scrollContainer: HTMLElement | null;
  /** Collect currently rendered visible messages from the DOM. */
  collectVisible: () => VirtualScrollItem<T>[];
  /** Optional sentinel check proving the true beginning of the conversation is loaded. */
  isAtBeginning?: () => boolean;
  /** Optional external cancellation signal. */
  signal?: AbortSignal;
  /** Progress callback after each scroll step. */
  onProgress?: (state: { collected: number; iteration: number; scrollTop: number }) => void;
  /** Safety ceiling on scroll iterations (default: 150). */
  maxIterations?: number;
  /** Number of consecutive unchanged scroll states before concluding top reached (default: 3). */
  maxStaleIterations?: number;
  /** Delay between scroll step and DOM settle check in ms (default: 120; 0 in unit tests). */
  stepDelayMs?: number;
  /** Restore original scrollTop when finished (default: true). */
  restoreScrollPosition?: boolean;
}

export interface VirtualScrollResult<T> {
  items: T[];
  completeness: CompletenessStatus;
  iterations: number;
  reversedScroller: boolean;
  cancelled: boolean;
  warnings: string[];
}

/**
 * Finds the nearest vertically scrollable ancestor container for a conversation element.
 */
export function findScrollableAncestor(startEl: Element | null): HTMLElement | null {
  let cur: HTMLElement | null = startEl instanceof HTMLElement ? startEl : null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(cur) : null;
    const overflowY = style?.overflowY || cur.style.overflowY || '';
    const canScroll = cur.scrollHeight > cur.clientHeight + 4;
    if (canScroll && (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay')) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return document.scrollingElement instanceof HTMLElement
    ? document.scrollingElement
    : document.documentElement;
}

/**
 * Detects whether a transcript scroller uses flex-direction: column-reverse
 * (where older messages live at negative scrollTop values, as observed on Claude).
 */
export function isColumnReverseScroller(el: HTMLElement): boolean {
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  if (style?.flexDirection === 'column-reverse' || el.style.flexDirection === 'column-reverse') {
    return true;
  }
  const before = el.scrollTop;
  el.scrollTop = -1;
  const reversed = el.scrollTop < 0;
  el.scrollTop = before;
  return reversed;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Progressive virtualized conversation harvester (Section 4):
 * - Captures currently rendered items BEFORE scrolling so virtualized windows never drop nodes.
 * - Handles both standard top-down scrollers AND column-reverse scrollers.
 * - Deduplicates by stable message key while preserving true chronological order across windows.
 * - Detects repeated scroll states, cancellation, missing scrollers, and max-iteration caps,
 *   NEVER falsely claiming `completeness: "complete"` when bounds cannot be established.
 */
export async function harvestVirtualizedConversation<T>(
  opts: VirtualScrollOptions<T>
): Promise<VirtualScrollResult<T>> {
  const maxIterations = opts.maxIterations ?? 150;
  const maxStale = opts.maxStaleIterations ?? 3;
  const stepDelayMs = opts.stepDelayMs ?? 120;
  const restorePos = opts.restoreScrollPosition ?? true;
  const warnings: string[] = [];

  const collectedMap = new Map<string, { orderHint: number; data: T }>();
  const recordVisible = (): number => {
    let added = 0;
    for (const item of opts.collectVisible()) {
      if (!collectedMap.has(item.stableKey)) {
        collectedMap.set(item.stableKey, { orderHint: item.orderHint, data: item.data });
        added += 1;
      } else {
        // Keep earliest known orderHint when sweeping upward from bottom -> top
        const existing = collectedMap.get(item.stableKey)!;
        if (item.orderHint < existing.orderHint) {
          existing.orderHint = item.orderHint;
        }
      }
    }
    return added;
  };

  // Step 1: Collect initially visible DOM messages before moving scroll position
  recordVisible();

  const container = opts.scrollContainer;
  if (!container) {
    warnings.push('No scrollable transcript container detected; extracted visible DOM only.');
    return {
      items: sortCollected(collectedMap),
      completeness: opts.isAtBeginning?.() ? 'complete' : 'unverified',
      iterations: 0,
      reversedScroller: false,
      cancelled: false,
      warnings,
    };
  }

  const originalScrollTop = container.scrollTop;
  const reversed = isColumnReverseScroller(container);
  const canScroll = container.scrollHeight > container.clientHeight + 2;

  if (!canScroll) {
    return {
      items: sortCollected(collectedMap),
      completeness: opts.isAtBeginning ? (opts.isAtBeginning() ? 'complete' : 'unverified') : 'complete',
      iterations: 0,
      reversedScroller: reversed,
      cancelled: false,
      warnings,
    };
  }

  let iterations = 0;
  let staleStreak = 0;
  let cancelled = false;
  let reachedTop = false;
  let confirmedBeginning = false;

  try {
    // Sweep progressively toward the oldest messages, collecting each viewport slice
    while (iterations < maxIterations) {
      if (opts.signal?.aborted) {
        cancelled = true;
        warnings.push('Extraction cancelled by user before reaching conversation start.');
        break;
      }

      const prevTop = container.scrollTop;
      const prevHeight = container.scrollHeight;
      const prevCount = collectedMap.size;
      const stepPx = Math.max(240, Math.floor((container.clientHeight || 600) * 0.75));

      const targetTop = reversed
        ? Math.max(-(container.scrollHeight - container.clientHeight), prevTop - stepPx)
        : Math.max(0, prevTop - stepPx);

      container.scrollTop = targetTop;
      container.dispatchEvent(new Event('scroll', { bubbles: false }));

      await sleep(stepDelayMs);
      const newlyAdded = recordVisible();
      iterations += 1;

      opts.onProgress?.({
        collected: collectedMap.size,
        iteration: iterations,
        scrollTop: container.scrollTop,
      });

      const atTopBound = reversed
        ? Math.abs(container.scrollTop) >= Math.max(0, container.scrollHeight - container.clientHeight - 2)
        : container.scrollTop <= 1;

      if (opts.isAtBeginning?.() && atTopBound && newlyAdded === 0) {
        reachedTop = true;
        confirmedBeginning = true;
        break;
      }

      const unchanged =
        container.scrollTop === prevTop &&
        container.scrollHeight === prevHeight &&
        collectedMap.size === prevCount;

      if (unchanged || (atTopBound && newlyAdded === 0)) {
        staleStreak += 1;
        if (staleStreak >= maxStale) {
          reachedTop = atTopBound;
          confirmedBeginning = opts.isAtBeginning ? opts.isAtBeginning() : atTopBound;
          break;
        }
      } else {
        staleStreak = 0;
      }
    }

    if (!cancelled && iterations >= maxIterations && !reachedTop) {
      warnings.push(`Reached scroll safety ceiling (${maxIterations} iterations); export may be partial.`);
    }
  } finally {
    if (restorePos) {
      container.scrollTop = originalScrollTop;
    }
  }

  let completeness: CompletenessStatus;
  if (cancelled) {
    completeness = 'partial';
  } else if (iterations >= maxIterations && !reachedTop) {
    completeness = 'partial';
  } else if (reachedTop && confirmedBeginning) {
    completeness = 'complete';
  } else {
    completeness = 'unverified';
  }

  return {
    items: sortCollected(collectedMap),
    completeness,
    iterations,
    reversedScroller: reversed,
    cancelled,
    warnings,
  };
}

function sortCollected<T>(map: Map<string, { orderHint: number; data: T }>): T[] {
  return Array.from(map.values())
    .sort((a, b) => a.orderHint - b.orderHint)
    .map((entry) => entry.data);
}
