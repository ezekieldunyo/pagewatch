import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { DeliveryDto, DestinationDto } from '../../../src/shared/api';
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
} from '../components/ui';
import { errorMessage, formatDateTime, timeAgo } from '../lib/format';

type Kind = DestinationDto['type'];
const KIND_LABEL: Record<Kind, string> = { webhook: 'Webhook', slack: 'Slack', email: 'Email' };
const PLACEHOLDER: Record<Kind, string> = {
  webhook: 'https://example.com/pagewatch-hook',
  slack: 'https://hooks.slack.com/services/…',
  email: 'you@example.com',
};

function target(d: DestinationDto): string {
  return 'url' in d.config ? d.config.url : d.config.to;
}

/** Shown once, right after creating a webhook. Never fetched again. */
function SecretOnce({ secret, onDismiss }: { secret: string; onDismiss: () => void }) {
  return (
    <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm">
      <p className="font-medium text-amber-900">Copy the signing secret now</p>
      <p className="mt-0.5 text-amber-800">
        It&apos;s encrypted on the server and won&apos;t be shown again. Use it to verify the
        Pagewatch-Signature header.
      </p>
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1 font-mono text-xs ring-1 ring-amber-200">
          {secret}
        </code>
        <Button size="sm" onClick={() => void navigator.clipboard?.writeText(secret)}>
          Copy
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Done
        </Button>
      </div>
    </div>
  );
}

function AddDestination({ onCreated }: { onCreated: (secret?: string) => void }) {
  const queryClient = useQueryClient();
  const [type, setType] = useState<Kind>('webhook');
  const [value, setValue] = useState('');
  const create = useMutation({
    mutationFn: () =>
      client.createDestination({
        type,
        config: type === 'email' ? { to: value.trim() } : { url: value.trim() },
      }),
    onSuccess: (d) => {
      setValue('');
      void queryClient.invalidateQueries({ queryKey: ['destinations'] });
      onCreated(d.secret);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="border-b border-slate-200 px-4 py-4">
      <div className="grid gap-3 sm:grid-cols-[9rem_1fr_auto]">
        <div>
          <label htmlFor="dest-type" className="sr-only">
            Type
          </label>
          <select
            id="dest-type"
            value={type}
            onChange={(e) => setType(e.target.value as Kind)}
            className={inputClass}
          >
            <option value="webhook">Webhook</option>
            <option value="slack">Slack</option>
            <option value="email">Email</option>
          </select>
        </div>
        <div>
          <label htmlFor="dest-value" className="sr-only">
            {type === 'email' ? 'Email address' : 'URL'}
          </label>
          <input
            id="dest-value"
            type={type === 'email' ? 'email' : 'url'}
            placeholder={PLACEHOLDER[type]}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={create.error ? true : undefined}
            className={inputClass}
          />
        </div>
        <Button type="submit" variant="primary" busy={create.isPending} disabled={!value.trim()}>
          Add destination
        </Button>
      </div>
      {create.error && <FieldError>{errorMessage(create.error)}</FieldError>}
    </form>
  );
}

function DestinationRow({ d }: { d: DestinationDto }) {
  const queryClient = useQueryClient();
  const test = useMutation({ mutationFn: () => client.testDestination(d.id) });
  const remove = useMutation({
    mutationFn: () => client.deleteDestination(d.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['destinations'] }),
  });
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <Badge color="slate">{KIND_LABEL[d.type]}</Badge>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-700">
          {target(d)}
        </span>
        {d.signed && <span className="text-xs text-slate-500">signed</span>}
        {d.watchId && (
          <Link to={`/watches/${d.watchId}`} className="text-xs text-slate-500 hover:underline">
            one watch
          </Link>
        )}
        <div className="flex gap-1.5">
          <Button size="sm" busy={test.isPending} onClick={() => test.mutate()}>
            Send test
          </Button>
          <Button
            size="sm"
            variant="danger"
            busy={remove.isPending}
            onClick={() => {
              if (window.confirm('Delete this destination?')) remove.mutate();
            }}
          >
            Delete
          </Button>
        </div>
      </div>
      <div aria-live="polite" className="text-xs">
        {test.data &&
          (test.data.delivered ? (
            <p className="mt-1.5 text-emerald-700">
              Test delivered{test.data.responseStatus ? ` (HTTP ${test.data.responseStatus})` : ''}.
            </p>
          ) : (
            <p className="mt-1.5 text-red-700">Test failed: {test.data.error}</p>
          ))}
        {(test.error ?? remove.error) && (
          <p className="mt-1.5 text-red-700">{errorMessage(test.error ?? remove.error)}</p>
        )}
      </div>
    </li>
  );
}

const STATUS_BADGE = { delivered: 'green', failed: 'red', pending: 'amber' } as const;

function DeliveryRow({ d, destinations }: { d: DeliveryDto; destinations: DestinationDto[] }) {
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: () => client.retryDelivery(d.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['deliveries'] }),
  });
  const dest = destinations.find((x) => x.id === d.destinationId);
  return (
    <tr className="align-top">
      <td className="px-4 py-2.5">
        <Badge color={STATUS_BADGE[d.status]}>{d.status}</Badge>
      </td>
      <td className="px-4 py-2.5">
        <Link to={`/changes/${d.changeId}`} className="text-slate-900 hover:underline">
          {dest ? `${KIND_LABEL[dest.type]} · ${target(dest)}` : 'Deleted destination'}
        </Link>
        {d.lastError && <p className="mt-0.5 text-xs break-words text-red-700">{d.lastError}</p>}
        {d.status === 'pending' && d.nextAttemptAt && (
          <p className="mt-0.5 text-xs text-slate-500">
            Next try {formatDateTime(d.nextAttemptAt)}
          </p>
        )}
      </td>
      <td className="px-4 py-2.5 text-right tabular-nums text-slate-700">{d.attempts}</td>
      <td className="hidden px-4 py-2.5 text-slate-500 sm:table-cell">
        <time dateTime={d.createdAt} title={formatDateTime(d.createdAt)}>
          {timeAgo(d.createdAt)}
        </time>
      </td>
      <td className="px-4 py-2.5 text-right">
        {d.status === 'failed' && (
          <Button size="sm" busy={retry.isPending} onClick={() => retry.mutate()}>
            Retry
          </Button>
        )}
        {retry.error && <p className="mt-1 text-xs text-red-700">{errorMessage(retry.error)}</p>}
      </td>
    </tr>
  );
}

export function DestinationsPage() {
  const [secret, setSecret] = useState<string | null>(null);
  const destinations = useQuery({ queryKey: ['destinations'], queryFn: client.destinations });
  const deliveries = useQuery({
    queryKey: ['deliveries'],
    queryFn: () => client.deliveries(),
    refetchInterval: 15_000,
  });

  return (
    <>
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">Alerts</h1>
        <p className="mt-1 text-sm text-slate-500">
          Where change alerts go. Delivery is at-least-once: failed sends are retried for about a
          day, and each webhook carries a Pagewatch-Delivery-Id to deduplicate on.
        </p>
      </div>
      <div className="space-y-6">
        <Card>
          <CardHeader title="Destinations" />
          {secret && <SecretOnce secret={secret} onDismiss={() => setSecret(null)} />}
          <AddDestination onCreated={(s) => setSecret(s ?? null)} />
          {destinations.isPending ? (
            <Loading />
          ) : destinations.error ? (
            <ErrorNotice error={destinations.error} />
          ) : destinations.data.destinations.length === 0 ? (
            <EmptyState title="No destinations yet">
              Add a webhook, a Slack incoming webhook or an email address to get alerts.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {destinations.data.destinations.map((d) => (
                <DestinationRow key={d.id} d={d} />
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title="Recent deliveries" />
          {deliveries.isPending ? (
            <Loading />
          ) : deliveries.error ? (
            <ErrorNotice error={deliveries.error} />
          ) : deliveries.data.deliveries.length === 0 ? (
            <EmptyState title="No deliveries yet">
              Each detected change is sent to every matching destination and shows up here.
            </EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500">
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">Destination</th>
                    <th className="px-4 py-2 text-right font-medium">Attempts</th>
                    <th className="hidden px-4 py-2 font-medium sm:table-cell">Created</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {deliveries.data.deliveries.map((d) => (
                    <DeliveryRow
                      key={d.id}
                      d={d}
                      destinations={destinations.data?.destinations ?? []}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
