'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { ApiFailure } from '@/lib/api';
import { api, forgetDirectAccess } from '@/lib/api';
import { Button, Field, Logo } from './ui';

const MIN_PASSWORD = 10;

export function AuthForm({ mode }: { mode: 'sign-in' | 'sign-up' }) {
  const router = useRouter();
  const signUp = mode === 'sign-up';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
    form?: string;
  }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (signUp && !name.trim()) next.name = 'Enter your name.';
    if (!/^\S+@\S+\.\S+$/.test(email)) next.email = 'Enter a valid email address.';
    if (signUp && password.length < MIN_PASSWORD)
      next.password = `Use at least ${MIN_PASSWORD} characters.`;
    if (!signUp && !password) next.password = 'Enter your password.';
    setErrors(next);
    if (Object.keys(next).length > 0) {
      // Move focus to the first problem so it is announced and easy to fix.
      const first = next.name ? 'name' : next.email ? 'email' : 'password';
      document.getElementById(first)?.focus();
      return;
    }

    setBusy(true);
    try {
      await api(`/api/auth/${signUp ? 'sign-up' : 'sign-in'}/email`, {
        method: 'POST',
        body: signUp ? { name: name.trim(), email, password } : { email, password },
      });
      forgetDirectAccess();
      router.replace('/app');
    } catch (err) {
      const f = err as ApiFailure;
      const message =
        f.status === 429
          ? 'Too many attempts. Please wait a minute and try again.'
          : f.status === 503
            ? f.message
            : signUp
              ? /exist/i.test(f.message)
                ? 'An account with this email already exists. Try signing in.'
                : f.message
              : 'That email and password do not match an account.';
      setErrors({ form: message });
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg px-5 py-10">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-8 inline-block rounded-lg" aria-label="DocuRAG home">
          <Logo className="text-lg" />
        </Link>
        <div className="rounded-2xl border border-line bg-surface p-6 shadow-card">
          <h1 className="text-xl font-semibold tracking-tight">
            {signUp ? 'Create your account' : 'Welcome back'}
          </h1>
          <p className="mt-1 text-sm text-muted-fg">
            {signUp
              ? 'Upload documents and ask questions in a minute.'
              : 'Sign in to your documents.'}
          </p>

          <form onSubmit={submit} noValidate className="mt-6 space-y-4">
            {signUp && (
              <Field
                id="name"
                label="Name"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                error={errors.name}
                maxLength={80}
              />
            )}
            <Field
              id="email"
              label="Email"
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              error={errors.email}
            />
            <Field
              id="password"
              label="Password"
              type="password"
              autoComplete={signUp ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={errors.password}
              hint={signUp ? `At least ${MIN_PASSWORD} characters.` : undefined}
              maxLength={128}
            />
            {errors.form && (
              <p
                role="alert"
                className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger"
              >
                {errors.form}
              </p>
            )}
            <Button type="submit" variant="primary" loading={busy} className="h-11 w-full">
              {signUp ? 'Create account' : 'Sign in'}
            </Button>
          </form>

          {signUp && (
            <p className="mt-4 text-[12.5px] leading-relaxed text-muted-fg">
              Your documents stay private to your account. To answer questions, passages are sent to
              Cloudflare Workers AI, which does not keep them or train on them. You can delete a
              document or your whole account at any time.
            </p>
          )}
        </div>
        <p className="mt-5 text-center text-sm text-muted-fg">
          {signUp ? 'Already have an account? ' : 'New here? '}
          <Link
            href={signUp ? '/sign-in' : '/sign-up'}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {signUp ? 'Sign in' : 'Create an account'}
          </Link>
        </p>
      </div>
    </main>
  );
}
