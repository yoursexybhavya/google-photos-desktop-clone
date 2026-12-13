import nodeAssert from 'node:assert/strict';
import type { CdpClient } from './cdp-client';

export function assert(cond: unknown, msg = 'Assertion failed'): asserts cond {
  if (!cond) {
    throw new Error(msg);
  }
}

export function assertEqual<T>(actual: T, expected: T, msg?: string): void {
  try {
    nodeAssert.deepStrictEqual(actual, expected);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(msg ? `${msg}: ${detail}` : detail);
  }
}

export function assertIncludes(
  haystack: string | readonly unknown[],
  needle: unknown,
  msg?: string
): void {
  if (typeof haystack === 'string') {
    const needleStr = String(needle);
    if (!haystack.includes(needleStr)) {
      throw new Error(
        msg
          ? `${msg}: expected ${JSON.stringify(haystack)} to include ${JSON.stringify(needleStr)}`
          : `Expected ${JSON.stringify(haystack)} to include ${JSON.stringify(needleStr)}`
      );
    }
    return;
  }

  if (!haystack.includes(needle)) {
    throw new Error(
      msg
        ? `${msg}: expected array to include ${JSON.stringify(needle)}`
        : `Expected array to include ${JSON.stringify(needle)}`
    );
  }
}

export function assertMatch(actual: string, pattern: RegExp, msg?: string): void {
  if (!pattern.test(actual)) {
    throw new Error(
      msg
        ? `${msg}: expected ${JSON.stringify(actual)} to match ${pattern.toString()}`
        : `Expected ${JSON.stringify(actual)} to match ${pattern.toString()}`
    );
  }
}

export function assertGreaterThan(actual: number, minExclusive: number, msg?: string): void {
  if (!(actual > minExclusive)) {
    throw new Error(
      msg
        ? `${msg}: expected ${actual} > ${minExclusive}`
        : `Expected ${actual} > ${minExclusive}`
    );
  }
}

export async function assertNoHorizontalOverflow(
  cdp: CdpClient,
  containerSelector = '[data-testid="timeline-scroll"]',
  itemSelector = '[data-testid^="timeline-tile-"]'
): Promise<void> {
  const result = await cdp.evaluate(
    (cSel: string, iSel: string) => {
      const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const docInfo = {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
      const container = document.querySelector(cSel);
      if (!container) {
        return {
          ok: !docOverflow,
          docOverflow,
          docInfo,
          containerFound: false,
          overflowingItems: [] as string[],
        };
      }
      const cRect = container.getBoundingClientRect();
      const containerScrollOverflow = container.scrollWidth > container.clientWidth + 2;
      const overflowingItems: string[] = [];
      const items = Array.from(container.querySelectorAll(iSel));
      for (const item of items) {
        const rect = item.getBoundingClientRect();
        if (rect.width > 0 && rect.right > cRect.right + 1.5) {
          const id = item.getAttribute('data-testid') || item.tagName;
          overflowingItems.push(`${id} (right=${rect.right.toFixed(1)} > containerRight=${cRect.right.toFixed(1)})`);
          if (overflowingItems.length >= 10) break;
        }
      }
      return {
        ok: !docOverflow && !containerScrollOverflow && overflowingItems.length === 0,
        docOverflow,
        docInfo,
        containerFound: true,
        containerScrollOverflow,
        containerScrollWidth: container.scrollWidth,
        containerClientWidth: container.clientWidth,
        overflowingItems,
      };
    },
    containerSelector,
    itemSelector
  );

  if (!result.ok) {
    throw new Error(`Horizontal overflow detected: ${JSON.stringify(result)}`);
  }
}

export async function assertImageLoaded(
  cdp: CdpClient,
  selector: string,
  timeoutMs = 6000
): Promise<{ naturalWidth: number; naturalHeight: number }> {
  try {
    await cdp.waitForCondition(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        return Boolean(el && el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0);
      })()`,
      timeoutMs,
      `image loaded (${selector})`
    );
  } catch {
    const info = await cdp.evaluate((sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return { exists: false };
      if (!(el instanceof HTMLImageElement)) return { exists: true, tagName: el.tagName };
      return {
        exists: true,
        src: el.currentSrc || el.src,
        complete: el.complete,
        naturalWidth: el.naturalWidth,
        naturalHeight: el.naturalHeight,
      };
    }, selector);
    throw new Error(`Image did not load cleanly for selector "${selector}": ${JSON.stringify(info)}`);
  }

  return cdp.evaluate((sel: string) => {
    const el = document.querySelector(sel) as HTMLImageElement | null;
    return {
      naturalWidth: el?.naturalWidth ?? 0,
      naturalHeight: el?.naturalHeight ?? 0,
    };
  }, selector);
}

export async function assertNoOverlap(
  cdp: CdpClient,
  selectorA: string,
  selectorB: string,
  tolerancePx = 0
): Promise<void> {
  const res = await cdp.evaluate((selA: string, selB: string, tol: number) => {
    const elA = document.querySelector(selA);
    const elB = document.querySelector(selB);
    if (!elA) {
      return { ok: false, error: `Element A not found: ${selA}` };
    }
    if (!elB) {
      return { ok: false, error: `Element B not found: ${selB}` };
    }
    const a = elA.getBoundingClientRect();
    const b = elB.getBoundingClientRect();
    if (a.width <= 0 || a.height <= 0) {
      return { ok: false, error: `Element A has zero dimensions (${a.width}x${a.height}): ${selA}` };
    }
    if (b.width <= 0 || b.height <= 0) {
      return { ok: false, error: `Element B has zero dimensions (${b.width}x${b.height}): ${selB}` };
    }
    const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    const overlapped = overlapX > tol && overlapY > tol;
    return {
      ok: !overlapped,
      overlapX,
      overlapY,
      rectA: { left: a.left, top: a.top, right: a.right, bottom: a.bottom, width: a.width, height: a.height },
      rectB: { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height },
    };
  }, selectorA, selectorB, tolerancePx);

  if (!res.ok) {
    if ('error' in res && res.error) {
      throw new Error(res.error);
    }
    throw new Error(
      `Elements overlap beyond tolerance (${tolerancePx}px) between "${selectorA}" and "${selectorB}": ${JSON.stringify(res)}`
    );
  }
}

export async function assertButtonsInlineAligned(
  cdp: CdpClient,
  containerSelector: string,
  buttonSelector = 'button'
): Promise<void> {
  const res = await cdp.evaluate((cSel: string, bSel: string) => {
    const container = document.querySelector(cSel);
    if (!container) {
      return { ok: false, error: `Container not found: ${cSel}` };
    }
    const allBtns = Array.from(container.querySelectorAll(bSel));
    const visibleRects: Array<{
      label: string;
      left: number;
      right: number;
      top: number;
      bottom: number;
      centerY: number;
    }> = [];
    for (const btn of allBtns) {
      const cs = window.getComputedStyle(btn);
      const r = btn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden') {
        visibleRects.push({
          label: btn.getAttribute('data-testid') || btn.getAttribute('aria-label') || (btn.textContent ?? '').trim() || btn.tagName,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          centerY: r.top + r.height / 2,
        });
      }
    }
    if (visibleRects.length === 0) {
      return { ok: false, error: `No visible buttons matching "${bSel}" inside "${cSel}"` };
    }
    const centerYs = visibleRects.map((b) => b.centerY);
    const minCenterY = Math.min(...centerYs);
    const maxCenterY = Math.max(...centerYs);
    const verticalSpread = maxCenterY - minCenterY;
    if (verticalSpread > 6) {
      return {
        ok: false,
        error: `Buttons are not inline-aligned vertically (spread=${verticalSpread.toFixed(2)}px > 6px): ${JSON.stringify(visibleRects)}`,
      };
    }
    const sorted = [...visibleRects].sort((a, b) => a.left - b.left);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const next = sorted[i];
      if (next.left < prev.right - 1) {
        return {
          ok: false,
          error: `Adjacent buttons overlap horizontally ("${prev.label}" right=${prev.right.toFixed(1)} vs "${next.label}" left=${next.left.toFixed(1)})`,
        };
      }
    }
    return { ok: true };
  }, containerSelector, buttonSelector);

  if (!res.ok) {
    throw new Error(res.error ?? `Buttons not inline aligned in "${containerSelector}"`);
  }
}

export async function assertElementsWithinBounds(
  cdp: CdpClient,
  containerSelector: string,
  itemSelector: string,
  tolerancePx = 2
): Promise<void> {
  const res = await cdp.evaluate(
    (cSel: string, iSel: string, tol: number) => {
      const container = document.querySelector(cSel);
      if (!container) {
        return { ok: false, error: `Container not found: ${cSel}` };
      }
      const cRect = container.getBoundingClientRect();
      const cs = window.getComputedStyle(container);
      const isVertScrollable =
        (cs.overflowY === 'auto' || cs.overflowY === 'scroll') &&
        container.scrollHeight > container.clientHeight + tol;

      const items = Array.from(container.querySelectorAll(iSel));
      const visibleItems = items.filter((item) => {
        const ics = window.getComputedStyle(item);
        const r = item.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && ics.display !== 'none' && ics.visibility !== 'hidden';
      });
      if (visibleItems.length === 0) {
        return { ok: false, error: `No visible items matching "${iSel}" inside "${cSel}"` };
      }

      const violations: string[] = [];
      if (container.scrollWidth > container.clientWidth + tol) {
        violations.push(
          `container scrollWidth (${container.scrollWidth}) > clientWidth (${container.clientWidth}) + ${tol}`
        );
      }

      for (const item of visibleItems) {
        const r = item.getBoundingClientRect();
        const id = item.getAttribute('data-testid') || item.getAttribute('aria-label') || item.tagName;
        const horizBad = r.left < cRect.left - tol || r.right > cRect.right + tol;
        const vertBad = !isVertScrollable && (r.top < cRect.top - tol || r.bottom > cRect.bottom + tol);
        if (horizBad || vertBad) {
          violations.push(
            `${id} [L=${r.left.toFixed(1)}, T=${r.top.toFixed(1)}, R=${r.right.toFixed(1)}, B=${r.bottom.toFixed(1)}] outside container [L=${cRect.left.toFixed(1)}, T=${cRect.top.toFixed(1)}, R=${cRect.right.toFixed(1)}, B=${cRect.bottom.toFixed(1)}]`
          );
          if (violations.length >= 10) break;
        }
      }

      if (violations.length > 0) {
        return {
          ok: false,
          error: `Elements exceed bounds of "${cSel}" (vertScrollable=${isVertScrollable}, tol=${tol}px): ${violations.join('; ')}`,
        };
      }
      return { ok: true };
    },
    containerSelector,
    itemSelector,
    tolerancePx
  );

  if (!res.ok) {
    throw new Error(res.error ?? `Elements out of bounds in "${containerSelector}"`);
  }
}

export async function assertOccludedOrDetached(
  cdp: CdpClient,
  selector: string,
  fallbackCoords?: { x: number; y: number }
): Promise<void> {
  const hit = await cdp.isElementHitTestable(selector);

  if (!hit.exists) {
    if (fallbackCoords) {
      const fb = await cdp.evaluate(
        (sel: string, x: number, y: number) => {
          const topEl = document.elementFromPoint(x, y);
          if (!topEl) return { ok: true };
          const hitSelf = topEl.matches(sel) || Boolean(topEl.closest(sel));
          return {
            ok: !hitSelf,
            topTag: topEl.tagName.toLowerCase(),
            topTestId: topEl.getAttribute('data-testid') ?? topEl.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
          };
        },
        selector,
        fallbackCoords.x,
        fallbackCoords.y
      );
      if (!fb.ok) {
        throw new Error(
          `Expected "${selector}" to be detached/non-hittable at fallbackCoords (${fallbackCoords.x}, ${fallbackCoords.y}), but hit ${JSON.stringify(fb)}`
        );
      }
    }
    return;
  }

  if (hit.visible || !hit.occluded) {
    throw new Error(
      `Expected "${selector}" to be occluded/invisible (!visible && occluded), got ${JSON.stringify(hit)}`
    );
  }

  if (fallbackCoords) {
    const fb = await cdp.evaluate(
      (sel: string, x: number, y: number) => {
        const el = document.querySelector(sel);
        const topEl = document.elementFromPoint(x, y);
        if (!topEl) return { ok: true };
        const hitsEl = Boolean(el && (topEl === el || el.contains(topEl)));
        const hitsSel = topEl.matches(sel) || Boolean(topEl.closest(sel));
        return {
          ok: !hitsEl && !hitsSel,
          topTag: topEl.tagName.toLowerCase(),
          topTestId: topEl.getAttribute('data-testid') ?? topEl.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
        };
      },
      selector,
      fallbackCoords.x,
      fallbackCoords.y
    );
    if (!fb.ok) {
      throw new Error(
        `Element "${selector}" intercepted fallbackCoords (${fallbackCoords.x}, ${fallbackCoords.y}): ${JSON.stringify(fb)}`
      );
    }
  }
}
