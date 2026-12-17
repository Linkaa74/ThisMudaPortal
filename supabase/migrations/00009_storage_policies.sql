-- Storage object policies for the content-media bucket.

drop policy if exists "content_media_public_read" on storage.objects;

create policy "content_media_public_read" on storage.objects
  for select using (bucket_id = 'content-media');

drop policy if exists "content_media_pic_upload" on storage.objects;

drop policy if exists "content_media_staff_upload" on storage.objects;

create policy "content_media_staff_upload" on storage.objects
  for insert with check (
    bucket_id = 'content-media'
    and auth.role() = 'authenticated'
    and public.current_client_brand() is null
  );

drop policy if exists "content_media_admin_delete" on storage.objects;

create policy "content_media_admin_delete" on storage.objects
  for delete using (
    bucket_id = 'content-media'
    and (
      public.is_super_admin()
      or (auth.uid() = owner)
    )
  );
