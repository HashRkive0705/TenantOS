import React from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { SocketProvider } from './context/SocketContext.tsx';
import { ToastProvider } from './context/ToastContext.tsx';
import { WorkspaceLayout } from './layouts/WorkspaceLayout.tsx';
import { AcceptInvitePage, PasswordResetPage, VerifyEmailPage } from './pages/AuthUtilityPages.tsx';
import { ChannelsPage, DirectMessagesPage, ThreadsPage } from './pages/CommunicationPages.tsx';
import { AnalyticsPage, BrandingStudioPage, PermissionSimulatorPage, RolesPage } from './pages/GovernancePages.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { BillingPage, ProfilePage, SecurityCenterPage, SettingsPage } from './pages/OperationsPages.tsx';
import { OverviewPage } from './pages/OverviewPage.tsx';
import { DirectoryPage, TeamsPage } from './pages/PeoplePages.tsx';
import { ProjectDetailPage } from './pages/ProjectDetailPage.tsx';
import { MyTasksPage, ProjectsPage, TeamTasksPage } from './pages/ProjectsPages.tsx';
import { RegisterCompanyPage } from './pages/RegisterCompanyPage.tsx';
import { SuperAdminPage } from './pages/SuperAdminPage.tsx';
import { MyRequestsPage, WorkforcePage } from './pages/WorkforcePages.tsx';
import { AnnouncementsPage, CalendarPage, FilesPage } from './pages/WorkspaceUtilityPages.tsx';
import { detectSubdomainSlug } from './services/api.ts';
import { BrandThemeProvider } from './themes/BrandTheme.tsx';

const FullPageLoader: React.FC = () => (
  <div className="flex min-h-screen items-center justify-center bg-ink text-sm text-muted">
    Loading TenantOS…
  </div>
);

const HomeRoute: React.FC = () => {
  const hostSlug = detectSubdomainSlug();
  if (hostSlug) {
    return <Navigate to={`/t/${hostSlug}/login`} replace />;
  }
  return <LandingPage />;
};

const RequireWorkspaceAuth: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { loading, user, workspace } = useAuth();
  const { slug } = useParams<{ slug: string }>();
  if (loading) return <FullPageLoader />;
  if (!user) return <Navigate to={slug ? `/t/${slug}/login` : '/login'} replace />;
  if (user.isSuperAdmin && !workspace) return <Navigate to="/admin" replace />;
  if (!workspace) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

const RequireSuperAdminAuth: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { loading, user } = useAuth();
  if (loading) return <FullPageLoader />;
  if (!user || !user.isSuperAdmin) return <Navigate to="/admin/login" replace />;
  return <>{children}</>;
};

const Gate: React.FC<{
  perm?: string;
  anyPerms?: string[];
  module?: string;
  children: React.ReactNode;
}> = ({ perm, anyPerms, module, children }) => {
  const { can, canAny, isModuleOn, workspace } = useAuth();
  const { slug } = useParams<{ slug: string }>();
  const targetSlug = workspace?.slug || slug || '';
  if (module && !isModuleOn(module)) {
    return <Navigate to={`/t/${targetSlug}/overview`} replace />;
  }
  if (perm && !can(perm)) {
    return <Navigate to={`/t/${targetSlug}/overview`} replace />;
  }
  if (anyPerms && !canAny(...anyPerms)) {
    return <Navigate to={`/t/${targetSlug}/overview`} replace />;
  }
  return <>{children}</>;
};

const NotFoundPage: React.FC = () => (
  <div className="flex min-h-screen flex-col items-center justify-center bg-ink px-6 text-center text-ivory">
    <p className="font-mono text-xs text-muted">404</p>
    <h1 className="mt-2 font-display text-2xl font-semibold">Page not found</h1>
    <p className="mt-2 max-w-md text-sm text-muted">
      The requested workspace path does not exist or has moved.
    </p>
    <div className="mt-6 flex items-center gap-4 text-sm">
      <Link to="/" className="font-medium text-champagne hover:underline">Back to home</Link>
      <Link to="/login" className="text-muted hover:underline">Sign in</Link>
    </div>
  </div>
);

const ThemedShell: React.FC = () => {
  const { effectiveBranding } = useAuth();
  return (
    <BrandThemeProvider branding={effectiveBranding}>
      <SocketProvider>
        <Routes>
          <Route path="/" element={<HomeRoute />} />
          <Route path="/register" element={<RegisterCompanyPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/t/:slug/login" element={<LoginPage />} />
          <Route path="/admin/login" element={<LoginPage superAdminMode />} />
          <Route path="/invite/:token" element={<AcceptInvitePage />} />
          <Route path="/forgot-password" element={<PasswordResetPage />} />
          <Route path="/reset-password" element={<PasswordResetPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/auth/callback" element={<VerifyEmailPage />} />

          <Route
            path="/admin"
            element={
              <RequireSuperAdminAuth>
                <SuperAdminPage />
              </RequireSuperAdminAuth>
            }
          />

          <Route
            path="/t/:slug"
            element={
              <RequireWorkspaceAuth>
                <WorkspaceLayout />
              </RequireWorkspaceAuth>
            }
          >
            <Route index element={<Navigate to="overview" replace />} />
            <Route path="overview" element={<OverviewPage />} />
            <Route path="channels" element={<Gate module="channels" perm="channels.view"><ChannelsPage /></Gate>} />
            <Route path="channels/:channelId" element={<Gate module="channels" perm="channels.view"><ChannelsPage /></Gate>} />
            <Route path="direct-messages" element={<Gate module="direct_messages" perm="direct_messages.send"><DirectMessagesPage /></Gate>} />
            <Route path="direct-messages/:conversationId" element={<Gate module="direct_messages" perm="direct_messages.send"><DirectMessagesPage /></Gate>} />
            <Route path="threads" element={<Gate module="channels" perm="channels.view"><ThreadsPage /></Gate>} />

            <Route path="projects" element={<Gate module="projects" perm="projects.view"><ProjectsPage /></Gate>} />
            <Route path="projects/:projectId" element={<Gate module="projects" perm="projects.view"><ProjectDetailPage /></Gate>} />
            <Route path="my-tasks" element={<Gate module="projects" perm="tasks.view"><MyTasksPage /></Gate>} />
            <Route path="team-tasks" element={<Gate module="projects" anyPerms={['tasks.assign', 'tasks.edit', 'tasks.approve']}><TeamTasksPage /></Gate>} />

            <Route path="calendar" element={<Gate module="calendar" perm="workspace.view"><CalendarPage /></Gate>} />
            <Route path="files" element={<Gate module="files" anyPerms={['files.download', 'files.upload']}><FilesPage /></Gate>} />
            <Route path="announcements" element={<Gate module="announcements" perm="workspace.view"><AnnouncementsPage /></Gate>} />

            <Route path="directory" element={<Gate perm="users.view"><DirectoryPage /></Gate>} />
            <Route path="teams" element={<Gate perm="users.view"><TeamsPage /></Gate>} />
            <Route path="my-requests" element={<Gate module="workforce" anyPerms={['leave.view.own', 'wfh.view.own']}><MyRequestsPage /></Gate>} />
            <Route path="workforce" element={<Gate module="workforce" perm="workforce.view"><WorkforcePage /></Gate>} />

            <Route path="analytics" element={<Gate module="analytics" perm="analytics.view"><AnalyticsPage /></Gate>} />
            <Route path="roles" element={<Gate anyPerms={['roles.create', 'roles.edit', 'permissions.manage']}><RolesPage /></Gate>} />
            <Route path="permission-simulator" element={<Gate anyPerms={['roles.create', 'roles.edit', 'roles.assign', 'permissions.manage']}><PermissionSimulatorPage /></Gate>} />
            <Route path="branding" element={<Gate module="branding" perm="branding.edit"><BrandingStudioPage /></Gate>} />
            <Route path="security" element={<Gate module="security" perm="audit.view"><SecurityCenterPage /></Gate>} />
            <Route path="billing" element={<Gate module="billing" perm="billing.view"><BillingPage /></Gate>} />
            <Route path="settings" element={<Gate anyPerms={['settings.manage', 'workspace.manage']}><SettingsPage /></Gate>} />
            <Route path="profile" element={<ProfilePage />} />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </SocketProvider>
    </BrandThemeProvider>
  );
};

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <ThemedShell />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
