-- =============================================================================
-- TenantOS — Migration 0001: Core Relational Schema (49 domain tables + job_locks)
-- =============================================================================
-- Multi-tenant shared PostgreSQL architecture with strict logical isolation:
--   * Every table uses a UUID primary key.
--   * Every tenant-owned parent exposes UNIQUE (workspace_id, id).
--   * Every child table links via composite tenant-aware foreign keys
--     (workspace_id, parent_id), making cross-tenant links impossible at DB level.
--   * User identity (email, full_name, avatar_url) lives strictly on public.profiles
--     (1:1 with auth.users) without duplication on employees or memberships.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Shared updated_at trigger
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- =============================================================================
-- 1. PLANS (Global catalog referenced by subscriptions & workspaces)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key IN ('starter', 'growth', 'enterprise')),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  monthly_price_cents integer NOT NULL DEFAULT 0 CHECK (monthly_price_cents >= 0),
  monthly_api_limit integer NOT NULL DEFAULT 10000 CHECK (monthly_api_limit > 0),
  max_members integer NOT NULL DEFAULT 25 CHECK (max_members > 0),
  max_storage_mb integer NOT NULL DEFAULT 2048 CHECK (max_storage_mb > 0),
  stripe_price_id text,
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- =============================================================================
-- 2. IDENTITY & TENANT MANAGEMENT (10 tables)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'),
  contact_email text NOT NULL DEFAULT '',
  industry text NOT NULL DEFAULT '',
  company_size text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'),
  contact_email text NOT NULL DEFAULT '',
  industry text NOT NULL DEFAULT '',
  company_size text NOT NULL DEFAULT '',
  plan_key text NOT NULL DEFAULT 'starter' REFERENCES public.plans(key),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'provisioning')),
  monthly_api_limit integer NOT NULL DEFAULT 10000 CHECK (monthly_api_limit > 0),
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

CREATE TABLE IF NOT EXISTS public.workspace_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  domain text NOT NULL UNIQUE CHECK (char_length(trim(domain)) BETWEEN 3 AND 253),
  domain_type text NOT NULL DEFAULT 'subdomain' CHECK (domain_type IN ('subdomain', 'custom')),
  is_primary boolean NOT NULL DEFAULT false,
  is_verified boolean NOT NULL DEFAULT false,
  verification_token text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  full_name text NOT NULL DEFAULT '' CHECK (char_length(full_name) <= 140),
  avatar_url text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '' CHECK (char_length(phone) <= 40),
  timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) <= 80),
  bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 600),
  is_super_admin boolean NOT NULL DEFAULT false,
  email_verified boolean NOT NULL DEFAULT false,
  last_active_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'invited', 'revoked')),
  invited_by_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, profile_id),
  FOREIGN KEY (organization_id, workspace_id) REFERENCES public.workspaces(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_-]{1,62}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 400),
  is_system boolean NOT NULL DEFAULT false,
  is_protected_admin boolean NOT NULL DEFAULT false,
  is_default boolean NOT NULL DEFAULT false,
  rank integer NOT NULL DEFAULT 40 CHECK (rank BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, key)
);

CREATE TABLE IF NOT EXISTS public.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9._]{2,80}$'),
  group_name text NOT NULL,
  label text NOT NULL,
  description text NOT NULL DEFAULT '',
  is_sensitive boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  role_id uuid NOT NULL,
  permission_id uuid NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, role_id, permission_id),
  FOREIGN KEY (workspace_id, role_id) REFERENCES public.roles(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.membership_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  role_id uuid NOT NULL,
  assigned_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, membership_id, role_id),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, role_id) REFERENCES public.roles(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, assigned_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (assigned_by_membership_id)
);

-- =============================================================================
-- 3. EMPLOYEE MANAGEMENT (4 tables)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 400),
  lead_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, name),
  FOREIGN KEY (workspace_id, lead_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (lead_membership_id)
);

CREATE TABLE IF NOT EXISTS public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  department_id uuid,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 100),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 400),
  lead_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, name),
  FOREIGN KEY (workspace_id, department_id) REFERENCES public.departments(workspace_id, id) ON DELETE SET NULL (department_id),
  FOREIGN KEY (workspace_id, lead_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (lead_membership_id)
);

CREATE TABLE IF NOT EXISTS public.team_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  team_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  is_manager boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, team_id, membership_id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES public.teams(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL UNIQUE,
  department_id uuid,
  manager_membership_id uuid,
  employee_code text,
  designation text NOT NULL DEFAULT 'Team Member' CHECK (char_length(designation) <= 120),
  employment_type text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time', 'part_time', 'contractor', 'intern')),
  work_location text NOT NULL DEFAULT 'hybrid' CHECK (work_location IN ('office', 'remote', 'hybrid')),
  hire_date date DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, membership_id),
  CHECK (manager_membership_id IS NULL OR manager_membership_id <> membership_id),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, department_id) REFERENCES public.departments(workspace_id, id) ON DELETE SET NULL (department_id),
  FOREIGN KEY (workspace_id, manager_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (manager_membership_id)
);

-- Invitations (placed after departments/roles so tenant-aware FKs resolve cleanly)
CREATE TABLE IF NOT EXISTS public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  email text NOT NULL,
  role_id uuid NOT NULL,
  department_id uuid,
  team_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  designation text NOT NULL DEFAULT 'Team Member' CHECK (char_length(designation) <= 120),
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by_membership_id uuid,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, role_id) REFERENCES public.roles(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, department_id) REFERENCES public.departments(workspace_id, id) ON DELETE SET NULL (department_id),
  FOREIGN KEY (workspace_id, invited_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (invited_by_membership_id)
);

-- =============================================================================
-- 4. PROJECT MANAGEMENT (8 tables)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  department_id uuid,
  key text NOT NULL CHECK (key ~ '^[A-Z0-9]{2,10}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 140),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('planning', 'active', 'on_hold', 'completed', 'archived')),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'workspace')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  start_date date,
  target_date date,
  is_archived boolean NOT NULL DEFAULT false,
  task_seq integer NOT NULL DEFAULT 0 CHECK (task_seq >= 0),
  owner_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, key),
  CHECK (target_date IS NULL OR start_date IS NULL OR target_date >= start_date),
  FOREIGN KEY (workspace_id, department_id) REFERENCES public.departments(workspace_id, id) ON DELETE SET NULL (department_id),
  FOREIGN KEY (workspace_id, owner_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (owner_membership_id)
);

CREATE TABLE IF NOT EXISTS public.project_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  project_role text NOT NULL DEFAULT 'member' CHECK (project_role IN ('owner', 'manager', 'lead', 'member', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, membership_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.project_milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed')),
  completed_at timestamptz,
  created_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (created_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  milestone_id uuid,
  task_key text NOT NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 240),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 8000),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('backlog', 'todo', 'in_progress', 'in_review', 'completed', 'blocked')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  approval_status text NOT NULL DEFAULT 'none' CHECK (approval_status IN ('none', 'pending', 'approved', 'changes_requested')),
  labels text[] NOT NULL DEFAULT '{}'::text[],
  subtasks jsonb NOT NULL DEFAULT '[]'::jsonb,
  blocker_note text NOT NULL DEFAULT '' CHECK (char_length(blocker_note) <= 1000),
  start_date date,
  due_date date,
  estimated_hours numeric(8,2) CHECK (estimated_hours IS NULL OR estimated_hours >= 0),
  position integer NOT NULL DEFAULT 0,
  created_by_membership_id uuid,
  approved_by_membership_id uuid,
  approved_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, task_key),
  CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, milestone_id) REFERENCES public.project_milestones(workspace_id, id) ON DELETE SET NULL (milestone_id),
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (created_by_membership_id),
  FOREIGN KEY (workspace_id, approved_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (approved_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.task_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  task_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  assigned_by_membership_id uuid,
  is_primary boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, task_id, membership_id),
  FOREIGN KEY (workspace_id, task_id) REFERENCES public.tasks(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, assigned_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (assigned_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.task_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  task_id uuid NOT NULL,
  author_membership_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 6000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, task_id) REFERENCES public.tasks(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, author_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.task_dependencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  task_id uuid NOT NULL,
  depends_on_task_id uuid NOT NULL,
  dependency_type text NOT NULL DEFAULT 'blocks' CHECK (dependency_type IN ('blocks', 'relates_to')),
  created_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id),
  FOREIGN KEY (workspace_id, task_id) REFERENCES public.tasks(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, depends_on_task_id) REFERENCES public.tasks(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (created_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.progress_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  author_membership_id uuid NOT NULL,
  health text NOT NULL DEFAULT 'on_track' CHECK (health IN ('on_track', 'at_risk', 'off_track', 'completed')),
  summary text NOT NULL CHECK (char_length(trim(summary)) BETWEEN 1 AND 240),
  details text NOT NULL DEFAULT '' CHECK (char_length(details) <= 6000),
  completion_percent integer NOT NULL DEFAULT 0 CHECK (completion_percent BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, author_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

-- =============================================================================
-- 5. COMMUNICATION (9 tables)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,99}$'),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  channel_type text NOT NULL DEFAULT 'public' CHECK (channel_type IN ('public', 'private', 'department', 'team', 'project', 'announcement')),
  is_private boolean NOT NULL DEFAULT false,
  is_default boolean NOT NULL DEFAULT false,
  is_archived boolean NOT NULL DEFAULT false,
  department_id uuid,
  team_id uuid,
  project_id uuid,
  created_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, slug),
  UNIQUE (workspace_id, project_id),
  FOREIGN KEY (workspace_id, department_id) REFERENCES public.departments(workspace_id, id) ON DELETE SET NULL (department_id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES public.teams(workspace_id, id) ON DELETE SET NULL (team_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (created_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.channel_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  muted boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, channel_id, membership_id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES public.channels(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL,
  author_membership_id uuid NOT NULL,
  parent_message_id uuid,
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 8000),
  mentioned_profile_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  is_pinned boolean NOT NULL DEFAULT false,
  is_edited boolean NOT NULL DEFAULT false,
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES public.channels(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, author_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, parent_message_id) REFERENCES public.messages(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.message_reactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  emoji text NOT NULL CHECK (char_length(trim(emoji)) BETWEEN 1 AND 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, message_id, membership_id, emoji),
  FOREIGN KEY (workspace_id, message_id) REFERENCES public.messages(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.message_read_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, message_id, membership_id),
  FOREIGN KEY (workspace_id, message_id) REFERENCES public.messages(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 120),
  is_group boolean NOT NULL DEFAULT false,
  direct_key text,
  created_by_membership_id uuid,
  last_message_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, direct_key),
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (created_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.conversation_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, conversation_id, membership_id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES public.conversations(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.direct_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  sender_membership_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 8000),
  is_edited boolean NOT NULL DEFAULT false,
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES public.conversations(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, sender_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  bucket_id text NOT NULL CHECK (bucket_id IN ('tenant-branding', 'project-files', 'employee-attachments', 'message-attachments')),
  storage_path text NOT NULL UNIQUE,
  original_name text NOT NULL CHECK (char_length(trim(original_name)) BETWEEN 1 AND 255),
  mime_type text NOT NULL CHECK (char_length(mime_type) <= 150),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 15728640),
  scope_type text NOT NULL DEFAULT 'workspace' CHECK (scope_type IN ('workspace', 'branding', 'project', 'task', 'channel', 'conversation', 'leave', 'wfh', 'employee')),
  project_id uuid,
  task_id uuid,
  channel_id uuid,
  conversation_id uuid,
  message_id uuid,
  direct_message_id uuid,
  is_sensitive boolean NOT NULL DEFAULT false,
  uploaded_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, task_id) REFERENCES public.tasks(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, channel_id) REFERENCES public.channels(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES public.conversations(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, message_id) REFERENCES public.messages(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, direct_message_id) REFERENCES public.direct_messages(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, uploaded_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

-- =============================================================================
-- 6. WORKFORCE MANAGEMENT (6 tables)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.leave_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES public.workspaces(id) ON DELETE CASCADE,
  annual_days integer NOT NULL DEFAULT 18 CHECK (annual_days BETWEEN 0 AND 365),
  sick_days integer NOT NULL DEFAULT 10 CHECK (sick_days BETWEEN 0 AND 365),
  casual_days integer NOT NULL DEFAULT 8 CHECK (casual_days BETWEEN 0 AND 365),
  emergency_days integer NOT NULL DEFAULT 4 CHECK (emergency_days BETWEEN 0 AND 365),
  carry_over_limit integer NOT NULL DEFAULT 5 CHECK (carry_over_limit BETWEEN 0 AND 180),
  require_attachment_over_days integer NOT NULL DEFAULT 3 CHECK (require_attachment_over_days BETWEEN 0 AND 90),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS public.leave_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  year integer NOT NULL DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::integer CHECK (year BETWEEN 2000 AND 2100),
  annual_total numeric(5,1) NOT NULL DEFAULT 18,
  annual_used numeric(5,1) NOT NULL DEFAULT 0 CHECK (annual_used >= 0),
  sick_total numeric(5,1) NOT NULL DEFAULT 10,
  sick_used numeric(5,1) NOT NULL DEFAULT 0 CHECK (sick_used >= 0),
  casual_total numeric(5,1) NOT NULL DEFAULT 8,
  casual_used numeric(5,1) NOT NULL DEFAULT 0 CHECK (casual_used >= 0),
  emergency_total numeric(5,1) NOT NULL DEFAULT 4,
  emergency_used numeric(5,1) NOT NULL DEFAULT 0 CHECK (emergency_used >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, membership_id, year),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  leave_type text NOT NULL CHECK (leave_type IN ('annual', 'sick', 'casual', 'emergency', 'other')),
  start_date date NOT NULL,
  end_date date NOT NULL,
  days numeric(5,1) NOT NULL CHECK (days > 0 AND days <= 366),
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 4000),
  is_sensitive boolean NOT NULL DEFAULT false,
  attachment_id uuid,
  assigned_approver_membership_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'clarification_requested')),
  decided_by_membership_id uuid,
  decision_note text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 2000),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK (end_date >= start_date),
  CHECK (decided_by_membership_id IS NULL OR decided_by_membership_id <> membership_id),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, attachment_id) REFERENCES public.attachments(workspace_id, id) ON DELETE SET NULL (attachment_id),
  FOREIGN KEY (workspace_id, assigned_approver_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (assigned_approver_membership_id),
  FOREIGN KEY (workspace_id, decided_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (decided_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.wfh_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  days numeric(5,1) NOT NULL CHECK (days > 0 AND days <= 366),
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 4000),
  attachment_id uuid,
  assigned_approver_membership_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'clarification_requested')),
  decided_by_membership_id uuid,
  decision_note text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 2000),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK (end_date >= start_date),
  CHECK (decided_by_membership_id IS NULL OR decided_by_membership_id <> membership_id),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, attachment_id) REFERENCES public.attachments(workspace_id, id) ON DELETE SET NULL (attachment_id),
  FOREIGN KEY (workspace_id, assigned_approver_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (assigned_approver_membership_id),
  FOREIGN KEY (workspace_id, decided_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (decided_by_membership_id)
);

CREATE TABLE IF NOT EXISTS public.approval_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  request_kind text NOT NULL CHECK (request_kind IN ('leave', 'wfh')),
  request_id uuid NOT NULL,
  subject_membership_id uuid NOT NULL,
  actor_membership_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('submitted', 'approved', 'rejected', 'cancelled', 'clarification_requested')),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, subject_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, actor_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.employee_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  availability_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('in_office', 'wfh', 'on_leave', 'out_of_office')),
  source text NOT NULL DEFAULT 'checkin' CHECK (source IN ('checkin', 'leave_request', 'wfh_request', 'admin')),
  source_request_id uuid,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, membership_id, availability_date),
  FOREIGN KEY (workspace_id, membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

-- =============================================================================
-- 7. ENTERPRISE MANAGEMENT (8 tables)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.branding_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES public.workspaces(id) ON DELETE CASCADE,
  company_name text NOT NULL CHECK (char_length(trim(company_name)) BETWEEN 1 AND 120),
  tagline text NOT NULL DEFAULT 'Your Company. Your Workspace. Your Rules.' CHECK (char_length(tagline) <= 200),
  logo_url text NOT NULL DEFAULT '',
  logo_path text NOT NULL DEFAULT '',
  icon_url text NOT NULL DEFAULT '',
  icon_path text NOT NULL DEFAULT '',
  primary_color text NOT NULL DEFAULT '#6366F1' CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  secondary_color text NOT NULL DEFAULT '#A78BFA' CHECK (secondary_color ~ '^#[0-9A-Fa-f]{6}$'),
  accent_color text NOT NULL DEFAULT '#10B981' CHECK (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  sidebar_color text NOT NULL DEFAULT '#0F1422' CHECK (sidebar_color ~ '^#[0-9A-Fa-f]{6}$'),
  login_headline text NOT NULL DEFAULT '' CHECK (char_length(login_headline) <= 160),
  login_message text NOT NULL DEFAULT '' CHECK (char_length(login_message) <= 400),
  welcome_message text NOT NULL DEFAULT '' CHECK (char_length(welcome_message) <= 400),
  default_theme text NOT NULL DEFAULT 'dark' CHECK (default_theme IN ('dark', 'light')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.workspace_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES public.workspaces(id) ON DELETE CASCADE,
  timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) <= 80),
  work_days text[] NOT NULL DEFAULT ARRAY['Mon', 'Tue', 'Wed', 'Thu', 'Fri']::text[],
  date_format text NOT NULL DEFAULT 'MMM d, yyyy' CHECK (char_length(date_format) <= 40),
  modules_enabled jsonb NOT NULL DEFAULT '{"channels":true,"direct_messages":true,"projects":true,"calendar":true,"files":true,"announcements":true,"workforce":true,"analytics":true,"branding":true,"billing":true,"security":true}'::jsonb,
  allow_self_checkin boolean NOT NULL DEFAULT true,
  require_2fa boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.feature_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  flag_key text NOT NULL CHECK (flag_key ~ '^[a-z0-9][a-z0-9._-]{1,80}$'),
  enabled boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, flag_key)
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  recipient_membership_id uuid NOT NULL,
  type text NOT NULL DEFAULT 'info' CHECK (char_length(type) <= 60),
  title text NOT NULL CHECK (char_length(title) <= 200),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 1000),
  link text NOT NULL DEFAULT '' CHECK (char_length(link) <= 300),
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, recipient_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  author_membership_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 200),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 8000),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent')),
  is_pinned boolean NOT NULL DEFAULT false,
  audience text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'team', 'department')),
  acknowledged_by uuid[] NOT NULL DEFAULT '{}'::uuid[],
  published_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, author_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE,
  actor_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_email text NOT NULL DEFAULT '',
  action text NOT NULL CHECK (char_length(action) <= 120),
  resource_type text NOT NULL DEFAULT '' CHECK (char_length(resource_type) <= 80),
  resource_id text NOT NULL DEFAULT '' CHECK (char_length(resource_id) <= 120),
  outcome text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied', 'failure')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE,
  actor_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (char_length(event_type) <= 100),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'high', 'critical')),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (char_length(provider) <= 80),
  display_name text NOT NULL CHECK (char_length(display_name) <= 120),
  status text NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected', 'disconnected', 'error')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider),
  FOREIGN KEY (workspace_id, created_by_membership_id) REFERENCES public.memberships(workspace_id, id) ON DELETE SET NULL (created_by_membership_id)
);

-- =============================================================================
-- 8. BILLING (4 tables)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES public.workspaces(id) ON DELETE CASCADE,
  plan_key text NOT NULL DEFAULT 'starter' REFERENCES public.plans(key),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trialing', 'past_due', 'canceled', 'incomplete')),
  stripe_customer_id text,
  stripe_subscription_id text UNIQUE,
  current_period_start timestamptz NOT NULL DEFAULT date_trunc('month', now()),
  current_period_end timestamptz NOT NULL DEFAULT (date_trunc('month', now()) + interval '1 month'),
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  event_type text NOT NULL DEFAULT 'api_request' CHECK (char_length(event_type) <= 80),
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0 AND quantity <= 100000),
  idempotency_key text UNIQUE,
  actor_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  synced_to_stripe boolean NOT NULL DEFAULT false,
  synced_at timestamptz,
  stripe_meter_event_id text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.billing_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  stripe_invoice_id text UNIQUE,
  stripe_event_id text UNIQUE,
  record_type text NOT NULL DEFAULT 'invoice' CHECK (record_type IN ('invoice', 'payment', 'credit', 'webhook')),
  amount_cents integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'usd' CHECK (char_length(currency) = 3),
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('draft', 'open', 'paid', 'void', 'uncollectible', 'processed')),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  invoice_url text NOT NULL DEFAULT '',
  period_start timestamptz,
  period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- =============================================================================
-- 9. OPERATIONAL HELPER (Job lock for idempotent Stripe Cron sync)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.job_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_name text NOT NULL UNIQUE,
  locked_until timestamptz NOT NULL,
  locked_by text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- =============================================================================
-- 10. INDEXES
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_workspaces_org ON public.workspaces(organization_id);
CREATE INDEX IF NOT EXISTS idx_workspaces_slug ON public.workspaces(slug);
CREATE INDEX IF NOT EXISTS idx_workspace_domains_ws ON public.workspace_domains(workspace_id);
CREATE INDEX IF NOT EXISTS idx_memberships_profile ON public.memberships(profile_id);
CREATE INDEX IF NOT EXISTS idx_memberships_ws_status ON public.memberships(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_roles_ws ON public.roles(workspace_id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON public.role_permissions(workspace_id, role_id);
CREATE INDEX IF NOT EXISTS idx_membership_roles_member ON public.membership_roles(workspace_id, membership_id);
CREATE INDEX IF NOT EXISTS idx_invitations_ws_status ON public.invitations(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_invitations_email ON public.invitations(lower(email));
CREATE INDEX IF NOT EXISTS idx_employees_ws_dept ON public.employees(workspace_id, department_id);
CREATE INDEX IF NOT EXISTS idx_team_members_member ON public.team_members(workspace_id, membership_id);
CREATE INDEX IF NOT EXISTS idx_projects_ws_archived ON public.projects(workspace_id, is_archived);
CREATE INDEX IF NOT EXISTS idx_project_members_member ON public.project_members(workspace_id, membership_id);
CREATE INDEX IF NOT EXISTS idx_tasks_ws_project_status ON public.tasks(workspace_id, project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_title_trgm ON public.tasks USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_task_assignments_member ON public.task_assignments(workspace_id, membership_id);
CREATE INDEX IF NOT EXISTS idx_task_comments_task ON public.task_comments(workspace_id, task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_task_dependencies_task ON public.task_dependencies(workspace_id, task_id);
CREATE INDEX IF NOT EXISTS idx_progress_updates_project ON public.progress_updates(workspace_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_channels_ws_type ON public.channels(workspace_id, channel_type);
CREATE INDEX IF NOT EXISTS idx_channel_members_member ON public.channel_members(workspace_id, membership_id);
CREATE INDEX IF NOT EXISTS idx_messages_channel_created ON public.messages(workspace_id, channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_parent ON public.messages(workspace_id, parent_message_id) WHERE parent_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_body_trgm ON public.messages USING gin (body gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_message_reactions_msg ON public.message_reactions(workspace_id, message_id);
CREATE INDEX IF NOT EXISTS idx_message_read_receipts_msg ON public.message_read_receipts(workspace_id, message_id);
CREATE INDEX IF NOT EXISTS idx_conversation_members_member ON public.conversation_members(workspace_id, membership_id);
CREATE INDEX IF NOT EXISTS idx_direct_messages_conv_created ON public.direct_messages(workspace_id, conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attachments_ws_scope ON public.attachments(workspace_id, scope_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attachments_project ON public.attachments(workspace_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leave_requests_ws_status ON public.leave_requests(workspace_id, status, start_date);
CREATE INDEX IF NOT EXISTS idx_leave_requests_member_dates ON public.leave_requests(workspace_id, membership_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_wfh_requests_ws_status ON public.wfh_requests(workspace_id, status, start_date);
CREATE INDEX IF NOT EXISTS idx_wfh_requests_member_dates ON public.wfh_requests(workspace_id, membership_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_approval_history_ws_req ON public.approval_history(workspace_id, request_kind, request_id);
CREATE INDEX IF NOT EXISTS idx_employee_availability_ws_date ON public.employee_availability(workspace_id, availability_date);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON public.notifications(workspace_id, recipient_membership_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_announcements_ws_created ON public.announcements(workspace_id, is_pinned DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_ws_created ON public.audit_logs(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_ws_created ON public.security_events(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_events_ws_occurred ON public.usage_events(workspace_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_events_unsynced ON public.usage_events(synced_to_stripe) WHERE synced_to_stripe = false;
CREATE INDEX IF NOT EXISTS idx_billing_records_ws_created ON public.billing_records(workspace_id, created_at DESC);

-- =============================================================================
-- 11. UPDATED_AT TRIGGERS
-- =============================================================================

DO $$
DECLARE
  tbl text;
  tables text[] := ARRAY[
    'plans', 'organizations', 'workspaces', 'workspace_domains', 'profiles',
    'memberships', 'roles', 'departments', 'teams', 'employees', 'invitations',
    'projects', 'project_milestones', 'tasks', 'task_comments', 'progress_updates',
    'channels', 'messages', 'conversations', 'direct_messages', 'leave_policies',
    'leave_balances', 'leave_requests', 'wfh_requests', 'employee_availability',
    'branding_settings', 'workspace_settings', 'feature_flags', 'announcements',
    'integrations', 'subscriptions'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();',
      tbl, tbl
    );
  END LOOP;
END;
$$;

-- =============================================================================
-- 12. IDEMPOTENT CATALOG SEEDS (Plans + 56 Permissions — no user accounts)
-- =============================================================================

INSERT INTO public.plans (key, name, description, monthly_price_cents, monthly_api_limit, max_members, max_storage_mb, features)
VALUES
  (
    'starter',
    'Starter',
    'Isolated workspace with full RBAC, real-time messaging, projects, and workforce workflows for growing teams.',
    4900,
    25000,
    25,
    5120,
    '["Row-level isolated workspace","5 default roles + custom RBAC","Channels, DMs & Realtime","Projects, Kanban & Milestones","Leave & WFH workflows","Private Storage (5 GB)"]'::jsonb
  ),
  (
    'growth',
    'Growth',
    'Expanded metered capacity, Branding Studio, advanced analytics, and private storage for scaling organizations.',
    19900,
    250000,
    150,
    51200,
    '["Everything in Starter","Full white-label Branding Studio","Sensitive leave reason controls","Security Center & CSV exports","250,000 metered requests/mo","Private Storage (50 GB)"]'::jsonb
  ),
  (
    'enterprise',
    'Enterprise',
    'High-throughput multi-workspace governance, custom domains, audit retention, and Stripe metered billing.',
    59900,
    2000000,
    1000,
    256000,
    '["Everything in Growth","Custom workspace domains","2,000,000 metered requests/mo","Dedicated Stripe usage sync","Unlimited custom roles","Private Storage (250 GB)"]'::jsonb
  )
ON CONFLICT (key) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  monthly_price_cents = EXCLUDED.monthly_price_cents,
  monthly_api_limit = EXCLUDED.monthly_api_limit,
  max_members = EXCLUDED.max_members,
  max_storage_mb = EXCLUDED.max_storage_mb,
  features = EXCLUDED.features;

INSERT INTO public.permissions (key, group_name, label, description, is_sensitive)
VALUES
  ('workspace.view', 'Workspace', 'View workspace', 'Access the workspace shell, overview, and shared announcements.', false),
  ('workspace.manage', 'Workspace', 'Manage workspace', 'Configure top-level workspace lifecycle, modules, and profile.', true),
  ('settings.manage', 'Workspace', 'Manage settings', 'Modify company timezone, work days, leave defaults, and feature toggles.', true),
  ('branding.edit', 'Workspace', 'Edit branding', 'Customize logos, palette, login screen, and welcome messaging in Branding Studio.', false),
  ('announcements.publish', 'Workspace', 'Publish announcements', 'Create, pin, update, and remove company-wide or team announcements.', false),

  ('users.view', 'Directory & Teams', 'View directory', 'Browse employee profiles, departments, and team rosters.', false),
  ('users.invite', 'Directory & Teams', 'Invite employees', 'Send and revoke workspace invitations for permitted roles.', false),
  ('users.edit', 'Directory & Teams', 'Edit employees', 'Update permitted profile details, designations, and team memberships.', false),
  ('users.remove', 'Directory & Teams', 'Suspend or remove users', 'Suspend or reactivate non-final-admin workspace memberships.', true),
  ('teams.create', 'Directory & Teams', 'Create teams', 'Create new departments and operational teams.', false),
  ('teams.manage', 'Directory & Teams', 'Manage teams', 'Edit team metadata, leads, and member assignments.', false),

  ('roles.create', 'Access Control', 'Create roles', 'Define custom roles within your own permission boundary.', true),
  ('roles.edit', 'Access Control', 'Edit roles', 'Modify non-protected role descriptions and permissions.', true),
  ('roles.assign', 'Access Control', 'Assign roles', 'Assign roles to employees within delegated authority.', true),
  ('permissions.manage', 'Access Control', 'Manage permission matrix', 'Administer role permission policies and protected boundaries.', true),
  ('audit.view', 'Access Control', 'View audit logs', 'Inspect and export scoped security events in Security Center.', false),

  ('channels.view', 'Communication', 'View channels', 'Read messages inside authorized public and joined private channels.', false),
  ('channels.create', 'Communication', 'Create channels', 'Create public, private, department, or team channels.', false),
  ('channels.manage', 'Communication', 'Manage channels', 'Edit channel descriptions, archive status, and memberships.', false),
  ('channels.delete', 'Communication', 'Delete channels', 'Permanently delete non-default channels.', false),
  ('messages.send', 'Communication', 'Send messages', 'Post messages, thread replies, and reactions in authorized channels.', false),
  ('messages.edit.own', 'Communication', 'Edit own messages', 'Edit messages authored by yourself.', false),
  ('messages.delete.own', 'Communication', 'Delete own messages', 'Delete messages authored by yourself.', false),
  ('messages.moderate', 'Communication', 'Moderate messages', 'Pin or remove messages posted by others inside authorized channels.', false),
  ('direct_messages.send', 'Communication', 'Send direct messages', 'Start and reply in 1-to-1 and group direct conversations.', false),

  ('files.upload', 'Files', 'Upload files', 'Upload validated documents, spreadsheets, PDFs, and images to tenant storage.', false),
  ('files.download', 'Files', 'Download files', 'Preview and download files within authorized scopes.', false),

  ('projects.view', 'Projects & Tasks', 'View projects', 'Open assigned projects and workspace-visible projects.', false),
  ('projects.create', 'Projects & Tasks', 'Create projects', 'Create new projects with milestones and schedules.', false),
  ('projects.edit', 'Projects & Tasks', 'Edit projects', 'Update project metadata, deadlines, visibility, and milestones.', false),
  ('projects.archive', 'Projects & Tasks', 'Archive projects', 'Archive or restore completed projects.', false),
  ('projects.members.manage', 'Projects & Tasks', 'Manage project members', 'Add or remove members, team leads, and project managers.', false),
  ('projects.chat.access', 'Projects & Tasks', 'Access project chat', 'Read and send messages inside assigned project chat rooms.', false),
  ('tasks.view', 'Projects & Tasks', 'View tasks', 'Inspect tasks inside accessible projects.', false),
  ('tasks.create', 'Projects & Tasks', 'Create tasks', 'Create new tasks and convert channel messages into tasks.', false),
  ('tasks.assign', 'Projects & Tasks', 'Assign tasks', 'Assign or reassign tasks with workload and availability checks.', false),
  ('tasks.edit', 'Projects & Tasks', 'Edit any task', 'Modify title, priority, status, dates, and subtasks on team tasks.', false),
  ('tasks.update.own', 'Projects & Tasks', 'Update own tasks', 'Update status, subtasks, blockers, and comments on assigned tasks.', false),
  ('tasks.approve', 'Projects & Tasks', 'Approve completed work', 'Approve or request changes on tasks in review.', false),

  ('workforce.view', 'Workforce', 'View workforce console', 'Open the restricted Workforce Management dashboard for authorized teams.', true),
  ('workforce.reports.export', 'Workforce', 'Export workforce reports', 'Export scoped leave and WFH CSV reports.', true),
  ('workforce.sensitive.view', 'Workforce', 'View sensitive reasons', 'Read private leave reasons and attached supporting documents.', true),
  ('leave.request', 'Workforce', 'Submit leave requests', 'Apply for casual, sick, annual, emergency, or other leave.', false),
  ('leave.view.own', 'Workforce', 'View own leave', 'View and cancel personal leave requests and balances.', false),
  ('leave.view.team', 'Workforce', 'View team leave', 'Inspect leave requests submitted by authorized team members.', false),
  ('leave.approve', 'Workforce', 'Approve leave', 'Approve non-self leave requests inside authorized team scope.', false),
  ('leave.reject', 'Workforce', 'Reject leave', 'Reject or request clarification on scoped leave requests.', false),
  ('wfh.request', 'Workforce', 'Submit WFH requests', 'Submit work-from-home requests.', false),
  ('wfh.view.own', 'Workforce', 'View own WFH', 'View and cancel personal WFH requests.', false),
  ('wfh.view.team', 'Workforce', 'View team WFH', 'Inspect WFH requests submitted by authorized team members.', false),
  ('wfh.approve', 'Workforce', 'Approve WFH', 'Approve non-self WFH requests inside authorized team scope.', false),
  ('wfh.reject', 'Workforce', 'Reject WFH', 'Reject or request clarification on scoped WFH requests.', false),

  ('analytics.view', 'Analytics & Billing', 'View analytics', 'Access aggregated, permission-safe workspace analytics and charts.', false),
  ('reports.export', 'Analytics & Billing', 'Export reports', 'Download CSV project and operational reports.', false),
  ('billing.view', 'Analytics & Billing', 'View billing & usage', 'Inspect metered API usage, limits, plan tier, and invoice history.', false),
  ('billing.edit', 'Analytics & Billing', 'Manage billing', 'Launch Stripe Checkout, Customer Portal, and trigger usage sync.', true)
ON CONFLICT (key) DO UPDATE SET
  group_name = EXCLUDED.group_name,
  label = EXCLUDED.label,
  description = EXCLUDED.description,
  is_sensitive = EXCLUDED.is_sensitive;
