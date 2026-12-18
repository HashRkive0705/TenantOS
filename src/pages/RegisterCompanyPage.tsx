import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, MailCheck, Upload, XCircle } from 'lucide-react';
import { BrandMark, ErrorState, Field, inputClass, secondaryBtnClass, selectClass, SupabaseConfigBanner } from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { getSupabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { apiRequest, checkWorkspaceSlug, loadWorkspaceSession, setApiAuth, uploadTenantFile } from '../services/api.ts';
import { BrandPrimaryButton } from '../themes/BrandTheme.tsx';
import type { SessionPayload } from '../types/index.ts';

export const RegisterCompanyPage: React.FC = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { user, applySession } = useAuth();
  const { pushToast } = useToast();

  const initialPlan = (['starter', 'growth', 'enterprise'].includes(params.get('plan') || '') ? params.get('plan') : 'starter') as
    | 'starter'
    | 'growth'
    | 'enterprise';

  const [form, setForm] = useState({
    companyName: '',
    email: user?.email || '',
    industry: 'Technology',
    size: '11-50',
    subdomain: '',
    logoUrl: '',
    adminName: user?.name || '',
    adminPassword: '',
    plan: initialPlan,
    primaryColor: '#6366F1',
    secondaryColor: '#A78BFA',
    accentColor: '#10B981',
    defaultTheme: 'dark' as 'dark' | 'light',
  });

  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [slugStatus, setSlugStatus] = useState<{ checking: boolean; available?: boolean; reason?: string }>({ checking: false });
  const [submitting, setSubmitting] = useState(false);
  const [awaitingVerification, setAwaitingVerification] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (user) {
      setForm((f) => ({
        ...f,
        email: f.email || user.email,
        adminName: f.adminName || user.name,
      }));
    }
  }, [user]);

  useEffect(() => {
    const clean = form.subdomain.trim().toLowerCase();
    if (!isSupabaseConfigured || clean.length < 3) {
      setSlugStatus({ checking: false });
      return;
    }
    setSlugStatus({ checking: true });
    const t = setTimeout(async () => {
      try {
        const res = await checkWorkspaceSlug(clean);
        setSlugStatus({ checking: false, available: res.available, reason: res.reason });
      } catch {
        setSlugStatus({ checking: false });
      }
    }, 280);
    return () => clearTimeout(t);
  }, [form.subdomain]);

  const provisionWorkspace = async (accessToken: string) => {
    const client = getSupabase();
    const cleanSlug = form.subdomain.trim().toLowerCase();
    const { data, error: rpcError } = await client.rpc('create_workspace', {
      p_company_name: form.companyName.trim(),
      p_slug: cleanSlug,
      p_industry: form.industry,
      p_size: form.size,
      p_plan_key: form.plan,
      p_contact_email: (form.email || user?.email || '').trim(),
      p_admin_name: (form.adminName || user?.name || '').trim(),
      p_logo_url: form.logoUrl.trim(),
      p_primary_color: form.primaryColor,
      p_secondary_color: form.secondaryColor,
      p_accent_color: form.accentColor,
      p_default_theme: form.defaultTheme,
    });
    if (rpcError || !data) {
      throw new Error(rpcError?.message || 'Unable to provision workspace.');
    }

    const created = data as SessionPayload;
    const ws = created.workspace;
    setApiAuth(accessToken, ws?.slug || cleanSlug, ws?.id || null);

    if (logoFile && ws?.id) {
      try {
        const uploaded = await uploadTenantFile(logoFile, 'tenant-branding');
        await apiRequest('/api/tenants/branding', {
          method: 'PATCH',
          body: { logoPath: uploaded.storagePath, logoUrl: '' },
        });
      } catch (uploadErr) {
        pushToast({
          kind: 'info',
          title: 'Workspace created without logo upload',
          description: uploadErr instanceof Error ? uploadErr.message : 'Upload your logo later in Branding Studio.',
        });
      }
    }

    const refreshed = await loadWorkspaceSession(ws?.slug || cleanSlug).catch(() => created);
    const finalPayload = refreshed || created;
    applySession({ ...finalPayload, accessToken }, true);
    pushToast({
      kind: 'success',
      title: `${form.companyName.trim()} provisioned`,
      description: `Workspace /t/${finalPayload.workspace?.slug || cleanSlug} is active with row-level isolation.`,
    });
    navigate(`/t/${finalPayload.workspace?.slug || cleanSlug}/overview`, { replace: true });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!isSupabaseConfigured) {
      setError('Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY first.');
      return;
    }
    setSubmitting(true);
    try {
      const client = getSupabase();
      const { data: existing } = await client.auth.getSession();
      if (existing.session) {
        await provisionWorkspace(existing.session.access_token);
        return;
      }

      const { data: signUpData, error: signUpError } = await client.auth.signUp({
        email: form.email.trim(),
        password: form.adminPassword,
        options: {
          data: { full_name: form.adminName.trim() },
          emailRedirectTo: `${window.location.origin}/verify-email`,
        },
      });
      if (signUpError) {
        throw new Error(signUpError.message);
      }

      if (!signUpData.session) {
        setAwaitingVerification(true);
        return;
      }

      await provisionWorkspace(signUpData.session.access_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to provision workspace.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteAfterVerify = async () => {
    setError('');
    setSubmitting(true);
    try {
      const client = getSupabase();
      let token = (await client.auth.getSession()).data.session?.access_token;
      if (!token && form.email && form.adminPassword) {
        const { data, error: signInErr } = await client.auth.signInWithPassword({
          email: form.email.trim(),
          password: form.adminPassword,
        });
        if (signInErr || !data.session) {
          throw new Error(signInErr?.message || 'Your email does not appear verified yet. Please check your inbox and try again.');
        }
        token = data.session.access_token;
      }
      if (!token) {
        throw new Error('Please sign in after confirming your email to finish creating the workspace.');
      }
      await provisionWorkspace(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete workspace creation.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-ivory text-slate-900 dark:bg-ink dark:text-ivory">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <Link to="/" className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 dark:text-muted dark:hover:text-ivory">
          <ArrowLeft className="h-4 w-4" />
          Back to TenantOS
        </Link>
        <Link to="/login" className="text-xs font-medium text-[var(--brand-link)] hover:underline">
          Already have a workspace? Sign in
        </Link>
      </div>

      <div className="mx-auto max-w-2xl px-6 pb-20 pt-4">
        <div className="flex items-center gap-2.5">
          <BrandMark size={26} color={form.primaryColor} />
          <span className="font-display text-sm font-semibold">TenantOS Onboarding</span>
        </div>
        <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight">Provision your company workspace</h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-muted">
          Atomically creates your organization, workspace, row-level security isolation boundary, 4 workspace roles (Company Admin, Manager, Employee, Viewer), default channels, leave policy, and branding record in Supabase PostgreSQL.
        </p>

        <SupabaseConfigBanner className="mt-5" />

        {error && (
          <div className="mt-5">
            <ErrorState message={error} />
          </div>
        )}

        {awaitingVerification ? (
          <div className="mt-7 space-y-4 rounded-xl border border-slate-200 bg-white p-7 dark:border-slate-800 dark:bg-panel">
            <div className="flex items-center gap-2.5 text-emerald-600 dark:text-emerald-400">
              <MailCheck className="h-5 w-5" />
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-50">Confirm your email to continue</h2>
            </div>
            <p className="text-sm leading-relaxed text-slate-600 dark:text-muted">
              We sent a verification link to <span className="font-mono text-xs">{form.email}</span>. Open that email to verify your account, then click the button below to finish creating{' '}
              <span className="font-semibold">{form.companyName}</span> (<span className="font-mono text-xs">{form.subdomain}</span>).
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <BrandPrimaryButton
                type="button"
                disabled={submitting}
                onClick={() => void handleCompleteAfterVerify()}
                className="rounded-md px-4 py-2.5 text-sm font-medium"
              >
                {submitting ? 'Creating workspace…' : 'I’ve verified my email — create workspace'}
              </BrandPrimaryButton>
              <button
                type="button"
                onClick={() => setAwaitingVerification(false)}
                className={secondaryBtnClass}
              >
                Back to form
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-7 space-y-5 rounded-xl border border-slate-200 bg-white p-7 dark:border-slate-800 dark:bg-panel">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Company name" htmlFor="reg-company">
                <input
                  id="reg-company"
                  type="text"
                  required
                  value={form.companyName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setForm((f) => ({
                      ...f,
                      companyName: val,
                      subdomain: f.subdomain ? f.subdomain : val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32),
                    }));
                  }}
                  placeholder="Acme Robotics"
                  className={inputClass}
                />
              </Field>
              <Field label="Company work email" htmlFor="reg-email">
                <input
                  id="reg-email"
                  type="email"
                  required
                  disabled={Boolean(user)}
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="admin@acmerobotics.com"
                  className={inputClass}
                />
              </Field>
            </div>

            <Field
              label="Unique workspace subdomain"
              htmlFor="reg-slug"
              hint={`Accessible at /t/${form.subdomain || 'company'} in development and ${form.subdomain || 'company'}.tenantos.com in production.`}
            >
              <div className="flex items-center gap-2">
                <input
                  id="reg-slug"
                  type="text"
                  required
                  minLength={3}
                  maxLength={40}
                  value={form.subdomain}
                  onChange={(e) => setForm((f) => ({ ...f, subdomain: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }))}
                  placeholder="acme"
                  className={inputClass}
                />
                <span className="shrink-0 font-mono text-xs text-slate-500">.tenantos.com</span>
              </div>
              {slugStatus.checking && <p className="text-xs text-slate-500">Checking availability…</p>}
              {!slugStatus.checking && slugStatus.available === true && (
                <p className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Subdomain is available
                </p>
              )}
              {!slugStatus.checking && slugStatus.available === false && (
                <p className="flex items-center gap-1 text-xs text-rose-600 dark:text-rose-400">
                  <XCircle className="h-3.5 w-3.5" /> {slugStatus.reason || 'Unavailable'}
                </p>
              )}
            </Field>

            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Industry" htmlFor="reg-industry">
                <select id="reg-industry" value={form.industry} onChange={(e) => setForm((f) => ({ ...f, industry: e.target.value }))} className={selectClass}>
                  {['Technology', 'Cloud Infrastructure', 'Finance', 'Healthcare', 'Climate & Telemetry', 'Manufacturing', 'Consulting', 'Education'].map((i) => (
                    <option key={i} value={i}>{i}</option>
                  ))}
                </select>
              </Field>
              <Field label="Company size" htmlFor="reg-size">
                <select id="reg-size" value={form.size} onChange={(e) => setForm((f) => ({ ...f, size: e.target.value }))} className={selectClass}>
                  {['1-10', '11-50', '51-200', '201-1000', '1000+'].map((s) => (
                    <option key={s} value={s}>{s} people</option>
                  ))}
                </select>
              </Field>
              <Field label="Plan" htmlFor="reg-plan">
                <select
                  id="reg-plan"
                  value={form.plan}
                  onChange={(e) => setForm((f) => ({ ...f, plan: e.target.value as 'starter' | 'growth' | 'enterprise' }))}
                  className={selectClass}
                >
                  <option value="starter">Starter · $49/mo</option>
                  <option value="growth">Growth · $199/mo</option>
                  <option value="enterprise">Enterprise · $599/mo</option>
                </select>
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Optional logo URL" htmlFor="reg-logo" hint="HTTPS URL, or upload an image beside it.">
                <input
                  id="reg-logo"
                  type="text"
                  value={form.logoUrl}
                  onChange={(e) => setForm((f) => ({ ...f, logoUrl: e.target.value }))}
                  placeholder="https://example.com/logo.png"
                  className={inputClass}
                />
              </Field>
              <Field label="Or upload logo file" htmlFor="reg-logo-file" hint="PNG, JPEG, or WebP stored in private tenant-branding.">
                <label className={`${secondaryBtnClass} w-full cursor-pointer justify-start overflow-hidden text-xs`}>
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{logoFile ? logoFile.name : 'Choose logo image'}</span>
                  <input
                    id="reg-logo-file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    onChange={(e) => setLogoFile(e.target.files?.[0] || null)}
                  />
                </label>
              </Field>
            </div>

            <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
              <p className="mb-3 text-xs font-semibold text-slate-700 dark:text-muted">Workspace branding</p>
              <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
                {(
                  [
                    { key: 'primaryColor', label: 'Primary' },
                    { key: 'secondaryColor', label: 'Secondary' },
                    { key: 'accentColor', label: 'Accent' },
                  ] as const
                ).map((c) => (
                  <label key={c.key} className="space-y-1">
                    <span className="block text-[11px] font-medium text-slate-600 dark:text-muted">{c.label}</span>
                    <span className="flex items-center gap-2 rounded-md border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-700/80 dark:bg-ink">
                      <input
                        type="color"
                        value={form[c.key]}
                        onChange={(e) => setForm((f) => ({ ...f, [c.key]: e.target.value.toUpperCase() }))}
                        className="h-5 w-6 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0"
                        aria-label={`${c.label} brand color`}
                      />
                      <span className="font-mono text-[11px] text-slate-700 dark:text-muted">{form[c.key]}</span>
                    </span>
                  </label>
                ))}
                <Field label="Default theme" htmlFor="reg-theme">
                  <select
                    id="reg-theme"
                    value={form.defaultTheme}
                    onChange={(e) => setForm((f) => ({ ...f, defaultTheme: e.target.value === 'light' ? 'light' : 'dark' }))}
                    className={selectClass}
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </select>
                </Field>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
              <p className="mb-3 text-xs font-semibold text-slate-700 dark:text-muted">Primary Company Administrator</p>
              {user ? (
                <p className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-ink/50 dark:text-muted">
                  Signed in as <span className="font-medium text-slate-900 dark:text-ivory">{user.name}</span> ({user.email}). You will be assigned Company Admin for this new workspace.
                </p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Full name" htmlFor="reg-admin-name">
                    <input
                      id="reg-admin-name"
                      type="text"
                      required
                      value={form.adminName}
                      onChange={(e) => setForm((f) => ({ ...f, adminName: e.target.value }))}
                      placeholder="Jordan Taylor"
                      className={inputClass}
                    />
                  </Field>
                  <Field label="Password" htmlFor="reg-admin-pw" hint="Minimum 8 characters, managed by Supabase Auth.">
                    <input
                      id="reg-admin-pw"
                      type="password"
                      required
                      minLength={8}
                      value={form.adminPassword}
                      onChange={(e) => setForm((f) => ({ ...f, adminPassword: e.target.value }))}
                      placeholder="Create a strong password"
                      className={inputClass}
                    />
                  </Field>
                </div>
              )}
            </div>

            <BrandPrimaryButton
              type="submit"
              $bg={form.primaryColor}
              disabled={submitting || slugStatus.available === false || !isSupabaseConfigured}
              className="w-full rounded-md px-4 py-2.5 text-sm font-medium"
            >
              {submitting ? 'Provisioning workspace…' : 'Create isolated workspace'}
            </BrandPrimaryButton>
          </form>
        )}
      </div>
    </div>
  );
};
