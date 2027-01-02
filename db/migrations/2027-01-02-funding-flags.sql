-- Funding: LOI-first and SAM.gov flags; funding is board only (no capability). Run on live 2027-01-02.
alter table opportunities add column if not exists needs_loi boolean not null default false;
alter table opportunities add column if not exists needs_sam boolean not null default false;
delete from capabilities where action = 'funding.view';
