-- Consolidate to three working tables: projects (templates and suggestions are projects), tasks, messages.
-- Phase 1 runs before the new code deploys (old code ignores the new columns); phase 2 after.

-- ===== phase 1 =====
alter table projects add column if not exists is_template boolean not null default false,
  add column if not exists created_by text references people(id) on delete set null,
  add column if not exists repeat_years int, add column if not exists anchor_year int,
  add column if not exists due_month int, add column if not exists due_day int, add column if not exists lead_days int;
alter table tasks add column if not exists due_offset_days int;
alter table messages alter column recipient_id drop not null,
  add column if not exists kind text not null default 'note',
  add column if not exists project_id uuid references projects(id) on delete cascade,
  add column if not exists task_id uuid references tasks(id) on delete cascade,
  add column if not exists title text, add column if not exists pinned boolean not null default false,
  add column if not exists status text;

-- templates -> template projects (same ids, so projects.template_id stays valid); steps -> their tasks
insert into projects (id, name, kind, status, owner_id, description, created_at, is_template, repeat_years, anchor_year, due_month, due_day, lead_days)
  select id, name, case when name in ('Commentary piece', 'Research brief', 'Interview') then 'research' else coalesce(default_kind, 'operations') end,
         'template', default_assignee_id, description, created_at, true, repeat_years, anchor_year, due_month, due_day, lead_days
  from workflow_templates on conflict (id) do nothing;
insert into tasks (id, project_id, description, skill, hours_per_week, status, position, depends_on, details, due_offset_days)
  select s.id, s.template_id, s.description, s.skill, s.hours_per_week, 'open', s.position,
         coalesce((select array_agg(s2.id order by s2.position) from workflow_steps s2 where s2.template_id = s.template_id and s2.position = any(s.after_positions)), '{}'),
         s.details, s.due_offset_days
  from workflow_steps s on conflict (id) do nothing;
alter table projects drop constraint if exists projects_template_id_fkey;
alter table projects add constraint projects_template_id_fkey foreign key (template_id) references projects(id) on delete set null;
create unique index if not exists projects_template_name on projects (lower(name)) where is_template;

-- suggestions -> suggested projects; comments, feedback, announcements -> messages
insert into projects (id, name, kind, status, owner_id, created_by, description, created_at)
  select id, title, kind, case status when 'open' then 'suggested' when 'not_adopted' then 'not_adopted' else 'approved' end, author_id, author_id, body, created_at
  from suggestions where project_id is null on conflict (id) do nothing;
insert into messages (id, kind, sender_id, project_id, body, created_at)
  select c.id, 'comment', c.author_id, coalesce(s.project_id, s.id), c.body, c.created_at
  from suggestion_comments c join suggestions s on s.id = c.suggestion_id where c.author_id is not null on conflict (id) do nothing;
insert into messages (id, kind, sender_id, title, body, status, created_at)
  select id, 'feedback', person_id, page, body, status, created_at from feedback where person_id is not null on conflict (id) do nothing;
insert into messages (id, kind, sender_id, title, body, pinned, created_at)
  select id, 'announcement', author_id, title, coalesce(body, ''), coalesce(pinned, false), created_at from announcements where author_id is not null on conflict (id) do nothing;
-- "propose" is gone: anyone suggests, admins create
delete from capabilities where action = 'project.propose';

-- ===== phase 2 (after deploy): rerun phase 1's copies for anything written in between, then =====
-- drop table suggestion_comments, suggestions, workflow_steps, workflow_templates, feedback, announcements;  (run on live 2027-01-02)
