import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { client } from '../api';
import { DiffView } from '../components/DiffView';
import { Badge, Card, ErrorNotice, Loading } from '../components/ui';
import { formatDateTime, hostOf, timeAgo } from '../lib/format';

export function ChangePage() {
  const { id = '' } = useParams();
  const [showNoise, setShowNoise] = useState(false);
  const change = useQuery({ queryKey: ['change', id], queryFn: () => client.change(id) });
  const watchId = change.data?.watchId;
  const watch = useQuery({
    queryKey: ['watch', watchId],
    queryFn: () => client.watch(watchId!),
    enabled: !!watchId,
  });

  if (change.isPending) return <Loading />;
  if (change.error) return <ErrorNotice error={change.error} />;

  const { diff } = change.data;
  const counts = { added: 0, removed: 0, modified: 0 };
  for (const b of diff.blocks) counts[b.kind]++;
  const w = watch.data;

  return (
    <>
      <Link
        to={`/watches/${change.data.watchId}`}
        className="text-sm text-slate-500 hover:text-slate-900"
      >
        ← {w ? (w.label ?? hostOf(w.url)) : 'Back to watch'}
      </Link>
      <div className="mt-3 mb-5">
        <h1 className="text-xl font-semibold tracking-tight">{change.data.summary}</h1>
        <p className="mt-1 text-sm text-slate-500">
          Detected{' '}
          <time dateTime={change.data.detectedAt}>{formatDateTime(change.data.detectedAt)}</time> (
          {timeAgo(change.data.detectedAt)})
          {w && (
            <>
              {' '}
              on <span className="break-all">{w.url}</span>
            </>
          )}
        </p>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {counts.added > 0 && <Badge color="green">{counts.added} added</Badge>}
          {counts.removed > 0 && <Badge color="red">{counts.removed} removed</Badge>}
          {counts.modified > 0 && <Badge color="amber">{counts.modified} modified</Badge>}
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-600 select-none">
          <input
            type="checkbox"
            checked={showNoise}
            onChange={(e) => setShowNoise(e.target.checked)}
            disabled={diff.suppressed.length === 0}
            className="size-4 rounded border-slate-300 accent-slate-900"
          />
          Show suppressed noise ({diff.suppressed.length})
        </label>
      </div>

      <Card className="overflow-hidden">
        <DiffView blocks={diff.blocks} suppressed={diff.suppressed} showNoise={showNoise} />
      </Card>
      {showNoise && diff.suppressed.length > 0 && (
        <p className="mt-3 text-xs text-slate-500">
          Greyed-out blocks changed on almost every recent check (rotating ads, &ldquo;deal of the
          day&rdquo;, counters), so Pagewatch doesn&apos;t alert on them.
        </p>
      )}
    </>
  );
}
