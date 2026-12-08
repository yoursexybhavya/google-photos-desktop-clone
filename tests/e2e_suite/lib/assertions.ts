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
