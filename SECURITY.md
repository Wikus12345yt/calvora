# Security Policy

## Supported Versions

Security fixes are applied to the latest minor release and `main`.

| Version | Supported |
| --- | --- |
| `main` / latest `0.x` | Yes |

## Reporting a Vulnerability

Please do **not** report security vulnerabilities through public GitHub issues.

Use [GitHub Private Vulnerability Reporting](https://github.com/Wikus12345yt/calvora/security/advisories/new) when available. If private reporting is unavailable, contact the maintainer privately or open a public issue requesting a private contact channel **without disclosing the vulnerability or any sensitive details**.

In the private report, include:

- A clear description of the issue and affected component (`apps/server`, `apps/web`, Docker configuration, or dependencies).
- Minimal reproduction steps or proof of concept.
- Any relevant environment details (Node.js/Docker version, reverse proxy setup, CalDAV server).

We will acknowledge reports as soon as possible and coordinate a fix before public disclosure.

## Deployment Hardening Notes

- Set `CALDAV_ALLOWED_ORIGINS` before allowing untrusted or multi-user access so the backend only connects to approved CalDAV origins.
- Serve Calvora behind HTTPS and keep `COOKIE_SECURE=true` in production.
- Protect `.env` (`APP_SECRET`) and the `calvora_data` SQLite volume separately; `APP_SECRET` encrypts stored CalDAV passwords, while the SQLite cache contains readable calendar data.
- Keep `POST /api/auth/connect` behind a trusted reverse proxy or private network. Calvora admits 10 attempts per rolling minute per direct TCP peer per process. Users behind the same proxy share this quota even when the proxy applies additional per-user limits. Forwarded IP headers do not change the quota.
- Use HTTPS for upstream CalDAV connections, including Digest servers. Filter query strings from access logs: `/api/search` includes the search term in its URL.
