import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { BrandMark, ErrorState, Field, inputClass, SupabaseConfigBanner } from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { getSupabase, isSupabaseConfigured, supabase } from '../lib/supabase.ts';
import { loadWorkspaceSession } from '../services/api.ts';
import { BrandPrimaryButton } from '../themes/BrandTheme.tsx';
import type { SessionPayload } from '../types/index.ts';

interface VerifiedInvite {
  valid: boolean;
  reason?: string;
  invitation?: {
    email: string;
    workspaceName: string;
    workspaceSlug: string;
    roleName: string;
    designation?: string;
    expiresAt: string;
  };
}

export const AcceptInvitePage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { user, applySession } = useAuth();
  const { pushToast } = useToast();

  const [info, setInfo] = useState<VerifiedInvite['invitation'] | null>(null);
  const [name, setName] = useState(user?.name || '');
  const [password, setPassword] = useState('');
  const [existingAccount, setExistingAccount] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user?.name && !name) setName(user.name);
  }, [user?.name, name]);

  useEffect(() => {
    if (!token) {
      setError('Invalid or incomplete invitation link.');
      setLoading(false);
      return;
    }
    if (!isSupabaseConfigured || !supabase) {
      setError('Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data, error: rpcError } = await supabase.rpc('verify_invitation', { p_token: token });
        if (rpcError) throw new Error(rpcError.message);
        const res = data as VerifiedInvite;
        if (!res?.valid || !res.invitation) {
          throw new Error(res?.reason || 'Invitation not found, already used, or expired.');
        }
        if (!cancelled) setInfo(res.invitation);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Invitation not found or expired.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !info) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const client = getSupabase();
      let { data: sessData } = await client.auth.getSession();

      if (!sessData.session) {
        if (existingAccount) {
          const { data, error: signInErr } = await client.auth.signInWithPassword({
            email: info.email,
            password,
          });
          if (signInErr || !data.session) {
            throw new Error(signInErr?.message || 'Unable to sign in with that password.');
          }
          sessData = { session: data.session };
        } else {
          const { data, error: signUpErr } = await client.auth.signUp({
            email: info.email,
            password,
            options: {
              data: { full_name: name.trim() },
              emailRedirectTo: `${window.location.origin}/invite/${encodeURIComponent(token)}`,
            },
          });
          if (signUpErr) throw new Error(signUpErr.message);
          if (!data.session) {
            setNotice(`Verification email sent to ${info.email}. Confirm your email, then return to this invitation link and sign in to finish joining.`);
            setExistingAccount(true);
            return;
          }
          sessData = { session: data.session };
        }
      }

      const { data: accepted, error: acceptErr } = await client.rpc('accept_invitation', {
        p_token: token,
        p_full_name: name.trim() || user?.name || '',
      });
      if (acceptErr) throw new Error(acceptErr.message);

      const sessionPayload = accepted as SessionPayload;
      const slug = sessionPayload?.workspace?.slug || info.workspaceSlug;
      const hydrated = (await loadWorkspaceSession(slug).catch(() => sessionPayload)) || sessionPayload;
      applySession({ ...hydrated, accessToken: sessData.session.access_token }, true);
      pushToast({ kind: 'success', title: `Joined ${info.workspaceName}`, description: `Assigned role: ${info.roleName}.` });
      navigate(`/t/${slug}/overview`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to accept invitation.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-ivory p-6 dark:bg-ink">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 dark:border-slate-800 dark:bg-panel">
        <BrandMark size={26} />
        <h1 className="mt-4 font-display text-2xl font-semibold">Accept workspace invitation</h1>
        <SupabaseConfigBanner className="mt-4" />
        {loading && <p className="mt-3 text-sm text-slate-500">Verifying invitation…</p>}
        {error && <div className="mt-4"><ErrorState message={error} /></div>}
        {notice && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-300/70 bg-emerald-50/80 p-3 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {info && (
          <form onSubmit={(e) => void handleAccept(e)} className="mt-5 space-y-4">
            <p className="text-sm text-slate-600 dark:text-muted">
              You have been invited as <span className="font-mono text-xs">{info.email}</span> to join{' '}
              <span className="font-semibold">{info.workspaceName}</span> as <span className="font-medium">{info.roleName}</span>.
            </p>
            <Field label="Your full name" htmlFor="inv-name">
              <input id="inv-name" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
            </Field>
            {user ? (
              <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-ink/50 dark:text-muted">
                Signed in as <span className="font-mono">{user.email}</span>.
              </p>
            ) : (
              <>
                <Field
                  label={existingAccount ? 'Your existing password' : 'Create a password'}
                  htmlFor="inv-pw"
                  hint={existingAccount ? 'Sign in with your existing TenantOS password.' : 'Minimum 8 characters, managed by Supabase Auth.'}
                >
                  <input
                    id="inv-pw"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputClass}
                  />
                </Field>
                <button
                  type="button"
                  onClick={() => setExistingAccount((v) => !v)}
                  className="text-xs text-[var(--brand-link)] hover:underline"
                >
                  {existingAccount ? 'Need to create a new account instead?' : 'Already have a TenantOS account? Sign in instead'}
                </button>
              </>
            )}
            <BrandPrimaryButton type="submit" disabled={submitting} className="w-full rounded-md px-4 py-2.5 text-sm font-medium">
              {submitting ? 'Joining…' : `Join ${info.workspaceName}`}
            </BrandPrimaryButton>
          </form>
        )}
      </div>
    </div>
  );
};

export const PasswordResetPage: React.FC = () => {
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryMode, setRecoveryMode] = useState(() => {
    const hash = window.location.hash || '';
    return params.get('type') === 'recovery' || hash.includes('type=recovery') || Boolean(params.get('code'));
  });
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!supabase) return;
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setRecoveryMode(true);
      }
    });
    const code = params.get('code');
    if (code) {
      void supabase.auth.exchangeCodeForSession(code).then(({ error: exErr }) => {
        if (exErr) setError(exErr.message);
        else setRecoveryMode(true);
      });
    }
    return () => sub.subscription.unsubscribe();
  }, [params]);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const client = getSupabase();
      const { error: resetErr } = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/reset-password?type=recovery`,
      });
      if (resetErr) throw new Error(resetErr.message);
      setDone('If an account exists for that address, a password recovery email has been sent via Supabase Auth.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const client = getSupabase();
      const { error: updErr } = await client.auth.updateUser({ password });
      if (updErr) throw new Error(updErr.message);
      await client.auth.signOut().catch(() => {});
      setDone('Your password has been updated. Sign in with your new password.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-ivory p-6 dark:bg-ink">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 dark:border-slate-800 dark:bg-panel">
        <Link to="/login" className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-ivory">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to sign in
        </Link>
        <h1 className="mt-4 font-display text-2xl font-semibold">{recoveryMode ? 'Choose a new password' : 'Reset your password'}</h1>
        <SupabaseConfigBanner className="mt-4" />
        {error && <div className="mt-4"><ErrorState message={error} /></div>}
        {done ? (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-2.5 text-sm text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{done}</span>
            </div>
            <Link to="/login" className="inline-block text-xs font-medium text-[var(--brand-link)] hover:underline">
              Go to sign in
            </Link>
          </div>
        ) : recoveryMode ? (
          <form onSubmit={(e) => void handleReset(e)} className="mt-5 space-y-4">
            <Field label="New password" htmlFor="rs-pw" hint="Minimum 8 characters.">
              <input id="rs-pw" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
            </Field>
            <BrandPrimaryButton type="submit" disabled={busy || !isSupabaseConfigured} className="w-full rounded-md px-4 py-2.5 text-sm font-medium">
              {busy ? 'Updating…' : 'Update password'}
            </BrandPrimaryButton>
          </form>
        ) : (
          <form onSubmit={(e) => void handleRequest(e)} className="mt-5 space-y-4">
            <Field label="Account email" htmlFor="rs-email">
              <input id="rs-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
            </Field>
            <BrandPrimaryButton type="submit" disabled={busy || !isSupabaseConfigured} className="w-full rounded-md px-4 py-2.5 text-sm font-medium">
              {busy ? 'Sending…' : 'Send reset link'}
            </BrandPrimaryButton>
          </form>
        )}
      </div>
    </div>
  );
};

export const VerifyEmailPage: React.FC = () => {
  const [params] = useSearchParams();
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setState('error');
      setMsg('Supabase is not configured.');
      return;
    }
    const tokenHash = params.get('token_hash');
    const type = (params.get('type') || 'signup') as 'signup' | 'email' | 'recovery' | 'invite' | 'magiclink';
    const code = params.get('code');

    (async () => {
      try {
        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw new Error(error.message);
          setState('ok');
          setMsg('Email confirmed and session verified. You may continue to TenantOS.');
          return;
        }
        if (tokenHash) {
          const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
          if (error) throw new Error(error.message);
          setState('ok');
          setMsg(`Verified ${data.user?.email || 'your email'}.`);
          return;
        }
        const { data } = await supabase.auth.getSession();
        if (data.session?.user?.email_confirmed_at) {
          setState('ok');
          setMsg(`Verified ${data.session.user.email}.`);
          return;
        }
        setState('error');
        setMsg('Missing verification token. Open the link directly from your Supabase Auth email.');
      } catch (err) {
        setState('error');
        setMsg(err instanceof Error ? err.message : 'Verification failed.');
      }
    })();
  }, [params]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-ivory p-6 dark:bg-ink">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 text-center dark:border-slate-800 dark:bg-panel">
        <h1 className="font-display text-xl font-semibold">Email verification</h1>
        <p className="mt-3 text-sm text-slate-600 dark:text-muted">{state === 'loading' ? 'Verifying…' : msg}</p>
        <Link to="/login" className="mt-5 inline-block text-sm font-medium text-[var(--brand-link)] hover:underline">
          Continue to sign in
        </Link>
      </div>
    </div>
  );
};
