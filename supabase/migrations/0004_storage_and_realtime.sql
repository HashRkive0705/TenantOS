-- =============================================================================
-- TenantOS — Migration 0004: Private Storage Buckets, Storage RLS & Realtime
-- =============================================================================
-- All 4 Storage buckets are strictly PRIVATE (public = false).
-- Every object path MUST begin with "<workspace_id>/<scope>/..." so RLS enforces
-- strict tenant isolation before issuing short-lived signed URLs.
-- =============================================================================

-- Safe UUID parser for first storage path segment (returns NULL on invalid input)
CREATE OR REPLACE FUNCTION public.storage_workspace_id(object_name text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first text := split_part(COALESCE(object_name, ''), '/', 1);
BEGIN
  IF v_first ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN v_first::uuid;
  END IF;
  RETURN NULL;
END;
$$;

-- 1. Create 4 private Storage buckets with MIME and file size restrictions
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'tenant-branding',
    'tenant-branding',
    false,
    2097152, -- 2 MiB
    ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon']
  ),
  (
    'project-files',
    'project-files',
    false,
    15728640, -- 15 MiB
    ARRAY[
      'image/png', 'image/jpeg', 'image/webp', 'image/gif',
      'application/pdf', 'text/plain', 'text/csv', 'text/markdown',
      'application/json', 'application/zip',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ]
  ),
  (
    'employee-attachments',
    'employee-attachments',
    false,
    10485760, -- 10 MiB
    ARRAY[
      'image/png', 'image/jpeg', 'image/webp',
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ]
  ),
  (
    'message-attachments',
    'message-attachments',
    false,
    10485760, -- 10 MiB
    ARRAY[
      'image/png', 'image/jpeg', 'image/webp', 'image/gif',
      'application/pdf', 'text/plain', 'text/csv',
      'application/zip',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
  )
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Separate SELECT / INSERT / UPDATE / DELETE policies on storage.objects
-- ---- tenant-branding ----
DROP POLICY IF EXISTS storage_branding_select ON storage.objects;
DROP POLICY IF EXISTS storage_branding_insert ON storage.objects;
DROP POLICY IF EXISTS storage_branding_update ON storage.objects;
DROP POLICY IF EXISTS storage_branding_delete ON storage.objects;

CREATE POLICY storage_branding_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'tenant-branding'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.is_workspace_member(public.storage_workspace_id(name))
  );
CREATE POLICY storage_branding_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'tenant-branding'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'branding.edit')
  );
CREATE POLICY storage_branding_update ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'tenant-branding'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'branding.edit')
  )
  WITH CHECK (
    bucket_id = 'tenant-branding'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'branding.edit')
  );
CREATE POLICY storage_branding_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'tenant-branding'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'branding.edit')
  );

-- ---- project-files (<workspace_id>/shared/... or <workspace_id>/<project_id>/...) ----
DROP POLICY IF EXISTS storage_project_files_select ON storage.objects;
DROP POLICY IF EXISTS storage_project_files_insert ON storage.objects;
DROP POLICY IF EXISTS storage_project_files_update ON storage.objects;
DROP POLICY IF EXISTS storage_project_files_delete ON storage.objects;

CREATE POLICY storage_project_files_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'project-files'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'files.download')
    AND (
      split_part(name, '/', 2) = 'shared'
      OR (
        split_part(name, '/', 2) ~ '^[0-9a-fA-F-]{36}$'
        AND public.is_project_accessible(public.storage_workspace_id(name), split_part(name, '/', 2)::uuid)
      )
    )
  );
CREATE POLICY storage_project_files_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'project-files'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'files.upload')
    AND (
      split_part(name, '/', 2) = 'shared'
      OR (
        split_part(name, '/', 2) ~ '^[0-9a-fA-F-]{36}$'
        AND public.is_project_accessible(public.storage_workspace_id(name), split_part(name, '/', 2)::uuid)
      )
    )
  );
CREATE POLICY storage_project_files_update ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'project-files'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND (owner = auth.uid() OR public.is_protected_admin(public.storage_workspace_id(name)))
  )
  WITH CHECK (bucket_id = 'project-files');
CREATE POLICY storage_project_files_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'project-files'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND (owner = auth.uid() OR public.is_protected_admin(public.storage_workspace_id(name)))
  );

-- ---- employee-attachments (<workspace_id>/<profile_id>/...) ----
DROP POLICY IF EXISTS storage_employee_att_select ON storage.objects;
DROP POLICY IF EXISTS storage_employee_att_insert ON storage.objects;
DROP POLICY IF EXISTS storage_employee_att_update ON storage.objects;
DROP POLICY IF EXISTS storage_employee_att_delete ON storage.objects;

CREATE POLICY storage_employee_att_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'employee-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.is_workspace_member(public.storage_workspace_id(name))
    AND (
      split_part(name, '/', 2) = auth.uid()::text
      OR public.has_permission(public.storage_workspace_id(name), 'workforce.sensitive.view')
    )
  );
CREATE POLICY storage_employee_att_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'employee-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.is_workspace_member(public.storage_workspace_id(name))
    AND split_part(name, '/', 2) = auth.uid()::text
    AND (public.has_permission(public.storage_workspace_id(name), 'leave.request') OR public.has_permission(public.storage_workspace_id(name), 'files.upload'))
  );
CREATE POLICY storage_employee_att_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'employee-attachments' AND owner = auth.uid())
  WITH CHECK (bucket_id = 'employee-attachments' AND owner = auth.uid());
CREATE POLICY storage_employee_att_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'employee-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND (owner = auth.uid() OR public.is_protected_admin(public.storage_workspace_id(name)))
  );

-- ---- message-attachments (<workspace_id>/channel/<channel_id>/... or <workspace_id>/dm/<conv_id>/...) ----
DROP POLICY IF EXISTS storage_message_att_select ON storage.objects;
DROP POLICY IF EXISTS storage_message_att_insert ON storage.objects;
DROP POLICY IF EXISTS storage_message_att_update ON storage.objects;
DROP POLICY IF EXISTS storage_message_att_delete ON storage.objects;

CREATE POLICY storage_message_att_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'message-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'files.download')
    AND (
      (split_part(name, '/', 2) = 'channel' AND split_part(name, '/', 3) ~ '^[0-9a-fA-F-]{36}$' AND public.is_channel_accessible(public.storage_workspace_id(name), split_part(name, '/', 3)::uuid))
      OR (split_part(name, '/', 2) = 'dm' AND split_part(name, '/', 3) ~ '^[0-9a-fA-F-]{36}$' AND public.is_conversation_member(public.storage_workspace_id(name), split_part(name, '/', 3)::uuid))
    )
  );
CREATE POLICY storage_message_att_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'message-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND public.has_permission(public.storage_workspace_id(name), 'files.upload')
    AND (
      (split_part(name, '/', 2) = 'channel' AND split_part(name, '/', 3) ~ '^[0-9a-fA-F-]{36}$' AND public.is_channel_accessible(public.storage_workspace_id(name), split_part(name, '/', 3)::uuid))
      OR (split_part(name, '/', 2) = 'dm' AND split_part(name, '/', 3) ~ '^[0-9a-fA-F-]{36}$' AND public.is_conversation_member(public.storage_workspace_id(name), split_part(name, '/', 3)::uuid))
    )
  );
CREATE POLICY storage_message_att_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'message-attachments' AND owner = auth.uid())
  WITH CHECK (bucket_id = 'message-attachments' AND owner = auth.uid());
CREATE POLICY storage_message_att_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'message-attachments'
    AND public.storage_workspace_id(name) IS NOT NULL
    AND (owner = auth.uid() OR public.is_protected_admin(public.storage_workspace_id(name)))
  );

-- 3. Enable Supabase Realtime publication on live collaborative tables (RLS is enforced by Realtime on each row)
DO $$
DECLARE
  tbl text;
  rt_tables text[] := ARRAY[
    'messages',
    'message_reactions',
    'message_read_receipts',
    'direct_messages',
    'channels',
    'notifications',
    'tasks',
    'task_comments',
    'memberships',
    'membership_roles',
    'announcements'
  ];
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
