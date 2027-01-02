-- One approximate time value per task (total hours) replaces hours-per-week and weeks. Run on live 2027-01-02.
alter table tasks add column if not exists est_hours numeric;
update tasks set est_hours = hours_per_week * coalesce(weeks, 1) where est_hours is null and hours_per_week is not null;
alter table tasks drop column if exists hours_per_week, drop column if exists weeks;
