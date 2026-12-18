export const PERMISSIONS = {
  WORKSPACE_VIEW: 'workspace.view',
  WORKSPACE_MANAGE: 'workspace.manage',

  USERS_VIEW: 'users.view',
  USERS_INVITE: 'users.invite',
  USERS_EDIT: 'users.edit',
  USERS_REMOVE: 'users.remove',

  TEAMS_CREATE: 'teams.create',
  TEAMS_MANAGE: 'teams.manage',

  CHANNELS_CREATE: 'channels.create',
  CHANNELS_VIEW: 'channels.view',
  CHANNELS_MANAGE: 'channels.manage',
  CHANNELS_DELETE: 'channels.delete',

  MESSAGES_SEND: 'messages.send',
  MESSAGES_EDIT_OWN: 'messages.edit.own',
  MESSAGES_DELETE_OWN: 'messages.delete.own',
  MESSAGES_MODERATE: 'messages.moderate',

  DIRECT_MESSAGES_SEND: 'direct_messages.send',

  FILES_UPLOAD: 'files.upload',
  FILES_DOWNLOAD: 'files.download',

  PROJECTS_CREATE: 'projects.create',
  PROJECTS_EDIT: 'projects.edit',
  PROJECTS_ARCHIVE: 'projects.archive',
  PROJECTS_VIEW: 'projects.view',
  PROJECTS_MEMBERS_MANAGE: 'projects.members.manage',
  PROJECTS_CHAT_ACCESS: 'projects.chat.access',

  TASKS_CREATE: 'tasks.create',
  TASKS_ASSIGN: 'tasks.assign',
  TASKS_EDIT: 'tasks.edit',
  TASKS_UPDATE_OWN: 'tasks.update.own',
  TASKS_APPROVE: 'tasks.approve',
  TASKS_VIEW: 'tasks.view',

  ANNOUNCEMENTS_PUBLISH: 'announcements.publish',

  ROLES_CREATE: 'roles.create',
  ROLES_EDIT: 'roles.edit',
  ROLES_ASSIGN: 'roles.assign',

  PERMISSIONS_MANAGE: 'permissions.manage',

  BRANDING_EDIT: 'branding.edit',

  BILLING_VIEW: 'billing.view',
  BILLING_EDIT: 'billing.edit',

  ANALYTICS_VIEW: 'analytics.view',
  REPORTS_EXPORT: 'reports.export',

  AUDIT_VIEW: 'audit.view',

  SETTINGS_MANAGE: 'settings.manage',

  WORKFORCE_VIEW: 'workforce.view',
  WORKFORCE_REPORTS_EXPORT: 'workforce.reports.export',
  WORKFORCE_SENSITIVE_VIEW: 'workforce.sensitive.view',

  LEAVE_REQUEST: 'leave.request',
  LEAVE_VIEW_OWN: 'leave.view.own',
  LEAVE_VIEW_TEAM: 'leave.view.team',
  LEAVE_APPROVE: 'leave.approve',
  LEAVE_REJECT: 'leave.reject',

  WFH_REQUEST: 'wfh.request',
  WFH_VIEW_OWN: 'wfh.view.own',
  WFH_VIEW_TEAM: 'wfh.view.team',
  WFH_APPROVE: 'wfh.approve',
  WFH_REJECT: 'wfh.reject',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);

export const PROTECTED_ADMIN_PERMISSIONS: Permission[] = [
  PERMISSIONS.WORKSPACE_VIEW,
  PERMISSIONS.WORKSPACE_MANAGE,
  PERMISSIONS.PERMISSIONS_MANAGE,
  PERMISSIONS.ROLES_CREATE,
  PERMISSIONS.ROLES_EDIT,
  PERMISSIONS.ROLES_ASSIGN,
  PERMISSIONS.BILLING_VIEW,
  PERMISSIONS.BILLING_EDIT,
  PERMISSIONS.SETTINGS_MANAGE,
];

export interface PermissionCatalogEntry {
  key: Permission;
  group: string;
  label: string;
  description: string;
  sensitive?: boolean;
}

export const PERMISSION_CATALOG: PermissionCatalogEntry[] = [
  { key: 'workspace.view', group: 'Workspace', label: 'View workspace', description: 'Access the workspace shell, overview, and shared announcements.' },
  { key: 'workspace.manage', group: 'Workspace', label: 'Manage workspace', description: 'Configure top-level workspace lifecycle, modules, and profile.', sensitive: true },
  { key: 'settings.manage', group: 'Workspace', label: 'Manage settings', description: 'Modify company timezone, work days, leave defaults, and feature toggles.', sensitive: true },
  { key: 'branding.edit', group: 'Workspace', label: 'Edit branding', description: 'Customize logos, palette, login screen, and welcome messaging in Branding Studio.' },
  { key: 'announcements.publish', group: 'Workspace', label: 'Publish announcements', description: 'Create, pin, update, and remove company-wide or team announcements.' },

  { key: 'users.view', group: 'Directory & Teams', label: 'View directory', description: 'Browse employee profiles, departments, and team rosters.' },
  { key: 'users.invite', group: 'Directory & Teams', label: 'Invite employees', description: 'Send and revoke workspace invitations for permitted roles.' },
  { key: 'users.edit', group: 'Directory & Teams', label: 'Edit employees', description: 'Update permitted profile details, designations, and team memberships.' },
  { key: 'users.remove', group: 'Directory & Teams', label: 'Suspend or remove users', description: 'Suspend or reactivate non-final-admin workspace memberships.', sensitive: true },
  { key: 'teams.create', group: 'Directory & Teams', label: 'Create teams', description: 'Create new departments and operational teams.' },
  { key: 'teams.manage', group: 'Directory & Teams', label: 'Manage teams', description: 'Edit team metadata, leads, and member assignments.' },

  { key: 'roles.create', group: 'Access Control', label: 'Create roles', description: 'Define custom roles within your own permission boundary.', sensitive: true },
  { key: 'roles.edit', group: 'Access Control', label: 'Edit roles', description: 'Modify non-protected role descriptions and permissions.', sensitive: true },
  { key: 'roles.assign', group: 'Access Control', label: 'Assign roles', description: 'Assign roles to employees within delegated authority.', sensitive: true },
  { key: 'permissions.manage', group: 'Access Control', label: 'Manage permission matrix', description: 'Administer role permission policies and protected boundaries.', sensitive: true },
  { key: 'audit.view', group: 'Access Control', label: 'View audit logs', description: 'Inspect and export scoped security events in Security Center.' },

  { key: 'channels.view', group: 'Communication', label: 'View channels', description: 'Read messages inside authorized public and joined private channels.' },
  { key: 'channels.create', group: 'Communication', label: 'Create channels', description: 'Create public, private, department, or team channels.' },
  { key: 'channels.manage', group: 'Communication', label: 'Manage channels', description: 'Edit channel descriptions, archive status, and memberships.' },
  { key: 'channels.delete', group: 'Communication', label: 'Delete channels', description: 'Permanently delete non-default channels.' },
  { key: 'messages.send', group: 'Communication', label: 'Send messages', description: 'Post messages, thread replies, and reactions in authorized channels.' },
  { key: 'messages.edit.own', group: 'Communication', label: 'Edit own messages', description: 'Edit messages authored by yourself.' },
  { key: 'messages.delete.own', group: 'Communication', label: 'Delete own messages', description: 'Delete messages authored by yourself.' },
  { key: 'messages.moderate', group: 'Communication', label: 'Moderate messages', description: 'Pin or remove messages posted by others inside authorized channels.' },
  { key: 'direct_messages.send', group: 'Communication', label: 'Send direct messages', description: 'Start and reply in 1-to-1 and group direct conversations.' },

  { key: 'files.upload', group: 'Files', label: 'Upload files', description: 'Upload validated documents, spreadsheets, PDFs, and images to private tenant storage.' },
  { key: 'files.download', group: 'Files', label: 'Download files', description: 'Preview and download files within authorized scopes via signed URLs.' },

  { key: 'projects.view', group: 'Projects & Tasks', label: 'View projects', description: 'Open assigned projects and workspace-visible projects.' },
  { key: 'projects.create', group: 'Projects & Tasks', label: 'Create projects', description: 'Create new projects with milestones and schedules.' },
  { key: 'projects.edit', group: 'Projects & Tasks', label: 'Edit projects', description: 'Update project metadata, deadlines, visibility, and milestones.' },
  { key: 'projects.archive', group: 'Projects & Tasks', label: 'Archive projects', description: 'Archive or restore completed projects.' },
  { key: 'projects.members.manage', group: 'Projects & Tasks', label: 'Manage project members', description: 'Add or remove members, team leads, and project managers.' },
  { key: 'projects.chat.access', group: 'Projects & Tasks', label: 'Access project chat', description: 'Read and send messages inside assigned project chat rooms.' },
  { key: 'tasks.view', group: 'Projects & Tasks', label: 'View tasks', description: 'Inspect tasks inside accessible projects.' },
  { key: 'tasks.create', group: 'Projects & Tasks', label: 'Create tasks', description: 'Create new tasks and convert channel messages into tasks.' },
  { key: 'tasks.assign', group: 'Projects & Tasks', label: 'Assign tasks', description: 'Assign or reassign tasks with workload and availability checks.' },
  { key: 'tasks.edit', group: 'Projects & Tasks', label: 'Edit any task', description: 'Modify title, priority, status, dates, and subtasks on team tasks.' },
  { key: 'tasks.update.own', group: 'Projects & Tasks', label: 'Update own tasks', description: 'Update status, subtasks, blockers, and comments on assigned tasks.' },
  { key: 'tasks.approve', group: 'Projects & Tasks', label: 'Approve completed work', description: 'Approve or request changes on tasks in review.' },

  { key: 'workforce.view', group: 'Workforce', label: 'View workforce console', description: 'Open the Workforce Management dashboard for authorized teams.', sensitive: true },
  { key: 'workforce.reports.export', group: 'Workforce', label: 'Export workforce reports', description: 'Export scoped leave and WFH CSV reports.', sensitive: true },
  { key: 'workforce.sensitive.view', group: 'Workforce', label: 'View sensitive reasons', description: 'Read private leave reasons and attached supporting documents.', sensitive: true },
  { key: 'leave.request', group: 'Workforce', label: 'Submit leave requests', description: 'Apply for casual, sick, annual, emergency, or other leave.' },
  { key: 'leave.view.own', group: 'Workforce', label: 'View own leave', description: 'View and cancel personal leave requests and balances.' },
  { key: 'leave.view.team', group: 'Workforce', label: 'View team leave', description: 'Inspect leave requests submitted by authorized team members.' },
  { key: 'leave.approve', group: 'Workforce', label: 'Approve leave', description: 'Approve non-self leave requests inside authorized team scope.' },
  { key: 'leave.reject', group: 'Workforce', label: 'Reject leave', description: 'Reject or request clarification on scoped leave requests.' },
  { key: 'wfh.request', group: 'Workforce', label: 'Submit WFH requests', description: 'Submit work-from-home requests.' },
  { key: 'wfh.view.own', group: 'Workforce', label: 'View own WFH', description: 'View and cancel personal WFH requests.' },
  { key: 'wfh.view.team', group: 'Workforce', label: 'View team WFH', description: 'Inspect WFH requests submitted by authorized team members.' },
  { key: 'wfh.approve', group: 'Workforce', label: 'Approve WFH', description: 'Approve non-self WFH requests inside authorized team scope.' },
  { key: 'wfh.reject', group: 'Workforce', label: 'Reject WFH', description: 'Reject or request clarification on scoped WFH requests.' },

  { key: 'analytics.view', group: 'Analytics & Billing', label: 'View analytics', description: 'Access aggregated, permission-safe workspace analytics and charts.' },
  { key: 'reports.export', group: 'Analytics & Billing', label: 'Export reports', description: 'Download CSV project and operational reports.' },
  { key: 'billing.view', group: 'Analytics & Billing', label: 'View billing & usage', description: 'Inspect metered API usage, limits, plan tier, and invoice history.' },
  { key: 'billing.edit', group: 'Analytics & Billing', label: 'Manage billing', description: 'Launch Stripe Checkout, Customer Portal, and trigger usage sync.', sensitive: true },
];

export const MODULE_KEYS = [
  'channels',
  'direct_messages',
  'projects',
  'calendar',
  'files',
  'announcements',
  'workforce',
  'analytics',
  'branding',
  'billing',
  'security',
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export const DEFAULT_MODULES_ENABLED: Record<ModuleKey, boolean> = {
  channels: true,
  direct_messages: true,
  projects: true,
  calendar: true,
  files: true,
  announcements: true,
  workforce: true,
  analytics: true,
  branding: true,
  billing: true,
  security: true,
};

const EMPLOYEE_BASE: Permission[] = [
  'workspace.view',
  'users.view',
  'channels.view',
  'messages.send',
  'messages.edit.own',
  'messages.delete.own',
  'direct_messages.send',
  'files.upload',
  'files.download',
  'projects.view',
  'projects.chat.access',
  'tasks.view',
  'tasks.update.own',
  'leave.request',
  'leave.view.own',
  'wfh.request',
  'wfh.view.own',
];

export interface RolePreset {
  key: string;
  name: string;
  description: string;
  rank: number;
  permissions: Permission[];
}

export const CUSTOM_ROLE_PRESETS: RolePreset[] = [
  {
    key: 'hr_manager',
    name: 'HR Manager',
    description: 'People operations lead with directory edits, workforce management, and sensitive leave reason access.',
    rank: 75,
    permissions: [
      ...EMPLOYEE_BASE,
      'users.invite', 'users.edit', 'teams.create', 'teams.manage', 'announcements.publish', 'analytics.view',
      'workforce.view', 'workforce.reports.export', 'workforce.sensitive.view',
      'leave.view.team', 'leave.approve', 'leave.reject', 'wfh.view.team', 'wfh.approve', 'wfh.reject',
    ],
  },
  {
    key: 'finance_manager',
    name: 'Finance Manager',
    description: 'Oversees metered usage, Stripe billing settings, invoice history, and operational analytics exports.',
    rank: 70,
    permissions: [...EMPLOYEE_BASE, 'billing.view', 'billing.edit', 'analytics.view', 'reports.export', 'audit.view'],
  },
  {
    key: 'team_lead',
    name: 'Team Lead',
    description: 'Guides project delivery, creates and assigns tasks, and approves completed work.',
    rank: 60,
    permissions: [
      ...EMPLOYEE_BASE,
      'channels.create', 'projects.edit', 'projects.members.manage',
      'tasks.create', 'tasks.assign', 'tasks.edit', 'tasks.approve', 'analytics.view',
    ],
  },
  {
    key: 'developer',
    name: 'Developer',
    description: 'Builds inside assigned projects, creates work items, and updates assigned tasks.',
    rank: 45,
    permissions: [...EMPLOYEE_BASE, 'tasks.create'],
  },
  {
    key: 'contractor',
    name: 'Contractor',
    description: 'Scoped external contributor for assigned projects and files without leave access.',
    rank: 30,
    permissions: [
      'workspace.view', 'channels.view', 'messages.send', 'messages.edit.own',
      'files.upload', 'files.download', 'projects.view', 'projects.chat.access',
      'tasks.view', 'tasks.update.own',
    ],
  },
];

export function simulatePermissions(permissions: string[], modulesEnabled: Record<string, boolean> = DEFAULT_MODULES_ENABLED) {
  const set = new Set(permissions);
  const has = (p: string) => set.has(p);
  const mod = (k: string) => modulesEnabled[k] !== false;

  const navItems: { key: string; label: string; group: string; path: string; visible: boolean; reason?: string }[] = [
    { key: 'overview', label: 'Overview', group: 'Workspace', path: '/overview', visible: has('workspace.view') },
    { key: 'channels', label: 'Channels', group: 'Communication', path: '/channels', visible: mod('channels') && has('channels.view') },
    { key: 'direct_messages', label: 'Direct Messages', group: 'Communication', path: '/direct-messages', visible: mod('direct_messages') && has('direct_messages.send') },
    { key: 'threads', label: 'Threads', group: 'Communication', path: '/threads', visible: mod('channels') && has('channels.view') },
    { key: 'projects', label: 'Projects', group: 'Projects', path: '/projects', visible: mod('projects') && has('projects.view') },
    { key: 'my_tasks', label: 'My Tasks', group: 'Projects', path: '/my-tasks', visible: mod('projects') && has('tasks.view') },
    { key: 'team_tasks', label: 'Team Tasks', group: 'Projects', path: '/team-tasks', visible: mod('projects') && (has('tasks.assign') || has('tasks.edit') || has('tasks.approve')) },
    { key: 'calendar', label: 'Calendar', group: 'Workspace', path: '/calendar', visible: mod('calendar') && has('workspace.view') },
    { key: 'files', label: 'Shared Files', group: 'Workspace', path: '/files', visible: mod('files') && (has('files.download') || has('files.upload')) },
    { key: 'announcements', label: 'Announcements', group: 'Workspace', path: '/announcements', visible: mod('announcements') && has('workspace.view') },
    { key: 'directory', label: 'Directory', group: 'People', path: '/directory', visible: has('users.view') },
    { key: 'teams', label: 'Teams', group: 'People', path: '/teams', visible: has('users.view') },
    { key: 'my_requests', label: 'My Requests', group: 'People', path: '/my-requests', visible: mod('workforce') && (has('leave.view.own') || has('wfh.view.own')) },
    { key: 'workforce', label: 'Workforce Management', group: 'People', path: '/workforce', visible: mod('workforce') && has('workforce.view') },
    { key: 'analytics', label: 'Analytics', group: 'Governance', path: '/analytics', visible: mod('analytics') && has('analytics.view') },
    { key: 'roles', label: 'Roles & Permissions', group: 'Governance', path: '/roles', visible: has('roles.create') || has('roles.edit') || has('permissions.manage') },
    { key: 'branding', label: 'Branding Studio', group: 'Governance', path: '/branding', visible: mod('branding') && has('branding.edit') },
    { key: 'security', label: 'Security Center', group: 'Governance', path: '/security', visible: mod('security') && has('audit.view') },
    { key: 'billing', label: 'Billing & Usage', group: 'Governance', path: '/billing', visible: mod('billing') && has('billing.view') },
    { key: 'settings', label: 'Company Settings', group: 'Governance', path: '/settings', visible: has('settings.manage') || has('workspace.manage') },
  ];

  const capabilities = [
    { label: 'Create channels & moderate messages', allowed: has('channels.create') && has('messages.moderate') },
    { label: 'Invite members & assign roles', allowed: has('users.invite') && has('roles.assign') },
    { label: 'Approve completed tasks', allowed: has('tasks.approve') },
    { label: 'Approve team leave & WFH requests', allowed: has('leave.approve') || has('wfh.approve') },
    { label: 'Read sensitive leave reasons', allowed: has('workforce.sensitive.view') },
    { label: 'Manage roles & permission matrix', allowed: has('permissions.manage') },
    { label: 'Edit tenant branding & logos', allowed: has('branding.edit') },
    { label: 'Manage Stripe billing & usage sync', allowed: has('billing.edit') },
    { label: 'View security audit logs', allowed: has('audit.view') },
  ];

  const hiddenCount = navItems.filter((n) => !n.visible).length;
  const visibleCount = navItems.filter((n) => n.visible).length;
  const sensitiveCount = PERMISSION_CATALOG.filter((c) => c.sensitive && set.has(c.key)).length;

  return {
    visibleNavigation: navItems.filter((n) => n.visible),
    hiddenNavigation: navItems.filter((n) => !n.visible),
    capabilities,
    counts: {
      totalPermissions: permissions.length,
      visibleRoutes: visibleCount,
      hiddenRoutes: hiddenCount,
      sensitivePermissions: sensitiveCount,
    },
  };
}
