BEGIN;

CREATE TABLE IF NOT EXISTS whatsapp_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    wa_id TEXT NOT NULL,
    phone_number TEXT NOT NULL,
    user_id UUID NOT NULL,
    workspace_id UUID NOT NULL,
    whatsapp_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_users_wa_id_key ON whatsapp_users (wa_id);
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_users_phone_number_key ON whatsapp_users (phone_number);
CREATE INDEX IF NOT EXISTS whatsapp_users_user_id_idx ON whatsapp_users (user_id);
CREATE INDEX IF NOT EXISTS whatsapp_users_workspace_id_idx ON whatsapp_users (workspace_id);

COMMIT;
