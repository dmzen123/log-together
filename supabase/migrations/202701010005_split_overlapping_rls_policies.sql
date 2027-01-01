-- Split write-only ALL policies so SELECT is not evaluated through
-- overlapping permissive policies. Preserve the original row predicates.
drop policy if exists gps_points_admin_write on public.gps_track_points;
create policy gps_points_admin_insert on public.gps_track_points
  for insert to authenticated
  with check (
    public.is_approved_account()
    and exists (
      select 1 from public.gps_tracks t
      where t.id = gps_track_points.track_id
        and t.creator_user_id = (select auth.uid())
        and (t.project_id is null or (
          public.is_project_member(t.project_id)
          and public.is_project_writable(t.project_id)
        ))
    )
  );
create policy gps_points_admin_update on public.gps_track_points
  for update to authenticated
  using (
    public.is_approved_account()
    and exists (
      select 1 from public.gps_tracks t
      where t.id = gps_track_points.track_id
        and t.creator_user_id = (select auth.uid())
        and (t.project_id is null or (
          public.is_project_member(t.project_id)
          and public.is_project_writable(t.project_id)
        ))
    )
  )
  with check (
    public.is_approved_account()
    and exists (
      select 1 from public.gps_tracks t
      where t.id = gps_track_points.track_id
        and t.creator_user_id = (select auth.uid())
        and (t.project_id is null or (
          public.is_project_member(t.project_id)
          and public.is_project_writable(t.project_id)
        ))
    )
  );
create policy gps_points_admin_delete on public.gps_track_points
  for delete to authenticated
  using (
    public.is_approved_account()
    and exists (
      select 1 from public.gps_tracks t
      where t.id = gps_track_points.track_id
        and t.creator_user_id = (select auth.uid())
        and (t.project_id is null or (
          public.is_project_member(t.project_id)
          and public.is_project_writable(t.project_id)
        ))
    )
  );

drop policy if exists gps_tracks_owner_write on public.gps_tracks;
create policy gps_tracks_owner_insert on public.gps_tracks
  for insert to authenticated
  with check (
    public.is_approved_account()
    and creator_user_id = (select auth.uid())
    and (project_id is null or (
      public.is_project_member(project_id)
      and public.is_project_writable(project_id)
    ))
  );
create policy gps_tracks_owner_update on public.gps_tracks
  for update to authenticated
  using (
    public.is_approved_account()
    and creator_user_id = (select auth.uid())
    and (project_id is null or (
      public.is_project_member(project_id)
      and public.is_project_writable(project_id)
    ))
  )
  with check (
    public.is_approved_account()
    and creator_user_id = (select auth.uid())
    and (project_id is null or (
      public.is_project_member(project_id)
      and public.is_project_writable(project_id)
    ))
  );
create policy gps_tracks_owner_delete on public.gps_tracks
  for delete to authenticated
  using (
    public.is_approved_account()
    and creator_user_id = (select auth.uid())
    and (project_id is null or (
      public.is_project_member(project_id)
      and public.is_project_writable(project_id)
    ))
  );

drop policy if exists observation_photos_write_author on public.observation_photos;
create policy observation_photos_insert_author on public.observation_photos
  for insert to authenticated
  with check (
    public.is_approved_account()
    and exists (
      select 1 from public.observations o
      where o.id = observation_photos.observation_id
        and o.creator_user_id = (select auth.uid())
        and public.is_project_member(o.project_id)
        and public.is_project_writable(o.project_id)
    )
  );
create policy observation_photos_update_author on public.observation_photos
  for update to authenticated
  using (
    public.is_approved_account()
    and exists (
      select 1 from public.observations o
      where o.id = observation_photos.observation_id
        and o.creator_user_id = (select auth.uid())
        and public.is_project_member(o.project_id)
        and public.is_project_writable(o.project_id)
    )
  )
  with check (
    public.is_approved_account()
    and exists (
      select 1 from public.observations o
      where o.id = observation_photos.observation_id
        and o.creator_user_id = (select auth.uid())
        and public.is_project_member(o.project_id)
        and public.is_project_writable(o.project_id)
    )
  );
create policy observation_photos_delete_author on public.observation_photos
  for delete to authenticated
  using (
    public.is_approved_account()
    and exists (
      select 1 from public.observations o
      where o.id = observation_photos.observation_id
        and o.creator_user_id = (select auth.uid())
        and public.is_project_member(o.project_id)
        and public.is_project_writable(o.project_id)
    )
  );

drop policy if exists "system admin manage profiles" on public.user_profiles;
alter policy profile_read_self_admin_or_case_colleagues
  on public.user_profiles
  using (public.can_view_user_profile(user_id) or public.is_system_admin());
alter policy "profile update self nickname only"
  on public.user_profiles
  using (
    public.is_system_admin()
    or (public.is_approved_account() and user_id = (select auth.uid()))
  )
  with check (
    public.is_system_admin()
    or (public.is_approved_account() and user_id = (select auth.uid()))
  );
create policy "system admin insert profiles" on public.user_profiles
  for insert to authenticated with check (public.is_system_admin());
create policy "system admin delete profiles" on public.user_profiles
  for delete to authenticated using (public.is_system_admin());
