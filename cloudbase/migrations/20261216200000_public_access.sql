-- Least-privilege role for the public HTTP function. The login user and its
-- password are created outside the repository and granted this role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seechina_public') THEN
    CREATE ROLE seechina_public NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA seechina TO seechina_public;

-- Returns only the row for the caller's request_id, so the public role never
-- needs SELECT on applications.
CREATE FUNCTION seechina.submit_application(p_request_id uuid, p_form jsonb, p_privacy_version text)
RETURNS TABLE(created boolean, form jsonb, privacy_version text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = seechina, pg_temp AS $$
#variable_conflict use_column
BEGIN
  INSERT INTO seechina.applications(request_id, form, privacy_version)
  VALUES (p_request_id, p_form, p_privacy_version)
  ON CONFLICT (request_id) DO NOTHING;
  IF FOUND THEN
    RETURN QUERY SELECT true, p_form, p_privacy_version;
    RETURN;
  END IF;
  RETURN QUERY SELECT false, a.form, a.privacy_version
    FROM seechina.applications a WHERE a.request_id = p_request_id;
END $$;
REVOKE ALL ON FUNCTION seechina.submit_application(uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION seechina.submit_application(uuid, jsonb, text) TO seechina_public;

CREATE VIEW seechina.public_videos WITH (security_barrier = true) AS
  SELECT id, title, author, author_url, cover_path, media_path, subtitle_path,
    view_count, view_source, sort_order
  FROM seechina.videos WHERE status = 'published';
REVOKE ALL ON seechina.public_videos FROM PUBLIC;
GRANT SELECT ON seechina.public_videos TO seechina_public;

GRANT INSERT ON seechina.events TO seechina_public;
CREATE POLICY public_insert_events ON seechina.events
  FOR INSERT TO seechina_public WITH CHECK (true);
