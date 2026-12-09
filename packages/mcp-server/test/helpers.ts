import { readFileSync } from 'node:fs';
import type { Clock, ConnectorContext } from '../src/connectors/base.js';

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

export function clockAt(t: number): Clock & { t: number } {
  const c = { t, now: () => c.t, sleep: (ms: number) => ((c.t += ms), Promise.resolve()) };
  return c;
}

export interface Routed extends ConnectorContext {
  clock: Clock & { t: number };
  calls: string[];
}

/** Each route maps a URL substring to a JSON body (HTTP 200) or {status, body}. Unmatched URLs answer 404. */
export function routed(routes: [string, unknown, number?][], at: number): Routed {
  const clock = clockAt(at);
  const calls: string[] = [];
  return {
    clock,
    calls,
    fetch: (url) => {
      calls.push(url);
      const hit = routes.find(([part]) => url.includes(part));
      const body = hit ? JSON.stringify(hit[1]) : '{"error":"no route"}';
      return Promise.resolve(new Response(body, { status: hit ? (hit[2] ?? 200) : 404, headers: { 'content-type': 'application/json' } }));
    },
  };
}
