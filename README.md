# Games Store

Persian game download catalog with APK/HTML uploads and automatic version replacement. File binaries and catalog metadata are stored in Cloudflare R2, not on the host's temporary disk.

## Required environment variables
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET`
- `ADMIN_KEY` (long private secret)
- `MAX_STORAGE_BYTES` (defaults to 1 GiB)
- `MAX_UPLOAD_BYTES` (defaults to 1 GiB)

Never commit R2 credentials, bot tokens, or ADMIN_KEY to this public repository.

## Run
Node.js 20+; run `npm start`.

## Upload API
Send raw file bytes:
```http
POST /api/upload
Authorization: Bearer YOUR_ADMIN_KEY
X-App-Id: unique-game-id
X-App-Name: Display name
X-File-Name: game.apk
Content-Type: application/octet-stream

<raw file bytes>
```
Only APK, HTML and HTM are accepted. Each upload is limited to 1 GiB and the total active catalog is capped at 1 GiB by default. When an upload has the same X-App-Id, the server stores the new version and updates the catalog before deleting the previous version. Other apps remain untouched.

## Routes
- `GET /api/health`
- `GET /api/apps`
- `POST /api/upload` (ADMIN_KEY required)
- `GET /download/:id`

## Rubika
The upload endpoint is ready for a trusted Rubika adapter to send downloaded file bytes. A verified Rubika webhook/file-download adapter has not yet been added.
