-- The storage service serves every object of a public bucket to anyone who
-- knows its name, without checking the storage.objects policies. Visitors
-- instead get short-lived signed links to published files from the public
-- HTTP function.
UPDATE storage.buckets SET public = false WHERE id = 'media';
