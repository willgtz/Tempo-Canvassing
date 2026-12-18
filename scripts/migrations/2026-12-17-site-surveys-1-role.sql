-- Site surveys, part 1: the new role. Its own file because Postgres can't
-- use a newly added enum value in the same transaction that adds it.
alter type user_role add value if not exists 'site_survey_tech';
