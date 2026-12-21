# Games Store

A Persian-friendly store for APK and HTML downloads.

## Files
- `public/index.html`: storefront.
- `server.js`: Node.js server, app listing, downloads, and protected upload endpoint.
- `package.json`: start command.

## Run on a Node.js host
1. Use Node.js 18 or newer.
2. Set `ADMIN_KEY` as a private environment variable on the host. Never commit it.
3. Start with `npm start`.
4. The host must provide persistent disk storage for the `data/` folder.

## Upload endpoint
Send the file bytes to `POST /api/upload?name=example.apk` with header `Authorization: Bearer YOUR_ADMIN_KEY`. Only `.apk`, `.html`, and `.htm` are accepted; maximum size is 150 MB.

## Important
GitHub stores the source code; it does not run this Node.js server. A separate Node.js hosting service is required for the live store and its API. GitHub Pages alone cannot run `server.js`.

The `/rubika-webhook` route is intentionally a placeholder. Automatic ingestion of files sent to the Rubika bot is **not configured yet**. Before enabling it, the Rubika update format, file download method, and webhook requirements must be verified against current official documentation. Keep the bot token private and store it only as a host environment variable after integration is implemented.
