# Security

- **Found a vulnerability?** Please do not open a public issue. Use GitHub → Security → "Report a vulnerability" on this repository.
- The repository contains no secrets. The Supabase *publishable/anon* key is public by design; data is protected by Row Level Security (see `supabase/tests` and `apps/web/src/api/rls.matrix.integration.test.ts`).
- The service-role key exists only in GitHub Actions secrets. Backups of user data go to a separate PRIVATE repository, never to this one.
- Self-hosting: follow `docs/DEPLOY_AR.md` (Arabic) and `docs/SECURITY_OPS_AR.md`; enable 2FA on every account involved.
