-- The super admin password is read from the SUPER_ADMIN_PASSWORD environment variable
-- of the Postgres container (scripts/setup_postgres.sh passes it in). Needs psql 15+.
\getenv super_admin_password SUPER_ADMIN_PASSWORD

INSERT INTO public.auth_credentials (email, password_hash, is_active, is_super_admin)
VALUES (
  'tsn31mail.23@gmail.com',
  crypt(:'super_admin_password', gen_salt('bf')),
  true,
  true
)
ON CONFLICT (email) DO NOTHING;
