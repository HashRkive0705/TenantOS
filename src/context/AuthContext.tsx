import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase.ts';
import { detectSubdomainSlug, loadWorkspaceSession, setApiAuth } from '../services/supabaseApi.ts';
import type {
  RoleSummary,
  SessionPayload,
  TenantBranding,
  UserProfileSummary,
  WorkspaceMembershipItem,
  WorkspaceSummary,
} from '../types/index.ts';

interface AuthContextValue {
  loading: boolean;
  configured: boolean;
  accessToken: string | null;
  user: UserProfileSummary | null;
  workspace: WorkspaceSummary | null;
  role: RoleSummary | null;
  permissions: string[];
  branding: TenantBranding | null;
  workspaces: WorkspaceMembershipItem[];
  tenantEpoch: number;
  themeMode: 'dark' | 'light';
  toggleTheme: () => void;
  setThemeMode: (mode: 'dark' | 'light') => void;
  can: (permission: string) => boolean;
  canAny: (...permissions: string[]) => boolean;
  isModuleOn: (key: string) => boolean;
  applySession: (payload: SessionPayload, clearCache?: boolean) => void;
  setBranding: (b: TenantBranding | null) => void;
  setPublicBranding: (b: TenantBranding | null) => void;
  effectiveBranding: TenantBranding | null;
  refreshSession: () => Promise<string | null>;
  reloadMe: () => Promise<void>;
  switchWorkspace: (tenantSlug: string) => Promise<SessionPayload>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function extractPathSlug(): string | null {
  const m = window.location.pathname.match(/^\/t\/([a-z0-9-]+)/i);
  return m ? m[1].toLowerCase() : null;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState(true);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfileSummary | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [role, setRole] = useState<RoleSummary | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [branding, setBranding] = useState<TenantBranding | null>(null);
  const [publicBranding, setPublicBranding] = useState<TenantBranding | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceMembershipItem[]>([]);
  const [tenantEpoch, setTenantEpoch] = useState(0);
  const [themeMode, setThemeModeState] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem('tenantos_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore storage errors
    }
    return 'dark';
  });

  const activeSlugRef = useRef<string | null>(null);
  const refreshPromiseRef = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (themeMode === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('tenantos_theme', themeMode);
    } catch {
      // ignore
    }
  }, [themeMode]);

  const setThemeMode = useCallback((mode: 'dark' | 'light') => setThemeModeState(mode), []);
  const toggleTheme = useCallback(() => setThemeModeState((m) => (m === 'dark' ? 'light' : 'dark')), []);

  const clearSessionState = useCallback(() => {
    activeSlugRef.current = null;
    setApiAuth(null, null);
    setAccessToken(null);
    setUser(null);
    setWorkspace(null);
    setRole(null);
    setPermissions([]);
    setBranding(null);
    setWorkspaces([]);
    setTenantEpoch((e) => e + 1);
  }, []);

  const applySession = useCallback((payload: SessionPayload, clearCache = false) => {
    const slug = payload.workspace?.slug || null;
    activeSlugRef.current = slug;
    if (payload.accessToken !== undefined) {
      setAccessToken(payload.accessToken || null);
      setApiAuth(payload.accessToken || null, slug, payload.workspace?.id || null);
    } else {
      setApiAuth(undefined, slug, payload.workspace?.id || null);
    }
    setUser(payload.user);
    setWorkspace(payload.workspace);
    setRole(payload.role);
    setPermissions(payload.permissions || []);
    setBranding(payload.branding);
    setWorkspaces(payload.workspaces || []);
    if (clearCache) {
      setTenantEpoch((e) => e + 1);
    }
  }, []);

  const refreshSession = useCallback(async (): Promise<string | null> => {
    if (!supabase) {
      clearSessionState();
      return null;
    }
    if (refreshPromiseRef.current) return refreshPromiseRef.current;

    const p = (async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session) {
          clearSessionState();
          return null;
        }
        const token = data.session.access_token;
        const preferredSlug = activeSlugRef.current || extractPathSlug() || detectSubdomainSlug() || undefined;
        let payload: SessionPayload | null = null;
        try {
          payload = await loadWorkspaceSession(preferredSlug);
        } catch {
          // If the slug in the URL isn't accessible to this user, load default memberships/Super Admin profile
          payload = await loadWorkspaceSession(undefined).catch(() => null);
        }
        if (payload && payload.user) {
          applySession({ ...payload, accessToken: token });
          return token;
        }
        clearSessionState();
        return null;
      } catch {
        clearSessionState();
        return null;
      } finally {
        refreshPromiseRef.current = null;
      }
    })();

    refreshPromiseRef.current = p;
    return p;
  }, [applySession, clearSessionState]);

  const reloadMe = useCallback(async () => {
    if (!supabase) return;
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) return;
      const payload = await loadWorkspaceSession(activeSlugRef.current || workspace?.slug || undefined);
      if (payload) {
        applySession({ ...payload, accessToken: data.session.access_token });
      }
    } catch {
      // ignore if session expired
    }
  }, [applySession, workspace?.slug]);

  const switchWorkspace = useCallback(
  async (tenantSlug: string): Promise<SessionPayload> => {
    const clean = tenantSlug.trim().toLowerCase();

    // Normal company users cannot switch to another workspace.
    // Platform Super Admin access remains available.
    if (
      !user?.canAccessSuperAdmin &&
      workspace &&
      clean !== workspace.slug
    ) {
      throw new Error('You are not allowed to switch company workspaces.');
    }

    const payload = await loadWorkspaceSession(clean);

    if (!payload || !payload.workspace) {
      throw new Error('Workspace not found or access denied.');
    }

    const token = supabase
      ? (await supabase.auth.getSession()).data.session?.access_token
      : undefined;

    const merged = {
      ...payload,
      accessToken: token || accessToken || undefined,
    };

    applySession(merged, true);
    return merged;
  },
  [accessToken, applySession, user?.canAccessSuperAdmin, workspace?.slug]
);

  const logout = useCallback(async () => {
    try {
      if (supabase) {
        await supabase.auth.signOut();
      }
    } catch {
      // ignore
    } finally {
      clearSessionState();
    }
  }, [clearSessionState]);

  useEffect(() => {
    let active = true;
    refreshSession().finally(() => {
      if (active) setLoading(false);
    });

    if (!supabase) return () => { active = false; };

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT' || !session) {
        clearSessionState();
      } else if (event === 'TOKEN_REFRESHED' && session.access_token) {
        setAccessToken(session.access_token);
        setApiAuth(session.access_token, activeSlugRef.current, workspace?.id || null);
      }
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [clearSessionState, refreshSession, workspace?.id]);

  const permSet = useMemo(() => new Set(permissions), [permissions]);
  const can = useCallback((p: string) => permSet.has(p), [permSet]);
  const canAny = useCallback((...ps: string[]) => ps.some((p) => permSet.has(p)), [permSet]);
  const isModuleOn = useCallback(
    (key: string) => {
      if (!workspace?.modulesEnabled) return true;
      return workspace.modulesEnabled[key] !== false;
    },
    [workspace?.modulesEnabled]
  );

  const effectiveBranding = workspace ? branding : publicBranding;

  return (
    <AuthContext.Provider
      value={{
        loading,
        configured: isSupabaseConfigured,
        accessToken,
        user,
        workspace,
        role,
        permissions,
        branding,
        workspaces,
        tenantEpoch,
        themeMode,
        toggleTheme,
        setThemeMode,
        can,
        canAny,
        isModuleOn,
        applySession,
        setBranding,
        setPublicBranding,
        effectiveBranding,
        refreshSession,
        reloadMe,
        switchWorkspace,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
