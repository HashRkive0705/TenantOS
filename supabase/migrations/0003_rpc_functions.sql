-- =============================================================================
-- TenantOS — Migration 0003: Atomic PostgreSQL RPC Functions & Integrity Guards
-- =============================================================================
-- All SECURITY DEFINER RPCs lock search_path to (public, extensions, pg_temp)
-- and validate auth.uid(), active membership, workspace status, and granular
-- permissions explicitly before performing any read or write.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Internal helper: reserved workspace slugs
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_reserved_slug(p_slug text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(p_slug) = ANY (ARRAY[
    'admin', 'api', 'app', 'auth', 'billing', 'cdn', 'dashboard', 'dev',
    'docs', 'help', 'invite', 'login', 'logout', 'mail', 'pricing', 'public',
    'register', 'reset', 'root', 'security', 'settings', 'signup', 'static',
    'status', 'support', 'system', 'tenantos', 'verify', 'webhook', 'www'
  ]);
$$;

-- Internal helper: insert audit log entry cleanly
CREATE OR REPLACE FUNCTION public.write_audit_log(
  p_workspace_id uuid,
  p_action text,
  p_resource_type text,
  p_resource_id text DEFAULT '',
  p_outcome text DEFAULT 'success',
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_email text := '';
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT COALESCE(email, '') INTO v_email FROM public.profiles WHERE id = auth.uid();
  END IF;
  INSERT INTO public.audit_logs (workspace_id, actor_profile_id, actor_email, action, resource_type, resource_id, outcome, metadata)
  VALUES (p_workspace_id, auth.uid(), v_email, left(p_action, 120), left(p_resource_type, 80), left(COALESCE(p_resource_id, ''), 120), p_outcome, COALESCE(p_metadata, '{}'::jsonb));
END;
$$;

-- Guard tasks approval_status changes against callers without tasks.approve
CREATE OR REPLACE FUNCTION public.guard_task_approval_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND current_setting('role', true) = 'authenticated' THEN
    IF NEW.approval_status IS DISTINCT FROM OLD.approval_status AND NEW.approval_status IN ('approved', 'changes_requested') THEN
      IF NOT public.has_permission(NEW.workspace_id, 'tasks.approve') THEN
        RAISE EXCEPTION 'Missing permission: tasks.approve' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
      RAISE EXCEPTION 'Cannot move task across projects or workspaces' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tasks_guard_approval ON public.tasks;
CREATE TRIGGER trg_tasks_guard_approval
  BEFORE UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.guard_task_approval_fields();

-- Tighten direct writes on role_permissions (force through upsert_workspace_role RPC)
DROP POLICY IF EXISTS role_permissions_insert ON public.role_permissions;
DROP POLICY IF EXISTS role_permissions_delete ON public.role_permissions;
CREATE POLICY role_permissions_insert ON public.role_permissions FOR INSERT TO authenticated WITH CHECK (false);
CREATE POLICY role_permissions_delete ON public.role_permissions FOR DELETE TO authenticated USING (false);

-- -----------------------------------------------------------------------------
-- 1. Public Onboarding Helpers (anon + authenticated)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_workspace_slug_available(p_slug text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_slug text := lower(trim(COALESCE(p_slug, '')));
BEGIN
  IF v_slug !~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$' THEN
    RETURN jsonb_build_object('available', false, 'reason', 'Use 3–48 lowercase letters, numbers, and hyphens.');
  END IF;
  IF public.is_reserved_slug(v_slug) THEN
    RETURN jsonb_build_object('available', false, 'reason', 'That workspace slug is reserved.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
    RETURN jsonb_build_object('available', false, 'reason', 'That workspace URL is already taken.');
  END IF;
  RETURN jsonb_build_object('available', true, 'slug', v_slug);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_public_workspace_branding(p_slug text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_slug text := lower(trim(COALESCE(p_slug, '')));
  v_ws record;
  v_b record;
BEGIN
  SELECT id, slug, name, status INTO v_ws FROM public.workspaces WHERE slug = v_slug LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_b FROM public.branding_settings WHERE workspace_id = v_ws.id LIMIT 1;
  RETURN jsonb_build_object(
    'workspace', jsonb_build_object('slug', v_ws.slug, 'name', v_ws.name, 'status', v_ws.status),
    'branding', jsonb_build_object(
      'companyName', COALESCE(v_b.company_name, v_ws.name),
      'tagline', COALESCE(v_b.tagline, 'Your Company. Your Workspace. Your Rules.'),
      'logoUrl', COALESCE(v_b.logo_url, ''),
      'logoPath', COALESCE(v_b.logo_path, ''),
      'iconUrl', COALESCE(v_b.icon_url, ''),
      'iconPath', COALESCE(v_b.icon_path, ''),
      'primaryColor', COALESCE(v_b.primary_color, '#6366F1'),
      'secondaryColor', COALESCE(v_b.secondary_color, '#A78BFA'),
      'accentColor', COALESCE(v_b.accent_color, '#10B981'),
      'sidebarColor', COALESCE(v_b.sidebar_color, '#0F1422'),
      'loginHeadline', COALESCE(v_b.login_headline, 'Sign in to ' || v_ws.name),
      'loginMessage', COALESCE(v_b.login_message, 'Access your isolated company workspace.'),
      'welcomeMessage', COALESCE(v_b.welcome_message, 'Welcome back to ' || v_ws.name || '.'),
      'defaultTheme', COALESCE(v_b.default_theme, 'dark')
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Atomic Workspace Provisioning (create_workspace)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_workspace(
  p_company_name text,
  p_slug text,
  p_industry text DEFAULT '',
  p_size text DEFAULT '',
  p_plan_key text DEFAULT 'starter',
  p_contact_email text DEFAULT '',
  p_admin_name text DEFAULT '',
  p_logo_url text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_auth_email text;
  v_slug text := lower(trim(COALESCE(p_slug, '')));
  v_name text := trim(COALESCE(p_company_name, ''));
  v_plan_key text := lower(COALESCE(NULLIF(trim(p_plan_key), ''), 'starter'));
  v_plan record;
  v_org_id uuid;
  v_ws_id uuid;
  v_mem_id uuid;
  v_admin_role_id uuid;
  v_mgr_role_id uuid;
  v_emp_role_id uuid;
  v_viewer_role_id uuid;
  v_ch_general uuid;
  v_ch_ann uuid;
  v_ch_random uuid;
  v_ch_help uuid;
  v_admin_full_name text;
  v_emp_perms text[] := ARRAY[
    'workspace.view','users.view','channels.view','messages.send','messages.edit.own',
    'messages.delete.own','direct_messages.send','files.upload','files.download',
    'projects.view','projects.chat.access','tasks.view','tasks.update.own',
    'leave.request','leave.view.own','wfh.request','wfh.view.own'
  ];
  v_mgr_extra text[] := ARRAY[
    'users.invite','users.edit','teams.create','teams.manage','channels.create',
    'channels.manage','messages.moderate','projects.create','projects.edit',
    'projects.archive','projects.members.manage','tasks.create','tasks.assign',
    'tasks.edit','tasks.approve','announcements.publish','roles.assign',
    'analytics.view','reports.export','audit.view','billing.view',
    'workforce.view','workforce.reports.export','leave.view.team','leave.approve',
    'leave.reject','wfh.view.team','wfh.approve','wfh.reject'
  ];
  v_viewer_perms text[] := ARRAY[
    'workspace.view','users.view','channels.view','files.download','projects.view','tasks.view'
  ];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Company name must be between 2 and 120 characters' USING ERRCODE = '22023';
  END IF;

  IF v_slug !~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$' OR public.is_reserved_slug(v_slug) THEN
    RAISE EXCEPTION 'Invalid or reserved workspace slug' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
    RAISE EXCEPTION 'Workspace slug is already taken' USING ERRCODE = '23505';
  END IF;

  IF v_plan_key NOT IN ('starter', 'growth', 'enterprise') THEN
    v_plan_key := 'starter';
  END IF;

  SELECT * INTO v_plan FROM public.plans WHERE key = v_plan_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected plan does not exist' USING ERRCODE = '22023';
  END IF;

  -- Ensure caller profile exists
  SELECT lower(email) INTO v_auth_email FROM auth.users WHERE id = v_uid;
  v_admin_full_name := COALESCE(NULLIF(trim(p_admin_name), ''), split_part(COALESCE(v_auth_email, 'admin'), '@', 1));

  INSERT INTO public.profiles (id, email, full_name, is_super_admin, email_verified)
  SELECT u.id, lower(u.email), v_admin_full_name, false, (u.email_confirmed_at IS NOT NULL)
  FROM auth.users u WHERE u.id = v_uid
  ON CONFLICT (id) DO UPDATE SET
    full_name = CASE WHEN trim(COALESCE(p_admin_name, '')) <> '' THEN v_admin_full_name ELSE public.profiles.full_name END,
    updated_at = now();

  -- 1. Organization
  INSERT INTO public.organizations (name, slug, contact_email, industry, company_size, status, created_by_user_id)
  VALUES (v_name, v_slug, COALESCE(NULLIF(trim(p_contact_email), ''), COALESCE(v_auth_email, '')), trim(COALESCE(p_industry, '')), trim(COALESCE(p_size, '')), 'active', v_uid)
  RETURNING id INTO v_org_id;

  -- 2. Workspace
  INSERT INTO public.workspaces (organization_id, name, slug, contact_email, industry, company_size, plan_key, status, monthly_api_limit, created_by_user_id)
  VALUES (v_org_id, v_name, v_slug, COALESCE(NULLIF(trim(p_contact_email), ''), COALESCE(v_auth_email, '')), trim(COALESCE(p_industry, '')), trim(COALESCE(p_size, '')), v_plan_key, 'active', v_plan.monthly_api_limit, v_uid)
  RETURNING id INTO v_ws_id;

  -- 3. Primary subdomain routing entry
  INSERT INTO public.workspace_domains (workspace_id, domain, domain_type, is_primary, is_verified, verified_at)
  VALUES (v_ws_id, v_slug || '.tenantos.app', 'subdomain', true, true, now());

  -- 4. Default 4 workspace system roles (5th default role is platform-level Super Admin)
  INSERT INTO public.roles (workspace_id, key, name, description, is_system, is_protected_admin, is_default, rank)
  VALUES (v_ws_id, 'company_admin', 'Company Admin', 'Full authorized company administration including identity, roles, channels, projects, workforce management, branding, security, billing, and settings.', true, true, false, 100)
  RETURNING id INTO v_admin_role_id;

  INSERT INTO public.roles (workspace_id, key, name, description, is_system, is_protected_admin, is_default, rank)
  VALUES (v_ws_id, 'manager', 'Manager', 'Operational leader for authorized teams and projects with task approval, invitations, analytics, billing visibility, and leave/WFH approvals.', true, false, false, 80)
  RETURNING id INTO v_mgr_role_id;

  INSERT INTO public.roles (workspace_id, key, name, description, is_system, is_protected_admin, is_default, rank)
  VALUES (v_ws_id, 'employee', 'Employee', 'Standard team member collaborating in channels and projects, updating assigned tasks, and submitting personal leave and WFH requests.', true, false, true, 40)
  RETURNING id INTO v_emp_role_id;

  INSERT INTO public.roles (workspace_id, key, name, description, is_system, is_protected_admin, is_default, rank)
  VALUES (v_ws_id, 'viewer', 'Viewer', 'Read-only access to authorized channels, projects, files, and workspace overview.', true, false, false, 10)
  RETURNING id INTO v_viewer_role_id;

  -- Assign permissions to default roles
  -- Company Admin gets all 56 workspace permissions (including workforce management)
  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_admin_role_id, id FROM public.permissions;

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_mgr_role_id, id FROM public.permissions
  WHERE key = ANY (v_emp_perms || v_mgr_extra);

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_emp_role_id, id FROM public.permissions
  WHERE key = ANY (v_emp_perms);

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_viewer_role_id, id FROM public.permissions
  WHERE key = ANY (v_viewer_perms);

  -- 5. Admin membership + role assignment + employee row
  INSERT INTO public.memberships (organization_id, workspace_id, profile_id, status)
  VALUES (v_org_id, v_ws_id, v_uid, 'active')
  RETURNING id INTO v_mem_id;

  INSERT INTO public.membership_roles (workspace_id, membership_id, role_id, assigned_by_membership_id)
  VALUES (v_ws_id, v_mem_id, v_admin_role_id, v_mem_id);

  INSERT INTO public.employees (workspace_id, membership_id, designation, employment_type, work_location)
  VALUES (v_ws_id, v_mem_id, 'Workspace Administrator', 'full_time', 'hybrid');

  -- 6. Default channels (General, Announcements, Random, Help)
  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'general', 'general', 'Company-wide updates and everyday collaboration.', 'public', false, true, v_mem_id)
  RETURNING id INTO v_ch_general;

  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'announcements', 'announcements', 'Official company announcements and milestones.', 'announcement', false, true, v_mem_id)
  RETURNING id INTO v_ch_ann;

  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'random', 'random', 'Casual chat, wins, and team culture.', 'public', false, true, v_mem_id)
  RETURNING id INTO v_ch_random;

  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'help', 'help', 'Questions, IT requests, and workspace support.', 'public', false, true, v_mem_id)
  RETURNING id INTO v_ch_help;

  INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
  VALUES
    (v_ws_id, v_ch_general, v_mem_id),
    (v_ws_id, v_ch_ann, v_mem_id),
    (v_ws_id, v_ch_random, v_mem_id),
    (v_ws_id, v_ch_help, v_mem_id);

  -- 7. Branding, workspace settings, default leave policy, initial admin balance
  INSERT INTO public.branding_settings (
    workspace_id, company_name, tagline, logo_url,
    login_headline, login_message, welcome_message
  )
  VALUES (
    v_ws_id, v_name, 'Your Company. Your Workspace. Your Rules.', trim(COALESCE(p_logo_url, '')),
    'Sign in to ' || v_name,
    'Access isolated company channels, projects, and workforce operations.',
    'Welcome to ' || v_name || '.'
  );

  INSERT INTO public.workspace_settings (workspace_id) VALUES (v_ws_id);

  INSERT INTO public.feature_flags (workspace_id, flag_key, enabled)
  VALUES
    (v_ws_id, 'realtime_presence', true),
    (v_ws_id, 'message_read_receipts', true),
    (v_ws_id, 'task_dependencies', true),
    (v_ws_id, 'daily_availability_checkin', true);

  INSERT INTO public.leave_policies (workspace_id) VALUES (v_ws_id);

  INSERT INTO public.leave_balances (workspace_id, membership_id, year, annual_total, sick_total, casual_total, emergency_total)
  VALUES (v_ws_id, v_mem_id, EXTRACT(YEAR FROM CURRENT_DATE)::integer, 18, 10, 8, 4);

  -- 8. Subscription
  INSERT INTO public.subscriptions (workspace_id, plan_key, status)
  VALUES (v_ws_id, v_plan_key, 'active');

  -- 9. Audit log
  INSERT INTO public.audit_logs (workspace_id, actor_profile_id, actor_email, action, resource_type, resource_id, outcome, metadata)
  VALUES (v_ws_id, v_uid, COALESCE(v_auth_email, ''), 'workspace.created', 'workspace', v_ws_id::text, 'success', jsonb_build_object('slug', v_slug, 'plan', v_plan_key));

  RETURN public.get_workspace_session(v_slug);
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Session & Workspace Membership Loaders
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_my_workspaces()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'tenantId', w.id,
      'slug', w.slug,
      'name', w.name,
      'logoUrl', COALESCE(b.logo_url, ''),
      'logoPath', COALESCE(b.logo_path, ''),
      'roleName', COALESCE((
        SELECT r.name FROM public.membership_roles mr
        JOIN public.roles r ON r.workspace_id = mr.workspace_id AND r.id = mr.role_id
        WHERE mr.workspace_id = m.workspace_id AND mr.membership_id = m.id
        ORDER BY r.rank DESC LIMIT 1
      ), 'Member'),
      'isProtectedAdmin', EXISTS (
        SELECT 1 FROM public.membership_roles mr
        JOIN public.roles r ON r.workspace_id = mr.workspace_id AND r.id = mr.role_id
        WHERE mr.workspace_id = m.workspace_id AND mr.membership_id = m.id AND r.is_protected_admin = true
      ),
      'plan', w.plan_key,
      'status', w.status
    ) ORDER BY w.name ASC
  ), '[]'::jsonb)
  FROM public.memberships m
  JOIN public.workspaces w ON w.id = m.workspace_id
  LEFT JOIN public.branding_settings b ON b.workspace_id = w.id
  WHERE m.profile_id = auth.uid()
    AND m.status = 'active';
$$;

CREATE OR REPLACE FUNCTION public.get_workspace_session(p_slug text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile record;
  v_slug text := lower(trim(COALESCE(p_slug, '')));
  v_ws record;
  v_mem record;
  v_emp record;
  v_role record;
  v_branding record;
  v_settings record;
  v_perms text[] := '{}'::text[];
  v_team_ids uuid[] := '{}'::uuid[];
  v_managed_team_ids uuid[] := '{}'::uuid[];
  v_workspaces jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_workspaces := public.get_my_workspaces();

  IF v_slug <> '' THEN
    SELECT w.* INTO v_ws
    FROM public.workspaces w
    JOIN public.memberships m ON m.workspace_id = w.id
    WHERE w.slug = v_slug AND m.profile_id = v_uid AND m.status = 'active'
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Workspace not found or access denied' USING ERRCODE = '42501';
    END IF;
    IF v_ws.status = 'suspended' THEN
      RAISE EXCEPTION 'This workspace is currently suspended' USING ERRCODE = '42501';
    END IF;
  ELSE
    -- Default to first active workspace if not Super Admin-only
    SELECT w.* INTO v_ws
    FROM public.workspaces w
    JOIN public.memberships m ON m.workspace_id = w.id
    WHERE m.profile_id = v_uid AND m.status = 'active' AND w.status = 'active'
    ORDER BY m.joined_at ASC
    LIMIT 1;
  END IF;

  IF v_ws.id IS NULL THEN
    RETURN jsonb_build_object(
      'user', jsonb_build_object(
        'id', v_profile.id,
        'email', v_profile.email,
        'name', v_profile.full_name,
        'avatarUrl', v_profile.avatar_url,
        'phone', v_profile.phone,
        'timezone', v_profile.timezone,
        'bio', v_profile.bio,
        'emailVerified', v_profile.email_verified,
        'isSuperAdmin', v_profile.is_super_admin,
        'canAccessSuperAdmin', v_profile.is_super_admin
      ),
      'workspace', NULL,
      'role', NULL,
      'permissions', '[]'::jsonb,
      'branding', NULL,
      'workspaces', v_workspaces
    );
  END IF;

  SELECT * INTO v_mem FROM public.memberships WHERE workspace_id = v_ws.id AND profile_id = v_uid;
  SELECT * INTO v_emp FROM public.employees WHERE workspace_id = v_ws.id AND membership_id = v_mem.id;
  SELECT * INTO v_branding FROM public.branding_settings WHERE workspace_id = v_ws.id;
  SELECT * INTO v_settings FROM public.workspace_settings WHERE workspace_id = v_ws.id;

  SELECT r.* INTO v_role
  FROM public.membership_roles mr
  JOIN public.roles r ON r.workspace_id = mr.workspace_id AND r.id = mr.role_id
  WHERE mr.workspace_id = v_ws.id AND mr.membership_id = v_mem.id
  ORDER BY r.rank DESC
  LIMIT 1;

  SELECT COALESCE(array_agg(DISTINCT p.key ORDER BY p.key), '{}'::text[]) INTO v_perms
  FROM public.membership_roles mr
  JOIN public.role_permissions rp ON rp.workspace_id = mr.workspace_id AND rp.role_id = mr.role_id
  JOIN public.permissions p ON p.id = rp.permission_id
  WHERE mr.workspace_id = v_ws.id AND mr.membership_id = v_mem.id;

  SELECT COALESCE(array_agg(team_id), '{}'::uuid[]) INTO v_team_ids
  FROM public.team_members WHERE workspace_id = v_ws.id AND membership_id = v_mem.id;

  SELECT COALESCE(array_agg(DISTINCT id), '{}'::uuid[]) INTO v_managed_team_ids
  FROM (
    SELECT team_id AS id FROM public.team_members WHERE workspace_id = v_ws.id AND membership_id = v_mem.id AND is_manager = true
    UNION
    SELECT id FROM public.teams WHERE workspace_id = v_ws.id AND lead_membership_id = v_mem.id
  ) mt;

  UPDATE public.profiles SET last_active_at = now() WHERE id = v_uid;

  RETURN jsonb_build_object(
    'user', jsonb_build_object(
      'id', v_profile.id,
      'email', v_profile.email,
      'name', v_profile.full_name,
      'avatarUrl', v_profile.avatar_url,
      'phone', v_profile.phone,
      'timezone', v_profile.timezone,
      'bio', v_profile.bio,
      'designation', COALESCE(v_emp.designation, 'Team Member'),
      'emailVerified', v_profile.email_verified,
      'isSuperAdmin', v_profile.is_super_admin,
      'canAccessSuperAdmin', v_profile.is_super_admin,
      'departmentId', v_emp.department_id,
      'teamIds', to_jsonb(v_team_ids),
      'managedTeamIds', to_jsonb(v_managed_team_ids)
    ),
    'workspace', jsonb_build_object(
      'id', v_ws.id,
      'organizationId', v_ws.organization_id,
      'slug', v_ws.slug,
      'name', v_ws.name,
      'email', v_ws.contact_email,
      'industry', v_ws.industry,
      'size', v_ws.company_size,
      'plan', v_ws.plan_key,
      'status', v_ws.status,
      'monthlyApiLimit', v_ws.monthly_api_limit,
      'modulesEnabled', COALESCE(v_settings.modules_enabled, '{}'::jsonb)
    ),
    'role', CASE WHEN v_role.id IS NOT NULL THEN jsonb_build_object(
      'id', v_role.id,
      'key', v_role.key,
      'name', v_role.name,
      'description', v_role.description,
      'isSystem', v_role.is_system,
      'isProtectedAdmin', v_role.is_protected_admin,
      'isDefault', v_role.is_default,
      'rank', v_role.rank
    ) ELSE NULL END,
    'permissions', to_jsonb(v_perms),
    'branding', CASE WHEN v_branding.id IS NOT NULL THEN jsonb_build_object(
      'companyName', v_branding.company_name,
      'tagline', v_branding.tagline,
      'logoUrl', v_branding.logo_url,
      'logoPath', v_branding.logo_path,
      'iconUrl', v_branding.icon_url,
      'iconPath', v_branding.icon_path,
      'primaryColor', v_branding.primary_color,
      'secondaryColor', v_branding.secondary_color,
      'accentColor', v_branding.accent_color,
      'sidebarColor', v_branding.sidebar_color,
      'loginHeadline', v_branding.login_headline,
      'loginMessage', v_branding.login_message,
      'welcomeMessage', v_branding.welcome_message,
      'defaultTheme', v_branding.default_theme
    ) ELSE NULL END,
    'workspaces', v_workspaces
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_my_profile(
  p_workspace_id uuid,
  p_name text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_timezone text DEFAULT NULL,
  p_designation text DEFAULT NULL,
  p_bio text DEFAULT NULL,
  p_avatar_url text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_mem_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.profiles
  SET
    full_name = COALESCE(NULLIF(trim(p_name), ''), full_name),
    phone = COALESCE(trim(p_phone), phone),
    timezone = COALESCE(NULLIF(trim(p_timezone), ''), timezone),
    bio = COALESCE(trim(p_bio), bio),
    avatar_url = COALESCE(trim(p_avatar_url), avatar_url)
  WHERE id = v_uid;

  IF p_workspace_id IS NOT NULL AND p_designation IS NOT NULL THEN
    v_mem_id := public.current_membership_id(p_workspace_id);
    IF v_mem_id IS NOT NULL THEN
      UPDATE public.employees
      SET designation = COALESCE(NULLIF(trim(p_designation), ''), designation)
      WHERE workspace_id = p_workspace_id AND membership_id = v_mem_id;
    END IF;
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Roles, Anti-Escalation & Membership Lifecycle
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.upsert_workspace_role(
  p_workspace_id uuid,
  p_role_id uuid,
  p_name text,
  p_description text DEFAULT '',
  p_permissions text[] DEFAULT '{}'::text[],
  p_rank integer DEFAULT 40
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_caller_rank integer;
  v_caller_is_admin boolean;
  v_existing record;
  v_role_id uuid;
  v_key text;
  v_final_perms text[] := COALESCE(p_permissions, '{}'::text[]);
  v_protected_core text[] := ARRAY[
    'workspace.view','workspace.manage','permissions.manage','roles.create',
    'roles.edit','roles.assign','billing.view','billing.edit','settings.manage'
  ];
  v_bad_perm text;
BEGIN
  IF NOT public.is_workspace_member(p_workspace_id) THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;

  v_caller_is_admin := public.is_protected_admin(p_workspace_id);
  v_caller_rank := public.max_role_rank(p_workspace_id);

  IF p_role_id IS NULL THEN
    IF NOT public.has_permission(p_workspace_id, 'roles.create') THEN
      RAISE EXCEPTION 'Missing permission: roles.create' USING ERRCODE = '42501';
    END IF;
    IF char_length(trim(COALESCE(p_name, ''))) < 2 THEN
      RAISE EXCEPTION 'Role name must be at least 2 characters' USING ERRCODE = '22023';
    END IF;
    IF NOT v_caller_is_admin AND p_rank >= v_caller_rank THEN
      RAISE EXCEPTION 'Cannot create a role with equal or higher rank than your own' USING ERRCODE = '42501';
    END IF;

    -- Anti-escalation: caller must hold every permission granted
    IF NOT v_caller_is_admin THEN
      SELECT u INTO v_bad_perm FROM unnest(v_final_perms) u WHERE NOT public.has_permission(p_workspace_id, u) LIMIT 1;
      IF v_bad_perm IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot grant permission you do not hold: %', v_bad_perm USING ERRCODE = '42501';
      END IF;
    END IF;

    v_key := regexp_replace(lower(trim(p_name)), '[^a-z0-9]+', '_', 'g');
    v_key := trim(both '_' from v_key);
    IF char_length(v_key) < 2 THEN v_key := 'role_' || substr(gen_random_uuid()::text, 1, 6); END IF;
    IF EXISTS (SELECT 1 FROM public.roles WHERE workspace_id = p_workspace_id AND key = v_key) THEN
      v_key := left(v_key, 54) || '_' || substr(gen_random_uuid()::text, 1, 6);
    END IF;

    INSERT INTO public.roles (workspace_id, key, name, description, is_system, is_protected_admin, is_default, rank)
    VALUES (p_workspace_id, v_key, trim(p_name), trim(COALESCE(p_description, '')), false, false, false, LEAST(GREATEST(COALESCE(p_rank, 40), 1), CASE WHEN v_caller_is_admin THEN 99 ELSE v_caller_rank - 1 END))
    RETURNING id INTO v_role_id;
  ELSE
    IF NOT (public.has_permission(p_workspace_id, 'roles.edit') OR public.has_permission(p_workspace_id, 'permissions.manage')) THEN
      RAISE EXCEPTION 'Missing permission: roles.edit' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_existing FROM public.roles WHERE workspace_id = p_workspace_id AND id = p_role_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Role not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT v_caller_is_admin AND (v_existing.is_protected_admin OR v_existing.rank >= v_caller_rank) THEN
      RAISE EXCEPTION 'Cannot edit a protected or higher-ranked role' USING ERRCODE = '42501';
    END IF;
    IF NOT v_caller_is_admin THEN
      SELECT u INTO v_bad_perm FROM unnest(v_final_perms) u WHERE NOT public.has_permission(p_workspace_id, u) LIMIT 1;
      IF v_bad_perm IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot grant permission you do not hold: %', v_bad_perm USING ERRCODE = '42501';
      END IF;
    END IF;

    IF v_existing.is_protected_admin THEN
      v_final_perms := ARRAY(SELECT DISTINCT unnest(v_final_perms || v_protected_core));
    END IF;

    UPDATE public.roles
    SET
      name = CASE WHEN v_existing.is_system THEN v_existing.name ELSE COALESCE(NULLIF(trim(p_name), ''), v_existing.name) END,
      description = COALESCE(trim(p_description), v_existing.description),
      rank = CASE WHEN v_existing.is_protected_admin THEN 100 ELSE COALESCE(p_rank, v_existing.rank) END
    WHERE workspace_id = p_workspace_id AND id = p_role_id;

    v_role_id := p_role_id;
    DELETE FROM public.role_permissions WHERE workspace_id = p_workspace_id AND role_id = v_role_id;
  END IF;

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT p_workspace_id, v_role_id, p.id
  FROM public.permissions p
  WHERE p.key = ANY (v_final_perms)
  ON CONFLICT DO NOTHING;

  PERFORM public.write_audit_log(p_workspace_id, CASE WHEN p_role_id IS NULL THEN 'role.created' ELSE 'role.updated' END, 'role', v_role_id::text, 'success', jsonb_build_object('name', trim(p_name), 'permissionCount', array_length(v_final_perms, 1)));

  RETURN (
    SELECT jsonb_build_object(
      'id', r.id, 'key', r.key, 'name', r.name, 'description', r.description,
      'isSystem', r.is_system, 'isProtectedAdmin', r.is_protected_admin, 'isDefault', r.is_default,
      'rank', r.rank,
      'permissions', COALESCE((SELECT jsonb_agg(p.key ORDER BY p.key) FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE rp.workspace_id = p_workspace_id AND rp.role_id = r.id), '[]'::jsonb),
      'memberCount', (SELECT count(*)::int FROM public.membership_roles mr WHERE mr.workspace_id = p_workspace_id AND mr.role_id = r.id)
    )
    FROM public.roles r WHERE r.id = v_role_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.duplicate_workspace_role(p_workspace_id uuid, p_role_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_src record;
  v_perms text[];
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'roles.create') THEN
    RAISE EXCEPTION 'Missing permission: roles.create' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_src FROM public.roles WHERE workspace_id = p_workspace_id AND id = p_role_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Role not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT COALESCE(array_agg(p.key), '{}'::text[]) INTO v_perms
  FROM public.role_permissions rp
  JOIN public.permissions p ON p.id = rp.permission_id
  WHERE rp.workspace_id = p_workspace_id AND rp.role_id = p_role_id;

  RETURN public.upsert_workspace_role(
    p_workspace_id, NULL, left(v_src.name || ' Copy', 78), v_src.description, v_perms, LEAST(v_src.rank, 90)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_workspace_role(p_workspace_id uuid, p_role_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role record;
  v_fallback_id uuid;
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'roles.edit') THEN
    RAISE EXCEPTION 'Missing permission: roles.edit' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_role FROM public.roles WHERE workspace_id = p_workspace_id AND id = p_role_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE = 'P0002'; END IF;
  IF v_role.is_system OR v_role.is_protected_admin OR v_role.is_default THEN
    RAISE EXCEPTION 'System, protected admin, and default roles cannot be deleted' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_fallback_id FROM public.roles WHERE workspace_id = p_workspace_id AND is_default = true LIMIT 1;
  IF v_fallback_id IS NOT NULL THEN
    UPDATE public.membership_roles SET role_id = v_fallback_id WHERE workspace_id = p_workspace_id AND role_id = p_role_id;
  END IF;
  DELETE FROM public.roles WHERE workspace_id = p_workspace_id AND id = p_role_id;
  PERFORM public.write_audit_log(p_workspace_id, 'role.deleted', 'role', p_role_id::text, 'success', jsonb_build_object('name', v_role.name));
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_membership_role(
  p_workspace_id uuid,
  p_target_profile_id uuid,
  p_role_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_caller_mem uuid := public.current_membership_id(p_workspace_id);
  v_target_mem record;
  v_new_role record;
  v_target_is_admin boolean;
  v_admin_count integer;
  v_target_rank integer;
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'roles.assign') THEN
    RAISE EXCEPTION 'Missing permission: roles.assign' USING ERRCODE = '42501';
  END IF;
  IF p_target_profile_id = auth.uid() AND NOT public.is_protected_admin(p_workspace_id) THEN
    RAISE EXCEPTION 'You cannot change your own role' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_target_mem FROM public.memberships WHERE workspace_id = p_workspace_id AND profile_id = p_target_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found in workspace' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_new_role FROM public.roles WHERE workspace_id = p_workspace_id AND id = p_role_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role not found in workspace' USING ERRCODE = 'P0002'; END IF;

  IF NOT public.can_assign_role(p_workspace_id, p_role_id) THEN
    PERFORM public.write_audit_log(p_workspace_id, 'role.assign.denied', 'membership', v_target_mem.id::text, 'denied', jsonb_build_object('role', v_new_role.name));
    RAISE EXCEPTION 'Cannot assign a role that exceeds your permissions or rank' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(MAX(r.rank), 0) INTO v_target_rank
  FROM public.membership_roles mr JOIN public.roles r ON r.id = mr.role_id
  WHERE mr.workspace_id = p_workspace_id AND mr.membership_id = v_target_mem.id;

  IF NOT public.is_protected_admin(p_workspace_id) AND v_target_rank >= public.max_role_rank(p_workspace_id) THEN
    RAISE EXCEPTION 'Cannot reassign a member with equal or higher rank' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.membership_roles mr JOIN public.roles r ON r.id = mr.role_id
    WHERE mr.workspace_id = p_workspace_id AND mr.membership_id = v_target_mem.id AND r.is_protected_admin = true
  ) INTO v_target_is_admin;

  IF v_target_is_admin AND NOT v_new_role.is_protected_admin THEN
    SELECT count(DISTINCT m.id)::int INTO v_admin_count
    FROM public.memberships m
    JOIN public.membership_roles mr ON mr.workspace_id = m.workspace_id AND mr.membership_id = m.id
    JOIN public.roles r ON r.workspace_id = m.workspace_id AND r.id = mr.role_id
    WHERE m.workspace_id = p_workspace_id AND m.status = 'active' AND r.is_protected_admin = true;
    IF v_admin_count <= 1 THEN
      RAISE EXCEPTION 'Cannot demote the final active Company Admin' USING ERRCODE = '42501';
    END IF;
  END IF;

  DELETE FROM public.membership_roles WHERE workspace_id = p_workspace_id AND membership_id = v_target_mem.id;
  INSERT INTO public.membership_roles (workspace_id, membership_id, role_id, assigned_by_membership_id)
  VALUES (p_workspace_id, v_target_mem.id, p_role_id, v_caller_mem);

  INSERT INTO public.notifications (workspace_id, recipient_membership_id, type, title, body, link)
  VALUES (p_workspace_id, v_target_mem.id, 'permissions_updated', 'Role updated', 'Your workspace role is now ' || v_new_role.name || '.', '/profile');

  PERFORM public.write_audit_log(p_workspace_id, 'role.assigned', 'membership', v_target_mem.id::text, 'success', jsonb_build_object('role', v_new_role.name));
END;
$$;

CREATE OR REPLACE FUNCTION public.set_membership_status(
  p_workspace_id uuid,
  p_target_profile_id uuid,
  p_status text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_target_mem record;
  v_target_is_admin boolean;
  v_admin_count integer;
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'users.remove') THEN
    RAISE EXCEPTION 'Missing permission: users.remove' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('active', 'suspended', 'revoked') THEN
    RAISE EXCEPTION 'Invalid status' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_target_mem FROM public.memberships WHERE workspace_id = p_workspace_id AND profile_id = p_target_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002'; END IF;

  IF p_target_profile_id = auth.uid() AND p_status <> 'active' THEN
    RAISE EXCEPTION 'You cannot suspend yourself' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.membership_roles mr JOIN public.roles r ON r.id = mr.role_id
    WHERE mr.workspace_id = p_workspace_id AND mr.membership_id = v_target_mem.id AND r.is_protected_admin = true
  ) INTO v_target_is_admin;

  IF v_target_is_admin AND p_status <> 'active' THEN
    SELECT count(DISTINCT m.id)::int INTO v_admin_count
    FROM public.memberships m
    JOIN public.membership_roles mr ON mr.workspace_id = m.workspace_id AND mr.membership_id = m.id
    JOIN public.roles r ON r.workspace_id = m.workspace_id AND r.id = mr.role_id
    WHERE m.workspace_id = p_workspace_id AND m.status = 'active' AND r.is_protected_admin = true;
    IF v_admin_count <= 1 THEN
      RAISE EXCEPTION 'Cannot suspend the final active Company Admin' USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.memberships
  SET status = p_status, suspended_at = CASE WHEN p_status = 'suspended' THEN now() ELSE NULL END
  WHERE id = v_target_mem.id;

  PERFORM public.write_audit_log(p_workspace_id, 'membership.status_changed', 'membership', v_target_mem.id::text, 'success', jsonb_build_object('status', p_status));
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Invitations (hashed token)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_invitation(
  p_workspace_id uuid,
  p_email text,
  p_role_id uuid,
  p_department_id uuid DEFAULT NULL,
  p_team_ids uuid[] DEFAULT '{}'::uuid[],
  p_designation text DEFAULT 'Team Member'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_caller_mem uuid := public.current_membership_id(p_workspace_id);
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_raw_token text := encode(gen_random_bytes(24), 'hex');
  v_hash text := encode(digest(v_raw_token, 'sha256'), 'hex');
  v_inv_id uuid;
  v_ws_name text;
  v_role_name text;
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'users.invite') THEN
    RAISE EXCEPTION 'Missing permission: users.invite' USING ERRCODE = '42501';
  END IF;
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Valid email address required' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_assign_role(p_workspace_id, p_role_id) THEN
    RAISE EXCEPTION 'Cannot invite user with a role exceeding your permissions' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.profiles p ON p.id = m.profile_id
    WHERE m.workspace_id = p_workspace_id AND lower(p.email) = v_email AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'User is already an active member of this workspace' USING ERRCODE = '23505';
  END IF;

  -- Revoke prior pending invitations for the same email in this workspace
  UPDATE public.invitations SET status = 'revoked'
  WHERE workspace_id = p_workspace_id AND lower(email) = v_email AND status = 'pending';

  INSERT INTO public.invitations (workspace_id, email, role_id, department_id, team_ids, designation, token_hash, invited_by_membership_id)
  VALUES (p_workspace_id, v_email, p_role_id, p_department_id, COALESCE(p_team_ids, '{}'::uuid[]), COALESCE(NULLIF(trim(p_designation), ''), 'Team Member'), v_hash, v_caller_mem)
  RETURNING id INTO v_inv_id;

  SELECT name INTO v_ws_name FROM public.workspaces WHERE id = p_workspace_id;
  SELECT name INTO v_role_name FROM public.roles WHERE id = p_role_id;

  PERFORM public.write_audit_log(p_workspace_id, 'invitation.created', 'invitation', v_inv_id::text, 'success', jsonb_build_object('email', v_email, 'role', v_role_name));

  RETURN jsonb_build_object(
    'id', v_inv_id,
    'email', v_email,
    'token', v_raw_token,
    'workspaceName', v_ws_name,
    'roleName', v_role_name,
    'expiresAt', (now() + interval '7 days')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_invitation(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_hash text := encode(digest(trim(COALESCE(p_token, '')), 'sha256'), 'hex');
  v_inv record;
  v_ws record;
  v_role record;
BEGIN
  SELECT * INTO v_inv FROM public.invitations WHERE token_hash = v_hash LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'Invitation link is invalid.');
  END IF;
  IF v_inv.status <> 'pending' THEN
    RETURN jsonb_build_object('valid', false, 'reason', 'This invitation has already been ' || v_inv.status || '.');
  END IF;
  IF v_inv.expires_at < now() THEN
    UPDATE public.invitations SET status = 'expired' WHERE id = v_inv.id;
    RETURN jsonb_build_object('valid', false, 'reason', 'This invitation has expired.');
  END IF;

  SELECT slug, name INTO v_ws FROM public.workspaces WHERE id = v_inv.workspace_id;
  SELECT name INTO v_role FROM public.roles WHERE id = v_inv.role_id;

  RETURN jsonb_build_object(
    'valid', true,
    'invitation', jsonb_build_object(
      'email', v_inv.email,
      'workspaceName', v_ws.name,
      'workspaceSlug', v_ws.slug,
      'roleName', v_role.name,
      'designation', v_inv.designation,
      'expiresAt', v_inv.expires_at
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_invitation(p_token text, p_full_name text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_auth_email text;
  v_hash text := encode(digest(trim(COALESCE(p_token, '')), 'sha256'), 'hex');
  v_inv record;
  v_ws record;
  v_mem_id uuid;
  v_policy record;
  v_tid uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Please sign in or create an account before accepting an invitation' USING ERRCODE = '42501';
  END IF;

  SELECT lower(email) INTO v_auth_email FROM auth.users WHERE id = v_uid;
  SELECT * INTO v_inv FROM public.invitations WHERE token_hash = v_hash FOR UPDATE;
  IF NOT FOUND OR v_inv.status <> 'pending' OR v_inv.expires_at < now() THEN
    RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE = '22023';
  END IF;

  IF lower(v_inv.email) <> v_auth_email THEN
    RAISE EXCEPTION 'Signed-in email (%) does not match invitation email (%)', v_auth_email, v_inv.email USING ERRCODE = '42501';
  END IF;

  IF trim(COALESCE(p_full_name, '')) <> '' THEN
    UPDATE public.profiles SET full_name = trim(p_full_name) WHERE id = v_uid;
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = v_inv.workspace_id;

  INSERT INTO public.memberships (organization_id, workspace_id, profile_id, status)
  VALUES (v_ws.organization_id, v_ws.id, v_uid, 'active')
  ON CONFLICT (workspace_id, profile_id) DO UPDATE SET status = 'active', suspended_at = NULL
  RETURNING id INTO v_mem_id;

  DELETE FROM public.membership_roles WHERE workspace_id = v_ws.id AND membership_id = v_mem_id;
  INSERT INTO public.membership_roles (workspace_id, membership_id, role_id)
  VALUES (v_ws.id, v_mem_id, v_inv.role_id);

  INSERT INTO public.employees (workspace_id, membership_id, department_id, designation)
  VALUES (v_ws.id, v_mem_id, v_inv.department_id, v_inv.designation)
  ON CONFLICT (workspace_id, membership_id) DO UPDATE SET
    department_id = COALESCE(EXCLUDED.department_id, public.employees.department_id),
    designation = EXCLUDED.designation;

  -- Join requested teams (validated to belong to same workspace via composite FK)
  IF v_inv.team_ids IS NOT NULL THEN
    FOREACH v_tid IN ARRAY v_inv.team_ids LOOP
      IF EXISTS (SELECT 1 FROM public.teams WHERE workspace_id = v_ws.id AND id = v_tid) THEN
        INSERT INTO public.team_members (workspace_id, team_id, membership_id)
        VALUES (v_ws.id, v_tid, v_mem_id)
        ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  -- Auto-join default channels
  INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
  SELECT v_ws.id, c.id, v_mem_id
  FROM public.channels c
  WHERE c.workspace_id = v_ws.id AND c.is_default = true AND c.is_private = false
  ON CONFLICT DO NOTHING;

  -- Initialize leave balance for current year
  SELECT * INTO v_policy FROM public.leave_policies WHERE workspace_id = v_ws.id;
  INSERT INTO public.leave_balances (workspace_id, membership_id, year, annual_total, sick_total, casual_total, emergency_total)
  VALUES (
    v_ws.id, v_mem_id, EXTRACT(YEAR FROM CURRENT_DATE)::integer,
    COALESCE(v_policy.annual_days, 18), COALESCE(v_policy.sick_days, 10),
    COALESCE(v_policy.casual_days, 8), COALESCE(v_policy.emergency_days, 4)
  )
  ON CONFLICT DO NOTHING;

  UPDATE public.invitations SET status = 'accepted', accepted_at = now() WHERE id = v_inv.id;

  PERFORM public.write_audit_log(v_ws.id, 'invitation.accepted', 'membership', v_mem_id::text, 'success', jsonb_build_object('email', v_auth_email));

  RETURN public.get_workspace_session(v_ws.slug);
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Projects, Tasks & Availability Checks
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_project(
  p_workspace_id uuid,
  p_name text,
  p_key text,
  p_description text DEFAULT '',
  p_visibility text DEFAULT 'private',
  p_priority text DEFAULT 'medium',
  p_status text DEFAULT 'active',
  p_department_id uuid DEFAULT NULL,
  p_start_date date DEFAULT NULL,
  p_target_date date DEFAULT NULL,
  p_member_profile_ids uuid[] DEFAULT '{}'::uuid[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_caller_mem uuid := public.current_membership_id(p_workspace_id);
  v_proj_id uuid;
  v_key text := upper(regexp_replace(trim(COALESCE(p_key, '')), '[^A-Za-z0-9]', '', 'g'));
  v_ch_slug text;
  v_pid uuid;
  v_m_id uuid;
  v_ch_id uuid;
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'projects.create') THEN
    RAISE EXCEPTION 'Missing permission: projects.create' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_key) < 2 OR char_length(v_key) > 10 THEN
    v_key := upper(left(regexp_replace(p_name, '[^A-Za-z0-9]', '', 'g'), 4));
    IF char_length(v_key) < 2 THEN v_key := 'PRJ' || substr(gen_random_uuid()::text, 1, 3); END IF;
  END IF;

  INSERT INTO public.projects (workspace_id, department_id, key, name, description, status, visibility, priority, start_date, target_date, owner_membership_id)
  VALUES (
    p_workspace_id, p_department_id, v_key, trim(p_name), trim(COALESCE(p_description, '')),
    CASE WHEN p_status IN ('planning','active','on_hold','completed','archived') THEN p_status ELSE 'active' END,
    CASE WHEN p_visibility IN ('private','workspace') THEN p_visibility ELSE 'private' END,
    CASE WHEN p_priority IN ('low','medium','high','urgent') THEN p_priority ELSE 'medium' END,
    p_start_date, p_target_date, v_caller_mem
  )
  RETURNING id INTO v_proj_id;

  -- Add creator as project owner
  INSERT INTO public.project_members (workspace_id, project_id, membership_id, project_role)
  VALUES (p_workspace_id, v_proj_id, v_caller_mem, 'owner')
  ON CONFLICT DO NOTHING;

  -- Create dedicated private project chat channel
  v_ch_slug := 'proj-' || lower(v_key) || '-' || substr(v_proj_id::text, 1, 6);
  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, project_id, created_by_membership_id)
  VALUES (p_workspace_id, left(trim(p_name) || ' Chat', 98), v_ch_slug, 'Private project chat for ' || trim(p_name), 'project', true, false, v_proj_id, v_caller_mem)
  RETURNING id INTO v_ch_id;

  INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
  VALUES (p_workspace_id, v_ch_id, v_caller_mem)
  ON CONFLICT DO NOTHING;

  -- Add initial members
  IF p_member_profile_ids IS NOT NULL THEN
    FOREACH v_pid IN ARRAY p_member_profile_ids LOOP
      SELECT id INTO v_m_id FROM public.memberships WHERE workspace_id = p_workspace_id AND profile_id = v_pid AND status = 'active';
      IF v_m_id IS NOT NULL THEN
        INSERT INTO public.project_members (workspace_id, project_id, membership_id, project_role)
        VALUES (p_workspace_id, v_proj_id, v_m_id, 'member')
        ON CONFLICT DO NOTHING;
        INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
        VALUES (p_workspace_id, v_ch_id, v_m_id)
        ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  PERFORM public.write_audit_log(p_workspace_id, 'project.created', 'project', v_proj_id::text, 'success', jsonb_build_object('key', v_key, 'name', trim(p_name), 'visibility', p_visibility));
  RETURN v_proj_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_assignee_availability(
  p_workspace_id uuid,
  p_profile_id uuid,
  p_due_date date DEFAULT NULL,
  p_project_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem_id uuid;
  v_open_tasks integer := 0;
  v_on_leave boolean := false;
  v_is_wfh boolean := false;
  v_check_date date := COALESCE(p_due_date, CURRENT_DATE);
  v_warning text := '';
BEGIN
  IF NOT public.is_workspace_member(p_workspace_id) THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_mem_id FROM public.memberships WHERE workspace_id = p_workspace_id AND profile_id = p_profile_id AND status = 'active';
  IF v_mem_id IS NULL THEN
    RETURN jsonb_build_object('available', false, 'warning', 'Selected user is not an active workspace member.');
  END IF;

  SELECT count(*)::int INTO v_open_tasks
  FROM public.task_assignments ta
  JOIN public.tasks t ON t.workspace_id = ta.workspace_id AND t.id = ta.task_id
  WHERE ta.workspace_id = p_workspace_id AND ta.membership_id = v_mem_id AND t.status <> 'completed';

  -- Checks ONLY approved status without ever exposing private leave reason
  SELECT EXISTS (
    SELECT 1 FROM public.leave_requests lr
    WHERE lr.workspace_id = p_workspace_id AND lr.membership_id = v_mem_id
      AND lr.status = 'approved' AND v_check_date BETWEEN lr.start_date AND lr.end_date
  ) INTO v_on_leave;

  SELECT EXISTS (
    SELECT 1 FROM public.wfh_requests wr
    WHERE wr.workspace_id = p_workspace_id AND wr.membership_id = v_mem_id
      AND wr.status = 'approved' AND v_check_date BETWEEN wr.start_date AND wr.end_date
  ) INTO v_is_wfh;

  IF v_on_leave THEN
    v_warning := 'Assignee has approved leave scheduled on ' || v_check_date::text || '.';
  ELSIF v_open_tasks >= 8 THEN
    v_warning := 'High workload: ' || v_open_tasks || ' open tasks currently assigned.';
  ELSIF v_is_wfh THEN
    v_warning := 'Assignee is scheduled to work from home on ' || v_check_date::text || '.';
  END IF;

  RETURN jsonb_build_object(
    'available', NOT v_on_leave,
    'onLeave', v_on_leave,
    'isWfh', v_is_wfh,
    'openTaskCount', v_open_tasks,
    'warning', NULLIF(v_warning, '')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_workspace_task(
  p_workspace_id uuid,
  p_project_id uuid,
  p_title text,
  p_description text DEFAULT '',
  p_status text DEFAULT 'todo',
  p_priority text DEFAULT 'medium',
  p_assignee_profile_id uuid DEFAULT NULL,
  p_milestone_id uuid DEFAULT NULL,
  p_due_date date DEFAULT NULL,
  p_start_date date DEFAULT NULL,
  p_estimated_hours numeric DEFAULT NULL,
  p_labels text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_caller_mem uuid := public.current_membership_id(p_workspace_id);
  v_proj record;
  v_next_seq integer;
  v_task_key text;
  v_task_id uuid;
  v_assignee_mem uuid;
  v_avail jsonb := NULL;
BEGIN
  IF NOT (public.has_permission(p_workspace_id, 'tasks.create') AND public.is_project_accessible(p_workspace_id, p_project_id)) THEN
    RAISE EXCEPTION 'Missing permission or project access' USING ERRCODE = '42501';
  END IF;

  UPDATE public.projects SET task_seq = task_seq + 1
  WHERE workspace_id = p_workspace_id AND id = p_project_id
  RETURNING id, key, task_seq INTO v_proj;

  v_task_key := v_proj.key || '-' || v_proj.task_seq::text;

  INSERT INTO public.tasks (
    workspace_id, project_id, milestone_id, task_key, title, description,
    status, priority, labels, start_date, due_date, estimated_hours, created_by_membership_id
  )
  VALUES (
    p_workspace_id, p_project_id, p_milestone_id, v_task_key, trim(p_title), trim(COALESCE(p_description, '')),
    CASE WHEN p_status IN ('backlog','todo','in_progress','in_review','completed','blocked') THEN p_status ELSE 'todo' END,
    CASE WHEN p_priority IN ('low','medium','high','urgent') THEN p_priority ELSE 'medium' END,
    COALESCE(p_labels, '{}'::text[]), p_start_date, p_due_date, p_estimated_hours, v_caller_mem
  )
  RETURNING id INTO v_task_id;

  IF p_assignee_profile_id IS NOT NULL THEN
    IF NOT public.has_permission(p_workspace_id, 'tasks.assign') AND p_assignee_profile_id <> auth.uid() THEN
      RAISE EXCEPTION 'Missing permission: tasks.assign' USING ERRCODE = '42501';
    END IF;
    SELECT id INTO v_assignee_mem FROM public.memberships WHERE workspace_id = p_workspace_id AND profile_id = p_assignee_profile_id AND status = 'active';
    IF v_assignee_mem IS NOT NULL THEN
      INSERT INTO public.task_assignments (workspace_id, task_id, membership_id, assigned_by_membership_id)
      VALUES (p_workspace_id, v_task_id, v_assignee_mem, v_caller_mem)
      ON CONFLICT DO NOTHING;

      IF v_assignee_mem <> v_caller_mem THEN
        INSERT INTO public.notifications (workspace_id, recipient_membership_id, type, title, body, link)
        VALUES (p_workspace_id, v_assignee_mem, 'task_assigned', 'Task assigned: ' || v_task_key, trim(p_title), '/projects/' || p_project_id::text);
      END IF;
      v_avail := public.check_assignee_availability(p_workspace_id, p_assignee_profile_id, p_due_date, p_project_id);
    END IF;
  END IF;

  RETURN jsonb_build_object('taskId', v_task_id, 'taskKey', v_task_key, 'availabilityCheck', v_avail);
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Communication Helpers (Reactions, Read Receipts, Convert-to-Task, DMs)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.toggle_message_reaction(
  p_workspace_id uuid,
  p_message_id uuid,
  p_emoji text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_ch_id uuid;
  v_emoji text := trim(COALESCE(p_emoji, ''));
BEGIN
  IF v_mem IS NULL OR v_emoji = '' THEN RAISE EXCEPTION 'Invalid request' USING ERRCODE = '22023'; END IF;
  SELECT channel_id INTO v_ch_id FROM public.messages WHERE workspace_id = p_workspace_id AND id = p_message_id;
  IF NOT FOUND OR NOT public.is_channel_accessible(p_workspace_id, v_ch_id) THEN
    RAISE EXCEPTION 'Message not accessible' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.message_reactions
    WHERE workspace_id = p_workspace_id AND message_id = p_message_id AND membership_id = v_mem AND emoji = v_emoji
  ) THEN
    DELETE FROM public.message_reactions
    WHERE workspace_id = p_workspace_id AND message_id = p_message_id AND membership_id = v_mem AND emoji = v_emoji;
  ELSE
    INSERT INTO public.message_reactions (workspace_id, message_id, membership_id, emoji)
    VALUES (p_workspace_id, p_message_id, v_mem, v_emoji);
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('emoji', emoji, 'userIds', user_ids))
    FROM (
      SELECT mr.emoji, jsonb_agg(m.profile_id ORDER BY mr.created_at) AS user_ids
      FROM public.message_reactions mr
      JOIN public.memberships m ON m.id = mr.membership_id
      WHERE mr.workspace_id = p_workspace_id AND mr.message_id = p_message_id
      GROUP BY mr.emoji
    ) agg
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_channel_read(p_workspace_id uuid, p_channel_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
BEGIN
  IF v_mem IS NULL OR NOT public.is_channel_accessible(p_workspace_id, p_channel_id) THEN
    RETURN;
  END IF;

  INSERT INTO public.channel_members (workspace_id, channel_id, membership_id, last_read_at)
  VALUES (p_workspace_id, p_channel_id, v_mem, now())
  ON CONFLICT (workspace_id, channel_id, membership_id) DO UPDATE SET last_read_at = now();

  -- Record read receipts for the 40 most recent unread messages in this channel
  INSERT INTO public.message_read_receipts (workspace_id, message_id, membership_id)
  SELECT p_workspace_id, m.id, v_mem
  FROM public.messages m
  WHERE m.workspace_id = p_workspace_id
    AND m.channel_id = p_channel_id
    AND m.parent_message_id IS NULL
    AND m.deleted_at IS NULL
    AND m.author_membership_id <> v_mem
  ORDER BY m.created_at DESC
  LIMIT 40
  ON CONFLICT DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.convert_message_to_task(
  p_workspace_id uuid,
  p_message_id uuid,
  p_project_id uuid,
  p_title text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_msg record;
  v_title text;
BEGIN
  SELECT m.* INTO v_msg FROM public.messages m WHERE m.workspace_id = p_workspace_id AND m.id = p_message_id;
  IF NOT FOUND OR NOT public.is_channel_accessible(p_workspace_id, v_msg.channel_id) THEN
    RAISE EXCEPTION 'Message not found or access denied' USING ERRCODE = '42501';
  END IF;
  v_title := COALESCE(NULLIF(trim(p_title), ''), left(v_msg.body, 140));
  RETURN public.create_workspace_task(
    p_workspace_id, p_project_id, v_title, 'Converted from channel message:\n\n' || v_msg.body
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.start_conversation(
  p_workspace_id uuid,
  p_participant_profile_ids uuid[],
  p_title text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_caller_mem uuid := public.current_membership_id(p_workspace_id);
  v_all_mems uuid[];
  v_direct_key text;
  v_conv_id uuid;
  v_is_group boolean;
  v_m uuid;
BEGIN
  IF v_caller_mem IS NULL OR NOT public.has_permission(p_workspace_id, 'direct_messages.send') THEN
    RAISE EXCEPTION 'Missing permission: direct_messages.send' USING ERRCODE = '42501';
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT id FROM (
      SELECT v_caller_mem AS id
      UNION
      SELECT m.id FROM public.memberships m
      WHERE m.workspace_id = p_workspace_id
        AND m.profile_id = ANY (COALESCE(p_participant_profile_ids, '{}'::uuid[]))
        AND m.status = 'active'
    ) s ORDER BY id
  ) INTO v_all_mems;

  IF COALESCE(array_length(v_all_mems, 1), 0) < 2 THEN
    RAISE EXCEPTION 'Select at least one active workspace member' USING ERRCODE = '22023';
  END IF;

  v_is_group := array_length(v_all_mems, 1) > 2 OR trim(COALESCE(p_title, '')) <> '';

  IF NOT v_is_group THEN
    v_direct_key := v_all_mems[1]::text || ':' || v_all_mems[2]::text;
    SELECT id INTO v_conv_id FROM public.conversations WHERE workspace_id = p_workspace_id AND direct_key = v_direct_key;
    IF v_conv_id IS NOT NULL THEN
      RETURN v_conv_id;
    END IF;
  END IF;

  INSERT INTO public.conversations (workspace_id, title, is_group, direct_key, created_by_membership_id, last_message_at)
  VALUES (p_workspace_id, left(trim(COALESCE(p_title, '')), 120), v_is_group, v_direct_key, v_caller_mem, now())
  RETURNING id INTO v_conv_id;

  FOREACH v_m IN ARRAY v_all_mems LOOP
    INSERT INTO public.conversation_members (workspace_id, conversation_id, membership_id)
    VALUES (p_workspace_id, v_conv_id, v_m)
    ON CONFLICT DO NOTHING;
  END LOOP;

  RETURN v_conv_id;
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. Workforce Management (Leave, WFH, Self-Approval Block, Redaction, Calendar)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.submit_leave_request(
  p_workspace_id uuid,
  p_leave_type text,
  p_start_date date,
  p_end_date date,
  p_reason text DEFAULT '',
  p_is_sensitive boolean DEFAULT false,
  p_attachment_id uuid DEFAULT NULL,
  p_approver_profile_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_days numeric(5,1);
  v_approver_mem uuid;
  v_req_id uuid;
  v_name text;
BEGIN
  IF v_mem IS NULL OR NOT public.has_permission(p_workspace_id, 'leave.request') THEN
    RAISE EXCEPTION 'Missing permission: leave.request' USING ERRCODE = '42501';
  END IF;
  IF p_end_date < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after start date' USING ERRCODE = '22023';
  END IF;

  v_days := (p_end_date - p_start_date + 1)::numeric(5,1);

  -- Check overlapping approved or pending leave/WFH
  IF EXISTS (
    SELECT 1 FROM public.leave_requests
    WHERE workspace_id = p_workspace_id AND membership_id = v_mem
      AND status IN ('pending', 'approved')
      AND daterange(start_date, end_date, '[]') && daterange(p_start_date, p_end_date, '[]')
  ) THEN
    RAISE EXCEPTION 'Dates overlap an existing pending or approved leave request' USING ERRCODE = '23P01';
  END IF;

  IF p_approver_profile_id IS NOT NULL THEN
    SELECT id INTO v_approver_mem FROM public.memberships
    WHERE workspace_id = p_workspace_id AND profile_id = p_approver_profile_id AND status = 'active' AND id <> v_mem;
  END IF;

  INSERT INTO public.leave_requests (
    workspace_id, membership_id, leave_type, start_date, end_date, days,
    reason, is_sensitive, attachment_id, assigned_approver_membership_id
  )
  VALUES (
    p_workspace_id, v_mem, p_leave_type, p_start_date, p_end_date, v_days,
    trim(COALESCE(p_reason, '')), COALESCE(p_is_sensitive, false), p_attachment_id, v_approver_mem
  )
  RETURNING id INTO v_req_id;

  INSERT INTO public.approval_history (workspace_id, request_kind, request_id, subject_membership_id, actor_membership_id, action, note)
  VALUES (p_workspace_id, 'leave', v_req_id, v_mem, v_mem, 'submitted', CASE WHEN p_is_sensitive THEN 'Sensitive leave request submitted' ELSE 'Leave request submitted' END);

  IF v_approver_mem IS NOT NULL THEN
    SELECT full_name INTO v_name FROM public.profiles WHERE id = auth.uid();
    INSERT INTO public.notifications (workspace_id, recipient_membership_id, type, title, body, link)
    VALUES (p_workspace_id, v_approver_mem, 'workforce_request', 'New leave request', COALESCE(v_name, 'A teammate') || ' requested ' || v_days::text || ' day(s) of ' || p_leave_type || ' leave.', '/workforce');
  END IF;

  PERFORM public.write_audit_log(p_workspace_id, 'leave.submitted', 'leave_request', v_req_id::text, 'success', jsonb_build_object('days', v_days, 'type', p_leave_type, 'sensitive', p_is_sensitive));
  RETURN v_req_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_wfh_request(
  p_workspace_id uuid,
  p_start_date date,
  p_end_date date,
  p_reason text DEFAULT '',
  p_approver_profile_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_days numeric(5,1);
  v_approver_mem uuid;
  v_req_id uuid;
  v_name text;
BEGIN
  IF v_mem IS NULL OR NOT public.has_permission(p_workspace_id, 'wfh.request') THEN
    RAISE EXCEPTION 'Missing permission: wfh.request' USING ERRCODE = '42501';
  END IF;
  IF p_end_date < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after start date' USING ERRCODE = '22023';
  END IF;

  v_days := (p_end_date - p_start_date + 1)::numeric(5,1);

  IF EXISTS (
    SELECT 1 FROM public.wfh_requests
    WHERE workspace_id = p_workspace_id AND membership_id = v_mem
      AND status IN ('pending', 'approved')
      AND daterange(start_date, end_date, '[]') && daterange(p_start_date, p_end_date, '[]')
  ) THEN
    RAISE EXCEPTION 'Dates overlap an existing pending or approved WFH request' USING ERRCODE = '23P01';
  END IF;

  IF p_approver_profile_id IS NOT NULL THEN
    SELECT id INTO v_approver_mem FROM public.memberships
    WHERE workspace_id = p_workspace_id AND profile_id = p_approver_profile_id AND status = 'active' AND id <> v_mem;
  END IF;

  INSERT INTO public.wfh_requests (workspace_id, membership_id, start_date, end_date, days, reason, assigned_approver_membership_id)
  VALUES (p_workspace_id, v_mem, p_start_date, p_end_date, v_days, trim(COALESCE(p_reason, '')), v_approver_mem)
  RETURNING id INTO v_req_id;

  INSERT INTO public.approval_history (workspace_id, request_kind, request_id, subject_membership_id, actor_membership_id, action, note)
  VALUES (p_workspace_id, 'wfh', v_req_id, v_mem, v_mem, 'submitted', 'WFH request submitted');

  IF v_approver_mem IS NOT NULL THEN
    SELECT full_name INTO v_name FROM public.profiles WHERE id = auth.uid();
    INSERT INTO public.notifications (workspace_id, recipient_membership_id, type, title, body, link)
    VALUES (p_workspace_id, v_approver_mem, 'workforce_request', 'New WFH request', COALESCE(v_name, 'A teammate') || ' requested ' || v_days::text || ' day(s) working from home.', '/workforce');
  END IF;

  PERFORM public.write_audit_log(p_workspace_id, 'wfh.submitted', 'wfh_request', v_req_id::text, 'success', jsonb_build_object('days', v_days));
  RETURN v_req_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_workforce_request(
  p_workspace_id uuid,
  p_kind text,
  p_request_id uuid,
  p_decision text,
  p_note text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_actor_mem uuid := public.current_membership_id(p_workspace_id);
  v_req record;
  v_d date;
  v_req_perm text;
BEGIN
  IF v_actor_mem IS NULL THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  IF p_kind NOT IN ('leave', 'wfh') THEN RAISE EXCEPTION 'Invalid request kind' USING ERRCODE = '22023'; END IF;
  IF p_decision NOT IN ('approved', 'rejected', 'clarification_requested') THEN RAISE EXCEPTION 'Invalid decision' USING ERRCODE = '22023'; END IF;

  v_req_perm := p_kind || '.' || CASE WHEN p_decision = 'approved' THEN 'approve' ELSE 'reject' END;
  IF NOT public.has_permission(p_workspace_id, v_req_perm) THEN
    RAISE EXCEPTION 'Missing permission: %', v_req_perm USING ERRCODE = '42501';
  END IF;

  IF p_kind = 'leave' THEN
    SELECT * INTO v_req FROM public.leave_requests WHERE workspace_id = p_workspace_id AND id = p_request_id FOR UPDATE;
  ELSE
    SELECT * INTO v_req FROM public.wfh_requests WHERE workspace_id = p_workspace_id AND id = p_request_id FOR UPDATE;
  END IF;

  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002'; END IF;
  IF v_req.membership_id = v_actor_mem THEN
    PERFORM public.write_audit_log(p_workspace_id, p_kind || '.self_approval_blocked', p_kind || '_request', p_request_id::text, 'denied', '{}'::jsonb);
    RAISE EXCEPTION 'You cannot approve or reject your own request' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_in_managed_team_scope(p_workspace_id, v_req.membership_id) THEN
    RAISE EXCEPTION 'Employee is outside your authorized approval scope' USING ERRCODE = '42501';
  END IF;
  IF v_req.status NOT IN ('pending', 'clarification_requested') THEN
    RAISE EXCEPTION 'Only pending requests can be decided' USING ERRCODE = '22023';
  END IF;

  -- Re-check overlapping approved leave/WFH under row lock
  IF p_decision = 'approved' THEN
    IF EXISTS (
      SELECT 1 FROM public.leave_requests
      WHERE workspace_id = p_workspace_id AND membership_id = v_req.membership_id AND status = 'approved'
        AND id <> CASE WHEN p_kind = 'leave' THEN p_request_id ELSE '00000000-0000-0000-0000-000000000000'::uuid END
        AND daterange(start_date, end_date, '[]') && daterange(v_req.start_date, v_req.end_date, '[]')
    ) OR EXISTS (
      SELECT 1 FROM public.wfh_requests
      WHERE workspace_id = p_workspace_id AND membership_id = v_req.membership_id AND status = 'approved'
        AND id <> CASE WHEN p_kind = 'wfh' THEN p_request_id ELSE '00000000-0000-0000-0000-000000000000'::uuid END
        AND daterange(start_date, end_date, '[]') && daterange(v_req.start_date, v_req.end_date, '[]')
    ) THEN
      RAISE EXCEPTION 'Cannot approve: overlaps another already-approved leave or WFH request' USING ERRCODE = '23P01';
    END IF;
  END IF;

  IF p_kind = 'leave' THEN
    UPDATE public.leave_requests
    SET status = p_decision, decided_by_membership_id = v_actor_mem, decision_note = trim(COALESCE(p_note, '')), decided_at = now()
    WHERE id = p_request_id;

    IF p_decision = 'approved' THEN
      INSERT INTO public.leave_balances (workspace_id, membership_id, year)
      VALUES (p_workspace_id, v_req.membership_id, EXTRACT(YEAR FROM v_req.start_date)::integer)
      ON CONFLICT DO NOTHING;

      UPDATE public.leave_balances
      SET
        annual_used = annual_used + CASE WHEN v_req.leave_type = 'annual' THEN v_req.days ELSE 0 END,
        sick_used = sick_used + CASE WHEN v_req.leave_type = 'sick' THEN v_req.days ELSE 0 END,
        casual_used = casual_used + CASE WHEN v_req.leave_type = 'casual' THEN v_req.days ELSE 0 END,
        emergency_used = emergency_used + CASE WHEN v_req.leave_type = 'emergency' THEN v_req.days ELSE 0 END
      WHERE workspace_id = p_workspace_id AND membership_id = v_req.membership_id AND year = EXTRACT(YEAR FROM v_req.start_date)::integer;

      FOR v_d IN SELECT generate_series(v_req.start_date, v_req.end_date, '1 day'::interval)::date LOOP
        INSERT INTO public.employee_availability (workspace_id, membership_id, availability_date, status, source, source_request_id)
        VALUES (p_workspace_id, v_req.membership_id, v_d, 'on_leave', 'leave_request', p_request_id)
        ON CONFLICT (workspace_id, membership_id, availability_date) DO UPDATE SET status = 'on_leave', source = 'leave_request', source_request_id = p_request_id;
      END LOOP;
    END IF;
  ELSE
    UPDATE public.wfh_requests
    SET status = p_decision, decided_by_membership_id = v_actor_mem, decision_note = trim(COALESCE(p_note, '')), decided_at = now()
    WHERE id = p_request_id;

    IF p_decision = 'approved' THEN
      FOR v_d IN SELECT generate_series(v_req.start_date, v_req.end_date, '1 day'::interval)::date LOOP
        INSERT INTO public.employee_availability (workspace_id, membership_id, availability_date, status, source, source_request_id)
        VALUES (p_workspace_id, v_req.membership_id, v_d, 'wfh', 'wfh_request', p_request_id)
        ON CONFLICT (workspace_id, membership_id, availability_date) DO UPDATE SET status = 'wfh', source = 'wfh_request', source_request_id = p_request_id;
      END LOOP;
    END IF;
  END IF;

  INSERT INTO public.approval_history (workspace_id, request_kind, request_id, subject_membership_id, actor_membership_id, action, note)
  VALUES (p_workspace_id, p_kind, p_request_id, v_req.membership_id, v_actor_mem, p_decision, trim(COALESCE(p_note, '')));

  INSERT INTO public.notifications (workspace_id, recipient_membership_id, type, title, body, link)
  VALUES (
    p_workspace_id, v_req.membership_id, 'workforce_decision',
    upper(p_kind) || ' request ' || replace(p_decision, '_', ' '),
    'Your ' || p_kind || ' request (' || v_req.start_date::text || ' to ' || v_req.end_date::text || ') was ' || replace(p_decision, '_', ' ') || '.',
    '/my-requests'
  );

  PERFORM public.write_audit_log(p_workspace_id, p_kind || '.' || p_decision, p_kind || '_request', p_request_id::text, 'success', jsonb_build_object('note', left(trim(COALESCE(p_note, '')), 120)));
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_workforce_request(
  p_workspace_id uuid,
  p_kind text,
  p_request_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_req record;
BEGIN
  IF v_mem IS NULL THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  IF p_kind = 'leave' THEN
    SELECT * INTO v_req FROM public.leave_requests WHERE workspace_id = p_workspace_id AND id = p_request_id AND membership_id = v_mem FOR UPDATE;
  ELSE
    SELECT * INTO v_req FROM public.wfh_requests WHERE workspace_id = p_workspace_id AND id = p_request_id AND membership_id = v_mem FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002'; END IF;
  IF v_req.status NOT IN ('pending', 'clarification_requested') THEN
    RAISE EXCEPTION 'Only pending requests can be cancelled' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'leave' THEN
    UPDATE public.leave_requests SET status = 'cancelled' WHERE id = p_request_id;
  ELSE
    UPDATE public.wfh_requests SET status = 'cancelled' WHERE id = p_request_id;
  END IF;
  INSERT INTO public.approval_history (workspace_id, request_kind, request_id, subject_membership_id, actor_membership_id, action, note)
  VALUES (p_workspace_id, p_kind, p_request_id, v_mem, v_mem, 'cancelled', 'Cancelled by requester');
END;
$$;

CREATE OR REPLACE FUNCTION public.set_daily_availability(
  p_workspace_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
BEGIN
  IF v_mem IS NULL THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('in_office', 'wfh') THEN
    RAISE EXCEPTION 'Status must be in_office or wfh' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.employee_availability (workspace_id, membership_id, availability_date, status, source)
  VALUES (p_workspace_id, v_mem, CURRENT_DATE, p_status, 'checkin')
  ON CONFLICT (workspace_id, membership_id, availability_date) DO UPDATE
  SET status = EXCLUDED.status, source = 'checkin', updated_at = now();
  RETURN jsonb_build_object('date', CURRENT_DATE, 'status', p_status);
END;
$$;

-- Returns redacted workforce dashboard for authorized managers & company admins
CREATE OR REPLACE FUNCTION public.get_workforce_dashboard(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_can_sensitive boolean;
  v_availability jsonb;
  v_leave jsonb;
  v_wfh jsonb;
  v_upcoming jsonb;
  v_calendar jsonb;
  v_in_office integer := 0;
  v_wfh_today integer := 0;
  v_on_leave integer := 0;
  v_unknown integer := 0;
  v_pending_leave integer := 0;
  v_pending_wfh integer := 0;
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'workforce.view') THEN
    RAISE EXCEPTION 'Missing permission: workforce.view' USING ERRCODE = '42501';
  END IF;
  v_can_sensitive := public.has_permission(p_workspace_id, 'workforce.sensitive.view');

  WITH scoped AS (
    SELECT m.id AS membership_id, p.id AS profile_id, p.full_name, p.avatar_url, e.designation,
           d.name AS department_name,
           CASE
             WHEN EXISTS (SELECT 1 FROM public.leave_requests lr WHERE lr.workspace_id = p_workspace_id AND lr.membership_id = m.id AND lr.status = 'approved' AND CURRENT_DATE BETWEEN lr.start_date AND lr.end_date)
               OR EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = m.id AND ea.availability_date = CURRENT_DATE AND ea.status IN ('on_leave','out_of_office'))
               THEN 'on_leave'
             WHEN EXISTS (SELECT 1 FROM public.wfh_requests wr WHERE wr.workspace_id = p_workspace_id AND wr.membership_id = m.id AND wr.status = 'approved' AND CURRENT_DATE BETWEEN wr.start_date AND wr.end_date)
               OR EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = m.id AND ea.availability_date = CURRENT_DATE AND ea.status = 'wfh')
               THEN 'wfh'
             WHEN EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = m.id AND ea.availability_date = CURRENT_DATE AND ea.status = 'in_office')
               THEN 'in_office'
             ELSE 'unknown_no_leave'
           END AS planned_state
    FROM public.memberships m
    JOIN public.profiles p ON p.id = m.profile_id
    LEFT JOIN public.employees e ON e.workspace_id = m.workspace_id AND e.membership_id = m.id
    LEFT JOIN public.departments d ON d.workspace_id = m.workspace_id AND d.id = e.department_id
    WHERE m.workspace_id = p_workspace_id
      AND m.status = 'active'
      AND (m.profile_id = auth.uid() OR public.is_in_managed_team_scope(p_workspace_id, m.id))
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'employeeId', profile_id,
      'name', full_name,
      'avatarUrl', avatar_url,
      'designation', COALESCE(designation, 'Team Member'),
      'departmentName', COALESCE(department_name, ''),
      'plannedState', planned_state
    ) ORDER BY full_name), '[]'::jsonb),
    count(*) FILTER (WHERE planned_state = 'in_office')::int,
    count(*) FILTER (WHERE planned_state = 'wfh')::int,
    count(*) FILTER (WHERE planned_state = 'on_leave')::int,
    count(*) FILTER (WHERE planned_state = 'unknown_no_leave')::int
  INTO v_availability, v_in_office, v_wfh_today, v_on_leave, v_unknown
  FROM scoped;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', lr.id,
    'kind', 'leave',
    'employeeId', p.id,
    'employeeName', p.full_name,
    'employeeAvatar', p.avatar_url,
    'leaveType', lr.leave_type,
    'startDate', lr.start_date,
    'endDate', lr.end_date,
    'days', lr.days,
    'isSensitive', lr.is_sensitive,
    'reasonRedacted', (lr.is_sensitive AND NOT v_can_sensitive AND p.id <> auth.uid()),
    'reason', CASE WHEN lr.is_sensitive AND NOT v_can_sensitive AND p.id <> auth.uid() THEN 'Restricted — requires workforce.sensitive.view' ELSE lr.reason END,
    'attachmentId', CASE WHEN lr.is_sensitive AND NOT v_can_sensitive AND p.id <> auth.uid() THEN NULL ELSE lr.attachment_id END,
    'status', lr.status,
    'decisionNote', lr.decision_note,
    'decidedByName', (SELECT dp.full_name FROM public.memberships dm JOIN public.profiles dp ON dp.id = dm.profile_id WHERE dm.id = lr.decided_by_membership_id),
    'createdAt', lr.created_at
  ) ORDER BY lr.created_at DESC), '[]'::jsonb)
  INTO v_leave
  FROM public.leave_requests lr
  JOIN public.memberships m ON m.id = lr.membership_id
  JOIN public.profiles p ON p.id = m.profile_id
  WHERE lr.workspace_id = p_workspace_id
    AND public.has_permission(p_workspace_id, 'leave.view.team')
    AND public.is_in_managed_team_scope(p_workspace_id, lr.membership_id);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', wr.id,
    'kind', 'wfh',
    'employeeId', p.id,
    'employeeName', p.full_name,
    'employeeAvatar', p.avatar_url,
    'startDate', wr.start_date,
    'endDate', wr.end_date,
    'days', wr.days,
    'reason', wr.reason,
    'status', wr.status,
    'decisionNote', wr.decision_note,
    'createdAt', wr.created_at
  ) ORDER BY wr.created_at DESC), '[]'::jsonb)
  INTO v_wfh
  FROM public.wfh_requests wr
  JOIN public.memberships m ON m.id = wr.membership_id
  JOIN public.profiles p ON p.id = m.profile_id
  WHERE wr.workspace_id = p_workspace_id
    AND public.has_permission(p_workspace_id, 'wfh.view.team')
    AND public.is_in_managed_team_scope(p_workspace_id, wr.membership_id);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', lr.id,
    'employeeId', p.id,
    'employeeName', p.full_name,
    'leaveType', lr.leave_type,
    'startDate', lr.start_date,
    'endDate', lr.end_date,
    'days', lr.days
  ) ORDER BY lr.start_date ASC), '[]'::jsonb)
  INTO v_upcoming
  FROM public.leave_requests lr
  JOIN public.memberships m ON m.id = lr.membership_id
  JOIN public.profiles p ON p.id = m.profile_id
  WHERE lr.workspace_id = p_workspace_id
    AND lr.status = 'approved'
    AND lr.start_date > CURRENT_DATE
    AND lr.start_date <= CURRENT_DATE + interval '60 days'
    AND public.is_in_managed_team_scope(p_workspace_id, lr.membership_id);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'date', ea.availability_date,
    'employeeId', p.id,
    'employeeName', p.full_name,
    'status', ea.status
  ) ORDER BY ea.availability_date ASC, p.full_name ASC), '[]'::jsonb)
  INTO v_calendar
  FROM public.employee_availability ea
  JOIN public.memberships m ON m.id = ea.membership_id
  JOIN public.profiles p ON p.id = m.profile_id
  WHERE ea.workspace_id = p_workspace_id
    AND ea.availability_date BETWEEN CURRENT_DATE - interval '14 days' AND CURRENT_DATE + interval '45 days'
    AND (m.profile_id = auth.uid() OR public.is_in_managed_team_scope(p_workspace_id, ea.membership_id));

  SELECT count(*)::int INTO v_pending_leave FROM public.leave_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id);
  SELECT count(*)::int INTO v_pending_wfh FROM public.wfh_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id);

  RETURN jsonb_build_object(
    'summary', jsonb_build_object(
      'inOfficeToday', v_in_office,
      'wfhToday', v_wfh_today,
      'onLeaveToday', v_on_leave,
      'unknownToday', v_unknown,
      'pendingLeave', v_pending_leave,
      'pendingWfh', v_pending_wfh,
      'upcomingLeaveCount', jsonb_array_length(v_upcoming)
    ),
    'availability', v_availability,
    'upcomingLeave', v_upcoming,
    'leaveRequests', v_leave,
    'wfhRequests', v_wfh,
    'calendarEntries', v_calendar,
    'canSeeSensitive', v_can_sensitive
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. Overview, Analytics, Search, Announcements, Billing & Security Events
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.acknowledge_announcement(p_workspace_id uuid, p_announcement_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
BEGIN
  IF v_mem IS NULL THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  UPDATE public.announcements
  SET acknowledged_by = ARRAY(SELECT DISTINCT unnest(acknowledged_by || auth.uid()))
  WHERE workspace_id = p_workspace_id AND id = p_announcement_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.search_workspace(p_workspace_id uuid, p_query text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_q text := trim(COALESCE(p_query, ''));
  v_like text;
BEGIN
  IF NOT public.is_workspace_member(p_workspace_id) OR char_length(v_q) < 2 THEN
    RETURN jsonb_build_object('channels', '[]'::jsonb, 'messages', '[]'::jsonb, 'projects', '[]'::jsonb, 'tasks', '[]'::jsonb, 'employees', '[]'::jsonb, 'files', '[]'::jsonb);
  END IF;
  v_like := '%' || v_q || '%';

  RETURN jsonb_build_object(
    'channels', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'type', c.channel_type))
      FROM public.channels c
      WHERE c.workspace_id = p_workspace_id AND c.channel_type <> 'project' AND public.is_channel_accessible(p_workspace_id, c.id)
        AND (c.name ILIKE v_like OR c.description ILIKE v_like)
      LIMIT 6
    ), '[]'::jsonb),
    'messages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'channelId', m.channel_id, 'body', left(m.body, 140), 'createdAt', m.created_at))
      FROM public.messages m
      WHERE m.workspace_id = p_workspace_id AND m.deleted_at IS NULL AND public.is_channel_accessible(p_workspace_id, m.channel_id)
        AND m.body ILIKE v_like
      LIMIT 6
    ), '[]'::jsonb),
    'projects', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pr.id, 'key', pr.key, 'name', pr.name, 'status', pr.status))
      FROM public.projects pr
      WHERE pr.workspace_id = p_workspace_id AND public.is_project_accessible(p_workspace_id, pr.id)
        AND (pr.name ILIKE v_like OR pr.key ILIKE v_like OR pr.description ILIKE v_like)
      LIMIT 6
    ), '[]'::jsonb),
    'tasks', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', t.id, 'projectId', t.project_id, 'key', t.task_key, 'title', t.title, 'status', t.status))
      FROM public.tasks t
      WHERE t.workspace_id = p_workspace_id AND public.has_permission(p_workspace_id, 'tasks.view')
        AND public.is_project_accessible(p_workspace_id, t.project_id)
        AND (t.title ILIKE v_like OR t.task_key ILIKE v_like)
      LIMIT 8
    ), '[]'::jsonb),
    'employees', CASE WHEN public.has_permission(p_workspace_id, 'users.view') THEN COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email, 'designation', COALESCE(e.designation, '')))
      FROM public.memberships m
      JOIN public.profiles p ON p.id = m.profile_id
      LEFT JOIN public.employees e ON e.workspace_id = m.workspace_id AND e.membership_id = m.id
      WHERE m.workspace_id = p_workspace_id AND m.status = 'active'
        AND (p.full_name ILIKE v_like OR p.email ILIKE v_like OR COALESCE(e.designation, '') ILIKE v_like)
      LIMIT 6
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'files', CASE WHEN public.has_permission(p_workspace_id, 'files.download') THEN COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', a.id, 'originalName', a.original_name, 'scopeType', a.scope_type))
      FROM public.attachments a
      WHERE a.workspace_id = p_workspace_id
        AND a.original_name ILIKE v_like
        AND (a.project_id IS NULL OR public.is_project_accessible(p_workspace_id, a.project_id))
        AND (a.is_sensitive = false OR public.has_permission(p_workspace_id, 'workforce.sensitive.view') OR a.uploaded_by_membership_id = public.current_membership_id(p_workspace_id))
      LIMIT 6
    ), '[]'::jsonb) ELSE '[]'::jsonb END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_workspace_overview(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
BEGIN
  IF v_mem IS NULL THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;

  RETURN jsonb_build_object(
    'stats', jsonb_build_object(
      'members', (SELECT count(*)::int FROM public.memberships WHERE workspace_id = p_workspace_id AND status = 'active'),
      'projects', (SELECT count(*)::int FROM public.projects WHERE workspace_id = p_workspace_id AND is_archived = false AND public.is_project_accessible(p_workspace_id, id)),
      'myOpenTasks', (SELECT count(*)::int FROM public.task_assignments ta JOIN public.tasks t ON t.id = ta.task_id WHERE ta.workspace_id = p_workspace_id AND ta.membership_id = v_mem AND t.status <> 'completed'),
      'unreadNotifications', (SELECT count(*)::int FROM public.notifications WHERE workspace_id = p_workspace_id AND recipient_membership_id = v_mem AND is_read = false),
      'pendingApprovals', CASE WHEN public.has_permission(p_workspace_id, 'workforce.view') THEN (
        (SELECT count(*)::int FROM public.leave_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id)) +
        (SELECT count(*)::int FROM public.wfh_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id))
      ) ELSE 0 END,
      'channels', (SELECT count(*)::int FROM public.channels WHERE workspace_id = p_workspace_id AND channel_type <> 'project' AND public.is_channel_accessible(p_workspace_id, id))
    ),
    'myTasks', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', t.id, 'projectId', t.project_id, 'projectName', pr.name, 'key', t.task_key,
        'title', t.title, 'status', t.status, 'priority', t.priority, 'dueDate', t.due_date
      ) ORDER BY t.due_date ASC NULLS LAST, t.created_at DESC)
      FROM public.task_assignments ta
      JOIN public.tasks t ON t.id = ta.task_id
      JOIN public.projects pr ON pr.id = t.project_id
      WHERE ta.workspace_id = p_workspace_id AND ta.membership_id = v_mem AND t.status <> 'completed'
      LIMIT 8
    ), '[]'::jsonb),
    'recentProjects', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', pr.id, 'key', pr.key, 'name', pr.name, 'status', pr.status, 'visibility', pr.visibility,
        'targetDate', pr.target_date,
        'totalTasks', (SELECT count(*)::int FROM public.tasks t WHERE t.project_id = pr.id),
        'completedTasks', (SELECT count(*)::int FROM public.tasks t WHERE t.project_id = pr.id AND t.status = 'completed')
      ) ORDER BY pr.updated_at DESC)
      FROM public.projects pr
      WHERE pr.workspace_id = p_workspace_id AND pr.is_archived = false AND public.is_project_accessible(p_workspace_id, pr.id)
      LIMIT 5
    ), '[]'::jsonb),
    'announcements', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', a.id, 'title', a.title, 'body', a.body, 'priority', a.priority,
        'isPinned', a.is_pinned, 'createdAt', a.created_at, 'authorName', p.full_name,
        'acknowledged', auth.uid() = ANY(a.acknowledged_by)
      ) ORDER BY a.is_pinned DESC, a.created_at DESC)
      FROM public.announcements a
      JOIN public.memberships m ON m.id = a.author_membership_id
      JOIN public.profiles p ON p.id = m.profile_id
      WHERE a.workspace_id = p_workspace_id
      LIMIT 4
    ), '[]'::jsonb),
    'recentActivity', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', al.id, 'action', al.action, 'actorEmail', al.actor_email,
        'resourceType', al.resource_type, 'createdAt', al.created_at
      ) ORDER BY al.created_at DESC)
      FROM public.audit_logs al
      WHERE al.workspace_id = p_workspace_id
        AND (public.has_permission(p_workspace_id, 'audit.view') OR al.actor_profile_id = auth.uid())
      LIMIT 8
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_workspace_analytics(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'analytics.view') THEN
    RAISE EXCEPTION 'Missing permission: analytics.view' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'summary', jsonb_build_object(
      'activeMembers', (SELECT count(*)::int FROM public.memberships WHERE workspace_id = p_workspace_id AND status = 'active'),
      'totalProjects', (SELECT count(*)::int FROM public.projects WHERE workspace_id = p_workspace_id),
      'totalTasks', (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id),
      'completedTasks', (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id AND status = 'completed'),
      'messagesLast30d', (SELECT count(*)::int FROM public.messages WHERE workspace_id = p_workspace_id AND created_at >= now() - interval '30 days'),
      'storageBytes', COALESCE((SELECT sum(size_bytes)::bigint FROM public.attachments WHERE workspace_id = p_workspace_id), 0)
    ),
    'tasksByStatus', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('status', status, 'count', cnt))
      FROM (SELECT status, count(*)::int AS cnt FROM public.tasks WHERE workspace_id = p_workspace_id GROUP BY status ORDER BY status) s
    ), '[]'::jsonb),
    'tasksByPriority', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('priority', priority, 'count', cnt))
      FROM (SELECT priority, count(*)::int AS cnt FROM public.tasks WHERE workspace_id = p_workspace_id GROUP BY priority ORDER BY priority) p
    ), '[]'::jsonb),
    'activityByDay', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('date', d::text, 'messages', COALESCE(mc, 0), 'tasks', COALESCE(tc, 0)) ORDER BY d)
      FROM generate_series(CURRENT_DATE - 13, CURRENT_DATE, '1 day'::interval)::date AS d
      LEFT JOIN (SELECT created_at::date AS dt, count(*)::int AS mc FROM public.messages WHERE workspace_id = p_workspace_id GROUP BY 1) m ON m.dt = d
      LEFT JOIN (SELECT created_at::date AS dt, count(*)::int AS tc FROM public.tasks WHERE workspace_id = p_workspace_id GROUP BY 1) t ON t.dt = d
    ), '[]'::jsonb),
    'membersByRole', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('role', name, 'count', cnt) ORDER BY cnt DESC)
      FROM (
        SELECT r.name, count(DISTINCT mr.membership_id)::int AS cnt
        FROM public.roles r
        LEFT JOIN public.membership_roles mr ON mr.workspace_id = r.workspace_id AND mr.role_id = r.id
        WHERE r.workspace_id = p_workspace_id
        GROUP BY r.name
      ) rr
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_usage_event(
  p_workspace_id uuid,
  p_event_type text DEFAULT 'api_request',
  p_quantity integer DEFAULT 1,
  p_idempotency_key text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NOT public.is_workspace_member(p_workspace_id) THEN RETURN; END IF;
  INSERT INTO public.usage_events (workspace_id, event_type, quantity, idempotency_key, actor_profile_id)
  VALUES (p_workspace_id, left(COALESCE(p_event_type, 'api_request'), 80), GREATEST(LEAST(COALESCE(p_quantity, 1), 10000), 1), p_idempotency_key, auth.uid())
  ON CONFLICT (idempotency_key) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.log_security_event(
  p_workspace_id uuid,
  p_event_type text,
  p_severity text DEFAULT 'info',
  p_description text DEFAULT '',
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF p_workspace_id IS NOT NULL AND NOT public.is_workspace_member(p_workspace_id) THEN RETURN; END IF;
  INSERT INTO public.security_events (workspace_id, actor_profile_id, event_type, severity, description, metadata)
  VALUES (
    p_workspace_id, auth.uid(), left(p_event_type, 100),
    CASE WHEN p_severity IN ('info','warning','high','critical') THEN p_severity ELSE 'info' END,
    left(COALESCE(p_description, ''), 1000), COALESCE(p_metadata, '{}'::jsonb)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 10. Super Admin Dashboard (Registry & Aggregates ONLY — zero confidential data)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_super_admin_dashboard()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Super Admin privileges required' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'summary', jsonb_build_object(
      'totalTenants', (SELECT count(*)::int FROM public.workspaces),
      'activeTenants', (SELECT count(*)::int FROM public.workspaces WHERE status = 'active'),
      'suspendedTenants', (SELECT count(*)::int FROM public.workspaces WHERE status = 'suspended'),
      'totalUsers', (SELECT count(*)::int FROM public.profiles),
      'totalIdentities', (SELECT count(*)::int FROM public.profiles),
      'activeMemberships', (SELECT count(*)::int FROM public.memberships WHERE status = 'active'),
      'totalOrganizations', (SELECT count(*)::int FROM public.organizations),
      'monthlyUsageEvents', COALESCE((SELECT sum(quantity)::bigint FROM public.usage_events WHERE occurred_at >= date_trunc('month', now())), 0),
      'estimatedMrrUsd', COALESCE((SELECT (sum(pl.monthly_price_cents) / 100)::int FROM public.workspaces w JOIN public.plans pl ON pl.key = w.plan_key WHERE w.status = 'active'), 0),
      'crossTenantBlocked', (SELECT count(*)::int FROM public.audit_logs WHERE outcome = 'denied' AND created_at >= now() - interval '30 days'),
      'failedLogins24h', (SELECT count(*)::int FROM public.security_events WHERE event_type ILIKE '%login%fail%' AND created_at >= now() - interval '24 hours')
    ),
    'tenants', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', w.id,
        'organizationId', w.organization_id,
        'name', w.name,
        'slug', w.slug,
        'email', w.contact_email,
        'industry', w.industry,
        'size', w.company_size,
        'plan', w.plan_key,
        'status', w.status,
        'monthlyApiLimit', w.monthly_api_limit,
        'memberCount', (SELECT count(*)::int FROM public.memberships m WHERE m.workspace_id = w.id AND m.status = 'active'),
        'monthlyUsage', COALESCE((SELECT sum(u.quantity)::bigint FROM public.usage_events u WHERE u.workspace_id = w.id AND u.occurred_at >= date_trunc('month', now())), 0),
        'createdAt', w.created_at
      ) ORDER BY w.created_at DESC)
      FROM public.workspaces w
    ), '[]'::jsonb),
    'auditLogs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', al.id, 'action', al.action, 'actorEmail', al.actor_email,
        'resourceType', al.resource_type, 'outcome', al.outcome, 'createdAt', al.created_at
      ) ORDER BY al.created_at DESC)
      FROM public.audit_logs al
      WHERE al.workspace_id IS NULL OR al.action LIKE 'workspace.%' OR al.action LIKE 'platform.%'
      LIMIT 30
    ), '[]'::jsonb),
    'system', jsonb_build_object(
      'databaseEngine', 'Supabase PostgreSQL',
      'postgresVersion', split_part(version(), ' ', 2),
      'isolationMode', 'Shared PostgreSQL + RLS + Composite FKs',
      'storageBuckets', 4,
      'authProvider', 'Supabase Auth',
      'realtimeProvider', 'Supabase Realtime'
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.super_admin_update_workspace(
  p_workspace_id uuid,
  p_status text DEFAULT NULL,
  p_plan_key text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_limit integer;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Super Admin privileges required' USING ERRCODE = '42501';
  END IF;

  IF p_plan_key IS NOT NULL THEN
    SELECT monthly_api_limit INTO v_limit FROM public.plans WHERE key = p_plan_key;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown plan key' USING ERRCODE = '22023'; END IF;
    UPDATE public.workspaces SET plan_key = p_plan_key, monthly_api_limit = v_limit WHERE id = p_workspace_id;
    UPDATE public.subscriptions SET plan_key = p_plan_key WHERE workspace_id = p_workspace_id;
  END IF;

  IF p_status IS NOT NULL AND p_status IN ('active', 'suspended', 'provisioning') THEN
    UPDATE public.workspaces SET status = p_status WHERE id = p_workspace_id;
  END IF;

  PERFORM public.write_audit_log(NULL, 'platform.workspace_updated', 'workspace', p_workspace_id::text, 'success', jsonb_build_object('status', p_status, 'plan', p_plan_key));
END;
$$;

-- -----------------------------------------------------------------------------
-- 11. Explicit EXECUTE Grants (least privilege)
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.check_workspace_slug_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_workspace_slug_available(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_public_workspace_branding(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_workspace_branding(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.verify_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_invitation(text) TO anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.create_workspace(text, text, text, text, text, text, text, text),
  public.get_my_workspaces(),
  public.get_workspace_session(text),
  public.update_my_profile(uuid, text, text, text, text, text, text),
  public.upsert_workspace_role(uuid, uuid, text, text, text[], integer),
  public.duplicate_workspace_role(uuid, uuid),
  public.delete_workspace_role(uuid, uuid),
  public.assign_membership_role(uuid, uuid, uuid),
  public.set_membership_status(uuid, uuid, text),
  public.create_invitation(uuid, text, uuid, uuid, uuid[], text),
  public.accept_invitation(text, text),
  public.create_project(uuid, text, text, text, text, text, text, uuid, date, date, uuid[]),
  public.check_assignee_availability(uuid, uuid, date, uuid),
  public.create_workspace_task(uuid, uuid, text, text, text, text, uuid, uuid, date, date, numeric, text[]),
  public.toggle_message_reaction(uuid, uuid, text),
  public.mark_channel_read(uuid, uuid),
  public.convert_message_to_task(uuid, uuid, uuid, text),
  public.start_conversation(uuid, uuid[], text),
  public.submit_leave_request(uuid, text, date, date, text, boolean, uuid, uuid),
  public.submit_wfh_request(uuid, date, date, text, uuid),
  public.decide_workforce_request(uuid, text, uuid, text, text),
  public.cancel_workforce_request(uuid, text, uuid),
  public.set_daily_availability(uuid, text),
  public.get_workforce_dashboard(uuid),
  public.acknowledge_announcement(uuid, uuid),
  public.search_workspace(uuid, text),
  public.get_workspace_overview(uuid),
  public.get_workspace_analytics(uuid),
  public.record_usage_event(uuid, text, integer, text),
  public.log_security_event(uuid, text, text, text, jsonb),
  public.get_super_admin_dashboard(),
  public.super_admin_update_workspace(uuid, text, text)
TO authenticated;
