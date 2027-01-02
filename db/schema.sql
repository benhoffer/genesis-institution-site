-- Genesis members portal schema (Postgres / Neon). Run once in the Neon SQL editor, then seed.sql.
-- Access control lives in api/_lib.js: only people with an email here can sign in;
-- writes are gated by capabilities (admins can do everything).

-- Access tiers. What each tier may do lives in `capabilities`, so tiers can change without code changes.
create table access_levels (level text primary key, rank int not null, description text);
create table capabilities (level text references access_levels(level) on delete cascade, action text not null, primary key (level, action));

create table people (
  id text primary key,
  name text not null,
  email text unique,
  access_level text not null default 'volunteer' references access_levels(level),
  profile_completed_at timestamptz,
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
-- The portal has two primitives, people and tasks. Projects are groups of tasks; a template is a
-- project marked is_template whose tasks are the steps; a suggestion is a project with status
-- 'suggested'. Every communication (note, comment, feedback, announcement, board decision) is a message.
create table projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'research',
  status text not null default 'idea',       -- suggested | not_adopted | idea | approved | active | done | archived | template …
  owner_id text references people(id),       -- PI (research) or responsible (operations); on a template, who recurring cycles go to
  created_by text references people(id) on delete set null,
  description text,
  start_date date, end_date date,
  created_at timestamptz default now(),
  is_template boolean not null default false,
  template_id uuid references projects(id) on delete set null,  -- the template this project was started from
  cycle text,                                                    -- recurring projects: the deadline year
  -- recurring templates (e.g. annual filings): a project is created lead_days before each deadline
  repeat_years int,            -- null = not recurring; 1 = every year; 2 = every other year
  anchor_year int,             -- a year the deadline falls in (for every-other-year schedules)
  due_month int, due_day int,  -- the deadline
  lead_days int                -- start this many days before the deadline (default 60)
);
create unique index projects_template_cycle on projects (template_id, cycle) where template_id is not null and cycle is not null;
create unique index projects_template_name on projects (lower(name)) where is_template;
create table tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete cascade,
  description text not null,
  skill text references skill_vocabulary(skill),
  est_hours numeric,                        -- approximate total hours the task takes
  assignee_id text references people(id),
  assignee_body text references bodies(id) on delete set null,  -- or a whole group (e.g. the board, at a meeting)
  status text not null default 'open',
  due date,
  due_offset_days int,                      -- template tasks: days after the project's start
  position int not null default 0,
  depends_on uuid[] not null default '{}',  -- task ids that must be done first
  details text,                             -- what the task involves, links, notes
  assignment text,                          -- pending (assignee hasn't answered) | accepted
  declined_by text references people(id) on delete set null
);
create table messages (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'note',   -- note (person to person) | comment (on a project or task) | feedback (on the portal) | announcement | decision (the board's, on a suggestion)
  sender_id text references people(id) not null,
  recipient_id text references people(id),
  project_id uuid references projects(id) on delete cascade,
  task_id uuid references tasks(id) on delete cascade,
  title text,                          -- announcements: title; feedback: the page it was sent from
  body text not null,
  pinned boolean not null default false,
  status text,                         -- feedback: new | handled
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

-- funding: calls and other opportunities, and which projects they could fund (staff and up: funding.view)
create table opportunities (
  id uuid primary key default gen_random_uuid(),
  funder text not null,
  program text,
  type text not null default 'grant',       -- grant | appropriation | donor_advised | partnership | other
  amount text,                              -- as the funder states it, e.g. "up to $5,000"
  deadline date,
  deadline_note text,                       -- e.g. "anticipated Feb, May and Sept 2027"
  url text,
  eligibility text,                         -- e.g. "needs a UVM faculty partner"
  needs_loi boolean not null default false, -- letter of intent before the full proposal
  needs_sam boolean not null default false, -- federal money or a federal pass-through: SAM.gov registration (UEI)
  notes text,
  stage text not null default 'watching',   -- watching | pursuing | submitted | awarded | declined | passed
  created_by text references people(id) on delete set null,
  created_at timestamptz default now()
);
create table matches (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  fit text,                                  -- why this project fits this funder
  application_id uuid references projects(id) on delete set null,  -- the Grant application project, once pursued
  created_by text references people(id) on delete set null,
  created_at timestamptz default now(),
  unique (opportunity_id, project_id)
);

-- sign-in: one-time email links and sessions
create table login_tokens (
  token_hash text primary key,
  person_id text references people(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);
create table sessions (
  id text primary key,
  person_id text references people(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz default now()
);
