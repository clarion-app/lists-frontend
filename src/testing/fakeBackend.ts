/**
 * Test support (excluded from the build by tsconfig): a scripted stand-in for
 * the package's HTTP backend, installed by mocking `@clarion-app/frontend-base`
 * and `./config`:
 *
 *   vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
 *   vi.mock('@clarion-app/frontend-base', async () =>
 *     (await import('./testing/fakeBackend')).frontendBaseMock());
 *
 * The package's real RTK Query slice and real components run unchanged; only
 * the transport under `createBaseQuery` is replaced. Each test scripts replies
 * by "METHOD /path" (or a path pattern) and reads back every request the slice
 * made: method, path and body.
 *
 * A handler may also return a `Promise` of a reply: a held reply (see
 * `holdReply()`) lets a test look at the screen while the request is still
 * unanswered, then resolve it.
 *
 * This module must not import the slice (it is loaded by the mock factory the
 * slice itself depends on).
 */

export interface FakeRequest {
  method: string;
  /** Path relative to the package's route prefix, e.g. "/lists". */
  path: string;
  body: unknown;
}

/** An HTTP answer: a status (2xx is data, anything else an error) and a body. */
export interface HttpReply {
  status: number;
  data?: unknown;
}

/**
 * An error exactly as the real base query hands it to RTK Query when there is
 * no usable HTTP answer: a connection failure (`FETCH_ERROR`), a timeout
 * (`TIMEOUT_ERROR`), a body that could not be parsed (`PARSING_ERROR`, with
 * `originalStatus`), or a `CUSTOM_ERROR`.
 */
export interface RawErrorReply {
  error: Record<string, unknown>;
}

export type FakeReply = HttpReply | RawErrorReply;

type Handler = FakeReply | ((request: FakeRequest) => FakeReply | Promise<FakeReply>);

type HandleResult = { data: unknown } | { error: unknown };

/** `fetchBaseQuery`'s answer when the request never reached a server. */
export function connectionFailure(): RawErrorReply {
  return { error: { status: 'FETCH_ERROR', error: 'TypeError: Failed to fetch' } };
}

/** `fetchBaseQuery`'s answer when the request timed out. */
export function timeout(): RawErrorReply {
  return { error: { status: 'TIMEOUT_ERROR', error: 'AbortError: signal timed out' } };
}

/** `fetchBaseQuery`'s answer for an HTTP status whose body was not JSON. */
export function parsingError(originalStatus: number, data = ''): RawErrorReply {
  return {
    error: { status: 'PARSING_ERROR', originalStatus, data, error: 'SyntaxError: Unexpected end of JSON input' },
  };
}

/** A reply the test gives later: return `promise` from a handler, then call `resolve`. */
export interface HeldReply {
  promise: Promise<FakeReply>;
  resolve: (reply: FakeReply) => void;
  /** True once `resolve` was called. */
  readonly resolved: boolean;
}

export function holdReply(): HeldReply {
  let resolveReply!: (reply: FakeReply) => void;
  const promise = new Promise<FakeReply>((resolve) => {
    resolveReply = resolve;
  });
  const held = {
    promise,
    resolved: false,
    resolve: (reply: FakeReply) => {
      held.resolved = true;
      resolveReply(reply);
    },
  };
  return held;
}

class FakeBackend {
  requests: FakeRequest[] = [];
  private routes = new Map<string, Handler>();
  private patternRoutes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [];

  reset(): void {
    this.requests = [];
    this.routes.clear();
    this.patternRoutes = [];
  }

  /** Script the reply to METHOD path (replaces any earlier one). */
  on(method: string, path: string, handler: Handler): this {
    this.routes.set(`${method.toUpperCase()} ${path}`, handler);
    return this;
  }

  /** Script the reply to METHOD on every path matching `pattern`. A reply scripted with `on()` wins. */
  onPattern(method: string, pattern: RegExp, handler: Handler): this {
    this.patternRoutes.push({ method: method.toUpperCase(), pattern, handler });
    return this;
  }

  /** The requests made to METHOD path, in order. */
  calls(method: string, path: string): FakeRequest[] {
    return this.requests.filter((r) => r.method === method.toUpperCase() && r.path === path);
  }

  /** Every request except reads (GET), in order. */
  writes(): FakeRequest[] {
    return this.requests.filter((r) => r.method !== 'GET');
  }

  /** Records the request at once (before any held reply is given), then answers it. */
  handle(args: unknown): Promise<HandleResult> {
    const a = (typeof args === 'string' ? { url: args } : (args ?? {})) as {
      url?: string;
      method?: string;
      body?: unknown;
    };
    const rawPath = String(a.url ?? '');
    const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const request: FakeRequest = {
      method: (a.method ?? 'GET').toUpperCase(),
      path,
      body: a.body,
    };
    this.requests.push(request);

    const handler =
      this.routes.get(`${request.method} ${request.path}`) ??
      this.patternRoutes.find((r) => r.method === request.method && r.pattern.test(request.path))?.handler;
    if (!handler) {
      return Promise.resolve({
        error: { status: 404, data: { message: `unscripted ${request.method} ${request.path}` } },
      });
    }
    const reply = typeof handler === 'function' ? handler(request) : handler;
    return Promise.resolve(reply).then(toResult);
  }
}

function toResult(reply: FakeReply): HandleResult {
  if ('error' in reply) {
    return { error: reply.error };
  }
  if (reply.status >= 400) {
    return { error: { status: reply.status, data: reply.data ?? null } };
  }
  return { data: reply.data ?? null };
}

export const fakeBackend = new FakeBackend();

/** The options each `createBaseQuery` call received (the slice's route prefix among them). */
export const baseQueryOptions: Array<Record<string, unknown>> = [];

const BACKEND = {
  url: 'http://localhost:8000',
  token: 'test-token',
  user: { id: 'user-1', name: 'Test User', email: 'test@test.com' },
};

/** The `@clarion-app/frontend-base` module as the tests see it. */
export function frontendBaseMock() {
  return {
    createBackendConfig: () => ({
      backend: BACKEND,
      updateFrontend: () => {},
    }),
    createBaseQuery: (options: Record<string, unknown>) => {
      baseQueryOptions.push(options);
      return async (args: unknown) => fakeBackend.handle(args);
    },
  };
}

/** The `./config` module as the tests see it. */
export function configMock() {
  return {
    backend: BACKEND,
    updateFrontend: () => {},
  };
}
