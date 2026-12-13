export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasSampleResult {
  width: number;
  height: number;
  distinctColors: number;
  nonBackgroundRatio: number;
  samplePixels: Array<[number, number, number, number]>;
}

export interface KeyPressOptions {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

export interface ElementHitTestResult {
  exists: boolean;
  visible: boolean;
  opacity: string;
  pointerEvents: string;
  occluded: boolean;
  topTag?: string;
  topTestId?: string | null;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface KeyDescriptor {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
}

const SPECIAL_KEYS: Record<string, KeyDescriptor> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  '/': { key: '/', code: 'Slash', windowsVirtualKeyCode: 191, text: '/' },
  '?': { key: '?', code: 'Slash', windowsVirtualKeyCode: 191, text: '?' },
  '+': { key: '+', code: 'Equal', windowsVirtualKeyCode: 187, text: '+' },
  '=': { key: '=', code: 'Equal', windowsVirtualKeyCode: 187, text: '=' },
  '-': { key: '-', code: 'Minus', windowsVirtualKeyCode: 189, text: '-' },
};

function resolveKeyDescriptor(key: string): KeyDescriptor {
  if (SPECIAL_KEYS[key]) return SPECIAL_KEYS[key];
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const code = /^[A-Z]$/.test(upper)
      ? `Key${upper}`
      : /^[0-9]$/.test(key)
        ? `Digit${key}`
        : key;
    return {
      key,
      code,
      windowsVirtualKeyCode: upper.charCodeAt(0),
      text: key,
    };
  }
  return { key, code: key, windowsVirtualKeyCode: 0 };
}

function formatRemoteObject(arg: Record<string, unknown>): string {
  if ('value' in arg && arg.value !== undefined) {
    return typeof arg.value === 'string' ? arg.value : JSON.stringify(arg.value);
  }
  if (typeof arg.description === 'string') return arg.description;
  if (typeof arg.type === 'string') return `[${arg.type}]`;
  return '[unknown]';
}

export class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  private closed = false;

  readonly consoleErrors: string[] = [];
  readonly pageErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;

    this.ws.addEventListener('message', (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : String(ev.data);
      let msg: CdpMessage;
      try {
        msg = JSON.parse(raw) as CdpMessage;
      } catch {
        return;
      }

      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(
            new Error(`CDP ${entry.method} error (${msg.error.code ?? 'unknown'}): ${msg.error.message ?? 'unknown'}`)
          );
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      if (msg.method) {
        const params = msg.params ?? {};
        if (msg.method === 'Runtime.consoleAPICalled' && params.type === 'error') {
          const args = Array.isArray(params.args)
            ? params.args.map((a) => formatRemoteObject(a as Record<string, unknown>)).join(' ')
            : 'console.error';
          this.consoleErrors.push(args);
        } else if (msg.method === 'Runtime.exceptionThrown') {
          const details = (params.exceptionDetails ?? {}) as {
            text?: string;
            exception?: { description?: string; value?: unknown };
          };
          const desc =
            details.exception?.description ??
            (details.exception?.value !== undefined ? String(details.exception.value) : undefined) ??
            details.text ??
            'Uncaught page exception';
          this.pageErrors.push(desc);
        }

        const set = this.listeners.get(msg.method);
        if (set) {
          for (const fn of set) {
            try {
              fn(params);
            } catch {
              // ignore listener failures
            }
          }
        }
      }
    });

    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP connection closed while awaiting ${entry.method}`));
        this.pending.delete(id);
      }
    });
  }

  static async connect(wsUrl: string, timeoutMs = 15_000): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting to CDP WebSocket: ${wsUrl}`));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`Failed to connect to CDP WebSocket: ${wsUrl}`));
      });
    });

    const client = new CdpClient(ws);
    await client.send('Runtime.enable', {}, timeoutMs);
    await client.send('Page.enable', {}, timeoutMs);
    await client.send('DOM.enable', {}, timeoutMs);
    return client;
  }

  on(method: string, listener: (params: Record<string, unknown>) => void): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  async send<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15_000
  ): Promise<T> {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error(`Cannot send CDP command ${method}: socket is not open`);
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        method,
      });

      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  evaluate<T = unknown>(expr: string): Promise<T>;
  evaluate<T = unknown, Args extends unknown[] = unknown[]>(
    fn: (...args: Args) => T | Promise<T>,
    ...args: Args
  ): Promise<T>;
  async evaluate<T = unknown, Args extends unknown[] = unknown[]>(
    exprOrFn: string | ((...args: Args) => T | Promise<T>),
    ...args: Args
  ): Promise<T> {
    const expression =
      typeof exprOrFn === 'function'
        ? `(${exprOrFn.toString()})(...${JSON.stringify(args)})`
        : exprOrFn;

    const resp = await this.send<{
      result?: { type?: string; value?: T; description?: string };
      exceptionDetails?: {
        text?: string;
        exception?: { description?: string; value?: unknown };
      };
    }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });

    if (resp.exceptionDetails) {
      const msg =
        resp.exceptionDetails.exception?.description ??
        (resp.exceptionDetails.exception?.value !== undefined
          ? String(resp.exceptionDetails.exception.value)
          : undefined) ??
        resp.exceptionDetails.text ??
        'Runtime.evaluate exception';
      throw new Error(`Renderer evaluation failed: ${msg}`);
    }

    return resp.result?.value as T;
  }

  async waitForSelector(
    selector: string,
    timeoutMs = 8_000,
    options?: { visible?: boolean }
  ): Promise<void> {
    const visible = options?.visible ?? false;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() <= deadline) {
      const found = await this.evaluate(
        (sel: string, checkVisible: boolean) => {
          const el = document.querySelector(sel);
          if (!el) return false;
          if (!checkVisible) return true;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== 'none' &&
            style.visibility !== 'hidden'
          );
        },
        selector,
        visible
      );
      if (found) return;
      await new Promise((r) => setTimeout(r, 50));
    }

    throw new Error(`Timed out after ${timeoutMs}ms waiting for selector: ${selector}`);
  }

  async waitForCondition(
    exprOrFn: string | (() => unknown | Promise<unknown>),
    timeoutMs = 8_000,
    label = 'condition'
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const ok =
        typeof exprOrFn === 'string'
          ? await this.evaluate(exprOrFn)
          : await this.evaluate(exprOrFn);
      if (ok) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
  }

  async getBoundingBox(selector: string): Promise<BoundingBox> {
    const box = await this.evaluate((sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      };
    }, selector);

    if (!box) {
      throw new Error(`Element not found for getBoundingBox: ${selector}`);
    }
    if (box.width <= 0 || box.height <= 0) {
      throw new Error(
        `Element has zero dimensions (${box.width}x${box.height}) for selector: ${selector}`
      );
    }
    return box;
  }

  async getElementRect(selector: string): Promise<BoundingBox> {
    const box = await this.evaluate((sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      };
    }, selector);

    if (!box) {
      throw new Error(`Element not found for getElementRect: ${selector}`);
    }
    return box;
  }

  async getComputedStyles(selector: string, props: string[]): Promise<Record<string, string>> {
    const result = await this.evaluate((sel: string, propList: string[]) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = window.getComputedStyle(el);
      const out: Record<string, string> = {};
      for (const prop of propList) {
        let val = cs.getPropertyValue(prop);
        if (!val) {
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          val = cs.getPropertyValue(kebab);
        }
        out[prop] = val.trim();
      }
      return out;
    }, selector, props);

    if (!result) {
      throw new Error(`Element not found for getComputedStyles: ${selector}`);
    }
    return result;
  }

  async isElementHitTestable(selector: string): Promise<ElementHitTestResult> {
    return this.evaluate((sel: string): ElementHitTestResult => {
      const el = document.querySelector(sel);
      if (!el) {
        return {
          exists: false,
          visible: false,
          opacity: '0',
          pointerEvents: 'none',
          occluded: true,
          topTestId: null,
        };
      }
      const cs = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const opacity = cs.opacity;
      const pointerEvents = cs.pointerEvents;
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        cs.display !== 'none' &&
        cs.visibility !== 'hidden' &&
        parseFloat(opacity) > 0;
      const inViewport =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.left < window.innerWidth &&
        rect.top < window.innerHeight;
      const cx = Math.min(window.innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
      const topEl = inViewport ? document.elementFromPoint(cx, cy) : null;
      const topTag = topEl ? topEl.tagName.toLowerCase() : undefined;
      const topTestId = topEl
        ? topEl.getAttribute('data-testid') ??
          topEl.closest('[data-testid]')?.getAttribute('data-testid') ??
          null
        : null;
      const occluded = !inViewport || !topEl || !(topEl === el || el.contains(topEl));

      return {
        exists: true,
        visible,
        opacity,
        pointerEvents,
        occluded,
        topTag,
        topTestId,
      };
    }, selector);
  }

  async click(selector: string, timeoutMs = 5_000): Promise<void> {
    await this.waitForSelector(selector, timeoutMs, { visible: true });
    const box = await this.getBoundingBox(selector);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  }

  async clickAt(x: number, y: number): Promise<void> {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`Invalid coordinates for clickAt: (${x}, ${y})`);
    }
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
      buttons: 0,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  }

  async hover(selector: string, timeoutMs = 5_000): Promise<void> {
    await this.waitForSelector(selector, timeoutMs, { visible: true });
    const box = await this.getBoundingBox(selector);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      button: 'none',
      buttons: 0,
    });
  }

  async drag(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    steps = 12
  ): Promise<void> {
    if (
      !Number.isFinite(startX) ||
      !Number.isFinite(startY) ||
      !Number.isFinite(endX) ||
      !Number.isFinite(endY)
    ) {
      throw new Error(
        `Invalid coordinates for drag: (${startX}, ${startY}) -> (${endX}, ${endY})`
      );
    }
    const totalSteps = Math.max(1, Math.round(steps));

    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: startX,
      y: startY,
      button: 'none',
      buttons: 0,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: startX,
      y: startY,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });

    for (let i = 1; i <= totalSteps; i++) {
      const t = i / totalSteps;
      const x = startX + (endX - startX) * t;
      const y = startY + (endY - startY) * t;
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'left',
        buttons: 1,
      });
      await new Promise((r) => setTimeout(r, 12));
    }

    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: endX,
      y: endY,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  }

  async dragElement(
    selector: string,
    deltaX: number,
    deltaY: number,
    steps = 12
  ): Promise<void> {
    await this.waitForSelector(selector, 5_000, { visible: true });
    const box = await this.getBoundingBox(selector);
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await this.drag(startX, startY, startX + deltaX, startY + deltaY, steps);
  }

  async wheel(selector: string, deltaX: number, deltaY: number): Promise<void> {
    await this.waitForSelector(selector, 5_000, { visible: true });
    const box = await this.getBoundingBox(selector);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
      buttons: 0,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX,
      deltaY,
    });
  }

  async fill(selector: string, value: string, timeoutMs = 5_000): Promise<void> {
    await this.waitForSelector(selector, timeoutMs);
    await this.evaluate((sel: string, val: string) => {
      const el = document.querySelector(sel);
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        throw new Error(`Element for fill() is not an input or textarea: ${sel}`);
      }
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.focus();
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc?.set) {
        desc.set.call(el, val);
      } else {
        el.value = val;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }

  async selectOption(selector: string, value: string, timeoutMs = 5_000): Promise<void> {
    await this.waitForSelector(selector, timeoutMs);
    await this.evaluate((sel: string, val: string) => {
      const el = document.querySelector(sel);
      if (!(el instanceof HTMLSelectElement)) {
        throw new Error(`Element for selectOption() is not a <select>: ${sel}`);
      }
      const hasOption = Array.from(el.options).some((opt) => opt.value === val);
      if (!hasOption) {
        const available = Array.from(el.options).map((o) => o.value).join(', ');
        throw new Error(`Option value ${JSON.stringify(val)} not found in ${sel} (available: ${available})`);
      }
      const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
      if (desc?.set) {
        desc.set.call(el, val);
      } else {
        el.value = val;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }

  async pressKey(key: string, opts: KeyPressOptions = {}): Promise<void> {
    const modifiers =
      (opts.alt ? 1 : 0) |
      (opts.ctrl ? 2 : 0) |
      (opts.meta ? 4 : 0) |
      (opts.shift ? 8 : 0);

    const desc = resolveKeyDescriptor(key);
    const baseParams: Record<string, unknown> = {
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.windowsVirtualKeyCode,
      nativeVirtualKeyCode: desc.windowsVirtualKeyCode,
      modifiers,
    };

    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...baseParams,
      ...(desc.text && !opts.ctrl && !opts.meta && !opts.alt ? { text: desc.text } : {}),
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      ...baseParams,
    });
  }

  async getText(selector: string, timeoutMs = 5_000): Promise<string> {
    await this.waitForSelector(selector, timeoutMs);
    return this.evaluate((sel: string) => {
      const el = document.querySelector(sel);
      return (el?.textContent ?? '').trim();
    }, selector);
  }

  async count(selector: string): Promise<number> {
    return this.evaluate((sel: string) => document.querySelectorAll(sel).length, selector);
  }

  async isDisabled(selector: string, timeoutMs = 5_000): Promise<boolean> {
    await this.waitForSelector(selector, timeoutMs);
    return this.evaluate((sel: string) => {
      const el = document.querySelector(sel) as
        | HTMLButtonElement
        | HTMLInputElement
        | HTMLSelectElement
        | HTMLTextAreaElement
        | null;
      if (!el) return true;
      return Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
    }, selector);
  }

  async setEmulatedMedia(features: Array<{ name: string; value: string }>): Promise<void> {
    await this.send('Emulation.setEmulatedMedia', { features });
    await this.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        })
    );
  }

  async captureScreenshot(clip?: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): Promise<Buffer> {
    const shot = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      ...(clip
        ? {
            clip: {
              x: Math.max(0, clip.x),
              y: Math.max(0, clip.y),
              width: Math.max(1, clip.width),
              height: Math.max(1, clip.height),
              scale: 1,
            },
          }
        : {}),
    });
    return Buffer.from(shot.data, 'base64');
  }

  async setViewport(width: number, height: number, deviceScaleFactor = 1): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      deviceScaleFactor,
      mobile: false,
    });
    await this.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => resolve());
          });
        })
    );
  }

  async clearViewport(): Promise<void> {
    await this.send('Emulation.clearDeviceMetricsOverride', {});
    await this.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => resolve());
          });
        })
    );
  }

  async sampleCanvasColors(
    selector: string,
    bgRgb?: [number, number, number]
  ): Promise<CanvasSampleResult> {
    await this.waitForSelector(selector, 8_000, { visible: true });
    const box = await this.getBoundingBox(selector);

    const shot = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      clip: {
        x: Math.max(0, box.x),
        y: Math.max(0, box.y),
        width: Math.max(1, box.width),
        height: Math.max(1, box.height),
        scale: 1,
      },
    });

    return this.evaluate(
      async (
        base64Png: string,
        cssW: number,
        cssH: number,
        providedBg: [number, number, number] | null
      ) => {
        const parseRgb = (colorStr: string | null | undefined): [number, number, number] | null => {
          if (!colorStr) return null;
          const m = colorStr.match(
            /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/
          );
          if (!m) return null;
          if (m[4] !== undefined && Number(m[4]) === 0) return null;
          return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))];
        };

        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Failed to decode screenshot PNG in renderer'));
          img.src = `data:image/png;base64,${base64Png}`;
        });

        const w = Math.max(1, img.naturalWidth || Math.round(cssW));
        const h = Math.max(1, img.naturalHeight || Math.round(cssH));
        const offscreen = document.createElement('canvas');
        offscreen.width = w;
        offscreen.height = h;
        const ctx = offscreen.getContext('2d');
        if (!ctx) {
          throw new Error('Could not create 2D context for canvas screenshot decoding');
        }
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;

        const resolvedBg: [number, number, number] =
          providedBg && providedBg.length === 3
            ? [providedBg[0], providedBg[1], providedBg[2]]
            : parseRgb(window.getComputedStyle(document.body).backgroundColor) ??
              parseRgb(window.getComputedStyle(document.documentElement).backgroundColor) ?? [
                data[0],
                data[1],
                data[2],
              ];
        const [bgR, bgG, bgB] = resolvedBg;

        const grid = 24;
        const distinct = new Set<number>();
        const samplePixels: Array<[number, number, number, number]> = [];
        let totalSamples = 0;
        let nonBgCount = 0;

        for (let gy = 0; gy < grid; gy++) {
          const py = Math.min(h - 1, Math.floor(((gy + 0.5) / grid) * h));
          for (let gx = 0; gx < grid; gx++) {
            const px = Math.min(w - 1, Math.floor(((gx + 0.5) / grid) * w));
            const idx = (py * w + px) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const a = data[idx + 3];

            const key = (r << 16) | (g << 8) | b;
            distinct.add(key);

            if (Math.abs(r - bgR) > 6 || Math.abs(g - bgG) > 6 || Math.abs(b - bgB) > 6) {
              nonBgCount++;
            }
            if (samplePixels.length < 64) {
              samplePixels.push([r, g, b, a]);
            }
            totalSamples++;
          }
        }

        return {
          width: w,
          height: h,
          distinctColors: distinct.size,
          nonBackgroundRatio: totalSamples > 0 ? nonBgCount / totalSamples : 0,
          samplePixels,
        };
      },
      shot.data,
      box.width,
      box.height,
      bgRgb ?? null
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`CDP client closed before ${entry.method} completed`));
      this.pending.delete(id);
    }
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
    } catch {
      // ignore
    }
  }
}
