import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { WatchDto } from '../../../src/shared/api';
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
import { errorMessage, formatInterval, hostOf, timeAgo } from '../lib/format';

const INTERVALS = [
  { minutes: 15, label: 'Every 15 min' },
  { minutes: 60, label: 'Every hour' },
  { minutes: 360, label: 'Every 6 hours' },
  { minutes: 1440, label: 'Every day' },
];

export function watchStatus(w: WatchDto) {
  if (!w.lastStatus) return { status: 'pending' as const, label: 'Not checked yet' };
  if (w.lastStatus === 'error') return { status: 'error' as const, label: `Error: ${w.lastError}` };
  // ok with a lastError means a warning (e.g. an ignore pattern timed out).
  if (w.lastError) return { status: 'warning' as const, label: `Warning: ${w.lastError}` };
  return { status: 'ok' as const, label: 'OK' };
}

function AddWatchForm({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const create = useMutation({
    mutationFn: () =>
      client.createWatch({
        url: url.trim(),
        ...(label.trim() ? { label: label.trim() } : {}),
        intervalMinutes,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate();
  }

  const error = create.error ? errorMessage(create.error) : null;
  return (
    <form
      onSubmit={submit}
      className="border-b border-slate-200 bg-slate-50/60 px-4 py-4"
      noValidate
    >
      <div className="grid gap-3 md:grid-cols-[2fr_1fr_auto_auto] md:items-start">
        <div>
          <label htmlFor="watch-url" className="sr-only">
            Page URL
          </label>
          <input
            id="watch-url"
            type="url"
            inputMode="url"
            placeholder="https://example.com/pricing"
            required
            autoFocus
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'watch-error' : undefined}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="watch-label" className="sr-only">
            Label (optional)
          </label>
          <input
            id="watch-label"
            placeholder="Label (optional)"
            maxLength={200}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="watch-interval" className="sr-only">
            Check interval
          </label>
          <select
            id="watch-interval"
            value={intervalMinutes}
            onChange={(e) => setIntervalMinutes(Number(e.target.value))}
            className={inputClass}
          >
            {INTERVALS.map((i) => (
              <option key={i.minutes} value={i.minutes}>
                {i.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" busy={create.isPending} disabled={!url.trim()}>
            Add watch
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </div>
      {error && (
        <div id="watch-error">
          <FieldError>{error}</FieldError>
        </div>
      )}
    </form>
  );
}

function WatchRow({ w }: { w: WatchDto }) {
  const s = watchStatus(w);
  return (
    <li>
      <Link
        to={`/watches/${w.id}`}
        className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-slate-50 md:grid-cols-[auto_minmax(0,1fr)_9rem_8rem_6rem]"
      >
        <StatusDot status={s.status} label={s.label} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-slate-900">
              {w.label ?? hostOf(w.url)}
            </span>
            {w.isDemo ? (
              <Badge color="amber">Demo</Badge>
            ) : (
              !w.active && <Badge color="slate">Paused</Badge>
            )}
          </div>
          <div className="truncate text-xs text-slate-500">{w.url}</div>
        </div>
        <div className="text-right text-sm md:text-left">
          {w.changesLast7Days > 0 ? (
            <span className="font-medium text-slate-900">
              {w.changesLast7Days} change{w.changesLast7Days === 1 ? '' : 's'}
            </span>
          ) : (
            <span className="text-slate-400">No changes</span>
          )}
          <span className="hidden text-xs text-slate-500 md:block">last 7 days</span>
        </div>
        <div className="col-start-2 text-xs text-slate-500 md:col-start-auto md:text-sm">
          Checked {timeAgo(w.lastCheckedAt)}
        </div>
        <div className="col-start-2 text-xs text-slate-500 md:col-start-auto md:text-sm">
          {formatInterval(w.intervalMinutes)}
        </div>
      </Link>
    </li>
  );
}

export function WatchesPage() {
  const [adding, setAdding] = useState(false);
  const { data, error, isPending } = useQuery({
    queryKey: ['watches'],
    queryFn: client.watches,
    refetchInterval: 30_000,
  });

  return (
    <>
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">Watched pages</h1>
        <p className="mt-1 text-sm text-slate-500">
          Pagewatch fetches each page on a schedule and alerts you when its content meaningfully
          changes. Cookie banners, timestamps and rotating ads are ignored.
        </p>
      </div>
      <Card>
        <CardHeader
          title={
            data
              ? `${data.watches.length} watch${data.watches.length === 1 ? '' : 'es'}`
              : 'Watches'
          }
          action={
            !adding && (
              <Button variant="primary" size="sm" onClick={() => setAdding(true)}>
                Add watch
              </Button>
            )
          }
        />
        {adding && <AddWatchForm onDone={() => setAdding(false)} />}
        {isPending ? (
          <Loading />
        ) : error ? (
          <ErrorNotice error={error} />
        ) : data.watches.length === 0 ? (
          <EmptyState title="No pages watched yet">
            Add a URL above. Pagewatch takes a baseline snapshot first, then compares every later
            check against it.
          </EmptyState>
        ) : (
          <>
            <div className="hidden grid-cols-[auto_minmax(0,1fr)_9rem_8rem_6rem] gap-x-3 border-b border-slate-100 px-4 py-2 text-xs font-medium text-slate-500 md:grid">
              <span className="w-2.5" />
              <span>Page</span>
              <span>Changes</span>
              <span>Last checked</span>
              <span>Interval</span>
            </div>
            <ul className="divide-y divide-slate-100">
              {data.watches.map((w) => (
                <WatchRow key={w.id} w={w} />
              ))}
            </ul>
          </>
        )}
      </Card>
    </>
  );
}
