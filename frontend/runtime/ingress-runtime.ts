const INGRESS_PATH = /^\/api\/hassio_ingress\/[A-Za-z0-9_-]+(?=\/|$)/;
const LOCAL_ROOT = /^(?:\/api(?:\/|$)|\/vps-viewer(?:\/|$)|\/\.well-known\/openmausbot(?:\/|$)|\/assets(?:\/|$)|\/(?:app-icon\.svg|app-icon-(?:192|512)\.png|apple-touch-icon\.png|manifest\.webmanifest|novnc-NOTICE\.txt)(?=[?#]|$))/;

export const ingressPrefix = (): string => location.pathname.match(INGRESS_PATH)?.[0] ?? "";

export function appPath(path: string): string {
  const prefix = ingressPrefix();
  if (!prefix || !path.startsWith("/") || path.startsWith("//") || !LOCAL_ROOT.test(path)) return path;
  if (path === prefix || path.startsWith(`${prefix}/`)) return path;
  return `${prefix}${path}`;
}

export function appRoute(path: string): string {
  const prefix = ingressPrefix();
  if (!prefix || !path.startsWith("/") || path.startsWith("//")) return path;
  return `${prefix}${path}`;
}

export function routePath(pathname: string = location.pathname): string {
  const prefix = ingressPrefix();
  if (!prefix || !pathname.startsWith(prefix)) return pathname;
  const path = pathname.slice(prefix.length);
  return path.startsWith("/") ? path : `/${path}`;
}

export function appUrl(input: string | URL): string | URL {
  if (typeof input === "string") {
    if (input.startsWith("/")) return appPath(input);
    try {
      const url = new URL(input);
      if (url.origin !== location.origin) return input;
      const original = `${url.pathname}${url.search}${url.hash}`;
      const rewritten = appPath(original);
      return rewritten === original ? input : `${url.origin}${rewritten}`;
    } catch {
      return input;
    }
  }
  if (input.origin !== location.origin) return input;
  const path = appPath(`${input.pathname}${input.search}${input.hash}`);
  return path === `${input.pathname}${input.search}${input.hash}` ? input : new URL(path, location.origin);
}

function installFetch(): void {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (input instanceof Request) {
      const url = new URL(input.url);
      const rewritten = appUrl(url);
      return nativeFetch(rewritten === url ? input : new Request(rewritten, input), init);
    }
    return nativeFetch(appUrl(input), init);
  }) as typeof fetch;
}

function installEventSource(): void {
  if (!("EventSource" in globalThis)) return;
  const Native = globalThis.EventSource;
  globalThis.EventSource = class extends Native {
    constructor(url: string | URL, init?: EventSourceInit) { super(appUrl(url), init); }
  };
}

function installWebSocket(): void {
  if (!("WebSocket" in globalThis)) return;
  const Native = globalThis.WebSocket;
  globalThis.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      let value: string | URL = url;
      try {
        const parsed = new URL(url);
        if ((parsed.protocol === "ws:" || parsed.protocol === "wss:") && parsed.host === location.host) {
          const path = appPath(`${parsed.pathname}${parsed.search}${parsed.hash}`);
          value = path === `${parsed.pathname}${parsed.search}${parsed.hash}` ? url : `${parsed.protocol}//${parsed.host}${path}`;
        }
      } catch {
        if (typeof url === "string" && url.startsWith("/")) value = appPath(url);
      }
      const absolute = typeof value === "string" && value.startsWith("/")
        ? `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${value}`
        : value;
      super(absolute, protocols);
    }
  };
}

export function ingressCss(css: string): string {
  if (!ingressPrefix()) return css;
  return css.replace(/url\(\s*(["']?)(\/[^)'"\s]+)\1\s*\)/gi, (whole, quote: string, path: string) => {
    const rewritten = appPath(path);
    return rewritten === path ? whole : `url(${quote}${rewritten}${quote})`;
  });
}

function installLocalDomUrls(): void {
  const native = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name: string, value: string): void {
    const text = String(value);
    native.call(this, name, (name === "src" || name === "href" || name === "poster") ? appPath(text) : text);
  };
}

export function installIngressRuntime(): void {
  if (!ingressPrefix()) return;
  installFetch();
  installEventSource();
  installWebSocket();
  installLocalDomUrls();
}

installIngressRuntime();
