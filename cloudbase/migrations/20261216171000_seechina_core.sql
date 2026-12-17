CREATE SCHEMA seechina;
REVOKE ALL ON SCHEMA seechina FROM PUBLIC;

CREATE TABLE seechina.applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE,
  form jsonb NOT NULL CHECK (jsonb_typeof(form) = 'object'),
  privacy_version text NOT NULL CHECK (btrim(privacy_version) <> ''),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','contacted','archived')),
  submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX applications_queue ON seechina.applications(status,submitted_at DESC,id);

CREATE TABLE seechina.staff_roles (
  user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('applications.read','applications.manage','videos.manage','analytics.read','audit.read')),
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id,role)
);

CREATE TABLE seechina.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text NOT NULL,
  action text NOT NULL,
  target_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE seechina.videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  author text NOT NULL,
  author_url text,
  cover_path text,
  media_path text,
  subtitle_path text,
  view_count bigint CHECK (view_count >= 0),
  view_source text,
  sort_order integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','offline','deleted')),
  CHECK (status <> 'published' OR (media_path IS NOT NULL AND cover_path IS NOT NULL)),
  CHECK (view_count IS NULL OR view_source IS NOT NULL)
);
CREATE INDEX videos_listing ON seechina.videos(status,sort_order,id);

CREATE TABLE seechina.events (
  event_id uuid PRIMARY KEY,
  event_name text NOT NULL CHECK (event_name IN ('page_view','video_impression','video_start',
    'video_watch','video_complete','join_click','form_open','form_submit','form_success')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  visitor_id uuid NOT NULL,
  session_id uuid NOT NULL,
  page_view_id uuid,
  page text CHECK (page IN ('/','/apply')),
  entry text CHECK (entry IN ('nav','hero','footer')),
  video_id uuid REFERENCES seechina.videos(id),
  play_id uuid,
  watched_seconds numeric CHECK (watched_seconds >= 0),
  request_id uuid,
  source_code varchar(64),
  medium_code varchar(64),
  campaign_code varchar(64),
  CHECK (event_name NOT IN ('form_submit','form_success') OR request_id IS NOT NULL)
);
CREATE INDEX events_report ON seechina.events(event_name,occurred_at);
CREATE UNIQUE INDEX events_request ON seechina.events(event_name,request_id)
  WHERE event_name IN ('form_submit','form_success');

REVOKE ALL ON ALL TABLES IN SCHEMA seechina FROM PUBLIC;
ALTER TABLE seechina.applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE seechina.staff_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE seechina.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE seechina.videos ENABLE ROW LEVEL SECURITY;
ALTER TABLE seechina.events ENABLE ROW LEVEL SECURITY;
