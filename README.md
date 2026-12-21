# Games Store

Persian game download catalog with APK/HTML uploads and automatic version replacement.

## Run
- Node.js 20+
- Set `ADMIN_KEY` to a long secret value.
- Optional: `MAX_UPLOAD_BYTES` (defaults to 1 GiB).
- Optional: `DATA_DIR` (defaults to ./data).
- Start with `npm start`.

## Upload API
Send the file as the raw HTTP request body:

```http
POST /api/upload
Authorization: Bearer YOUR_ADMIN_KEY
X-App-Id: unique-game-id
X-App-Name: Display name
X-File-Name: game.apk
Content-Type: application/octet-stream

<raw file bytes>
```

Only `.apk`, `.html`, and `.htm` are accepted. Uploads are limited to 1 GiB by default.
When a new upload uses the same `X-App-Id`, the server publishes the new file first, updates the catalog, and then removes the previous version for that same game. Other games are not affected.

## Important storage note
The current server stores files on its local filesystem. A host with an ephemeral filesystem can erase uploaded files when the service restarts or redeploys. Use a persistent disk or connect object storage (for example, Cloudflare R2) before relying on it for permanent downloads.

## Rubika integration
The upload endpoint is ready to receive a file after a trusted bot integration downloads it from Rubika. This repository does not yet contain a verified Rubika webhook/file-download adapter. Never put the Rubika bot token or ADMIN_KEY in this public repository; configure them as private environment variables on the host.

## Routes
- `GET /api/health`
- `GET /api/apps`
- `POST /api/upload` (admin key required)
- `GET /download/:id`
