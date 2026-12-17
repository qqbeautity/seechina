-- Read-only role for the admin HTTP function (A06). The login user and its
-- password are created outside the repository and granted this role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seechina_admin') THEN
    CREATE ROLE seechina_admin NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA seechina TO seechina_admin;

-- The function checks staff roles before it reads any application row.
GRANT SELECT ON seechina.staff_roles, seechina.applications TO seechina_admin;
CREATE POLICY admin_read_staff_roles ON seechina.staff_roles
  FOR SELECT TO seechina_admin USING (true);
CREATE POLICY admin_read_applications ON seechina.applications
  FOR SELECT TO seechina_admin USING (true);
