-- Storage bucket for uploaded media.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('content-media','content-media', true, 52428800,
  array['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm','video/quicktime','application/pdf'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
