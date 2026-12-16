-- Migration : suspension des avis par un admin (avec commentaire)
-- A executer une seule fois dans Supabase > SQL Editor. Script idempotent (peut etre relance sans risque).

begin;

-- 1) Colonnes de suspension
alter table public.ratings add column if not exists suspended_at timestamptz;
alter table public.ratings add column if not exists suspension_note text;
alter table public.ratings add column if not exists suspended_by uuid;
-- Pas de cle etrangere vers profiles : elle rendrait ambigu l'embed profiles(...) cote Supabase.
alter table public.ratings drop constraint if exists ratings_suspended_by_fkey;

alter table public.episode_ratings add column if not exists suspended_at timestamptz;
alter table public.episode_ratings add column if not exists suspension_note text;
alter table public.episode_ratings add column if not exists suspended_by uuid;
-- Pas de cle etrangere vers profiles : elle rendrait ambigu l'embed profiles(...) cote Supabase.
alter table public.episode_ratings drop constraint if exists episode_ratings_suspended_by_fkey;

alter table public.season_user_ratings add column if not exists suspended_at timestamptz;
alter table public.season_user_ratings add column if not exists suspension_note text;
alter table public.season_user_ratings add column if not exists suspended_by uuid;
-- Pas de cle etrangere vers profiles : elle rendrait ambigu l'embed profiles(...) cote Supabase.
alter table public.season_user_ratings drop constraint if exists season_user_ratings_suspended_by_fkey;

alter table public.series_reviews add column if not exists suspended_at timestamptz;
alter table public.series_reviews add column if not exists suspension_note text;
alter table public.series_reviews add column if not exists suspended_by uuid;
-- Pas de cle etrangere vers profiles : elle rendrait ambigu l'embed profiles(...) cote Supabase.
alter table public.series_reviews drop constraint if exists series_reviews_suspended_by_fkey;

-- 2) Lecture : un avis suspendu n'est plus visible que par son auteur
drop policy if exists "ratings_public_read" on public.ratings;
create policy "ratings_public_read"
on public.ratings
for select
using (
  public.is_profile_active(user_id)
  and (suspended_at is null or auth.uid() = user_id)
);

drop policy if exists "episode_ratings_public_read" on public.episode_ratings;
create policy "episode_ratings_public_read"
on public.episode_ratings
for select
using (
  public.is_profile_active(user_id)
  and (suspended_at is null or auth.uid() = user_id)
);

drop policy if exists "season_user_ratings_public_read" on public.season_user_ratings;
create policy "season_user_ratings_public_read"
on public.season_user_ratings
for select
using (
  public.is_profile_active(user_id)
  and (suspended_at is null or auth.uid() = user_id)
);

drop policy if exists "series_reviews_public_read" on public.series_reviews;
create policy "series_reviews_public_read"
on public.series_reviews
for select
using (
  public.is_profile_active(user_id)
  and (suspended_at is null or auth.uid() = user_id)
);

-- 3) Trigger de protection + fonctions admin
-- =========================================================
-- Moderation des avis (suspension par un admin avec commentaire)
-- =========================================================

-- Empeche un non-admin de modifier les champs de suspension, et evite qu'une
-- simple (de)suspension ne remonte l'avis dans l'activite recente (updated_at).
-- Le nom "zz" garantit que ce trigger passe apres celui de updated_at.
create or replace function public.protect_review_moderation_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.is_admin(auth.uid()) then
    if tg_op = 'INSERT' then
      new.suspended_at := null;
      new.suspension_note := null;
      new.suspended_by := null;
    else
      new.suspended_at := old.suspended_at;
      new.suspension_note := old.suspension_note;
      new.suspended_by := old.suspended_by;
    end if;
  end if;

  if tg_op = 'UPDATE'
    and (to_jsonb(new) - array['suspended_at', 'suspension_note', 'suspended_by', 'updated_at'])
      = (to_jsonb(old) - array['suspended_at', 'suspension_note', 'suspended_by', 'updated_at'])
  then
    new.updated_at := old.updated_at;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_ratings_zz_review_moderation on public.ratings;
create trigger trg_ratings_zz_review_moderation
before insert or update on public.ratings
for each row
execute function public.protect_review_moderation_fields();

drop trigger if exists trg_episode_ratings_zz_review_moderation on public.episode_ratings;
create trigger trg_episode_ratings_zz_review_moderation
before insert or update on public.episode_ratings
for each row
execute function public.protect_review_moderation_fields();

drop trigger if exists trg_season_user_ratings_zz_review_moderation on public.season_user_ratings;
create trigger trg_season_user_ratings_zz_review_moderation
before insert or update on public.season_user_ratings
for each row
execute function public.protect_review_moderation_fields();

drop trigger if exists trg_series_reviews_zz_review_moderation on public.series_reviews;
create trigger trg_series_reviews_zz_review_moderation
before insert or update on public.series_reviews
for each row
execute function public.protect_review_moderation_fields();

create or replace function public.admin_set_review_suspension(
  p_table text,
  p_review_id uuid,
  p_suspended boolean,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_count integer;
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Admin rights required';
  end if;

  if p_table not in ('ratings', 'episode_ratings', 'season_user_ratings', 'series_reviews') then
    raise exception 'Type d''avis invalide';
  end if;

  if coalesce(p_suspended, false) and v_note is null then
    raise exception 'Un commentaire est obligatoire pour suspendre un avis.';
  end if;

  execute format(
    'update public.%I
       set suspended_at = case when $1 then timezone(''utc'', now()) else null end,
           suspension_note = case when $1 then $2 else null end,
           suspended_by = case when $1 then $3 else null end
     where id = $4',
    p_table
  )
  using coalesce(p_suspended, false), v_note, auth.uid(), p_review_id;

  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'Avis introuvable.';
  end if;
end;
$$;

drop function if exists public.admin_list_suspended_reviews();

create or replace function public.admin_list_suspended_reviews()
returns table (
  review_table text,
  review_id uuid,
  user_id uuid,
  username text,
  content_type text,
  content_id uuid,
  content_label text,
  score numeric,
  review text,
  suspended_at timestamptz,
  suspension_note text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_admin(auth.uid()) then
    raise exception 'Admin rights required';
  end if;

  return query
  select x.* from (
    select
      'ratings'::text,
      r.id,
      r.user_id,
      coalesce(p.username, 'Utilisateur')::text,
      'film'::text,
      r.film_id,
      coalesce(f.title, 'Film')::text,
      r.score::numeric,
      r.review,
      r.suspended_at,
      r.suspension_note
    from public.ratings r
    left join public.films f on f.id = r.film_id
    left join public.profiles p on p.id = r.user_id
    where r.suspended_at is not null

    union all

    select
      'episode_ratings'::text,
      er.id,
      er.user_id,
      coalesce(p.username, 'Utilisateur')::text,
      'episode'::text,
      er.episode_id,
      concat_ws(' - ', s.title, concat('S', ss.season_number, 'E', ep.episode_number), ep.title)::text,
      er.score::numeric,
      er.review,
      er.suspended_at,
      er.suspension_note
    from public.episode_ratings er
    left join public.series_episodes ep on ep.id = er.episode_id
    left join public.series_seasons ss on ss.id = ep.season_id
    left join public.series s on s.id = ss.series_id
    left join public.profiles p on p.id = er.user_id
    where er.suspended_at is not null

    union all

    select
      'season_user_ratings'::text,
      sur.id,
      sur.user_id,
      coalesce(p.username, 'Utilisateur')::text,
      'season'::text,
      sur.season_id,
      concat_ws(' - ', s.title, coalesce(ss.name, concat('Saison ', ss.season_number)))::text,
      sur.manual_score::numeric,
      sur.review,
      sur.suspended_at,
      sur.suspension_note
    from public.season_user_ratings sur
    left join public.series_seasons ss on ss.id = sur.season_id
    left join public.series s on s.id = ss.series_id
    left join public.profiles p on p.id = sur.user_id
    where sur.suspended_at is not null

    union all

    select
      'series_reviews'::text,
      sr.id,
      sr.user_id,
      coalesce(p.username, 'Utilisateur')::text,
      'series'::text,
      sr.series_id,
      coalesce(s.title, 'Serie')::text,
      null::numeric,
      sr.review,
      sr.suspended_at,
      sr.suspension_note
    from public.series_reviews sr
    left join public.series s on s.id = sr.series_id
    left join public.profiles p on p.id = sr.user_id
    where sr.suspended_at is not null
  ) x
  order by x.suspended_at desc;
end;
$$;

grant execute on function public.admin_set_review_suspension(text, uuid, boolean, text) to authenticated;
grant execute on function public.admin_list_suspended_reviews() to authenticated;


-- 4) Fil d'activite : exclure les avis suspendus
create or replace function public.api_latest_activity(p_limit integer default 20)
returns table (
  activity_id text,
  activity_type text,
  target_id uuid,
  user_id uuid,
  username text,
  avatar_url text,
  activity_at timestamptz,
  score numeric,
  review text,
  has_spoiler boolean,
  content_date date,
  adjustment numeric,
  title text,
  series_title text,
  season_number integer
)
language sql
stable
set search_path = public
as $$
  with season_episode_counts as (
    select
      ep.season_id,
      count(*)::integer as episode_count
    from public.series_episodes ep
    group by ep.season_id
  ),
  season_episode_stats as (
    select
      ep.season_id,
      er.user_id,
      count(er.id)::integer as rated_episode_count,
      avg(er.score)::numeric as episode_average,
      max(coalesce(er.updated_at, er.created_at)) as last_activity_at
    from public.episode_ratings er
    join public.series_episodes ep
      on ep.id = er.episode_id
    group by ep.season_id, er.user_id
  ),
  season_keys as (
    select sur.season_id, sur.user_id
    from public.season_user_ratings sur
    union
    select ses.season_id, ses.user_id
    from season_episode_stats ses
  ),
  season_last_air_date as (
    select ep.season_id, max(ep.air_date) as last_air_date
    from public.series_episodes ep
    group by ep.season_id
  ),
  season_activity as (
    select
      concat('season-', coalesce(sur.id::text, concat(sk.season_id::text, '-', sk.user_id::text))) as activity_id,
      'season'::text as activity_type,
      sk.season_id as target_id,
      sk.user_id,
      coalesce(p.username, 'Utilisateur') as username,
      p.avatar_url,
      coalesce(sur.updated_at, sur.created_at, ses.last_activity_at) as activity_at,
      case
        when sur.manual_score is not null then greatest(0::numeric, least(10::numeric, sur.manual_score))
        when coalesce(sec.episode_count, 0) > 0
          and ses.rated_episode_count = sec.episode_count
          and ses.episode_average is not null
          then greatest(0::numeric, least(10::numeric, ses.episode_average + coalesce(sur.adjustment, 0)))
        else null
      end as score,
      coalesce(sur.review, '') as review,
      coalesce(sur.has_spoiler, false) as has_spoiler,
      coalesce(sla.last_air_date, ss.end_date) as content_date,
      coalesce(sur.adjustment, 0)::numeric as adjustment,
      coalesce(ss.name, 'Saison') as title,
      coalesce(s.title, '') as series_title,
      ss.season_number
    from season_keys sk
    left join public.season_user_ratings sur
      on sur.season_id = sk.season_id
      and sur.user_id = sk.user_id
    left join season_episode_stats ses
      on ses.season_id = sk.season_id
      and ses.user_id = sk.user_id
    left join season_episode_counts sec
      on sec.season_id = sk.season_id
    left join public.series_seasons ss
      on ss.id = sk.season_id
    left join public.series s
      on s.id = ss.series_id
    left join public.profiles p
      on p.id = sk.user_id
    left join season_last_air_date sla
      on sla.season_id = sk.season_id
    where
      sur.suspended_at is null
      and (
        sur.manual_score is not null
        or coalesce(sur.adjustment, 0) <> 0
        or char_length(btrim(coalesce(sur.review, ''))) > 0
        or (
          coalesce(sec.episode_count, 0) > 0
          and ses.rated_episode_count = sec.episode_count
          and ses.episode_average is not null
        )
      )
  ),
  film_activity as (
    select
      concat('film-', r.id::text) as activity_id,
      'film'::text as activity_type,
      r.film_id as target_id,
      r.user_id,
      coalesce(p.username, 'Utilisateur') as username,
      p.avatar_url,
      coalesce(r.updated_at, r.created_at) as activity_at,
      r.score::numeric as score,
      coalesce(r.review, '') as review,
      coalesce(r.has_spoiler, false) as has_spoiler,
      f.release_date as content_date,
      0::numeric as adjustment,
      coalesce(f.title, 'Film') as title,
      ''::text as series_title,
      null::integer as season_number
    from public.ratings r
    join public.films f
      on f.id = r.film_id
    left join public.profiles p
      on p.id = r.user_id
    where r.suspended_at is null
  ),
  series_user_scores as (
    select
      x.series_id,
      x.user_id,
      avg(x.effective_score)::numeric as series_score
    from (
      select
        ss.series_id,
        sk.user_id,
        case
          when sur.manual_score is not null then greatest(0::numeric, least(10::numeric, sur.manual_score))
          when coalesce(sec.episode_count, 0) > 0
            and ses.rated_episode_count = sec.episode_count
            and ses.episode_average is not null
            then greatest(0::numeric, least(10::numeric, ses.episode_average + coalesce(sur.adjustment, 0)))
          else null
        end as effective_score
      from season_keys sk
      join public.series_seasons ss
        on ss.id = sk.season_id
      left join public.season_user_ratings sur
        on sur.season_id = sk.season_id
        and sur.user_id = sk.user_id
      left join season_episode_stats ses
        on ses.season_id = sk.season_id
        and ses.user_id = sk.user_id
      left join season_episode_counts sec
        on sec.season_id = sk.season_id
    ) x
    where x.effective_score is not null
    group by x.series_id, x.user_id
  ),
  series_activity as (
    select
      concat('series-', sr.id::text) as activity_id,
      'series'::text as activity_type,
      sr.series_id as target_id,
      sr.user_id,
      coalesce(p.username, 'Utilisateur') as username,
      p.avatar_url,
      coalesce(sr.updated_at, sr.created_at) as activity_at,
      sus.series_score as score,
      coalesce(sr.review, '') as review,
      coalesce(sr.has_spoiler, false) as has_spoiler,
      s.end_date as content_date,
      0::numeric as adjustment,
      coalesce(s.title, 'Serie') as title,
      ''::text as series_title,
      null::integer as season_number
    from public.series_reviews sr
    join public.series s
      on s.id = sr.series_id
    left join series_user_scores sus
      on sus.series_id = sr.series_id
      and sus.user_id = sr.user_id
    left join public.profiles p
      on p.id = sr.user_id
    where sr.suspended_at is null
  ),
  episode_activity as (
    select
      concat('episode-', er.id::text) as activity_id,
      'episode'::text as activity_type,
      er.episode_id as target_id,
      er.user_id,
      coalesce(p.username, 'Utilisateur') as username,
      p.avatar_url,
      coalesce(er.updated_at, er.created_at) as activity_at,
      er.score::numeric as score,
      coalesce(er.review, '') as review,
      coalesce(er.has_spoiler, false) as has_spoiler,
      ep.air_date as content_date,
      0::numeric as adjustment,
      coalesce(ep.title, 'Episode') as title,
      coalesce(s.title, '') as series_title,
      ss.season_number
    from public.episode_ratings er
    join public.series_episodes ep
      on ep.id = er.episode_id
    join public.series_seasons ss
      on ss.id = ep.season_id
    join public.series s
      on s.id = ss.series_id
    left join public.profiles p
      on p.id = er.user_id
    where
      er.suspended_at is null
      and (
        er.score is not null
        or char_length(btrim(coalesce(er.review, ''))) > 0
      )
  ),
  all_activity as (
    select * from film_activity
    union all
    select * from series_activity
    union all
    select * from episode_activity
    union all
    select * from season_activity
  )
  select
    a.activity_id,
    a.activity_type,
    a.target_id,
    a.user_id,
    a.username,
    a.avatar_url,
    a.activity_at,
    a.score,
    a.review,
    a.has_spoiler,
    a.content_date,
    a.adjustment,
    a.title,
    a.series_title,
    a.season_number
  from all_activity a
  where a.activity_at is not null
  order by a.activity_at desc, a.activity_id desc
  limit greatest(coalesce(p_limit, 20), 0);
$$;

grant execute on function public.api_latest_activity(integer) to anon, authenticated;

commit;
