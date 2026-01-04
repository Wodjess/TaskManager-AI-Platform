INSERT INTO public.auth_credentials (email, password_hash, is_active, is_super_admin)
VALUES (
  'tsn31mail.23@gmail.com',
  crypt('alex26012006', gen_salt('bf')),
  true,
  true
)
ON CONFLICT (email) DO NOTHING;
