import { StepError } from "./stats";

/** A live event as the stream sends it: IDs only (`README.md` 7). */
export type LiveMessage = { type: "item.changed"; itemId: string } | { type: "project.refresh" } | { type: "access.lost" };

export type LiveStream = {
  /** Resolves when the server ends the stream, or it is closed here. */
  readonly ended: Promise<void>;
  close(): void;
};

/**
 * The value of a server action's answer: the `CallResult` the action returned, found in the React
 * flight payload. Null when the payload holds none, which only an error answer does.
 */
export function actionValue(payload: string): { ok: boolean; value?: unknown; message?: string } | null {
  for (const line of payload.split("\n").reverse()) {
    const at = line.indexOf(":");
    if (at < 0) continue;
    const text = line.slice(at + 1);
    if (!text.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(text) as { ok?: unknown };
      if (typeof parsed.ok === "boolean") return parsed as { ok: boolean };
    } catch {
      // Not JSON, such as a module reference.
    }
  }
  return null;
}

/**
 * One person over HTTP, as a browser without scripts would be, plus the calls its scripts make:
 * their own cookies, and their own network address as the proxy would forward it (Phase 21 C2).
 * Ported from the Knowledge Hub's load test, with this app's cookie, live stream and actions.
 */
export class HttpPerson {
  private readonly cookies = new Map<string, string>();

  constructor(
    readonly baseUrl: string,
    readonly address: string,
  ) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "X-Forwarded-For": this.address,
      Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      ...extra,
    };
  }

  private keep(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      this.cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }

  /** Signs in through Auth.js, as the sign-in form does. Refused or limited sign-ins throw. */
  async signIn(email: string, password: string): Promise<void> {
    const csrf = await fetch(`${this.baseUrl}/api/auth/csrf`, { headers: this.headers() });
    this.keep(csrf);
    if (!csrf.ok) throw new StepError(String(csrf.status));
    const { csrfToken } = (await csrf.json()) as { csrfToken: string };
    const response = await fetch(`${this.baseUrl}/api/auth/callback/credentials`, {
      method: "POST",
      redirect: "manual",
      headers: this.headers({ "Content-Type": "application/x-www-form-urlencoded", Origin: this.baseUrl }),
      body: new URLSearchParams({ email, password, csrfToken, callbackUrl: `${this.baseUrl}/`, json: "true" }),
    });
    this.keep(response);
    await response.arrayBuffer();
    if (![...this.cookies.keys()].some((name) => name.endsWith("auralith_projects.session"))) {
      throw new StepError(response.status === 429 ? "429" : "sign-in-refused");
    }
  }

  /** Reads the whole answer. Anything but `expect` throws with the status as its code. */
  async get(path: string, expect = 200): Promise<string> {
    const response = await fetch(`${this.baseUrl}${path}`, { headers: this.headers(), redirect: "manual" });
    this.keep(response);
    const body = await response.text();
    if (response.status !== expect) throw new StepError(String(response.status));
    return body;
  }

  /** Reads an answer's bytes without keeping them, for downloads. */
  async download(path: string): Promise<number> {
    const response = await fetch(`${this.baseUrl}${path}`, { headers: this.headers(), redirect: "manual" });
    const size = (await response.arrayBuffer()).byteLength;
    if (response.status !== 200) throw new StepError(String(response.status));
    return size;
  }

  /**
   * Calls a server action as React does, by its ID from the build, from a page that carries it.
   * Gives the action's `CallResult`. A refusal is a result, not an error; an error answer throws.
   */
  async action(path: string, actionId: string, args: unknown[]): Promise<{ ok: boolean; value?: unknown; message?: string; text: string }> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: this.headers({
        "Next-Action": actionId,
        "Content-Type": "text/plain;charset=UTF-8",
        Accept: "text/x-component",
        Origin: this.baseUrl,
      }),
      body: JSON.stringify(args),
    });
    this.keep(response);
    const text = await response.text();
    if (!response.ok) throw new StepError(String(response.status));
    const value = actionValue(text);
    if (!value) throw new StepError("no-result");
    return { ...value, text };
  }

  /**
   * Opens a live stream, as the board does, and passes each event on with the time it arrived.
   * Throws with the status if the stream is refused.
   */
  async listen(path: string, onMessage: (message: LiveMessage, at: number) => void): Promise<LiveStream> {
    const abort = new AbortController();
    const response = await fetch(`${this.baseUrl}${path}`, {
      headers: this.headers({ Accept: "text/event-stream" }),
      signal: abort.signal,
    });
    if (response.status !== 200 || !response.body) {
      await response.arrayBuffer().catch(() => undefined);
      throw new StepError(String(response.status));
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const ended = (async () => {
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += value;
          let end = buffer.indexOf("\n\n");
          while (end >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const at = performance.now();
            for (const line of block.split("\n")) {
              if (line.startsWith("data: ")) onMessage(JSON.parse(line.slice(6)) as LiveMessage, at);
            }
            end = buffer.indexOf("\n\n");
          }
        }
      } catch {
        // Closed here, or the connection dropped: either way the stream has ended.
      }
    })();
    return { ended, close: () => abort.abort() };
  }

  /** The cookies, for a browser context. */
  cookieList(): { name: string; value: string }[] {
    return [...this.cookies].map(([name, value]) => ({ name, value }));
  }
}

/** Server action IDs from the production build's manifest, by exported name. */
export function actionIds(manifest: { node: Record<string, { exportedName?: string }> }, names: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [id, entry] of Object.entries(manifest.node)) {
    if (entry.exportedName && names.includes(entry.exportedName)) found[entry.exportedName] = id;
  }
  const missing = names.filter((name) => !found[name]);
  if (missing.length > 0) throw new Error(`Not in the build: ${missing.join(", ")}`);
  return found;
}
