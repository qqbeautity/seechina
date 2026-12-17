-- B01: operators holding videos.manage upload files straight to the media
-- bucket and edit video rows with their own token. Visitors may read only the
-- files a published video points to.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('media', 'media', true, 209715200,
  ARRAY['video/mp4', 'image/jpeg', 'image/png', 'text/vtt'])
ON CONFLICT (id) DO NOTHING;

CREATE FUNCTION public.is_staff(wanted text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.staff_roles s
    WHERE s.user_id = auth.uid() AND s.role = wanted AND s.enabled)
$$;
REVOKE ALL ON FUNCTION public.is_staff(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.is_staff(text) TO authenticated;

-- A video may only point at an uploaded media object of the matching type.
CREATE FUNCTION public.is_media(path text, kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT path IS NULL OR EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'media' AND o.name = path
      AND (kind, split_part(o.metadata->>'mimetype', ';', 1), substring(path FROM '\.([a-z0-9]+)$')) IN (
        ('media', 'video/mp4', 'mp4'), ('cover', 'image/jpeg', 'jpg'),
        ('cover', 'image/png', 'png'), ('subtitle', 'text/vtt', 'vtt')))
$$;
REVOKE ALL ON FUNCTION public.is_media(text, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.is_media(text, text) TO authenticated;

CREATE FUNCTION public.is_published_media(path text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.videos v
    WHERE v.status = 'published' AND path IN (v.media_path, v.cover_path, v.subtitle_path))
$$;
REVOKE ALL ON FUNCTION public.is_published_media(text) FROM PUBLIC, service_role;
GRANT EXECUTE ON FUNCTION public.is_published_media(text) TO anon, authenticated;

CREATE POLICY media_public_read ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'media' AND public.is_published_media(name));
CREATE POLICY media_staff_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'media' AND public.is_staff('videos.manage'));
-- No UPDATE policy: every upload gets a fresh random name, so nothing is
-- overwritten and a failed replacement leaves the current file in place.
CREATE POLICY media_staff_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'media' AND public.is_staff('videos.manage')
    AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|jpg|png|vtt)$');

-- New rows start as drafts without files; view counts stay out of reach.
GRANT SELECT ON public.videos TO authenticated;
GRANT INSERT (title, author, author_url, sort_order) ON public.videos TO authenticated;
GRANT UPDATE (title, author, author_url, sort_order, media_path, cover_path, subtitle_path, status)
  ON public.videos TO authenticated;
CREATE POLICY staff_read_videos ON public.videos FOR SELECT TO authenticated
  USING (public.is_staff('videos.manage'));
CREATE POLICY staff_add_videos ON public.videos FOR INSERT TO authenticated
  WITH CHECK (public.is_staff('videos.manage'));
-- Deleted videos are kept for statistics and can no longer change.
CREATE POLICY staff_edit_videos ON public.videos FOR UPDATE TO authenticated
  USING (status <> 'deleted' AND public.is_staff('videos.manage'))
  WITH CHECK (public.is_staff('videos.manage')
    AND public.is_media(media_path, 'media')
    AND public.is_media(cover_path, 'cover')
    AND public.is_media(subtitle_path, 'subtitle'));

CREATE FUNCTION public.bump_video_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF to_jsonb(NEW) - 'version' IS DISTINCT FROM to_jsonb(OLD) - 'version' THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.bump_video_version() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER videos_bump_version BEFORE UPDATE ON public.videos
  FOR EACH ROW EXECUTE FUNCTION public.bump_video_version();

CREATE FUNCTION public.audit_video() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  action text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    action := 'created';
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    action := NEW.status;
  ELSIF (NEW.media_path, NEW.cover_path, NEW.subtitle_path)
      IS DISTINCT FROM (OLD.media_path, OLD.cover_path, OLD.subtitle_path) THEN
    action := 'files';
  ELSIF NEW.version <> OLD.version THEN
    action := 'edited';
  ELSE
    RETURN NEW;
  END IF;
  INSERT INTO public.audit_logs(actor_id, action, target_id)
  VALUES (coalesce(auth.uid(), session_user::text), 'video.' || action, NEW.id::text);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.audit_video() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER videos_audit AFTER INSERT OR UPDATE ON public.videos
  FOR EACH ROW EXECUTE FUNCTION public.audit_video();

CREATE POLICY staff_read_video_history ON public.audit_logs FOR SELECT TO authenticated
  USING (action LIKE 'video.%' AND public.is_staff('videos.manage'));
