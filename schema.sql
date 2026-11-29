-- Dear (Public Moderated Edition) — Supabase PostgreSQL Schema
-- Apply once to a dedicated Supabase project with an administrative role.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  consent INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  character_name TEXT NOT NULL DEFAULT '',
  persona TEXT NOT NULL DEFAULT '',
  characters TEXT NOT NULL DEFAULT '[]',
  user_name TEXT NOT NULL DEFAULT '',
  user_gender TEXT NOT NULL DEFAULT '',
  user_age TEXT NOT NULL DEFAULT '',
  system_prompt TEXT,
  world_enabled INTEGER NOT NULL DEFAULT 0,
  world_text TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  summary_until BIGINT NOT NULL DEFAULT 0,
  title_manual INTEGER NOT NULL DEFAULT 0,
  deleted_at BIGINT,
  is_draft INTEGER NOT NULL DEFAULT 0,
  draft_json TEXT,
  first_message TEXT NOT NULL DEFAULT '',
  opening_scene TEXT NOT NULL DEFAULT '',
  relationship TEXT NOT NULL DEFAULT '',
  pinned_memory TEXT NOT NULL DEFAULT '',
  parent_chat_id TEXT,
  private_character TEXT NOT NULL DEFAULT '',
  updated BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS chats_user_updated_idx ON chats(user_id, updated DESC);

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  speaker TEXT NOT NULL DEFAULT '',
  created BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_chat_id_idx ON messages(chat_id, id);

CREATE TABLE IF NOT EXISTS message_versions (
  id BIGSERIAL PRIMARY KEY,
  message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS message_versions_msg_idx ON message_versions(message_id, id DESC);

CREATE TABLE IF NOT EXISTS message_branches (
  id BIGSERIAL PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  anchor_message_id BIGINT NOT NULL,
  original_text TEXT NOT NULL,
  edited_text TEXT NOT NULL,
  messages_json TEXT NOT NULL,
  created BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS message_branches_chat_idx ON message_branches(chat_id, created);

CREATE TABLE IF NOT EXISTS saved_assets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  created BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS saved_assets_owner_idx ON saved_assets(user_id, kind, created DESC);

CREATE TABLE IF NOT EXISTS audit (
  id BIGSERIAL PRIMARY KEY,
  admin_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  created BIGINT NOT NULL
);


-- Vercel connects through PostgreSQL using a dedicated server role.
-- Provision its login password separately. Supabase browser roles get no access.
DO $setup$
DECLARE
  table_name text;
  sequence_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dear_app') THEN
    CREATE ROLE dear_app NOLOGIN;
  END IF;

  GRANT USAGE ON SCHEMA public TO dear_app;

  FOREACH table_name IN ARRAY ARRAY[
    'users', 'sessions', 'chats', 'messages',
    'message_versions', 'message_branches', 'saved_assets', 'audit'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO dear_app', table_name);
    EXECUTE format('DROP POLICY IF EXISTS dear_server_access ON public.%I', table_name);
    EXECUTE format(
      'CREATE POLICY dear_server_access ON public.%I TO dear_app USING (true) WITH CHECK (true)',
      table_name
    );
  END LOOP;

  FOREACH sequence_name IN ARRAY ARRAY[
    'messages_id_seq', 'message_versions_id_seq', 'message_branches_id_seq', 'audit_id_seq'
  ] LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM PUBLIC, anon, authenticated, service_role', sequence_name);
    EXECUTE format('GRANT USAGE ON SEQUENCE public.%I TO dear_app', sequence_name);
  END LOOP;
END
$setup$;
