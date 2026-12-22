# Kyle Drive

A local React and Express file-explorer project using Supabase PostgreSQL and
Storage. Create, rename, move, and delete folders, browse their contents, and
navigate with breadcrumbs. Files up to 5 MiB can be uploaded and downloaded.
File rename, move, and deletion are not implemented yet.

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

`GET /api/folders/root` returns the root's immediate `folders` and `files`.
`GET /api/folders/:id` returns a folder, its contents, and breadcrumbs.
`POST /api/folders` creates a folder using `{ "name": "...", "parentId": null }`
(replace `null` with a folder ID for nested folders). `PATCH /api/folders/:id`
renames and/or moves a folder: an absent `parentId` leaves the parent alone,
while `null` moves it to the root. `DELETE /api/folders/:id` deletes a folder
and its descendant folders. File sizes are decimal strings so PostgreSQL's
`BIGINT` values remain exact in JSON. Run the isolated API tests with `npm test`.
With approval to test against the configured database, `npm run test:db`
creates temporary records in a transaction, uses fake Storage, and rolls it
back. `npm run test:storage` uploads and downloads a temporary 5 MiB object,
then removes it; obtain approval before running it against a hosted project.

The private bucket is named `kyle-drive-files`. Its intended settings are in
`supabase/config.jsonc`. With approval for the hosted change,
`npm run storage:setup` creates that bucket with a 5 MiB limit, or verifies
that an existing bucket already has the required settings. It does not update
other project settings. Downloads are delivered as attachments by the local
API. Upload requests are limited to one file of at most 5 MiB.

The client uses React Router to keep the current folder in the URL. TanStack
Query loads folder contents and refreshes them after creation. Zod validates
incoming create requests; PostgreSQL also enforces sibling-name uniqueness.

The initial migration in `supabase/migrations` has been applied to the Kyle
Drive project. Review and explicitly approve future hosted database changes
before applying migrations. Row
level security is enabled with no client policies because the backend will
access PostgreSQL directly. Do not expose this unauthenticated API publicly.

For now, deletion refuses a folder tree containing file records; it does not
remove storage objects. File support must clean up storage objects and delete
their file records before deleting the folder tree. The file-to-folder foreign
key protects folder deletion but cannot prevent direct deletion of file records.
Partial storage failures need explicit handling and retry support.

Storage and PostgreSQL cannot commit atomically. When a known database
constraint rejects an upload, the API attempts to remove the uploaded object.
If cleanup fails, or an upload/database outcome is uncertain, it reports an
error and logs the object UUID for reconciliation. Stop further attempts,
check for a matching file record and the object in the private bucket, and
remove an orphaned object only after confirming no record references it.
Abrupt process termination can also leave an untracked object; periodic
reconciliation is a future improvement. Never upload sensitive demo files.

The API uses a short transaction and a shared transaction-level advisory lock
for folder writes. Move validation checks the destination's ancestry while
holding that lock, preventing cycles between concurrent API moves. Direct
database writers that bypass the API do not participate in this coordination.
