CREATE TABLE public.folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID REFERENCES public.folders(id) ON DELETE CASCADE,
  name VARCHAR(255) COLLATE "C" NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT folders_valid_name CHECK (name = btrim(name) AND name <> ''),
  CONSTRAINT folders_not_own_parent CHECK (id <> parent_id),
  CONSTRAINT folders_unique_sibling_name UNIQUE NULLS NOT DISTINCT (parent_id, name)
);

CREATE TABLE public.files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  folder_id UUID REFERENCES public.folders(id) ON DELETE RESTRICT,
  name VARCHAR(255) COLLATE "C" NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT files_valid_name CHECK (name = btrim(name) AND name <> ''),
  CONSTRAINT files_unique_sibling_name UNIQUE NULLS NOT DISTINCT (folder_id, name)
);

ALTER TABLE public.folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.files ENABLE ROW LEVEL SECURITY;