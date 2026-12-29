CREATE TABLE IF NOT EXISTS photos (
  id text PRIMARY KEY,
  owner_sub text NOT NULL,
  album text NOT NULL DEFAULT '',
  name text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  dhash text NOT NULL DEFAULT '',
  width integer,
  height integer,
  format text,
  taken_at text,
  time_source text,
  lat double precision,
  lon double precision,
  place text,
  place_source text,
  label text,
  label_conf real,
  label_detail text,
  dup_group text,
  dup_role text,
  bytes bytea NOT NULL,
  thumb bytea NOT NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_photos_owner ON photos (owner_sub);
CREATE INDEX IF NOT EXISTS idx_photos_owner_alive ON photos (owner_sub, deleted_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_photos_owner_sha ON photos (owner_sub, sha256) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS overrides (
  photo_id text PRIMARY KEY REFERENCES photos (id) ON DELETE CASCADE,
  owner_sub text NOT NULL,
  label text,
  taken_at text,
  place text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS operations (
  id bigserial PRIMARY KEY,
  owner_sub text NOT NULL,
  type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL,
  items_json jsonb NOT NULL,
  undone integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS action_tokens (
  token text PRIMARY KEY,
  owner_sub text NOT NULL,
  action text NOT NULL,
  payload jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS user_config (
  owner_sub text PRIMARY KEY,
  slideshow_seconds integer NOT NULL DEFAULT 4,
  dhash_threshold integer NOT NULL DEFAULT 5,
  viewer_theme text NOT NULL DEFAULT 'dark',
  min_file_kb integer NOT NULL DEFAULT 0,
  show_undo_dialog boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
