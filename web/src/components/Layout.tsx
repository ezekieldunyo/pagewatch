import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Outlet } from 'react-router';
import { client } from '../api';
import { useAuth } from '../auth';
import { Logo } from './Logo';
import { Button, cx } from './ui';

/** Today's remaining Context.dev credit budget, from /health. */
function CreditBudget() {
  const { data } = useQuery({
    queryKey: ['health'],
    queryFn: client.health,
    refetchInterval: 30_000,
  });
  const credits = data?.credits;
  if (!credits) return null;
  const ratio = credits.budget > 0 ? credits.remaining / credits.budget : 0;
  const tone = ratio === 0 ? 'text-red-700' : ratio < 0.2 ? 'text-amber-700' : 'text-slate-700';
  return (
    <div
      className="flex items-center gap-2 text-xs"
      title={`Context.dev credits for ${credits.date} (UTC). Resets at midnight UTC.`}
    >
      <span className="hidden text-slate-500 sm:inline">Credits today</span>
      <span className={cx('font-semibold tabular-nums', tone)}>
        {credits.remaining}/{credits.budget}
        <span className="hidden sm:inline"> left</span>
      </span>
      <span
        className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-slate-200 sm:block"
        aria-hidden
      >
        <span
          className={cx(
            'block h-full rounded-full',
            ratio === 0 ? 'bg-red-500' : ratio < 0.2 ? 'bg-amber-500' : 'bg-emerald-500',
            // Width in 10% steps: no inline styles, so the strict CSP holds.
            [
              'w-0',
              'w-1/10',
              'w-2/10',
              'w-3/10',
              'w-4/10',
              'w-5/10',
              'w-6/10',
              'w-7/10',
              'w-8/10',
              'w-9/10',
              'w-full',
            ][Math.round(ratio * 10)],
          )}
        />
      </span>
    </div>
  );
}

const navClass = ({ isActive }: { isActive: boolean }) =>
  cx(
    'rounded-md px-2.5 py-1.5 text-sm font-medium',
    isActive ? 'bg-slate-100 text-slate-900' : 'text-slate-600 hover:text-slate-900',
  );

export function Layout() {
  const { logout } = useAuth();
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4">
          <Link to="/" aria-label="Pagewatch home">
            <Logo />
          </Link>
          <nav className="flex items-center gap-1">
            <NavLink to="/" end className={navClass}>
              Watches
            </NavLink>
            <NavLink to="/destinations" className={navClass}>
              Alerts
            </NavLink>
          </nav>
          <div className="ml-auto flex items-center gap-4">
            <CreditBudget />
            <Button variant="ghost" size="sm" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  );
}
