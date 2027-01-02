-- A task can go to a whole group (e.g. the board, voting at a meeting) instead of a person. Run on live 2027-01-02.
alter table tasks add column if not exists assignee_body text references bodies(id) on delete set null;
