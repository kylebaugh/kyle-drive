# Kyle Drive

A local React and Express file-explorer project using Supabase PostgreSQL and
Storage. This project is in its initial setup stage; file management is not
implemented yet.

## Setup

Requires Node.js 24 and npm. Install dependencies from the project directory:

```powershell
npm install
npm --prefix client install
```

Copy `.env.example` to `.env` if needed. Add the Supabase session-pooler
connection string as `DATABASE_URL`, replacing the password placeholder and
URL-encoding any special characters in the password. Add the Supabase secret
key as `SUPABASE_SECRET_KEY` when Storage support is implemented. Keep `.env`
private and never commit it.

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

The initial migration in `supabase/migrations` has been applied to the Kyle
Drive project. Review and explicitly approve future hosted database changes
before applying migrations. Row
level security is enabled with no client policies because the backend will
access PostgreSQL directly. Do not expose this unauthenticated API publicly.

Folder deletion must clean up storage objects and delete their file records
before deleting the folder tree. The file-to-folder foreign key prevents a
folder containing file records from being deleted, but it does not prevent
direct deletion of file records or remove storage objects. Partial storage
failures need explicit handling and retry support. The current schema alone
does not prevent folder cycles or implement this cleanup.
