-- Paperwork: staff and up (document.view), plus whoever is asked to sign a document. Run on live 2027-01-02.
delete from capabilities where action = 'document.upload' and level in ('member', 'volunteer');
insert into capabilities (level, action) values ('staff', 'document.view') on conflict do nothing;
