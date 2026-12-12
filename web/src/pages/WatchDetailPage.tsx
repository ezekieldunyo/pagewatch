import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { WatchDto } from '../../../src/shared/api';
import { ESTIMATED_CREDITS_PER_CHECK } from '../../../src/shared/api';
import { client } from '../api';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNotice,
  FieldError,
  inputClass,
  Loading,
  StatusDot,
} from '../components/ui';
import { errorMessage, formatDateTime, formatInterval, hostOf, timeAgo } from '../lib/format';
import { watchStatus } from './WatchesPage';

/** Only http(s) URLs become links (the server only accepts those, but don't rely on it). */
function SafeExternalLink({ url }: { url: string }) {
  const ok = /^https?:\/\//i.test(url);
  if (!ok) return <span className="break-all">{url}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="break-all hover:underline">
      {url}
    </a>
  );
}

type CheckState =
  | { phase: 'idle' }
  | { phase: 'waiting'; since: number; remaining: number | null }
  | { phase: 'done'; credits: number | null; changed: boolean }
  | { phase: 'timeout' };

function CheckNow({ watch }: { watch: WatchDto }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<CheckState>({ phase: 'idle' });

  const check = useMutation({
    mutationFn: () => client.checkNow(watch.id),
    onSuccess: (res) =>
      setState({ phase: 'waiting', since: Date.now(), remaining: res.credits?.remaining ?? null }),
  });

  // While waiting, poll the snapshot list until a snapshot newer than the click shows up.
  const waiting = state.phase === 'waiting';
  const snapshots = useQuery({
    queryKey: ['snapshots', watch.id],
    queryFn: () => client.snapshots(watch.id),
    refetchInterval: waiting ? 3_000 : false,
  });
  useEffect(() => {
    if (state.phase !== 'waiting') return;
    const latest = snapshots.data?.snapshots[0];
    if (latest && new Date(latest.fetchedAt).getTime() >= state.since - 5_000) {
      setState({ phase: 'done', credits: latest.creditsUsed, changed: true });
      void queryClient.invalidateQueries({ queryKey: ['watch', watch.id] });
      void queryClient.invalidateQueries({ queryKey: ['changes', watch.id] });
      void queryClient.invalidateQueries({ queryKey: ['health'] });
    } else if (Date.now() - state.since > 120_000) {
      setState({ phase: 'timeout' });
    }
  }, [snapshots.data, snapshots.dataUpdatedAt, state, queryClient, watch.id]);

  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <Button
        variant="primary"
        onClick={() => check.mutate()}
        busy={check.isPending || waiting}
        disabled={!watch.active || watch.isDemo}
        title={
          watch.isDemo
            ? 'Demo watches are never checked'
            : watch.active
              ? undefined
              : 'Resume the watch to check it'
        }
      >
        {waiting ? 'Checking…' : 'Check now'}
      </Button>
      <p className="text-xs text-slate-500" aria-live="polite">
        {check.error ? (
          <span className="text-red-700">{errorMessage(check.error)}</span>
        ) : state.phase === 'waiting' ? (
          <>
            Queued. Costs about {ESTIMATED_CREDITS_PER_CHECK} credit
            {state.remaining !== null && ` (${state.remaining} left today)`}. Needs `pnpm worker`
            running.
          </>
        ) : state.phase === 'done' ? (
          <>
            Fetched. Used {state.credits ?? '?'} credit{state.credits === 1 ? '' : 's'}.
          </>
        ) : state.phase === 'timeout' ? (
          <>Still queued after 2 minutes. Is the worker running?</>
        ) : (
          <>Costs about {ESTIMATED_CREDITS_PER_CHECK} Context.dev credit.</>
        )}
      </p>
    </div>
  );
}

function ChangeTimeline({ watchId }: { watchId: string }) {
  const { data, error, isPending } = useQuery({
    queryKey: ['changes', watchId],
    queryFn: () => client.changes(watchId),
  });
  return (
    <Card>
      <CardHeader title="Changes" />
      {isPending ? (
        <Loading />
      ) : error ? (
        <ErrorNotice error={error} />
      ) : data.changes.length === 0 ? (
        <EmptyState title="No changes yet">
          We&apos;ll alert you when something meaningful changes.
        </EmptyState>
      ) : (
        <ol className="relative px-4 py-3">
          {data.changes.map((c) => (
            <li key={c.id} className="relative border-l border-slate-200 pb-4 pl-5 last:pb-1">
              <span
                aria-hidden
                className="absolute top-1.5 -left-[5px] size-2.5 rounded-full border-2 border-white bg-amber-400"
              />
              <Link to={`/changes/${c.id}`} className="group block">
                <span className="block text-sm font-medium text-slate-900 group-hover:underline">
                  {c.summary}
                </span>
                <time dateTime={c.detectedAt} className="text-xs text-slate-500">
                  {formatDateTime(c.detectedAt)} · {timeAgo(c.detectedAt)}
                </time>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function FetchHistory({ watch }: { watch: WatchDto }) {
  const { data, error, isPending } = useQuery({
    queryKey: ['snapshots', watch.id],
    queryFn: () => client.snapshots(watch.id),
  });
  return (
    <Card>
      <CardHeader title="Fetch history" />
      {watch.lastStatus === 'error' && (
        <div className="border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-800">
          Last check failed {timeAgo(watch.lastCheckedAt)}: {watch.lastError}
        </div>
      )}
      {watch.lastStatus === 'ok' && watch.lastError && (
        <div className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          {watch.lastError}
        </div>
      )}
      {isPending ? (
        <Loading />
      ) : error ? (
        <ErrorNotice error={error} />
      ) : data.snapshots.length === 0 ? (
        <EmptyState title="Not fetched yet">
          The first fetch is the baseline; changes are measured against it.
        </EmptyState>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-500">
              <th className="px-4 py-2 font-medium">Fetched</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 text-right font-medium">Latency</th>
              <th className="px-4 py-2 text-right font-medium">Credits</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.snapshots.map((s) => (
              <tr key={s.id}>
                <td className="px-4 py-2 text-slate-700">
                  <time dateTime={s.fetchedAt} title={formatDateTime(s.fetchedAt)}>
                    {timeAgo(s.fetchedAt)}
                  </time>
                </td>
                <td className="px-4 py-2">
                  <Badge color="green">Fetched</Badge>
                </td>
                <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                  {(s.latencyMs / 1000).toFixed(1)} s
                </td>
                <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                  {s.creditsUsed ?? '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function IgnorePatterns({ watch }: { watch: WatchDto }) {
  const queryClient = useQueryClient();
  const [patterns, setPatterns] = useState(watch.ignorePatterns);
  const [draft, setDraft] = useState('');
  const save = useMutation({
    mutationFn: (next: string[]) => client.updateWatch(watch.id, { ignorePatterns: next }),
    onSuccess: (w) => {
      setPatterns(w.ignorePatterns);
      queryClient.setQueryData(['watch', watch.id], w);
    },
  });

  function add() {
    const p = draft.trim();
    if (!p || patterns.includes(p)) return;
    save.mutate([...patterns, p], { onSuccess: () => setDraft('') });
  }

  return (
    <Card>
      <CardHeader title="Ignore patterns" />
      <div className="px-4 py-3">
        <p className="text-sm text-slate-500">
          Regular expressions. Matching text is removed before comparing, for noise only this page
          has (a visitor counter, a rotating quote).
        </p>
        {patterns.length > 0 && (
          <ul className="mt-3 space-y-1.5">
            {patterns.map((p) => (
              <li
                key={p}
                className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-2.5 py-1.5"
              >
                <code className="truncate font-mono text-xs text-slate-800">{p}</code>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove pattern ${p}`}
                  onClick={() => save.mutate(patterns.filter((x) => x !== p))}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label htmlFor="pattern" className="sr-only">
            New ignore pattern
          </label>
          <input
            id="pattern"
            placeholder="^Visitors today: \d+$"
            maxLength={200}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className={`${inputClass} font-mono text-xs`}
            aria-invalid={save.error ? true : undefined}
          />
          <Button type="submit" busy={save.isPending} disabled={!draft.trim()}>
            Add
          </Button>
        </form>
        {save.error && <FieldError>{errorMessage(save.error)}</FieldError>}
      </div>
    </Card>
  );
}

export function WatchDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {
    data: watch,
    error,
    isPending,
  } = useQuery({
    queryKey: ['watch', id],
    queryFn: () => client.watch(id),
  });
  const toggle = useMutation({
    mutationFn: (active: boolean) => client.updateWatch(id, { active }),
    onSuccess: (w) => queryClient.setQueryData(['watch', id], w),
  });
  const countdowns = useMutation({
    mutationFn: (maskCountdowns: boolean) => client.updateWatch(id, { maskCountdowns }),
    onSuccess: (w) => queryClient.setQueryData(['watch', id], w),
  });
  const remove = useMutation({
    mutationFn: () => client.deleteWatch(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
      void navigate('/');
    },
  });

  if (isPending) return <Loading />;
  if (error) return <ErrorNotice error={error} />;

  const s = watchStatus(watch);
  return (
    <>
      <Link to="/" className="text-sm text-slate-500 hover:text-slate-900">
        ← All watches
      </Link>
      <div className="mt-3 mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <StatusDot status={s.status} label={s.label} />
            <h1 className="truncate text-xl font-semibold tracking-tight">
              {watch.label ?? hostOf(watch.url)}
            </h1>
            {watch.isDemo ? (
              <Badge color="amber">Demo</Badge>
            ) : (
              !watch.active && <Badge color="slate">Paused</Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            <SafeExternalLink url={watch.url} />
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Checked {formatInterval(watch.intervalMinutes)} · last checked{' '}
            {timeAgo(watch.lastCheckedAt)}
          </p>
        </div>
        <CheckNow watch={watch} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div className="space-y-6">
          <ChangeTimeline watchId={id} />
          <FetchHistory watch={watch} />
        </div>
        <div className="space-y-6">
          <IgnorePatterns key={watch.ignorePatterns.join('\n')} watch={watch} />
          <Card>
            <CardHeader title="Settings" />
            <div className="border-b border-slate-100 px-4 py-3">
              <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700 select-none">
                <input
                  type="checkbox"
                  checked={watch.maskCountdowns}
                  disabled={countdowns.isPending}
                  onChange={(e) => countdowns.mutate(e.target.checked)}
                  className="mt-0.5 size-4 rounded border-slate-300 accent-slate-900"
                />
                <span>
                  Ignore countdowns
                  <span className="block text-xs text-slate-500">
                    “12 days left”, “ends in 3 hours”. Turn off to get an alert on every tick. Dates
                    and added or removed items always alert.
                  </span>
                </span>
              </label>
            </div>
            <div className="flex flex-wrap gap-2 px-4 py-3">
              <Button
                busy={toggle.isPending}
                disabled={watch.isDemo && !watch.active}
                title={watch.isDemo ? 'Demo watches are never checked' : undefined}
                onClick={() => toggle.mutate(!watch.active)}
              >
                {watch.active ? 'Pause watching' : 'Resume watching'}
              </Button>
              <Button
                variant="danger"
                busy={remove.isPending}
                onClick={() => {
                  if (window.confirm('Delete this watch and all its history?')) remove.mutate();
                }}
              >
                Delete watch
              </Button>
            </div>
            {(toggle.error ?? countdowns.error ?? remove.error) && (
              <div className="px-4 pb-3">
                <FieldError>
                  {errorMessage(toggle.error ?? countdowns.error ?? remove.error)}
                </FieldError>
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
