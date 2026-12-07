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
  /** Safety ceiling on scroll iterations (default: 200). */
  maxIterations?: number;
  /** Number of consecutive unchanged scroll states before concluding top reached (default: 4 live / 3 test). */
  maxStaleIterations?: number;
  /** Delay between scroll step and DOM settle check in ms (default: 120; 0 in unit tests). */
  stepDelayMs?: number;
  /** Wall-clock budget for the upward phase (default: 60s live, unlimited when stepDelayMs is 0). */
  maxDurationMs?: number;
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
  debugLog: string[];
}

function getParentCrossingShadow(el: HTMLElement): HTMLElement | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode?.();
  if (root && 'host' in root && (root as ShadowRoot).host instanceof HTMLElement) {
    return (root as ShadowRoot).host as HTMLElement;
  }
  return null;
}

function describeElement(el: HTMLElement | null): string {
  if (!el) return 'null';
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : '';
  const cls =
    typeof el.className === 'string' && el.className.trim()
      ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
      : '';
  return `${tag}${id}${cls}(top=${Math.round(el.scrollTop)},h=${Math.round(el.scrollHeight)},ch=${Math.round(el.clientHeight)})`;
}

/**
 * Finds the nearest vertically scrollable ancestor container for a conversation element,
 * crossing Shadow DOM boundaries and supporting custom scroll elements (e.g. Angular `infinite-scroller`).
 */
export function findScrollableAncestor(startEl: Element | null): HTMLElement | null {
  let cur: HTMLElement | null = startEl instanceof HTMLElement ? startEl : null;
  let bestStyled: HTMLElement | null = null;
  let bestStyledRange = -1;
  let bestFallback: HTMLElement | null = null;
  let bestFallbackRange = -1;

  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(cur) : null;
    const overflowY = style?.overflowY || cur.style.overflowY || '';
    const scrollRange = cur.scrollHeight - cur.clientHeight;
    const canScroll = scrollRange > 4;
    if (canScroll && (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay')) {
      if (!bestStyled || (scrollRange > bestStyledRange + 40 && cur.clientHeight >= 120)) {
        bestStyled = cur;
        bestStyledRange = scrollRange;
      }
    } else if (canScroll && cur.clientHeight > 80) {
      if (!bestFallback || scrollRange > bestFallbackRange + 40) {
        bestFallback = cur;
        bestFallbackRange = scrollRange;
      }
    }
    cur = getParentCrossingShadow(cur);
  }
  if (bestStyled) return bestStyled;
  if (bestFallback) return bestFallback;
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

function triggerScrollEvents(container: HTMLElement, targetTop: number, deltaY: number, isLive: boolean): void {
  container.scrollTop = targetTop;
  if (isLive && typeof container.scrollTo === 'function') {
    try {
      container.scrollTo({ top: targetTop, behavior: 'instant' as ScrollBehavior });
    } catch {
      try {
        container.scrollTo(0, targetTop);
      } catch {
        /* ignore */
      }
    }
  }
  container.dispatchEvent(new Event('scroll', { bubbles: true }));
  if (isLive && typeof WheelEvent !== 'undefined') {
    try {
      container.dispatchEvent(
        new WheelEvent('wheel', { deltaY, deltaMode: 0, bubbles: true, cancelable: true })
      );
    } catch {
      /* ignore */
    }
  }
}

/**
 * Progressive bidirectional virtualized conversation harvester (Section 4):
 * - Phase 1: Climbs progressively UP toward the oldest messages, triggering lazy-load history
 *   RPCs (e.g. Gemini `infinite-scroller`) with patient settle polling so network fetches finish
 *   before concluding the conversation start has been reached.
 * - Phase 2 (live browser): Sweeps cleanly DOWN from top to bottom so messages below the initial
 *   viewport (or remounted virtual slices) are also captured in exact chronological order.
 * - Preserves zero-delay fast path (`stepDelayMs === 0`) for unit & stress benchmarks.
 */
export async function harvestVirtualizedConversation<T>(
  opts: VirtualScrollOptions<T>
): Promise<VirtualScrollResult<T>> {
  const stepDelayMs = opts.stepDelayMs ?? 120;
  const isLive = stepDelayMs > 0;
  const maxIterations = opts.maxIterations ?? (isLive ? 220 : 150);
  const maxStale = opts.maxStaleIterations ?? (isLive ? 5 : 3);
  const restorePos = opts.restoreScrollPosition ?? true;
  const warnings: string[] = [];
  const debugLog: string[] = [];
  const log = (msg: string) => {
    debugLog.push(msg);
    if (isLive && typeof console !== 'undefined' && console.info) {
      console.info(`[AI Session Bridge] ${msg}`);
    }
  };

  const collectedMap = new Map<string, { orderHint: number; data: T }>();
  const recordVisible = (preferLatestOrder = false): number => {
    let added = 0;
    for (const item of opts.collectVisible()) {
      if (!collectedMap.has(item.stableKey)) {
        collectedMap.set(item.stableKey, { orderHint: item.orderHint, data: item.data });
        added += 1;
      } else {
        const existing = collectedMap.get(item.stableKey)!;
        if (preferLatestOrder) {
          existing.orderHint = item.orderHint;
          existing.data = item.data;
        } else if (item.orderHint < existing.orderHint) {
          existing.orderHint = item.orderHint;
        }
      }
    }
    return added;
  };

  // Step 1: Collect initially visible DOM messages before moving scroll position
  const initialCount = recordVisible();
  const container = opts.scrollContainer;
  log(`start: container=${describeElement(container)} initialItems=${initialCount}`);

  if (!container) {
    warnings.push('No scrollable transcript container detected; extracted visible DOM only.');
    return {
      items: sortCollected(collectedMap),
      completeness: opts.isAtBeginning?.() ? 'complete' : 'unverified',
      iterations: 0,
      reversedScroller: false,
      cancelled: false,
      warnings,
      debugLog,
    };
  }

  const originalScrollTop = container.scrollTop;
  const reversed = isColumnReverseScroller(container);
  const canScroll = container.scrollHeight > container.clientHeight + 2;

  if (!canScroll) {
    log(`non-scrollable container (h=${container.scrollHeight}, ch=${container.clientHeight}); returning ${collectedMap.size} items`);
    return {
      items: sortCollected(collectedMap),
      completeness: opts.isAtBeginning ? (opts.isAtBeginning() ? 'complete' : 'unverified') : 'complete',
      iterations: 0,
      reversedScroller: reversed,
      cancelled: false,
      warnings,
      debugLog,
    };
  }

  let iterations = 0;
  let staleStreak = 0;
  let cancelled = false;
  let reachedTop = false;
  let confirmedBeginning = false;
  let timedOut = false;
  const upBudget = opts.maxDurationMs ?? (isLive ? 60_000 : 0);
  const upDeadline = upBudget > 0 ? Date.now() + upBudget : 0;

  try {
    // Phase 1: Sweep progressively UP toward the oldest messages, triggering lazy history loads
    while (iterations < maxIterations) {
      if (opts.signal?.aborted) {
        cancelled = true;
        warnings.push('Extraction cancelled by user before reaching conversation start.');
        break;
      }

      if (upDeadline && Date.now() > upDeadline) {
        timedOut = true;
        warnings.push(`Upward scroll stopped after ${Math.round(upBudget / 1000)}s budget; export may be partial.`);
        log(`up-timeout after ${iterations} steps (total=${collectedMap.size})`);
        break;
      }
      const prevTop = container.scrollTop;
      const prevHeight = container.scrollHeight;
      const prevCount = collectedMap.size;
      const stepPx = Math.max(240, Math.floor((container.clientHeight || 600) * 0.75));

      const targetTop = reversed
        ? Math.max(-(container.scrollHeight - container.clientHeight), prevTop - stepPx)
        : Math.max(0, prevTop - stepPx);

      triggerScrollEvents(container, targetTop, -stepPx, isLive);

      const atTargetTop = reversed
        ? Math.abs(container.scrollTop) >= Math.max(0, container.scrollHeight - container.clientHeight - 2)
        : container.scrollTop <= 2;

      // CRITICAL for Gemini/ChatGPT lazy-load infinite scrollers:
      // When hitting top (scrollTop <= 2) in a live browser, wait longer (450–550ms per probe)
      // so the site's async RPC has time to fetch and prepend older messages!
      const waitDuration = isLive && atTargetTop ? Math.max(stepDelayMs * 4, 480) : stepDelayMs;
      await sleep(waitDuration);

      const newlyAdded = recordVisible(false);
      iterations += 1;

      const heightGrew = container.scrollHeight > prevHeight + 4;
      const scrollShiftedAwayFromTop = !reversed && atTargetTop && container.scrollTop > 10;

      if (newlyAdded > 0 || heightGrew || iterations === 1 || iterations % 10 === 0) {
        log(
          `up#${iterations}: top=${Math.round(prevTop)}->${Math.round(container.scrollTop)} h=${Math.round(prevHeight)}->${Math.round(container.scrollHeight)} +${newlyAdded} (total=${collectedMap.size})`
        );
      }

      opts.onProgress?.({
        collected: collectedMap.size,
        iteration: iterations,
        scrollTop: container.scrollTop,
      });

      const atTopBound = reversed
        ? Math.abs(container.scrollTop) >= Math.max(0, container.scrollHeight - container.clientHeight - 2)
        : container.scrollTop <= 2;

      // Fast-path early exit ONLY in zero-delay test mode when sentinel explicitly confirms top;
      // in live browsers always verify across `maxStale` probes so lazy RPCs are never cut off!
      if (!isLive && opts.isAtBeginning?.() && atTopBound && newlyAdded === 0) {
        reachedTop = true;
        confirmedBeginning = true;
        break;
      }

      const madeProgress = newlyAdded > 0 || heightGrew || scrollShiftedAwayFromTop;
      const unchanged =
        !madeProgress &&
        container.scrollTop === prevTop &&
        container.scrollHeight === prevHeight &&
        collectedMap.size === prevCount;

      if (unchanged || (!madeProgress && atTopBound)) {
        staleStreak += 1;
        if (isLive && atTopBound && staleStreak < maxStale) {
          // Gently nudge down 80px and back to 0 to re-arm intersection/scroll observers on Angular/React
          triggerScrollEvents(container, reversed ? 0 : Math.min(80, container.scrollHeight), 80, true);
          await sleep(80);
          triggerScrollEvents(container, reversed ? -(container.scrollHeight - container.clientHeight) : 0, -400, true);
        }
        if (staleStreak >= maxStale) {
          reachedTop = atTopBound;
          confirmedBeginning = opts.isAtBeginning ? opts.isAtBeginning() : atTopBound;
          log(`up-done after ${iterations} steps (stale=${staleStreak}, atTop=${atTopBound}, total=${collectedMap.size})`);
          break;
        }
      } else {
        staleStreak = 0;
      }
    }

    // Phase 2 (live browser): Sweep cleanly DOWN from top -> bottom so messages below the initial
    // viewport are captured too and orderHints reflect exact top-to-bottom chronology.
    if (isLive && !cancelled && !reversed && iterations < maxIterations) {
      const downDeadline = Date.now() + 25_000;
      const initialMaxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      if (initialMaxTop > 40) {
        const downStep = Math.max(320, Math.floor((container.clientHeight || 600) * 0.85));
        let pos = 0;
        let downSteps = 0;
        const maxDownSteps = Math.min(200, Math.max(30, maxIterations - iterations));
        while (downSteps < maxDownSteps) {
          if (Date.now() > downDeadline) {
            timedOut = true;
            warnings.push('Downward sweep stopped after 25s budget; export may be partial.');
            break;
          }
          if (opts.signal?.aborted) {
            cancelled = true;
            break;
          }
          const currentMaxTop = Math.max(0, container.scrollHeight - container.clientHeight);
          const clamped = Math.min(pos, currentMaxTop);
          triggerScrollEvents(container, clamped, downStep, true);
          await sleep(Math.min(stepDelayMs, 110));
          const added = recordVisible(true);
          downSteps += 1;
          iterations += 1;
          if (added > 0) {
            log(`down#${downSteps}: top=${Math.round(clamped)} +${added} (total=${collectedMap.size})`);
          }
          if (clamped >= Math.max(0, container.scrollHeight - container.clientHeight) - 2) {
            break;
          }
          pos += downStep;
        }
        log(`down-done after ${downSteps} steps (final total=${collectedMap.size})`);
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
  if (cancelled || timedOut) {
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
    debugLog,
  };
}

function sortCollected<T>(map: Map<string, { orderHint: number; data: T }>): T[] {
  return Array.from(map.values())
    .sort((a, b) => a.orderHint - b.orderHint)
    .map((entry) => entry.data);
}
