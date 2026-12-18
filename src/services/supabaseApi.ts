import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase, isSupabaseConfigured, supabase } from '../lib/supabase.ts';
import {
  ALL_PERMISSIONS,
  DEFAULT_MODULES_ENABLED,
  PERMISSION_CATALOG,
  simulatePermissions,
} from './permissions.ts';
import type {
  RoleSummary,
  SessionPayload,
  TenantBranding,
} from '../types/index.ts';
import { DEFAULT_BRANDING, DEFAULT_NOTIFICATION_PREFERENCES } from '../types/index.ts';

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(message: string, status = 400, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type StorageBucket =
  | 'tenant-branding'
  | 'project-files'
  | 'employee-attachments'
  | 'message-attachments';

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  skipAuth?: boolean;
  tenantSlug?: string | null;
  rawResponse?: boolean;
}

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;
const RESERVED_SUBDOMAINS = new Set(['www', 'app', 'api', 'admin', 'auth', 'mail', 'static', 'cdn']);

let currentToken: string | null = null;
let currentSlug: string | null = null;
let currentWorkspaceId: string | null = null;

interface MemberDirectoryEntry {
  membershipId: string;
  profileId: string;
  email: string;
  name: string;
  avatarUrl: string;
  avatarPath: string;
  phone: string;
  timezone: string;
  status: string;
}

interface MemberCache {
  workspaceId: string;
  loadedAt: number;
  byProfile: Map<string, MemberDirectoryEntry>;
  byMembership: Map<string, MemberDirectoryEntry>;
}

let memberCache: MemberCache | null = null;
let permCatalogCache: Map<string, string> | null = null;

export function setApiAuth(
  token: string | null | undefined,
  slug: string | null | undefined,
  workspaceId?: string | null
): void {
  if (token !== undefined) {
    currentToken = token || null;
  }
  if (slug !== undefined) {
    currentSlug = slug ? slug.trim().toLowerCase() : null;
  }
  if (workspaceId !== undefined) {
    const nextWs = workspaceId || null;
    if (nextWs !== currentWorkspaceId) {
      memberCache = null;
    }
    currentWorkspaceId = nextWs;
  } else if (slug === null) {
    currentWorkspaceId = null;
    memberCache = null;
  }
}

export function getApiToken(): string | null {
  return currentToken;
}

export function setApiRefreshHandler(_fn: (() => Promise<string | null>) | null): void {
  // Supabase Auth client manages JWT refresh automatically.
}


export function detectSubdomainSlug(): string | null {
  if (typeof window === 'undefined') return null;

  const host = window.location.hostname.toLowerCase();

  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.endsWith('.run.app') ||
    host.endsWith('.googleusercontent.com') ||
    host.endsWith('.local')
  ) {
    return null;
  }

  // Local development: demo-technologies.localhost
  if (host.endsWith('.localhost')) {
    const sub = host.slice(0, -'.localhost'.length);

    if (
      !sub ||
      sub.includes('.') ||
      RESERVED_SUBDOMAINS.has(sub) ||
      !SLUG_RE.test(sub)
    ) {
      return null;
    }

    return sub;
  }

  // Production domain support
  const baseDomain = (import.meta.env.VITE_APP_BASE_DOMAIN || '')
    .trim()
    .toLowerCase();

  if (baseDomain) {
    if (host === baseDomain || !host.endsWith(`.${baseDomain}`)) {
      return null;
    }

    const sub = host.slice(0, -(baseDomain.length + 1));

    if (
      !sub ||
      sub.includes('.') ||
      RESERVED_SUBDOMAINS.has(sub) ||
      !SLUG_RE.test(sub)
    ) {
      return null;
    }

    return sub;
  }

  const parts = host.split('.');

  if (parts.length < 3) return null;

  const candidate = parts[0];

  if (
    !candidate ||
    RESERVED_SUBDOMAINS.has(candidate) ||
    !SLUG_RE.test(candidate)
  ) {
    return null;
  }

  return candidate;
}


  function mapPgStatus(code?: string): number {
  switch (code) {
    case '42501':
      return 403;
    case 'PGRST301':
    case 'PGRST302':
      return 401;
    case 'PGRST116':
      return 404;
    case '23505':
      return 409;
    case '22023':
    case '22P02':
    case '23502':
    case '23503':
    case '23514':
      return 400;
    default:
      return 400;
  }
}

function throwPg(error: { message?: string; code?: string; details?: string; hint?: string } | null, fallback = 'Request failed'): never {
  if (!error) throw new ApiError(fallback, 500);
  throw new ApiError(error.message || fallback, mapPgStatus(error.code), error.code, error.details || error.hint);
}

function assertData<T>(data: T | null, error: { message?: string; code?: string; details?: string; hint?: string } | null, fallback = 'Request failed'): T {
  if (error) throwPg(error, fallback);
  return data as T;
}

function extractPathSlug(): string | null {
  if (typeof window === 'undefined') return null;
  const m = window.location.pathname.match(/^\/t\/([a-z0-9-]+)/i);
  return m ? m[1].toLowerCase() : null;
}

async function resolveWorkspaceId(client: SupabaseClient, overrideSlug?: string | null): Promise<{ workspaceId: string; slug: string }> {
  const wantedSlug =
    overrideSlug !== undefined
      ? overrideSlug?.trim().toLowerCase() || null
      : currentSlug || extractPathSlug() || detectSubdomainSlug();

  if (currentWorkspaceId && (!wantedSlug || wantedSlug === currentSlug)) {
    return { workspaceId: currentWorkspaceId, slug: currentSlug || wantedSlug || '' };
  }

  if (wantedSlug && SLUG_RE.test(wantedSlug)) {
    const { data, error } = await client
      .from('workspaces')
      .select('id, slug')
      .eq('slug', wantedSlug)
      .maybeSingle();
    if (!error && data?.id) {
      currentWorkspaceId = data.id;
      currentSlug = data.slug;
      return { workspaceId: data.id, slug: data.slug };
    }
  }

  const { data: sessionData } = await client.rpc('get_workspace_session', { p_slug: wantedSlug || null });
  const ws = (sessionData as SessionPayload | null)?.workspace;
  if (ws?.id) {
    currentWorkspaceId = ws.id;
    currentSlug = ws.slug;
    return { workspaceId: ws.id, slug: ws.slug };
  }

  throw new ApiError('No active workspace context selected.', 400);
}

async function requireAuthUser(client: SupabaseClient): Promise<{ id: string; email: string }> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) {
    throw new ApiError('Authentication required. Please sign in again.', 401);
  }
  return { id: data.user.id, email: data.user.email || '' };
}

async function getMemberMap(client: SupabaseClient, workspaceId: string, force = false): Promise<MemberCache> {
  if (!force && memberCache && memberCache.workspaceId === workspaceId && Date.now() - memberCache.loadedAt < 30_000) {
    return memberCache;
  }
  const { data, error } = await client
    .from('memberships')
    .select('id, profile_id, status, profiles!memberships_profile_id_fkey(id, email, full_name, avatar_url, avatar_path, phone, timezone)')
    .eq('workspace_id', workspaceId);
  if (error) throwPg(error, 'Unable to load workspace members.');

  const byProfile = new Map<string, MemberDirectoryEntry>();
  const byMembership = new Map<string, MemberDirectoryEntry>();
  const avatarPaths: string[] = [];
  for (const row of data || []) {
    const rawProf = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const prof = (rawProf || {}) as Record<string, unknown>;
    const avatarPath = String(prof.avatar_path || '').trim();
    if (avatarPath && avatarPaths.length < 60) avatarPaths.push(avatarPath);
    const entry: MemberDirectoryEntry = {
      membershipId: String(row.id),
      profileId: String(row.profile_id),
      email: String(prof.email || ''),
      name: String(prof.full_name || prof.email || 'Member'),
      avatarUrl: String(prof.avatar_url || ''),
      avatarPath,
      phone: String(prof.phone || ''),
      timezone: String(prof.timezone || 'UTC'),
      status: String(row.status || 'active'),
    };
    byProfile.set(entry.profileId, entry);
    byMembership.set(entry.membershipId, entry);
  }
  if (avatarPaths.length > 0) {
    try {
      const uniquePaths = Array.from(new Set(avatarPaths));
      const { data: signed } = await client.storage.from('employee-attachments').createSignedUrls(uniquePaths, 3600);
      const signedMap = new Map<string, string>();
      for (const item of signed || []) {
        if (item.path && item.signedUrl) signedMap.set(item.path, item.signedUrl);
      }
      for (const entry of byMembership.values()) {
        if (entry.avatarPath && signedMap.has(entry.avatarPath)) {
          entry.avatarUrl = signedMap.get(entry.avatarPath)!;
        }
      }
    } catch {
      // Ignore avatar signing errors
    }
  }
  memberCache = { workspaceId, loadedAt: Date.now(), byProfile, byMembership };
  return memberCache;
}

async function requireMyMembershipId(client: SupabaseClient, workspaceId: string): Promise<{ profileId: string; membershipId: string; email: string }> {
  const user = await requireAuthUser(client);
  const cache = await getMemberMap(client, workspaceId);
  let entry = cache.byProfile.get(user.id);
  if (!entry) {
    const fresh = await getMemberMap(client, workspaceId, true);
    entry = fresh.byProfile.get(user.id);
  }
  if (!entry) {
    throw new ApiError('Active workspace membership not found.', 403);
  }
  return { profileId: user.id, membershipId: entry.membershipId, email: user.email };
}

function recordUsage(client: SupabaseClient, workspaceId: string, eventType: string): void {
  if (!workspaceId || !UUID_RE.test(workspaceId)) return;
  void client
    .rpc('record_usage_event', {
      p_workspace_id: workspaceId,
      p_event_type: eventType.slice(0, 80),
      p_quantity: 1,
      p_idempotency_key: crypto.randomUUID(),
    })
    .then(
      () => {},
      () => {}
    );
}

interface HydratedAttachment {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  bucketId: string;
  storagePath: string;
  isImage: boolean;
  previewUrl?: string;
}

function logClientAudit(
  client: SupabaseClient,
  workspaceId: string,
  action: string,
  resourceType: string,
  resourceId = '',
  metadata: Record<string, unknown> = {}
): void {
  if (!workspaceId || !UUID_RE.test(workspaceId)) return;
  void (async () => {
    try {
      const { data } = await client.auth.getUser();
      const user = data.user;
      if (!user) return;
      await client.from('audit_logs').insert({
        workspace_id: workspaceId,
        actor_profile_id: user.id,
        actor_email: user.email || '',
        action: action.slice(0, 120),
        resource_type: resourceType.slice(0, 80),
        resource_id: String(resourceId || '').slice(0, 120),
        outcome: 'success',
        metadata,
      });
    } catch {
      // Non-blocking audit log write
    }
  })();
}

async function hydrateAttachmentList(
  client: SupabaseClient,
  rows: Record<string, unknown>[]
): Promise<HydratedAttachment[]> {
  if (rows.length === 0) return [];
  const items: HydratedAttachment[] = rows.map((r) => {
    const mimeType = String(r.mime_type || 'application/octet-stream');
    return {
      id: String(r.id),
      originalName: String(r.original_name || 'file'),
      mimeType,
      size: Number(r.size_bytes || 0),
      bucketId: String(r.bucket_id || 'message-attachments'),
      storagePath: String(r.storage_path || ''),
      isImage: mimeType.startsWith('image/'),
    };
  });
  const byBucket = new Map<string, string[]>();
  for (const item of items) {
    if (!item.isImage || !item.storagePath) continue;
    const list = byBucket.get(item.bucketId) || [];
    list.push(item.storagePath);
    byBucket.set(item.bucketId, list);
  }
  const signedByKey = new Map<string, string>();
  await Promise.all(
    Array.from(byBucket.entries()).map(async ([bucket, paths]) => {
      try {
        const { data } = await client.storage.from(bucket).createSignedUrls(Array.from(new Set(paths)), 600);
        for (const entry of data || []) {
          if (entry.path && entry.signedUrl) signedByKey.set(`${bucket}:${entry.path}`, entry.signedUrl);
        }
      } catch {
        // Ignore preview signing failures
      }
    })
  );
  for (const item of items) {
    const url = signedByKey.get(`${item.bucketId}:${item.storagePath}`);
    if (url) item.previewUrl = url;
  }
  return items;
}

const DB_TO_UI_STATUS: Record<string, string> = {
  backlog: 'Backlog',
  todo: 'To Do',
  in_progress: 'In Progress',
  in_review: 'In Review',
  completed: 'Completed',
  blocked: 'Blocked',
};

const UI_TO_DB_STATUS: Record<string, string> = {
  backlog: 'backlog',
  todo: 'todo',
  'to do': 'todo',
  in_progress: 'in_progress',
  'in progress': 'in_progress',
  in_review: 'in_review',
  'in review': 'in_review',
  completed: 'completed',
  done: 'completed',
  blocked: 'blocked',
};

function fromDbTaskStatus(status: string | null | undefined): string {
  const key = (status || 'todo').toLowerCase().trim();
  return DB_TO_UI_STATUS[key] || status || 'To Do';
}

function toDbTaskStatus(status: string | null | undefined): string {
  const key = (status || 'todo').toLowerCase().trim();
  return UI_TO_DB_STATUS[key] || 'todo';
}

function slugifyChannel(name: string): string {
  const clean = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return clean || `channel-${Date.now().toString(36)}`;
}

function sanitizeFilename(name: string): string {
  const base = name.replace(/[/\\]/g, '_').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_');
  return (base || 'file').slice(0, 120);
}

function csvCell(value: unknown): string {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeFilename(filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeHexColor(val: unknown, fallback: string): string {
  const s = typeof val === 'string' ? val.trim() : '';
  return /^#[0-9A-Fa-f]{6}$/.test(s) ? s : fallback;
}

function safeExternalUrl(val: unknown): string {
  const s = typeof val === 'string' ? val.trim() : '';
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

function mapBrandingRow(row: Record<string, unknown> | null | undefined, fallbackName = 'TenantOS'): TenantBranding {
  const r = row || {};
  const companyName = String(r.company_name || fallbackName);
  return {
    companyName,
    tagline: String(r.tagline || DEFAULT_BRANDING.tagline || ''),
    logoUrl: String(r.logo_url || ''),
    logoPath: String(r.logo_path || ''),
    iconUrl: String(r.icon_url || ''),
    iconPath: String(r.icon_path || ''),
    primaryColor: safeHexColor(r.primary_color, DEFAULT_BRANDING.primaryColor),
    secondaryColor: safeHexColor(r.secondary_color, DEFAULT_BRANDING.secondaryColor),
    accentColor: safeHexColor(r.accent_color, DEFAULT_BRANDING.accentColor),
    sidebarColor: safeHexColor(r.sidebar_color, DEFAULT_BRANDING.sidebarColor),
    loginHeadline: String(r.login_headline || `Sign in to ${companyName}`),
    loginMessage: String(r.login_message || DEFAULT_BRANDING.loginMessage || ''),
    welcomeMessage: String(r.welcome_message || `Welcome back to ${companyName}.`),
    defaultTheme: r.default_theme === 'light' ? 'light' : 'dark',
  };
}

async function hydrateBrandingUrls(branding: TenantBranding | null): Promise<TenantBranding | null> {
  if (!branding) return null;
  const next = { ...branding };
  if (next.logoPath) {
    try {
      next.logoUrl = await getSignedAttachmentUrl('tenant-branding', next.logoPath, 3600);
    } catch {
      // Keep existing logoUrl if signing fails
    }
  }
  if (next.iconPath) {
    try {
      next.iconUrl = await getSignedAttachmentUrl('tenant-branding', next.iconPath, 3600);
    } catch {
      // Keep existing iconUrl if signing fails
    }
  }
  return next;
}

async function invokeEdgeFunction<T = Record<string, unknown>>(
  client: SupabaseClient,
  name: string,
  body?: Record<string, unknown>
): Promise<T> {
  const { data, error } = await client.functions.invoke(name, {
    body: body || {},
  });
  if (error) {
    let message = error.message || `Edge Function ${name} failed.`;
    let status = 500;
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.status === 'number') {
      status = ctx.status;
      try {
        const parsed = await ctx.clone().json();
        if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
          message = parsed.error;
        }
      } catch {
        // Ignore non-JSON body
      }
    }
    throw new ApiError(message, status);
  }
  return (data || {}) as T;
}

export async function checkWorkspaceSlug(slug: string): Promise<{ available: boolean; slug?: string; reason?: string }> {
  const client = getSupabase();
  const clean = slug.trim().toLowerCase();
  const { data, error } = await client.rpc('check_workspace_slug_available', { p_slug: clean });
  if (error) throwPg(error, 'Unable to verify workspace URL.');
  const res = (data || { available: false }) as { available: boolean; slug?: string; reason?: string };
  return res;
}

export async function getPublicWorkspaceBranding(
  slug: string
): Promise<{ workspace: { slug: string; name: string; status: string }; branding: TenantBranding } | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const clean = slug.trim().toLowerCase();
  if (!SLUG_RE.test(clean)) return null;

  try {
    const fnRes = await invokeEdgeFunction<{
      workspace?: { slug: string; name: string; status: string };
      branding?: TenantBranding;
    }>(supabase, 'get-public-branding', { slug: clean });
    if (fnRes?.workspace && fnRes?.branding) {
      return { workspace: fnRes.workspace, branding: fnRes.branding };
    }
  } catch {
    // Fall back to public RPC when Edge Function is not deployed yet
  }

  const { data, error } = await supabase.rpc('get_public_workspace_branding', { p_slug: clean });
  if (error || !data) return null;
  const parsed = data as { workspace?: { slug: string; name: string; status: string }; branding?: TenantBranding };
  if (!parsed.workspace || !parsed.branding) return null;
  return { workspace: parsed.workspace, branding: parsed.branding };
}

export async function loadWorkspaceSession(slug?: string): Promise<SessionPayload | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data: authData } = await supabase.auth.getSession();
  if (!authData.session) return null;

  const { data, error } = await supabase.rpc('get_workspace_session', {
    p_slug: slug ? slug.trim().toLowerCase() : null,
  });
  if (error) throwPg(error, 'Unable to load workspace session.');
  if (!data) return null;

  const payload = data as SessionPayload;
  payload.accessToken = authData.session.access_token;
  if (payload.workspace) {
    payload.workspace.modulesEnabled = {
      ...DEFAULT_MODULES_ENABLED,
      ...(payload.workspace.modulesEnabled || {}),
    };
    setApiAuth(authData.session.access_token, payload.workspace.slug, payload.workspace.id);
  } else {
    setApiAuth(authData.session.access_token, null, null);
  }

  if (payload.branding) {
    payload.branding = await hydrateBrandingUrls(payload.branding);
  }
  if (payload.user?.avatarPath) {
    try {
      payload.user.avatarUrl = await getSignedAttachmentUrl('employee-attachments', payload.user.avatarPath, 3600);
    } catch {
      // Keep existing avatarUrl if signing fails
    }
  }

  return payload;
}

export async function getSignedAttachmentUrl(
  bucket: string,
  storagePath: string,
  expiresIn = 300
): Promise<string> {
  const client = getSupabase();
  if (!storagePath || storagePath.includes('..')) {
    throw new ApiError('Invalid storage path.', 400);
  }
  const { data, error } = await client.storage.from(bucket).createSignedUrl(storagePath, expiresIn);
  if (error || !data?.signedUrl) {
    throw new ApiError(error?.message || 'Unable to generate signed download URL.', 403);
  }
  return data.signedUrl;
}

export async function uploadTenantFile(
  file: File,
  bucket: StorageBucket,
  opts?: {
    workspaceId?: string;
    scopeType?: string;
    projectId?: string;
    taskId?: string;
    channelId?: string;
    conversationId?: string;
    isSensitive?: boolean;
    filenamePrefix?: string;
  }
): Promise<{ storagePath: string; bucket: StorageBucket; signedUrl: string; attachment?: Record<string, unknown> }> {
  const client = getSupabase();
  const bucketLimit =
    bucket === 'tenant-branding'
      ? 2 * 1024 * 1024
      : bucket === 'project-files'
        ? MAX_UPLOAD_BYTES
        : 10 * 1024 * 1024;
  if (!file || file.size <= 0) throw new ApiError('Please select a non-empty file.', 400);
  if (file.size > bucketLimit) {
    throw new ApiError(`File exceeds the ${Math.round(bucketLimit / (1024 * 1024))} MB upload limit for ${bucket}.`, 400);
  }

  const wsId = opts?.workspaceId || (await resolveWorkspaceId(client)).workspaceId;
  const safeName = sanitizeFilename(file.name);
  const rawPrefix = opts?.filenamePrefix ? opts.filenamePrefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) : '';
  const leaf = `${rawPrefix}${crypto.randomUUID()}-${safeName}`;
  let storagePath = `${wsId}/${leaf}`;
  if (bucket === 'project-files') {
    const scopeFolder = opts?.projectId && UUID_RE.test(opts.projectId) ? opts.projectId : 'shared';
    storagePath = `${wsId}/${scopeFolder}/${leaf}`;
  } else if (bucket === 'employee-attachments') {
    const user = await requireAuthUser(client);
    storagePath = `${wsId}/${user.id}/${leaf}`;
  } else if (bucket === 'message-attachments') {
    if (opts?.channelId && UUID_RE.test(opts.channelId)) {
      storagePath = `${wsId}/channel/${opts.channelId}/${leaf}`;
    } else if (opts?.conversationId && UUID_RE.test(opts.conversationId)) {
      storagePath = `${wsId}/dm/${opts.conversationId}/${leaf}`;
    } else {
      throw new ApiError('Message attachments require a valid channelId or conversationId.', 400);
    }
  }
  const mimeType = file.type || 'application/octet-stream';

  const { error: upErr } = await client.storage.from(bucket).upload(storagePath, file, {
    contentType: mimeType,
    upsert: false,
  });
  if (upErr) {
    throw new ApiError(upErr.message || 'File upload failed.', 403);
  }

  let attachment: Record<string, unknown> | undefined;
  const shouldRecord = Boolean(opts?.scopeType && (bucket !== 'tenant-branding' || opts.scopeType === 'branding'));
  if (shouldRecord) {
    try {
      const me = await requireMyMembershipId(client, wsId);
      const validScope = ['workspace', 'branding', 'project', 'task', 'channel', 'conversation', 'leave', 'wfh', 'employee', 'announcement'].includes(opts!.scopeType!)
        ? opts!.scopeType!
        : 'workspace';
      const { data: row, error: insErr } = await client
        .from('attachments')
        .insert({
          workspace_id: wsId,
          bucket_id: bucket,
          storage_path: storagePath,
          original_name: file.name.slice(0, 255),
          mime_type: mimeType.slice(0, 150),
          size_bytes: file.size,
          scope_type: validScope,
          project_id: opts?.projectId && UUID_RE.test(opts.projectId) ? opts.projectId : null,
          task_id: opts?.taskId && UUID_RE.test(opts.taskId) ? opts.taskId : null,
          channel_id: opts?.channelId && UUID_RE.test(opts.channelId) ? opts.channelId : null,
          conversation_id: opts?.conversationId && UUID_RE.test(opts.conversationId) ? opts.conversationId : null,
          is_sensitive: Boolean(opts?.isSensitive),
          uploaded_by_membership_id: me.membershipId,
        })
        .select('*')
        .single();
      if (insErr) throw insErr;
      attachment = row as Record<string, unknown>;
    } catch (err) {
      await client.storage.from(bucket).remove([storagePath]).catch(() => {});
      throw err instanceof ApiError
        ? err
        : new ApiError(err instanceof Error ? err.message : 'Unable to save file metadata.', 403);
    }
  }

  const ttl = bucket === 'tenant-branding' ? 3600 : 300;
  const signedUrl = await getSignedAttachmentUrl(bucket, storagePath, ttl).catch(() => '');
  recordUsage(client, wsId, 'file.upload');
  return { storagePath, bucket, signedUrl, attachment };
}

async function fetchAttachmentResponse(client: SupabaseClient, workspaceId: string, fileId: string): Promise<{ response: Response; filename: string }> {
  if (!UUID_RE.test(fileId)) throw new ApiError('Invalid file ID.', 400);
  const { data, error } = await client
    .from('attachments')
    .select('id, bucket_id, storage_path, original_name')
    .eq('workspace_id', workspaceId)
    .eq('id', fileId)
    .maybeSingle();
  if (error) throwPg(error, 'Unable to read attachment metadata.');
  if (!data) throw new ApiError('File not found or access denied.', 404);
  const signedUrl = await getSignedAttachmentUrl(data.bucket_id, data.storage_path, 300);
  const resp = await fetch(signedUrl);
  if (!resp.ok) throw new ApiError('Unable to download file from storage.', resp.status);
  return { response: resp, filename: data.original_name || 'download' };
}

export async function downloadAuthenticatedFile(path: string, filename: string): Promise<void> {
  const client = getSupabase();
  const { workspaceId } = await resolveWorkspaceId(client);
  const [pathname] = path.split('?');

  const fileMatch = pathname.match(/^\/api\/files\/([^/]+)\/download$/);
  if (fileMatch) {
    const { response, filename: original } = await fetchAttachmentResponse(client, workspaceId, fileMatch[1]);
    const blob = await response.blob();
    triggerBlobDownload(blob, filename || original);
    return;
  }

  if (pathname === '/api/workforce/export') {
    const dash = await apiRequest<{ leaveRequests: Record<string, unknown>[]; wfhRequests: Record<string, unknown>[] }>('/api/workforce/dashboard');
    const all = [...(dash.leaveRequests || []), ...(dash.wfhRequests || [])];
    const csv = toCsv(
      ['Kind', 'Employee', 'Type', 'Start Date', 'End Date', 'Days', 'Status', 'Decided By', 'Created At'],
      all.map((r) => [r.kind, r.userName, r.leaveType || 'wfh', r.startDate, r.endDate, r.days, r.status, r.decidedByName || '', r.createdAt])
    );
    triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename || 'workforce-report.csv');
    return;
  }

  if (pathname === '/api/analytics/export') {
    const analytics = await apiRequest<{
      projectProgress: { key: string; name: string; completed: number; total: number; progress: number }[];
      workload: { name: string; active: number }[];
    }>('/api/analytics');
    const rows: unknown[][] = [];
    for (const p of analytics.projectProgress || []) {
      rows.push(['Project', `${p.key} - ${p.name}`, `${p.completed}/${p.total} (${p.progress}%)`]);
    }
    for (const w of analytics.workload || []) {
      rows.push(['Workload', w.name, `${w.active} open tasks`]);
    }
    const csv = toCsv(['Category', 'Item', 'Metric'], rows);
    triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename || 'workspace-analytics.csv');
    return;
  }

  if (pathname === '/api/audit/export') {
    const res = await apiRequest<{ logs: Record<string, unknown>[] }>('/api/audit');
    const csv = toCsv(
      ['Timestamp', 'Event', 'Category', 'Outcome', 'Actor', 'Resource Type', 'Resource ID'],
      (res.logs || []).map((l) => [l.createdAt, l.event, l.category, l.outcome, l.actorEmail || '', l.resourceType || '', l.resourceId || ''])
    );
    triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename || 'audit-logs.csv');
    return;
  }

  const projExport = pathname.match(/^\/api\/projects\/([^/]+)\/export$/);
  if (projExport) {
    const bundle = await apiRequest<{ tasks: Record<string, unknown>[]; members: { id: string; name: string }[] }>(`/api/projects/${projExport[1]}`);
    const nameMap = new Map((bundle.members || []).map((m) => [m.id, m.name]));
    const csv = toCsv(
      ['Key', 'Title', 'Status', 'Priority', 'Assignee', 'Due Date', 'Approval'],
      (bundle.tasks || []).map((t) => [
        t.key,
        t.title,
        t.status,
        t.priority,
        t.assigneeId ? nameMap.get(String(t.assigneeId)) || '' : 'Unassigned',
        t.dueDate || '',
        t.approvalStatus || 'none',
      ])
    );
    triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename || 'project-tasks.csv');
    return;
  }

  throw new ApiError(`Unsupported download path: ${pathname}`, 404);
}

async function getPermissionKeyToId(client: SupabaseClient): Promise<Map<string, string>> {
  if (permCatalogCache && permCatalogCache.size > 0) return permCatalogCache;
  const { data, error } = await client.from('permissions').select('id, key');
  if (error) throwPg(error, 'Unable to load permissions catalog.');
  const map = new Map<string, string>();
  for (const row of data || []) {
    map.set(String(row.key), String(row.id));
  }
  permCatalogCache = map;
  return map;
}

async function loadRoles(client: SupabaseClient, workspaceId: string): Promise<RoleSummary[]> {
  const [rolesRes, rpRes, mrRes, permsRes] = await Promise.all([
    client.from('roles').select('*').eq('workspace_id', workspaceId).order('rank', { ascending: false }).order('name', { ascending: true }),
    client.from('role_permissions').select('role_id, permission_id').eq('workspace_id', workspaceId),
    client.from('membership_roles').select('role_id').eq('workspace_id', workspaceId),
    getPermissionKeyToId(client),
  ]);
  const roles = assertData(rolesRes.data, rolesRes.error, 'Unable to load roles.');
  const rpRows = assertData(rpRes.data, rpRes.error, 'Unable to load role permissions.');
  const mrRows = assertData(mrRes.data, mrRes.error, 'Unable to load role assignments.');

  const idToKey = new Map<string, string>();
  for (const [k, id] of permsRes.entries()) idToKey.set(id, k);

  const permsByRole = new Map<string, string[]>();
  for (const rp of rpRows) {
    const key = idToKey.get(String(rp.permission_id));
    if (!key) continue;
    const list = permsByRole.get(String(rp.role_id)) || [];
    list.push(key);
    permsByRole.set(String(rp.role_id), list);
  }

  const countByRole = new Map<string, number>();
  for (const mr of mrRows) {
    const rid = String(mr.role_id);
    countByRole.set(rid, (countByRole.get(rid) || 0) + 1);
  }

  return roles.map((r) => ({
    id: String(r.id),
    key: String(r.key),
    name: String(r.name),
    description: String(r.description || ''),
    permissions: (permsByRole.get(String(r.id)) || []).sort(),
    isSystem: Boolean(r.is_system),
    isProtectedAdmin: Boolean(r.is_protected_admin),
    isDefault: Boolean(r.is_default),
    rank: Number(r.rank || 0),
    memberCount: countByRole.get(String(r.id)) || 0,
  }));
}

async function loadMessagesFormatted(
  client: SupabaseClient,
  workspaceId: string,
  channelId: string,
  opts?: { parentMessageId?: string | null; query?: string; before?: string; limit?: number }
) {
  const limit = Math.max(1, Math.min(200, Number(opts?.limit || 60)));
  let q = client
    .from('messages')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('channel_id', channelId)
    .order('created_at', { ascending: false })
    .limit(limit + 1);

  if (opts?.parentMessageId) {
    q = q.eq('parent_message_id', opts.parentMessageId);
  } else {
    q = q.is('parent_message_id', null);
  }
  if (opts?.query && opts.query.trim()) {
    q = q.ilike('body', `%${opts.query.trim()}%`);
  }
  if (opts?.before && opts.before.trim()) {
    q = q.lt('created_at', opts.before.trim());
  }

  const [msgRes, members] = await Promise.all([q, getMemberMap(client, workspaceId)]);
  const fetched = assertData(msgRes.data, msgRes.error, 'Unable to load messages.');
  const hasMore = fetched.length > limit;
  const rows = (hasMore ? fetched.slice(0, limit) : fetched).reverse();
  const ids = rows.map((r) => String(r.id));

  const reactionsByMsg = new Map<string, { emoji: string; userIds: string[] }[]>();
  const replyCountByMsg = new Map<string, number>();
  const readCountByMsg = new Map<string, number>();
  const attachmentsByMsg = new Map<string, HydratedAttachment[]>();

  if (ids.length > 0) {
    const [reactRes, repliesRes, receiptsRes, attRes] = await Promise.all([
      client.from('message_reactions').select('message_id, membership_id, emoji').eq('workspace_id', workspaceId).in('message_id', ids),
      opts?.parentMessageId
        ? Promise.resolve({ data: [] as { parent_message_id: string }[], error: null })
        : client.from('messages').select('parent_message_id').eq('workspace_id', workspaceId).in('parent_message_id', ids).is('deleted_at', null),
      client.from('message_read_receipts').select('message_id, membership_id').eq('workspace_id', workspaceId).in('message_id', ids),
      client.from('attachments').select('id, message_id, bucket_id, storage_path, original_name, mime_type, size_bytes').eq('workspace_id', workspaceId).in('message_id', ids),
    ]);

    const emojiBuckets = new Map<string, Map<string, string[]>>();
    for (const r of reactRes.data || []) {
      const mid = String(r.message_id);
      const uid = members.byMembership.get(String(r.membership_id))?.profileId || String(r.membership_id);
      let map = emojiBuckets.get(mid);
      if (!map) {
        map = new Map();
        emojiBuckets.set(mid, map);
      }
      const list = map.get(String(r.emoji)) || [];
      list.push(uid);
      map.set(String(r.emoji), list);
    }
    for (const [mid, map] of emojiBuckets.entries()) {
      reactionsByMsg.set(
        mid,
        Array.from(map.entries()).map(([emoji, userIds]) => ({ emoji, userIds }))
      );
    }

    for (const rep of repliesRes.data || []) {
      const pid = String(rep.parent_message_id);
      replyCountByMsg.set(pid, (replyCountByMsg.get(pid) || 0) + 1);
    }

    const readersByMsg = new Map<string, Set<string>>();
    for (const rr of receiptsRes.data || []) {
      const mid = String(rr.message_id);
      let set = readersByMsg.get(mid);
      if (!set) {
        set = new Set();
        readersByMsg.set(mid, set);
      }
      set.add(String(rr.membership_id));
    }
    for (const [mid, set] of readersByMsg.entries()) {
      readCountByMsg.set(mid, set.size);
    }

    const attRows = (attRes.data || []) as Record<string, unknown>[];
    if (attRows.length > 0) {
      const hydrated = await hydrateAttachmentList(client, attRows);
      attRows.forEach((raw, idx) => {
        const mid = String(raw.message_id || '');
        const item = hydrated[idx];
        if (!mid || !item) return;
        const list = attachmentsByMsg.get(mid) || [];
        list.push(item);
        attachmentsByMsg.set(mid, list);
      });
    }
  }

  const messages = rows.map((m) => {
    const author = members.byMembership.get(String(m.author_membership_id));
    const isDeleted = Boolean(m.deleted_at);
    const mid = String(m.id);
    return {
      id: mid,
      channelId: String(m.channel_id),
      parentMessageId: m.parent_message_id ? String(m.parent_message_id) : null,
      authorId: author?.profileId || '',
      authorName: author?.name || 'Member',
      authorAvatar: author?.avatarUrl || '',
      content: isDeleted ? 'This message was deleted.' : String(m.body || ''),
      reactions: reactionsByMsg.get(mid) || [],
      attachments: isDeleted ? [] : attachmentsByMsg.get(mid) || [],
      isPinned: Boolean(m.is_pinned),
      isEdited: Boolean(m.is_edited),
      isDeleted,
      replyCount: replyCountByMsg.get(mid) || 0,
      convertedTaskId: m.converted_task_id ? String(m.converted_task_id) : null,
      readByCount: readCountByMsg.get(mid) || 0,
      createdAt: String(m.created_at),
    };
  });
  return { messages, hasMore };
}

function mapTaskRow(
  t: Record<string, unknown>,
  members: MemberCache,
  assigneeByTask: Map<string, string>,
  depsByTask?: Map<string, { id: string; dependsOnTaskId: string; dependsOnKey: string; dependsOnTitle: string; type: string }[]>
) {
  const tid = String(t.id);
  const assigneeMemId = assigneeByTask.get(tid);
  const assignee = assigneeMemId ? members.byMembership.get(assigneeMemId) : undefined;
  const rawSub = Array.isArray(t.subtasks) ? t.subtasks : [];
  return {
    id: tid,
    key: String(t.task_key || ''),
    title: String(t.title || ''),
    description: String(t.description || ''),
    status: fromDbTaskStatus(t.status ? String(t.status) : 'todo'),
    priority: String(t.priority || 'medium'),
    assigneeId: assignee?.profileId || null,
    assigneeName: assignee?.name || '',
    projectId: String(t.project_id || ''),
    startDate: t.start_date ? String(t.start_date) : undefined,
    dueDate: t.due_date ? String(t.due_date) : undefined,
    estimateHours: t.estimated_hours !== null && t.estimated_hours !== undefined ? Number(t.estimated_hours) : undefined,
    approvalStatus: String(t.approval_status || 'none'),
    blockerReason: String(t.blocker_note || ''),
    subtasks: rawSub.map((s, idx) => {
      const item = (s || {}) as Record<string, unknown>;
      return {
        id: String(item.id || `${tid}-st-${idx}`),
        title: String(item.title || ''),
        done: Boolean(item.done),
      };
    }),
    dependencies: depsByTask?.get(tid) || [],
  };
}

async function fetchSingleTaskFormatted(client: SupabaseClient, workspaceId: string, taskId: string) {
  const [tRes, taRes, members] = await Promise.all([
    client.from('tasks').select('*').eq('workspace_id', workspaceId).eq('id', taskId).single(),
    client.from('task_assignments').select('task_id, membership_id').eq('workspace_id', workspaceId).eq('task_id', taskId),
    getMemberMap(client, workspaceId),
  ]);
  const t = assertData(tRes.data, tRes.error, 'Task not found.');
  const map = new Map<string, string>();
  for (const a of taRes.data || []) map.set(String(a.task_id), String(a.membership_id));
  return mapTaskRow(t as Record<string, unknown>, members, map);
}

async function computeBillingSummary(client: SupabaseClient, workspaceId: string) {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const monthKey = monthStart.slice(0, 7);

  const [wsRes, subRes, plansRes, usageRes, recRes, memCountRes, attSizeRes] = await Promise.all([
    client.from('workspaces').select('id, plan_key, monthly_api_limit').eq('id', workspaceId).single(),
    client.from('subscriptions').select('*').eq('workspace_id', workspaceId).maybeSingle(),
    client.from('plans').select('*').eq('is_active', true).order('monthly_price_cents', { ascending: true }),
    client
      .from('usage_events')
      .select('id, event_type, quantity, synced_to_stripe, occurred_at, created_at')
      .eq('workspace_id', workspaceId)
      .gte('occurred_at', monthStart)
      .order('occurred_at', { ascending: false })
      .limit(2000),
    client
      .from('billing_records')
      .select('id, stripe_invoice_id, status, amount_cents, currency, created_at')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(50),
    client.from('memberships').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('status', 'active'),
    client.from('attachments').select('size_bytes').eq('workspace_id', workspaceId).limit(5000),
  ]);

  const ws = assertData(wsRes.data, wsRes.error, 'Workspace not found.');
  const sub = subRes.data;
  const plansRows = plansRes.data || [];
  const usageRows = usageRes.data || [];
  const recRows = recRes.data || [];
  const activeMembers = memCountRes.count || 0;
  const storageBytes = (attSizeRes.data || []).reduce((acc, r) => acc + Number(r.size_bytes || 0), 0);

  const plans = plansRows.map((p) => ({
    id: String(p.key),
    name: String(p.name),
    monthlyUsd: Math.round(Number(p.monthly_price_cents || 0) / 100),
    apiLimit: Number(p.monthly_api_limit || 25000),
    maxMembers: Number(p.max_members || 25),
    maxStorageMb: Number(p.max_storage_mb || 2048),
    audience: String(p.description || ''),
  }));

  const activePlanKey = String(sub?.plan_key || ws.plan_key || 'starter');
  const activePlan =
    plans.find((p) => p.id === activePlanKey) ||
    plans[0] || {
      id: 'starter',
      name: 'Starter',
      monthlyUsd: 49,
      apiLimit: Number(ws.monthly_api_limit || 25000),
      maxMembers: 25,
      maxStorageMb: 2048,
      audience: '',
    };

  let totalUnits = 0;
  let syncedUnits = 0;
  const dailyMap = new Map<string, number>();
  for (const ev of usageRows) {
    const qty = Number(ev.quantity || 1);
    totalUnits += qty;
    if (ev.synced_to_stripe) syncedUnits += qty;
    const day = String(ev.occurred_at || ev.created_at || '').slice(0, 10);
    if (day) dailyMap.set(day, (dailyMap.get(day) || 0) + qty);
  }
  const monthlyLimit = Math.max(1, Number(ws.monthly_api_limit || activePlan.apiLimit || 25000));
  const percentUsed = Math.round((totalUnits / monthlyLimit) * 100);
  const alertLevel: 'normal' | 'warning' | 'exceeded' =
    totalUnits >= monthlyLimit ? 'exceeded' : percentUsed >= 80 ? 'warning' : 'normal';

  const daily = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, units]) => ({ date, units }));

  return {
    stripeConfigured: Boolean(sub?.stripe_customer_id || sub?.stripe_subscription_id),
    webhookConfigured: recRows.length > 0,
    meterEventName: 'tenantos_api_requests',
    plan: activePlan,
    plans,
    subscription: {
      status: String(sub?.status || 'active'),
      hasCustomer: Boolean(sub?.stripe_customer_id),
      subscriptionId: String(sub?.stripe_subscription_id || ''),
      cancelAtPeriodEnd: Boolean(sub?.cancel_at_period_end),
      currentPeriodEnd: sub?.current_period_end ? String(sub.current_period_end) : undefined,
    },
    quotas: {
      activeMembers,
      maxMembers: activePlan.maxMembers,
      storageBytes,
      storageMb: Math.round((storageBytes / (1024 * 1024)) * 10) / 10,
      maxStorageMb: activePlan.maxStorageMb,
    },
    usage: {
      monthKey,
      totalUnits,
      syncedUnits,
      pendingUnits: Math.max(0, totalUnits - syncedUnits),
      monthlyLimit,
      percentUsed,
      alertLevel,
      daily,
    },
    history: recRows.map((r) => ({
      id: String(r.id),
      stripeInvoiceId: r.stripe_invoice_id ? String(r.stripe_invoice_id) : undefined,
      status: String(r.status || 'processed'),
      amountCents: Number(r.amount_cents || 0),
      currency: String(r.currency || 'usd'),
      createdAt: String(r.created_at),
    })),
    recentEvents: usageRows.slice(0, 40).map((e) => ({
      id: String(e.id),
      endpoint: String(e.event_type || 'api_request'),
      method: 'RPC',
      statusCode: 200,
      units: Number(e.quantity || 1),
      syncedToStripe: Boolean(e.synced_to_stripe),
      createdAt: String(e.occurred_at || e.created_at),
    })),
  };
}

function normalizeWorkforceLabel(state: string): { plannedLabel: string; attendanceVerification: string } {
  switch (state) {
    case 'on_leave':
      return { plannedLabel: 'On approved leave', attendanceVerification: 'Approved leave record' };
    case 'wfh':
      return { plannedLabel: 'Planned WFH', attendanceVerification: 'Approved WFH / self check-in' };
    case 'in_office':
      return { plannedLabel: 'In office today', attendanceVerification: 'Self check-in recorded' };
    default:
      return { plannedLabel: 'No leave scheduled', attendanceVerification: 'Not checked in' };
  }
}

function deriveAuditCategory(action: string): string {
  const prefix = (action || '').split('.')[0].toLowerCase();
  if (prefix === 'role' || prefix === 'permission') return 'rbac';
  if (prefix === 'invitation' || prefix === 'member' || prefix === 'user') return 'users';
  if (prefix === 'leave' || prefix === 'wfh' || prefix === 'availability' || prefix === 'workforce') return 'workforce';
  if (prefix === 'project' || prefix === 'task') return 'projects';
  if (prefix === 'billing' || prefix === 'subscription') return 'billing';
  if (prefix === 'auth' || prefix === 'login') return 'auth';
  if (prefix === 'security') return 'security';
  return 'workspace';
}

export async function apiRequest<T = unknown>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const client = getSupabase();
  const method = (options.method || 'GET').toUpperCase();
  const [pathname, queryString] = path.split('?');
  const params = new URLSearchParams(queryString || '');
  const body = (options.body && !(options.body instanceof FormData) ? options.body : {}) as Record<string, unknown>;

  // ---- Platform Super Admin routes (no workspace context required) ----
  if (pathname === '/api/admin/dashboard' && method === 'GET') {
    const { data, error } = await client.rpc('get_super_admin_dashboard');
    if (error) throwPg(error, 'Super Admin access required.');
    const raw = (data || {}) as Record<string, unknown>;
    const summary = (raw.summary || {}) as Record<string, unknown>;
    const tenants = (Array.isArray(raw.tenants) ? raw.tenants : []) as Record<string, unknown>[];
    const auditLogs = (Array.isArray(raw.auditLogs) ? raw.auditLogs : []) as Record<string, unknown>[];
    return {
      summary: {
        ...summary,
        totalMonthlyApiUnits: Number(summary.monthlyUsageEvents || 0),
      },
      health: raw.system || {},
      tenants: tenants.map((t) => ({
        ...t,
        monthlyApiUnits: Number(t.monthlyUsage || 0),
        stripeConnected: false,
      })),
      auditLogs: auditLogs.map((a) => ({
        id: String(a.id),
        event: String(a.action || ''),
        actorEmail: String(a.actorEmail || ''),
        targetTenantSlug: '',
        outcome: String(a.outcome || 'success'),
        createdAt: String(a.createdAt || ''),
      })),
    } as T;
  }

  const adminTenantMatch = pathname.match(/^\/api\/admin\/tenants\/([^/]+)$/);
  if (adminTenantMatch && method === 'PATCH') {
    const targetId = adminTenantMatch[1];
    if (!UUID_RE.test(targetId)) throw new ApiError('Invalid workspace ID.', 400);
    const { error } = await client.rpc('super_admin_update_workspace', {
      p_workspace_id: targetId,
      p_status: typeof body.status === 'string' ? body.status : null,
      p_plan_key: typeof body.plan === 'string' ? body.plan : typeof body.planKey === 'string' ? body.planKey : null,
    });
    if (error) throwPg(error, 'Unable to update workspace.');
    return { ok: true } as T;
  }

  // ---- Auth password change & profile update ----
  if (pathname === '/api/auth/change-password' && method === 'POST') {
    const user = await requireAuthUser(client);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (newPassword.length < 8) {
      throw new ApiError('New password must be at least 8 characters.', 400);
    }
    if (currentPassword) {
      const { error: signErr } = await client.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (signErr) {
        throw new ApiError('Current password is incorrect.', 401);
      }
    }
    const { error } = await client.auth.updateUser({ password: newPassword });
    if (error) throw new ApiError(error.message, 400);
    return { ok: true } as T;
  }

  if (pathname === '/api/auth/record-login' && method === 'POST') {
    const wsId = typeof body.workspaceId === 'string' && UUID_RE.test(body.workspaceId) ? body.workspaceId : currentWorkspaceId;
    await client.rpc('record_login_event', { p_workspace_id: wsId || null }).then(() => {}, () => {});
    return { ok: true } as T;
  }

  if (pathname === '/api/auth/profile' && method === 'PATCH') {
    let wsId: string | null = currentWorkspaceId;
    if (!wsId) {
      try {
        wsId = (await resolveWorkspaceId(client, options.tenantSlug)).workspaceId;
      } catch {
        wsId = null;
      }
    }
    const { error } = await client.rpc('update_my_profile', {
      p_workspace_id: wsId,
      p_name: typeof body.name === 'string' ? body.name : null,
      p_phone: typeof body.phone === 'string' ? body.phone : null,
      p_timezone: typeof body.timezone === 'string' ? body.timezone : null,
      p_designation: typeof body.designation === 'string' ? body.designation : null,
      p_bio: typeof body.bio === 'string' ? body.bio : null,
      p_avatar_url: typeof body.avatarUrl === 'string' ? safeExternalUrl(body.avatarUrl) : null,
      p_avatar_path: typeof body.avatarPath === 'string' ? body.avatarPath.slice(0, 400) : null,
    });
    if (error) throwPg(error, 'Unable to update profile.');
    memberCache = null;
    const session = await loadWorkspaceSession(currentSlug || undefined);
    if (!session) throw new ApiError('Unable to refresh session after profile update.', 500);
    return session as T;
  }

  // ---- All remaining routes require an active workspace context ----
  const { workspaceId, slug } = await resolveWorkspaceId(client, options.tenantSlug);

  // ---- Overview ----
  if (pathname === '/api/tenants/overview' && method === 'GET') {
    const today = new Date().toISOString().slice(0, 10);
    const since24h = new Date(Date.now() - 86_400_000).toISOString();
    const [ovRes, teamsRes, msgRes, tasksRes, deniedRes] = await Promise.all([
      client.rpc('get_workspace_overview', { p_workspace_id: workspaceId }),
      client.from('teams').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId),
      client.from('messages').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).is('deleted_at', null),
      client.from('tasks').select('project_id, status, due_date').eq('workspace_id', workspaceId),
      client.from('audit_logs').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('outcome', 'denied').gte('created_at', since24h),
    ]);
    const raw = (assertData(ovRes.data, ovRes.error, 'Unable to load overview.') || {}) as Record<string, unknown>;
    const stats = (raw.stats || {}) as Record<string, unknown>;
    const recentProjects = (Array.isArray(raw.recentProjects) ? raw.recentProjects : []) as Record<string, unknown>[];
    const announcements = (Array.isArray(raw.announcements) ? raw.announcements : []) as Record<string, unknown>[];
    const myTasks = (Array.isArray(raw.myTasks) ? raw.myTasks : []) as Record<string, unknown>[];
    const recentActivity = (Array.isArray(raw.recentActivity) ? raw.recentActivity : []) as Record<string, unknown>[];

    let openTasks = 0;
    let completedTasks = 0;
    let totalOverdue = 0;
    const overdueByProject = new Map<string, number>();
    for (const t of tasksRes.data || []) {
      if (t.status === 'completed') {
        completedTasks += 1;
      } else {
        openTasks += 1;
        if (t.due_date && String(t.due_date) < today) {
          totalOverdue += 1;
          const pid = String(t.project_id);
          overdueByProject.set(pid, (overdueByProject.get(pid) || 0) + 1);
        }
      }
    }

    let usage: { totalUnits: number; monthlyLimit: number; percentUsed: number; alertLevel: string } | null = null;
    try {
      const billing = await computeBillingSummary(client, workspaceId);
      usage = {
        totalUnits: billing.usage.totalUnits,
        monthlyLimit: billing.usage.monthlyLimit,
        percentUsed: billing.usage.percentUsed,
        alertLevel: billing.usage.alertLevel,
      };
    } catch {
      usage = null;
    }

    const insights: { id: string; severity: 'info' | 'warning' | 'critical'; title: string; detail: string; link: string }[] = [];
    const pendingApprovals = Number(stats.pendingApprovals || 0);
    if (totalOverdue > 0) {
      insights.push({
        id: 'overdue-tasks',
        severity: totalOverdue >= 5 ? 'critical' : 'warning',
        title: `${totalOverdue} overdue task${totalOverdue === 1 ? '' : 's'}`,
        detail: 'Review task deadlines and rebalance assignments across active projects.',
        link: '/my-tasks',
      });
    }
    if (pendingApprovals > 0) {
      insights.push({
        id: 'pending-approvals',
        severity: 'info',
        title: `${pendingApprovals} pending workforce approval${pendingApprovals === 1 ? '' : 's'}`,
        detail: 'Open Workforce Management to review leave and work-from-home requests.',
        link: '/workforce',
      });
    }
    if (usage && usage.percentUsed >= 80) {
      insights.push({
        id: 'usage-threshold',
        severity: usage.percentUsed >= 100 ? 'critical' : 'warning',
        title: `Monthly usage at ${usage.percentUsed}%`,
        detail: `${usage.totalUnits.toLocaleString()} of ${usage.monthlyLimit.toLocaleString()} metered units consumed this month.`,
        link: '/billing',
      });
    }

    return {
      stats: {
        employees: Number(stats.members || 0),
        departments: Number(stats.departments || 0),
        onlineNow: 0,
        teams: teamsRes.count || 0,
        channels: Number(stats.channels || 0),
        messages: msgRes.count || 0,
        projects: Number(stats.projects || 0),
        completedProjects: Number(stats.completedProjects || 0),
        openTasks,
        completedTasks,
        overdueTasks: totalOverdue,
        pendingLeave: Number(stats.pendingLeave ?? stats.pendingApprovals ?? 0),
        storageBytes: Number(stats.storageBytes || 0),
        maxStorageMb: Number(stats.maxStorageMb || 2048),
        announcements: announcements.length,
        unreadNotifications: Number(stats.unreadNotifications || 0),
        securityDenied24h: deniedRes.error ? 0 : deniedRes.count || 0,
      },
      projects: recentProjects.map((p) => {
        const total = Number(p.totalTasks || 0);
        const completed = Number(p.completedTasks || 0);
        return {
          id: String(p.id),
          name: String(p.name),
          key: String(p.key),
          status: String(p.status || 'active'),
          progress: total > 0 ? Math.round((completed / total) * 100) : 0,
          taskCount: total,
          completedCount: completed,
          overdueCount: overdueByProject.get(String(p.id)) || 0,
          color: safeHexColor(p.color, '#6366F1'),
        };
      }),
      announcements: announcements.map((a) => ({
        id: String(a.id),
        title: String(a.title),
        content: String(a.body || ''),
        priority: String(a.priority || 'normal'),
        authorName: String(a.authorName || 'Workspace'),
        createdAt: String(a.createdAt),
      })),
      myTasks: myTasks.map((t) => ({
        id: String(t.id),
        key: String(t.key),
        title: String(t.title),
        status: fromDbTaskStatus(t.status ? String(t.status) : 'todo'),
        priority: String(t.priority || 'medium'),
        projectId: String(t.projectId),
        dueDate: t.dueDate ? String(t.dueDate) : undefined,
      })),
      recentActivity: recentActivity.map((a) => ({
        id: String(a.id),
        event: String(a.action || ''),
        actorEmail: String(a.actorEmail || ''),
        outcome: 'success',
        createdAt: String(a.createdAt),
      })),
      upcomingDeadlines: Array.isArray(raw.upcomingDeadlines) ? raw.upcomingDeadlines : [],
      availabilitySummary: raw.availabilitySummary || { inOffice: 0, wfh: 0, onLeave: 0, unknown: 0 },
      usage,
      insights,
    } as T;
  }

  // ---- Notifications ----
  if (pathname === '/api/tenants/notifications' && method === 'GET') {
    const me = await requireMyMembershipId(client, workspaceId);
    const { data, error } = await client
      .from('notifications')
      .select('id, type, title, body, link, is_read, created_at')
      .eq('workspace_id', workspaceId)
      .eq('recipient_membership_id', me.membershipId)
      .order('created_at', { ascending: false })
      .limit(50);
    const rows = assertData(data, error, 'Unable to load notifications.');
    const notifications = rows.map((n) => ({
      id: String(n.id),
      type: String(n.type || 'info'),
      title: String(n.title || ''),
      body: String(n.body || ''),
      link: String(n.link || ''),
      isRead: Boolean(n.is_read),
      createdAt: String(n.created_at),
    }));
    return { notifications, unreadCount: notifications.filter((n) => !n.isRead).length } as T;
  }

  if (pathname === '/api/tenants/notifications/read-all' && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const { error } = await client
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('recipient_membership_id', me.membershipId)
      .eq('is_read', false);
    if (error) throwPg(error, 'Unable to update notifications.');
    return { ok: true } as T;
  }

  const notifReadMatch = pathname.match(/^\/api\/tenants\/notifications\/([^/]+)\/read$/);
  if (notifReadMatch && method === 'POST') {
    const { error } = await client
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', notifReadMatch[1]);
    if (error) throwPg(error, 'Unable to mark notification read.');
    return { ok: true } as T;
  }

  if (pathname === '/api/tenants/notifications/preferences' && method === 'GET') {
    const me = await requireMyMembershipId(client, workspaceId);
    const { data, error } = await client
      .from('memberships')
      .select('notification_preferences')
      .eq('workspace_id', workspaceId)
      .eq('id', me.membershipId)
      .maybeSingle();
    if (error) throwPg(error, 'Unable to load notification preferences.');
    return {
      preferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        ...((data?.notification_preferences as Record<string, boolean>) || {}),
      },
    } as T;
  }

  if (pathname === '/api/tenants/notifications/preferences' && method === 'PATCH') {
    const prefs = (body.preferences && typeof body.preferences === 'object' ? body.preferences : body) as Record<string, unknown>;
    const { data, error } = await client.rpc('update_notification_preferences', {
      p_workspace_id: workspaceId,
      p_preferences: prefs,
    });
    const updated = assertData(data, error, 'Unable to update notification preferences.') as Record<string, boolean>;
    return { preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, ...(updated || {}) } } as T;
  }

  // ---- Global Search ----
  if (pathname === '/api/tenants/search' && method === 'GET') {
    const q = (params.get('q') || '').trim();
    if (!q) {
      return { channels: [], messages: [], projects: [], tasks: [], people: [], teams: [], departments: [], announcements: [], files: [] } as T;
    }
    const { data, error } = await client.rpc('search_workspace', { p_workspace_id: workspaceId, p_query: q });
    const raw = (assertData(data, error, 'Search failed.') || {}) as Record<string, unknown>;
    const employees = (Array.isArray(raw.employees) ? raw.employees : []) as Record<string, unknown>[];
    const messages = (Array.isArray(raw.messages) ? raw.messages : []) as Record<string, unknown>[];
    const files = (Array.isArray(raw.files) ? raw.files : []) as Record<string, unknown>[];
    const tasks = (Array.isArray(raw.tasks) ? raw.tasks : []) as Record<string, unknown>[];
    return {
      channels: Array.isArray(raw.channels) ? raw.channels : [],
      projects: Array.isArray(raw.projects) ? raw.projects : [],
      teams: Array.isArray(raw.teams) ? raw.teams : [],
      departments: Array.isArray(raw.departments) ? raw.departments : [],
      announcements: Array.isArray(raw.announcements) ? raw.announcements : [],
      people: employees.map((e) => ({ id: String(e.id), name: String(e.name), roleName: String(e.designation || 'Member') })),
      messages: messages.map((m) => ({ id: String(m.id), channelId: String(m.channelId), authorName: 'Message', content: String(m.body || '') })),
      files: files.map((f) => ({ id: String(f.id), name: String(f.originalName || ''), scopeType: String(f.scopeType || 'workspace') })),
      tasks: tasks.map((t) => ({ ...t, status: fromDbTaskStatus(t.status ? String(t.status) : 'todo') })),
    } as T;
  }

  // ---- Branding ----
  if (pathname === '/api/tenants/branding' && method === 'PATCH') {
    const patch: Record<string, unknown> = {};
    if (typeof body.companyName === 'string' && body.companyName.trim()) patch.company_name = body.companyName.trim().slice(0, 120);
    if (typeof body.tagline === 'string') patch.tagline = body.tagline.slice(0, 200);
    if (body.logoUrl !== undefined) patch.logo_url = safeExternalUrl(body.logoUrl);
    if (body.logoPath !== undefined) patch.logo_path = String(body.logoPath || '').slice(0, 400);
    if (body.iconUrl !== undefined) patch.icon_url = safeExternalUrl(body.iconUrl);
    if (body.iconPath !== undefined) patch.icon_path = String(body.iconPath || '').slice(0, 400);
    if (typeof body.primaryColor === 'string') patch.primary_color = safeHexColor(body.primaryColor, DEFAULT_BRANDING.primaryColor);
    if (typeof body.secondaryColor === 'string') patch.secondary_color = safeHexColor(body.secondaryColor, DEFAULT_BRANDING.secondaryColor);
    if (typeof body.accentColor === 'string') patch.accent_color = safeHexColor(body.accentColor, DEFAULT_BRANDING.accentColor);
    if (typeof body.sidebarColor === 'string') patch.sidebar_color = safeHexColor(body.sidebarColor, DEFAULT_BRANDING.sidebarColor);
    if (typeof body.loginHeadline === 'string') patch.login_headline = body.loginHeadline.slice(0, 160);
    if (typeof body.loginMessage === 'string') patch.login_message = body.loginMessage.slice(0, 400);
    if (typeof body.welcomeMessage === 'string') patch.welcome_message = body.welcomeMessage.slice(0, 400);
    if (body.defaultTheme === 'light' || body.defaultTheme === 'dark') patch.default_theme = body.defaultTheme;

    const { data, error } = await client
      .from('branding_settings')
      .update(patch)
      .eq('workspace_id', workspaceId)
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to update branding settings.');
    recordUsage(client, workspaceId, 'branding.update');
    logClientAudit(client, workspaceId, 'branding.updated', 'branding_settings', workspaceId, { fields: Object.keys(patch) });
    return { branding: await hydrateBrandingUrls(mapBrandingRow(row as Record<string, unknown>)) } as T;
  }

  if (pathname === '/api/tenants/branding/reset' && method === 'POST') {
    const { data: ws } = await client.from('workspaces').select('name').eq('id', workspaceId).single();
    const name = ws?.name || 'TenantOS';
    const { data, error } = await client
      .from('branding_settings')
      .update({
        company_name: name,
        tagline: DEFAULT_BRANDING.tagline,
        logo_url: '',
        logo_path: '',
        icon_url: '',
        icon_path: '',
        primary_color: DEFAULT_BRANDING.primaryColor,
        secondary_color: DEFAULT_BRANDING.secondaryColor,
        accent_color: DEFAULT_BRANDING.accentColor,
        sidebar_color: DEFAULT_BRANDING.sidebarColor,
        login_headline: `Sign in to ${name}`,
        login_message: DEFAULT_BRANDING.loginMessage,
        welcome_message: `Welcome back to ${name}.`,
        default_theme: 'dark',
      })
      .eq('workspace_id', workspaceId)
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to reset branding.');
    logClientAudit(client, workspaceId, 'branding.reset', 'branding_settings', workspaceId);
    return { branding: mapBrandingRow(row as Record<string, unknown>, name) } as T;
  }

  // ---- Company Settings ----
  if (pathname === '/api/tenants/settings' && method === 'GET') {
    const [wsRes, setRes, polRes] = await Promise.all([
      client.from('workspaces').select('id, name, industry, company_size, slug, plan_key').eq('id', workspaceId).single(),
      client.from('workspace_settings').select('*').eq('workspace_id', workspaceId).maybeSingle(),
      client.from('leave_policies').select('*').eq('workspace_id', workspaceId).maybeSingle(),
    ]);
    const ws = assertData(wsRes.data, wsRes.error, 'Unable to load workspace settings.');
    const st = setRes.data;
    const pol = polRes.data;
    const modules = { ...DEFAULT_MODULES_ENABLED, ...((st?.modules_enabled as Record<string, boolean>) || {}) };
    return {
      tenant: {
        name: ws.name,
        industry: ws.industry || '',
        size: ws.company_size || '',
        modulesEnabled: modules,
      },
      settings: {
        timezone: st?.timezone || 'UTC',
        workDays: Array.isArray(st?.work_days) ? st.work_days : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        allowViewerReactions: Boolean(st?.allow_viewer_reactions),
        leavePolicy: {
          annual: Number(pol?.annual_days ?? 18),
          sick: Number(pol?.sick_days ?? 10),
          casual: Number(pol?.casual_days ?? 8),
          emergency: Number(pol?.emergency_days ?? 4),
          other: 0,
        },
        modulesEnabled: modules,
      },
    } as T;
  }

  if (pathname === '/api/tenants/settings' && method === 'PATCH') {
    const wsPatch: Record<string, unknown> = {};
    if (typeof body.companyName === 'string' && body.companyName.trim().length >= 2) wsPatch.name = body.companyName.trim().slice(0, 120);
    if (typeof body.industry === 'string') wsPatch.industry = body.industry.trim().slice(0, 120);
    if (typeof body.size === 'string') wsPatch.company_size = body.size.trim().slice(0, 80);
    if (Object.keys(wsPatch).length > 0) {
      const { error } = await client.from('workspaces').update(wsPatch).eq('id', workspaceId);
      if (error) throwPg(error, 'Unable to update company details.');
    }

    const stPatch: Record<string, unknown> = {};
    if (typeof body.timezone === 'string' && body.timezone.trim()) stPatch.timezone = body.timezone.trim().slice(0, 80);
    if (Array.isArray(body.workDays)) stPatch.work_days = body.workDays.map((d) => String(d));
    if (typeof body.allowViewerReactions === 'boolean') stPatch.allow_viewer_reactions = body.allowViewerReactions;
    if (body.modulesEnabled && typeof body.modulesEnabled === 'object') stPatch.modules_enabled = body.modulesEnabled;
    if (Object.keys(stPatch).length > 0) {
      const { error } = await client.from('workspace_settings').update(stPatch).eq('workspace_id', workspaceId);
      if (error) throwPg(error, 'Unable to update workspace settings.');
    }

    if (body.leavePolicy && typeof body.leavePolicy === 'object') {
      const lp = body.leavePolicy as Record<string, unknown>;
      const { error } = await client
        .from('leave_policies')
        .update({
          annual_days: Math.max(0, Math.min(365, Number(lp.annual ?? 18))),
          sick_days: Math.max(0, Math.min(365, Number(lp.sick ?? 10))),
          casual_days: Math.max(0, Math.min(365, Number(lp.casual ?? 8))),
          emergency_days: Math.max(0, Math.min(365, Number(lp.emergency ?? 4))),
        })
        .eq('workspace_id', workspaceId);
      if (error) throwPg(error, 'Unable to update leave policy.');
    }
    recordUsage(client, workspaceId, 'settings.update');
    logClientAudit(client, workspaceId, 'settings.updated', 'workspace_settings', workspaceId);
    return { ok: true } as T;
  }

  // ---- Calendar ----
  if (pathname === '/api/calendar' && method === 'GET') {
    const base = `/t/${slug}`;
    const [tasksRes, msRes, leaveRes, wfhRes, members] = await Promise.all([
      client.from('tasks').select('id, project_id, task_key, title, due_date, status').eq('workspace_id', workspaceId).not('due_date', 'is', null).limit(300),
      client.from('project_milestones').select('id, project_id, title, due_date, status').eq('workspace_id', workspaceId).not('due_date', 'is', null).limit(200),
      client.from('leave_requests').select('id, membership_id, leave_type, start_date, end_date').eq('workspace_id', workspaceId).eq('status', 'approved').limit(200),
      client.from('wfh_requests').select('id, membership_id, start_date, end_date').eq('workspace_id', workspaceId).eq('status', 'approved').limit(200),
      getMemberMap(client, workspaceId),
    ]);
    const events: { id: string; kind: string; title: string; date: string; meta: string; link: string }[] = [];
    for (const t of tasksRes.data || []) {
      events.push({
        id: `task-${t.id}`,
        kind: 'task',
        title: `${t.task_key} ${t.title}`,
        date: String(t.due_date),
        meta: fromDbTaskStatus(t.status),
        link: `${base}/projects/${t.project_id}`,
      });
    }
    for (const ms of msRes.data || []) {
      events.push({
        id: `ms-${ms.id}`,
        kind: 'milestone',
        title: `Milestone: ${ms.title}`,
        date: String(ms.due_date),
        meta: String(ms.status || 'open'),
        link: `${base}/projects/${ms.project_id}`,
      });
    }
    for (const lr of leaveRes.data || []) {
      const name = members.byMembership.get(String(lr.membership_id))?.name || 'Member';
      events.push({
        id: `leave-${lr.id}`,
        kind: 'leave',
        title: `${name} · Leave`,
        date: String(lr.start_date),
        meta: String(lr.leave_type || 'leave'),
        link: `${base}/workforce`,
      });
    }
    for (const wr of wfhRes.data || []) {
      const name = members.byMembership.get(String(wr.membership_id))?.name || 'Member';
      events.push({
        id: `wfh-${wr.id}`,
        kind: 'wfh',
        title: `${name} · WFH`,
        date: String(wr.start_date),
        meta: 'WFH',
        link: `${base}/workforce`,
      });
    }
    return { events } as T;
  }

  // ---- Announcements ----
  if (pathname === '/api/announcements' && method === 'GET') {
    const [res, members, teamsRes, deptsRes] = await Promise.all([
      client
        .from('announcements')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('is_pinned', { ascending: false })
        .order('published_at', { ascending: false }),
      getMemberMap(client, workspaceId),
      client.from('teams').select('id, name').eq('workspace_id', workspaceId),
      client.from('departments').select('id, name').eq('workspace_id', workspaceId),
    ]);
    const rows = assertData(res.data, res.error, 'Unable to load announcements.');
    const teamNames = new Map((teamsRes.data || []).map((t) => [String(t.id), String(t.name)]));
    const deptNames = new Map((deptsRes.data || []).map((d) => [String(d.id), String(d.name)]));
    const attIds = rows.map((a) => (a.attachment_id ? String(a.attachment_id) : '')).filter(Boolean);
    const attNames = new Map<string, string>();
    if (attIds.length > 0) {
      const { data: atts } = await client.from('attachments').select('id, original_name').eq('workspace_id', workspaceId).in('id', attIds);
      for (const att of atts || []) attNames.set(String(att.id), String(att.original_name));
    }
    const nowMs = Date.now();
    return {
      announcements: rows.map((a) => {
        const pubAt = String(a.published_at || a.created_at);
        const pubMs = new Date(pubAt).getTime();
        const teamId = a.target_team_id ? String(a.target_team_id) : null;
        const deptId = a.target_department_id ? String(a.target_department_id) : null;
        const attId = a.attachment_id ? String(a.attachment_id) : null;
        return {
          id: String(a.id),
          title: String(a.title),
          content: String(a.body || ''),
          priority: String(a.priority || 'normal'),
          isPinned: Boolean(a.is_pinned),
          audience: String(a.audience || 'all'),
          targetTeamId: teamId,
          targetTeamName: teamId ? teamNames.get(teamId) || '' : '',
          targetDepartmentId: deptId,
          targetDepartmentName: deptId ? deptNames.get(deptId) || '' : '',
          publishedAt: pubAt,
          isScheduled: !Number.isNaN(pubMs) && pubMs > nowMs,
          attachmentId: attId,
          attachmentName: attId ? attNames.get(attId) || 'Attachment' : '',
          authorName: members.byMembership.get(String(a.author_membership_id))?.name || 'Workspace',
          acknowledgedBy: Array.isArray(a.acknowledged_by) ? a.acknowledged_by.map(String) : [],
          createdAt: String(a.created_at),
        };
      }),
    } as T;
  }

  if (pathname === '/api/announcements' && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const audience = ['all', 'team', 'department'].includes(String(body.audience)) ? String(body.audience) : 'all';
    const targetTeamId = audience === 'team' && typeof body.targetTeamId === 'string' && UUID_RE.test(body.targetTeamId) ? body.targetTeamId : null;
    const targetDepartmentId =
      audience === 'department' && typeof body.targetDepartmentId === 'string' && UUID_RE.test(body.targetDepartmentId) ? body.targetDepartmentId : null;
    const attachmentId = typeof body.attachmentId === 'string' && UUID_RE.test(body.attachmentId) ? body.attachmentId : null;
    const publishedAt = typeof body.publishedAt === 'string' && body.publishedAt ? new Date(body.publishedAt).toISOString() : new Date().toISOString();
    const { data, error } = await client
      .from('announcements')
      .insert({
        workspace_id: workspaceId,
        author_membership_id: me.membershipId,
        title: String(body.title || '').trim(),
        body: String(body.content || body.body || '').trim(),
        priority: ['normal', 'important', 'urgent'].includes(String(body.priority)) ? String(body.priority) : 'normal',
        is_pinned: Boolean(body.isPinned),
        audience,
        target_team_id: targetTeamId,
        target_department_id: targetDepartmentId,
        attachment_id: attachmentId,
        published_at: publishedAt,
      })
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to publish announcement.');
    void client.rpc('notify_announcement_audience', { p_workspace_id: workspaceId, p_announcement_id: row.id }).then(() => {}, () => {});
    recordUsage(client, workspaceId, 'announcement.publish');
    logClientAudit(client, workspaceId, 'announcement.published', 'announcement', String(row.id), { audience });
    return { announcement: row } as T;
  }

  const ackMatch = pathname.match(/^\/api\/announcements\/([^/]+)\/acknowledge$/);
  if (ackMatch && method === 'POST') {
    const { error } = await client.rpc('acknowledge_announcement', {
      p_workspace_id: workspaceId,
      p_announcement_id: ackMatch[1],
    });
    if (error) throwPg(error, 'Unable to acknowledge announcement.');
    return { ok: true } as T;
  }

  const annIdMatch = pathname.match(/^\/api\/announcements\/([^/]+)$/);
  if (annIdMatch && method === 'PATCH') {
    const patch: Record<string, unknown> = {};
    if (typeof body.title === 'string' && body.title.trim()) patch.title = body.title.trim();
    if (typeof body.content === 'string') patch.body = body.content.trim();
    if (['normal', 'important', 'urgent'].includes(String(body.priority))) patch.priority = String(body.priority);
    if (typeof body.isPinned === 'boolean') patch.is_pinned = body.isPinned;
    if (['all', 'team', 'department'].includes(String(body.audience))) {
      patch.audience = String(body.audience);
      patch.target_team_id = body.audience === 'team' && typeof body.targetTeamId === 'string' && UUID_RE.test(body.targetTeamId) ? body.targetTeamId : null;
      patch.target_department_id =
        body.audience === 'department' && typeof body.targetDepartmentId === 'string' && UUID_RE.test(body.targetDepartmentId) ? body.targetDepartmentId : null;
    }
    if (body.publishedAt !== undefined && typeof body.publishedAt === 'string' && body.publishedAt) {
      patch.published_at = new Date(body.publishedAt).toISOString();
    }
    const { error } = await client.from('announcements').update(patch).eq('workspace_id', workspaceId).eq('id', annIdMatch[1]);
    if (error) throwPg(error, 'Unable to update announcement.');
    logClientAudit(client, workspaceId, 'announcement.updated', 'announcement', annIdMatch[1]);
    return { ok: true } as T;
  }
  if (annIdMatch && method === 'DELETE') {
    const { error } = await client.from('announcements').delete().eq('workspace_id', workspaceId).eq('id', annIdMatch[1]);
    if (error) throwPg(error, 'Unable to delete announcement.');
    logClientAudit(client, workspaceId, 'announcement.deleted', 'announcement', annIdMatch[1]);
    return { ok: true } as T;
  }

  // ---- Files ----
  if (pathname === '/api/files' && method === 'GET') {
    const page = Math.max(1, Number(params.get('page') || 1));
    const pageSize = Math.max(1, Math.min(100, Number(params.get('pageSize') || 25)));
    const q = (params.get('q') || '').trim();
    const scope = (params.get('scope') || '').trim();
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    let query = client
      .from('attachments')
      .select('*', { count: 'exact' })
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (q) query = query.ilike('original_name', `%${q}%`);
    if (scope && scope !== 'all') query = query.eq('scope_type', scope);
    const [res, members] = await Promise.all([query, getMemberMap(client, workspaceId)]);
    const rows = assertData(res.data, res.error, 'Unable to load files.');
    const total = res.count ?? rows.length;
    return {
      files: rows.map((f) => {
        const up = members.byMembership.get(String(f.uploaded_by_membership_id));
        return {
          id: String(f.id),
          originalName: String(f.original_name),
          mimeType: String(f.mime_type),
          size: Number(f.size_bytes || 0),
          scopeType: String(f.scope_type || 'workspace'),
          uploadedBy: up?.profileId || '',
          uploadedByName: up?.name || 'Member',
          createdAt: String(f.created_at),
        };
      }),
      total,
      page,
      pageSize,
      hasMore: from + rows.length < total,
    } as T;
  }

  if (pathname === '/api/files/upload' && method === 'POST') {
    if (!(options.body instanceof FormData)) {
      throw new ApiError('File upload requires FormData.', 400);
    }
    const file = options.body.get('file');
    if (!(file instanceof File)) throw new ApiError('Missing file field.', 400);
    const scopeType = String(options.body.get('scopeType') || 'workspace');
    const scopeId = String(options.body.get('scopeId') || '');
    const projectId = String(options.body.get('projectId') || (scopeType === 'project' ? scopeId : ''));
    const taskId = String(options.body.get('taskId') || (scopeType === 'task' ? scopeId : ''));
    const channelId = String(options.body.get('channelId') || (scopeType === 'channel' ? scopeId : ''));
    const conversationId = String(options.body.get('conversationId') || (scopeType === 'conversation' ? scopeId : ''));

    let bucket: StorageBucket = 'project-files';
    if (scopeType === 'leave' || scopeType === 'wfh' || scopeType === 'employee') bucket = 'employee-attachments';
    else if (scopeType === 'channel' || scopeType === 'conversation') bucket = 'message-attachments';
    else if (scopeType === 'branding') bucket = 'tenant-branding';

    const uploaded = await uploadTenantFile(file, bucket, {
      workspaceId,
      scopeType,
      projectId: projectId || undefined,
      taskId: taskId || undefined,
      channelId: channelId || undefined,
      conversationId: conversationId || undefined,
      isSensitive: scopeType === 'leave',
    });
    const att = (uploaded.attachment || {}) as Record<string, unknown>;
    return {
      file: {
        id: String(att.id || ''),
        originalName: String(att.original_name || file.name),
        mimeType: String(att.mime_type || file.type),
        size: Number(att.size_bytes || file.size),
        scopeType: String(att.scope_type || scopeType),
        storagePath: uploaded.storagePath,
      },
    } as T;
  }

  const fileDlMatch = pathname.match(/^\/api\/files\/([^/]+)\/download$/);
  if (fileDlMatch && method === 'GET') {
    const { response } = await fetchAttachmentResponse(client, workspaceId, fileDlMatch[1]);
    return response as T;
  }

  const fileIdMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
  if (fileIdMatch && method === 'DELETE') {
    const { data: row, error: selErr } = await client
      .from('attachments')
      .select('id, bucket_id, storage_path')
      .eq('workspace_id', workspaceId)
      .eq('id', fileIdMatch[1])
      .maybeSingle();
    if (selErr) throwPg(selErr);
    if (!row) throw new ApiError('File not found.', 404);
    const { error: delErr } = await client.from('attachments').delete().eq('workspace_id', workspaceId).eq('id', row.id);
    if (delErr) throwPg(delErr, 'Unable to delete file.');
    await client.storage.from(row.bucket_id).remove([row.storage_path]).catch(() => {});
    return { ok: true } as T;
  }

  // ---- Chat: Channels ----
  if (pathname === '/api/chat/channels' && method === 'GET') {
    const archived = params.get('archived') === 'true';
    const q = (params.get('q') || '').trim();
    let chQuery = client
      .from('channels')
      .select('*')
      .eq('workspace_id', workspaceId)
      .is('project_id', null)
      .eq('is_archived', archived)
      .order('is_default', { ascending: false })
      .order('name', { ascending: true });
    if (q) chQuery = chQuery.ilike('name', `%${q}%`);
    const [me, chRes, cmRes, members] = await Promise.all([
      requireMyMembershipId(client, workspaceId),
      chQuery,
      client.from('channel_members').select('channel_id, membership_id, last_read_at, muted').eq('workspace_id', workspaceId),
      getMemberMap(client, workspaceId),
    ]);
    const channels = assertData(chRes.data, chRes.error, 'Unable to load channels.');
    const cmRows = cmRes.data || [];

    const memberIdsByCh = new Map<string, string[]>();
    const myMemberChs = new Set<string>();
    const myMutedChs = new Set<string>();
    const myLastReadByCh = new Map<string, string>();
    for (const cm of cmRows) {
      const cid = String(cm.channel_id);
      const pid = members.byMembership.get(String(cm.membership_id))?.profileId;
      if (pid) {
        const list = memberIdsByCh.get(cid) || [];
        list.push(pid);
        memberIdsByCh.set(cid, list);
      }
      if (String(cm.membership_id) === me.membershipId) {
        myMemberChs.add(cid);
        if (cm.muted) myMutedChs.add(cid);
        if (cm.last_read_at) myLastReadByCh.set(cid, String(cm.last_read_at));
      }
    }

    const chIds = channels.map((c) => String(c.id));
    const unreadByCh = new Map<string, number>();
    if (chIds.length > 0) {
      const { data: recentMsgs } = await client
        .from('messages')
        .select('channel_id, author_membership_id, created_at')
        .eq('workspace_id', workspaceId)
        .in('channel_id', chIds)
        .is('parent_message_id', null)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(300);
      for (const m of recentMsgs || []) {
        if (String(m.author_membership_id) === me.membershipId) continue;
        const cid = String(m.channel_id);
        const lastRead = myLastReadByCh.get(cid);
        if (!lastRead || String(m.created_at) > lastRead) {
          unreadByCh.set(cid, (unreadByCh.get(cid) || 0) + 1);
        }
      }
    }

    return {
      channels: channels.map((c) => {
        const cid = String(c.id);
        const mIds = memberIdsByCh.get(cid) || [];
        const activeCount = Array.from(members.byMembership.values()).filter((m) => m.status === 'active').length;
        const isMuted = myMutedChs.has(cid);
        const isMember = myMemberChs.has(cid);
        return {
          id: cid,
          name: String(c.name),
          slug: String(c.slug),
          description: String(c.description || ''),
          type: c.channel_type === 'private' || c.is_private ? 'private' : String(c.channel_type || 'public'),
          isArchived: Boolean(c.is_archived),
          isDefault: Boolean(c.is_default),
          isMember,
          isMuted,
          memberIds: mIds,
          memberCount: c.is_private ? mIds.length : Math.max(mIds.length, activeCount),
          unreadCount: isMuted ? 0 : unreadByCh.get(cid) || 0,
        };
      }),
    } as T;
  }

  if (pathname === '/api/chat/channels' && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const name = String(body.name || '').trim();
    const rawType = String(body.type || 'public');
    const channelType = ['public', 'private', 'department', 'team', 'announcement'].includes(rawType) ? rawType : 'public';
    const isPrivate = channelType === 'private';
    const { data, error } = await client
      .from('channels')
      .insert({
        workspace_id: workspaceId,
        name,
        slug: slugifyChannel(name),
        description: String(body.description || '').trim().slice(0, 500),
        channel_type: channelType,
        is_private: isPrivate,
        created_by_membership_id: me.membershipId,
      })
      .select('*')
      .single();
    const ch = assertData(data, error, 'Unable to create channel.');

    const members = await getMemberMap(client, workspaceId);
    const requestedProfileIds = new Set<string>([
      me.profileId,
      ...(Array.isArray(body.memberIds) ? body.memberIds.map(String) : []),
    ]);
    const rowsToInsert = Array.from(requestedProfileIds)
      .map((pid) => members.byProfile.get(pid)?.membershipId)
      .filter((mid): mid is string => Boolean(mid))
      .map((membership_id) => ({ workspace_id: workspaceId, channel_id: ch.id, membership_id }));
    if (rowsToInsert.length > 0) {
      await client.from('channel_members').upsert(rowsToInsert, { onConflict: 'workspace_id,channel_id,membership_id' });
    }
    recordUsage(client, workspaceId, 'channel.create');
    return {
      channel: {
        id: String(ch.id),
        name: String(ch.name),
        slug: String(ch.slug),
        description: String(ch.description || ''),
        type: channelType,
        isArchived: false,
        isDefault: false,
        memberIds: Array.from(requestedProfileIds),
        memberCount: rowsToInsert.length,
        unreadCount: 0,
      },
    } as T;
  }

  const chMsgMatch = pathname.match(/^\/api\/chat\/channels\/([^/]+)\/messages$/);
  if (chMsgMatch && method === 'GET') {
    const result = await loadMessagesFormatted(client, workspaceId, chMsgMatch[1], {
      query: params.get('q') || undefined,
      before: params.get('before') || undefined,
      limit: params.get('limit') ? Number(params.get('limit')) : undefined,
    });
    return result as T;
  }
  if (chMsgMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const attachmentIds = (Array.isArray(body.attachmentIds) ? body.attachmentIds : [])
      .map(String)
      .filter((id) => UUID_RE.test(id));
    const rawContent = String(body.content || body.body || '').trim();
    if (!rawContent && attachmentIds.length === 0) throw new ApiError('Message cannot be empty.', 400);
    const content = rawContent || 'Shared an attachment';
    const rawMentions = Array.isArray(body.mentionedProfileIds)
      ? body.mentionedProfileIds
      : Array.isArray(body.mentions)
        ? body.mentions
        : [];
    const mentionedProfileIds = Array.from(new Set(rawMentions.map(String).filter((id) => UUID_RE.test(id))));
    const notifyChannel = Boolean(body.notifyChannel) || /(^|\s)@channel\b/i.test(content);
    const parentId = typeof body.parentMessageId === 'string' && UUID_RE.test(body.parentMessageId) ? body.parentMessageId : null;
    const { data, error } = await client
      .from('messages')
      .insert({
        workspace_id: workspaceId,
        channel_id: chMsgMatch[1],
        author_membership_id: me.membershipId,
        parent_message_id: parentId,
        body: content,
        mentioned_profile_ids: mentionedProfileIds,
      })
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to send message.');

    let attachments: HydratedAttachment[] = [];
    if (attachmentIds.length > 0) {
      await client
        .rpc('link_message_attachments', {
          p_workspace_id: workspaceId,
          p_attachment_ids: attachmentIds,
          p_message_id: row.id,
          p_direct_message_id: null,
        })
        .then(() => {}, () => {});
      const { data: attRows } = await client
        .from('attachments')
        .select('id, bucket_id, storage_path, original_name, mime_type, size_bytes')
        .eq('workspace_id', workspaceId)
        .in('id', attachmentIds);
      attachments = await hydrateAttachmentList(client, (attRows || []) as Record<string, unknown>[]);
    }

    void client
      .rpc('notify_channel_message', {
        p_workspace_id: workspaceId,
        p_channel_id: chMsgMatch[1],
        p_message_id: row.id,
        p_mentioned_profile_ids: mentionedProfileIds,
        p_notify_channel: notifyChannel,
      })
      .then(() => {}, () => {});

    const members = await getMemberMap(client, workspaceId);
    const author = members.byMembership.get(me.membershipId);
    recordUsage(client, workspaceId, 'message.send');
    return {
      message: {
        id: String(row.id),
        channelId: String(row.channel_id),
        parentMessageId: row.parent_message_id ? String(row.parent_message_id) : null,
        authorId: me.profileId,
        authorName: author?.name || 'Member',
        authorAvatar: author?.avatarUrl || '',
        content: String(row.body),
        reactions: [],
        attachments,
        isPinned: false,
        isEdited: false,
        isDeleted: false,
        replyCount: 0,
        convertedTaskId: null,
        readByCount: 0,
        createdAt: String(row.created_at),
      },
    } as T;
  }

  const chReadMatch = pathname.match(/^\/api\/chat\/channels\/([^/]+)\/read$/);
  if (chReadMatch && method === 'POST') {
    await client.rpc('mark_channel_read', { p_workspace_id: workspaceId, p_channel_id: chReadMatch[1] });
    return { ok: true } as T;
  }

  const chJoinMatch = pathname.match(/^\/api\/chat\/channels\/([^/]+)\/join$/);
  if (chJoinMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const { error } = await client
      .from('channel_members')
      .upsert({ workspace_id: workspaceId, channel_id: chJoinMatch[1], membership_id: me.membershipId }, { onConflict: 'workspace_id,channel_id,membership_id' });
    if (error) throwPg(error, 'Unable to join channel.');
    return { ok: true } as T;
  }

  const chLeaveMatch = pathname.match(/^\/api\/chat\/channels\/([^/]+)\/leave$/);
  if (chLeaveMatch && method === 'POST') {
    const { error } = await client.rpc('leave_channel', { p_workspace_id: workspaceId, p_channel_id: chLeaveMatch[1] });
    if (error) throwPg(error, 'Unable to leave channel.');
    return { ok: true } as T;
  }

  const chMuteMatch = pathname.match(/^\/api\/chat\/channels\/([^/]+)\/mute$/);
  if (chMuteMatch && method === 'POST') {
    const { error } = await client.rpc('toggle_channel_mute', {
      p_workspace_id: workspaceId,
      p_channel_id: chMuteMatch[1],
      p_muted: Boolean(body.muted),
    });
    if (error) throwPg(error, 'Unable to update channel mute setting.');
    return { ok: true, isMuted: Boolean(body.muted) } as T;
  }

  const chIdMatch = pathname.match(/^\/api\/chat\/channels\/([^/]+)$/);
  if (chIdMatch && method === 'PATCH') {
    const patch: Record<string, unknown> = {};
    if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
    if (typeof body.description === 'string') patch.description = body.description.trim();
    if (typeof body.isArchived === 'boolean') patch.is_archived = body.isArchived;
    if (Object.keys(patch).length > 0) {
      const { error } = await client.from('channels').update(patch).eq('workspace_id', workspaceId).eq('id', chIdMatch[1]);
      if (error) throwPg(error, 'Unable to update channel.');
      logClientAudit(client, workspaceId, 'channel.updated', 'channel', chIdMatch[1], { fields: Object.keys(patch) });
    }
    if (Array.isArray(body.memberIds)) {
      const [me, members, existingRes] = await Promise.all([
        requireMyMembershipId(client, workspaceId),
        getMemberMap(client, workspaceId),
        client.from('channel_members').select('membership_id').eq('workspace_id', workspaceId).eq('channel_id', chIdMatch[1]),
      ]);
      const desired = new Set<string>(
        body.memberIds
          .map((pid) => members.byProfile.get(String(pid))?.membershipId)
          .filter((mid): mid is string => Boolean(mid))
      );
      if (body.removeSelf !== true) desired.add(me.membershipId);
      const existing = new Set<string>((existingRes.data || []).map((r) => String(r.membership_id)));
      const toRemove = Array.from(existing).filter((mid) => !desired.has(mid));
      if (toRemove.length > 0) {
        const { error: delErr } = await client
          .from('channel_members')
          .delete()
          .eq('workspace_id', workspaceId)
          .eq('channel_id', chIdMatch[1])
          .in('membership_id', toRemove);
        if (delErr) throwPg(delErr, 'Unable to remove channel members.');
      }
      const toUpsert = Array.from(desired).map((membership_id) => ({ workspace_id: workspaceId, channel_id: chIdMatch[1], membership_id }));
      if (toUpsert.length > 0) {
        const { error: upErr } = await client.from('channel_members').upsert(toUpsert, { onConflict: 'workspace_id,channel_id,membership_id' });
        if (upErr) throwPg(upErr, 'Unable to update channel members.');
      }
    }
    return { ok: true } as T;
  }
  if (chIdMatch && method === 'DELETE') {
    const { error } = await client.from('channels').delete().eq('workspace_id', workspaceId).eq('id', chIdMatch[1]);
    if (error) throwPg(error, 'Unable to delete channel.');
    logClientAudit(client, workspaceId, 'channel.deleted', 'channel', chIdMatch[1]);
    return { ok: true } as T;
  }

  // ---- Chat: Messages & Threads ----
  const msgThreadMatch = pathname.match(/^\/api\/chat\/messages\/([^/]+)\/thread$/);
  if (msgThreadMatch && method === 'GET') {
    const { data: parent, error } = await client
      .from('messages')
      .select('channel_id')
      .eq('workspace_id', workspaceId)
      .eq('id', msgThreadMatch[1])
      .maybeSingle();
    if (error) throwPg(error);
    if (!parent) return { replies: [] } as T;
    const { messages: replies } = await loadMessagesFormatted(client, workspaceId, String(parent.channel_id), {
      parentMessageId: msgThreadMatch[1],
      limit: 100,
    });
    return { replies } as T;
  }

  const msgReactMatch = pathname.match(/^\/api\/chat\/messages\/([^/]+)\/react$/);
  if (msgReactMatch && method === 'POST') {
    const { data, error } = await client.rpc('toggle_message_reaction', {
      p_workspace_id: workspaceId,
      p_message_id: msgReactMatch[1],
      p_emoji: String(body.emoji || '').trim(),
    });
    const reactions = assertData(data, error, 'Unable to toggle reaction.');
    return { reactions: Array.isArray(reactions) ? reactions : [] } as T;
  }

  const msgPinMatch = pathname.match(/^\/api\/chat\/messages\/([^/]+)\/pin$/);
  if (msgPinMatch && method === 'POST') {
    const { data: cur, error: selErr } = await client
      .from('messages')
      .select('is_pinned')
      .eq('workspace_id', workspaceId)
      .eq('id', msgPinMatch[1])
      .single();
    if (selErr) throwPg(selErr);
    const nextPinned = !cur.is_pinned;
    const { error } = await client
      .from('messages')
      .update({ is_pinned: nextPinned })
      .eq('workspace_id', workspaceId)
      .eq('id', msgPinMatch[1]);
    if (error) throwPg(error, 'Unable to pin message.');
    return { isPinned: nextPinned } as T;
  }

  const msgConvertMatch = pathname.match(/^\/api\/chat\/messages\/([^/]+)\/convert-to-task$/);
  if (msgConvertMatch && method === 'POST') {
    const { data, error } = await client.rpc('convert_message_to_task', {
      p_workspace_id: workspaceId,
      p_message_id: msgConvertMatch[1],
      p_project_id: String(body.projectId || ''),
      p_title: String(body.title || ''),
    });
    const res = (assertData(data, error, 'Unable to convert message to task.') || {}) as Record<string, unknown>;
    return { task: { id: String(res.taskId || ''), key: String(res.taskKey || '') } } as T;
  }

  const msgIdMatch = pathname.match(/^\/api\/chat\/messages\/([^/]+)$/);
  if (msgIdMatch && method === 'PATCH') {
    const content = String(body.content || '').trim();
    const { data, error } = await client
      .from('messages')
      .update({ body: content, is_edited: true, edited_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', msgIdMatch[1])
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to edit message.');
    return { message: { id: String(row.id), content: String(row.body), isEdited: true } } as T;
  }
  if (msgIdMatch && method === 'DELETE') {
    const { error } = await client
      .from('messages')
      .update({ deleted_at: new Date().toISOString(), body: '[deleted]' })
      .eq('workspace_id', workspaceId)
      .eq('id', msgIdMatch[1]);
    if (error) throwPg(error, 'Unable to delete message.');
    return { ok: true } as T;
  }

  if (pathname === '/api/chat/threads' && method === 'GET') {
    const [repRes, members] = await Promise.all([
      client
        .from('messages')
        .select('parent_message_id')
        .eq('workspace_id', workspaceId)
        .not('parent_message_id', 'is', null)
        .is('deleted_at', null)
        .limit(400),
      getMemberMap(client, workspaceId),
    ]);
    const counts = new Map<string, number>();
    for (const r of repRes.data || []) {
      const pid = String(r.parent_message_id);
      counts.set(pid, (counts.get(pid) || 0) + 1);
    }
    const parentIds = Array.from(counts.keys()).slice(0, 50);
    if (parentIds.length === 0) return { threads: [] } as T;
    const [pRes, chRes] = await Promise.all([
      client.from('messages').select('*').eq('workspace_id', workspaceId).in('id', parentIds).order('updated_at', { ascending: false }),
      client.from('channels').select('id, name').eq('workspace_id', workspaceId),
    ]);
    const chNames = new Map((chRes.data || []).map((c) => [String(c.id), String(c.name)]));
    return {
      threads: (pRes.data || []).map((m) => {
        const author = members.byMembership.get(String(m.author_membership_id));
        return {
          id: String(m.id),
          channelId: String(m.channel_id),
          channelName: chNames.get(String(m.channel_id)) || 'channel',
          authorId: author?.profileId || '',
          authorName: author?.name || 'Member',
          authorAvatar: author?.avatarUrl || '',
          content: m.deleted_at ? 'This message was deleted.' : String(m.body || ''),
          reactions: [],
          replyCount: counts.get(String(m.id)) || 0,
          createdAt: String(m.created_at),
        };
      }),
    } as T;
  }

  // ---- Chat: Direct Messages ----
  if (pathname === '/api/chat/dms' && method === 'GET') {
    const [me, convRes, cmRes, members] = await Promise.all([
      requireMyMembershipId(client, workspaceId),
      client
        .from('conversations')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false }),
      client.from('conversation_members').select('conversation_id, membership_id, last_read_at').eq('workspace_id', workspaceId),
      getMemberMap(client, workspaceId),
    ]);
    const convs = assertData(convRes.data, convRes.error, 'Unable to load direct messages.');
    const partsByConv = new Map<string, { id: string; name: string; avatarUrl?: string }[]>();
    const myLastRead = new Map<string, string>();
    for (const cm of cmRes.data || []) {
      const cid = String(cm.conversation_id);
      const entry = members.byMembership.get(String(cm.membership_id));
      if (entry) {
        const list = partsByConv.get(cid) || [];
        list.push({ id: entry.profileId, name: entry.name, avatarUrl: entry.avatarUrl });
        partsByConv.set(cid, list);
      }
      if (String(cm.membership_id) === me.membershipId && cm.last_read_at) {
        myLastRead.set(cid, String(cm.last_read_at));
      }
    }
    const convIds = convs.map((c) => String(c.id));
    const previewByConv = new Map<string, string>();
    const unreadByConv = new Map<string, number>();
    if (convIds.length > 0) {
      const { data: dms } = await client
        .from('direct_messages')
        .select('conversation_id, sender_membership_id, body, created_at')
        .eq('workspace_id', workspaceId)
        .in('conversation_id', convIds)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(200);
      for (const dm of dms || []) {
        const cid = String(dm.conversation_id);
        if (!previewByConv.has(cid)) previewByConv.set(cid, String(dm.body || '').slice(0, 120));
        if (String(dm.sender_membership_id) !== me.membershipId) {
          const lr = myLastRead.get(cid);
          if (!lr || String(dm.created_at) > lr) unreadByConv.set(cid, (unreadByConv.get(cid) || 0) + 1);
        }
      }
    }
    return {
      conversations: convs.map((c) => ({
        id: String(c.id),
        type: c.is_group ? 'group' : 'direct',
        name: c.title ? String(c.title) : undefined,
        lastMessagePreview: previewByConv.get(String(c.id)) || '',
        unreadCount: unreadByConv.get(String(c.id)) || 0,
        participants: partsByConv.get(String(c.id)) || [],
      })),
    } as T;
  }

  if (pathname === '/api/chat/dms' && method === 'POST') {
    const participantIds = Array.isArray(body.participantIds) ? body.participantIds.map(String) : [];
    const { data, error } = await client.rpc('start_conversation', {
      p_workspace_id: workspaceId,
      p_participant_profile_ids: participantIds,
      p_title: typeof body.name === 'string' ? body.name.trim() : '',
    });
    const convId = assertData(data, error, 'Unable to start conversation.');
    return { conversation: { id: String(convId) } } as T;
  }

  const dmMsgMatch = pathname.match(/^\/api\/chat\/dms\/([^/]+)\/messages$/);
  if (dmMsgMatch && method === 'GET') {
    const limit = Math.max(1, Math.min(200, Number(params.get('limit') || 60)));
    const before = (params.get('before') || '').trim();
    let dmQuery = client
      .from('direct_messages')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('conversation_id', dmMsgMatch[1])
      .order('created_at', { ascending: false })
      .limit(limit + 1);
    if (before) dmQuery = dmQuery.lt('created_at', before);
    const [me, res, members] = await Promise.all([
      requireMyMembershipId(client, workspaceId),
      dmQuery,
      getMemberMap(client, workspaceId),
    ]);
    const fetched = assertData(res.data, res.error, 'Unable to load conversation messages.');
    const hasMore = fetched.length > limit;
    const rows = (hasMore ? fetched.slice(0, limit) : fetched).reverse();
    const ids = rows.map((r) => String(r.id));
    const attachmentsByDm = new Map<string, HydratedAttachment[]>();
    if (ids.length > 0) {
      const { data: attRows } = await client
        .from('attachments')
        .select('id, direct_message_id, bucket_id, storage_path, original_name, mime_type, size_bytes')
        .eq('workspace_id', workspaceId)
        .in('direct_message_id', ids);
      const rawAtts = (attRows || []) as Record<string, unknown>[];
      if (rawAtts.length > 0) {
        const hydrated = await hydrateAttachmentList(client, rawAtts);
        rawAtts.forEach((raw, idx) => {
          const did = String(raw.direct_message_id || '');
          const item = hydrated[idx];
          if (!did || !item) return;
          const list = attachmentsByDm.get(did) || [];
          list.push(item);
          attachmentsByDm.set(did, list);
        });
      }
    }
    void client
      .from('conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('conversation_id', dmMsgMatch[1])
      .eq('membership_id', me.membershipId)
      .then(() => {}, () => {});
    return {
      messages: rows.map((d) => {
        const sender = members.byMembership.get(String(d.sender_membership_id));
        const did = String(d.id);
        return {
          id: did,
          dmId: String(d.conversation_id),
          authorId: sender?.profileId || '',
          authorName: sender?.name || 'Member',
          authorAvatar: sender?.avatarUrl || '',
          content: d.deleted_at ? 'This message was deleted.' : String(d.body || ''),
          reactions: [],
          attachments: d.deleted_at ? [] : attachmentsByDm.get(did) || [],
          createdAt: String(d.created_at),
        };
      }),
      hasMore,
    } as T;
  }
  if (dmMsgMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const attachmentIds = (Array.isArray(body.attachmentIds) ? body.attachmentIds : [])
      .map(String)
      .filter((id) => UUID_RE.test(id));
    const rawContent = String(body.content || '').trim();
    if (!rawContent && attachmentIds.length === 0) throw new ApiError('Message cannot be empty.', 400);
    const content = rawContent || 'Shared an attachment';
    const { data, error } = await client
      .from('direct_messages')
      .insert({
        workspace_id: workspaceId,
        conversation_id: dmMsgMatch[1],
        sender_membership_id: me.membershipId,
        body: content,
      })
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to send direct message.');
    let attachments: HydratedAttachment[] = [];
    if (attachmentIds.length > 0) {
      await client
        .rpc('link_message_attachments', {
          p_workspace_id: workspaceId,
          p_attachment_ids: attachmentIds,
          p_message_id: null,
          p_direct_message_id: row.id,
        })
        .then(() => {}, () => {});
      const { data: attRows } = await client
        .from('attachments')
        .select('id, bucket_id, storage_path, original_name, mime_type, size_bytes')
        .eq('workspace_id', workspaceId)
        .in('id', attachmentIds);
      attachments = await hydrateAttachmentList(client, (attRows || []) as Record<string, unknown>[]);
    }
    void client
      .rpc('notify_dm_message', {
        p_workspace_id: workspaceId,
        p_conversation_id: dmMsgMatch[1],
        p_message_id: row.id,
      })
      .then(() => {}, () => {});
    void client
      .from('conversations')
      .update({ last_message_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', dmMsgMatch[1])
      .then(() => {}, () => {});
    const members = await getMemberMap(client, workspaceId);
    const sender = members.byMembership.get(me.membershipId);
    recordUsage(client, workspaceId, 'dm.send');
    return {
      message: {
        id: String(row.id),
        dmId: String(row.conversation_id),
        authorId: me.profileId,
        authorName: sender?.name || 'Member',
        authorAvatar: sender?.avatarUrl || '',
        content: String(row.body),
        reactions: [],
        attachments,
        createdAt: String(row.created_at),
      },
    } as T;
  }

  // ---- Projects & Tasks (match static sub-paths BEFORE :id) ----
  if (pathname === '/api/projects/tasks/my' && method === 'GET') {
    const me = await requireMyMembershipId(client, workspaceId);
    const [taRes, projRes] = await Promise.all([
      client.from('task_assignments').select('task_id').eq('workspace_id', workspaceId).eq('membership_id', me.membershipId),
      client.from('projects').select('id, name').eq('workspace_id', workspaceId),
    ]);
    const taskIds = (taRes.data || []).map((a) => String(a.task_id));
    if (taskIds.length === 0) return { tasks: [] } as T;
    const { data, error } = await client
      .from('tasks')
      .select('*')
      .eq('workspace_id', workspaceId)
      .in('id', taskIds)
      .order('due_date', { ascending: true, nullsFirst: false });
    const rows = assertData(data, error, 'Unable to load tasks.');
    const projNames = new Map((projRes.data || []).map((p) => [String(p.id), String(p.name)]));
    return {
      tasks: rows.map((t) => ({
        id: String(t.id),
        key: String(t.task_key),
        title: String(t.title),
        status: fromDbTaskStatus(t.status),
        priority: String(t.priority || 'medium'),
        projectId: String(t.project_id),
        projectName: projNames.get(String(t.project_id)) || '',
        dueDate: t.due_date ? String(t.due_date) : undefined,
        approvalStatus: String(t.approval_status || 'none'),
      })),
    } as T;
  }

  if (pathname === '/api/projects/tasks/team' && method === 'GET') {
    const page = Math.max(1, Number(params.get('page') || 1));
    const pageSize = Math.max(1, Math.min(100, Number(params.get('pageSize') || 25)));
    const q = (params.get('q') || '').trim();
    const statusFilter = (params.get('status') || '').trim();
    const priorityFilter = (params.get('priority') || '').trim();
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    let tQuery = client
      .from('tasks')
      .select('*', { count: 'exact' })
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false })
      .range(from, to);
    if (q) tQuery = tQuery.or(`title.ilike.%${q}%,task_key.ilike.%${q}%`);
    if (statusFilter && statusFilter !== 'all') tQuery = tQuery.eq('status', toDbTaskStatus(statusFilter));
    if (priorityFilter && priorityFilter !== 'all') tQuery = tQuery.eq('priority', priorityFilter.toLowerCase());
    const [tRes, taRes, projRes, members] = await Promise.all([
      tQuery,
      client.from('task_assignments').select('task_id, membership_id').eq('workspace_id', workspaceId),
      client.from('projects').select('id, name').eq('workspace_id', workspaceId),
      getMemberMap(client, workspaceId),
    ]);
    const rows = assertData(tRes.data, tRes.error, 'Unable to load team tasks.');
    const total = tRes.count ?? rows.length;
    const assigneeMap = new Map<string, string>();
    for (const a of taRes.data || []) assigneeMap.set(String(a.task_id), String(a.membership_id));
    const projNames = new Map((projRes.data || []).map((p) => [String(p.id), String(p.name)]));
    return {
      tasks: rows.map((t) => {
        const mid = assigneeMap.get(String(t.id));
        return {
          id: String(t.id),
          key: String(t.task_key),
          title: String(t.title),
          status: fromDbTaskStatus(t.status),
          priority: String(t.priority || 'medium'),
          projectId: String(t.project_id),
          projectName: projNames.get(String(t.project_id)) || '',
          assigneeName: mid ? members.byMembership.get(mid)?.name || '' : 'Unassigned',
          dueDate: t.due_date ? String(t.due_date) : undefined,
          approvalStatus: String(t.approval_status || 'none'),
        };
      }),
      total,
      page,
      pageSize,
      hasMore: from + rows.length < total,
    } as T;
  }

  if (pathname === '/api/projects' && method === 'GET') {
    const archivedParam = params.get('archived');
    const today = new Date().toISOString().slice(0, 10);
    let pQuery = client.from('projects').select('*').eq('workspace_id', workspaceId).order('created_at', { ascending: false });
    if (archivedParam !== 'all') {
      pQuery = pQuery.eq('is_archived', archivedParam === 'true');
    }
    const [pRes, tRes] = await Promise.all([
      pQuery,
      client.from('tasks').select('project_id, status, due_date').eq('workspace_id', workspaceId),
    ]);
    const rows = assertData(pRes.data, pRes.error, 'Unable to load projects.');
    const stats = new Map<string, { total: number; completed: number; overdue: number }>();
    for (const t of tRes.data || []) {
      const pid = String(t.project_id);
      const cur = stats.get(pid) || { total: 0, completed: 0, overdue: 0 };
      cur.total += 1;
      if (t.status === 'completed') cur.completed += 1;
      else if (t.due_date && String(t.due_date) < today) cur.overdue += 1;
      stats.set(pid, cur);
    }
    return {
      projects: rows.map((p) => {
        const s = stats.get(String(p.id)) || { total: 0, completed: 0, overdue: 0 };
        return {
          id: String(p.id),
          name: String(p.name),
          key: String(p.key),
          description: String(p.description || ''),
          status: String(p.status || 'active'),
          visibility: String(p.visibility || 'private'),
          startDate: p.start_date ? String(p.start_date) : undefined,
          deadline: p.target_date ? String(p.target_date) : undefined,
          isArchived: Boolean(p.is_archived),
          color: safeHexColor(p.color, '#6366F1'),
          taskCount: s.total,
          completedCount: s.completed,
          overdueCount: s.overdue,
          progress: s.total > 0 ? Math.round((s.completed / s.total) * 100) : 0,
        };
      }),
    } as T;
  }

  if (pathname === '/api/projects' && method === 'POST') {
    const visibility = body.visibility === 'workspace' ? 'workspace' : 'private';
    const { data, error } = await client.rpc('create_project', {
      p_workspace_id: workspaceId,
      p_name: String(body.name || '').trim(),
      p_key: String(body.key || '').trim().toUpperCase(),
      p_description: String(body.description || '').trim(),
      p_visibility: visibility,
      p_priority: ['low', 'medium', 'high', 'urgent'].includes(String(body.priority)) ? String(body.priority) : 'medium',
      p_status: 'active',
      p_department_id: typeof body.departmentId === 'string' && UUID_RE.test(body.departmentId) ? body.departmentId : null,
      p_start_date: typeof body.startDate === 'string' && body.startDate ? body.startDate : null,
      p_target_date: typeof body.deadline === 'string' && body.deadline ? body.deadline : null,
      p_member_profile_ids: Array.isArray(body.memberIds) ? body.memberIds.map(String) : [],
      p_color: safeHexColor(body.color, '#6366F1'),
      p_lead_profile_id: typeof body.leadId === 'string' && UUID_RE.test(body.leadId) ? body.leadId : null,
    });
    const projectId = assertData(data, error, 'Unable to create project.');
    recordUsage(client, workspaceId, 'project.create');
    return { project: { id: String(projectId) } } as T;
  }

  const projAvailMatch = pathname.match(/^\/api\/projects\/([^/]+)\/availability-check$/);
  if (projAvailMatch && method === 'GET') {
    const assigneeId = params.get('assigneeId') || '';
    const dueDate = params.get('dueDate') || null;
    if (!UUID_RE.test(assigneeId)) return { warning: null, plannedStatus: 'unknown', suggestions: [] } as T;
    const { data, error } = await client.rpc('check_assignee_availability', {
      p_workspace_id: workspaceId,
      p_profile_id: assigneeId,
      p_due_date: dueDate || null,
      p_project_id: projAvailMatch[1],
    });
    const raw = (assertData(data, error, 'Availability check failed.') || {}) as Record<string, unknown>;
    const plannedStatus = raw.onLeave ? 'on_leave' : raw.isWfh ? 'wfh' : 'available';
    return {
      warning: raw.warning ? String(raw.warning) : null,
      plannedStatus,
      suggestions: [],
    } as T;
  }

  const projMembersMatch = pathname.match(/^\/api\/projects\/([^/]+)\/members$/);
  if (projMembersMatch && method === 'PATCH') {
    const projectId = projMembersMatch[1];
    const [members, existingRes, projRes, chRes] = await Promise.all([
      getMemberMap(client, workspaceId),
      client.from('project_members').select('id, membership_id, project_role').eq('workspace_id', workspaceId).eq('project_id', projectId),
      client.from('projects').select('name').eq('workspace_id', workspaceId).eq('id', projectId).maybeSingle(),
      client.from('channels').select('id').eq('workspace_id', workspaceId).eq('project_id', projectId).maybeSingle(),
    ]);
    const validRoles = new Set(['manager', 'lead', 'member', 'viewer']);
    const roleMap = (body.roles && typeof body.roles === 'object' ? body.roles : {}) as Record<string, unknown>;
    const roleForProfile = (profileId: string): string | undefined => {
      const val = typeof roleMap[profileId] === 'string' ? String(roleMap[profileId]) : '';
      return validRoles.has(val) ? val : undefined;
    };
    const desired = new Set<string>(
      (Array.isArray(body.memberIds) ? body.memberIds : [])
        .map((pid) => members.byProfile.get(String(pid))?.membershipId)
        .filter((mid): mid is string => Boolean(mid))
    );
    const existingIds = new Set<string>();
    const ownerIds = new Set<string>();
    const removedMemIds: string[] = [];
    for (const row of existingRes.data || []) {
      const mid = String(row.membership_id);
      existingIds.add(mid);
      if (row.project_role === 'owner') {
        ownerIds.add(mid);
        desired.add(mid);
        continue;
      }
      if (!desired.has(mid)) {
        const { error: delErr } = await client.from('project_members').delete().eq('workspace_id', workspaceId).eq('id', row.id);
        if (delErr) throwPg(delErr, 'Unable to remove project member.');
        removedMemIds.push(mid);
      } else {
        const entry = members.byMembership.get(mid);
        const nextRole = entry ? roleForProfile(entry.profileId) : undefined;
        if (nextRole && nextRole !== row.project_role) {
          const { error: upErr } = await client.from('project_members').update({ project_role: nextRole }).eq('workspace_id', workspaceId).eq('id', row.id);
          if (upErr) throwPg(upErr, 'Unable to update project role.');
        }
      }
    }
    const addedMemIds = Array.from(desired).filter((mid) => !existingIds.has(mid));
    if (addedMemIds.length > 0) {
      const toAdd = addedMemIds.map((membership_id) => {
        const pid = members.byMembership.get(membership_id)?.profileId || '';
        return {
          workspace_id: workspaceId,
          project_id: projectId,
          membership_id,
          project_role: roleForProfile(pid) || 'member',
        };
      });
      const { error } = await client.from('project_members').insert(toAdd);
      if (error) throwPg(error, 'Unable to update project members.');
    }
    if (chRes.data?.id) {
      const chId = String(chRes.data.id);
      const safeRemove = removedMemIds.filter((mid) => !ownerIds.has(mid));
      if (safeRemove.length > 0) {
        await client.from('channel_members').delete().eq('workspace_id', workspaceId).eq('channel_id', chId).in('membership_id', safeRemove).then(() => {}, () => {});
      }
      const chUpsert = Array.from(desired).map((membership_id) => ({ workspace_id: workspaceId, channel_id: chId, membership_id }));
      if (chUpsert.length > 0) {
        await client.from('channel_members').upsert(chUpsert, { onConflict: 'workspace_id,channel_id,membership_id' }).then(() => {}, () => {});
      }
    }
    const addedProfileIds = addedMemIds.map((mid) => members.byMembership.get(mid)?.profileId).filter((pid): pid is string => Boolean(pid));
    if (addedProfileIds.length > 0) {
      void client
        .rpc('notify_workspace_event', {
          p_workspace_id: workspaceId,
          p_recipient_profile_ids: addedProfileIds,
          p_category: 'projects',
          p_type: 'project_added',
          p_title: `Added to ${projRes.data?.name || 'a project'}`,
          p_body: 'You now have access to this project workspace, tasks, and private chat.',
          p_link: `/projects/${projectId}`,
        })
        .then(() => {}, () => {});
    }
    logClientAudit(client, workspaceId, 'project.members.updated', 'project', projectId, { added: addedMemIds.length, removed: removedMemIds.length });
    return { ok: true } as T;
  }

  const projDepDelMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/dependencies\/([^/]+)$/);
  if (projDepDelMatch && method === 'DELETE') {
    const { error } = await client
      .from('task_dependencies')
      .delete()
      .eq('workspace_id', workspaceId)
      .eq('id', projDepDelMatch[3]);
    if (error) throwPg(error, 'Unable to remove dependency.');
    return { ok: true } as T;
  }

  const projDepMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/dependencies$/);
  if (projDepMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const depId = String(body.dependsOnTaskId || '');
    if (!UUID_RE.test(depId)) throw new ApiError('Select a valid task.', 400);
    const depType = body.type === 'relates_to' ? 'relates_to' : 'blocks';
    const { data, error } = await client
      .from('task_dependencies')
      .insert({
        workspace_id: workspaceId,
        task_id: projDepMatch[2],
        depends_on_task_id: depId,
        dependency_type: depType,
        created_by_membership_id: me.membershipId,
      })
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to add dependency.');
    return { dependency: row } as T;
  }

  const taskApproveMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/approve$/);
  if (taskApproveMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const decision = body.decision === 'changes_requested' ? 'changes_requested' : 'approved';
    const patch: Record<string, unknown> = {
      approval_status: decision,
      approved_by_membership_id: me.membershipId,
      approved_at: new Date().toISOString(),
    };
    if (decision === 'approved') {
      patch.status = 'completed';
      patch.completed_at = new Date().toISOString();
    } else {
      patch.status = 'in_progress';
    }
    const { error } = await client.from('tasks').update(patch).eq('workspace_id', workspaceId).eq('id', taskApproveMatch[2]);
    if (error) throwPg(error, 'Unable to approve task.');
    const updatedTask = await fetchSingleTaskFormatted(client, workspaceId, taskApproveMatch[2]);
    if (updatedTask.assigneeId) {
      void client
        .rpc('notify_workspace_event', {
          p_workspace_id: workspaceId,
          p_recipient_profile_ids: [updatedTask.assigneeId],
          p_category: 'tasks',
          p_type: 'task_reviewed',
          p_title: `${updatedTask.key} ${decision === 'approved' ? 'approved' : 'returned for changes'}`,
          p_body: updatedTask.title,
          p_link: `/projects/${taskApproveMatch[1]}`,
        })
        .then(() => {}, () => {});
    }
    logClientAudit(client, workspaceId, `task.${decision}`, 'project', taskApproveMatch[1], { taskId: taskApproveMatch[2], key: updatedTask.key });
    return { task: updatedTask } as T;
  }

  const taskCommentsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/comments$/);
  if (taskCommentsMatch && method === 'GET') {
    const [res, members] = await Promise.all([
      client
        .from('task_comments')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('task_id', taskCommentsMatch[2])
        .order('created_at', { ascending: true }),
      getMemberMap(client, workspaceId),
    ]);
    const rows = assertData(res.data, res.error, 'Unable to load comments.');
    return {
      comments: rows.map((c) => ({
        id: String(c.id),
        authorName: members.byMembership.get(String(c.author_membership_id))?.name || 'Member',
        content: String(c.body || ''),
        createdAt: String(c.created_at),
      })),
    } as T;
  }
  if (taskCommentsMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const { data, error } = await client
      .from('task_comments')
      .insert({
        workspace_id: workspaceId,
        task_id: taskCommentsMatch[2],
        author_membership_id: me.membershipId,
        body: String(body.content || '').trim(),
      })
      .select('*')
      .single();
    const row = assertData(data, error, 'Unable to post comment.');
    const members = await getMemberMap(client, workspaceId);
    return {
      comment: {
        id: String(row.id),
        authorName: members.byMembership.get(me.membershipId)?.name || 'Member',
        content: String(row.body),
        createdAt: String(row.created_at),
      },
    } as T;
  }

  const taskAttMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/attachments$/);
  if (taskAttMatch && method === 'GET') {
    const [res, members] = await Promise.all([
      client
        .from('attachments')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('task_id', taskAttMatch[2])
        .order('created_at', { ascending: false }),
      getMemberMap(client, workspaceId),
    ]);
    const rows = assertData(res.data, res.error, 'Unable to load task attachments.') as Record<string, unknown>[];
    const hydrated = await hydrateAttachmentList(client, rows);
    return {
      attachments: rows.map((r, idx) => ({
        ...hydrated[idx],
        uploadedByName: members.byMembership.get(String(r.uploaded_by_membership_id))?.name || 'Member',
        createdAt: String(r.created_at),
      })),
    } as T;
  }

  const taskIdMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
  if (taskIdMatch && method === 'PATCH') {
    const taskId = taskIdMatch[2];
    const patch: Record<string, unknown> = {};
    if (typeof body.title === 'string' && body.title.trim()) patch.title = body.title.trim();
    if (typeof body.description === 'string') patch.description = body.description;
    if (typeof body.status === 'string') {
      const dbStatus = toDbTaskStatus(body.status);
      patch.status = dbStatus;
      patch.completed_at = dbStatus === 'completed' ? new Date().toISOString() : null;
    }
    if (['low', 'medium', 'high', 'urgent'].includes(String(body.priority))) patch.priority = String(body.priority);
    if (body.startDate !== undefined) patch.start_date = body.startDate || null;
    if (body.dueDate !== undefined) patch.due_date = body.dueDate || null;
    if (body.estimateHours !== undefined) patch.estimated_hours = body.estimateHours === null || body.estimateHours === '' ? null : Number(body.estimateHours);
    if (typeof body.blockerReason === 'string') patch.blocker_note = body.blockerReason;
    if (body.milestoneId !== undefined) patch.milestone_id = body.milestoneId || null;
    if (Array.isArray(body.subtasks)) {
      patch.subtasks = body.subtasks.map((s) => {
        const item = (s || {}) as Record<string, unknown>;
        return {
          id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
          title: String(item.title || ''),
          done: Boolean(item.done),
        };
      });
    }
    if (Object.keys(patch).length > 0) {
      const { error } = await client.from('tasks').update(patch).eq('workspace_id', workspaceId).eq('id', taskId);
      if (error) throwPg(error, 'Unable to update task.');
    }
    let assignedProfileId: string | null = null;
    if (body.assigneeId !== undefined) {
      const { data: prevAssign } = await client.from('task_assignments').select('membership_id').eq('workspace_id', workspaceId).eq('task_id', taskId);
      const prevMems = new Set((prevAssign || []).map((a) => String(a.membership_id)));
      await client.from('task_assignments').delete().eq('workspace_id', workspaceId).eq('task_id', taskId);
      if (typeof body.assigneeId === 'string' && UUID_RE.test(body.assigneeId)) {
        const [me, members] = await Promise.all([requireMyMembershipId(client, workspaceId), getMemberMap(client, workspaceId)]);
        const target = members.byProfile.get(body.assigneeId);
        if (target) {
          const { error: aErr } = await client.from('task_assignments').insert({
            workspace_id: workspaceId,
            task_id: taskId,
            membership_id: target.membershipId,
            assigned_by_membership_id: me.membershipId,
          });
          if (aErr) throwPg(aErr, 'Unable to assign task.');
          if (!prevMems.has(target.membershipId)) assignedProfileId = target.profileId;
        }
      }
    }
    const updatedTask = await fetchSingleTaskFormatted(client, workspaceId, taskId);
    if (assignedProfileId) {
      void client
        .rpc('notify_workspace_event', {
          p_workspace_id: workspaceId,
          p_recipient_profile_ids: [assignedProfileId],
          p_category: 'tasks',
          p_type: 'task_assigned',
          p_title: `Assigned ${updatedTask.key}`,
          p_body: updatedTask.title,
          p_link: `/projects/${taskIdMatch[1]}`,
        })
        .then(() => {}, () => {});
    }
    logClientAudit(client, workspaceId, 'task.updated', 'project', taskIdMatch[1], { taskId, key: updatedTask.key, fields: Object.keys(patch) });
    return { task: updatedTask } as T;
  }
  if (taskIdMatch && method === 'DELETE') {
    const { error } = await client.from('tasks').delete().eq('workspace_id', workspaceId).eq('id', taskIdMatch[2]);
    if (error) throwPg(error, 'Unable to delete task.');
    logClientAudit(client, workspaceId, 'task.deleted', 'project', taskIdMatch[1], { taskId: taskIdMatch[2] });
    return { ok: true } as T;
  }

  const projTasksMatch = pathname.match(/^\/api\/projects\/([^/]+)\/tasks$/);
  if (projTasksMatch && method === 'POST') {
    const projectId = projTasksMatch[1];
    const { data, error } = await client.rpc('create_workspace_task', {
      p_workspace_id: workspaceId,
      p_project_id: projectId,
      p_title: String(body.title || '').trim(),
      p_description: String(body.description || ''),
      p_status: toDbTaskStatus(typeof body.status === 'string' ? body.status : 'todo'),
      p_priority: ['low', 'medium', 'high', 'urgent'].includes(String(body.priority)) ? String(body.priority) : 'medium',
      p_assignee_profile_id: typeof body.assigneeId === 'string' && UUID_RE.test(body.assigneeId) ? body.assigneeId : null,
      p_milestone_id: typeof body.milestoneId === 'string' && UUID_RE.test(body.milestoneId) ? body.milestoneId : null,
      p_due_date: typeof body.dueDate === 'string' && body.dueDate ? body.dueDate : null,
      p_start_date: typeof body.startDate === 'string' && body.startDate ? body.startDate : null,
      p_estimated_hours: body.estimateHours !== undefined && body.estimateHours !== '' ? Number(body.estimateHours) : null,
      p_labels: Array.isArray(body.labels) ? body.labels.map(String) : [],
    });
    const res = (assertData(data, error, 'Unable to create task.') || {}) as Record<string, unknown>;
    const task = await fetchSingleTaskFormatted(client, workspaceId, String(res.taskId));
    recordUsage(client, workspaceId, 'task.create');
    return { task, availabilityCheck: res.availabilityCheck || null } as T;
  }

  const projChatMatch = pathname.match(/^\/api\/projects\/([^/]+)\/chat$/);
  if (projChatMatch) {
    const projectId = projChatMatch[1];
    const { data: ch } = await client
      .from('channels')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('project_id', projectId)
      .maybeSingle();
    let channelId = ch?.id ? String(ch.id) : '';
    if (!channelId && method === 'POST') {
      const me = await requireMyMembershipId(client, workspaceId);
      const { data: created, error } = await client
        .from('channels')
        .insert({
          workspace_id: workspaceId,
          name: `project-${projectId.slice(0, 6)}`,
          slug: `proj-${projectId.slice(0, 12)}`,
          channel_type: 'project',
          is_private: true,
          project_id: projectId,
          created_by_membership_id: me.membershipId,
        })
        .select('id')
        .single();
      channelId = String(assertData(created, error, 'Unable to open project chat.').id);
    }
    if (method === 'GET') {
      if (!channelId) return { messages: [] } as T;
      const { messages } = await loadMessagesFormatted(client, workspaceId, channelId, { limit: 100 });
      return { messages } as T;
    }
    if (method === 'POST') {
      return apiRequest<T>(`/api/chat/channels/${channelId}/messages`, { method: 'POST', body });
    }
  }

  const projMsIdMatch = pathname.match(/^\/api\/projects\/([^/]+)\/milestones\/([^/]+)$/);
  if (projMsIdMatch && method === 'PATCH') {
    const status = body.status === 'completed' ? 'completed' : 'open';
    const { error } = await client
      .from('project_milestones')
      .update({ status, completed_at: status === 'completed' ? new Date().toISOString() : null })
      .eq('workspace_id', workspaceId)
      .eq('id', projMsIdMatch[2]);
    if (error) throwPg(error, 'Unable to update milestone.');
    logClientAudit(client, workspaceId, 'milestone.updated', 'project', projMsIdMatch[1], { milestoneId: projMsIdMatch[2], status });
    return { ok: true } as T;
  }

  const projMsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/milestones$/);
  if (projMsMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const { data, error } = await client
      .from('project_milestones')
      .insert({
        workspace_id: workspaceId,
        project_id: projMsMatch[1],
        title: String(body.title || '').trim(),
        description: String(body.description || '').trim(),
        due_date: body.dueDate || null,
        created_by_membership_id: me.membershipId,
      })
      .select('*')
      .single();
    const milestone = assertData(data, error, 'Unable to create milestone.');
    logClientAudit(client, workspaceId, 'milestone.created', 'project', projMsMatch[1], { milestoneId: String(milestone.id) });
    return { milestone } as T;
  }

  const projUpdMatch = pathname.match(/^\/api\/projects\/([^/]+)\/updates$/);
  if (projUpdMatch && method === 'POST') {
    const me = await requireMyMembershipId(client, workspaceId);
    const rawHealth = String(body.status || 'on_track');
    const health = rawHealth === 'blocked' ? 'off_track' : ['on_track', 'at_risk', 'off_track', 'completed'].includes(rawHealth) ? rawHealth : 'on_track';
    const { data, error } = await client
      .from('progress_updates')
      .insert({
        workspace_id: workspaceId,
        project_id: projUpdMatch[1],
        author_membership_id: me.membershipId,
        health,
        summary: String(body.summary || '').trim(),
        details: String(body.blockers || body.details || '').trim(),
      })
      .select('*')
      .single();
    const update = assertData(data, error, 'Unable to post progress update.');
    logClientAudit(client, workspaceId, 'project.update.posted', 'project', projUpdMatch[1], { health });
    return { update } as T;
  }

  const projIdMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projIdMatch && method === 'GET') {
    const projectId = projIdMatch[1];
    if (!UUID_RE.test(projectId)) throw new ApiError('Invalid project ID.', 400);
    const today = new Date().toISOString().slice(0, 10);
    const [pRes, tRes, taRes, depRes, msRes, updRes, pmRes, fileRes, actRes, empRes, leaveRes, wfhRes, members] = await Promise.all([
      client.from('projects').select('*').eq('workspace_id', workspaceId).eq('id', projectId).maybeSingle(),
      client.from('tasks').select('*').eq('workspace_id', workspaceId).eq('project_id', projectId).order('created_at', { ascending: true }),
      client.from('task_assignments').select('task_id, membership_id').eq('workspace_id', workspaceId),
      client.from('task_dependencies').select('*').eq('workspace_id', workspaceId),
      client.from('project_milestones').select('*').eq('workspace_id', workspaceId).eq('project_id', projectId).order('due_date', { ascending: true, nullsFirst: false }),
      client.from('progress_updates').select('*').eq('workspace_id', workspaceId).eq('project_id', projectId).order('created_at', { ascending: false }),
      client.from('project_members').select('*').eq('workspace_id', workspaceId).eq('project_id', projectId),
      client.from('attachments').select('*').eq('workspace_id', workspaceId).eq('project_id', projectId).order('created_at', { ascending: false }),
      client.from('audit_logs').select('*').eq('workspace_id', workspaceId).eq('resource_id', projectId).order('created_at', { ascending: false }).limit(30),
      client.from('employees').select('membership_id, designation').eq('workspace_id', workspaceId),
      client.from('leave_requests').select('membership_id, start_date, end_date').eq('workspace_id', workspaceId).eq('status', 'approved').gte('end_date', today),
      client.from('wfh_requests').select('membership_id, start_date, end_date').eq('workspace_id', workspaceId).eq('status', 'approved').gte('end_date', today),
      getMemberMap(client, workspaceId),
    ]);
    if (pRes.error) throwPg(pRes.error);
    if (!pRes.data) throw new ApiError('Project not found or access denied.', 404);
    const proj = pRes.data;
    const taskRows = tRes.data || [];
    const taskById = new Map(taskRows.map((t) => [String(t.id), t]));
    const assigneeByTask = new Map<string, string>();
    const activeTasksByMem = new Map<string, number>();
    for (const a of taRes.data || []) {
      const tid = String(a.task_id);
      const mid = String(a.membership_id);
      assigneeByTask.set(tid, mid);
      const task = taskById.get(tid);
      if (task && task.status !== 'completed') {
        activeTasksByMem.set(mid, (activeTasksByMem.get(mid) || 0) + 1);
      }
    }
    const depsByTask = new Map<string, { id: string; dependsOnTaskId: string; dependsOnKey: string; dependsOnTitle: string; type: string }[]>();
    for (const d of depRes.data || []) {
      const tid = String(d.task_id);
      if (!taskById.has(tid)) continue;
      const target = taskById.get(String(d.depends_on_task_id));
      const list = depsByTask.get(tid) || [];
      list.push({
        id: String(d.id),
        dependsOnTaskId: String(d.depends_on_task_id),
        dependsOnKey: target ? String(target.task_key) : 'TASK',
        dependsOnTitle: target ? String(target.title) : 'Linked task',
        type: String(d.dependency_type || 'blocks'),
      });
      depsByTask.set(tid, list);
    }

    const tasks = taskRows.map((t) => mapTaskRow(t as Record<string, unknown>, members, assigneeByTask, depsByTask));
    const completedCount = taskRows.filter((t) => t.status === 'completed').length;
    const overdueCount = taskRows.filter((t) => t.status !== 'completed' && t.due_date && String(t.due_date) < today).length;
    const desigByMem = new Map((empRes.data || []).map((e) => [String(e.membership_id), String(e.designation || 'Team Member')]));

    const leavesByMem = new Map<string, { startDate: string; endDate: string }[]>();
    for (const l of leaveRes.data || []) {
      const mid = String(l.membership_id);
      const list = leavesByMem.get(mid) || [];
      list.push({ startDate: String(l.start_date), endDate: String(l.end_date) });
      leavesByMem.set(mid, list);
    }
    const wfhTodayMems = new Set<string>();
    for (const w of wfhRes.data || []) {
      if (String(w.start_date) <= today && String(w.end_date) >= today) wfhTodayMems.add(String(w.membership_id));
    }

    return {
      project: {
        id: String(proj.id),
        name: String(proj.name),
        key: String(proj.key),
        description: String(proj.description || ''),
        status: String(proj.status || 'active'),
        visibility: String(proj.visibility || 'private'),
        startDate: proj.start_date ? String(proj.start_date) : undefined,
        deadline: proj.target_date ? String(proj.target_date) : undefined,
        isArchived: Boolean(proj.is_archived),
        color: safeHexColor(proj.color, '#6366F1'),
        taskCount: taskRows.length,
        completedCount,
        overdueCount,
        progress: taskRows.length > 0 ? Math.round((completedCount / taskRows.length) * 100) : 0,
      },
      tasks,
      milestones: (msRes.data || []).map((m) => ({
        id: String(m.id),
        title: String(m.title),
        description: String(m.description || ''),
        dueDate: m.due_date ? String(m.due_date) : '',
        status: String(m.status || 'open'),
      })),
      updates: (updRes.data || []).map((u) => {
        const author = members.byMembership.get(String(u.author_membership_id));
        return {
          id: String(u.id),
          authorName: author?.name || 'Member',
          authorAvatar: author?.avatarUrl || '',
          status: u.health === 'off_track' ? 'blocked' : String(u.health || 'on_track'),
          summary: String(u.summary || ''),
          blockers: String(u.details || ''),
          createdAt: String(u.created_at),
        };
      }),
      members: (pmRes.data || [])
        .map((pm) => {
          const entry = members.byMembership.get(String(pm.membership_id));
          if (!entry) return null;
          const upcoming = leavesByMem.get(entry.membershipId) || [];
          const onLeaveToday = upcoming.some((l) => l.startDate <= today && l.endDate >= today);
          return {
            id: entry.profileId,
            name: entry.name,
            email: entry.email,
            avatarUrl: entry.avatarUrl,
            designation: desigByMem.get(entry.membershipId) || 'Team Member',
            projectRole: String(pm.project_role || 'member'),
            activeTasks: activeTasksByMem.get(entry.membershipId) || 0,
            plannedAvailability: onLeaveToday ? 'on_leave' : wfhTodayMems.has(entry.membershipId) ? 'wfh' : 'available',
            upcomingLeave: upcoming.slice(0, 3),
          };
        })
        .filter(Boolean),
      files: (fileRes.data || []).map((f) => ({
        id: String(f.id),
        originalName: String(f.original_name),
        mimeType: String(f.mime_type),
        size: Number(f.size_bytes || 0),
        taskId: f.task_id ? String(f.task_id) : null,
        scopeType: String(f.scope_type || 'project'),
        uploadedByName: members.byMembership.get(String(f.uploaded_by_membership_id))?.name || 'Member',
        createdAt: String(f.created_at),
      })),
      activity: (actRes.data || []).map((a) => ({
        id: String(a.id),
        event: String(a.action || ''),
        actorEmail: String(a.actor_email || ''),
        outcome: String(a.outcome || 'success'),
        createdAt: String(a.created_at),
      })),
    } as T;
  }
  if (projIdMatch && method === 'PATCH') {
    const patch: Record<string, unknown> = {};
    if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
    if (typeof body.description === 'string') patch.description = body.description;
    if (typeof body.status === 'string') patch.status = body.status;
    if (['low', 'medium', 'high', 'urgent'].includes(String(body.priority))) patch.priority = String(body.priority);
    if (body.visibility === 'private' || body.visibility === 'workspace') patch.visibility = body.visibility;
    if (body.startDate !== undefined) patch.start_date = body.startDate || null;
    if (body.deadline !== undefined) patch.target_date = body.deadline || null;
    if (typeof body.color === 'string') patch.color = safeHexColor(body.color, '#6366F1');
    if (typeof body.isArchived === 'boolean') patch.is_archived = body.isArchived;
    const { data: prev } = typeof body.status === 'string'
      ? await client.from('projects').select('name, status').eq('workspace_id', workspaceId).eq('id', projIdMatch[1]).maybeSingle()
      : { data: null };
    const { error } = await client.from('projects').update(patch).eq('workspace_id', workspaceId).eq('id', projIdMatch[1]);
    if (error) throwPg(error, 'Unable to update project.');
    if (prev && typeof body.status === 'string' && prev.status !== body.status) {
      const [pmRes, members] = await Promise.all([
        client.from('project_members').select('membership_id').eq('workspace_id', workspaceId).eq('project_id', projIdMatch[1]),
        getMemberMap(client, workspaceId),
      ]);
      const recipientIds = (pmRes.data || []).map((r) => members.byMembership.get(String(r.membership_id))?.profileId).filter((pid): pid is string => Boolean(pid));
      if (recipientIds.length > 0) {
        void client
          .rpc('notify_workspace_event', {
            p_workspace_id: workspaceId,
            p_recipient_profile_ids: recipientIds,
            p_category: 'projects',
            p_type: 'project_status',
            p_title: `${prev.name} marked ${String(body.status).replace(/_/g, ' ')}`,
            p_body: 'Project status was updated.',
            p_link: `/projects/${projIdMatch[1]}`,
          })
          .then(() => {}, () => {});
      }
    }
    logClientAudit(client, workspaceId, 'project.updated', 'project', projIdMatch[1], { fields: Object.keys(patch) });
    return { ok: true } as T;
  }

  // ---- People: Employees, Departments, Teams, Invitations ----
  if (pathname === '/api/users/employees' && method === 'GET') {
    const [members, empRes, deptRes, teamRes, tmRes, mrRes, rolesRes] = await Promise.all([
      getMemberMap(client, workspaceId, true),
      client.from('employees').select('*').eq('workspace_id', workspaceId),
      client.from('departments').select('id, name').eq('workspace_id', workspaceId),
      client.from('teams').select('id, name, lead_membership_id').eq('workspace_id', workspaceId),
      client.from('team_members').select('team_id, membership_id, is_manager').eq('workspace_id', workspaceId),
      client.from('membership_roles').select('membership_id, role_id').eq('workspace_id', workspaceId),
      client.from('roles').select('id, name, is_protected_admin, rank').eq('workspace_id', workspaceId),
    ]);
    const empByMem = new Map((empRes.data || []).map((e) => [String(e.membership_id), e]));
    const deptNames = new Map((deptRes.data || []).map((d) => [String(d.id), String(d.name)]));
    const teamNames = new Map((teamRes.data || []).map((t) => [String(t.id), String(t.name)]));
    const roleById = new Map((rolesRes.data || []).map((r) => [String(r.id), r]));

    const teamsByMem = new Map<string, string[]>();
    const managedByMem = new Map<string, Set<string>>();
    for (const tm of tmRes.data || []) {
      const mid = String(tm.membership_id);
      const tid = String(tm.team_id);
      const list = teamsByMem.get(mid) || [];
      list.push(tid);
      teamsByMem.set(mid, list);
      if (tm.is_manager) {
        const set = managedByMem.get(mid) || new Set();
        set.add(tid);
        managedByMem.set(mid, set);
      }
    }
    for (const t of teamRes.data || []) {
      if (t.lead_membership_id) {
        const mid = String(t.lead_membership_id);
        const set = managedByMem.get(mid) || new Set();
        set.add(String(t.id));
        managedByMem.set(mid, set);
      }
    }

    const bestRoleByMem = new Map<string, { id: string; name: string; isProtectedAdmin: boolean; rank: number }>();
    for (const mr of mrRes.data || []) {
      const r = roleById.get(String(mr.role_id));
      if (!r) continue;
      const mid = String(mr.membership_id);
      const cur = bestRoleByMem.get(mid);
      if (!cur || Number(r.rank || 0) > cur.rank) {
        bestRoleByMem.set(mid, {
          id: String(r.id),
          name: String(r.name),
          isProtectedAdmin: Boolean(r.is_protected_admin),
          rank: Number(r.rank || 0),
        });
      }
    }

    const allEmployees = Array.from(members.byMembership.values())
      .filter((m) => m.status === 'active' || m.status === 'suspended')
      .map((m) => {
        const emp = empByMem.get(m.membershipId);
        const tIds = teamsByMem.get(m.membershipId) || [];
        const role = bestRoleByMem.get(m.membershipId);
        const deptId = emp?.department_id ? String(emp.department_id) : null;
        const mgrMemId = emp?.manager_membership_id ? String(emp.manager_membership_id) : null;
        const mgr = mgrMemId ? members.byMembership.get(mgrMemId) : undefined;
        return {
          id: m.profileId,
          email: m.email,
          name: m.name,
          avatarUrl: m.avatarUrl,
          designation: String(emp?.designation || 'Team Member'),
          departmentId: deptId,
          departmentName: deptId ? deptNames.get(deptId) || '' : '',
          managerId: mgr?.profileId || null,
          managerName: mgr?.name || '',
          teamIds: tIds,
          teamNames: tIds.map((id) => teamNames.get(id) || '').filter(Boolean),
          managedTeamIds: Array.from(managedByMem.get(m.membershipId) || []),
          roleId: role?.id || '',
          roleName: role?.name || 'Employee',
          isProtectedAdmin: Boolean(role?.isProtectedAdmin),
          status: m.status === 'suspended' ? 'suspended' : 'active',
          phone: m.phone,
          timezone: m.timezone,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const q = (params.get('q') || '').trim().toLowerCase();
    const statusFilter = (params.get('status') || '').trim().toLowerCase();
    const deptFilter = (params.get('departmentId') || '').trim();
    const filtered = allEmployees.filter((e) => {
      if (statusFilter && statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (deptFilter && deptFilter !== 'all' && e.departmentId !== deptFilter) return false;
      if (q && !`${e.name} ${e.email} ${e.designation} ${e.departmentName} ${e.roleName}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const total = filtered.length;
    const hasPageParam = params.has('page');
    const page = Math.max(1, Number(params.get('page') || 1));
    const pageSize = hasPageParam ? Math.max(1, Math.min(100, Number(params.get('pageSize') || 25))) : Math.max(total, 1);
    const employees = hasPageParam ? filtered.slice((page - 1) * pageSize, page * pageSize) : filtered;
    return { employees, total, page, pageSize, hasMore: hasPageParam && page * pageSize < total } as T;
  }

  const empProfileMatch = pathname.match(/^\/api\/users\/employees\/([^/]+)\/profile$/);
  if (empProfileMatch && method === 'GET') {
    const { data, error } = await client.rpc('get_employee_profile_summary', {
      p_workspace_id: workspaceId,
      p_profile_id: empProfileMatch[1],
    });
    const profile = (assertData(data, error, 'Unable to load employee profile.') || {}) as Record<string, unknown>;
    if (typeof profile.avatarPath === 'string' && profile.avatarPath) {
      try {
        profile.avatarUrl = await getSignedAttachmentUrl('employee-attachments', profile.avatarPath, 3600);
      } catch {
        // Keep existing avatarUrl
      }
    }
    return { profile } as T;
  }

  const empRoleMatch = pathname.match(/^\/api\/users\/employees\/([^/]+)\/role$/);
  if (empRoleMatch && method === 'POST') {
    const roleId = String(body.roleId || '');
    const { error } = await client.rpc('assign_membership_role', {
      p_workspace_id: workspaceId,
      p_target_profile_id: empRoleMatch[1],
      p_role_id: roleId,
    });
    if (error) throwPg(error, 'Unable to assign role.');
    const { data: role } = await client.from('roles').select('name').eq('workspace_id', workspaceId).eq('id', roleId).maybeSingle();
    return { roleName: role?.name || 'Updated role' } as T;
  }

  const empStatusMatch = pathname.match(/^\/api\/users\/employees\/([^/]+)\/status$/);
  if (empStatusMatch && method === 'POST') {
    const status = body.status === 'suspended' ? 'suspended' : 'active';
    const { error } = await client.rpc('set_membership_status', {
      p_workspace_id: workspaceId,
      p_target_profile_id: empStatusMatch[1],
      p_status: status,
    });
    if (error) throwPg(error, 'Unable to change membership status.');
    memberCache = null;
    return { ok: true } as T;
  }

  const empIdMatch = pathname.match(/^\/api\/users\/employees\/([^/]+)$/);
  if (empIdMatch && method === 'PATCH') {
    const members = await getMemberMap(client, workspaceId);
    const entry = members.byProfile.get(empIdMatch[1]);
    if (!entry) throw new ApiError('Employee not found.', 404);

    const empPatch: Record<string, unknown> = {};
    if (typeof body.designation === 'string') empPatch.designation = body.designation.trim().slice(0, 120);
    if (body.departmentId !== undefined) empPatch.department_id = body.departmentId || null;
    if (body.managerId !== undefined) {
      if (!body.managerId) {
        empPatch.manager_membership_id = null;
      } else if (String(body.managerId) === entry.profileId) {
        throw new ApiError('An employee cannot be their own manager.', 400);
      } else {
        const mgrEntry = members.byProfile.get(String(body.managerId));
        if (!mgrEntry) throw new ApiError('Selected manager was not found in this workspace.', 400);
        empPatch.manager_membership_id = mgrEntry.membershipId;
      }
    }
    if (Object.keys(empPatch).length > 0) {
      const { error } = await client
        .from('employees')
        .update(empPatch)
        .eq('workspace_id', workspaceId)
        .eq('membership_id', entry.membershipId);
      if (error) throwPg(error, 'Unable to update employee record.');
    }

    if (Array.isArray(body.teamIds)) {
      const managedSet = new Set<string>(Array.isArray(body.managedTeamIds) ? body.managedTeamIds.map(String) : []);
      const desiredTeams = new Set<string>(body.teamIds.map(String));
      const { error: delErr } = await client
        .from('team_members')
        .delete()
        .eq('workspace_id', workspaceId)
        .eq('membership_id', entry.membershipId);
      if (delErr) throwPg(delErr);
      const rows = Array.from(desiredTeams).map((team_id) => ({
        workspace_id: workspaceId,
        team_id,
        membership_id: entry.membershipId,
        is_manager: managedSet.has(team_id),
      }));
      if (rows.length > 0) {
        const { error: insErr } = await client.from('team_members').insert(rows);
        if (insErr) throwPg(insErr);
      }
    }
    return { ok: true } as T;
  }

  if (pathname === '/api/users/departments' && method === 'GET') {
    const { data, error } = await client.from('departments').select('id, name, description').eq('workspace_id', workspaceId).order('name');
    return { departments: assertData(data, error, 'Unable to load departments.') } as T;
  }
  if (pathname === '/api/users/departments' && method === 'POST') {
    const { data, error } = await client
      .from('departments')
      .insert({ workspace_id: workspaceId, name: String(body.name || '').trim(), description: String(body.description || '').trim() })
      .select('id, name, description')
      .single();
    return { department: assertData(data, error, 'Unable to create department.') } as T;
  }
  const deptIdMatch = pathname.match(/^\/api\/users\/departments\/([^/]+)$/);
  if (deptIdMatch && method === 'PATCH') {
    const { data, error } = await client
      .from('departments')
      .update({
        name: String(body.name || '').trim(),
        description: String(body.description || '').trim(),
      })
      .eq('workspace_id', workspaceId)
      .eq('id', deptIdMatch[1])
      .select('id, name, description')
      .single();
    return { department: assertData(data, error, 'Unable to update department.') } as T;
  }
  if (deptIdMatch && method === 'DELETE') {
    const { error } = await client.from('departments').delete().eq('workspace_id', workspaceId).eq('id', deptIdMatch[1]);
    if (error) throwPg(error, 'Unable to delete department.');
    return { ok: true } as T;
  }

  if (pathname === '/api/users/teams' && method === 'GET') {
    const [tRes, tmRes, members] = await Promise.all([
      client.from('teams').select('*').eq('workspace_id', workspaceId).order('name'),
      client.from('team_members').select('team_id, membership_id').eq('workspace_id', workspaceId),
      getMemberMap(client, workspaceId),
    ]);
    const rows = assertData(tRes.data, tRes.error, 'Unable to load teams.');
    const membersByTeam = new Map<string, string[]>();
    for (const tm of tmRes.data || []) {
      const pid = members.byMembership.get(String(tm.membership_id))?.profileId;
      if (!pid) continue;
      const list = membersByTeam.get(String(tm.team_id)) || [];
      list.push(pid);
      membersByTeam.set(String(tm.team_id), list);
    }
    return {
      teams: rows.map((t) => ({
        id: String(t.id),
        name: String(t.name),
        description: String(t.description || ''),
        departmentId: t.department_id ? String(t.department_id) : null,
        leadId: t.lead_membership_id ? members.byMembership.get(String(t.lead_membership_id))?.profileId || null : null,
        memberIds: membersByTeam.get(String(t.id)) || [],
      })),
    } as T;
  }

  if (pathname === '/api/users/teams' && method === 'POST') {
    const members = await getMemberMap(client, workspaceId);
    const leadMem = typeof body.leadId === 'string' && body.leadId ? members.byProfile.get(body.leadId)?.membershipId || null : null;
    const { data, error } = await client
      .from('teams')
      .insert({
        workspace_id: workspaceId,
        name: String(body.name || '').trim(),
        description: String(body.description || '').trim(),
        department_id: body.departmentId || null,
        lead_membership_id: leadMem,
      })
      .select('id')
      .single();
    const team = assertData(data, error, 'Unable to create team.');
    const memberIds = Array.isArray(body.memberIds) ? body.memberIds.map(String) : [];
    const rows = memberIds
      .map((pid) => members.byProfile.get(pid)?.membershipId)
      .filter((mid): mid is string => Boolean(mid))
      .map((membership_id) => ({ workspace_id: workspaceId, team_id: team.id, membership_id, is_manager: membership_id === leadMem }));
    if (rows.length > 0) await client.from('team_members').insert(rows);
    return { team: { id: team.id } } as T;
  }

  const teamIdMatch = pathname.match(/^\/api\/users\/teams\/([^/]+)$/);
  if (teamIdMatch && method === 'PATCH') {
    const members = await getMemberMap(client, workspaceId);
    const leadMem = typeof body.leadId === 'string' && body.leadId ? members.byProfile.get(body.leadId)?.membershipId || null : null;
    const { error } = await client
      .from('teams')
      .update({
        name: String(body.name || '').trim(),
        description: String(body.description || '').trim(),
        department_id: body.departmentId || null,
        lead_membership_id: leadMem,
      })
      .eq('workspace_id', workspaceId)
      .eq('id', teamIdMatch[1]);
    if (error) throwPg(error, 'Unable to update team.');
    if (Array.isArray(body.memberIds)) {
      await client.from('team_members').delete().eq('workspace_id', workspaceId).eq('team_id', teamIdMatch[1]);
      const rows = body.memberIds
        .map((pid) => members.byProfile.get(String(pid))?.membershipId)
        .filter((mid): mid is string => Boolean(mid))
        .map((membership_id) => ({ workspace_id: workspaceId, team_id: teamIdMatch[1], membership_id, is_manager: membership_id === leadMem }));
      if (rows.length > 0) await client.from('team_members').insert(rows);
    }
    return { ok: true } as T;
  }
  if (teamIdMatch && method === 'DELETE') {
    const { error } = await client.from('teams').delete().eq('workspace_id', workspaceId).eq('id', teamIdMatch[1]);
    if (error) throwPg(error, 'Unable to delete team.');
    return { ok: true } as T;
  }

  if (pathname === '/api/users/invitations' && method === 'GET') {
    const [res, rolesRes, members] = await Promise.all([
      client.from('invitations').select('*').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(100),
      client.from('roles').select('id, name').eq('workspace_id', workspaceId),
      getMemberMap(client, workspaceId),
    ]);
    const rows = assertData(res.data, res.error, 'Unable to load invitations.');
    const roleNames = new Map((rolesRes.data || []).map((r) => [String(r.id), String(r.name)]));
    return {
      invitations: rows.map((i) => ({
        id: String(i.id),
        email: String(i.email),
        roleName: roleNames.get(String(i.role_id)) || 'Employee',
        designation: String(i.designation || ''),
        invitedByName: i.invited_by_membership_id ? members.byMembership.get(String(i.invited_by_membership_id))?.name || '' : '',
        status: String(i.status || 'pending'),
        expiresAt: String(i.expires_at),
        createdAt: String(i.created_at),
      })),
    } as T;
  }

  if (pathname === '/api/users/invitations' && method === 'POST') {
    const { data, error } = await client.rpc('create_invitation', {
      p_workspace_id: workspaceId,
      p_email: String(body.email || '').trim(),
      p_role_id: String(body.roleId || ''),
      p_department_id: body.departmentId || null,
      p_team_ids: Array.isArray(body.teamIds) ? body.teamIds.map(String) : [],
      p_designation: typeof body.designation === 'string' && body.designation.trim() ? body.designation.trim() : 'Team Member',
    });
    const inv = (assertData(data, error, 'Unable to create invitation.') || {}) as Record<string, unknown>;
    const token = String(inv.token || '');
    const invitePath = `/invite/${token}?tenant=${encodeURIComponent(slug)}`;
    const inviteUrl = `${window.location.origin}${invitePath}`;

    void invokeEdgeFunction(client, 'send-invitation-email', {
      workspaceId,
      email: String(inv.email || ''),
      workspaceName: String(inv.workspaceName || slug),
      roleName: String(inv.roleName || 'Member'),
      inviteUrl,
    }).catch(() => {});

    recordUsage(client, workspaceId, 'invitation.create');
    return {
      invitation: {
        id: String(inv.id),
        email: String(inv.email),
        roleName: String(inv.roleName || 'Member'),
        status: 'pending',
        expiresAt: String(inv.expiresAt || ''),
        createdAt: new Date().toISOString(),
      },
      invitePath,
    } as T;
  }

  const invIdMatch = pathname.match(/^\/api\/users\/invitations\/([^/]+)$/);
  if (invIdMatch && method === 'DELETE') {
    const { error } = await client
      .from('invitations')
      .update({ status: 'revoked' })
      .eq('workspace_id', workspaceId)
      .eq('id', invIdMatch[1]);
    if (error) throwPg(error, 'Unable to revoke invitation.');
    return { ok: true } as T;
  }

  // ---- Roles & Permission Simulator ----
  if (pathname === '/api/roles/catalog' && method === 'GET') {
    return { catalog: PERMISSION_CATALOG } as T;
  }
  if (pathname === '/api/roles' && method === 'GET') {
    return { roles: await loadRoles(client, workspaceId) } as T;
  }
  if (pathname === '/api/roles' && method === 'POST') {
    const { data, error } = await client.rpc('upsert_workspace_role', {
      p_workspace_id: workspaceId,
      p_role_id: null,
      p_name: String(body.name || '').trim(),
      p_description: String(body.description || '').trim(),
      p_permissions: Array.isArray(body.permissions) ? body.permissions.map(String) : [],
      p_rank: Number(body.rank ?? 40),
    });
    const res = (assertData(data, error, 'Unable to create role.') || {}) as Record<string, unknown>;
    const roles = await loadRoles(client, workspaceId);
    const created = roles.find((r) => r.id === String(res.id)) || roles[0];
    recordUsage(client, workspaceId, 'role.create');
    return { role: created } as T;
  }

  if (pathname === '/api/roles/simulate' && method === 'POST') {
    let perms: string[] = [];
    let label = 'Custom permission set';
    if (typeof body.roleId === 'string' && UUID_RE.test(body.roleId)) {
      const roles = await loadRoles(client, workspaceId);
      const found = roles.find((r) => r.id === body.roleId);
      if (found) {
        perms = found.permissions || [];
        label = found.name;
      }
    } else if (Array.isArray(body.permissions)) {
      perms = body.permissions.map(String);
    }

    const { data: st } = await client.from('workspace_settings').select('modules_enabled').eq('workspace_id', workspaceId).maybeSingle();
    const modules = { ...DEFAULT_MODULES_ENABLED, ...((st?.modules_enabled as Record<string, boolean>) || {}) };
    const sim = simulatePermissions(perms, modules);
    const permSet = new Set(perms);

    const groupedSummary: Record<string, { granted: number; total: number }> = {};
    for (const item of PERMISSION_CATALOG) {
      const g = groupedSummary[item.group] || { granted: 0, total: 0 };
      g.total += 1;
      if (permSet.has(item.key)) g.granted += 1;
      groupedSummary[item.group] = g;
    }

    const capabilities: Record<string, boolean> = {};
    for (const cap of sim.capabilities) {
      capabilities[cap.label] = cap.allowed;
    }

    const visibleNavigation = [...sim.visibleNavigation, ...sim.hiddenNavigation]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((n) => ({ key: n.key, label: n.label, allowed: n.visible }));

    return {
      label,
      simulation: {
        totalGranted: permSet.size,
        totalAvailable: ALL_PERMISSIONS.length,
        visibleNavigation,
        groupedSummary,
        capabilities,
      },
    } as T;
  }

  const roleDupMatch = pathname.match(/^\/api\/roles\/([^/]+)\/duplicate$/);
  if (roleDupMatch && method === 'POST') {
    const { data, error } = await client.rpc('duplicate_workspace_role', {
      p_workspace_id: workspaceId,
      p_role_id: roleDupMatch[1],
    });
    const res = (assertData(data, error, 'Unable to duplicate role.') || {}) as Record<string, unknown>;
    const roles = await loadRoles(client, workspaceId);
    return { role: roles.find((r) => r.id === String(res.id)) || roles[0] } as T;
  }

  const roleIdMatch = pathname.match(/^\/api\/roles\/([^/]+)$/);
  if (roleIdMatch && method === 'PATCH') {
    const { data, error } = await client.rpc('upsert_workspace_role', {
      p_workspace_id: workspaceId,
      p_role_id: roleIdMatch[1],
      p_name: String(body.name || '').trim(),
      p_description: String(body.description || '').trim(),
      p_permissions: Array.isArray(body.permissions) ? body.permissions.map(String) : [],
      p_rank: Number(body.rank ?? 40),
    });
    assertData(data, error, 'Unable to update role.');
    const roles = await loadRoles(client, workspaceId);
    return { role: roles.find((r) => r.id === roleIdMatch[1]) || roles[0] } as T;
  }
  if (roleIdMatch && method === 'DELETE') {
    const { error } = await client.rpc('delete_workspace_role', {
      p_workspace_id: workspaceId,
      p_role_id: roleIdMatch[1],
    });
    if (error) throwPg(error, 'Unable to delete role.');
    return { ok: true } as T;
  }

  // ---- Workforce Management ----
  if (pathname === '/api/workforce/my' && method === 'GET') {
    const me = await requireMyMembershipId(client, workspaceId);
    const year = new Date().getUTCFullYear();
    const today = new Date().toISOString().slice(0, 10);
    const [balRes, polRes, leaveRes, wfhRes, histRes, availRes, mrRes, rolesRes, members] = await Promise.all([
      client.from('leave_balances').select('*').eq('workspace_id', workspaceId).eq('membership_id', me.membershipId).eq('year', year).maybeSingle(),
      client.from('leave_policies').select('*').eq('workspace_id', workspaceId).maybeSingle(),
      client.from('leave_requests').select('*').eq('workspace_id', workspaceId).eq('membership_id', me.membershipId).order('created_at', { ascending: false }),
      client.from('wfh_requests').select('*').eq('workspace_id', workspaceId).eq('membership_id', me.membershipId).order('created_at', { ascending: false }),
      client.from('approval_history').select('*').eq('workspace_id', workspaceId).eq('subject_membership_id', me.membershipId).order('created_at', { ascending: false }).limit(50),
      client.from('employee_availability').select('status').eq('workspace_id', workspaceId).eq('membership_id', me.membershipId).eq('availability_date', today).maybeSingle(),
      client.from('membership_roles').select('membership_id, role_id').eq('workspace_id', workspaceId),
      client.from('roles').select('id, name, rank').eq('workspace_id', workspaceId),
      getMemberMap(client, workspaceId),
    ]);
    const bal = balRes.data;
    const pol = polRes.data;
    const myEntry = members.byMembership.get(me.membershipId);
    const roleMap = new Map((rolesRes.data || []).map((r) => [String(r.id), r]));
    const approvers: { id: string; name: string; roleName: string }[] = [];
    const seenApprover = new Set<string>();
    for (const mr of mrRes.data || []) {
      const mid = String(mr.membership_id);
      if (mid === me.membershipId || seenApprover.has(mid)) continue;
      const role = roleMap.get(String(mr.role_id));
      const entry = members.byMembership.get(mid);
      if (role && entry && entry.status === 'active' && Number(role.rank || 0) >= 60) {
        seenApprover.add(mid);
        approvers.push({ id: entry.profileId, name: entry.name, roleName: String(role.name) });
      }
    }

    const rawToday = availRes.data?.status;
    const todayStatus = rawToday === 'in_office' || rawToday === 'wfh' ? rawToday : null;

    return {
      balance: {
        year,
        annual: { total: Number(bal?.annual_total ?? pol?.annual_days ?? 18), used: Number(bal?.annual_used ?? 0) },
        sick: { total: Number(bal?.sick_total ?? pol?.sick_days ?? 10), used: Number(bal?.sick_used ?? 0) },
        casual: { total: Number(bal?.casual_total ?? pol?.casual_days ?? 8), used: Number(bal?.casual_used ?? 0) },
        emergency: { total: Number(bal?.emergency_total ?? pol?.emergency_days ?? 4), used: Number(bal?.emergency_used ?? 0) },
        other: { total: 0, used: 0 },
      },
      leaveRequests: (leaveRes.data || []).map((r) => ({
        id: String(r.id),
        kind: 'leave' as const,
        userId: me.profileId,
        userName: myEntry?.name || 'You',
        leaveType: String(r.leave_type),
        startDate: String(r.start_date),
        endDate: String(r.end_date),
        duration: String(r.duration || (Number(r.days) < 1 ? 'half_day_am' : 'full_day')),
        days: Number(r.days),
        reason: String(r.reason || ''),
        isSensitiveReason: Boolean(r.is_sensitive),
        attachmentId: r.attachment_id ? String(r.attachment_id) : null,
        status: String(r.status),
        decisionNote: String(r.decision_note || ''),
        decidedByName: r.decided_by_membership_id ? members.byMembership.get(String(r.decided_by_membership_id))?.name || '' : undefined,
        createdAt: String(r.created_at),
      })),
      wfhRequests: (wfhRes.data || []).map((r) => ({
        id: String(r.id),
        kind: 'wfh' as const,
        userId: me.profileId,
        userName: myEntry?.name || 'You',
        startDate: String(r.start_date),
        endDate: String(r.end_date),
        duration: String(r.duration || (Number(r.days) < 1 ? 'half_day_am' : 'full_day')),
        days: Number(r.days),
        reason: String(r.reason || ''),
        attachmentId: r.attachment_id ? String(r.attachment_id) : null,
        status: String(r.status),
        decisionNote: String(r.decision_note || ''),
        decidedByName: r.decided_by_membership_id ? members.byMembership.get(String(r.decided_by_membership_id))?.name || '' : undefined,
        createdAt: String(r.created_at),
      })),
      approvers,
      history: (histRes.data || []).map((h) => ({
        id: String(h.id),
        requestType: h.request_kind === 'wfh' ? 'wfh' : 'leave',
        requestId: String(h.request_id),
        actorName: members.byMembership.get(String(h.actor_membership_id))?.name || 'Member',
        action: String(h.action),
        note: String(h.note || ''),
        createdAt: String(h.created_at),
      })),
      todayStatus,
    } as T;
  }

  if (pathname === '/api/workforce/dashboard' && method === 'GET') {
    const [wfRes, members] = await Promise.all([
      client.rpc('get_workforce_dashboard', { p_workspace_id: workspaceId }),
      getMemberMap(client, workspaceId),
    ]);
    const raw = (assertData(wfRes.data, wfRes.error, 'Unable to load workforce dashboard.') || {}) as Record<string, unknown>;
    const s = (raw.summary || {}) as Record<string, unknown>;
    const avail = (Array.isArray(raw.availability) ? raw.availability : []) as Record<string, unknown>[];
    const mapReq = (r: Record<string, unknown>, fallbackKind: 'leave' | 'wfh') => ({
      id: String(r.id),
      kind: (r.kind === 'wfh' ? 'wfh' : r.kind === 'leave' ? 'leave' : fallbackKind) as 'leave' | 'wfh',
      userId: String(r.employeeId || ''),
      userName: String(r.employeeName || 'Member'),
      leaveType: r.leaveType ? String(r.leaveType) : undefined,
      startDate: String(r.startDate || ''),
      endDate: String(r.endDate || ''),
      duration: String(r.duration || 'full_day'),
      days: Number(r.days || 1),
      reason: r.reason ? String(r.reason) : undefined,
      isSensitiveReason: Boolean(r.isSensitive),
      reasonRedacted: Boolean(r.reasonRedacted),
      attachmentId: r.attachmentId ? String(r.attachmentId) : null,
      status: String(r.status || 'approved'),
      decisionNote: r.decisionNote ? String(r.decisionNote) : undefined,
      decidedByName: r.decidedByName ? String(r.decidedByName) : undefined,
      createdAt: String(r.createdAt || r.startDate || new Date().toISOString()),
    });

    return {
      summary: {
        totalScoped: avail.length,
        inOfficeToday: Number(s.inOfficeToday || 0),
        wfhToday: Number(s.wfhToday || 0),
        onLeaveToday: Number(s.onLeaveToday || 0),
        noLeaveScheduled: Number(s.unknownToday || 0),
        pendingLeave: Number(s.pendingLeave || 0),
        pendingWfh: Number(s.pendingWfh || 0),
      },
      availability: avail.map((a) => {
        const rawState = String(a.plannedState || 'unknown');
        const plannedState =
          rawState === 'on_leave' || rawState === 'wfh' || rawState === 'in_office' ? rawState : 'unknown_no_leave';
        const labels = normalizeWorkforceLabel(plannedState);
        const empId = String(a.employeeId || '');
        const signedAvatar = a.avatarPath ? members.byProfile.get(empId)?.avatarUrl : undefined;
        return {
          userId: empId,
          name: String(a.name || 'Member'),
          avatarUrl: signedAvatar || (a.avatarUrl ? String(a.avatarUrl) : undefined),
          designation: a.designation ? String(a.designation) : undefined,
          teams: a.departmentName ? [String(a.departmentName)] : [],
          openTasks: Number(a.openTasks || 0),
          plannedState,
          plannedLabel: labels.plannedLabel,
          attendanceVerification: labels.attendanceVerification,
          until: null,
        };
      }),
      upcomingLeave: ((Array.isArray(raw.upcomingLeave) ? raw.upcomingLeave : []) as Record<string, unknown>[]).map((r) => mapReq(r, 'leave')),
      leaveRequests: ((Array.isArray(raw.leaveRequests) ? raw.leaveRequests : []) as Record<string, unknown>[]).map((r) => mapReq(r, 'leave')),
      wfhRequests: ((Array.isArray(raw.wfhRequests) ? raw.wfhRequests : []) as Record<string, unknown>[]).map((r) => mapReq(r, 'wfh')),
      calendarEntries: Array.isArray(raw.calendarEntries) ? raw.calendarEntries : [],
      leavePolicy: raw.leavePolicy || null,
      canSeeSensitive: Boolean(raw.canSeeSensitive),
    } as T;
  }

  if (pathname === '/api/workforce/leave' && method === 'POST') {
    const { data, error } = await client.rpc('submit_leave_request', {
      p_workspace_id: workspaceId,
      p_leave_type: String(body.leaveType || 'annual'),
      p_start_date: String(body.startDate || ''),
      p_end_date: String(body.endDate || ''),
      p_reason: String(body.reason || ''),
      p_is_sensitive: Boolean(body.isSensitiveReason),
      p_attachment_id: typeof body.attachmentId === 'string' && UUID_RE.test(body.attachmentId) ? body.attachmentId : null,
      p_approver_profile_id: typeof body.approverId === 'string' && UUID_RE.test(body.approverId) ? body.approverId : null,
      p_duration: typeof body.duration === 'string' ? body.duration : 'full_day',
    });
    const id = assertData(data, error, 'Unable to submit leave request.');
    recordUsage(client, workspaceId, 'workforce.leave.submit');
    return { id } as T;
  }

  if (pathname === '/api/workforce/wfh' && method === 'POST') {
    const { data, error } = await client.rpc('submit_wfh_request', {
      p_workspace_id: workspaceId,
      p_start_date: String(body.startDate || ''),
      p_end_date: String(body.endDate || ''),
      p_reason: String(body.reason || ''),
      p_approver_profile_id: typeof body.approverId === 'string' && UUID_RE.test(body.approverId) ? body.approverId : null,
      p_duration: typeof body.duration === 'string' ? body.duration : 'full_day',
      p_attachment_id: typeof body.attachmentId === 'string' && UUID_RE.test(body.attachmentId) ? body.attachmentId : null,
    });
    const id = assertData(data, error, 'Unable to submit WFH request.');
    recordUsage(client, workspaceId, 'workforce.wfh.submit');
    return { id } as T;
  }

  if (pathname === '/api/workforce/availability' && method === 'POST') {
    const status = String(body.status || 'in_office');
    const { data, error } = await client.rpc('set_daily_availability', {
      p_workspace_id: workspaceId,
      p_status: status,
    });
    return assertData(data, error, 'Unable to update today status.') as T;
  }

  const wfCancelMatch = pathname.match(/^\/api\/workforce\/(leave|wfh)\/([^/]+)\/cancel$/);
  if (wfCancelMatch && method === 'POST') {
    const { error } = await client.rpc('cancel_workforce_request', {
      p_workspace_id: workspaceId,
      p_kind: wfCancelMatch[1],
      p_request_id: wfCancelMatch[2],
    });
    if (error) throwPg(error, 'Unable to cancel request.');
    return { ok: true } as T;
  }

  const wfDecideMatch = pathname.match(/^\/api\/workforce\/(leave|wfh)\/([^/]+)\/decision$/);
  if (wfDecideMatch && method === 'POST') {
    const { error } = await client.rpc('decide_workforce_request', {
      p_workspace_id: workspaceId,
      p_kind: wfDecideMatch[1],
      p_request_id: wfDecideMatch[2],
      p_decision: String(body.action || ''),
      p_note: String(body.note || ''),
    });
    if (error) throwPg(error, 'Unable to record decision.');
    recordUsage(client, workspaceId, 'workforce.decision');
    return { ok: true } as T;
  }

  // ---- Analytics ----
  if (pathname === '/api/analytics' && method === 'GET') {
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
    const [anRes, tasksRes, taRes, projRes, empRes, deptRes, usageRes, members] = await Promise.all([
      client.rpc('get_workspace_analytics', { p_workspace_id: workspaceId }),
      client.from('tasks').select('id, project_id, status').eq('workspace_id', workspaceId),
      client.from('task_assignments').select('task_id, membership_id').eq('workspace_id', workspaceId),
      client.from('projects').select('id, name, key').eq('workspace_id', workspaceId).eq('is_archived', false),
      client.from('employees').select('membership_id, department_id').eq('workspace_id', workspaceId),
      client.from('departments').select('id, name').eq('workspace_id', workspaceId),
      client.from('usage_events').select('quantity, occurred_at').eq('workspace_id', workspaceId).gte('occurred_at', monthStart).limit(2000),
      getMemberMap(client, workspaceId),
    ]);
    const raw = (assertData(anRes.data, anRes.error, 'Unable to load analytics.') || {}) as Record<string, unknown>;
    const tasksByStatus = ((Array.isArray(raw.tasksByStatus) ? raw.tasksByStatus : []) as Record<string, unknown>[]).map((s) => ({
      status: fromDbTaskStatus(String(s.status || 'todo')),
      count: Number(s.count || 0),
    }));
    const tasksByPriority = ((Array.isArray(raw.tasksByPriority) ? raw.tasksByPriority : []) as Record<string, unknown>[]).map((p) => ({
      priority: String(p.priority || 'medium'),
      count: Number(p.count || 0),
    }));
    const activityByDay = (Array.isArray(raw.activityByDay) ? raw.activityByDay : []) as Record<string, unknown>[];

    const openTaskIds = new Set((tasksRes.data || []).filter((t) => t.status !== 'completed').map((t) => String(t.id)));
    const workloadMap = new Map<string, number>();
    for (const a of taRes.data || []) {
      if (openTaskIds.has(String(a.task_id))) {
        const mid = String(a.membership_id);
        workloadMap.set(mid, (workloadMap.get(mid) || 0) + 1);
      }
    }
    const workload = Array.from(workloadMap.entries())
      .map(([mid, active]) => {
        const entry = members.byMembership.get(mid);
        return { userId: entry?.profileId || mid, name: entry?.name || 'Member', active };
      })
      .sort((a, b) => b.active - a.active)
      .slice(0, 12);

    const deptNames = new Map((deptRes.data || []).map((d) => [String(d.id), String(d.name)]));
    const deptCounts = new Map<string, number>();
    for (const e of empRes.data || []) {
      const m = members.byMembership.get(String(e.membership_id));
      if (m && m.status !== 'active') continue;
      const label = e.department_id ? deptNames.get(String(e.department_id)) || 'Unassigned' : 'Unassigned';
      deptCounts.set(label, (deptCounts.get(label) || 0) + 1);
    }

    const projStats = new Map<string, { total: number; completed: number }>();
    for (const t of tasksRes.data || []) {
      const pid = String(t.project_id);
      const cur = projStats.get(pid) || { total: 0, completed: 0 };
      cur.total += 1;
      if (t.status === 'completed') cur.completed += 1;
      projStats.set(pid, cur);
    }

    const usageMap = new Map<string, number>();
    for (const u of usageRes.data || []) {
      const day = String(u.occurred_at || '').slice(0, 10);
      if (day) usageMap.set(day, (usageMap.get(day) || 0) + Number(u.quantity || 1));
    }

    return {
      summary: (raw.summary && typeof raw.summary === 'object' ? raw.summary : {}),
      tasksByStatus,
      tasksByPriority,
      workload,
      messagesDaily: activityByDay.map((d) => ({ date: String(d.date || ''), count: Number(d.messages || 0) })),
      departments: Array.from(deptCounts.entries()).map(([name, count]) => ({ name, count })),
      projectProgress: (projRes.data || []).map((p) => {
        const s = projStats.get(String(p.id)) || { total: 0, completed: 0 };
        return {
          id: String(p.id),
          name: String(p.name),
          key: String(p.key),
          total: s.total,
          completed: s.completed,
          progress: s.total > 0 ? Math.round((s.completed / s.total) * 100) : 0,
        };
      }),
      usageDaily: Array.from(usageMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, units]) => ({ date, units })),
    } as T;
  }

  if (pathname === '/api/audit/security-events' && method === 'GET') {
    const page = Math.max(1, Number(params.get('page') || 1));
    const pageSize = Math.max(1, Math.min(100, Number(params.get('pageSize') || 30)));
    const severity = (params.get('severity') || '').trim().toLowerCase();
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    let query = client
      .from('security_events')
      .select('*', { count: 'exact' })
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (severity && severity !== 'all') query = query.eq('severity', severity);
    const [res, members] = await Promise.all([query, getMemberMap(client, workspaceId)]);
    const rows = assertData(res.data, res.error, 'Unable to load security events.');
    const total = res.count ?? rows.length;
    return {
      events: rows.map((e) => ({
        id: String(e.id),
        eventType: String(e.event_type || ''),
        severity: String(e.severity || 'info'),
        description: String(e.description || ''),
        actorEmail: e.actor_profile_id ? members.byProfile.get(String(e.actor_profile_id))?.email || '' : '',
        metadata: (e.metadata && typeof e.metadata === 'object' ? e.metadata : {}) as Record<string, unknown>,
        createdAt: String(e.created_at),
      })),
      total,
      page,
      pageSize,
      hasMore: from + rows.length < total,
    } as T;
  }

  // ---- Audit Logs ----
  if (pathname === '/api/audit' && method === 'GET') {
    const q = (params.get('q') || '').trim().toLowerCase();
    const outcomeFilter = params.get('outcome') || '';
    const categoryFilter = params.get('category') || '';
    const since7d = new Date(Date.now() - 7 * 86_400_000).toISOString();

    const { data, error } = await client
      .from('audit_logs')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(500);
    const rows = assertData(data, error, 'Unable to load audit logs.');

    let success7d = 0;
    let denied7d = 0;
    let failure7d = 0;
    let crossTenantBlocked = 0;
    for (const r of rows) {
      if (String(r.created_at) >= since7d) {
        if (r.outcome === 'success') success7d += 1;
        else if (r.outcome === 'denied') denied7d += 1;
        else if (r.outcome === 'failure') failure7d += 1;
      }
      if (String(r.action || '').includes('cross_tenant')) crossTenantBlocked += 1;
    }

    const mapped = rows
      .map((r) => ({
        id: String(r.id),
        event: String(r.action || ''),
        category: deriveAuditCategory(String(r.action || '')),
        outcome: (r.outcome === 'denied' || r.outcome === 'failure' ? r.outcome : 'success') as 'success' | 'denied' | 'failure',
        actorEmail: String(r.actor_email || ''),
        resourceType: String(r.resource_type || ''),
        resourceId: String(r.resource_id || ''),
        metadata: (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>,
        ip: '',
        createdAt: String(r.created_at),
      }))
      .filter((r) => (!outcomeFilter ? true : r.outcome === outcomeFilter))
      .filter((r) => (!categoryFilter ? true : r.category === categoryFilter))
      .filter((r) =>
        !q
          ? true
          : r.event.toLowerCase().includes(q) ||
            r.actorEmail.toLowerCase().includes(q) ||
            r.resourceType.toLowerCase().includes(q)
      );

    const total = mapped.length;
    const hasPageParam = params.has('page');
    const page = Math.max(1, Number(params.get('page') || 1));
    const pageSize = hasPageParam ? Math.max(1, Math.min(100, Number(params.get('pageSize') || 30))) : Math.max(total, 1);
    const logs = hasPageParam ? mapped.slice((page - 1) * pageSize, page * pageSize) : mapped;

    return {
      logs,
      total,
      page,
      pageSize,
      hasMore: hasPageParam && page * pageSize < total,
      summary: { success7d, denied7d, failure7d, crossTenantBlocked },
    } as T;
  }

  // ---- Billing ----
  if (pathname === '/api/billing/summary' && method === 'GET') {
    return (await computeBillingSummary(client, workspaceId)) as T;
  }
  if (pathname === '/api/billing/checkout' && method === 'POST') {
    const billingUrl = `${window.location.origin}/t/${slug}/billing`;
    return invokeEdgeFunction<T>(client, 'stripe-checkout', {
      workspaceId,
      planKey: typeof body.planKey === 'string' ? body.planKey : 'growth',
      returnUrl: `${billingUrl}?checkout=success`,
      cancelUrl: `${billingUrl}?checkout=cancelled`,
    });
  }
  if (pathname === '/api/billing/portal' && method === 'POST') {
    return invokeEdgeFunction<T>(client, 'stripe-portal', {
      workspaceId,
      returnUrl: `${window.location.origin}/t/${slug}/billing`,
    });
  }
  if (pathname === '/api/billing/cancel' && method === 'POST') {
    return invokeEdgeFunction<T>(client, 'stripe-cancel', { workspaceId });
  }
  if (pathname === '/api/billing/sync' && method === 'POST') {
    return invokeEdgeFunction<T>(client, 'sync-stripe-usage', { workspaceId });
  }

  throw new ApiError(`Unsupported route: ${method} ${pathname}`, 404);
}
