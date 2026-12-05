/**
 * Minimal robots.txt evaluation (RFC 9309) for the benchmark's politeness
 * check: groups by user-agent, Allow/Disallow with `*` and `$`, longest match
 * wins and Allow wins a tie. The benchmark fetches through Context.dev, whose
 * crawler identity we don't control, so we check the rules for `*` (and for
 * an extra agent token if given) and only fetch when both allow it.
 */

type Rule = { allow: boolean; pattern: string };
type Group = { agents: string[]; rules: Rule[] };

export function parseRobots(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      // An empty Disallow allows everything: no rule needed.
      if (current && value !== '') current.rules.push({ allow: key === 'allow', pattern: value });
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = body
    .split('*')
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${re}${anchored ? '$' : ''}`).test(path);
}

/** Rules that apply to `agent`: its own group(s) if any, else the `*` group(s). */
function rulesFor(groups: Group[], agent: string): Rule[] {
  const a = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.some((x) => x !== '*' && a.includes(x)));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}

/** Whether `agent` may fetch `pathWithQuery` under these rules. */
export function isAllowed(groups: Group[], agent: string, pathWithQuery: string): boolean {
  let best: Rule | null = null;
  for (const rule of rulesFor(groups, agent)) {
    if (!patternMatches(rule.pattern, pathWithQuery)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

export type RobotsVerdict =
  | { allowed: true; reason: 'allowed' | 'no_robots' }
  | { allowed: false; reason: 'disallowed' | 'robots_unreachable'; detail?: string };

/**
 * Fetch `<origin>/robots.txt` directly (a few hundred bytes, no credits) and
 * decide for `*` and every extra agent. 4xx means no rules (RFC 9309 §2.3.1.3);
 * 5xx or a network error means "assume disallowed".
 */
export async function checkRobots(
  pageUrl: string,
  agents: string[] = ['*'],
  fetchImpl: typeof fetch = fetch,
): Promise<RobotsVerdict> {
  const url = new URL(pageUrl);
  let res: Response;
  try {
    res = await fetchImpl(new URL('/robots.txt', url.origin), {
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
      headers: { 'user-agent': 'PagewatchBench/0.1 (robots.txt check)' },
    });
  } catch (err) {
    return { allowed: false, reason: 'robots_unreachable', detail: String(err) };
  }
  if (res.status >= 400 && res.status < 500) return { allowed: true, reason: 'no_robots' };
  if (!res.ok)
    return { allowed: false, reason: 'robots_unreachable', detail: `HTTP ${res.status}` };
  const groups = parseRobots(await res.text());
  const path = url.pathname + url.search;
  for (const agent of ['*', ...agents]) {
    if (!isAllowed(groups, agent, path)) {
      return { allowed: false, reason: 'disallowed', detail: `${agent} may not fetch ${path}` };
    }
  }
  return { allowed: true, reason: 'allowed' };
}
