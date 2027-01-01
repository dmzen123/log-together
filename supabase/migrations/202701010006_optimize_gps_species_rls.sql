-- Consolidate GPS owner policies and avoid per-row auth.uid() evaluation.
-- Access remains restricted to approved accounts that own the track.
DROP POLICY IF EXISTS gps_points_owner_read ON public.gps_track_points;
DROP POLICY IF EXISTS gps_points_owner_write ON public.gps_track_points;
CREATE POLICY gps_points_owner_all
ON public.gps_track_points
FOR ALL
TO authenticated
USING (
  public.is_approved_account()
  AND EXISTS (
    SELECT 1
    FROM public.gps_tracks t
    WHERE t.id = gps_track_points.track_id
      AND t.creator_user_id = (SELECT auth.uid())
  )
)
WITH CHECK (
  public.is_approved_account()
  AND EXISTS (
    SELECT 1
    FROM public.gps_tracks t
    WHERE t.id = gps_track_points.track_id
      AND t.creator_user_id = (SELECT auth.uid())
  )
);

DROP POLICY IF EXISTS gps_tracks_owner_read ON public.gps_tracks;
DROP POLICY IF EXISTS gps_tracks_owner_write ON public.gps_tracks;
CREATE POLICY gps_tracks_owner_all
ON public.gps_tracks
FOR ALL
TO authenticated
USING (
  public.is_approved_account()
  AND creator_user_id = (SELECT auth.uid())
)
WITH CHECK (
  public.is_approved_account()
  AND creator_user_id = (SELECT auth.uid())
);

DROP POLICY IF EXISTS gps_progress_owner ON public.gps_track_sync_progress;
CREATE POLICY gps_progress_owner
ON public.gps_track_sync_progress
FOR ALL
TO authenticated
USING (
  public.is_approved_account()
  AND EXISTS (
    SELECT 1
    FROM public.gps_tracks t
    WHERE t.id = gps_track_sync_progress.track_id
      AND t.creator_user_id = (SELECT auth.uid())
  )
)
WITH CHECK (
  public.is_approved_account()
  AND EXISTS (
    SELECT 1
    FROM public.gps_tracks t
    WHERE t.id = gps_track_sync_progress.track_id
      AND t.creator_user_id = (SELECT auth.uid())
  )
);

DROP POLICY IF EXISTS species_catalog_admin_insert ON public.species_catalog;
CREATE POLICY species_catalog_admin_insert
ON public.species_catalog
FOR INSERT
TO authenticated
WITH CHECK (
  public.is_species_catalog_admin()
  AND updated_by = (SELECT auth.uid())
);

DROP POLICY IF EXISTS species_catalog_admin_update ON public.species_catalog;
CREATE POLICY species_catalog_admin_update
ON public.species_catalog
FOR UPDATE
TO authenticated
USING (public.is_species_catalog_admin())
WITH CHECK (
  public.is_species_catalog_admin()
  AND updated_by = (SELECT auth.uid())
);
