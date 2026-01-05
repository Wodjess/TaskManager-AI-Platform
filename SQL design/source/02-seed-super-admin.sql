INSERT INTO public.auth_credentials (email, password_hash, is_active, is_super_admin)
VALUES (
  'tsn31mail.23@gmail.com',
  crypt('REDACTED_SUPER_ADMIN_PASSWORD', gen_salt('bf')),
  true,
  true
)
ON CONFLICT (email) DO NOTHING;
