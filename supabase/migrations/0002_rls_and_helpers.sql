-- =============================================================================
-- TenantOS — Migration 0002: Auth Trigger, Authorization Helpers & Strict RLS
-- =============================================================================
-- Security guarantees:
--   * Every single exposed table has ENABLE ROW LEVEL SECURITY.
--   * Separate explicit policies exist for SELECT, INSERT, UPDATE, and DELETE.
--   * No tenant-owned table uses permissive USING (true) / WITH CHECK (true).
--   * Super Admin has platform registry access only — never confidential tenant
--     messages, direct messages, projects, tasks, files, or leave requests.
--   * Sensitive leave_requests (is_sensitive = true) are hidden from direct
--     SELECT unless caller is the requester or holds workforce.sensitive.view.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Auth user -> profile sync trigger (always forces is_super_admin = false)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, avatar_url, is_super_admin, email_verified)
  VALUES (
    NEW.id,
    lower(COALESCE(NEW.email, '')),
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''), NULLIF(trim(NEW.raw_user_meta_data->>'name'), ''), split_part(COALESCE(NEW.email, 'user'), '@', 1)),
    COALESCE(NEW.raw_user_meta_data->>'avatar_url', ''),
    false,
    NEW.email_confirmed_at IS NOT NULL
  )
  ON CONFLICT (id) DO UPDATE SET
    email = lower(EXCLUDED.email),
    email_verified = (NEW.email_confirmed_at IS NOT NULL),
    updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

CREATE OR REPLACE FUNCTION public.handle_auth_user_updated()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  UPDATE public.profiles
  SET
    email = lower(COALESCE(NEW.email, email)),
    email_verified = (NEW.email_confirmed_at IS NOT NULL),
    updated_at = now()
  WHERE id = NEW.id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_updated ON auth.users;
CREATE TRIGGER on_auth_user_updated
  AFTER UPDATE OF email, email_confirmed_at ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_auth_user_updated();

-- Prevent client-side escalation of profiles.is_super_admin or email spoofing
CREATE OR REPLACE FUNCTION public.guard_profile_immutable_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND current_setting('role', true) = 'authenticated' THEN
    IF NEW.is_super_admin IS DISTINCT FROM OLD.is_super_admin THEN
      RAISE EXCEPTION 'Cannot modify super admin status directly' USING ERRCODE = '42501';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'Email must be updated through Supabase Auth' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard ON public.profiles;
CREATE TRIGGER trg_profiles_guard
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_immutable_fields();

-- -----------------------------------------------------------------------------
-- 2. Authorization helper functions (SECURITY DEFINER to avoid RLS recursion)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.is_super_admin = true
  );
$$;

CREATE OR REPLACE FUNCTION public.current_membership_id(p_workspace_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.id
  FROM public.memberships m
  JOIN public.workspaces w ON w.id = m.workspace_id
  WHERE m.workspace_id = p_workspace_id
    AND m.profile_id = auth.uid()
    AND m.status = 'active'
    AND w.status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_workspace_member(p_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.current_membership_id(p_workspace_id) IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.shares_workspace_with_profile(p_profile_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_profile_id = auth.uid()
  OR EXISTS (
    SELECT 1
    FROM public.memberships mine
    JOIN public.memberships theirs ON theirs.workspace_id = mine.workspace_id
    WHERE mine.profile_id = auth.uid()
      AND mine.status = 'active'
      AND theirs.profile_id = p_profile_id
      AND theirs.status IN ('active', 'suspended', 'invited')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_protected_admin(p_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.memberships m
    JOIN public.membership_roles mr ON mr.workspace_id = m.workspace_id AND mr.membership_id = m.id
    JOIN public.roles r ON r.workspace_id = m.workspace_id AND r.id = mr.role_id
    WHERE m.workspace_id = p_workspace_id
      AND m.profile_id = auth.uid()
      AND m.status = 'active'
      AND r.is_protected_admin = true
  );
$$;

CREATE OR REPLACE FUNCTION public.max_role_rank(p_workspace_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(MAX(r.rank), 0)
  FROM public.memberships m
  JOIN public.membership_roles mr ON mr.workspace_id = m.workspace_id AND mr.membership_id = m.id
  JOIN public.roles r ON r.workspace_id = m.workspace_id AND r.id = mr.role_id
  WHERE m.workspace_id = p_workspace_id
    AND m.profile_id = auth.uid()
    AND m.status = 'active';
$$;

CREATE OR REPLACE FUNCTION public.has_permission(p_workspace_id uuid, p_perm text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.memberships m
    JOIN public.workspaces w ON w.id = m.workspace_id
    JOIN public.membership_roles mr ON mr.workspace_id = m.workspace_id AND mr.membership_id = m.id
    JOIN public.role_permissions rp ON rp.workspace_id = m.workspace_id AND rp.role_id = mr.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE m.workspace_id = p_workspace_id
      AND m.profile_id = auth.uid()
      AND m.status = 'active'
      AND w.status = 'active'
      AND p.key = p_perm
  );
$$;

-- True if caller holds EVERY permission granted to p_role_id and rank >= role.rank
CREATE OR REPLACE FUNCTION public.can_assign_role(p_workspace_id uuid, p_role_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.roles r
    WHERE r.workspace_id = p_workspace_id
      AND r.id = p_role_id
      AND (
        public.is_protected_admin(p_workspace_id)
        OR (
          r.is_protected_admin = false
          AND public.max_role_rank(p_workspace_id) > r.rank
          AND NOT EXISTS (
            SELECT 1
            FROM public.role_permissions rp
            JOIN public.permissions p ON p.id = rp.permission_id
            WHERE rp.workspace_id = p_workspace_id
              AND rp.role_id = r.id
              AND NOT public.has_permission(p_workspace_id, p.key)
          )
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_project_accessible(p_workspace_id uuid, p_project_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.projects pr
    WHERE pr.workspace_id = p_workspace_id
      AND pr.id = p_project_id
      AND public.has_permission(p_workspace_id, 'projects.view')
      AND (
        pr.visibility = 'workspace'
        OR public.is_protected_admin(p_workspace_id)
        OR pr.owner_membership_id = public.current_membership_id(p_workspace_id)
        OR EXISTS (
          SELECT 1 FROM public.project_members pm
          WHERE pm.workspace_id = p_workspace_id
            AND pm.project_id = pr.id
            AND pm.membership_id = public.current_membership_id(p_workspace_id)
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_channel_accessible(p_workspace_id uuid, p_channel_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.channels c
    WHERE c.workspace_id = p_workspace_id
      AND c.id = p_channel_id
      AND public.is_workspace_member(p_workspace_id)
      AND (
        (c.channel_type = 'project' AND c.project_id IS NOT NULL AND public.has_permission(p_workspace_id, 'projects.chat.access') AND public.is_project_accessible(p_workspace_id, c.project_id))
        OR (c.channel_type <> 'project' AND public.has_permission(p_workspace_id, 'channels.view') AND (
          (c.is_private = false AND c.channel_type IN ('public', 'announcement'))
          OR EXISTS (
            SELECT 1 FROM public.channel_members cm
            WHERE cm.workspace_id = p_workspace_id
              AND cm.channel_id = c.id
              AND cm.membership_id = public.current_membership_id(p_workspace_id)
          )
        ))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_conversation_member(p_workspace_id uuid, p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.conversation_members cm
    WHERE cm.workspace_id = p_workspace_id
      AND cm.conversation_id = p_conversation_id
      AND cm.membership_id = public.current_membership_id(p_workspace_id)
      AND public.has_permission(p_workspace_id, 'direct_messages.send')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_in_managed_team_scope(p_workspace_id uuid, p_target_membership_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    public.is_protected_admin(p_workspace_id)
    OR public.has_permission(p_workspace_id, 'workforce.sensitive.view')
    OR EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.workspace_id = p_workspace_id
        AND e.membership_id = p_target_membership_id
        AND e.manager_membership_id = public.current_membership_id(p_workspace_id)
    )
    OR EXISTS (
      SELECT 1
      FROM public.team_members mgr
      JOIN public.team_members emp ON emp.workspace_id = mgr.workspace_id AND emp.team_id = mgr.team_id
      WHERE mgr.workspace_id = p_workspace_id
        AND mgr.membership_id = public.current_membership_id(p_workspace_id)
        AND mgr.is_manager = true
        AND emp.membership_id = p_target_membership_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.teams t
      JOIN public.team_members emp ON emp.workspace_id = t.workspace_id AND emp.team_id = t.id
      WHERE t.workspace_id = p_workspace_id
        AND t.lead_membership_id = public.current_membership_id(p_workspace_id)
        AND emp.membership_id = p_target_membership_id
    )
    OR (
      -- Fallback when a manager has no teams assigned yet: only scoped to workspace if rank strictly higher
      NOT EXISTS (
        SELECT 1 FROM public.team_members tm
        WHERE tm.workspace_id = p_workspace_id
          AND tm.membership_id = public.current_membership_id(p_workspace_id)
          AND tm.is_manager = true
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.teams t
        WHERE t.workspace_id = p_workspace_id
          AND t.lead_membership_id = public.current_membership_id(p_workspace_id)
      )
      AND public.has_permission(p_workspace_id, 'workforce.view')
      AND public.max_role_rank(p_workspace_id) > COALESCE((
        SELECT MAX(r.rank)
        FROM public.membership_roles mr
        JOIN public.roles r ON r.workspace_id = mr.workspace_id AND r.id = mr.role_id
        WHERE mr.workspace_id = p_workspace_id AND mr.membership_id = p_target_membership_id
      ), 0)
    );
$$;

-- -----------------------------------------------------------------------------
-- 3. Enable Row Level Security on ALL 49 domain tables + job_locks
-- -----------------------------------------------------------------------------

ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membership_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.progress_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_read_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wfh_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branding_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_locks ENABLE ROW LEVEL SECURITY;

-- =============================================================================
-- 4. Explicit Separate SELECT / INSERT / UPDATE / DELETE Policies
-- =============================================================================

-- ---- plans (public catalog, super admin writes) ----
CREATE POLICY plans_select ON public.plans FOR SELECT TO anon, authenticated
  USING (is_active = true OR public.is_super_admin());
CREATE POLICY plans_insert ON public.plans FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());
CREATE POLICY plans_update ON public.plans FOR UPDATE TO authenticated
  USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
CREATE POLICY plans_delete ON public.plans FOR DELETE TO authenticated
  USING (public.is_super_admin());

-- ---- permissions (read-only catalog for authenticated users) ----
CREATE POLICY permissions_select ON public.permissions FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);
CREATE POLICY permissions_insert ON public.permissions FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());
CREATE POLICY permissions_update ON public.permissions FOR UPDATE TO authenticated
  USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
CREATE POLICY permissions_delete ON public.permissions FOR DELETE TO authenticated
  USING (public.is_super_admin());

-- ---- organizations ----
CREATE POLICY organizations_select ON public.organizations FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.organization_id = organizations.id AND m.profile_id = auth.uid() AND m.status = 'active'
    )
  );
CREATE POLICY organizations_insert ON public.organizations FOR INSERT TO authenticated
  WITH CHECK (false); -- Created strictly via create_workspace() RPC
CREATE POLICY organizations_update ON public.organizations FOR UPDATE TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspaces w
      WHERE w.organization_id = organizations.id AND public.has_permission(w.id, 'workspace.manage')
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.workspaces w
      WHERE w.organization_id = organizations.id AND public.has_permission(w.id, 'workspace.manage')
    )
  );
CREATE POLICY organizations_delete ON public.organizations FOR DELETE TO authenticated
  USING (public.is_super_admin());

-- ---- workspaces ----
CREATE POLICY workspaces_select ON public.workspaces FOR SELECT TO authenticated
  USING (public.is_super_admin() OR public.is_workspace_member(id));
CREATE POLICY workspaces_insert ON public.workspaces FOR INSERT TO authenticated
  WITH CHECK (false); -- Created strictly via create_workspace() RPC
CREATE POLICY workspaces_update ON public.workspaces FOR UPDATE TO authenticated
  USING (public.is_super_admin() OR public.has_permission(id, 'workspace.manage'))
  WITH CHECK (public.is_super_admin() OR public.has_permission(id, 'workspace.manage'));
CREATE POLICY workspaces_delete ON public.workspaces FOR DELETE TO authenticated
  USING (public.is_super_admin());

-- ---- workspace_domains ----
CREATE POLICY workspace_domains_select ON public.workspace_domains FOR SELECT TO authenticated
  USING (public.is_super_admin() OR public.is_workspace_member(workspace_id));
CREATE POLICY workspace_domains_insert ON public.workspace_domains FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY workspace_domains_update ON public.workspace_domains FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY workspace_domains_delete ON public.workspace_domains FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage') AND is_primary = false);

-- ---- profiles ----
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated
  USING (public.shares_workspace_with_profile(id));
CREATE POLICY profiles_insert ON public.profiles FOR INSERT TO authenticated
  WITH CHECK (id = auth.uid() AND is_super_admin = false);
CREATE POLICY profiles_update ON public.profiles FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid() AND is_super_admin = (SELECT p.is_super_admin FROM public.profiles p WHERE p.id = auth.uid()));
CREATE POLICY profiles_delete ON public.profiles FOR DELETE TO authenticated
  USING (false);

-- ---- memberships ----
CREATE POLICY memberships_select ON public.memberships FOR SELECT TO authenticated
  USING (profile_id = auth.uid() OR public.is_workspace_member(workspace_id));
CREATE POLICY memberships_insert ON public.memberships FOR INSERT TO authenticated
  WITH CHECK (false); -- Created via create_workspace / accept_invitation RPCs
CREATE POLICY memberships_update ON public.memberships FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false); -- Managed via set_membership_status RPC (final-admin guard)
CREATE POLICY memberships_delete ON public.memberships FOR DELETE TO authenticated
  USING (false);

-- ---- roles ----
CREATE POLICY roles_select ON public.roles FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY roles_insert ON public.roles FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'roles.create') AND is_protected_admin = false AND rank < public.max_role_rank(workspace_id));
CREATE POLICY roles_update ON public.roles FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'roles.edit') AND (public.is_protected_admin(workspace_id) OR (is_protected_admin = false AND rank < public.max_role_rank(workspace_id))))
  WITH CHECK (public.has_permission(workspace_id, 'roles.edit') AND (public.is_protected_admin(workspace_id) OR (is_protected_admin = false AND rank < public.max_role_rank(workspace_id))));
CREATE POLICY roles_delete ON public.roles FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'roles.edit') AND is_system = false AND is_protected_admin = false AND is_default = false);

-- ---- role_permissions ----
CREATE POLICY role_permissions_select ON public.role_permissions FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY role_permissions_insert ON public.role_permissions FOR INSERT TO authenticated
  WITH CHECK (
    public.has_permission(workspace_id, 'permissions.manage')
    AND EXISTS (
      SELECT 1 FROM public.permissions p
      WHERE p.id = role_permissions.permission_id
        AND (public.is_protected_admin(workspace_id) OR public.has_permission(workspace_id, p.key))
    )
  );
CREATE POLICY role_permissions_update ON public.role_permissions FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false);
CREATE POLICY role_permissions_delete ON public.role_permissions FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'permissions.manage'));

-- ---- membership_roles ----
CREATE POLICY membership_roles_select ON public.membership_roles FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY membership_roles_insert ON public.membership_roles FOR INSERT TO authenticated
  WITH CHECK (false); -- Managed via assign_membership_role RPC
CREATE POLICY membership_roles_update ON public.membership_roles FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false);
CREATE POLICY membership_roles_delete ON public.membership_roles FOR DELETE TO authenticated
  USING (false);

-- ---- invitations ----
CREATE POLICY invitations_select ON public.invitations FOR SELECT TO authenticated
  USING (public.has_permission(workspace_id, 'users.invite'));
CREATE POLICY invitations_insert ON public.invitations FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'users.invite') AND public.can_assign_role(workspace_id, role_id));
CREATE POLICY invitations_update ON public.invitations FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'users.invite'))
  WITH CHECK (public.has_permission(workspace_id, 'users.invite'));
CREATE POLICY invitations_delete ON public.invitations FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'users.invite'));

-- ---- departments ----
CREATE POLICY departments_select ON public.departments FOR SELECT TO authenticated
  USING (public.has_permission(workspace_id, 'users.view') OR public.is_workspace_member(workspace_id));
CREATE POLICY departments_insert ON public.departments FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'teams.create'));
CREATE POLICY departments_update ON public.departments FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'teams.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'teams.manage'));
CREATE POLICY departments_delete ON public.departments FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'teams.manage'));

-- ---- teams ----
CREATE POLICY teams_select ON public.teams FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY teams_insert ON public.teams FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'teams.create'));
CREATE POLICY teams_update ON public.teams FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'teams.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'teams.manage'));
CREATE POLICY teams_delete ON public.teams FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'teams.manage'));

-- ---- team_members ----
CREATE POLICY team_members_select ON public.team_members FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY team_members_insert ON public.team_members FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'teams.manage'));
CREATE POLICY team_members_update ON public.team_members FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'teams.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'teams.manage'));
CREATE POLICY team_members_delete ON public.team_members FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'teams.manage'));

-- ---- employees ----
CREATE POLICY employees_select ON public.employees FOR SELECT TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id) OR public.has_permission(workspace_id, 'users.view') OR public.is_workspace_member(workspace_id));
CREATE POLICY employees_insert ON public.employees FOR INSERT TO authenticated
  WITH CHECK (false); -- Created via create_workspace / accept_invitation RPCs
CREATE POLICY employees_update ON public.employees FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'users.edit'))
  WITH CHECK (public.has_permission(workspace_id, 'users.edit'));
CREATE POLICY employees_delete ON public.employees FOR DELETE TO authenticated
  USING (false);

-- ---- projects ----
CREATE POLICY projects_select ON public.projects FOR SELECT TO authenticated
  USING (public.is_project_accessible(workspace_id, id));
CREATE POLICY projects_insert ON public.projects FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'projects.create'));
CREATE POLICY projects_update ON public.projects FOR UPDATE TO authenticated
  USING (public.is_project_accessible(workspace_id, id) AND (public.has_permission(workspace_id, 'projects.edit') OR public.has_permission(workspace_id, 'projects.archive')))
  WITH CHECK (public.has_permission(workspace_id, 'projects.edit') OR public.has_permission(workspace_id, 'projects.archive'));
CREATE POLICY projects_delete ON public.projects FOR DELETE TO authenticated
  USING (public.is_project_accessible(workspace_id, id) AND public.has_permission(workspace_id, 'projects.archive') AND public.is_protected_admin(workspace_id));

-- ---- project_members ----
CREATE POLICY project_members_select ON public.project_members FOR SELECT TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id));
CREATE POLICY project_members_insert ON public.project_members FOR INSERT TO authenticated
  WITH CHECK (public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'projects.members.manage'));
CREATE POLICY project_members_update ON public.project_members FOR UPDATE TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'projects.members.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'projects.members.manage'));
CREATE POLICY project_members_delete ON public.project_members FOR DELETE TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'projects.members.manage'));

-- ---- project_milestones ----
CREATE POLICY project_milestones_select ON public.project_milestones FOR SELECT TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id));
CREATE POLICY project_milestones_insert ON public.project_milestones FOR INSERT TO authenticated
  WITH CHECK (public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'projects.edit'));
CREATE POLICY project_milestones_update ON public.project_milestones FOR UPDATE TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'projects.edit'))
  WITH CHECK (public.has_permission(workspace_id, 'projects.edit'));
CREATE POLICY project_milestones_delete ON public.project_milestones FOR DELETE TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'projects.edit'));

-- ---- tasks ----
CREATE POLICY tasks_select ON public.tasks FOR SELECT TO authenticated
  USING (public.has_permission(workspace_id, 'tasks.view') AND public.is_project_accessible(workspace_id, project_id));
CREATE POLICY tasks_insert ON public.tasks FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'tasks.create') AND public.is_project_accessible(workspace_id, project_id));
CREATE POLICY tasks_update ON public.tasks FOR UPDATE TO authenticated
  USING (
    public.is_project_accessible(workspace_id, project_id)
    AND (
      public.has_permission(workspace_id, 'tasks.edit')
      OR public.has_permission(workspace_id, 'tasks.approve')
      OR (
        public.has_permission(workspace_id, 'tasks.update.own')
        AND EXISTS (
          SELECT 1 FROM public.task_assignments ta
          WHERE ta.workspace_id = tasks.workspace_id
            AND ta.task_id = tasks.id
            AND ta.membership_id = public.current_membership_id(tasks.workspace_id)
        )
      )
    )
  )
  WITH CHECK (
    public.is_project_accessible(workspace_id, project_id)
    AND (
      public.has_permission(workspace_id, 'tasks.edit')
      OR public.has_permission(workspace_id, 'tasks.approve')
      OR public.has_permission(workspace_id, 'tasks.update.own')
    )
  );
CREATE POLICY tasks_delete ON public.tasks FOR DELETE TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'tasks.edit'));

-- ---- task_assignments ----
CREATE POLICY task_assignments_select ON public.task_assignments FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_assignments.workspace_id AND t.id = task_assignments.task_id AND public.is_project_accessible(t.workspace_id, t.project_id)));
CREATE POLICY task_assignments_insert ON public.task_assignments FOR INSERT TO authenticated
  WITH CHECK (
    (public.has_permission(workspace_id, 'tasks.assign') OR public.has_permission(workspace_id, 'tasks.create'))
    AND EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_assignments.workspace_id AND t.id = task_assignments.task_id AND public.is_project_accessible(t.workspace_id, t.project_id))
  );
CREATE POLICY task_assignments_update ON public.task_assignments FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'tasks.assign'))
  WITH CHECK (public.has_permission(workspace_id, 'tasks.assign'));
CREATE POLICY task_assignments_delete ON public.task_assignments FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'tasks.assign') OR public.has_permission(workspace_id, 'tasks.edit'));

-- ---- task_comments ----
CREATE POLICY task_comments_select ON public.task_comments FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_comments.workspace_id AND t.id = task_comments.task_id AND public.is_project_accessible(t.workspace_id, t.project_id)));
CREATE POLICY task_comments_insert ON public.task_comments FOR INSERT TO authenticated
  WITH CHECK (
    author_membership_id = public.current_membership_id(workspace_id)
    AND (public.has_permission(workspace_id, 'tasks.update.own') OR public.has_permission(workspace_id, 'tasks.edit') OR public.has_permission(workspace_id, 'messages.send'))
    AND EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_comments.workspace_id AND t.id = task_comments.task_id AND public.is_project_accessible(t.workspace_id, t.project_id))
  );
CREATE POLICY task_comments_update ON public.task_comments FOR UPDATE TO authenticated
  USING (author_membership_id = public.current_membership_id(workspace_id))
  WITH CHECK (author_membership_id = public.current_membership_id(workspace_id));
CREATE POLICY task_comments_delete ON public.task_comments FOR DELETE TO authenticated
  USING (author_membership_id = public.current_membership_id(workspace_id) OR public.has_permission(workspace_id, 'messages.moderate'));

-- ---- task_dependencies ----
CREATE POLICY task_dependencies_select ON public.task_dependencies FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_dependencies.workspace_id AND t.id = task_dependencies.task_id AND public.is_project_accessible(t.workspace_id, t.project_id)));
CREATE POLICY task_dependencies_insert ON public.task_dependencies FOR INSERT TO authenticated
  WITH CHECK (
    (public.has_permission(workspace_id, 'tasks.edit') OR public.has_permission(workspace_id, 'tasks.create'))
    AND EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_dependencies.workspace_id AND t.id = task_dependencies.task_id AND public.is_project_accessible(t.workspace_id, t.project_id))
    AND EXISTS (SELECT 1 FROM public.tasks t2 WHERE t2.workspace_id = task_dependencies.workspace_id AND t2.id = task_dependencies.depends_on_task_id AND public.is_project_accessible(t2.workspace_id, t2.project_id))
  );
CREATE POLICY task_dependencies_update ON public.task_dependencies FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'tasks.edit'))
  WITH CHECK (public.has_permission(workspace_id, 'tasks.edit'));
CREATE POLICY task_dependencies_delete ON public.task_dependencies FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'tasks.edit') AND EXISTS (SELECT 1 FROM public.tasks t WHERE t.workspace_id = task_dependencies.workspace_id AND t.id = task_dependencies.task_id AND public.is_project_accessible(t.workspace_id, t.project_id)));

-- ---- progress_updates ----
CREATE POLICY progress_updates_select ON public.progress_updates FOR SELECT TO authenticated
  USING (public.is_project_accessible(workspace_id, project_id));
CREATE POLICY progress_updates_insert ON public.progress_updates FOR INSERT TO authenticated
  WITH CHECK (
    author_membership_id = public.current_membership_id(workspace_id)
    AND public.is_project_accessible(workspace_id, project_id)
    AND (public.has_permission(workspace_id, 'projects.edit') OR public.has_permission(workspace_id, 'tasks.update.own'))
  );
CREATE POLICY progress_updates_update ON public.progress_updates FOR UPDATE TO authenticated
  USING (author_membership_id = public.current_membership_id(workspace_id))
  WITH CHECK (author_membership_id = public.current_membership_id(workspace_id));
CREATE POLICY progress_updates_delete ON public.progress_updates FOR DELETE TO authenticated
  USING (author_membership_id = public.current_membership_id(workspace_id) OR public.has_permission(workspace_id, 'projects.edit'));

-- ---- channels ----
CREATE POLICY channels_select ON public.channels FOR SELECT TO authenticated
  USING (public.is_channel_accessible(workspace_id, id));
CREATE POLICY channels_insert ON public.channels FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'channels.create') AND channel_type <> 'project');
CREATE POLICY channels_update ON public.channels FOR UPDATE TO authenticated
  USING (public.is_channel_accessible(workspace_id, id) AND public.has_permission(workspace_id, 'channels.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'channels.manage'));
CREATE POLICY channels_delete ON public.channels FOR DELETE TO authenticated
  USING (public.is_channel_accessible(workspace_id, id) AND public.has_permission(workspace_id, 'channels.delete') AND is_default = false);

-- ---- channel_members ----
CREATE POLICY channel_members_select ON public.channel_members FOR SELECT TO authenticated
  USING (public.is_channel_accessible(workspace_id, channel_id));
CREATE POLICY channel_members_insert ON public.channel_members FOR INSERT TO authenticated
  WITH CHECK (
    (public.has_permission(workspace_id, 'channels.manage') AND public.is_channel_accessible(workspace_id, channel_id))
    OR (
      membership_id = public.current_membership_id(workspace_id)
      AND EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.workspace_id = channel_members.workspace_id
          AND c.id = channel_members.channel_id
          AND (c.is_private = false OR c.created_by_membership_id = public.current_membership_id(workspace_id))
      )
    )
  );
CREATE POLICY channel_members_update ON public.channel_members FOR UPDATE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id))
  WITH CHECK (membership_id = public.current_membership_id(workspace_id));
CREATE POLICY channel_members_delete ON public.channel_members FOR DELETE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id) OR (public.has_permission(workspace_id, 'channels.manage') AND public.is_channel_accessible(workspace_id, channel_id)));

-- ---- messages ----
CREATE POLICY messages_select ON public.messages FOR SELECT TO authenticated
  USING (public.is_channel_accessible(workspace_id, channel_id));
CREATE POLICY messages_insert ON public.messages FOR INSERT TO authenticated
  WITH CHECK (
    author_membership_id = public.current_membership_id(workspace_id)
    AND public.is_channel_accessible(workspace_id, channel_id)
    AND (
      public.has_permission(workspace_id, 'messages.send')
      OR EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.workspace_id = messages.workspace_id
          AND c.id = messages.channel_id
          AND c.channel_type = 'project'
          AND public.has_permission(workspace_id, 'projects.chat.access')
      )
    )
  );
CREATE POLICY messages_update ON public.messages FOR UPDATE TO authenticated
  USING (
    public.is_channel_accessible(workspace_id, channel_id)
    AND (
      (author_membership_id = public.current_membership_id(workspace_id) AND (public.has_permission(workspace_id, 'messages.edit.own') OR public.has_permission(workspace_id, 'messages.delete.own')))
      OR public.has_permission(workspace_id, 'messages.moderate')
    )
  )
  WITH CHECK (public.is_channel_accessible(workspace_id, channel_id));
CREATE POLICY messages_delete ON public.messages FOR DELETE TO authenticated
  USING (
    public.is_channel_accessible(workspace_id, channel_id)
    AND (
      (author_membership_id = public.current_membership_id(workspace_id) AND public.has_permission(workspace_id, 'messages.delete.own'))
      OR public.has_permission(workspace_id, 'messages.moderate')
    )
  );

-- ---- message_reactions ----
CREATE POLICY message_reactions_select ON public.message_reactions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.messages m WHERE m.workspace_id = message_reactions.workspace_id AND m.id = message_reactions.message_id AND public.is_channel_accessible(m.workspace_id, m.channel_id)));
CREATE POLICY message_reactions_insert ON public.message_reactions FOR INSERT TO authenticated
  WITH CHECK (
    membership_id = public.current_membership_id(workspace_id)
    AND public.has_permission(workspace_id, 'messages.send')
    AND EXISTS (SELECT 1 FROM public.messages m WHERE m.workspace_id = message_reactions.workspace_id AND m.id = message_reactions.message_id AND public.is_channel_accessible(m.workspace_id, m.channel_id))
  );
CREATE POLICY message_reactions_update ON public.message_reactions FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false);
CREATE POLICY message_reactions_delete ON public.message_reactions FOR DELETE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id));

-- ---- message_read_receipts ----
CREATE POLICY message_read_receipts_select ON public.message_read_receipts FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.messages m WHERE m.workspace_id = message_read_receipts.workspace_id AND m.id = message_read_receipts.message_id AND public.is_channel_accessible(m.workspace_id, m.channel_id)));
CREATE POLICY message_read_receipts_insert ON public.message_read_receipts FOR INSERT TO authenticated
  WITH CHECK (
    membership_id = public.current_membership_id(workspace_id)
    AND EXISTS (SELECT 1 FROM public.messages m WHERE m.workspace_id = message_read_receipts.workspace_id AND m.id = message_read_receipts.message_id AND public.is_channel_accessible(m.workspace_id, m.channel_id))
  );
CREATE POLICY message_read_receipts_update ON public.message_read_receipts FOR UPDATE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id))
  WITH CHECK (membership_id = public.current_membership_id(workspace_id));
CREATE POLICY message_read_receipts_delete ON public.message_read_receipts FOR DELETE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id));

-- ---- conversations ----
CREATE POLICY conversations_select ON public.conversations FOR SELECT TO authenticated
  USING (public.is_conversation_member(workspace_id, id));
CREATE POLICY conversations_insert ON public.conversations FOR INSERT TO authenticated
  WITH CHECK (created_by_membership_id = public.current_membership_id(workspace_id) AND public.has_permission(workspace_id, 'direct_messages.send'));
CREATE POLICY conversations_update ON public.conversations FOR UPDATE TO authenticated
  USING (public.is_conversation_member(workspace_id, id))
  WITH CHECK (public.is_conversation_member(workspace_id, id));
CREATE POLICY conversations_delete ON public.conversations FOR DELETE TO authenticated
  USING (false);

-- ---- conversation_members ----
CREATE POLICY conversation_members_select ON public.conversation_members FOR SELECT TO authenticated
  USING (public.is_conversation_member(workspace_id, conversation_id));
CREATE POLICY conversation_members_insert ON public.conversation_members FOR INSERT TO authenticated
  WITH CHECK (
    public.has_permission(workspace_id, 'direct_messages.send')
    AND (
      public.is_conversation_member(workspace_id, conversation_id)
      OR EXISTS (
        SELECT 1 FROM public.conversations c
        WHERE c.workspace_id = conversation_members.workspace_id
          AND c.id = conversation_members.conversation_id
          AND c.created_by_membership_id = public.current_membership_id(workspace_id)
      )
    )
  );
CREATE POLICY conversation_members_update ON public.conversation_members FOR UPDATE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id))
  WITH CHECK (membership_id = public.current_membership_id(workspace_id));
CREATE POLICY conversation_members_delete ON public.conversation_members FOR DELETE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id));

-- ---- direct_messages ----
CREATE POLICY direct_messages_select ON public.direct_messages FOR SELECT TO authenticated
  USING (public.is_conversation_member(workspace_id, conversation_id));
CREATE POLICY direct_messages_insert ON public.direct_messages FOR INSERT TO authenticated
  WITH CHECK (
    sender_membership_id = public.current_membership_id(workspace_id)
    AND public.is_conversation_member(workspace_id, conversation_id)
    AND public.has_permission(workspace_id, 'direct_messages.send')
  );
CREATE POLICY direct_messages_update ON public.direct_messages FOR UPDATE TO authenticated
  USING (sender_membership_id = public.current_membership_id(workspace_id))
  WITH CHECK (sender_membership_id = public.current_membership_id(workspace_id));
CREATE POLICY direct_messages_delete ON public.direct_messages FOR DELETE TO authenticated
  USING (sender_membership_id = public.current_membership_id(workspace_id));

-- ---- attachments ----
CREATE POLICY attachments_select ON public.attachments FOR SELECT TO authenticated
  USING (
    public.is_workspace_member(workspace_id)
    AND (
      uploaded_by_membership_id = public.current_membership_id(workspace_id)
      OR (scope_type = 'branding')
      OR (scope_type = 'workspace' AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type IN ('project', 'task') AND project_id IS NOT NULL AND public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type = 'channel' AND channel_id IS NOT NULL AND public.is_channel_accessible(workspace_id, channel_id) AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type = 'conversation' AND conversation_id IS NOT NULL AND public.is_conversation_member(workspace_id, conversation_id) AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type IN ('leave', 'wfh', 'employee') AND (
        public.has_permission(workspace_id, 'workforce.sensitive.view')
        OR (is_sensitive = false AND public.has_permission(workspace_id, 'workforce.view') AND public.is_in_managed_team_scope(workspace_id, uploaded_by_membership_id))
      ))
    )
  );
CREATE POLICY attachments_insert ON public.attachments FOR INSERT TO authenticated
  WITH CHECK (
    uploaded_by_membership_id = public.current_membership_id(workspace_id)
    AND (
      (scope_type = 'branding' AND public.has_permission(workspace_id, 'branding.edit'))
      OR (scope_type <> 'branding' AND public.has_permission(workspace_id, 'files.upload'))
    )
    AND (project_id IS NULL OR public.is_project_accessible(workspace_id, project_id))
    AND (channel_id IS NULL OR public.is_channel_accessible(workspace_id, channel_id))
    AND (conversation_id IS NULL OR public.is_conversation_member(workspace_id, conversation_id))
  );
CREATE POLICY attachments_update ON public.attachments FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false);
CREATE POLICY attachments_delete ON public.attachments FOR DELETE TO authenticated
  USING (uploaded_by_membership_id = public.current_membership_id(workspace_id) OR public.is_protected_admin(workspace_id));

-- ---- leave_policies ----
CREATE POLICY leave_policies_select ON public.leave_policies FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY leave_policies_insert ON public.leave_policies FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY leave_policies_update ON public.leave_policies FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY leave_policies_delete ON public.leave_policies FOR DELETE TO authenticated
  USING (false);

-- ---- leave_balances ----
CREATE POLICY leave_balances_select ON public.leave_balances FOR SELECT TO authenticated
  USING (
    membership_id = public.current_membership_id(workspace_id)
    OR (public.has_permission(workspace_id, 'workforce.view') AND public.is_in_managed_team_scope(workspace_id, membership_id))
  );
CREATE POLICY leave_balances_insert ON public.leave_balances FOR INSERT TO authenticated
  WITH CHECK (false); -- Provisioned via RPC
CREATE POLICY leave_balances_update ON public.leave_balances FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY leave_balances_delete ON public.leave_balances FOR DELETE TO authenticated
  USING (false);

-- ---- leave_requests (sensitive rows hidden from direct SELECT without workforce.sensitive.view) ----
CREATE POLICY leave_requests_select ON public.leave_requests FOR SELECT TO authenticated
  USING (
    (membership_id = public.current_membership_id(workspace_id) AND public.has_permission(workspace_id, 'leave.view.own'))
    OR (
      public.has_permission(workspace_id, 'leave.view.team')
      AND public.is_in_managed_team_scope(workspace_id, membership_id)
      AND (is_sensitive = false OR public.has_permission(workspace_id, 'workforce.sensitive.view'))
    )
  );
CREATE POLICY leave_requests_insert ON public.leave_requests FOR INSERT TO authenticated
  WITH CHECK (
    membership_id = public.current_membership_id(workspace_id)
    AND public.has_permission(workspace_id, 'leave.request')
    AND status = 'pending'
    AND decided_by_membership_id IS NULL
  );
CREATE POLICY leave_requests_update ON public.leave_requests FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false); -- State transitions strictly via decide/cancel RPCs (blocks self-approval & overlaps)
CREATE POLICY leave_requests_delete ON public.leave_requests FOR DELETE TO authenticated
  USING (false);

-- ---- wfh_requests ----
CREATE POLICY wfh_requests_select ON public.wfh_requests FOR SELECT TO authenticated
  USING (
    (membership_id = public.current_membership_id(workspace_id) AND public.has_permission(workspace_id, 'wfh.view.own'))
    OR (public.has_permission(workspace_id, 'wfh.view.team') AND public.is_in_managed_team_scope(workspace_id, membership_id))
  );
CREATE POLICY wfh_requests_insert ON public.wfh_requests FOR INSERT TO authenticated
  WITH CHECK (
    membership_id = public.current_membership_id(workspace_id)
    AND public.has_permission(workspace_id, 'wfh.request')
    AND status = 'pending'
    AND decided_by_membership_id IS NULL
  );
CREATE POLICY wfh_requests_update ON public.wfh_requests FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false); -- State transitions strictly via decide/cancel RPCs
CREATE POLICY wfh_requests_delete ON public.wfh_requests FOR DELETE TO authenticated
  USING (false);

-- ---- approval_history ----
CREATE POLICY approval_history_select ON public.approval_history FOR SELECT TO authenticated
  USING (
    subject_membership_id = public.current_membership_id(workspace_id)
    OR actor_membership_id = public.current_membership_id(workspace_id)
    OR (public.has_permission(workspace_id, 'workforce.view') AND public.is_in_managed_team_scope(workspace_id, subject_membership_id))
  );
CREATE POLICY approval_history_insert ON public.approval_history FOR INSERT TO authenticated
  WITH CHECK (false); -- Written strictly via workforce RPCs
CREATE POLICY approval_history_update ON public.approval_history FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false);
CREATE POLICY approval_history_delete ON public.approval_history FOR DELETE TO authenticated
  USING (false);

-- ---- employee_availability ----
CREATE POLICY employee_availability_select ON public.employee_availability FOR SELECT TO authenticated
  USING (
    membership_id = public.current_membership_id(workspace_id)
    OR (public.has_permission(workspace_id, 'workforce.view') AND public.is_in_managed_team_scope(workspace_id, membership_id))
  );
CREATE POLICY employee_availability_insert ON public.employee_availability FOR INSERT TO authenticated
  WITH CHECK (membership_id = public.current_membership_id(workspace_id) AND source = 'checkin' AND status IN ('in_office', 'wfh'));
CREATE POLICY employee_availability_update ON public.employee_availability FOR UPDATE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id) AND source = 'checkin')
  WITH CHECK (membership_id = public.current_membership_id(workspace_id) AND source = 'checkin' AND status IN ('in_office', 'wfh'));
CREATE POLICY employee_availability_delete ON public.employee_availability FOR DELETE TO authenticated
  USING (membership_id = public.current_membership_id(workspace_id) AND source = 'checkin');

-- ---- branding_settings (anonymous login screens read via get_public_workspace_branding RPC / Edge Function) ----
CREATE POLICY branding_settings_select ON public.branding_settings FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY branding_settings_insert ON public.branding_settings FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'branding.edit'));
CREATE POLICY branding_settings_update ON public.branding_settings FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'branding.edit'))
  WITH CHECK (public.has_permission(workspace_id, 'branding.edit'));
CREATE POLICY branding_settings_delete ON public.branding_settings FOR DELETE TO authenticated
  USING (false);

-- ---- workspace_settings ----
CREATE POLICY workspace_settings_select ON public.workspace_settings FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY workspace_settings_insert ON public.workspace_settings FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY workspace_settings_update ON public.workspace_settings FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage') OR public.has_permission(workspace_id, 'workspace.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage') OR public.has_permission(workspace_id, 'workspace.manage'));
CREATE POLICY workspace_settings_delete ON public.workspace_settings FOR DELETE TO authenticated
  USING (false);

-- ---- feature_flags ----
CREATE POLICY feature_flags_select ON public.feature_flags FOR SELECT TO authenticated
  USING (public.is_workspace_member(workspace_id));
CREATE POLICY feature_flags_insert ON public.feature_flags FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage') OR public.is_super_admin());
CREATE POLICY feature_flags_update ON public.feature_flags FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage') OR public.is_super_admin())
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage') OR public.is_super_admin());
CREATE POLICY feature_flags_delete ON public.feature_flags FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage') OR public.is_super_admin());

-- ---- notifications ----
CREATE POLICY notifications_select ON public.notifications FOR SELECT TO authenticated
  USING (recipient_membership_id = public.current_membership_id(workspace_id));
CREATE POLICY notifications_insert ON public.notifications FOR INSERT TO authenticated
  WITH CHECK (false); -- Inserted strictly via RPCs
CREATE POLICY notifications_update ON public.notifications FOR UPDATE TO authenticated
  USING (recipient_membership_id = public.current_membership_id(workspace_id))
  WITH CHECK (recipient_membership_id = public.current_membership_id(workspace_id));
CREATE POLICY notifications_delete ON public.notifications FOR DELETE TO authenticated
  USING (recipient_membership_id = public.current_membership_id(workspace_id));

-- ---- announcements ----
CREATE POLICY announcements_select ON public.announcements FOR SELECT TO authenticated
  USING (public.has_permission(workspace_id, 'workspace.view'));
CREATE POLICY announcements_insert ON public.announcements FOR INSERT TO authenticated
  WITH CHECK (author_membership_id = public.current_membership_id(workspace_id) AND public.has_permission(workspace_id, 'announcements.publish'));
CREATE POLICY announcements_update ON public.announcements FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'announcements.publish'))
  WITH CHECK (public.has_permission(workspace_id, 'announcements.publish'));
CREATE POLICY announcements_delete ON public.announcements FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'announcements.publish'));

-- ---- audit_logs ----
CREATE POLICY audit_logs_select ON public.audit_logs FOR SELECT TO authenticated
  USING (
    (workspace_id IS NOT NULL AND public.has_permission(workspace_id, 'audit.view'))
    OR (workspace_id IS NULL AND public.is_super_admin())
  );
CREATE POLICY audit_logs_insert ON public.audit_logs FOR INSERT TO authenticated
  WITH CHECK (
    (workspace_id IS NOT NULL AND public.is_workspace_member(workspace_id) AND actor_profile_id = auth.uid())
  );
CREATE POLICY audit_logs_update ON public.audit_logs FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false); -- Immutable append-only log
CREATE POLICY audit_logs_delete ON public.audit_logs FOR DELETE TO authenticated
  USING (false);

-- ---- security_events ----
CREATE POLICY security_events_select ON public.security_events FOR SELECT TO authenticated
  USING (
    (workspace_id IS NOT NULL AND public.has_permission(workspace_id, 'audit.view'))
    OR (workspace_id IS NULL AND public.is_super_admin())
  );
CREATE POLICY security_events_insert ON public.security_events FOR INSERT TO authenticated
  WITH CHECK (workspace_id IS NOT NULL AND public.is_workspace_member(workspace_id) AND actor_profile_id = auth.uid());
CREATE POLICY security_events_update ON public.security_events FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false);
CREATE POLICY security_events_delete ON public.security_events FOR DELETE TO authenticated
  USING (false);

-- ---- integrations ----
CREATE POLICY integrations_select ON public.integrations FOR SELECT TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage') OR public.has_permission(workspace_id, 'workspace.manage'));
CREATE POLICY integrations_insert ON public.integrations FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY integrations_update ON public.integrations FOR UPDATE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage'))
  WITH CHECK (public.has_permission(workspace_id, 'settings.manage'));
CREATE POLICY integrations_delete ON public.integrations FOR DELETE TO authenticated
  USING (public.has_permission(workspace_id, 'settings.manage'));

-- ---- subscriptions ----
CREATE POLICY subscriptions_select ON public.subscriptions FOR SELECT TO authenticated
  USING (public.is_super_admin() OR public.has_permission(workspace_id, 'billing.view'));
CREATE POLICY subscriptions_insert ON public.subscriptions FOR INSERT TO authenticated
  WITH CHECK (false); -- Managed via create_workspace RPC & Stripe webhook Edge Function
CREATE POLICY subscriptions_update ON public.subscriptions FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false); -- Managed via Stripe webhook / Super Admin RPC
CREATE POLICY subscriptions_delete ON public.subscriptions FOR DELETE TO authenticated
  USING (false);

-- ---- usage_events ----
CREATE POLICY usage_events_select ON public.usage_events FOR SELECT TO authenticated
  USING (public.has_permission(workspace_id, 'billing.view'));
CREATE POLICY usage_events_insert ON public.usage_events FOR INSERT TO authenticated
  WITH CHECK (public.is_workspace_member(workspace_id) AND actor_profile_id = auth.uid());
CREATE POLICY usage_events_update ON public.usage_events FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false); -- Only Stripe sync job marks synced_to_stripe
CREATE POLICY usage_events_delete ON public.usage_events FOR DELETE TO authenticated
  USING (false);

-- ---- billing_records ----
CREATE POLICY billing_records_select ON public.billing_records FOR SELECT TO authenticated
  USING (public.has_permission(workspace_id, 'billing.view'));
CREATE POLICY billing_records_insert ON public.billing_records FOR INSERT TO authenticated
  WITH CHECK (false); -- Written by Stripe webhook Edge Function only
CREATE POLICY billing_records_update ON public.billing_records FOR UPDATE TO authenticated
  USING (false) WITH CHECK (false);
CREATE POLICY billing_records_delete ON public.billing_records FOR DELETE TO authenticated
  USING (false);

-- ---- job_locks (service-role only — zero anon/authenticated access) ----
CREATE POLICY job_locks_select ON public.job_locks FOR SELECT TO authenticated USING (false);
CREATE POLICY job_locks_insert ON public.job_locks FOR INSERT TO authenticated WITH CHECK (false);
CREATE POLICY job_locks_update ON public.job_locks FOR UPDATE TO authenticated USING (false) WITH CHECK (false);
CREATE POLICY job_locks_delete ON public.job_locks FOR DELETE TO authenticated USING (false);
