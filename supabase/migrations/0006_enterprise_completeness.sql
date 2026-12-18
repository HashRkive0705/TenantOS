-- =============================================================================
-- TenantOS — Migration 0006: Enterprise Completeness & Backend Enforcement
-- =============================================================================
-- Strictly additive & idempotent migration extending TenantOS with:
--   * Project colors, message -> task conversion links, viewer reaction setting
--   * Per-membership notification preferences & profile avatar storage paths
--   * Targeted & scheduled announcements with attachments + audience RLS
--   * Half-day leave/WFH durations + WFH attachment support
--   * Backend-enforced module toggles (RESTRICTIVE RLS + RPC guards)
--   * Channel mute/leave helpers & secure attachment linking RPC
--   * 11-event notification system + daily pg_cron approaching-deadline alerts
--   * Exact 4 default channels (General, Announcements, Random, Help and Support)
--   * Expanded 9-entity global search, overview & analytics metrics
--   * Employee profile & availability summary RPC (redacted leave reasons)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Additive Schema Columns, Composite FKs & Indexes
-- -----------------------------------------------------------------------------

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '#6366F1';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_projects_color_hex') THEN
    ALTER TABLE public.projects
      ADD CONSTRAINT chk_projects_color_hex CHECK (color ~ '^#[0-9A-Fa-f]{6}$');
  END IF;
END $$;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS converted_task_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_messages_converted_task') THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT fk_messages_converted_task
      FOREIGN KEY (workspace_id, converted_task_id)
      REFERENCES public.tasks(workspace_id, id) ON DELETE SET NULL (converted_task_id);
  END IF;
END $$;

ALTER TABLE public.workspace_settings
  ADD COLUMN IF NOT EXISTS allow_viewer_reactions boolean NOT NULL DEFAULT false;

ALTER TABLE public.memberships
  ADD COLUMN IF NOT EXISTS notification_preferences jsonb NOT NULL DEFAULT
    '{"messages":true,"mentions":true,"invitations":true,"projects":true,"tasks":true,"deadlines":true,"workforce":true,"announcements":true,"security":true}'::jsonb;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_path text NOT NULL DEFAULT '';

ALTER TABLE public.announcements
  ADD COLUMN IF NOT EXISTS attachment_id uuid,
  ADD COLUMN IF NOT EXISTS target_team_id uuid,
  ADD COLUMN IF NOT EXISTS target_department_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_announcements_attachment') THEN
    ALTER TABLE public.announcements
      ADD CONSTRAINT fk_announcements_attachment
      FOREIGN KEY (workspace_id, attachment_id)
      REFERENCES public.attachments(workspace_id, id) ON DELETE SET NULL (attachment_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_announcements_team') THEN
    ALTER TABLE public.announcements
      ADD CONSTRAINT fk_announcements_team
      FOREIGN KEY (workspace_id, target_team_id)
      REFERENCES public.teams(workspace_id, id) ON DELETE SET NULL (target_team_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_announcements_department') THEN
    ALTER TABLE public.announcements
      ADD CONSTRAINT fk_announcements_department
      FOREIGN KEY (workspace_id, target_department_id)
      REFERENCES public.departments(workspace_id, id) ON DELETE SET NULL (target_department_id);
  END IF;
END $$;

ALTER TABLE public.leave_requests
  ADD COLUMN IF NOT EXISTS duration text NOT NULL DEFAULT 'full_day';

ALTER TABLE public.wfh_requests
  ADD COLUMN IF NOT EXISTS duration text NOT NULL DEFAULT 'full_day';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_leave_requests_duration') THEN
    ALTER TABLE public.leave_requests
      ADD CONSTRAINT chk_leave_requests_duration CHECK (duration IN ('full_day', 'half_day_am', 'half_day_pm'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_wfh_requests_duration') THEN
    ALTER TABLE public.wfh_requests
      ADD CONSTRAINT chk_wfh_requests_duration CHECK (duration IN ('full_day', 'half_day_am', 'half_day_pm'));
  END IF;
END $$;

-- Allow 'announcement' in attachments.scope_type
DO $$
DECLARE
  v_con text;
BEGIN
  SELECT c.conname INTO v_con
  FROM pg_constraint c
  WHERE c.conrelid = 'public.attachments'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%scope_type%'
  LIMIT 1;
  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.attachments DROP CONSTRAINT %I', v_con);
  END IF;
  ALTER TABLE public.attachments
    ADD CONSTRAINT chk_attachments_scope_type
    CHECK (scope_type IN ('workspace', 'branding', 'project', 'task', 'channel', 'conversation', 'leave', 'wfh', 'employee', 'announcement'));
END $$;

CREATE INDEX IF NOT EXISTS idx_announcements_ws_pub ON public.announcements(workspace_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_ws_ch_created ON public.messages(workspace_id, channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_employees_ws_mgr ON public.employees(workspace_id, manager_membership_id);
CREATE INDEX IF NOT EXISTS idx_attachments_msg ON public.attachments(workspace_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_dm ON public.attachments(workspace_id, direct_message_id) WHERE direct_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_task ON public.attachments(workspace_id, task_id) WHERE task_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Backend Module Enforcement & Announcement Visibility Helpers
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_module_enabled(p_workspace_id uuid, p_module text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT (ws.modules_enabled ->> p_module)::boolean
     FROM public.workspace_settings ws
     WHERE ws.workspace_id = p_workspace_id),
    true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_announcement_visible(
  p_workspace_id uuid,
  p_audience text,
  p_target_team_id uuid,
  p_target_department_id uuid,
  p_published_at timestamptz
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    public.is_module_enabled(p_workspace_id, 'announcements')
    AND (
      public.has_permission(p_workspace_id, 'announcements.publish')
      OR (
        public.has_permission(p_workspace_id, 'workspace.view')
        AND p_published_at <= now()
        AND (
          p_audience = 'all'
          OR (p_audience = 'team' AND (
            p_target_team_id IS NULL
            OR EXISTS (
              SELECT 1 FROM public.team_members tm
              WHERE tm.workspace_id = p_workspace_id
                AND tm.team_id = p_target_team_id
                AND tm.membership_id = public.current_membership_id(p_workspace_id)
            )
          ))
          OR (p_audience = 'department' AND (
            p_target_department_id IS NULL
            OR EXISTS (
              SELECT 1 FROM public.employees e
              WHERE e.workspace_id = p_workspace_id
                AND e.department_id = p_target_department_id
                AND e.membership_id = public.current_membership_id(p_workspace_id)
            )
          ))
        )
      )
    );
$$;

-- RESTRICTIVE RLS policies enforcing disabled workspace modules across all operations
DROP POLICY IF EXISTS restrict_channels_module ON public.channels;
CREATE POLICY restrict_channels_module ON public.channels AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    CASE WHEN channel_type = 'project'
      THEN public.is_module_enabled(workspace_id, 'projects')
      ELSE public.is_module_enabled(workspace_id, 'channels')
    END
  )
  WITH CHECK (
    CASE WHEN channel_type = 'project'
      THEN public.is_module_enabled(workspace_id, 'projects')
      ELSE public.is_module_enabled(workspace_id, 'channels')
    END
  );

DROP POLICY IF EXISTS restrict_messages_module ON public.messages;
CREATE POLICY restrict_messages_module ON public.messages AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    public.is_module_enabled(workspace_id, 'channels')
    OR EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.workspace_id = messages.workspace_id AND c.id = messages.channel_id AND c.channel_type = 'project'
        AND public.is_module_enabled(messages.workspace_id, 'projects')
    )
  )
  WITH CHECK (
    public.is_module_enabled(workspace_id, 'channels')
    OR EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.workspace_id = messages.workspace_id AND c.id = messages.channel_id AND c.channel_type = 'project'
        AND public.is_module_enabled(messages.workspace_id, 'projects')
    )
  );

DROP POLICY IF EXISTS restrict_conversations_module ON public.conversations;
CREATE POLICY restrict_conversations_module ON public.conversations AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'direct_messages'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'direct_messages'));

DROP POLICY IF EXISTS restrict_direct_messages_module ON public.direct_messages;
CREATE POLICY restrict_direct_messages_module ON public.direct_messages AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'direct_messages'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'direct_messages'));

DROP POLICY IF EXISTS restrict_projects_module ON public.projects;
CREATE POLICY restrict_projects_module ON public.projects AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'projects'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'projects'));

DROP POLICY IF EXISTS restrict_tasks_module ON public.tasks;
CREATE POLICY restrict_tasks_module ON public.tasks AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'projects'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'projects'));

DROP POLICY IF EXISTS restrict_project_milestones_module ON public.project_milestones;
CREATE POLICY restrict_project_milestones_module ON public.project_milestones AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'projects'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'projects'));

DROP POLICY IF EXISTS restrict_progress_updates_module ON public.progress_updates;
CREATE POLICY restrict_progress_updates_module ON public.progress_updates AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'projects'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'projects'));

DROP POLICY IF EXISTS restrict_task_comments_module ON public.task_comments;
CREATE POLICY restrict_task_comments_module ON public.task_comments AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'projects'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'projects'));

DROP POLICY IF EXISTS restrict_announcements_module ON public.announcements;
CREATE POLICY restrict_announcements_module ON public.announcements AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'announcements'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'announcements'));

DROP POLICY IF EXISTS restrict_leave_requests_module ON public.leave_requests;
CREATE POLICY restrict_leave_requests_module ON public.leave_requests AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'workforce'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'workforce'));

DROP POLICY IF EXISTS restrict_wfh_requests_module ON public.wfh_requests;
CREATE POLICY restrict_wfh_requests_module ON public.wfh_requests AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'workforce'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'workforce'));

DROP POLICY IF EXISTS restrict_employee_availability_module ON public.employee_availability;
CREATE POLICY restrict_employee_availability_module ON public.employee_availability AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_module_enabled(workspace_id, 'workforce'))
  WITH CHECK (public.is_module_enabled(workspace_id, 'workforce'));

-- Update announcements SELECT policy for scheduled + targeted audience visibility
DROP POLICY IF EXISTS announcements_select ON public.announcements;
CREATE POLICY announcements_select ON public.announcements FOR SELECT TO authenticated
  USING (public.is_announcement_visible(workspace_id, audience, target_team_id, target_department_id, published_at));

-- Update attachments SELECT & INSERT to support announcement files & employee profile avatars
DROP POLICY IF EXISTS attachments_select ON public.attachments;
CREATE POLICY attachments_select ON public.attachments FOR SELECT TO authenticated
  USING (
    public.is_workspace_member(workspace_id)
    AND (
      uploaded_by_membership_id = public.current_membership_id(workspace_id)
      OR (scope_type = 'branding')
      OR (scope_type = 'workspace' AND public.is_module_enabled(workspace_id, 'files') AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type = 'announcement' AND public.is_module_enabled(workspace_id, 'announcements') AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type IN ('project', 'task') AND project_id IS NOT NULL AND public.is_project_accessible(workspace_id, project_id) AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type = 'channel' AND channel_id IS NOT NULL AND public.is_channel_accessible(workspace_id, channel_id) AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type = 'conversation' AND conversation_id IS NOT NULL AND public.is_conversation_member(workspace_id, conversation_id) AND public.has_permission(workspace_id, 'files.download'))
      OR (scope_type IN ('leave', 'wfh', 'employee') AND (
        public.has_permission(workspace_id, 'workforce.sensitive.view')
        OR (is_sensitive = false AND public.has_permission(workspace_id, 'workforce.view') AND public.is_in_managed_team_scope(workspace_id, uploaded_by_membership_id))
      ))
    )
  );

DROP POLICY IF EXISTS attachments_insert ON public.attachments;
CREATE POLICY attachments_insert ON public.attachments FOR INSERT TO authenticated
  WITH CHECK (
    uploaded_by_membership_id = public.current_membership_id(workspace_id)
    AND (
      (scope_type = 'branding' AND public.has_permission(workspace_id, 'branding.edit'))
      OR (scope_type = 'announcement' AND public.has_permission(workspace_id, 'announcements.publish'))
      OR (scope_type = 'employee' AND is_sensitive = false)
      OR (scope_type NOT IN ('branding', 'announcement', 'employee') AND public.has_permission(workspace_id, 'files.upload'))
    )
    AND (project_id IS NULL OR public.is_project_accessible(workspace_id, project_id))
    AND (channel_id IS NULL OR public.is_channel_accessible(workspace_id, channel_id))
    AND (conversation_id IS NULL OR public.is_conversation_member(workspace_id, conversation_id))
  );

-- Harden write_audit_log so authenticated users cannot forge arbitrary workspace logs
REVOKE ALL ON FUNCTION public.write_audit_log(uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Storage Policy Refinement (Private Signed-URL Employee Avatars) & Realtime
-- -----------------------------------------------------------------------------

DROP POLICY IF EXISTS storage_employee_att_select ON storage.objects;
CREATE POLICY storage_employee_att_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'employee-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.is_workspace_member(public.storage_workspace_id(name))
    AND (
      split_part(name, '/', 2) = auth.uid()::text
      OR split_part(name, '/', 3) LIKE 'avatar-%'
      OR public.has_permission(public.storage_workspace_id(name), 'workforce.sensitive.view')
    )
  );

DROP POLICY IF EXISTS storage_employee_att_insert ON storage.objects;
CREATE POLICY storage_employee_att_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'employee-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.is_workspace_member(public.storage_workspace_id(name))
    AND split_part(name, '/', 2) = auth.uid()::text
    AND (
      split_part(name, '/', 3) LIKE 'avatar-%'
      OR public.has_permission(public.storage_workspace_id(name), 'leave.request')
      OR public.has_permission(public.storage_workspace_id(name), 'files.upload')
    )
  );

DO $$
DECLARE
  tbl text;
  rt_tables text[] := ARRAY['role_permissions', 'employee_availability'];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY rt_tables LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
      END IF;
    END LOOP;
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Notification System & Preferences RPCs
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_workspace_notification(
  p_workspace_id uuid,
  p_recipient_membership_id uuid,
  p_category text,
  p_type text,
  p_title text,
  p_body text,
  p_link text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_enabled boolean := true;
BEGIN
  IF p_workspace_id IS NULL OR p_recipient_membership_id IS NULL THEN RETURN; END IF;

  SELECT COALESCE((m.notification_preferences ->> p_category)::boolean, true)
  INTO v_enabled
  FROM public.memberships m
  WHERE m.workspace_id = p_workspace_id
    AND m.id = p_recipient_membership_id
    AND m.status = 'active';

  IF NOT FOUND OR NOT v_enabled THEN RETURN; END IF;

  INSERT INTO public.notifications (workspace_id, recipient_membership_id, type, title, body, link)
  VALUES (
    p_workspace_id,
    p_recipient_membership_id,
    left(COALESCE(NULLIF(trim(p_type), ''), 'info'), 60),
    left(COALESCE(trim(p_title), 'Notification'), 200),
    left(COALESCE(trim(p_body), ''), 1000),
    left(COALESCE(trim(p_link), ''), 300)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_workspace_notification(uuid, uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.update_notification_preferences(
  p_workspace_id uuid,
  p_preferences jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_allowed text[] := ARRAY['messages','mentions','invitations','projects','tasks','deadlines','workforce','announcements','security'];
  v_key text;
  v_current jsonb;
  v_next jsonb;
BEGIN
  IF v_mem IS NULL THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(notification_preferences, '{}'::jsonb) INTO v_current
  FROM public.memberships WHERE id = v_mem;
  v_next := v_current;

  FOREACH v_key IN ARRAY v_allowed LOOP
    IF p_preferences ? v_key AND jsonb_typeof(p_preferences -> v_key) = 'boolean' THEN
      v_next := jsonb_set(v_next, ARRAY[v_key], p_preferences -> v_key, true);
    END IF;
  END LOOP;

  UPDATE public.memberships SET notification_preferences = v_next WHERE id = v_mem;
  RETURN v_next;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_channel_message(
  p_workspace_id uuid,
  p_channel_id uuid,
  p_message_id uuid,
  p_mentioned_profile_ids uuid[] DEFAULT '{}'::uuid[],
  p_notify_channel boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_msg record;
  v_ch record;
  v_author_name text;
  v_notified uuid[] := ARRAY[v_mem];
  v_rec record;
  v_link text;
  v_parent_author uuid;
BEGIN
  IF v_mem IS NULL THEN RETURN; END IF;
  SELECT * INTO v_msg FROM public.messages
  WHERE workspace_id = p_workspace_id AND id = p_message_id AND channel_id = p_channel_id AND author_membership_id = v_mem;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT id, name, channel_type, project_id INTO v_ch FROM public.channels WHERE workspace_id = p_workspace_id AND id = p_channel_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT COALESCE(full_name, 'Teammate') INTO v_author_name FROM public.profiles WHERE id = auth.uid();
  v_link := CASE WHEN v_ch.channel_type = 'project' AND v_ch.project_id IS NOT NULL
    THEN '/projects/' || v_ch.project_id::text
    ELSE '/channels/' || v_ch.id::text END;

  -- 1. Direct @mentions
  IF p_mentioned_profile_ids IS NOT NULL AND array_length(p_mentioned_profile_ids, 1) > 0 THEN
    FOR v_rec IN
      SELECT m.id AS mem_id
      FROM public.memberships m
      WHERE m.workspace_id = p_workspace_id AND m.status = 'active'
        AND m.profile_id = ANY(p_mentioned_profile_ids)
        AND NOT (m.id = ANY(v_notified))
      LIMIT 50
    LOOP
      PERFORM public.create_workspace_notification(
        p_workspace_id, v_rec.mem_id, 'mentions', 'mention',
        v_author_name || ' mentioned you in #' || v_ch.name,
        left(v_msg.body, 180), v_link
      );
      v_notified := v_notified || v_rec.mem_id;
    END LOOP;
  END IF;

  -- 2. Thread parent author
  IF v_msg.parent_message_id IS NOT NULL THEN
    SELECT author_membership_id INTO v_parent_author FROM public.messages WHERE workspace_id = p_workspace_id AND id = v_msg.parent_message_id;
    IF v_parent_author IS NOT NULL AND NOT (v_parent_author = ANY(v_notified)) THEN
      PERFORM public.create_workspace_notification(
        p_workspace_id, v_parent_author, 'messages', 'thread_reply',
        v_author_name || ' replied to your thread in #' || v_ch.name,
        left(v_msg.body, 180), v_link
      );
      v_notified := v_notified || v_parent_author;
    END IF;
  END IF;

  -- 3. @channel mention or non-muted channel members (bounded to 100)
  FOR v_rec IN
    SELECT cm.membership_id AS mem_id
    FROM public.channel_members cm
    WHERE cm.workspace_id = p_workspace_id AND cm.channel_id = p_channel_id
      AND cm.muted = false
      AND NOT (cm.membership_id = ANY(v_notified))
    LIMIT 100
  LOOP
    PERFORM public.create_workspace_notification(
      p_workspace_id, v_rec.mem_id,
      CASE WHEN p_notify_channel THEN 'mentions' ELSE 'messages' END,
      CASE WHEN p_notify_channel THEN 'channel_mention' ELSE 'channel_message' END,
      CASE WHEN p_notify_channel THEN v_author_name || ' notified #' || v_ch.name ELSE 'New message in #' || v_ch.name END,
      v_author_name || ': ' || left(v_msg.body, 160), v_link
    );
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_dm_message(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_message_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_dm record;
  v_sender_name text;
  v_rec record;
BEGIN
  IF v_mem IS NULL THEN RETURN; END IF;
  SELECT * INTO v_dm FROM public.direct_messages
  WHERE workspace_id = p_workspace_id AND id = p_message_id AND conversation_id = p_conversation_id AND sender_membership_id = v_mem;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT COALESCE(full_name, 'Teammate') INTO v_sender_name FROM public.profiles WHERE id = auth.uid();

  FOR v_rec IN
    SELECT cm.membership_id AS mem_id
    FROM public.conversation_members cm
    WHERE cm.workspace_id = p_workspace_id AND cm.conversation_id = p_conversation_id AND cm.membership_id <> v_mem
    LIMIT 50
  LOOP
    PERFORM public.create_workspace_notification(
      p_workspace_id, v_rec.mem_id, 'messages', 'direct_message',
      'Direct message from ' || v_sender_name,
      left(v_dm.body, 180), '/direct-messages/' || p_conversation_id::text
    );
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_workspace_event(
  p_workspace_id uuid,
  p_recipient_profile_ids uuid[],
  p_category text,
  p_type text,
  p_title text,
  p_body text,
  p_link text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_allowed boolean := false;
  v_rec record;
BEGIN
  IF v_mem IS NULL OR p_recipient_profile_ids IS NULL OR array_length(p_recipient_profile_ids, 1) IS NULL THEN RETURN; END IF;

  v_allowed := CASE p_category
    WHEN 'projects' THEN public.has_permission(p_workspace_id, 'projects.create') OR public.has_permission(p_workspace_id, 'projects.edit') OR public.has_permission(p_workspace_id, 'projects.members.manage')
    WHEN 'tasks' THEN public.has_permission(p_workspace_id, 'tasks.create') OR public.has_permission(p_workspace_id, 'tasks.assign') OR public.has_permission(p_workspace_id, 'tasks.edit') OR public.has_permission(p_workspace_id, 'tasks.approve')
    WHEN 'invitations' THEN public.has_permission(p_workspace_id, 'users.invite')
    WHEN 'announcements' THEN public.has_permission(p_workspace_id, 'announcements.publish')
    WHEN 'security' THEN public.has_permission(p_workspace_id, 'audit.view') OR public.has_permission(p_workspace_id, 'workspace.manage')
    ELSE false
  END;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Not authorized to emit % notifications', p_category USING ERRCODE = '42501';
  END IF;

  FOR v_rec IN
    SELECT id AS mem_id FROM public.memberships
    WHERE workspace_id = p_workspace_id AND status = 'active'
      AND profile_id = ANY(p_recipient_profile_ids)
      AND id <> v_mem
    LIMIT 100
  LOOP
    PERFORM public.create_workspace_notification(p_workspace_id, v_rec.mem_id, p_category, p_type, p_title, p_body, p_link);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_announcement_audience(
  p_workspace_id uuid,
  p_announcement_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_ann record;
  v_rec record;
BEGIN
  IF v_mem IS NULL OR NOT public.has_permission(p_workspace_id, 'announcements.publish') THEN
    RAISE EXCEPTION 'Missing permission: announcements.publish' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ann FROM public.announcements WHERE workspace_id = p_workspace_id AND id = p_announcement_id;
  IF NOT FOUND OR v_ann.published_at > now() THEN RETURN; END IF;

  FOR v_rec IN
    SELECT m.id AS mem_id
    FROM public.memberships m
    WHERE m.workspace_id = p_workspace_id AND m.status = 'active' AND m.id <> v_mem
      AND (
        v_ann.audience = 'all'
        OR (v_ann.audience = 'team' AND (
          v_ann.target_team_id IS NULL OR EXISTS (
            SELECT 1 FROM public.team_members tm WHERE tm.workspace_id = p_workspace_id AND tm.team_id = v_ann.target_team_id AND tm.membership_id = m.id
          )
        ))
        OR (v_ann.audience = 'department' AND (
          v_ann.target_department_id IS NULL OR EXISTS (
            SELECT 1 FROM public.employees e WHERE e.workspace_id = p_workspace_id AND e.department_id = v_ann.target_department_id AND e.membership_id = m.id
          )
        ))
      )
    LIMIT 500
  LOOP
    PERFORM public.create_workspace_notification(
      p_workspace_id, v_rec.mem_id, 'announcements', 'announcement',
      CASE WHEN v_ann.priority = 'urgent' THEN '[Urgent] ' || v_ann.title ELSE v_ann.title END,
      left(v_ann.body, 200), '/announcements'
    );
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_approaching_deadlines()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_sent integer := 0;
  v_rec record;
BEGIN
  IF NOT public.acquire_job_lock('tenantos-approaching-deadlines', 300, 'pg_cron') THEN
    RETURN 0;
  END IF;

  BEGIN
    FOR v_rec IN
      SELECT t.workspace_id, t.project_id, t.task_key, t.title, t.due_date, ta.membership_id
      FROM public.tasks t
      JOIN public.workspaces w ON w.id = t.workspace_id AND w.status = 'active'
      JOIN public.task_assignments ta ON ta.workspace_id = t.workspace_id AND ta.task_id = t.id
      JOIN public.memberships m ON m.workspace_id = ta.workspace_id AND m.id = ta.membership_id AND m.status = 'active'
      WHERE t.status <> 'completed'
        AND t.due_date IS NOT NULL
        AND t.due_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 2
        AND public.is_module_enabled(t.workspace_id, 'projects')
        AND NOT EXISTS (
          SELECT 1 FROM public.notifications n
          WHERE n.workspace_id = t.workspace_id
            AND n.recipient_membership_id = ta.membership_id
            AND n.type = 'task_deadline'
            AND n.title ILIKE '%' || t.task_key || '%'
            AND n.created_at >= now() - interval '24 hours'
        )
      LIMIT 500
    LOOP
      PERFORM public.create_workspace_notification(
        v_rec.workspace_id,
        v_rec.membership_id,
        'deadlines',
        'task_deadline',
        'Deadline approaching: ' || v_rec.task_key,
        v_rec.title || ' is due ' || v_rec.due_date::text || '.',
        '/projects/' || v_rec.project_id::text
      );
      v_sent := v_sent + 1;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.release_job_lock('tenantos-approaching-deadlines');
    RAISE;
  END;

  PERFORM public.release_job_lock('tenantos-approaching-deadlines');
  RETURN v_sent;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_approaching_deadlines() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('tenantos-approaching-deadlines')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tenantos-approaching-deadlines');

    PERFORM cron.schedule(
      'tenantos-approaching-deadlines',
      '0 7 * * *',
      $cron$SELECT public.notify_approaching_deadlines();$cron$
    );
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Channel Utilities, Attachment Linking & Login Audit RPC
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.link_message_attachments(
  p_workspace_id uuid,
  p_attachment_ids uuid[],
  p_message_id uuid DEFAULT NULL,
  p_direct_message_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
BEGIN
  IF v_mem IS NULL OR p_attachment_ids IS NULL OR array_length(p_attachment_ids, 1) IS NULL THEN RETURN; END IF;

  IF p_message_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.messages
      WHERE workspace_id = p_workspace_id AND id = p_message_id AND author_membership_id = v_mem
    ) THEN
      RAISE EXCEPTION 'Message not found or not owned by caller' USING ERRCODE = '42501';
    END IF;
    UPDATE public.attachments
    SET message_id = p_message_id
    WHERE workspace_id = p_workspace_id
      AND id = ANY(p_attachment_ids)
      AND uploaded_by_membership_id = v_mem
      AND message_id IS NULL
      AND direct_message_id IS NULL;
  ELSIF p_direct_message_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.direct_messages
      WHERE workspace_id = p_workspace_id AND id = p_direct_message_id AND sender_membership_id = v_mem
    ) THEN
      RAISE EXCEPTION 'Direct message not found or not owned by caller' USING ERRCODE = '42501';
    END IF;
    UPDATE public.attachments
    SET direct_message_id = p_direct_message_id
    WHERE workspace_id = p_workspace_id
      AND id = ANY(p_attachment_ids)
      AND uploaded_by_membership_id = v_mem
      AND message_id IS NULL
      AND direct_message_id IS NULL;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.leave_channel(p_workspace_id uuid, p_channel_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_ch record;
BEGIN
  IF v_mem IS NULL THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;
  SELECT is_default, channel_type INTO v_ch FROM public.channels WHERE workspace_id = p_workspace_id AND id = p_channel_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Channel not found' USING ERRCODE = 'P0002'; END IF;
  IF v_ch.is_default OR v_ch.channel_type = 'project' THEN
    RAISE EXCEPTION 'Default and project channels cannot be left directly' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.channel_members
  WHERE workspace_id = p_workspace_id AND channel_id = p_channel_id AND membership_id = v_mem;
END;
$$;

CREATE OR REPLACE FUNCTION public.toggle_channel_mute(p_workspace_id uuid, p_channel_id uuid, p_muted boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
BEGIN
  IF v_mem IS NULL OR NOT public.is_channel_accessible(p_workspace_id, p_channel_id) THEN
    RAISE EXCEPTION 'Channel not accessible' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.channel_members (workspace_id, channel_id, membership_id, muted)
  VALUES (p_workspace_id, p_channel_id, v_mem, COALESCE(p_muted, false))
  ON CONFLICT (workspace_id, channel_id, membership_id) DO UPDATE SET muted = COALESCE(p_muted, false);
  RETURN COALESCE(p_muted, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_login_event(p_workspace_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ws uuid := p_workspace_id;
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  IF v_ws IS NOT NULL THEN
    IF NOT public.is_workspace_member(v_ws) THEN RETURN; END IF;
  ELSE
    SELECT m.workspace_id INTO v_ws
    FROM public.memberships m
    JOIN public.workspaces w ON w.id = m.workspace_id
    WHERE m.profile_id = v_uid AND m.status = 'active' AND w.status = 'active'
    ORDER BY m.joined_at ASC LIMIT 1;
  END IF;
  PERFORM public.write_audit_log(v_ws, 'auth.login', 'session', v_uid::text, 'success', jsonb_build_object('provider', 'supabase_auth'));
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Updated Core RPCs (Workspace Creation, Session, Profile, Chat, Projects)
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.create_workspace(text, text, text, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.create_workspace(
  p_company_name text,
  p_slug text,
  p_industry text DEFAULT '',
  p_size text DEFAULT '',
  p_plan_key text DEFAULT 'starter',
  p_contact_email text DEFAULT '',
  p_admin_name text DEFAULT '',
  p_logo_url text DEFAULT '',
  p_primary_color text DEFAULT '#6366F1',
  p_secondary_color text DEFAULT '#A78BFA',
  p_accent_color text DEFAULT '#10B981',
  p_default_theme text DEFAULT 'dark'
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
  v_primary text := CASE WHEN COALESCE(p_primary_color, '') ~ '^#[0-9A-Fa-f]{6}$' THEN upper(p_primary_color) ELSE '#6366F1' END;
  v_secondary text := CASE WHEN COALESCE(p_secondary_color, '') ~ '^#[0-9A-Fa-f]{6}$' THEN upper(p_secondary_color) ELSE '#A78BFA' END;
  v_accent text := CASE WHEN COALESCE(p_accent_color, '') ~ '^#[0-9A-Fa-f]{6}$' THEN upper(p_accent_color) ELSE '#10B981' END;
  v_theme text := CASE WHEN lower(COALESCE(p_default_theme, '')) IN ('dark', 'light') THEN lower(p_default_theme) ELSE 'dark' END;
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
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Company name must be between 2 and 120 characters' USING ERRCODE = '22023';
  END IF;
  IF v_slug !~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$' OR public.is_reserved_slug(v_slug) THEN
    RAISE EXCEPTION 'Invalid or reserved workspace slug' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_slug) THEN
    RAISE EXCEPTION 'Workspace slug is already taken' USING ERRCODE = '23505';
  END IF;
  IF v_plan_key NOT IN ('starter', 'growth', 'enterprise') THEN v_plan_key := 'starter'; END IF;

  SELECT * INTO v_plan FROM public.plans WHERE key = v_plan_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Selected plan does not exist' USING ERRCODE = '22023'; END IF;

  SELECT lower(email) INTO v_auth_email FROM auth.users WHERE id = v_uid;
  v_admin_full_name := COALESCE(NULLIF(trim(p_admin_name), ''), split_part(COALESCE(v_auth_email, 'admin'), '@', 1));

  INSERT INTO public.profiles (id, email, full_name, is_super_admin, email_verified)
  SELECT u.id, lower(u.email), v_admin_full_name, false, (u.email_confirmed_at IS NOT NULL)
  FROM auth.users u WHERE u.id = v_uid
  ON CONFLICT (id) DO UPDATE SET
    full_name = CASE WHEN trim(COALESCE(p_admin_name, '')) <> '' THEN v_admin_full_name ELSE public.profiles.full_name END,
    updated_at = now();

  INSERT INTO public.organizations (name, slug, contact_email, industry, company_size, status, created_by_user_id)
  VALUES (v_name, v_slug, COALESCE(NULLIF(trim(p_contact_email), ''), COALESCE(v_auth_email, '')), trim(COALESCE(p_industry, '')), trim(COALESCE(p_size, '')), 'active', v_uid)
  RETURNING id INTO v_org_id;

  INSERT INTO public.workspaces (organization_id, name, slug, contact_email, industry, company_size, plan_key, status, monthly_api_limit, created_by_user_id)
  VALUES (v_org_id, v_name, v_slug, COALESCE(NULLIF(trim(p_contact_email), ''), COALESCE(v_auth_email, '')), trim(COALESCE(p_industry, '')), trim(COALESCE(p_size, '')), v_plan_key, 'active', v_plan.monthly_api_limit, v_uid)
  RETURNING id INTO v_ws_id;

  INSERT INTO public.workspace_domains (workspace_id, domain, domain_type, is_primary, is_verified, verified_at)
  VALUES (v_ws_id, v_slug || '.tenantos.app', 'subdomain', true, true, now());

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

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_admin_role_id, id FROM public.permissions;

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_mgr_role_id, id FROM public.permissions WHERE key = ANY (v_emp_perms || v_mgr_extra);

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_emp_role_id, id FROM public.permissions WHERE key = ANY (v_emp_perms);

  INSERT INTO public.role_permissions (workspace_id, role_id, permission_id)
  SELECT v_ws_id, v_viewer_role_id, id FROM public.permissions WHERE key = ANY (v_viewer_perms);

  INSERT INTO public.memberships (organization_id, workspace_id, profile_id, status)
  VALUES (v_org_id, v_ws_id, v_uid, 'active')
  RETURNING id INTO v_mem_id;

  INSERT INTO public.membership_roles (workspace_id, membership_id, role_id, assigned_by_membership_id)
  VALUES (v_ws_id, v_mem_id, v_admin_role_id, v_mem_id);

  INSERT INTO public.employees (workspace_id, membership_id, designation, employment_type, work_location)
  VALUES (v_ws_id, v_mem_id, 'Workspace Administrator', 'full_time', 'hybrid');

  -- 4 functional default channels: General, Announcements, Random, Help and Support
  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'General', 'general', 'Company-wide updates and everyday collaboration.', 'public', false, true, v_mem_id)
  RETURNING id INTO v_ch_general;

  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'Announcements', 'announcements', 'Official company announcements and milestones.', 'announcement', false, true, v_mem_id)
  RETURNING id INTO v_ch_ann;

  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'Random', 'random', 'Casual chat, wins, and team culture.', 'public', false, true, v_mem_id)
  RETURNING id INTO v_ch_random;

  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, created_by_membership_id)
  VALUES (v_ws_id, 'Help and Support', 'help-and-support', 'Questions, IT requests, and workspace support.', 'public', false, true, v_mem_id)
  RETURNING id INTO v_ch_help;

  INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
  VALUES
    (v_ws_id, v_ch_general, v_mem_id),
    (v_ws_id, v_ch_ann, v_mem_id),
    (v_ws_id, v_ch_random, v_mem_id),
    (v_ws_id, v_ch_help, v_mem_id);

  INSERT INTO public.branding_settings (
    workspace_id, company_name, tagline, logo_url,
    primary_color, secondary_color, accent_color, default_theme,
    login_headline, login_message, welcome_message
  )
  VALUES (
    v_ws_id, v_name, 'Your Company. Your Workspace. Your Rules.', trim(COALESCE(p_logo_url, '')),
    v_primary, v_secondary, v_accent, v_theme,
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

  INSERT INTO public.subscriptions (workspace_id, plan_key, status)
  VALUES (v_ws_id, v_plan_key, 'active');

  PERFORM public.write_audit_log(v_ws_id, 'workspace.created', 'workspace', v_ws_id::text, 'success', jsonb_build_object('slug', v_slug, 'plan', v_plan_key));

  RETURN public.get_workspace_session(v_slug);
END;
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
  IF v_uid IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN RETURN NULL; END IF;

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
        'avatarPath', v_profile.avatar_path,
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
      'membershipId', v_mem.id,
      'email', v_profile.email,
      'name', v_profile.full_name,
      'avatarUrl', v_profile.avatar_url,
      'avatarPath', v_profile.avatar_path,
      'phone', v_profile.phone,
      'timezone', v_profile.timezone,
      'bio', v_profile.bio,
      'designation', COALESCE(v_emp.designation, 'Team Member'),
      'emailVerified', v_profile.email_verified,
      'isSuperAdmin', v_profile.is_super_admin,
      'canAccessSuperAdmin', v_profile.is_super_admin,
      'departmentId', v_emp.department_id,
      'teamIds', to_jsonb(v_team_ids),
      'managedTeamIds', to_jsonb(v_managed_team_ids),
      'notificationPreferences', COALESCE(v_mem.notification_preferences, '{}'::jsonb)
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
      'modulesEnabled', COALESCE(v_settings.modules_enabled, '{}'::jsonb),
      'allowViewerReactions', COALESCE(v_settings.allow_viewer_reactions, false)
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

DROP FUNCTION IF EXISTS public.update_my_profile(uuid, text, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.update_my_profile(
  p_workspace_id uuid,
  p_name text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_timezone text DEFAULT NULL,
  p_designation text DEFAULT NULL,
  p_bio text DEFAULT NULL,
  p_avatar_url text DEFAULT NULL,
  p_avatar_path text DEFAULT NULL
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
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;

  UPDATE public.profiles
  SET
    full_name = COALESCE(NULLIF(trim(p_name), ''), full_name),
    phone = COALESCE(trim(p_phone), phone),
    timezone = COALESCE(NULLIF(trim(p_timezone), ''), timezone),
    bio = COALESCE(trim(p_bio), bio),
    avatar_url = COALESCE(trim(p_avatar_url), avatar_url),
    avatar_path = CASE WHEN p_avatar_path IS NOT NULL THEN trim(p_avatar_path) ELSE avatar_path END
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
  v_ch record;
  v_emoji text := trim(COALESCE(p_emoji, ''));
  v_allow_viewer boolean := false;
BEGIN
  IF v_mem IS NULL OR v_emoji = '' THEN RAISE EXCEPTION 'Invalid request' USING ERRCODE = '22023'; END IF;

  SELECT c.id, c.channel_type INTO v_ch
  FROM public.messages m
  JOIN public.channels c ON c.workspace_id = m.workspace_id AND c.id = m.channel_id
  WHERE m.workspace_id = p_workspace_id AND m.id = p_message_id;

  IF NOT FOUND OR NOT public.is_channel_accessible(p_workspace_id, v_ch.id) THEN
    RAISE EXCEPTION 'Message not accessible' USING ERRCODE = '42501';
  END IF;

  IF (v_ch.channel_type = 'project' AND NOT public.is_module_enabled(p_workspace_id, 'projects'))
     OR (v_ch.channel_type <> 'project' AND NOT public.is_module_enabled(p_workspace_id, 'channels')) THEN
    RAISE EXCEPTION 'Module is disabled' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(allow_viewer_reactions, false) INTO v_allow_viewer
  FROM public.workspace_settings WHERE workspace_id = p_workspace_id;

  IF NOT (public.has_permission(p_workspace_id, 'messages.send') OR v_allow_viewer) THEN
    RAISE EXCEPTION 'Missing permission to add reactions' USING ERRCODE = '42501';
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
  v_res jsonb;
  v_task_id uuid;
BEGIN
  IF NOT public.is_module_enabled(p_workspace_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled' USING ERRCODE = '42501';
  END IF;
  SELECT m.* INTO v_msg FROM public.messages m WHERE m.workspace_id = p_workspace_id AND m.id = p_message_id;
  IF NOT FOUND OR NOT public.is_channel_accessible(p_workspace_id, v_msg.channel_id) THEN
    RAISE EXCEPTION 'Message not found or access denied' USING ERRCODE = '42501';
  END IF;
  v_title := COALESCE(NULLIF(trim(p_title), ''), left(v_msg.body, 140));
  v_res := public.create_workspace_task(
    p_workspace_id, p_project_id, v_title, E'Converted from channel message:\n\n' || v_msg.body
  );
  v_task_id := (v_res ->> 'taskId')::uuid;
  UPDATE public.messages SET converted_task_id = v_task_id WHERE workspace_id = p_workspace_id AND id = p_message_id;
  RETURN v_res;
END;
$$;

DROP FUNCTION IF EXISTS public.create_project(uuid, text, text, text, text, text, text, uuid, date, date, uuid[]);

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
  p_member_profile_ids uuid[] DEFAULT '{}'::uuid[],
  p_color text DEFAULT '#6366F1',
  p_lead_profile_id uuid DEFAULT NULL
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
  v_color text := CASE WHEN COALESCE(p_color, '') ~ '^#[0-9A-Fa-f]{6}$' THEN upper(p_color) ELSE '#6366F1' END;
  v_ch_slug text;
  v_pid uuid;
  v_m_id uuid;
  v_lead_mem uuid;
  v_ch_id uuid;
  v_clean_name text := trim(p_name);
BEGIN
  IF NOT public.is_module_enabled(p_workspace_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_permission(p_workspace_id, 'projects.create') THEN
    RAISE EXCEPTION 'Missing permission: projects.create' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_key) < 2 OR char_length(v_key) > 10 THEN
    v_key := upper(left(regexp_replace(v_clean_name, '[^A-Za-z0-9]', '', 'g'), 4));
    IF char_length(v_key) < 2 THEN v_key := 'PRJ' || substr(gen_random_uuid()::text, 1, 3); END IF;
  END IF;

  INSERT INTO public.projects (workspace_id, department_id, key, name, description, status, visibility, priority, color, start_date, target_date, owner_membership_id)
  VALUES (
    p_workspace_id, p_department_id, v_key, v_clean_name, trim(COALESCE(p_description, '')),
    CASE WHEN p_status IN ('planning','active','on_hold','completed','archived') THEN p_status ELSE 'active' END,
    CASE WHEN p_visibility IN ('private','workspace') THEN p_visibility ELSE 'private' END,
    CASE WHEN p_priority IN ('low','medium','high','urgent') THEN p_priority ELSE 'medium' END,
    v_color, p_start_date, p_target_date, v_caller_mem
  )
  RETURNING id INTO v_proj_id;

  INSERT INTO public.project_members (workspace_id, project_id, membership_id, project_role)
  VALUES (p_workspace_id, v_proj_id, v_caller_mem, 'owner')
  ON CONFLICT DO NOTHING;

  v_ch_slug := 'proj-' || lower(v_key) || '-' || substr(v_proj_id::text, 1, 6);
  INSERT INTO public.channels (workspace_id, name, slug, description, channel_type, is_private, is_default, project_id, created_by_membership_id)
  VALUES (p_workspace_id, left(v_clean_name || ' Chat', 98), v_ch_slug, 'Private project chat for ' || v_clean_name, 'project', true, false, v_proj_id, v_caller_mem)
  RETURNING id INTO v_ch_id;

  INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
  VALUES (p_workspace_id, v_ch_id, v_caller_mem)
  ON CONFLICT DO NOTHING;

  IF p_lead_profile_id IS NOT NULL THEN
    SELECT id INTO v_lead_mem FROM public.memberships WHERE workspace_id = p_workspace_id AND profile_id = p_lead_profile_id AND status = 'active';
    IF v_lead_mem IS NOT NULL AND v_lead_mem <> v_caller_mem THEN
      INSERT INTO public.project_members (workspace_id, project_id, membership_id, project_role)
      VALUES (p_workspace_id, v_proj_id, v_lead_mem, 'lead')
      ON CONFLICT (workspace_id, project_id, membership_id) DO UPDATE SET project_role = 'lead';
      INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
      VALUES (p_workspace_id, v_ch_id, v_lead_mem) ON CONFLICT DO NOTHING;
      PERFORM public.create_workspace_notification(
        p_workspace_id, v_lead_mem, 'projects', 'project_added',
        'Added as project lead: ' || v_clean_name,
        'You were assigned as lead on ' || v_clean_name || ' (' || v_key || ').',
        '/projects/' || v_proj_id::text
      );
    END IF;
  END IF;

  IF p_member_profile_ids IS NOT NULL THEN
    FOREACH v_pid IN ARRAY p_member_profile_ids LOOP
      SELECT id INTO v_m_id FROM public.memberships WHERE workspace_id = p_workspace_id AND profile_id = v_pid AND status = 'active';
      IF v_m_id IS NOT NULL AND v_m_id <> v_caller_mem AND (v_lead_mem IS NULL OR v_m_id <> v_lead_mem) THEN
        INSERT INTO public.project_members (workspace_id, project_id, membership_id, project_role)
        VALUES (p_workspace_id, v_proj_id, v_m_id, 'member')
        ON CONFLICT DO NOTHING;
        INSERT INTO public.channel_members (workspace_id, channel_id, membership_id)
        VALUES (p_workspace_id, v_ch_id, v_m_id)
        ON CONFLICT DO NOTHING;
        PERFORM public.create_workspace_notification(
          p_workspace_id, v_m_id, 'projects', 'project_added',
          'Added to project: ' || v_clean_name,
          'You were added to ' || v_clean_name || ' (' || v_key || ').',
          '/projects/' || v_proj_id::text
        );
      END IF;
    END LOOP;
  END IF;

  PERFORM public.write_audit_log(p_workspace_id, 'project.created', 'project', v_proj_id::text, 'success', jsonb_build_object('key', v_key, 'name', v_clean_name, 'visibility', p_visibility, 'color', v_color));
  RETURN v_proj_id;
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
  v_task_key text;
  v_task_id uuid;
  v_assignee_mem uuid;
  v_avail jsonb := NULL;
BEGIN
  IF NOT public.is_module_enabled(p_workspace_id, 'projects') THEN
    RAISE EXCEPTION 'Projects module is disabled' USING ERRCODE = '42501';
  END IF;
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
        PERFORM public.create_workspace_notification(
          p_workspace_id, v_assignee_mem, 'tasks', 'task_assigned',
          'Task assigned: ' || v_task_key, trim(p_title), '/projects/' || p_project_id::text
        );
      END IF;
      v_avail := public.check_assignee_availability(p_workspace_id, p_assignee_profile_id, p_due_date, p_project_id);
    END IF;
  END IF;

  PERFORM public.write_audit_log(p_workspace_id, 'task.created', 'project', p_project_id::text, 'success', jsonb_build_object('taskId', v_task_id, 'taskKey', v_task_key, 'title', left(trim(p_title), 120)));

  RETURN jsonb_build_object('taskId', v_task_id, 'taskKey', v_task_key, 'availabilityCheck', v_avail);
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Updated Workforce RPCs (Half-Day Duration, WFH Attachment, Workload)
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.submit_leave_request(uuid, text, date, date, text, boolean, uuid, uuid);

CREATE OR REPLACE FUNCTION public.submit_leave_request(
  p_workspace_id uuid,
  p_leave_type text,
  p_start_date date,
  p_end_date date,
  p_reason text DEFAULT '',
  p_is_sensitive boolean DEFAULT false,
  p_attachment_id uuid DEFAULT NULL,
  p_approver_profile_id uuid DEFAULT NULL,
  p_duration text DEFAULT 'full_day'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_duration text := CASE WHEN p_duration IN ('full_day','half_day_am','half_day_pm') THEN p_duration ELSE 'full_day' END;
  v_days numeric(5,1);
  v_approver_mem uuid;
  v_req_id uuid;
  v_name text;
  v_mgr record;
BEGIN
  IF NOT public.is_module_enabled(p_workspace_id, 'workforce') THEN
    RAISE EXCEPTION 'Workforce module is disabled' USING ERRCODE = '42501';
  END IF;
  IF v_mem IS NULL OR NOT public.has_permission(p_workspace_id, 'leave.request') THEN
    RAISE EXCEPTION 'Missing permission: leave.request' USING ERRCODE = '42501';
  END IF;
  IF p_end_date < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after start date' USING ERRCODE = '22023';
  END IF;

  IF p_start_date = p_end_date AND v_duration IN ('half_day_am', 'half_day_pm') THEN
    v_days := 0.5;
  ELSE
    v_duration := 'full_day';
    v_days := (p_end_date - p_start_date + 1)::numeric(5,1);
  END IF;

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
  ELSE
    SELECT manager_membership_id INTO v_approver_mem FROM public.employees
    WHERE workspace_id = p_workspace_id AND membership_id = v_mem AND manager_membership_id <> v_mem;
  END IF;

  INSERT INTO public.leave_requests (
    workspace_id, membership_id, leave_type, start_date, end_date, duration, days,
    reason, is_sensitive, attachment_id, assigned_approver_membership_id
  )
  VALUES (
    p_workspace_id, v_mem, p_leave_type, p_start_date, p_end_date, v_duration, v_days,
    trim(COALESCE(p_reason, '')), COALESCE(p_is_sensitive, false), p_attachment_id, v_approver_mem
  )
  RETURNING id INTO v_req_id;

  INSERT INTO public.approval_history (workspace_id, request_kind, request_id, subject_membership_id, actor_membership_id, action, note)
  VALUES (p_workspace_id, 'leave', v_req_id, v_mem, v_mem, 'submitted', CASE WHEN p_is_sensitive THEN 'Sensitive leave request submitted' ELSE 'Leave request submitted' END);

  SELECT COALESCE(full_name, 'A teammate') INTO v_name FROM public.profiles WHERE id = auth.uid();
  IF v_approver_mem IS NOT NULL THEN
    PERFORM public.create_workspace_notification(
      p_workspace_id, v_approver_mem, 'workforce', 'workforce_request',
      'New leave request', v_name || ' requested ' || v_days::text || ' day(s) of ' || p_leave_type || ' leave.', '/workforce'
    );
  ELSE
    FOR v_mgr IN
      SELECT DISTINCT tm_mgr.membership_id AS mem_id
      FROM public.team_members tm_emp
      JOIN public.team_members tm_mgr ON tm_mgr.workspace_id = tm_emp.workspace_id AND tm_mgr.team_id = tm_emp.team_id AND tm_mgr.is_manager = true
      WHERE tm_emp.workspace_id = p_workspace_id AND tm_emp.membership_id = v_mem AND tm_mgr.membership_id <> v_mem
      LIMIT 10
    LOOP
      PERFORM public.create_workspace_notification(
        p_workspace_id, v_mgr.mem_id, 'workforce', 'workforce_request',
        'New leave request', v_name || ' requested ' || v_days::text || ' day(s) of ' || p_leave_type || ' leave.', '/workforce'
      );
    END LOOP;
  END IF;

  PERFORM public.write_audit_log(p_workspace_id, 'leave.submitted', 'leave_request', v_req_id::text, 'success', jsonb_build_object('days', v_days, 'duration', v_duration, 'type', p_leave_type, 'sensitive', p_is_sensitive));
  RETURN v_req_id;
END;
$$;

DROP FUNCTION IF EXISTS public.submit_wfh_request(uuid, date, date, text, uuid);

CREATE OR REPLACE FUNCTION public.submit_wfh_request(
  p_workspace_id uuid,
  p_start_date date,
  p_end_date date,
  p_reason text DEFAULT '',
  p_approver_profile_id uuid DEFAULT NULL,
  p_duration text DEFAULT 'full_day',
  p_attachment_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_mem uuid := public.current_membership_id(p_workspace_id);
  v_duration text := CASE WHEN p_duration IN ('full_day','half_day_am','half_day_pm') THEN p_duration ELSE 'full_day' END;
  v_days numeric(5,1);
  v_approver_mem uuid;
  v_req_id uuid;
  v_name text;
  v_mgr record;
BEGIN
  IF NOT public.is_module_enabled(p_workspace_id, 'workforce') THEN
    RAISE EXCEPTION 'Workforce module is disabled' USING ERRCODE = '42501';
  END IF;
  IF v_mem IS NULL OR NOT public.has_permission(p_workspace_id, 'wfh.request') THEN
    RAISE EXCEPTION 'Missing permission: wfh.request' USING ERRCODE = '42501';
  END IF;
  IF p_end_date < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after start date' USING ERRCODE = '22023';
  END IF;

  IF p_start_date = p_end_date AND v_duration IN ('half_day_am', 'half_day_pm') THEN
    v_days := 0.5;
  ELSE
    v_duration := 'full_day';
    v_days := (p_end_date - p_start_date + 1)::numeric(5,1);
  END IF;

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
  ELSE
    SELECT manager_membership_id INTO v_approver_mem FROM public.employees
    WHERE workspace_id = p_workspace_id AND membership_id = v_mem AND manager_membership_id <> v_mem;
  END IF;

  INSERT INTO public.wfh_requests (workspace_id, membership_id, start_date, end_date, duration, days, reason, attachment_id, assigned_approver_membership_id)
  VALUES (p_workspace_id, v_mem, p_start_date, p_end_date, v_duration, v_days, trim(COALESCE(p_reason, '')), p_attachment_id, v_approver_mem)
  RETURNING id INTO v_req_id;

  INSERT INTO public.approval_history (workspace_id, request_kind, request_id, subject_membership_id, actor_membership_id, action, note)
  VALUES (p_workspace_id, 'wfh', v_req_id, v_mem, v_mem, 'submitted', 'WFH request submitted');

  SELECT COALESCE(full_name, 'A teammate') INTO v_name FROM public.profiles WHERE id = auth.uid();
  IF v_approver_mem IS NOT NULL THEN
    PERFORM public.create_workspace_notification(
      p_workspace_id, v_approver_mem, 'workforce', 'workforce_request',
      'New WFH request', v_name || ' requested ' || v_days::text || ' day(s) working from home.', '/workforce'
    );
  ELSE
    FOR v_mgr IN
      SELECT DISTINCT tm_mgr.membership_id AS mem_id
      FROM public.team_members tm_emp
      JOIN public.team_members tm_mgr ON tm_mgr.workspace_id = tm_emp.workspace_id AND tm_mgr.team_id = tm_emp.team_id AND tm_mgr.is_manager = true
      WHERE tm_emp.workspace_id = p_workspace_id AND tm_emp.membership_id = v_mem AND tm_mgr.membership_id <> v_mem
      LIMIT 10
    LOOP
      PERFORM public.create_workspace_notification(
        p_workspace_id, v_mgr.mem_id, 'workforce', 'workforce_request',
        'New WFH request', v_name || ' requested ' || v_days::text || ' day(s) working from home.', '/workforce'
      );
    END LOOP;
  END IF;

  PERFORM public.write_audit_log(p_workspace_id, 'wfh.submitted', 'wfh_request', v_req_id::text, 'success', jsonb_build_object('days', v_days, 'duration', v_duration));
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
  IF NOT public.is_module_enabled(p_workspace_id, 'workforce') THEN
    RAISE EXCEPTION 'Workforce module is disabled' USING ERRCODE = '42501';
  END IF;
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

  PERFORM public.create_workspace_notification(
    p_workspace_id, v_req.membership_id, 'workforce', 'workforce_decision',
    upper(p_kind) || ' request ' || replace(p_decision, '_', ' '),
    'Your ' || p_kind || ' request (' || v_req.start_date::text || ' to ' || v_req.end_date::text || ') was ' || replace(p_decision, '_', ' ') || '.',
    '/my-requests'
  );

  PERFORM public.write_audit_log(p_workspace_id, p_kind || '.' || p_decision, p_kind || '_request', p_request_id::text, 'success', jsonb_build_object('note', left(trim(COALESCE(p_note, '')), 120)));
END;
$$;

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
  v_policy record;
BEGIN
  IF NOT public.is_module_enabled(p_workspace_id, 'workforce') THEN
    RAISE EXCEPTION 'Workforce module is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_permission(p_workspace_id, 'workforce.view') THEN
    RAISE EXCEPTION 'Missing permission: workforce.view' USING ERRCODE = '42501';
  END IF;
  v_can_sensitive := public.has_permission(p_workspace_id, 'workforce.sensitive.view');

  WITH scoped AS (
    SELECT m.id AS membership_id, p.id AS profile_id, p.full_name, p.avatar_url, p.avatar_path, e.designation,
           d.name AS department_name,
           (SELECT count(*)::int FROM public.task_assignments ta JOIN public.tasks t ON t.workspace_id = ta.workspace_id AND t.id = ta.task_id WHERE ta.workspace_id = p_workspace_id AND ta.membership_id = m.id AND t.status <> 'completed') AS open_tasks,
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
      'avatarPath', avatar_path,
      'designation', COALESCE(designation, 'Team Member'),
      'departmentName', COALESCE(department_name, ''),
      'plannedState', planned_state,
      'openTasks', open_tasks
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
    'duration', lr.duration,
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
    'duration', wr.duration,
    'days', wr.days,
    'reason', wr.reason,
    'attachmentId', wr.attachment_id,
    'status', wr.status,
    'decisionNote', wr.decision_note,
    'decidedByName', (SELECT dp.full_name FROM public.memberships dm JOIN public.profiles dp ON dp.id = dm.profile_id WHERE dm.id = wr.decided_by_membership_id),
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
  SELECT * INTO v_policy FROM public.leave_policies WHERE workspace_id = p_workspace_id;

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
    'canSeeSensitive', v_can_sensitive,
    'leavePolicy', CASE WHEN v_policy.id IS NOT NULL THEN jsonb_build_object(
      'annualDays', v_policy.annual_days,
      'sickDays', v_policy.sick_days,
      'casualDays', v_policy.casual_days,
      'emergencyDays', v_policy.emergency_days,
      'carryOverLimit', v_policy.carry_over_limit,
      'requireAttachmentOverDays', v_policy.require_attachment_over_days
    ) ELSE NULL END
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. Employee Profile Summary, Security Events, Search, Overview & Analytics
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_employee_profile_summary(
  p_workspace_id uuid,
  p_profile_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_row record;
  v_today text := 'unknown_no_leave';
  v_upcoming jsonb;
  v_open_tasks integer := 0;
BEGIN
  IF NOT public.has_permission(p_workspace_id, 'users.view') THEN
    RAISE EXCEPTION 'Missing permission: users.view' USING ERRCODE = '42501';
  END IF;

  SELECT
    m.id AS mem_id, m.status, m.joined_at,
    p.id AS profile_id, p.full_name, p.email, p.phone, p.timezone, p.bio, p.avatar_url, p.avatar_path, p.last_active_at,
    COALESCE(e.designation, 'Team Member') AS designation,
    COALESCE(e.employment_type, 'full_time') AS employment_type,
    COALESCE(e.work_location, 'hybrid') AS work_location,
    d.name AS department_name,
    mp.id AS manager_profile_id,
    mp.full_name AS manager_name,
    (SELECT r.name FROM public.membership_roles mr JOIN public.roles r ON r.id = mr.role_id WHERE mr.workspace_id = p_workspace_id AND mr.membership_id = m.id ORDER BY r.rank DESC LIMIT 1) AS role_name
  INTO v_row
  FROM public.memberships m
  JOIN public.profiles p ON p.id = m.profile_id
  LEFT JOIN public.employees e ON e.workspace_id = m.workspace_id AND e.membership_id = m.id
  LEFT JOIN public.departments d ON d.workspace_id = m.workspace_id AND d.id = e.department_id
  LEFT JOIN public.memberships mm ON mm.workspace_id = m.workspace_id AND mm.id = e.manager_membership_id
  LEFT JOIN public.profiles mp ON mp.id = mm.profile_id
  WHERE m.workspace_id = p_workspace_id AND m.profile_id = p_profile_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002'; END IF;

  IF public.is_module_enabled(p_workspace_id, 'workforce') THEN
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM public.leave_requests lr WHERE lr.workspace_id = p_workspace_id AND lr.membership_id = v_row.mem_id AND lr.status = 'approved' AND CURRENT_DATE BETWEEN lr.start_date AND lr.end_date)
        OR EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = v_row.mem_id AND ea.availability_date = CURRENT_DATE AND ea.status IN ('on_leave','out_of_office'))
        THEN 'on_leave'
      WHEN EXISTS (SELECT 1 FROM public.wfh_requests wr WHERE wr.workspace_id = p_workspace_id AND wr.membership_id = v_row.mem_id AND wr.status = 'approved' AND CURRENT_DATE BETWEEN wr.start_date AND wr.end_date)
        OR EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = v_row.mem_id AND ea.availability_date = CURRENT_DATE AND ea.status = 'wfh')
        THEN 'wfh'
      WHEN EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = v_row.mem_id AND ea.availability_date = CURRENT_DATE AND ea.status = 'in_office')
        THEN 'in_office'
      ELSE 'unknown_no_leave'
    END INTO v_today;

    -- Dates only — never expose private leave reason or medical type to general peers
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'startDate', start_date, 'endDate', end_date, 'days', days
    )), '[]'::jsonb) INTO v_upcoming
    FROM (
      SELECT lr.start_date, lr.end_date, lr.days
      FROM public.leave_requests lr
      WHERE lr.workspace_id = p_workspace_id AND lr.membership_id = v_row.mem_id
        AND lr.status = 'approved' AND lr.end_date >= CURRENT_DATE
        AND lr.start_date <= CURRENT_DATE + interval '60 days'
      ORDER BY lr.start_date ASC
      LIMIT 5
    ) s;
  ELSE
    v_upcoming := '[]'::jsonb;
  END IF;

  IF public.has_permission(p_workspace_id, 'tasks.view') AND public.is_module_enabled(p_workspace_id, 'projects') THEN
    SELECT count(*)::int INTO v_open_tasks
    FROM public.task_assignments ta
    JOIN public.tasks t ON t.workspace_id = ta.workspace_id AND t.id = ta.task_id
    WHERE ta.workspace_id = p_workspace_id AND ta.membership_id = v_row.mem_id AND t.status <> 'completed';
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.profile_id,
    'name', v_row.full_name,
    'email', v_row.email,
    'phone', COALESCE(v_row.phone, ''),
    'timezone', COALESCE(v_row.timezone, 'UTC'),
    'bio', COALESCE(v_row.bio, ''),
    'avatarUrl', COALESCE(v_row.avatar_url, ''),
    'avatarPath', COALESCE(v_row.avatar_path, ''),
    'status', v_row.status,
    'joinedAt', v_row.joined_at,
    'lastActiveAt', v_row.last_active_at,
    'designation', v_row.designation,
    'employmentType', v_row.employment_type,
    'workLocation', v_row.work_location,
    'departmentName', COALESCE(v_row.department_name, ''),
    'roleName', COALESCE(v_row.role_name, 'Member'),
    'managerId', v_row.manager_profile_id,
    'managerName', COALESCE(v_row.manager_name, ''),
    'todayAvailability', v_today,
    'upcomingLeave', v_upcoming,
    'openTasks', v_open_tasks,
    'teams', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'isManager', tm.is_manager) ORDER BY t.name)
      FROM public.team_members tm
      JOIN public.teams t ON t.workspace_id = tm.workspace_id AND t.id = tm.team_id
      WHERE tm.workspace_id = p_workspace_id AND tm.membership_id = v_row.mem_id
    ), '[]'::jsonb)
  );
END;
$$;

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
  WHERE workspace_id = p_workspace_id
    AND id = p_announcement_id
    AND public.is_announcement_visible(workspace_id, audience, target_team_id, target_department_id, published_at);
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
DECLARE
  v_sev text := CASE WHEN p_severity IN ('info','warning','high','critical') THEN p_severity ELSE 'info' END;
  v_adm record;
BEGIN
  IF p_workspace_id IS NOT NULL AND NOT public.is_workspace_member(p_workspace_id) THEN RETURN; END IF;
  INSERT INTO public.security_events (workspace_id, actor_profile_id, event_type, severity, description, metadata)
  VALUES (p_workspace_id, auth.uid(), left(p_event_type, 100), v_sev, left(COALESCE(p_description, ''), 1000), COALESCE(p_metadata, '{}'::jsonb));

  IF p_workspace_id IS NOT NULL AND v_sev IN ('high', 'critical') THEN
    FOR v_adm IN
      SELECT DISTINCT m.id AS mem_id
      FROM public.memberships m
      JOIN public.membership_roles mr ON mr.workspace_id = m.workspace_id AND mr.membership_id = m.id
      JOIN public.roles r ON r.workspace_id = mr.workspace_id AND r.id = mr.role_id
      WHERE m.workspace_id = p_workspace_id AND m.status = 'active' AND r.is_protected_admin = true
      LIMIT 20
    LOOP
      PERFORM public.create_workspace_notification(
        p_workspace_id, v_adm.mem_id, 'security', 'security_alert',
        'Security alert (' || upper(v_sev) || '): ' || left(p_event_type, 80),
        left(COALESCE(p_description, ''), 200), '/security'
      );
    END LOOP;
  END IF;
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
    RETURN jsonb_build_object(
      'channels', '[]'::jsonb, 'messages', '[]'::jsonb, 'projects', '[]'::jsonb,
      'tasks', '[]'::jsonb, 'employees', '[]'::jsonb, 'files', '[]'::jsonb,
      'teams', '[]'::jsonb, 'departments', '[]'::jsonb, 'announcements', '[]'::jsonb
    );
  END IF;
  v_like := '%' || v_q || '%';

  RETURN jsonb_build_object(
    'channels', CASE WHEN public.is_module_enabled(p_workspace_id, 'channels') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT c.id, c.name, c.channel_type AS type
        FROM public.channels c
        WHERE c.workspace_id = p_workspace_id AND c.channel_type <> 'project' AND public.is_channel_accessible(p_workspace_id, c.id)
          AND (c.name ILIKE v_like OR c.description ILIKE v_like)
        ORDER BY c.name ASC LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'messages', CASE WHEN public.is_module_enabled(p_workspace_id, 'channels') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT m.id, m.channel_id AS "channelId", left(m.body, 140) AS body, m.created_at AS "createdAt"
        FROM public.messages m
        WHERE m.workspace_id = p_workspace_id AND m.deleted_at IS NULL AND public.is_channel_accessible(p_workspace_id, m.channel_id)
          AND m.body ILIKE v_like
        ORDER BY m.created_at DESC LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'projects', CASE WHEN public.is_module_enabled(p_workspace_id, 'projects') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT pr.id, pr.key, pr.name, pr.status
        FROM public.projects pr
        WHERE pr.workspace_id = p_workspace_id AND public.is_project_accessible(p_workspace_id, pr.id)
          AND (pr.name ILIKE v_like OR pr.key ILIKE v_like OR pr.description ILIKE v_like)
        ORDER BY pr.updated_at DESC LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'tasks', CASE WHEN public.is_module_enabled(p_workspace_id, 'projects') AND public.has_permission(p_workspace_id, 'tasks.view') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT t.id, t.project_id AS "projectId", t.task_key AS key, t.title, t.status
        FROM public.tasks t
        WHERE t.workspace_id = p_workspace_id AND public.is_project_accessible(p_workspace_id, t.project_id)
          AND (t.title ILIKE v_like OR t.task_key ILIKE v_like)
        ORDER BY t.updated_at DESC LIMIT 8
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'employees', CASE WHEN public.has_permission(p_workspace_id, 'users.view') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT p.id, p.full_name AS name, p.email, COALESCE(e.designation, '') AS designation
        FROM public.memberships m
        JOIN public.profiles p ON p.id = m.profile_id
        LEFT JOIN public.employees e ON e.workspace_id = m.workspace_id AND e.membership_id = m.id
        WHERE m.workspace_id = p_workspace_id AND m.status = 'active'
          AND (p.full_name ILIKE v_like OR p.email ILIKE v_like OR COALESCE(e.designation, '') ILIKE v_like)
        ORDER BY p.full_name ASC LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'teams', CASE WHEN public.has_permission(p_workspace_id, 'users.view') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT t.id, t.name, left(COALESCE(t.description, ''), 100) AS description
        FROM public.teams t
        WHERE t.workspace_id = p_workspace_id AND (t.name ILIKE v_like OR t.description ILIKE v_like)
        ORDER BY t.name ASC LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'departments', CASE WHEN public.has_permission(p_workspace_id, 'users.view') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT d.id, d.name, left(COALESCE(d.description, ''), 100) AS description
        FROM public.departments d
        WHERE d.workspace_id = p_workspace_id AND (d.name ILIKE v_like OR d.description ILIKE v_like)
        ORDER BY d.name ASC LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'announcements', CASE WHEN public.is_module_enabled(p_workspace_id, 'announcements') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT a.id, a.title, a.priority, a.published_at AS "publishedAt"
        FROM public.announcements a
        WHERE a.workspace_id = p_workspace_id
          AND public.is_announcement_visible(p_workspace_id, a.audience, a.target_team_id, a.target_department_id, a.published_at)
          AND (a.title ILIKE v_like OR a.body ILIKE v_like)
        ORDER BY a.published_at DESC LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'files', CASE WHEN public.is_module_enabled(p_workspace_id, 'files') AND public.has_permission(p_workspace_id, 'files.download') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT a.id, a.original_name AS "originalName", a.scope_type AS "scopeType"
        FROM public.attachments a
        WHERE a.workspace_id = p_workspace_id
          AND a.original_name ILIKE v_like
          AND (a.project_id IS NULL OR public.is_project_accessible(p_workspace_id, a.project_id))
          AND (a.is_sensitive = false OR public.has_permission(p_workspace_id, 'workforce.sensitive.view') OR a.uploaded_by_membership_id = public.current_membership_id(p_workspace_id))
        ORDER BY a.created_at DESC LIMIT 6
      ) s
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
  v_max_storage_mb integer := 2048;
  v_can_workforce boolean := false;
  v_proj_on boolean := public.is_module_enabled(p_workspace_id, 'projects');
  v_ch_on boolean := public.is_module_enabled(p_workspace_id, 'channels');
  v_wf_on boolean := public.is_module_enabled(p_workspace_id, 'workforce');
  v_ann_on boolean := public.is_module_enabled(p_workspace_id, 'announcements');
  v_avail_summary jsonb := NULL;
BEGIN
  IF v_mem IS NULL THEN RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501'; END IF;

  SELECT COALESCE(pl.max_storage_mb, 2048) INTO v_max_storage_mb
  FROM public.workspaces w LEFT JOIN public.plans pl ON pl.key = w.plan_key WHERE w.id = p_workspace_id;

  v_can_workforce := v_wf_on AND public.has_permission(p_workspace_id, 'workforce.view');

  IF v_can_workforce THEN
    WITH scoped AS (
      SELECT CASE
        WHEN EXISTS (SELECT 1 FROM public.leave_requests lr WHERE lr.workspace_id = p_workspace_id AND lr.membership_id = m.id AND lr.status = 'approved' AND CURRENT_DATE BETWEEN lr.start_date AND lr.end_date)
          OR EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = m.id AND ea.availability_date = CURRENT_DATE AND ea.status IN ('on_leave','out_of_office'))
          THEN 'on_leave'
        WHEN EXISTS (SELECT 1 FROM public.wfh_requests wr WHERE wr.workspace_id = p_workspace_id AND wr.membership_id = m.id AND wr.status = 'approved' AND CURRENT_DATE BETWEEN wr.start_date AND wr.end_date)
          OR EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = m.id AND ea.availability_date = CURRENT_DATE AND ea.status = 'wfh')
          THEN 'wfh'
        WHEN EXISTS (SELECT 1 FROM public.employee_availability ea WHERE ea.workspace_id = p_workspace_id AND ea.membership_id = m.id AND ea.availability_date = CURRENT_DATE AND ea.status = 'in_office')
          THEN 'in_office'
        ELSE 'unknown'
      END AS st
      FROM public.memberships m
      WHERE m.workspace_id = p_workspace_id AND m.status = 'active'
        AND (m.profile_id = auth.uid() OR public.is_in_managed_team_scope(p_workspace_id, m.id))
    )
    SELECT jsonb_build_object(
      'inOffice', count(*) FILTER (WHERE st = 'in_office')::int,
      'wfh', count(*) FILTER (WHERE st = 'wfh')::int,
      'onLeave', count(*) FILTER (WHERE st = 'on_leave')::int,
      'unknown', count(*) FILTER (WHERE st = 'unknown')::int
    ) INTO v_avail_summary FROM scoped;
  END IF;

  RETURN jsonb_build_object(
    'stats', jsonb_build_object(
      'members', (SELECT count(*)::int FROM public.memberships WHERE workspace_id = p_workspace_id AND status = 'active'),
      'departments', (SELECT count(*)::int FROM public.departments WHERE workspace_id = p_workspace_id),
      'projects', CASE WHEN v_proj_on THEN (SELECT count(*)::int FROM public.projects WHERE workspace_id = p_workspace_id AND is_archived = false AND status <> 'completed' AND public.is_project_accessible(p_workspace_id, id)) ELSE 0 END,
      'completedProjects', CASE WHEN v_proj_on THEN (SELECT count(*)::int FROM public.projects WHERE workspace_id = p_workspace_id AND status = 'completed' AND public.is_project_accessible(p_workspace_id, id)) ELSE 0 END,
      'pendingTasks', CASE WHEN v_proj_on AND public.has_permission(p_workspace_id, 'tasks.view') THEN (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id AND status <> 'completed' AND public.is_project_accessible(p_workspace_id, project_id)) ELSE 0 END,
      'completedTasks', CASE WHEN v_proj_on AND public.has_permission(p_workspace_id, 'tasks.view') THEN (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id AND status = 'completed' AND public.is_project_accessible(p_workspace_id, project_id)) ELSE 0 END,
      'overdueTasks', CASE WHEN v_proj_on AND public.has_permission(p_workspace_id, 'tasks.view') THEN (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id AND status <> 'completed' AND due_date IS NOT NULL AND due_date < CURRENT_DATE AND public.is_project_accessible(p_workspace_id, project_id)) ELSE 0 END,
      'myOpenTasks', CASE WHEN v_proj_on THEN (SELECT count(*)::int FROM public.task_assignments ta JOIN public.tasks t ON t.id = ta.task_id WHERE ta.workspace_id = p_workspace_id AND ta.membership_id = v_mem AND t.status <> 'completed') ELSE 0 END,
      'unreadNotifications', (SELECT count(*)::int FROM public.notifications WHERE workspace_id = p_workspace_id AND recipient_membership_id = v_mem AND is_read = false),
      'pendingLeave', CASE WHEN v_can_workforce THEN (SELECT count(*)::int FROM public.leave_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id)) ELSE 0 END,
      'pendingApprovals', CASE WHEN v_can_workforce THEN (
        (SELECT count(*)::int FROM public.leave_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id)) +
        (SELECT count(*)::int FROM public.wfh_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id))
      ) ELSE 0 END,
      'channels', CASE WHEN v_ch_on THEN (SELECT count(*)::int FROM public.channels WHERE workspace_id = p_workspace_id AND channel_type <> 'project' AND public.is_channel_accessible(p_workspace_id, id)) ELSE 0 END,
      'storageBytes', COALESCE((SELECT sum(size_bytes)::bigint FROM public.attachments WHERE workspace_id = p_workspace_id), 0),
      'maxStorageMb', v_max_storage_mb
    ),
    'availabilitySummary', v_avail_summary,
    'myTasks', CASE WHEN v_proj_on THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT t.id, t.project_id AS "projectId", pr.name AS "projectName", t.task_key AS key,
               t.title, t.status, t.priority, t.due_date AS "dueDate"
        FROM public.task_assignments ta
        JOIN public.tasks t ON t.id = ta.task_id
        JOIN public.projects pr ON pr.id = t.project_id
        WHERE ta.workspace_id = p_workspace_id AND ta.membership_id = v_mem AND t.status <> 'completed'
        ORDER BY t.due_date ASC NULLS LAST, t.created_at DESC
        LIMIT 8
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'upcomingDeadlines', CASE WHEN v_proj_on AND public.has_permission(p_workspace_id, 'tasks.view') THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT t.id, t.project_id AS "projectId", pr.name AS "projectName", t.task_key AS key,
               t.title, t.priority, t.due_date AS "dueDate"
        FROM public.tasks t
        JOIN public.projects pr ON pr.id = t.project_id
        WHERE t.workspace_id = p_workspace_id AND t.status <> 'completed'
          AND t.due_date IS NOT NULL AND t.due_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 14
          AND public.is_project_accessible(p_workspace_id, t.project_id)
        ORDER BY t.due_date ASC, t.created_at DESC
        LIMIT 6
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'recentProjects', CASE WHEN v_proj_on THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT pr.id, pr.key, pr.name, pr.status, pr.visibility, pr.color, pr.target_date AS "targetDate",
               (SELECT count(*)::int FROM public.tasks t WHERE t.project_id = pr.id) AS "totalTasks",
               (SELECT count(*)::int FROM public.tasks t WHERE t.project_id = pr.id AND t.status = 'completed') AS "completedTasks"
        FROM public.projects pr
        WHERE pr.workspace_id = p_workspace_id AND pr.is_archived = false AND public.is_project_accessible(p_workspace_id, pr.id)
        ORDER BY pr.updated_at DESC
        LIMIT 5
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'announcements', CASE WHEN v_ann_on THEN COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT a.id, a.title, a.body, a.priority, a.is_pinned AS "isPinned", a.published_at AS "createdAt",
               p.full_name AS "authorName", auth.uid() = ANY(a.acknowledged_by) AS acknowledged
        FROM public.announcements a
        JOIN public.memberships m ON m.id = a.author_membership_id
        JOIN public.profiles p ON p.id = m.profile_id
        WHERE a.workspace_id = p_workspace_id
          AND public.is_announcement_visible(p_workspace_id, a.audience, a.target_team_id, a.target_department_id, a.published_at)
          AND a.published_at <= now()
        ORDER BY a.is_pinned DESC, a.published_at DESC
        LIMIT 4
      ) s
    ), '[]'::jsonb) ELSE '[]'::jsonb END,
    'recentActivity', COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT al.id, al.action, al.actor_email AS "actorEmail", al.resource_type AS "resourceType", al.created_at AS "createdAt"
        FROM public.audit_logs al
        WHERE al.workspace_id = p_workspace_id
          AND (public.has_permission(p_workspace_id, 'audit.view') OR al.actor_profile_id = auth.uid())
        ORDER BY al.created_at DESC
        LIMIT 8
      ) s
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
DECLARE
  v_plan record;
BEGIN
  IF NOT public.is_module_enabled(p_workspace_id, 'analytics') THEN
    RAISE EXCEPTION 'Analytics module is disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_permission(p_workspace_id, 'analytics.view') THEN
    RAISE EXCEPTION 'Missing permission: analytics.view' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pl.max_storage_mb, 2048) AS max_storage_mb, COALESCE(pl.max_members, 25) AS max_members
  INTO v_plan
  FROM public.workspaces w LEFT JOIN public.plans pl ON pl.key = w.plan_key WHERE w.id = p_workspace_id;

  RETURN jsonb_build_object(
    'summary', jsonb_build_object(
      'activeMembers', (SELECT count(*)::int FROM public.memberships WHERE workspace_id = p_workspace_id AND status = 'active'),
      'departments', (SELECT count(*)::int FROM public.departments WHERE workspace_id = p_workspace_id),
      'totalProjects', (SELECT count(*)::int FROM public.projects WHERE workspace_id = p_workspace_id),
      'activeProjects', (SELECT count(*)::int FROM public.projects WHERE workspace_id = p_workspace_id AND is_archived = false AND status <> 'completed'),
      'completedProjects', (SELECT count(*)::int FROM public.projects WHERE workspace_id = p_workspace_id AND status = 'completed'),
      'totalTasks', (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id),
      'pendingTasks', (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id AND status <> 'completed'),
      'completedTasks', (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id AND status = 'completed'),
      'overdueTasks', (SELECT count(*)::int FROM public.tasks WHERE workspace_id = p_workspace_id AND status <> 'completed' AND due_date IS NOT NULL AND due_date < CURRENT_DATE),
      'pendingLeave', CASE WHEN public.has_permission(p_workspace_id, 'workforce.view') THEN (SELECT count(*)::int FROM public.leave_requests WHERE workspace_id = p_workspace_id AND status = 'pending' AND public.is_in_managed_team_scope(p_workspace_id, membership_id)) ELSE 0 END,
      'messagesLast30d', (SELECT count(*)::int FROM public.messages WHERE workspace_id = p_workspace_id AND created_at >= now() - interval '30 days'),
      'storageBytes', COALESCE((SELECT sum(size_bytes)::bigint FROM public.attachments WHERE workspace_id = p_workspace_id), 0),
      'maxStorageMb', v_plan.max_storage_mb,
      'maxMembers', v_plan.max_members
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
    ), '[]'::jsonb),
    'teamWorkload', COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT p.full_name AS name,
               count(t.id) FILTER (WHERE t.status <> 'completed')::int AS open,
               count(t.id) FILTER (WHERE t.status = 'completed')::int AS completed
        FROM public.memberships m
        JOIN public.profiles p ON p.id = m.profile_id
        LEFT JOIN public.task_assignments ta ON ta.workspace_id = m.workspace_id AND ta.membership_id = m.id
        LEFT JOIN public.tasks t ON t.workspace_id = ta.workspace_id AND t.id = ta.task_id
        WHERE m.workspace_id = p_workspace_id AND m.status = 'active'
        GROUP BY p.id, p.full_name
        ORDER BY open DESC, p.full_name ASC
        LIMIT 12
      ) s
    ), '[]'::jsonb),
    'projectCompletion', COALESCE((
      SELECT jsonb_agg(row_to_json(s)) FROM (
        SELECT pr.key, pr.name, pr.color, pr.status,
               count(t.id)::int AS total,
               count(t.id) FILTER (WHERE t.status = 'completed')::int AS completed
        FROM public.projects pr
        LEFT JOIN public.tasks t ON t.workspace_id = pr.workspace_id AND t.project_id = pr.id
        WHERE pr.workspace_id = p_workspace_id AND pr.is_archived = false
        GROUP BY pr.id, pr.key, pr.name, pr.color, pr.status
        ORDER BY pr.updated_at DESC
        LIMIT 10
      ) s
    ), '[]'::jsonb)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. Explicit EXECUTE Grants for New & Recreated RPCs
-- -----------------------------------------------------------------------------

GRANT EXECUTE ON FUNCTION
  public.is_module_enabled(uuid, text),
  public.is_announcement_visible(uuid, text, uuid, uuid, timestamptz),
  public.update_notification_preferences(uuid, jsonb),
  public.notify_channel_message(uuid, uuid, uuid, uuid[], boolean),
  public.notify_dm_message(uuid, uuid, uuid),
  public.notify_workspace_event(uuid, uuid[], text, text, text, text, text),
  public.notify_announcement_audience(uuid, uuid),
  public.link_message_attachments(uuid, uuid[], uuid, uuid),
  public.leave_channel(uuid, uuid),
  public.toggle_channel_mute(uuid, uuid, boolean),
  public.record_login_event(uuid),
  public.get_employee_profile_summary(uuid, uuid),
  public.create_workspace(text, text, text, text, text, text, text, text, text, text, text, text),
  public.update_my_profile(uuid, text, text, text, text, text, text, text),
  public.create_project(uuid, text, text, text, text, text, text, uuid, date, date, uuid[], text, uuid),
  public.submit_leave_request(uuid, text, date, date, text, boolean, uuid, uuid, text),
  public.submit_wfh_request(uuid, date, date, text, uuid, text, uuid)
TO authenticated;
