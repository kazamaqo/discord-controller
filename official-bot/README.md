# discord-controller — official bot edition

The old controller used user tokens through the archived
`discord.js-selfbot-v13` library, and Discord kept revoking those tokens
(the "version problem"). This edition is a real Discord application bot on
**discord.js v14 / Node 24**. The bot account does the reacting; no user
token is used anywhere.

## What it does

Auto-react rules, commanded only by the configured commander:

```
xar add @user <emoji...> [whole sv]
xar remove @user
xar list
xar clear
xar help
```

Legacy `xautoreact @user <emoji>` also works. Replies `alright` on success.
Super reactions are **not** available through the bot API — normal
reactions only. Voice/music/profile control of user accounts from the old
controller is gone; a bot cannot act as your account.

## Railway setup

1. Create the application at https://discord.com/developers/applications
   → **Bot** → Reset Token (copy it), and enable **Message Content Intent**
   under Bot → Privileged Gateway Intents.
2. Railway project `intelligent-inspiration` → New Service → GitHub repo
   `kazamaqo/discord-controller`, branch **`official-bot`**, region Singapore.
3. Variables (enter secrets in Railway yourself, never in chat):
   - `DISCORD_BOT_TOKEN` — required, bot token from step 1
   - `COMMAND_USERNAME` — `p4xg` (or `COMMAND_USER_ID` with your user ID,
     preferred because it survives username changes)
   - `DATABASE_URL` — reference to the existing Postgres service
     (`${{Postgres.DATABASE_URL}}`), so rules survive restarts
   - `DISCORD_CLIENT_ID` — optional, enables the invite link on `/health`
4. Deploy, open the service domain `/health`: `botOnline: true` means the
   bot logged in. `lastError` names the exact problem otherwise.
5. Invite the bot with the `inviteUrl` from `/health` (or OAuth2 → URL
   Generator → scope `bot`, permissions: View Channel, Send Messages,
   Read Message History, Add Reactions, Manage Messages).
6. In your server: `xar add @user 🔥 whole sv`, then have that user post —
   the bot reacts instantly.

## Local check

```
npm install
npm test
npm run check
DISCORD_BOT_TOKEN=invalid npm start   # health stays up, named login error
```
