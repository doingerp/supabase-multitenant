# Deploy behind your own Nginx

For a server where Nginx already uses ports 80 and 443. Do not run `install.sh` there: it starts a proxy
on those ports.

```bash
cd deploy/nginx
./setup.sh panel.example.com        # writes .env with new secrets
docker compose up -d --build
```

Then add [`nginx-site.conf.example`](nginx-site.conf.example) to Nginx.

- **Open the panel and register at once.** The first account becomes the owner.
- **DNS and certificate:** projects are at `<name>.example.com` and `<slug>-studio.example.com`, so
  `*.example.com` needs a DNS record and a wildcard certificate. A site of yours with its own exact
  `server_name` keeps working. Do not give a project the name of such a site.
- **Ports:** `127.0.0.1:18443` for Nginx, and `10.0.2.1:11130-11149` inside the server. At most 20
  projects, branches included.
- **Data:** `/data` and the volume `supabase-multitenant_postgres_data`. Keep `.env`: it holds the
  database password.
- **Update:** `git pull`, then `docker compose up -d --build`. Projects keep running.
