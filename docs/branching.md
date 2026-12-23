# Branches

A branch is a separate project with a copy of another project's structure. Test a change on it, then
merge it. Open the project, then **Branches**. You need permission to deploy the project and run SQL.

## What a branch holds

| Copied | Not copied |
| --- | --- |
| Tables, views, functions, triggers, policies, grants | Rows, users and files |
| Extensions, roles without a login, realtime tables, storage policies | Storage buckets and scheduled `cron` jobs |
| Migration history, edge functions | API keys, database password, function secrets |
| Sign-up settings and API schemas | Domains, SMTP and login provider settings |

A branch has its own database, keys and URL. Set the function secrets it needs under its own settings.
If something could not be copied, the branch says so in the list.

**A project can have 3 active branches.** Paused ones do not count. Resuming one does. Branches are not
part of the daily backups.

## Merge

**Review and merge** shows what would change in the main project:

- **Migrations** the branch has and the project does not, with their SQL.
- **Functions** changed in the branch, with a warning if the project changed the same one.

The merge takes a backup and checks that it can be read, runs the migrations, deploys the functions, and
deletes the branch. A failed migration is rolled back and stops the merge, and the branch stays.
Migrations before it stay applied.

- **Changes made without a migration are not merged**, such as in the Table Editor or with plain SQL. Make
  them with a migration: the MCP tool `apply_migration`, or a file in the repository.
- Rows are never merged. A function deleted in the branch stays in the project.

## With GitHub

After the project's first deploy from [GitHub](github.md):

- Give a branch a git branch, and pushes to it deploy to the branch.
- Or turn on **Make a branch for every pull request** on the GitHub page, and add the **Pull requests**
  event to the webhook. The branch is removed when the pull request closes. Merging the pull request
  deploys to the main project as a normal push.
- `supabase/seed.sql` runs once in a branch that has a git branch. It never runs in the main project.
- Pull requests from forks are ignored, because anyone can open one.
