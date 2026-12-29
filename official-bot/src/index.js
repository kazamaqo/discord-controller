// discord-controller — official bot edition.
//
// The old controller logged in with user tokens through the archived
// discord.js-selfbot-v13 library; Discord kept revoking those tokens.
// This edition is a real Discord application bot on discord.js v14:
// the bot account reacts, commands come only from the configured commander.
//
// Required Railway variables (user enters secrets in Railway, never chat):
//   DISCORD_BOT_TOKEN  bot token from Developer Portal > Bot
//   COMMAND_USERNAME   e.g. p4xg   (or COMMAND_USER_ID, preferred/stable)
// Recommended:
//   DATABASE_URL       Railway Postgres reference, rules survive restarts
// Optional:
//   DISCORD_CLIENT_ID  enables the invite link on the health page
//   PORT               provided by Railway

import http from "node:http";
import { Client, GatewayIntentBits, Events } from "discord.js";
import { parseCommand, isCommander } from "./parser.js";
import { createStore } from "./store.js";

const token = (process.env.DISCORD_BOT_TOKEN ?? "").trim();
const commandUserId = (process.env.COMMAND_USER_ID ?? "").trim() || null;
const commandUsername = (process.env.COMMAND_USERNAME ?? "p4xg").trim() || null;
const clientId = (process.env.DISCORD_CLIENT_ID ?? "").trim() || null;
const port = Number(process.env.PORT ?? 3000);

const state = {
  botOnline: false,
  botTag: null,
  guilds: 0,
  rules: 0,
  persistent: false,
  lastError: null,
  startedAt: new Date().toISOString(),
};

let store;
try {
  store = await createStore(process.env.DATABASE_URL);
  state.persistent = store.persistent;
  state.rules = (await store.list()).length;
} catch (err) {
  console.error("[store] Postgres init failed, falling back to memory:", err.message);
  const { MemoryStore } = await import("./store.js");
  store = new MemoryStore();
  state.lastError = `database: ${err.message}`;
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // privileged: enable in Developer Portal
    GatewayIntentBits.GuildMessageReactions,
  ],
});

const reacted = new Set(); // messageId:emoji dedupe, bounded below
function remember(key) {
  reacted.add(key);
  if (reacted.size > 5000) reacted.delete(reacted.values().next().value);
}

async function reactTo(message, rule) {
  for (const emoji of rule.emojis) {
    const key = `${message.id}:${emoji}`;
    if (reacted.has(key)) continue;
    remember(key);
    try {
      await message.react(emoji);
      await store.log({
        guildId: message.guildId,
        channelId: message.channelId,
        messageId: message.id,
        targetId: rule.targetId,
        emoji,
        ok: true,
      });
    } catch (err) {
      console.warn(`[react] ${emoji} failed:`, err.message);
      await store.log({
        guildId: message.guildId,
        channelId: message.channelId,
        messageId: message.id,
        targetId: rule.targetId,
        emoji,
        ok: false,
        error: err.message,
      });
    }
  }
}

const HELP = [
  "xar add @user <emoji...> [whole sv] — auto-react to that user",
  "xar remove @user — stop reacting to that user",
  "xar list — active rules in this server",
  "xar clear — remove all rules in this server",
  "Note: super reactions are not available through the bot API; normal reactions only.",
].join("\n");

client.on(Events.MessageCreate, async (message) => {
  if (!message.guild || message.author.bot) return;

  const command = parseCommand(message.content);
  if (command && isCommander(message.author, { commandUserId, commandUsername })) {
    try {
      if (command.action === "help") {
        await message.reply(HELP);
      } else if (command.action === "error") {
        await message.reply(command.error);
      } else if (command.action === "add") {
        for (const targetId of command.targetIds) {
          await store.upsert({
            guildId: message.guildId,
            channelId: command.wholeServer ? null : message.channelId,
            targetId,
            emojis: command.emojis,
          });
        }
        state.rules = (await store.list()).length;
        await message.reply(
          command.super
            ? "alright (super is not available for bots, normal reaction set)"
            : "alright",
        );
      } else if (command.action === "remove") {
        let removed = 0;
        for (const targetId of command.targetIds) {
          removed += await store.remove(message.guildId, targetId);
        }
        state.rules = (await store.list()).length;
        await message.reply(removed ? "alright" : "no rule for that user here");
      } else if (command.action === "clear") {
        await store.clear(message.guildId);
        state.rules = (await store.list()).length;
        await message.reply("alright");
      } else if (command.action === "list") {
        const rules = (await store.list()).filter((r) => r.guildId === message.guildId);
        await message.reply(
          rules.length
            ? rules
                .map(
                  (r) =>
                    `<@${r.targetId}> ${r.emojis.join(" ")} ${r.channelId ? `in <#${r.channelId}>` : "whole sv"}`,
                )
                .join("\n")
            : "no active autoreacts",
        );
      }
      // Clean up the command message when the bot may manage messages.
      await message.delete().catch(() => {});
    } catch (err) {
      console.error("[command]", err);
      await message.reply(`error: ${err.message}`).catch(() => {});
    }
    return;
  }

  const rules = (await store.list()).filter(
    (r) =>
      r.guildId === message.guildId &&
      r.targetId === message.author.id &&
      (r.channelId === null || r.channelId === message.channelId),
  );
  for (const rule of rules) await reactTo(message, rule);
});

client.once(Events.ClientReady, (readyClient) => {
  state.botOnline = true;
  state.botTag = readyClient.user.tag;
  state.guilds = readyClient.guilds.cache.size;
  state.lastError = null;
  console.log(`[bot] online as ${state.botTag}, guilds=${state.guilds}, rules=${state.rules}`);
});

client.on(Events.Error, (err) => {
  state.lastError = err.message;
  console.error("[bot] client error:", err.message);
});

if (!token) {
  state.lastError =
    "DISCORD_BOT_TOKEN is not set in Railway Variables; service is up, bot is offline.";
  console.warn(`[bot] ${state.lastError}`);
} else {
  // One login attempt: an invalid token must not crash-loop the service.
  client.login(token).catch((err) => {
    state.botOnline = false;
    state.lastError =
      `login failed: ${err.message}. Check DISCORD_BOT_TOKEN (Bot page token, ` +
      "no quotes/spaces) and that Message Content intent is enabled.";
    console.error(`[bot] ${state.lastError}`);
  });
}

const inviteUrl = clientId
  ? `https://discord.com/oauth2/authorize?client_id=${clientId}` +
    "&scope=bot&permissions=76864" // view/send/manage/history/react
  : null;

const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        service: "discord-controller-official-bot",
        ok: true,
        botOnline: state.botOnline,
        botTag: state.botTag,
        guilds: state.guilds,
        rules: state.rules,
        persistentRules: state.persistent,
        commander: commandUserId ? "COMMAND_USER_ID set" : commandUsername,
        inviteUrl,
        lastError: state.lastError,
        startedAt: state.startedAt,
      }),
    );
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

server.listen(port, () => {
  console.log(`[http] health on :${port}/health`);
});
