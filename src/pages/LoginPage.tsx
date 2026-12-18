import { palette } from '../themes/palette.ts';
import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Building2, Globe, Lock, ShieldCheck } from 'lucide-react';
import { BrandMark, ErrorState, Field, inputClass, secondaryBtnClass, SupabaseConfigBanner } from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { getSupabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { detectSubdomainSlug, getPublicWorkspaceBranding, loadWorkspaceSession } from '../services/api.ts';
import { BrandPrimaryButton } from '../themes/BrandTheme.tsx';
import type { TenantBranding } from '../types/index.ts';

export const LoginPage: React.FC<{ superAdminMode?: boolean }> = ({ superAdminMode = false }) => {
  const { slug: paramSlug } = useParams<{ slug: string }>();
  const hostSlug = detectSubdomainSlug();
  const navigate = useNavigate();
  const { applySession, setPublicBranding } = useAuth();

  const [isSuperAdmin, setIsSuperAdmin] = useState(superAdminMode);
  const [tenantSlug, setTenantSlug] = useState((paramSlug || hostSlug || '').toLowerCase());
  const [tenantBranding, setTenantBranding] = useState<TenantBranding | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setIsSuperAdmin(superAdminMode);
  }, [superAdminMode]);

  useEffect(() => {
    if (paramSlug) setTenantSlug(paramSlug.toLowerCase());
  }, [paramSlug]);

  useEffect(() => {
    const clean = tenantSlug.trim().toLowerCase();
    if (!isSupabaseConfigured || isSuperAdmin || clean.length < 3) {
      setTenantBranding(null);
      setPublicBranding(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      getPublicWorkspaceBranding(clean)
        .then((res) => {
          if (!cancelled) {
            setTenantBranding(res?.branding || null);
            setPublicBranding(res?.branding || null);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setTenantBranding(null);
            setPublicBranding(null);
          }
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tenantSlug, isSuperAdmin, setPublicBranding]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!isSupabaseConfigured) {
      setError('Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY before signing in.');
      return;
    }
    setSubmitting(true);
    try {
      const client = getSupabase();
      const { data, error: signInError } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError || !data.session) {
        throw new Error(signInError?.message || 'Invalid email or password.');
      }

      const cleanSlug = isSuperAdmin ? undefined : tenantSlug.trim().toLowerCase() || undefined;
      const payload = await loadWorkspaceSession(cleanSlug);
      if (!payload || !payload.user) {
        await client.auth.signOut().catch(() => {});
        throw new Error('Unable to load your TenantOS profile. Confirm your workspace migrations are applied.');
      }

      if (isSuperAdmin && !payload.user.isSuperAdmin) {
        await client.auth.signOut().catch(() => {});
        throw new Error('This account does not have Super Admin privileges.');
      }

      if (cleanSlug && !payload.workspace) {
        await client.auth.signOut().catch(() => {});
        throw new Error(`No active membership found for workspace "${cleanSlug}".`);
      }

      applySession({ ...payload, accessToken: data.session.access_token }, true);
      void client.rpc('record_login_event', { p_workspace_id: payload.workspace?.id || null }).then(() => {}, () => {});

      if (isSuperAdmin || (payload.user.isSuperAdmin && !payload.workspace)) {
        navigate('/admin', { replace: true });
      } else if (payload.workspace) {
        navigate(`/t/${payload.workspace.slug}/overview`, { replace: true });
      } else {
        navigate('/register', { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-ivory text-slate-900 dark:bg-ink dark:text-ivory">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5">
        <Link to="/" className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 dark:text-muted dark:hover:text-ivory">
          <ArrowLeft className="h-4 w-4" />
          Back to TenantOS
        </Link>
        <Link to="/register" className="text-xs font-medium text-[var(--brand-link)] hover:underline">
          Create workspace
        </Link>
      </div>

      <div className="mx-auto grid w-full max-w-5xl flex-1 items-center gap-10 px-6 pb-16 pt-4 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-200 bg-white p-7 dark:border-slate-800 dark:bg-panel lg:col-span-7">
          <div className="flex items-center gap-3">
            {isSuperAdmin ? (
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-slate-800 text-ivory">
                <ShieldCheck className="h-4 w-4" />
              </div>
            ) : (
              <BrandMark
                size={28}
                color={tenantBranding?.primaryColor || palette.champagne}
                logoUrl={tenantBranding?.logoUrl}
                name={tenantBranding?.companyName || 'TenantOS'}
              />
            )}
            <div>
              <p className="font-display text-sm font-semibold">
                {isSuperAdmin ? 'TenantOS Platform Administration' : tenantBranding?.companyName || 'TenantOS Workspace'}
              </p>
              {!isSuperAdmin && tenantSlug && (
                <p className="font-mono text-[11px] text-slate-500 dark:text-muted">{tenantSlug}.tenantos</p>
              )}
            </div>
          </div>

          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight">
            {isSuperAdmin ? 'Sign in as Super Admin' : tenantBranding?.loginHeadline || 'Sign in to your workspace'}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-muted">
            {isSuperAdmin
              ? 'Manage workspace registry, lifecycle, and platform metrics. Tenant confidential records remain inaccessible.'
              : tenantBranding?.loginMessage || 'Authenticate with Supabase Auth using your work email and password.'}
          </p>

          <SupabaseConfigBanner className="mt-5" />

          {error && (
            <div className="mt-5">
              <ErrorState message={error} />
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
            {!isSuperAdmin && (
              <Field
                label="Workspace slug (optional)"
                htmlFor="tenant-slug"
                hint={hostSlug ? 'Detected from hostname.' : 'Leave blank to open your default active workspace, or enter a slug to preview its branding.'}
              >
                <div className="flex items-center gap-2">
                  <input
                    id="tenant-slug"
                    type="text"
                    disabled={Boolean(hostSlug)}
                    value={tenantSlug}
                    onChange={(e) => setTenantSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                    placeholder="your-company"
                    className={inputClass}
                  />
                  <span className="shrink-0 font-mono text-xs text-slate-500">.tenantos</span>
                </div>
              </Field>
            )}

            <Field label="Work email" htmlFor="login-email">
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className={inputClass}
              />
            </Field>

            <Field label="Password" htmlFor="login-password">
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className={inputClass}
              />
            </Field>

            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() => {
                  setIsSuperAdmin((v) => !v);
                  setError('');
                }}
                className="text-slate-600 hover:text-slate-900 dark:text-muted dark:hover:text-ivory"
              >
                {isSuperAdmin ? 'Switch to company workspace login' : 'Sign in as Super Admin'}
              </button>
              <Link to="/forgot-password" className="text-[var(--brand-link)] hover:underline">
                Forgot password?
              </Link>
            </div>

            <BrandPrimaryButton
              type="submit"
              disabled={submitting || !isSupabaseConfigured}
              $bg={isSuperAdmin ? palette.champagne : tenantBranding?.primaryColor}
              className="mt-2 w-full rounded-md px-4 py-2.5 text-sm font-medium"
            >
              {submitting ? 'Signing in…' : isSuperAdmin ? 'Sign in to Platform Console' : 'Sign in'}
            </BrandPrimaryButton>
          </form>
        </div>

        <div className="space-y-5 lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-panel">
            <p className="font-display text-sm font-semibold text-slate-900 dark:text-ivory">Enterprise identity & isolation</p>
            <ul className="mt-4 space-y-4 text-xs leading-relaxed text-slate-600 dark:text-muted">
              <li className="flex items-start gap-3">
                <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-link)]" />
                <span>
                  <strong className="font-medium text-slate-900 dark:text-ivory">One account, multiple workspaces.</strong>{' '}
                  Hold distinct roles in each company you belong to and switch cleanly from the workspace rail.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <Globe className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-link)]" />
                <span>
                  <strong className="font-medium text-slate-900 dark:text-ivory">Branded workspace URLs.</strong>{' '}
                  Open <span className="font-mono">/t/&lt;slug&gt;/login</span> or your custom subdomain to load public logo, palette, and headline settings.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-link)]" />
                <span>
                  <strong className="font-medium text-slate-900 dark:text-ivory">Row-level PostgreSQL security.</strong>{' '}
                  Every query and realtime subscription validates your active membership and role permissions inside Supabase.
                </span>
              </li>
            </ul>
            <div className="mt-6 border-t border-slate-200 pt-5 dark:border-slate-800">
              <p className="text-xs text-slate-600 dark:text-muted">Setting up a new company?</p>
              <Link to="/register" className={`${secondaryBtnClass} mt-2.5 w-full`}>
                Create a new workspace
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
