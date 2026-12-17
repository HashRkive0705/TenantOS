import { palette } from '../themes/palette.ts';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, ChevronDown, Database, Hash, Lock, Shield, Users } from 'lucide-react';
import { BrandMark, cn } from '../components/ui.tsx';
import { BrandPrimaryButton, BrandProgressFill, BrandSwatch } from '../themes/BrandTheme.tsx';

const HERO_IMG = '/src/assets/images/landing_hero_architecture_1797438276566.jpg';

const PREVIEW_TENANTS = {
  apex: {
    name: 'Apex Orbital',
    host: 'apex.tenantos.com',
    db: 'workspace_id · RLS',
    primary: '#6366F1',
    sidebar: '#0E1320',
    channels: ['# general', '# platform-engineering', '# announcements', 'lock:executive-security'],
    messages: [
      { author: 'Maya Nair', time: '09:14', body: 'Q1 release planning and tenant isolation runbooks are live in this workspace.' },
      { author: 'Hannah Chen', time: '09:18', body: 'Composite workspace foreign keys and separate CRUD row-level policies passed integration checks.' },
    ],
    project: 'Tenant Gateway v2',
    progress: 67,
    tasks: [
      { key: 'APX-1', title: 'Validate wildcard subdomain allowlist', status: 'Completed' },
      { key: 'APX-3', title: 'RLS cross-tenant isolation tests', status: 'In Review' },
      { key: 'APX-4', title: 'White-label token preview layout', status: 'In Progress' },
    ],
  },
  beacon: {
    name: 'Beacon Telemetry',
    host: 'beacon.tenantos.com',
    db: 'workspace_id · RLS',
    primary: '#10B981',
    sidebar: '#0A1614',
    channels: ['# general', '# field-deployments', '# firmware', '# announcements'],
    messages: [
      { author: 'Marcus Cole', time: '08:42', body: 'Coastal sensor rollout schedules remain strictly scoped to our workspace.' },
      { author: 'Elena Rivera', time: '08:55', body: 'Station 07 weatherproof enclosures ship Thursday; Sam is on approved leave.' },
    ],
    project: 'Coastal Sensor Array',
    progress: 33,
    tasks: [
      { key: 'BCN-1', title: 'Calibrate barometric pressure firmware', status: 'Completed' },
      { key: 'BCN-2', title: 'Ship enclosures to Station 07', status: 'In Progress' },
      { key: 'BCN-3', title: 'Publish satellite relay redundancy brief', status: 'To Do' },
    ],
  },
} as const;

const FAQS = [
  {
    q: 'How does TenantOS isolate each company’s PostgreSQL data?',
    a: 'All companies run in a shared Supabase PostgreSQL database with strict logical tenant isolation. Every tenant-owned table enforces workspace_id scoping, tenant-aware composite unique and foreign-key constraints, and PostgreSQL Row Level Security (RLS) with separate SELECT, INSERT, UPDATE, and DELETE policies verifying active membership and live permissions.',
  },
  {
    q: 'Can one person belong to two companies with different roles?',
    a: 'Yes. Supabase Auth identities (profiles) are separated from workspace memberships. A user can hold Company Admin in one workspace and Viewer in another. Switching workspaces validates active membership, reloads effective permissions, clears cached workspace state, and reconnects Supabase Realtime subscriptions.',
  },
  {
    q: 'How are Company Admins and Managers configured for Workforce data?',
    a: 'TenantOS includes five default roles: platform-level Super Admin, plus Company Admin, Manager, Employee, and Viewer inside each workspace. Company Admin includes all 56 workspace permissions including full company administration and workforce management by default, and every role matrix can be tailored in Roles & Permissions. Self-approval and overlapping approvals are blocked in PostgreSQL RPCs, and sensitive leave reasons require workforce.sensitive.view.',
  },
  {
    q: 'What external services are required to run TenantOS?',
    a: 'Connect a single Supabase project using VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY, push the SQL migrations in supabase/migrations/, and deploy the Edge Functions. Stripe test-mode billing and transactional invitation email keys are optional Edge Function secrets; when omitted, billing reports clearly as unconfigured and invitations provide a copyable secure link.',
  },
  {
    q: 'Can TenantOS claim SOC2 or GDPR certification out of the box?',
    a: 'No. TenantOS implements concrete engineering safeguards — Row Level Security on every table, composite foreign-key guards, default-deny RBAC, private Storage buckets with signed URLs, audit logging, and automated cross-tenant tests — but certification requires external organizational audits and deployment controls.',
  },
];

export const LandingPage: React.FC = () => {
  const [previewKey, setPreviewKey] = useState<'apex' | 'beacon'>('apex');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [heroBroken, setHeroBroken] = useState(false);
  const preview = PREVIEW_TENANTS[previewKey];

  return (
    <div className="min-h-screen bg-ink text-ivory">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-ink/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-8 px-6">
          <Link to="/" className="flex items-center gap-2.5 whitespace-nowrap shrink-0 font-display text-lg font-semibold tracking-tight text-ivory">
            <BrandMark size={24} color={palette.champagne} />
            TenantOS
          </Link>

          <nav aria-label="Primary" className="hidden items-center gap-7 text-sm font-medium text-muted md:flex">
            <a href="#features" className="whitespace-nowrap shrink-0 transition-colors hover:text-ivory hover:underline underline-offset-4">Features</a>
            <a href="#security" className="whitespace-nowrap shrink-0 transition-colors hover:text-ivory hover:underline underline-offset-4">Security</a>
            <a href="#branding" className="whitespace-nowrap shrink-0 transition-colors hover:text-ivory hover:underline underline-offset-4">Branding</a>
            <a href="#pricing" className="whitespace-nowrap shrink-0 transition-colors hover:text-ivory hover:underline underline-offset-4">Pricing</a>
            <a href="#faq" className="whitespace-nowrap shrink-0 transition-colors hover:text-ivory hover:underline underline-offset-4">FAQ</a>
          </nav>

          <div className="shrink-0">
            <Link
              to="/register"
              className="inline-flex items-center whitespace-nowrap shrink-0 rounded-md bg-champagne px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-champagne/90"
            >
              Create workspace
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="relative overflow-hidden border-b border-slate-800/80">
        {!heroBroken && (
          <img
            src={HERO_IMG}
            alt="Minimalist architectural enterprise workspace partitions in deep slate"
            referrerPolicy="no-referrer"
            onError={() => setHeroBroken(true)}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30"
          />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-ink/80 via-ink/85 to-ink" />

        <div className="relative mx-auto max-w-7xl px-6 pb-20 pt-20 lg:pt-24">
          <div className="max-w-3xl">
            <p className="text-sm font-medium text-champagne">Multi-tenant enterprise workspace architecture</p>
            <h1 className="mt-4 font-display text-[clamp(2.4rem,4.5vw,3.9rem)] font-semibold leading-[1.08] tracking-tight text-ivory [text-wrap:balance]">
              Your Company. Your Workspace. Your Rules.
            </h1>
            <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted sm:text-lg">
              One codebase that provisions a row-level-isolated Supabase PostgreSQL workspace, granular role-based access engine, real-time channels, project delivery, workforce planning, private file storage, and custom branding for every organization.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-5">
              <Link
                to="/register"
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-champagne px-5 py-2.5 text-sm font-medium text-ink transition-colors hover:bg-champagne/90"
              >
                Create workspace
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/login"
                className="whitespace-nowrap text-sm font-medium text-ivory underline-offset-4 transition-colors hover:text-ivory hover:underline"
              >
                Sign in to existing workspace
              </Link>
              <Link
                to="/admin/login"
                className="whitespace-nowrap text-sm text-muted underline-offset-4 transition-colors hover:text-ivory hover:underline"
              >
                Super Admin console
              </Link>
            </div>
          </div>

          {/* Interactive Dual-Tenant Product Preview */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            className="mt-14 overflow-hidden rounded-xl border border-slate-800 bg-panel"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-panel px-4 py-3">
              <div className="flex items-center gap-3 font-mono text-xs text-muted">
                <Lock className="h-3.5 w-3.5 text-muted" />
                <span>https://{preview.host}</span>
                <span aria-hidden="true">·</span>
                <span>{preview.db}</span>
              </div>
              <div className="flex items-center gap-1 rounded-lg bg-ink p-1" role="tablist" aria-label="Preview tenant">
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewKey === 'apex'}
                  onClick={() => setPreviewKey('apex')}
                  className={cn(
                    'rounded-md px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                    previewKey === 'apex' ? 'bg-champagne text-ink' : 'text-muted hover:text-ivory'
                  )}
                >
                  Apex Orbital
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewKey === 'beacon'}
                  onClick={() => setPreviewKey('beacon')}
                  className={cn(
                    'rounded-md px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                    previewKey === 'beacon' ? 'bg-emerald-500 text-slate-950' : 'text-muted hover:text-ivory'
                  )}
                >
                  Beacon Telemetry
                </button>
              </div>
            </div>

            <div className="grid min-h-[340px] lg:grid-cols-12">
              <div className="border-b border-slate-800 p-4 lg:col-span-3 lg:border-b-0 lg:border-r">
                <div className="flex items-center gap-2.5 pb-4">
                  <BrandMark size={22} color={preview.primary} />
                  <span className="truncate font-display text-sm font-semibold text-ivory">{preview.name}</span>
                </div>
                <p className="mb-2 text-xs text-muted">Channels</p>
                <ul className="space-y-1 text-xs text-muted">
                  {preview.channels.map((ch, idx) => {
                    const isPrivate = ch.startsWith('lock:');
                    const label = isPrivate ? ch.slice(5) : ch;
                    return (
                      <li key={ch} className={cn('flex items-center gap-1.5 rounded px-2 py-1.5', idx === 0 && 'bg-white/10 font-medium text-ivory')}>
                        {isPrivate && <Lock className="h-3 w-3 shrink-0 text-muted" />}
                        <span className="truncate">{label}</span>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-6 border-t border-slate-800 pt-4 text-xs text-muted">
                  <p className="font-mono text-[11px] text-muted">Illustrative preview</p>
                  <p className="mt-1">Provision your own tenant:</p>
                  <Link
                    to="/register"
                    className="mt-2 inline-flex items-center gap-1 font-medium text-ivory hover:underline"
                  >
                    Launch your workspace
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </div>

              <div className="border-b border-slate-800 p-5 lg:col-span-5 lg:border-b-0 lg:border-r">
                <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
                  <div className="flex items-center gap-2 text-sm font-medium text-ivory">
                    <Hash className="h-4 w-4 text-muted" />
                    general
                  </div>
                  <span className="text-xs text-muted">Tenant-scoped room</span>
                </div>
                <div className="mt-4 space-y-4">
                  {preview.messages.map((m) => (
                    <div key={m.time}>
                      <div className="flex items-baseline gap-2 text-xs">
                        <span className="font-semibold text-ivory">{m.author}</span>
                        <span className="font-mono text-muted">{m.time}</span>
                      </div>
                      <p className="mt-1 text-sm leading-relaxed text-muted">{m.body}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-5 lg:col-span-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold text-ivory">{preview.project}</p>
                  <span className="font-mono text-xs tabular-nums text-muted">{preview.progress}%</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <BrandProgressFill $percent={preview.progress} $color={preview.primary} className="h-full" />
                </div>
                <div className="mt-5 divide-y divide-slate-800/80">
                  {preview.tasks.map((t) => (
                    <div key={t.key} className="py-2.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-muted">{t.key}</span>
                        <span className={t.status === 'Completed' ? 'text-emerald-400' : 'text-amber-300'}>{t.status}</span>
                      </div>
                      <p className="mt-0.5 text-sm text-ivory">{t.title}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* Core Capabilities — Asymmetric Editorial Bento */}
      <section id="features" className="mx-auto max-w-7xl px-6 py-24">
        <div className="max-w-2xl">
          <h2 className="font-display text-3xl font-semibold tracking-tight text-ivory [text-wrap:balance]">
            Four integrated operational systems, bound to one identity boundary.
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-muted sm:text-base">
            Built so growing teams stop stitching together separate chat, issue tracking, leave approvals, and admin consoles with inconsistent permission lists.
          </p>
        </div>

        <div className="mt-12 grid gap-6 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-800 bg-panel p-7 lg:col-span-7">
            <p className="font-mono text-xs text-champagne">01. Multi-tenant provisioning</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-ivory">Row-level isolated Supabase PostgreSQL</h3>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
              Company registration runs an atomic PostgreSQL RPC that creates an organization, workspace, subdomain binding, default role templates, 4 default channels, leave policy, and branding row inside one shared Supabase project protected by RLS and composite foreign keys.
            </p>
            <div className="mt-6 grid gap-4 border-t border-slate-800 pt-5 text-xs text-muted sm:grid-cols-3">
              <div>
                <p className="font-mono text-lg font-semibold tabular-nums text-ivory">49</p>
                <p className="mt-0.5 text-muted">Relational domain tables with RLS</p>
              </div>
              <div>
                <p className="font-mono text-lg font-semibold tabular-nums text-ivory">56</p>
                <p className="mt-0.5 text-muted">Granular RBAC permission strings</p>
              </div>
              <div>
                <p className="font-mono text-lg font-semibold tabular-nums text-ivory">4</p>
                <p className="mt-0.5 text-muted">Private Storage buckets (signed URLs)</p>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-panel p-7 lg:col-span-5">
            <p className="font-mono text-xs text-champagne">02. Real-time communication</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-ivory">Channels, threads, and direct messages</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Public, private, department, team, and project channels powered by Supabase Realtime. Messages persist to PostgreSQL before fan-out, with threads, reactions, read receipts, pins, typing broadcasts, presence, and one-click conversion into project tasks.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-panel p-7 lg:col-span-5">
            <p className="font-mono text-xs text-emerald-300">03. Scoped workforce management</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-ivory">Leave, WFH, and honest availability</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Employees submit leave, WFH, and daily check-ins in My Requests; authorized reviewers inspect availability calendars and pending approvals in Workforce. Self-approval and overlapping approvals are blocked in PostgreSQL RPCs, and sensitive reasons stay redacted without explicit permission.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-panel p-7 lg:col-span-7">
            <p className="font-mono text-xs text-emerald-300">04. Full project delivery</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-ivory">Kanban boards, dependencies, and availability checks</h3>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
              Each project includes Overview, Members, drag-and-drop Kanban across six statuses, Task List, task dependencies, Milestones, Calendar, Private Project Chat, private Storage files, Progress Updates, and Activity History. Progress computes strictly from task records.
            </p>
          </div>
        </div>
      </section>

      {/* Security & Architecture */}
      <section id="security" className="border-y border-slate-800/80 bg-panel py-24">
        <div className="mx-auto grid max-w-7xl gap-12 px-6 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-6">
            <h2 className="font-display text-3xl font-semibold tracking-tight text-ivory [text-wrap:balance]">
              Default-deny authorization enforced directly by PostgreSQL RLS.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-muted sm:text-base">
              TenantOS separates platform authentication from workspace roles. Every table query, realtime stream, storage object, and RPC validates Supabase Auth identity, active workspace membership, and live role permissions — so revoked access takes effect immediately.
            </p>
            <dl className="mt-8 space-y-5 border-t border-slate-800 pt-6 text-sm">
              <div>
                <dt className="font-medium text-ivory">5 default roles + 56 permissions</dt>
                <dd className="mt-1 text-muted">Super Admin at the platform level, plus Company Admin (full company administration and workforce management by default), Manager, Employee, and Viewer — all customizable with a Permission Simulator and anti-escalation guards.</dd>
              </div>
              <div>
                <dt className="font-medium text-ivory">Strict Super Admin privacy boundary</dt>
                <dd className="mt-1 text-muted">Platform administrators manage workspace lifecycle, plans, usage summaries, and system metadata without automatic access to tenant messages, private files, projects, or confidential leave notes.</dd>
              </div>
              <div>
                <dt className="font-medium text-ivory">Documented isolation honesty</dt>
                <dd className="mt-1 text-muted">Shared-database multi-tenancy relies on strict logical isolation enforced by RLS policies, composite tenant foreign keys, and automated tests. Dedicated-cluster deployments and malware scanning are documented in our security guide.</dd>
              </div>
            </dl>
          </div>

          <div className="lg:col-span-6">
            <div className="rounded-xl border border-slate-800 bg-panel p-6 font-mono text-xs text-muted">
              <div className="rounded-lg border border-slate-700/80 bg-ink p-4">
                <div className="flex items-center gap-2 text-ivory">
                  <Shield className="h-4 w-4 text-champagne" />
                  <span>Supabase Auth + Realtime + Edge Functions</span>
                </div>
                <p className="mt-1.5 text-muted">1. Resolve tenant via /t/:slug or subdomain</p>
                <p className="text-muted">2. Verify Supabase Auth JWT (auth.uid())</p>
                <p className="text-muted">3. Evaluate RLS + live membership permissions</p>
              </div>

              <div className="my-4 flex justify-center text-slate-600">↓</div>

              <div className="rounded-lg border border-champagne/40 bg-ink p-4">
                <div className="flex items-center justify-between text-champagne">
                  <span className="flex items-center gap-2"><Database className="h-4 w-4" /> Supabase PostgreSQL (RLS)</span>
                  <span className="text-muted">Composite FKs</span>
                </div>
                <p className="mt-1.5 text-muted">organizations · workspaces · profiles · memberships · roles</p>
              </div>

              <div className="my-4 grid grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-700/80 bg-ink p-4">
                  <div className="flex items-center gap-2 text-champagne">
                    <Users className="h-3.5 w-3.5" />
                    <span>Workspace A</span>
                  </div>
                  <p className="mt-1 text-muted">apex.tenantos.com</p>
                  <p className="mt-2 text-muted">workspace_id = A · private Storage prefix A/</p>
                </div>
                <div className="rounded-lg border border-slate-700/80 bg-ink p-4">
                  <div className="flex items-center gap-2 text-emerald-300">
                    <Users className="h-3.5 w-3.5" />
                    <span>Workspace B</span>
                  </div>
                  <p className="mt-1 text-muted">beacon.tenantos.com</p>
                  <p className="mt-2 text-muted">workspace_id = B · private Storage prefix B/</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* White-Label Branding Showcase */}
      <section id="branding" className="mx-auto max-w-7xl px-6 py-24">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div className="max-w-2xl">
            <h2 className="font-display text-3xl font-semibold tracking-tight text-ivory [text-wrap:balance]">
              White-label every workspace from a single React codebase.
            </h2>
            <p className="mt-3 text-sm text-muted sm:text-base">
              Branding Studio updates each tenant’s logo, sidebar surface, primary and accent colors, login headline, and welcome copy via styled-components ThemeProvider and CSS variables with automatic contrast calculation.
            </p>
          </div>
        </div>

        <div className="mt-10 grid gap-6 md:grid-cols-2">
          {(['apex', 'beacon'] as const).map((key) => {
            const t = PREVIEW_TENANTS[key];
            return (
              <div key={key} className="rounded-xl border border-slate-800 bg-panel p-6">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <BrandMark size={28} color={t.primary} />
                    <div>
                      <p className="font-display text-base font-semibold text-ivory">{t.name}</p>
                      <p className="font-mono text-xs text-muted">{t.host}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <BrandSwatch $color={t.primary} className="h-5 w-5 rounded border border-white/15" />
                    <BrandSwatch $color={t.sidebar} className="h-5 w-5 rounded border border-white/15" />
                  </div>
                </div>
                <p className="mt-4 text-sm text-muted">
                  {key === 'apex'
                    ? 'Configured with midnight slate surfaces and indigo primary controls for engineering teams.'
                    : 'Configured with deep pine-slate sidebar surfaces and emerald primary controls for field operations.'}
                </p>
                <div className="mt-5">
                  <BrandPrimaryButton
                    as={Link}
                    to="/register"
                    $bg={t.primary}
                    $fg={key === 'beacon' ? palette.ink : palette.ivory}
                    className="inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-medium"
                  >
                    Launch your workspace
                    <ArrowRight className="h-3.5 w-3.5" />
                  </BrandPrimaryButton>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="border-t border-slate-800/80 bg-panel py-24">
        <div className="mx-auto max-w-7xl px-6">
          <div className="max-w-2xl">
            <h2 className="font-display text-3xl font-semibold tracking-tight text-ivory">Transparent metered API plans</h2>
            <p className="mt-3 text-sm text-muted sm:text-base">
              Eligible API calls are recorded durably per tenant on the server and synced to Stripe Billing Meters with idempotent identifiers when Stripe test-mode credentials are configured.
            </p>
          </div>

          <div className="mt-10 grid gap-6 lg:grid-cols-3">
            {[
              {
                name: 'Starter',
                audience: 'For evaluation & small teams',
                price: '$49',
                cadence: 'per month',
                limit: '25,000 API calls / month',
                details: ['RLS-isolated Supabase PostgreSQL workspace', '5 default roles + 56 granular permissions', 'Channels, DMs, projects, and My Requests', '15 MB per private Storage file upload'],
                featured: false,
              },
              {
                name: 'Growth',
                audience: 'For scaling operations',
                price: '$199',
                cadence: 'per month',
                limit: '250,000 API calls / month',
                details: ['Custom roles, presets & Permission Simulator', 'Full Branding Studio & private logo uploads', 'Workforce Management & availability calendar', 'Audit log CSV export & rule-based insights'],
                featured: true,
              },
              {
                name: 'Enterprise',
                audience: 'For multi-department governance',
                price: '$599',
                cadence: 'per month',
                limit: '2,000,000 API calls / month',
                details: ['Adaptive Workspace module controls', 'Stripe metered sync via Edge Functions & Cron', 'Cross-workspace identity switching', 'Dedicated Supabase deployment documentation'],
                featured: false,
              },
            ].map((tier) => (
              <div
                key={tier.name}
                className={cn(
                  'flex flex-col justify-between rounded-xl border bg-panel p-7',
                  tier.featured ? 'border-champagne/70' : 'border-slate-800'
                )}
              >
                <div>
                  <p className="text-xs text-muted">{tier.audience}</p>
                  <h3 className="mt-1 font-display text-xl font-semibold text-ivory">{tier.name}</h3>
                  <div className="mt-4 flex items-baseline gap-2">
                    <span className="font-display text-3xl font-semibold tabular-nums text-ivory">{tier.price}</span>
                    <span className="text-xs text-muted">{tier.cadence}</span>
                  </div>
                  <p className="mt-2 font-mono text-xs text-champagne">{tier.limit}</p>
                  <ul className="mt-6 space-y-2.5 border-t border-slate-800 pt-5 text-sm text-muted">
                    {tier.details.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </div>
                <Link
                  to={`/register?plan=${tier.name.toLowerCase()}`}
                  className={cn(
                    'mt-7 inline-flex items-center justify-center rounded-md px-4 py-2 text-sm font-medium transition-colors',
                    tier.featured
                      ? 'bg-champagne text-ink hover:bg-champagne/90'
                      : 'border border-slate-700 text-ivory hover:bg-slate-800'
                  )}
                >
                  Start with {tier.name}
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="mx-auto max-w-4xl px-6 py-24">
        <h2 className="font-display text-3xl font-semibold tracking-tight text-ivory">Frequently asked questions</h2>
        <div className="mt-8 divide-y divide-slate-800 border-y border-slate-800">
          {FAQS.map((item, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div key={item.q}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="flex w-full items-center justify-between gap-4 py-5 text-left text-sm font-medium text-ivory sm:text-base"
                >
                  <span>{item.q}</span>
                  <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted transition-transform', isOpen && 'rotate-180')} />
                </button>
                {isOpen && <p className="pb-5 pr-8 text-sm leading-relaxed text-muted">{item.a}</p>}
              </div>
            );
          })}
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-800/80 py-10">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-6 text-xs text-muted sm:flex-row sm:items-center">
          <div className="flex items-center gap-2.5 text-ivory">
            <BrandMark size={18} color={palette.champagne} />
            <span className="font-display font-semibold">TenantOS</span>
            <span className="text-muted">· Your Company. Your Workspace. Your Rules.</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <Link to="/register" className="hover:text-ivory">Create workspace</Link>
            <Link to="/login" className="hover:text-ivory">Sign in</Link>
            <Link to="/admin/login" className="hover:text-ivory">Super Admin</Link>
          </div>
        </div>
      </footer>
    </div>
  );
};
