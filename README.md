# Kyle Drive

A local React and Express file-explorer project using Supabase PostgreSQL and
Storage. Create, rename, move, download, and delete folders, browse their contents, and
navigate with breadcrumbs. Files up to 5 MiB can be uploaded, downloaded,
renamed, moved, and permanently deleted.

## Setup

Requires Node.js 24 and npm. Install dependencies from the project directory:

```powershell
npm install
npm --prefix client install
```

Copy `.env.example` to `.env` if needed. Add the Supabase session-pooler
connection string as `DATABASE_URL`, replacing the password placeholder and
URL-encoding any special characters in the password. Add the Supabase secret
key as `SUPABASE_SECRET_KEY` for server-side Storage access. Keep `.env`
private and never commit it; the browser never receives this key.

If certificate verification fails, download the project CA certificate from
the SSL Configuration section of your Supabase database settings and set
`DATABASE_CA_CERT_PATH` to its absolute path in `.env`. The connection check
verifies both the certificate and hostname; do not disable verification.
Avoid adding SSL parameters to `DATABASE_URL`, since they can override the
application's TLS settings.

Check the database connection with `npm run db:check`. Start the API and client
in separate terminals using `npm run dev:server` and `npm run dev:client`.
The Vite URL appears in the client terminal. `npm run build` checks and builds
both parts.
If you change the API's `PORT`, set `API_PROXY_TARGET` in the client terminal
to the matching URL before starting Vite.

Server source is in `src`, with setup utilities in `src/scripts`. The React
source is in `client/src`, with reusable components in `client/src/components`.
The generated `dist` and `client/dist` directories should not be edited directly.

To create the optional starter root folders once, run `npm run seed:folders`
with approval for the target database. Existing root folders with the same
names are left unchanged. This command is never run automatically; explicitly
running it again recreates any starter folders that have since been deleted.

### Resetting demo data

`npm run demo:reset` **permanently deletes every object in the
`kyle-drive-files` bucket and every row in the app's `files` and `folders`
tables**, then recreates the seven starter folders and nested sample files
(text, CSV, PDF, and SVG). It leaves the schema and project settings intact.
Stop the API and any other writers before running it. The command requires an
interactive terminal and asks you to type `RESET` followed by the displayed
project reference. It accepts standard Supabase project URLs and matching
direct or session-pooler database URLs without query parameters; other
endpoint formats are rejected.

The reset is not atomic across Storage and PostgreSQL. If it fails or is
interrupted, data may be partially deleted or recreated; resolve the error and
rerun it with other writers stopped. Supabase's empty-bucket operation has a
200,000-object limit. Never run this command against data you need to keep.

`GET /api/folders/root` returns the root's immediate `folders` and `files`.
`GET /api/folders/:id` returns a folder, its contents, and breadcrumbs.
`GET /api/folders/:id/download` downloads the folder and descendants as a ZIP,
including empty folders.
`POST /api/folders` creates a folder using `{ "name": "...", "parentId": null }`
(replace `null` with a folder ID for nested folders). `PATCH /api/folders/:id`
renames and/or moves a folder: an absent `parentId` leaves the parent alone,
while `null` moves it to the root. `DELETE /api/folders/:id` permanently deletes
a folder, its descendant folders, and their files. `PATCH /api/files/:id` renames and/or moves a file
using `name` and `folderId` (use `null` for the root); its stored bytes are
unchanged. `DELETE /api/files/:id` permanently deletes a file from Storage and
removes its metadata. File sizes are decimal strings so PostgreSQL's
`BIGINT` values remain exact in JSON. Run the isolated API tests with `npm test`.
With approval to test against the configured database, `npm run test:db`
creates temporary records in a transaction, uses fake Storage, and rolls it
back. `npm run test:storage` uploads and downloads a temporary 5 MiB object,
then removes it. `npm run test:delete` uploads a temporary file and tests
deletion and recovery from an uncertain Storage response. Both tests remove
their temporary data. `npm run test:delete-folder` similarly tests recursive
deletion, retries, and concurrent edits using temporary folders and files.
Obtain approval before running these tests against a hosted project.

The private bucket is named `kyle-drive-files`. Its intended settings are in
`supabase/config.jsonc`. With approval for the hosted change,
`npm run storage:setup` creates that bucket with a 5 MiB limit, or verifies
that an existing bucket already has the required settings. It does not update
other project settings. Downloads are delivered as attachments by the local
API. Upload requests are limited to one file of at most 5 MiB.

The client uses React Router to keep the current folder in the URL. Use New to
create a folder or upload a file; each row's menu is also available by
right-clicking the row. The move dialog shows folders as an expandable tree.
Folder downloads use a ZIP file. Names that cannot be safely extracted on
Windows are escaped, and names that would collide on a case-insensitive
filesystem are given unique suffixes. Long names may also be shortened.
The archive uses a snapshot of the folder metadata; changes or deletions
during download can cause the download to fail. The browser buffers the ZIP
before saving it, so large folder downloads may use substantial memory.
The contents table displays names, last-modified dates in the browser's local
time zone, and file sizes. File icons distinguish documents, spreadsheets,
PDFs, and images by filename extension; unknown types use a generic icon.
File sizes use decimal KB/MB/GB units; the upload limit remains 5 MiB. TanStack
Query loads folder contents and refreshes them after creation. Zod validates
incoming create requests; PostgreSQL also enforces sibling-name uniqueness.

The initial migration in `supabase/migrations` has been applied to the Kyle
Drive project. Review and explicitly approve future hosted database changes
before applying migrations. Row
level security is enabled with no client policies because the backend will
access PostgreSQL directly. Do not expose this unauthenticated API publicly.

The file-to-folder foreign key protects against deleting folders with file
records directly in PostgreSQL. Use the app to delete files and folders so
their Storage objects are removed too.

Storage and PostgreSQL cannot commit atomically. When a known database
constraint rejects an upload, the API attempts to remove the uploaded object.
If cleanup fails, or an upload/database outcome is uncertain, it reports an
error and logs the object UUID for reconciliation. Stop further attempts,
check for a matching file record and the object in the private bucket, and
remove an orphaned object only after confirming no record references it.
Abrupt process termination can also leave an untracked object; periodic
reconciliation is a future improvement. Never upload sensitive demo files.

File deletion locks its database record while removing the Storage object, then
deletes the record. This intentionally holds a database transaction open during
the Storage request to serialize concurrent file changes. If deletion is
interrupted or its result is uncertain, the file may remain listed even though
its bytes were removed; refresh and retry deletion if it is still listed. Check
server logs for the file and object IDs when reconciliation is needed.

Folder deletion holds the folder-write lock and locks the affected folders and
files while removing their Storage objects. This can take time for large folder
trees and temporarily blocks other folder writes. If deletion fails partway,
some files may already be permanently deleted even though their records remain;
retry the folder deletion to finish. PostgreSQL and Storage cannot roll back
those already-removed objects together.

The API uses a short transaction and a shared transaction-level advisory lock
for folder writes. Move validation checks the destination's ancestry while
holding that lock, preventing cycles between concurrent API moves. Direct
database writers that bypass the API do not participate in this coordination.
