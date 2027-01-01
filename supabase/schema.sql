-- Genesis admin portal schema. Run once in the Supabase SQL editor.
-- Access model: only people listed in `people` with a matching email can see anything.
-- Admins (people.is_admin) can write everything; members write only their own messages, task status and uploads.

create extension if not exists hstore;

create table people (
  id text primary key,
  name text not null,
  email text unique,
  is_admin boolean not null default false,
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
  kind text not null default 'research' check (kind in ('research','operations','workflow')),
  status text not null default 'idea' check (status in ('idea','scoped','pitched','funded','active','done','declined')),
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
  status text not null default 'open' check (status in ('open','in_progress','done')),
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
  status text not null default 'reference' check (status in ('reference','to_sign','signed')),
  note text,
  created_at timestamptz default now()
);

-- Who is calling
create function me() returns text language sql stable security definer set search_path = public as
$$ select id from people where lower(email) = lower(auth.jwt() ->> 'email') $$;
create function is_admin() returns boolean language sql stable security definer set search_path = public as
$$ select coalesce((select is_admin from people where id = me()), false) $$;

do $$ declare t text; begin
  foreach t in array array['people','bodies','memberships','skill_vocabulary','skills','projects','tasks','announcements','messages','documents'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
  -- every listed member can read the shared tables; admins can write them
  foreach t in array array['people','bodies','memberships','skill_vocabulary','skills','projects','tasks','announcements','documents'] loop
    execute format('create policy "members read" on %I for select using (me() is not null)', t);
    execute format('create policy "admins write" on %I for all using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

-- members: update status on their own tasks
create policy "assignee updates" on tasks for update using (assignee_id = me()) with check (assignee_id = me());
-- members: upload paperwork (e.g. signed copies)
create policy "members upload" on documents for insert with check (me() is not null and uploaded_by = me());
-- messages: only sender and recipient see them
create policy "own messages" on messages for select using (sender_id = me() or recipient_id = me());
create policy "send as self" on messages for insert with check (sender_id = me() and recipient_id is not null);
create policy "mark read" on messages for update using (recipient_id = me()) with check (recipient_id = me());

-- stop members editing anything but status / read_at
create function guard_member_update() returns trigger language plpgsql as $$
begin
  if is_admin() then return new; end if;
  if tg_table_name = 'tasks' then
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
create policy "members upload files" on storage.objects for insert with check (bucket_id = 'paperwork' and me() is not null);
create policy "admins delete files" on storage.objects for delete using (bucket_id = 'paperwork' and is_admin());
