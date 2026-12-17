-- B02: operators change an application's status with their own token. Only the
-- status column is writable, and a trigger records who changed it.
GRANT UPDATE (status) ON public.applications TO authenticated;
-- UPDATE also needs the SELECT policy, so managers must hold applications.read too.
CREATE POLICY staff_update_applications ON public.applications
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.staff_roles s
    WHERE s.user_id = auth.uid() AND s.role = 'applications.manage' AND s.enabled))
  WITH CHECK (EXISTS (SELECT 1 FROM public.staff_roles s
    WHERE s.user_id = auth.uid() AND s.role = 'applications.manage' AND s.enabled));

CREATE FUNCTION public.audit_application_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.audit_logs(actor_id, action, target_id)
    VALUES (coalesce(auth.uid(), session_user::text), 'application.' || NEW.status, NEW.id::text);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.audit_application_status() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER applications_audit_status AFTER UPDATE OF status ON public.applications
  FOR EACH ROW EXECUTE FUNCTION public.audit_application_status();

GRANT SELECT ON public.audit_logs TO authenticated;
CREATE POLICY staff_read_application_history ON public.audit_logs
  FOR SELECT TO authenticated
  USING (action LIKE 'application.%' AND EXISTS (SELECT 1 FROM public.staff_roles s
    WHERE s.user_id = auth.uid() AND s.role = 'applications.read' AND s.enabled));
