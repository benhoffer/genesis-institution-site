-- Funding page: opportunities and project matches (staff and up). Run on live 2027-01-02.
create table if not exists opportunities (
  id uuid primary key default gen_random_uuid(),
  funder text not null,
  program text,
  type text not null default 'grant',       -- grant | appropriation | donor_advised | partnership | other
  amount text,                              -- as the funder states it, e.g. "up to $5,000"
  deadline date,
  deadline_note text,                       -- e.g. "anticipated Feb, May and Sept 2027"
  url text,
  eligibility text,                         -- e.g. "SAM.gov UEI required"
  notes text,
  stage text not null default 'watching',   -- watching | pursuing | submitted | awarded | declined | passed
  created_by text references people(id) on delete set null,
  created_at timestamptz default now()
);
create table if not exists matches (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references opportunities(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  fit text,                                  -- why this project fits this funder
  application_id uuid references projects(id) on delete set null,  -- the Grant application project, once pursued
  created_by text references people(id) on delete set null,
  created_at timestamptz default now(),
  unique (opportunity_id, project_id)
);
insert into capabilities (level, action) values ('staff', 'funding.view') on conflict do nothing;
