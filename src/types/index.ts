export interface NotificationPreferences {
  messages: boolean;
  mentions: boolean;
  invitations: boolean;
  projects: boolean;
  tasks: boolean;
  deadlines: boolean;
  workforce: boolean;
  announcements: boolean;
  security: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  messages: true,
  mentions: true,
  invitations: true,
  projects: true,
  tasks: true,
  deadlines: true,
  workforce: true,
  announcements: true,
  security: true,
};

export interface UserProfileSummary {
  id: string;
  membershipId?: string;
  email: string;
  name: string;
  avatarUrl: string;
  avatarPath?: string;
  phone?: string;
  timezone?: string;
  bio?: string;
  designation?: string;
  emailVerified: boolean;
  isSuperAdmin: boolean;
  canAccessSuperAdmin?: boolean;
  departmentId?: string | null;
  teamIds?: string[];
  managedTeamIds?: string[];
  notificationPreferences?: Partial<NotificationPreferences>;
}

export interface WorkspaceSummary {
  id: string;
  organizationId?: string;
  slug: string;
  name: string;
  email?: string;
  industry?: string;
  size?: string;
  plan: 'starter' | 'growth' | 'enterprise';
  status: 'active' | 'suspended' | 'provisioning';
  monthlyApiLimit: number;
  modulesEnabled: Record<string, boolean>;
  allowViewerReactions?: boolean;
}

export interface WorkspaceMembershipItem {
  tenantId: string;
  slug: string;
  name: string;
  logoUrl?: string;
  logoPath?: string;
  roleName: string;
  isProtectedAdmin: boolean;
  plan: string;
  status: string;
}

export interface RoleSummary {
  id: string;
  key: string;
  name: string;
  description?: string;
  permissions?: string[];
  isSystem?: boolean;
  isProtectedAdmin: boolean;
  isDefault?: boolean;
  rank: number;
  memberCount?: number;
}

export interface TenantBranding {
  companyName: string;
  tagline?: string;
  logoUrl?: string;
  logoPath?: string;
  iconUrl?: string;
  iconPath?: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  sidebarColor: string;
  loginHeadline?: string;
  loginMessage?: string;
  welcomeMessage?: string;
  defaultTheme?: 'dark' | 'light';
}

export const DEFAULT_BRANDING: TenantBranding = {
  companyName: 'TenantOS',
  tagline: 'Your Company. Your Workspace. Your Rules.',
  logoUrl: '',
  logoPath: '',
  iconUrl: '',
  iconPath: '',
  primaryColor: '#6366F1',
  secondaryColor: '#A78BFA',
  accentColor: '#10B981',
  sidebarColor: '#0F1422',
  loginHeadline: 'Sign in to TenantOS',
  loginMessage: 'Access isolated company channels, projects, and operations.',
  welcomeMessage: 'Welcome back to your workspace.',
  defaultTheme: 'dark',
};

export interface SessionPayload {
  accessToken?: string;
  user: UserProfileSummary;
  workspace: WorkspaceSummary | null;
  role: RoleSummary | null;
  permissions: string[];
  branding: TenantBranding | null;
  workspaces: WorkspaceMembershipItem[];
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string;
  isRead: boolean;
  createdAt: string;
}

export interface PermissionCatalogItem {
  key: string;
  group: string;
  label: string;
  description: string;
  sensitive?: boolean;
}
