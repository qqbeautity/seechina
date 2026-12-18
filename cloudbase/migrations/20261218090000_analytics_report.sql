-- B03: enabled analytics.read holders get totals for a Shanghai date range.
-- The event rows themselves, which carry anonymous visitor ids, stay out of
-- reach. Ranges are capped at 366 days so one call cannot scan everything.
CREATE FUNCTION public.analytics_report(from_at timestamptz, until_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  report jsonb;
BEGIN
  IF NOT public.is_staff('analytics.read') THEN
    RAISE EXCEPTION 'analytics.read required' USING ERRCODE = '42501';
  END IF;
  IF from_at IS NULL OR until_at IS NULL OR until_at <= from_at
      OR until_at > from_at + interval '366 days' THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  WITH sample AS (
    SELECT * FROM public.events WHERE occurred_at >= from_at AND occurred_at < until_at
  ), submitted AS (
    SELECT submitted_at FROM public.applications
    WHERE submitted_at >= from_at AND submitted_at < until_at
  ), days AS (
    SELECT d::date AS day FROM generate_series(from_at AT TIME ZONE 'Asia/Shanghai',
      until_at AT TIME ZONE 'Asia/Shanghai' - interval '1 day', interval '1 day') d
  ), daily AS (
    SELECT (occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
      count(*) FILTER (WHERE event_name = 'page_view') AS pv,
      count(DISTINCT visitor_id) FILTER (WHERE event_name = 'page_view') AS uv,
      count(DISTINCT play_id) FILTER (WHERE event_name = 'video_start') AS starts,
      count(*) FILTER (WHERE event_name = 'join_click') AS clicks,
      count(*) FILTER (WHERE event_name = 'form_submit') AS submits
    FROM sample GROUP BY 1
  ), daily_applications AS (
    SELECT (submitted_at AT TIME ZONE 'Asia/Shanghai')::date AS day, count(*) AS applications
    FROM submitted GROUP BY 1
  )
  SELECT jsonb_build_object(
    'applications', (SELECT count(*) FROM submitted),
    'pv', count(*) FILTER (WHERE event_name = 'page_view'),
    'uv', count(DISTINCT visitor_id) FILTER (WHERE event_name = 'page_view'),
    'impressions', count(DISTINCT (page_view_id, video_id)) FILTER (WHERE event_name = 'video_impression'),
    'starts', count(DISTINCT play_id) FILTER (WHERE event_name = 'video_start'),
    'completed', count(DISTINCT play_id) FILTER (WHERE event_name = 'video_start'
      AND play_id IN (SELECT play_id FROM sample WHERE event_name = 'video_complete')),
    'seconds', coalesce(sum(watched_seconds), 0),
    'clicks', count(*) FILTER (WHERE event_name = 'join_click'),
    'nav', count(*) FILTER (WHERE event_name = 'join_click' AND entry = 'nav'),
    'hero', count(*) FILTER (WHERE event_name = 'join_click' AND entry = 'hero'),
    'footer', count(*) FILTER (WHERE event_name = 'join_click' AND entry = 'footer'),
    'opens', count(*) FILTER (WHERE event_name = 'form_open'),
    'submits', count(*) FILTER (WHERE event_name = 'form_submit'),
    'successes', count(*) FILTER (WHERE event_name = 'form_submit' AND request_id IN (
      SELECT request_id FROM public.events WHERE event_name = 'form_success')),
    'days', (SELECT jsonb_agg(jsonb_build_object(
        'day', d.day,
        'pv', coalesce(e.pv, 0),
        'uv', coalesce(e.uv, 0),
        'starts', coalesce(e.starts, 0),
        'clicks', coalesce(e.clicks, 0),
        'submits', coalesce(e.submits, 0),
        'applications', coalesce(a.applications, 0)) ORDER BY d.day)
      FROM days d LEFT JOIN daily e USING (day) LEFT JOIN daily_applications a USING (day))
  ) INTO report FROM sample;
  RETURN report;
END $$;
REVOKE ALL ON FUNCTION public.analytics_report(timestamptz, timestamptz) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.analytics_report(timestamptz, timestamptz) TO authenticated;
