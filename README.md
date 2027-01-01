# Games Store

A Persian APK/HTML catalog. Game files stay on Rubika; only file IDs and catalog metadata are saved in this GitHub repository. The website streams downloads through the server using Rubika's `getFile` method.

## Required secret environment variables

- `RUBIKA_BOT_TOKEN`: private bot token
- `RUBIKA_ADMIN_USER_ID`: your Rubika user ID; only this sender may publish files
- `WEBHOOK_SECRET`: a long random secret used in the webhook URL
- `GITHUB_TOKEN`: fine-grained GitHub token with Contents: Read and write access to this repository
- `GITHUB_REPOSITORY`: defaults to `puoriya-10/games-store`
- `GITHUB_BRANCH`: defaults to `main`
- `MAX_FILE_BYTES`: defaults to 50 MiB, matching the documented Rubika Bot API general-file limit

Never put bot tokens, GitHub tokens, or webhook secrets in source code, the public repository, or chat messages. Add them only as private host environment secrets.

## How it works

1. Send an APK or HTML file to the bot in a private chat.
2. The bot accepts files only from `RUBIKA_ADMIN_USER_ID`.
3. The server stores the Rubika `file_id` and metadata in `catalog.json` in GitHub.
4. The website lists the catalog from `GET /api/apps`.
5. A visitor downloads from `/download/:appId`; the server asks Rubika for a fresh `download_url` using `getFile` and streams the file. The binary itself is not copied to GitHub or the host.

A new file with the same base filename replaces the previous catalog entry. Different games remain listed.

## Rubika webhook

Set the bot's `ReceiveUpdate` endpoint to:

`https://YOUR-HOST/rubika/webhook/YOUR_WEBHOOK_SECRET`

Use Rubika Bot API `updateBotEndpoints` with `type: "ReceiveUpdate"` and the URL above. The host must provide a public HTTPS URL.

## Routes

- `GET /api/health`
- `GET /api/apps`
- `POST /rubika/webhook/:secret` (Rubika webhook)
- `GET /download/:appId`

## Important

- GitHub stores only the catalog, not game binaries.
- Rubika's Bot API documents general files up to 50 MB. This project does not promise unlimited storage or unlimited downloads.
- A running public HTTPS host is still required for the website and webhook. GitHub repository hosting alone does not run this Node.js server.


## PUORIYA shared game chat

The game uses one public shared chat room. Messages are stored in `chat.json` in this GitHub repository; the browser never receives the GitHub token.

### Backend routes

- `GET /api/chat?limit=100` — read recent public messages
- `POST /api/chat` — publish a message (name, text, clientId)
- `OPTIONS /api/chat` — CORS preflight

The room is public: messages and display names are readable by anyone who can access this public repository. The backend uses the existing server-side `GITHUB_TOKEN` secret to update `chat.json`; never place that token in the game HTML.

### Hosting requirement

GitHub Pages only serves static files and does not execute `server.js`. The Node.js server must be running on an HTTPS host with the existing environment secrets. In the game, open Chat → Configure chat server and enter that host's base URL (for example, `https://your-node-host.example`, without `/api/chat`).

The API applies a basic per-IP rate limit and keeps the latest 500 messages in `chat.json`. Each chat send creates a commit in this repository.
