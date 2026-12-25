# Deploy a project from GitHub

A project can follow one branch of one GitHub repository. A push applies new migrations and deploys
edge functions. The repository uses the Supabase CLI's layout:

```
supabase/
  migrations/20260101120000_create_items.sql
  functions/hello/index.ts
  functions/_shared/cors.ts
```

## Connect

Open the project, then **GitHub**. You need permission to edit the project, deploy it and run SQL.

1. Enter the repository, branch and folder.
2. Add the key shown to the repository under **Settings, Deploy keys**, without write access.
3. Add the webhook under **Settings, Webhooks**: content type `application/json`, just the push event.
   Add the pull request event too if you want a [branch](branching.md) per pull request.
4. **Check repository** shows what would run. **Deploy this commit** runs it. Pushes deploy by
   themselves only after this first deploy succeeds.

Choose what a deploy brings:

- **Migrations and edge functions**, or
- **Only edge functions**: the database is never touched. Good for a project that already has its tables, such as
  one imported from Supabase Cloud. When you turn migrations on later, pushes wait until you have checked the
  repository and run the next deploy yourself.

If you do want migrations, and the database already has the repository's changes, choose **mark them as applied** before the first
deploy, or the migrations will fail because their tables exist.

GitHub must be able to reach the panel over HTTPS, and the panel must reach `github.com` on port 22.

## What a deploy does

1. Reads the newest commit of the branch and checks every file. A problem stops it here.
2. Takes a database backup if there are new migrations. The newest 7 of these are kept, apart from
   the scheduled ones.
3. Runs the new migrations in order, each in its own transaction. Files with the same number run in the order of
   their names; the second is recorded in the history as `<number>_<name>`. A failed one is rolled back and stops
   the deploy. Migrations before it stay applied.
4. Deploys the functions. Each change is a version you can restore, marked with its commit.

## Limits

- **Anyone who can push to the branch can change the project's database and functions.** Protect it.
- A function removed from the repository stays live until you delete it.
- `verify_jwt` is read from `config.toml`, as `[functions.<name>]` and `verify_jwt = true` or `false`. A
  function not listed there keeps its setting, and a new one is checked. Other settings in the file are ignored.
- Imports go in a `deno.json` in the function's folder. One for all functions is ignored.
- `VACUUM` and `CREATE INDEX CONCURRENTLY` cannot run in a migration.
- The deploy key and webhook secret are stored in the panel's database, like project secrets.
