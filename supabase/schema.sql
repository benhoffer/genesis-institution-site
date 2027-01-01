-- Genesis admin portal schema. Run once in the Supabase SQL editor.
-- Access model: only people listed in `people` with a matching email can see anything.
-- Writes are gated by can(action): admins can do everything; other tiers get the actions listed in `capabilities`.

create extension if not exists hstore;

-- Access tiers. What each tier may do lives in `capabilities`, so tiers can change without code changes.
create table access_levels (level text primary key, rank int not null, description text);
create table capabilities (level text references access_levels(level) on delete cascade, action text not null, primary key (level, action));

create table people (
  id text primary key,
  name text not null,
  email text unique,
  access_level text not null default 'volunteer' references access_levels(level),
  hours_per_week numeric,
  availability_notes text,
  notes text
);
create table bodies (id text primary key, name text not null, basis text);
create table memberships (
  person_id text references people(id) on delete cascade,
  body_id text references bodies(id) on delete cascade,
  role text, status text not null default 'active' check (status in ('active','pending')),
  source text,
  primary key (person_id, body_id)
);
create table skill_vocabulary (skill text primary key, description text);
create table skills (
  person_id text references people(id) on delete cascade,
  skill text references skill_vocabulary(skill),
  level int check (level between 1 and 3),
  source text,
  primary key (person_id, skill)
);
create table projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'research',
  status text not null default 'idea',
  owner_id text references people(id),
  description text,
  start_date date, end_date date,
  created_at timestamptz default now()
);
create table tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete cascade,
  description text not null,
  skill text references skill_vocabulary(skill),
  hours_per_week numeric, weeks int,
  assignee_id text references people(id),
  status text not null default 'open',
  due date
);
create table announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null, body text,
  author_id text references people(id),
  pinned boolean default false,
  created_at timestamptz default now()
);
create table messages (
  id uuid primary key default gen_random_uuid(),
  sender_id text references people(id) not null,
  recipient_id text references people(id) not null,
  body text not null,
  created_at timestamptz default now(),
  read_at timestamptz
);
create table documents (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  storage_path text not null,
  uploaded_by text references people(id),
  signer_ids text[] default '{}',
  status text not null default 'reference',
  note text,
  created_at timestamptz default now()
);

-- Who is calling, and what they may do
create function me() returns text language sql stable security definer set search_path = public as
$$ select id from people where lower(email) = lower(auth.jwt() ->> 'email') $$;
create function my_level() returns text language sql stable security definer set search_path = public as
$$ select access_level from people where id = me() $$;
create function can(act text) returns boolean language sql stable security definer set search_path = public as
$$ select my_level() = 'admin' or exists (select 1 from capabilities where level = my_level() and action = act) $$;

do $$ declare t text; begin
  foreach t in array array['access_levels','capabilities','people','bodies','memberships','skill_vocabulary','skills','projects','tasks','announcements','messages','documents'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
  foreach t in array array['access_levels','capabilities','people','bodies','memberships','skill_vocabulary','skills','projects','tasks','announcements','documents'] loop
    execute format('create policy "members read" on %I for select using (me() is not null)', t);
  end loop;
  foreach t in array array['access_levels','capabilities'] loop
    execute format('create policy "admins write" on %I for all using (can(''admin'')) with check (can(''admin''))', t);
  end loop;
  foreach t in array array['people','bodies','memberships','skills'] loop
    execute format('create policy "people editors" on %I for all using (can(''people.edit'')) with check (can(''people.edit''))', t);
  end loop;
end $$;

create policy "add skills" on skill_vocabulary for insert with check (can('skill.add'));
create policy "edit skills" on skill_vocabulary for update using (can('people.edit'));
-- projects: full create, or propose only (status 'proposed', an admin promotes it)
create policy "create projects" on projects for insert with check (can('project.create') or (can('project.propose') and status = 'proposed'));
create policy "edit projects" on projects for update using (can('project.edit')) with check (can('project.edit'));
create policy "delete projects" on projects for delete using (can('project.edit'));
create policy "create tasks" on tasks for insert with check (can('task.create'));
create policy "edit tasks" on tasks for update using (can('task.edit_any') or assignee_id = me()) with check (can('task.edit_any') or assignee_id = me());
create policy "delete tasks" on tasks for delete using (can('task.edit_any'));
create policy "post announcements" on announcements for all using (can('announcement.post')) with check (can('announcement.post'));
create policy "upload documents" on documents for insert with check (can('document.upload') and uploaded_by = me());
create policy "manage documents" on documents for update using (can('document.manage'));
create policy "delete documents" on documents for delete using (can('document.manage'));
create policy "own messages" on messages for select using (sender_id = me() or recipient_id = me());
create policy "send as self" on messages for insert with check (sender_id = me() and recipient_id is not null);
create policy "mark read" on messages for update using (recipient_id = me()) with check (recipient_id = me());

-- assignees without task.edit_any may change only status; recipients only read_at
create function guard_member_update() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'tasks' and not can('task.edit_any') then
    new := old #= hstore('status', new.status);
  elsif tg_table_name = 'messages' then
    new := old #= hstore('read_at', new.read_at::text);
  end if;
  return new;
end $$;
create trigger tasks_guard before update on tasks for each row execute function guard_member_update();
create trigger messages_guard before update on messages for each row execute function guard_member_update();

-- private file bucket for paperwork
insert into storage.buckets (id, name, public) values ('paperwork', 'paperwork', false);
create policy "members read files" on storage.objects for select using (bucket_id = 'paperwork' and me() is not null);
create policy "members upload files" on storage.objects for insert with check (bucket_id = 'paperwork' and can('document.upload'));
create policy "managers delete files" on storage.objects for delete using (bucket_id = 'paperwork' and can('document.manage'));
