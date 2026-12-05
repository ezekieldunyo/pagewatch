import { useState, type FormEvent } from 'react';
import { useAuth } from '../auth';
import { Logo } from '../components/Logo';
import { Button, FieldError, inputClass } from '../components/ui';
import { errorMessage } from '../lib/format';

export function LoginPage() {
  const { login } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(password);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <Logo />
        <h1 className="mt-6 text-lg font-semibold">Sign in</h1>
        <p className="mt-1 text-sm text-slate-500">Enter the admin password from your .env file.</p>
        <label htmlFor="password" className="mt-5 block text-sm font-medium text-slate-700">
          Password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error ? true : undefined}
          className={`${inputClass} mt-1.5`}
        />
        {error && <FieldError>{error}</FieldError>}
        <Button type="submit" variant="primary" busy={busy} className="mt-5 w-full">
          Sign in
        </Button>
      </form>
    </main>
  );
}
