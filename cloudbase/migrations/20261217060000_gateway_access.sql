-- The CloudBase REST gateway only serves the public schema, and the migration
-- account cannot create roles. Access therefore uses the built-in gateway roles:
-- anon (Publishable Key), authenticated (user access token) and service_role
-- (API Key, bypasses RLS, backend only).
ALTER TABLE seechina.applications SET SCHEMA public;
ALTER TABLE seechina.staff_roles SET SCHEMA public;
ALTER TABLE seechina.audit_logs SET SCHEMA public;
ALTER TABLE seechina.videos SET SCHEMA public;
ALTER TABLE seechina.events SET SCHEMA public;
DROP SCHEMA seechina;

REVOKE ALL ON public.applications, public.staff_roles, public.audit_logs, public.videos, public.events
  FROM PUBLIC, anon, authenticated, service_role;

-- Public HTTP function (service_role): store applications and events, list
-- published videos. Reading back event ids lets the gateway report inserts.
GRANT SELECT, INSERT ON public.applications TO service_role;
GRANT INSERT, SELECT (event_id) ON public.events TO service_role;

CREATE VIEW public.published_videos WITH (security_barrier = true) AS
  SELECT id, title, author, author_url, cover_path, media_path, subtitle_path,
    view_count, view_source, sort_order
  FROM public.videos WHERE status = 'published';
REVOKE ALL ON public.published_videos FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.published_videos TO service_role;

-- The gateway can only ignore duplicate event ids, so a repeated form event for
-- the same request is skipped here instead of failing the whole batch.
CREATE FUNCTION public.skip_repeated_request_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.event_name IN ('form_submit','form_success') AND EXISTS (
    SELECT 1 FROM public.events e
    WHERE e.event_name = NEW.event_name AND e.request_id = NEW.request_id
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.skip_repeated_request_event() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER events_skip_repeated_request BEFORE INSERT ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.skip_repeated_request_event();

-- Admin pages call the gateway with the operator's own access token. Staff see
-- only their own role rows; enabled applications.read holders see applications.
GRANT SELECT ON public.staff_roles TO authenticated;
CREATE POLICY staff_read_own_roles ON public.staff_roles
  FOR SELECT TO authenticated USING (user_id = auth.uid());
GRANT SELECT ON public.applications TO authenticated;
CREATE POLICY staff_read_applications ON public.applications
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.staff_roles s
    WHERE s.user_id = auth.uid() AND s.role = 'applications.read' AND s.enabled
  ));
