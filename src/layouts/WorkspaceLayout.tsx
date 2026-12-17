import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  BellOff,
  Calendar,
  CheckSquare,
  ChevronRight,
  CreditCard,
  FileText,
  FolderKanban,
  Hash,
  Home,
  Inbox,
  KeyRound,
  LayoutList,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  MessagesSquare,
  Moon,
  Palette,
  Plus,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  User,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { Avatar, BrandMark, cn, initialsOf, Modal } from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useSocket } from '../context/SocketContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, setApiAuth } from '../services/api.ts';
import { BrandSidebarSurface } from '../themes/BrandTheme.tsx';
import type { NotificationItem } from '../types/index.ts';

interface NavGroup {
  label: string;
  items: { to: string; label: string; icon: React.ComponentType<{ className?: string }>; visible: boolean }[];
}

export const WorkspaceLayout: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    workspace,
    role,
    branding,
    workspaces,
    accessToken,
    tenantEpoch,
    themeMode,
    toggleTheme,
    can,
    canAny,
    isModuleOn,
    switchWorkspace,
    logout,
  } = useAuth();
  const { socket } = useSocket();
  const { pushToast } = useToast();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<{
    channels: { id: string; name: string; type: string }[];
    projects: { id: string; name: string; key: string }[];
    tasks: { id: string; key: string; title: string; projectId: string }[];
    people: { id: string; name: string; roleName: string }[];
    teams: { id: string; name: string; description?: string }[];
    departments: { id: string; name: string; description?: string }[];
    announcements: { id: string; title: string; priority: string }[];
    messages: { id: string; channelId: string; authorName: string; content: string }[];
    files: { id: string; name: string; scopeType: string }[];
  } | null>(null);

  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [channelsQuick, setChannelsQuick] = useState<{ id: string; name: string; type: string; unreadCount: number; isMuted?: boolean }[]>([]);
  const [switching, setSwitching] = useState(false);
  const switchingToRef = useRef<string | null>(null);

  const base = `/t/${workspace?.slug || slug || ''}`;

  // Sync API tenant slug when URL matches active workspace; auto-switch if user owns membership in target slug
  useEffect(() => {
    if (!slug || !workspace || !accessToken) return;
    if (switchingToRef.current) {
      if (slug === switchingToRef.current && workspace.slug === switchingToRef.current) {
        switchingToRef.current = null;
        setApiAuth(accessToken, workspace.slug, workspace.id);
      }
      return;
    }
    if (workspace.slug !== slug) {
      const hasMembership = workspaces.some((w) => w.slug === slug);
      if (hasMembership) {
        switchWorkspace(slug).catch(() => navigate(`/t/${slug}/login`, { replace: true }));
      } else {
        navigate(`/t/${workspace.slug}/overview`, { replace: true });
      }
    } else {
      setApiAuth(accessToken, workspace.slug, workspace.id);
    }
  }, [slug, workspace, workspaces, accessToken, switchWorkspace, navigate]);

  const chromeReqRef = useRef(0);

  const loadChrome = useCallback(async () => {
    const reqId = ++chromeReqRef.current;
    const expectedSlug = workspace?.slug;
    if (!expectedSlug || !accessToken) return;
    try {
      const notifRes = await apiRequest<{ notifications: NotificationItem[]; unreadCount: number }>('/api/tenants/notifications', {
        tenantSlug: expectedSlug,
      });
      if (chromeReqRef.current !== reqId) return;
      setNotifications(notifRes.notifications || []);
      setUnreadCount(notifRes.unreadCount || 0);
    } catch {
      if (chromeReqRef.current !== reqId) return;
      setNotifications([]);
      setUnreadCount(0);
    }
    if (can('channels.view') && isModuleOn('channels')) {
      try {
        const chRes = await apiRequest<{ channels: { id: string; name: string; type: string; unreadCount: number; isMuted?: boolean }[] }>('/api/chat/channels', {
          tenantSlug: expectedSlug,
        });
        if (chromeReqRef.current !== reqId) return;
        setChannelsQuick((chRes.channels || []).slice(0, 6));
      } catch {
        if (chromeReqRef.current !== reqId) return;
        setChannelsQuick([]);
      }
    } else {
      setChannelsQuick([]);
    }
  }, [workspace?.slug, accessToken, can, isModuleOn]);

  useEffect(() => {
    // Wipe prior tenant chrome immediately before loading the newly active workspace.
    chromeReqRef.current += 1;
    setChannelsQuick([]);
    setNotifications([]);
    setUnreadCount(0);
    setSearchResults(null);
    setSearchQuery('');
    setSearchOpen(false);
    setNotifOpen(false);
    setProfileOpen(false);
    void loadChrome();
  }, [loadChrome, tenantEpoch, workspace?.slug]);

  useEffect(() => {
    if (!socket) return;
    const onNotif = (n: NotificationItem) => {
      setNotifications((prev) => [n, ...prev.filter((x) => x.id !== n.id)].slice(0, 40));
      setUnreadCount((c) => c + 1);
      pushToast({ kind: 'info', title: n.title, description: n.body });
    };
    const onChannelCreated = () => void loadChrome();
    socket.on('notification:new', onNotif);
    socket.on('channel:created', onChannelCreated);
    return () => {
      socket.off('notification:new', onNotif);
      socket.off('channel:created', onChannelCreated);
    };
  }, [socket, pushToast, loadChrome]);

  // Cmd/Ctrl+K global search shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!searchOpen || searchQuery.trim().length < 2) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await apiRequest<typeof searchResults>(`/api/tenants/search?q=${encodeURIComponent(searchQuery.trim())}`);
        setSearchResults(res);
      } catch {
        setSearchResults(null);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [searchOpen, searchQuery]);

  const navGroups: NavGroup[] = useMemo(
    () => [
      {
        label: 'Workspace',
        items: [
          { to: `${base}/overview`, label: 'Overview', icon: Home, visible: can('workspace.view') },
          { to: `${base}/announcements`, label: 'Announcements', icon: Megaphone, visible: isModuleOn('announcements') && can('workspace.view') },
          { to: `${base}/calendar`, label: 'Calendar', icon: Calendar, visible: isModuleOn('calendar') && can('workspace.view') },
          { to: `${base}/files`, label: 'Shared files', icon: FileText, visible: isModuleOn('files') && canAny('files.download', 'files.upload') },
        ],
      },
      {
        label: 'Communication',
        items: [
          { to: `${base}/channels`, label: 'Channels', icon: Hash, visible: isModuleOn('channels') && can('channels.view') },
          { to: `${base}/direct-messages`, label: 'Direct messages', icon: MessageSquare, visible: isModuleOn('direct_messages') && can('direct_messages.send') },
          { to: `${base}/threads`, label: 'Threads', icon: MessagesSquare, visible: isModuleOn('channels') && can('channels.view') },
        ],
      },
      {
        label: 'Delivery',
        items: [
          { to: `${base}/projects`, label: 'Projects', icon: FolderKanban, visible: isModuleOn('projects') && can('projects.view') },
          { to: `${base}/my-tasks`, label: 'My tasks', icon: CheckSquare, visible: isModuleOn('projects') && can('tasks.view') },
          { to: `${base}/team-tasks`, label: 'Team tasks', icon: LayoutList, visible: isModuleOn('projects') && canAny('tasks.assign', 'tasks.edit', 'tasks.approve') },
        ],
      },
      {
        label: 'People',
        items: [
          { to: `${base}/directory`, label: 'Directory', icon: Users, visible: can('users.view') },
          { to: `${base}/teams`, label: 'Teams', icon: Users, visible: can('users.view') },
          { to: `${base}/my-requests`, label: 'My requests', icon: Inbox, visible: isModuleOn('workforce') && canAny('leave.view.own', 'wfh.view.own') },
          { to: `${base}/workforce`, label: 'Workforce', icon: UserCheck, visible: isModuleOn('workforce') && can('workforce.view') },
        ],
      },
      {
        label: 'Governance',
        items: [
          { to: `${base}/analytics`, label: 'Analytics', icon: BarChart3, visible: isModuleOn('analytics') && can('analytics.view') },
          { to: `${base}/roles`, label: 'Roles & permissions', icon: KeyRound, visible: canAny('roles.create', 'roles.edit', 'permissions.manage') },
          { to: `${base}/permission-simulator`, label: 'Permission simulator', icon: SlidersHorizontal, visible: canAny('roles.create', 'roles.edit', 'roles.assign', 'permissions.manage') },
          { to: `${base}/branding`, label: 'Branding studio', icon: Palette, visible: isModuleOn('branding') && can('branding.edit') },
          { to: `${base}/security`, label: 'Security center', icon: Shield, visible: isModuleOn('security') && can('audit.view') },
          { to: `${base}/billing`, label: 'Billing & usage', icon: CreditCard, visible: isModuleOn('billing') && can('billing.view') },
          { to: `${base}/settings`, label: 'Company settings', icon: Settings, visible: canAny('settings.manage', 'workspace.manage') },
        ],
      },
    ],
    [base, can, canAny, isModuleOn]
  );

  const breadcrumbs = useMemo(() => {
    const rel = location.pathname.replace(base, '').split('/').filter(Boolean);
    const labelMap: Record<string, string> = {
      overview: 'Overview',
      channels: 'Channels',
      'direct-messages': 'Direct messages',
      threads: 'Threads',
      projects: 'Projects',
      'my-tasks': 'My tasks',
      'team-tasks': 'Team tasks',
      calendar: 'Calendar',
      files: 'Shared files',
      announcements: 'Announcements',
      directory: 'Directory',
      teams: 'Teams',
      'my-requests': 'My requests',
      workforce: 'Workforce',
      analytics: 'Analytics',
      roles: 'Roles & permissions',
      'permission-simulator': 'Permission simulator',
      branding: 'Branding studio',
      security: 'Security center',
      billing: 'Billing & usage',
      settings: 'Company settings',
      profile: 'Profile',
    };
    return rel.slice(0, 2).map((seg, idx) => ({
      label: labelMap[seg] || (seg.length >= 24 ? 'Detail' : seg),
      to: `${base}/${rel.slice(0, idx + 1).join('/')}`,
    }));
  }, [location.pathname, base]);

  const handleSwitch = async (targetSlug: string) => {
    if (targetSlug === workspace?.slug || switching) return;
    setSwitching(true);
    switchingToRef.current = targetSlug;
    chromeReqRef.current += 1;
    setChannelsQuick([]);
    setNotifications([]);
    setUnreadCount(0);
    setSearchResults(null);
    try {
      const switched = await switchWorkspace(targetSlug);
      pushToast({ kind: 'success', title: `Switched to ${switched.workspace?.name || targetSlug}`, description: 'Previous workspace state and realtime channels cleared.' });
      navigate(`/t/${targetSlug}/overview`, { replace: true });
      setMobileOpen(false);
    } catch (err) {
      switchingToRef.current = null;
      pushToast({ kind: 'error', title: 'Unable to switch workspace', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSwitching(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const markRead = async (id: string, link?: string) => {
    const wasUnread = notifications.some((n) => n.id === id && !n.isRead);
    if (wasUnread) {
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
      await apiRequest(`/api/tenants/notifications/${id}/read`, { method: 'POST' }).catch(() => {});
    }
    setNotifOpen(false);
    if (link) navigate(link.startsWith('/t/') || link.startsWith('/admin') ? link : `${base}${link.startsWith('/') ? link : `/${link}`}`);
  };

  const markAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
    await apiRequest('/api/tenants/notifications/read-all', { method: 'POST' }).catch(() => {});
  };

  const sidebarContent = (
    <div className="flex h-full min-h-0">
      {/* Far-left Workspace Switcher Rail */}
      <div className="flex w-14 shrink-0 flex-col items-center justify-between border-r border-white/10 bg-panel py-3">
        <div className="flex flex-col items-center gap-2.5">
          {workspaces.map((ws) => {
            const active = ws.slug === workspace?.slug;
            return (
              <button
                key={ws.tenantId}
                type="button"
                disabled={switching}
                onClick={() => void handleSwitch(ws.slug)}
                title={`${ws.name} (${ws.roleName})`}
                aria-label={`Switch to ${ws.name}`}
                className={cn(
                  'flex h-9 w-9 items-center justify-center rounded-lg text-xs font-semibold transition-all',
                  active
                    ? 'bg-[var(--brand-primary)] text-[var(--brand-primary-fg)] ring-2 ring-white/80 ring-offset-2 ring-offset-panel'
                    : 'bg-white/10 text-muted hover:bg-white/20 hover:text-ivory'
                )}
              >
                {initialsOf(ws.name)}
              </button>
            );
          })}
          <Link
            to="/register"
            title="Create new workspace"
            aria-label="Create new workspace"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-dashed border-white/25 text-muted transition-colors hover:border-white/50 hover:text-ivory"
          >
            <Plus className="h-4 w-4" />
          </Link>
        </div>

        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            title={themeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle light or dark mode"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-white/10 hover:text-ivory"
          >
            {themeMode === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Primary Tenant Sidebar */}
      <BrandSidebarSurface className="flex w-60 flex-col border-r border-white/10 text-[var(--brand-sidebar-fg)]">
        <div className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4">
          <Link to={`${base}/overview`} className="flex min-w-0 items-center gap-2.5">
            <BrandMark size={24} logoUrl={branding?.logoUrl || branding?.iconUrl} name={branding?.companyName || workspace?.name} />
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold text-[var(--brand-sidebar-fg)]">{branding?.companyName || workspace?.name}</p>
              <p className="truncate font-mono text-[11px] text-[var(--brand-sidebar-fg)]/70">{workspace?.slug}.tenantos</p>
            </div>
          </Link>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
            className="rounded p-1 text-[var(--brand-sidebar-fg)]/70 hover:text-[var(--brand-sidebar-fg)] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav aria-label="Workspace navigation" className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
          {navGroups.map((group) => {
            const visibleItems = group.items.filter((i) => i.visible);
            if (visibleItems.length === 0) return null;
            return (
              <div key={group.label}>
                <p className="mb-1.5 px-2.5 text-[11px] font-medium text-[var(--brand-sidebar-fg)]/70">{group.label}</p>
                <div className="space-y-0.5">
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    return (
                      <NavLink
                        key={item.to}
                        to={item.to}
                        onClick={() => setMobileOpen(false)}
                        className={({ isActive }) =>
                          cn(
                            'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                            isActive
                              ? 'bg-white/12 text-[var(--brand-sidebar-fg)]'
                              : 'text-[var(--brand-sidebar-fg)]/70/85 hover:bg-white/6 hover:text-[var(--brand-sidebar-fg)]'
                          )
                        }
                      >
                        <Icon className="h-4 w-4 shrink-0 opacity-80" />
                        <span className="truncate">{item.label}</span>
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {channelsQuick.length > 0 && (
            <div>
              <p className="mb-1.5 px-2.5 text-[11px] font-medium text-[var(--brand-sidebar-fg)]/70">Quick channels</p>
              <div className="space-y-0.5">
                {channelsQuick.map((ch) => (
                  <NavLink
                    key={ch.id}
                    to={`${base}/channels/${ch.id}`}
                    onClick={() => setMobileOpen(false)}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center justify-between gap-2 rounded-md px-2.5 py-1 text-xs transition-colors',
                        isActive ? 'bg-white/12 text-[var(--brand-sidebar-fg)]' : 'text-[var(--brand-sidebar-fg)]/70 hover:bg-white/6 hover:text-[var(--brand-sidebar-fg)]'
                      )
                    }
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {ch.type === 'private' ? (
                        <Lock className="h-3 w-3 shrink-0 text-slate-500" />
                      ) : (
                        <Hash className="h-3 w-3 shrink-0 text-slate-500" />
                      )}
                      <span className="truncate">{ch.name}</span>
                    </span>
                    {ch.isMuted ? (
                      <BellOff className="h-3 w-3 shrink-0 text-slate-500" aria-label="Muted" />
                    ) : ch.unreadCount > 0 ? (
                      <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--brand-primary)]">
                        {ch.unreadCount}
                      </span>
                    ) : null}
                  </NavLink>
                ))}
              </div>
            </div>
          )}
        </nav>

        <div className="shrink-0 space-y-1 border-t border-white/10 p-2.5">
          {user?.canAccessSuperAdmin && (
            <Link
              to="/admin/login"
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-[var(--brand-sidebar-fg)]/70 hover:bg-white/8 hover:text-[var(--brand-sidebar-fg)]"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Platform console</span>
            </Link>
          )}
        </div>
      </BrandSidebarSurface>
    </div>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-ivory text-ink dark:bg-ink dark:text-ivory">
      {/* Desktop Sidebar */}
      <div className="hidden h-full shrink-0 lg:flex">{sidebarContent}</div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-slate-950/70 lg:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileOpen(false);
          }}
        >
          <div className="h-full">{sidebarContent}</div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Header Bar */}
        <header className="flex h-13 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 dark:border-slate-800/80 dark:bg-panel">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden dark:text-muted dark:hover:bg-slate-800"
            >
              <Menu className="h-5 w-5" />
            </button>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
              <Link to={`${base}/overview`} className="truncate font-medium text-slate-600 hover:text-slate-900 dark:text-muted dark:hover:text-ivory">
                {branding?.companyName || workspace?.name}
              </Link>
              {breadcrumbs.map((bc) => (
                <React.Fragment key={bc.to}>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
                  <Link to={bc.to} className="truncate font-medium text-slate-900 dark:text-ivory">
                    {bc.label}
                  </Link>
                </React.Fragment>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-500 transition-colors hover:border-slate-300 hover:text-slate-800 dark:border-slate-800 dark:bg-ink dark:text-muted dark:hover:border-slate-700 dark:hover:text-ivory"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search workspace</span>
              <kbd className="hidden rounded border border-slate-300 px-1 font-mono text-[10px] sm:inline dark:border-slate-700">⌘K</kbd>
            </button>

            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((v) => !v);
                  setProfileOpen(false);
                }}
                aria-label="Notifications"
                className="relative flex h-9 w-9 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 dark:text-muted dark:hover:bg-slate-800"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute right-1.5 top-1.5 font-mono text-[10px] font-bold leading-none text-[var(--brand-link)]">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl z-40 dark:border-slate-800 dark:bg-panel">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
                    <span className="text-xs font-semibold">Notifications</span>
                    <div className="flex items-center gap-3">
                      <Link
                        to={`${base}/profile#notifications`}
                        onClick={() => setNotifOpen(false)}
                        className="text-xs text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-ivory"
                      >
                        Preferences
                      </Link>
                      {unreadCount > 0 && (
                        <button type="button" onClick={() => void markAllRead()} className="text-xs text-[var(--brand-link)] hover:underline">
                          Mark all read
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/70">
                    {notifications.length === 0 ? (
                      <p className="px-4 py-8 text-center text-xs text-slate-500">No notifications yet.</p>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => void markRead(n.id, n.link)}
                          className={cn(
                            'block w-full px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50',
                            !n.isRead && 'bg-bronze/40 dark:bg-champagne/5'
                          )}
                        >
                          <p className="text-xs font-medium text-slate-900 dark:text-ivory">{n.title}</p>
                          {n.body && <p className="mt-0.5 line-clamp-2 text-xs text-slate-500 dark:text-muted">{n.body}</p>}
                          <p className="mt-1 font-mono text-[10px] text-muted">{n.type} · {new Date(n.createdAt).toLocaleDateString()}</p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Profile dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((v) => !v);
                  setNotifOpen(false);
                }}
                aria-label="Account menu"
                className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Avatar name={user?.name || 'User'} src={user?.avatarUrl} size="sm" />
                <span className="hidden max-w-[140px] truncate text-left text-xs md:block">
                  <span className="block truncate font-medium text-slate-900 dark:text-ivory">{user?.name}</span>
                  <span className="block truncate text-[11px] text-slate-500 dark:text-muted">{role?.name}</span>
                </span>
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-60 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-xl z-40 dark:border-slate-800 dark:bg-panel">
                  <div className="border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
                    <p className="truncate text-xs font-semibold text-slate-900 dark:text-ivory">{user?.name}</p>
                    <p className="truncate text-[11px] text-slate-500 dark:text-muted">{user?.email}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-muted">{role?.name} · {workspace?.name}</p>
                  </div>
                  <Link
                    to={`${base}/profile`}
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center gap-2 px-3.5 py-2 text-xs text-slate-700 hover:bg-slate-50 dark:text-ivory dark:hover:bg-slate-800/60"
                  >
                    <User className="h-3.5 w-3.5" />
                    Personal profile
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      toggleTheme();
                      setProfileOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 dark:text-ivory dark:hover:bg-slate-800/60"
                  >
                    {themeMode === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    {themeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  </button>
                  {workspaces.length > 1 && (
                    <div className="border-t border-slate-200 py-1 dark:border-slate-800">
                      <p className="px-3.5 py-1 text-[10px] font-medium text-muted">Switch workspace</p>
                      {workspaces.map((ws) => (
                        <button
                          key={ws.tenantId}
                          type="button"
                          onClick={() => {
                            setProfileOpen(false);
                            void handleSwitch(ws.slug);
                          }}
                          className="flex w-full items-center justify-between px-3.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50 dark:text-ivory dark:hover:bg-slate-800/60"
                        >
                          <span className="truncate">{ws.name}</span>
                          <span className="text-[11px] text-muted">{ws.roleName}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="border-t border-slate-200 pt-1 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Viewport — keyed by tenantEpoch so switching workspace wipes all stale React state */}
        <main key={tenantEpoch} className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {!switching && (!slug || workspace?.slug === slug) ? <Outlet /> : null}
        </main>
      </div>

      {/* Global Permission-Aware Search Modal */}
      <Modal
        open={searchOpen}
        title="Search workspace"
        description="Results are filtered to your current tenant and active role permissions."
        onClose={() => setSearchOpen(false)}
        maxWidth="max-w-xl"
      >
        <input
          type="search"
          autoFocus
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search channels, projects, tasks, people, teams, departments, announcements, messages, files..."
          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-ink dark:text-ivory"
        />
        <div className="mt-4 max-h-96 space-y-4 overflow-y-auto text-sm">
          {searchQuery.trim().length < 2 && (
            <p className="py-6 text-center text-xs text-slate-500">Type at least 2 characters to search.</p>
          )}
          {searchResults && (
            <>
              {[
                { label: 'Channels', items: (searchResults.channels || []).map((c) => ({ id: c.id, title: `#${c.name}`, meta: c.type, to: `${base}/channels/${c.id}` })) },
                { label: 'Projects', items: (searchResults.projects || []).map((p) => ({ id: p.id, title: `${p.key} · ${p.name}`, meta: 'Project', to: `${base}/projects/${p.id}` })) },
                { label: 'Tasks', items: (searchResults.tasks || []).map((t) => ({ id: t.id, title: `${t.key} · ${t.title}`, meta: 'Task', to: `${base}/projects/${t.projectId}` })) },
                { label: 'People', items: (searchResults.people || []).map((p) => ({ id: p.id, title: p.name, meta: p.roleName, to: `${base}/directory` })) },
                { label: 'Teams', items: (searchResults.teams || []).map((t) => ({ id: t.id, title: t.name, meta: t.description || 'Team', to: `${base}/teams` })) },
                { label: 'Departments', items: (searchResults.departments || []).map((d) => ({ id: d.id, title: d.name, meta: d.description || 'Department', to: `${base}/teams` })) },
                { label: 'Announcements', items: (searchResults.announcements || []).map((a) => ({ id: a.id, title: a.title, meta: a.priority, to: `${base}/announcements` })) },
                { label: 'Messages', items: (searchResults.messages || []).map((m) => ({ id: m.id, title: m.authorName, meta: m.content, to: `${base}/channels/${m.channelId}` })) },
                { label: 'Files', items: (searchResults.files || []).map((f) => ({ id: f.id, title: f.name, meta: f.scopeType, to: `${base}/files` })) },
              ].map((group) =>
                group.items.length > 0 ? (
                  <div key={group.label}>
                    <p className="mb-1 text-xs font-medium text-slate-500">{group.label}</p>
                    <div className="divide-y divide-slate-100 rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                      {group.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setSearchOpen(false);
                            setSearchQuery('');
                            navigate(item.to);
                          }}
                          className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60"
                        >
                          <span className="truncate font-medium text-slate-900 dark:text-ivory">{item.title}</span>
                          <span className="truncate text-xs text-slate-500">{item.meta}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null
              )}
              {Object.values(searchResults).every((arr) => arr.length === 0) && (
                <p className="py-6 text-center text-xs text-slate-500">No permitted matches found for “{searchQuery}”.</p>
              )}
            </>
          )}
        </div>
      </Modal>
    </div>
  );
};
