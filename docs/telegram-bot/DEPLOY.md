# Deploy Bot Kontrol Telegram / Telegram Control Bot Deployment

## Ringkasan / Overview

The Telegram control bot is a backend feature. It uses Telegram long polling, not a webhook, so Telegram does not call back into Postiz and no extra public port is needed. The orchestrator never polls Telegram; it can only use the same token for outbound publish/failure notifications.

The bot replies to end users in Indonesian in this fork.

## Variabel lingkungan / Environment variables

| Variable                       | Required                   | Where                                                                 | Meaning                                                                                                                                          |
| ------------------------------ | -------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TELEGRAM_CONTROL_BOT_TOKEN`   | Yes, to enable the feature | Backend; also orchestrator for Telegram publish/failure notifications | Bot token from @BotFather. Keep it secret.                                                                                                       |
| `TELEGRAM_CONTROL_BOT_POLLING` | No                         | Backend only                                                          | Unset means polling is enabled. Only the exact lowercase value `false` disables polling.                                                         |
| `TELEGRAM_CONTROL_BOT_API_URL` | No                         | Backend and orchestrator if both use the token                        | Custom/self-hosted Telegram Bot API base URL. Leave empty for `https://api.telegram.org`. Inside Docker, `localhost` means the container itself. |

The normal Postiz variables must also be correct: `DATABASE_URL`, `REDIS_URL`, `FRONTEND_URL`, `MAIN_URL`, and `NEXT_PUBLIC_BACKEND_URL`. PostgreSQL stores linked chats; Redis stores link codes, input state, and drafts. `FRONTEND_URL` is used in the bot's linking instructions.

If `TELEGRAM_CONTROL_BOT_TOKEN` is unset or empty, the feature is a clean no-op: no polling or Telegram API client is started, and **Settings > Telegram Bot** tells the user that the server is not configured.

## Membuat token bot / Creating the bot token

1. Open `@BotFather` in Telegram.
2. Send `/newbot`, choose a display name, then choose a username ending in `bot`.
3. Copy the token into `TELEGRAM_CONTROL_BOT_TOKEN` and restart Postiz.
4. If you also use the Telegram channel provider, create a second bot for it and configure that separate bot as `TELEGRAM_TOKEN` and `TELEGRAM_BOT_NAME`.

Do not use the same token for both features. The channel provider consumes updates while pairing channels/groups and publishes as that bot; the control bot consumes private-chat commands. Two consumers on one token compete for the same update stream and can cause Telegram `409` polling conflicts or missed commands. The backend explicitly refuses to start control-bot polling when `TELEGRAM_CONTROL_BOT_TOKEN` equals `TELEGRAM_TOKEN`.

## Compose Docker / Docker Compose

The three variables are in the `postiz` service in `docker-compose.yaml`. That service is the all-in-one image: its backend and orchestrator processes inherit the same environment, but only the backend loads the polling manager.

```yaml
TELEGRAM_CONTROL_BOT_TOKEN: 'paste-the-control-bot-token-here'
TELEGRAM_CONTROL_BOT_POLLING: 'true'
TELEGRAM_CONTROL_BOT_API_URL: ''
```

The image must contain this fork's code. If the feature is not yet in the upstream `ghcr.io/gitroomhq/postiz-app:latest` image you use, build and publish your own image, then point `image:` at it:

```bash
docker build -f Dockerfile.dev -t registry.example.com/postiz-telegram-bot:your-tag .
docker push registry.example.com/postiz-telegram-bot:your-tag
docker compose up -d
```

The production build is memory-heavy; build on a machine with several GB of free RAM. Build from a clean checkout or otherwise keep your local `.env` out of the Docker build context: `Dockerfile.dev` copies the whole context and `.dockerignore` currently does not exclude `.env`, so secrets could otherwise be baked into the image.

## Batas satu poller / Single-poller constraint

Exactly one backend process may poll one control-bot token.

- In a multi-backend deployment, set `TELEGRAM_CONTROL_BOT_TOKEN` on every backend so the settings API behaves consistently.
- Keep polling enabled on one backend replica only.
- Set `TELEGRAM_CONTROL_BOT_POLLING="false"` on every other backend replica. The comparison is exact and lowercase.
- Do not set it to `false` everywhere: the UI can still create link codes, but no process will receive `/start` or any other command.
- The orchestrator does not load the polling manager, so this variable is irrelevant there.
- Docker Compose applies the same service environment to every replica. Do not scale the unchanged `postiz` service; use separate Compose services or a container-orchestrator override that can give replicas different environment values.

## Database dan Prisma / Database and Prisma

This repository does not use Prisma migration files; there is no `libraries/nestjs-libraries/src/database/prisma/migrations` directory. Its schema-deployment mechanism is `prisma db push` through the root script:

```bash
pnpm run prisma-db-push
```

The Docker image startup path runs that command before starting the application processes, so the additive `TelegramBotLink` table is created automatically when the container starts with a reachable `DATABASE_URL`.

For a manual/non-container deployment, run this before or during deployment, before users open the Telegram bot settings:

```bash
set -a
. ./.env
set +a
pnpm run prisma-db-push
```

No separate migration file is required for `TelegramBotLink` in this repository's current schema workflow.

## Jaringan, VPS, dan tunnel / Network, VPS, and tunnel notes

Long polling is outbound-only. The server needs outbound HTTPS access to `api.telegram.org`, or to the host in `TELEGRAM_CONTROL_BOT_API_URL` if you run a self-hosted Bot API server. No Telegram webhook port, inbound tunnel, or extra firewall rule is required.

On a VPS, expose only the normal Postiz web entrypoint (the example compose file maps port `4007`) through your reverse proxy. On a home/lab machine, a tunnel is needed only so users can reach the Postiz web UI; the Telegram bot polling itself still works outbound without that tunnel. Set `FRONTEND_URL`, `MAIN_URL`, and `NEXT_PUBLIC_BACKEND_URL` to the URL users actually open.

## Verifikasi / Verification

1. Start Postiz and open **Settings > Telegram Bot**.
2. If the token is configured, the page shows the bot username instead of “not configured”.
3. Click **Connect Telegram** and open the Telegram link, or copy the displayed `/start <code>` command manually. The code expires after 10 minutes.
4. If Telegram opens the bot but drops the deep-link payload, send the copied `/start <code>` command manually.
5. After the success message, send `/help` or a plain text message; the bot should answer in Indonesian.
6. Check the backend log for token errors. A `401` means Telegram rejected the token; regenerate it with @BotFather and restart.

## Lisensi / License

Postiz and this fork are distributed under the AGPL-3.0 license (`LICENSE`). If you modify the code and offer it as a network service, review and comply with the AGPL source-sharing obligations.
