export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight text-slate-900">
      <svg viewBox="0 0 32 32" className="size-6" aria-hidden>
        <rect width="32" height="32" rx="7" fill="#0f172a" />
        <circle cx="16" cy="16" r="7" fill="none" stroke="#34d399" strokeWidth="3" />
        <circle cx="16" cy="16" r="2.5" fill="#34d399" />
      </svg>
      Pagewatch
    </span>
  );
}
